import { lineEndingOf } from './text.ts';

/**
 * The script tag in a Pug layout: the last child of `body`, with the indentation the file already uses. Pug is read
 * line by line, which is how Pug itself is written: one tag a line, nesting by indentation. The one exception is a
 * tag whose attributes run over several lines, which is read to the end of its attribute list.
 */
export type PugBodyResult =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly reason: 'no-body' | 'several-bodies' | 'body-line-has-content' };

interface PugLine {
    readonly start: number;
    readonly end: number;
    readonly indentation: string;
    readonly content: string;
    /** Inside a comment or a block of plain text (`script.`), where a line is not a tag. */
    readonly insideText: boolean;
}

const COMMENT_LINE = /^\/\//;
/** How a tag starts: its name, classes and ids, in any mix (`body`, `.card`, `a.link#home`). */
const TAG_START = /^(?:[A-Za-z][\w:-]*)?(?:[.#][\w-]+)*/;
/** Words that start a line and are not tags, though parentheses may follow them (`if (user)`). */
const KEYWORD = /^(?:if|else|unless|while|each|for|case|when|default|mixin|include|extends|block|append|prepend|doctype)(?![\w-])/;

/**
 * Where the attribute list that opens at `open` (a parenthesis) ends in `text`: the position after its closing
 * parenthesis, or -1 when it does not close. The list is read as code: a parenthesis inside a string, or inside a
 * template literal, does not count, and parentheses and braces nest.
 */
function endOfAttributes(text: string, open: number): number {
    let depth = 0;
    const inside: string[] = [];
    for (let index = open; index < text.length; index += 1) {
        const character = text[index];
        const top = inside[inside.length - 1];
        if (top === '"' || top === '\'') {
            if (character === '\\') index += 1;
            else if (character === top) inside.pop();
        } else if (top === '`') {
            if (character === '\\') index += 1;
            else if (character === '`') inside.pop();
            else if (character === '$' && text[index + 1] === '{') {
                inside.push('{');
                index += 1;
            }
        } else if (character === '"' || character === '\'' || character === '`' || character === '{') {
            inside.push(character);
        } else if (character === '}') {
            if (top === '{') inside.pop();
        } else if (character === '(') {
            depth += 1;
        } else if (character === ')') {
            depth -= 1;
            if (depth === 0 && inside.length === 0) return index + 1;
        }
    }
    return -1;
}

/**
 * What follows a tag on its line, after its name, classes, ids and attribute lists (`&attributes(...)` too): the
 * empty string for a tag alone, `.` for one that starts a block of plain text, ` Hello` for one with text. Null when
 * the content is not a tag, or an attribute list in it is not closed.
 */
function restAfterTag(content: string): string | null {
    if (KEYWORD.test(content)) return null;
    let position = TAG_START.exec(content)?.[0].length ?? 0;
    for (;;) {
        if (content.startsWith('&attributes(', position)) position += '&attributes'.length;
        if (content[position] === '(') {
            const end = endOfAttributes(content, position);
            if (end === -1) return null;
            position = end;
        }
        const more = /^(?:[.#][\w-]+)+/.exec(content.slice(position));
        if (more) position += more[0].length;
        else if (content[position] !== '(' && !content.startsWith('&attributes(', position)) break;
    }
    return position === 0 ? null : content.slice(position);
}

/** A tag that ends in a dot starts a block of plain text: `script.`, `p.lead.`, `style(type="text/css").`. */
function opensATextBlock(content: string): boolean {
    return content === '.' || restAfterTag(content) === '.';
}

/** `body`, with or without classes, an id or attributes. */
const BODY_TAG = /^body(?![\w-])/;

/** The same with nothing after it, so that its children are the lines below. */
function isBodyTagAlone(content: string): boolean {
    return BODY_TAG.test(content) && restAfterTag(content) === '';
}

/**
 * The template's lines. A tag whose attribute list runs over several lines is one line here, from the tag to the
 * end of the line that closes the list: that is how Pug reads it, and the lines of attributes in between are not
 * tags or children of anything.
 */
function linesOf(source: string): PugLine[] {
    const lines: PugLine[] = [];
    let insideTextDeeperThan: number | null = null;
    let offset = 0;
    const rawLines = source.split('\n');
    for (let number = 0; number < rawLines.length; number += 1) {
        const rawLine = rawLines[number];
        const start = offset;
        let text = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        offset += rawLine.length + 1;
        const indentation = /^[ \t]*/.exec(text)?.[0] ?? '';
        let content = text.slice(indentation.length).trimEnd();
        let insideText = false;
        if (content !== '') {
            if (insideTextDeeperThan !== null && indentation.length > insideTextDeeperThan) insideText = true;
            else insideTextDeeperThan = null;
            if (!insideText && !COMMENT_LINE.test(content) && !KEYWORD.test(content)) {
                // An attribute list that opens on this line and closes on a later one: the tag is all of those lines.
                const opensAt = (TAG_START.exec(content)?.[0].length ?? 0);
                if (content[opensAt] === '(' && endOfAttributes(content, opensAt) === -1) {
                    const closesAt = endOfAttributes(source, start + indentation.length + opensAt);
                    if (closesAt !== -1) {
                        while (offset < closesAt && number + 1 < rawLines.length) {
                            number += 1;
                            offset += rawLines[number].length + 1;
                        }
                        text = source.slice(start, Math.min(offset - 1, source.length)).replace(/\r$/, '');
                        content = text.slice(indentation.length).trimEnd();
                    }
                }
            }
            if (!insideText && (COMMENT_LINE.test(content) || opensATextBlock(content))) insideTextDeeperThan = indentation.length;
        }
        lines.push({ start, end: start + text.length, indentation, content, insideText });
    }
    return lines;
}

function bodyLines(lines: readonly PugLine[]): number[] {
    return lines.flatMap((line, index) => (!line.insideText && BODY_TAG.test(line.content) ? [index] : []));
}

/** How many `body` tags the template has. */
export function countPugBodies(source: string): number {
    return bodyLines(linesOf(source)).length;
}

/** The template this one extends (`extends layout`), as written: a list with one entry, or none. */
export function pugExtendsTargets(source: string): string[] {
    return linesOf(source).flatMap((line) => {
        const match = !line.insideText ? /^extends\s+(\S.*)$/.exec(line.content) : null;
        return match ? [match[1].trim()] : [];
    });
}

/** Every file the template includes (`include partials/header`), as written, wherever in the template the line stands. */
export function pugIncludeTargets(source: string): string[] {
    return linesOf(source).flatMap((line) => {
        const match = !line.insideText ? /^include\s+(\S.*)$/.exec(line.content) : null;
        return match ? [match[1].trim()] : [];
    });
}

/** A template's text in two kinds: what it shows where it stands, and what its mixins would show where they are called. */
export interface PugParts {
    /** The template without its mixin definitions. */
    readonly outside: string;
    readonly mixins: ReadonlyArray<{ readonly name: string; readonly body: string }>;
}

/**
 * The template apart from its mixins. `mixin name(...)` and the lines below it that are indented deeper define a
 * mixin: they show nothing until the mixin is called (`+name`), so what is in them is on a page only then.
 */
export function pugMixinParts(source: string): PugParts {
    const outside: string[] = [];
    const mixins: Array<{ name: string; body: string[] }> = [];
    let inside: { indentation: number; body: string[] } | null = null;
    for (const line of linesOf(source)) {
        const text = source.slice(line.start, line.end);
        if (inside !== null && (line.content === '' || line.indentation.length > inside.indentation)) {
            inside.body.push(text);
            continue;
        }
        inside = null;
        const mixin = !line.insideText ? /^mixin\s+([\w-]+)/.exec(line.content) : null;
        if (mixin) {
            inside = { indentation: line.indentation.length, body: [] };
            mixins.push({ name: mixin[1], body: inside.body });
        } else {
            outside.push(text);
        }
    }
    return { outside: outside.join('\n'), mixins: mixins.map((mixin) => ({ name: mixin.name, body: mixin.body.join('\n') })) };
}

/**
 * The mixins a piece of a template calls: `+name`, `+name(args)`, also after a tag and a colon (`li: +link`).
 * `*` stands for a call whose name is worked out when the page is made (`+#{name}`): any mixin may be meant.
 */
export function pugMixinCalls(text: string): string[] {
    return linesOf(text).flatMap((line) => {
        if (line.insideText) return [];
        const call = /(?:^|:\s*)\+(#\{|[\w-]+)/.exec(line.content);
        return call ? [call[1] === '#{' ? '*' : call[1]] : [];
    });
}

/** True when the template declares a block for other templates to fill (`block content`): the mark of a layout. */
export function declaresPugBlocks(source: string): boolean {
    return linesOf(source).some((line) => !line.insideText && /^block\s+(?!append\b|prepend\b)[\w-]+/.test(line.content));
}

function indentUnitOfTemplate(lines: readonly PugLine[]): string {
    let smallest = 0;
    for (const line of lines) {
        if (line.content === '' || line.indentation === '') continue;
        if (line.indentation.startsWith('\t')) return '\t';
        if (smallest === 0 || line.indentation.length < smallest) smallest = line.indentation.length;
    }
    return ' '.repeat(smallest || 2);
}

export function addScriptToPugBody(source: string, scriptLine: string): PugBodyResult {
    const lines = linesOf(source);
    const bodies = bodyLines(lines);
    if (bodies.length === 0) return { ok: false, reason: 'no-body' };
    if (bodies.length > 1) return { ok: false, reason: 'several-bodies' };

    const bodyIndex = bodies[0];
    const body = lines[bodyIndex];
    if (!isBodyTagAlone(body.content)) return { ok: false, reason: 'body-line-has-content' };

    // The children of body: the lines below it that are indented deeper, up to the first line that is not.
    let firstChild: PugLine | null = null;
    let lastChildLine: PugLine | null = null;
    for (const line of lines.slice(bodyIndex + 1)) {
        if (line.content === '') continue;
        if (line.indentation.length <= body.indentation.length) break;
        firstChild ??= line;
        lastChildLine = line;
    }

    const childIndentation = firstChild ? firstChild.indentation : body.indentation + indentUnitOfTemplate(lines);
    const insertAt = (lastChildLine ?? body).end;
    return { ok: true, text: source.slice(0, insertAt) + lineEndingOf(source) + childIndentation + scriptLine + source.slice(insertAt) };
}

/** The direct children of the template's one body: the lines one step below it, not what is nested in them. */
function childrenOfBody(lines: readonly PugLine[]): PugLine[] {
    const bodies = bodyLines(lines);
    if (bodies.length !== 1 || !isBodyTagAlone(lines[bodies[0]].content)) return [];
    const body = lines[bodies[0]];
    const block: PugLine[] = [];
    for (const line of lines.slice(bodies[0] + 1)) {
        if (line.content === '') continue;
        if (line.indentation.length <= body.indentation.length) break;
        block.push(line);
    }
    const childIndentation = block[0]?.indentation.length;
    return block.filter((line) => line.indentation.length === childIndentation && !line.insideText);
}

/**
 * The partials a page includes at the end of its body, as written (`../common/scripts`): the `include` lines among
 * the last children of body, where pages keep the scripts they share. Scripts and comments may stand among them
 * and after them; the first other element, read from the end, is where the page's content begins.
 */
export function includesAtTheEndOfBody(source: string): string[] {
    const included: string[] = [];
    for (const child of childrenOfBody(linesOf(source)).reverse()) {
        const include = /^include\s+(\S.*)$/.exec(child.content);
        if (include) included.unshift(include[1].trim());
        else if (!/^script(?![\w-])/.test(child.content) && !COMMENT_LINE.test(child.content)) break;
    }
    return included;
}

export type PugPartialResult =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly reason: 'empty' | 'ends-inside-a-block' };

/**
 * The script as the last line of a partial: a line of its own at the partial's own level, after everything that is
 * there. A partial has no body, so every page that includes it gets the script where the include stands. Refused
 * when the partial ends inside something unfinished, where a new line would be read as part of it or cut it short:
 * a block of plain text (`script.` and its lines), a line of piped text, or a tag whose attributes are not closed.
 */
export function appendToPugPartial(source: string, scriptLine: string): PugPartialResult {
    const lines = linesOf(source).filter((line) => line.content !== '');
    const last = lines[lines.length - 1];
    if (!last) return { ok: false, reason: 'empty' };
    const nodes = lines.filter((line) => !line.insideText);
    const level = nodes.reduce((shallowest, line) => (line.indentation.length < shallowest.length ? line.indentation : shallowest), nodes[0]?.indentation ?? '');
    // The last node at the partial's own level, with everything nested in it.
    const lastNodeAt = lines.map((line) => !line.insideText && line.indentation === level).lastIndexOf(true);
    const lastNode = lines.slice(Math.max(lastNodeAt, 0)).map((line) => line.content).join('\n');
    const unclosed = (lastNode.match(/\(/g) ?? []).length > (lastNode.match(/\)/g) ?? []).length;
    if (last.insideText || last.content.startsWith('|') || unclosed) return { ok: false, reason: 'ends-inside-a-block' };
    return { ok: true, text: source.slice(0, last.end) + lineEndingOf(source) + level + scriptLine + source.slice(last.end) };
}
