import path from 'node:path';
import { isFile } from './files.ts';

/**
 * The project's own files that a source file imports: a component beside it, or one from the project's root behind
 * an alias. This is read from the import lines alone, which is enough to ask one question of a layout: does a
 * component it renders hold a sign-in form?
 *
 * A path that starts with a dot is read from the file's own folder. One that starts with `@` or `~` is tried from
 * `src` and from the project's folder, which is where those aliases point by convention (`@/components/header`,
 * `~/components/Header.astro`, `@components/Header.astro`); a package of the same shape of name (`@acme/dialog`) is
 * no file of the project and is passed over. A line that only passes names on (`export * from './all'`) is not an
 * import of this file, and types are not components.
 */
const IMPORT = /\bimport\s+(?!type\b)(?:[\w$*{}\s,]+\s+from\s+)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
/** What a file that renders something is called. Styles, images and data hold no form. */
const COMPONENT_OR_CODE = /\.(?:[cm]?[jt]sx?|astro|vue|svelte|mdx)$/;
const ENDINGS = ['', '.tsx', '.jsx', '.ts', '.js', '.astro', '.vue', '.svelte', '/index.tsx', '/index.jsx', '/index.ts', '/index.js'];

/** As project paths with forward slashes, in the order they are imported, each once. `fromFile` is a project path. */
export function importedProjectFiles(folder: string, fromFile: string, source: string): string[] {
    const found: string[] = [];
    for (const match of source.matchAll(IMPORT)) {
        const target = match[1] ?? match[2];
        let bases: string[];
        if (target.startsWith('.')) bases = [path.posix.join(path.posix.dirname(fromFile), target)];
        else if (/^[@~]/.test(target)) bases = [`src/${target.replace(/^[@~]\/?/, '')}`, target.replace(/^[@~]\/?/, '')];
        else continue;
        for (const base of bases) {
            const normal = path.posix.normalize(base);
            // Never out of the project.
            if (normal.startsWith('..') || path.posix.isAbsolute(normal)) continue;
            const file = ENDINGS.map((ending) => normal + ending).find((candidate) => COMPONENT_OR_CODE.test(candidate) && isFile(path.join(folder, candidate)));
            if (file !== undefined) {
                if (!found.includes(file) && file !== fromFile) found.push(file);
                break;
            }
        }
    }
    return found;
}
