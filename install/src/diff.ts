import { printable, withoutControlCharacters } from './terminal.ts';

/**
 * A unified diff of one file, for showing a change before it is made. Small on purpose: the installer's changes are
 * a few added lines, so the lines the two versions share at the start and at the end are set aside first and only
 * the part between them is compared.
 */

type DiffOperation = { readonly kind: ' ' | '-' | '+'; readonly text: string };

function linesForDiff(text: string): string[] {
    const lines = text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
    if (lines[lines.length - 1] === '') lines.pop();
    return lines;
}

/** The longest common subsequence of two short lists of lines, as operations. */
function compareMiddle(before: readonly string[], after: readonly string[]): DiffOperation[] {
    // Too large to compare line by line: shown as all removed, then all added. Never the case for the installer's own changes.
    if (before.length * after.length > 4_000_000) {
        return [...before.map((text) => ({ kind: '-' as const, text })), ...after.map((text) => ({ kind: '+' as const, text }))];
    }
    const lengths: number[][] = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
    for (let beforeIndex = before.length - 1; beforeIndex >= 0; beforeIndex -= 1) {
        for (let afterIndex = after.length - 1; afterIndex >= 0; afterIndex -= 1) {
            lengths[beforeIndex][afterIndex] = before[beforeIndex] === after[afterIndex]
                ? lengths[beforeIndex + 1][afterIndex + 1] + 1
                : Math.max(lengths[beforeIndex + 1][afterIndex], lengths[beforeIndex][afterIndex + 1]);
        }
    }
    const operations: DiffOperation[] = [];
    let beforeIndex = 0;
    let afterIndex = 0;
    while (beforeIndex < before.length && afterIndex < after.length) {
        if (before[beforeIndex] === after[afterIndex]) {
            operations.push({ kind: ' ', text: before[beforeIndex] });
            beforeIndex += 1;
            afterIndex += 1;
        } else if (lengths[beforeIndex + 1][afterIndex] >= lengths[beforeIndex][afterIndex + 1]) {
            operations.push({ kind: '-', text: before[beforeIndex] });
            beforeIndex += 1;
        } else {
            operations.push({ kind: '+', text: after[afterIndex] });
            afterIndex += 1;
        }
    }
    for (; beforeIndex < before.length; beforeIndex += 1) operations.push({ kind: '-', text: before[beforeIndex] });
    for (; afterIndex < after.length; afterIndex += 1) operations.push({ kind: '+', text: after[afterIndex] });
    return operations;
}

function operationsBetween(before: readonly string[], after: readonly string[]): DiffOperation[] {
    let sharedStart = 0;
    while (sharedStart < before.length && sharedStart < after.length && before[sharedStart] === after[sharedStart]) sharedStart += 1;
    let sharedEnd = 0;
    while (
        sharedEnd < before.length - sharedStart && sharedEnd < after.length - sharedStart
        && before[before.length - 1 - sharedEnd] === after[after.length - 1 - sharedEnd]
    ) sharedEnd += 1;
    return [
        ...before.slice(0, sharedStart).map((text) => ({ kind: ' ' as const, text })),
        ...compareMiddle(before.slice(sharedStart, before.length - sharedEnd), after.slice(sharedStart, after.length - sharedEnd)),
        ...before.slice(before.length - sharedEnd).map((text) => ({ kind: ' ' as const, text })),
    ];
}

/**
 * `before` is null for a file that does not exist yet. Returns '' when the two are the same. CRLF files are shown
 * without their carriage returns.
 */
export function unifiedDiff(filePath: string, before: string | null, after: string, contextLines: number = 3): string {
    const operations = operationsBetween(before === null ? [] : linesForDiff(before), linesForDiff(after));
    const changedIndexes = operations.flatMap((operation, index) => (operation.kind === ' ' ? [] : [index]));
    if (changedIndexes.length === 0) return '';

    // Each part: a run of changes with `contextLines` unchanged lines around it; runs closer than that are one part.
    const parts: Array<{ from: number; to: number }> = [];
    for (const index of changedIndexes) {
        const from = Math.max(0, index - contextLines);
        const to = Math.min(operations.length - 1, index + contextLines);
        const last = parts[parts.length - 1];
        if (last && from <= last.to + 1) last.to = to;
        else parts.push({ from, to });
    }

    // The diff is for a person's terminal, and the text is the project's own, which may come from anywhere (a cloned
    // repository): control characters are left out, so nothing in a file or its name can repaint the terminal.
    const shownPath = printable(filePath, 500);
    const output = [before === null ? '--- /dev/null' : `--- a/${shownPath}`, `+++ b/${shownPath}`];
    let beforeLine = 1;
    let afterLine = 1;
    let cursor = 0;
    for (const part of parts) {
        for (; cursor < part.from; cursor += 1) {
            if (operations[cursor].kind !== '+') beforeLine += 1;
            if (operations[cursor].kind !== '-') afterLine += 1;
        }
        const partOperations = operations.slice(part.from, part.to + 1);
        const beforeCount = partOperations.filter((operation) => operation.kind !== '+').length;
        const afterCount = partOperations.filter((operation) => operation.kind !== '-').length;
        output.push(`@@ -${beforeCount === 0 ? beforeLine - 1 : beforeLine},${beforeCount} +${afterCount === 0 ? afterLine - 1 : afterLine},${afterCount} @@`);
        for (const operation of partOperations) output.push(operation.kind + withoutControlCharacters(operation.text, '\t'));
    }
    return `${output.join('\n')}\n`;
}
