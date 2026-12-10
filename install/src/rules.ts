import path from 'node:path';
import { isFile, listFiles, readText } from './files.ts';
import { followerOfImports } from './imports.ts';
import type { InstallValues } from './install-values.ts';
import { addChatToLayout, addWidgetToEntry, chatComponentSource, rendersTheHtmlElement, styleOfSource } from './jsx.ts';
import { generatorOfPage, hasABodyOfItsOwn, insertAboveClosingBody, isAGeneratorTemplate, isAnAmpPage, isAWholeDocument } from './markup.ts';
import {
    htmlPages, MOST_HTML_PAGES, nextAppFolder, nextLayouts, otherKindOfProject, readProject, separateProjectsBelow, staticSiteGenerator,
    type RuleName, type SeparateProject,
} from './project.ts';
import {
    addScriptToPugBody, appendToPugPartial, countPugBodies, declaresPugBlocks, includesAtTheEndOfBody, pugExtendsTargets, pugIncludeTargets, pugMixinCalls, pugMixinParts,
} from './pug.ts';
import { formInAFile, whySensitive, whySensitiveByName } from './sensitive.ts';

/**
 * The five rules. Each one works out the change for a project and writes nothing: the result is the list of files
 * with their text before and after, which is shown as a diff and written only after a yes.
 *
 * A rule edits only at an exact, expected place (one closing body tag, one `render(...)`, one `<body>` element). When
 * the place is not there, the rule does not apply and the project is treated as not recognised.
 */

export interface FileChange {
    /** From the project's folder, with forward slashes. */
    readonly path: string;
    /** Null for a file the installer creates. */
    readonly before: string | null;
    readonly after: string;
}

export type RulePlan =
    | {
        readonly kind: 'changes';
        readonly changes: readonly FileChange[];
        /** The npm package the change needs, if any. */
        readonly packageName: string | null;
        /**
         * Pages (files with a body of their own) that the rule could not edit safely, each with the reason. They
         * are never passed over in silence: the plan names them before the yes, and the end of the run names them
         * again.
         */
        readonly leftOut: ReadonlyArray<{ readonly path: string; readonly why: string }>;
        /** Files with a body of their own that the rule does not edit by design, named for the same reason. */
        readonly notPicked: ReadonlyArray<{ readonly path: string; readonly why: string }>;
        /**
         * Folders below the project that are projects of another kind (an app kept beside the website). Their
         * pages are not this website's plain pages: the folder is named once, with what it is ("a separate Angular
         * app"), and the installer is to be run there.
         */
        readonly separateProjects: readonly SeparateProject[];
        /**
         * Set when the line goes into one file that many pages share (a partial that they include): the file, how
         * many pages include it, and out of how many.
         */
        readonly sharedPlace?: SharedPlace;
        /**
         * With `sharedPlace`: the pages it does not reach, in groups. The pages of each other shared partial
         * (`canAdd` says whether the line can go into that partial too; a person is asked), and last the pages that
         * include no shared partial (`partial` is null), which are left for a person to decide.
         */
        readonly otherPlaces?: ReadonlyArray<{ readonly partial: string | null; readonly pages: readonly string[]; readonly canAdd: boolean }>;
        /** Without `sharedPlace`: the partial most pages include, when too few do for the line to go there. Named when the change is very large. */
        readonly bestSharedPlace?: SharedPlace;
        /** Without `sharedPlace`: why the partial most pages include was not used, in a sentence. */
        readonly sharedPlaceRefused?: string;
        /**
         * Sign-in, payment and administrator pages (see `sensitive.ts`), and layouts or partials that mostly such
         * pages use: left out of the plan and named under a heading of their own, each with the reason ("it has a
         * password field", "its name says sign-in"). Absent with `includeSensitivePages`.
         */
        readonly sensitivePages?: ReadonlyArray<{ readonly path: string; readonly why: string }>;
        /**
         * Files in the plan that a few sign-in or payment pages share with the other pages: the line reaches those
         * pages too, and the plan says so. `of` is how many pages share the file.
         */
        readonly sharedWithSensitive?: ReadonlyArray<{ readonly file: string; readonly sensitive: readonly string[]; readonly of: number }>;
        /** For the rules that render the agent once for a whole app: the app's sign-in, payment or administrator screens, which get the agent like every other screen. */
        readonly sensitiveScreens?: readonly string[];
        /** Pages that a program wrote and says so (a documentation generator): left out, in a group for each generator. */
        readonly generatedPages?: ReadonlyArray<{ readonly generator: string; readonly pages: readonly string[] }>;
        /**
         * Set when the project has very few templates and a project of another kind in a folder below: the website
         * may be that project. A person is asked before anything is changed here.
         */
        readonly websiteMayBe?: SeparateProject & { readonly templates: number };
        /**
         * Files in the plan that many pages share (a layout, a partial) and that hold a sign-in, payment or
         * one-time code form: a login box in the header of every page, written in the file itself or in a file it
         * includes. Such a website's pages are ordinary pages, so the file is not left alone; the plan says what
         * it holds, and a person is asked in so many words before the agent goes onto pages that show that form.
         * Absent with `includeSensitivePages`.
         */
        readonly formsInSharedFiles?: readonly FormInASharedFile[];
        /**
         * For a Next.js app of which only a part gets the agent: the layout that is changed is not above every
         * page (route groups with a root layout each, of which one is changed). The folders whose pages get the
         * agent, and the folders whose pages do not, each with the root layout its pages have instead.
         */
        readonly partsOfTheApp?: PartsOfTheApp;
    }
    /** Several places fit and the rule cannot tell which is right: a person chooses. */
    | { readonly kind: 'choose'; readonly what: string; readonly candidates: readonly string[] }
    /** `leftOut` is set when `why` names only the first of the pages that cannot be edited: all of them, for `--list-pages`. */
    | { readonly kind: 'does-not-apply'; readonly why: string; readonly leftOut?: ReadonlyArray<{ readonly path: string; readonly why: string }> };

export interface SharedPlace {
    readonly file: string;
    readonly pages: number;
    readonly of: number;
}

export interface FormInASharedFile {
    readonly file: string;
    readonly kind: 'layout' | 'partial';
    /** "it has a password field". */
    readonly why: string;
    /** "a sign-in form". */
    readonly form: string;
    /** The file the field is in, when it is not `file` itself but one that `file` includes or imports. */
    readonly heldIn?: string;
}

export interface PartsOfTheApp {
    readonly withTheAgent: ReadonlyArray<{ readonly folder: string; readonly pages: number }>;
    /** `rootLayout` is the topmost layout above the folder's pages, or null when no layout is. */
    readonly withoutIt: ReadonlyArray<{ readonly folder: string; readonly pages: number; readonly rootLayout: string | null }>;
}

/** The form a shared file holds, and the file the field is in when that is another file. */
type FormHeld = { readonly why: string; readonly form: string; readonly heldIn?: string } | null;

/** The shared files among `files` that hold a form, by what `heldBy` finds for each. */
function formsIn(files: readonly string[], kind: FormInASharedFile['kind'], heldBy: (file: string) => FormHeld): FormInASharedFile[] {
    return files.flatMap((file) => {
        const form = heldBy(file);
        return form === null ? [] : [{ file, kind, ...form }];
    });
}

/** The most templates one shared template is followed through. A layout includes a handful; this only bounds a tangle. */
const MOST_FILES_FOLLOWED = 500;

/**
 * The form a Pug layout or partial holds: in the template itself, or in a template it includes, through however
 * many includes (a header with a login box). A template is looked at once, so templates that include each other
 * end the search and do not hang it. The nearest template with a field is the one named.
 *
 * A field inside a mixin's definition is on a page only where the mixin is called. So it counts only when the
 * mixin is called (`+name`) somewhere in the layout or in what it includes, outside of mixins or inside a mixin
 * that is called itself. A layout that only includes a file of mixins, for its pages to call, holds no form.
 */
function formHeldByPug(file: string, sourceOf: (template: string) => string | undefined, includesOf: (template: string) => readonly string[]): FormHeld {
    const reached = [file];
    for (let index = 0; index < reached.length && reached.length <= MOST_FILES_FOLLOWED; index += 1) {
        for (const included of includesOf(reached[index])) if (!reached.includes(included)) reached.push(included);
    }
    const parts = reached.map((template) => ({ template, ...pugMixinParts(sourceOf(template) ?? '') }));
    // Which mixins are called: from the templates themselves, and then from the mixins those calls reach.
    const called = new Set<string>();
    const toFollow = parts.flatMap((part) => pugMixinCalls(part.outside));
    for (let name = toFollow.pop(); name !== undefined; name = toFollow.pop()) {
        if (called.has(name)) continue;
        called.add(name);
        for (const part of parts) for (const mixin of part.mixins) if (name === '*' || mixin.name === name) toFollow.push(mixin.name, ...pugMixinCalls(mixin.body));
    }
    for (const part of parts) {
        const shown = [part.outside, ...part.mixins.filter((mixin) => called.has(mixin.name)).map((mixin) => mixin.body)];
        for (const text of shown) {
            const form = formInAFile(text);
            if (form !== null) return { ...form, ...(part.template === file ? {} : { heldIn: part.template }) };
        }
    }
    return null;
}

/**
 * The form a layout of components holds (Astro, Next.js): in what the layout renders itself, or in a component it
 * renders, followed by name through the project's imports (see `imports.ts`). `whole` for a layout that is all
 * template. The nearest file with a field is the one named.
 */
function formHeldByComponents(file: string, follower: ReturnType<typeof followerOfImports>, whole: boolean): FormHeld {
    for (const piece of follower.piecesRenderedBy(file, whole)) {
        const form = formInAFile(piece.text);
        if (form !== null) return { ...form, ...(piece.file === file ? {} : { heldIn: piece.file }) };
    }
    return null;
}

export interface PlanOptions {
    /** Sign-in, payment and administrator pages are planned like any other page. */
    readonly includeSensitivePages?: boolean;
}

type SharedWithSensitive = Array<{ file: string; sensitive: string[]; of: number }>;

type SensitivePages = Array<{ path: string; why: string }>;

/** The reason a layout or a partial is left alone when it is theirs: more than half of the pages that use it are such pages. */
const MOSTLY_SENSITIVE_PAGES = 'most of the pages that use it are sign-in, payment or administrator pages';

/**
 * Why a project gets no change when everything in it that could be changed is left alone. "The only pages here are
 * sign-in pages" is said only when it is true: each of them is one by its own name or by what is in it. A layout
 * left alone because of the pages that use it is not a page of that kind, and is not called one.
 */
function onlySensitivePages(pages: ReadonlyArray<{ readonly path: string; readonly why: string }>): string {
    const named = pages.slice(0, 5).map((page) => `${page.path}: ${page.why}`).join('; ') + (pages.length > 5 ? `; and ${pages.length - 5} more` : '');
    if (pages.some((page) => page.why === MOSTLY_SENSITIVE_PAGES)) return `Nothing here is left to change (${named}). To add the line all the same, run again with --include-sensitive-pages.`;
    return `The only pages here are sign-in, payment or administrator pages (${named}), which the installer leaves alone. To add the line to them, run again with --include-sensitive-pages.`;
}

/** Where a person goes for a separate project, said in a sentence of its own: the installer for a kind it edits, otherwise nothing it can do. */
function whereASeparateProjectGoes(project: SeparateProject): string {
    if (project.notAWebsite) return `${project.folder} is ${project.what}, not a website.`;
    return project.guide === undefined ? `${project.folder}: ${project.what}; run the installer in that folder.` : `${project.folder} is ${project.what}, which the installer does not edit.`;
}

const REACT_PACKAGE = '@ronza.ai/react';

const SHOWN_IN_A_FRAME = 'it is shown inside another page';

/**
 * True for a page whose name says that it is shown inside a frame on other pages: `iframe` or `embed` as a whole
 * part of a file or folder name (`widget_iframe.pug`, `embed/index.html`). Such a page is left alone by default:
 * the agent belongs to the page around it.
 */
function isShownInAFrame(file: string): boolean {
    return file.toLowerCase().split('/').some((name) => name.split(/[^a-z0-9]+/).some((part) => part === 'iframe' || part === 'embed'));
}

const WHY_NOT_ONE_BODY = {
    'no-closing-body': 'it has no closing body tag',
    'several-closing-bodies': 'it has more than one closing body tag',
    'content-after-closing-body': 'more of the page follows its closing body tag',
} as const;
const NOT_TEXT = 'it is not UTF-8 text, or it is larger than 2 MB';

/** `<RonzaWidget agentKey="pk_..." />`, with `channel` for Center stage and `scriptOrigin` when the line is not on cdn.ronza.ai. */
function widgetElement(values: InstallValues): string {
    const channel = values.channel === 'center' ? ' channel="center"' : '';
    const scriptOrigin = values.scriptOrigin === null ? '' : ` scriptOrigin="${values.scriptOrigin}"`;
    return `<RonzaWidget agentKey="${values.publicKey}"${channel}${scriptOrigin} />`;
}

/**
 * Plain HTML: the line in every page of the folder, at any depth. A page is a whole document (a doctype or an html
 * element, and a head or a body); a piece that a build puts into pages is not one. Never in a page a build wrote:
 * not in node_modules, the usual output folders or hidden folders, not in a page git ignores, and not at all in the
 * project of a static-site generator or an include tool, where the line belongs in a template.
 *
 * Named and left as they are: an AMP page, a page that holds a generator's template syntax, a page without one
 * closing body tag at its end, and the pages past the first 300. Named as groups: the pages a program wrote and says
 * so (their place is the generator's template), and sign-in, payment and administrator pages.
 */
function planHtml(folder: string, values: InstallValues, options: PlanOptions): RulePlan {
    const reading = readProject(folder);
    if (!reading.ok) return { kind: 'does-not-apply', why: reading.problem };
    const generator = staticSiteGenerator(reading.project);
    if (generator !== null) {
        return { kind: 'does-not-apply', why: `This is ${generator.phrase}: its pages are made from templates, and the line belongs in the layout or template every page shares.` };
    }
    const files = htmlPages(reading.project);
    if (files.length === 0) return { kind: 'does-not-apply', why: 'There is no .html page of the project\'s own in this folder.' };

    // A folder below with a package.json of its own is judged by that package.json. A project of another kind (a
    // React app, an Astro site) keeps its pages to itself, and is named once. One that only holds tooling (a style
    // compiler, a formatter) is part of this website, and its pages are plain pages like any others.
    const judged = new Map<string, SeparateProject | null>();
    function separateProjectHolding(file: string): SeparateProject | null {
        const parts = file.split('/');
        for (let depth = 1; depth < parts.length; depth += 1) {
            const below = parts.slice(0, depth).join('/');
            if (!judged.has(below)) {
                const kind = isFile(path.join(folder, below, 'package.json')) ? otherKindOfProject(path.join(folder, below)) : null;
                judged.set(below, kind === null ? null : { folder: below, ...kind });
            }
            const project = judged.get(below);
            if (project) return project;
        }
        return null;
    }

    const changes: FileChange[] = [];
    const leftOut: Array<{ path: string; why: string }> = [];
    const pastTheLimit: Array<{ path: string; why: string }> = [];
    const separateProjects = new Map<string, SeparateProject>();
    const notPicked: Array<{ path: string; why: string }> = [];
    const sensitivePages: SensitivePages = [];
    const generated = new Map<string, string[]>();
    let templates = 0;
    for (const file of files) {
        const separate = separateProjectHolding(file);
        const before = readText(path.join(folder, file));
        if (before === null) {
            if (separate === null) leftOut.push({ path: file, why: NOT_TEXT });
            continue;
        }
        if (!isAWholeDocument(before)) continue;
        if (separate !== null) {
            separateProjects.set(separate.folder, separate);
            continue;
        }
        if (isShownInAFrame(file)) {
            notPicked.push({ path: file, why: SHOWN_IN_A_FRAME });
            continue;
        }
        const generator = generatorOfPage(before);
        if (generator !== null) {
            generated.set(generator, [...(generated.get(generator) ?? []), file]);
            continue;
        }
        const sensitive = options.includeSensitivePages ? null : whySensitive(file, before);
        if (sensitive !== null) {
            sensitivePages.push({ path: file, why: sensitive });
            continue;
        }
        if (isAnAmpPage(before)) {
            leftOut.push({ path: file, why: 'an AMP page cannot carry this script' });
            continue;
        }
        if (isAGeneratorTemplate(before)) {
            templates += 1;
            leftOut.push({ path: file, why: 'it is a template of a site generator, not a plain page' });
            continue;
        }
        if (changes.length >= MOST_HTML_PAGES) {
            pastTheLimit.push({ path: file, why: `it is past the ${MOST_HTML_PAGES} pages the installer changes in one run` });
            continue;
        }
        const result = insertAboveClosingBody(before, values.line);
        if (result.ok) changes.push({ path: file, before, after: result.text });
        else leftOut.push({ path: file, why: WHY_NOT_ONE_BODY[result.reason] });
    }
    const separate = [...separateProjects.values()].sort((first, second) => first.folder.localeCompare(second.folder));
    const generatedPages = [...generated].map(([generator, pages]) => ({ generator, pages })).sort((first, second) => (second.pages.length - first.pages.length) || first.generator.localeCompare(second.generator));
    if (changes.length === 0) {
        const elsewhere = separate.map(whereASeparateProjectGoes).join(' ');
        if (leftOut.length === 0 && (generatedPages.length > 0 || sensitivePages.length > 0)) {
            // Nothing a person wrote is left to change: say what the pages are, and where the line belongs instead.
            const count = generatedPages.reduce((sum, group) => sum + group.pages.length, 0);
            const written = generatedPages.length === 0 ? '' : `${sensitivePages.length === 0 ? 'Every page here was' : `${count} page${count === 1 ? ' was' : 's were'}`} written by ${generatedPages.map((group) => group.generator).join(' and ')}${sensitivePages.length === 0 ? ` (${count} page${count === 1 ? '' : 's'})` : ''}, not by hand: change the generator's template instead.`;
            return { kind: 'does-not-apply', why: [written, sensitivePages.length === 0 ? '' : onlySensitivePages(sensitivePages), elsewhere].filter((part) => part !== '').join(' ') };
        }
        if (leftOut.length === 0) {
            if (separate.length > 0) return { kind: 'does-not-apply', why: `The pages here belong to separate projects. ${elsewhere}` };
            return { kind: 'does-not-apply', why: 'No .html file here is a whole page (a doctype or an html element, and a head or a body).' };
        }
        const named = leftOut.slice(0, 10).map((file) => `${file.path}: ${file.why}`).join('; ') + (leftOut.length > 10 ? `; and ${leftOut.length - 10} more` : '');
        if (templates === leftOut.length) {
            return { kind: 'does-not-apply', why: `The pages here are templates of a site generator, not plain pages: the line belongs in the layout every page shares (${named}).${elsewhere === '' ? '' : ` ${elsewhere}`}`, leftOut };
        }
        return { kind: 'does-not-apply', why: `No page can be edited safely (${named}).${elsewhere === '' ? '' : ` ${elsewhere}`}`, leftOut };
    }
    return {
        kind: 'changes', changes, packageName: null, leftOut: [...leftOut, ...pastTheLimit], notPicked, separateProjects: separate,
        ...(sensitivePages.length > 0 ? { sensitivePages } : {}),
        ...(generatedPages.length > 0 ? { generatedPages } : {}),
    };
}

const SCRIPT_TAG = /<script\b[^>]*>/gi;

function attributeOf(tag: string, name: string): string | null {
    const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
    return match ? (match[1] ?? match[2] ?? match[3]) : null;
}

/** The entry file of a Vite app: the one module script of index.html that names a file of the project. */
function viteEntryFile(folder: string): string | null {
    const indexPage = readText(path.join(folder, 'index.html'));
    if (indexPage === null) return null;
    const entries = new Set<string>();
    for (const [tag] of indexPage.matchAll(SCRIPT_TAG)) {
        const source = attributeOf(tag, 'src');
        if (attributeOf(tag, 'type')?.toLowerCase() !== 'module' || source === null || /^([a-z][a-z0-9+.-]*:)?\/\//i.test(source)) continue;
        const file = path.resolve(folder, source.replace(/^\/+/, '').split(/[?#]/)[0]);
        const insideTheProject = file.startsWith(path.resolve(folder) + path.sep);
        if (insideTheProject && /\.(tsx|jsx|js)$/.test(file) && isFile(file)) entries.add(path.relative(folder, file).split(path.sep).join('/'));
    }
    return entries.size === 1 ? [...entries][0] : null;
}

/** Folders an app keeps its screens in. A component elsewhere (`components/ui/card.tsx`) is a piece of a screen, not one. */
const SCREEN_FOLDERS = new Set(['pages', 'routes', 'views', 'screens']);

/**
 * The screens of a React app that are sign-in, payment or administrator screens, by the rule of `sensitive.ts`
 * (a name that leaves no doubt, or a password or payment field in the file). Only files that are screens count:
 * components (`.tsx`, `.jsx`) in a folder of screens under `src`, and not in a `components` folder below it. Data
 * and helpers beside a screen (`data.ts`) and components of screens (`card-header.tsx`) are not screens.
 */
function sensitiveScreensOfReact(folder: string): string[] {
    return listFiles(folder, 'src', { depth: 8, keep: (name) => /\.(tsx|jsx)$/.test(name) && !/\.(test|spec|stories)\.[jt]sx$/.test(name), atMost: 3000 }).filter((file) => {
        const names = file.split('/');
        const screens = names.findIndex((name) => SCREEN_FOLDERS.has(name));
        if (screens === -1 || screens === names.length - 1 || names.slice(screens + 1, -1).includes('components')) return false;
        return whySensitive(names.slice(screens + 1).join('/'), readText(path.join(folder, file))) !== null;
    });
}

/** The same for a Next.js app: the page files of its app folder, by the route they are in or by what the page file holds. */
function sensitiveScreensOfNext(folder: string): string[] {
    const appFolder = nextAppFolder(folder);
    if (appFolder === null) return [];
    return listFiles(folder, appFolder, { depth: 10, keep: (name) => /^page\.(tsx|jsx|js|ts|mdx|md)$/.test(name), atMost: 3000 })
        .filter((file) => whySensitive(file.slice(appFolder.length + 1), readText(path.join(folder, file))) !== null);
}

/** Vite and React: the package, and the widget rendered once in the entry file, beside the root component. */
function planReactVite(folder: string, values: InstallValues): RulePlan {
    const entryFile = viteEntryFile(folder);
    if (entryFile === null) return { kind: 'does-not-apply', why: 'index.html does not name exactly one module script (.tsx, .jsx or .js) of this project.' };
    const before = readText(path.join(folder, entryFile));
    if (before === null) return { kind: 'does-not-apply', why: `${entryFile}: ${NOT_TEXT}.` };
    const result = addWidgetToEntry(before, { fileName: entryFile, widgetElement: widgetElement(values) });
    if (!result.ok) {
        const why = {
            'not-readable-as-code': 'could not be read as code',
            'no-render-call': 'does not call render(...) with JSX',
            'several-render-calls': 'calls render(...) more than once',
        }[result.reason];
        return { kind: 'does-not-apply', why: `${entryFile} ${why}.` };
    }
    const sensitiveScreens = sensitiveScreensOfReact(folder);
    return {
        kind: 'changes', changes: [{ path: entryFile, before, after: result.text }], packageName: REACT_PACKAGE, leftOut: [], notPicked: [], separateProjects: [],
        ...(sensitiveScreens.length > 0 ? { sensitiveScreens } : {}),
    };
}

/** What one root layout of a Next.js app becomes: the layout with the component in it, and the new component beside it. */
function nextLayoutChange(folder: string, layout: string, source: string, values: InstallValues): { ok: true; changes: FileChange[] } | { ok: false; why: string } {
    const layoutFolder = path.posix.dirname(layout);
    const taken = ['tsx', 'jsx', 'ts', 'js'].map((extension) => `${layoutFolder}/ronza-chat.${extension}`).find((file) => isFile(path.join(folder, file)));
    if (taken) return { ok: false, why: `${taken} is already there` };
    const result = addChatToLayout(source, { fileName: layout });
    if (!result.ok) {
        return {
            ok: false,
            why: {
                'not-readable-as-code': 'it could not be read as code',
                'no-body-element': 'it renders no body element of its own: the body comes from another component',
                'several-body-elements': 'it has more than one body element',
                'body-closes-itself': 'it has a body element that closes itself, with nothing inside to add to',
            }[result.reason],
        };
    }
    const componentFile = `${layoutFolder}/ronza-chat.${layout.endsWith('.tsx') || layout.endsWith('.ts') ? 'tsx' : 'jsx'}`;
    return {
        ok: true,
        changes: [
            { path: layout, before: source, after: result.text },
            { path: componentFile, before: null, after: chatComponentSource({ widgetElement: widgetElement(values), style: styleOfSource(source) }) },
        ],
    };
}

/**
 * Next.js with an app folder: the package, a new client component beside the root layout, rendered as the last
 * child of its `<body>` element. The root layout is the layout file that renders the `<html>` element, in whatever folder of the app
 * it is (`app/layout`, `app/[locale]/layout`, a route group). An app whose route groups have a root layout each has
 * several: they are named, and a person says which. When the layouts that are changed are not above every page of
 * the app, the plan says which parts get the agent and which do not (`partsOfANextApp`), and the sign-in and
 * administrator screens it names are those below a changed layout only.
 */
function planNext(folder: string, values: InstallValues, chosen: readonly string[] | undefined, options: PlanOptions): RulePlan {
    if (nextAppFolder(folder) === null) return { kind: 'does-not-apply', why: 'There is no app folder (app or src/app).' };
    const rootLayouts: Array<{ layout: string; source: string }> = [];
    for (const layout of nextLayouts(folder)) {
        const source = readText(path.join(folder, layout));
        if (source !== null && rendersTheHtmlElement(source, layout)) rootLayouts.push({ layout, source });
    }
    if (rootLayouts.length === 0) return { kind: 'does-not-apply', why: 'No layout file under the app folder renders the html element.' };

    const editable = new Map<string, FileChange[]>();
    const leftOut: Array<{ path: string; why: string }> = [];
    for (const { layout, source } of rootLayouts) {
        const change = nextLayoutChange(folder, layout, source, values);
        if (change.ok) editable.set(layout, change.changes);
        else leftOut.push({ path: layout, why: change.why });
    }
    if (editable.size === 0) {
        return { kind: 'does-not-apply', why: leftOut.map((file) => `${file.path}: ${file.why}`).join('; ').replace(/^(\S+): it /, '$1 ').concat('.') };
    }
    let toEdit = [...editable.keys()];
    if (toEdit.length > 1) {
        if (chosen === undefined) {
            return { kind: 'choose', what: 'More than one layout under the app folder renders the html element (route groups with a root layout each).', candidates: toEdit };
        }
        toEdit = toEdit.filter((layout) => chosen.includes(layout));
        if (toEdit.length === 0) return { kind: 'does-not-apply', why: 'None of the root layouts was chosen.' };
    }
    // The agent is rendered in the layouts that are changed, so it is on the pages below them and on no other:
    // a screen under another root layout is not one "the agent will be on too".
    const partsOfTheApp = partsOfANextApp(folder, toEdit);
    const sensitiveScreens = sensitiveScreensOfNext(folder).filter((screen) => toEdit.some((layout) => isBelow(screen, layout)));
    // A root layout that holds a sign-in form, itself or in a component it renders, puts it on every page: said, and asked about.
    const follower = followerOfImports(folder);
    const forms = options.includeSensitivePages ? [] : formsIn(toEdit, 'layout', (layout) => formHeldByComponents(layout, follower, false));
    return {
        kind: 'changes', changes: toEdit.flatMap((layout) => editable.get(layout) ?? []), packageName: REACT_PACKAGE, leftOut, notPicked: [], separateProjects: [],
        ...(sensitiveScreens.length > 0 ? { sensitiveScreens } : {}),
        ...(forms.length > 0 ? { formsInSharedFiles: forms } : {}),
        ...(partsOfTheApp === null ? {} : { partsOfTheApp }),
    };
}

/** True for a file in the folder of a layout, or in a folder below it: the layout is rendered around it. */
function isBelow(file: string, layout: string): boolean {
    return file.startsWith(`${path.posix.dirname(layout)}/`);
}

/**
 * Which parts of a Next.js app get the agent when the layouts that are changed are not above every page: null when
 * they are, which is the usual app with one root layout. A part is a folder with a root layout of its own; its
 * pages are the `page` files below it. The pages that are below no changed layout are grouped by the topmost layout
 * above them, which is their root layout (a route group's own, a layout that was not chosen, or one that a package
 * renders the html element for).
 */
function partsOfANextApp(folder: string, changedLayouts: readonly string[]): PartsOfTheApp | null {
    const appFolder = nextAppFolder(folder);
    if (appFolder === null) return null;
    const pages = listFiles(folder, appFolder, { depth: 10, keep: (name) => /^page\.(tsx|jsx|js|ts|mdx|md)$/.test(name), atMost: 3000 });
    const outside = pages.filter((page) => !changedLayouts.some((layout) => isBelow(page, layout)));
    if (outside.length === 0) return null;
    // Shortest path first: the topmost layout above a page is the first one found.
    const layouts = nextLayouts(folder).sort((first, second) => (first.split('/').length - second.split('/').length) || first.localeCompare(second));
    const groups = new Map<string, { folder: string; pages: number; rootLayout: string | null }>();
    for (const page of outside) {
        const rootLayout = layouts.find((layout) => isBelow(page, layout)) ?? null;
        const partFolder = path.posix.dirname(rootLayout ?? page);
        const group = groups.get(partFolder) ?? { folder: partFolder, pages: 0, rootLayout };
        group.pages += 1;
        groups.set(partFolder, group);
    }
    return {
        withTheAgent: changedLayouts.map((layout) => ({ folder: path.posix.dirname(layout), pages: pages.filter((page) => isBelow(page, layout)).length })),
        withoutIt: [...groups.values()].sort((first, second) => first.folder.localeCompare(second.folder)),
    };
}

const ASTRO_IMPORT = /\bimport\s+(?:[\w$*{}\s,]+\s+from\s+)?['"]([^'"]+\.astro)['"]/g;

/** The `.astro` file an import names, among the files that exist: a relative path, or one from `src` behind an alias (`@/`, `~/`, `@layouts/`). */
function importedAstroFile(fromFile: string, target: string, files: ReadonlySet<string>): string | null {
    const candidates = target.startsWith('.')
        ? [path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), target))]
        : [target.replace(/^[@~]\/?/, 'src/'), target.replace(/^\/+/, ''), `src/${target.replace(/^\/+/, '')}`];
    return candidates.find((candidate) => files.has(candidate)) ?? null;
}

/**
 * Astro: the line, once, in every `.astro` file under `src` that has a body of its own. Such a file is a document,
 * whatever folder it is in: a layout, a page that writes its own `<html>`, or a component that holds a whole page
 * for other pages to render. A page that only uses a layout or such a component has no body and is not touched.
 * `is:inline` is how Astro's documentation loads a script from another website: the tag is written as it is, and
 * Astro does not process or bundle it.
 *
 * Left alone and named: a document shown inside a frame; a sign-in, payment or administrator page that is a
 * document itself; and a document that mostly such pages use (the pages under `src/pages` that import it, directly
 * or through another file). A project of another kind in a folder below is named, and its files are not changed.
 * A layout that holds a sign-in form, itself or in a component it renders (followed through the project's imports),
 * is changed, said and asked about.
 */
function planAstro(folder: string, values: InstallValues, options: PlanOptions): RulePlan {
    const line = `<script is:inline async src="${values.scriptAddress}"></script>`;
    const separateProjects = separateProjectsBelow(folder);
    const files = listFiles(folder, 'src', { depth: 8, keep: (name) => name.endsWith('.astro'), atMost: 5000 })
        .filter((file) => !separateProjects.some((project) => file.startsWith(`${project.folder}/`)));
    if (files.length === 0) return { kind: 'does-not-apply', why: 'There is no .astro file under src.' };

    const known = new Set(files);
    const sources = new Map<string, string>();
    const imports = new Map<string, string[]>();
    for (const file of files) {
        const text = readText(path.join(folder, file));
        if (text === null) continue;
        sources.set(file, text);
        imports.set(file, [...text.matchAll(ASTRO_IMPORT)].flatMap((match) => importedAstroFile(file, match[1], known) ?? []));
    }
    // Which pages end up in each file: every page under src/pages, followed through what it imports.
    const pagesOf = new Map<string, string[]>();
    for (const page of files.filter((file) => file.startsWith('src/pages/'))) {
        const reached = new Set<string>([page]);
        const toVisit = [page];
        for (let next = toVisit.pop(); next !== undefined; next = toVisit.pop()) {
            for (const imported of imports.get(next) ?? []) {
                if (reached.has(imported)) continue;
                reached.add(imported);
                toVisit.push(imported);
            }
        }
        for (const file of reached) pagesOf.set(file, [...(pagesOf.get(file) ?? []), page]);
    }

    const changes: FileChange[] = [];
    const leftOut: Array<{ path: string; why: string }> = [];
    const notPicked: Array<{ path: string; why: string }> = [];
    const sensitivePages: SensitivePages = [];
    const sharedWithSensitive: SharedWithSensitive = [];
    const forms: FormInASharedFile[] = [];
    // The components a layout renders (`.astro`, or a framework's), for the form one of them may hold.
    const follower = followerOfImports(folder);
    const isSensitive = (page: string) => !options.includeSensitivePages && whySensitive(page, sources.get(page) ?? null) !== null;
    for (const file of files) {
        const before = sources.get(file);
        if (before === undefined) {
            leftOut.push({ path: file, why: NOT_TEXT });
            continue;
        }
        if (!hasABodyOfItsOwn(before, { astro: true })) continue;
        if (isShownInAFrame(file)) {
            notPicked.push({ path: file, why: SHOWN_IN_A_FRAME });
            continue;
        }
        const itsPages = pagesOf.get(file) ?? [];
        const sensitive = itsPages.filter(isSensitive);
        // A page that is a document itself is judged like any page. A document that other pages use (a layout) is
        // left alone for its name or for the pages that use it, never for a form it holds: that form is on
        // ordinary pages, and is said and asked about instead.
        const isShared = !file.startsWith('src/pages/') || itsPages.some((page) => page !== file);
        const mostly = sensitive.length * 2 > itsPages.length ? MOSTLY_SENSITIVE_PAGES : null;
        const why = options.includeSensitivePages ? null : (isShared ? whySensitiveByName(file) : whySensitive(file, before)) ?? mostly;
        if (why !== null) {
            sensitivePages.push({ path: file, why });
            continue;
        }
        const result = insertAboveClosingBody(before, line, { astro: true });
        if (!result.ok) {
            leftOut.push({ path: file, why: WHY_NOT_ONE_BODY[result.reason] });
            continue;
        }
        changes.push({ path: file, before, after: result.text });
        if (sensitive.length > 0) sharedWithSensitive.push({ file, sensitive, of: itsPages.length });
        if (isShared && !options.includeSensitivePages) forms.push(...formsIn([file], 'layout', (layout) => formHeldByComponents(layout, follower, true)));
    }
    if (changes.length === 0) {
        if (leftOut.length === 0) return { kind: 'does-not-apply', why: sensitivePages.length > 0 ? onlySensitivePages(sensitivePages) : 'No file has a body tag of its own.' };
        const named = leftOut.map((file) => `${file.path}: ${file.why}`).join('; ');
        return { kind: 'does-not-apply', why: `No page can be edited safely (${named}).` };
    }
    return {
        kind: 'changes', changes, packageName: null, leftOut, notPicked, separateProjects,
        ...(sensitivePages.length > 0 ? { sensitivePages } : {}),
        ...(sharedWithSensitive.length > 0 ? { sharedWithSensitive } : {}),
        ...(forms.length > 0 ? { formsInSharedFiles: forms } : {}),
    };
}

/** The project file a Pug `extends` names, among the templates that exist. */
function extendedTemplate(fromFile: string, target: string, templates: ReadonlySet<string>): string | null {
    const withExtension = /\.(pug|jade)$/.test(target) ? target : `${target}.pug`;
    // An absolute target is read from Express's views folder (Pug's basedir), which is `views` unless set otherwise.
    const bases = target.startsWith('/') ? ['views', '.'] : [path.posix.dirname(fromFile)];
    for (const base of bases) {
        const candidate = path.posix.normalize(path.posix.join(base, withExtension.replace(/^\/+/, '')));
        if (templates.has(candidate)) return candidate;
    }
    return null;
}

/** The project file a Pug `include` names, among the templates that exist. Null for a file that is not a Pug template. */
function includedPartial(fromFile: string, target: string, templates: ReadonlySet<string>): string | null {
    if (/\.[A-Za-z0-9]+$/.test(target) && !target.endsWith('.pug')) return null;
    return extendedTemplate(fromFile, target, templates);
}

/** A partial carries the line for the website when at least this share of the pages include it, and at least this many pages. */
const SHARE_OF_PAGES_FOR_ONE_PLACE = 0.6;
const FEWEST_PAGES_FOR_ONE_PLACE = 5;
/** With this many templates or fewer beside a project of another kind, the templates may be a side matter and that project the website. */
const FEWEST_TEMPLATES_OF_A_WEBSITE = 3;

/**
 * Express and Pug. The line goes where the pages already share their scripts, in this order:
 *
 * 1. A layout. When at least 60% of the pages are templates that extend a layout, the script is the last child of
 *    `body` in that layout (several layouts: a person chooses), and a page with a body of its own gets it too.
 * 2. A shared partial. Otherwise, when one partial is included at the end of the body by at least 60% of the
 *    templates that have a body, and by at least 5 of them, the script is ONE line at the end of that partial. The
 *    pages it does not reach are named in groups: those of each other shared partial (a person is asked about
 *    each), and those that include none (left for a person to decide). This is the old, large website: every page
 *    with its own html and body, no layout, and a partial of scripts at the end of each.
 * 3. Each page. Otherwise every layout and every page with a body gets the script, as documents of their own.
 *
 * 60% is a clear majority: one place then carries the website, and what is left is a group a person can judge. Five
 * pages keeps a partial that two or three pages happen to share from being taken for the website's one.
 *
 * Sign-in, payment and administrator pages (`sensitive.ts`) are never in the plan unless that is asked for. A page
 * of that kind with a body of its own is left alone and named. A layout or a partial that mostly such pages use
 * (more than half), and a partial whose own name is one of those words, is not offered at all, not even as a
 * question. A layout or partial that a few such pages share with the rest is used, and the plan names those pages.
 * A layout or partial that holds a sign-in form, itself or in a file it includes (a header with a login box), is
 * used too: its pages are ordinary pages. The plan says where the form is, and a person is asked about it. A form
 * in a mixin counts where the mixin is called, not where it is defined.
 *
 * Left alone and named in every case: an email (by its folder or name), a page shown inside a frame, and a layout
 * that nothing extends. A project of another kind in a folder below (an app with its own package.json) is named and
 * its templates are not this website's; when this project has three templates or fewer beside one, the website may
 * be that project, and the plan says so for a person to decide.
 */
function planExpressPug(folder: string, values: InstallValues, chosen: readonly string[] | undefined, options: PlanOptions): RulePlan {
    const scriptLine = `script(async src="${values.scriptAddress}")`;
    const includeSensitive = options.includeSensitivePages === true;
    const separateProjects = separateProjectsBelow(folder);
    const templates = listFiles(folder, '.', { depth: 6, keep: (name) => name.endsWith('.pug'), atMost: 2000 })
        .filter((template) => !separateProjects.some((project) => template.startsWith(`${project.folder}/`)));
    const known = new Set(templates);
    const sources = new Map<string, string>();
    const extended = new Set<string>();
    const layoutsOf = new Map<string, string[]>();
    let pagesFromALayout = 0;
    for (const template of templates) {
        const text = readText(path.join(folder, template));
        if (text === null) continue;
        sources.set(template, text);
        for (const target of pugExtendsTargets(text)) {
            const layout = extendedTemplate(template, target, known);
            if (layout !== null) {
                extended.add(layout);
                layoutsOf.set(template, [...(layoutsOf.get(template) ?? []), layout]);
                pagesFromALayout += 1;
            }
        }
    }
    const withBody = templates.filter((template) => sources.has(template) && countPugBodies(sources.get(template) ?? '') > 0);
    if (withBody.length === 0) return { kind: 'does-not-apply', why: 'No .pug template has a body tag.' };
    const otherWebsite = separateProjects.find((project) => !project.notAWebsite);
    const websiteMayBe = otherWebsite !== undefined && templates.length <= FEWEST_TEMPLATES_OF_A_WEBSITE ? { websiteMayBe: { ...otherWebsite, templates: templates.length } } : {};

    // The pages that end up in each layout: every template that nothing extends, followed up through what it extends.
    const pagesOfLayout = new Map<string, string[]>();
    for (const template of templates.filter((candidate) => !extended.has(candidate) && layoutsOf.has(candidate))) {
        const reached = new Set<string>();
        const toVisit = [...(layoutsOf.get(template) ?? [])];
        for (let next = toVisit.pop(); next !== undefined; next = toVisit.pop()) {
            if (reached.has(next)) continue;
            reached.add(next);
            toVisit.push(...(layoutsOf.get(next) ?? []));
        }
        for (const layout of reached) pagesOfLayout.set(layout, [...(pagesOfLayout.get(layout) ?? []), template]);
    }

    const notPicked: Array<{ path: string; why: string }> = [];
    const allLayouts: string[] = [];
    const allPages: string[] = [];
    for (const template of withBody) {
        const source = sources.get(template) ?? '';
        if (/e?mail|newsletter/i.test(template)) notPicked.push({ path: template, why: 'it is an email, not a page of the website' });
        else if (isShownInAFrame(template)) notPicked.push({ path: template, why: SHOWN_IN_A_FRAME });
        else if (extended.has(template)) allLayouts.push(template);
        else if (pugExtendsTargets(source).length === 0 && declaresPugBlocks(source)) notPicked.push({ path: template, why: 'no other template extends it' });
        else allPages.push(template);
    }

    // Sign-in, payment and administrator pages, and the layouts that are mostly theirs, are set apart first.
    // A page is one by its name or by what is in it; a layout also when most of the pages that reach it are.
    const reasons = new Map<string, string | null>();
    function whyOf(template: string): string | null {
        if (includeSensitive) return null;
        if (!reasons.has(template)) reasons.set(template, whySensitive(template, sources.get(template) ?? null));
        return reasons.get(template) ?? null;
    }
    const isSensitive = (template: string) => whyOf(template) !== null;
    const areMostlySensitive = (those: readonly string[]) => !includeSensitive && those.filter(isSensitive).length * 2 > those.length;
    // A layout is left alone for its name or for the pages that reach it, never for a form it holds: a login box in
    // the header of every page does not make those pages sign-in pages. That form is said, and asked about.
    const whyOfLayout = (layout: string) => (includeSensitive ? null : whySensitiveByName(layout) ?? (areMostlySensitive(pagesOfLayout.get(layout) ?? []) ? MOSTLY_SENSITIVE_PAGES : null));
    // A layout or a partial holds a form that is in a file it includes too (a header with a login box), through
    // however many includes; a form in a mixin, only when the mixin is called there.
    const includesOf = (file: string) => pugIncludeTargets(sources.get(file) ?? '').flatMap((target) => includedPartial(file, target, known) ?? []);
    const formsInShared = (files: readonly string[], kind: FormInASharedFile['kind']) => (includeSensitive ? [] : formsIn(files, kind, (file) => formHeldByPug(file, (template) => sources.get(template), includesOf)));
    const whyOfDocument = (template: string) => (allLayouts.includes(template) ? whyOfLayout(template) : whyOf(template));
    const layouts = allLayouts.filter((layout) => whyOfLayout(layout) === null);
    const pages = allPages.filter((page) => !isSensitive(page));
    const sensitiveDocuments: SensitivePages = [...allLayouts, ...allPages].sort().flatMap((template) => {
        const why = whyOfDocument(template);
        return why === null ? [] : [{ path: template, why }];
    });
    const sensitiveOfLayout = (layout: string) => (pagesOfLayout.get(layout) ?? []).filter(isSensitive);

    // 1. Do most pages come from a layout? Then the layouts carry the website, as before.
    const layoutsCarryTheWebsite = allLayouts.length > 0 && pagesFromALayout >= SHARE_OF_PAGES_FOR_ONE_PLACE * (allPages.length + pagesFromALayout);

    // 2. Otherwise: which partial do the templates with a body include at the end of it?
    const documents = [...allLayouts, ...allPages].sort();
    const includers = new Map<string, string[]>();
    for (const template of documents) {
        const included = new Set(includesAtTheEndOfBody(sources.get(template) ?? '').flatMap((target) => includedPartial(template, target, known) ?? []));
        for (const partial of included) includers.set(partial, [...(includers.get(partial) ?? []), template]);
    }
    const byPages = [...includers].sort((first, second) => (second[1].length - first[1].length) || first[0].localeCompare(second[0]));
    const isTheirs = (partialPages: readonly string[]) => areMostlySensitive(partialPages);
    const most = byPages.find(([, partialPages]) => !isTheirs(partialPages));
    let bestSharedPlace: SharedPlace | undefined;
    let sharedPlaceRefused: string | undefined;
    if (!layoutsCarryTheWebsite && most) {
        const [partial, itsPages] = most;
        const place: SharedPlace = { file: partial, pages: itsPages.length, of: documents.length };
        const carriesTheWebsite = itsPages.length >= FEWEST_PAGES_FOR_ONE_PLACE && itsPages.length >= SHARE_OF_PAGES_FOR_ONE_PLACE * documents.length;
        const before = sources.get(partial) ?? '';
        const appended = appendToPugPartial(before, scriptLine);
        if (carriesTheWebsite && appended.ok) {
            const changes: FileChange[] = [{ path: partial, before, after: appended.text }];
            const sharedWithSensitive: SharedWithSensitive = [];
            const sensitiveInIt = itsPages.filter(isSensitive);
            if (sensitiveInIt.length > 0) sharedWithSensitive.push({ file: partial, sensitive: sensitiveInIt, of: itsPages.length });
            // The pages the partial does not reach, each in the group of the shared partial it includes most. A
            // partial of sign-in or administrator pages is no group: it is never offered.
            const covered = new Set(itsPages);
            // (A partial is judged by its pages and by its own name; what is in it is scripts, not a page.)
            const mayBeOffered = ([other, otherPages]: [string, string[]]) => other !== partial && otherPages.length >= 2 && !isTheirs(otherPages)
                && (includeSensitive || whySensitiveByName(other) === null);
            const groups = new Map<string, string[]>();
            const sensitiveOfGroup = new Map<string, string[]>();
            const withNone: string[] = [];
            const sensitivePages: SensitivePages = [];
            for (const template of documents.filter((document) => !covered.has(document))) {
                const shared = byPages.find((entry) => mayBeOffered(entry) && entry[1].includes(template));
                const why = whyOfDocument(template);
                if (why !== null && shared && chosen?.includes(shared[0])) sensitiveOfGroup.set(shared[0], [...(sensitiveOfGroup.get(shared[0]) ?? []), template]);
                else if (why !== null) sensitivePages.push({ path: template, why });
                else if (shared) groups.set(shared[0], [...(groups.get(shared[0]) ?? []), template]);
                else withNone.push(template);
            }
            const otherPlaces: Array<{ partial: string | null; pages: string[]; canAdd: boolean }> = [];
            for (const [other, otherPages] of [...groups].sort((first, second) => (second[1].length - first[1].length) || first[0].localeCompare(second[0]))) {
                const otherBefore = sources.get(other) ?? '';
                const otherAppended = appendToPugPartial(otherBefore, scriptLine);
                if (otherAppended.ok && chosen?.includes(other)) {
                    changes.push({ path: other, before: otherBefore, after: otherAppended.text });
                    const sensitiveInOther = sensitiveOfGroup.get(other) ?? [];
                    if (sensitiveInOther.length > 0) sharedWithSensitive.push({ file: other, sensitive: sensitiveInOther, of: otherPages.length + sensitiveInOther.length });
                } else {
                    otherPlaces.push({ partial: other, pages: otherPages, canAdd: otherAppended.ok });
                    for (const template of sensitiveOfGroup.get(other) ?? []) sensitivePages.push({ path: template, why: whyOfDocument(template) ?? MOSTLY_SENSITIVE_PAGES });
                }
            }
            if (withNone.length > 0) otherPlaces.push({ partial: null, pages: withNone, canAdd: false });
            changes.sort((first, second) => first.path.localeCompare(second.path));
            const forms = formsInShared(changes.map((change) => change.path), 'partial');
            return {
                kind: 'changes', changes, packageName: null, leftOut: [], notPicked, separateProjects, sharedPlace: place, otherPlaces,
                ...(forms.length > 0 ? { formsInSharedFiles: forms } : {}),
                ...(sensitivePages.length > 0 ? { sensitivePages: sensitivePages.sort((first, second) => first.path.localeCompare(second.path)) } : {}),
                ...(sharedWithSensitive.length > 0 ? { sharedWithSensitive } : {}),
                ...websiteMayBe,
            };
        }
        if (carriesTheWebsite && !appended.ok) {
            sharedPlaceRefused = `${partial}, which ${itsPages.length} of your ${documents.length} pages include, ${appended.reason === 'empty' ? 'is empty' : 'ends inside a block of text'}, so the line cannot be added at its end.`;
        } else if (itsPages.length >= 2) {
            bestSharedPlace = place;
        }
    }

    // 1 and 3. What each layout and each page would become. One that cannot be edited safely is left out, and named.
    const editable = new Map<string, FileChange>();
    const leftOut: Array<{ path: string; why: string }> = [];
    for (const template of [...layouts, ...pages]) {
        const before = sources.get(template) ?? '';
        const result = addScriptToPugBody(before, scriptLine);
        if (result.ok) {
            editable.set(template, { path: template, before, after: result.text });
        } else {
            leftOut.push({
                path: template,
                why: { 'no-body': 'it has no body tag', 'several-bodies': 'it has more than one body tag', 'body-line-has-content': 'something follows body on the same line' }[result.reason],
            });
        }
    }
    if (editable.size === 0) {
        if (leftOut.length === 0 && sensitiveDocuments.length > 0) return { kind: 'does-not-apply', why: onlySensitivePages(sensitiveDocuments) };
        const named = [...leftOut, ...notPicked].map((file) => `${file.path}: ${file.why}`).join('; ');
        return { kind: 'does-not-apply', why: `No template can be edited safely (${named}).` };
    }

    // Several layouts: a person says which. The pages of their own get the line whatever the answer.
    let layoutsToEdit = layouts.filter((layout) => editable.has(layout));
    if (layoutsToEdit.length > 1) {
        if (chosen === undefined) return { kind: 'choose', what: 'More than one Pug layout has a body tag.', candidates: layoutsToEdit };
        layoutsToEdit = layoutsToEdit.filter((candidate) => chosen.includes(candidate));
        if (layoutsToEdit.length === 0 && !pages.some((page) => editable.has(page))) return { kind: 'does-not-apply', why: 'None of the layouts was chosen.' };
    }
    const toEdit = [...layoutsToEdit, ...pages.filter((page) => editable.has(page))].sort();
    const formsOfLayouts = formsInShared(layoutsToEdit, 'layout');
    const sharedWithSensitive: SharedWithSensitive = layoutsToEdit.flatMap((layout) => {
        const sensitive = sensitiveOfLayout(layout);
        return sensitive.length > 0 ? [{ file: layout, sensitive, of: (pagesOfLayout.get(layout) ?? []).length }] : [];
    });
    return {
        kind: 'changes',
        changes: toEdit.flatMap((template) => editable.get(template) ?? []),
        packageName: null,
        leftOut,
        notPicked,
        separateProjects,
        ...(bestSharedPlace ? { bestSharedPlace } : {}),
        ...(sharedPlaceRefused ? { sharedPlaceRefused } : {}),
        ...(sensitiveDocuments.length > 0 ? { sensitivePages: sensitiveDocuments } : {}),
        ...(sharedWithSensitive.length > 0 ? { sharedWithSensitive } : {}),
        ...(formsOfLayouts.length > 0 ? { formsInSharedFiles: formsOfLayouts } : {}),
        ...websiteMayBe,
    };
}

/**
 * Works out the change of one rule for the project in `folder`. `chosen` answers an earlier `choose`, and names the
 * other shared places a person said yes to.
 */
export function planRule(rule: RuleName, folder: string, values: InstallValues, chosen?: readonly string[], options: PlanOptions = {}): RulePlan {
    switch (rule) {
        case 'html': return planHtml(folder, values, options);
        case 'react-vite': return planReactVite(folder, values);
        case 'nextjs': return planNext(folder, values, chosen, options);
        case 'astro': return planAstro(folder, values, options);
        case 'express-pug': return planExpressPug(folder, values, chosen, options);
    }
}
