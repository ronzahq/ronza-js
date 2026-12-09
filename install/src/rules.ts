import path from 'node:path';
import { isFile, listFiles, readText } from './files.ts';
import type { InstallValues } from './install-values.ts';
import { addChatToLayout, addWidgetToEntry, chatComponentSource, rendersTheHtmlElement, styleOfSource } from './jsx.ts';
import { hasABodyOfItsOwn, insertAboveClosingBody, isAGeneratorTemplate, isAnAmpPage, isAWholeDocument, type ClosingBodyOptions } from './markup.ts';
import { htmlPages, MOST_HTML_PAGES, nextAppFolder, nextLayouts, otherKindOfProject, readProject, staticSiteGenerator, type RuleName } from './project.ts';
import { addScriptToPugBody, countPugBodies, declaresPugBlocks, pugExtendsTargets } from './pug.ts';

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
        readonly separateProjects: ReadonlyArray<{ readonly folder: string; readonly what: string }>;
    }
    /** Several places fit and the rule cannot tell which is right: a person chooses. */
    | { readonly kind: 'choose'; readonly what: string; readonly candidates: readonly string[] }
    | { readonly kind: 'does-not-apply'; readonly why: string };

const REACT_PACKAGE = '@ronza.ai/react';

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
 * The line above the closing body tag of each of `files`. Only a file with a body of its own is a page; a page
 * without exactly one closing body tag at its end is left out, and named.
 */
function lineInEachPage(folder: string, files: readonly string[], line: string, options: ClosingBodyOptions = {}): RulePlan {
    const changes: FileChange[] = [];
    const leftOut: Array<{ path: string; why: string }> = [];
    for (const file of files) {
        const before = readText(path.join(folder, file));
        if (before === null) {
            leftOut.push({ path: file, why: NOT_TEXT });
            continue;
        }
        if (!hasABodyOfItsOwn(before, options)) continue;
        const result = insertAboveClosingBody(before, line, options);
        if (result.ok) changes.push({ path: file, before, after: result.text });
        else leftOut.push({ path: file, why: WHY_NOT_ONE_BODY[result.reason] });
    }
    if (changes.length === 0) {
        if (leftOut.length === 0) return { kind: 'does-not-apply', why: 'No file has a body tag of its own.' };
        const named = leftOut.map((file) => `${file.path}: ${file.why}`).join('; ');
        return { kind: 'does-not-apply', why: `No page can be edited safely (${named}).` };
    }
    return { kind: 'changes', changes, packageName: null, leftOut, notPicked: [], separateProjects: [] };
}

/**
 * Plain HTML: the line in every page of the folder, at any depth. A page is a whole document (a doctype or an html
 * element, and a head or a body); a piece that a build puts into pages is not one. Never in a page a build wrote:
 * not in node_modules, the usual output folders or hidden folders, not in a page git ignores, and not at all in the
 * project of a static-site generator or an include tool, where the line belongs in a template.
 *
 * Named and left as they are: an AMP page, a page that holds a generator's template syntax, a page without one
 * closing body tag at its end, and the pages past the first 300.
 */
function planHtml(folder: string, values: InstallValues): RulePlan {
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
    const judged = new Map<string, string | null>();
    function separateProjectHolding(file: string): { folder: string; what: string } | null {
        const parts = file.split('/');
        for (let depth = 1; depth < parts.length; depth += 1) {
            const below = parts.slice(0, depth).join('/');
            if (!judged.has(below)) judged.set(below, isFile(path.join(folder, below, 'package.json')) ? otherKindOfProject(path.join(folder, below)) : null);
            const phrase = judged.get(below);
            if (phrase) return { folder: below, what: `a separate ${phrase.replace(/^an? /, '')}` };
        }
        return null;
    }

    const changes: FileChange[] = [];
    const leftOut: Array<{ path: string; why: string }> = [];
    const pastTheLimit: Array<{ path: string; why: string }> = [];
    const separateProjects = new Map<string, string>();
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
            separateProjects.set(separate.folder, separate.what);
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
    const separate = [...separateProjects].map(([below, what]) => ({ folder: below, what })).sort((first, second) => first.folder.localeCompare(second.folder));
    if (changes.length === 0) {
        const elsewhere = separate.map((project) => `${project.folder}: ${project.what}; run the installer in that folder.`).join(' ');
        if (leftOut.length === 0) {
            if (separate.length > 0) return { kind: 'does-not-apply', why: `The pages here belong to separate projects. ${elsewhere}` };
            return { kind: 'does-not-apply', why: 'No .html file here is a whole page (a doctype or an html element, and a head or a body).' };
        }
        const named = leftOut.slice(0, 10).map((file) => `${file.path}: ${file.why}`).join('; ') + (leftOut.length > 10 ? `; and ${leftOut.length - 10} more` : '');
        if (templates === leftOut.length) {
            return { kind: 'does-not-apply', why: `The pages here are templates of a site generator, not plain pages: the line belongs in the layout every page shares (${named}).${elsewhere === '' ? '' : ` ${elsewhere}`}` };
        }
        return { kind: 'does-not-apply', why: `No page can be edited safely (${named}).${elsewhere === '' ? '' : ` ${elsewhere}`}` };
    }
    return { kind: 'changes', changes, packageName: null, leftOut: [...leftOut, ...pastTheLimit], notPicked: [], separateProjects: separate };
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
    return { kind: 'changes', changes: [{ path: entryFile, before, after: result.text }], packageName: REACT_PACKAGE, leftOut: [], notPicked: [], separateProjects: [] };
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
 * several: they are named, and a person says which.
 */
function planNext(folder: string, values: InstallValues, chosen: readonly string[] | undefined): RulePlan {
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
    return { kind: 'changes', changes: toEdit.flatMap((layout) => editable.get(layout) ?? []), packageName: REACT_PACKAGE, leftOut, notPicked: [], separateProjects: [] };
}

/**
 * Astro: the line, once, in every `.astro` file under `src` that has a body of its own. Such a file is a document,
 * whatever folder it is in: a layout, a page that writes its own `<html>`, or a component that holds a whole page
 * for other pages to render. A page that only uses a layout or such a component has no body and is not touched.
 * `is:inline` is how Astro's documentation loads a script from another website: the tag is written as it is, and
 * Astro does not process or bundle it.
 */
function planAstro(folder: string, values: InstallValues): RulePlan {
    const line = `<script is:inline async src="${values.scriptAddress}"></script>`;
    const files = listFiles(folder, 'src', { depth: 8, keep: (name) => name.endsWith('.astro'), atMost: 5000 });
    if (files.length === 0) return { kind: 'does-not-apply', why: 'There is no .astro file under src.' };
    return lineInEachPage(folder, files, line, { astro: true });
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

/**
 * Express and Pug: the script as the last child of `body` in the layout the other templates extend. With one such
 * layout it is edited; with several, a person chooses.
 */
function planExpressPug(folder: string, values: InstallValues, chosen: readonly string[] | undefined): RulePlan {
    const scriptLine = `script(async src="${values.scriptAddress}")`;
    const templates = listFiles(folder, '.', { depth: 6, keep: (name) => name.endsWith('.pug'), atMost: 2000 });
    const known = new Set(templates);
    const sources = new Map<string, string>();
    const extended = new Set<string>();
    for (const template of templates) {
        const text = readText(path.join(folder, template));
        if (text === null) continue;
        sources.set(template, text);
        for (const target of pugExtendsTargets(text)) {
            const layout = extendedTemplate(template, target, known);
            if (layout !== null) extended.add(layout);
        }
    }
    const withBody = templates.filter((template) => sources.has(template) && countPugBodies(sources.get(template) ?? '') > 0);
    if (withBody.length === 0) return { kind: 'does-not-apply', why: 'No .pug template has a body tag.' };

    // Three kinds of template with a body. A layout: other templates extend it. A page of its own: it extends
    // nothing and nothing extends it, so it is sent as it is. And two kinds that are left alone and named: an
    // email (by its folder or name), and a layout that nothing extends (it declares blocks for templates that are
    // not there), which no page of the website is made from.
    const notPicked: Array<{ path: string; why: string }> = [];
    const layouts: string[] = [];
    const pages: string[] = [];
    for (const template of withBody) {
        const source = sources.get(template) ?? '';
        if (/e?mail|newsletter/i.test(template)) notPicked.push({ path: template, why: 'it is an email, not a page of the website' });
        else if (extended.has(template)) layouts.push(template);
        else if (pugExtendsTargets(source).length === 0 && declaresPugBlocks(source)) notPicked.push({ path: template, why: 'no other template extends it' });
        else pages.push(template);
    }

    // What each one would become. One that cannot be edited safely is left out, and named.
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
    return { kind: 'changes', changes: toEdit.flatMap((template) => editable.get(template) ?? []), packageName: null, leftOut, notPicked, separateProjects: [] };
}

/** Works out the change of one rule for the project in `folder`. `chosen` answers an earlier `choose`. */
export function planRule(rule: RuleName, folder: string, values: InstallValues, chosen?: readonly string[]): RulePlan {
    switch (rule) {
        case 'html': return planHtml(folder, values);
        case 'react-vite': return planReactVite(folder, values);
        case 'nextjs': return planNext(folder, values, chosen);
        case 'astro': return planAstro(folder, values);
        case 'express-pug': return planExpressPug(folder, values, chosen);
    }
}
