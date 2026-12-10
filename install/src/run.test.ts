import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseArguments } from './arguments.ts';
import type { FileWriter } from './apply.ts';
import type { GitState } from './git.ts';
import { requestOverHttp } from './http.ts';
import { runInstaller } from './run.ts';
import {
    agentAnswer, SEEN_ON_LOCALHOST, STAND_IN_DEVICE_CODE, STAND_IN_PROMPT, STAND_IN_TOKEN, STAND_IN_USER_CODE, STAND_IN_VERIFICATION_ADDRESS, startStandIn,
    type StandIn,
} from './stand-in.test-support.ts';
import {
    copyOfFixtureFolder, copyOfTestProject, emptyTemporaryFolder, fixture, LARGE_PUG_PROJECT, pugPage, removeTemporaryFolders, snapshotOfFolder, testProjectFile, TEST_CENTER_LINE, TEST_KEY,
    TEST_LINE, writeLargePugProject,
} from './test-support.ts';

/**
 * The whole run, against the stand-in server. The terminal, the clock, the browser, git and the package manager are
 * the test's own, so a run takes no real time and touches nothing outside its temporary folder.
 */

let standIn: StandIn;

beforeEach(async () => {
    standIn = await startStandIn();
});
afterEach(async () => {
    await standIn.close();
});
afterAll(removeTemporaryFolders);

interface RunSetup {
    /** A terminal is attached (the default) or not. */
    interactive?: boolean;
    /** What the person types, one entry a question. */
    answers?: string[];
    git?: GitState;
    /** What `git diff` says of a file, by its path from the project's folder. A file not named here has no diff to read. */
    gitDiffs?: Record<string, string>;
    env?: Record<string, string>;
    writeFile?: FileWriter;
    /** What the package manager does when it is run: true for success. */
    packageManager?: (command: string, args: readonly string[], folder: string) => boolean;
    /**
     * A package manager that takes its time: it is handed a promise that resolves when the installer stops it, and
     * the function a signal handler calls (`interrupt`).
     */
    slowPackageManager?: (running: { folder: string; stopped: Promise<void>; interrupt: () => Promise<void> }) => Promise<boolean>;
    /** Called for each file write, with the function a signal handler calls. Returns nothing: the file is then written. */
    onWrite?: (file: string, interrupt: () => Promise<void>) => void;
    /** No RONZA_API_URL: the installer talks to the real API's address, which this test sends to the stand-in. */
    defaultApi?: boolean;
    /** What `yarn --version` prints, or null when yarn does not answer. */
    yarnVersion?: string | null;
}

interface RunOutcome {
    exitCode: number;
    output: string;
    questions: string[];
    opened: string[];
    commands: string[];
    sleeps: number[];
}

async function run(folder: string, args: string[], setup: RunSetup = {}): Promise<RunOutcome> {
    const parsed = parseArguments(['--dir', folder, ...args]);
    if (parsed.kind !== 'run') throw new Error(`arguments: ${JSON.stringify(parsed)}`);
    const printed: string[] = [];
    const questions: string[] = [];
    const answers = [...(setup.answers ?? [])];
    const opened: string[] = [];
    const commands: string[] = [];
    const sleeps: number[] = [];
    let time = 0;
    let interrupt: (() => Promise<void>) | null = null;
    async function interruptNow(): Promise<void> {
        if (interrupt === null) throw new Error('a signal arrived, and the run had registered nothing to do about it');
        await interrupt();
    }
    const exitCode = await runInstaller({
        options: parsed.options,
        currentFolder: emptyTemporaryFolder(),
        env: setup.defaultApi ? { RONZA_SITE_URL: standIn.url, ...setup.env } : { RONZA_API_URL: standIn.url, RONZA_SITE_URL: standIn.url, ...setup.env },
        terminal: {
            interactive: setup.interactive ?? true,
            print(text) {
                printed.push(text);
            },
            async ask(question) {
                questions.push(question);
                printed.push(question);
                const next = answers.shift();
                if (next === undefined) throw new Error(`a question nobody answers: ${question}`);
                return next;
            },
        },
        // With no RONZA_API_URL the installer names the real API. No test may reach it: the call goes to the stand-in.
        http: setup.defaultApi ? (call) => requestOverHttp({ ...call, url: call.url.replace('https://api.ronza.ai', standIn.url) }) : requestOverHttp,
        clock: {
            now: () => time,
            async sleep(milliseconds) {
                sleeps.push(milliseconds);
                time += milliseconds;
            },
        },
        readGitState: () => setup.git ?? { kind: 'clean', root: folder },
        readGitDiff: (_folder, file) => setup.gitDiffs?.[file] ?? null,
        async openBrowser(address) {
            opened.push(address);
            return true;
        },
        async runPackageManager(command, commandArguments, commandFolder, onStarted, commandEnvironment) {
            // Written as the installer shows it: the settings it runs the command with, then the command.
            commands.push([...Object.entries(commandEnvironment).map(([name, value]) => `${name}=${value}`), command, ...commandArguments].join(' '));
            if (setup.slowPackageManager) {
                const stopped = new Promise<void>((resolve) => onStarted(resolve));
                return setup.slowPackageManager({ folder: commandFolder, stopped, interrupt: interruptNow });
            }
            return setup.packageManager ? setup.packageManager(command, commandArguments, commandFolder) : true;
        },
        askYarnVersion: () => setup.yarnVersion ?? null,
        writeFile: setup.onWrite
            ? (file, content) => {
                setup.onWrite?.(file, interruptNow);
                writeFileSync(file, content);
            }
            : setup.writeFile,
        onInterruptible(registered) {
            interrupt = registered;
        },
    });
    return { exitCode, output: printed.join('\n'), questions, opened, commands, sleeps };
}

function write(folder: string, relativePath: string, content: string): void {
    mkdirSync(path.dirname(path.join(folder, relativePath)), { recursive: true });
    writeFileSync(path.join(folder, relativePath), content);
}

/** The run a coding assistant or a script makes: no terminal, every answer given in advance. */
const UNATTENDED = ['--yes', '--no-wait', '--no-package-install'];

const EXPECTED_AFTER: Record<string, Record<string, string>> = {
    html: {
        'index.html': testProjectFile('html', 'index.html').replace('        </main>\n    </body>', `        </main>\n        ${TEST_LINE}\n    </body>`),
        'about.html': testProjectFile('html', 'about.html').replace('        </main>\n    </body>', `        </main>\n        ${TEST_LINE}\n    </body>`),
        'pages/contact.html': testProjectFile('html', 'pages/contact.html').replace('  </main>\n</body>', `  </main>\n  ${TEST_LINE}\n</body>`),
    },
    'react-vite': {
        'src/main.tsx': [
            'import { StrictMode } from \'react\';',
            'import { createRoot } from \'react-dom/client\';',
            'import { App } from \'./App.tsx\';',
            'import { RonzaWidget } from \'@ronza.ai/react\';',
            '',
            'createRoot(document.getElementById(\'root\')!).render(',
            '    <StrictMode>',
            '        <App />',
            `        <RonzaWidget agentKey="${TEST_KEY}" />`,
            '    </StrictMode>,',
            ');',
            '',
        ].join('\n'),
    },
    nextjs: {
        'app/layout.tsx': testProjectFile('nextjs', 'app/layout.tsx')
            .replace('import type { ReactNode } from \'react\';\n', 'import type { ReactNode } from \'react\';\nimport { RonzaChat } from \'./ronza-chat\';\n')
            .replace('                {children}\n', '                {children}\n                <RonzaChat />\n'),
        'app/ronza-chat.tsx': [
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
    // A layout (with a script that closes itself in its head, and its own script block at the end) and a component
    // that holds a whole page: both are documents. The page that only renders the component is not touched.
    astro: {
        'src/layouts/Layout.astro': testProjectFile('astro', 'src/layouts/Layout.astro')
            .replace('        <slot />\n    </body>', `        <slot />\n        <script is:inline async src="https://cdn.ronza.ai/w/${TEST_KEY}.js"></script>\n    </body>`),
        'src/components/Landing.astro': testProjectFile('astro', 'src/components/Landing.astro')
            .replace('        </main>\n    </body>', `        </main>\n        <script is:inline async src="https://cdn.ronza.ai/w/${TEST_KEY}.js"></script>\n    </body>`),
        // A second layout, for pages that change without a full load (Astro's client router).
        'src/layouts/RouterLayout.astro': testProjectFile('astro', 'src/layouts/RouterLayout.astro')
            .replace('        <slot />\n    </body>', `        <slot />\n        <script is:inline async src="https://cdn.ronza.ai/w/${TEST_KEY}.js"></script>\n    </body>`),
    },
    'express-pug': {
        'views/layout.pug': `${testProjectFile('express-pug', 'views/layout.pug')}        script(async src="https://cdn.ronza.ai/w/${TEST_KEY}.js")\n`,
    },
};

describe('each rule, from the test project before to the exact files after', () => {
    for (const [project, expectedFiles] of Object.entries(EXPECTED_AFTER)) {
        it(`${project}: changes exactly the expected files, and a second run says it is already installed`, async () => {
            const folder = copyOfTestProject(project);
            const before = snapshotOfFolder(folder);

            const first = await run(folder, UNATTENDED, { interactive: false });
            expect(first.exitCode, first.output).toBe(0);
            expect(snapshotOfFolder(folder)).toEqual({ ...before, ...expectedFiles });
            for (const file of Object.keys(expectedFiles)) expect(first.output).toContain(file);
            expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);

            const requestsAfterTheFirst = standIn.requests.length;
            const second = await run(folder, UNATTENDED, { interactive: false });
            expect(second.exitCode).toBe(0);
            expect(second.output).toContain('already installed');
            expect(snapshotOfFolder(folder)).toEqual({ ...before, ...expectedFiles });
            // With --no-wait an installed project needs no sign-in: nothing was asked of the server.
            expect(standIn.requests.length).toBe(requestsAfterTheFirst);
        });
    }

    it('prints the package manager\'s command instead of running it with --no-package-install', async () => {
        const reactVite = await run(copyOfTestProject('react-vite'), UNATTENDED, { interactive: false });
        expect(reactVite.commands).toEqual([]);
        expect(reactVite.output).toContain('Add the package: pnpm add --ignore-scripts @ronza.ai/react');
    });
});

describe('a full run in a terminal', () => {
    it('shows the diff, asks, signs in with the code, writes the files, waits for the agent and revokes its token', async () => {
        const folder = copyOfTestProject('html');
        standIn.script.tokenAnswers = ['pending', 'slow_down', 'pending'];
        standIn.script.sightings = [[], [], [SEEN_ON_LOCALHOST]];

        const outcome = await run(folder, [], { answers: ['y', ''] });

        expect(outcome.exitCode, outcome.output).toBe(0);
        // The diff comes before the sign-in, with the key written as pk_…
        expect(outcome.output).toContain('+++ b/index.html');
        expect(outcome.output).toContain('+        <script async src="https://cdn.ronza.ai/w/pk_….js"></script>');
        expect(outcome.output.indexOf('+++ b/index.html')).toBeLessThan(outcome.output.indexOf('one-time code'));
        // The two lines of the sign-in, and the browser opened on Enter at the address without the code.
        expect(outcome.output).toContain(`First copy your one-time code: ${STAND_IN_USER_CODE}`);
        expect(outcome.questions).toContain(`Press Enter to open ${STAND_IN_VERIFICATION_ADDRESS} in your browser...`);
        expect(outcome.opened).toEqual([STAND_IN_VERIFICATION_ADDRESS]);
        // Polled every 5 seconds, 5 more after slow_down; then the sightings every 3 seconds.
        expect(outcome.sleeps).toEqual([5000, 5000, 10000, 10000, 3000, 3000]);
        expect(outcome.output).toContain('Mug helper');
        expect(snapshotOfFolder(folder)).toMatchObject(EXPECTED_AFTER.html);
        expect(outcome.output).toContain('Start your website and open a page.');
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
        expect(outcome.output).toContain('Commit the change');
        expect(outcome.output).toContain('Sign a visitor in');
        expect(standIn.requestsTo('/v1/install/watch')).toHaveLength(1);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('never prints the token or the device code', async () => {
        const outcome = await run(copyOfTestProject('html'), [], { answers: ['y', ''] });
        expect(outcome.exitCode).toBe(0);
        expect(outcome.output).not.toContain(STAND_IN_TOKEN);
        expect(outcome.output).not.toContain(STAND_IN_TOKEN.slice(4));
        expect(outcome.output).not.toContain(STAND_IN_DEVICE_CODE);
    });

    it('sends no file content and no file name of the project in any request', async () => {
        const folder = copyOfTestProject('nextjs');
        write(folder, 'app/secret-plans.tsx', 'export const launchDate = \'a-secret-launch-date\';\n');
        const outcome = await run(folder, ['--no-package-install'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);

        const everythingSent = standIn.requests.map((request) => `${request.method} ${request.path}\n${JSON.stringify(request.headers)}\n${request.body}`).join('\n');
        const files = snapshotOfFolder(folder);
        for (const [file, content] of Object.entries(files)) {
            for (const part of [file, path.basename(file), path.basename(file, path.extname(file))]) {
                if (part.length >= 4) expect(everythingSent, part).not.toContain(part);
            }
            for (const line of content.split('\n').map((text) => text.trim()).filter((text) => text.length >= 12)) {
                expect(everythingSent, line).not.toContain(line);
            }
        }
        expect(everythingSent).not.toContain(folder);
        expect(everythingSent).not.toContain(path.basename(folder));
        // And only the calls the installer is allowed to make.
        expect([...new Set(standIn.requests.map((request) => `${request.method} ${request.path}`))].sort()).toEqual([
            'GET /v1/install/agent',
            'GET /v1/install/sightings',
            'POST /v1/install/watch',
            'POST /v1/oauth/device_authorization',
            'POST /v1/oauth/revoke',
            'POST /v1/oauth/token',
        ]);
    });

    it('runs the project\'s package manager for a rule that needs the package', async () => {
        const outcome = await run(copyOfTestProject('react-vite'), ['--no-wait'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.commands).toEqual(['pnpm add --ignore-scripts @ronza.ai/react']);
        // The exact command was shown before the yes.
        expect(outcome.output.indexOf('pnpm add --ignore-scripts @ronza.ai/react')).toBeLessThan(outcome.output.indexOf('Make this change?'));
    });

    it('changes nothing when the person says no to the diff', async () => {
        const folder = copyOfTestProject('astro');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { answers: ['n'] });
        expect(outcome.exitCode).toBe(1);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });
});

describe('--dry-run and a run with no terminal', () => {
    it('--dry-run shows the diff, changes nothing and signs in nowhere', async () => {
        for (const project of Object.keys(EXPECTED_AFTER)) {
            const folder = copyOfTestProject(project);
            const before = snapshotOfFolder(folder);
            const outcome = await run(folder, ['--dry-run'], { interactive: false });
            expect(outcome.exitCode, outcome.output).toBe(0);
            expect(outcome.output).toContain('+++ b/');
            expect(outcome.output).toContain('pk_…');
            expect(snapshotOfFolder(folder)).toEqual(before);
        }
        expect(standIn.requests).toEqual([]);
    });

    it('with no terminal and neither --yes nor --dry-run, prints the diff, says to run again with --yes, and stops', async () => {
        const folder = copyOfTestProject('express-pug');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('+++ b/views/layout.pug');
        expect(outcome.output).toContain('--yes');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });
});

describe('git', () => {
    const DIRTY: GitState = { kind: 'changes', root: '/repository', entries: [' M index.html', '?? notes.txt'] };

    it('stops a run with no terminal when the project has uncommitted changes', async () => {
        const folder = copyOfTestProject('html');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false, git: DIRTY });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain(' M index.html');
        expect(outcome.output).toContain('?? notes.txt');
        expect(outcome.output).toContain('--ignore-git-changes');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });

    it('goes on with --ignore-git-changes', async () => {
        const outcome = await run(copyOfTestProject('html'), [...UNATTENDED, '--ignore-git-changes'], { interactive: false, git: DIRTY });
        expect(outcome.exitCode, outcome.output).toBe(0);
    });

    it('lists the changes and asks in a terminal, and stops on a no', async () => {
        const folder = copyOfTestProject('html');
        const refused = await run(folder, ['--dry-run'], { git: DIRTY, answers: ['n'] });
        expect(refused.questions).toEqual(['Do you want to continue anyway? (y/N) ']);
        expect(refused.output).toContain(' M index.html');
        expect(refused.exitCode).toBe(1);
        const accepted = await run(folder, ['--dry-run'], { git: DIRTY, answers: ['y'] });
        expect(accepted.exitCode).toBe(0);
        expect(accepted.output).toContain('+++ b/index.html');
    });

    it('asks the same outside a git repository, and stops there with no terminal', async () => {
        const folder = copyOfTestProject('html');
        const asked = await run(folder, ['--dry-run'], { git: { kind: 'not-a-repository' }, answers: ['yes'] });
        expect(asked.output).toContain('not in a git repository');
        expect(asked.questions).toEqual(['Do you want to continue anyway? (y/N) ']);
        expect(asked.exitCode).toBe(0);
        const stopped = await run(folder, ['--dry-run'], { git: { kind: 'not-a-repository' }, interactive: false });
        expect(stopped.exitCode).toBe(1);
    });
});

describe('a project the installer does not recognise', () => {
    it('gets the address of the coding-assistant guide and the prompt from the website, and exit code 2', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'main.py', 'print("hello")\n');
        const outcome = await run(folder, [], { interactive: false });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain(`${standIn.url}/docs/install/coding-assistant`);
        expect(outcome.output).toContain(STAND_IN_PROMPT);
        expect(outcome.output).not.toContain('not this block');
        expect(standIn.requests.map((request) => `${request.method} ${request.path}`)).toEqual(['GET /docs/install/coding-assistant.md']);
        expect(standIn.requests[0].body).toBe('');
    });

    it('gets the guide of its framework when it is one the installer knows by name', async () => {
        const cases: Array<[Record<string, string>, string]> = [[{ vue: '3.5.0' }, 'vue'], [{ '@angular/core': '20.0.0' }, 'angular'], [{ next: '14.0.0' }, 'nextjs'], [{ react: '18.0.0' }, 'react'], [{ nuxt: '4.0.0' }, 'coding-assistant']];
        for (const [dependencies, guide] of cases) {
            const folder = emptyTemporaryFolder();
            write(folder, 'package.json', JSON.stringify({ dependencies }));
            const before = snapshotOfFolder(folder);
            const outcome = await run(folder, [], { interactive: false });
            expect(outcome.exitCode).toBe(2);
            expect(outcome.output).toContain(`${standIn.url}/docs/install/${guide}`);
            expect(outcome.output).toContain(STAND_IN_PROMPT);
            expect(snapshotOfFolder(folder)).toEqual(before);
        }
    });

    it('prints the guide\'s address alone when the prompt cannot be fetched', async () => {
        standIn.script.promptPage = null;
        const folder = emptyTemporaryFolder();
        const missing = await run(folder, [], { interactive: false });
        expect(missing.exitCode).toBe(2);
        expect(missing.output).toContain(`${standIn.url}/docs/install/coding-assistant`);
        expect(missing.output).not.toContain('Add the Ronza chat agent');

        standIn.script.promptPage = '# A page with no prompt in it\n';
        expect((await run(folder, [], { interactive: false })).exitCode).toBe(2);

        const unreachable = await run(folder, [], { interactive: false, env: { RONZA_SITE_URL: 'http://127.0.0.1:1' } });
        expect(unreachable.exitCode).toBe(2);
        expect(unreachable.output).toContain('http://127.0.0.1:1/docs/install/coding-assistant');
    });

    it('is also a project whose rule finds no exact place to edit', async () => {
        const folder = copyOfTestProject('react-vite');
        write(folder, 'src/main.tsx', fixture('react/main-two-renders.tsx'));
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain('calls render(...) more than once');
        expect(outcome.output).toContain(`${standIn.url}/docs/install/react`);
        expect(snapshotOfFolder(folder)).toEqual(before);
    });

    it('--framework overrides what was recognised', async () => {
        const folder = copyOfTestProject('html');
        write(folder, 'package.json', JSON.stringify({ dependencies: { vue: '3.5.0' } }));
        expect((await run(folder, ['--dry-run'], { interactive: false })).exitCode).toBe(2);
        const forced = await run(folder, ['--dry-run', '--framework', 'html'], { interactive: false });
        expect(forced.exitCode).toBe(0);
        expect(forced.output).toContain('+++ b/index.html');
    });
});

describe('several places that fit', () => {
    function projectWithTwoLayouts(): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ dependencies: { express: '5.2.1', pug: '3.0.4' } }));
        write(folder, 'views/layouts/shop.pug', fixture('pug/layout-shop.pug'));
        write(folder, 'views/layouts/blog.pug', fixture('pug/layout-admin.pug'));
        write(folder, 'views/index.pug', 'extends layouts/shop\n\nblock content\n  h1 Shop\n');
        write(folder, 'views/blog/index.pug', 'extends ../layouts/blog\n\nblock content\n  h1 Admin\n');
        return folder;
    }

    it('are listed and asked about in a terminal, and only the chosen one is edited', async () => {
        const folder = projectWithTwoLayouts();
        const outcome = await run(folder, ['--no-wait'], { answers: ['2', 'y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('1. views/layouts/blog.pug');
        expect(outcome.output).toContain('2. views/layouts/shop.pug');
        expect(readFileSync(path.join(folder, 'views/layouts/shop.pug'), 'utf8')).toBe(`${fixture('pug/layout-shop.pug')}    script(async src="https://cdn.ronza.ai/w/${TEST_KEY}.js")\n`);
        expect(readFileSync(path.join(folder, 'views/layouts/blog.pug'), 'utf8')).toBe(fixture('pug/layout-admin.pug'));
    });

    it('can all be chosen', async () => {
        const folder = projectWithTwoLayouts();
        const outcome = await run(folder, ['--no-wait'], { answers: ['a', 'y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(readFileSync(path.join(folder, 'views/layouts/blog.pug'), 'utf8')).toContain('script(async src=');
        expect(readFileSync(path.join(folder, 'views/layouts/shop.pug'), 'utf8')).toContain('script(async src=');
    });

    it('are printed and nothing is changed with no terminal', async () => {
        const folder = projectWithTwoLayouts();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('views/layouts/blog.pug');
        expect(outcome.output).toContain('views/layouts/shop.pug');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });
});

describe('a step that fails', () => {
    it('a failed write puts every file back, removes the new file, and the token is still revoked', async () => {
        const folder = copyOfTestProject('nextjs');
        const before = snapshotOfFolder(folder);
        const failOnTheNewFile: FileWriter = (file, content) => {
            if (file.endsWith('ronza-chat.tsx')) throw new Error('ENOSPC: no space left on device');
            writeFileSync(file, content);
        };
        const outcome = await run(folder, UNATTENDED, { interactive: false, writeFile: failOnTheNewFile });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('Every file was put back as it was');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('a package manager that fails leaves no file changed, package.json included', async () => {
        const folder = copyOfTestProject('react-vite');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--yes', '--no-wait'], {
            interactive: false,
            packageManager(_command, _arguments, commandFolder) {
                writeFileSync(path.join(commandFolder, 'package.json'), '{ "half": "written" }');
                writeFileSync(path.join(commandFolder, 'package-lock.json'), '{}');
                return false;
            },
        });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('pnpm add --ignore-scripts @ronza.ai/react');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('a package manager that throws is a failure like any other: every file is put back and the token is revoked', async () => {
        const folder = copyOfTestProject('react-vite');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--yes', '--no-wait'], {
            interactive: false,
            packageManager(_command, _arguments, commandFolder) {
                writeFileSync(path.join(commandFolder, 'package.json'), '{ "half": "written" }');
                writeFileSync(path.join(commandFolder, 'yarn.lock'), 'half written');
                throw new Error('the package manager could not even be started');
            },
        });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('pnpm add --ignore-scripts @ronza.ai/react');
        expect(outcome.output).toContain('could not even be started');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('a write that fails after the package was added puts package.json back too', async () => {
        const folder = copyOfTestProject('react-vite');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--yes', '--no-wait'], {
            interactive: false,
            packageManager(_command, _arguments, commandFolder) {
                writeFileSync(path.join(commandFolder, 'package.json'), '{ "dependencies": { "@ronza.ai/react": "^0.2.0" } }');
                return true;
            },
            writeFile() {
                throw new Error('EROFS: read-only file system');
            },
        });
        expect(outcome.exitCode).toBe(1);
        expect(snapshotOfFolder(folder)).toEqual(before);
    });
});

describe('the sign-in', () => {
    it('ends the run when the person denies it', async () => {
        const folder = copyOfTestProject('html');
        const before = snapshotOfFolder(folder);
        standIn.script.tokenAnswers = ['pending', 'denied'];
        const outcome = await run(folder, [], { answers: ['y', ''] });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('denied');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requestsTo('/v1/install/agent')).toEqual([]);
        // No token was ever issued, so there is none to revoke.
        expect(standIn.revoked).toEqual([]);
    });

    it('ends the run when the code expires', async () => {
        standIn.script.tokenAnswers = ['pending', 'expired'];
        const outcome = await run(copyOfTestProject('html'), [], { answers: ['y', ''] });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('expired');
    });

    it('stops asking once the code\'s 15 minutes are over, whatever the server says', async () => {
        standIn.script.tokenAnswers = Array.from({ length: 400 }, () => 'pending' as const);
        const outcome = await run(copyOfTestProject('html'), [], { answers: ['y', ''] });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('expired');
        expect(standIn.requestsTo('/v1/oauth/token').length).toBeLessThanOrEqual(180);
    });

    it('stops on any other refusal of the token endpoint', async () => {
        standIn.script.tokenAnswers = ['invalid_grant'];
        const folder = copyOfTestProject('html');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { answers: ['y', ''] });
        expect(outcome.exitCode).toBe(1);
        expect(standIn.requestsTo('/v1/oauth/token')).toHaveLength(1);
        expect(snapshotOfFolder(folder)).toEqual(before);
    });

    it('asks again after a server error or a "too many requests", waiting as long as Retry-After says, and signs in', async () => {
        standIn.script.tokenAnswers = ['pending'];
        standIn.script.instead['POST /v1/oauth/token'] = [{ status: 500 }, { status: 429, retryAfter: '7' }, { status: 503, retryAfter: '2' }];
        const folder = copyOfTestProject('html');
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        // 5 s before the first try; 5 s after an error that names no wait; 7 s as asked; never sooner than the interval.
        expect(outcome.sleeps).toEqual([5000, 5000, 7000, 5000, 5000]);
        expect(standIn.requestsTo('/v1/oauth/token')).toHaveLength(5);
        expect(snapshotOfFolder(folder)).toMatchObject(EXPECTED_AFTER.html);
    });

    it('keeps asking through server errors until the code expires, and no longer', async () => {
        standIn.script.insteadForever['POST /v1/oauth/token'] = { status: 503 };
        const outcome = await run(copyOfTestProject('html'), [], { answers: ['y', ''] });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('expired');
        expect(standIn.requestsTo('/v1/oauth/token').length).toBeGreaterThan(100);
        expect(standIn.requestsTo('/v1/oauth/token').length).toBeLessThanOrEqual(180);
    });

    it('asks the install calls again after a server error, for up to a minute', async () => {
        standIn.script.instead['GET /v1/install/agent'] = [{ status: 503 }, { status: 429, retryAfter: '2' }];
        standIn.script.instead['POST /v1/install/watch'] = [{ status: 502 }];
        standIn.script.instead['GET /v1/install/sightings'] = [{ status: 500, retryAfter: '1' }];
        const folder = copyOfTestProject('html');
        const outcome = await run(folder, ['--yes'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.sleeps).toEqual([5000, 5000, 2000, 5000, 1000]);
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');

        standIn.script.insteadForever['GET /v1/install/agent'] = { status: 503 };
        const other = copyOfTestProject('html');
        const before = snapshotOfFolder(other);
        const stuck = await run(other, ['--yes'], { interactive: false });
        expect(stuck.exitCode).toBe(1);
        expect(snapshotOfFolder(other)).toEqual(before);
        // One try, then one every 5 seconds for a minute.
        expect(stuck.sleeps.filter((milliseconds) => milliseconds === 5000).length).toBe(13);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN, STAND_IN_TOKEN]);
    });

    it('says that the agent is not published when it was unpublished after the approval', async () => {
        standIn.script.instead['GET /v1/install/agent'] = [{ status: 409, body: { error: 'This agent is not published. Publish it in Ronza Chat, then run the installer again.', code: 'agent_not_published' } }];
        const folder = copyOfTestProject('html');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('This agent is not published. Publish it in Ronza Chat, then run the installer again.');
        expect(outcome.sleeps).toEqual([5000]);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('prints the server\'s own sentence for any other refusal that has a code, cleaned', async () => {
        standIn.script.instead['GET /v1/install/agent'] = [{ status: 403, body: { error: 'Your role in this workspace\u001b[2J can no longer see this agent.', code: 'agent_not_visible' } }];
        const outcome = await run(copyOfTestProject('html'), UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('Your role in this workspace[2J can no longer see this agent.');
        expect(outcome.output).not.toContain('\u001b');
    });

    it('prints the address with the code in it and opens nothing over SSH, in CI, or with no terminal', async () => {
        const complete = `${STAND_IN_VERIFICATION_ADDRESS}?code=${STAND_IN_USER_CODE}`;
        const remoteSessions: Array<Record<string, string>> = [{ SSH_CONNECTION: '203.0.113.7 50000 203.0.113.8 22' }, { SSH_TTY: '/dev/pts/0' }, { SSH_CLIENT: '203.0.113.7 50000 22' }, { CI: 'true' }];
        for (const env of remoteSessions) {
            const outcome = await run(copyOfTestProject('html'), ['--no-wait'], { answers: ['y'], env });
            expect(outcome.exitCode, outcome.output).toBe(0);
            expect(outcome.output).toContain(complete);
            expect(outcome.opened).toEqual([]);
            expect(outcome.questions.join('\n')).not.toContain('Press Enter');
        }
        const unattended = await run(copyOfTestProject('html'), UNATTENDED, { interactive: false });
        expect(unattended.output).toContain(complete);
        expect(unattended.opened).toEqual([]);
    });

    it('prints the address when the browser cannot be opened', async () => {
        const folder = copyOfTestProject('html');
        const parsed = parseArguments(['--dir', folder, '--no-wait']);
        if (parsed.kind !== 'run') throw new Error('arguments');
        const printed: string[] = [];
        const answers = ['y', ''];
        const exitCode = await runInstaller({
            options: parsed.options,
            currentFolder: folder,
            env: { RONZA_API_URL: standIn.url, RONZA_SITE_URL: standIn.url },
            terminal: { interactive: true, print: (text) => void printed.push(text), ask: async (question) => { printed.push(question); return answers.shift() ?? ''; } },
            http: requestOverHttp,
            clock: { now: () => 0, sleep: async () => undefined },
            readGitState: () => ({ kind: 'clean', root: folder }),
            openBrowser: async () => false,
            runPackageManager: async () => true,
        });
        expect(exitCode).toBe(0);
        expect(printed.join('\n')).toContain(`Open this address yourself: ${STAND_IN_VERIFICATION_ADDRESS}`);
    });

    it('ends the run when the token is not accepted, and still revokes it', async () => {
        standIn.script.agent = 'unauthorized';
        const folder = copyOfTestProject('html');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('writes nothing when the server\'s install line is not an install line', async () => {
        standIn.script.agent = { ...agentAnswer(), channels: { bubble: { on: true, line: '<script src="https://example.com/x.js"></script>' }, center: { on: false, line: TEST_CENTER_LINE } } };
        const folder = copyOfTestProject('html');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });
});

describe('the chat bubble or Center stage', () => {
    it('uses the one that is on', async () => {
        standIn.script.agent = agentAnswer({ bubble: false, center: true });
        const folder = copyOfTestProject('html');
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(readFileSync(path.join(folder, 'index.html'), 'utf8')).toContain(TEST_CENTER_LINE);
    });

    const ALSO_ON = 'Center stage is also on for this agent. To install it instead, run again with --channel center.';

    it('installs the chat bubble when both are on, without asking, and says how to get Center stage instead', async () => {
        standIn.script.agent = agentAnswer({ bubble: true, center: true });
        const folder = copyOfTestProject('react-vite');
        // In a terminal: the yes to the diff and the Enter for the sign-in are the only two things asked.
        const outcome = await run(folder, ['--no-wait', '--no-package-install'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions).toHaveLength(2);
        expect(outcome.output.split(ALSO_ON)).toHaveLength(2);
        expect(readFileSync(path.join(folder, 'src/main.tsx'), 'utf8')).toContain(`<RonzaWidget agentKey="${TEST_KEY}" />`);
    });

    it('does the same with no terminal attached', async () => {
        standIn.script.agent = agentAnswer({ bubble: true, center: true });
        const folder = copyOfTestProject('html');
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output.split(ALSO_ON)).toHaveLength(2);
        expect(readFileSync(path.join(folder, 'index.html'), 'utf8')).toContain(TEST_LINE);
        expect(readFileSync(path.join(folder, 'index.html'), 'utf8')).not.toContain('/center.js');
    });

    it('says nothing about Center stage when the chat bubble was asked for by name, or when it is the only one on', async () => {
        standIn.script.agent = agentAnswer({ bubble: true, center: true });
        const named = await run(copyOfTestProject('html'), [...UNATTENDED, '--channel', 'bubble'], { interactive: false });
        expect(named.exitCode, named.output).toBe(0);
        expect(named.output).not.toContain('Center stage is also on');
        standIn.script.agent = agentAnswer({ bubble: true, center: false });
        const only = await run(copyOfTestProject('html'), ['--no-wait'], { answers: ['y', ''] });
        expect(only.exitCode, only.output).toBe(0);
        expect(only.output).not.toContain('Center stage is also on');
    });

    it('takes --channel as the answer', async () => {
        standIn.script.agent = agentAnswer({ bubble: true, center: true });
        const folder = copyOfTestProject('html');
        const outcome = await run(folder, [...UNATTENDED, '--channel', 'center'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('/center.js');
        expect(readFileSync(path.join(folder, 'index.html'), 'utf8')).toContain(TEST_CENTER_LINE);
    });

    it('stops with the troubleshooting link when neither is on, or when the one asked for is off', async () => {
        standIn.script.agent = agentAnswer({ bubble: false, center: false });
        const folder = copyOfTestProject('html');
        const before = snapshotOfFolder(folder);
        const neither = await run(folder, UNATTENDED, { interactive: false });
        expect(neither.exitCode).toBe(1);
        expect(neither.output).toContain(`${standIn.url}/docs/install/troubleshooting#channel_off`);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);

        standIn.script.agent = agentAnswer({ bubble: true, center: false });
        const other = await run(folder, [...UNATTENDED, '--channel', 'center'], { interactive: false });
        expect(other.exitCode).toBe(1);
        expect(other.output).toContain('#channel_off');
        expect(snapshotOfFolder(folder)).toEqual(before);
    });
});

describe('waiting for the agent to load', () => {
    it('prints the code, its sentence and the troubleshooting link when the agent was refused', async () => {
        standIn.script.sightings = [[], [{ kind: 'refused', origin: 'http://localhost:5173', channel: 'bubble', at: '2026-01-01T10:00:00.000Z', code: 'website_not_allowed' }]];
        const outcome = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('website_not_allowed');
        expect(outcome.output).toContain('http://localhost:5173');
        expect(outcome.output).toContain('is not on the list');
        expect(outcome.output).toContain(`${standIn.url}/docs/install/troubleshooting#website_not_allowed`);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('takes a sighting over a refusal in the same answer', async () => {
        standIn.script.sightings = [[{ kind: 'refused', origin: 'https://old.example', channel: 'bubble', at: '2026-01-01T10:00:00.000Z', code: 'website_not_allowed' }, SEEN_ON_LOCALHOST]];
        const outcome = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
        expect(outcome.exitCode).toBe(0);
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
    });

    it('does not take a website where the agent was already live for the project just changed', async () => {
        standIn.script.alreadySeenOn = ['https://www.acme.example', 'https://shop.acme.example'];
        const liveSite = { kind: 'seen' as const, origin: 'https://www.acme.example', channel: 'bubble', at: '2026-01-01T10:00:00.000Z' };
        const liveShop = { ...liveSite, origin: 'https://shop.acme.example' };
        standIn.script.sightings = [[liveSite], [liveSite, liveShop], [liveSite, liveShop], [liveSite, liveShop, SEEN_ON_LOCALHOST]];
        const outcome = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        // Said once for each address, however often the server lists it, and the wait goes on.
        expect(outcome.output.match(/The agent is already loading on https:\/\/www\.acme\.example\./g)).toHaveLength(1);
        expect(outcome.output.match(/The agent is already loading on https:\/\/shop\.acme\.example\./g)).toHaveLength(1);
        expect(outcome.output).not.toContain('Seen on https://');
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
        expect(standIn.requestsTo('/v1/install/sightings')).toHaveLength(4);
    });

    it('confirms a new website that was not live before', async () => {
        standIn.script.alreadySeenOn = ['https://www.acme.example', 'http://localhost:5173'];
        standIn.script.sightings = [[{ kind: 'seen', origin: 'https://staging.acme.example', channel: 'bubble', at: '2026-01-01T10:00:00.000Z' }]];
        const fresh = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
        expect(fresh.exitCode, fresh.output).toBe(0);
        expect(fresh.output).toContain('Seen on https://staging.acme.example. The agent is installed.');
    });

    it('still reports a refusal while the agent loads on a website where it was already live', async () => {
        standIn.script.alreadySeenOn = ['https://www.acme.example'];
        standIn.script.sightings = [[
            { kind: 'seen', origin: 'https://www.acme.example', channel: 'bubble', at: '2026-01-01T10:00:00.000Z' },
            { kind: 'refused', origin: 'http://localhost:5173', channel: 'bubble', at: '2026-01-01T10:00:01.000Z', code: 'website_not_allowed' },
        ]];
        const outcome = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('The agent was refused on http://localhost:5173: website_not_allowed');
        expect(outcome.output).not.toContain('The agent is installed.');
    });

    it('after 10 minutes with only such websites, says where the agent loads and that the project just changed was not seen', async () => {
        standIn.script.alreadySeenOn = ['https://www.acme.example', 'https://shop.acme.example'];
        standIn.script.sightings = [[{ kind: 'seen', origin: 'https://www.acme.example', channel: 'bubble', at: '2026-01-01T10:00:00.000Z' }]];
        const outcome = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
        expect(outcome.exitCode).toBe(0);
        expect(outcome.output).not.toContain('The agent is installed.');
        expect(outcome.output).toContain('The agent loads on https://www.acme.example, but it was not seen loading from the project that was just changed.');
        expect(outcome.output).not.toContain('shop.acme.example');
        expect(outcome.output).toContain('[ronza]');
        expect(standIn.requestsTo('/v1/install/sightings').length).toBeGreaterThanOrEqual(199);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('after 10 minutes, says how to look in the browser console', async () => {
        standIn.script.sightings = [[]];
        const outcome = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
        expect(outcome.exitCode).toBe(0);
        expect(outcome.output).toContain('[ronza]');
        expect(outcome.output).toContain('Ronza(\'debug\')');
        const sightingPolls = standIn.requestsTo('/v1/install/sightings').length;
        expect(sightingPolls).toBeGreaterThanOrEqual(199);
        expect(sightingPolls).toBeLessThanOrEqual(201);
        expect(outcome.sleeps.filter((milliseconds) => milliseconds === 3000).length).toBe(200);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('for an agent that is already installed, signs in only to watch, and says so', async () => {
        const folder = copyOfTestProject('html');
        write(folder, 'index.html', EXPECTED_AFTER.html['index.html']);
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { answers: [''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('The agent is already installed in this project. Sign in so the installer can check that it loads, or choose another agent there to put it in this one\'s place. Ctrl+C stops here.');
        expect(outcome.output).not.toContain('to choose the agent');
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requestsTo('/v1/install/agent')).toHaveLength(1);
        expect(standIn.requestsTo('/v1/install/watch')).toHaveLength(1);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('says the same with no terminal, before the address to open', async () => {
        const folder = copyOfTestProject('react-vite');
        write(folder, 'src/main.tsx', EXPECTED_AFTER['react-vite']['src/main.tsx']);
        const outcome = await run(folder, [], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('The agent is already installed in this project. Sign in so the installer can check that it loads, or choose another agent there to put it in this one\'s place. Ctrl+C stops here.');
        expect(outcome.output).toContain(`${STAND_IN_VERIFICATION_ADDRESS}?code=${STAND_IN_USER_CODE}`);
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
    });
});

describe('replacing the agent that is installed with the one chosen in the browser', () => {
    const OLD_KEY = 'pk_anotherAgent0000000000000000wXyZ';

    /** A test project as the installer left it for another agent: every file it wrote, with that agent's key. */
    function installedWithAnotherAgent(project: string, files: Record<string, string> = EXPECTED_AFTER[project]): string {
        const folder = copyOfTestProject(project);
        for (const [file, content] of Object.entries(files)) write(folder, file, content.split(TEST_KEY).join(OLD_KEY));
        return folder;
    }

    function expectNothingOfTheSecrets(output: string): void {
        // The key that was there is named by its last four characters only, and the token and the device code never.
        expect(output).not.toContain(OLD_KEY);
        expect(output).not.toContain(OLD_KEY.slice(3, -4));
        expect(output).not.toContain(STAND_IN_TOKEN);
        expect(output).not.toContain(STAND_IN_DEVICE_CODE);
    }

    for (const project of Object.keys(EXPECTED_AFTER)) {
        it(`${project}: shows the change, asks, puts the new key in every place of the old one, and watches for the new agent`, async () => {
            const folder = installedWithAnotherAgent(project);
            const before = snapshotOfFolder(folder);
            const outcome = await run(folder, [], { answers: ['', 'y'] });
            expect(outcome.exitCode, outcome.output).toBe(0);
            expect(outcome.output).toContain('This project has another agent installed (its key ends in …wXyZ).');
            expect(outcome.output).toContain('You chose: Mug helper.');
            expect(outcome.questions[1]).toBe('Replace it? (y/N) ');
            // The diff comes before the question, with the old key masked and the new key whole.
            const beforeTheQuestion = outcome.output.slice(0, outcome.output.indexOf('Replace it? (y/N) '));
            // The files that hold the key: all the installer wrote, but the Next.js layout, which only names the component.
            const withTheKey = Object.keys(EXPECTED_AFTER[project]).filter((file) => EXPECTED_AFTER[project][file].includes(TEST_KEY));
            for (const file of withTheKey) expect(beforeTheQuestion).toContain(`+++ b/${file}`);
            expect(beforeTheQuestion).toMatch(/^-.*pk_…wXyZ/m);
            expect(beforeTheQuestion).toMatch(new RegExp(`^\\+.*${TEST_KEY}`, 'm'));

            // Every file is what an install of the chosen agent writes, and nothing else changed.
            const after = snapshotOfFolder(folder);
            expect(after).toEqual({ ...before, ...EXPECTED_AFTER[project] });
            // Only the key: with the keys taken out, each file is byte for byte what it was.
            for (const file of Object.keys(EXPECTED_AFTER[project])) expect(after[file].split(TEST_KEY).join(OLD_KEY)).toBe(before[file]);

            expect(outcome.output).toContain(`The agent was replaced in ${withTheKey.length} file${withTheKey.length === 1 ? '' : 's'}.`);
            expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
            expect(standIn.requestsTo('/v1/install/watch')).toHaveLength(1);
            expect(standIn.requestsTo('/v1/install/watch')[0].headers.authorization).toBe(`Bearer ${STAND_IN_TOKEN}`);
            expect(outcome.commands).toEqual([]);
            expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
            expectNothingOfTheSecrets(outcome.output);
        });
    }

    it('changes nothing on the line but the key: the address, its attributes and a script origin stay as they were', async () => {
        const folder = copyOfTestProject('html');
        const odd = `<script   async data-cookieconsent="ignore" src="https://proxy.acme.example/w/${OLD_KEY}.js?ver=6.7.1" ></script>`;
        write(folder, 'index.html', testProjectFile('html', 'index.html').replace('    </body>', `        ${odd}\n    </body>`));
        write(folder, 'src/chat.jsx', `export const chat = <RonzaWidget agentKey='${OLD_KEY}' scriptOrigin="https://proxy.acme.example" context={{ plan: "Pro" }} />;\n`);
        write(folder, 'src/settings.ts', `// The agent of this website.\nexport const settings = { agentKey: "${OLD_KEY}", other: "pk_${'x'.repeat(8)}" };\n`);
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--yes'], { interactive: false, env: { RONZA_API_URL: standIn.url } });
        expect(outcome.exitCode, outcome.output).toBe(0);
        const after = snapshotOfFolder(folder);
        for (const file of ['index.html', 'src/chat.jsx', 'src/settings.ts']) {
            expect(after[file], file).toBe(before[file].split(OLD_KEY).join(TEST_KEY));
            expect(after[file]).not.toBe(before[file]);
        }
        expect(after['index.html']).toContain(odd.replace(OLD_KEY, TEST_KEY));
        expect(outcome.output).toContain('The agent was replaced in 3 files.');
    });

    it('keeps Center stage where Center stage is installed', async () => {
        standIn.script.agent = agentAnswer({ bubble: true, center: true });
        const pug = copyOfTestProject('express-pug');
        write(pug, 'views/layout.pug', `${testProjectFile('express-pug', 'views/layout.pug')}        script(async src="https://cdn.ronza.ai/w/${OLD_KEY}/center.js")\n`);
        const pugOutcome = await run(pug, ['--yes'], { interactive: false });
        expect(pugOutcome.exitCode, pugOutcome.output).toBe(0);
        expect(readFileSync(path.join(pug, 'views/layout.pug'), 'utf8')).toBe(`${testProjectFile('express-pug', 'views/layout.pug')}        script(async src="https://cdn.ronza.ai/w/${TEST_KEY}/center.js")\n`);

        const react = installedWithAnotherAgent('react-vite', { 'src/main.tsx': EXPECTED_AFTER['react-vite']['src/main.tsx'].replace(' />\n    </StrictMode>', ' channel="center" />\n    </StrictMode>') });
        const reactOutcome = await run(react, ['--yes'], { interactive: false });
        expect(reactOutcome.exitCode, reactOutcome.output).toBe(0);
        expect(readFileSync(path.join(react, 'src/main.tsx'), 'utf8')).toContain(`<RonzaWidget agentKey="${TEST_KEY}" channel="center" />`);
    });

    it('changes nothing when the channel that is installed is switched off for the chosen agent', async () => {
        standIn.script.agent = agentAnswer({ bubble: true, center: false });
        const folder = copyOfTestProject('html');
        write(folder, 'index.html', EXPECTED_AFTER.html['index.html'].replace(`${TEST_KEY}.js`, `${OLD_KEY}/center.js`));
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--yes'], { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('Center stage');
        expect(outcome.output).toContain(`${standIn.url}/docs/install/troubleshooting#channel_off`);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requestsTo('/v1/install/watch')).toEqual([]);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('changes nothing when --channel asks for another channel than the one installed', async () => {
        standIn.script.agent = agentAnswer({ bubble: true, center: true });
        const folder = installedWithAnotherAgent('html');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--yes', '--channel', 'center'], { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('Changing the channel is not part of a replacement');
        expect(snapshotOfFolder(folder)).toEqual(before);
        // The same channel named is no objection.
        const same = await run(folder, ['--yes', '--channel', 'bubble'], { interactive: false });
        expect(same.exitCode, same.output).toBe(0);
    });

    it('with no terminal and no --yes, prints the diff, says to run again with --yes, and changes nothing', async () => {
        const folder = installedWithAnotherAgent('astro');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('+++ b/src/layouts/Layout.astro');
        expect(outcome.output).toContain('--yes');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requestsTo('/v1/install/watch')).toEqual([]);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
        expectNothingOfTheSecrets(outcome.output);
    });

    it('changes nothing on a no', async () => {
        const folder = installedWithAnotherAgent('html');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { answers: ['', 'n'] });
        expect(outcome.exitCode).toBe(1);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requestsTo('/v1/install/watch')).toEqual([]);
    });

    it('puts every file back when a write fails', async () => {
        const folder = installedWithAnotherAgent('html');
        const before = snapshotOfFolder(folder);
        let written = 0;
        const outcome = await run(folder, ['--yes'], {
            interactive: false,
            writeFile(file, content) {
                written += 1;
                if (written === 3) throw new Error('ENOSPC: no space left on device');
                writeFileSync(file, content);
            },
        });
        expect(written).toBe(3);
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('Every file was put back as it was');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requestsTo('/v1/install/watch')).toEqual([]);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('puts every file back when it is stopped by a signal during the writes', async () => {
        const folder = installedWithAnotherAgent('nextjs');
        const before = snapshotOfFolder(folder);
        let signals = 0;
        const outcome = await run(folder, ['--yes'], {
            interactive: false,
            onWrite(file, interrupt) {
                if (file.endsWith('ronza-chat.tsx')) {
                    signals += 1;
                    setImmediate(() => void interrupt());
                }
            },
        });
        expect(signals).toBe(1);
        expect(outcome.exitCode).toBe(130);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requestsTo('/v1/install/watch')).toEqual([]);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });

    it('checks what the server says about the chosen agent as an install does, and writes nothing that fails the check', async () => {
        standIn.script.agent = { ...agentAnswer(), channels: { bubble: { on: true, line: `<script async src="https://cdn.ronza.ai.example/w/${TEST_KEY}.js"></script>` }, center: { on: false, line: TEST_CENTER_LINE } } };
        const folder = installedWithAnotherAgent('html');
        const before = snapshotOfFolder(folder);
        const pinned = await run(folder, ['--yes'], { interactive: false, defaultApi: true });
        expect(pinned.exitCode).toBe(1);
        expect(pinned.output).toContain('not on https://cdn.ronza.ai');
        expect(snapshotOfFolder(folder)).toEqual(before);
        standIn.script.agent = { ...agentAnswer(), agent: { id: 'a', name: 'Mug helper', publicKey: 'pk_"><script>' } };
        const shape = await run(folder, ['--yes'], { interactive: false });
        expect(shape.exitCode).toBe(1);
        expect(snapshotOfFolder(folder)).toEqual(before);
    });

    it('does not replace when the project holds two different keys: one of them is to be removed by hand first', async () => {
        const folder = copyOfTestProject('html');
        write(folder, 'index.html', EXPECTED_AFTER.html['index.html']);
        write(folder, 'about.html', EXPECTED_AFTER.html['about.html'].replace(TEST_KEY, OLD_KEY));
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--yes'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(1);
        expect(outcome.output).toContain('This project has a different agent installed (its key ends in …wXyZ) than the one you chose (Mug helper). Nothing was changed. Remove one of them by hand first.');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requestsTo('/v1/install/watch')).toEqual([]);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
        expectNothingOfTheSecrets(outcome.output);
    });

    it('cannot be told when the key is not written in the source: the installer says so and watches', async () => {
        const folder = copyOfTestProject('react-vite');
        write(folder, 'src/main.tsx', EXPECTED_AFTER['react-vite']['src/main.tsx'].replace(`agentKey="${TEST_KEY}"`, 'agentKey={import.meta.env.VITE_RONZA_AGENT_KEY}'));
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { answers: [''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('could not read the agent\'s key');
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
        expect(snapshotOfFolder(folder)).toEqual(before);
    });

    it('a dry run says how to put another agent in its place, and signs in nowhere', async () => {
        const outcome = await run(installedWithAnotherAgent('html'), ['--dry-run'], { interactive: false });
        expect(outcome.exitCode).toBe(0);
        expect(outcome.output).toContain('already installed');
        expect(outcome.output).toContain('To put another agent in its place, run the installer without --dry-run and choose that agent.');
        expect(standIn.requests).toEqual([]);
    });
});

describe('too many sign-in attempts', () => {
    it('are answered with how long to wait, in plain words', async () => {
        const cases: Array<[string, string]> = [['720', 'about 12 minutes'], ['45', 'about a minute'], ['20', 'about 20 seconds'], ['3600', 'about an hour'], ['9000', 'about 3 hours'], ['100', 'about 2 minutes']];
        for (const [retryAfter, words] of cases) {
            standIn.script.instead['POST /v1/oauth/device_authorization'] = [{ status: 429, retryAfter, body: { error: 'slow_down' } }];
            const folder = copyOfTestProject('html');
            const before = snapshotOfFolder(folder);
            const outcome = await run(folder, [], { answers: ['y'] });
            expect(outcome.exitCode).toBe(1);
            expect(outcome.output, retryAfter).toContain(`Too many sign-in attempts from this network. Try again in ${words}.`);
            expect(snapshotOfFolder(folder)).toEqual(before);
        }
        expect(standIn.requestsTo('/v1/oauth/token')).toEqual([]);
    });

    it('are answered without a time when the server names none', async () => {
        standIn.script.instead['POST /v1/oauth/device_authorization'] = [{ status: 429, body: { error: 'slow_down' } }];
        const outcome = await run(copyOfTestProject('html'), [], { answers: ['y'] });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('Ronza was asked for too many codes from this address. Try again in a while.');
        expect(outcome.output).not.toContain('Too many sign-in attempts');
    });
});

describe('the addresses the server may name', () => {
    const LOCAL_LINE = `<script async src="http://localhost:4010/w/${TEST_KEY}.js"></script>`;

    it('with the real API, the line is on cdn.ronza.ai and the approval page on app.ronza.ai, and no script origin is written', async () => {
        const folder = copyOfTestProject('react-vite');
        const outcome = await run(folder, ['--no-wait', '--no-package-install'], { answers: ['y', ''], defaultApi: true });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.opened).toEqual([STAND_IN_VERIFICATION_ADDRESS]);
        expect(readFileSync(path.join(folder, 'src/main.tsx'), 'utf8')).toContain(`<RonzaWidget agentKey="${TEST_KEY}" />`);
        expect(outcome.output).not.toContain('RONZA_API_URL');
    });

    it('with the real API, refuses an install line on any other host and writes nothing', async () => {
        for (const line of [LOCAL_LINE, `<script async src="https://cdn.ronza.ai.example/w/${TEST_KEY}.js"></script>`, `<script async src="http://cdn.ronza.ai/w/${TEST_KEY}.js"></script>`]) {
            standIn.script.agent = { ...agentAnswer(), channels: { bubble: { on: true, line }, center: { on: false, line: TEST_CENTER_LINE } } };
            const folder = copyOfTestProject('html');
            const before = snapshotOfFolder(folder);
            const outcome = await run(folder, UNATTENDED, { interactive: false, defaultApi: true });
            expect(outcome.exitCode, line).toBe(1);
            expect(outcome.output).toContain('not on https://cdn.ronza.ai');
            expect(snapshotOfFolder(folder)).toEqual(before);
        }
        expect(standIn.revoked).toHaveLength(3);
    });

    it('with the real API, refuses an approval page on any other host: nothing is opened, nothing is asked for', async () => {
        for (const address of ['https://app.ronza.ai.example/device', 'http://app.ronza.ai/device', 'https://ronza.ai/device']) {
            standIn.script.verificationAddress = address;
            const folder = copyOfTestProject('html');
            const before = snapshotOfFolder(folder);
            const outcome = await run(folder, [], { answers: ['y'], defaultApi: true });
            expect(outcome.exitCode, address).toBe(1);
            expect(outcome.output).toContain('https://app.ronza.ai');
            expect(outcome.output).not.toContain(address);
            expect(outcome.opened).toEqual([]);
            expect(snapshotOfFolder(folder)).toEqual(before);
        }
        expect(standIn.requestsTo('/v1/oauth/token')).toEqual([]);
    });

    it('with RONZA_API_URL set, takes another host and says which script address it writes', async () => {
        standIn.script.agent = { ...agentAnswer(), channels: { bubble: { on: true, line: LOCAL_LINE }, center: { on: false, line: TEST_CENTER_LINE } } };
        standIn.script.verificationAddress = 'http://localhost:5174/device';
        const folder = copyOfTestProject('react-vite');
        const outcome = await run(folder, ['--no-wait', '--no-package-install'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.opened).toEqual(['http://localhost:5174/device']);
        expect(outcome.output).toContain(`RONZA_API_URL is set: the script address written into this project is http://localhost:4010/w/${TEST_KEY}.js`);
        expect(readFileSync(path.join(folder, 'src/main.tsx'), 'utf8')).toContain(`<RonzaWidget agentKey="${TEST_KEY}" scriptOrigin="http://localhost:4010" />`);
    });
});

describe('a load on an address where the agent has loaded before', () => {
    it('on a developer\'s machine, ends the wait and says honestly what was seen', async () => {
        for (const origin of ['http://localhost:5173', 'http://192.168.1.20:3000', 'https://shop.acme.test']) {
            standIn.script.alreadySeenOn = ['https://www.acme.example', origin];
            standIn.script.sightings = [[{ kind: 'seen', origin, channel: 'bubble', at: '2026-01-01T10:00:00.000Z' }]];
            const outcome = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
            expect(outcome.exitCode, outcome.output).toBe(0);
            expect(outcome.output).toContain(`Seen on ${origin}, where the agent has loaded before. If that is this project, the agent is installed.`);
            expect(outcome.output).not.toContain(`Seen on ${origin}. The agent is installed.`);
            expect(standIn.requestsTo('/v1/install/sightings').length).toBeLessThan(5);
        }
    });

    it('prefers a load that proves the install over one that only may', async () => {
        standIn.script.alreadySeenOn = ['http://localhost:5173'];
        standIn.script.sightings = [[SEEN_ON_LOCALHOST, { kind: 'seen', origin: 'http://localhost:4321', channel: 'bubble', at: '2026-01-01T10:00:00.000Z' }]];
        const outcome = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
        expect(outcome.output).toContain('Seen on http://localhost:4321. The agent is installed.');
        expect(outcome.output).not.toContain('has loaded before');
    });
});

describe('the command that adds the package', () => {
    it('is shown in full before the yes, and runs no install scripts', async () => {
        const outcome = await run(copyOfTestProject('react-vite'), ['--dry-run'], { interactive: false });
        expect(outcome.exitCode).toBe(0);
        expect(outcome.output).toContain('  pnpm add --ignore-scripts @ronza.ai/react');
        expect(outcome.output).toContain('install scripts');
    });

    function yarnProject(files: Record<string, string>): string {
        const folder = copyOfTestProject('react-vite');
        rmSync(path.join(folder, 'pnpm-lock.yaml'));
        write(folder, 'yarn.lock', '');
        for (const [file, content] of Object.entries(files)) write(folder, file, content);
        return folder;
    }

    it('for yarn 1 is yarn add --ignore-scripts', async () => {
        const classic = await run(yarnProject({ 'yarn.lock': '# yarn lockfile v1\n' }), ['--yes', '--no-wait'], { interactive: false });
        expect(classic.commands).toEqual(['yarn add --ignore-scripts @ronza.ai/react']);
        const silent = await run(yarnProject({}), ['--yes', '--no-wait'], { interactive: false, yarnVersion: null });
        expect(silent.commands).toEqual(['yarn add --ignore-scripts @ronza.ai/react']);
    });

    it('for yarn 3 and later is shown and run with the setting that switches scripts off, and the mode that skips the build', async () => {
        const expected = 'YARN_ENABLE_SCRIPTS=false yarn add --mode=skip-build @ronza.ai/react';
        const byLockfile = await run(yarnProject({ 'yarn.lock': '__metadata:\n  version: 8\n' }), ['--no-wait'], { answers: ['y', ''] });
        expect(byLockfile.exitCode, byLockfile.output).toBe(0);
        expect(byLockfile.commands).toEqual([expected]);
        // Shown whole, setting included, before the yes.
        expect(byLockfile.output).toContain(`  ${expected}`);
        expect(byLockfile.output.indexOf(`  ${expected}`)).toBeLessThan(byLockfile.output.indexOf('Make this change?'));
        const asked = await run(yarnProject({ '.yarnrc.yml': 'nodeLinker: node-modules\n' }), ['--yes', '--no-wait'], { interactive: false, yarnVersion: '3.6.4' });
        expect(asked.commands).toEqual([expected]);
        const byField = await run(yarnProject({ 'package.json': JSON.stringify({ packageManager: 'yarn@4.5.1', dependencies: { react: '18.3.1' }, devDependencies: { vite: '6.4.3' } }) }), ['--yes', '--no-wait'], { interactive: false });
        expect(byField.commands).toEqual([expected]);
    });

    it('for yarn 2 is not run: the files are changed, and the command is left to the person, with the reason', async () => {
        const yarn2Projects: Array<Record<string, string>> = [{ 'yarn.lock': '__metadata:\n  version: 4\n' }, { '.yarnrc.yml': 'nodeLinker: node-modules\n' }];
        for (const files of yarn2Projects) {
            const folder = yarnProject(files);
            const outcome = await run(folder, ['--no-wait'], { answers: ['y', ''], yarnVersion: null });
            expect(outcome.exitCode, outcome.output).toBe(0);
            expect(outcome.commands).toEqual([]);
            expect(outcome.output.indexOf('yarn 2')).toBeLessThan(outcome.output.indexOf('Make this change?'));
            expect(outcome.output).toContain('Add the package: yarn add @ronza.ai/react');
            expect(outcome.output).not.toContain('YARN_ENABLE_SCRIPTS');
            expect(readFileSync(path.join(folder, 'src/main.tsx'), 'utf8')).toContain(`<RonzaWidget agentKey="${TEST_KEY}" />`);
        }
    });
});

describe('a project inside a larger repository', () => {
    it('gets package.json and the lockfiles of every folder up to the top of the repository put back when the package manager fails', async () => {
        const repository = emptyTemporaryFolder();
        write(repository, 'package.json', '{ "name": "the-repository", "private": true }\n');
        write(repository, 'pnpm-lock.yaml', 'lockfileVersion: 9\n');
        write(repository, 'apps/package.json', '{ "name": "the-apps", "private": true }\n');
        const folder = path.join(repository, 'apps', 'site');
        cpSync(copyOfTestProject('react-vite'), folder, { recursive: true });
        rmSync(path.join(folder, 'pnpm-lock.yaml'));
        const before = snapshotOfFolder(repository);
        const outcome = await run(folder, ['--yes', '--no-wait'], {
            interactive: false,
            git: { kind: 'clean', root: repository },
            packageManager(_command, _arguments, commandFolder) {
                writeFileSync(path.join(commandFolder, 'package.json'), '{ "half": "written" }');
                writeFileSync(path.join(repository, 'apps', 'package.json'), '{ "half": "written" }');
                writeFileSync(path.join(repository, 'apps', 'pnpm-lock.yaml'), 'new here');
                writeFileSync(path.join(repository, 'pnpm-lock.yaml'), 'half written');
                writeFileSync(path.join(repository, 'package.json'), '{ "half": "written" }');
                return false;
            },
        });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.commands).toEqual(['pnpm add --ignore-scripts @ronza.ai/react']);
        expect(snapshotOfFolder(repository)).toEqual(before);
    });
});

describe('a signal while the change is being made', () => {
    it('during the package manager: it is stopped, every file is put back, the token is revoked', async () => {
        const folder = copyOfTestProject('react-vite');
        const before = snapshotOfFolder(folder);
        let stoppedByTheInstaller = false;
        const outcome = await run(folder, ['--yes', '--no-wait'], {
            interactive: false,
            async slowPackageManager({ folder: commandFolder, stopped, interrupt }) {
                writeFileSync(path.join(commandFolder, 'package.json'), '{ "half": "written" }');
                writeFileSync(path.join(commandFolder, 'package-lock.json'), '{}');
                // The signal arrives now. Its handler runs beside the package manager, which only ends when it is stopped.
                const handled = interrupt();
                await stopped;
                stoppedByTheInstaller = true;
                // What a package manager may still write on its way out.
                writeFileSync(path.join(commandFolder, 'package.json'), '{ "more": "written" }');
                void handled;
                return false;
            },
        });
        expect(stoppedByTheInstaller).toBe(true);
        expect(outcome.exitCode).toBe(130);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
        expect(outcome.output).toContain('Every file was put back as it was');
        // Nothing after the signal: no file written, no wait started.
        expect(readFileSync(path.join(folder, 'src/main.tsx'), 'utf8')).toBe(testProjectFile('react-vite', 'src/main.tsx'));
        expect(standIn.requestsTo('/v1/install/watch')).toEqual([]);
    });

    it('during the file writes: every file is put back, the new file is removed, the token is revoked', async () => {
        const folder = copyOfTestProject('nextjs');
        const before = snapshotOfFolder(folder);
        let signals = 0;
        const outcome = await run(folder, ['--yes'], {
            interactive: false,
            packageManager(_command, _arguments, commandFolder) {
                writeFileSync(path.join(commandFolder, 'package.json'), '{ "dependencies": { "@ronza.ai/react": "^0.2.0" } }');
                return true;
            },
            onWrite(file, interrupt) {
                // A signal that arrives while the files are being written is handled as soon as the writing lets go.
                if (file.endsWith('layout.tsx')) {
                    signals += 1;
                    setImmediate(() => void interrupt());
                }
            },
        });
        expect(signals).toBe(1);
        expect(outcome.exitCode).toBe(130);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
        expect(standIn.requestsTo('/v1/install/watch')).toEqual([]);
    });
});

describe('what is printed from the project and from git', () => {
    it('carries no control characters', async () => {
        const folder = copyOfTestProject('html');
        write(folder, 'index.html', testProjectFile('html', 'index.html').replace('        </main>', '        </main>\u001b[2J<!-- wiped -->'));
        write(folder, 'pa\u001b[31mrt.html', fixture('html/no-closing-body.html'));
        const outcome = await run(folder, ['--dry-run'], { git: { kind: 'changes', root: folder, entries: ['?? no\u001b]0;owned\u0007tes.txt'] }, answers: ['y'] });
        expect(outcome.exitCode).toBe(0);
        expect(outcome.output).not.toContain('\u001b');
        expect(outcome.output).not.toContain('\u0007');
        expect(outcome.output).toContain('?? no]0;ownedtes.txt');
        expect(outcome.output).toContain('         </main>[2J<!-- wiped -->');
        expect(outcome.output).toContain('  pa[31mrt.html (it has no closing body tag)');
    });
});

describe('the token and the device code', () => {
    for (const project of Object.keys(EXPECTED_AFTER)) {
        it(`are never printed in a full run on the ${project} project, whatever happens in it`, async () => {
            standIn.script.tokenAnswers = ['pending', 'slow_down'];
            standIn.script.instead['GET /v1/install/sightings'] = [{ status: 503 }];
            const secrets = [STAND_IN_TOKEN, STAND_IN_TOKEN.slice(4), STAND_IN_DEVICE_CODE];
            const done = await run(copyOfTestProject(project), [], { answers: ['y', ''] });
            expect(done.exitCode, done.output).toBe(0);
            // A run whose agent read is refused, and one whose write fails: the paths that print what went wrong.
            standIn.script.instead['GET /v1/install/agent'] = [{ status: 403, body: { error: 'No.', code: 'refused' } }];
            const refused = await run(copyOfTestProject(project), [], { answers: ['y', ''] });
            const failed = await run(copyOfTestProject(project), ['--no-wait'], { answers: ['y', ''], packageManager: () => false, writeFile: () => { throw new Error('EACCES'); } });
            for (const outcome of [done, refused, failed]) {
                expect(outcome.output).toContain('one-time code');
                for (const secret of secrets) expect(outcome.output).not.toContain(secret);
            }
            expect(refused.exitCode).toBe(1);
            expect(failed.exitCode).toBe(1);
        });
    }
});

describe('pages the installer cannot edit safely', () => {
    const ASTRO_LINE = `<script is:inline async src="https://cdn.ronza.ai/w/${TEST_KEY}.js"></script>`;
    const NOT_CHANGED = 'Not changed, add the line by hand:\n  src/layouts/Themed.astro (it has more than one closing body tag)\n  src/pages/open.astro (it has no closing body tag)';

    /** The made-up blog (five documents the installer can edit) with two more that it cannot. */
    function blogWithTwoAwkwardPages(): string {
        const folder = copyOfFixtureFolder('astro-blog');
        write(folder, 'package.json', JSON.stringify({ dependencies: { astro: '6.4.8' } }));
        write(folder, 'src/layouts/Themed.astro', fixture('astro/Layout-two-bodies.astro'));
        write(folder, 'src/pages/open.astro', '---\n---\n<html>\n    <body>\n        <h1>Closed by a component</h1>\n        <Footer />\n');
        return folder;
    }

    it('are named with the reason before the yes, and the question says how many pages get the agent', async () => {
        const folder = blogWithTwoAwkwardPages();
        const before = snapshotOfFolder(folder);
        const refused = await run(folder, [], { answers: ['n'] });
        expect(refused.questions).toEqual(['The agent would be added to 5 of 7 pages. Add it to these 5 anyway? (y/N) ']);
        const beforeTheQuestion = refused.output.slice(0, refused.output.indexOf('The agent would be added to 5 of 7 pages. Add it'));
        expect(beforeTheQuestion).toContain('src/layouts/Themed.astro (it has more than one closing body tag)');
        expect(beforeTheQuestion).toContain('src/pages/open.astro (it has no closing body tag)');
        expect(refused.exitCode).toBe(1);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });

    it('with a yes, the others are changed, and the pages left out are the last thing printed', async () => {
        const folder = blogWithTwoAwkwardPages();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output.trimEnd().endsWith(NOT_CHANGED)).toBe(true);
        // What was seen is said for what it is: the agent on some of the pages.
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed in 5 of 7 pages; the others are listed below.');
        expect(outcome.output).not.toContain('Seen on http://localhost:5173. The agent is installed.');
        const after = snapshotOfFolder(folder);
        expect(Object.keys(after).filter((file) => after[file] !== before[file]).sort()).toEqual([
            'src/components/blog/BlogIndex.astro', 'src/layouts/BlogPost.astro', 'src/pages/404.astro', 'src/pages/blog/[category].astro', 'src/pages/blog/author/[slug].astro',
        ]);
        for (const file of Object.keys(after).filter((name) => after[name] !== before[name])) expect(after[file].split(ASTRO_LINE)).toHaveLength(2);
    });

    it('with no terminal and no --yes, the run ends at the question, with the pages named', async () => {
        const folder = blogWithTwoAwkwardPages();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('The agent would be added to 5 of 7 pages.');
        expect(outcome.output).toContain('src/pages/open.astro (it has no closing body tag)');
        expect(outcome.output).toContain('--yes');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });

    it('with --yes and no terminal, the five are changed, the exit code is 0, and the list of the others comes last', async () => {
        const folder = blogWithTwoAwkwardPages();
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output.trimEnd().endsWith(NOT_CHANGED)).toBe(true);
        expect(readFileSync(path.join(folder, 'src/layouts/BlogPost.astro'), 'utf8')).toContain(ASTRO_LINE);
        expect(readFileSync(path.join(folder, 'src/layouts/Themed.astro'), 'utf8')).toBe(fixture('astro/Layout-two-bodies.astro'));
    });

    it('a dry run names them too', async () => {
        const outcome = await run(blogWithTwoAwkwardPages(), ['--dry-run'], { interactive: false });
        expect(outcome.exitCode).toBe(0);
        expect(outcome.output).toContain('src/layouts/Themed.astro (it has more than one closing body tag)');
        expect(outcome.output).toContain('5 of 7 pages');
    });

    it('when no page can be edited, the project is not recognised: the guide, the prompt, exit code 2, and each page named with its reason', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ dependencies: { astro: '6.4.8' } }));
        write(folder, 'src/layouts/Themed.astro', fixture('astro/Layout-two-bodies.astro'));
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain('src/layouts/Themed.astro: it has more than one closing body tag');
        expect(outcome.output).toContain(`${standIn.url}/docs/install/coding-assistant`);
        expect(outcome.output).toContain(STAND_IN_PROMPT);
    });

    it('holds for plain HTML pages as well', async () => {
        const folder = copyOfTestProject('html');
        write(folder, 'part.html', fixture('html/no-closing-body.html'));
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('The agent would be added to 3 of 4 pages.');
        expect(outcome.output.trimEnd().endsWith('Not changed, add the line by hand:\n  part.html (it has no closing body tag)')).toBe(true);
    });

    it('holds for Pug templates as well; a layout nobody extends and an email are named apart, as left alone', async () => {
        const folder = copyOfTestProject('express-pug');
        write(folder, 'views/print.pug', 'doctype html\nhtml\n    body: block content\n');
        write(folder, 'views/receipt.pug', 'extends print\n\nblock content\n    h1 Receipt\n');
        write(folder, 'views/old-layout.pug', 'doctype html\nhtml\n    body\n        block content\n');
        write(folder, 'views/emails/welcome.pug', 'doctype html\nhtml\n    body\n        h1 Welcome\n');
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions[0]).toBe('The agent would be added to 1 of 2 pages. Add it to these 1 anyway? (y/N) ');
        const beforeTheQuestion = outcome.output.slice(0, outcome.output.indexOf('The agent would be added to 1 of 2 pages. Add it'));
        expect(beforeTheQuestion).toContain('Left alone:\n  views/emails/welcome.pug (it is an email, not a page of the website)\n  views/old-layout.pug (no other template extends it)');
        expect(beforeTheQuestion).toContain('Not changed, because the installer cannot add the line to them safely:\n  views/print.pug (something follows body on the same line)');
        // At the end the two lists again, and the pages to do by hand last.
        expect(outcome.output.trimEnd().endsWith('Not changed, add the line by hand:\n  views/print.pug (something follows body on the same line)')).toBe(true);
        expect(outcome.output.slice(outcome.output.indexOf('Files changed:'))).toContain('Left alone:\n  views/emails/welcome.pug');
        expect(readFileSync(path.join(folder, 'views/old-layout.pug'), 'utf8')).not.toContain('script(');
    });
});

describe('what a project that is not edited is told', () => {
    it('names the framework with its phrase written whole', async () => {
        const cases: Array<[Record<string, string>, string]> = [
            [{ '@angular/core': '20.0.0' }, 'This looks like an Angular app.'],
            [{ vue: '3.5.0' }, 'This looks like a Vue app.'],
            [{ '@11ty/eleventy': '3.0.0' }, 'This looks like an Eleventy site.'],
            [{ 'ember-source': '5.0.0' }, 'This looks like an Ember app.'],
            [{ next: '14.0.0' }, 'This looks like a Next.js project without an app folder.'],
        ];
        for (const [dependencies, sentence] of cases) {
            const folder = emptyTemporaryFolder();
            write(folder, 'package.json', JSON.stringify({ dependencies }));
            const outcome = await run(folder, [], { interactive: false });
            expect(outcome.exitCode).toBe(2);
            expect(outcome.output, sentence).toContain(sentence);
            expect(outcome.output).not.toMatch(/\ba [AEIOU]/);
        }
    });

    it('React Router in framework mode: named as such, the coding-assistant guide, and no word of an index.html', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ dependencies: { react: '19.2.0', 'react-dom': '19.2.0', 'react-router': '7.9.0' }, devDependencies: { '@react-router/dev': '7.9.0', vite: '7.1.0' } }));
        write(folder, 'app/root.jsx', 'import { Outlet, Scripts } from "react-router";\n\nexport function Layout({ children }) {\n  return (\n    <html lang="en">\n      <body>\n        {children}\n        <Scripts />\n      </body>\n    </html>\n  );\n}\n\nexport default function App() {\n  return <Outlet />;\n}\n');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain('This looks like a React Router app in framework mode.');
        expect(outcome.output).toContain(`${standIn.url}/docs/install/coding-assistant`);
        expect(outcome.output).not.toContain('index.html');
        expect(outcome.output).not.toContain('React with Vite');
        expect(snapshotOfFolder(folder)).toEqual(before);
    });

    it('a Next.js project with an app folder is never told that Next.js projects are not edited: it is told the reason', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ dependencies: { next: '16.0.7', react: '19.2.0' } }));
        write(folder, 'app/layout.tsx', 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <main>{children}</main>;\n}\n');
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain('No layout file under the app folder renders the html element.');
        expect(outcome.output).not.toContain('does not edit');
        expect(outcome.output).toContain(`${standIn.url}/docs/install/nextjs`);
    });

    it('a Next.js app whose root layout is under a folder of its own is edited there', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ dependencies: { next: '16.0.7', react: '19.2.0', 'react-dom': '19.2.0' } }));
        write(folder, 'app/[locale]/layout.jsx', 'export default function LocaleLayout({ children, params }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n');
        write(folder, 'app/[locale]/page.jsx', 'export default function Page() {\n  return <h1>Home</h1>;\n}\n');
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(readFileSync(path.join(folder, 'app/[locale]/layout.jsx'), 'utf8')).toContain('<body>{children}<RonzaChat /></body>');
        expect(readFileSync(path.join(folder, 'app/[locale]/ronza-chat.jsx'), 'utf8')).toContain(`<RonzaWidget agentKey="${TEST_KEY}" />`);
    });

    it('several root layouts with no terminal: the list, nothing changed, exit code 1; in a terminal, "a" takes them all', async () => {
        function twoRootLayouts(): string {
            const folder = emptyTemporaryFolder();
            const layout = 'export default function RootLayout({ children }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n';
            write(folder, 'package.json', JSON.stringify({ dependencies: { next: '16.0.7' } }));
            write(folder, 'app/(shop)/layout.jsx', layout);
            write(folder, 'app/(admin)/layout.jsx', layout);
            return folder;
        }
        const unattended = twoRootLayouts();
        const before = snapshotOfFolder(unattended);
        const listed = await run(unattended, UNATTENDED, { interactive: false });
        expect(listed.exitCode).toBe(1);
        expect(listed.output).toContain('1. app/(admin)/layout.jsx');
        expect(listed.output).toContain('2. app/(shop)/layout.jsx');
        expect(snapshotOfFolder(unattended)).toEqual(before);

        const attended = twoRootLayouts();
        const all = await run(attended, ['--no-wait', '--no-package-install'], { answers: ['a', 'y', ''] });
        expect(all.exitCode, all.output).toBe(0);
        for (const group of ['(shop)', '(admin)']) {
            expect(readFileSync(path.join(attended, 'app', group, 'layout.jsx'), 'utf8')).toContain('<RonzaChat />');
            expect(readFileSync(path.join(attended, 'app', group, 'ronza-chat.jsx'), 'utf8')).toContain('RonzaWidget');
        }
    });

    it('a folder of generator templates is not taken for plain pages, with or without the generator\'s files', async () => {
        const jekyll = emptyTemporaryFolder();
        write(jekyll, '_config.yml', 'title: Site\n');
        write(jekyll, '_layouts/default.html', '<!doctype html>\n<html>\n  <head>\n    <title>{{ page.title }}</title>\n  </head>\n  <body>\n    {{ content }}\n  </body>\n</html>\n');
        write(jekyll, 'index.html', '---\nlayout: default\ntitle: Home\n---\n<h1>Home</h1>\n');
        const hugo = emptyTemporaryFolder();
        write(hugo, 'theme.toml', 'name = "Plain"\n');
        write(hugo, 'layouts/baseof.html', '<!doctype html>\n<html>\n<head>\n    {{ partial "head.html" . }}\n</head>\n<body>\n    {{ block "main" . }}{{ end }}\n</body>\n</html>\n');
        const unnamed = emptyTemporaryFolder();
        write(unnamed, 'templates/base.html', '<!doctype html>\n<html>\n<head></head>\n<body>\n    {% block content %}{% endblock %}\n</body>\n</html>\n');
        for (const [folder, sentence] of [[jekyll, 'This looks like a Jekyll site.'], [hugo, 'This looks like a Hugo site.'], [unnamed, 'template']]) {
            const before = snapshotOfFolder(folder);
            const outcome = await run(folder, UNATTENDED, { interactive: false });
            expect(outcome.exitCode, outcome.output).toBe(2);
            expect(outcome.output).toContain(sentence);
            expect(snapshotOfFolder(folder)).toEqual(before);
        }
    });

    it('output that a build tool wrote from pieces is not edited: the built page and the pieces stay as they are', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'built', scripts: { build: 'html-includes --src src --dest .' }, devDependencies: { 'html-includes': '^5.0.0' } }));
        write(folder, 'index.html', '<!doctype html>\n<html lang="en" amp>\n  <head>\n    <title>Built</title>\n  </head>\n  <body>\n    <h1>Built</h1>\n  </body>\n</html>\n');
        write(folder, 'src/_body.html', '  <body>\n    <h1>Built</h1>\n  </body>\n');
        write(folder, 'src/index.html', '<!doctype html>\n<html lang="en" amp>\n  ${require("./_head.html")}\n  ${require("./_body.html")}\n</html>\n');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain('This looks like a site built with html-includes.');
        expect(snapshotOfFolder(folder)).toEqual(before);
    });
});

describe('a website that changes pages without loading them again', () => {
    it('gets no warning: the agent stays on such a website', async () => {
        // The astro test project has a layout with Astro's client router; the HTML one is given swup.
        const astro = await run(copyOfTestProject('astro'), ['--no-wait'], { answers: ['y', ''] });
        expect(astro.exitCode, astro.output).toBe(0);
        const html = copyOfTestProject('html');
        write(html, 'package.json', JSON.stringify({ name: 'site', dependencies: { swup: '4.0.0' } }));
        write(html, 'index.html', testProjectFile('html', 'index.html').replace('</head>', '    <script src="https://unpkg.com/swup@4" defer></script>\n    </head>'));
        const withSwup = await run(html, UNATTENDED, { interactive: false });
        expect(withSwup.exitCode, withSwup.output).toBe(0);
        for (const outcome of [astro, withSwup]) {
            expect(outcome.output).not.toContain('changes pages without loading them again');
            expect(outcome.output).not.toContain('is lost when they follow a link');
        }
    });
});

describe('a project that already has the agent, run again', () => {
    function installed(project: string): string {
        const folder = copyOfTestProject(project);
        for (const [file, content] of Object.entries(EXPECTED_AFTER[project])) write(folder, file, content);
        return folder;
    }

    it('is not told that nothing was changed before the run is over; the same agent is named, and the end says it', async () => {
        const outcome = await run(installed('html'), [], { answers: [''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        const lines = outcome.output.split('\n');
        expect(lines).toContain('The agent is already installed in this project (about.html, index.html, pages/contact.html).');
        // Between the approval and the wait: which agent it is.
        const named = lines.indexOf('Same agent as installed: Mug helper. Checking that it loads.');
        expect(named).toBeGreaterThan(lines.findIndex((line) => line.startsWith('Waiting for you to approve')));
        expect(named).toBeLessThan(lines.indexOf('Start your website and open a page.'));
        // Nothing was changed, so the wait has no change to keep.
        expect(outcome.output).toContain('Waiting up to 10 minutes for the agent to load there. Ctrl+C stops the wait.');
        expect(outcome.output).not.toContain('keeps the change');
        // "Nothing was changed." is said once, at the end, after what was seen.
        expect(outcome.output.split('Nothing was changed.')).toHaveLength(2);
        expect(outcome.output.indexOf('Nothing was changed.')).toBeGreaterThan(outcome.output.indexOf('Seen on http://localhost:5173. The agent is installed.'));
    });

    it('is told so at once where the run ends there: with --dry-run and with --no-wait', async () => {
        for (const flag of ['--dry-run', '--no-wait']) {
            const outcome = await run(installed('html'), [flag], { interactive: false });
            expect(outcome.exitCode).toBe(0);
            expect(outcome.output).toContain('The agent is already installed in this project (about.html, index.html, pages/contact.html). Nothing was changed.');
            expect(outcome.output).not.toContain('Same agent as installed');
        }
        expect(standIn.requests).toEqual([]);
    });

    it('is never told that nothing was changed when the run goes on to replace the agent', async () => {
        const folder = copyOfTestProject('html');
        for (const [file, content] of Object.entries(EXPECTED_AFTER.html)) write(folder, file, content.split(TEST_KEY).join('pk_anotherAgent0000000000000000wXyZ'));
        const outcome = await run(folder, [], { answers: ['', 'y'] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('The agent was replaced in 3 files.');
        expect(outcome.output).not.toContain('Nothing was changed');
        expect(outcome.output).not.toContain('Same agent as installed');
        // A replacement is a change: the wait keeps it.
        expect(outcome.output).toContain('Ctrl+C stops the wait and keeps the change.');
    });

    it('keeps "and keeps the change" on the wait line after an install', async () => {
        const outcome = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('Waiting up to 10 minutes for the agent to load there. Ctrl+C stops the wait and keeps the change.');
    });

    it('says that nothing was changed when the sign-in is denied', async () => {
        standIn.script.tokenAnswers = ['denied'];
        const outcome = await run(installed('html'), [], { answers: [''] });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output.split('Nothing was changed.')).toHaveLength(2);
    });
});

describe('uncommitted changes that are the installer\'s own earlier change', () => {
    const OWN = 'The uncommitted changes in this project are the installer\'s own earlier change.';

    function installedHtml(): string {
        const folder = copyOfTestProject('html');
        for (const [file, content] of Object.entries(EXPECTED_AFTER.html)) write(folder, file, content);
        return folder;
    }

    it('are not asked about: one line says what they are, and the run goes on', async () => {
        const folder = installedHtml();
        const git: GitState = { kind: 'changes', root: folder, entries: [' M about.html', ' M index.html', ' M pages/contact.html'] };
        const outcome = await run(folder, [], { git, answers: [''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output.split(OWN)).toHaveLength(2);
        expect(outcome.questions.join('\n')).not.toContain('Do you want to continue anyway?');
        expect(outcome.output).not.toContain('This project has uncommitted changes');
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
    });

    it('do not stop a run with no terminal', async () => {
        const folder = installedHtml();
        const git: GitState = { kind: 'changes', root: folder, entries: [' M about.html', 'M  index.html', 'MM pages/contact.html'] };
        const outcome = await run(folder, [], { git, interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain(OWN);
        expect(outcome.output).not.toContain('--ignore-git-changes');
    });

    it('are asked about as before when one more file is changed, or a path cannot be told', async () => {
        const folder = installedHtml();
        for (const extra of ['?? notes.txt', ' M styles.css', '?? drafts/', 'R  old.html -> index.html', ' M "pages/caf\\303\\251.html"']) {
            const git: GitState = { kind: 'changes', root: folder, entries: [' M about.html', ' M index.html', ' M pages/contact.html', extra] };
            const asked = await run(folder, ['--dry-run'], { git, answers: ['y'] });
            expect(asked.questions, extra).toEqual(['Do you want to continue anyway? (y/N) ']);
            expect(asked.output).not.toContain(OWN);
            const stopped = await run(folder, ['--dry-run'], { git, interactive: false });
            expect(stopped.exitCode, extra).toBe(1);
            expect(stopped.output).toContain('--ignore-git-changes');
        }
    });

    it('are asked about in a project that does not have the agent yet', async () => {
        const folder = copyOfTestProject('html');
        const git: GitState = { kind: 'changes', root: folder, entries: [' M index.html'] };
        const outcome = await run(folder, ['--dry-run'], { git, answers: ['y'] });
        expect(outcome.questions).toEqual(['Do you want to continue anyway? (y/N) ']);
        expect(outcome.output).not.toContain(OWN);
    });

    it('are told from the paths of a project that sits in a folder of its repository', async () => {
        const repository = emptyTemporaryFolder();
        const folder = path.join(repository, 'apps', 'site');
        cpSync(installedHtml(), folder, { recursive: true });
        const own: GitState = { kind: 'changes', root: repository, entries: [' M apps/site/index.html', ' M apps/site/about.html'] };
        expect((await run(folder, ['--no-wait'], { git: own, interactive: false })).output).toContain(OWN);
    });

    describe('in a project that uses the package', () => {
        const ADDS_THE_PACKAGE = [
            'diff --git a/package.json b/package.json',
            'index 1111111..2222222 100644',
            '--- a/package.json',
            '+++ b/package.json',
            '@@ -12,7 +12,8 @@',
            '     "dependencies": {',
            '+        "@ronza.ai/react": "^0.2.0",',
            '         "react": "18.3.1",',
            '-        "react-dom": "18.3.1"',
            '+        "react-dom": "18.3.1",',
            '+        "@ronza.ai/web": "^0.2.0"',
            '     },',
            '',
        ].join('\n');

        function installedReact(): string {
            const folder = copyOfTestProject('react-vite');
            write(folder, 'src/main.tsx', EXPECTED_AFTER['react-vite']['src/main.tsx']);
            return folder;
        }
        function installedNext(): string {
            const folder = copyOfTestProject('nextjs');
            for (const [file, content] of Object.entries(EXPECTED_AFTER.nextjs)) write(folder, file, content);
            return folder;
        }

        it('count package.json and the lockfile when package.json gained nothing but the package', async () => {
            const react = installedReact();
            const git: GitState = { kind: 'changes', root: react, entries: [' M package.json', ' M pnpm-lock.yaml', ' M src/main.tsx'] };
            const outcome = await run(react, [], { git, gitDiffs: { 'package.json': ADDS_THE_PACKAGE }, interactive: false });
            expect(outcome.exitCode, outcome.output).toBe(0);
            expect(outcome.output).toContain(OWN);
            // The layout that renders the component and the new component file are both the installer's.
            const next = installedNext();
            const nextGit: GitState = { kind: 'changes', root: next, entries: [' M app/layout.tsx', '?? app/ronza-chat.tsx', ' M package.json', ' M pnpm-lock.yaml'] };
            expect((await run(next, ['--no-wait'], { git: nextGit, gitDiffs: { 'package.json': ADDS_THE_PACKAGE }, interactive: false })).output).toContain(OWN);
        });

        it('do not count package.json when it changed in any other way, or when its diff cannot be read', async () => {
            const react = installedReact();
            const git: GitState = { kind: 'changes', root: react, entries: [' M package.json', ' M pnpm-lock.yaml', ' M src/main.tsx'] };
            const otherDependency = ADDS_THE_PACKAGE.replace('+        "@ronza.ai/web": "^0.2.0"', '+        "left-pad": "1.3.0"');
            const scriptChanged = `${ADDS_THE_PACKAGE}@@ -5,3 +5,3 @@\n-        "build": "tsc -b && vite build",\n+        "build": "vite build",\n`;
            const notOnlyThePackage: Array<Record<string, string>> = [{ 'package.json': otherDependency }, { 'package.json': scriptChanged }, {}];
            for (const gitDiffs of notOnlyThePackage) {
                const outcome = await run(react, [], { git, gitDiffs, interactive: false });
                expect(outcome.exitCode).toBe(1);
                expect(outcome.output).not.toContain(OWN);
                expect(outcome.output).toContain('--ignore-git-changes');
            }
            // A lockfile changed on its own is nobody the installer knows.
            const lockOnly: GitState = { kind: 'changes', root: react, entries: [' M pnpm-lock.yaml', ' M src/main.tsx'] };
            expect((await run(react, [], { git: lockOnly, gitDiffs: { 'package.json': ADDS_THE_PACKAGE }, interactive: false })).exitCode).toBe(1);
        });
    });
});

describe('the Next.js component, for every visitor', () => {
    it('is the last child of body when the children are rendered inside a condition', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ dependencies: { next: '16.0.7', react: '19.2.0', 'react-dom': '19.2.0' } }));
        write(folder, 'app/layout.jsx', fixture('next/layout-condition.jsx'));
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        const layout = readFileSync(path.join(folder, 'app/layout.jsx'), 'utf8');
        expect(layout).toContain('        {session ? <SignedInShell>{children}</SignedInShell> : children}\n        <RonzaChat />\n      </body>');
        expect(layout.match(/<RonzaChat \/>/g)).toHaveLength(1);
    });

    it('is refused, with the layout named, when the body is not written in the root layout', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ dependencies: { next: '16.0.7' } }));
        write(folder, 'app/layout.jsx', 'import { Document } from "./document";\n\nexport default function RootLayout({ children }) {\n  return <html lang="en"><Document>{children}</Document></html>;\n}\n');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain('app/layout.jsx renders no body element of its own: the body comes from another component.');
        expect(snapshotOfFolder(folder)).toEqual(before);
    });
});

describe('a folder below the project that is a project of another kind', () => {
    it('is named in the plan and again at the end, and its pages are not changed', async () => {
        const folder = copyOfTestProject('html');
        write(folder, 'admin/package.json', JSON.stringify({ name: 'admin', dependencies: { '@angular/core': '^17.2.0' } }));
        write(folder, 'admin/src/index.html', '<!doctype html>\n<html lang="en">\n  <head>\n    <base href="/">\n  </head>\n  <body>\n    <app-root></app-root>\n  </body>\n</html>\n');
        write(folder, 'styles/package.json', JSON.stringify({ name: 'styles', devDependencies: { sass: '^1.71.1' } }));
        write(folder, 'styles/preview.html', '<!doctype html>\n<html>\n<body>\n<h1>Preview</h1>\n</body>\n</html>\n');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        const named = `Separate projects, not changed:\n  admin: it is a separate Angular app; see ${standIn.url}/docs/install/angular`;
        expect(outcome.output.split(named)).toHaveLength(3);
        expect(outcome.output.indexOf(named)).toBeLessThan(outcome.output.indexOf('Make this change?'));
        expect(outcome.output.lastIndexOf(named)).toBeGreaterThan(outcome.output.indexOf('Files changed:'));
        // A separate project does not make this one a partial install: the question is the plain one.
        expect(outcome.questions[0]).toBe('Make this change? (y/N) ');
        const after = snapshotOfFolder(folder);
        expect(after['admin/src/index.html']).toBe(before['admin/src/index.html']);
        expect(after['styles/preview.html']).toContain(TEST_LINE);
    });
});

const SENSITIVE_HEADING = (count: number) => `Left alone: sign-in, payment and administrator pages (${count}). A chat agent's script should not run on pages that show passwords, payment details or other people's data. Add the line to one of them by hand if you want the agent there.`;
const LIST_PAGES_HINT = 'Run again with --list-pages to print every page.';

function changedFiles(before: Record<string, string>, after: Record<string, string>): string[] {
    return Object.keys(after).filter((file) => after[file] !== before[file]).sort();
}

describe('a large Express and Pug website whose pages share a partial', () => {
    const PUG_LINE = `script(async src="https://cdn.ronza.ai/w/${TEST_KEY}.js")`;
    const ASK_LANDING = `Add it to ${LARGE_PUG_PROJECT.landingPartial} as well, for those 3 pages? (y/N) `;
    const COVERS = `The line goes into ${LARGE_PUG_PROJECT.mainPartial}, which 30 of your 43 pages include.`;

    function largeProject(): string {
        const folder = emptyTemporaryFolder();
        writeLargePugProject(folder);
        return folder;
    }

    it('gets one edit, in the partial; the plan says what that covers, lists the rest in groups, and asks about the other partial', async () => {
        const folder = largeProject();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--no-wait'], { answers: ['n', 'y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions.slice(0, 2)).toEqual([ASK_LANDING, 'Make this change? (y/N) ']);
        const plan = outcome.output.slice(0, outcome.output.indexOf('Make this change? (y/N) '));
        expect(plan).toContain(COVERS);
        expect(plan).toContain(`  3 pages include ${LARGE_PUG_PROJECT.landingPartial}:\n    views/campaign/offer-1.pug\n    views/campaign/offer-2.pug\n    views/campaign/offer-3.pug`);
        expect(plan).toContain('  6 pages include no shared partial, and are left for you to decide:\n    views/404.pug\n    views/app/screen-1.pug\n    views/app/screen-2.pug\n    views/app/screen-3.pug\n    views/app/screen-4.pug\n    and 1 more');
        expect(plan).toContain('Left alone:\n  views/emails/welcome.pug (it is an email, not a page of the website)\n  views/frontend/widget_iframe.pug (it is shown inside another page)');
        // One diff, of one file: no page is listed line by line.
        expect(plan.match(/^\+\+\+ b\//gm)).toHaveLength(1);
        expect(plan).toContain(`+++ b/${LARGE_PUG_PROJECT.mainPartial}`);
        expect(plan).not.toContain('views/frontend/page-01.pug');

        const after = snapshotOfFolder(folder);
        expect(changedFiles(before, after)).toEqual([LARGE_PUG_PROJECT.mainPartial]);
        expect(after[LARGE_PUG_PROJECT.mainPartial]).toBe(`script(src="/js/vendor.js")\nscript(src="/js/site.js")\n${PUG_LINE}\n`);
        // The end says again what is not covered.
        const closing = outcome.output.slice(outcome.output.indexOf('Files changed:'));
        expect(closing).toContain(`  3 pages include ${LARGE_PUG_PROJECT.landingPartial}:`);
        expect(closing).toContain('  6 pages include no shared partial, and are left for you to decide:');
    });

    it('leaves sign-in and administrator pages alone under a heading of their own, and never offers a partial that mostly such pages include', async () => {
        const folder = largeProject();
        const outcome = await run(folder, ['--no-wait'], { answers: ['n', 'y', ''] });
        const plan = outcome.output.slice(0, outcome.output.indexOf('Make this change? (y/N) '));
        const heading = `${SENSITIVE_HEADING(4)}\n  views/admin/admin-1.pug (its name says administrator)\n  views/admin/admin-2.pug (its name says administrator)\n  views/frontend/login.pug (its name says sign-in)\n  views/frontend/reset.pug (it has a password field)`;
        expect(plan).toContain(heading);
        expect(outcome.output.split(heading)).toHaveLength(3);
        // The partial of the administrator's pages, and the one whose own name says it is the signed-in app's, are not offered.
        expect(outcome.output).not.toContain(LARGE_PUG_PROJECT.adminPartial);
        expect(outcome.output).not.toContain(LARGE_PUG_PROJECT.appPartial);
        // A sign-up page shares the main partial: the plan says that the line reaches it.
        expect(plan).toContain(`${COVERS}\n1 of the 30 pages that include it is a sign-in or payment page: views/frontend/signup.pug. The line will be on that page too, because it shares this file. To keep it off that page, add the line page by page instead.`);
    });

    it('adds the line to another partial too when the person says yes for that group', async () => {
        const folder = largeProject();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', 'y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(changedFiles(before, snapshotOfFolder(folder))).toEqual([LARGE_PUG_PROJECT.mainPartial, LARGE_PUG_PROJECT.landingPartial]);
        const closing = outcome.output.slice(outcome.output.indexOf('Files changed:'));
        expect(closing).not.toContain(`pages include ${LARGE_PUG_PROJECT.landingPartial}`);
        expect(closing).toContain('  6 pages include no shared partial, and are left for you to decide:');
    });

    it('with no terminal, changes the main partial only and lists the groups; --yes does not answer for the other groups', async () => {
        const folder = largeProject();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions).toEqual([]);
        expect(changedFiles(before, snapshotOfFolder(folder))).toEqual([LARGE_PUG_PROJECT.mainPartial]);
        expect(outcome.output).toContain(`  3 pages include ${LARGE_PUG_PROJECT.landingPartial}:`);
        expect(outcome.output).toContain(SENSITIVE_HEADING(4));
        const stopped = await run(largeProject(), [], { interactive: false });
        expect(stopped.exitCode).toBe(1);
        expect(stopped.output).toContain(COVERS);
    });

    it('with --include-sensitive-pages treats every page alike: the other partials are asked about, and nothing is set apart', async () => {
        const folder = largeProject();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--no-wait', '--include-sensitive-pages'], { answers: ['n', 'n', 'y', 'y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions.slice(0, 4)).toEqual([
            `Add it to ${LARGE_PUG_PROJECT.appPartial} as well, for those 5 pages? (y/N) `,
            ASK_LANDING,
            `Add it to ${LARGE_PUG_PROJECT.adminPartial} as well, for those 2 pages? (y/N) `,
            'Make this change? (y/N) ',
        ]);
        expect(outcome.output).not.toContain('Left alone: sign-in');
        expect(outcome.output).not.toContain('is a sign-in or payment page');
        expect(changedFiles(before, snapshotOfFolder(folder))).toEqual([LARGE_PUG_PROJECT.adminPartial, LARGE_PUG_PROJECT.mainPartial]);
    });

    it('the test project of that shape gets the one line in its partial, and its other pages are named', async () => {
        const folder = copyOfTestProject('express-pug-partials');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(changedFiles(before, snapshotOfFolder(folder))).toEqual(['views/common/frontend_scripts.pug']);
        expect(readFileSync(path.join(folder, 'views/common/frontend_scripts.pug'), 'utf8')).toBe(`script(src="/js/site.js")\n${PUG_LINE}\n`);
        expect(outcome.output).toContain('The line goes into views/common/frontend_scripts.pug, which 6 of your 9 pages include.');
        // The account pages hold no password or payment field: they are ordinary pages, left for the person because
        // the partial they share is the signed-in app's by its name.
        expect(outcome.output).toContain('  3 pages include no shared partial, and are left for you to decide:\n    views/account/index.pug\n    views/account/settings.pug\n    views/status.pug');
        expect(outcome.output).not.toContain('Left alone: sign-in');
        expect(outcome.output).not.toContain('views/common/backend_scripts.pug');
    });

    it('names only the first five pages of a long group, counts the rest, and says how to see them all', async () => {
        const folder = largeProject();
        for (let index = 6; index <= 12; index += 1) write(folder, `views/campaign/offer-${String(index).padStart(2, '0')}.pug`, pugPage(`Offer ${index}`, ['include ../common/v3/landing_scripts']));
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.output).toContain(`  10 pages include ${LARGE_PUG_PROJECT.landingPartial}:\n    views/campaign/offer-06.pug\n    views/campaign/offer-07.pug\n    views/campaign/offer-08.pug\n    views/campaign/offer-09.pug\n    views/campaign/offer-1.pug\n    and 5 more`);
        expect(outcome.output).toContain(LIST_PAGES_HINT);
    });
});

describe('sign-in, payment and administrator pages of the other kinds of project', () => {
    const PAGE = '<!doctype html>\n<html>\n<body>\n<h1>Page</h1>\n</body>\n</html>\n';

    it('plain HTML: are never changed with no terminal, are named under their heading, and are changed with --include-sensitive-pages', async () => {
        const folder = copyOfTestProject('html');
        for (const file of ['login.html', 'admin/index.html', 'checkout/card.html']) write(folder, file, PAGE);
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(changedFiles(before, snapshotOfFolder(folder))).toEqual(['about.html', 'index.html', 'pages/contact.html']);
        const heading = `${SENSITIVE_HEADING(3)}\n  admin/index.html (its name says administrator)\n  checkout/card.html (its name says checkout)\n  login.html (its name says sign-in)`;
        expect(outcome.output.split(heading)).toHaveLength(3);
        // Leaving them alone is not a partial install: nothing is said of "3 of 6 pages".
        expect(outcome.output).not.toContain('of 6 pages');

        const all = copyOfTestProject('html');
        for (const file of ['login.html', 'admin/index.html', 'checkout/card.html']) write(all, file, PAGE);
        const withFlag = await run(all, [...UNATTENDED, '--include-sensitive-pages'], { interactive: false });
        expect(withFlag.exitCode, withFlag.output).toBe(0);
        expect(readFileSync(path.join(all, 'login.html'), 'utf8')).toContain(TEST_LINE);
        expect(withFlag.output).not.toContain('Left alone: sign-in');
    });

    it('plain HTML: names five of many and counts the rest', async () => {
        const folder = copyOfTestProject('html');
        for (let index = 1; index <= 8; index += 1) write(folder, `admin/screen-${index}.html`, PAGE);
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.output).toContain(`${SENSITIVE_HEADING(8)}\n  admin/screen-1.html (its name says administrator)\n  admin/screen-2.html (its name says administrator)\n  admin/screen-3.html (its name says administrator)\n  admin/screen-4.html (its name says administrator)\n  admin/screen-5.html (its name says administrator)\n  and 3 more`);
        expect(outcome.output).toContain(LIST_PAGES_HINT);
    });

    it('a project with nothing but such pages is not changed, and is told about the flag', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'login.html', PAGE);
        write(folder, 'admin/index.html', PAGE);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain('The only pages here are sign-in, payment or administrator pages (admin/index.html: its name says administrator; login.html: its name says sign-in), which the installer leaves alone. To add the line to them, run again with --include-sensitive-pages.');
    });

    it('Astro: a layout that a sign-up page uses is changed and the plan says so', async () => {
        const folder = copyOfTestProject('astro');
        const layouts = Object.keys(snapshotOfFolder(folder)).filter((file) => file.startsWith('src/layouts/') && file.endsWith('.astro'));
        expect(layouts.length).toBeGreaterThan(0);
        const layoutName = path.basename(layouts[0]);
        write(folder, 'src/pages/signup.astro', `---\nimport Layout from '../layouts/${layoutName}';\n---\n<Layout><h1>Sign up</h1></Layout>\n`);
        write(folder, 'src/pages/login.astro', '---\n---\n<html>\n    <body>\n        <h1>Log in</h1>\n    </body>\n</html>\n');
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.output).toMatch(new RegExp(`1 of the \\d+ pages that use ${layouts[0].replace(/[.]/g, '\\.')} is a sign-in or payment page: src/pages/signup\\.astro\\. The line will be on that page too, because it shares this file\\.`));
        expect(outcome.output).toContain(`${SENSITIVE_HEADING(1)}\n  src/pages/login.astro (its name says sign-in)`);
    });

    it('Next.js and React: the plan says that the agent will be on such screens too, and how to keep it off one', async () => {
        const next = copyOfTestProject('nextjs');
        for (const route of ['(auth)/login', 'dashboard/billing', 'admin/users', 'admin/invoices', 'checkout', 'blog']) write(next, `app/${route}/page.tsx`, 'export default function Page() {\n    return <h1>Page</h1>;\n}\n');
        const outcome = await run(next, ['--dry-run'], { interactive: false });
        const sentence = 'This app also has sign-in, payment or administrator screens (app/(auth)/login/page.tsx, app/admin/invoices/page.tsx, app/admin/users/page.tsx and 1 more). The agent is rendered once for the whole app, so it will be on them too. To keep its launcher off a screen, call Ronza(\'hide\') there, or render the agent only in the public part of the app.';
        expect(outcome.output).toContain(sentence);
        expect(outcome.output.indexOf(sentence)).toBeLessThan(outcome.output.indexOf('Dry run: nothing was changed.'));
        const plain = await run(copyOfTestProject('nextjs'), ['--dry-run'], { interactive: false });
        expect(plain.output).not.toContain('This app also has');
        const react = copyOfTestProject('react-vite');
        write(react, 'src/pages/Checkout.tsx', 'export function Checkout() {\n    return <h1>Checkout</h1>;\n}\n');
        write(react, 'src/components/ui/card.tsx', 'export function Card() {\n    return <div />;\n}\n');
        const reactOutcome = await run(react, ['--dry-run'], { interactive: false });
        expect(reactOutcome.output).toContain('This app also has sign-in, payment or administrator screens (src/pages/Checkout.tsx). The agent is rendered once');
    });
});

describe('pages that a documentation generator wrote', () => {
    const generated = (title: string) => `<!DOCTYPE html>\n<html lang="en">\n<head>\n    <title>${title}</title>\n</head>\n<body>\n    <h1>${title}</h1>\n    <footer>Documentation generated by <a href="https://github.com/jsdoc3/jsdoc">JSDoc 4.0.3</a></footer>\n</body>\n</html>\n`;

    it('alone in a project: the project is not recognised, and the generator is named', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'library', devDependencies: { jsdoc: '^4.0.3' } }));
        for (const name of ['index', 'global', 'module-add']) write(folder, `docs/${name}.html`, generated(name));
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain('Every page here was written by JSDoc (3 pages), not by hand: change the generator\'s template instead.');
        expect(snapshotOfFolder(folder)).toEqual(before);
    });

    it('beside hand-written pages: left out and named as one group, before the yes and at the end', async () => {
        const folder = copyOfTestProject('html');
        for (const name of ['index', 'global', 'module-add', 'module-b', 'module-c', 'module-d', 'module-e']) write(folder, `docs/${name}.html`, generated(name));
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        const group = 'Not changed: 7 pages written by JSDoc. Change the generator\'s template instead.\n  docs/global.html\n  docs/index.html\n  docs/module-add.html\n  docs/module-b.html\n  docs/module-c.html\n  and 2 more';
        expect(outcome.output.split(group)).toHaveLength(3);
        expect(changedFiles(before, snapshotOfFolder(folder))).toEqual(['about.html', 'index.html', 'pages/contact.html']);
    });
});

describe('an Express and Pug project beside a separate front end', () => {
    const ASK = 'Add the agent to the Pug templates here anyway? (y/N) ';

    function serverBesideAnApp(): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'shop-server', dependencies: { express: '^4.22.1', pug: '^3.0.3' } }));
        write(folder, 'server.js', 'const express = require("express");\nconst app = express();\napp.set("view engine", "pug");\n');
        write(folder, 'views/promotion.pug', 'doctype html\nhtml\n  head\n    title Promotion\n  body\n    h1 Promotion\n');
        write(folder, 'frontend/package.json', JSON.stringify({ name: 'frontend', dependencies: { '@angular/core': '^20.0.0' } }));
        write(folder, 'frontend/src/index.html', '<!doctype html>\n<html lang="en">\n<body>\n  <app-root></app-root>\n</body>\n</html>\n');
        return folder;
    }

    it('names the separate project, says the website may be that one, and asks before anything else; the answer is no unless it is a yes', async () => {
        const folder = serverBesideAnApp();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--no-wait', '--yes'], { answers: [''] });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.questions).toEqual([ASK]);
        const said = outcome.output.slice(0, outcome.output.indexOf(ASK));
        expect(said).toContain(`Separate projects, not changed:\n  frontend: it is a separate Angular app; see ${standIn.url}/docs/install/angular`);
        expect(outcome.output).not.toContain('run the installer in');
        expect(said).toContain('This project has 1 Pug template, and frontend is a separate Angular app. The website may be that project and not these templates.');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });

    it('goes on after a yes, and with no terminal changes nothing', async () => {
        const folder = serverBesideAnApp();
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', 'y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions.slice(0, 2)).toEqual([ASK, 'Make this change? (y/N) ']);
        expect(readFileSync(path.join(folder, 'views/promotion.pug'), 'utf8')).toContain('cdn.ronza.ai/w/');
        expect(readFileSync(path.join(folder, 'frontend/src/index.html'), 'utf8')).not.toContain('cdn.ronza.ai');

        const unattended = serverBesideAnApp();
        const before = snapshotOfFolder(unattended);
        const stopped = await run(unattended, UNATTENDED, { interactive: false });
        expect(stopped.exitCode).toBe(1);
        expect(stopped.output).toContain(`Nothing was changed, because there is no terminal to ask in. For frontend, see ${standIn.url}/docs/install/angular; or run the installer here in a terminal.`);
        expect(snapshotOfFolder(unattended)).toEqual(before);
    });

    it('with more templates than three, the separate project is named and the usual question is the only one', async () => {
        const folder = copyOfTestProject('express-pug');
        write(folder, 'views/contact.pug', 'extends layout\n\nblock content\n    h1 Contact\n');
        write(folder, 'frontend/package.json', JSON.stringify({ name: 'frontend', dependencies: { '@angular/core': '^20.0.0' } }));
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions[0]).toBe('Make this change? (y/N) ');
        expect(outcome.output).toContain(`Separate projects, not changed:\n  frontend: it is a separate Angular app; see ${standIn.url}/docs/install/angular`);
    });
});

describe('a project that is not a website, or whose pages a server renders', () => {
    it('is named, not edited, and never signed in for', async () => {
        const electron = emptyTemporaryFolder();
        write(electron, 'package.json', JSON.stringify({ name: 'desk', main: 'main.js', devDependencies: { electron: '33.0.0' } }));
        write(electron, 'main.js', 'const { app, BrowserWindow } = require("electron");\n');
        write(electron, 'index.html', '<!doctype html>\n<html>\n<body>\n</body>\n</html>\n');
        const before = snapshotOfFolder(electron);
        const outcome = await run(electron, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain('This looks like an Electron app, not a website. The installer adds the agent to a website\'s pages, and does not edit this project.');
        expect(snapshotOfFolder(electron)).toEqual(before);

        const forum = emptyTemporaryFolder();
        write(forum, 'package.json', JSON.stringify({ name: 'forum', dependencies: { 'ejs-mate': '2.3.0', express: '4.16.0' } }));
        write(forum, 'views/layout.html', '<!DOCTYPE html>\n<html>\n<body>\n  <%- body %>\n</body>\n</html>\n');
        write(forum, 'public/card.html', '<!doctype html><html><body>\n<div id="card"></div>\n</body></html>\n');
        const forumBefore = snapshotOfFolder(forum);
        const forumOutcome = await run(forum, UNATTENDED, { interactive: false });
        expect(forumOutcome.exitCode).toBe(2);
        expect(forumOutcome.output).toContain('This looks like an Express app with EJS templates. This version of the installer does not edit projects of that kind.');
        expect(forumOutcome.output).toContain(`${standIn.url}/docs/install/coding-assistant`);
        expect(snapshotOfFolder(forum)).toEqual(forumBefore);
        expect(standIn.requests.filter((request) => !request.path.startsWith('/docs/'))).toEqual([]);
    });
});

describe('a separate project in a folder below', () => {
    const PAGE = '<!doctype html>\n<html>\n<body>\n<h1>Page</h1>\n</body>\n</html>\n';

    it('is told to run the installer there only when the installer edits that kind; otherwise it is sent to its guide', async () => {
        const folder = copyOfTestProject('html');
        write(folder, 'shop/package.json', JSON.stringify({ name: 'shop', dependencies: { react: '19.0.0' }, devDependencies: { vite: '7.0.0' } }));
        write(folder, 'shop/index.html', '<!doctype html>\n<html>\n<body>\n<div id="root"></div>\n<script type="module" src="/src/main.jsx"></script>\n</body>\n</html>\n');
        write(folder, 'blog/package.json', JSON.stringify({ name: 'blog', devDependencies: { '@11ty/eleventy': '3.0.0' } }));
        write(folder, 'blog/index.html', PAGE);
        write(folder, 'desk/package.json', JSON.stringify({ name: 'desk', devDependencies: { electron: '33.0.0' } }));
        write(folder, 'desk/index.html', PAGE);
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.output).toContain([
            'Separate projects, not changed:',
            `  blog: it is a separate Eleventy site; see ${standIn.url}/docs/install/coding-assistant`,
            '  desk: it is a separate Electron app, not a website.',
            '  shop: a separate React app built with Vite; run the installer in that folder.',
        ].join('\n'));
    });
});

describe('a page judged by what it is', () => {
    it('a home page that holds the sign-in form is named in the plan with the reason, and not changed', async () => {
        const folder = copyOfTestProject('express-pug');
        write(folder, 'views/welcome.pug', 'html\n  body\n    h1 Welcome\n    form(action="/login", method="post")\n      input(type="password", name="password")\n');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output.split(`${SENSITIVE_HEADING(1)}\n  views/welcome.pug (it has a password field)`)).toHaveLength(3);
        expect(changedFiles(before, snapshotOfFolder(folder))).toEqual(['views/layout.pug']);
    });

    it('a layout whose body tag runs over several lines carries the website: one plain question, nothing left out', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        write(folder, 'views/layout.pug', 'doctype html\nhtml\n  head\n    title Site\n  body(\n    class="site"\n    data-theme="light"\n  )\n    block content\n');
        for (const name of ['home', 'pricing', 'contact', 'blog', 'about']) write(folder, `views/${name}.pug`, `extends layout\n\nblock content\n  h1 ${name}\n`);
        for (const name of ['404', '500', '503']) write(folder, `views/${name}.pug`, 'doctype html\nhtml\n  head\n    title Error\n  body\n    h1 Something went wrong\n');
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions[0]).toBe('Make this change? (y/N) ');
        expect(outcome.output).not.toContain('of 4 pages');
        expect(readFileSync(path.join(folder, 'views/layout.pug'), 'utf8')).toMatch(/ {2}\)\n {4}block content\n {4}script\(async src="[^"]+"\)\n$/);
    });
});

describe('a layout that holds a sign-in form', () => {
    const ASK = 'Add the agent to a layout that holds a sign-in form? (y/N) ';
    const SAID = 'Every page of this website has a sign-in form, in views/layout.pug (it has a password field). The line goes into that file, so the agent will be on pages that show that form.';
    const HOW_TO_GO_ON = 'Run again with --include-sensitive-pages to add it.';

    function websiteWithALoginBox(): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        write(folder, 'views/layout.pug', 'doctype html\nhtml\n  head\n    title Site\n  body\n    header\n      a(href="/") Home\n      form.login-box(action="/login", method="post")\n        input(type="email", name="email")\n        input(type="password", name="password")\n        button Log in\n    block content\n');
        for (const name of ['home', 'pricing', 'contact', 'blog', 'about']) write(folder, `views/${name}.pug`, `extends layout\n\nblock content\n  h1 ${name}\n`);
        return folder;
    }

    it('is asked about in its own words, after the plan said so before the diff; a yes makes the change', async () => {
        const folder = websiteWithALoginBox();
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions[0]).toBe(ASK);
        expect(outcome.questions).not.toContain('Make this change? (y/N) ');
        expect(outcome.output.indexOf(SAID)).toBeGreaterThan(-1);
        expect(outcome.output.indexOf(SAID)).toBeLessThan(outcome.output.indexOf('The change ('));
        expect(outcome.output).not.toContain('The only pages here');
        expect(readFileSync(path.join(folder, 'views/layout.pug'), 'utf8')).toContain('cdn.ronza.ai/w/');
    });

    it('is not changed unless the answer is a yes', async () => {
        const folder = websiteWithALoginBox();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--no-wait'], { answers: [''] });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.questions).toEqual([ASK]);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });

    it('with no terminal, or with --yes alone, is not changed: the plan is printed and the last line says how to go on', async () => {
        for (const [args, interactive] of [[[], false], [UNATTENDED, false], [['--yes', '--no-wait'], true]] as Array<[string[], boolean]>) {
            const folder = websiteWithALoginBox();
            const before = snapshotOfFolder(folder);
            const outcome = await run(folder, args, { interactive });
            expect(outcome.exitCode, args.join(' ')).toBe(1);
            expect(outcome.questions).toEqual([]);
            expect(outcome.output).toContain(SAID);
            expect(outcome.output).toContain('+++ b/views/layout.pug');
            expect(outcome.output.trimEnd().split('\n').pop()).toBe(HOW_TO_GO_ON);
            expect(snapshotOfFolder(folder)).toEqual(before);
            expect(standIn.requests).toEqual([]);
        }
    });

    it('with --include-sensitive-pages is changed without that question, and nothing is said about the form', async () => {
        const folder = websiteWithALoginBox();
        const outcome = await run(folder, [...UNATTENDED, '--include-sensitive-pages'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).not.toContain('sign-in form');
        expect(readFileSync(path.join(folder, 'views/layout.pug'), 'utf8')).toContain('cdn.ronza.ai/w/');
        const asked = await run(websiteWithALoginBox(), ['--no-wait', '--include-sensitive-pages'], { answers: ['y', ''] });
        expect(asked.questions[0]).toBe('Make this change? (y/N) ');
    });

    it('beside a login page of its own: the layout is asked about, and the page is left alone and named', async () => {
        const folder = websiteWithALoginBox();
        write(folder, 'views/login.pug', pugPage('Log in', ['input(type="password" name="password")']));
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions[0]).toBe(ASK);
        expect(outcome.output).toContain(`${SENSITIVE_HEADING(1)}\n  views/login.pug (its name says sign-in)`);
        expect(changedFiles(before, snapshotOfFolder(folder))).toEqual(['views/layout.pug']);
    });

    it('with a payment form or a one-time code form has those words, and a partial is called a partial', async () => {
        const shop = copyOfTestProject('astro');
        const layout = 'src/layouts/Layout.astro';
        write(shop, layout, testProjectFile('astro', layout).replace('<slot />', '<form><input autocomplete="cc-number" /></form>\n        <slot />'));
        const payment = await run(shop, ['--no-wait'], { answers: [''] });
        expect(payment.output).toContain(`has a payment form, in ${layout} (it has a payment card field). The line goes into that file, so the agent will be on pages that show that form.`);
        expect(payment.questions).toEqual(['Add the agent to a layout that holds a payment form? (y/N) ']);

        const large = emptyTemporaryFolder();
        writeLargePugProject(large);
        write(large, LARGE_PUG_PROJECT.mainPartial, 'form.code\n    input(autocomplete="one-time-code")\nscript(src="/js/site.js")\n');
        const code = await run(large, ['--no-wait'], { answers: ['n', ''] });
        expect(code.output).toContain(`has a one-time code form, in ${LARGE_PUG_PROJECT.mainPartial} (it has a one-time-code field).`);
        expect(code.questions[1]).toBe('Add the agent to a partial that holds a one-time code form? (y/N) ');
        expect(code.exitCode).toBe(1);
    });
});

describe('every list of the plan that is cut', () => {
    it('is followed by the line about --list-pages: the pages a few sign-in pages share a file with, too', async () => {
        const folder = copyOfTestProject('express-pug');
        for (const name of ['login', 'logout', 'signup', 'register', 'admin', 'checkout', 'otp']) write(folder, `views/${name}.pug`, 'extends layout\n\nblock content\n    h1 Screen\n');
        for (let index = 1; index <= 12; index += 1) write(folder, `views/page-${index}.pug`, 'extends layout\n\nblock content\n    h1 Page\n');
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.output).toContain('7 of the 21 pages that use views/layout.pug are sign-in or payment pages: views/admin.pug, views/checkout.pug, views/login.pug, views/logout.pug, views/otp.pug and 2 more.');
        expect(outcome.output.split(LIST_PAGES_HINT)).toHaveLength(2);
        const listed = await run(folder, ['--list-pages'], { interactive: false });
        expect(listed.output).toContain('Sign-in or payment pages that share views/layout.pug, and get the line with it (7):\n  views/admin.pug (its name says administrator)');
        expect(listed.output).toContain('  views/signup.pug (its name says sign-in)');
    });

    it('holds for a project in which no page can be changed: the reasons are cut, and --list-pages prints them all', async () => {
        const folder = emptyTemporaryFolder();
        for (let index = 1; index <= 12; index += 1) {
            const name = String(index).padStart(2, '0');
            write(folder, `example-${name}.html`, `<!doctype html>\n<html>\n  <body>\n    <h1>Example ${name}</h1>\n  </body>\n  <script>\n    console.log("example ${name}");\n  </script>\n</html>\n`);
        }
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.exitCode).toBe(2);
        // The sentence names the first pages only (and is itself kept short), so it ends with how to see them all.
        expect(outcome.output).not.toContain('example-12.html');
        expect(outcome.output).toContain(LIST_PAGES_HINT);
        const listed = await run(folder, ['--list-pages'], { interactive: false });
        expect(listed.exitCode).toBe(2);
        expect(listed.output).toContain('Not changed, because the installer cannot add the line to them safely (12):\n  example-01.html (more of the page follows its closing body tag)');
        expect(listed.output).toContain('  example-12.html (more of the page follows its closing body tag)');
    });
});

describe('a list that is too long to print whole', () => {
    function manyLeftOut(): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'index.html', '<!doctype html>\n<html>\n  <body>\n    <h1>Home</h1>\n  </body>\n</html>\n');
        for (let index = 1; index <= 35; index += 1) {
            const name = String(index).padStart(2, '0');
            write(folder, `examples/example-${name}.html`, `<!doctype html>\n<html>\n  <body>\n    <h1>Example ${name}</h1>\n  </body>\n  <script>\n    console.log("example ${name}");\n  </script>\n</html>\n`);
        }
        return folder;
    }

    it('is cut, and one line says how to get all of it', async () => {
        const outcome = await run(manyLeftOut(), ['--dry-run'], { interactive: false });
        expect(outcome.output).toContain('  examples/example-30.html (more of the page follows its closing body tag)\n  and 5 more');
        expect(outcome.output).not.toContain('examples/example-31.html');
        expect(outcome.output.split(LIST_PAGES_HINT)).toHaveLength(2);
        // Nothing is cut in a small project, and nothing is said about the flag.
        expect((await run(copyOfTestProject('html'), ['--dry-run'], { interactive: false })).output).not.toContain('--list-pages');
    });

    it('--list-pages prints every page of the plan and changes nothing', async () => {
        const folder = manyLeftOut();
        write(folder, 'login.html', '<!doctype html>\n<html>\n<body>\n</body>\n</html>\n');
        write(folder, 'shop/package.json', JSON.stringify({ name: 'shop', dependencies: { vue: '3.5.0' } }));
        write(folder, 'shop/index.html', '<!doctype html>\n<html>\n<body>\n</body>\n</html>\n');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--list-pages'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('Would be changed (1):\n  index.html');
        expect(outcome.output).toContain('Not changed, because the installer cannot add the line to them safely (35):\n  examples/example-01.html (more of the page follows its closing body tag)');
        for (let index = 1; index <= 35; index += 1) expect(outcome.output).toContain(`  examples/example-${String(index).padStart(2, '0')}.html (`);
        expect(outcome.output).toContain('Left alone, sign-in, payment and administrator pages (1):\n  login.html (its name says sign-in)');
        expect(outcome.output).toContain('Separate projects, not changed (1):\n  shop: a separate Vue app');
        expect(outcome.output).not.toContain('and 5 more');
        expect(outcome.output).not.toMatch(/^\+\+\+ b\//m);
        expect(outcome.output.trimEnd().endsWith('Nothing was changed.')).toBe(true);
        expect(outcome.questions).toEqual([]);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });

    it('--list-pages prints every file of a very large change too', async () => {
        const folder = emptyTemporaryFolder();
        for (let index = 1; index <= 25; index += 1) write(folder, `page-${String(index).padStart(2, '0')}.html`, '<!doctype html>\n<html>\n<body>\n</body>\n</html>\n');
        const cut = await run(folder, ['--dry-run'], { interactive: false });
        expect(cut.output).toContain(LIST_PAGES_HINT);
        const outcome = await run(folder, ['--list-pages'], { interactive: false });
        expect(outcome.output).toContain('Would be changed (25):\n  page-01.html');
        expect(outcome.output).toContain('  page-25.html');
    });
});

describe('a change of very many files', () => {
    const MANY = 25;

    /** A website of standalone Pug pages that share nothing; six of them share one partial, too few to carry the line. */
    function standalonePages(): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        write(folder, 'views/common/scripts.pug', 'script(src="/js/site.js")\n');
        for (let index = 1; index <= 6; index += 1) write(folder, `views/shared-${index}.pug`, pugPage(`Shared ${index}`, ['include common/scripts']));
        for (let index = 1; index <= MANY - 6; index += 1) write(folder, `views/alone-${String(index).padStart(2, '0')}.pug`, pugPage(`Alone ${index}`, []));
        return folder;
    }

    it('is not shown whole and not offered as the usual yes: three diffs, the count, a better place, and a question whose answer is no', async () => {
        const folder = standalonePages();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--no-wait'], { answers: [''] });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.questions).toEqual([`Change all ${MANY} files? (y/N) `]);
        const plan = outcome.output.slice(0, outcome.output.indexOf(`Change all ${MANY} files?`));
        expect(plan.match(/^\+\+\+ b\//gm)).toHaveLength(3);
        expect(plan).toContain(`…and ${MANY - 3} more files, each with the same one line.`);
        expect(plan).toContain('usually means that the pages share no layout');
        expect(plan).toContain('views/common/scripts.pug, which 6 of your 25 pages include');
        expect(plan).toContain(`${standIn.url}/docs/install/coding-assistant`);
        expect(plan).not.toContain('Make this change?');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });

    it('is made on a yes, and the end names ten files and says where the rest can be seen', async () => {
        const folder = standalonePages();
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        const after = snapshotOfFolder(folder);
        expect(Object.keys(after).filter((file) => after[file].includes('cdn.ronza.ai/w/'))).toHaveLength(MANY);
        const closing = outcome.output.slice(outcome.output.indexOf('Waiting for you to approve'));
        expect(closing).toContain(`${MANY} files changed; the first 10: views/alone-01.pug, views/alone-02.pug`);
        expect(closing).toContain('`git status` shows them all.');
        // Never the whole list: no file after the tenth is named once the change is made.
        expect(closing).not.toContain('views/alone-11.pug');
        expect(closing).not.toContain('views/shared-6.pug');
    });

    it('with no terminal is made only with --allow-many-files; --yes alone is not enough', async () => {
        const refused = standalonePages();
        const before = snapshotOfFolder(refused);
        const withYes = await run(refused, UNATTENDED, { interactive: false });
        expect(withYes.exitCode).toBe(1);
        expect(withYes.output).toContain('--allow-many-files');
        expect(snapshotOfFolder(refused)).toEqual(before);
        expect(standIn.requests).toEqual([]);

        const allowed = standalonePages();
        const outcome = await run(allowed, [...UNATTENDED, '--allow-many-files'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        const after = snapshotOfFolder(allowed);
        expect(Object.keys(after).filter((file) => after[file].includes('cdn.ronza.ai/w/'))).toHaveLength(MANY);
    });

    it('in a terminal, --yes does not answer it either, and --allow-many-files does', async () => {
        const asked = await run(standalonePages(), ['--yes', '--no-wait'], { answers: ['n'] });
        expect(asked.questions).toEqual([`Change all ${MANY} files? (y/N) `]);
        expect(asked.exitCode).toBe(1);
        const allowed = await run(standalonePages(), ['--yes', '--no-wait', '--allow-many-files'], { answers: [''] });
        expect(allowed.questions.join('\n')).not.toContain('Change all');
        expect(allowed.exitCode, allowed.output).toBe(0);
    });

    it('holds for plain HTML pages too, and a change of twenty files is still the usual question', async () => {
        const page = '<!doctype html>\n<html>\n<body>\n<h1>Page</h1>\n</body>\n</html>\n';
        const many = emptyTemporaryFolder();
        for (let index = 1; index <= 21; index += 1) write(many, `page-${String(index).padStart(2, '0')}.html`, page);
        const large = await run(many, ['--no-wait'], { answers: ['n'] });
        expect(large.questions).toEqual(['Change all 21 files? (y/N) ']);
        const twenty = emptyTemporaryFolder();
        for (let index = 1; index <= 20; index += 1) write(twenty, `page-${String(index).padStart(2, '0')}.html`, page);
        const usual = await run(twenty, ['--no-wait'], { answers: ['n'] });
        expect(usual.questions).toEqual(['Make this change? (y/N) ']);
        expect(usual.output.match(/^\+\+\+ b\//gm)).toHaveLength(20);
    });
});

describe('a website that sends a Content Security Policy', () => {
    const HELMET = 'const helmet = require(\'helmet\');\n\napp.use(helmet.contentSecurityPolicy({\n    directives: {\n        scriptSrc: ["\'self\'", "\'unsafe-inline\'", \'*.google-analytics.com\'],\n        frameSrc: ["\'self\'"],\n    },\n}));\n';
    const warning = (where: string) => `This website sends a Content Security Policy (${where}). The agent is blocked until that policy allows two addresses: https://cdn.ronza.ai under script-src, and https://widget.ronza.ai under frame-src. The installer does not change the policy; add them there.`;
    const HINT = 'If the agent does not appear, check the browser\'s console for a Content Security Policy message.';

    it('Express with helmet: said in the plan before the yes, with the file and line, again at the end, and in the wait', async () => {
        const folder = copyOfTestProject('express-pug');
        write(folder, 'security.js', HELMET);
        const outcome = await run(folder, [], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        const said = warning('security.js, line 3');
        expect(outcome.output.split(said)).toHaveLength(3);
        expect(outcome.output.indexOf(said)).toBeLessThan(outcome.output.indexOf('Make this change?'));
        expect(outcome.output.lastIndexOf(said)).toBeGreaterThan(outcome.output.indexOf('What is left for you:'));
        const lines = outcome.output.split('\n');
        expect(lines[lines.indexOf('Start your website and open a page.') - 1]).toBe(HINT);
        expect(readFileSync(path.join(folder, 'security.js'), 'utf8')).toBe(HELMET);
    });

    it('plain HTML with a meta tag, and a Next.js app with a headers file: the same warning, and the change is still made with --yes and no terminal', async () => {
        const html = copyOfTestProject('html');
        write(html, 'index.html', testProjectFile('html', 'index.html').replace('<title>', '<meta http-equiv="Content-Security-Policy" content="script-src \'self\'">\n        <title>'));
        const htmlOutcome = await run(html, UNATTENDED, { interactive: false });
        expect(htmlOutcome.exitCode, htmlOutcome.output).toBe(0);
        expect(htmlOutcome.output.split(warning('index.html, line 6'))).toHaveLength(3);
        expect(readFileSync(path.join(html, 'index.html'), 'utf8')).toContain(TEST_LINE);

        const next = copyOfTestProject('nextjs');
        write(next, 'vercel.json', '{\n  "headers": [{ "source": "/(.*)", "headers": [\n    { "key": "Content-Security-Policy", "value": "default-src \'self\'" }\n  ] }]\n}\n');
        const nextOutcome = await run(next, UNATTENDED, { interactive: false });
        expect(nextOutcome.exitCode, nextOutcome.output).toBe(0);
        expect(nextOutcome.output.split(warning('vercel.json, line 3'))).toHaveLength(3);

        const react = copyOfTestProject('react-vite');
        write(react, 'public/_headers', '/*\n  Content-Security-Policy: script-src \'self\'\n');
        const reactOutcome = await run(react, ['--dry-run'], { interactive: false });
        expect(reactOutcome.output).toContain(warning('public/_headers, line 2'));
    });

    it('says "on some pages" when the header is set on one route only, and nothing when the policy restricts neither scripts nor frames', async () => {
        const folder = copyOfTestProject('express-pug');
        write(folder, 'routes/embed.js', 'router.get(\'/embed\', (request, response) => {\n    response.setHeader(\'Content-Security-Policy\', "script-src \'self\'");\n    response.render(\'embed\');\n});\n');
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.output).toContain('This website sends a Content Security Policy on some pages (routes/embed.js, line 2). The agent is blocked on those pages until that policy allows two addresses: https://cdn.ronza.ai under script-src, and https://widget.ronza.ai under frame-src. The installer does not change the policy; add them there.');
        const ancestors = copyOfTestProject('express-pug');
        write(ancestors, 'security.js', 'app.use((request, response, next) => {\n    response.setHeader(\'Content-Security-Policy\', "frame-ancestors \'none\'");\n    next();\n});\n');
        expect((await run(ancestors, ['--dry-run'], { interactive: false })).output).not.toContain('Content Security Policy');
    });

    it('is not warned about for a helmet too old to send one by itself, or for text that only looks like a policy', async () => {
        const old = copyOfTestProject('express-pug');
        write(old, 'package.json', JSON.stringify({ name: 'site', private: true, dependencies: { express: '^4.16.0', helmet: '^3.11.0', pug: '^3.0.0' } }));
        write(old, 'app.js', 'const express = require("express");\nconst helmet = require("helmet");\n\nconst app = express();\napp.use(helmet());\napp.set("view engine", "pug");\n');
        expect((await run(old, ['--dry-run'], { interactive: false })).output).not.toContain('Content Security Policy');
        const examples = copyOfTestProject('astro');
        write(examples, 'src/components/HeaderList.astro', '---\nconst rows = [\n  ["hsts", "max-age=63072000", "good"],\n  ["csp", "default-src \'self\'", "good"],\n];\n---\n<ul>{rows.map((row) => <li>{row[0]}: {row[1]}</li>)}</ul>\n');
        expect((await run(examples, ['--dry-run'], { interactive: false })).output).not.toContain('Content Security Policy');
    });

    it('is not mentioned when the policy already allows the two addresses, or when there is none', async () => {
        const allowed = copyOfTestProject('express-pug');
        write(allowed, 'security.js', HELMET.replace('\'*.google-analytics.com\'', '\'*.google-analytics.com\', \'https://cdn.ronza.ai\'').replace('frameSrc: ["\'self\'"]', 'frameSrc: ["\'self\'", \'https://widget.ronza.ai\']'));
        for (const folder of [allowed, copyOfTestProject('express-pug'), copyOfTestProject('astro')]) {
            const outcome = await run(folder, ['--yes'], { interactive: false });
            expect(outcome.exitCode, outcome.output).toBe(0);
            expect(outcome.output).not.toContain('Content Security Policy');
        }
    });
});

describe('a layout whose sign-in form is in a file it includes', () => {
    const ASK = 'Add the agent to a layout that holds a sign-in form? (y/N) ';
    const SAID = 'Every page of this website has a sign-in form, in views/partials/header.pug (it has a password field), which views/layout.pug includes. The line goes into views/layout.pug, so the agent will be on pages that show that form.';
    const HOW_TO_GO_ON = 'Run again with --include-sensitive-pages to add it.';
    const A_REAL_RUN = 'Without --dry-run this is asked first: "Add the agent to a layout that holds a sign-in form?" With --yes, or with no terminal, it is not asked: nothing is changed, and the run ends with "Run again with --include-sensitive-pages to add it."';

    function websiteWithALoginBoxInItsHeader(): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        write(folder, 'views/layout.pug', 'doctype html\nhtml\n  head\n    title Site\n  body\n    include partials/header\n    block content\n');
        write(folder, 'views/partials/header.pug', 'header\n  a(href="/") Home\n  form.login-box(action="/login", method="post")\n    input(type="email", name="email")\n    input(type="password", name="password")\n    button Log in\n');
        for (const name of ['home', 'pricing', 'contact', 'blog', 'about']) write(folder, `views/${name}.pug`, `extends layout\n\nblock content\n  h1 ${name}\n`);
        return folder;
    }

    it('is said with the name of the file the field is in, and asked about like a form in the layout itself', async () => {
        const folder = websiteWithALoginBoxInItsHeader();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--no-wait'], { answers: ['y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions[0]).toBe(ASK);
        expect(outcome.output.indexOf(SAID)).toBeGreaterThan(-1);
        expect(outcome.output.indexOf(SAID)).toBeLessThan(outcome.output.indexOf('The change ('));
        expect(changedFiles(before, snapshotOfFolder(folder))).toEqual(['views/layout.pug']);
    });

    it('is not changed by --yes or with no terminal, and the last line says how to go on', async () => {
        for (const [args, interactive] of [[UNATTENDED, false], [['--yes', '--no-wait'], true]] as Array<[string[], boolean]>) {
            const folder = websiteWithALoginBoxInItsHeader();
            const before = snapshotOfFolder(folder);
            const outcome = await run(folder, args, { interactive });
            expect(outcome.exitCode, args.join(' ')).toBe(1);
            expect(outcome.questions).toEqual([]);
            expect(outcome.output).toContain(SAID);
            expect(outcome.output.trimEnd().split('\n').pop()).toBe(HOW_TO_GO_ON);
            expect(snapshotOfFolder(folder)).toEqual(before);
        }
        const listed = await run(websiteWithALoginBoxInItsHeader(), ['--list-pages'], { interactive: false });
        expect(listed.output).toContain('Shared files that hold a form, and are asked about (1):\n  views/layout.pug (it has a password field, in views/partials/header.pug)');
    });

    it('a dry run says what a real run would do about it, in one line, and still changes nothing', async () => {
        const folder = websiteWithALoginBoxInItsHeader();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.exitCode).toBe(0);
        expect(outcome.output).toContain(SAID);
        expect(outcome.output.split('\n').filter((line) => line === A_REAL_RUN)).toHaveLength(1);
        expect(outcome.output.indexOf(A_REAL_RUN)).toBeGreaterThan(outcome.output.indexOf('+++ b/views/layout.pug'));
        expect(outcome.output.trimEnd().split('\n').pop()).toBe('Dry run: nothing was changed.');
        expect(snapshotOfFolder(folder)).toEqual(before);
        // The same line for a form in the layout itself, in the words of its own question; none where nothing is asked.
        const shop = copyOfTestProject('astro');
        write(shop, 'src/layouts/Layout.astro', testProjectFile('astro', 'src/layouts/Layout.astro').replace('<slot />', '<form><input autocomplete="cc-number" /></form>\n        <slot />'));
        expect((await run(shop, ['--dry-run'], { interactive: false })).output).toContain('Without --dry-run this is asked first: "Add the agent to a layout that holds a payment form?" With --yes, or with no terminal, it is not asked: nothing is changed, and the run ends with "Run again with --include-sensitive-pages to add it."');
        expect((await run(websiteWithALoginBoxInItsHeader(), ['--dry-run', '--include-sensitive-pages'], { interactive: false })).output).not.toContain('Without --dry-run');
        expect((await run(copyOfTestProject('express-pug'), ['--dry-run'], { interactive: false })).output).not.toContain('Without --dry-run');
    });

    it('in an Astro or a Next.js layout the file is one it uses', async () => {
        const folder = copyOfTestProject('nextjs');
        write(folder, 'app/layout.tsx', `import { Header } from '../components/header';\n${testProjectFile('nextjs', 'app/layout.tsx').replace('{children}', '<Header />\n                {children}')}`);
        write(folder, 'components/header.tsx', 'export function Header() {\n    return <header><input type="password" name="password" /></header>;\n}\n');
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.output).toContain('Every page of this website has a sign-in form, in components/header.tsx (it has a password field), which app/layout.tsx uses. The line goes into app/layout.tsx, so the agent will be on pages that show that form.');
    });
});

describe('a Next.js app with more than one root layout', () => {
    const SITE_LAYOUT = 'export default function RootLayout({ children }: { children: React.ReactNode }) {\n    return (\n        <html lang="en">\n            <body>{children}</body>\n        </html>\n    );\n}\n';
    const PACKAGE_LAYOUT = 'import { AdminRoot } from \'some-admin-package/layouts\';\n\nexport default function AdminLayout({ children }: { children: React.ReactNode }) {\n    return <AdminRoot>{children}</AdminRoot>;\n}\n';
    const SCREEN = 'export default function Page() {\n    return <h1>Page</h1>;\n}\n';
    const PARTS = [
        'Only a part of this app gets the agent, because the layout that is changed is not above every page:',
        '  app/(site): gets the agent (1 page)',
        '  app/(admin): does not get the agent (2 pages); its root layout is app/(admin)/layout.tsx, which is not changed',
    ].join('\n');

    function appWithTwoParts(): string {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', private: true, dependencies: { next: '16.0.7', react: '19.2.0', 'react-dom': '19.2.0' } }));
        write(folder, 'app/(site)/layout.tsx', SITE_LAYOUT);
        write(folder, 'app/(site)/page.tsx', SCREEN);
        write(folder, 'app/(admin)/layout.tsx', PACKAGE_LAYOUT);
        write(folder, 'app/(admin)/admin/page.tsx', SCREEN);
        write(folder, 'app/(admin)/admin/users/page.tsx', SCREEN);
        return folder;
    }

    it('does not say that the agent will be on an administrator screen it will not be on; it says which part gets the agent', async () => {
        const outcome = await run(appWithTwoParts(), ['--dry-run'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('+++ b/app/(site)/layout.tsx');
        expect(outcome.output).not.toContain('will be on them too');
        expect(outcome.output).not.toContain('for the whole app');
        expect(outcome.output).toContain(PARTS);
        expect(outcome.output.indexOf(PARTS)).toBeLessThan(outcome.output.indexOf('Dry run: nothing was changed.'));
        const listed = await run(appWithTwoParts(), ['--list-pages'], { interactive: false });
        expect(listed.output).toContain('Parts of the app that do not get the agent (1):\n  app/(admin) (2 pages; its root layout is app/(admin)/layout.tsx)');
        expect(listed.output).not.toContain('which get the agent too');
    });

    it('names the sign-in screens of the part that gets the agent, as screens of that part', async () => {
        const folder = appWithTwoParts();
        write(folder, 'app/(site)/login/page.tsx', SCREEN);
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.output).toContain('The part that gets the agent has sign-in, payment or administrator screens (app/(site)/login/page.tsx). The agent is rendered once for that part, so it will be on them too. To keep its launcher off a screen, call Ronza(\'hide\') there, or render the agent only in the public part of the app.');
        expect(outcome.output).not.toContain('admin/page.tsx');
        expect(outcome.output).not.toContain('for the whole app');
    });
});

describe('a dry run of a change of more than 20 files', () => {
    const PAGE = '<!doctype html>\n<html>\n<body>\n<h1>Page</h1>\n</body>\n</html>\n';

    it('says in one line that a real run asks about it, and what --yes and no terminal do', async () => {
        const folder = emptyTemporaryFolder();
        for (let index = 1; index <= 25; index += 1) write(folder, `page-${index}.html`, PAGE);
        const line = 'Without --dry-run this is asked first: "Change all 25 files?" --yes does not answer it; with no terminal nothing is changed unless --allow-many-files is given.';
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output.split('\n').filter((printed) => printed === line)).toHaveLength(1);
        expect(outcome.output.trimEnd().split('\n').slice(-2)).toEqual([line, 'Dry run: nothing was changed.']);
        // Nothing of the kind when the question would not be asked.
        expect((await run(folder, ['--dry-run', '--allow-many-files'], { interactive: false })).output).not.toContain('Without --dry-run');
        const small = emptyTemporaryFolder();
        for (let index = 1; index <= 20; index += 1) write(small, `page-${index}.html`, PAGE);
        expect((await run(small, ['--dry-run'], { interactive: false })).output).not.toContain('Without --dry-run');
    });
});

describe('a sign-in form on every page, or not, of a Next.js app and a Pug website', () => {
    const HEADER = 'export function SiteHeader() {\n    return (\n        <header>\n            <form action="/login" method="post">\n                <input type="password" name="password" />\n            </form>\n        </header>\n    );\n}\n';

    function appWhoseLayoutImports(importLine: string, element: string): string {
        const folder = copyOfTestProject('nextjs');
        write(folder, 'app/layout.tsx', `${importLine}\n${testProjectFile('nextjs', 'app/layout.tsx').replace('{children}', `${element}\n                {children}`)}`);
        return folder;
    }

    it('is said and asked about when the header comes through a folder\'s index file', async () => {
        const folder = appWhoseLayoutImports('import { SiteHeader } from \'@/components\';', '<SiteHeader />');
        write(folder, 'components/index.ts', 'export { SiteHeader } from \'./site-header\';\n');
        write(folder, 'components/site-header.tsx', HEADER);
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('Every page of this website has a sign-in form, in components/site-header.tsx (it has a password field), which app/layout.tsx uses. The line goes into app/layout.tsx, so the agent will be on pages that show that form.');
        expect(outcome.output.trimEnd().split('\n').pop()).toBe('Run again with --include-sensitive-pages to add it.');
        expect(snapshotOfFolder(folder)).toEqual(before);
    });

    it('does not stop an install with nobody to ask when the layout only renders a provider from a file that also holds a login form', async () => {
        const folder = appWhoseLayoutImports('import { AuthProvider } from \'@/components/auth\';', '<AuthProvider />');
        write(folder, 'components/auth.tsx', 'export function AuthProvider({ children }: { children?: React.ReactNode }) {\n    return <>{children}</>;\n}\n\nexport function LoginForm() {\n    return <form><input type="password" name="password" /></form>;\n}\n');
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).not.toContain('sign-in form');
        expect(readFileSync(path.join(folder, 'app/layout.tsx'), 'utf8')).toContain('<RonzaChat />');
    });

    it('does not stop an install with nobody to ask when a Pug layout includes mixins that are not called in it', async () => {
        const folder = emptyTemporaryFolder();
        write(folder, 'package.json', JSON.stringify({ name: 'site', dependencies: { express: '^4.19.0', pug: '^3.0.0' } }));
        write(folder, 'views/layout.pug', 'include mixins/_forms\ndoctype html\nhtml\n  head\n    title Site\n  body\n    block content\n');
        write(folder, 'views/mixins/_forms.pug', 'mixin loginForm()\n  form(action="/login", method="post")\n    input(type="password", name="password")\n');
        for (const name of ['home', 'pricing', 'contact', 'blog', 'about']) write(folder, `views/${name}.pug`, `extends layout\n\nblock content\n  h1 ${name}\n`);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).not.toContain('sign-in form');
        expect(readFileSync(path.join(folder, 'views/layout.pug'), 'utf8')).toContain('cdn.ronza.ai/w/');
    });
});

describe('an Astro site that writes its own Content Security Policy', () => {
    it('is told before the change what Astro\'s settings have to allow, and the settings are not changed', async () => {
        const folder = copyOfTestProject('astro');
        const config = 'import { defineConfig } from \'astro/config\';\n\nexport default defineConfig({\n    experimental: {\n        csp: true,\n    },\n});\n';
        write(folder, 'astro.config.mjs', config);
        const outcome = await run(folder, ['--dry-run'], { interactive: false });
        const said = 'Astro writes a Content Security Policy into every page of this website (astro.config.mjs, line 5). The agent\'s script is blocked until the settings allow its address: Astro\'s documentation says to list it under scriptDirective.resources, with \'self\' beside it, as in csp: { scriptDirective: { resources: ["\'self\'", "https://cdn.ronza.ai"] } }. The installer does not change the settings; add it there.';
        expect(outcome.output).toContain(said);
        expect(outcome.output.indexOf(said)).toBeLessThan(outcome.output.indexOf('The change ('));
        expect(outcome.output).not.toContain('This website sends a Content Security Policy');
        expect(readFileSync(path.join(folder, 'astro.config.mjs'), 'utf8')).toBe(config);
        // With frames restricted too, the frame's address is named as well.
        write(folder, 'astro.config.mjs', config.replace('csp: true', 'csp: { directives: ["default-src \'self\'"] }'));
        const frames = await run(folder, ['--dry-run'], { interactive: false });
        expect(frames.output).toContain('The installer does not change the settings; add it there. These settings restrict frames too: allow https://widget.ronza.ai under frame-src in directives.');
    });
});
