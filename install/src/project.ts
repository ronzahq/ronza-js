import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isFile, isFolder, listFiles, parseJson, readText } from './files.ts';
import { filesGitDoesNotIgnore } from './git.ts';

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
        manifest = parseJson(readFileSync(manifestFile, 'utf8'));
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

/** Tools that build a website into a folder. With one of them in package.json, `public` is input or output of a build, not a folder of pages. */
const BUILD_TOOLS = ['vite', 'webpack', 'webpack-cli', 'rollup', 'esbuild', 'snowpack', 'gulp', 'grunt', '@rspack/core', 'parcel', 'parcel-bundler'];

/** Static-site generators known by a package. Their pages are made from templates, so a page is never edited. */
const GENERATOR_PACKAGES: ReadonlyArray<{ readonly packages: readonly string[]; readonly name: string }> = [
    { packages: ['@11ty/eleventy', 'eleventy'], name: 'Eleventy' },
    { packages: ['hexo'], name: 'Hexo' },
    { packages: ['vitepress'], name: 'VitePress' },
    { packages: ['vuepress', '@vuepress/core'], name: 'VuePress' },
    { packages: ['@docusaurus/core'], name: 'Docusaurus' },
    { packages: ['gatsby'], name: 'Gatsby' },
    { packages: ['hugo-bin', 'hugo-extended'], name: 'Hugo' },
    { packages: ['parcel', 'parcel-bundler'], name: 'Parcel' },
];

/**
 * The static-site generator this project is built with, or null. Known by a package (above), or by its files:
 * Jekyll is `_config.yml` beside a `Gemfile`; Hugo is `hugo.toml`, `hugo.yaml`, `hugo.yml` or `hugo.json`, or a
 * `config.toml` beside a `themes` or a `layouts` folder.
 */
export function staticSiteGenerator(project: Project): string | null {
    const byPackage = GENERATOR_PACKAGES.find((generator) => generator.packages.some((name) => project.dependencyNames.has(name)));
    if (byPackage) return byPackage.name;
    const has = (name: string) => existsSync(path.join(project.folder, name));
    if ((has('_config.yml') || has('_config.yaml')) && has('Gemfile')) return 'Jekyll';
    if (['hugo.toml', 'hugo.yaml', 'hugo.yml', 'hugo.json'].some(has)) return 'Hugo';
    if (has('config.toml') && (isFolder(path.join(project.folder, 'themes')) || isFolder(path.join(project.folder, 'layouts')))) return 'Hugo';
    return null;
}

const HTML_PAGE = /\.html?$/i;

/**
 * The HTML pages of a plain website: in the folder and one level down. At most 51 are listed, so that "more than
 * 50" can be told. Left out, because a build writes them: the usual output folders, `public` when package.json
 * names a build tool or a generator, and, inside a git repository, every page that git ignores.
 */
export function htmlPages(project: Project): string[] {
    const hasBuildTool = BUILD_TOOLS.some((name) => project.dependencyNames.has(name)) || staticSiteGenerator(project) !== null;
    const pages = listFiles(project.folder, '.', {
        depth: 1,
        keep: (name) => HTML_PAGE.test(name),
        atMost: 51,
        alsoSkip: hasBuildTool ? new Set(['public']) : undefined,
    });
    const notIgnored = filesGitDoesNotIgnore(project.folder, ['*.html', '*.htm', '*.HTML', '*.HTM']);
    return notIgnored === null ? pages : pages.filter((page) => notIgnored.has(page));
}

/** Frameworks this version names and sends to a guide. The first match wins, so the more specific ones come first. */
const NAMED_FRAMEWORKS: ReadonlyArray<{ readonly packages: readonly string[]; readonly name: string; readonly guide: GuideSlug }> = [
    { packages: ['nuxt', 'nuxt3'], name: 'Nuxt', guide: 'coding-assistant' },
    { packages: ['@sveltejs/kit'], name: 'SvelteKit', guide: 'coding-assistant' },
    { packages: ['@remix-run/react', '@remix-run/dev', '@remix-run/node'], name: 'Remix', guide: 'coding-assistant' },
    { packages: ['gatsby'], name: 'Gatsby', guide: 'coding-assistant' },
    // Before Vue and React: these are built with one of them.
    { packages: ['@docusaurus/core'], name: 'Docusaurus', guide: 'coding-assistant' },
    { packages: ['vitepress'], name: 'VitePress', guide: 'coding-assistant' },
    { packages: ['vuepress', '@vuepress/core'], name: 'VuePress', guide: 'coding-assistant' },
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
    // A static-site generator makes its pages from templates: the pages in the folder are not where the line goes.
    const generator = staticSiteGenerator(project);
    if (generator !== null) return { kind: 'named', name: generator, guide: 'coding-assistant' };
    if (htmlPages(project).length > 0) return { kind: 'rule', rule: 'html' };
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

const KEY_IN_AN_ADDRESS = /\/w\/(pk_[A-Za-z0-9_-]+)(?:\/center)?\.js/g;
const KEY_GIVEN_TO_A_PACKAGE = /\bagentKey\s*[=:]\s*\{?\s*["'`](pk_[A-Za-z0-9_-]+)["'`]/g;

/**
 * The public keys of the agent that is installed, read from the files `findExistingInstall` named: the key in the
 * install line's address, and the `agentKey` written in the source. Each key once. Empty when the key is not written
 * in the source (it comes from a setting, say).
 */
export function installedAgentKeys(folder: string, files: readonly string[]): string[] {
    const keys = new Set<string>();
    for (const file of files) {
        const text = readText(path.join(folder, file)) ?? '';
        for (const pattern of [KEY_IN_AN_ADDRESS, KEY_GIVEN_TO_A_PACKAGE]) {
            for (const match of text.matchAll(pattern)) keys.add(match[1]);
        }
    }
    return [...keys];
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

/** The folders from `folder` up to `top` (or `folder` alone when there is no `top` above it), nearest first. */
export function foldersUpTo(folder: string, top: string | null): string[] {
    const start = path.resolve(folder);
    const end = top === null ? start : path.resolve(top);
    const folders = [start];
    if (start === end || !start.startsWith(end + path.sep)) return folders;
    let current = start;
    while (current !== end) {
        current = path.dirname(current);
        folders.push(current);
    }
    return folders;
}

export interface FoundPackageManager {
    readonly manager: PackageManager;
    /** The folder that holds the lockfile, or null when there is none (npm is then assumed). */
    readonly lockfileFolder: string | null;
}

/**
 * The package manager, from the lockfile: bun, yarn, pnpm, otherwise npm. Looks in the project's folder and, when
 * the project is inside a git repository (`repositoryRoot`), in the folders above it up to the repository's top:
 * a project in a monorepo has its lockfile there.
 */
export function findPackageManager(folder: string, repositoryRoot: string | null = null): FoundPackageManager {
    for (const current of foldersUpTo(folder, repositoryRoot)) {
        for (const [lockfile, manager] of LOCKFILES) if (existsSync(path.join(current, lockfile))) return { manager, lockfileFolder: current };
        if (existsSync(path.join(current, 'package-lock.json'))) return { manager: 'npm', lockfileFolder: current };
    }
    return { manager: 'npm', lockfileFolder: null };
}

export function detectPackageManager(folder: string, repositoryRoot: string | null = null): PackageManager {
    return findPackageManager(folder, repositoryRoot).manager;
}

/**
 * Which yarn the project uses: its major version. Yarn 1, 2, and 3 and later each need something different to add
 * a package without running scripts. Read from the project, nearest folder first: the `packageManager` field of
 * package.json (`yarn@4.5.1`); then the lockfile's own format (`# yarn lockfile v1` is yarn 1; `__metadata` with
 * version 4 or lower is yarn 2, 5 to 7 is yarn 3, 8 and above is yarn 4). When only a `.yarnrc.yml` says that it is
 * not yarn 1, or nothing says anything, `yarn --version` is asked (`askYarn`); when that does not answer, the
 * oldest it can be: 2 with a `.yarnrc.yml`, otherwise 1.
 */
export function yarnMajorVersion(folder: string, repositoryRoot: string | null, askYarn: () => string | null): number {
    const folders = foldersUpTo(folder, repositoryRoot);
    for (const current of folders) {
        try {
            const manifest = parseJson(readFileSync(path.join(current, 'package.json'), 'utf8')) as { packageManager?: unknown } | null;
            const named = typeof manifest?.packageManager === 'string' ? /^yarn@(\d+)\./.exec(manifest.packageManager) : null;
            if (named) return Number(named[1]);
        } catch {
            // No package.json here, or not JSON: the next source.
        }
    }
    for (const current of folders) {
        const lockfile = readText(path.join(current, 'yarn.lock'));
        if (lockfile === null) continue;
        const format = /^__metadata:\s*\r?\n\s+version: (\d+)/m.exec(lockfile);
        if (format) return Number(format[1]) >= 8 ? 4 : Number(format[1]) >= 5 ? 3 : 2;
        if (lockfile.includes('# yarn lockfile v1')) return 1;
    }
    const notYarn1 = folders.some((current) => existsSync(path.join(current, '.yarnrc.yml')));
    const answered = /^(\d+)\./.exec((askYarn() ?? '').trim());
    const oldestItCanBe = notYarn1 ? 2 : 1;
    return answered ? Math.max(Number(answered[1]), oldestItCanBe) : oldestItCanBe;
}

export interface PackageCommand {
    readonly command: string;
    readonly args: string[];
    /** Settings the command is run with, as environment variables. */
    readonly env: Record<string, string>;
    /** False when this package manager has no way to add a package without running scripts: the command is then shown to the person and never run. */
    readonly runs: boolean;
}

/**
 * The command that adds a package, made so that no install script runs: neither the packages' nor the project's
 * own. The installer adds one package; it never starts or builds anything of the project.
 *
 *   - npm, pnpm, bun and yarn 1: `--ignore-scripts`.
 *   - yarn 3 and later: the setting `enableScripts` switched off through its environment variable
 *     (`YARN_ENABLE_SCRIPTS=false`), which keeps the packages' scripts from running, and `--mode=skip-build`, which
 *     skips the build step altogether. Both, because yarn's documentation says of the setting that a workspace's
 *     own postinstall scripts are still run with it.
 *   - yarn 2: it reads the same setting, with the same exception for the project's own scripts, and its `add` has
 *     no way to skip the build. So there is no command the installer may run; it shows `yarn add` for the person.
 */
export function addPackageCommand(manager: PackageManager, packageName: string, yarnMajor: number = 1): PackageCommand {
    if (manager === 'yarn' && yarnMajor === 2) return { command: 'yarn', args: ['add', packageName], env: {}, runs: false };
    if (manager === 'yarn' && yarnMajor >= 3) return { command: 'yarn', args: ['add', '--mode=skip-build', packageName], env: { YARN_ENABLE_SCRIPTS: 'false' }, runs: true };
    return { command: manager, args: [manager === 'npm' ? 'install' : 'add', '--ignore-scripts', packageName], env: {}, runs: true };
}

/** The command as it is shown: its settings first, the way a shell takes them (`YARN_ENABLE_SCRIPTS=false yarn add ...`). */
export function packageCommandText(command: PackageCommand): string {
    return [...Object.entries(command.env).map(([name, value]) => `${name}=${value}`), command.command, ...command.args].join(' ');
}
