import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { installValuesFromAgent, PREVIEW_VALUES, type AgentAnswer } from './install-values.ts';
import { planRule, type FileChange, type RulePlan } from './rules.ts';
import {
    copyOfFixtureFolder, copyOfTestProject, emptyTemporaryFolder, fixture, LARGE_PUG_PROJECT, pugPage, removeTemporaryFolders, snapshotOfFolder, testProjectFile, TEST_CENTER_LINE, TEST_KEY,
    TEST_LINE, writeLargePugProject,
} from './test-support.ts';

afterAll(removeTemporaryFolders);

const AGENT: AgentAnswer = {
    workspace: { name: 'Acme' },
    agent: { id: 'agent-1', name: 'Mug helper', publicKey: TEST_KEY },
    channels: { bubble: { on: true, line: TEST_LINE }, center: { on: true, line: TEST_CENTER_LINE } },
};

function values(channel: 'bubble' | 'center' = 'bubble') {
    const result = installValuesFromAgent(AGENT, channel);
    if (!result.ok) throw new Error(result.problem);
    return result.values;
}

function changesOf(plan: RulePlan): readonly FileChange[] {
    if (plan.kind !== 'changes') throw new Error(`expected changes, got ${JSON.stringify(plan)}`);
    return plan.changes;
}

/** The smallest whole page: a doctype, an html element and a body. */
const PAGE = '<!doctype html>\n<html>\n<body>\n</body>\n</html>\n';

function write(folder: string, relativePath: string, content: string): void {
    mkdirSync(path.dirname(path.join(folder, relativePath)), { recursive: true });
    writeFileSync(path.join(folder, relativePath), content);
}

describe('what the server says about the agent', () => {
    it('gives the line, its address and the key', () => {
        expect(values()).toEqual({ publicKey: TEST_KEY, line: TEST_LINE, scriptAddress: `https://cdn.ronza.ai/w/${TEST_KEY}.js`, scriptOrigin: null, channel: 'bubble' });
        expect(values('center')).toMatchObject({ line: TEST_CENTER_LINE, scriptAddress: `https://cdn.ronza.ai/w/${TEST_KEY}/center.js`, channel: 'center' });
    });

    it('keeps the origin of a line that is not on cdn.ronza.ai, for the packages', () => {
        const local = { ...AGENT, channels: { ...AGENT.channels, bubble: { on: true, line: `<script async src="http://localhost:4010/w/${TEST_KEY}.js"></script>` } } };
        expect(installValuesFromAgent(local, 'bubble')).toMatchObject({ ok: true, values: { scriptOrigin: 'http://localhost:4010' } });
    });

    it('refuses a line that is not exactly the install line, so nothing else can be written into a project', () => {
        const lines = [
            '<script src="https://cdn.ronza.ai/w/pk_test123.js"></script><script>alert(1)</script>',
            '<script async src="https://cdn.ronza.ai/w/pk_test123.js" onload="x()"></script>',
            '<script async src="https://cdn.ronza.ai/w/pk_other.js"></script>',
            '<script async src="javascript:alert(1)"></script>',
            `<script async src="https://cdn.ronza.ai/w/${TEST_KEY}/center.js"></script>`,
            '',
        ];
        for (const line of lines) {
            const answer = { ...AGENT, channels: { ...AGENT.channels, bubble: { on: true, line } } };
            expect(installValuesFromAgent(answer, 'bubble'), line).toMatchObject({ ok: false });
        }
        expect(installValuesFromAgent({ ...AGENT, agent: { ...AGENT.agent, publicKey: 'pk_"><script>' } }, 'bubble')).toMatchObject({ ok: false });
        expect(installValuesFromAgent({ ...AGENT, channels: { ...AGENT.channels, center: { on: true, line: TEST_LINE } } }, 'center')).toMatchObject({ ok: false });
    });

    it('has a sample for the diff shown before sign-in, with the key written as pk_…', () => {
        expect(PREVIEW_VALUES.bubble.line).toBe('<script async src="https://cdn.ronza.ai/w/pk_….js"></script>');
        expect(PREVIEW_VALUES.center.line).toBe('<script async src="https://cdn.ronza.ai/w/pk_…/center.js"></script>');
        expect(PREVIEW_VALUES.bubble.publicKey).toBe('pk_…');
    });
});

describe('plain HTML', () => {
    it('puts the line above the closing body tag of every page, in the folder and one level down', () => {
        const folder = copyOfTestProject('html');
        const plan = planRule('html', folder, values());
        expect(plan).toMatchObject({ kind: 'changes', packageName: null, leftOut: [] });
        expect(changesOf(plan)).toEqual([
            {
                path: 'about.html',
                before: testProjectFile('html', 'about.html'),
                after: testProjectFile('html', 'about.html').replace('        </main>\n    </body>', `        </main>\n        ${TEST_LINE}\n    </body>`),
            },
            {
                path: 'index.html',
                before: testProjectFile('html', 'index.html'),
                after: testProjectFile('html', 'index.html').replace('        </main>\n    </body>', `        </main>\n        ${TEST_LINE}\n    </body>`),
            },
            {
                path: 'pages/contact.html',
                before: testProjectFile('html', 'pages/contact.html'),
                after: testProjectFile('html', 'pages/contact.html').replace('  </main>\n</body>', `  </main>\n  ${TEST_LINE}\n</body>`),
            },
        ]);
    });

    it('writes the Center stage line as the server gave it', () => {
        const plan = planRule('html', copyOfTestProject('html'), values('center'));
        for (const change of changesOf(plan)) expect(change.after).toContain(`${TEST_CENTER_LINE}\n`);
    });

    it('leaves out and names a page without exactly one closing body tag, and stays out of build output', () => {
        const folder = copyOfTestProject('html');
        write(folder, 'part.html', fixture('html/no-closing-body.html'));
        write(folder, 'two.html', fixture('html/two-bodies.html'));
        write(folder, 'node_modules/thing/index.html', PAGE);
        write(folder, 'dist/index.html', PAGE);
        write(folder, 'build/index.html', PAGE);
        write(folder, '.cache/index.html', PAGE);
        const plan = planRule('html', folder, values());
        expect(changesOf(plan).map((change) => change.path)).toEqual(['about.html', 'index.html', 'pages/contact.html']);
        expect(plan).toMatchObject({
            leftOut: [
                { path: 'part.html', why: 'it has no closing body tag' },
                { path: 'two.html', why: 'it has more than one closing body tag' },
            ],
        });
    });

    it('finds the pages at every depth', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'index.html', PAGE);
        write(folder, 'pages/about.html', PAGE);
        write(folder, 'pages/blog/post.html', PAGE);
        write(folder, 'pages/blog/2026/january/first.html', PAGE);
        const changes = changesOf(planRule('html', folder, values()));
        expect(changes.map((change) => change.path)).toEqual(['index.html', 'pages/about.html', 'pages/blog/2026/january/first.html', 'pages/blog/post.html']);
        for (const change of changes) expect(change.after).toBe(`<!doctype html>\n<html>\n<body>\n${TEST_LINE}\n</body>\n</html>\n`);
    });

    const SASS_ONLY = '{"name":"shop-styles","private":true,"scripts":{"build":"sass scss/:css/"},"devDependencies":{"sass":"^1.71.1"}}';

    it('changes the pages beside a package.json that only holds tooling: they are pages of this site', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'index.html', PAGE);
        write(folder, 'shop/index.html', PAGE);
        write(folder, 'shop/package.json', SASS_ONLY);
        write(folder, 'docs/guide/index.html', PAGE);
        write(folder, 'docs/package.json', '{"name":"docs","devDependencies":{"prettier":"3.0.0","eslint":"9.0.0","live-server":"1.2.2"}}');
        const plan = planRule('html', folder, values());
        expect(changesOf(plan).map((change) => change.path)).toEqual(['docs/guide/index.html', 'index.html', 'shop/index.html']);
        expect(plan).toMatchObject({ leftOut: [], notPicked: [], separateProjects: [] });
    });

    it('changes pages that live in src with a tooling package.json there, when run at the root', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'README.txt', 'A website.\n');
        write(folder, 'src/package.json', SASS_ONLY);
        write(folder, 'src/index.html', PAGE);
        write(folder, 'src/about/index.html', PAGE);
        expect(changesOf(planRule('html', folder, values())).map((change) => change.path)).toEqual(['src/about/index.html', 'src/index.html']);
    });

    it('does not change the pages of a folder that is a project of another kind, and names the folder once', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'index.html', PAGE);
        write(folder, 'react-app/package.json', '{"name":"react-app","dependencies":{"react":"19.0.0"},"devDependencies":{"vite":"7.0.0"}}');
        write(folder, 'react-app/index.html', '<!doctype html>\n<html>\n<head></head>\n<body>\n<div id="root"></div>\n<script type="module" src="/src/main.jsx"></script>\n</body>\n</html>\n');
        write(folder, 'react-app/public/offline.html', PAGE);
        write(folder, 'angular-app/package.json', '{"name":"angular-app","dependencies":{"@angular/core":"^17.2.0"}}');
        write(folder, 'angular-app/src/index.html', PAGE);
        write(folder, 'blog/package.json', '{"name":"blog","devDependencies":{"@11ty/eleventy":"3.0.0"}}');
        write(folder, 'blog/_site/index.html', PAGE);
        write(folder, 'blog/index.html', PAGE);
        const plan = planRule('html', folder, values());
        expect(changesOf(plan).map((change) => change.path)).toEqual(['index.html']);
        expect(plan).toMatchObject({
            leftOut: [],
            separateProjects: [
                // A kind the installer does not edit comes with its guide; one it edits is where the installer is run.
                { folder: 'angular-app', what: 'a separate Angular app', guide: 'angular' },
                { folder: 'blog', what: 'a separate Eleventy site', guide: 'coding-assistant' },
                { folder: 'react-app', what: 'a separate React app built with Vite' },
            ],
        });
    });

    it('names an AMP page in a tooling folder like any other AMP page', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'index.html', PAGE);
        write(folder, 'shop/package.json', SASS_ONLY);
        write(folder, 'shop/amp.html', '<!doctype html>\n<html amp lang="en">\n<head></head>\n<body>\n</body>\n</html>\n');
        const plan = planRule('html', folder, values());
        expect(changesOf(plan).map((change) => change.path)).toEqual(['index.html']);
        expect(plan).toMatchObject({ leftOut: [{ path: 'shop/amp.html', why: 'an AMP page cannot carry this script' }] });
    });

    it('says so when every page here belongs to a separate project', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'app/package.json', '{"name":"app","dependencies":{"vue":"3.5.0"}}');
        write(folder, 'app/index.html', PAGE);
        const plan = planRule('html', folder, values());
        expect(plan).toMatchObject({ kind: 'does-not-apply' });
        expect(plan.kind === 'does-not-apply' ? plan.why : '').toContain('app is a separate Vue app, which the installer does not edit.');
    });

    it('never leaves a page unmentioned: each one is changed, named as left out, or inside a named separate project', () => {
        const folder = emptyTemporaryFolder();
        const pages: Record<string, string> = {
            'index.html': PAGE,
            'about/team/index.html': PAGE,
            'shop/index.html': PAGE,
            'shop/amp/index.html': '<!doctype html>\n<html amp>\n<head></head>\n<body>\n</body>\n</html>\n',
            'shop/open.html': fixture('html/no-closing-body.html'),
            'old/two.html': fixture('html/two-bodies.html'),
            'old/templated.html': '<!doctype html>\n<html>\n<head></head>\n<body>\n{{ content }}\n</body>\n</html>\n',
            'tools/styles/preview/index.html': PAGE,
            'apps/dashboard/index.html': PAGE,
            'apps/dashboard/public/static.html': PAGE,
            'apps/dashboard/packages/inner/demo.html': PAGE,
            'apps/site/src/pages/x.html': PAGE,
        };
        for (const [file, content] of Object.entries(pages)) write(folder, file, content);
        write(folder, 'partials/header.html', '<header>Acme</header>\n');
        write(folder, 'package.json', '{"name":"site","devDependencies":{"prettier":"3.0.0"}}');
        write(folder, 'shop/package.json', SASS_ONLY);
        write(folder, 'tools/styles/package.json', SASS_ONLY);
        write(folder, 'apps/dashboard/package.json', '{"name":"dashboard","dependencies":{"react":"19.0.0","react-scripts":"5.0.0"}}');
        write(folder, 'apps/dashboard/packages/inner/package.json', SASS_ONLY);
        write(folder, 'apps/site/package.json', '{"name":"site","dependencies":{"astro":"5.0.0"}}');

        const plan = planRule('html', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        const changed = plan.changes.map((change) => change.path);
        const leftOut = plan.leftOut.map((file) => file.path);
        const separate = plan.separateProjects.map((project) => project.folder);
        expect(changed).toEqual(['about/team/index.html', 'index.html', 'shop/index.html', 'tools/styles/preview/index.html']);
        expect(leftOut.sort()).toEqual(['old/templated.html', 'old/two.html', 'shop/amp/index.html', 'shop/open.html']);
        expect(separate).toEqual(['apps/dashboard', 'apps/site']);
        for (const page of Object.keys(pages)) {
            const places = [changed.includes(page), leftOut.includes(page), separate.some((project) => page.startsWith(`${project}/`))].filter(Boolean);
            expect(places, page).toHaveLength(1);
        }
    });

    it('handles a hand-written website of more than 50 pages, up to 300', () => {
        const folder = emptyTemporaryFolder();
        for (let index = 0; index < 120; index += 1) write(folder, `articles/${index % 7}/page-${index}.html`, PAGE);
        const plan = planRule('html', folder, values());
        expect(changesOf(plan)).toHaveLength(120);
        expect(plan).toMatchObject({ leftOut: [] });
    });

    it('past 300 pages, changes the first 300 and names every one of the rest', () => {
        const folder = emptyTemporaryFolder();
        for (let index = 0; index < 304; index += 1) write(folder, `page-${String(index).padStart(3, '0')}.html`, PAGE);
        const plan = planRule('html', folder, values());
        expect(changesOf(plan)).toHaveLength(300);
        expect(plan).toMatchObject({
            leftOut: ['page-300.html', 'page-301.html', 'page-302.html', 'page-303.html'].map((file) => ({ path: file, why: 'it is past the 300 pages the installer changes in one run' })),
        });
    });

    it('takes only whole documents for pages: a piece with a body but no html element is not one, and is not named', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'index.html', PAGE);
        write(folder, 'src/_body.html', '  <body>\n    <h1>Built</h1>\n  </body>\n');
        write(folder, 'src/_head.html', '  <head>\n    <title>Built</title>\n  </head>\n');
        write(folder, 'partials/card.html', '<div class="card"></div>\n');
        write(folder, 'old/frameset.html', '<html>\n<frameset cols="50%,50%"></frameset>\n</html>\n');
        const plan = planRule('html', folder, values());
        expect(changesOf(plan).map((change) => change.path)).toEqual(['index.html']);
        expect(plan).toMatchObject({ leftOut: [], notPicked: [] });
    });

    it('leaves out and names an AMP page', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'index.html', PAGE);
        write(folder, 'amp/index.html', '<!doctype html>\n<html lang="en" amp>\n<head></head>\n<body>\n</body>\n</html>\n');
        write(folder, 'amp/bolt.html', '<!doctype html>\n<html \u26a1 lang="en">\n<head></head>\n<body>\n</body>\n</html>\n');
        const plan = planRule('html', folder, values());
        expect(changesOf(plan).map((change) => change.path)).toEqual(['index.html']);
        expect(plan).toMatchObject({
            leftOut: [
                { path: 'amp/bolt.html', why: 'an AMP page cannot carry this script' },
                { path: 'amp/index.html', why: 'an AMP page cannot carry this script' },
            ],
        });
    });

    it('leaves out and names a page that holds a generator\'s template syntax', () => {
        const folder = emptyTemporaryFolder();
        const templated = (inside: string) => `<!doctype html>\n<html>\n<head></head>\n<body>\n${inside}\n</body>\n</html>\n`;
        write(folder, 'index.html', PAGE);
        write(folder, 'a.html', templated('{{ content }}'));
        write(folder, 'b.html', templated('{% include "nav.html" %}'));
        write(folder, 'c.html', templated('<%= title %>'));
        write(folder, 'd.html', templated('@@include("nav.html")'));
        write(folder, 'e.html', templated('<include src="nav.html"></include>'));
        write(folder, 'f.html', `---\nlayout: default\n---\n${templated('<h1>Home</h1>')}`);
        write(folder, 'g.html', '<!doctype html>\n<html>\n  ${require("./_head.html")}\n<body>\n</body>\n</html>\n');
        // The same signs inside a script are that script's own business: a template it fills in the browser.
        write(folder, 'h.html', templated('<script type="text/x-template"><p>{{ name }}</p></script>'));
        const plan = planRule('html', folder, values());
        expect(changesOf(plan).map((change) => change.path)).toEqual(['h.html', 'index.html']);
        expect(plan.kind === 'changes' ? plan.leftOut.map((file) => file.path) : []).toEqual(['a.html', 'b.html', 'c.html', 'd.html', 'e.html', 'f.html', 'g.html']);
        expect(plan.kind === 'changes' ? plan.leftOut[0].why : '').toBe('it is a template of a site generator, not a plain page');
    });

    it('does not apply when every page is a generator\'s template', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'layouts/base.html', '<!doctype html>\n<html>\n<head>\n    {{ partial "head.html" . }}\n</head>\n<body>\n    {{ block "main" . }}{{ end }}\n</body>\n</html>\n');
        write(folder, 'index.html', '---\nlayout: default\n---\n<h1>Home</h1>\n');
        const plan = planRule('html', folder, values());
        expect(plan).toMatchObject({ kind: 'does-not-apply' });
        expect(plan.kind === 'does-not-apply' ? plan.why : '').toContain('template');
    });

    it('does not name a piece of a page that has no body tag at all: it is not a page', () => {
        const folder = copyOfTestProject('html');
        write(folder, 'header.html', '<header>\n    <a href="index.html">Acme Coffee</a>\n</header>\n');
        expect(planRule('html', folder, values())).toMatchObject({ kind: 'changes', leftOut: [] });
    });

    it('inside a git repository, leaves the pages that git ignores alone: they are made by a build', () => {
        const folder = realpathSync(emptyTemporaryFolder());
        write(folder, 'index.html', PAGE);
        write(folder, 'pages/about.html', PAGE);
        write(folder, 'generated/index.html', PAGE);
        write(folder, 'preview.html', PAGE);
        write(folder, '.gitignore', 'generated/\npreview.html\n');
        execFileSync('git', ['init', '--quiet'], { cwd: folder, stdio: 'ignore' });
        // Not committed and not even added: a page git does not ignore counts, tracked or new.
        expect(changesOf(planRule('html', folder, values())).map((change) => change.path)).toEqual(['index.html', 'pages/about.html']);
    });

    it('leaves the usual output folders alone, and public too when the project has a build tool', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'index.html', PAGE);
        for (const output of ['_site', 'storybook-static', '.output', '.vercel', '.netlify']) write(folder, `${output}/index.html`, PAGE);
        write(folder, 'public/landing.html', PAGE);
        expect(changesOf(planRule('html', folder, values())).map((change) => change.path)).toEqual(['index.html', 'public/landing.html']);
        write(folder, 'package.json', JSON.stringify({ devDependencies: { webpack: '5.0.0' } }));
        expect(changesOf(planRule('html', folder, values())).map((change) => change.path)).toEqual(['index.html']);
    });

    it('does not apply to the project of a static-site generator, even when asked for by name', () => {
        const eleventy = emptyTemporaryFolder();
        write(eleventy, 'package.json', JSON.stringify({ devDependencies: { '@11ty/eleventy': '3.0.0' } }));
        write(eleventy, 'index.html', PAGE);
        expect(planRule('html', eleventy, values())).toMatchObject({ kind: 'does-not-apply' });
        const jekyll = emptyTemporaryFolder();
        write(jekyll, '_config.yml', 'title: Acme\n');
        write(jekyll, 'Gemfile', 'gem "jekyll"\n');
        write(jekyll, 'index.html', PAGE);
        const plan = planRule('html', jekyll, values());
        expect(plan).toMatchObject({ kind: 'does-not-apply' });
        expect(plan.kind === 'does-not-apply' ? plan.why : '').toContain('Jekyll');
    });

    it('does not apply to a folder with no page it can edit', () => {
        const none = emptyTemporaryFolder();
        write(none, 'part.html', fixture('html/no-closing-body.html'));
        expect(planRule('html', none, values())).toMatchObject({ kind: 'does-not-apply' });
    });
});

describe('Vite and React', () => {
    it('adds the package and renders the widget once in the entry file named by index.html', () => {
        const plan = planRule('react-vite', copyOfTestProject('react-vite'), values());
        expect(plan).toMatchObject({ kind: 'changes', packageName: '@ronza.ai/react', leftOut: [] });
        expect(changesOf(plan)).toEqual([{
            path: 'src/main.tsx',
            before: testProjectFile('react-vite', 'src/main.tsx'),
            after: testProjectFile('react-vite', 'src/main.tsx')
                .replace('import { App } from \'./App.tsx\';\n', 'import { App } from \'./App.tsx\';\nimport { RonzaWidget } from \'@ronza.ai/react\';\n')
                .replace('        <App />\n', `        <App />\n        <RonzaWidget agentKey="${TEST_KEY}" />\n`),
        }]);
    });

    it('sets channel to center for Center stage, and the script origin when the line is not on cdn.ronza.ai', () => {
        expect(changesOf(planRule('react-vite', copyOfTestProject('react-vite'), values('center')))[0].after).toContain(`<RonzaWidget agentKey="${TEST_KEY}" channel="center" />`);
        const local = installValuesFromAgent({ ...AGENT, channels: { ...AGENT.channels, bubble: { on: true, line: `<script async src="http://127.0.0.1:4010/w/${TEST_KEY}.js"></script>` } } }, 'bubble');
        if (!local.ok) throw new Error(local.problem);
        expect(changesOf(planRule('react-vite', copyOfTestProject('react-vite'), local.values))[0].after).toContain(`<RonzaWidget agentKey="${TEST_KEY}" scriptOrigin="http://127.0.0.1:4010" />`);
    });

    it('does not apply without one module script in index.html that names a file of the project', () => {
        const noIndex = copyOfTestProject('react-vite');
        rmSync(path.join(noIndex, 'index.html'));
        expect(planRule('react-vite', noIndex, values())).toMatchObject({ kind: 'does-not-apply' });
        const twoEntries = copyOfTestProject('react-vite');
        write(twoEntries, 'index.html', '<body>\n<script type="module" src="/src/main.tsx"></script>\n<script type="module" src="/src/App.tsx"></script>\n</body>\n');
        expect(planRule('react-vite', twoEntries, values())).toMatchObject({ kind: 'does-not-apply' });
        const outside = copyOfTestProject('react-vite');
        write(outside, 'index.html', '<body>\n<script type="module" src="../elsewhere/main.tsx"></script>\n</body>\n');
        expect(planRule('react-vite', outside, values())).toMatchObject({ kind: 'does-not-apply' });
    });
});

describe('Next.js with an app folder', () => {
    it('adds the package, a new client component beside the layout, and renders it after the children', () => {
        const plan = planRule('nextjs', copyOfTestProject('nextjs'), values());
        expect(plan).toMatchObject({ kind: 'changes', packageName: '@ronza.ai/react', leftOut: [] });
        expect(changesOf(plan)).toEqual([
            {
                path: 'app/layout.tsx',
                before: testProjectFile('nextjs', 'app/layout.tsx'),
                after: testProjectFile('nextjs', 'app/layout.tsx')
                    .replace('import type { ReactNode } from \'react\';\n', 'import type { ReactNode } from \'react\';\nimport { RonzaChat } from \'./ronza-chat\';\n')
                    .replace('                {children}\n', '                {children}\n                <RonzaChat />\n'),
            },
            {
                path: 'app/ronza-chat.tsx',
                before: null,
                after: [
                    '\'use client\';',
                    '',
                    'import { RonzaWidget } from \'@ronza.ai/react\';',
                    '',
                    '/** The Ronza chat agent, for the root layout. A client component: the chat runs in the browser only. */',
                    'export function RonzaChat() {',
                    `    return <RonzaWidget agentKey="${TEST_KEY}" />;`,
                    '}',
                    '',
                ].join('\n'),
            },
        ]);
    });

    it('works in src/app, in a .jsx layout, with the new file in the same language', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', '{"dependencies":{"next":"16.0.0"}}');
        write(folder, 'src/app/layout.jsx', fixture('next/layout.jsx'));
        const changes = changesOf(planRule('nextjs', folder, values('center')));
        expect(changes.map((change) => change.path)).toEqual(['src/app/layout.jsx', 'src/app/ronza-chat.jsx']);
        expect(changes[1].after).toContain(`\treturn <RonzaWidget agentKey="${TEST_KEY}" channel="center" />\n`);
    });

    const LOCALE_LAYOUT = 'export default function LocaleLayout({ children, params }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n';

    it('finds the root layout by the html element it renders, in whatever folder of the app it is', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', '{"dependencies":{"next":"16.0.0"}}');
        write(folder, 'app/[locale]/layout.jsx', LOCALE_LAYOUT);
        write(folder, 'app/[locale]/page.jsx', 'export default function Page() {\n  return <h1>Home</h1>;\n}\n');
        write(folder, 'app/[locale]/account/layout.jsx', 'export default function AccountLayout({ children }) {\n  return <section>{children}</section>;\n}\n');
        const changes = changesOf(planRule('nextjs', folder, values()));
        expect(changes.map((change) => change.path)).toEqual(['app/[locale]/layout.jsx', 'app/[locale]/ronza-chat.jsx']);
        expect(changes[0].after).toBe(`import { RonzaChat } from './ronza-chat';\n\n${LOCALE_LAYOUT.replace('<body>{children}</body>', '<body>{children}<RonzaChat /></body>')}`);
        expect(changes[1].before).toBeNull();
    });

    it('prefers nothing when route groups have a root layout each: it names them, and edits the ones that are chosen', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'src/app/(shop)/layout.tsx', LOCALE_LAYOUT);
        write(folder, 'src/app/(admin)/layout.tsx', LOCALE_LAYOUT.replace('LocaleLayout', 'AdminLayout'));
        write(folder, 'src/app/(admin)/users/layout.tsx', 'export default function UsersLayout({ children }: { children: React.ReactNode }) {\n  return <div>{children}</div>;\n}\n');
        expect(planRule('nextjs', folder, values())).toEqual({
            kind: 'choose',
            what: 'More than one layout under the app folder renders the html element (route groups with a root layout each).',
            candidates: ['src/app/(admin)/layout.tsx', 'src/app/(shop)/layout.tsx'],
        });
        const one = changesOf(planRule('nextjs', folder, values(), ['src/app/(shop)/layout.tsx']));
        expect(one.map((change) => change.path)).toEqual(['src/app/(shop)/layout.tsx', 'src/app/(shop)/ronza-chat.tsx']);
        const both = changesOf(planRule('nextjs', folder, values(), ['src/app/(admin)/layout.tsx', 'src/app/(shop)/layout.tsx']));
        expect(both.map((change) => change.path)).toEqual(['src/app/(admin)/layout.tsx', 'src/app/(admin)/ronza-chat.tsx', 'src/app/(shop)/layout.tsx', 'src/app/(shop)/ronza-chat.tsx']);
    });

    it('says exactly that when no layout under the app folder renders the html element', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'app/layout.tsx', 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <main>{children}</main>;\n}\n');
        write(folder, 'app/page.tsx', 'export default function Page() {\n  return null;\n}\n');
        expect(planRule('nextjs', folder, values())).toEqual({ kind: 'does-not-apply', why: 'No layout file under the app folder renders the html element.' });
        const empty = emptyTemporaryFolder();
        write(empty, 'app/page.tsx', 'export default function Page() {\n  return null;\n}\n');
        expect(planRule('nextjs', empty, values())).toEqual({ kind: 'does-not-apply', why: 'No layout file under the app folder renders the html element.' });
    });

    it('puts the component where every visitor gets it when the children are inside a condition', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', '{"dependencies":{"next":"16.0.7"}}');
        write(folder, 'app/layout.jsx', fixture('next/layout-condition.jsx'));
        const changes = changesOf(planRule('nextjs', folder, values()));
        expect(changes.map((change) => change.path)).toEqual(['app/layout.jsx', 'app/ronza-chat.jsx']);
        expect(changes[0].after).toContain('        {session ? <SignedInShell>{children}</SignedInShell> : children}\n        <RonzaChat />\n      </body>');
    });

    it('names the layout and says why when its body comes from another component, closes itself, or is written twice', () => {
        const cases: Array<[string, string]> = [
            ['export default function RootLayout({ children }) {\n    return <html><Document>{children}</Document></html>;\n}\n', 'app/layout.jsx renders no body element of its own: the body comes from another component.'],
            ['export default function RootLayout({ children }) {\n    return <html><body children={children} /></html>;\n}\n', 'app/layout.jsx has a body element that closes itself, with nothing inside to add to.'],
            ['export default function RootLayout({ children, dark }) {\n    return <html>{dark ? <body className="dark">{children}</body> : <body>{children}</body>}</html>;\n}\n', 'app/layout.jsx has more than one body element.'],
        ];
        for (const [layout, why] of cases) {
            const folder = emptyTemporaryFolder();
            write(folder, 'app/layout.jsx', layout);
            expect(planRule('nextjs', folder, values())).toEqual({ kind: 'does-not-apply', why });
        }
    });

    it('does not apply when a ronza-chat file is already there, or there is no app folder', () => {
        const taken = copyOfTestProject('nextjs');
        write(taken, 'app/ronza-chat.tsx', 'export const somethingElse = 1;\n');
        expect(planRule('nextjs', taken, values())).toMatchObject({ kind: 'does-not-apply' });
        expect(planRule('nextjs', emptyTemporaryFolder(), values())).toMatchObject({ kind: 'does-not-apply' });
    });
});

describe('Astro', () => {
    const ASTRO_LINE = `<script is:inline async src="https://cdn.ronza.ai/w/${TEST_KEY}.js"></script>`;

    it('puts the line, marked is:inline, above the closing body tag of each file that is a document', () => {
        const plan = planRule('astro', copyOfTestProject('astro'), values());
        expect(plan).toMatchObject({ kind: 'changes', packageName: null, leftOut: [] });
        expect(changesOf(plan)).toEqual([
            {
                path: 'src/components/Landing.astro',
                before: testProjectFile('astro', 'src/components/Landing.astro'),
                after: testProjectFile('astro', 'src/components/Landing.astro').replace('        </main>\n    </body>', `        </main>\n        ${ASTRO_LINE}\n    </body>`),
            },
            {
                path: 'src/layouts/Layout.astro',
                before: testProjectFile('astro', 'src/layouts/Layout.astro'),
                after: testProjectFile('astro', 'src/layouts/Layout.astro').replace('        <slot />\n    </body>', `        <slot />\n        ${ASTRO_LINE}\n    </body>`),
            },
            {
                path: 'src/layouts/RouterLayout.astro',
                before: testProjectFile('astro', 'src/layouts/RouterLayout.astro'),
                after: testProjectFile('astro', 'src/layouts/RouterLayout.astro').replace('        <slot />\n    </body>', `        <slot />\n        ${ASTRO_LINE}\n    </body>`),
            },
        ]);
    });

    it('leaves out and names a layout with two bodies, and skips layouts that have no body tag', () => {
        const folder = copyOfTestProject('astro');
        write(folder, 'src/layouts/Themed.astro', fixture('astro/Layout-two-bodies.astro'));
        write(folder, 'src/layouts/Post.astro', '---\nimport Layout from \'./Layout.astro\';\n---\n<Layout title="Post"><slot /></Layout>\n');
        const plan = planRule('astro', folder, values());
        expect(changesOf(plan).map((change) => change.path)).toEqual(['src/components/Landing.astro', 'src/layouts/Layout.astro', 'src/layouts/RouterLayout.astro']);
        expect(plan).toMatchObject({ leftOut: [{ path: 'src/layouts/Themed.astro', why: 'it has more than one closing body tag' }] });
    });

    it('puts the line once into every file that is a document, wherever it is: layouts, pages and components', () => {
        const folder = copyOfFixtureFolder('astro-blog');
        const before = snapshotOfFolder(folder);
        const plan = planRule('astro', folder, values());
        expect(plan).toMatchObject({ kind: 'changes', leftOut: [] });
        const changes = changesOf(plan);
        expect(changes.map((change) => change.path)).toEqual([
            'src/components/blog/BlogIndex.astro',
            'src/layouts/BlogPost.astro',
            'src/pages/404.astro',
            'src/pages/blog/[category].astro',
            'src/pages/blog/author/[slug].astro',
        ]);
        for (const change of changes) {
            // One new line, just above the closing body tag, and nothing else touched.
            expect(change.after.split(ASTRO_LINE), change.path).toHaveLength(2);
            expect(change.after.replace(`        ${ASTRO_LINE}\n`, ''), change.path).toBe(before[change.path]);
            expect(change.after, change.path).toContain(`        ${ASTRO_LINE}\n    </body>`);
        }
        // The two pages that only render the component have no body of their own, and are not touched or named.
        expect(JSON.stringify(plan)).not.toContain('src/pages/blog/index.astro');
        expect(JSON.stringify(plan)).not.toContain('[page].astro');
    });

    it('names a document it cannot edit safely beside the ones it can', () => {
        const folder = copyOfFixtureFolder('astro-blog');
        write(folder, 'src/layouts/Themed.astro', fixture('astro/Layout-two-bodies.astro'));
        write(folder, 'src/pages/open.astro', '---\n---\n<html>\n    <body>\n        <h1>Closed by a component</h1>\n        <Footer />\n');
        const plan = planRule('astro', folder, values());
        expect(changesOf(plan)).toHaveLength(5);
        expect(plan).toMatchObject({
            leftOut: [
                { path: 'src/layouts/Themed.astro', why: 'it has more than one closing body tag' },
                { path: 'src/pages/open.astro', why: 'it has no closing body tag' },
            ],
        });
    });

    it('uses the pages that have a body tag when no layout has one', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'src/pages/index.astro', '---\n---\n<html>\n    <body>\n        <h1>Hello</h1>\n    </body>\n</html>\n');
        write(folder, 'src/pages/blog/post.astro', '---\n---\n<html>\n    <body>\n        <h1>Post</h1>\n    </body>\n</html>\n');
        write(folder, 'src/components/Card.astro', '<div><slot /></div>\n');
        const changes = changesOf(planRule('astro', folder, values()));
        expect(changes.map((change) => change.path)).toEqual(['src/pages/blog/post.astro', 'src/pages/index.astro']);
        expect(changes[1].after).toBe(`---\n---\n<html>\n    <body>\n        <h1>Hello</h1>\n        ${ASTRO_LINE}\n    </body>\n</html>\n`);
    });

    it('accepts a layout that ends with its own style block, as Astro files do', () => {
        const folder = emptyTemporaryFolder();
        const layout = '---\nconst { title } = Astro.props;\n---\n<html>\n    <body>\n        <slot />\n    </body>\n</html>\n\n<style>\n    body { margin: 0; }\n</style>\n';
        write(folder, 'src/layouts/Base.astro', layout);
        expect(changesOf(planRule('astro', folder, values()))[0].after).toBe(layout.replace('        <slot />\n    </body>', `        <slot />\n        ${ASTRO_LINE}\n    </body>`));
    });

    it('does not apply when nothing has exactly one body', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'src/layouts/Themed.astro', fixture('astro/Layout-two-bodies.astro'));
        expect(planRule('astro', folder, values())).toMatchObject({ kind: 'does-not-apply' });
    });
});

describe('Express and Pug', () => {
    const PUG_LINE = `script(async src="https://cdn.ronza.ai/w/${TEST_KEY}.js")`;

    it('adds the script as the last child of body in the layout the other templates extend', () => {
        const plan = planRule('express-pug', copyOfTestProject('express-pug'), values());
        expect(plan).toMatchObject({ kind: 'changes', packageName: null, leftOut: [] });
        expect(changesOf(plan)).toEqual([{
            path: 'views/layout.pug',
            before: testProjectFile('express-pug', 'views/layout.pug'),
            after: `${testProjectFile('express-pug', 'views/layout.pug')}        ${PUG_LINE}\n`,
        }]);
    });

    it('adds the script to a page that has a body of its own and extends nothing, beside the layout', () => {
        const folder = copyOfTestProject('express-pug');
        write(folder, 'views/error.pug', 'doctype html\nhtml\n    body\n        h1 Error\n');
        const plan = planRule('express-pug', folder, values());
        expect(plan).toMatchObject({ kind: 'changes', leftOut: [], notPicked: [] });
        expect(changesOf(plan)).toEqual([
            { path: 'views/error.pug', before: 'doctype html\nhtml\n    body\n        h1 Error\n', after: `doctype html\nhtml\n    body\n        h1 Error\n        ${PUG_LINE}\n` },
            { path: 'views/layout.pug', before: testProjectFile('express-pug', 'views/layout.pug'), after: `${testProjectFile('express-pug', 'views/layout.pug')}        ${PUG_LINE}\n` },
        ]);
    });

    it('edits every page when no template extends another: they are all documents', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'views/home.pug', 'doctype html\nhtml\n  body\n    h1 Home\n');
        write(folder, 'views/contact.pug', 'doctype html\nhtml\n  body\n    h1 Contact\n');
        expect(changesOf(planRule('express-pug', folder, values())).map((change) => change.path)).toEqual(['views/contact.pug', 'views/home.pug']);
    });

    it('leaves an email\'s layout alone, and names it once', () => {
        const folder = emptyTemporaryFolder();
        const layout = 'doctype html\nhtml\n  head\n    title Site\n  body\n    block content\n';
        write(folder, 'views/layout.pug', layout);
        write(folder, 'views/index.pug', 'extends layout\n\nblock content\n  h1 Home\n');
        write(folder, 'views/email/email-layout.pug', layout.replace('Site', 'Email'));
        write(folder, 'views/email/password-reset.pug', 'extends email-layout\n\nblock content\n  p Reset your password\n');
        write(folder, 'views/newsletters/weekly.pug', 'doctype html\nhtml\n  body\n    h1 This week\n');
        write(folder, 'views/mail-receipt.pug', 'doctype html\nhtml\n  body\n    h1 Receipt\n');
        const plan = planRule('express-pug', folder, values());
        expect(changesOf(plan)).toEqual([{ path: 'views/layout.pug', before: layout, after: `${layout}    ${PUG_LINE}\n` }]);
        expect(plan).toMatchObject({
            leftOut: [],
            notPicked: [
                { path: 'views/email/email-layout.pug', why: 'it is an email, not a page of the website' },
                { path: 'views/mail-receipt.pug', why: 'it is an email, not a page of the website' },
                { path: 'views/newsletters/weekly.pug', why: 'it is an email, not a page of the website' },
            ],
        });
    });

    it('names a layout that nothing extends for what it is, and does not call it unsafe', () => {
        const folder = copyOfTestProject('express-pug');
        write(folder, 'views/old-layout.pug', 'doctype html\nhtml\n    body\n        block content\n        block scripts\n');
        const plan = planRule('express-pug', folder, values());
        expect(changesOf(plan).map((change) => change.path)).toEqual(['views/layout.pug']);
        expect(plan).toMatchObject({ leftOut: [], notPicked: [{ path: 'views/old-layout.pug', why: 'no other template extends it' }] });
    });

    it('names a layout it cannot edit safely beside the one it can', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'views/layouts/shop.pug', fixture('pug/layout-shop.pug'));
        write(folder, 'views/layouts/print.pug', 'doctype html\nhtml\n  body: block content\n');
        write(folder, 'views/index.pug', 'extends layouts/shop\n\nblock content\n  h1 Shop\n');
        write(folder, 'views/receipt.pug', 'extends layouts/print\n\nblock content\n  h1 Receipt\n');
        const plan = planRule('express-pug', folder, values());
        expect(changesOf(plan).map((change) => change.path)).toEqual(['views/layouts/shop.pug']);
        expect(plan).toMatchObject({ leftOut: [{ path: 'views/layouts/print.pug', why: 'something follows body on the same line' }] });
    });

    it('does not apply when no layout can be edited, and says why for each', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'views/layout.pug', 'doctype html\nhtml\n  body: block content\n');
        write(folder, 'views/index.pug', 'extends layout\n\nblock content\n  h1 Shop\n');
        const plan = planRule('express-pug', folder, values());
        expect(plan).toMatchObject({ kind: 'does-not-apply' });
        expect(plan.kind === 'does-not-apply' ? plan.why : '').toContain('views/layout.pug: something follows body on the same line');
    });

    it('asks which one when two layouts are extended, and edits the ones that were chosen', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'views/layouts/shop.pug', fixture('pug/layout-shop.pug'));
        write(folder, 'views/layouts/blog.pug', fixture('pug/layout-admin.pug'));
        write(folder, 'views/index.pug', 'extends layouts/shop\n\nblock content\n  h1 Shop\n');
        write(folder, 'views/blog/index.pug', 'extends ../layouts/blog.pug\n\nblock content\n  h1 Admin\n');
        expect(planRule('express-pug', folder, values())).toEqual({
            kind: 'choose',
            what: 'More than one Pug layout has a body tag.',
            candidates: ['views/layouts/blog.pug', 'views/layouts/shop.pug'],
        });
        const one = changesOf(planRule('express-pug', folder, values(), ['views/layouts/shop.pug']));
        expect(one).toEqual([{ path: 'views/layouts/shop.pug', before: fixture('pug/layout-shop.pug'), after: `${fixture('pug/layout-shop.pug')}    ${PUG_LINE}\n` }]);
        const both = changesOf(planRule('express-pug', folder, values(), ['views/layouts/blog.pug', 'views/layouts/shop.pug']));
        expect(both.map((change) => change.path)).toEqual(['views/layouts/blog.pug', 'views/layouts/shop.pug']);
        expect(both[0].after).toBe(`${fixture('pug/layout-admin.pug')}    ${PUG_LINE}\n`);
    });

    it('does not apply without a template that has a body tag', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'views/index.pug', 'h1 Hello\n');
        expect(planRule('express-pug', folder, values())).toMatchObject({ kind: 'does-not-apply' });
    });
});

describe('Express and Pug, a large website whose pages share a partial and no layout', () => {
    const PUG_LINE = `script(async src="https://cdn.ronza.ai/w/${TEST_KEY}.js")`;

    it('puts the line once, at the end of the partial that most pages include, and says what that covers and what it does not', () => {
        const folder = emptyTemporaryFolder();
        writeLargePugProject(folder);
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes).toEqual([{
            path: LARGE_PUG_PROJECT.mainPartial,
            before: 'script(src="/js/vendor.js")\nscript(src="/js/site.js")\n',
            after: `script(src="/js/vendor.js")\nscript(src="/js/site.js")\n${PUG_LINE}\n`,
        }]);
        expect(plan.sharedPlace).toEqual({ file: LARGE_PUG_PROJECT.mainPartial, pages: LARGE_PUG_PROJECT.withTheMainPartial, of: LARGE_PUG_PROJECT.pages });
        expect(plan.leftOut).toEqual([]);
        // The other groups: the pages of the one other partial that may be offered, and the pages left to the person.
        // The partials of the signed-in app and of the administrator's screens are not offered at all.
        expect(plan.otherPlaces?.map((place) => [place.partial, place.pages.length, place.canAdd])).toEqual([[LARGE_PUG_PROJECT.landingPartial, 3, true], [null, 6, false]]);
        expect(plan.otherPlaces?.[1].pages).toEqual(['views/404.pug', 'views/app/screen-1.pug', 'views/app/screen-2.pug', 'views/app/screen-3.pug', 'views/app/screen-4.pug', 'views/app/screen-5.pug']);
        // Sign-in and administrator pages are left alone, under a heading of their own.
        expect(plan.sensitivePages).toEqual([
            { path: 'views/admin/admin-1.pug', why: 'its name says administrator' },
            { path: 'views/admin/admin-2.pug', why: 'its name says administrator' },
            { path: 'views/frontend/login.pug', why: 'its name says sign-in' },
            // Told by what is in it: its name alone (reset) could be a page about anything.
            { path: 'views/frontend/reset.pug', why: 'it has a password field' },
        ]);
        // The sign-up page includes the main partial, so the line reaches it: that is said, not hidden.
        expect(plan.sharedWithSensitive).toEqual([{ file: LARGE_PUG_PROJECT.mainPartial, sensitive: ['views/frontend/signup.pug'], of: LARGE_PUG_PROJECT.withTheMainPartial }]);
        // An email and a page shown inside a frame are left alone, and named.
        expect(plan.notPicked).toEqual([
            { path: 'views/emails/welcome.pug', why: 'it is an email, not a page of the website' },
            { path: 'views/frontend/widget_iframe.pug', why: 'it is shown inside another page' },
        ]);
    });

    it('adds the line to another shared partial as well when that is chosen, and never to a partial of sign-in or administrator pages', () => {
        const folder = emptyTemporaryFolder();
        writeLargePugProject(folder);
        const plan = planRule('express-pug', folder, values(), [LARGE_PUG_PROJECT.landingPartial, LARGE_PUG_PROJECT.appPartial, LARGE_PUG_PROJECT.adminPartial]);
        expect(changesOf(plan).map((change) => change.path)).toEqual([LARGE_PUG_PROJECT.mainPartial, LARGE_PUG_PROJECT.landingPartial]);
        expect(changesOf(plan)[1].after).toBe(`script(src="/js/landing.js")\n${PUG_LINE}\n`);
        const none = planRule('express-pug', folder, values(), []);
        expect(changesOf(none).map((change) => change.path)).toEqual([LARGE_PUG_PROJECT.mainPartial]);
    });

    it('with the rule about sign-in, payment and administrator pages switched off, treats every page alike', () => {
        const folder = emptyTemporaryFolder();
        writeLargePugProject(folder);
        const plan = planRule('express-pug', folder, values(), undefined, { includeSensitivePages: true });
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.sensitivePages ?? []).toEqual([]);
        expect(plan.sharedWithSensitive ?? []).toEqual([]);
        expect(plan.otherPlaces?.map((place) => [place.partial, place.pages.length])).toEqual([[LARGE_PUG_PROJECT.appPartial, 5], [LARGE_PUG_PROJECT.landingPartial, 3], [LARGE_PUG_PROJECT.adminPartial, 2], [null, 3]]);
    });

    it('does not offer a layout whose pages are mostly sign-in or administrator pages, and says when a few of a layout\'s pages are', () => {
        const folder = emptyTemporaryFolder();
        const layout = 'doctype html\nhtml\n    body\n        block content\n';
        write(folder, 'views/layout.pug', layout);
        for (const name of ['index', 'about', 'pricing', 'contact', 'signup']) write(folder, `views/${name}.pug`, 'extends layout\n\nblock content\n    h1 Page\n');
        write(folder, 'views/manage/layout.pug', layout);
        for (const name of ['users', 'admin-settings', 'impersonate']) write(folder, `views/manage/${name}.pug`, 'extends layout\n\nblock content\n    h1 Screen\n');
        write(folder, 'views/login.pug', pugPage('Log in', []));
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        // One layout is left: no question about which.
        expect(plan.changes.map((change) => change.path)).toEqual(['views/layout.pug']);
        expect(plan.sensitivePages).toEqual([
            { path: 'views/login.pug', why: 'its name says sign-in' },
            { path: 'views/manage/layout.pug', why: 'most of the pages that use it are sign-in, payment or administrator pages' },
        ]);
        expect(plan.sharedWithSensitive).toEqual([{ file: 'views/layout.pug', sensitive: ['views/signup.pug'], of: 5 }]);
    });

    it('still uses the layout when most pages extend it', () => {
        const folder = emptyTemporaryFolder();
        const layout = 'doctype html\nhtml\n    body\n        block content\n        include common/scripts\n';
        write(folder, 'views/layout.pug', layout);
        write(folder, 'views/common/scripts.pug', 'script(src="/js/site.js")\n');
        for (let index = 1; index <= 12; index += 1) write(folder, `views/page-${index}.pug`, `extends layout\n\nblock content\n    h1 Page ${index}\n`);
        // Five pages of their own share the same partial: enough to be a group, not the majority of the website.
        for (let index = 1; index <= 5; index += 1) write(folder, `views/landing-${index}.pug`, pugPage(`Landing ${index}`, ['include common/scripts']));
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.sharedPlace).toBeUndefined();
        expect(plan.changes.map((change) => change.path)).toEqual(['views/landing-1.pug', 'views/landing-2.pug', 'views/landing-3.pug', 'views/landing-4.pug', 'views/landing-5.pug', 'views/layout.pug']);
        expect(plan.changes[5].after).toBe(`${layout}        ${PUG_LINE}\n`);
    });

    it('does not take a partial that too few pages include: each page is then a document of its own, and the partial is named as the best shared place', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'views/common/scripts.pug', 'script(src="/js/site.js")\n');
        for (let index = 1; index <= 6; index += 1) write(folder, `views/shared-${index}.pug`, pugPage(`Shared ${index}`, ['include common/scripts']));
        for (let index = 1; index <= 19; index += 1) write(folder, `views/alone-${String(index).padStart(2, '0')}.pug`, pugPage(`Alone ${index}`, []));
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes).toHaveLength(25);
        expect(plan.sharedPlace).toBeUndefined();
        expect(plan.bestSharedPlace).toEqual({ file: 'views/common/scripts.pug', pages: 6, of: 25 });
    });

    it('does not use a partial that ends inside a block of script: it falls back to the pages, and says why', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'views/common/scripts.pug', 'script(src="/js/site.js")\nscript.\n    window.site = { ready: true };\n');
        for (let index = 1; index <= 8; index += 1) write(folder, `views/page-${index}.pug`, pugPage(`Page ${index}`, ['include common/scripts']));
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.sharedPlace).toBeUndefined();
        expect(plan.changes.map((change) => change.path)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((index) => `views/page-${index}.pug`));
        expect(plan.sharedPlaceRefused).toBe('views/common/scripts.pug, which 8 of your 8 pages include, ends inside a block of text, so the line cannot be added at its end.');
    });
});

describe('sign-in, payment and administrator pages', () => {
    it('are left out of the plan for plain HTML pages, under their own name, and are back in it with the rule switched off', () => {
        const folder = copyOfTestProject('html');
        for (const file of ['login.html', 'checkout/index.html', 'admin/users.html', 'account/settings.html', 'cardboard.html']) write(folder, file, PAGE);
        const plan = planRule('html', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['about.html', 'account/settings.html', 'cardboard.html', 'index.html', 'pages/contact.html']);
        expect(plan.sensitivePages).toEqual([
            { path: 'admin/users.html', why: 'its name says administrator' },
            { path: 'checkout/index.html', why: 'its name says checkout' },
            { path: 'login.html', why: 'its name says sign-in' },
        ]);
        expect(plan.leftOut).toEqual([]);
        const all = planRule('html', folder, values(), undefined, { includeSensitivePages: true });
        expect(changesOf(all)).toHaveLength(8);
    });

    it('are left out for Astro, and a layout that mostly such pages use is left out with them', () => {
        const folder = emptyTemporaryFolder();
        const layout = '---\n---\n<html>\n    <body>\n        <slot />\n    </body>\n</html>\n';
        const page = (name: string) => `---\nimport Base from '../layouts/${name}.astro';\n---\n<Base><h1>Page</h1></Base>\n`;
        write(folder, 'src/layouts/Site.astro', layout);
        write(folder, 'src/layouts/Console.astro', layout);
        for (const name of ['index', 'about', 'pricing', 'signup']) write(folder, `src/pages/${name}.astro`, page('Site'));
        for (const name of ['admin', 'impersonate', 'users']) write(folder, `src/pages/${name}.astro`, page('Console'));
        write(folder, 'src/pages/landing/subscription.astro', '---\nimport Base from \'../../layouts/Site.astro\';\n---\n<Base><h1>Subscribe</h1></Base>\n');
        write(folder, 'src/pages/login.astro', '---\n---\n<html>\n    <body>\n        <h1>Log in</h1>\n    </body>\n</html>\n');
        const plan = planRule('astro', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['src/layouts/Site.astro']);
        expect(plan.sensitivePages).toEqual([
            { path: 'src/layouts/Console.astro', why: 'most of the pages that use it are sign-in, payment or administrator pages' },
            { path: 'src/pages/login.astro', why: 'its name says sign-in' },
        ]);
        // A marketing page about a subscription is an ordinary page: only the sign-up page is named.
        expect(plan.sharedWithSensitive).toEqual([{ file: 'src/layouts/Site.astro', sensitive: ['src/pages/signup.astro'], of: 5 }]);
    });

    it('are named for a React or a Next.js app, where the agent is rendered once for all of it', () => {
        const next = copyOfTestProject('nextjs');
        for (const route of ['(auth)/login', 'dashboard/billing', 'admin/users', 'blog']) write(next, `app/${route}/page.tsx`, 'export default function Page() {\n    return <h1>Page</h1>;\n}\n');
        let nextPlan = planRule('nextjs', next, values());
        if (nextPlan.kind !== 'changes') throw new Error(JSON.stringify(nextPlan));
        write(next, 'app/account/security/page.tsx', 'export default function Page() {\n    return <form><input type="password" name="current" /></form>;\n}\n');
        write(next, 'app/admin/users/data.ts', 'export const users = [];\n');
        nextPlan = planRule('nextjs', next, values());
        if (nextPlan.kind !== 'changes') throw new Error(JSON.stringify(nextPlan));
        // A dashboard's billing screen with no payment field in it is not counted; a screen with a password field is.
        expect(nextPlan.sensitiveScreens).toEqual(['app/(auth)/login/page.tsx', 'app/account/security/page.tsx', 'app/admin/users/page.tsx']);
        const react = copyOfTestProject('react-vite');
        write(react, 'src/pages/Checkout.tsx', 'export function Checkout() {\n    return <h1>Checkout</h1>;\n}\n');
        // Not screens: data beside a screen, a component kept under the pages folder, a component with a weak word in its name.
        write(react, 'src/pages/admin/data.ts', 'export const rows = [];\n');
        write(react, 'src/pages/billing/card-header.tsx', 'export function CardHeader() {\n    return <header />;\n}\n');
        write(react, 'src/pages/shop/components/checkout-button.tsx', 'export function CheckoutButton() {\n    return <button />;\n}\n');
        write(react, 'src/components/LoginForm.tsx', 'export function LoginForm() {\n    return <input type="password" />;\n}\n');
        write(react, 'src/pages/Settings.tsx', 'export function Settings() {\n    return <input type="password" name="new" />;\n}\n');
        const reactPlan = planRule('react-vite', react, values());
        expect(reactPlan.kind === 'changes' ? reactPlan.sensitiveScreens : []).toEqual(['src/pages/Checkout.tsx', 'src/pages/Settings.tsx']);
        expect(changesOf(planRule('react-vite', copyOfTestProject('react-vite'), values()))).toHaveLength(1);
        const plain = planRule('react-vite', copyOfTestProject('react-vite'), values());
        expect(plain.kind === 'changes' ? plain.sensitiveScreens ?? [] : ['x']).toEqual([]);
    });
});

describe('pages that a documentation generator wrote', () => {
    const generated = (title: string) => `<!DOCTYPE html>\n<html lang="en">\n<head>\n    <title>${title}</title>\n</head>\n<body>\n    <div id="main"><h1>${title}</h1></div>\n    <footer>Documentation generated by <a href="https://github.com/jsdoc3/jsdoc">JSDoc 4.0.3</a></footer>\n</body>\n</html>\n`;

    it('are not the place for the line: with nothing else in the project, the rule does not apply and names the generator', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'library', scripts: { jsdoc: 'jsdoc -c ./jsdoc.json' }, devDependencies: { jsdoc: '^4.0.3' } }));
        for (const name of ['index', 'global', 'module-add']) write(folder, `docs/${name}.html`, generated(name));
        const plan = planRule('html', folder, values());
        expect(plan.kind).toBe('does-not-apply');
        expect(plan.kind === 'does-not-apply' ? plan.why : '').toBe('Every page here was written by JSDoc (3 pages), not by hand: change the generator\'s template instead.');
    });

    it('are left out as a group beside the pages a person wrote', () => {
        const folder = copyOfTestProject('html');
        for (const name of ['index', 'global', 'module-add']) write(folder, `docs/${name}.html`, generated(name));
        write(folder, 'api/index.html', '<!DOCTYPE html>\n<html>\n<head>\n<meta name="generator" content="TypeDoc 0.25.4">\n</head>\n<body>\n</body>\n</html>\n');
        const plan = planRule('html', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['about.html', 'index.html', 'pages/contact.html']);
        expect(plan.generatedPages).toEqual([
            { generator: 'JSDoc', pages: ['docs/global.html', 'docs/index.html', 'docs/module-add.html'] },
            { generator: 'TypeDoc', pages: ['api/index.html'] },
        ]);
        expect(plan.leftOut).toEqual([]);
    });
});

describe('a server\'s template in an .html file', () => {
    it('is never edited, even when the plain-HTML rule is asked for by name', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'forum', dependencies: { 'ejs-mate': '2.3.0', express: '4.16.0' } }));
        write(folder, 'views/layout.html', '<!DOCTYPE html>\n<html>\n<head>\n  <title><%= pageTitle %></title>\n</head>\n<body>\n  <%- body %>\n</body>\n</html>\n');
        write(folder, 'views/index.html', '<%- layout("layout") %>\n<h1>Topics</h1>\n');
        write(folder, 'public/help.html', PAGE);
        const plan = planRule('html', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['public/help.html']);
        expect(plan.leftOut).toEqual([{ path: 'views/layout.html', why: 'it is a template of a site generator, not a plain page' }]);
    });
});

describe('a project of another kind in a folder below an Express and Pug or an Astro project', () => {
    const ANGULAR = JSON.stringify({ name: 'frontend', dependencies: { '@angular/core': '^20.0.0' } });

    it('is named, and when the project has three Pug templates or fewer the plan says the website may be that project', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'shop-server', dependencies: { express: '^4.22.1', pug: '^3.0.3' } }));
        write(folder, 'views/promotion.pug', 'doctype html\nhtml\n  head\n    title Promotion\n  body\n    h1 Promotion\n');
        write(folder, 'frontend/package.json', ANGULAR);
        write(folder, 'frontend/src/index.html', '<!doctype html>\n<html>\n<body>\n  <app-root></app-root>\n</body>\n</html>\n');
        write(folder, 'frontend/src/app/banner.pug', 'doctype html\nhtml\n  body\n    h1 Banner\n');
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        // A template inside the separate project is that project's own.
        expect(plan.changes.map((change) => change.path)).toEqual(['views/promotion.pug']);
        expect(plan.separateProjects).toEqual([{ folder: 'frontend', what: 'a separate Angular app', guide: 'angular' }]);
        expect(plan.websiteMayBe).toEqual({ folder: 'frontend', what: 'a separate Angular app', guide: 'angular', templates: 1 });
    });

    it('is named and nothing more is said when the project has more Pug templates than that, or no such folder', () => {
        const folder = copyOfTestProject('express-pug');
        write(folder, 'views/contact.pug', 'extends layout\n\nblock content\n    h1 Contact\n');
        write(folder, 'frontend/package.json', ANGULAR);
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.separateProjects).toEqual([{ folder: 'frontend', what: 'a separate Angular app', guide: 'angular' }]);
        expect(plan.websiteMayBe).toBeUndefined();
        // A folder below that only holds tooling is part of this project.
        const tooling = copyOfTestProject('express-pug');
        write(tooling, 'styles/package.json', JSON.stringify({ name: 'styles', devDependencies: { sass: '^1.71.1' } }));
        const plain = planRule('express-pug', tooling, values());
        expect(plain.kind === 'changes' ? plain.separateProjects : null).toEqual([]);
    });

    it('is named for an Astro project too, and its .astro files are not changed', () => {
        const folder = copyOfTestProject('astro');
        write(folder, 'src/admin-app/package.json', JSON.stringify({ name: 'admin-app', dependencies: { vue: '3.5.0' } }));
        write(folder, 'docs/package.json', JSON.stringify({ name: 'docs', dependencies: { astro: '5.0.0' } }));
        write(folder, 'docs/src/layouts/Docs.astro', '---\n---\n<html>\n    <body>\n        <slot />\n    </body>\n</html>\n');
        const plan = planRule('astro', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.separateProjects).toEqual([{ folder: 'docs', what: 'a separate Astro site' }, { folder: 'src/admin-app', what: 'a separate Vue app', guide: 'vue' }]);
        expect(plan.changes.every((change) => !change.path.startsWith('docs/'))).toBe(true);
    });
});

describe('a page judged by what it is, not only by its name', () => {
    it('Pug: a home page that holds the sign-in form is left alone and named with the reason', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        const home = 'html\n  head\n    title Home\n  body\n    h1 Home\n    form(action="/login", method="post")\n      input(type="text", name="username")\n      input(type="password", name="password")\n      input(type="submit", value="Log In")\n';
        write(folder, 'views/index.pug', home);
        const alone = planRule('express-pug', folder, values());
        expect(alone.kind === 'does-not-apply' ? alone.why : JSON.stringify(alone)).toBe('The only pages here are sign-in, payment or administrator pages (views/index.pug: it has a password field), which the installer leaves alone. To add the line to them, run again with --include-sensitive-pages.');
        write(folder, 'views/about.pug', 'html\n  body\n    h1 About\n');
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['views/about.pug']);
        expect(plan.sensitivePages).toEqual([{ path: 'views/index.pug', why: 'it has a password field' }]);
        const all = planRule('express-pug', folder, values(), undefined, { includeSensitivePages: true });
        expect(changesOf(all).map((change) => change.path)).toEqual(['views/about.pug', 'views/index.pug']);
    });

    it('plain HTML: demo and content pages whose names merely have such a word are ordinary pages', () => {
        const folder = emptyTemporaryFolder();
        const demo = '<!doctype html>\n<html lang="en">\n  <head>\n    <title>Demo</title>\n  </head>\n  <body>\n    <div class="card"><h2>A design pattern</h2></div>\n  </body>\n</html>\n';
        const pages = ['card--download.html', 'css-cookbook/card.html', 'index.html', 'password-generator/index.html', 'password-strength-background/index.html', 'verify-account-ui/index.html'];
        for (const page of pages) write(folder, page, demo);
        const plan = planRule('html', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(pages);
        expect(plan.sensitivePages).toBeUndefined();
    });

    it('plain HTML: a page with a payment card field is left alone whatever it is called', () => {
        const folder = copyOfTestProject('html');
        write(folder, 'order.html', '<!doctype html>\n<html>\n<body>\n<form><input autocomplete="cc-number"><input name="cvc"></form>\n</body>\n</html>\n');
        const plan = planRule('html', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.sensitivePages).toEqual([{ path: 'order.html', why: 'it has a payment card field' }]);
    });

    it('Pug: a layout whose body tag runs over several lines is the layout, and gets the line', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        const layout = 'doctype html\nhtml\n  head\n    title Site\n  body(\n    class="site"\n    data-theme="light"\n  )\n    block content\n';
        write(folder, 'views/layout.pug', layout);
        for (const name of ['home', 'pricing', 'contact', 'blog', 'about']) write(folder, `views/${name}.pug`, `extends layout\n\nblock content\n  h1 ${name}\n`);
        write(folder, 'views/500.pug', 'doctype html\nhtml\n  head\n    title Error\n  body\n    h1 Something went wrong\n');
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.leftOut).toEqual([]);
        expect(plan.changes.map((change) => change.path)).toEqual(['views/500.pug', 'views/layout.pug']);
        expect(plan.changes[1].after).toBe(`${layout}    script(async src="https://cdn.ronza.ai/w/${TEST_KEY}.js")\n`);
    });
});

describe('a shared file that holds a sign-in form', () => {
    const LAYOUT_WITH_A_LOGIN_BOX = 'doctype html\nhtml\n  head\n    title Site\n  body\n    header\n      a(href="/") Home\n      form.login-box(action="/login", method="post")\n        input(type="email", name="email")\n        input(type="password", name="password")\n        button Log in\n    block content\n';

    function websiteWithALoginBox(): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        write(folder, 'views/layout.pug', LAYOUT_WITH_A_LOGIN_BOX);
        for (const name of ['home', 'pricing', 'contact', 'blog', 'about']) write(folder, `views/${name}.pug`, `extends layout\n\nblock content\n  h1 ${name}\n`);
        return folder;
    }

    it('Pug: the layout is in the plan, and the plan says that it holds the form; its pages are ordinary pages', () => {
        const plan = planRule('express-pug', websiteWithALoginBox(), values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['views/layout.pug']);
        expect(plan.formsInSharedFiles).toEqual([{ file: 'views/layout.pug', kind: 'layout', why: 'it has a password field', form: 'a sign-in form' }]);
        expect(plan.sensitivePages).toBeUndefined();
        expect(plan.sharedWithSensitive).toBeUndefined();
        // With the rule switched off nothing is said about it.
        const all = planRule('express-pug', websiteWithALoginBox(), values(), undefined, { includeSensitivePages: true });
        expect(all.kind === 'changes' ? all.formsInSharedFiles : 'x').toBeUndefined();
    });

    it('Pug: a page of its own that is a sign-in page is still left alone beside such a layout', () => {
        const folder = websiteWithALoginBox();
        write(folder, 'views/login.pug', pugPage('Log in', ['input(type="password" name="password")']));
        write(folder, 'views/welcome.pug', pugPage('Welcome', ['input(type="password" name="password")']));
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['views/layout.pug']);
        expect(plan.formsInSharedFiles).toEqual([{ file: 'views/layout.pug', kind: 'layout', why: 'it has a password field', form: 'a sign-in form' }]);
        expect(plan.sensitivePages).toEqual([{ path: 'views/login.pug', why: 'its name says sign-in' }, { path: 'views/welcome.pug', why: 'it has a password field' }]);
    });

    it('Pug: the partial that most pages include is treated the same way, and a layout with such a name is still left alone', () => {
        const folder = emptyTemporaryFolder();
        writeLargePugProject(folder);
        write(folder, LARGE_PUG_PROJECT.mainPartial, 'form.code\n    input(autocomplete="one-time-code")\nscript(src="/js/site.js")\n');
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual([LARGE_PUG_PROJECT.mainPartial]);
        expect(plan.formsInSharedFiles).toEqual([{ file: LARGE_PUG_PROJECT.mainPartial, kind: 'partial', why: 'it has a one-time-code field', form: 'a one-time code form' }]);

        const named = websiteWithALoginBox();
        write(named, 'views/admin/layout.pug', LAYOUT_WITH_A_LOGIN_BOX);
        write(named, 'views/admin/users.pug', 'extends layout\n\nblock content\n  h1 Users\n');
        const namedPlan = planRule('express-pug', named, values());
        if (namedPlan.kind !== 'changes') throw new Error(JSON.stringify(namedPlan));
        expect(namedPlan.changes.map((change) => change.path)).toEqual(['views/layout.pug']);
        expect(namedPlan.sensitivePages).toEqual([{ path: 'views/admin/layout.pug', why: 'its name says administrator' }]);
    });

    it('Astro: a layout with a payment form is in the plan and said so; a page of its own with one is left alone', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'src/layouts/Shop.astro', '---\n---\n<html>\n    <body>\n        <form><input autocomplete="cc-number" /></form>\n        <slot />\n    </body>\n</html>\n');
        for (const name of ['index', 'about']) write(folder, `src/pages/${name}.astro`, '---\nimport Shop from \'../layouts/Shop.astro\';\n---\n<Shop><h1>Page</h1></Shop>\n');
        write(folder, 'src/pages/order.astro', '---\n---\n<html>\n    <body>\n        <form><input name="cardNumber" /></form>\n    </body>\n</html>\n');
        const plan = planRule('astro', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['src/layouts/Shop.astro']);
        expect(plan.formsInSharedFiles).toEqual([{ file: 'src/layouts/Shop.astro', kind: 'layout', why: 'it has a payment card field', form: 'a payment form' }]);
        expect(plan.sensitivePages).toEqual([{ path: 'src/pages/order.astro', why: 'it has a payment card field' }]);
    });

    it('Next.js: a root layout that holds the form itself is in the plan and said so', () => {
        const folder = copyOfTestProject('nextjs');
        write(folder, 'app/layout.tsx', testProjectFile('nextjs', 'app/layout.tsx').replace('{children}', '<form><input type="password" name="password" /></form>\n                {children}'));
        const plan = planRule('nextjs', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.formsInSharedFiles).toEqual([{ file: 'app/layout.tsx', kind: 'layout', why: 'it has a password field', form: 'a sign-in form' }]);
        const plain = planRule('nextjs', copyOfTestProject('nextjs'), values());
        expect(plain.kind === 'changes' ? plain.formsInSharedFiles : 'x').toBeUndefined();
    });

    it('never calls the pages "the only pages here" when what is left alone is a layout that mostly such pages use', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        write(folder, 'views/layout.pug', 'doctype html\nhtml\n  body\n    block content\n');
        for (const name of ['login', 'signup', 'help']) write(folder, `views/${name}.pug`, 'extends layout\n\nblock content\n  h1 Screen\n');
        const plan = planRule('express-pug', folder, values());
        expect(plan.kind === 'does-not-apply' ? plan.why : JSON.stringify(plan)).toBe('Nothing here is left to change (views/layout.pug: most of the pages that use it are sign-in, payment or administrator pages). To add the line all the same, run again with --include-sensitive-pages.');
    });
});

describe('a page that is shown inside another page', () => {
    it('is left alone and named, in a plain website and in an Astro site too', () => {
        const html = copyOfTestProject('html');
        write(html, 'widget-iframe.html', PAGE);
        write(html, 'embed/index.html', PAGE);
        write(html, 'embedded-systems.html', PAGE);
        const htmlPlan = planRule('html', html, values());
        if (htmlPlan.kind !== 'changes') throw new Error(JSON.stringify(htmlPlan));
        expect(htmlPlan.changes.map((change) => change.path)).toEqual(['about.html', 'embedded-systems.html', 'index.html', 'pages/contact.html']);
        expect(htmlPlan.notPicked).toEqual([
            { path: 'embed/index.html', why: 'it is shown inside another page' },
            { path: 'widget-iframe.html', why: 'it is shown inside another page' },
        ]);
        const astro = copyOfTestProject('astro');
        write(astro, 'src/pages/player.embed.astro', '---\n---\n<html>\n    <body>\n        <h1>Player</h1>\n    </body>\n</html>\n');
        const astroPlan = planRule('astro', astro, values());
        if (astroPlan.kind !== 'changes') throw new Error(JSON.stringify(astroPlan));
        expect(astroPlan.changes.map((change) => change.path)).not.toContain('src/pages/player.embed.astro');
        expect(astroPlan.notPicked).toEqual([{ path: 'src/pages/player.embed.astro', why: 'it is shown inside another page' }]);
    });
});

describe('a shared file that holds a sign-in form in a file it includes', () => {
    const LAYOUT = 'doctype html\nhtml\n  head\n    title Site\n  body\n    include partials/header\n    block content\n';
    const LOGIN_BOX = 'form.login-box(action="/login", method="post")\n  input(type="email", name="email")\n  input(type="password", name="password")\n  button Log in\n';

    function websiteWithAHeader(header: string): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        write(folder, 'views/layout.pug', LAYOUT);
        write(folder, 'views/partials/header.pug', header);
        for (const name of ['home', 'pricing', 'contact', 'blog', 'about']) write(folder, `views/${name}.pug`, `extends layout\n\nblock content\n  h1 ${name}\n`);
        return folder;
    }

    it('Pug: a layout whose header partial has the login box holds the form, and the plan names the partial', () => {
        const folder = websiteWithAHeader(`header\n  a(href="/") Home\n${LOGIN_BOX.replace(/^/gm, '  ').trimEnd()}\n`);
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['views/layout.pug']);
        expect(plan.formsInSharedFiles).toEqual([{ file: 'views/layout.pug', kind: 'layout', why: 'it has a password field', form: 'a sign-in form', heldIn: 'views/partials/header.pug' }]);
        expect(plan.sensitivePages).toBeUndefined();
        const all = planRule('express-pug', folder, values(), undefined, { includeSensitivePages: true });
        expect(all.kind === 'changes' ? all.formsInSharedFiles : 'x').toBeUndefined();
    });

    it('Pug: the form is followed through includes of includes, and files that include each other do not hang it', () => {
        const folder = websiteWithAHeader('header\n  a(href="/") Home\n  include ../widgets/account\n');
        write(folder, 'views/widgets/account.pug', 'include ../partials/header\ninclude mixins\ninclude login-box\n');
        write(folder, 'views/widgets/mixins.pug', 'mixin button(label)\n  button= label\n');
        write(folder, 'views/widgets/login-box.pug', LOGIN_BOX);
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.formsInSharedFiles).toEqual([{ file: 'views/layout.pug', kind: 'layout', why: 'it has a password field', form: 'a sign-in form', heldIn: 'views/widgets/login-box.pug' }]);

        // A header with no form anywhere below it: nothing is said.
        const plain = websiteWithAHeader('header\n  a(href="/") Home\n  include ../widgets/menu\n');
        write(plain, 'views/widgets/menu.pug', 'include ../partials/header\nnav\n  a(href="/pricing") Pricing\n');
        const plainPlan = planRule('express-pug', plain, values());
        expect(plainPlan.kind === 'changes' ? plainPlan.formsInSharedFiles : 'x').toBeUndefined();
    });

    it('Pug: the partial that most pages include is followed the same way', () => {
        const folder = emptyTemporaryFolder();
        writeLargePugProject(folder);
        write(folder, LARGE_PUG_PROJECT.mainPartial, 'include code_box\nscript(src="/js/site.js")\n');
        write(folder, 'views/common/v3/code_box.pug', 'form.code\n    input(autocomplete="one-time-code")\n');
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual([LARGE_PUG_PROJECT.mainPartial]);
        expect(plan.formsInSharedFiles).toEqual([{ file: LARGE_PUG_PROJECT.mainPartial, kind: 'partial', why: 'it has a one-time-code field', form: 'a one-time code form', heldIn: 'views/common/v3/code_box.pug' }]);
    });

    it('Astro: a layout holds the form of a component it imports, up to four files away, and no further', () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'src/layouts/Site.astro', '---\nimport Header from \'../components/Header.astro\';\n---\n<html>\n    <body>\n        <Header />\n        <slot />\n    </body>\n</html>\n');
        write(folder, 'src/components/Header.astro', '---\nimport LoginBox from \'./LoginBox.tsx\';\n---\n<header><LoginBox client:load /></header>\n');
        write(folder, 'src/components/LoginBox.tsx', 'export default function LoginBox() {\n    return <form><input type="password" name="password" /></form>;\n}\n');
        for (const name of ['index', 'about']) write(folder, `src/pages/${name}.astro`, '---\nimport Site from \'../layouts/Site.astro\';\n---\n<Site><h1>Page</h1></Site>\n');
        const plan = planRule('astro', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['src/layouts/Site.astro']);
        expect(plan.formsInSharedFiles).toEqual([{ file: 'src/layouts/Site.astro', kind: 'layout', why: 'it has a password field', form: 'a sign-in form', heldIn: 'src/components/LoginBox.tsx' }]);

        // Four files away is looked at; five is not.
        write(folder, 'src/components/LoginBox.tsx', 'import { Fields } from \'./Fields\';\n\nexport default function LoginBox() {\n    return <form><Fields /></form>;\n}\n');
        write(folder, 'src/components/Fields.tsx', 'import { Secret } from \'./Secret\';\n\nexport function Fields() {\n    return <Secret />;\n}\n');
        write(folder, 'src/components/Secret.tsx', 'export function Secret() {\n    return <input type="password" name="password" />;\n}\n');
        const near = planRule('astro', folder, values());
        expect(near.kind === 'changes' ? near.formsInSharedFiles : 'x').toEqual([{ file: 'src/layouts/Site.astro', kind: 'layout', why: 'it has a password field', form: 'a sign-in form', heldIn: 'src/components/Secret.tsx' }]);
        write(folder, 'src/components/Secret.tsx', 'import { Field } from \'./Field\';\n\nexport function Secret() {\n    return <Field />;\n}\n');
        write(folder, 'src/components/Field.tsx', 'export function Field() {\n    return <input type="password" name="password" />;\n}\n');
        const far = planRule('astro', folder, values());
        expect(far.kind === 'changes' ? far.formsInSharedFiles : 'x').toBeUndefined();
    });

    it('Next.js: a root layout holds the form of a component it imports, by a relative path or from the project\'s root', () => {
        const folder = copyOfTestProject('nextjs');
        const layout = testProjectFile('nextjs', 'app/layout.tsx');
        write(folder, 'app/layout.tsx', `import { Header } from '@/components/header';\n${layout.replace('{children}', '<Header />\n                {children}')}`);
        write(folder, 'components/header.tsx', 'import { LoginDialog } from \'./login-dialog\';\n\nexport function Header() {\n    return <header><LoginDialog /></header>;\n}\n');
        write(folder, 'components/login-dialog.tsx', '\'use client\';\n\nexport function LoginDialog() {\n    return <dialog><input type="password" name="password" /></dialog>;\n}\n');
        const plan = planRule('nextjs', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.formsInSharedFiles).toEqual([{ file: 'app/layout.tsx', kind: 'layout', why: 'it has a password field', form: 'a sign-in form', heldIn: 'components/login-dialog.tsx' }]);
        // A package of the same shape of name is not a file of the project, and a component with no form says nothing.
        write(folder, 'components/login-dialog.tsx', 'import { Dialog } from \'@acme/dialog\';\n\nexport function LoginDialog() {\n    return <Dialog />;\n}\n');
        const plain = planRule('nextjs', folder, values());
        expect(plain.kind === 'changes' ? plain.formsInSharedFiles : 'x').toBeUndefined();
    });
});

describe('a Next.js app with more than one root layout', () => {
    const SITE_LAYOUT = 'export default function RootLayout({ children }: { children: React.ReactNode }) {\n    return (\n        <html lang="en">\n            <body>{children}</body>\n        </html>\n    );\n}\n';
    const PACKAGE_LAYOUT = 'import { AdminRoot } from \'some-admin-package/layouts\';\n\nexport default function AdminLayout({ children }: { children: React.ReactNode }) {\n    return <AdminRoot>{children}</AdminRoot>;\n}\n';
    const SCREEN = 'export default function Page() {\n    return <h1>Page</h1>;\n}\n';

    function appWithTwoParts(): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { next: '16.0.7', react: '19.2.0', 'react-dom': '19.2.0' } }));
        write(folder, 'app/(site)/layout.tsx', SITE_LAYOUT);
        write(folder, 'app/(site)/page.tsx', SCREEN);
        write(folder, 'app/(site)/pricing/page.tsx', SCREEN);
        write(folder, 'app/(admin)/layout.tsx', PACKAGE_LAYOUT);
        write(folder, 'app/(admin)/admin/page.tsx', SCREEN);
        return folder;
    }

    it('names no administrator screen that is under the other root layout, and says which part gets the agent', () => {
        const plan = planRule('nextjs', appWithTwoParts(), values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['app/(site)/layout.tsx', 'app/(site)/ronza-chat.tsx']);
        expect(plan.sensitiveScreens).toBeUndefined();
        expect(plan.partsOfTheApp).toEqual({
            withTheAgent: [{ folder: 'app/(site)', pages: 2 }],
            withoutIt: [{ folder: 'app/(admin)', pages: 1, rootLayout: 'app/(admin)/layout.tsx' }],
        });
    });

    it('still names the sign-in screens that are under the root layout it changes', () => {
        const folder = appWithTwoParts();
        write(folder, 'app/(site)/login/page.tsx', SCREEN);
        write(folder, 'app/(admin)/admin/users/page.tsx', SCREEN);
        const plan = planRule('nextjs', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.sensitiveScreens).toEqual(['app/(site)/login/page.tsx']);
        expect(plan.partsOfTheApp?.withoutIt).toEqual([{ folder: 'app/(admin)', pages: 2, rootLayout: 'app/(admin)/layout.tsx' }]);
    });

    it('says the same of a root layout that was not chosen, and nothing when every part gets the agent', () => {
        const folder = appWithTwoParts();
        write(folder, 'app/(admin)/layout.tsx', SITE_LAYOUT.replace('RootLayout', 'AdminLayout'));
        const one = planRule('nextjs', folder, values(), ['app/(site)/layout.tsx']);
        if (one.kind !== 'changes') throw new Error(JSON.stringify(one));
        expect(one.sensitiveScreens).toBeUndefined();
        expect(one.partsOfTheApp).toEqual({
            withTheAgent: [{ folder: 'app/(site)', pages: 2 }],
            withoutIt: [{ folder: 'app/(admin)', pages: 1, rootLayout: 'app/(admin)/layout.tsx' }],
        });
        const both = planRule('nextjs', folder, values(), ['app/(admin)/layout.tsx', 'app/(site)/layout.tsx']);
        if (both.kind !== 'changes') throw new Error(JSON.stringify(both));
        expect(both.partsOfTheApp).toBeUndefined();
        expect(both.sensitiveScreens).toEqual(['app/(admin)/admin/page.tsx']);
        const whole = planRule('nextjs', copyOfTestProject('nextjs'), values());
        expect(whole.kind === 'changes' ? whole.partsOfTheApp : 'x').toBeUndefined();
    });
});

describe('the components a Next.js root layout renders, followed by their names', () => {
    const LOGIN_BOX = 'export function LoginBox() {\n    return (\n        <form action="/login" method="post">\n            <input type="email" name="email" />\n            <input type="password" name="password" />\n        </form>\n    );\n}\n';
    const HEADER_WITH_A_FORM = 'export function SiteHeader() {\n    return (\n        <header>\n            <form action="/login" method="post">\n                <input type="password" name="password" />\n            </form>\n        </header>\n    );\n}\n';
    const FORM_IN_THE_HEADER = [{ file: 'app/layout.tsx', kind: 'layout', why: 'it has a password field', form: 'a sign-in form', heldIn: 'components/site-header.tsx' }];

    function appWhoseLayoutImports(importLine: string, element: string = '<SiteHeader />'): string {
        const folder = copyOfTestProject('nextjs');
        write(folder, 'app/layout.tsx', `${importLine}\n${testProjectFile('nextjs', 'app/layout.tsx').replace('{children}', `${element}\n                {children}`)}`);
        return folder;
    }

    function formsOf(folder: string): unknown {
        const plan = planRule('nextjs', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        return plan.formsInSharedFiles;
    }

    it('through a folder\'s index file that passes the name on, by name or all at once', () => {
        for (const index of ['export { SiteHeader } from \'./site-header\';\n', 'export * from \'./footer\';\nexport * from \'./site-header\';\n', 'import { SiteHeader } from \'./site-header\';\n\nexport { SiteHeader };\n', 'export { SiteHeader as Header } from \'./site-header\';\n']) {
            const renamed = index.includes(' as Header');
            const folder = appWhoseLayoutImports(`import { ${renamed ? 'Header' : 'SiteHeader'} } from '@/components';`, renamed ? '<Header />' : '<SiteHeader />');
            write(folder, 'components/index.ts', index);
            write(folder, 'components/footer.tsx', 'export function Footer() {\n    return <footer />;\n}\n');
            write(folder, 'components/site-header.tsx', HEADER_WITH_A_FORM);
            expect(formsOf(folder), index).toEqual(FORM_IN_THE_HEADER);
        }
        // A default export passed on under a name.
        const folder = appWhoseLayoutImports('import { SiteHeader } from \'../components\';');
        write(folder, 'components/index.ts', 'export { default as SiteHeader } from \'./site-header\';\n');
        write(folder, 'components/site-header.tsx', HEADER_WITH_A_FORM.replace('export function', 'export default function'));
        expect(formsOf(folder)).toEqual(FORM_IN_THE_HEADER);
    });

    it('from the base folder and the paths that tsconfig.json or jsconfig.json give', () => {
        const fromBase = appWhoseLayoutImports('import { SiteHeader } from \'components/site-header\';');
        write(fromBase, 'tsconfig.json', '{\n  // Imports are read from the project\'s folder.\n  "compilerOptions": { "baseUrl": ".", "strict": true, },\n}\n');
        write(fromBase, 'components/site-header.tsx', HEADER_WITH_A_FORM);
        expect(formsOf(fromBase)).toEqual(FORM_IN_THE_HEADER);

        const byPath = appWhoseLayoutImports('import { SiteHeader } from \'#ui/site-header\';');
        write(byPath, 'tsconfig.json', JSON.stringify({ compilerOptions: { paths: { '#ui/*': ['./source/ui/*'], '#ui': ['./source/ui/index.ts'] } } }));
        write(byPath, 'source/ui/site-header.tsx', HEADER_WITH_A_FORM);
        expect(formsOf(byPath)).toEqual([{ ...FORM_IN_THE_HEADER[0], heldIn: 'source/ui/site-header.tsx' }]);

        const javascript = copyOfTestProject('nextjs');
        rmSync(path.join(javascript, 'tsconfig.json'));
        write(javascript, 'jsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: 'lib' } }));
        write(javascript, 'app/layout.tsx', `import { SiteHeader } from 'ui/site-header';\n${testProjectFile('nextjs', 'app/layout.tsx').replace('{children}', '<SiteHeader />\n                {children}')}`);
        write(javascript, 'lib/ui/site-header.jsx', HEADER_WITH_A_FORM);
        expect(formsOf(javascript)).toEqual([{ ...FORM_IN_THE_HEADER[0], heldIn: 'lib/ui/site-header.jsx' }]);
        // A package is not a file of the project, with a base folder or without.
        const plain = appWhoseLayoutImports('import { SiteHeader } from \'site-header\';');
        write(plain, 'tsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: '.' } }));
        expect(formsOf(plain)).toBeUndefined();
    });

    it('four imports deep, and no further; files that import each other do not hang it', () => {
        const chain = (length: number) => {
            const folder = appWhoseLayoutImports('import { Part1 } from \'@/components/part-1\';', '<Part1 />');
            for (let index = 1; index < length; index += 1) {
                // Every part but the first imports the first one back.
                const back = index === 1 ? '' : 'import { Part1 } from \'./part-1\';\n';
                write(folder, `components/part-${index}.tsx`, `import { Part${index + 1} } from './part-${index + 1}';\n${back}\nexport function Part${index}() {\n    return <div><Part${index + 1} />${index === 1 ? '' : '<Part1 />'}</div>;\n}\n`);
            }
            write(folder, `components/part-${length}.tsx`, LOGIN_BOX.replace('LoginBox', `Part${length}`));
            return folder;
        };
        expect(formsOf(chain(3))).toEqual([{ ...FORM_IN_THE_HEADER[0], heldIn: 'components/part-3.tsx' }]);
        expect(formsOf(chain(4))).toEqual([{ ...FORM_IN_THE_HEADER[0], heldIn: 'components/part-4.tsx' }]);
        expect(formsOf(chain(5))).toBeUndefined();
    });

    it('reads at most 200 files for it, nearest first', () => {
        const wide = (formIn: number) => {
            const names = [...Array(230).keys()].map((index) => `Part${index}`);
            const folder = appWhoseLayoutImports(names.map((name) => `import { ${name} } from '@/components/${name}';`).join('\n'), names.map((name) => `<${name} />`).join(''));
            for (const [index, name] of names.entries()) write(folder, `components/${name}.tsx`, index === formIn ? LOGIN_BOX.replace('LoginBox', name) : `export function ${name}() {\n    return <div />;\n}\n`);
            return folder;
        };
        expect(formsOf(wide(150))).toEqual([{ ...FORM_IN_THE_HEADER[0], heldIn: 'components/Part150.tsx' }]);
        expect(formsOf(wide(225))).toBeUndefined();
    });

    it('only what the imported name renders counts: another export of the same file does not', () => {
        const AUTH = [
            '\'use client\';',
            '',
            'import { createContext, useState } from \'react\';',
            '',
            'export const AuthContext = createContext<{ user: string | null }>({ user: null });',
            '',
            'export function AuthProvider({ children }: { children: React.ReactNode }) {',
            '    const [user] = useState<string | null>(null);',
            '    return <AuthContext.Provider value={{ user }}>{children}</AuthContext.Provider>;',
            '}',
            '',
            'export function LoginForm() {',
            '    return <form><input type="password" name="password" /></form>;',
            '}',
            '',
        ].join('\n');
        const folder = appWhoseLayoutImports('import { AuthProvider } from \'@/components/auth\';', '<AuthProvider />');
        write(folder, 'components/auth.tsx', AUTH);
        write(folder, 'app/login/page.tsx', 'import { LoginForm } from \'@/components/auth\';\n\nexport default function Login() {\n    return <LoginForm />;\n}\n');
        expect(formsOf(folder)).toBeUndefined();
        // The same file, when what the layout renders shows the form: a component of the same file, or the name itself.
        write(folder, 'components/auth.tsx', AUTH.replace('{children}</AuthContext.Provider>', '<LoginForm />{children}</AuthContext.Provider>'));
        expect(formsOf(folder)).toEqual([{ ...FORM_IN_THE_HEADER[0], heldIn: 'components/auth.tsx' }]);
        const direct = appWhoseLayoutImports('import { LoginForm } from \'@/components/auth\';', '<LoginForm />');
        write(direct, 'components/auth.tsx', AUTH);
        expect(formsOf(direct)).toEqual([{ ...FORM_IN_THE_HEADER[0], heldIn: 'components/auth.tsx' }]);
        // A name the layout imports and never uses shows nothing.
        const unused = appWhoseLayoutImports('import { LoginForm, AuthProvider } from \'@/components/auth\';', '<AuthProvider />');
        write(unused, 'components/auth.tsx', AUTH);
        expect(formsOf(unused)).toBeUndefined();
    });

    it('a file that cannot be read as code is taken whole, which is the cautious reading', () => {
        const folder = appWhoseLayoutImports('import { AuthProvider } from \'@/components/auth\';', '<AuthProvider />');
        write(folder, 'components/auth.tsx', 'export function AuthProvider({ children }) {\n    return <>{children}</>;\n}\n\nexport function LoginForm() {\n    return <form><input type="password" name="password" /></form>;\n}\n\nexport function Broken( {\n');
        expect(formsOf(folder)).toEqual([{ ...FORM_IN_THE_HEADER[0], heldIn: 'components/auth.tsx' }]);
    });
});

describe('a form in a Pug mixin', () => {
    const FORMS = 'mixin loginForm()\n  form(action="/login", method="post")\n    input(type="email", name="email")\n    input(type="password", name="password")\n    button Log in\n\nmixin searchForm()\n  form(action="/search")\n    input(type="search", name="q")\n';

    function websiteWithMixins(layout: string): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        write(folder, 'views/layout.pug', layout);
        write(folder, 'views/mixins/_forms.pug', FORMS);
        for (const name of ['home', 'pricing', 'contact', 'blog', 'about']) write(folder, `views/${name}.pug`, `extends layout\n\nblock content\n  h1 ${name}\n`);
        write(folder, 'views/login.pug', 'extends layout\n\nblock content\n  h1 Log in\n  +loginForm()\n');
        return folder;
    }

    function formsOf(folder: string): unknown {
        const plan = planRule('express-pug', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        expect(plan.changes.map((change) => change.path)).toEqual(['views/layout.pug']);
        return plan.formsInSharedFiles;
    }

    it('is on no page until the mixin is called: a layout that only includes the mixins holds no form', () => {
        expect(formsOf(websiteWithMixins('include mixins/_forms\ndoctype html\nhtml\n  head\n    title Site\n  body\n    block content\n'))).toBeUndefined();
        // Another mixin of the same file is called: still no sign-in form.
        expect(formsOf(websiteWithMixins('include mixins/_forms\ndoctype html\nhtml\n  head\n    title Site\n  body\n    +searchForm()\n    block content\n'))).toBeUndefined();
    });

    it('is on every page when the layout calls the mixin, itself or in a file it includes, or through another mixin', () => {
        const held = [{ file: 'views/layout.pug', kind: 'layout', why: 'it has a password field', form: 'a sign-in form', heldIn: 'views/mixins/_forms.pug' }];
        expect(formsOf(websiteWithMixins('include mixins/_forms\ndoctype html\nhtml\n  head\n    title Site\n  body\n    header\n      +loginForm()\n    block content\n'))).toEqual(held);
        const throughAHeader = websiteWithMixins('include mixins/_forms\ndoctype html\nhtml\n  head\n    title Site\n  body\n    include partials/header\n    block content\n');
        write(throughAHeader, 'views/partials/header.pug', 'mixin userBox(user)\n  if user\n    p= user.name\n  else\n    +loginForm\n\nheader\n  a(href="/") Home\n  +userBox(user)\n');
        expect(formsOf(throughAHeader)).toEqual(held);
        // A mixin that calls it, and is itself never called, shows nothing.
        write(throughAHeader, 'views/partials/header.pug', 'mixin userBox(user)\n  +loginForm\n\nheader\n  a(href="/") Home\n');
        expect(formsOf(throughAHeader)).toBeUndefined();
        // A field in the layout's own mixin, called in the layout.
        const own = websiteWithMixins('mixin box()\n  input(type="password", name="password")\n\ndoctype html\nhtml\n  head\n    title Site\n  body\n    +box()\n    block content\n');
        expect(formsOf(own)).toEqual([{ file: 'views/layout.pug', kind: 'layout', why: 'it has a password field', form: 'a sign-in form' }]);
    });
});

describe('a component that a layout loads when it runs', () => {
    const LOGIN_DIALOG = 'export default function LoginDialog() {\n    return <dialog><input type="password" name="password" /></dialog>;\n}\n';

    function appWithADialog(loaded: string): unknown {
        const folder = copyOfTestProject('nextjs');
        write(folder, 'app/layout.tsx', `import dynamic from 'next/dynamic';\n\nconst LoginDialog = dynamic(() => ${loaded});\nconst place = './login';\n\n${testProjectFile('nextjs', 'app/layout.tsx').replace('{children}', '<LoginDialog />\n                {children}')}`);
        write(folder, 'components/login-dialog.tsx', LOGIN_DIALOG);
        const plan = planRule('nextjs', folder, values());
        if (plan.kind !== 'changes') throw new Error(JSON.stringify(plan));
        return plan.formsInSharedFiles;
    }

    it('is followed when its path is written out, and not when the path is built as the program runs', () => {
        expect(appWithADialog('import(\'../components/login-dialog\')')).toEqual([{ file: 'app/layout.tsx', kind: 'layout', why: 'it has a password field', form: 'a sign-in form', heldIn: 'components/login-dialog.tsx' }]);
        expect(appWithADialog('import(`../components/${place}-dialog`)')).toBeUndefined();
    });
});
