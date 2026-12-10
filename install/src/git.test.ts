import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readGitDiff, readGitState } from './git.ts';
import { emptyTemporaryFolder, removeTemporaryFolders } from './test-support.ts';

afterAll(removeTemporaryFolders);

function git(folder: string, ...args: string[]): void {
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, stdio: 'ignore' });
}

function repositoryWithOneCommit(): string {
    const folder = realpathSync(emptyTemporaryFolder());
    mkdirSync(path.join(folder, 'site'));
    mkdirSync(path.join(folder, 'api'));
    writeFileSync(path.join(folder, 'site', 'index.html'), '<body>\n</body>\n');
    writeFileSync(path.join(folder, 'api', 'server.js'), '\n');
    git(folder, 'init', '--quiet');
    git(folder, 'add', '.');
    git(folder, 'commit', '--quiet', '-m', 'first');
    return folder;
}

describe('the state of git in the project\'s folder', () => {
    it('is clean after a commit, and names the top of the repository', () => {
        const folder = repositoryWithOneCommit();
        expect(readGitState(path.join(folder, 'site'))).toEqual({ kind: 'clean', root: folder });
    });

    it('lists changed and new files', () => {
        const folder = repositoryWithOneCommit();
        writeFileSync(path.join(folder, 'site', 'index.html'), '<body>\n<p>changed</p>\n</body>\n');
        writeFileSync(path.join(folder, 'site', 'new.html'), '');
        expect(readGitState(path.join(folder, 'site'))).toEqual({ kind: 'changes', root: folder, entries: [' M site/index.html', '?? site/new.html'] });
    });

    it('does not count changes outside the project\'s folder', () => {
        const folder = repositoryWithOneCommit();
        writeFileSync(path.join(folder, 'api', 'server.js'), 'changed\n');
        expect(readGitState(path.join(folder, 'site'))).toEqual({ kind: 'clean', root: folder });
        expect(readGitState(folder)).toMatchObject({ kind: 'changes' });
    });

    it('gives the diff of one file against the last commit, and nothing for a file that did not change or is not known', () => {
        const folder = repositoryWithOneCommit();
        writeFileSync(path.join(folder, 'site', 'index.html'), '<body>\n<p>changed</p>\n</body>\n');
        expect(readGitDiff(path.join(folder, 'site'), 'index.html')).toContain('+<p>changed</p>');
        expect(readGitDiff(folder, 'api/server.js')).toBeNull();
        writeFileSync(path.join(folder, 'site', 'new.html'), 'new\n');
        expect(readGitDiff(path.join(folder, 'site'), 'new.html')).toBeNull();
        expect(readGitDiff(emptyTemporaryFolder(), 'index.html')).toBeNull();
    });

    it('says when the folder is not in a repository', () => {
        expect(readGitState(emptyTemporaryFolder())).toEqual({ kind: 'not-a-repository' });
    });
});
