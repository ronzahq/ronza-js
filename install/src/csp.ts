import path from 'node:path';
import { listFiles, readText } from './files.ts';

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
/** Files that tell a host or a server which headers to send. */
const HEADERS_FILE = /^(?:_headers|netlify\.toml|vercel\.json|firebase\.json|staticwebapp\.config\.json|Caddyfile|nginx\.conf.*|.*\.conf)$/i;
/** The same, in files a listing of the project passes over because their names start with a dot. */
const HIDDEN_HEADERS_FILES = ['.htaccess', 'public/.htaccess'];
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const TEST_FOLDERS = new Set(['test', 'tests', '__tests__', '__mocks__', 'spec', 'specs', 'e2e', 'cypress', 'playwright', 'fixtures']);

/**
 * The directives that decide whether the agent loads: those for scripts and for frames, and `default-src`, which
 * stands in for both when they are not given. Written as in a header (`script-src`) or as helmet takes them
 * (`scriptSrc`). A policy with none of them (`frame-ancestors` alone, `upgrade-insecure-requests`) does not stand
 * in the agent's way, and nothing is said about it.
 */
const RESTRICTING_DIRECTIVE = /\b(?:default|script|frame|child)-src(?:-elem)?\b|\b(?:default|script|frame|child)Src(?:Elem)?\b/;
/** Where a policy is named: the header, helmet's option or call, a constant that holds the text. */
const POLICY_NAMED = /Content-Security-Policy|contentSecurityPolicy/i;
/**
 * helmet sends a policy of its own (scripts from the website alone) when it is called with no word about one, and
 * adds that policy's directives to the ones it is given. Both end when it is told so.
 */
const HELMET = /\bhelmet\s*\(|\bhelmet\.contentSecurityPolicy\s*\(|\bcontentSecurityPolicy\s*\(/;
const HELMET_WITHOUT_POLICY = /contentSecurityPolicy\s*:\s*false/;
const HELMET_WITHOUT_DEFAULTS = /useDefaults\s*:\s*false/;

/** A route of a server (`app.get('/embed', ...)`, `router.use('/admin', ...)`) or its middleware for every request (`app.use(...)`). */
const ROUTE_OR_MIDDLEWARE = /\b(?:app|router|server|route)\s*\.\s*(get|post|put|patch|delete|all|use)\s*\(\s*(['"`/])?/;
/** How far above the line that sets the header its route is looked for. */
const LINES_ABOVE_FOR_THE_ROUTE = 25;

function lineOfPolicy(text: string): { line: number; somePages: boolean } | null {
    const lines = text.split('\n');
    const usesHelmet = HELMET.test(text) && !HELMET_WITHOUT_POLICY.test(text) && !HELMET_WITHOUT_DEFAULTS.test(text);
    if (!RESTRICTING_DIRECTIVE.test(text) && !usesHelmet) return null;
    // The line a person looks for: where the policy is named or, in a file of directives alone, the first of them.
    let found = lines.findIndex((line) => POLICY_NAMED.test(line) || RESTRICTING_DIRECTIVE.test(line));
    if (found === -1) found = lines.findIndex((line) => HELMET.test(line));
    if (found === -1) return null;
    // A header set inside one route's handler is sent on that route's pages only.
    let somePages = false;
    if (/\.\s*(?:setHeader|set|header|append)\s*\(/.test(lines[found])) {
        for (let above = found; above >= Math.max(0, found - LINES_ABOVE_FOR_THE_ROUTE); above -= 1) {
            const opener = ROUTE_OR_MIDDLEWARE.exec(lines[above]);
            if (!opener) continue;
            somePages = opener[1] !== 'use' || opener[2] !== undefined;
            break;
        }
    }
    return { line: found + 1, somePages };
}

/**
 * The first place in the project where a Content Security Policy is written that restricts scripts or frames and
 * does not already allow the agent's two addresses; null when there is none. Nearest files first (app.js before a
 * file deep in the tree). Not looked for in node_modules, build output, hidden folders or tests.
 *
 * The usual places: helmet in any file of a server, a header a server sets itself (in its middleware, or on one
 * route), the settings of a Next.js app (`next.config`: a `headers()` function, or a constant with the policy's
 * text) and its `middleware`, the headers files of hosts and servers (`_headers`, `netlify.toml`, `vercel.json`,
 * `firebase.json`, nginx and Caddy files, `.htaccess`), and a `<meta http-equiv>` tag in a page or a template.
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
        const found = lineOfPolicy(text);
        if (found === null) continue;
        // A policy that already names both addresses needs nothing said about it.
        if (text.includes(AGENT_SCRIPT_HOST) && text.includes(AGENT_FRAME_HOST)) continue;
        return found.somePages ? { file, line: found.line, somePages: true } : { file, line: found.line };
    }
    return null;
}
