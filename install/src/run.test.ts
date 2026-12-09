import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
import { copyOfTestProject, emptyTemporaryFolder, fixture, removeTemporaryFolders, snapshotOfFolder, testProjectFile, TEST_CENTER_LINE, TEST_KEY, TEST_LINE } from './test-support.ts';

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
    env?: Record<string, string>;
    writeFile?: FileWriter;
    /** What the package manager does when it is run: true for success. */
    packageManager?: (command: string, args: readonly string[], folder: string) => boolean;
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
    const exitCode = await runInstaller({
        options: parsed.options,
        currentFolder: emptyTemporaryFolder(),
        env: { RONZA_API_URL: standIn.url, RONZA_SITE_URL: standIn.url, ...setup.env },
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
        http: requestOverHttp,
        clock: {
            now: () => time,
            async sleep(milliseconds) {
                sleeps.push(milliseconds);
                time += milliseconds;
            },
        },
        readGitState: () => setup.git ?? { kind: 'clean', root: folder },
        async openBrowser(address) {
            opened.push(address);
            return true;
        },
        async runPackageManager(command, commandArguments, commandFolder) {
            commands.push(`${command} ${commandArguments.join(' ')}`);
            return setup.packageManager ? setup.packageManager(command, commandArguments, commandFolder) : true;
        },
        writeFile: setup.writeFile,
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
    astro: {
        'src/layouts/Layout.astro': testProjectFile('astro', 'src/layouts/Layout.astro')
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
        expect(reactVite.output).toContain('pnpm add @ronza.ai/react');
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
        expect(outcome.commands).toEqual(['pnpm add @ronza.ai/react']);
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
        write(folder, 'views/layouts/admin.pug', fixture('pug/layout-admin.pug'));
        write(folder, 'views/index.pug', 'extends layouts/shop\n\nblock content\n  h1 Shop\n');
        write(folder, 'views/admin/index.pug', 'extends ../layouts/admin\n\nblock content\n  h1 Admin\n');
        return folder;
    }

    it('are listed and asked about in a terminal, and only the chosen one is edited', async () => {
        const folder = projectWithTwoLayouts();
        const outcome = await run(folder, ['--no-wait'], { answers: ['2', 'y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('1. views/layouts/admin.pug');
        expect(outcome.output).toContain('2. views/layouts/shop.pug');
        expect(readFileSync(path.join(folder, 'views/layouts/shop.pug'), 'utf8')).toBe(`${fixture('pug/layout-shop.pug')}    script(async src="https://cdn.ronza.ai/w/${TEST_KEY}.js")\n`);
        expect(readFileSync(path.join(folder, 'views/layouts/admin.pug'), 'utf8')).toBe(fixture('pug/layout-admin.pug'));
    });

    it('can all be chosen', async () => {
        const folder = projectWithTwoLayouts();
        const outcome = await run(folder, ['--no-wait'], { answers: ['a', 'y', ''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(readFileSync(path.join(folder, 'views/layouts/admin.pug'), 'utf8')).toContain('script(async src=');
        expect(readFileSync(path.join(folder, 'views/layouts/shop.pug'), 'utf8')).toContain('script(async src=');
    });

    it('are printed and nothing is changed with no terminal', async () => {
        const folder = projectWithTwoLayouts();
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('views/layouts/admin.pug');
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
        expect(outcome.output).toContain('pnpm add @ronza.ai/react');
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
        expect(outcome.output).toContain('pnpm add @ronza.ai/react');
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

    it('stops on any other error', async () => {
        standIn.script.tokenAnswers = ['server_error'];
        const folder = copyOfTestProject('html');
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { answers: ['y', ''] });
        expect(outcome.exitCode).toBe(1);
        expect(standIn.requestsTo('/v1/oauth/token')).toHaveLength(1);
        expect(snapshotOfFolder(folder)).toEqual(before);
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

    it('asks which one when both are on', async () => {
        standIn.script.agent = agentAnswer({ bubble: true, center: true });
        const folder = copyOfTestProject('react-vite');
        const outcome = await run(folder, ['--no-wait', '--no-package-install'], { answers: ['y', '', '2'] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.questions[2]).toContain('1 or 2');
        expect(readFileSync(path.join(folder, 'src/main.tsx'), 'utf8')).toContain(`<RonzaWidget agentKey="${TEST_KEY}" channel="center" />`);
    });

    it('takes --channel as the answer', async () => {
        standIn.script.agent = agentAnswer({ bubble: true, center: true });
        const folder = copyOfTestProject('html');
        const outcome = await run(folder, [...UNATTENDED, '--channel', 'center'], { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('/center.js');
        expect(readFileSync(path.join(folder, 'index.html'), 'utf8')).toContain(TEST_CENTER_LINE);
    });

    it('uses the chat bubble, and says so, when both are on and there is no terminal and no --channel', async () => {
        standIn.script.agent = agentAnswer({ bubble: true, center: true });
        const folder = copyOfTestProject('html');
        const outcome = await run(folder, UNATTENDED, { interactive: false });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('--channel center');
        expect(readFileSync(path.join(folder, 'index.html'), 'utf8')).toContain(TEST_LINE);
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

    it('confirms a new website that was not live before, and a developer machine even when it was', async () => {
        standIn.script.alreadySeenOn = ['https://www.acme.example', 'http://localhost:5173', 'http://192.168.1.20:3000'];
        standIn.script.sightings = [[{ kind: 'seen', origin: 'https://staging.acme.example', channel: 'bubble', at: '2026-01-01T10:00:00.000Z' }]];
        const fresh = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
        expect(fresh.exitCode, fresh.output).toBe(0);
        expect(fresh.output).toContain('Seen on https://staging.acme.example. The agent is installed.');

        for (const origin of ['http://localhost:5173', 'http://192.168.1.20:3000']) {
            standIn.script.sightings = [[{ kind: 'seen', origin, channel: 'bubble', at: '2026-01-01T10:00:00.000Z' }]];
            const local = await run(copyOfTestProject('html'), ['--yes'], { interactive: false });
            expect(local.exitCode, local.output).toBe(0);
            expect(local.output).toContain(`Seen on ${origin}. The agent is installed.`);
        }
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

    it('for an agent that is already installed, signs in first so that it can watch', async () => {
        const folder = copyOfTestProject('html');
        write(folder, 'index.html', EXPECTED_AFTER.html['index.html']);
        const before = snapshotOfFolder(folder);
        const outcome = await run(folder, [], { answers: [''] });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('already installed');
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requestsTo('/v1/install/watch')).toHaveLength(1);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    });
});
