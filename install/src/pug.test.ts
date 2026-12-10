import { describe, expect, it } from 'vitest';
import { addScriptToPugBody, appendToPugPartial, countPugBodies, includesAtTheEndOfBody, pugExtendsTargets } from './pug.ts';
import { fixture, pugPage, testProjectFile } from './test-support.ts';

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

describe('the partials a page includes at the end of its body', () => {
    it('are the includes among the last children of body, with the scripts and comments around them', () => {
        expect(includesAtTheEndOfBody(pugPage('Home', ['include ../common/scripts']))).toEqual(['../common/scripts']);
        expect(includesAtTheEndOfBody(pugPage('Home', ['include common/footer', 'include common/scripts.pug', 'script(src="/js/page.js")', '//- the end']))).toEqual(['common/footer', 'common/scripts.pug']);
        expect(includesAtTheEndOfBody(pugPage('Home', ['include common/scripts', 'script.', '    window.page = "home"']))).toEqual(['common/scripts']);
    });

    it('are not an include further up, one nested in another element, or one of a template with no body', () => {
        expect(includesAtTheEndOfBody(['html', '    body', '        include common/header', '        h1 Home', '        p Text', ''].join('\n'))).toEqual([]);
        expect(includesAtTheEndOfBody(['html', '    body', '        .page', '            include common/scripts', ''].join('\n'))).toEqual([]);
        expect(includesAtTheEndOfBody('extends layout\n\nblock content\n    include common/scripts\n')).toEqual([]);
        expect(includesAtTheEndOfBody(pugPage('Home', []))).toEqual([]);
    });
});

describe('the script at the end of a partial', () => {
    const SCRIPT_LINE = 'script(async src="https://cdn.ronza.ai/w/pk_test123.js")';

    it('is appended as a line of its own, at the partial\'s own level, with its line endings', () => {
        expect(appendToPugPartial('script(src="/js/vendor.js")\nscript(src="/js/site.js")\n', SCRIPT_LINE)).toEqual({ ok: true, text: `script(src="/js/vendor.js")\nscript(src="/js/site.js")\n${SCRIPT_LINE}\n` });
        expect(appendToPugPartial('script(src="/js/site.js")', SCRIPT_LINE)).toEqual({ ok: true, text: `script(src="/js/site.js")\n${SCRIPT_LINE}` });
        expect(appendToPugPartial('script(src="/js/site.js")\r\n\r\n', SCRIPT_LINE)).toEqual({ ok: true, text: `script(src="/js/site.js")\r\n${SCRIPT_LINE}\r\n\r\n` });
        expect(appendToPugPartial('.scripts\n\tscript(src="/js/site.js")\n', SCRIPT_LINE)).toEqual({ ok: true, text: `.scripts\n\tscript(src="/js/site.js")\n${SCRIPT_LINE}\n` });
        expect(appendToPugPartial('//- The scripts of every page.\n', SCRIPT_LINE)).toEqual({ ok: true, text: `//- The scripts of every page.\n${SCRIPT_LINE}\n` });
    });

    it('is refused when the partial ends inside a block of text or an unfinished tag', () => {
        expect(appendToPugPartial('script(src="/js/site.js")\nscript.\n    window.site = { ready: true };\n', SCRIPT_LINE)).toEqual({ ok: false, reason: 'ends-inside-a-block' });
        expect(appendToPugPartial('p\n    | The last line of the page\n', SCRIPT_LINE)).toEqual({ ok: false, reason: 'ends-inside-a-block' });
        expect(appendToPugPartial('script(\n    src="/js/site.js"\n    defer\n', SCRIPT_LINE)).toEqual({ ok: false, reason: 'ends-inside-a-block' });
        expect(appendToPugPartial('', SCRIPT_LINE)).toEqual({ ok: false, reason: 'empty' });
    });
});

describe('a body tag whose attributes run over several lines', () => {
    const LAYOUT = 'doctype html\nhtml\n  head\n    title Site\n  body(\n    class="site"\n    data-theme="light"\n  )\n    block content\n';

    it('is one body, and the script is its last child', () => {
        expect(countPugBodies(LAYOUT)).toBe(1);
        expect(addScriptToPugBody(LAYOUT, 'script(async src="x.js")')).toEqual({ ok: true, text: `${LAYOUT.trimEnd()}\n    script(async src="x.js")\n` });
    });

    it('with no children yet gets the script one step below the tag, after the closing parenthesis', () => {
        const empty = 'html\n  body(\n    class="site"\n  )\n';
        expect(addScriptToPugBody(empty, 'script(async src="x.js")')).toEqual({ ok: true, text: 'html\n  body(\n    class="site"\n  )\n    script(async src="x.js")\n' });
    });

    it('is read to the end of its attributes through strings, nested parentheses and template literals', () => {
        const tricky = [
            'html',
            '  body.page#top(',
            '    class=classes(["site", dark ? "dark" : ""])',
            '    data-label="a ) in a string"',
            '    data-other=\'another ( one\'',
            '    data-route=`${route(path)} )`',
            '    onload="start()"',
            '  )',
            '    main',
            '      h1 Home',
            '',
        ].join('\n');
        expect(countPugBodies(tricky)).toBe(1);
        const result = addScriptToPugBody(tricky, 'script(async src="x.js")');
        expect(result).toEqual({ ok: true, text: `${tricky.trimEnd()}\n    script(async src="x.js")\n` });
    });

    it('still refuses a body with content after the tag, on whichever line the tag ends', () => {
        expect(addScriptToPugBody('html\n  body(\n    class="site"\n  ) Hello\n', 'script(async src="x.js")')).toEqual({ ok: false, reason: 'body-line-has-content' });
        expect(addScriptToPugBody('html\n  body(class="site") Hello\n', 'script(async src="x.js")')).toEqual({ ok: false, reason: 'body-line-has-content' });
    });

    it('does not hide the partials the page includes at the end of that body', () => {
        expect(includesAtTheEndOfBody('html\n  body(\n    class="site"\n  )\n    h1 Home\n    include common/scripts\n')).toEqual(['common/scripts']);
    });

    it('leaves the lines of any other tag with such attributes out of the body\'s children', () => {
        const page = 'html\n  body\n    a(\n      href="/"\n      class="home"\n    ) Home\n    include common/scripts\n';
        expect(includesAtTheEndOfBody(page)).toEqual(['common/scripts']);
        expect(addScriptToPugBody(page, 'script(async src="x.js")')).toEqual({ ok: true, text: `${page.trimEnd()}\n    script(async src="x.js")\n` });
    });
});
