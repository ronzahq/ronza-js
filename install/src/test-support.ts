import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Helpers for the tests: the fixture files, and throwaway copies of the test projects. */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const TEST_KEY = 'pk_test123';
export const TEST_LINE = `<script async src="https://cdn.ronza.ai/w/${TEST_KEY}.js"></script>`;
export const TEST_CENTER_LINE = `<script async src="https://cdn.ronza.ai/w/${TEST_KEY}/center.js"></script>`;

export function fixture(relativePath: string): string {
    return readFileSync(path.join(packageRoot, 'fixtures', relativePath), 'utf8');
}

export function testProjectFile(project: string, relativePath: string): string {
    return readFileSync(path.join(packageRoot, 'test-projects', project, relativePath), 'utf8');
}

export function exampleFile(relativePath: string): string {
    return readFileSync(path.join(packageRoot, '..', 'examples', relativePath), 'utf8');
}

const temporaryFolders: string[] = [];

export function emptyTemporaryFolder(): string {
    const folder = mkdtempSync(path.join(tmpdir(), 'ronza-install-test-'));
    temporaryFolders.push(folder);
    return folder;
}

/** A copy of one test project in a new temporary folder, so a test can change it. */
export function copyOfTestProject(project: string): string {
    const folder = emptyTemporaryFolder();
    cpSync(path.join(packageRoot, 'test-projects', project), folder, { recursive: true });
    return folder;
}

/** A copy of one folder of fixtures (a whole made-up project) in a new temporary folder. */
export function copyOfFixtureFolder(name: string): string {
    const folder = emptyTemporaryFolder();
    cpSync(path.join(packageRoot, 'fixtures', name), folder, { recursive: true });
    return folder;
}

export function removeTemporaryFolders(): void {
    for (const folder of temporaryFolders.splice(0)) {
        // Only folders this file made, under the system's temporary folder.
        if (folder.startsWith(tmpdir()) && path.basename(folder).startsWith('ronza-install-test-')) rmSync(folder, { recursive: true, force: true });
    }
}

/** Every file under a folder with its content, by its path from the folder: what a test compares before and after. */
export function snapshotOfFolder(folder: string): Record<string, string> {
    const files: Record<string, string> = {};
    function walk(current: string): void {
        for (const name of readdirSync(current).sort()) {
            const full = path.join(current, name);
            if (statSync(full).isDirectory()) walk(full);
            else files[path.relative(folder, full).split(path.sep).join('/')] = readFileSync(full, 'utf8');
        }
    }
    walk(folder);
    return files;
}

/** The file `npx @ronza.ai/install` starts: the small launcher, which loads the program. */
export function builtCliFile(): string {
    return path.join(packageRoot, 'dist', 'ronza-install.cjs');
}

/** The program itself: one bundled file. */
export function builtBundleFile(): string {
    return path.join(packageRoot, 'dist', 'cli.js');
}

function writeIn(folder: string, relativePath: string, content: string): void {
    mkdirSync(path.dirname(path.join(folder, relativePath)), { recursive: true });
    writeFileSync(path.join(folder, relativePath), content);
}

/** One Pug page with its own html and body, that ends its body with the given lines (includes, scripts, comments). */
export function pugPage(title: string, endOfBody: readonly string[]): string {
    return ['doctype html', 'html(lang="en")', '    head', `        title ${title}`, '    body', `        h1 ${title}`, '        p Acme Coffee.', ...endOfBody.map((line) => `        ${line}`), ''].join('\n');
}

export const LARGE_PUG_PROJECT = {
    mainPartial: 'views/common/v3/frontend_scripts.pug',
    landingPartial: 'views/common/v3/landing_scripts.pug',
    appPartial: 'views/common/v3/backend_scripts.pug',
    adminPartial: 'views/common/v3/backend_common_scripts.pug',
    /** Pages that include the main partial: a layout and a sign-up page among them. */
    withTheMainPartial: 30,
    /** Templates with a body, emails and frame pages apart. */
    pages: 43,
} as const;

/**
 * An old, large Express and Pug website, made up: every page has its own html and body, and no layout is shared.
 * What the pages share is a partial of scripts that most of them include at the end of their body, at different
 * depths, sometimes followed by a script or a comment of their own. The signed-in app's pages and the
 * administrator's pages include two other partials, a few pages include none, and there is an email and a page that
 * is shown inside a frame.
 */
export function writeLargePugProject(folder: string): void {
    writeIn(folder, 'package.json', JSON.stringify({ name: 'acme-coffee-website', private: true, dependencies: { express: '^4.19.0', pug: '^3.0.0' } }, null, 4));
    writeIn(folder, 'yarn.lock', '# yarn lockfile v1\n');
    writeIn(folder, 'app.js', 'const express = require(\'express\');\nconst app = express();\napp.set(\'view engine\', \'pug\');\nmodule.exports = app;\n');
    writeIn(folder, LARGE_PUG_PROJECT.mainPartial, 'script(src="/js/vendor.js")\nscript(src="/js/site.js")\n');
    writeIn(folder, LARGE_PUG_PROJECT.appPartial, 'script(src="/js/vendor.js")\nscript(src="/js/app.js")\n');
    writeIn(folder, LARGE_PUG_PROJECT.adminPartial, 'script(src="/js/admin.js")\n');
    writeIn(folder, 'views/common/v3/frontend_login_scripts.pug', 'script(src="/js/login.js")\n');
    writeIn(folder, 'views/common/v3/header.pug', 'header\n    a(href="/") Acme Coffee\n');

    // 28 public pages at three depths, each ending with the shared partial.
    for (let index = 1; index <= 4; index += 1) writeIn(folder, `views/home-${index}.pug`, pugPage(`Home ${index}`, ['include common/v3/frontend_scripts']));
    for (let index = 1; index <= 16; index += 1) {
        const ending = index % 4 === 0 ? ['include ../common/v3/frontend_scripts', `script(src="/js/page-${index}.js")`] : index % 5 === 0 ? ['include ../common/v3/frontend_scripts.pug', '//- nothing else on this page'] : ['include ../common/v3/frontend_scripts'];
        writeIn(folder, `views/frontend/page-${String(index).padStart(2, '0')}.pug`, pugPage(`Page ${index}`, ending));
    }
    for (let index = 1; index <= 8; index += 1) writeIn(folder, `views/frontend/tools/tool-${index}.pug`, pugPage(`Tool ${index}`, ['include ../../common/v3/header', 'include ../../common/v3/frontend_scripts']));
    // One small layout, which includes the shared partial too, and the two pages that extend it.
    writeIn(folder, 'views/frontend/docs/layout.pug', ['doctype html', 'html(lang="en")', '    head', '        title Docs', '    body', '        block content', '        include ../../common/v3/frontend_scripts', ''].join('\n'));
    for (const name of ['start', 'pricing']) writeIn(folder, `views/frontend/docs/${name}.pug`, `extends layout\n\nblock content\n    h1 ${name}\n`);
    // A sign-up page that includes the public scripts like any public page.
    writeIn(folder, 'views/frontend/signup.pug', pugPage('Sign up', ['include ../common/v3/frontend_scripts']));
    // Three campaign pages with a partial of their own.
    writeIn(folder, LARGE_PUG_PROJECT.landingPartial, 'script(src="/js/landing.js")\n');
    for (let index = 1; index <= 3; index += 1) writeIn(folder, `views/campaign/offer-${index}.pug`, pugPage(`Offer ${index}`, ['include ../common/v3/landing_scripts']));
    // The signed-in app's pages and the administrator's pages, with partials of their own.
    for (let index = 1; index <= 5; index += 1) writeIn(folder, `views/app/screen-${index}.pug`, pugPage(`Screen ${index}`, ['include ../common/v3/backend_scripts']));
    for (let index = 1; index <= 2; index += 1) writeIn(folder, `views/admin/admin-${index}.pug`, pugPage(`Admin ${index}`, ['include ../common/v3/backend_common_scripts']));
    // Pages that share nothing: a 404 page, a login page with a partial only it includes, a page with a password field.
    writeIn(folder, 'views/404.pug', pugPage('Not found', []));
    writeIn(folder, 'views/frontend/login.pug', pugPage('Log in', ['include ../common/v3/frontend_login_scripts']));
    writeIn(folder, 'views/frontend/reset.pug', pugPage('Reset your password', ['input(type="password" name="password")', 'script(src="/js/reset.js")']));
    // An email, and a page that is shown inside a frame on other websites.
    writeIn(folder, 'views/emails/welcome.pug', pugPage('Welcome', []));
    writeIn(folder, 'views/frontend/widget_iframe.pug', pugPage('Widget', ['script(src="/js/widget.js")']));
}
