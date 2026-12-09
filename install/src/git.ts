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
