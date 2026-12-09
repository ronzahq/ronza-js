/**
 * Small helpers for changing a text file by position. Every change the installer makes is an insertion (or a
 * replacement of the one place it edits) at a known offset, so the lines it does not touch keep their exact bytes.
 */

export type LineEnding = '\n' | '\r\n';

export interface TextEdit {
    /** Offsets in the original text. An insertion has `start === end`. */
    readonly start: number;
    readonly end: number;
    readonly text: string;
}

/** Applies edits that do not overlap. Two insertions at one offset keep the order they were given in. */
export function applyEdits(source: string, edits: readonly TextEdit[]): string {
    const ordered = edits
        .map((edit, index) => ({ edit, index }))
        .sort((first, second) => (first.edit.start - second.edit.start) || (first.index - second.index));
    let result = '';
    let position = 0;
    for (const { edit } of ordered) {
        if (edit.start < position) throw new Error('edits overlap');
        result += source.slice(position, edit.start) + edit.text;
        position = edit.end;
    }
    return result + source.slice(position);
}

/** The line ending the file uses: that of its first line break. A file with none gets `\n`. */
export function lineEndingOf(source: string): LineEnding {
    const firstBreak = source.indexOf('\n');
    return firstBreak > 0 && source[firstBreak - 1] === '\r' ? '\r\n' : '\n';
}

/** The offset where the line holding `offset` starts. */
export function startOfLine(source: string, offset: number): number {
    return source.lastIndexOf('\n', offset - 1) + 1;
}

/** The offset where the line holding `offset` ends, before its line break. */
export function endOfLine(source: string, offset: number): number {
    const lineBreak = source.indexOf('\n', offset);
    if (lineBreak === -1) return source.length;
    return lineBreak > 0 && source[lineBreak - 1] === '\r' && lineBreak - 1 >= offset ? lineBreak - 1 : lineBreak;
}

/** The spaces and tabs the line holding `offset` starts with. */
export function indentationOfLine(source: string, offset: number): string {
    const lineStartOffset = startOfLine(source, offset);
    const match = /^[ \t]*/.exec(source.slice(lineStartOffset, endOfLine(source, lineStartOffset)));
    return match ? match[0] : '';
}

function isBlank(text: string): boolean {
    return /^[ \t]*$/.test(text);
}

/** True when the text from `start` to `end` has its line to itself: only spaces and tabs before and after. */
export function standsOnItsOwnLines(source: string, start: number, end: number, allowedAfter: RegExp = /^[ \t]*$/): boolean {
    return isBlank(source.slice(startOfLine(source, start), start)) && allowedAfter.test(source.slice(end, endOfLine(source, end)));
}

/**
 * One step of indentation in this file: a tab when lines start with tabs, otherwise the smallest run of leading
 * spaces. Four spaces when the file has no indented line. Lines of a block comment (` * ...`) are not counted.
 */
export function indentUnitOf(source: string): string {
    let smallest = 0;
    for (const line of source.split('\n')) {
        if (line.startsWith('\t')) return '\t';
        const match = /^( +)(\S)/.exec(line);
        if (!match || match[2] === '*') continue;
        if (smallest === 0 || match[1].length < smallest) smallest = match[1].length;
    }
    return ' '.repeat(smallest || 4);
}
