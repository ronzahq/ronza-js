import path from 'node:path';
import { isFile, listFiles, readText } from './files.ts';
import type { InstallValues } from './install-values.ts';
import { addChatToLayout, addWidgetToEntry, chatComponentSource, styleOfSource } from './jsx.ts';
import { insertAboveClosingBody, countClosingBodies, type ClosingBodyOptions } from './markup.ts';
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
        /** Files the rule looked at and did not edit, each with the reason. */
        readonly leftOut: ReadonlyArray<{ readonly path: string; readonly why: string }>;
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

/** The line above the closing body tag of each of `files`; the ones without exactly one such tag are left out. */
function lineInEachFile(folder: string, files: readonly string[], line: string, options: ClosingBodyOptions = {}): RulePlan {
    const changes: FileChange[] = [];
    const leftOut: Array<{ path: string; why: string }> = [];
    for (const file of files) {
        const before = readText(path.join(folder, file));
        if (before === null) {
            leftOut.push({ path: file, why: NOT_TEXT });
            continue;
        }
        const result = insertAboveClosingBody(before, line, options);
        if (result.ok) changes.push({ path: file, before, after: result.text });
        else leftOut.push({ path: file, why: WHY_NOT_ONE_BODY[result.reason] });
    }
    if (changes.length === 0) {
        const named = leftOut.map((file) => `${file.path}: ${file.why}`).join('; ');
        return { kind: 'does-not-apply', why: `No file has exactly one closing body tag (${named}).` };
    }
    return { kind: 'changes', changes, packageName: null, leftOut };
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
    return lineInEachFile(folder, pages, values.line);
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
    return { kind: 'changes', changes: [{ path: entryFile, before, after: result.text }], packageName: REACT_PACKAGE, leftOut: [] };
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
    };
}

/**
 * Astro: the line in each layout (`src/layouts`) that has a body tag; when no layout has one, in the pages that do.
 * `is:inline` is how Astro's documentation loads a script from another website: the tag is written as it is, and
 * Astro does not process or bundle it.
 */
function planAstro(folder: string, values: InstallValues): RulePlan {
    const line = `<script is:inline async src="${values.scriptAddress}"></script>`;
    const withBody = (files: string[]) => files.filter((file) => {
        const text = readText(path.join(folder, file));
        return text !== null && countClosingBodies(text) > 0;
    });
    const isAstroFile = (name: string) => name.endsWith('.astro');
    const layouts = withBody(listFiles(folder, 'src/layouts', { depth: 4, keep: isAstroFile, atMost: 200 }));
    // An Astro file may end with its own style and script blocks, after the page's markup.
    if (layouts.length > 0) return lineInEachFile(folder, layouts, line, { blocksMayFollow: true });
    const pages = withBody(listFiles(folder, 'src/pages', { depth: 6, keep: isAstroFile, atMost: 2000 }));
    if (pages.length === 0) return { kind: 'does-not-apply', why: 'No .astro file under src/layouts or src/pages has a body tag.' };
    if (pages.length > MOST_PAGES) return { kind: 'does-not-apply', why: `More than ${MOST_PAGES} pages have a body tag of their own and no layout has one.` };
    return lineInEachFile(folder, pages, line, { blocksMayFollow: true });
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

    let toEdit = candidates;
    if (candidates.length > 1) {
        if (chosen === undefined) return { kind: 'choose', what: 'More than one Pug layout has a body tag.', candidates };
        toEdit = candidates.filter((candidate) => chosen.includes(candidate));
        if (toEdit.length === 0) return { kind: 'does-not-apply', why: 'None of the layouts was chosen.' };
    }

    const changes: FileChange[] = [];
    for (const layout of toEdit) {
        const before = sources.get(layout) ?? '';
        const result = addScriptToPugBody(before, scriptLine);
        if (!result.ok) {
            const why = {
                'no-body': 'has no body tag',
                'several-bodies': 'has more than one body tag',
                'body-line-has-content': 'has something after body on the same line',
            }[result.reason];
            return { kind: 'does-not-apply', why: `${layout} ${why}.` };
        }
        changes.push({ path: layout, before, after: result.text });
    }
    return { kind: 'changes', changes, packageName: null, leftOut: [] };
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
