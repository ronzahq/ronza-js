import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FileChange } from './rules.ts';

/**
 * Writing the change. Either every file is written, or every file is put back exactly as it was and any new file is
 * removed: a project is never left half changed.
 */

export type FileWriter = (file: string, content: string | Buffer) => void;

export type ApplyResult =
    /** `undo` puts every file back as it was and removes the new ones, for a run that is stopped right after; it returns the files it could not put back. */
    | { readonly ok: true; undo(): string[] }
    /** `restored` is false only when putting a file back failed too; the problem then names the files. */
    | { readonly ok: false; readonly problem: string; readonly restored: boolean };

const writeWithNode: FileWriter = (file, content) => writeFileSync(file, content);

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function applyChanges(folder: string, changes: readonly FileChange[], writeFile: FileWriter = writeWithNode): ApplyResult {
    // First, nothing may have moved since the change was worked out and shown.
    const originals = new Map<string, Buffer | null>();
    for (const change of changes) {
        const file = path.join(folder, change.path);
        if (change.before === null) {
            if (existsSync(file)) return { ok: false, restored: true, problem: `${change.path} is already there. Nothing was written.` };
            originals.set(change.path, null);
            continue;
        }
        let bytes: Buffer | null = null;
        try {
            bytes = readFileSync(file);
        } catch {
            bytes = null;
        }
        if (bytes === null || !bytes.equals(Buffer.from(change.before, 'utf8'))) {
            return { ok: false, restored: true, problem: `${change.path} changed while the installer was running. Nothing was written. Run the command again.` };
        }
        originals.set(change.path, bytes);
    }

    const touched: string[] = [];
    for (const change of changes) {
        // Listed before the write: a write that fails half way has still touched the file.
        touched.push(change.path);
        try {
            writeFile(path.join(folder, change.path), change.after);
        } catch (error) {
            const notRestored = putBack(folder, touched, originals);
            if (notRestored.length > 0) {
                return { ok: false, restored: false, problem: `Could not write ${change.path} (${message(error)}), and could not put back: ${notRestored.join(', ')}.` };
            }
            return { ok: false, restored: true, problem: `Could not write ${change.path} (${message(error)}). Every file was put back as it was.` };
        }
    }
    return { ok: true, undo: () => putBack(folder, touched, originals) };
}

/** Puts files back, the last one written first. Returns the ones that could not be put back. */
function putBack(folder: string, touched: readonly string[], originals: ReadonlyMap<string, Buffer | null>): string[] {
    const notRestored: string[] = [];
    for (const changedPath of [...touched].reverse()) {
        const file = path.join(folder, changedPath);
        const original = originals.get(changedPath) ?? null;
        try {
            if (original === null) rmSync(file, { force: true });
            else writeFileSync(file, original);
        } catch {
            notRestored.push(changedPath);
        }
    }
    return notRestored;
}

export interface FileSnapshot {
    /** Puts every file back as it was when the snapshot was taken; a file that was not there is removed. */
    restore(): void;
}

/** Remembers the bytes of a few files (package.json and the lockfiles, before the package manager runs). */
export function snapshotFiles(files: readonly string[]): FileSnapshot {
    const originals = files.map((file) => ({ file, bytes: existsSync(file) ? readFileSync(file) : null }));
    return {
        restore() {
            for (const { file, bytes } of originals) {
                try {
                    if (bytes === null) rmSync(file, { force: true });
                    else if (!existsSync(file) || !readFileSync(file).equals(bytes)) writeFileSync(file, bytes);
                } catch {
                    // Best effort: the caller prints which command ran, so the person can look.
                }
            }
        },
    };
}
