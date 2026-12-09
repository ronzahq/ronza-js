import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Reading the project's files. Everything read here stays on this machine: the installer shows it in the terminal
 * and never sends a file or a file name anywhere.
 */

/**
 * Folders that hold other people's code or build output, never the project's own source. Hidden folders are skipped
 * too (`.next`, `.output`, `.vercel`, `.netlify`, `.cache` and the like).
 */
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '_site', 'storybook-static']);

const LARGEST_FILE_READ = 2 * 1024 * 1024;

/** A path inside the project the way it is shown and compared: from the project's folder, with forward slashes. */
export function projectPath(folder: string, file: string): string {
    return path.relative(folder, file).split(path.sep).join('/');
}

export function isFile(file: string): boolean {
    try {
        return statSync(file).isFile();
    } catch {
        return false;
    }
}

export function isFolder(folder: string): boolean {
    try {
        return statSync(folder).isDirectory();
    } catch {
        return false;
    }
}

/**
 * The file's text, or null when it is missing, larger than 2 MB, or not UTF-8: a file is only ever changed when
 * writing its text back unchanged would give the same bytes.
 */
export function readText(file: string): string | null {
    try {
        if (!existsSync(file) || statSync(file).size > LARGEST_FILE_READ) return null;
        const bytes = readFileSync(file);
        const text = bytes.toString('utf8');
        return Buffer.from(text, 'utf8').equals(bytes) ? text : null;
    } catch {
        return null;
    }
}

export interface ListOptions {
    /** 0 lists the folder itself only, 1 also its sub-folders, and so on. */
    readonly depth: number;
    readonly keep: (fileName: string) => boolean;
    /** Stop looking after this many files. */
    readonly atMost: number;
    /** More folder names to stay out of, for this listing. */
    readonly alsoSkip?: ReadonlySet<string>;
    /** Says of a folder below the start (by its full path) that the listing stays out of it. */
    readonly stayOutOf?: (folder: string) => boolean;
}

/** JSON as an editor saved it: a byte-order mark at the start is not part of it. Throws when the rest is not JSON. */
export function parseJson(text: string): unknown {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

/** The project's own files under `start`, as project paths, sorted. Skips node_modules, build output and hidden folders. */
export function listFiles(folder: string, start: string, options: ListOptions): string[] {
    const found: string[] = [];
    function walk(current: string, depthLeft: number): void {
        let entries;
        try {
            entries = readdirSync(current, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (found.length >= options.atMost) return;
            if (entry.name.startsWith('.')) continue;
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                if (depthLeft > 0 && !SKIPPED_FOLDERS.has(entry.name) && !options.alsoSkip?.has(entry.name) && !options.stayOutOf?.(full)) walk(full, depthLeft - 1);
            } else if (entry.isFile() && options.keep(entry.name)) {
                found.push(projectPath(folder, full));
            }
        }
    }
    walk(path.join(folder, start), options.depth);
    return found.sort();
}
