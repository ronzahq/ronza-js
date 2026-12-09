import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { STAND_IN_DEVICE_CODE, STAND_IN_TOKEN, startStandIn, type StandIn } from './stand-in.test-support.ts';
import { builtCliFile, copyOfTestProject, emptyTemporaryFolder, removeTemporaryFolders, snapshotOfFolder, TEST_KEY, TEST_LINE } from './test-support.ts';

/**
 * The built file, dist/cli.js, as `npx` runs it: one file with no dependency, run as a separate process with no
 * terminal attached. Built before the tests by vitest.global-setup.ts.
 */

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as Record<string, unknown> & { version: string; devDependencies: Record<string, string> };

/** A Node 18 on this machine, to run the built file on the oldest version the package supports. RONZA_INSTALL_NODE18 names one; otherwise nvm's folder is searched. */
function findNode18(): string | null {
    const named = process.env.RONZA_INSTALL_NODE18;
    if (named && existsSync(named)) return named;
    if (process.versions.node.startsWith('18.')) return process.execPath;
    const nvmVersions = path.join(process.env.NVM_DIR ?? path.join(homedir(), '.nvm'), 'versions', 'node');
    if (!existsSync(nvmVersions)) return null;
    const candidates = readdirSync(nvmVersions).filter((name) => /^v18\.\d+\.\d+$/.test(name)).sort((first, second) => first.localeCompare(second, undefined, { numeric: true }));
    for (const candidate of candidates) {
        const binary = path.join(nvmVersions, candidate, 'bin', 'node');
        if (existsSync(binary)) return binary;
    }
    return null;
}
const node18 = findNode18();

interface ChildOutcome {
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    output: string;
}

function runCli(args: string[], options: { node?: string; env?: Record<string, string>; onOutput?: (output: string, kill: (signal: NodeJS.Signals) => void) => void } = {}): Promise<ChildOutcome> {
    return new Promise((resolve, reject) => {
        const child = spawn(options.node ?? process.execPath, [builtCliFile(), ...args], {
            cwd: emptyTemporaryFolder(),
            // No terminal: the input is closed. Nothing of this machine's own Ronza or CI settings reaches the run.
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...options.env },
        });
        let output = '';
        function collect(chunk: Buffer): void {
            output += chunk.toString('utf8');
            options.onOutput?.(output, (signal) => child.kill(signal));
        }
        child.stdout.on('data', collect);
        child.stderr.on('data', collect);
        child.on('error', reject);
        child.on('close', (exitCode, signal) => resolve({ exitCode, signal, output }));
    });
}

afterAll(removeTemporaryFolders);

describe('the built file', () => {
    const bundle = readFileSync(builtCliFile(), 'utf8');

    it('is one file that starts as a command and imports only Node\'s own modules', () => {
        expect(readdirSync(path.dirname(builtCliFile()))).toEqual(['cli.js']);
        expect(bundle.startsWith('#!/usr/bin/env node\n')).toBe(true);
        const imported = [...bundle.matchAll(/^import\s[^'"]*['"]([^'"]+)['"];?$/gm)].map((match) => match[1]);
        expect(imported.length).toBeGreaterThan(0);
        expect(imported.filter((specifier) => !specifier.startsWith('node:'))).toEqual([]);
        expect(bundle).not.toMatch(/\brequire\(['"](?!node:)/);
        // No module loaded by name at run time either (the parser's own messages mention `import()`, hence the quote).
        expect(bundle).not.toMatch(/\bimport\(\s*['"]/);
        expect(statSync(builtCliFile()).size).toBeLessThan(1024 * 1024);
    });

    it('uses nothing that Node 18 does not have', () => {
        // Things newer than Node 18.0 that are easy to reach for. `fetch` is in Node 18 but prints a warning there, so the installer uses node:http.
        const newerOnly = [
            /\bfetch\(/, /import\.meta\.(dirname|filename)\b/, /\bArray\.fromAsync\b/, /\bObject\.groupBy\b/, /\bMap\.groupBy\b/, /\bPromise\.withResolvers\b/,
            /\.(toSorted|toReversed|toSpliced|findLastIndex|isWellFormed|toWellFormed)\(/, /\bstructuredClone\b.*\btransfer\b/, /\bnavigator\./, /\bglobSync\b/,
            /\busing\s+\w+\s*=/, /\bparseArgs\b/, /node:(sqlite|test|sea)\b/, /\bstyleText\b/, /\bWebSocket\b/,
        ];
        for (const pattern of newerOnly) expect(bundle, String(pattern)).not.toMatch(pattern);
    });

    it('is what the package runs, and the package depends on nothing at run time', () => {
        expect(manifest.name).toBe('@ronza.ai/install');
        expect(manifest.bin).toEqual({ 'ronza-install': './dist/cli.js' });
        expect(manifest.files).toEqual(['dist', 'README.md', 'LICENSE']);
        expect(manifest.engines).toEqual({ node: '>=18' });
        expect(manifest.publishConfig).toEqual({ access: 'public' });
        for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies']) expect(manifest[field], field).toBeUndefined();
        // What is bundled in is pinned to one exact version.
        expect(manifest.devDependencies['@babel/parser']).toMatch(/^\d+\.\d+\.\d+$/);
    });

    it('passes the check that runs before a pack and before a publish', async () => {
        const check = await new Promise<number | null>((resolve, reject) => {
            const child = spawn(process.execPath, [path.join(packageRoot, 'scripts', 'check-before-publish.cjs')], { stdio: 'ignore' });
            child.on('error', reject);
            child.on('close', resolve);
        });
        expect(check).toBe(0);
        expect((manifest.scripts as Record<string, string>).prepack).toBe('node scripts/check-before-publish.cjs');
        expect((manifest.scripts as Record<string, string>).prepublishOnly).toBe('node scripts/check-before-publish.cjs');
    });

    it('prints its version and its help', async () => {
        expect(await runCli(['--version'])).toEqual({ exitCode: 0, signal: null, output: `${manifest.version}\n` });
        const help = await runCli(['--help']);
        expect(help.exitCode).toBe(0);
        for (const option of ['--dir', '--framework', '--channel', '--dry-run', '--yes', '--ignore-git-changes', '--no-wait', '--no-package-install']) expect(help.output).toContain(option);
        const unknown = await runCli(['--force']);
        expect(unknown.exitCode).toBe(1);
        expect(unknown.output).toContain('Unknown option: --force');
    });
});

describe('the built file, run as a command with no terminal', () => {
    let standIn: StandIn;
    beforeEach(async () => {
        standIn = await startStandIn({ intervalSeconds: 1 });
    });
    afterEach(async () => {
        await standIn.close();
    });

    function env(): Record<string, string> {
        return { RONZA_API_URL: standIn.url, RONZA_SITE_URL: standIn.url };
    }

    it('installs into each test project, waits until the agent is seen, and revokes its token', async () => {
        for (const project of ['html', 'react-vite', 'nextjs', 'astro', 'express-pug']) {
            const folder = copyOfTestProject(project);
            const before = snapshotOfFolder(folder);
            const outcome = await runCli(['--dir', folder, '--yes', '--ignore-git-changes', '--no-package-install'], { env: env() });
            expect(outcome.exitCode, outcome.output).toBe(0);
            expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
            expect(outcome.output).not.toContain(STAND_IN_TOKEN);
            expect(outcome.output).not.toContain(STAND_IN_DEVICE_CODE);
            const after = snapshotOfFolder(folder);
            expect(after).not.toEqual(before);
            expect(Object.values(after).join('\n')).toContain(TEST_KEY);
        }
        expect(standIn.revoked).toEqual(Array.from({ length: 5 }, () => STAND_IN_TOKEN));
    }, 60_000);

    it('stops in a folder that is not a git repository unless told to go on', async () => {
        const folder = copyOfTestProject('html');
        const before = snapshotOfFolder(folder);
        const outcome = await runCli(['--dir', folder, '--yes'], { env: env() });
        expect(outcome.exitCode).toBe(1);
        expect(outcome.output).toContain('not in a git repository');
        expect(outcome.output).toContain('--ignore-git-changes');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.requests).toEqual([]);
    });

    it('ends with exit code 2 and the prompt for a project it does not recognise', async () => {
        const outcome = await runCli(['--dir', emptyTemporaryFolder(), '--ignore-git-changes'], { env: env() });
        expect(outcome.exitCode).toBe(2);
        expect(outcome.output).toContain(`${standIn.url}/docs/install/coding-assistant`);
        expect(outcome.output).toContain('Add the Ronza chat agent to this website.');
    });

    it('revokes its token when it is stopped with Ctrl+C during the wait', async () => {
        standIn.script.sightings = [[]];
        const folder = copyOfTestProject('html');
        let interrupted = false;
        const outcome = await runCli(['--dir', folder, '--yes', '--ignore-git-changes'], {
            env: env(),
            onOutput(output, kill) {
                if (!interrupted && output.includes('Start your website and open a page.')) {
                    interrupted = true;
                    kill('SIGINT');
                }
            },
        });
        expect(interrupted).toBe(true);
        expect(outcome.exitCode).toBe(130);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
        // The change was made before the wait, and stays.
        expect(readFileSync(path.join(folder, 'index.html'), 'utf8')).toContain(TEST_LINE);
    }, 30_000);
});

describe.skipIf(node18 === null)('the built file on Node 18', () => {
    let standIn: StandIn;
    beforeEach(async () => {
        standIn = await startStandIn({ intervalSeconds: 1 });
    });
    afterEach(async () => {
        await standIn.close();
    });

    it('runs without a warning', async () => {
        const version = await runCli(['--version'], { node: node18 ?? '' });
        expect(version).toEqual({ exitCode: 0, signal: null, output: `${manifest.version}\n` });
    });

    it('reads .tsx and .jsx with the parser inside it and shows the change', async () => {
        for (const [project, file] of [['react-vite', 'src/main.tsx'], ['nextjs', 'app/layout.tsx']]) {
            const outcome = await runCli(['--dir', copyOfTestProject(project), '--dry-run', '--ignore-git-changes'], { node: node18 ?? '' });
            expect(outcome.exitCode, outcome.output).toBe(0);
            expect(outcome.output).toContain(`+++ b/${file}`);
            expect(outcome.output).not.toMatch(/Warning/i);
        }
    });

    it('signs in, installs, waits and revokes, with no warning printed', async () => {
        const folder = copyOfTestProject('react-vite');
        const outcome = await runCli(['--dir', folder, '--yes', '--ignore-git-changes', '--no-package-install'], { node: node18 ?? '', env: { RONZA_API_URL: standIn.url, RONZA_SITE_URL: standIn.url } });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('Seen on http://localhost:5173. The agent is installed.');
        expect(outcome.output).not.toMatch(/Warning/i);
        expect(readFileSync(path.join(folder, 'src/main.tsx'), 'utf8')).toContain(`<RonzaWidget agentKey="${TEST_KEY}" />`);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    }, 30_000);
});

describe('Node 18 for these tests', () => {
    it('says whether one was found', () => {
        // Not a failure when there is none: the checks above on the file's text still run. This line makes a skipped run visible.
        console.info(node18 === null ? 'cli.test.ts: no Node 18 found, so the built file was not run on it (set RONZA_INSTALL_NODE18 to its path)' : `cli.test.ts: the built file was run on ${node18}`);
        expect(true).toBe(true);
    });
});
