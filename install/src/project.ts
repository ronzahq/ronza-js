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
    /** The words of the commands under scripts of package.json (`zola`, `build`, `--minify`): a generator may be named only there. */
    readonly scriptWords: ReadonlySet<string>;
    /** The `main` of package.json, when it names a file. */
    readonly mainFile: string | null;
}

export type ProjectReading =
    | { readonly ok: true; readonly project: Project }
    | { readonly ok: false; readonly problem: string };

export type Recognition =
    | { readonly kind: 'rule'; readonly rule: RuleName }
    /** Known by name, with a guide, and not edited by this version. `phrase` is how it is said in a sentence: "an Angular app". */
    | {
        readonly kind: 'named'; readonly name: string; readonly phrase: string; readonly guide: GuideSlug;
        /** Set for a project that is not a website at all (a desktop app, a browser extension): there is no page of a website in it to add the agent to. */
        readonly notAWebsite?: true;
    }
    | { readonly kind: 'unknown' };

export function readProject(folder: string): ProjectReading {
    if (!isFolder(folder)) return { ok: false, problem: `${folder} is not a folder.` };
    const manifestFile = path.join(folder, 'package.json');
    if (!isFile(manifestFile)) return { ok: true, project: { folder, hasManifest: false, dependencyNames: new Set(), scriptWords: new Set(), mainFile: null } };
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
    const scriptWords = new Set<string>();
    const scripts = (manifest as Record<string, unknown> | null)?.scripts;
    if (scripts && typeof scripts === 'object') {
        for (const command of Object.values(scripts)) {
            if (typeof command !== 'string') continue;
            // Each word of the command, and for a path its last part: `node_modules/.bin/eleventy` is `eleventy`.
            for (const word of command.split(/[^A-Za-z0-9@/._-]+/)) scriptWords.add(word.slice(word.lastIndexOf('/') + 1));
        }
    }
    const main = (manifest as Record<string, unknown> | null)?.main;
    return { ok: true, project: { folder, hasManifest: true, dependencyNames, scriptWords, mainFile: typeof main === 'string' && main !== '' ? main : null } };
}

/** The app folder of a Next.js project, as a project path: `app`, or else `src/app`. Null when it has neither. */
export function nextAppFolder(folder: string): string | null {
    return ['app', 'src/app'].find((appFolder) => isFolder(path.join(folder, appFolder))) ?? null;
}

/** Every layout file under the app folder of a Next.js project, at any depth, as project paths. */
export function nextLayouts(folder: string): string[] {
    const appFolder = nextAppFolder(folder);
    if (appFolder === null) return [];
    return listFiles(folder, appFolder, { depth: 10, keep: (name) => /^layout\.(tsx|jsx|js|ts)$/.test(name), atMost: 2000 });
}

/**
 * True when the app folder holds files of the App Router: a layout or a page, at any depth. A folder that is only
 * called `app` (the project's own code, beside a pages folder) has none.
 */
function hasAppRouterFiles(folder: string): boolean {
    const appFolder = nextAppFolder(folder);
    return appFolder !== null && listFiles(folder, appFolder, { depth: 10, keep: (name) => /^(layout|page)\.(tsx|jsx|js|ts|mdx|md)$/.test(name), atMost: 1 }).length > 0;
}

/** Tools that build a website into a folder. With one of them in package.json, `public` is input or output of a build, not a folder of pages. */
const BUILD_TOOLS = ['vite', 'webpack', 'webpack-cli', 'rollup', 'esbuild', 'snowpack', 'gulp', 'grunt', '@rspack/core', 'parcel', 'parcel-bundler'];

interface Generator {
    /** Packages that name it among the dependencies. */
    readonly packages: readonly string[];
    /** Commands that name it in the scripts of package.json. */
    readonly commands: readonly string[];
    readonly name: string;
    /** How it is said in a sentence. */
    readonly phrase: string;
    /** Not this generator when the project also has this package (Pug with Express is a server's templates, not a generator's). */
    readonly unlessWith?: string;
}

/**
 * Static-site generators and include tools, known by a package or by a command. Their pages are made from templates
 * or pieces, so a page in the folder is never where the line goes.
 */
const GENERATORS: readonly Generator[] = [
    { packages: ['@11ty/eleventy', 'eleventy'], commands: ['eleventy'], name: 'Eleventy', phrase: 'an Eleventy site' },
    { packages: ['hexo'], commands: ['hexo'], name: 'Hexo', phrase: 'a Hexo site' },
    { packages: ['vitepress'], commands: ['vitepress'], name: 'VitePress', phrase: 'a VitePress site' },
    { packages: ['vuepress', '@vuepress/core'], commands: ['vuepress'], name: 'VuePress', phrase: 'a VuePress site' },
    { packages: ['@docusaurus/core'], commands: ['docusaurus'], name: 'Docusaurus', phrase: 'a Docusaurus site' },
    { packages: ['gatsby'], commands: ['gatsby'], name: 'Gatsby', phrase: 'a Gatsby site' },
    { packages: ['hugo-bin', 'hugo-extended'], commands: ['hugo'], name: 'Hugo', phrase: 'a Hugo site' },
    { packages: [], commands: ['jekyll'], name: 'Jekyll', phrase: 'a Jekyll site' },
    { packages: [], commands: ['zola'], name: 'Zola', phrase: 'a Zola site' },
    { packages: ['metalsmith'], commands: ['metalsmith'], name: 'Metalsmith', phrase: 'a Metalsmith site' },
    { packages: ['panini'], commands: ['panini'], name: 'Panini', phrase: 'a Panini site' },
    { packages: ['html-includes'], commands: ['html-includes'], name: 'html-includes', phrase: 'a site built with html-includes' },
    { packages: ['posthtml', 'posthtml-include', 'posthtml-cli'], commands: ['posthtml'], name: 'PostHTML', phrase: 'a site built with PostHTML' },
    { packages: ['gulp-file-include'], commands: [], name: 'gulp-file-include', phrase: 'a site built with gulp-file-include' },
    { packages: ['gulp-nunjucks', 'gulp-nunjucks-render', 'nunjucks'], commands: ['nunjucks'], name: 'Nunjucks', phrase: 'a site built with Nunjucks' },
    { packages: ['handlebars'], commands: [], name: 'Handlebars', phrase: 'a site built with Handlebars' },
    { packages: ['pug', 'pug-cli'], commands: ['pug'], name: 'Pug', phrase: 'a site built with Pug', unlessWith: 'express' },
    { packages: ['parcel', 'parcel-bundler'], commands: ['parcel'], name: 'Parcel', phrase: 'a project built with Parcel' },
];

/**
 * The static-site generator or include tool this project is built with, or null. Known by a package or a command
 * (above), or by its files. Jekyll: `_config.yml` or `_config.yaml` beside a `Gemfile` or any of `_layouts`,
 * `_includes`, `_posts`. Hugo: `hugo.toml`, `hugo.yaml`, `hugo.yml` or `hugo.json`; or `theme.toml`; or
 * `config.toml` or `config.yaml` beside `layouts`, `archetypes` or `themes`; or a `layouts` folder that holds
 * `baseof.html`.
 */
export function staticSiteGenerator(project: Project): { readonly name: string; readonly phrase: string } | null {
    const known = GENERATORS.find((generator) => (generator.unlessWith === undefined || !project.dependencyNames.has(generator.unlessWith))
        && (generator.packages.some((name) => project.dependencyNames.has(name)) || generator.commands.some((command) => project.scriptWords.has(command))));
    if (known) return { name: known.name, phrase: known.phrase };
    const has = (name: string) => existsSync(path.join(project.folder, name));
    const hasFolder = (name: string) => isFolder(path.join(project.folder, name));
    if ((has('_config.yml') || has('_config.yaml')) && (has('Gemfile') || ['_layouts', '_includes', '_posts'].some(hasFolder))) return { name: 'Jekyll', phrase: 'a Jekyll site' };
    const isHugo = ['hugo.toml', 'hugo.yaml', 'hugo.yml', 'hugo.json', 'theme.toml'].some(has)
        || ((has('config.toml') || has('config.yaml')) && ['layouts', 'archetypes', 'themes'].some(hasFolder))
        || has('layouts/baseof.html') || has('layouts/_default/baseof.html');
    return isHugo ? { name: 'Hugo', phrase: 'a Hugo site' } : null;
}

const HTML_PAGE = /\.html?$/i;

/** The most pages the plain-HTML rule changes in one run. */
export const MOST_HTML_PAGES = 300;

/**
 * The `.html` files of a plain website, at every depth. Left out, because a build writes them: the usual output
 * folders, `public` when package.json names a build tool or a generator, and, inside a git repository, every file
 * that git ignores. Which of the files are whole pages, and which belong to a project of another kind in a folder
 * below, is for the rule to say.
 */
export function htmlPages(project: Project): string[] {
    const hasBuildTool = BUILD_TOOLS.some((name) => project.dependencyNames.has(name)) || staticSiteGenerator(project) !== null;
    const pages = listFiles(project.folder, '.', {
        depth: 12,
        keep: (name) => HTML_PAGE.test(name),
        atMost: 5000,
        alsoSkip: hasBuildTool ? new Set(['public']) : undefined,
    });
    const notIgnored = filesGitDoesNotIgnore(project.folder, ['*.html', '*.htm', '*.HTML', '*.HTM']);
    return notIgnored === null ? pages : pages.filter((page) => notIgnored.has(page));
}

interface NamedFramework {
    readonly packages: readonly string[];
    readonly name: string;
    /** How it is said in a sentence, article included: "an Angular app". */
    readonly phrase: string;
    readonly guide: GuideSlug;
}

/** Frameworks this version names and sends to a guide. The first match wins, so the more specific ones come first. */
const NAMED_FRAMEWORKS: readonly NamedFramework[] = [
    { packages: ['nuxt', 'nuxt3'], name: 'Nuxt', phrase: 'a Nuxt app', guide: 'coding-assistant' },
    { packages: ['@sveltejs/kit'], name: 'SvelteKit', phrase: 'a SvelteKit app', guide: 'coding-assistant' },
    { packages: ['@remix-run/react', '@remix-run/dev', '@remix-run/node'], name: 'Remix', phrase: 'a Remix app', guide: 'coding-assistant' },
    // Built with React and Vite, and not a page with a module script: the framework owns the document.
    { packages: ['@react-router/dev'], name: 'React Router', phrase: 'a React Router app in framework mode', guide: 'coding-assistant' },
    { packages: ['@tanstack/react-start', '@tanstack/start'], name: 'TanStack Start', phrase: 'a TanStack Start app', guide: 'coding-assistant' },
    { packages: ['gatsby'], name: 'Gatsby', phrase: 'a Gatsby site', guide: 'coding-assistant' },
    // Before Vue and React: these are built with one of them.
    { packages: ['@docusaurus/core'], name: 'Docusaurus', phrase: 'a Docusaurus site', guide: 'coding-assistant' },
    { packages: ['vitepress'], name: 'VitePress', phrase: 'a VitePress site', guide: 'coding-assistant' },
    { packages: ['vuepress', '@vuepress/core'], name: 'VuePress', phrase: 'a VuePress site', guide: 'coding-assistant' },
    { packages: ['@angular/core'], name: 'Angular', phrase: 'an Angular app', guide: 'angular' },
    { packages: ['vue'], name: 'Vue', phrase: 'a Vue app', guide: 'vue' },
];

/** Frameworks that come after the Vite and React rule: a project with one of these is not a folder of plain pages. */
const OTHER_FRAMEWORKS: readonly NamedFramework[] = [
    { packages: ['react', 'react-dom'], name: 'React', phrase: 'a React app', guide: 'react' },
    { packages: ['svelte'], name: 'Svelte', phrase: 'a Svelte app', guide: 'coding-assistant' },
    { packages: ['solid-js'], name: 'Solid', phrase: 'a Solid app', guide: 'coding-assistant' },
    { packages: ['preact'], name: 'Preact', phrase: 'a Preact app', guide: 'coding-assistant' },
    { packages: ['@builder.io/qwik'], name: 'Qwik', phrase: 'a Qwik app', guide: 'coding-assistant' },
    { packages: ['ember-source'], name: 'Ember', phrase: 'an Ember app', guide: 'coding-assistant' },
];

const REACT_ROUTER_CONFIG = ['ts', 'js', 'mjs', 'mts', 'cjs'].map((extension) => `react-router.config.${extension}`);

/** True when the project's index.html loads a module script: the page a Vite app starts from. */
function hasAPageWithAModuleScript(folder: string): boolean {
    const page = readText(path.join(folder, 'index.html'));
    return page !== null && /<script\b[^>]*\btype\s*=\s*["']?module\b/i.test(page);
}

/** Servers that render a website's pages from templates. `app` is how a project built with one is said in a sentence. */
const SERVER_FRAMEWORKS: ReadonlyArray<{ readonly packages: readonly string[]; readonly name: string; readonly app: string }> = [
    { packages: ['express'], name: 'Express', app: 'an Express app' },
    { packages: ['koa'], name: 'Koa', app: 'a Koa app' },
    { packages: ['fastify'], name: 'Fastify', app: 'a Fastify app' },
    { packages: ['@hapi/hapi', 'hapi'], name: 'hapi', app: 'a hapi app' },
    { packages: ['restify'], name: 'Restify', app: 'a Restify app' },
    { packages: ['sails'], name: 'Sails', app: 'a Sails app' },
    { packages: ['@nestjs/core'], name: 'NestJS', app: 'a NestJS app' },
    { packages: ['@adonisjs/core', 'adonis-framework', 'adonis'], name: 'AdonisJS', app: 'an AdonisJS app' },
    { packages: ['meteor-node-stubs', 'meteor'], name: 'Meteor', app: 'a Meteor app' },
];

/** The template engines a server renders pages with: the packages that bring one, and what `view engine` is set to for it. */
const VIEW_ENGINES: ReadonlyArray<{ readonly packages: readonly string[]; readonly settings: readonly string[]; readonly name: string }> = [
    { packages: ['pug'], settings: ['pug'], name: 'Pug' },
    { packages: ['jade'], settings: ['jade'], name: 'Jade' },
    { packages: ['ejs', 'ejs-mate', 'ejs-locals', 'express-ejs-layouts'], settings: ['ejs'], name: 'EJS' },
    { packages: ['hbs', 'express-handlebars', 'express-hbs', 'handlebars'], settings: ['hbs', 'handlebars'], name: 'Handlebars' },
    { packages: ['nunjucks'], settings: ['njk', 'nunjucks'], name: 'Nunjucks' },
    { packages: ['eta'], settings: ['eta'], name: 'Eta' },
];

const VIEW_ENGINE_SETTING = /['"`]view engine['"`]\s*,\s*['"`]([A-Za-z0-9_-]+)['"`]/;

/**
 * The template engine a server's pages are rendered with, or null. With one engine among the packages it is that
 * one. With several (a project that renders pages with one and uses another for emails), it is the one the app sets
 * as its `view engine`, read from the server's own code; and when the code does not say, the first in the list above.
 */
function viewEngine(project: Project): string | null {
    const present = VIEW_ENGINES.filter((engine) => engine.packages.some((name) => project.dependencyNames.has(name)));
    if (present.length <= 1) return present[0]?.name ?? null;
    const code = listFiles(project.folder, '.', { depth: 3, keep: (name) => /\.[cm]?[jt]s$/.test(name), atMost: 400 });
    for (const file of code) {
        const setting = VIEW_ENGINE_SETTING.exec(readText(path.join(project.folder, file)) ?? '');
        const set = setting ? present.find((engine) => engine.settings.includes(setting[1].toLowerCase())) : undefined;
        if (set) return set.name;
    }
    return present[0].name;
}

/** Folders a server keeps its templates in. An `.html` file in one of them is a template (many engines render `.html`), not a page as it is sent. */
const TEMPLATE_FOLDERS = new Set(['views', 'templates', 'layouts']);

function hasHtmlTemplates(folder: string): boolean {
    return listFiles(folder, '.', { depth: 6, keep: (name) => HTML_PAGE.test(name), atMost: 2000 })
        .some((file) => file.split('/').slice(0, -1).some((name) => TEMPLATE_FOLDERS.has(name)));
}

/**
 * What a project is when it is not a website at all, or null: an Electron app (`electron` among its packages,
 * unless its `main` is a web server that does not use it), a browser extension (a `manifest.json` with a
 * `manifest_version`; a web app's manifest has none), a Capacitor or a Cordova app. Its `index.html` is a window of
 * an app, not a page that visitors open, and it is never edited.
 */
function kindThatIsNotAWebsite(project: Project): { readonly name: string; readonly phrase: string } | null {
    const { folder } = project;
    const has = (name: string) => project.dependencyNames.has(name);
    if (has('electron')) {
        const main = project.mainFile === null ? null : readText(path.join(folder, project.mainFile));
        const mainIsAWebServer = main !== null && /\.listen\s*\(/.test(main) && !/electron/i.test(main);
        if (!mainIsAWebServer) return { name: 'Electron', phrase: 'an Electron app' };
    }
    for (const file of ['manifest.json', 'src/manifest.json', 'public/manifest.json']) {
        try {
            const manifest = parseJson(readText(path.join(folder, file)) ?? 'null') as { manifest_version?: unknown } | null;
            if (manifest !== null && typeof manifest === 'object' && typeof manifest.manifest_version === 'number') return { name: 'Browser extension', phrase: 'a browser extension' };
        } catch {
            // Not JSON: not a manifest this can read.
        }
    }
    if (has('@capacitor/core') || ['capacitor.config.ts', 'capacitor.config.js', 'capacitor.config.json'].some((file) => isFile(path.join(folder, file)))) {
        return { name: 'Capacitor', phrase: 'a Capacitor app' };
    }
    if (['cordova', 'cordova-android', 'cordova-ios'].some(has) || /<widget\b/.test(readText(path.join(folder, 'config.xml')) ?? '')) return { name: 'Cordova', phrase: 'a Cordova app' };
    return null;
}

export function recognise(project: Project): Recognition {
    const has = (name: string) => project.dependencyNames.has(name);
    const firstOf = (list: readonly NamedFramework[]) => list.find((framework) => framework.packages.some(has));
    const named = (framework: { name: string; phrase: string; guide?: GuideSlug }): Recognition => (
        { kind: 'named', name: framework.name, phrase: framework.phrase, guide: framework.guide ?? 'coding-assistant' }
    );

    // Before anything else: an app that is not a website may be built with the same tools as one.
    const notAWebsite = kindThatIsNotAWebsite(project);
    if (notAWebsite !== null) return { kind: 'named', name: notAWebsite.name, phrase: notAWebsite.phrase, guide: 'coding-assistant', notAWebsite: true };

    if (has('next')) {
        // An app folder with App Router files in it goes to the rule, which finds the root layout or says in a
        // sentence why it cannot. So does an app folder with none when there is no pages folder to explain it.
        const hasPagesFolder = isFolder(path.join(project.folder, 'pages')) || isFolder(path.join(project.folder, 'src', 'pages'));
        if (hasAppRouterFiles(project.folder) || (nextAppFolder(project.folder) !== null && !hasPagesFolder)) return { kind: 'rule', rule: 'nextjs' };
        return hasPagesFolder
            ? named({ name: 'Next.js with a pages folder', phrase: 'a Next.js project with a pages folder', guide: 'nextjs' })
            : named({ name: 'Next.js', phrase: 'a Next.js project without an app folder', guide: 'nextjs' });
    }
    // Before the named ones: an Astro site may use Vue or React components and is still an Astro site.
    if (has('astro')) return { kind: 'rule', rule: 'astro' };
    const framework = firstOf(NAMED_FRAMEWORKS);
    if (framework) return named(framework);
    if (REACT_ROUTER_CONFIG.some((file) => isFile(path.join(project.folder, file)))) return named({ name: 'React Router', phrase: 'a React Router app in framework mode' });
    // Vite and React, and a page that starts the app: without that page it is some other kind of React app.
    if (has('vite') && has('react') && hasAPageWithAModuleScript(project.folder)) return { kind: 'rule', rule: 'react-vite' };
    const other = firstOf(OTHER_FRAMEWORKS);
    // A website whose pages a server renders from templates is named by its server and its template engine. A
    // library such as React, used for components inside those pages, does not make it an app of that library: that
    // takes an app of its own, which shows as a page that starts it or as the tool that builds it.
    const server = SERVER_FRAMEWORKS.find((framework) => framework.packages.some(has));
    const hasAnAppOfItsOwn = other !== undefined
        && (['vite', 'react-scripts', '@craco/craco', 'parcel', 'parcel-bundler'].some(has) || ['index.html', 'public/index.html', 'src/index.html'].some((file) => isFile(path.join(project.folder, file))));
    if (server !== undefined && !hasAnAppOfItsOwn) {
        const engine = viewEngine(project);
        if (engine === 'Pug' && has('express')) return { kind: 'rule', rule: 'express-pug' };
        if (engine !== null) return named({ name: `${server.name} with ${engine}`, phrase: `${server.app} with ${engine} templates` });
        // No engine among the packages, and `.html` files where a server keeps its templates: they are rendered, not sent as they are.
        if (hasHtmlTemplates(project.folder)) return named({ name: server.name, phrase: `a site whose pages are rendered by ${server.name} templates` });
    }
    if (other) return named(other);
    if (has('express') && has('pug')) return { kind: 'rule', rule: 'express-pug' };
    // A static-site generator makes its pages from templates: the pages in the folder are not where the line goes.
    const generator = staticSiteGenerator(project);
    if (generator !== null) return named(generator);
    if (htmlPages(project).length > 0) return { kind: 'rule', rule: 'html' };
    return { kind: 'unknown' };
}

/** How the projects of each rule but the plain one are said in a sentence. */
const RULE_PHRASES: Readonly<Record<Exclude<RuleName, 'html'>, string>> = {
    'react-vite': 'a React app built with Vite',
    nextjs: 'a Next.js project',
    astro: 'an Astro site',
    'express-pug': 'an Express app with Pug templates',
};

/** A project of another kind in a folder below the one the installer is run in. */
export interface SeparateProject {
    /** From the project's folder, with forward slashes. */
    readonly folder: string;
    /** "a separate Angular app". */
    readonly what: string;
    /**
     * The guide for that kind, when the installer does not edit it (an Angular app, a generator's site): running
     * the installer there would change nothing, so the person is sent to the guide instead. Absent for a kind the
     * installer edits, where the installer is to be run in that folder.
     */
    readonly guide?: GuideSlug;
    /** Set for a project that is not a website at all: there is nothing to install there. */
    readonly notAWebsite?: true;
}

/**
 * What kind of project a folder with its own package.json is, when it is not a folder of plain pages: "an Angular
 * app", "an Astro site", "a site built with PostHTML", with the guide for a kind the installer does not edit. Null
 * when its package.json only holds tooling (a style compiler, a linter, a formatter, a dev server), or cannot be
 * read: its pages are then plain pages like any others.
 */
export function otherKindOfProject(folder: string): Omit<SeparateProject, 'folder'> | null {
    const reading = readProject(folder);
    if (!reading.ok) return null;
    const recognition = recognise(reading.project);
    const separate = (phrase: string) => `a separate ${phrase.replace(/^an? /, '')}`;
    if (recognition.kind === 'named') return recognition.notAWebsite ? { what: separate(recognition.phrase), notAWebsite: true } : { what: separate(recognition.phrase), guide: recognition.guide };
    return recognition.kind === 'rule' && recognition.rule !== 'html' ? { what: separate(RULE_PHRASES[recognition.rule]) } : null;
}

/**
 * The folders below a project that have a package.json of their own and are projects of another kind (an Angular
 * app kept beside a server, a documentation site): each with what it is, "a separate Angular app". A folder whose
 * package.json only holds tooling is part of the project and is not one of them. Looks four folders deep.
 */
export function separateProjectsBelow(folder: string): SeparateProject[] {
    const manifests = listFiles(folder, '.', { depth: 4, keep: (name) => name === 'package.json', atMost: 200 })
        .filter((file) => file !== 'package.json')
        .sort((first, second) => (first.split('/').length - second.split('/').length) || first.localeCompare(second));
    const found: SeparateProject[] = [];
    for (const manifest of manifests) {
        const below = path.posix.dirname(manifest);
        if (found.some((project) => below.startsWith(`${project.folder}/`))) continue;
        const kind = otherKindOfProject(path.join(folder, below));
        if (kind !== null) found.push({ folder: below, ...kind });
    }
    return found.sort((first, second) => first.folder.localeCompare(second.folder));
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
    return sourceFilesOf(folder).filter((file) => {
        const text = readText(path.join(folder, file));
        return text !== null && (INSTALL_ADDRESS.test(text) || PACKAGE_IMPORT.test(text));
    });
}

/** The project's own source files, as project paths: pages, templates, scripts and components. At most 5,000 files and 8 folders deep. */
export function sourceFilesOf(folder: string): string[] {
    return listFiles(folder, '.', { depth: 8, keep: (name) => SOURCE_FILE.test(name), atMost: 5000 });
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
