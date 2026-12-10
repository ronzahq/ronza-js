import { lineEndingOf } from './text.ts';

/**
 * The script tag in a Pug layout: the last child of `body`, with the indentation the file already uses. Pug is read
 * line by line, which is how Pug itself is written: one tag a line, nesting by indentation.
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
/** A tag that ends in a dot starts a block of plain text: `script.`, `p.lead.`, `style(type="text/css").`. */
const TEXT_BLOCK_OPENER = /^(?:[A-Za-z][\w:-]*)?(?:[.#][\w-]+)*(?:\(.*\))?\.$/;
/** `body`, with or without classes, an id or attributes. */
const BODY_TAG = /^body(?![\w-])/;
/** The same with nothing after it on the line, so that its children are the lines below. */
const BODY_TAG_ALONE = /^body(?:[.#][\w-]+)*(?:\((?:[^()]|\([^()]*\))*\))?(?:[.#][\w-]+)*$/;

function linesOf(source: string): PugLine[] {
    const lines: PugLine[] = [];
    let insideTextDeeperThan: number | null = null;
    let offset = 0;
    for (const rawLine of source.split('\n')) {
        const text = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        const indentation = /^[ \t]*/.exec(text)?.[0] ?? '';
        const content = text.slice(indentation.length).trimEnd();
        let insideText = false;
        if (content !== '') {
            if (insideTextDeeperThan !== null && indentation.length > insideTextDeeperThan) insideText = true;
            else insideTextDeeperThan = null;
            if (!insideText && (COMMENT_LINE.test(content) || TEXT_BLOCK_OPENER.test(content))) insideTextDeeperThan = indentation.length;
        }
        lines.push({ start: offset, end: offset + text.length, indentation, content, insideText });
        offset += rawLine.length + 1;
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
    if (!BODY_TAG_ALONE.test(body.content)) return { ok: false, reason: 'body-line-has-content' };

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
    if (bodies.length !== 1 || !BODY_TAG_ALONE.test(lines[bodies[0]].content)) return [];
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
