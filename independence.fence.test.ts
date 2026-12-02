import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * These packages are developed inside Ronza's private repository and published from this folder alone. So the
 * folder must build and be tested with nothing from outside it: no import of the platform's packages, no relative
 * path that climbs out of it, no tsconfig that extends one outside it, no dependency on `@agent-saas/*`.
 * `@ronza.ai/web` is what runs on customers' pages, so it has no dependency at all.
 */
const sdkRoot = path.dirname(fileURLToPath(import.meta.url));

const PLATFORM_SCOPE = '@agent' + '-saas/';
const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const IMPORT_SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

function walk(dir: string, keep: (name: string) => boolean): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) found.push(...walk(full, keep));
        else if (keep(entry.name)) found.push(full);
    }
    return found;
}

function isInside(root: string, target: string): boolean {
    return target === root || target.startsWith(root + path.sep);
}

/** Imports that reach the platform or climb out of the root. */
export function importsLeavingRoot(root: string): string[] {
    const offenders: string[] = [];
    for (const file of walk(root, (name) => SOURCE_FILE.test(name))) {
        for (const match of readFileSync(file, 'utf8').matchAll(IMPORT_SPECIFIER)) {
            const specifier = match[1];
            const leaves = specifier.startsWith(PLATFORM_SCOPE)
                || (specifier.startsWith('.') && !isInside(root, path.resolve(path.dirname(file), specifier)));
            if (leaves) offenders.push(`${path.relative(root, file)} imports ${specifier}`);
        }
    }
    return offenders;
}

/** tsconfig files that extend one outside the root (the platform's tsconfig.base.json, say). */
export function tsconfigsLeavingRoot(root: string): string[] {
    const offenders: string[] = [];
    for (const file of walk(root, (name) => /^tsconfig.*\.json$/.test(name))) {
        const extendsMatch = /"extends"\s*:\s*"([^"]+)"/.exec(readFileSync(file, 'utf8'));
        if (!extendsMatch) continue;
        const target = extendsMatch[1];
        const leaves = target.startsWith(PLATFORM_SCOPE)
            || (target.startsWith('.') && !isInside(root, path.resolve(path.dirname(file), target)));
        if (leaves) offenders.push(`${path.relative(root, file)} extends ${target}`);
    }
    return offenders;
}

type Manifest = { name?: string } & Partial<Record<(typeof DEPENDENCY_FIELDS)[number], Record<string, string>>>;

function manifests(root: string): Array<{ file: string; manifest: Manifest }> {
    return walk(root, (name) => name === 'package.json').map((file) => ({ file, manifest: JSON.parse(readFileSync(file, 'utf8')) as Manifest }));
}

/** Dependencies on the platform, or on any local path or workspace package that is not one of ours. */
export function dependenciesLeavingRoot(root: string): string[] {
    const offenders: string[] = [];
    for (const { file, manifest } of manifests(root)) {
        for (const field of DEPENDENCY_FIELDS) {
            for (const [name, range] of Object.entries(manifest[field] ?? {})) {
                const local = /^(workspace|link|file|portal):/.test(range);
                if (name.startsWith(PLATFORM_SCOPE) || (local && !name.startsWith('@ronza.ai/'))) {
                    offenders.push(`${path.relative(root, file)} ${field} ${name}@${range}`);
                }
            }
        }
    }
    return offenders;
}

describe('this repository stands on its own', () => {
    it('imports nothing from the platform, and no relative path leaves this folder', () => {
        expect(importsLeavingRoot(sdkRoot)).toEqual([]);
    });

    it('extends no tsconfig outside this folder', () => {
        expect(tsconfigsLeavingRoot(sdkRoot)).toEqual([]);
    });

    it('depends on nothing of the platform', () => {
        expect(dependenciesLeavingRoot(sdkRoot)).toEqual([]);
    });

    it('@ronza.ai/web has no runtime dependency at all', () => {
        const web = manifests(sdkRoot).find(({ manifest }) => manifest.name === '@ronza.ai/web');
        expect(web, 'web/package.json').toBeDefined();
        expect(web?.manifest.dependencies ?? {}).toEqual({});
        expect(web?.manifest.peerDependencies ?? {}).toEqual({});
        expect(web?.manifest.optionalDependencies ?? {}).toEqual({});
    });

    it('every package ships the same MIT license as the root LICENSE', () => {
        const license = readFileSync(path.join(sdkRoot, 'LICENSE'), 'utf8');
        expect(license).toMatch(/^MIT License\n\nCopyright \(c\) 2026 Ronza\n/);
        for (const { file } of manifests(sdkRoot)) {
            expect(readFileSync(path.join(path.dirname(file), 'LICENSE'), 'utf8'), path.relative(sdkRoot, file)).toBe(license);
        }
    });
});

describe('the fence catches what it is for', () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'sdk-fence-'));
    afterAll(() => rmSync(fixtureRoot, { recursive: true, force: true }));

    function plant(relativePath: string, content: string): void {
        const full = path.join(fixtureRoot, relativePath);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, content);
    }

    plant('pkg/src/platform.ts', `import { thing } from '${PLATFORM_SCOPE}core';\n`);
    // Written in two parts, so this file's own text is not read as an import that climbs out of this folder.
    plant('pkg/src/climbs.ts', "export { other } from " + "'../../../packages/core/src/index.ts';\n");
    plant('pkg/src/fine.ts', "import { sibling } from './sibling.ts';\nimport React from 'react';\n");
    plant('pkg/src/dynamic.ts', `const lazy = () => import('${PLATFORM_SCOPE}secrets');\n`);
    plant('pkg/tsconfig.json', '{ "extends": "../../tsconfig.base.json" }');
    plant('pkg/package.json', JSON.stringify({ name: 'x', devDependencies: { [`${PLATFORM_SCOPE}core`]: 'workspace:*', other: 'link:../../elsewhere', '@ronza.ai/web': 'workspace:^' } }));

    it('finds platform imports and relative paths that climb out', () => {
        expect(importsLeavingRoot(fixtureRoot).sort()).toEqual([
            `pkg/src/climbs.ts imports ../../../packages/core/src/index.ts`,
            `pkg/src/dynamic.ts imports ${PLATFORM_SCOPE}secrets`,
            `pkg/src/platform.ts imports ${PLATFORM_SCOPE}core`,
        ]);
    });

    it('finds a tsconfig that extends one outside', () => {
        expect(tsconfigsLeavingRoot(fixtureRoot)).toEqual(['pkg/tsconfig.json extends ../../tsconfig.base.json']);
    });

    it('finds platform and foreign local dependencies, and allows our own', () => {
        expect(dependenciesLeavingRoot(fixtureRoot).sort()).toEqual([
            `pkg/package.json devDependencies ${PLATFORM_SCOPE}core@workspace:*`,
            'pkg/package.json devDependencies other@link:../../elsewhere',
        ]);
    });
});
