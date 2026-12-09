import path from 'node:path';
import { listFiles, readText } from './files.ts';
import type { Project, RuleName } from './project.ts';

/**
 * Websites that change pages without loading them again: a script fetches the next page and swaps the body in. The
 * install line is right for such a site, but today the agent is lost at the first swap, because the chat's frame is
 * removed with the old body and the line's script is not run again. The installer cannot fix that; it can say so
 * before the change is made, so that nobody finds out from a visitor.
 *
 * This only concerns the rules that write the line. A React or a Next.js app renders a component, which stays
 * mounted while the pages change.
 */

interface Sign {
    /** How it is named in the warning. */
    readonly name: string;
    /** Packages that bring it. */
    readonly packages: readonly string[];
    /** The address of a script that loads it. */
    readonly script: RegExp;
    /** When set, the library only does this in a page that also holds this (htmx swaps pages only where links are boosted). */
    readonly onlyWith?: RegExp;
}

const BOOSTED_LINKS = /\bhx-boost\s*=\s*["']?true/i;

const SIGNS: readonly Sign[] = [
    // @swup/astro is swup's integration for Astro: it loads swup itself, with no script tag in any page.
    { name: 'swup', packages: ['swup', '@swup/astro'], script: /\bswup\b/i },
    // The package is @hotwired/turbo. `turbo` alone is a build tool of the same name, and is not this.
    { name: 'Turbo', packages: ['@hotwired/turbo', '@hotwired/turbo-rails'], script: /@hotwired\/turbo|\bturbo(?:\.es2017[\w-]*|\.min)?\.js/i },
    { name: 'Turbolinks', packages: ['turbolinks'], script: /\bturbolinks\b/i },
    { name: 'htmx\'s hx-boost', packages: ['htmx.org'], script: /\bhtmx\b/i, onlyWith: BOOSTED_LINKS },
    { name: 'Barba', packages: ['@barba/core'], script: /\bbarba\b/i },
    { name: 'pjax', packages: ['pjax', 'jquery-pjax'], script: /\bpjax\b/i },
];

const CLIENT_ROUTER_IMPORT = /^\s*import\s*\{[^}]*\b(?:ClientRouter|ViewTransitions)\b[^}]*\}\s*from\s*['"]astro:transitions['"]/m;
/** The address of each script a page loads: `<script src="...">` in HTML and Astro, `script(src="...")` in Pug. */
const SCRIPT_ADDRESS = /(?:<script\b[^>]*?|\bscript\([^)]*?)\bsrc\s*=\s*["']([^"']+)["']/gi;

/**
 * What in the project swaps pages without loading them, in the words of the warning ("Astro's ClientRouter",
 * "swup and Barba"), or null when nothing does. `pages` are the files that get the line.
 */
export function pageSwappingIn(rule: RuleName, project: Project, pages: readonly string[]): string | null {
    if (rule !== 'html' && rule !== 'astro' && rule !== 'express-pug') return null;
    const found: string[] = [];

    if (rule === 'astro') {
        const usesTheClientRouter = listFiles(project.folder, 'src', { depth: 8, keep: (name) => name.endsWith('.astro'), atMost: 5000 })
            .some((file) => CLIENT_ROUTER_IMPORT.test(readText(path.join(project.folder, file)) ?? ''));
        if (usesTheClientRouter) found.push('Astro\'s ClientRouter');
    }

    const pageTexts = pages.map((page) => readText(path.join(project.folder, page)) ?? '');
    const scriptAddresses = pageTexts.flatMap((text) => [...text.matchAll(SCRIPT_ADDRESS)].map((match) => match[1]));
    for (const sign of SIGNS) {
        const brought = sign.packages.some((name) => project.dependencyNames.has(name)) || scriptAddresses.some((address) => sign.script.test(address));
        const used = sign.onlyWith === undefined || pageTexts.some((text) => sign.onlyWith?.test(text));
        if (brought && used) found.push(sign.name);
    }
    if (found.length === 0) return null;
    return found.length === 1 ? found[0] : `${found.slice(0, -1).join(', ')} and ${found[found.length - 1]}`;
}

/** The warning, for the plan (`when` is "below") and for the closing lines (`when` is "that was made"). */
export function pageSwappingWarning(found: string, when: 'below' | 'that was made'): string {
    return `This website changes pages without loading them again (${found}). Today the agent shows on the first page a visitor opens and is lost when they follow a link, `
        + `until the page is loaded again. The change ${when} is still the right one; the agent itself does not handle this kind of navigation yet.`;
}
