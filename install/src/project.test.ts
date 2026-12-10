import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { addPackageCommand, detectPackageManager, findExistingInstall, findPackageManager, packageCommandText, readProject, recognise, yarnMajorVersion } from './project.ts';
import { copyOfTestProject, emptyTemporaryFolder, removeTemporaryFolders, TEST_LINE } from './test-support.ts';

afterAll(removeTemporaryFolders);

function projectWith(files: Record<string, string>): string {
    const folder = emptyTemporaryFolder();
    for (const [relativePath, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(folder, relativePath)), { recursive: true });
        writeFileSync(path.join(folder, relativePath), content);
    }
    return folder;
}

function manifest(dependencies: Record<string, string>, devDependencies: Record<string, string> = {}): string {
    return JSON.stringify({ name: 'a-project', dependencies, devDependencies });
}

function recognised(folder: string) {
    const reading = readProject(folder);
    if (!reading.ok) throw new Error(reading.problem);
    return recognise(reading.project);
}

describe('what a project is built with', () => {
    it('recognises each of the five test projects', () => {
        expect(recognised(copyOfTestProject('html'))).toEqual({ kind: 'rule', rule: 'html' });
        expect(recognised(copyOfTestProject('react-vite'))).toEqual({ kind: 'rule', rule: 'react-vite' });
        expect(recognised(copyOfTestProject('nextjs'))).toEqual({ kind: 'rule', rule: 'nextjs' });
        expect(recognised(copyOfTestProject('astro'))).toEqual({ kind: 'rule', rule: 'astro' });
        expect(recognised(copyOfTestProject('express-pug'))).toEqual({ kind: 'rule', rule: 'express-pug' });
    });

    it('takes a Next.js app with a layout under src/app', () => {
        const folder = projectWith({ 'package.json': manifest({ next: '16.0.0', react: '19.0.0' }), 'src/app/layout.jsx': 'export default function RootLayout() {}\n' });
        expect(recognised(folder)).toEqual({ kind: 'rule', rule: 'nextjs' });
    });

    it('names the frameworks it knows and does not edit, each with its guide and with its phrase written whole', () => {
        const cases: Array<[Record<string, string>, Record<string, string>, string, string, string]> = [
            [{ vue: '3.5.0' }, { vite: '6.0.0' }, 'Vue', 'a Vue app', 'vue'],
            [{ '@angular/core': '20.0.0' }, {}, 'Angular', 'an Angular app', 'angular'],
            [{ nuxt: '4.0.0', vue: '3.5.0' }, {}, 'Nuxt', 'a Nuxt app', 'coding-assistant'],
            [{ '@sveltejs/kit': '2.0.0', svelte: '5.0.0' }, { vite: '6.0.0' }, 'SvelteKit', 'a SvelteKit app', 'coding-assistant'],
            [{ '@remix-run/react': '2.0.0', react: '18.0.0' }, { vite: '6.0.0' }, 'Remix', 'a Remix app', 'coding-assistant'],
            [{ gatsby: '5.0.0', react: '18.0.0' }, {}, 'Gatsby', 'a Gatsby site', 'coding-assistant'],
            [{ react: '18.0.0', 'react-scripts': '5.0.0' }, {}, 'React', 'a React app', 'react'],
            [{ svelte: '5.0.0' }, { vite: '6.0.0' }, 'Svelte', 'a Svelte app', 'coding-assistant'],
            [{ 'ember-source': '5.0.0' }, {}, 'Ember', 'an Ember app', 'coding-assistant'],
        ];
        for (const [dependencies, devDependencies, name, phrase, guide] of cases) {
            expect(recognised(projectWith({ 'package.json': manifest(dependencies, devDependencies), 'index.html': '<body></body>' }))).toEqual({ kind: 'named', name, phrase, guide });
        }
    });

    it('names a Next.js app that has only a pages folder, or no app folder at all', () => {
        const pages = projectWith({ 'package.json': manifest({ next: '14.0.0', react: '18.0.0' }), 'pages/index.js': 'export default function Home() {}\n' });
        expect(recognised(pages)).toEqual({ kind: 'named', name: 'Next.js with a pages folder', phrase: 'a Next.js project with a pages folder', guide: 'nextjs' });
        const neither = projectWith({ 'package.json': manifest({ next: '14.0.0', react: '18.0.0' }) });
        expect(recognised(neither)).toEqual({ kind: 'named', name: 'Next.js', phrase: 'a Next.js project without an app folder', guide: 'nextjs' });
    });

    it('does not take a folder called app for an App Router: with no layout or page in it and a pages folder beside it, it is a pages project', () => {
        const folder = projectWith({
            'package.json': manifest({ next: '14.2.0', react: '18.3.0' }),
            'src/app/provider.jsx': 'export function AppProvider({ children }) {\n  return <>{children}</>;\n}\n',
            'src/pages/_app.jsx': 'export default function App({ Component, pageProps }) {\n  return <Component {...pageProps} />;\n}\n',
            'src/pages/index.jsx': 'export default function Home() {\n  return <h1>Home</h1>;\n}\n',
        });
        expect(recognised(folder)).toEqual({ kind: 'named', name: 'Next.js with a pages folder', phrase: 'a Next.js project with a pages folder', guide: 'nextjs' });
        // With a page of the App Router in it, it is one, pages folder or not.
        const both = projectWith({ 'package.json': manifest({ next: '14.2.0' }), 'app/dashboard/page.tsx': 'export default function P() { return null; }\n', 'pages/index.jsx': '' });
        expect(recognised(both)).toEqual({ kind: 'rule', rule: 'nextjs' });
    });

    it('takes any Next.js project with an app folder for the Next.js rule, wherever its root layout is', () => {
        const locale = projectWith({ 'package.json': manifest({ next: '16.0.0' }), 'app/[locale]/layout.jsx': 'export default function L({ children }) { return <html><body>{children}</body></html>; }\n' });
        expect(recognised(locale)).toEqual({ kind: 'rule', rule: 'nextjs' });
        const noLayout = projectWith({ 'package.json': manifest({ next: '16.0.0' }), 'src/app/page.tsx': 'export default function P() { return null; }\n' });
        expect(recognised(noLayout)).toEqual({ kind: 'rule', rule: 'nextjs' });
    });

    it('names React Router in framework mode and TanStack Start, and never takes them for React with Vite', () => {
        const frameworkMode = { kind: 'named', name: 'React Router', phrase: 'a React Router app in framework mode', guide: 'coding-assistant' };
        expect(recognised(projectWith({ 'package.json': manifest({ react: '19.0.0', 'react-router': '7.9.0' }, { '@react-router/dev': '7.9.0', vite: '7.0.0' }), 'app/root.jsx': '' }))).toEqual(frameworkMode);
        expect(recognised(projectWith({ 'package.json': manifest({ react: '19.0.0', 'react-router': '7.9.0' }, { vite: '7.0.0' }), 'react-router.config.ts': 'export default {};\n' }))).toEqual(frameworkMode);
        const start = { kind: 'named', name: 'TanStack Start', phrase: 'a TanStack Start app', guide: 'coding-assistant' };
        expect(recognised(projectWith({ 'package.json': manifest({ react: '19.0.0', '@tanstack/react-start': '1.0.0' }, { vite: '7.0.0' }) }))).toEqual(start);
        expect(recognised(projectWith({ 'package.json': manifest({ react: '19.0.0', '@tanstack/start': '1.0.0' }, { vite: '7.0.0' }) }))).toEqual(start);
    });

    it('takes a project for React with Vite only when it has an index.html with a module script', () => {
        const dependencies = manifest({ react: '19.0.0' }, { vite: '7.0.0' });
        expect(recognised(projectWith({ 'package.json': dependencies, 'index.html': '<body><script type="module" src="/src/main.tsx"></script></body>', 'src/main.tsx': '' }))).toEqual({ kind: 'rule', rule: 'react-vite' });
        const reactApp = { kind: 'named', name: 'React', phrase: 'a React app', guide: 'react' };
        expect(recognised(projectWith({ 'package.json': dependencies, 'src/entry.client.tsx': '' }))).toEqual(reactApp);
        expect(recognised(projectWith({ 'package.json': dependencies, 'index.html': '<body><div id="root"></div></body>' }))).toEqual(reactApp);
    });

    it('takes a folder of pages with tools but no framework in its package.json as plain HTML', () => {
        const folder = projectWith({ 'package.json': manifest({}, { prettier: '3.0.0', serve: '14.0.0' }), 'index.html': '<body>\n</body>\n' });
        expect(recognised(folder)).toEqual({ kind: 'rule', rule: 'html' });
    });

    it('does not know a folder with no pages and no framework', () => {
        expect(recognised(projectWith({ 'README.txt': 'hello\n' }))).toEqual({ kind: 'unknown' });
        expect(recognised(projectWith({ 'package.json': manifest({ express: '5.0.0' }), 'server.js': '' }))).toEqual({ kind: 'unknown' });
    });

    it('reads a package.json that starts with a byte-order mark', () => {
        const folder = projectWith({ 'package.json': `\uFEFF${manifest({ vite: '6.0.0', react: '18.0.0' })}`, 'index.html': '<body><script type="module" src="/src/main.tsx"></script></body>' });
        expect(recognised(folder)).toEqual({ kind: 'rule', rule: 'react-vite' });
    });

    it('does not take a static-site generator\'s project for plain HTML pages', () => {
        const page = { 'index.html': '<body>\n</body>\n' };
        const byDependency: Array<[string, string, string]> = [
            ['@11ty/eleventy', 'Eleventy', 'an Eleventy site'], ['eleventy', 'Eleventy', 'an Eleventy site'], ['hexo', 'Hexo', 'a Hexo site'],
            ['vitepress', 'VitePress', 'a VitePress site'], ['vuepress', 'VuePress', 'a VuePress site'], ['@docusaurus/core', 'Docusaurus', 'a Docusaurus site'],
            ['gatsby', 'Gatsby', 'a Gatsby site'], ['parcel', 'Parcel', 'a project built with Parcel'],
            ['html-includes', 'html-includes', 'a site built with html-includes'], ['posthtml', 'PostHTML', 'a site built with PostHTML'],
            ['posthtml-include', 'PostHTML', 'a site built with PostHTML'], ['gulp-file-include', 'gulp-file-include', 'a site built with gulp-file-include'],
            ['gulp-nunjucks', 'Nunjucks', 'a site built with Nunjucks'], ['nunjucks', 'Nunjucks', 'a site built with Nunjucks'], ['panini', 'Panini', 'a Panini site'],
            ['handlebars', 'Handlebars', 'a site built with Handlebars'], ['pug', 'Pug', 'a site built with Pug'], ['pug-cli', 'Pug', 'a site built with Pug'],
            ['metalsmith', 'Metalsmith', 'a Metalsmith site'],
        ];
        for (const [dependency, name, phrase] of byDependency) {
            expect(recognised(projectWith({ 'package.json': manifest({}, { [dependency]: '1.0.0' }), ...page })), dependency).toEqual({ kind: 'named', name, phrase, guide: 'coding-assistant' });
        }
        // A React app bundled with Parcel is still sent to the React guide, and Express with Pug keeps its own rule.
        expect(recognised(projectWith({ 'package.json': manifest({ react: '18.0.0' }, { parcel: '2.0.0' }), ...page }))).toEqual({ kind: 'named', name: 'React', phrase: 'a React app', guide: 'react' });
        expect(recognised(projectWith({ 'package.json': manifest({ express: '5.0.0', pug: '3.0.0' }), 'views/layout.pug': 'html\n  body\n' }))).toEqual({ kind: 'rule', rule: 'express-pug' });
    });

    it('knows a generator from the scripts of package.json too', () => {
        const page = { 'index.html': '<body>\n</body>\n' };
        const withScript = (script: string) => JSON.stringify({ name: 'a-project', scripts: { build: script, test: 'echo ok' } });
        expect(recognised(projectWith({ 'package.json': withScript('zola build'), ...page }))).toEqual({ kind: 'named', name: 'Zola', phrase: 'a Zola site', guide: 'coding-assistant' });
        expect(recognised(projectWith({ 'package.json': withScript('npx html-includes --src src --dest .'), ...page }))).toMatchObject({ kind: 'named', name: 'html-includes' });
        expect(recognised(projectWith({ 'package.json': withScript('rm -rf public && hugo --minify'), ...page }))).toMatchObject({ kind: 'named', phrase: 'a Hugo site' });
        expect(recognised(projectWith({ 'package.json': withScript('bundle exec jekyll build'), ...page }))).toMatchObject({ kind: 'named', phrase: 'a Jekyll site' });
        // A word that only contains a generator's name is not one.
        expect(recognised(projectWith({ 'package.json': withScript('node scripts/hugo-like.js && serve .'), ...page }))).toEqual({ kind: 'rule', rule: 'html' });
    });

    it('knows a Jekyll site and a Hugo site from their files', () => {
        const page = { 'index.html': '<body>\n</body>\n' };
        const jekyll = { kind: 'named', name: 'Jekyll', phrase: 'a Jekyll site', guide: 'coding-assistant' };
        expect(recognised(projectWith({ '_config.yml': 'title: Acme\n', Gemfile: 'gem "jekyll"\n', ...page }))).toEqual(jekyll);
        expect(recognised(projectWith({ '_config.yml': 'title: Acme\n', '_layouts/default.html': '<html><body>{{ content }}</body></html>', ...page }))).toEqual(jekyll);
        expect(recognised(projectWith({ '_config.yaml': 'title: Acme\n', '_includes/head.html': '<meta charset="utf-8">', ...page }))).toEqual(jekyll);
        expect(recognised(projectWith({ '_config.yml': 'title: Acme\n', '_posts/2026-01-01-hello.md': '# Hello\n', ...page }))).toEqual(jekyll);
        const hugo = { kind: 'named', name: 'Hugo', phrase: 'a Hugo site', guide: 'coding-assistant' };
        expect(recognised(projectWith({ 'hugo.toml': 'title = "Acme"\n', ...page }))).toEqual(hugo);
        expect(recognised(projectWith({ 'hugo.yaml': 'title: Acme\n', ...page }))).toEqual(hugo);
        expect(recognised(projectWith({ 'theme.toml': 'name = "Plain"\n', 'layouts/baseof.html': '<html><body>{{ block "main" . }}{{ end }}</body></html>' }))).toEqual(hugo);
        expect(recognised(projectWith({ 'layouts/_default/baseof.html': '<html><body>{{ block "main" . }}{{ end }}</body></html>', ...page }))).toEqual(hugo);
        expect(recognised(projectWith({ 'config.toml': 'title = "Acme"\n', 'layouts/index.html': '<body>\n</body>\n' }))).toEqual(hugo);
        expect(recognised(projectWith({ 'config.yaml': 'title: Acme\n', 'archetypes/default.md': '---\n---\n', ...page }))).toEqual(hugo);
        expect(recognised(projectWith({ 'config.toml': 'title = "Acme"\n', 'themes/plain/theme.toml': '', ...page }))).toEqual(hugo);
        // A config.toml or a _config.yml alone is anybody's file.
        expect(recognised(projectWith({ 'config.toml': 'title = "Acme"\n', ...page }))).toEqual({ kind: 'rule', rule: 'html' });
        expect(recognised(projectWith({ '_config.yml': 'title: Acme\n', ...page }))).toEqual({ kind: 'rule', rule: 'html' });
    });

    it('says so when package.json cannot be read', () => {
        expect(readProject(projectWith({ 'package.json': '{ not json' }))).toEqual({ ok: false, problem: 'package.json in this folder is not valid JSON.' });
        expect(readProject(path.join(emptyTemporaryFolder(), 'missing'))).toMatchObject({ ok: false });
    });
});

describe('a website whose pages a server renders from templates', () => {
    const PAGE = '<!doctype html>\n<html>\n<body>\n</body>\n</html>\n';

    it('is not a folder of plain pages when its .html files are a server\'s templates', () => {
        const templates = { 'views/layout.html': '<!DOCTYPE html>\n<html>\n<body>\n  <%- body %>\n</body>\n</html>\n', 'views/index.html': '<%- layout("layout") %>\n<h1>Topics</h1>\n', 'public/card.html': PAGE };
        expect(recognised(projectWith({ 'package.json': manifest({ express: '4.16.0', 'ejs-mate': '2.3.0' }), ...templates }))).toMatchObject({ kind: 'named', phrase: 'an Express app with EJS templates', guide: 'coding-assistant' });
        expect(recognised(projectWith({ 'package.json': manifest({ express: '4.16.0', consolidate: '1.0.0' }), ...templates }))).toMatchObject({ kind: 'named', phrase: 'a site whose pages are rendered by Express templates', guide: 'coding-assistant' });
        expect(recognised(projectWith({ 'package.json': manifest({ koa: '2.15.0' }), 'app/templates/home.html': PAGE }))).toMatchObject({ kind: 'named', phrase: 'a site whose pages are rendered by Koa templates' });
        expect(recognised(projectWith({ 'package.json': manifest({ fastify: '5.0.0' }), 'src/layouts/main.html': PAGE }))).toMatchObject({ kind: 'named', phrase: 'a site whose pages are rendered by Fastify templates' });
        expect(recognised(projectWith({ 'package.json': manifest({ '@nestjs/core': '10.0.0' }), 'views/index.html': PAGE }))).toMatchObject({ kind: 'named', phrase: 'a site whose pages are rendered by NestJS templates' });
    });

    it('is still a folder of plain pages when the server only serves them as files', () => {
        expect(recognised(projectWith({ 'package.json': manifest({ express: '4.19.0' }), 'server.js': 'app.use(express.static("public"));\n', 'public/index.html': PAGE }))).toEqual({ kind: 'rule', rule: 'html' });
    });

    it('is named by its server and its template engine', () => {
        const cases: Array<[Record<string, string>, string]> = [
            [{ express: '4.19.0', ejs: '3.1.0' }, 'an Express app with EJS templates'],
            [{ express: '4.19.0', hbs: '4.2.0' }, 'an Express app with Handlebars templates'],
            [{ express: '4.19.0', 'express-handlebars': '7.0.0' }, 'an Express app with Handlebars templates'],
            [{ express: '4.19.0', nunjucks: '3.2.0' }, 'an Express app with Nunjucks templates'],
            [{ express: '4.19.0', eta: '3.0.0' }, 'an Express app with Eta templates'],
            [{ express: '4.19.0', jade: '1.11.0' }, 'an Express app with Jade templates'],
            [{ koa: '2.15.0', ejs: '3.1.0' }, 'a Koa app with EJS templates'],
            [{ fastify: '5.0.0', handlebars: '4.7.0' }, 'a Fastify app with Handlebars templates'],
        ];
        for (const [dependencies, phrase] of cases) {
            expect(recognised(projectWith({ 'package.json': manifest(dependencies), 'views/index.ejs': '<h1>Home</h1>\n' })), phrase).toMatchObject({ kind: 'named', phrase, guide: 'coding-assistant' });
        }
    });

    it('is named by the engine the app sets, not by another template package it also has', () => {
        const files = { 'package.json': manifest({ express: '4.19.0', handlebars: '4.7.0', ejs: '3.1.0' }), 'views/index.ejs': '<h1>Home</h1>\n' };
        expect(recognised(projectWith({ ...files, 'app.js': 'app.set(\'view engine\', \'ejs\');\n' }))).toMatchObject({ kind: 'named', phrase: 'an Express app with EJS templates' });
        expect(recognised(projectWith({ ...files, 'src/server.js': 'app.set("view engine", "hbs");\n' }))).toMatchObject({ kind: 'named', phrase: 'an Express app with Handlebars templates' });
    });

    it('with React components inside its Pug pages is an Express and Pug website, not a React app', () => {
        const pug = { 'app/views/layout-base.pug': 'doctype html\nhtml\n  body\n    block content\n', 'app/views/project.pug': 'extends layout-base\n\nblock content\n  #react-root\n' };
        const dependencies = { express: '4.22.1', pug: '^3.0.3', react: '^18.3.1', 'react-dom': '^18.3.1' };
        expect(recognised(projectWith({ 'package.json': manifest(dependencies, { webpack: '^5.106.2' }), ...pug }))).toEqual({ kind: 'rule', rule: 'express-pug' });
        expect(recognised(projectWith({ 'package.json': manifest({ express: '4.22.1', ejs: '3.1.0', react: '^18.3.1', 'react-dom': '^18.3.1' }), 'views/index.ejs': '<div id="root"></div>\n' }))).toMatchObject({ kind: 'named', phrase: 'an Express app with EJS templates' });
        // A React app of its own, with a server beside it, is still a React app.
        expect(recognised(projectWith({ 'package.json': manifest({ ...dependencies, 'react-scripts': '5.0.0' }), ...pug }))).toMatchObject({ kind: 'named', phrase: 'a React app' });
        expect(recognised(projectWith({ 'package.json': manifest(dependencies), ...pug, 'public/index.html': '<body><div id="root"></div></body>\n' }))).toMatchObject({ kind: 'named', phrase: 'a React app' });
        const viteApp = { 'package.json': manifest(dependencies, { vite: '6.0.0' }), 'index.html': '<body><script type="module" src="/src/main.jsx"></script></body>\n', 'src/main.jsx': '' };
        expect(recognised(projectWith(viteApp))).toEqual({ kind: 'rule', rule: 'react-vite' });
    });
});

describe('a project that is not a website', () => {
    const PAGE = '<!doctype html>\n<html>\n<body>\n</body>\n</html>\n';

    it('is named and not edited: an Electron app, a browser extension, a Cordova or a Capacitor app', () => {
        const electron = { 'package.json': JSON.stringify({ name: 'desk', main: 'main.js', dependencies: { react: '18.0.0' }, devDependencies: { electron: '33.0.0', vite: '6.0.0' } }), 'main.js': 'const { app, BrowserWindow } = require("electron");\n', 'index.html': '<body><script type="module" src="/src/main.jsx"></script></body>\n' };
        expect(recognised(projectWith(electron))).toMatchObject({ kind: 'named', phrase: 'an Electron app', notAWebsite: true });
        expect(recognised(projectWith({ 'package.json': manifest({}, { electron: '33.0.0' }), 'index.html': PAGE }))).toMatchObject({ kind: 'named', phrase: 'an Electron app' });
        expect(recognised(projectWith({ 'manifest.json': '{ "manifest_version": 3, "name": "Helper", "action": { "default_popup": "popup.html" } }', 'popup.html': PAGE }))).toMatchObject({ kind: 'named', phrase: 'a browser extension', notAWebsite: true });
        expect(recognised(projectWith({ 'package.json': manifest({ '@capacitor/core': '6.0.0' }), 'www/index.html': PAGE }))).toMatchObject({ kind: 'named', phrase: 'a Capacitor app', notAWebsite: true });
        expect(recognised(projectWith({ 'config.xml': '<?xml version="1.0"?>\n<widget id="com.example.app" version="1.0.0" xmlns="http://www.w3.org/ns/widgets">\n</widget>\n', 'www/index.html': PAGE }))).toMatchObject({ kind: 'named', phrase: 'a Cordova app', notAWebsite: true });
    });

    it('is not taken for one by a web manifest, or by a web server that has electron among its tools', () => {
        expect(recognised(projectWith({ 'manifest.json': '{ "name": "Shop", "start_url": "/", "display": "standalone" }', 'index.html': PAGE }))).toEqual({ kind: 'rule', rule: 'html' });
        const server = { 'package.json': JSON.stringify({ name: 'site', main: 'server.js', dependencies: { express: '4.19.0', pug: '3.0.0' }, devDependencies: { electron: '33.0.0' } }), 'server.js': 'const app = require("express")();\napp.listen(3000);\n', 'views/layout.pug': 'html\n  body\n' };
        expect(recognised(projectWith(server))).toEqual({ kind: 'rule', rule: 'express-pug' });
    });
});

describe('an agent that is already installed', () => {
    it('is not found in the five test projects', () => {
        for (const name of ['html', 'react-vite', 'nextjs', 'astro', 'express-pug']) expect(findExistingInstall(copyOfTestProject(name))).toEqual([]);
    });

    it('is found by the address of the line, in any kind of page or template', () => {
        expect(findExistingInstall(projectWith({ 'index.html': `<body>\n${TEST_LINE}\n</body>\n`, 'about.html': '<body></body>' }))).toEqual(['index.html']);
        expect(findExistingInstall(projectWith({ 'views/layout.pug': 'body\n  script(async src="https://cdn.ronza.ai/w/pk_abc.js")\n' }))).toEqual(['views/layout.pug']);
        expect(findExistingInstall(projectWith({ 'src/layouts/Base.astro': '<script is:inline async src="http://localhost:4000/w/pk_abc/center.js"></script>' }))).toEqual(['src/layouts/Base.astro']);
    });

    it('is found by an import of one of the packages', () => {
        expect(findExistingInstall(projectWith({ 'src/App.tsx': 'import { RonzaWidget } from \'@ronza.ai/react\';\n' }))).toEqual(['src/App.tsx']);
        expect(findExistingInstall(projectWith({ 'src/chat.js': 'const { loadRonza } = await import("@ronza.ai/web");\n' }))).toEqual(['src/chat.js']);
    });

    it('is not looked for in node_modules, build output or hidden folders', () => {
        expect(findExistingInstall(projectWith({
            'node_modules/@ronza.ai/react/dist/index.js': 'import { loadRonza } from \'@ronza.ai/web\';\n',
            'dist/index.html': TEST_LINE,
            'build/index.html': TEST_LINE,
            '.next/server/app.js': TEST_LINE,
        }))).toEqual([]);
    });
});

describe('the project\'s package manager', () => {
    it('is read from the lockfile: bun, then yarn, then pnpm, otherwise npm', () => {
        expect(detectPackageManager(projectWith({ 'bun.lockb': '', 'yarn.lock': '' }))).toBe('bun');
        expect(detectPackageManager(projectWith({ 'bun.lock': '' }))).toBe('bun');
        expect(detectPackageManager(projectWith({ 'yarn.lock': '', 'pnpm-lock.yaml': '' }))).toBe('yarn');
        expect(detectPackageManager(projectWith({ 'pnpm-lock.yaml': '', 'package-lock.json': '' }))).toBe('pnpm');
        expect(detectPackageManager(projectWith({ 'package-lock.json': '' }))).toBe('npm');
        expect(detectPackageManager(projectWith({ 'package.json': '{}' }))).toBe('npm');
        expect(detectPackageManager(copyOfTestProject('react-vite'))).toBe('pnpm');
    });

    it('is also read from the folders above, up to the top of the repository', () => {
        const repository = projectWith({ 'yarn.lock': '', 'apps/site/package.json': '{}' });
        expect(detectPackageManager(path.join(repository, 'apps', 'site'), repository)).toBe('yarn');
        expect(detectPackageManager(path.join(repository, 'apps', 'site'), null)).toBe('npm');
    });

    it('has its own command to add a package, which never runs the install scripts of the project or of its packages', () => {
        const plain = { env: {}, runs: true };
        expect(addPackageCommand('npm', '@ronza.ai/react')).toEqual({ command: 'npm', args: ['install', '--ignore-scripts', '@ronza.ai/react'], ...plain });
        expect(addPackageCommand('pnpm', '@ronza.ai/react')).toEqual({ command: 'pnpm', args: ['add', '--ignore-scripts', '@ronza.ai/react'], ...plain });
        expect(addPackageCommand('bun', '@ronza.ai/react')).toEqual({ command: 'bun', args: ['add', '--ignore-scripts', '@ronza.ai/react'], ...plain });
        expect(addPackageCommand('yarn', '@ronza.ai/react', 1)).toEqual({ command: 'yarn', args: ['add', '--ignore-scripts', '@ronza.ai/react'], ...plain });
    });

    it('for yarn 3 and later, switches the packages\' scripts off by the setting and the project\'s own by the mode', () => {
        for (const major of [3, 4, 5]) {
            const command = addPackageCommand('yarn', '@ronza.ai/react', major);
            expect(command).toEqual({ command: 'yarn', args: ['add', '--mode=skip-build', '@ronza.ai/react'], env: { YARN_ENABLE_SCRIPTS: 'false' }, runs: true });
            expect(packageCommandText(command)).toBe('YARN_ENABLE_SCRIPTS=false yarn add --mode=skip-build @ronza.ai/react');
        }
        expect(packageCommandText(addPackageCommand('pnpm', '@ronza.ai/react'))).toBe('pnpm add --ignore-scripts @ronza.ai/react');
    });

    it('for yarn 2, has no command it may run: that yarn cannot add a package without running the project\'s own scripts', () => {
        const command = addPackageCommand('yarn', '@ronza.ai/react', 2);
        expect(command).toEqual({ command: 'yarn', args: ['add', '@ronza.ai/react'], env: {}, runs: false });
        expect(packageCommandText(command)).toBe('yarn add @ronza.ai/react');
    });

    it('says in which folder the lockfile was found', () => {
        const repository = projectWith({ 'pnpm-lock.yaml': '', 'apps/site/package.json': '{}' });
        expect(findPackageManager(path.join(repository, 'apps', 'site'), repository)).toEqual({ manager: 'pnpm', lockfileFolder: repository });
        expect(findPackageManager(path.join(repository, 'apps', 'site'), null)).toEqual({ manager: 'npm', lockfileFolder: null });
    });
});

describe('the version of yarn a project uses', () => {
    const neverAsked = () => {
        throw new Error('yarn was asked for its version although the project says it');
    };

    it('is read from the packageManager field, in the project or above it', () => {
        expect(yarnMajorVersion(projectWith({ 'package.json': '{"packageManager":"yarn@4.5.1"}' }), null, neverAsked)).toBe(4);
        expect(yarnMajorVersion(projectWith({ 'package.json': '\uFEFF{"packageManager":"yarn@1.22.22+sha512.abc"}' }), null, neverAsked)).toBe(1);
        const repository = projectWith({ 'package.json': '{"packageManager":"yarn@3.6.4"}', 'apps/site/package.json': '{}' });
        expect(yarnMajorVersion(path.join(repository, 'apps', 'site'), repository, neverAsked)).toBe(3);
    });

    it('is read from the lockfile\'s own format', () => {
        const lockfile = (version: number) => `# This file is generated by running "yarn install"\n\n__metadata:\n  version: ${version}\n  cacheKey: 10\n`;
        expect(yarnMajorVersion(projectWith({ 'package.json': '{}', 'yarn.lock': lockfile(4) }), null, neverAsked)).toBe(2);
        expect(yarnMajorVersion(projectWith({ 'package.json': '{}', 'yarn.lock': lockfile(5) }), null, neverAsked)).toBe(3);
        expect(yarnMajorVersion(projectWith({ 'package.json': '{}', 'yarn.lock': lockfile(6) }), null, neverAsked)).toBe(3);
        expect(yarnMajorVersion(projectWith({ 'package.json': '{}', 'yarn.lock': lockfile(8) }), null, neverAsked)).toBe(4);
        expect(yarnMajorVersion(projectWith({ 'package.json': '{}', 'yarn.lock': '# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\n# yarn lockfile v1\n\n' }), null, neverAsked)).toBe(1);
    });

    it('with a .yarnrc.yml and nothing that says which, is asked of yarn, and is 2 when yarn does not answer', () => {
        const files = { 'package.json': '{}', 'yarn.lock': '', '.yarnrc.yml': 'nodeLinker: node-modules\n' };
        expect(yarnMajorVersion(projectWith(files), null, () => '4.9.2')).toBe(4);
        expect(yarnMajorVersion(projectWith(files), null, () => '2.4.3')).toBe(2);
        // The oldest it can be: the one for which the installer runs nothing.
        expect(yarnMajorVersion(projectWith(files), null, () => null)).toBe(2);
        expect(yarnMajorVersion(projectWith(files), null, () => '1.22.22')).toBe(2);
    });

    it('is asked of yarn itself when the project does not say, and is 1 when yarn does not answer', () => {
        expect(yarnMajorVersion(projectWith({ 'package.json': '{}', 'yarn.lock': '' }), null, () => '4.9.2')).toBe(4);
        expect(yarnMajorVersion(projectWith({ 'package.json': '{}', 'yarn.lock': '' }), null, () => '1.22.22')).toBe(1);
        expect(yarnMajorVersion(projectWith({ 'package.json': '{}', 'yarn.lock': '' }), null, () => null)).toBe(1);
    });
});
