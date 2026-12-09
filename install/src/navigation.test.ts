import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pageSwappingIn } from './navigation.ts';
import { readProject } from './project.ts';
import { copyOfTestProject, emptyTemporaryFolder, removeTemporaryFolders } from './test-support.ts';

afterAll(removeTemporaryFolders);

const PAGE = '<!doctype html>\n<html>\n<head></head>\n<body>\n<h1>Home</h1>\n</body>\n</html>\n';

function projectWith(files: Record<string, string>): string {
    const folder = emptyTemporaryFolder();
    for (const [relativePath, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(folder, relativePath)), { recursive: true });
        writeFileSync(path.join(folder, relativePath), content);
    }
    return folder;
}

/** What is found in a project, given the files that get the line. */
function found(rule: 'html' | 'astro' | 'express-pug' | 'react-vite' | 'nextjs', folder: string, pages: string[] = []): string | null {
    const reading = readProject(folder);
    if (!reading.ok) throw new Error(reading.problem);
    return pageSwappingIn(rule, reading.project, pages);
}

function withScript(address: string, more: string = ''): string {
    return PAGE.replace('<head></head>', `<head>\n<script src="${address}" defer></script>\n</head>`).replace('<h1>Home</h1>', `<h1>Home</h1>${more}`);
}

describe('a website that changes pages without loading them again', () => {
    it('is an Astro site that imports the client router, under either of its names', () => {
        expect(found('astro', copyOfTestProject('astro'))).toBe('Astro\'s ClientRouter');
        const older = projectWith({ 'src/layouts/Base.astro': '---\nimport { ViewTransitions } from "astro:transitions";\n---\n<html><head><ViewTransitions /></head><body><slot /></body></html>\n' });
        expect(found('astro', older)).toBe('Astro\'s ClientRouter');
        const beside = projectWith({ 'src/components/Head.astro': '---\nimport { fade, ClientRouter } from \'astro:transitions\';\n---\n<ClientRouter />\n' });
        expect(found('astro', beside)).toBe('Astro\'s ClientRouter');
    });

    it('is not an Astro site that only uses transitions\' other parts, or none', () => {
        expect(found('astro', projectWith({ 'src/layouts/Base.astro': '---\nimport { fade } from "astro:transitions";\n---\n<html><body><slot /></body></html>\n' }))).toBeNull();
        expect(found('astro', projectWith({ 'src/layouts/Base.astro': '---\n// ClientRouter from astro:transitions was removed here\n---\n<html><body><slot /></body></html>\n' }))).toBeNull();
    });

    it('is a project with one of the libraries that do it among its dependencies', () => {
        const cases: Array<[string, string]> = [['swup', 'swup'], ['@hotwired/turbo', 'Turbo'], ['@hotwired/turbo-rails', 'Turbo'], ['turbolinks', 'Turbolinks'], ['@barba/core', 'Barba'], ['pjax', 'pjax'], ['jquery-pjax', 'pjax']];
        for (const [dependency, name] of cases) {
            const folder = projectWith({ 'package.json': JSON.stringify({ dependencies: { [dependency]: '1.0.0' } }), 'index.html': PAGE });
            for (const rule of ['html', 'astro', 'express-pug'] as const) expect(found(rule, folder, ['index.html']), `${dependency} ${rule}`).toBe(name);
        }
    });

    it('is an Astro site with the swup integration, which loads swup without a script tag in any page', () => {
        const folder = projectWith({
            'package.json': JSON.stringify({ dependencies: { '@swup/astro': '^1.7.0', astro: '^5.0.0' } }),
            'astro.config.mjs': 'import { defineConfig } from "astro/config";\nimport swup from "@swup/astro";\n\nexport default defineConfig({ integrations: [swup()] });\n',
            'src/layouts/Layout.astro': '---\n---\n<html lang="en">\n  <body>\n    <slot />\n  </body>\n</html>\n',
        });
        expect(found('astro', folder, ['src/layouts/Layout.astro'])).toBe('swup');
    });

    it('is not a project that has the build tool called turbo, or htmx without hx-boost', () => {
        expect(found('html', projectWith({ 'package.json': JSON.stringify({ devDependencies: { turbo: '2.0.0' } }), 'index.html': PAGE }), ['index.html'])).toBeNull();
        expect(found('html', projectWith({ 'package.json': JSON.stringify({ dependencies: { 'htmx.org': '2.0.0' } }), 'index.html': PAGE }), ['index.html'])).toBeNull();
        expect(found('html', projectWith({ 'index.html': withScript('https://unpkg.com/htmx.org@2.0.4', '\n<button hx-get="/more">More</button>') }), ['index.html'])).toBeNull();
    });

    it('is a page that loads one of them with a script tag', () => {
        const cases: Array<[string, string]> = [
            ['https://unpkg.com/swup@4', 'swup'],
            ['/js/swup.umd.js', 'swup'],
            ['https://cdn.jsdelivr.net/npm/@hotwired/turbo@8.0.4/dist/turbo.es2017-umd.js', 'Turbo'],
            ['/assets/turbo.js', 'Turbo'],
            ['/assets/turbo.min.js', 'Turbo'],
            ['/assets/turbolinks.js', 'Turbolinks'],
            ['https://unpkg.com/@barba/core', 'Barba'],
            ['/vendor/barba.umd.js', 'Barba'],
            ['/vendor/jquery.pjax.js', 'pjax'],
        ];
        for (const [address, name] of cases) expect(found('html', projectWith({ 'index.html': withScript(address) }), ['index.html']), address).toBe(name);
    });

    it('is a page that loads htmx and boosts its links', () => {
        const boosted = withScript('https://unpkg.com/htmx.org@2.0.4').replace('<body>', '<body hx-boost="true">');
        expect(found('html', projectWith({ 'index.html': boosted }), ['index.html'])).toBe('htmx\'s hx-boost');
        const byDependency = projectWith({ 'package.json': JSON.stringify({ dependencies: { 'htmx.org': '2.0.0' } }), 'index.html': PAGE.replace('<body>', '<body data-hx-boost="true">') });
        expect(found('html', byDependency, ['index.html'])).toBe('htmx\'s hx-boost');
        const pug = projectWith({ 'views/layout.pug': 'html\n  head\n    script(src="/js/htmx.min.js")\n  body(hx-boost="true")\n    block content\n' });
        expect(found('express-pug', pug, ['views/layout.pug'])).toBe('htmx\'s hx-boost');
    });

    it('reads a script tag in a Pug layout as well', () => {
        const pug = projectWith({ 'views/layout.pug': 'html\n  head\n    script(src="https://unpkg.com/swup@4" defer)\n  body\n    block content\n' });
        expect(found('express-pug', pug, ['views/layout.pug'])).toBe('swup');
    });

    it('names every one it finds, each once', () => {
        const folder = projectWith({ 'package.json': JSON.stringify({ dependencies: { swup: '4.0.0', '@barba/core': '2.0.0' } }), 'index.html': withScript('/js/swup.umd.js') });
        expect(found('html', folder, ['index.html'])).toBe('swup and Barba');
    });

    it('is not looked for in a page that does not get the line, in a plain project, or for React and Next.js', () => {
        const folder = projectWith({ 'index.html': PAGE, 'old/index.html': withScript('/js/swup.umd.js') });
        expect(found('html', folder, ['index.html'])).toBeNull();
        expect(found('html', copyOfTestProject('html'), ['index.html', 'about.html'])).toBeNull();
        expect(found('express-pug', copyOfTestProject('express-pug'), ['views/layout.pug'])).toBeNull();
        const react = projectWith({ 'package.json': JSON.stringify({ dependencies: { swup: '4.0.0', react: '19.0.0' } }), 'index.html': withScript('/js/swup.umd.js') });
        expect(found('react-vite', react, ['index.html'])).toBeNull();
        expect(found('nextjs', react, ['index.html'])).toBeNull();
    });
});
