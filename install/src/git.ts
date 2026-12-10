import { spawnSync } from 'node:child_process';

/**
 * Whether the project has uncommitted changes. Read with two git commands that change nothing. The installer never
 * commits, stashes or branches: it only looks, so that a person can undo its change with git afterwards.
 */
export type GitState =
    | { readonly kind: 'clean'; readonly root: string }
    /** `entries` are the lines of `git status --porcelain` for the project's folder. */
    | { readonly kind: 'changes'; readonly root: string; readonly entries: readonly string[] }
    | { readonly kind: 'not-a-repository' };

function git(folder: string, args: readonly string[]): string | null {
    const result = spawnSync('git', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return result.status === 0 && typeof result.stdout === 'string' ? result.stdout : null;
}

/** A folder outside a repository and a machine without git give the same answer: there is no git to undo with. */
export function readGitState(folder: string): GitState {
    const root = git(folder, ['rev-parse', '--show-toplevel'])?.trim();
    if (!root) return { kind: 'not-a-repository' };
    const status = git(folder, ['status', '--porcelain', '--', '.']);
    if (status === null) return { kind: 'not-a-repository' };
    const entries = status.split('\n').filter((line) => line.trim() !== '');
    return entries.length === 0 ? { kind: 'clean', root } : { kind: 'changes', root, entries };
}

/**
 * The files under `folder` that git does not ignore (tracked, or new and not ignored) and that match one of the
 * patterns, as paths from `folder` with forward slashes. Null outside a repository. A file git ignores is made by a
 * build or belongs to a tool, so the installer does not edit it.
 */
export function filesGitDoesNotIgnore(folder: string, patterns: readonly string[]): ReadonlySet<string> | null {
    const listed = git(folder, ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...patterns]);
    return listed === null ? null : new Set(listed.split('\0').filter((file) => file !== ''));
}

/**
 * What changed in one file of the project since the last commit, as `git diff` prints it. Null when the file did
 * not change, is not known to git, or the folder is not in a repository. Reads only.
 */
export function readGitDiff(folder: string, file: string): string | null {
    const diff = git(folder, ['diff', 'HEAD', '--', file]);
    return diff === null || diff.trim() === '' ? null : diff;
}
