import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isFile, isFolder, listFiles, readText } from './files.ts';

/**
 * Looking at the project: what it is built with, whether the agent is already in it, and which package manager it
 * uses. All from files in the project's folder; nothing is run and nothing leaves the machine.
 */

/** The five kinds of project the installer edits. Also the values of `--framework`. */
export const RULE_NAMES = ['html', 'react-vite', 'nextjs', 'astro', 'express-pug'] as const;
export type RuleName = (typeof RULE_NAMES)[number];

/** How each kind is called when the installer talks about it. */
export const RULE_TITLES: Readonly<Record<RuleName, string>> = {
    html: 'plain HTML pages',
    'react-vite': 'React with Vite',
    nextjs: 'Next.js with an app folder',
    astro: 'Astro',
    'express-pug': 'Express with Pug templates',
};

/** The guides on ronza.ai that a project can be sent to: `<site>/docs/install/<slug>`. */
export type GuideSlug = 'react' | 'nextjs' | 'vue' | 'angular' | 'coding-assistant';

export interface Project {
    readonly folder: string;
    readonly hasManifest: boolean;
    /** Every name under dependencies and devDependencies of package.json. */
    readonly dependencyNames: ReadonlySet<string>;
}

export type ProjectReading =
    | { readonly ok: true; readonly project: Project }
    | { readonly ok: false; readonly problem: string };

export type Recognition =
    | { readonly kind: 'rule'; readonly rule: RuleName }
    /** Known by name, with a guide, and not edited by this version. */
    | { readonly kind: 'named'; readonly name: string; readonly guide: GuideSlug }
    | { readonly kind: 'unknown' };

export function readProject(folder: string): ProjectReading {
    if (!isFolder(folder)) return { ok: false, problem: `${folder} is not a folder.` };
    const manifestFile = path.join(folder, 'package.json');
    if (!isFile(manifestFile)) return { ok: true, project: { folder, hasManifest: false, dependencyNames: new Set() } };
    let manifest: unknown;
    try {
        manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    } catch {
        return { ok: false, problem: 'package.json in this folder is not valid JSON.' };
    }
    const dependencyNames = new Set<string>();
    for (const field of ['dependencies', 'devDependencies']) {
        const dependencies = (manifest as Record<string, unknown> | null)?.[field];
        if (dependencies && typeof dependencies === 'object') for (const name of Object.keys(dependencies)) dependencyNames.add(name);
    }
    return { ok: true, project: { folder, hasManifest: true, dependencyNames } };
}

const LAYOUT_EXTENSIONS = ['tsx', 'jsx', 'js'] as const;

/** The root layouts of a Next.js app folder, as project paths: those of `app/`, or else those of `src/app/`. */
export function nextRootLayouts(folder: string): string[] {
    for (const appFolder of ['app', 'src/app']) {
        const layouts = LAYOUT_EXTENSIONS.map((extension) => `${appFolder}/layout.${extension}`).filter((layout) => isFile(path.join(folder, layout)));
        if (layouts.length > 0) return layouts;
    }
    return [];
}

/** The HTML pages of a plain website: in the folder and one level down. At most 51 are listed, so that "more than 50" can be told. */
export function htmlPages(folder: string): string[] {
    return listFiles(folder, '.', { depth: 1, keep: (name) => /\.html?$/i.test(name), atMost: 51 });
}

/** Frameworks this version names and sends to a guide. The first match wins, so the more specific ones come first. */
const NAMED_FRAMEWORKS: ReadonlyArray<{ readonly packages: readonly string[]; readonly name: string; readonly guide: GuideSlug }> = [
    { packages: ['nuxt', 'nuxt3'], name: 'Nuxt', guide: 'coding-assistant' },
    { packages: ['@sveltejs/kit'], name: 'SvelteKit', guide: 'coding-assistant' },
    { packages: ['@remix-run/react', '@remix-run/dev', '@remix-run/node'], name: 'Remix', guide: 'coding-assistant' },
    { packages: ['gatsby'], name: 'Gatsby', guide: 'coding-assistant' },
    { packages: ['@angular/core'], name: 'Angular', guide: 'angular' },
    { packages: ['vue'], name: 'Vue', guide: 'vue' },
];

/** Frameworks that come after the Vite and React rule: a project with one of these is not a folder of plain pages. */
const OTHER_FRAMEWORKS: ReadonlyArray<{ readonly packages: readonly string[]; readonly name: string; readonly guide: GuideSlug }> = [
    { packages: ['react', 'react-dom'], name: 'React', guide: 'react' },
    { packages: ['svelte'], name: 'Svelte', guide: 'coding-assistant' },
    { packages: ['solid-js'], name: 'Solid', guide: 'coding-assistant' },
    { packages: ['preact'], name: 'Preact', guide: 'coding-assistant' },
    { packages: ['@builder.io/qwik'], name: 'Qwik', guide: 'coding-assistant' },
    { packages: ['ember-source'], name: 'Ember', guide: 'coding-assistant' },
];

export function recognise(project: Project): Recognition {
    const has = (name: string) => project.dependencyNames.has(name);
    const firstOf = (list: typeof NAMED_FRAMEWORKS) => list.find((framework) => framework.packages.some(has));

    if (has('next')) {
        if (nextRootLayouts(project.folder).length > 0) return { kind: 'rule', rule: 'nextjs' };
        const hasPagesFolder = isFolder(path.join(project.folder, 'pages')) || isFolder(path.join(project.folder, 'src', 'pages'));
        return { kind: 'named', name: hasPagesFolder ? 'Next.js with a pages folder' : 'Next.js', guide: 'nextjs' };
    }
    // Before the named ones: an Astro site may use Vue or React components and is still an Astro site.
    if (has('astro')) return { kind: 'rule', rule: 'astro' };
    const named = firstOf(NAMED_FRAMEWORKS);
    if (named) return { kind: 'named', name: named.name, guide: named.guide };
    if (has('vite') && has('react')) return { kind: 'rule', rule: 'react-vite' };
    const other = firstOf(OTHER_FRAMEWORKS);
    if (other) return { kind: 'named', name: other.name, guide: other.guide };
    if (has('express') && has('pug')) return { kind: 'rule', rule: 'express-pug' };
    if (htmlPages(project.folder).length > 0) return { kind: 'rule', rule: 'html' };
    return { kind: 'unknown' };
}

/** Which guide a rule's projects read, for what is left to a person afterwards. */
export function guideOfRule(rule: RuleName): GuideSlug | null {
    if (rule === 'react-vite') return 'react';
    if (rule === 'nextjs') return 'nextjs';
    return null;
}

const SOURCE_FILE = /\.(html?|[cm]?[jt]sx?|vue|svelte|astro|pug|jade|ejs|hbs|handlebars|njk|liquid|php|erb|twig|mdx)$/i;
/** The install line's address: on cdn.ronza.ai, or the same path on another host (a local setup). */
const INSTALL_ADDRESS = /cdn\.ronza\.ai\/w\/|\/w\/pk_[A-Za-z0-9_-]+(?:\/center)?\.js/;
const PACKAGE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]@ronza\.ai\//;

/**
 * The files where the agent is already installed: those that carry the install line's address or import one of the
 * `@ronza.ai/` packages. Looks at the project's own source, at most 5,000 files and 8 folders deep.
 */
export function findExistingInstall(folder: string): string[] {
    return listFiles(folder, '.', { depth: 8, keep: (name) => SOURCE_FILE.test(name), atMost: 5000 }).filter((file) => {
        const text = readText(path.join(folder, file));
        return text !== null && (INSTALL_ADDRESS.test(text) || PACKAGE_IMPORT.test(text));
    });
}

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
    ['bun.lockb', 'bun'],
    ['bun.lock', 'bun'],
    ['yarn.lock', 'yarn'],
    ['pnpm-lock.yaml', 'pnpm'],
];

/** Every lockfile name a package manager may write in the project's folder. */
export const LOCKFILE_NAMES: readonly string[] = [...LOCKFILES.map(([name]) => name), 'package-lock.json', 'npm-shrinkwrap.json'];

/**
 * The package manager, from the lockfile: bun, yarn, pnpm, otherwise npm. Looks in the project's folder and, when
 * the project is inside a git repository (`repositoryRoot`), in the folders above it up to the repository's top:
 * a project in a monorepo has its lockfile there.
 */
export function detectPackageManager(folder: string, repositoryRoot: string | null = null): PackageManager {
    let current = path.resolve(folder);
    const top = repositoryRoot === null ? current : path.resolve(repositoryRoot);
    for (;;) {
        for (const [lockfile, manager] of LOCKFILES) if (existsSync(path.join(current, lockfile))) return manager;
        if (existsSync(path.join(current, 'package-lock.json'))) return 'npm';
        const parent = path.dirname(current);
        if (current === top || parent === current || !current.startsWith(top)) return 'npm';
        current = parent;
    }
}

export function addPackageCommand(manager: PackageManager, packageName: string): { command: string; args: string[] } {
    return { command: manager, args: [manager === 'npm' ? 'install' : 'add', packageName] };
}
