import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { applyChanges, snapshotFiles, type FileWriter } from './apply.ts';
import type { FileChange } from './rules.ts';
import { copyOfTestProject, removeTemporaryFolders, snapshotOfFolder, testProjectFile } from './test-support.ts';

afterAll(removeTemporaryFolders);

function changesForNext(): FileChange[] {
    return [
        { path: 'app/layout.tsx', before: testProjectFile('nextjs', 'app/layout.tsx'), after: 'changed layout\n' },
        { path: 'app/ronza-chat.tsx', before: null, after: 'new file\n' },
        { path: 'app/page.tsx', before: testProjectFile('nextjs', 'app/page.tsx'), after: 'changed page\n' },
    ];
}

describe('writing the change', () => {
    it('writes every file', () => {
        const folder = copyOfTestProject('nextjs');
        expect(applyChanges(folder, changesForNext())).toMatchObject({ ok: true });
        expect(readFileSync(path.join(folder, 'app/layout.tsx'), 'utf8')).toBe('changed layout\n');
        expect(readFileSync(path.join(folder, 'app/ronza-chat.tsx'), 'utf8')).toBe('new file\n');
        expect(readFileSync(path.join(folder, 'app/page.tsx'), 'utf8')).toBe('changed page\n');
    });

    it('puts every file back and removes the new file when a later write fails', () => {
        const folder = copyOfTestProject('nextjs');
        const before = snapshotOfFolder(folder);
        const failingOnTheThird: FileWriter = (file, content) => {
            if (file.endsWith('page.tsx')) {
                // A write that fails half way leaves a damaged file behind.
                writeFileSync(file, 'half wr');
                throw new Error('EACCES: permission denied');
            }
            writeFileSync(file, content);
        };
        const result = applyChanges(folder, changesForNext(), failingOnTheThird);
        expect(result).toMatchObject({ ok: false, restored: true });
        expect(result.ok ? '' : result.problem).toContain('app/page.tsx');
        expect(snapshotOfFolder(folder)).toEqual(before);
        expect(existsSync(path.join(folder, 'app/ronza-chat.tsx'))).toBe(false);
    });

    it('writes nothing when a file changed after the diff was shown', () => {
        const folder = copyOfTestProject('nextjs');
        writeFileSync(path.join(folder, 'app/page.tsx'), 'edited meanwhile\n');
        const before = snapshotOfFolder(folder);
        expect(applyChanges(folder, changesForNext())).toEqual({ ok: false, restored: true, problem: 'app/page.tsx changed while the installer was running. Nothing was written. Run the command again.' });
        expect(snapshotOfFolder(folder)).toEqual(before);
    });

    it('writes nothing when a new file is already there', () => {
        const folder = copyOfTestProject('nextjs');
        writeFileSync(path.join(folder, 'app/ronza-chat.tsx'), 'someone else\'s\n');
        expect(applyChanges(folder, changesForNext())).toMatchObject({ ok: false, restored: true });
        expect(readFileSync(path.join(folder, 'app/ronza-chat.tsx'), 'utf8')).toBe('someone else\'s\n');
        expect(readFileSync(path.join(folder, 'app/layout.tsx'), 'utf8')).toBe(testProjectFile('nextjs', 'app/layout.tsx'));
    });
});

describe('undoing a change that was written', () => {
    it('puts every file back and removes the new file', () => {
        const folder = copyOfTestProject('nextjs');
        const before = snapshotOfFolder(folder);
        const result = applyChanges(folder, changesForNext());
        if (!result.ok) throw new Error(result.problem);
        expect(snapshotOfFolder(folder)).not.toEqual(before);
        expect(result.undo()).toEqual([]);
        expect(snapshotOfFolder(folder)).toEqual(before);
    });
});

describe('a snapshot of files', () => {
    it('puts changed files back and removes files that were not there', () => {
        const folder = copyOfTestProject('react-vite');
        const snapshot = snapshotFiles([path.join(folder, 'package.json'), path.join(folder, 'package-lock.json')]);
        writeFileSync(path.join(folder, 'package.json'), '{}');
        writeFileSync(path.join(folder, 'package-lock.json'), '{}');
        snapshot.restore();
        expect(readFileSync(path.join(folder, 'package.json'), 'utf8')).toBe(testProjectFile('react-vite', 'package.json'));
        expect(existsSync(path.join(folder, 'package-lock.json'))).toBe(false);
    });
});
