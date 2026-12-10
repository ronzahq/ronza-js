import path from 'node:path';
import { readText } from './files.ts';
import type { Channel } from './install-values.ts';
import { sourceFilesOf } from './project.ts';
import type { FileChange } from './rules.ts';

/**
 * Putting another agent in the place of the one that is installed. The change is the key and nothing else: wherever
 * the old key is written in the project's source, the new key is written. The address around it, the channel, the
 * attributes and everything else on the line keep their exact bytes.
 */

/** A key as it is shown when it is not the person's to read in full: `pk_…wXyZ`. */
export function maskedKey(key: string): string {
    return `pk_…${key.slice(-4)}`;
}

/** The key as a whole word: not a part of a longer key. */
function wholeKey(key: string): RegExp {
    return new RegExp(`(?<![A-Za-z0-9_-])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`, 'g');
}

/**
 * The files to change and what they become. Looked at: the project's own source files, the same ones that are
 * searched for an installed agent (pages, templates, scripts and components; not node_modules, build output or
 * hidden folders). Every file that holds the old key gets the new one in each place: in the install line's address,
 * in an `agentKey`, and in any other place the same key is written.
 */
export function replacementChanges(folder: string, oldKey: string, newKey: string): FileChange[] {
    const changes: FileChange[] = [];
    for (const file of sourceFilesOf(folder)) {
        const before = readText(path.join(folder, file));
        if (before === null || !before.includes(oldKey)) continue;
        const after = before.replace(wholeKey(oldKey), newKey);
        if (after !== before) changes.push({ path: file, before, after });
    }
    return changes;
}

/**
 * Which shapes of the agent are installed with this key: Center stage where the line's address ends in /center.js
 * or the component has `channel` set to center, the chat bubble otherwise. A replacement keeps them as they are.
 */
export function installedChannels(folder: string, files: readonly string[], key: string): Channel[] {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const address = new RegExp(`/w/${escaped}(/center)?\\.js`, 'g');
    const givenToAPackage = new RegExp(`\\bagentKey\\s*[=:]\\s*\\{?\\s*["'\`]${escaped}["'\`]`);
    const found = new Set<Channel>();
    for (const file of files) {
        const text = readText(path.join(folder, file)) ?? '';
        for (const match of text.matchAll(address)) found.add(match[1] ? 'center' : 'bubble');
        if (givenToAPackage.test(text)) found.add(/\bchannel\s*[=:]\s*\{?\s*["'`]center["'`]/.test(text) ? 'center' : 'bubble');
    }
    return found.size === 0 ? ['bubble'] : [...found].sort();
}
