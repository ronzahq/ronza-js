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

    it('names the frameworks it knows and does not edit, each with its guide', () => {
        const cases: Array<[Record<string, string>, Record<string, string>, string, string]> = [
            [{ vue: '3.5.0' }, { vite: '6.0.0' }, 'Vue', 'vue'],
            [{ '@angular/core': '20.0.0' }, {}, 'Angular', 'angular'],
            [{ nuxt: '4.0.0', vue: '3.5.0' }, {}, 'Nuxt', 'coding-assistant'],
            [{ '@sveltejs/kit': '2.0.0', svelte: '5.0.0' }, { vite: '6.0.0' }, 'SvelteKit', 'coding-assistant'],
            [{ '@remix-run/react': '2.0.0', react: '18.0.0' }, { vite: '6.0.0' }, 'Remix', 'coding-assistant'],
            [{ gatsby: '5.0.0', react: '18.0.0' }, {}, 'Gatsby', 'coding-assistant'],
            [{ react: '18.0.0', 'react-scripts': '5.0.0' }, {}, 'React', 'react'],
            [{ svelte: '5.0.0' }, { vite: '6.0.0' }, 'Svelte', 'coding-assistant'],
        ];
        for (const [dependencies, devDependencies, name, guide] of cases) {
            expect(recognised(projectWith({ 'package.json': manifest(dependencies, devDependencies), 'index.html': '<body></body>' }))).toEqual({ kind: 'named', name, guide });
        }
    });

    it('names a Next.js app that has only a pages folder', () => {
        const folder = projectWith({ 'package.json': manifest({ next: '14.0.0', react: '18.0.0' }), 'pages/index.js': 'export default function Home() {}\n' });
        expect(recognised(folder)).toEqual({ kind: 'named', name: 'Next.js with a pages folder', guide: 'nextjs' });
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
        const folder = projectWith({ 'package.json': `\uFEFF${manifest({ vite: '6.0.0', react: '18.0.0' })}`, 'index.html': '<body></body>' });
        expect(recognised(folder)).toEqual({ kind: 'rule', rule: 'react-vite' });
    });

    it('does not take a static-site generator\'s project for plain HTML pages', () => {
        const page = { 'index.html': '<body>\n</body>\n' };
        const byDependency: Array<[string, string]> = [
            ['@11ty/eleventy', 'Eleventy'], ['eleventy', 'Eleventy'], ['hexo', 'Hexo'], ['vitepress', 'VitePress'], ['vuepress', 'VuePress'],
            ['@docusaurus/core', 'Docusaurus'], ['gatsby', 'Gatsby'], ['parcel', 'Parcel'],
        ];
        for (const [dependency, name] of byDependency) {
            expect(recognised(projectWith({ 'package.json': manifest({}, { [dependency]: '1.0.0' }), ...page })), dependency).toEqual({ kind: 'named', name, guide: 'coding-assistant' });
        }
        expect(recognised(projectWith({ '_config.yml': 'title: Acme\n', Gemfile: 'gem "jekyll"\n', ...page }))).toEqual({ kind: 'named', name: 'Jekyll', guide: 'coding-assistant' });
        expect(recognised(projectWith({ 'hugo.toml': 'title = "Acme"\n', ...page }))).toEqual({ kind: 'named', name: 'Hugo', guide: 'coding-assistant' });
        expect(recognised(projectWith({ 'hugo.yaml': 'title: Acme\n', ...page }))).toEqual({ kind: 'named', name: 'Hugo', guide: 'coding-assistant' });
        expect(recognised(projectWith({ 'config.toml': 'title = "Acme"\n', 'layouts/index.html': '<body>\n</body>\n' }))).toEqual({ kind: 'named', name: 'Hugo', guide: 'coding-assistant' });
        expect(recognised(projectWith({ 'config.toml': 'title = "Acme"\n', 'themes/plain/theme.toml': '', ...page }))).toEqual({ kind: 'named', name: 'Hugo', guide: 'coding-assistant' });
        // A config.toml or a _config.yml alone is anybody's file.
        expect(recognised(projectWith({ 'config.toml': 'title = "Acme"\n', ...page }))).toEqual({ kind: 'rule', rule: 'html' });
        expect(recognised(projectWith({ '_config.yml': 'title: Acme\n', ...page }))).toEqual({ kind: 'rule', rule: 'html' });
        // A React app bundled with Parcel is still sent to the React guide.
        expect(recognised(projectWith({ 'package.json': manifest({ react: '18.0.0' }, { parcel: '2.0.0' }), ...page }))).toEqual({ kind: 'named', name: 'React', guide: 'react' });
    });

    it('says so when package.json cannot be read', () => {
        expect(readProject(projectWith({ 'package.json': '{ not json' }))).toEqual({ ok: false, problem: 'package.json in this folder is not valid JSON.' });
        expect(readProject(path.join(emptyTemporaryFolder(), 'missing'))).toMatchObject({ ok: false });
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
