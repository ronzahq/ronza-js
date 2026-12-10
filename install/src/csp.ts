import path from 'node:path';
import { listFiles, parseJson, readText } from './files.ts';

/**
 * Looking for a Content Security Policy in the project. A website that sends one tells the browser which scripts
 * and frames it may load, and the agent is two addresses the policy has to allow. The installer cannot know what a
 * server really sends, and it never changes a policy; it can find the usual places one is written, and say so
 * before the change is made, so that nobody waits for an agent the browser is not allowed to load.
 */
export interface PolicyFound {
    /** From the project's folder, with forward slashes. */
    readonly file: string;
    readonly line: number;
    /** Set when the policy is sent by one route of a server and not by all of it. */
    readonly somePages?: true;
}

/** The two addresses a policy has to allow: the script, and the chat's frame. */
export const AGENT_SCRIPT_HOST = 'cdn.ronza.ai';
export const AGENT_FRAME_HOST = 'widget.ronza.ai';

/** Code, pages and templates, where a policy is set by a library, a header or a meta tag. */
const SOURCE_OR_PAGE = /\.(?:[cm]?[jt]sx?|html?|pug|astro|ejs|hbs|njk|vue|svelte|php)$/i;
/** A server's own code: where a list of headers may be written as an object (`{ 'Content-Security-Policy': ... }`). */
const SERVER_CODE = /\.[cm]?[jt]s$/i;
/** Files that tell a host or a server which headers to send. */
const HEADERS_FILE = /^(?:_headers|netlify\.toml|vercel\.json|firebase\.json|staticwebapp\.config\.json|Caddyfile|nginx\.conf.*|.*\.conf|\.htaccess)$/i;
/** The same, in files a listing of the project passes over because their names start with a dot. */
const HIDDEN_HEADERS_FILES = ['.htaccess', 'public/.htaccess'];
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const TEST_FOLDERS = new Set(['test', 'tests', '__tests__', '__mocks__', 'spec', 'specs', 'e2e', 'cypress', 'playwright', 'fixtures']);

/**
 * A policy counts only where it is being SET. Text that looks like one (`default-src 'self'` in a list of examples,
 * a header's name in an article) says nothing about what the website sends. The ways a policy is set:
 *
 *   - a header named Content-Security-Policy handed to a call (`setHeader`, `res.set`, `res.header`,
 *     `headers.set`, `writeHead`, PHP's `header`), or written as a key of a list of headers in a server's code
 *     (`next.config`, a middleware, a worker);
 *   - the same name anywhere in a file that is nothing but a host's or a server's headers (`_headers`,
 *     `netlify.toml`, `vercel.json`, nginx, Apache and Caddy files);
 *   - `<meta http-equiv="Content-Security-Policy">` in a page or a template;
 *   - helmet: its `contentSecurityPolicy` call or option, the directives it is given (`scriptSrc: [...]`, in
 *     whichever file they are kept), or helmet called with no word about a policy, which sends its own.
 *
 * `Content-Security-Policy-Report-Only` only reports and blocks nothing: it is not one.
 */
const HEADER_NAME = 'Content-Security-Policy(?!-Report-Only)';
const HEADER_SET_BY_A_CALL = new RegExp(`(?:setHeader|writeHead|\\.set|\\.header|\\.append|\\bheader)\\s*\\(\\s*["'\`]${HEADER_NAME}`, 'i');
const HEADER_AS_A_KEY = new RegExp(`["'\`]${HEADER_NAME}["'\`]\\s*:|\\bkey\\s*:\\s*["'\`]${HEADER_NAME}["'\`]`, 'i');
const HEADER_IN_A_HEADERS_FILE = new RegExp(HEADER_NAME, 'i');
const META_TAG = new RegExp(`http-?equiv\\s*=\\s*(?:\\{\\s*)?["'\`]?${HEADER_NAME}`, 'i');
const HELMET_POLICY = /\bhelmet\.contentSecurityPolicy\s*\(|\bcontentSecurityPolicy\s*\(|\bcontentSecurityPolicy\s*:(?!\s*false\b)/;
const HELMET_ALONE = /\bhelmet\s*\(/;
const HELMET_WITHOUT_POLICY = /contentSecurityPolicy\s*:\s*false/;
/** Directives as helmet takes them, as keys of an object: the mark of a policy kept in a file of its own. */
const HELMET_DIRECTIVE = /\b(?:default|script|frame|child)Src(?:Elem)?\s*:|["'](?:default|script|frame|child)-src(?:-elem)?["']\s*:/;

/**
 * The directives that decide whether the agent loads: those for scripts and for frames, and `default-src`, which
 * stands in for both when they are not given. Written as in a header (`script-src`) or as helmet takes them
 * (`scriptSrc`). A policy with none of them (`frame-ancestors` alone, `upgrade-insecure-requests`) does not stand
 * in the agent's way, and nothing is said about it.
 */
const RESTRICTING_DIRECTIVE = /\b(?:default|script|frame|child)-src(?:-elem)?\b|\b(?:default|script|frame|child)Src(?:Elem)?\b/;
/** Any directive at all: when a file that sets a policy shows none, the policy's text is kept somewhere else and cannot be judged. */
const ANY_DIRECTIVE = /\b(?:[a-z]+-src(?:-elem|-attr)?|frame-ancestors|base-uri|form-action|upgrade-insecure-requests|block-all-mixed-content|report-uri|report-to|sandbox)\b|\b(?:[a-z]+Src(?:Elem|Attr)?|frameAncestors|baseUri|formAction|upgradeInsecureRequests|reportUri|reportTo)\b/;
/** Where a policy is named, for the line a person is sent to. */
const POLICY_NAMED = /Content-Security-Policy|contentSecurityPolicy/i;

/** A route of a server (`app.get('/embed', ...)`, `router.use('/admin', ...)`) or its middleware for every request (`app.use(...)`). */
const ROUTE_OR_MIDDLEWARE = /\b(?:app|router|server|route)\s*\.\s*(get|post|put|patch|delete|all|use)\s*\(\s*(['"`/])?/;
/** How far above the line that sets the header its route is looked for. */
const LINES_ABOVE_FOR_THE_ROUTE = 25;

/**
 * The major version of helmet a file is written for: from the `helmet` range in the nearest package.json, from the
 * file's folder up to the project's. Null when no package.json names helmet or the range does not start with a
 * version (`latest`, `*`).
 */
function helmetMajor(folder: string, file: string): number | null {
    const parts = file.split('/').slice(0, -1);
    for (let depth = parts.length; depth >= 0; depth -= 1) {
        try {
            const manifest = parseJson(readText(path.join(folder, ...parts.slice(0, depth), 'package.json')) ?? 'null') as Record<string, Record<string, unknown> | undefined> | null;
            const range = manifest?.dependencies?.helmet ?? manifest?.devDependencies?.helmet;
            if (typeof range !== 'string') continue;
            const version = /^[\^~=v\s]*(\d+)(?:\.|$)/.exec(range.trim());
            return version ? Number(version[1]) : null;
        } catch {
            // Not JSON: the next package.json up.
        }
    }
    return null;
}

/**
 * Whether helmet, as this file uses it, sends a policy that restricts scripts or frames.
 *
 * helmet sends a policy of its own (scripts from the website alone) when it is called with no word about one, but
 * only from version 4: before that a policy had to be asked for. And from version 5 it adds that policy's
 * directives to the ones it is given, unless told not to (`useDefaults: false`); version 4 does so only when told
 * to. A version that cannot be read is taken for a current one, which is the cautious reading.
 */
function helmetRestricts(text: string, major: number | null): boolean {
    const asked = HELMET_POLICY.test(text);
    const current = major === null || major >= 5;
    if (!asked) return HELMET_ALONE.test(text) && !HELMET_WITHOUT_POLICY.test(text) && (major === null || major >= 4);
    const addsItsOwn = current ? !/useDefaults\s*:\s*false/.test(text) : major === 4 && /useDefaults\s*:\s*true/.test(text);
    return RESTRICTING_DIRECTIVE.test(text) || addsItsOwn || !ANY_DIRECTIVE.test(text);
}

function lineOfPolicy(text: string, fileName: string, major: () => number | null): { line: number; somePages: boolean } | null {
    const isAHeadersFile = HEADERS_FILE.test(fileName);
    const headerIsSet = HEADER_SET_BY_A_CALL.test(text) || META_TAG.test(text)
        || (isAHeadersFile && HEADER_IN_A_HEADERS_FILE.test(text))
        || (SERVER_CODE.test(fileName) && HEADER_AS_A_KEY.test(text));
    const usesHelmet = !isAHeadersFile && (HELMET_POLICY.test(text) || HELMET_ALONE.test(text));
    // A header whose value is in this file is judged by its directives; one whose value is kept elsewhere is reported.
    const restricts = (headerIsSet && (RESTRICTING_DIRECTIVE.test(text) || !ANY_DIRECTIVE.test(text)))
        || (usesHelmet && helmetRestricts(text, major()))
        || (SERVER_CODE.test(fileName) && HELMET_DIRECTIVE.test(text));
    if (!restricts) return null;

    // The line a person looks for: where the policy is named or, in a file of directives alone, the first of them.
    const lines = text.split('\n');
    let found = lines.findIndex((line) => POLICY_NAMED.test(line) || RESTRICTING_DIRECTIVE.test(line));
    if (found === -1) found = lines.findIndex((line) => HELMET_ALONE.test(line));
    if (found === -1) return null;
    // A header set inside one route's handler is sent on that route's pages only.
    let somePages = false;
    const setAt = lines.findIndex((line) => HEADER_SET_BY_A_CALL.test(line));
    if (setAt !== -1) {
        for (let above = setAt; above >= Math.max(0, setAt - LINES_ABOVE_FOR_THE_ROUTE); above -= 1) {
            const opener = ROUTE_OR_MIDDLEWARE.exec(lines[above]);
            if (!opener) continue;
            somePages = opener[1] !== 'use' || opener[2] !== undefined;
            break;
        }
    }
    return { line: found + 1, somePages };
}

/**
 * The first place in the project where a Content Security Policy is set that restricts scripts or frames and does
 * not already allow the agent's two addresses; null when there is none. Nearest files first (app.js before a file
 * deep in the tree). Not looked for in node_modules, build output, hidden folders or tests.
 */
export function findContentSecurityPolicy(folder: string): PolicyFound | null {
    const listed = listFiles(folder, '.', {
        depth: 8,
        keep: (name) => (SOURCE_OR_PAGE.test(name) || HEADERS_FILE.test(name)) && !TEST_FILE.test(name),
        atMost: 5000,
        alsoSkip: TEST_FOLDERS,
    });
    const files = [...HIDDEN_HEADERS_FILES, ...listed].sort((first, second) => (first.split('/').length - second.split('/').length) || first.localeCompare(second));
    for (const file of files) {
        const text = readText(path.join(folder, file));
        if (text === null) continue;
        const found = lineOfPolicy(text, path.posix.basename(file), () => helmetMajor(folder, file));
        if (found === null) continue;
        // A policy that already names both addresses needs nothing said about it.
        if (text.includes(AGENT_SCRIPT_HOST) && text.includes(AGENT_FRAME_HOST)) continue;
        return found.somePages ? { file, line: found.line, somePages: true } : { file, line: found.line };
    }
    return null;
}
