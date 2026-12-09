import { describe, expect, it } from 'vitest';
import { addScriptToPugBody, countPugBodies, pugExtendsTargets } from './pug.ts';
import { fixture, testProjectFile } from './test-support.ts';

const SCRIPT = 'script(async src="https://cdn.ronza.ai/w/pk_test123.js")';

function added(source: string): string {
    const result = addScriptToPugBody(source, SCRIPT);
    if (!result.ok) throw new Error(`not added: ${result.reason}`);
    return result.text;
}

describe('the script as the last child of body in a Pug layout', () => {
    it('is added after the last child, with the children\'s indentation', () => {
        const before = testProjectFile('express-pug', 'views/layout.pug');
        expect(added(before)).toBe(`${before}        ${SCRIPT}\n`);
    });

    it('keeps tabs, and a body tag that carries a class', () => {
        const before = fixture('pug/layout-tabs.pug');
        expect(added(before)).toBe(`${before}\t\t${SCRIPT}\n`);
    });

    it('goes after the last child when more of the file follows the body', () => {
        const before = 'html\n  body\n    h1 Hello\n    p\n      | Text\n\n  //- after the body\n';
        expect(added(before)).toBe(`html\n  body\n    h1 Hello\n    p\n      | Text\n    ${SCRIPT}\n\n  //- after the body\n`);
    });

    it('keeps a file that does not end with a line break that way', () => {
        expect(added('html\n  body\n    h1 Hello')).toBe(`html\n  body\n    h1 Hello\n    ${SCRIPT}`);
    });

    it('keeps CRLF line endings', () => {
        expect(added('html\r\n  body\r\n    h1 Hello\r\n')).toBe(`html\r\n  body\r\n    h1 Hello\r\n    ${SCRIPT}\r\n`);
    });

    it('indents one step deeper than an empty body', () => {
        expect(added('html\n    head\n        title Hello\n    body\n')).toBe(`html\n    head\n        title Hello\n    body\n        ${SCRIPT}\n`);
        expect(added('html\n\thead\n\tbody\n')).toBe(`html\n\thead\n\tbody\n\t\t${SCRIPT}\n`);
    });

    it('does not take a body inside a script block or a comment for the tag', () => {
        const before = fixture('pug/layout-block-text.pug');
        expect(countPugBodies(before)).toBe(1);
        expect(added(before)).toBe(`${before}        ${SCRIPT}\n`);
    });

    it('refuses a file with no body tag, with two, or with content on the body line', () => {
        expect(addScriptToPugBody(testProjectFile('express-pug', 'views/index.pug'), SCRIPT)).toEqual({ ok: false, reason: 'no-body' });
        expect(addScriptToPugBody('html\n  body\n    p One\n  body\n    p Two\n', SCRIPT)).toEqual({ ok: false, reason: 'several-bodies' });
        expect(addScriptToPugBody('html\n  body: block content\n', SCRIPT)).toEqual({ ok: false, reason: 'body-line-has-content' });
        expect(addScriptToPugBody('html\n  body Hello\n', SCRIPT)).toEqual({ ok: false, reason: 'body-line-has-content' });
    });
});

describe('what a Pug template extends', () => {
    it('reads the extends line', () => {
        expect(pugExtendsTargets(testProjectFile('express-pug', 'views/index.pug'))).toEqual(['layout']);
        expect(pugExtendsTargets('extends ../layouts/main.pug\n\nblock content\n')).toEqual(['../layouts/main.pug']);
        expect(pugExtendsTargets(testProjectFile('express-pug', 'views/layout.pug'))).toEqual([]);
    });
});
