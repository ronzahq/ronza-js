import { describe, expect, it } from 'vitest';
import { unifiedDiff } from './diff.ts';

describe('the diff shown before a change', () => {
    it('shows an added line with three lines around it', () => {
        const before = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', ''].join('\n');
        const after = ['one', 'two', 'three', 'four', 'new', 'five', 'six', 'seven', 'eight', ''].join('\n');
        expect(unifiedDiff('pages/index.html', before, after)).toBe([
            '--- a/pages/index.html',
            '+++ b/pages/index.html',
            '@@ -2,6 +2,7 @@',
            ' two',
            ' three',
            ' four',
            '+new',
            ' five',
            ' six',
            ' seven',
            '',
        ].join('\n'));
    });

    it('shows two far-apart changes as two parts', () => {
        const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
        const changed = [...lines];
        changed.splice(1, 0, 'first new');
        changed.splice(18, 1, 'line 18 changed');
        const diff = unifiedDiff('a.txt', `${lines.join('\n')}\n`, `${changed.join('\n')}\n`);
        expect(diff.match(/^@@ /gm)).toHaveLength(2);
        expect(diff).toContain('@@ -1,4 +1,5 @@\n line 1\n+first new\n line 2\n line 3\n line 4\n');
        expect(diff).toContain('-line 18\n+line 18 changed\n');
    });

    it('shows a new file whole', () => {
        expect(unifiedDiff('app/ronza-chat.tsx', null, 'a\nb\n')).toBe('--- /dev/null\n+++ b/app/ronza-chat.tsx\n@@ -0,0 +1,2 @@\n+a\n+b\n');
    });

    it('shows CRLF files without the carriage returns', () => {
        expect(unifiedDiff('a.html', 'one\r\ntwo\r\n', 'one\r\nnew\r\ntwo\r\n')).toBe('--- a/a.html\n+++ b/a.html\n@@ -1,2 +1,3 @@\n one\n+new\n two\n');
    });

    it('shows the project\'s text and the file\'s name without control characters, which could repaint the terminal', () => {
        const escape = '\u001b';
        const diff = unifiedDiff(`pages/${escape}[2Jindex.html`, `one${escape}[31m\n\ttwo\u0007\n`, `one${escape}[31m\nnew${escape}]0;title\u0007\n\ttwo\u0007\n`);
        expect(diff).toBe('--- a/pages/[2Jindex.html\n+++ b/pages/[2Jindex.html\n@@ -1,2 +1,3 @@\n one[31m\n+new]0;title\n \ttwo\n');
    });

    it('is empty when nothing changed', () => {
        expect(unifiedDiff('a.txt', 'same\n', 'same\n')).toBe('');
    });
});
