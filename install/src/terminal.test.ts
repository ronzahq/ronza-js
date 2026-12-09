import { describe, expect, it } from 'vitest';
import { isYes, printable, windowsCommandLine, withoutControlCharacters } from './terminal.ts';

describe('text from the server, before it is printed', () => {
    it('loses its control characters, so it cannot move the cursor or recolour the terminal', () => {
        expect(printable('Mug\u001b[31m helper\u0007\r\n')).toBe('Mug[31m helper');
        expect(printable('café ☃ \u{1F600}')).toBe('café ☃ \u{1F600}');
        expect(printable('a\u009bb\u007fc')).toBe('abc');
    });

    it('is cut when it is very long', () => {
        expect(printable('x'.repeat(500))).toBe(`${'x'.repeat(200)}…`);
    });

    it('can keep line breaks and tabs, for a prompt of several lines', () => {
        expect(withoutControlCharacters('one\n\ttwo\u001b[2J\r\n', '\n\t')).toBe('one\n\ttwo[2J\n');
    });
});

describe('a yes', () => {
    it('is y or yes in any case, and nothing else', () => {
        for (const answer of ['y', 'Y', 'yes', 'YES', ' yes ']) expect(isYes(answer)).toBe(true);
        for (const answer of ['', 'n', 'no', 'yep', 'ok', 'yes please']) expect(isYes(answer)).toBe(false);
    });
});

describe('a command for the Windows shell', () => {
    it('is one line, with the plain words as they are', () => {
        expect(windowsCommandLine('npm', ['install', '--ignore-scripts', '@ronza.ai/react'])).toBe('npm install --ignore-scripts @ronza.ai/react');
        expect(windowsCommandLine('yarn', ['add', '--mode=skip-build', '@ronza.ai/react'])).toBe('yarn add --mode=skip-build @ronza.ai/react');
    });

    it('puts a path with spaces in quotes, so that it stays one word', () => {
        expect(windowsCommandLine('C:\\Program Files\\nodejs\\npm.cmd', ['install', '--prefix', 'C:\\Users\\Ada Lovelace\\site']))
            .toBe('"C:\\Program Files\\nodejs\\npm.cmd" install --prefix "C:\\Users\\Ada Lovelace\\site"');
    });

    it('quotes what the shell would read as its own signs, and an empty word', () => {
        expect(windowsCommandLine('npm', ['install', 'a&b', 'c|d', '', 'e^f', '50%'])).toBe('npm install "a&b" "c|d" "" "e^f" "50%"');
        expect(windowsCommandLine('npm', ['say "hi"', 'ends with\\'])).toBe('npm "say \\"hi\\"" "ends with\\\\"');
    });
});
