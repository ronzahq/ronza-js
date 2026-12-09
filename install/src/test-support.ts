import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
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
