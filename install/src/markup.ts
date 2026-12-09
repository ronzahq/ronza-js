import { endOfLine, lineEndingOf, startOfLine } from './text.ts';

/**
 * The install line in an HTML page or an Astro layout: on a line of its own, just above the closing body tag.
 *
 * The edit is made only at the page's one real closing body tag. A `</body>` written inside a script (a string), a
 * style, a template or a comment is not the page's own, and a closing tag with more of the page after it is not
 * where a page ends. In both cases the page is left alone.
 */
export type ClosingBodyResult =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly reason: 'no-closing-body' | 'several-closing-bodies' | 'content-after-closing-body' };

export interface ClosingBodyOptions {
    /**
     * An Astro file may carry its own `<style>` and `<script>` blocks after the page's markup. They belong to the
     * component, not to the page that is sent, so they may follow the closing tag there.
     */
    readonly blocksMayFollow?: boolean;
}

type Span = readonly [start: number, end: number];

const CLOSING_BODY_TAG = /<\/body\s*>/gi;
const OPAQUE_OPENER = /<!--|<(script|style|template)\b/gi;
/** The code between `---` lines at the top of an Astro file (or the settings at the top of a generator's page). */
const TOP_BLOCK = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** The parts of the text that are not markup: comments, and what is inside script, style and template elements. */
function opaqueSpans(source: string): Span[] {
    const spans: Span[] = [];
    let position = 0;
    const topBlock = TOP_BLOCK.exec(source);
    if (topBlock) {
        spans.push([0, topBlock[0].length]);
        position = topBlock[0].length;
    }
    for (;;) {
        OPAQUE_OPENER.lastIndex = position;
        const opener = OPAQUE_OPENER.exec(source);
        if (!opener) return spans;
        let end = source.length;
        if (opener[0] === '<!--') {
            const closed = source.indexOf('-->', opener.index + 4);
            if (closed !== -1) end = closed + 3;
        } else {
            const closer = new RegExp(`</${opener[1]}\\s*>`, 'gi');
            closer.lastIndex = opener.index;
            const closed = closer.exec(source);
            if (closed) end = closed.index + closed[0].length;
        }
        spans.push([opener.index, end]);
        position = end;
    }
}

/** The closing body tags that are markup, as `[start, end]`. */
function closingBodies(source: string): Span[] {
    const opaque = opaqueSpans(source);
    return [...source.matchAll(CLOSING_BODY_TAG)]
        .map((match): Span => [match.index, match.index + match[0].length])
        .filter(([start]) => !opaque.some(([from, to]) => start >= from && start < to));
}

/** How many closing body tags the page's markup has. */
export function countClosingBodies(source: string): number {
    return closingBodies(source).length;
}

/** True when only white space, comments and `</html>` follow (and, where allowed, script and style blocks). */
function onlyTheEndFollows(source: string, from: number, blocksMayFollow: boolean): boolean {
    const rest = source.slice(from);
    const withoutComments = rest.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
    const withoutBlocks = blocksMayFollow ? withoutComments.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '') : withoutComments;
    return /^\s*(?:<\/html\s*>)?\s*$/i.test(withoutBlocks);
}

/** The indentation of the last line with something on it before `offset`, or null when there is none. */
function indentationOfLineBefore(source: string, offset: number): string | null {
    let lineStartOffset = offset;
    while (lineStartOffset > 0) {
        lineStartOffset = startOfLine(source, lineStartOffset - 1);
        const line = source.slice(lineStartOffset, endOfLine(source, lineStartOffset));
        if (line.trim() !== '') return /^[ \t]*/.exec(line)?.[0] ?? '';
    }
    return null;
}

export function insertAboveClosingBody(source: string, line: string, options: ClosingBodyOptions = {}): ClosingBodyResult {
    const closingTags = closingBodies(source);
    if (closingTags.length === 0) return { ok: false, reason: 'no-closing-body' };
    if (closingTags.length > 1) return { ok: false, reason: 'several-closing-bodies' };

    const [tagOffset, tagEnd] = closingTags[0];
    if (!onlyTheEndFollows(source, tagEnd, options.blocksMayFollow === true)) return { ok: false, reason: 'content-after-closing-body' };

    const lineStartOffset = startOfLine(source, tagOffset);
    const beforeTheTag = source.slice(lineStartOffset, tagOffset);
    const lineEnding = lineEndingOf(source);

    if (/^[ \t]*$/.test(beforeTheTag)) {
        // The usual page: the tag starts its line. The new line is indented like the line above it, which is the
        // last thing inside the body, unless that line is indented less than the tag itself.
        const indentationAbove = indentationOfLineBefore(source, lineStartOffset);
        const indentation = indentationAbove !== null && indentationAbove.startsWith(beforeTheTag) ? indentationAbove : beforeTheTag;
        return { ok: true, text: source.slice(0, lineStartOffset) + indentation + line + lineEnding + source.slice(lineStartOffset) };
    }

    // Something stands before the tag on its line (a page written on one line, say): the line is split there.
    const indentation = /^[ \t]*/.exec(beforeTheTag)?.[0] ?? '';
    return { ok: true, text: source.slice(0, tagOffset) + lineEnding + indentation + line + lineEnding + indentation + source.slice(tagOffset) };
}
