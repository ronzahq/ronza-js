import path from 'node:path';
import { isFile, listFiles, readText } from './files.ts';
import type { InstallValues } from './install-values.ts';
import { addChatToLayout, addWidgetToEntry, chatComponentSource, styleOfSource } from './jsx.ts';
import { hasABodyOfItsOwn, insertAboveClosingBody, type ClosingBodyOptions } from './markup.ts';
import { htmlPages, nextRootLayouts, readProject, staticSiteGenerator, type RuleName } from './project.ts';
import { addScriptToPugBody, countPugBodies, pugExtendsTargets } from './pug.ts';

/**
 * The five rules. Each one works out the change for a project and writes nothing: the result is the list of files
 * with their text before and after, which is shown as a diff and written only after a yes.
 *
 * A rule edits only at an exact, expected place (one closing body tag, one `render(...)`, one `{children}`). When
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
    }
    /** Several places fit and the rule cannot tell which is right: a person chooses. */
    | { readonly kind: 'choose'; readonly what: string; readonly candidates: readonly string[] }
    | { readonly kind: 'does-not-apply'; readonly why: string };

const REACT_PACKAGE = '@ronza.ai/react';
const MOST_PAGES = 50;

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
    return { kind: 'changes', changes, packageName: null, leftOut, notPicked: [] };
}

/**
 * Plain HTML: the line in every `.html` page of the folder and of its direct sub-folders. Not deeper, and never in
 * a page a build wrote: not in node_modules, the usual output folders or hidden folders, not in a page git ignores,
 * and not at all in the project of a static-site generator, where the line belongs in a template. A folder with
 * more than 50 pages is left alone for the same reason.
 */
function planHtml(folder: string, values: InstallValues): RulePlan {
    const reading = readProject(folder);
    if (!reading.ok) return { kind: 'does-not-apply', why: reading.problem };
    const generator = staticSiteGenerator(reading.project);
    if (generator !== null) {
        return { kind: 'does-not-apply', why: `This is a ${generator} project: its pages are made from templates, and the line belongs in the layout or template every page shares.` };
    }
    const pages = htmlPages(reading.project);
    if (pages.length === 0) return { kind: 'does-not-apply', why: 'There is no .html page of the project\'s own in this folder or one level down.' };
    if (pages.length > MOST_PAGES) {
        return { kind: 'does-not-apply', why: `There are more than ${MOST_PAGES} .html pages here. Pages in that number are usually made by a generator: the line belongs in its layout or template.` };
    }
    return lineInEachPage(folder, pages, values.line);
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
    return { kind: 'changes', changes: [{ path: entryFile, before, after: result.text }], packageName: REACT_PACKAGE, leftOut: [], notPicked: [] };
}

/** Next.js with an app folder: the package, a new client component beside the root layout, rendered after `{children}`. */
function planNext(folder: string, values: InstallValues): RulePlan {
    const layouts = nextRootLayouts(folder);
    if (layouts.length === 0) return { kind: 'does-not-apply', why: 'There is no app/layout or src/app/layout (.tsx, .jsx or .js).' };
    if (layouts.length > 1) return { kind: 'does-not-apply', why: `There is more than one root layout: ${layouts.join(', ')}.` };
    const layout = layouts[0];
    const appFolder = path.posix.dirname(layout);
    const taken = ['tsx', 'jsx', 'ts', 'js'].map((extension) => `${appFolder}/ronza-chat.${extension}`).find((file) => isFile(path.join(folder, file)));
    if (taken) return { kind: 'does-not-apply', why: `${taken} is already there.` };

    const before = readText(path.join(folder, layout));
    if (before === null) return { kind: 'does-not-apply', why: `${layout}: ${NOT_TEXT}.` };
    const result = addChatToLayout(before, { fileName: layout });
    if (!result.ok) {
        const why = {
            'not-readable-as-code': 'could not be read as code',
            'children-not-rendered': 'does not render {children}',
            'children-rendered-several-times': 'renders {children} more than once',
        }[result.reason];
        return { kind: 'does-not-apply', why: `${layout} ${why}.` };
    }
    const componentFile = `${appFolder}/ronza-chat.${layout.endsWith('.tsx') ? 'tsx' : 'jsx'}`;
    return {
        kind: 'changes',
        changes: [
            { path: layout, before, after: result.text },
            { path: componentFile, before: null, after: chatComponentSource({ widgetElement: widgetElement(values), style: styleOfSource(before) }) },
        ],
        packageName: REACT_PACKAGE,
        leftOut: [],
        notPicked: [],
    };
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
    const layouts = withBody.filter((template) => extended.has(template));
    const candidates = layouts.length > 0 ? layouts : withBody;
    // A template with a body of its own beside the layouts (an error page, say) is a page the layout's script does
    // not reach. The rule does not edit it, and says so.
    const notPicked = withBody.filter((template) => !candidates.includes(template))
        .map((template) => ({ path: template, why: 'it has a body of its own and no other template extends it' }));

    // What each candidate would become. One that cannot be edited safely is left out, and named.
    const editable = new Map<string, FileChange>();
    const leftOut: Array<{ path: string; why: string }> = [];
    for (const layout of candidates) {
        const before = sources.get(layout) ?? '';
        const result = addScriptToPugBody(before, scriptLine);
        if (result.ok) {
            editable.set(layout, { path: layout, before, after: result.text });
        } else {
            leftOut.push({
                path: layout,
                why: { 'no-body': 'it has no body tag', 'several-bodies': 'it has more than one body tag', 'body-line-has-content': 'something follows body on the same line' }[result.reason],
            });
        }
    }
    if (editable.size === 0) {
        return { kind: 'does-not-apply', why: `No layout can be edited safely (${leftOut.map((file) => `${file.path}: ${file.why}`).join('; ')}).` };
    }

    let toEdit = [...editable.keys()];
    if (toEdit.length > 1) {
        if (chosen === undefined) return { kind: 'choose', what: 'More than one Pug layout has a body tag.', candidates: toEdit };
        toEdit = toEdit.filter((candidate) => chosen.includes(candidate));
        if (toEdit.length === 0) return { kind: 'does-not-apply', why: 'None of the layouts was chosen.' };
    }
    return { kind: 'changes', changes: toEdit.flatMap((layout) => editable.get(layout) ?? []), packageName: null, leftOut, notPicked };
}

/** Works out the change of one rule for the project in `folder`. `chosen` answers an earlier `choose`. */
export function planRule(rule: RuleName, folder: string, values: InstallValues, chosen?: readonly string[]): RulePlan {
    switch (rule) {
        case 'html': return planHtml(folder, values);
        case 'react-vite': return planReactVite(folder, values);
        case 'nextjs': return planNext(folder, values);
        case 'astro': return planAstro(folder, values);
        case 'express-pug': return planExpressPug(folder, values, chosen);
    }
}
