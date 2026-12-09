import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformWithEsbuild } from 'vite';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { STAND_IN_DEVICE_CODE, STAND_IN_TOKEN, startStandIn, type StandIn } from './stand-in.test-support.ts';
import { builtBundleFile, builtCliFile, copyOfTestProject, emptyTemporaryFolder, removeTemporaryFolders, snapshotOfFolder, TEST_KEY, TEST_LINE } from './test-support.ts';

/**
 * The built file, dist/cli.js, as `npx` runs it: one file with no dependency, run as a separate process with no
 * terminal attached. Built before the tests by vitest.global-setup.ts.
 */

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as Record<string, unknown> & { version: string; devDependencies: Record<string, string> };

/** The Node versions nvm holds on this machine whose major version passes `wanted`, oldest first. */
function nodesUnderNvm(wanted: (major: number) => boolean): string[] {
    const nvmVersions = path.join(process.env.NVM_DIR ?? path.join(homedir(), '.nvm'), 'versions', 'node');
    if (!existsSync(nvmVersions)) return [];
    return readdirSync(nvmVersions)
        .filter((name) => /^v\d+\.\d+\.\d+$/.test(name) && wanted(Number(name.slice(1).split('.')[0])))
        .sort((first, second) => first.localeCompare(second, undefined, { numeric: true }))
        .map((name) => path.join(nvmVersions, name, 'bin', 'node'))
        .filter((binary) => existsSync(binary));
}

/** A Node 18 on this machine, to run the built file on the oldest version the package supports. RONZA_INSTALL_NODE18 names one; otherwise nvm's folder is searched. */
function findNode18(): string | null {
    const named = process.env.RONZA_INSTALL_NODE18;
    if (named && existsSync(named)) return named;
    if (process.versions.node.startsWith('18.')) return process.execPath;
    return nodesUnderNvm((major) => major === 18)[0] ?? null;
}
const node18 = findNode18();
/** A Node older than 18, to see what a person on one is told. RONZA_INSTALL_OLD_NODE names one; otherwise nvm's oldest. */
const oldNode = process.env.RONZA_INSTALL_OLD_NODE && existsSync(process.env.RONZA_INSTALL_OLD_NODE) ? process.env.RONZA_INSTALL_OLD_NODE : nodesUnderNvm((major) => major < 18)[0] ?? null;

interface ChildOutcome {
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    output: string;
}

function runCli(args: string[], options: { node?: string; env?: Record<string, string>; onOutput?: (output: string, kill: (signal: NodeJS.Signals) => void) => void; file?: string } = {}): Promise<ChildOutcome> {
    return new Promise((resolve, reject) => {
        const child = spawn(options.node ?? process.execPath, [options.file ?? builtCliFile(), ...args], {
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
    const bundle = readFileSync(builtBundleFile(), 'utf8');
    const launcher = readFileSync(builtCliFile(), 'utf8');

    it('is one program file that imports only Node\'s own modules, and a small launcher that starts it', () => {
        expect(readdirSync(path.dirname(builtCliFile())).sort()).toEqual(['cli.js', 'ronza-install.cjs']);
        expect(launcher.startsWith('#!/usr/bin/env node\n')).toBe(true);
        expect(launcher.length).toBeLessThan(3000);
        const imported = [...bundle.matchAll(/^import\s[^'"]*['"]([^'"]+)['"];?$/gm)].map((match) => match[1]);
        expect(imported.length).toBeGreaterThan(0);
        expect(imported.filter((specifier) => !specifier.startsWith('node:'))).toEqual([]);
        expect(bundle).not.toMatch(/\brequire\(['"](?!node:)/);
        // No module loaded by name at run time either (the parser's own messages mention `import()`, hence the quote).
        expect(bundle).not.toMatch(/\bimport\(\s*['"]/);
        expect(statSync(builtBundleFile()).size).toBeLessThan(1024 * 1024);
    });

    it('has a launcher that the oldest Node versions can read, so that they say what is wrong instead of a syntax error', async () => {
        // Nothing in it needs rewriting for ES5: asked for ES5 and for the newest syntax, the compiler writes the same file.
        const asEs5 = await transformWithEsbuild(launcher.replace(/^#!.*\n/, ''), 'ronza-install.cjs', { loader: 'js', target: 'es5', format: 'cjs' });
        const asNewest = await transformWithEsbuild(launcher.replace(/^#!.*\n/, ''), 'ronza-install.cjs', { loader: 'js', target: 'esnext', format: 'cjs' });
        expect(asEs5.code).toBe(asNewest.code);
        expect(asEs5.warnings).toEqual([]);
        // And nothing an old parser stops at that a compiler would let through as it is.
        for (const newer of [/=>/, /\bconst\b/, /\blet\b/, /`/, /\basync\b/, /\bawait\b/, /\?\./, /\?\?/, /\bclass\b/, /\.\.\./, /^\s*import\s/m, /\bimport\(/]) {
            expect(launcher.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/'[^'\n]*'/g, "''"), String(newer)).not.toMatch(newer);
        }
    });

    it.skipIf(oldNode === null)('tells a person on an older Node that it needs Node 18 or newer', async () => {
        const outcome = await runCli(['--version'], { node: oldNode ?? '' });
        const version = execFileSync(oldNode ?? '', ['--version'], { encoding: 'utf8' }).trim().replace(/^v/, '');
        expect(outcome).toEqual({ exitCode: 1, signal: null, output: `The Ronza installer needs Node 18 or newer. This is Node ${version}.\n` });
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
        expect(manifest.bin).toEqual({ 'ronza-install': './dist/ronza-install.cjs' });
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
        // The change was made before the wait, and stays. The last thing printed says so.
        expect(readFileSync(path.join(folder, 'index.html'), 'utf8')).toContain(TEST_LINE);
        expect(outcome.output.trimEnd().endsWith('Stopped. The change is kept; the installer did not see the agent load. Open a page of your website to check it.')).toBe(true);
    }, 30_000);

    it('says that nothing was changed when it is stopped while it watches an agent that was already installed', async () => {
        standIn.script.sightings = [[]];
        const folder = copyOfTestProject('html');
        writeFileSync(path.join(folder, 'index.html'), readFileSync(path.join(folder, 'index.html'), 'utf8').replace('    </body>', `        ${TEST_LINE}\n    </body>`));
        const before = snapshotOfFolder(folder);
        let interrupted = false;
        const outcome = await runCli(['--dir', folder, '--ignore-git-changes'], {
            env: env(),
            onOutput(output, kill) {
                if (!interrupted && output.includes('Start your website and open a page.')) {
                    interrupted = true;
                    kill('SIGINT');
                }
            },
        });
        expect(outcome.exitCode, outcome.output).toBe(130);
        expect(outcome.output.trimEnd().endsWith('Stopped. Nothing was changed; the installer did not see the agent load. Open a page of your website to check it.')).toBe(true);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    }, 30_000);
});

describe('the built file, stopped by a signal', () => {
    let standIn: StandIn;
    beforeEach(async () => {
        standIn = await startStandIn({ intervalSeconds: 1 });
    });
    afterEach(async () => {
        await standIn.close();
    });

    /**
     * A stand-in for pnpm, first on the PATH of the run: it changes package.json and the lockfile as a package
     * manager does, says that it started, writes down how it was called, and then stays until it is stopped.
     */
    function fakePackageManager(): { bin: string; pidFile: string; argumentsFile: string } {
        const folder = emptyTemporaryFolder();
        const bin = path.join(folder, 'bin');
        mkdirSync(bin);
        const pidFile = path.join(folder, 'pid');
        const argumentsFile = path.join(folder, 'arguments');
        writeFileSync(path.join(bin, 'pnpm'), [
            '#!/usr/bin/env node',
            'var fs = require("fs");',
            'fs.writeFileSync("package.json", "{ \\"half\\": \\"written\\" }");',
            'fs.writeFileSync("pnpm-lock.yaml", "half written");',
            'fs.writeFileSync("package-lock.json", "{}");',
            `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
            `fs.writeFileSync(${JSON.stringify(argumentsFile)}, JSON.stringify(process.argv.slice(2)));`,
            'console.log("the stand-in package manager started");',
            // Stays until it is stopped; and ends by itself after a while, so that a failed test leaves nothing running.
            'setTimeout(function () { process.exit(0); }, 25000);',
            '',
        ].join('\n'));
        chmodSync(path.join(bin, 'pnpm'), 0o755);
        return { bin, pidFile, argumentsFile };
    }

    async function hasEnded(pid: number): Promise<boolean> {
        for (let tries = 0; tries < 50; tries += 1) {
            try {
                process.kill(pid, 0);
            } catch {
                return true;
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return false;
    }

    const SIGNALS: Array<[NodeJS.Signals, number]> = [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]];
    for (const [signal, exitCode] of SIGNALS) {
        it(`${signal} during the package manager: it is stopped, package.json and the lockfiles are put back, the token is revoked, exit ${exitCode}`, async () => {
            const packageManager = fakePackageManager();
            const folder = copyOfTestProject('react-vite');
            const before = snapshotOfFolder(folder);
            let sent = false;
            const outcome = await runCli(['--dir', folder, '--yes', '--ignore-git-changes', '--no-wait'], {
                env: { RONZA_API_URL: standIn.url, RONZA_SITE_URL: standIn.url, PATH: `${packageManager.bin}${path.delimiter}${process.env.PATH ?? ''}` },
                onOutput(output, kill) {
                    if (!sent && output.includes('the stand-in package manager started')) {
                        sent = true;
                        kill(signal);
                    }
                },
            });
            expect(sent, outcome.output).toBe(true);
            expect(outcome.exitCode, outcome.output).toBe(exitCode);
            // It was called without install scripts, changed the files, and was stopped.
            expect(JSON.parse(readFileSync(packageManager.argumentsFile, 'utf8'))).toEqual(['add', '--ignore-scripts', '@ronza.ai/react']);
            expect(await hasEnded(Number(readFileSync(packageManager.pidFile, 'utf8')))).toBe(true);
            expect(snapshotOfFolder(folder)).toEqual(before);
            expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
        }, 30_000);
    }

    it('runs yarn 4 with scripts switched off in its environment', async () => {
        const stand = emptyTemporaryFolder();
        mkdirSync(path.join(stand, 'bin'));
        const seenFile = path.join(stand, 'seen');
        writeFileSync(path.join(stand, 'bin', 'yarn'), [
            '#!/usr/bin/env node',
            `require("fs").writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({ arguments: process.argv.slice(2), setting: process.env.YARN_ENABLE_SCRIPTS || null }));`,
            '',
        ].join('\n'));
        chmodSync(path.join(stand, 'bin', 'yarn'), 0o755);
        const folder = copyOfTestProject('react-vite');
        rmSync(path.join(folder, 'pnpm-lock.yaml'));
        writeFileSync(path.join(folder, 'yarn.lock'), '__metadata:\n  version: 8\n');
        const outcome = await runCli(['--dir', folder, '--yes', '--ignore-git-changes', '--no-wait'], {
            env: { RONZA_API_URL: standIn.url, RONZA_SITE_URL: standIn.url, PATH: `${path.join(stand, 'bin')}${path.delimiter}${process.env.PATH ?? ''}` },
        });
        expect(outcome.exitCode, outcome.output).toBe(0);
        expect(outcome.output).toContain('YARN_ENABLE_SCRIPTS=false yarn add --mode=skip-build @ronza.ai/react');
        expect(JSON.parse(readFileSync(seenFile, 'utf8'))).toEqual({ arguments: ['add', '--mode=skip-build', '@ronza.ai/react'], setting: 'false' });
    }, 30_000);

    it('a second Ctrl+C while it cleans up skips neither the restore nor the revoke', async () => {
        standIn.script.revokeDelayMilliseconds = 600;
        const packageManager = fakePackageManager();
        const folder = copyOfTestProject('react-vite');
        const before = snapshotOfFolder(folder);
        let sent = false;
        const outcome = await runCli(['--dir', folder, '--yes', '--ignore-git-changes', '--no-wait'], {
            env: { RONZA_API_URL: standIn.url, RONZA_SITE_URL: standIn.url, PATH: `${packageManager.bin}${path.delimiter}${process.env.PATH ?? ''}` },
            onOutput(output, kill) {
                if (!sent && output.includes('the stand-in package manager started')) {
                    sent = true;
                    kill('SIGINT');
                    setTimeout(() => kill('SIGINT'), 150);
                    setTimeout(() => kill('SIGINT'), 300);
                }
            },
        });
        expect(outcome.exitCode, outcome.output).toBe(130);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([STAND_IN_TOKEN]);
    }, 30_000);

    it('Ctrl+C during the sign-in: nothing was changed and there is no token to revoke', async () => {
        standIn.script.tokenAnswers = Array.from({ length: 200 }, () => 'pending' as const);
        const folder = copyOfTestProject('html');
        const before = snapshotOfFolder(folder);
        let sent = false;
        const outcome = await runCli(['--dir', folder, '--yes', '--ignore-git-changes'], {
            env: { RONZA_API_URL: standIn.url, RONZA_SITE_URL: standIn.url },
            onOutput(output, kill) {
                if (!sent && output.includes('Waiting for you to approve')) {
                    sent = true;
                    setTimeout(() => kill('SIGINT'), 1200);
                }
            },
        });
        expect(outcome.exitCode, outcome.output).toBe(130);
        expect(standIn.requestsTo('/v1/oauth/token').length).toBeGreaterThan(0);
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(standIn.revoked).toEqual([]);
    }, 30_000);
});

describe('packing the package', () => {
    it('builds first, so a dist that is out of date cannot be packed', () => {
        // A dist left over from an older state of the source. The check alone would let it through: it still starts
        // as a command and still says the right version.
        appendFileSync(builtBundleFile(), '\nconsole.log("left over from an older build");\n');
        const destination = emptyTemporaryFolder();
        execFileSync('pnpm', ['pack', '--pack-destination', destination], { cwd: packageRoot, stdio: 'ignore' });
        const packed = readdirSync(destination).filter((name) => name.endsWith('.tgz'));
        expect(packed).toEqual([`ronza.ai-install-${manifest.version}.tgz`]);
        execFileSync('tar', ['-xzf', path.join(destination, packed[0]), '-C', destination]);
        expect(readdirSync(path.join(destination, 'package', 'dist')).sort()).toEqual(['cli.js', 'ronza-install.cjs']);
        expect(readFileSync(path.join(destination, 'package', 'dist', 'cli.js'), 'utf8')).not.toContain('left over from an older build');
        expect(readFileSync(builtBundleFile(), 'utf8')).not.toContain('left over from an older build');
        expect((manifest.scripts as Record<string, string>).prepack).toBe('vite build && node scripts/check-before-publish.cjs');
    }, 60_000);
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
        console.info(oldNode === null ? 'cli.test.ts: no Node older than 18 found, so the launcher was not run on one (set RONZA_INSTALL_OLD_NODE to its path)' : `cli.test.ts: the launcher was run on ${oldNode}`);
        expect(true).toBe(true);
    });
});
