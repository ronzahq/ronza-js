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
