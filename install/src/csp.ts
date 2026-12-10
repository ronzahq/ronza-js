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
    /**
     * Set when the policy is the one Astro writes into every page itself (`csp` in its settings), which is allowed
     * in those settings and not in a header: what the settings still have to allow, the script's address, the
     * frame's, or both.
     */
    readonly astro?: { readonly script: boolean; readonly frames: boolean };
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
 *     `headers.set`, `writeHead`, PHP's `header`), by its name or by a constant of the same file that holds the
 *     name (`const POLICY_HEADER = 'Content-Security-Policy'`, then `setHeader(POLICY_HEADER, policy)`);
 *   - in a server's code, the header's name WRITTEN: as a key that is given a value (`'Content-Security-Policy':
 *     policy`, in a list of headers wherever it is kept, handed to a response there or later), assigned by its name
 *     (`headers['Content-Security-Policy'] = policy`), or beside a `value` in a framework's list of headers
 *     (`{ key: 'Content-Security-Policy', value: policy }` in `next.config`). See `whatAValueSays` for how the
 *     value is read;
 *   - the same name anywhere in a file that is nothing but a host's or a server's headers (`_headers`,
 *     `netlify.toml`, `vercel.json`, nginx, Apache and Caddy files);
 *   - `<meta http-equiv="Content-Security-Policy">` in a page or a template;
 *   - helmet: its `contentSecurityPolicy` call or option, the directives it is given (`scriptSrc: [...]`, in
 *     whichever file they are kept), or helmet called with no word about a policy, which sends its own;
 *   - Astro's own switch (`csp` in `astro.config`), see `policyAstroWrites`.
 *
 * A missed policy costs more than a warning too many: the agent then silently does not load. So a name that is
 * given a value is a policy unless what is there plainly says otherwise. Nothing is said only where the name is
 * READ or LISTED, as in a tool that looks for the header in the answers of other websites: looked up
 * (`headers.get(name)`, `headers[name]`), compared (`case 'content-security-policy':`), taken out of an answer
 * (`const { 'content-security-policy': policy } = answer.headers`), an entry of a list of names, a property of
 * a TypeScript `interface` or `type`, or a key whose value cannot be a header's value (a label, an object of notes,
 * a function that checks it, a type).
 *
 * `Content-Security-Policy-Report-Only` only reports and blocks nothing: it is not one.
 */
const HEADER_NAME = 'Content-Security-Policy(?!-Report-Only)';
const HEADER_SET_BY_A_CALL = new RegExp(`(?:setHeader|writeHead|\\.set|\\.header|\\.append|\\bheader)\\s*\\(\\s*["'\`]${HEADER_NAME}`, 'i');
/** `const POLICY_HEADER = 'Content-Security-Policy'`: the name kept in a constant. */
const NAME_IN_A_CONSTANT = new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::\\s*string\\s*)?=\\s*["'\`]${HEADER_NAME}["'\`]`, 'gi');
const HEADER_AS_A_KEY = new RegExp(`["'\`]${HEADER_NAME}["'\`]\\s*\\]?\\s*:`, 'gi');
/** `headers['Content-Security-Policy'] = ...`: written by its name. */
const HEADER_ASSIGNED = new RegExp(`\\[\\s*["'\`]${HEADER_NAME}["'\`]\\s*\\]\\s*=(?![=>])`, 'gi');
const HEADER_AS_A_NAMED_KEY = new RegExp(`\\bkey\\s*:\\s*["'\`]${HEADER_NAME}["'\`]`, 'gi');
const HEADER_IN_A_HEADERS_FILE = new RegExp(HEADER_NAME, 'i');
const META_TAG = new RegExp(`http-?equiv\\s*=\\s*(?:\\{\\s*)?["'\`]?${HEADER_NAME}`, 'i');
const HELMET_POLICY = /\bhelmet\.contentSecurityPolicy\s*\(|\bcontentSecurityPolicy\s*\(|\bcontentSecurityPolicy\s*:(?!\s*false\b)/;
/** helmet's option and its call by its own name are helmet's only in a file that names helmet. */
const NAMES_HELMET = /\bhelmet\b/i;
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

/** How much of the text around `key: 'Content-Security-Policy'` is read for the `value` beside it. */
const AROUND_A_NAMED_KEY = 200;
/** The most text one value is read for: a value longer than this is not a header's. */
const LONGEST_VALUE = 20_000;
/** How many names a value is followed through to where it is kept (`policy`, then `directives`). */
const NAMES_FOLLOWED = 3;

/**
 * Where the code that starts at `from` ends: the position of the first character, outside strings, comments and
 * brackets, that `stops` says ends it, or of the bracket that closes what the code is in. Strings, template
 * literals and comments are passed over whole, and brackets nest.
 */
function endOfCode(text: string, from: number, stops: (character: string, index: number) => boolean): number {
    let depth = 0;
    const last = Math.min(text.length, from + LONGEST_VALUE);
    for (let index = from; index < last; index += 1) {
        const character = text[index];
        if (character === '"' || character === '\'' || character === '`') {
            index += 1;
            while (index < last && text[index] !== character && (character === '`' || text[index] !== '\n')) index += text[index] === '\\' ? 2 : 1;
        } else if (character === '/' && text[index + 1] === '/') {
            const lineEnd = text.indexOf('\n', index);
            index = lineEnd === -1 ? last : lineEnd - 1;
        } else if (character === '/' && text[index + 1] === '*') {
            const commentEnd = text.indexOf('*/', index + 2);
            index = commentEnd === -1 ? last : commentEnd + 1;
        } else if (character === '(' || character === '[' || character === '{') {
            depth += 1;
        } else if (character === ')' || character === ']' || character === '}') {
            if (depth === 0) return index;
            depth -= 1;
        } else if (depth === 0 && stops(character, index)) {
            return index;
        }
    }
    return last;
}

/** The value of an entry of an object: up to the comma that ends the entry, or the brace that closes the object. */
function valueOfAnEntry(text: string, from: number): string {
    return text.slice(from, endOfCode(text, from, (character) => character === ',' || character === ';'));
}

/** The value of a statement (`name = ...`): up to its semicolon, or the end of a line where nothing is left open. */
function valueOfAStatement(text: string, from: number): string {
    const end = endOfCode(text, from, (character, index) => {
        if (character === ';') return true;
        if (character !== '\n') return false;
        // A line that ends in an operator, or is followed by one, goes on.
        const before = text.slice(from, index).trimEnd();
        const after = text.slice(index, index + 200).trimStart();
        return before !== '' && !/[+\-*/%.,=?:&|<>([{]$/.test(before) && !/^[+\-*/%.,?:&|)\]}]/.test(after);
    });
    return text.slice(from, end);
}

/** A value that is a function: it checks a header, it is not one. */
const A_FUNCTION = /^(?:async\s+)?(?:function\b|\([^()]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/;
/** A value that is a type, in TypeScript: `string`, `string | undefined`, `string[]`. */
const A_TYPE = /^(?:string|number|boolean|unknown|any|never|null|undefined)(?:\[\])?(?:\s*\|\s*(?:string|number|boolean|unknown|any|never|null|undefined)(?:\[\])?)*$/;
/** A value written out in full with no policy in it: text, a number, `true`, `null`. */
const A_PLAIN_VALUE = /^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\$]|\\.)*`|-?\d[\d._]*|true|false|null|undefined)$/;
const STRINGS = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
const TEMPLATE = /`(?:[^`\\]|\\.)*`/g;
const NAME_IN_CODE = /(?<![.\w$])[A-Za-z_$][\w$]*/g;
const NOT_A_NAME = new Set(['new', 'await', 'typeof', 'void', 'true', 'false', 'null', 'undefined', 'this', 'as', 'in', 'of', 'instanceof']);

/** The names a piece of code uses: what is left when its text is taken out (what a template literal puts in stays). */
function namesIn(code: string): string[] {
    const withoutText = code.replace(STRINGS, '""').replace(TEMPLATE, (template) => [...template.matchAll(/\$\{([^}]*)\}/g)].map((match) => match[1]).join(' '));
    return [...new Set(withoutText.match(NAME_IN_CODE) ?? [])].filter((name) => !NOT_A_NAME.has(name));
}

/** What a name is declared as in this file: the code after `const name =`, `function` for a function or a type, or null when it comes from elsewhere. */
function declaredAs(text: string, name: string): string | null {
    const escaped = name.replace(/[$]/g, '\\$');
    if (new RegExp(`\\bfunction\\s+${escaped}\\s*\\(|\\b(?:type|interface)\\s+${escaped}\\b`).test(text)) return 'function';
    const declared = new RegExp(`\\b(?:const|let|var)\\s+${escaped}\\s*(?::[^=;]+)?=(?![=>])`).exec(text);
    return declared ? valueOfAStatement(text, declared.index + declared[0].length) : null;
}

/**
 * What the value a header's name is given says:
 *
 *   - `restricts`: a policy that restricts scripts or frames is in it;
 *   - `does-not-restrict`: a policy is in it, and it restricts neither;
 *   - `not-a-policy`: it cannot be a header's value (a function, a type, an object with no directive in it), or it
 *     is written out in full and no policy is in it (a label): the name is listed, not set;
 *   - `elsewhere`: it is kept where it cannot be read (another file, a function's answer, a setting).
 *
 * The value is read whole, to the end of its expression, however many lines that is. A name in it is followed to
 * where this file declares it (`const policy = [...]`), a few names deep.
 */
type ValueSays = 'restricts' | 'does-not-restrict' | 'not-a-policy' | 'elsewhere';

function whatAValueSays(value: string, text: string, followed: number = 0): ValueSays {
    const code = value.trim();
    if (A_FUNCTION.test(code) || A_TYPE.test(code)) return 'not-a-policy';
    if (RESTRICTING_DIRECTIVE.test(code)) return 'restricts';
    if (ANY_DIRECTIVE.test(code)) return 'does-not-restrict';
    if (code === '' || A_PLAIN_VALUE.test(code) || code.startsWith('{')) return 'not-a-policy';
    const names = namesIn(code);
    // A list written out in full, with no policy in it.
    if (names.length === 0) return 'not-a-policy';
    if (followed >= NAMES_FOLLOWED) return 'elsewhere';
    let allAreRead = true;
    let somePolicy = false;
    for (const name of names) {
        const declared = declaredAs(text, name);
        const says = declared === null ? 'elsewhere' : whatAValueSays(declared, text, followed + 1);
        if (says === 'restricts') return 'restricts';
        // The value is that name and nothing more: it says what the name says.
        if (says === 'not-a-policy' && code === name) return 'not-a-policy';
        if (says === 'elsewhere') allAreRead = false;
        if (says === 'does-not-restrict') somePolicy = true;
    }
    return allAreRead && somePolicy ? 'does-not-restrict' : 'elsewhere';
}

/** A value that restricts, or one that cannot be read: both are warned about, the second because it may. */
function mayRestrict(says: ValueSays): boolean {
    return says === 'restricts' || says === 'elsewhere';
}

/** What opens a TypeScript type just before its brace: `interface Name`, `interface Name extends Other`, `type Name =`, `type Name = Other &`. */
const OPENS_A_TYPE = /(?:\binterface\s+[\w$]+(?:<[^{}]*>)?(?:\s+extends\s+[^{}]+)?|\btype\s+[\w$]+(?:<[^{}]*>)?\s*=(?:[^;{}=]*[&|])?)\s*$/;

/**
 * True when the text at `index` is inside the braces of a TypeScript `interface` or `type`, at any depth: a
 * property there is the shape of something, and sets nothing.
 */
function isInsideAType(text: string, index: number): boolean {
    let closed = 0;
    for (let position = index - 1; position >= Math.max(0, index - LONGEST_VALUE); position -= 1) {
        const character = text[position];
        if (character === '}') closed += 1;
        else if (character === '{' && closed > 0) closed -= 1;
        else if (character === '{' && OPENS_A_TYPE.test(text.slice(Math.max(0, position - 300), position))) return true;
    }
    return false;
}

/**
 * What the header's name says where it is written in a server's code: true when a policy that restricts scripts or
 * frames is set there, or one whose text cannot be read; false when the name is only read or listed, or the policy
 * restricts neither.
 */
function headerIsWrittenAndRestricts(text: string): boolean {
    for (const match of text.matchAll(HEADER_AS_A_KEY)) {
        // Not a key: a name that is compared with (`case 'content-security-policy':`) or chosen (`x ? 'a' : 'b'`).
        if (/(?:\bcase|\?)\s*$/.test(text.slice(Math.max(0, match.index - 40), match.index))) continue;
        if (isInsideAType(text, match.index)) continue;
        const after = match.index + match[0].length;
        // Taken out of an answer's headers (`const { 'content-security-policy': policy } = answer.headers`): read.
        const closes = endOfCode(text, after, () => false);
        if (text[closes] === '}' && /^\s*=(?![=>])/.test(text.slice(closes + 1, closes + 40))) continue;
        if (mayRestrict(whatAValueSays(valueOfAnEntry(text, after), text))) return true;
    }
    for (const match of text.matchAll(HEADER_ASSIGNED)) {
        if (mayRestrict(whatAValueSays(valueOfAStatement(text, match.index + match[0].length), text))) return true;
    }
    for (const match of text.matchAll(HEADER_AS_A_NAMED_KEY)) {
        // `{ key: 'Content-Security-Policy', value: ... }`: a framework's list of headers. Without a value beside it, a table.
        const entry = text.slice(Math.max(0, match.index - 100), match.index + match[0].length + AROUND_A_NAMED_KEY);
        if (/\bvalue\s*:/.test(entry) && (RESTRICTING_DIRECTIVE.test(text) || !ANY_DIRECTIVE.test(text))) return true;
    }
    return false;
}

/**
 * The same calls with the header's name kept in a constant of this file (`setHeader(POLICY_HEADER, policy)`), as
 * a pattern, or null when the file keeps the name in none. Only a call that hands over a value counts: the name
 * and then a comma. `request.header(POLICY_HEADER)` reads.
 */
function setByAConstant(text: string): RegExp | null {
    const constants = [...text.matchAll(NAME_IN_A_CONSTANT)].map((match) => match[1].replace(/[$]/g, '\\$'));
    return constants.length === 0 ? null : new RegExp(`(?:setHeader|writeHead|\\.set|\\.header|\\.append|\\bheader)\\s*\\(\\s*(?:${constants.join('|')})\\s*,`);
}

function lineOfPolicy(text: string, fileName: string, major: () => number | null): { line: number; somePages: boolean } | null {
    const isAHeadersFile = HEADERS_FILE.test(fileName);
    const byAConstant = SERVER_CODE.test(fileName) || /\.[cm]?[jt]sx$/i.test(fileName) ? setByAConstant(text) : null;
    const headerIsSet = HEADER_SET_BY_A_CALL.test(text) || byAConstant?.test(text) === true || META_TAG.test(text) || (isAHeadersFile && HEADER_IN_A_HEADERS_FILE.test(text));
    const usesHelmet = !isAHeadersFile && NAMES_HELMET.test(text) && (HELMET_POLICY.test(text) || HELMET_ALONE.test(text));
    // A header whose value is in this file is judged by its directives; one whose value is kept elsewhere is reported.
    const restricts = (headerIsSet && (RESTRICTING_DIRECTIVE.test(text) || !ANY_DIRECTIVE.test(text)))
        || (SERVER_CODE.test(fileName) && headerIsWrittenAndRestricts(text))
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
    const setAt = lines.findIndex((line) => HEADER_SET_BY_A_CALL.test(line) || byAConstant?.test(line) === true);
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

/** Astro's settings file, in the project's own folder. */
const ASTRO_SETTINGS = /^astro\.config\.[cm]?[jt]s$/;
/** The switch, on: `csp: true` or `csp: { ... }`, under `experimental` (Astro 5.9) or `security` (Astro 6). */
const ASTRO_SWITCH = /\bcsp\s*:\s*(?=true\b|\{)/g;
const RESTRICTS_FRAMES = /\b(?:default|frame|child)-src\b/;

/**
 * The policy Astro writes itself. With `csp` switched on in its settings, Astro adds a `<meta>` element with a
 * Content Security Policy to every page it builds: `script-src 'self'` and a hash for each script it bundles.
 * Its documentation says that external scripts are not supported out of the box, and that the addresses scripts
 * may come from are listed in `scriptDirective.resources` (where `'self'` has to be repeated to be kept). So the
 * agent's script, which comes from another address, is blocked on such a website until it is listed there. Frames
 * are not restricted unless `directives` holds `default-src` or `frame-src`.
 *
 * Null when the switch is off or absent, and when the settings already name what they have to.
 */
function policyAstroWrites(text: string): { line: number; script: boolean; frames: boolean } | null {
    for (const match of text.matchAll(ASTRO_SWITCH)) {
        // Not in a line that is commented out.
        const lineStart = text.lastIndexOf('\n', match.index) + 1;
        if (/^\s*(?:\/\/|\*|\/\*)/.test(text.slice(lineStart, match.index))) continue;
        const value = valueOfAnEntry(text, match.index + match[0].length);
        const script = !value.includes(AGENT_SCRIPT_HOST);
        const frames = RESTRICTS_FRAMES.test(value) && !value.includes(AGENT_FRAME_HOST);
        if (!script && !frames) return null;
        return { line: text.slice(0, match.index).split('\n').length, script, frames };
    }
    return null;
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
        if (ASTRO_SETTINGS.test(file)) {
            const written = policyAstroWrites(text);
            if (written !== null) return { file, line: written.line, astro: { script: written.script, frames: written.frames } };
        }
        const found = lineOfPolicy(text, path.posix.basename(file), () => helmetMajor(folder, file));
        if (found === null) continue;
        // A policy that already names both addresses needs nothing said about it.
        if (text.includes(AGENT_SCRIPT_HOST) && text.includes(AGENT_FRAME_HOST)) continue;
        return found.somePages ? { file, line: found.line, somePages: true } : { file, line: found.line };
    }
    return null;
}
