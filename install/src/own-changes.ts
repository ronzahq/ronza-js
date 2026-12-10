import { realpathSync } from 'node:fs';
import path from 'node:path';
import { readText } from './files.ts';
import type { GitState } from './git.ts';
import { LOCKFILE_NAMES } from './project.ts';

/**
 * Uncommitted changes that are the installer's own: the files it changed in an earlier run, not yet committed. A
 * second run in such a project (to check that the agent loads, or to replace it) has nothing to warn about, so
 * the question about uncommitted changes is not asked. Any other changed path, and any path that cannot be told
 * with certainty, brings the question back.
 */

/** The path of one line of `git status --porcelain`, or null when the line is not one plain file (a rename, a folder, a quoted path). */
export function pathOfGitEntry(entry: string): string | null {
    const match = /^.. (.+)$/.exec(entry);
    if (!match) return null;
    const file = match[1];
    return file.includes(' -> ') || file.startsWith('"') || file.endsWith('/') ? null : file;
}

function withoutLinks(folder: string): string {
    try {
        return realpathSync(folder);
    } catch {
        return path.resolve(folder);
    }
}

/**
 * True when the diff of package.json adds an `@ronza.ai/` dependency and nothing else. A line that only gained the
 * comma the new line needs is not a change. Anything else (another dependency, a script, a removal), or no diff to
 * read, is not the installer's doing.
 */
export function addsOnlyThePackage(diff: string | null): boolean {
    if (diff === null) return false;
    const removed: string[] = [];
    const added: string[] = [];
    for (const line of diff.split('\n')) {
        if (line.startsWith('--- ') || line.startsWith('+++ ')) continue;
        const text = line.slice(1).trim().replace(/,$/, '');
        if (line.startsWith('-')) removed.push(text);
        else if (line.startsWith('+')) added.push(text);
    }
    if (removed.some((line) => !added.includes(line))) return false;
    const gained = added.filter((line) => !removed.includes(line));
    return gained.length > 0 && gained.every((line) => /^"@ronza\.ai\/[a-z0-9-]+":\s*"[^"]*"$/.test(line));
}

/**
 * True when every uncommitted path is a file that carries the agent (`carriers`, as the search for an installed
 * agent found them), the layout that renders the installer's component, or package.json and a lockfile beside it
 * when package.json gained nothing but the package.
 */
export function areTheInstallersOwn(
    git: Extract<GitState, { kind: 'changes' }>, folder: string, carriers: readonly string[], readDiff: (file: string) => string | null,
): boolean {
    if (carriers.length === 0 || git.entries.length === 0) return false;
    const root = withoutLinks(git.root);
    const project = withoutLinks(folder);
    const changed: string[] = [];
    for (const entry of git.entries) {
        const file = pathOfGitEntry(entry);
        if (file === null) return false;
        changed.push(path.relative(project, path.resolve(root, file)).split(path.sep).join('/'));
    }
    const own = new Set(carriers);
    if (changed.includes('package.json') && addsOnlyThePackage(readDiff('package.json'))) {
        for (const manifest of ['package.json', ...LOCKFILE_NAMES]) own.add(manifest);
    }
    return changed.every((file) => own.has(file) || rendersTheInstallersComponent(project, file, own));
}

/**
 * True for the file that renders the installer's own component: in a Next.js app the root layout imports
 * `./ronza-chat`, the new file beside it, and that file is the one that carries the agent.
 */
function rendersTheInstallersComponent(project: string, file: string, carriers: ReadonlySet<string>): boolean {
    const text = readText(path.join(project, file));
    if (text === null || !/\bfrom\s+['"]\.\/ronza-chat['"]/.test(text)) return false;
    const beside = path.posix.dirname(file);
    return ['tsx', 'jsx'].some((extension) => carriers.has(path.posix.join(beside, `ronza-chat.${extension}`)));
}
