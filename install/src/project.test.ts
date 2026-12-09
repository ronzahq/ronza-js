import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { addPackageCommand, detectPackageManager, findExistingInstall, readProject, recognise } from './project.ts';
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

    it('has its own command to add a package', () => {
        expect(addPackageCommand('npm', '@ronza.ai/react')).toEqual({ command: 'npm', args: ['install', '@ronza.ai/react'] });
        expect(addPackageCommand('pnpm', '@ronza.ai/react')).toEqual({ command: 'pnpm', args: ['add', '@ronza.ai/react'] });
        expect(addPackageCommand('yarn', '@ronza.ai/react')).toEqual({ command: 'yarn', args: ['add', '@ronza.ai/react'] });
        expect(addPackageCommand('bun', '@ronza.ai/react')).toEqual({ command: 'bun', args: ['add', '@ronza.ai/react'] });
    });
});
