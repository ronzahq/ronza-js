import { endOfLine, lineEndingOf, startOfLine } from './text.ts';

/**
 * The install line in an HTML page or an Astro layout: on a line of its own, just above the closing body tag. The
 * edit is made only when that tag is found exactly once.
 */
export type ClosingBodyResult =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly reason: 'no-closing-body' | 'several-closing-bodies' };

const CLOSING_BODY_TAG = /<\/body\s*>/gi;

/** How many closing body tags the text has. */
export function countClosingBodies(source: string): number {
    return [...source.matchAll(CLOSING_BODY_TAG)].length;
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

export function insertAboveClosingBody(source: string, line: string): ClosingBodyResult {
    const closingTags = [...source.matchAll(CLOSING_BODY_TAG)];
    if (closingTags.length === 0) return { ok: false, reason: 'no-closing-body' };
    if (closingTags.length > 1) return { ok: false, reason: 'several-closing-bodies' };

    const tagOffset = closingTags[0].index;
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
