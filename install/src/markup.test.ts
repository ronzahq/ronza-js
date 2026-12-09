import { describe, expect, it } from 'vitest';
import { insertAboveClosingBody } from './markup.ts';
import { fixture, testProjectFile, TEST_LINE } from './test-support.ts';

function inserted(source: string, line: string = TEST_LINE): string {
    const result = insertAboveClosingBody(source, line);
    if (!result.ok) throw new Error(`not inserted: ${result.reason}`);
    return result.text;
}

describe('the line above the closing body tag', () => {
    it('goes on its own line, indented like the content of the body', () => {
        const before = testProjectFile('html', 'index.html');
        expect(inserted(before)).toBe(before.replace(
            '        </main>\n    </body>',
            `        </main>\n        ${TEST_LINE}\n    </body>`,
        ));
    });

    it('follows a page indented by two spaces whose body tag is not indented', () => {
        const before = testProjectFile('html', 'pages/contact.html');
        expect(inserted(before)).toBe(before.replace('  </main>\n</body>', `  </main>\n  ${TEST_LINE}\n</body>`));
    });

    it('keeps CRLF line endings, on the new line too', () => {
        const before = fixture('html/crlf.html');
        expect(before).toContain('\r\n');
        const after = inserted(before);
        expect(after).toBe(before.replace('    <h1>Acme Coffee</h1>\r\n</body>', `    <h1>Acme Coffee</h1>\r\n    ${TEST_LINE}\r\n</body>`));
        expect(after.replace(/\r\n/g, '')).not.toContain('\n');
    });

    it('keeps tabs', () => {
        const before = fixture('html/tabs.html');
        expect(inserted(before)).toBe(before.replace('\t\t</footer>\n\t</body>', `\t\t</footer>\n\t\t${TEST_LINE}\n\t</body>`));
    });

    it('splits a page written on one line just before the closing tag', () => {
        const before = fixture('html/one-line.html');
        expect(inserted(before)).toBe(before.replace('</body>', `\n${TEST_LINE}\n</body>`));
    });

    it('accepts the tag in capitals', () => {
        expect(inserted('<BODY>\n<P>Hello</P>\n</BODY>\n')).toBe(`<BODY>\n<P>Hello</P>\n${TEST_LINE}\n</BODY>\n`);
    });

    it('changes nothing but the one new line', () => {
        for (const before of [testProjectFile('html', 'about.html'), fixture('html/crlf.html'), fixture('html/tabs.html')]) {
            const after = inserted(before);
            const eol = before.includes('\r\n') ? '\r\n' : '\n';
            const withoutTheLine = after.split(eol).filter((line) => !line.includes(TEST_LINE)).join(eol);
            expect(withoutTheLine).toBe(before);
        }
    });

    it('leaves out a page with no closing body tag', () => {
        expect(insertAboveClosingBody(fixture('html/no-closing-body.html'), TEST_LINE)).toEqual({ ok: false, reason: 'no-closing-body' });
    });

    it('does not take a closing tag written inside a script for the page\'s own', () => {
        const scripted = '<html>\n<body>\n<script>\ndocument.write("</body>");\n</script>\n<p>The page goes on in an include.</p>\n';
        expect(insertAboveClosingBody(scripted, TEST_LINE)).toEqual({ ok: false, reason: 'no-closing-body' });
        const withARealOne = `${scripted}</body>\n</html>\n`;
        expect(inserted(withARealOne)).toBe(`${scripted}${TEST_LINE}\n</body>\n</html>\n`);
    });

    it('does not take a closing tag inside a comment, a style or a template for the page\'s own', () => {
        expect(insertAboveClosingBody('<html>\n<body>\n<p>Hello</p>\n<!-- </body> was here once -->\n', TEST_LINE)).toEqual({ ok: false, reason: 'no-closing-body' });
        const before = '<html>\n<body>\n<!--\n</body>\n-->\n<style>/* </body> */</style>\n<template><body></body></template>\n<p>Hello</p>\n</body>\n</html>\n';
        expect(inserted(before)).toBe(before.replace('<p>Hello</p>\n</body>', `<p>Hello</p>\n${TEST_LINE}\n</body>`));
    });

    it('does not read the code at the top of an Astro file as markup', () => {
        const before = '---\nconst closing = "</body>";\n---\n<html>\n    <body>\n        <slot />\n    </body>\n</html>\n';
        expect(inserted(before)).toBe(before.replace('        <slot />\n    </body>', `        <slot />\n        ${TEST_LINE}\n    </body>`));
    });

    it('accepts white space, a comment and the closing html tag after the closing body tag, and nothing else', () => {
        const ending = '</body>\n</html>  \n<!-- served by the static host -->\n\n';
        expect(inserted(`<html>\n<body>\n<p>Hello</p>\n${ending}`)).toBe(`<html>\n<body>\n<p>Hello</p>\n${TEST_LINE}\n${ending}`);
        expect(inserted('<body>\n<p>Hello</p>\n</body>')).toBe(`<body>\n<p>Hello</p>\n${TEST_LINE}\n</body>`);
        expect(insertAboveClosingBody('<html>\n<body>\n<p>Hello</p>\n</body>\n<script src="/late.js"></script>\n</html>\n', TEST_LINE)).toEqual({ ok: false, reason: 'content-after-closing-body' });
        expect(insertAboveClosingBody('<body>\n<p>One</p>\n</body>\n<p>Two</p>\n', TEST_LINE)).toEqual({ ok: false, reason: 'content-after-closing-body' });
    });

    it('leaves out a page with two closing body tags', () => {
        expect(insertAboveClosingBody(fixture('html/two-bodies.html'), TEST_LINE)).toEqual({ ok: false, reason: 'several-closing-bodies' });
        expect(insertAboveClosingBody(fixture('astro/Layout-two-bodies.astro'), TEST_LINE)).toEqual({ ok: false, reason: 'several-closing-bodies' });
    });
});
