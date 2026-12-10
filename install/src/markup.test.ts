import { describe, expect, it } from 'vitest';
import { generatorOfPage, hasABodyOfItsOwn, insertAboveClosingBody, isAGeneratorTemplate, readOpeningTag } from './markup.ts';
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

describe('the opening tag of an element in an Astro file', () => {
    function read(tag: string, after: string = '<p>next</p>'): { text: string; selfClosing: boolean } {
        const source = `<head>${tag}${after}`;
        const { end, selfClosing } = readOpeningTag(source, '<head>'.length);
        return { text: source.slice('<head>'.length, end), selfClosing };
    }

    it('ends at its own closing sign, and says when the element closes itself', () => {
        expect(read('<script src="/a.js">')).toEqual({ text: '<script src="/a.js">', selfClosing: false });
        expect(read('<script src="/a.js" />')).toEqual({ text: '<script src="/a.js" />', selfClosing: true });
        expect(read('<style/>')).toEqual({ text: '<style/>', selfClosing: true });
    });

    it('steps over an expression with braces nested in it', () => {
        const tag = '<script type="application/ld+json" set:html={JSON.stringify({ a: { b: [1, { c: 2 }] } })} />';
        expect(read(tag)).toEqual({ text: tag, selfClosing: true });
    });

    it('does not end at a closing sign inside an expression', () => {
        const tag = '<script set:html={count > 3 ? "many" : (count >= 1 ? "some" : "none")} data-x={a => b}>';
        expect(read(tag)).toEqual({ text: tag, selfClosing: false });
    });

    it('steps over a template literal, with what is inside its ${}', () => {
        const tag = '<script set:html={`{"name": "${site.name}", "tags": ${JSON.stringify({ a: `x}>${1}` })} } /> </body>`} />';
        expect(read(tag)).toEqual({ text: tag, selfClosing: true });
    });

    it('does not take a closing sign inside quotes for the end', () => {
        const tag = '<script data-note="ends /> here" data-other=\'and > here }\' src="/a.js">';
        expect(read(tag)).toEqual({ text: tag, selfClosing: false });
        const inExpression = '<script set:html={"a string with /> and } in it" + \'and \\\' a quote\'} />';
        expect(read(inExpression)).toEqual({ text: inExpression, selfClosing: true });
    });

    it('runs to the end of the file when the tag never ends', () => {
        const source = '<script set:html={unfinished';
        expect(readOpeningTag(source, 0)).toEqual({ end: source.length, selfClosing: false });
    });
});

describe('the line in an Astro file', () => {
    const ASTRO_LINE = '<script is:inline async src="https://cdn.ronza.ai/w/pk_test123.js"></script>';

    function astroAfter(source: string): string {
        const result = insertAboveClosingBody(source, ASTRO_LINE, { astro: true });
        if (!result.ok) throw new Error(`not inserted: ${result.reason}`);
        return result.text;
    }

    it('goes into a layout whose head holds a script that closes itself and that ends with a script block of its own', () => {
        const before = fixture('astro-blog/src/layouts/BlogPost.astro');
        expect(astroAfter(before)).toBe(before.replace('        </article>\n    </body>', `        </article>\n        ${ASTRO_LINE}\n    </body>`));
    });

    it('goes into a page whose self-closing scripts run over several lines, with braces, quotes and closing signs inside', () => {
        const before = fixture('astro-blog/src/pages/blog/[category].astro');
        expect(astroAfter(before)).toBe(before.replace('        {inCategory.map((post) => <PostCard post={post} />)}\n    </body>', `        {inCategory.map((post) => <PostCard post={post} />)}\n        ${ASTRO_LINE}\n    </body>`));
    });

    it('goes into a component that holds a whole document, and into plain pages', () => {
        for (const [name, lastLine] of [['components/blog/BlogIndex.astro', '        </ul>'], ['pages/404.astro', '        <p><a href="/blog/">Back to the journal</a></p>'], ['pages/blog/author/[slug].astro', '        <h1>Posts by {slug}</h1>']]) {
            const before = fixture(`astro-blog/src/${name}`);
            expect(astroAfter(before), name).toBe(before.replace(`${lastLine}\n    </body>`, `${lastLine}\n        ${ASTRO_LINE}\n    </body>`));
        }
    });

    it('still does not take a closing body tag inside a real script block, or after a self-closing one\'s expression, for the page\'s own', () => {
        const scripted = '---\n---\n<html>\n<body>\n<script set:html={JSON.stringify(data)} />\n<script>\ndocument.write("</body>");\n</script>\n<p>Goes on in another file.</p>\n';
        expect(insertAboveClosingBody(scripted, ASTRO_LINE, { astro: true })).toEqual({ ok: false, reason: 'no-closing-body' });
        const inAnExpression = '---\n---\n<html>\n<body>\n<script set:html={"</body>"} />\n<p>Goes on in another file.</p>\n';
        expect(insertAboveClosingBody(inAnExpression, ASTRO_LINE, { astro: true })).toEqual({ ok: false, reason: 'no-closing-body' });
    });

    it('accepts a self-closing script after the closing html tag, and nothing that is page content', () => {
        const ending = '</body>\n</html>\n<script src="../scripts/menu.ts" />\n<style>\n    h1 { color: red; }\n</style>\n';
        expect(astroAfter(`<html>\n<body>\n<h1>Hello</h1>\n${ending}`)).toBe(`<html>\n<body>\n<h1>Hello</h1>\n${ASTRO_LINE}\n${ending}`);
        expect(insertAboveClosingBody('<html>\n<body>\n<h1>Hello</h1>\n</body>\n<footer>More</footer>\n</html>\n', ASTRO_LINE, { astro: true })).toEqual({ ok: false, reason: 'content-after-closing-body' });
    });
});

describe('a script tag that closes itself in a plain HTML page', () => {
    it('keeps HTML\'s meaning there: the script runs on to its closing tag', () => {
        // In HTML, `<script />` does not close: what follows is script text up to `</script>`.
        const page = '<html>\n<body>\n<script src="/a.js" />\n</body>\n<p>still inside the script</p>\n</script>\n</html>\n';
        expect(insertAboveClosingBody(page, TEST_LINE)).toEqual({ ok: false, reason: 'no-closing-body' });
        // The same text read as an Astro file has a closing body tag, with more of the page after it.
        expect(insertAboveClosingBody(page, TEST_LINE, { astro: true })).toEqual({ ok: false, reason: 'content-after-closing-body' });
    });
});

describe('a file with a body of its own', () => {
    it('is one that opens or closes a body in its markup', () => {
        expect(hasABodyOfItsOwn(fixture('astro-blog/src/layouts/BlogPost.astro'), { astro: true })).toBe(true);
        expect(hasABodyOfItsOwn(fixture('astro-blog/src/components/blog/BlogIndex.astro'), { astro: true })).toBe(true);
        expect(hasABodyOfItsOwn(fixture('html/no-closing-body.html'))).toBe(true);
        expect(hasABodyOfItsOwn('<main>\n</main>\n</body>\n')).toBe(true);
    });

    it('is not a component or a page that only uses one', () => {
        expect(hasABodyOfItsOwn(fixture('astro-blog/src/pages/blog/index.astro'), { astro: true })).toBe(false);
        expect(hasABodyOfItsOwn(fixture('astro-blog/src/components/blog/PostCard.astro'), { astro: true })).toBe(false);
        expect(hasABodyOfItsOwn('---\nconst tag = "<body>";\n---\n<!-- <body> --><tbody></tbody><script>var b = "<body>";</script>\n', { astro: true })).toBe(false);
    });
});

describe('a page that says a program wrote it', () => {
    const page = (inside: string) => `<!DOCTYPE html>\n<html>\n<head>\n<title>Docs</title>\n</head>\n<body>\n${inside}\n</body>\n</html>\n`;

    it('names the generator of a meta tag, whatever it is and in either order of its attributes', () => {
        expect(generatorOfPage('<html><head><meta name="generator" content="Docusaurus v3.1.0"></head><body></body></html>')).toBe('Docusaurus');
        expect(generatorOfPage('<html><head><meta content="Hugo 0.120.4" name="generator" /></head><body></body></html>')).toBe('Hugo');
        expect(generatorOfPage('<html><head><meta name="generator" content="mkdocs-1.5.3, mkdocs-material-9.4.6"></head><body></body></html>')).toBe('mkdocs');
        expect(generatorOfPage('<html><head><META NAME=\'generator\' CONTENT=\'Doxygen 1.9.8\'></head><body></body></html>')).toBe('Doxygen');
        expect(generatorOfPage('<html><head><meta name="generator" content="Some Site Builder 2"></head><body></body></html>')).toBe('Some Site Builder');
    });

    it('names the generator of a footer or a comment', () => {
        expect(generatorOfPage(page('<footer>Documentation generated by <a href="https://github.com/jsdoc3/jsdoc">JSDoc 4.0.3</a></footer>'))).toBe('JSDoc');
        expect(generatorOfPage(page('<p>Generated using <a href="https://typedoc.org/">TypeDoc</a></p>'))).toBe('TypeDoc');
        expect(generatorOfPage(page('<div>Created using <a href="https://www.sphinx-doc.org/">Sphinx</a> 7.2.6.</div>'))).toBe('Sphinx');
        expect(generatorOfPage(page('<small>Generated by&#160;<a href="https://www.doxygen.org/index.html"><img class="footer" src="doxygen.svg" alt="doxygen"/></a> 1.9.8</small>'))).toBe('Doxygen');
        expect(generatorOfPage('<!DOCTYPE HTML>\n<!-- Generated by javadoc (17) on Mon Jan 01 -->\n<html><head></head><body></body></html>')).toBe('Javadoc');
    });

    it('is nothing in a page a person wrote, even one that talks about a generator', () => {
        expect(generatorOfPage(page('<h1>Home</h1>'))).toBeNull();
        expect(generatorOfPage(page('<p>Our documentation is generated every night.</p>'))).toBeNull();
        expect(generatorOfPage(page('<p>We like JSDoc and TypeDoc.</p>'))).toBeNull();
    });

    it('takes the tags of an Express template in an .html file for template syntax', () => {
        expect(isAGeneratorTemplate('<%- layout("layout") %>\n<h1>Topics</h1>\n')).toBe(true);
        expect(isAGeneratorTemplate('<!DOCTYPE html>\n<html>\n<head>\n  <title><%= pageTitle %></title>\n</head>\n<body>\n  <%- body %>\n</body>\n</html>\n')).toBe(true);
        expect(isAGeneratorTemplate('<!DOCTYPE html>\n<html>\n<body>\n  <% layout("boilerplate") %>\n</body>\n</html>\n')).toBe(true);
    });
});
