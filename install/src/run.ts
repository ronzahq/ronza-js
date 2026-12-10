import path from 'node:path';
import { isDeveloperMachineAddress, sameAddress } from './addresses.ts';
import { applyChanges, snapshotFiles, type FileSnapshot, type FileWriter } from './apply.ts';
import { findContentSecurityPolicy, type PolicyFound } from './csp.ts';
import type { RunOptions } from './arguments.ts';
import { unifiedDiff } from './diff.ts';
import { readText } from './files.ts';
import type { GitState } from './git.ts';
import { INSTALLER_VERSION, type HttpClient } from './http.ts';
import { readAgent, readSightings, startWatch } from './install-api.ts';
import { installValuesFromAgent, PREVIEW_VALUES, type AgentAnswer, type Channel } from './install-values.ts';
import { areTheInstallersOwn } from './own-changes.ts';
import {
    addPackageCommand, findExistingInstall, findPackageManager, foldersUpTo, guideOfRule, installedAgentKeys, LOCKFILE_NAMES, packageCommandText, readProject, recognise,
    RULE_TITLES, yarnMajorVersion,
    type GuideSlug, type PackageCommand, type RuleName, type SeparateProject,
} from './project.ts';
import { installedChannels, maskedKey, replacementChanges } from './replace.ts';
import { planRule, type FileChange, type RulePlan } from './rules.ts';
import { whySensitive } from './sensitive.ts';
import { requestDeviceAuthorization, revokeToken, waitForToken, type Clock } from './sign-in.ts';
import { isYes, printable, withoutControlCharacters, type Terminal } from './terminal.ts';

/**
 * One run of the installer, in this order:
 *
 *   1. look at the project                  5. sign in, read the agent
 *   2. check git                            6. add the package, write the files
 *   3. recognise what it is built with      7. wait until the agent is seen loading
 *   4. show the change, ask for a yes       8. revoke the token, say what is left
 *
 * Nothing is written before step 6, and nothing is asked of Ronza before step 5: `--dry-run` and a project that is
 * not recognised never sign in. It never commits, pushes, deploys, creates a branch, starts or builds the project,
 * and it sends nothing from the project anywhere.
 */

export interface RunEnvironment {
    readonly options: RunOptions;
    /** `--dir` is read from here. */
    readonly currentFolder: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly terminal: Terminal;
    readonly http: HttpClient;
    readonly clock: Clock;
    readonly readGitState: (folder: string) => GitState;
    /** What changed in one file of the project since the last commit, as git prints it, or null. Reads only. */
    readonly readGitDiff?: (folder: string, file: string) => string | null;
    /** Resolves with false when no browser could be opened. */
    readonly openBrowser: (address: string) => Promise<boolean>;
    /**
     * Runs the package manager in the project's folder. Resolves with whether it succeeded. `onStarted` is handed
     * a function that stops it, for a run that is interrupted. `settings` are environment variables for the command.
     */
    readonly runPackageManager: (command: string, args: readonly string[], folder: string, onStarted: (stop: () => void) => void, settings: Readonly<Record<string, string>>) => Promise<boolean>;
    /** What `yarn --version` prints in the project's folder, or null. Asked only when the project's files do not say. */
    readonly askYarnVersion?: (folder: string) => string | null;
    readonly writeFile?: FileWriter;
    /**
     * Handed what to do when a signal arrives (Ctrl+C, a closed terminal), from the sign-in to the end of the run,
     * and null afterwards. The function stops a change that is under way, puts every file back, revokes the token,
     * and resolves when all of that is done. Calling it again waits for the same work.
     */
    readonly onInterruptible?: (interrupt: (() => Promise<void>) | null) => void;
}

/** 0: installed, or already installed. 1: an error or a refusal. 2: the project was not recognised. 130: stopped by a signal. */
export const EXIT_CODE = { done: 0, failed: 1, notRecognised: 2, interrupted: 130 } as const;

const DEFAULT_API_URL = 'https://api.ronza.ai';
const DEFAULT_SITE_URL = 'https://ronza.ai';
const SIGHTINGS_EVERY_MILLISECONDS = 3000;
const LONGEST_WAIT_SECONDS = 600;
const MOST_GIT_ENTRIES_SHOWN = 20;

const CHANNEL_NAMES: Readonly<Record<Channel, string>> = { bubble: 'the chat bubble', center: 'Center stage' };

/** One sentence for each reason the server can give for refusing the agent on a website. */
const REFUSAL_SENTENCES: Readonly<Record<string, string>> = {
    agent_not_found: 'The key in the install line names no published agent.',
    website_not_allowed: '"Only on my websites" is switched on in Ronza Chat, and this website is not on the list.',
    channel_off: 'The chat bubble, or Center stage, is switched off for this agent in Ronza Chat.',
    chat_paused: 'Ronza has paused the chat on every website. Nothing in your project is the cause.',
    identity_token_refused: 'The page handed over an identity token for a signed-in visitor, and Ronza refused it.',
    too_many_requests: 'This internet address asked Ronza too often in a short time and was told to wait.',
};

interface Settings {
    readonly apiUrl: string;
    readonly siteUrl: string;
    /**
     * True when the run talks to the real API (RONZA_API_URL is not set). The script address written into the
     * project must then be on cdn.ronza.ai and the approval page on app.ronza.ai, whatever the server answers.
     */
    readonly pinned: boolean;
}

/** What a signal does to the run, shared between the sign-in (which owns the token) and the change (which owns the files). */
interface Interruption {
    requested: boolean;
    /** Set while a change is being made: stops the package manager and puts every file back. */
    rollback: (() => Promise<void>) | null;
    /** The clean-up a signal started, once one has. */
    done: Promise<void> | null;
}

interface Context extends Settings {
    readonly environment: RunEnvironment;
    readonly folder: string;
    readonly interruption: Interruption;
    /** A Content Security Policy found in the project that does not allow the agent yet, or null. */
    readonly policy: PolicyFound | null;
    /** Whether a list was printed cut short ("and 12 more") since the last time `--list-pages` was mentioned. */
    readonly lists: { cut: boolean };
    print(text?: string): void;
}

/** Text of the project's own (a path, a line of git's), made safe to print like anything else that is not ours. */
function shown(text: string): string {
    return printable(text, 500);
}

function baseAddress(value: string | undefined, fallback: string): string | null {
    const text = (value ?? '').trim() || fallback;
    try {
        const address = new URL(text);
        if (address.protocol !== 'https:' && address.protocol !== 'http:') return null;
        return address.toString().replace(/\/+$/, '');
    } catch {
        return null;
    }
}

function guideAddress(context: Settings, guide: GuideSlug | null): string {
    return guide === null ? `${context.siteUrl}/docs/install` : `${context.siteUrl}/docs/install/${guide}`;
}

function troubleshootingAddress(context: Settings, code: string | null): string {
    return `${context.siteUrl}/docs/install/troubleshooting${code === null ? '' : `#${code}`}`;
}

/** The prompt for a coding assistant: the first code block fenced as text on the website's coding-assistant page. Null when it cannot be had. */
async function fetchPrompt(context: Context): Promise<string | null> {
    try {
        const answer = await context.environment.http({ method: 'GET', url: `${context.siteUrl}/docs/install/coding-assistant.md`, accept: 'text/markdown' });
        if (answer.status !== 200) return null;
        const block = /^```text[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/m.exec(answer.body);
        if (!block) return null;
        // Printed as it is, except for control characters, which have no business in a prompt.
        const prompt = withoutControlCharacters(block[1], '\n\t').trim();
        return prompt === '' || prompt.length > 20_000 ? null : prompt;
    } catch {
        return null;
    }
}

async function notRecognised(context: Context, headline: string, guide: GuideSlug): Promise<number> {
    context.print(headline);
    context.print('Nothing was changed.');
    context.print('');
    context.print(`The guide: ${guideAddress(context, guide)}`);
    const prompt = await fetchPrompt(context);
    if (prompt !== null) {
        context.print('');
        context.print('Or give this prompt to your coding assistant, with your agent\'s own install line in it (from its Install page in Ronza Chat):');
        context.print('');
        context.print(prompt);
    }
    return EXIT_CODE.notRecognised;
}

/** Step 2. Resolves with false when the run must stop. */
async function gitAllowsTheRun(context: Context, git: GitState, installedIn: readonly string[]): Promise<boolean> {
    const { terminal, options } = context.environment;
    if (options.ignoreGitChanges || git.kind === 'clean') return true;
    // A project that has the agent, with nothing uncommitted but the files that carry it: an earlier run of the
    // installer that was not committed yet. There is nothing to ask about.
    if (git.kind === 'changes' && areTheInstallersOwn(git, context.folder, installedIn, (file) => context.environment.readGitDiff?.(context.folder, file) ?? null)) {
        context.print('The uncommitted changes in this project are the installer\'s own earlier change.');
        return true;
    }
    if (git.kind === 'changes') {
        context.print('This project has uncommitted changes:');
        for (const entry of git.entries.slice(0, MOST_GIT_ENTRIES_SHOWN)) context.print(`  ${shown(entry)}`);
        if (git.entries.length > MOST_GIT_ENTRIES_SHOWN) context.print(`  and ${git.entries.length - MOST_GIT_ENTRIES_SHOWN} more`);
        context.print('The installer\'s change is easier to read and to undo when it is the only one.');
    } else {
        context.print('This folder is not in a git repository, so the installer\'s change cannot be undone with git.');
    }
    if (!terminal.interactive) {
        context.print('Stopped, because there is no terminal to ask in. Nothing was changed. To go on anyway, run the command again with --ignore-git-changes.');
        return false;
    }
    if (!isYes(await terminal.ask('Do you want to continue anyway? (y/N) '))) {
        context.print('Nothing was changed.');
        return false;
    }
    return true;
}

/** Asks which of several places to edit. Resolves with the chosen ones: one, or all of them. */
async function askWhich(context: Context, candidates: readonly string[]): Promise<string[]> {
    for (;;) {
        const answer = (await context.environment.terminal.ask(`Which one should get the agent? Type a number from 1 to ${candidates.length}, or a for all of them: `)).trim().toLowerCase();
        if (answer === 'a' || answer === 'all') return [...candidates];
        const chosen = /^\d+$/.test(answer) ? candidates[Number(answer) - 1] : undefined;
        if (chosen !== undefined) return [chosen];
    }
}

/** The most files a list names one by one; the rest are counted. */
const MOST_FILES_NAMED = 30;
/** How many pages the reason of a project that cannot be changed names (see the rules). */
const MOST_PAGES_NAMED_IN_A_REASON = 10;

/** The end of a list that is cut short. Remembered, so that the plan can say once how to get every list whole. */
function printAndMore(context: Context, count: number, indent: string = '  '): void {
    context.print(`${indent}and ${count} more`);
    context.lists.cut = true;
}

/** One line, after the lists, when any of them was cut: how to see all of it. */
function printHowToListEveryPage(context: Context): void {
    if (!context.lists.cut) return;
    context.lists.cut = false;
    context.print('Run again with --list-pages to print every page.');
    context.print('');
}

function printNamed(context: Context, files: ReadonlyArray<{ readonly path: string; readonly why: string }>): void {
    for (const file of files.slice(0, MOST_FILES_NAMED)) context.print(`  ${shown(file.path)} (${shown(file.why)})`);
    if (files.length > MOST_FILES_NAMED) printAndMore(context, files.length - MOST_FILES_NAMED);
}

/**
 * One separate project, with where a person goes for it. The installer is to be run in its folder only when the
 * installer edits that kind; for a kind it would refuse there too (an Angular app, a generator's site), the guide
 * for that kind is named instead; and a project that is not a website has nowhere to go.
 */
function separateProjectLine(context: Context, project: SeparateProject): string {
    if (project.notAWebsite) return `${shown(project.folder)}: it is ${shown(project.what)}, not a website.`;
    if (project.guide === undefined) return `${shown(project.folder)}: ${shown(project.what)}; run the installer in that folder.`;
    return `${shown(project.folder)}: it is ${shown(project.what)}; see ${guideAddress(context, project.guide)}`;
}

/** The folders below that are projects of another kind: named once each, with where to go for them. */
function printSeparateProjects(context: Context, plan: ChangesPlan): void {
    if (plan.separateProjects.length === 0) return;
    context.print('Separate projects, not changed:');
    for (const project of plan.separateProjects.slice(0, MOST_FILES_NAMED)) context.print(`  ${separateProjectLine(context, project)}`);
    if (plan.separateProjects.length > MOST_FILES_NAMED) printAndMore(context, plan.separateProjects.length - MOST_FILES_NAMED);
    context.print('');
}

/** The files the rule leaves alone by design (an email, a layout nothing extends): named, and not as something to fix. */
function printLeftAlone(context: Context, plan: ChangesPlan): void {
    if (plan.notPicked.length === 0) return;
    context.print('Left alone:');
    printNamed(context, plan.notPicked);
    context.print('');
}

/** A group of pages by their names alone: the first five, and the count of the rest. */
function printPagesOfAGroup(context: Context, pages: readonly string[], indent: string = '  '): void {
    for (const page of pages.slice(0, PAGES_NAMED_OF_A_GROUP)) context.print(`${indent}${shown(page)}`);
    if (pages.length > PAGES_NAMED_OF_A_GROUP) printAndMore(context, pages.length - PAGES_NAMED_OF_A_GROUP, indent);
}

/**
 * Sign-in, payment and administrator pages: left out of the plan, and named under a heading of their own that says
 * why and what to do about it.
 */
function printSensitivePages(context: Context, plan: ChangesPlan): void {
    const pages = plan.sensitivePages ?? [];
    if (pages.length === 0) return;
    context.print(`Left alone: sign-in, payment and administrator pages (${pages.length}). A chat agent's script should not run on pages that show passwords, payment details or other people's data. Add the line to one of them by hand if you want the agent there.`);
    // Each with what makes it one: a field that is in it, or what its name says.
    printPagesOfAGroup(context, pages.map((page) => `${page.path} (${page.why})`));
    context.print('');
}

/** Pages a program wrote: one group for each generator, with where the line belongs instead. */
function printGeneratedPages(context: Context, plan: ChangesPlan): void {
    for (const group of plan.generatedPages ?? []) {
        context.print(`Not changed: ${group.pages.length} page${group.pages.length === 1 ? '' : 's'} written by ${shown(group.generator)}. Change the generator's template instead.`);
        printPagesOfAGroup(context, group.pages);
        context.print('');
    }
}

/** A file in the plan that a few sign-in or payment pages share with the rest: the line reaches them, and that is said. */
function printSharedWithSensitive(context: Context, plan: ChangesPlan, file: string): void {
    const shared = (plan.sharedWithSensitive ?? []).find((entry) => entry.file === file);
    if (!shared) return;
    const one = shared.sensitive.length === 1;
    const names = shared.sensitive.slice(0, PAGES_NAMED_OF_A_GROUP).map(shown).join(', ') + (shared.sensitive.length > PAGES_NAMED_OF_A_GROUP ? ` and ${shared.sensitive.length - PAGES_NAMED_OF_A_GROUP} more` : '');
    if (shared.sensitive.length > PAGES_NAMED_OF_A_GROUP) context.lists.cut = true;
    const which = file === plan.sharedPlace?.file ? 'include it' : `use ${shown(file)}`;
    context.print(`${shared.sensitive.length} of the ${shared.of} pages that ${which} ${one ? 'is a sign-in or payment page' : 'are sign-in or payment pages'}: ${names}. The line will be on ${one ? 'that page' : 'those pages'} too, because ${one ? 'it shares' : 'they share'} this file. To keep it off ${one ? 'that page' : 'them'}, add the line page by page instead.`);
}

/** How many screens of an app are named in the sentence about them. */
const SCREENS_NAMED = 3;

/** The rules that render the agent once for a whole app cannot leave a screen out: the plan says which screens that reaches, and what to do. */
function printSensitiveScreens(context: Context, plan: ChangesPlan): void {
    const screens = plan.sensitiveScreens ?? [];
    if (screens.length === 0) return;
    const names = screens.slice(0, SCREENS_NAMED).map(shown).join(', ') + (screens.length > SCREENS_NAMED ? ` and ${screens.length - SCREENS_NAMED} more` : '');
    if (screens.length > SCREENS_NAMED) context.lists.cut = true;
    // "For the whole app" only when it is: with a part of the app under another root layout, the screens are this part's.
    const opening = plan.partsOfTheApp
        ? `The part that gets the agent has sign-in, payment or administrator screens (${names}). The agent is rendered once for that part`
        : `This app also has sign-in, payment or administrator screens (${names}). The agent is rendered once for the whole app`;
    context.print(`${opening}, so it will be on them too. To keep its launcher off a screen, call Ronza('hide') there, or render the agent only in the public part of the app.`);
    context.print('');
}

function countOfPages(count: number): string {
    return `${count} page${count === 1 ? '' : 's'}`;
}

/**
 * A Next.js app of which only a part gets the agent (route groups with a root layout each, and one of them
 * changed): said plainly, part by part, so that nobody looks for the agent on a page it was never put on.
 */
function printPartsOfTheApp(context: Context, plan: ChangesPlan): void {
    const parts = plan.partsOfTheApp;
    if (!parts) return;
    const one = parts.withTheAgent.length === 1;
    context.print(`Only a part of this app gets the agent, because the layout${one ? ' that is' : 's that are'} changed ${one ? 'is' : 'are'} not above every page:`);
    for (const part of parts.withTheAgent) context.print(`  ${shown(part.folder)}: gets the agent (${countOfPages(part.pages)})`);
    for (const part of parts.withoutIt.slice(0, MOST_FILES_NAMED)) {
        const why = part.rootLayout === null ? 'no layout of the app is above it' : `its root layout is ${shown(part.rootLayout)}, which is not changed`;
        context.print(`  ${shown(part.folder)}: does not get the agent (${countOfPages(part.pages)}); ${why}`);
    }
    if (parts.withoutIt.length > MOST_FILES_NAMED) printAndMore(context, parts.withoutIt.length - MOST_FILES_NAMED);
    context.print('');
}

/** When some pages are left out, what is said counts pages: "in 5 of 7 pages". Null when every page gets the agent. */
interface PartOfThePages {
    readonly changed: number;
    readonly all: number;
}

/** A change of more files than this is a very large one: it is not shown whole, and it has a question of its own. */
const MOST_FILES_IN_AN_ORDINARY_CHANGE = 20;
/** How many diffs of a very large change are shown, and how many file names the end of a run prints. */
const DIFFS_SHOWN_OF_A_LARGE_CHANGE = 3;
const MOST_FILE_NAMES_AT_THE_END = 10;
/** How many pages of a group are named before the rest are counted. */
const PAGES_NAMED_OF_A_GROUP = 5;

type ChangesPlan = Extract<RulePlan, { kind: 'changes' }>;

function isAVeryLargeChange(plan: ChangesPlan): boolean {
    return plan.changes.length > MOST_FILES_IN_AN_ORDINARY_CHANGE;
}

/** The warning about a Content Security Policy: the agent is two addresses that the policy has to allow. */
function printPolicyWarning(context: Context, policy: PolicyFound | null): void {
    if (policy === null) return;
    if (policy.astro) {
        // Astro writes this policy itself, and it is allowed in Astro's settings: said as its documentation says it.
        const said = [`Astro writes a Content Security Policy into every page of this website (${shown(policy.file)}, line ${policy.line}).`];
        if (policy.astro.script) said.push('The agent\'s script is blocked until the settings allow its address: Astro\'s documentation says to list it under scriptDirective.resources, with \'self\' beside it, as in csp: { scriptDirective: { resources: ["\'self\'", "https://cdn.ronza.ai"] } }.');
        else said.push('The agent\'s chat is blocked until the settings allow its frame: add "frame-src https://widget.ronza.ai" to directives.');
        said.push('The installer does not change the settings; add it there.');
        if (policy.astro.script && policy.astro.frames) said.push('These settings restrict frames too: allow https://widget.ronza.ai under frame-src in directives.');
        context.print(said.join(' '));
        context.print('');
        return;
    }
    // A policy set on one route of a server holds for that route's pages, and is said so.
    const where = policy.somePages ? ' on some pages' : '';
    const blocked = policy.somePages ? 'The agent is blocked on those pages' : 'The agent is blocked';
    context.print(`This website sends a Content Security Policy${where} (${shown(policy.file)}, line ${policy.line}). ${blocked} until that policy allows two addresses: https://cdn.ronza.ai under script-src, and https://widget.ronza.ai under frame-src. The installer does not change the policy; add them there.`);
    context.print('');
}

/** The pages one shared place does not reach, in groups: the first five names of each, and the count of the rest. */
function printOtherPlaces(context: Context, plan: ChangesPlan): void {
    for (const place of plan.otherPlaces ?? []) {
        const pages = `${place.pages.length} page${place.pages.length === 1 ? '' : 's'}`;
        const verb = place.pages.length === 1 ? 'includes' : 'include';
        context.print(place.partial === null
            ? `  ${pages} ${verb} no shared partial, and ${place.pages.length === 1 ? 'is' : 'are'} left for you to decide:`
            : `  ${pages} ${verb} ${shown(place.partial)}:`);
        printPagesOfAGroup(context, place.pages, '    ');
    }
}

/** What one shared place covers, in words, and what it does not. Said before anything is asked. */
function printSharedPlace(context: Context, plan: ChangesPlan): void {
    if (!plan.sharedPlace) return;
    const { file, pages, of } = plan.sharedPlace;
    context.print(`The line goes into ${shown(file)}, which ${pages} of your ${of} pages include.`);
    printSharedWithSensitive(context, plan, file);
    if ((plan.otherPlaces ?? []).length > 0) {
        context.print('Not covered by it:');
        printOtherPlaces(context, plan);
    }
    context.print('');
}

/** How a shared file has the file its form is in: a Pug template includes it; a layout of components uses it. */
function howItHolds(file: string): string {
    return /\.(pug|jade)$/.test(file) ? 'includes' : 'uses';
}

/**
 * A shared file that holds a sign-in form (a login box in the header of every page), itself or in a file it
 * includes: the plan says so before the diff, and names the file the field is in, because the line in the shared
 * file puts the agent on pages that show the form.
 */
function printFormsInSharedFiles(context: Context, plan: ChangesPlan): void {
    const forms = plan.formsInSharedFiles ?? [];
    // "Every page of this website" when the file is the one place the line goes (a file the installer adds beside
    // it is not a place), and all of the app is below it; otherwise the pages of each file.
    const onePlace = plan.changes.filter((change) => change.before !== null).length === 1 && !plan.partsOfTheApp;
    const whose = onePlace ? 'Every page of this website' : 'Every page that uses this file';
    for (const shared of forms) {
        context.print(shared.heldIn === undefined
            ? `${whose} has ${shared.form}, in ${shown(shared.file)} (${shared.why}). The line goes into that file, so the agent will be on pages that show that form.`
            : `${whose} has ${shared.form}, in ${shown(shared.heldIn)} (${shared.why}), which ${shown(shared.file)} ${howItHolds(shared.file)}. The line goes into ${shown(shared.file)}, so the agent will be on pages that show that form.`);
    }
    if (forms.length > 0) context.print('');
}

/** The last line of a run that left such a file alone because nobody could be asked. */
const HOW_TO_ADD_IT_ALL_THE_SAME = 'Run again with --include-sensitive-pages to add it.';

/** The question about such a file, in its own words. Null when the plan has none. */
function questionAboutForms(plan: ChangesPlan): string | null {
    const forms = plan.formsInSharedFiles ?? [];
    if (forms.length === 0) return null;
    const kinds = new Set(forms.map((shared) => shared.kind));
    const what = forms.length > 1 ? `${kinds.size === 1 ? `${forms[0].kind}s` : 'shared files'} that hold` : `a ${forms[0].kind} that holds`;
    return `Add the agent to ${what} ${forms[0].form}? (y/N) `;
}

function showChange(context: Context, plan: ChangesPlan, packageCommand: PackageCommand | null): void {
    // What one shared place covers was said just before, and ended with an empty line of its own.
    if (!plan.sharedPlace) context.print('');
    printPolicyWarning(context, context.policy);
    printFormsInSharedFiles(context, plan);
    context.print('The change (the key is written as pk_… until you sign in):');
    context.print('');
    if (isAVeryLargeChange(plan)) {
        // A very large change is not printed whole: nobody reads a diff of hundreds of files, and one line in each
        // of them is the same line.
        for (const change of plan.changes.slice(0, DIFFS_SHOWN_OF_A_LARGE_CHANGE)) context.print(unifiedDiff(change.path, change.before, change.after));
        context.print(`…and ${plan.changes.length - DIFFS_SHOWN_OF_A_LARGE_CHANGE} more files, each with the same one line.`);
        context.lists.cut = true;
        context.print('');
        context.print(`Changing ${plan.changes.length} files usually means that the pages share no layout. One shared place for the line is better: a layout that the pages extend, or a file that every page includes.`);
        if (plan.sharedPlaceRefused) context.print(shown(plan.sharedPlaceRefused));
        if (plan.bestSharedPlace) context.print(`The nearest to one here is ${shown(plan.bestSharedPlace.file)}, which ${plan.bestSharedPlace.pages} of your ${plan.bestSharedPlace.of} pages include.`);
        context.print(`A coding assistant can make that one place for you: ${guideAddress(context, 'coding-assistant')}`);
        context.print('');
    } else {
        for (const change of plan.changes) context.print(unifiedDiff(change.path, change.before, change.after));
        if (plan.sharedPlaceRefused) {
            context.print(shown(plan.sharedPlaceRefused));
            context.print('');
        }
    }
    // A file that a few sign-in or payment pages share with the rest: said for each one that is changed.
    const sharedFiles = (plan.sharedWithSensitive ?? []).filter((entry) => entry.file !== plan.sharedPlace?.file);
    for (const entry of sharedFiles) printSharedWithSensitive(context, plan, entry.file);
    if (sharedFiles.length > 0) context.print('');
    printPartsOfTheApp(context, plan);
    printSensitiveScreens(context, plan);
    // Never passed over in silence: a page that does not get the agent is named here, before the yes.
    printSeparateProjects(context, plan);
    printLeftAlone(context, plan);
    printSensitivePages(context, plan);
    printGeneratedPages(context, plan);
    if (plan.leftOut.length > 0) {
        context.print('Not changed, because the installer cannot add the line to them safely:');
        printNamed(context, plan.leftOut);
        context.print(`The agent would be added to ${plan.changes.length} of ${plan.changes.length + plan.leftOut.length} pages.`);
        context.print('');
    }
    if (packageCommand !== null && packageCommand.runs) {
        // The exact command, with its settings, before the yes. It is made so that no install script runs.
        context.print(`It also adds the package ${plan.packageName}, by running this command in the project's folder (no install scripts are run):`);
        context.print(`  ${packageCommandText(packageCommand)}`);
        context.print('');
    } else if (packageCommand !== null) {
        context.print(`The change needs the package ${plan.packageName}. This project uses yarn 2, which cannot add a package without running the project's own install scripts, so the installer will not run it. After the change, add the package yourself:`);
        context.print(`  ${packageCommandText(packageCommand)}`);
        context.print('');
    }
    printHowToListEveryPage(context);
}

/** `--list-pages`: every list of the plan, whole, by the names of the files. No diff, no question, no change. */
function listEveryPage(context: Context, plan: ChangesPlan): void {
    const print = context.print;
    function list(heading: string, lines: readonly string[]): void {
        if (lines.length === 0) return;
        print(`${heading} (${lines.length}):`);
        for (const line of lines) print(`  ${shown(line)}`);
        print('');
    }
    print('');
    if (plan.sharedPlace) {
        print(`The line goes into ${shown(plan.sharedPlace.file)}, which ${plan.sharedPlace.pages} of your ${plan.sharedPlace.of} pages include.`);
        print('');
    }
    list('Would be changed', plan.changes.map((change) => change.path));
    list('Shared files that hold a form, and are asked about', (plan.formsInSharedFiles ?? []).map((shared) => `${shared.file} (${shared.why}${shared.heldIn === undefined ? '' : `, in ${shared.heldIn}`})`));
    for (const place of plan.otherPlaces ?? []) {
        list(place.partial === null ? 'Not covered, pages that include no shared partial' : `Not covered, pages that include ${place.partial}`, place.pages);
    }
    list('Sign-in, payment or administrator screens, which get the agent too', plan.sensitiveScreens ?? []);
    list('Parts of the app that get the agent', (plan.partsOfTheApp?.withTheAgent ?? []).map((part) => `${part.folder} (${countOfPages(part.pages)})`));
    list('Parts of the app that do not get the agent', (plan.partsOfTheApp?.withoutIt ?? []).map((part) => `${part.folder} (${countOfPages(part.pages)}; ${part.rootLayout === null ? 'no layout of the app is above it' : `its root layout is ${part.rootLayout}`})`));
    list('Left alone', plan.notPicked.map((file) => `${file.path} (${file.why})`));
    list('Left alone, sign-in, payment and administrator pages', (plan.sensitivePages ?? []).map((page) => `${page.path} (${page.why})`));
    for (const shared of plan.sharedWithSensitive ?? []) {
        // The same rule that named them, asked again for the reason of each.
        const withReasons = shared.sensitive.map((page) => `${page} (${whySensitive(page, readText(path.join(context.folder, page))) ?? 'a sign-in or payment page'})`);
        list(`Sign-in or payment pages that share ${shared.file}, and get the line with it`, withReasons);
    }
    for (const group of plan.generatedPages ?? []) list(`Not changed, written by ${group.generator}`, group.pages);
    list('Not changed, because the installer cannot add the line to them safely', plan.leftOut.map((file) => `${file.path} (${file.why})`));
    if (plan.separateProjects.length > 0) {
        print(`Separate projects, not changed (${plan.separateProjects.length}):`);
        for (const project of plan.separateProjects) print(`  ${separateProjectLine(context, project).replace(/: it is /, ': ')}`);
        print('');
    }
    print('Nothing was changed.');
}

/**
 * Step 5, second half: which of the two shapes goes on this website. Null when none can.
 *
 * `--channel` decides when it is given. Otherwise the one that is on; and when both are on, the chat bubble, with
 * one line that says how to get Center stage instead. Nothing is asked: the choice is made by the flag.
 */
function chooseChannel(context: Context, agent: AgentAnswer): Channel | null {
    const { options } = context.environment;
    const on: Record<Channel, boolean> = { bubble: agent.channels.bubble.on, center: agent.channels.center.on };
    if (!on.bubble && !on.center) {
        context.print('Neither the chat bubble nor Center stage is switched on for this agent. Switch one on in Ronza Chat, then run the command again.');
        context.print(troubleshootingAddress(context, 'channel_off'));
        return null;
    }
    if (options.channel !== null) {
        if (on[options.channel]) return options.channel;
        context.print(`You asked for ${CHANNEL_NAMES[options.channel]} (--channel ${options.channel}), and it is switched off for this agent. Switch it on in Ronza Chat, or run the command without --channel.`);
        context.print(troubleshootingAddress(context, 'channel_off'));
        return null;
    }
    if (!on.bubble || !on.center) return on.bubble ? 'bubble' : 'center';
    context.print('Center stage is also on for this agent. To install it instead, run again with --channel center.');
    return 'bubble';
}

type WaitOutcome = 'seen' | 'refused' | 'not-seen' | 'failed' | 'interrupted';

/**
 * Step 7: watches for up to 10 minutes for the agent to start, or to be refused, on a website.
 *
 * The server reports every website the agent loads on, and an agent that is already live keeps loading for its
 * visitors. So what a load proves depends on where it comes from:
 *   - an address the agent had never loaded on before the watch began: this install. "The agent is installed."
 *   - a developer's own machine where it had loaded before: very likely this project, but an older install on the
 *     same address would look the same, so the sentence says exactly that, and the wait ends;
 *   - any other address where it had loaded before: its visitors. Named once, and the wait goes on.
 */
async function waitForTheAgent(context: Context, accessToken: string, changeWasMade: boolean, part: PartOfThePages | null = null): Promise<WaitOutcome> {
    // A signal ends the wait and nothing else: what was written stays. The last line says where that leaves things.
    context.interruption.rollback = async () => {
        context.print(`Stopped. ${changeWasMade ? 'The change is kept' : 'Nothing was changed'}; the installer did not see the agent load. Open a page of your website to check it.`);
    };
    try {
        return await watchForTheAgent(context, accessToken, changeWasMade, part);
    } finally {
        if (!context.interruption.requested) context.interruption.rollback = null;
    }
}

async function watchForTheAgent(context: Context, accessToken: string, changeWasMade: boolean, part: PartOfThePages | null): Promise<WaitOutcome> {
    // With pages left out, a load proves the agent on the pages that were changed, and is not called more than that.
    const installed = part === null ? 'The agent is installed.' : `The agent is installed in ${part.changed} of ${part.all} pages; the others are listed below.`;
    const { http, clock } = context.environment;
    const watch = await startWatch(http, clock, context.apiUrl, accessToken);
    if (!watch.ok) {
        context.print(`Could not watch for the agent: ${watch.problem}`);
        return 'failed';
    }
    const { alreadySeenOn } = watch.value;
    const waitSeconds = Math.min(watch.value.watchSeconds, LONGEST_WAIT_SECONDS);
    const minutes = Math.max(1, Math.round(waitSeconds / 60));
    context.print('');
    if (context.policy !== null) context.print('If the agent does not appear, check the browser\'s console for a Content Security Policy message.');
    context.print('Start your website and open a page.');
    context.print(`Waiting up to ${minutes} minutes for the agent to load there. Ctrl+C stops the wait${changeWasMade ? ' and keeps the change' : ''}.`);

    function hadLoadedBefore(origin: string): boolean {
        return alreadySeenOn.some((address) => sameAddress(address, origin));
    }

    const deadline = clock.now() + waitSeconds * 1000;
    const alreadyLoadingOn: string[] = [];
    let failuresInARow = 0;
    while (clock.now() < deadline) {
        const sightings = await readSightings(http, clock, context.apiUrl, accessToken);
        if (context.interruption.requested) break;
        if (!sightings.ok) {
            failuresInARow += 1;
            if (sightings.unauthorized || failuresInARow >= 3) {
                context.print(`Stopped watching for the agent: ${sightings.problem}`);
                return 'failed';
            }
        } else {
            failuresInARow = 0;
            const seen = sightings.value.filter((sighting) => sighting.kind === 'seen');
            const fresh = seen.find((sighting) => !hadLoadedBefore(sighting.origin));
            if (fresh) {
                context.print(`Seen on ${printable(fresh.origin)}. ${installed}`);
                return 'seen';
            }
            const onThisMachine = seen.find((sighting) => isDeveloperMachineAddress(sighting.origin));
            if (onThisMachine) {
                context.print(`Seen on ${printable(onThisMachine.origin)}, where the agent has loaded before. If that is this project, ${installed.charAt(0).toLowerCase()}${installed.slice(1)}`);
                return 'seen';
            }
            for (const sighting of seen) {
                if (alreadyLoadingOn.some((address) => sameAddress(address, sighting.origin))) continue;
                alreadyLoadingOn.push(sighting.origin);
                context.print(`The agent is already loading on ${printable(sighting.origin)}.`);
            }
            const refused = sightings.value.find((sighting) => sighting.kind === 'refused');
            if (refused) {
                const code = refused.code !== undefined && /^[a-z_]{1,40}$/.test(refused.code) ? refused.code : null;
                context.print(`The agent was refused on ${printable(refused.origin)}${code === null ? '.' : `: ${code}`}`);
                context.print(code !== null && REFUSAL_SENTENCES[code] ? REFUSAL_SENTENCES[code] : 'The agent could not start there.');
                context.print(troubleshootingAddress(context, code));
                return 'refused';
            }
        }
        await clock.sleep(SIGHTINGS_EVERY_MILLISECONDS);
        if (context.interruption.requested) break;
    }
    if (context.interruption.requested) {
        // The signal's own clean-up prints the last line and revokes the token; nothing more is said here.
        await context.interruption.done;
        return 'interrupted';
    }
    if (alreadyLoadingOn.length > 0) {
        const websites = alreadyLoadingOn.map((address) => printable(address)).join(', ');
        context.print(`The agent loads on ${websites}, but it was not seen loading from the project that was just changed. The change is in your files all the same.`);
    } else {
        context.print(`The agent was not seen loading within ${minutes} minutes. The change is in your files all the same.`);
    }
    context.print('To see why: open your website, open the browser\'s console (F12, or Option+Command+J on a Mac), and look for a line that starts with [ronza].');
    context.print('Typing Ronza(\'debug\') in the console prints a checklist.');
    context.print(troubleshootingAddress(context, null));
    return 'not-seen';
}

/**
 * Steps 5 and 8 around `work`: signs in with the device flow, runs `work` with the token, and revokes the token
 * whatever `work` does. The token and the device code are never printed.
 */
async function signedIn(context: Context, why: string, work: (accessToken: string) => Promise<number>): Promise<number> {
    const { environment } = context;
    const { terminal, http, env } = environment;

    const started = await requestDeviceAuthorization(http, context.apiUrl, { pinned: context.pinned });
    if (!started.ok) {
        context.print(`${started.problem} Nothing was changed.`);
        return EXIT_CODE.failed;
    }
    const { authorization } = started;
    // Over SSH, in CI, or with no terminal there is no browser of this person's to open: the address carries the code.
    const cannotOpenABrowser = !terminal.interactive || Boolean(env.SSH_TTY || env.SSH_CONNECTION || env.SSH_CLIENT || env.CI);
    context.print('');
    if (cannotOpenABrowser) {
        context.print(`${why} Open this address in a browser:`);
        context.print(`  ${authorization.verificationAddressWithCode}`);
        context.print(`and check that the page shows the code ${authorization.userCode}.`);
    } else {
        context.print(why);
        context.print(`First copy your one-time code: ${authorization.userCode}`);
        await terminal.ask(`Press Enter to open ${authorization.verificationAddress} in your browser...`);
        if (!(await environment.openBrowser(authorization.verificationAddress))) {
            context.print(`Could not open a browser. Open this address yourself: ${authorization.verificationAddress}`);
        }
    }
    context.print('Waiting for you to approve it there...');

    const token = await waitForToken(http, context.apiUrl, authorization, environment.clock);
    if (token.kind === 'denied') {
        context.print('The sign-in was denied in the browser. Nothing was changed.');
        return EXIT_CODE.failed;
    }
    if (token.kind === 'expired') {
        context.print('The code expired before it was approved. Nothing was changed. Run the command again for a new code.');
        return EXIT_CODE.failed;
    }
    if (token.kind === 'failed') {
        context.print(`${token.problem} Nothing was changed.`);
        return EXIT_CODE.failed;
    }

    // From here on a token exists. It is revoked on every way out: the end of the work, an error in it, or a signal.
    const { accessToken } = token;
    const { interruption } = context;
    let revoking: Promise<void> | null = null;
    function revoke(): Promise<void> {
        revoking ??= revokeToken(http, context.apiUrl, accessToken);
        return revoking;
    }
    environment.onInterruptible?.(() => {
        // A second signal finds the clean-up of the first under way and waits for the same work: nothing is skipped.
        interruption.requested = true;
        interruption.done ??= (async () => {
            try {
                await interruption.rollback?.();
            } finally {
                await revoke();
            }
        })();
        return interruption.done;
    });
    try {
        return await work(accessToken);
    } finally {
        await revoke();
        environment.onInterruptible?.(null);
    }
}

function whatIsLeft(
    context: Context, changedFiles: readonly string[], rule: RuleName | null, packageCommandNotRun: string | null,
    plan: ChangesPlan | null = null,
): void {
    context.print('');
    if (changedFiles.length > MOST_FILE_NAMES_AT_THE_END) {
        // Never an endless list at the end of a run: git has it whole.
        context.print(`${changedFiles.length} files changed; the first ${MOST_FILE_NAMES_AT_THE_END}: ${changedFiles.slice(0, MOST_FILE_NAMES_AT_THE_END).map(shown).join(', ')}; \`git status\` shows them all.`);
        context.print('What is left for you:');
        if (packageCommandNotRun !== null) context.print(`  - Add the package: ${packageCommandNotRun}`);
        context.print('  - Commit the change. The installer never commits, pushes or deploys.');
    } else if (changedFiles.length > 0) {
        context.print('Files changed:');
        for (const file of changedFiles) context.print(`  ${shown(file)}`);
        context.print('What is left for you:');
        if (packageCommandNotRun !== null) context.print(`  - Add the package: ${packageCommandNotRun}`);
        context.print('  - Commit the change. The installer never commits, pushes or deploys.');
    } else {
        context.print('Nothing was changed.');
        context.print('What is left for you:');
    }
    context.print(`  - If your visitors sign in on your website: the section "Sign a visitor in" of the guide, ${guideAddress(context, rule === null ? null : guideOfRule(rule))}`);
    if (context.policy !== null) {
        context.print('');
        printPolicyWarning(context, context.policy);
    }
    if (plan === null) return;
    if (plan.sharedPlace && (plan.otherPlaces ?? []).length > 0) {
        context.print('');
        context.print(`Not covered by ${shown(plan.sharedPlace.file)}:`);
        printOtherPlaces(context, plan);
    }
    const groups = plan.separateProjects.length + plan.notPicked.length + (plan.sensitivePages ?? []).length + (plan.generatedPages ?? []).length;
    if (groups > 0) {
        context.print('');
        printSeparateProjects(context, plan);
        printLeftAlone(context, plan);
        printSensitivePages(context, plan);
        printGeneratedPages(context, plan);
    }
    if (plan.leftOut.length > 0) {
        // The last thing a person reads: the pages that still have no agent.
        if (groups === 0) context.print('');
        context.print('Not changed, add the line by hand:');
        printNamed(context, plan.leftOut);
    }
    if (context.lists.cut) {
        context.print('');
        printHowToListEveryPage(context);
    }
}

/**
 * The project has one agent installed and the person chose another: the new key is put in every place of the old
 * one, after the change was shown and a yes. Nothing but the key changes, and the shape that is installed (the chat
 * bubble or Center stage) is kept. Written with the same care as an install: the files are checked first, and every
 * one is put back when a write fails or the run is stopped.
 */
async function replaceTheAgent(context: Context, accessToken: string, agent: AgentAnswer, oldKey: string, installedIn: readonly string[]): Promise<number> {
    const { environment, folder } = context;
    const { options, terminal } = environment;
    const print = context.print;
    const agentName = printable(agent.agent.name);
    print(`This project has another agent installed (its key ends in …${oldKey.slice(-4)}).`);
    print(`You chose: ${agentName}.`);

    // The shape that is installed stays. So it must be on for the chosen agent, and --channel may not ask for another.
    const channels = installedChannels(folder, installedIn, oldKey);
    if (options.channel !== null && (channels.length !== 1 || channels[0] !== options.channel)) {
        print(`Changing the channel is not part of a replacement: this project has ${channels.map((channel) => CHANNEL_NAMES[channel]).join(' and ')} installed, and --channel asks for ${CHANNEL_NAMES[options.channel]}. Run the command without --channel. Nothing was changed.`);
        return EXIT_CODE.failed;
    }
    for (const channel of channels) {
        const name = CHANNEL_NAMES[channel];
        if (!agent.channels[channel].on) {
            print(`This project has ${name} installed, and ${name} is switched off for ${agentName}. Switch it on in Ronza Chat, then run the command again. Nothing was changed.`);
            print(troubleshootingAddress(context, 'channel_off'));
            return EXIT_CODE.failed;
        }
        // What the server says about the chosen agent is checked as for an install, before its key is written anywhere.
        const values = installValuesFromAgent(agent, channel, { pinned: context.pinned });
        if (!values.ok) {
            print(`${values.problem} Nothing was changed.`);
            return EXIT_CODE.failed;
        }
    }

    const changes = replacementChanges(folder, oldKey, agent.agent.publicKey);
    if (changes.length === 0) {
        print('The installer found no place where that key is written. Nothing was changed.');
        return EXIT_CODE.failed;
    }
    print('');
    print('The change:');
    print('');
    // The key that is there is not this person's to read in full: it is shown by its last four characters.
    for (const change of changes) print(unifiedDiff(change.path, change.before, change.after).split(oldKey).join(maskedKey(oldKey)));
    if (!options.yes) {
        if (!terminal.interactive) {
            print('Nothing was changed. To replace it, run the command again with --yes.');
            return EXIT_CODE.failed;
        }
        if (!isYes(await terminal.ask('Replace it? (y/N) '))) {
            print('Nothing was changed.');
            return EXIT_CODE.failed;
        }
    }

    // Written like an install: a signal from the first write to the last undoes all of it.
    const { interruption } = context;
    let undoFiles: (() => string[]) | null = null;
    interruption.rollback = async () => {
        const notPutBack = undoFiles?.() ?? [];
        print(notPutBack.length === 0 ? 'Stopped. Every file was put back as it was.' : `Stopped. Could not put back: ${notPutBack.map(shown).join(', ')}.`);
    };
    const applied = applyChanges(folder, changes, environment.writeFile);
    if (!applied.ok) {
        interruption.rollback = null;
        print(shown(applied.problem));
        return EXIT_CODE.failed;
    }
    undoFiles = applied.undo;
    await new Promise<void>((resolve) => {
        setImmediate(resolve);
    });
    if (interruption.requested) {
        await interruption.done;
        return EXIT_CODE.interrupted;
    }
    interruption.rollback = null;
    const changedFiles = changes.map((change) => change.path);
    print(`The agent was replaced in ${changedFiles.length} file${changedFiles.length === 1 ? '' : 's'}.`);

    const outcome = await waitForTheAgent(context, accessToken, true);
    if (outcome === 'interrupted') return EXIT_CODE.interrupted;
    whatIsLeft(context, changedFiles, null, null);
    return exitCodeOfWait(outcome);
}

function exitCodeOfWait(outcome: WaitOutcome): number {
    if (outcome === 'interrupted') return EXIT_CODE.interrupted;
    return outcome === 'refused' || outcome === 'failed' ? EXIT_CODE.failed : EXIT_CODE.done;
}

export async function runInstaller(environment: RunEnvironment): Promise<number> {
    const { options, terminal } = environment;
    const print = (text: string = '') => terminal.print(text);

    const apiUrl = baseAddress(environment.env.RONZA_API_URL, DEFAULT_API_URL);
    const siteUrl = baseAddress(environment.env.RONZA_SITE_URL, DEFAULT_SITE_URL);
    if (apiUrl === null || siteUrl === null) {
        print('RONZA_API_URL and RONZA_SITE_URL must be http or https addresses.');
        return EXIT_CODE.failed;
    }
    const folder = path.resolve(environment.currentFolder, options.dir ?? '.');
    // The real API unless the person named another: only then may the server's answers name other hosts.
    const pinned = (environment.env.RONZA_API_URL ?? '').trim() === '';
    const context: Context = { environment, folder, apiUrl, siteUrl, pinned, interruption: { requested: false, rollback: null, done: null }, policy: findContentSecurityPolicy(folder), lists: { cut: false }, print };

    // 1. Look at the project.
    print(`Ronza installer ${INSTALLER_VERSION}`);
    print(`Project: ${folder}`);
    const reading = readProject(folder);
    if (!reading.ok) {
        print(reading.problem);
        return EXIT_CODE.failed;
    }

    // 2. Git.
    // Where the agent is already, if it is: read before git is asked, because uncommitted changes that are only
    // those files are the installer's own.
    const installedIn = findExistingInstall(folder);
    const git = environment.readGitState(folder);
    // `--list-pages` only reads: there is no change of its own for git to keep apart.
    if (!options.listPages && !(await gitAllowsTheRun(context, git, installedIn))) return EXIT_CODE.failed;
    const repositoryRoot = git.kind === 'not-a-repository' ? null : git.root;

    // 3. What is it built with? Is the agent there already?
    if (installedIn.length > 0) {
        const where = installedIn.slice(0, 5).map(shown).join(', ') + (installedIn.length > 5 ? ` and ${installedIn.length - 5} more` : '');
        // "Nothing was changed" is said here only when the run ends here. When it goes on, it may still replace the
        // agent, and what happened is said at its end.
        const endsHere = !options.wait || options.dryRun;
        print(`The agent is already installed in this project (${where}).${endsHere ? ' Nothing was changed.' : ''}`);
        if (options.dryRun) print('To put another agent in its place, run the installer without --dry-run and choose that agent.');
        else if (!options.wait) print('To put another agent in its place, run the installer without --no-wait and choose that agent.');
        if (!options.wait || options.dryRun) return EXIT_CODE.done;
        // The sign-in has two uses here: to watch for the agent that is installed, or, when the person chooses
        // another agent in the browser, to put that one in its place.
        const signInToWatch = 'The agent is already installed in this project. Sign in so the installer can check that it loads, or choose another agent there to put it in this one\'s place. Ctrl+C stops here.';
        return signedIn(context, signInToWatch, async (accessToken) => {
            const agent = await readAgent(environment.http, environment.clock, apiUrl, accessToken);
            if (!agent.ok) {
                print(`${agent.problem} Nothing was changed.`);
                return EXIT_CODE.failed;
            }
            const keysInTheProject = installedAgentKeys(folder, installedIn);
            const otherKey = keysInTheProject.find((key) => key !== agent.value.agent.publicKey);
            if (otherKey !== undefined && keysInTheProject.length > 1) {
                // Two agents in one project: which of them the new one should replace is not for the installer to guess.
                print(`This project has a different agent installed (its key ends in …${otherKey.slice(-4)}) than the one you chose (${printable(agent.value.agent.name)}). Nothing was changed. Remove one of them by hand first.`);
                return EXIT_CODE.failed;
            }
            if (otherKey !== undefined) return replaceTheAgent(context, accessToken, agent.value, otherKey, installedIn);
            if (keysInTheProject.length > 0) print(`Same agent as installed: ${printable(agent.value.agent.name)}. Checking that it loads.`);
            if (keysInTheProject.length === 0) {
                print(`The installer could not read the agent's key in this project's source, so it cannot tell whether it is ${printable(agent.value.agent.name)}, the agent you chose.`);
            }
            const outcome = await waitForTheAgent(context, accessToken, false);
            if (outcome === 'interrupted') return EXIT_CODE.interrupted;
            whatIsLeft(context, [], null, null);
            return exitCodeOfWait(outcome);
        });
    }

    const recognition = options.framework !== null ? { kind: 'rule' as const, rule: options.framework } : recognise(reading.project);
    if (recognition.kind === 'named' && recognition.notAWebsite) {
        // Not a website at all: there is no guide to send it to, and nothing is asked of anyone.
        print(`This looks like ${recognition.phrase}, not a website. The installer adds the agent to a website's pages, and does not edit this project.`);
        print('Nothing was changed. If the website is in another folder, run the installer there (--dir <folder>).');
        return EXIT_CODE.notRecognised;
    }
    if (recognition.kind === 'named') {
        return notRecognised(context, `This looks like ${recognition.phrase}. This version of the installer does not edit projects of that kind.`, recognition.guide);
    }
    if (recognition.kind === 'unknown') {
        return notRecognised(context, 'The installer does not recognise what this project is built with.', 'coding-assistant');
    }
    const rule = recognition.rule;
    print(`Found: ${RULE_TITLES[rule]}.`);

    const previewValues = PREVIEW_VALUES[options.channel ?? 'bubble'];
    let chosen: string[] | undefined;
    const planOptions = { includeSensitivePages: options.includeSensitivePages };
    let plan = planRule(rule, folder, previewValues, undefined, planOptions);
    if (plan.kind === 'choose') {
        print(plan.what);
        plan.candidates.forEach((candidate, index) => print(`  ${index + 1}. ${shown(candidate)}`));
        if (!terminal.interactive) {
            print('The installer cannot tell which one is right, and there is no terminal to ask in. Nothing was changed. Run the command in a terminal to choose.');
            return EXIT_CODE.failed;
        }
        chosen = await askWhich(context, plan.candidates);
        plan = planRule(rule, folder, previewValues, chosen, planOptions);
    }
    if (plan.kind !== 'changes') {
        const why = plan.kind === 'does-not-apply' ? plan.why : plan.what;
        const headline = `This looks like ${RULE_TITLES[rule]}, but the installer found no exact place for the change. ${shown(why)}`;
        // The reasons name the first pages only. Every one of them can be had, like any other list that is cut.
        const everyPage = plan.kind === 'does-not-apply' ? plan.leftOut ?? [] : [];
        if (options.listPages) {
            print(headline);
            if (everyPage.length > 0) {
                print('');
                print(`Not changed, because the installer cannot add the line to them safely (${everyPage.length}):`);
                for (const file of everyPage) print(`  ${shown(file.path)} (${shown(file.why)})`);
            }
            print('');
            print('Nothing was changed.');
            return EXIT_CODE.notRecognised;
        }
        return notRecognised(context, everyPage.length > MOST_PAGES_NAMED_IN_A_REASON ? `${headline} Run again with --list-pages to print every page.` : headline, guideOfRule(rule) ?? 'coding-assistant');
    }
    if (options.listPages) {
        listEveryPage(context, plan);
        return EXIT_CODE.done;
    }
    if (plan.websiteMayBe) {
        // A few templates beside a whole project of another kind: the website may well be that project. Said
        // first, and asked before anything else; --yes does not answer it, because it is not the change that is in doubt.
        const { folder: otherFolder, what, templates, guide } = plan.websiteMayBe;
        print('');
        printSeparateProjects(context, plan);
        printHowToListEveryPage(context);
        print(`This project has ${templates} Pug template${templates === 1 ? '' : 's'}, and ${shown(otherFolder)} is ${shown(what)}. The website may be that project and not these templates.`);
        if (!options.dryRun) {
            // Where the other project goes: the installer when it edits that kind, otherwise the guide for it.
            if (!terminal.interactive) {
                print(guide === undefined
                    ? `Nothing was changed, because there is no terminal to ask in. Run the installer in ${shown(otherFolder)}, or run it here in a terminal.`
                    : `Nothing was changed, because there is no terminal to ask in. For ${shown(otherFolder)}, see ${guideAddress(context, guide)}; or run the installer here in a terminal.`);
                return EXIT_CODE.failed;
            }
            if (!isYes(await terminal.ask('Add the agent to the Pug templates here anyway? (y/N) '))) {
                print(guide === undefined
                    ? `Nothing was changed. To add the agent to the other project, run the installer in ${shown(otherFolder)}.`
                    : `Nothing was changed. For the other project, see ${guideAddress(context, guide)}`);
                return EXIT_CODE.failed;
            }
        }
    }
    if (plan.sharedPlace) {
        // One place carries most of the website. What it covers and what it does not is said first; then, with a
        // person to ask, one question for each other shared place. The answer is no unless it is a yes, and --yes
        // does not give it: it answers for the change that was shown, not for more.
        print('');
        printSharedPlace(context, plan);
        if (terminal.interactive && !options.dryRun) {
            const accepted: string[] = [];
            for (const place of plan.otherPlaces ?? []) {
                if (place.partial === null || !place.canAdd) continue;
                const those = place.pages.length === 1 ? 'that 1 page' : `those ${place.pages.length} pages`;
                if (isYes(await terminal.ask(`Add it to ${shown(place.partial)} as well, for ${those}? (y/N) `))) accepted.push(place.partial);
            }
            chosen = accepted;
            const withThem = planRule(rule, folder, previewValues, chosen, planOptions);
            if (withThem.kind === 'changes') plan = withThem;
        }
    }

    // 4. Show the change and ask.
    const packageManager = findPackageManager(folder, repositoryRoot);
    let packageCommand: PackageCommand | null = null;
    if (plan.packageName !== null) {
        const yarnMajor = packageManager.manager === 'yarn' ? yarnMajorVersion(folder, repositoryRoot, () => environment.askYarnVersion?.(folder) ?? null) : 1;
        packageCommand = addPackageCommand(packageManager.manager, plan.packageName, yarnMajor);
    }
    const commandShown = packageCommand === null ? null : packageCommandText(packageCommand);
    showChange(context, plan, packageCommand);
    const aboutForms = questionAboutForms(plan);
    if (options.dryRun) {
        // A dry run asks nothing, so it says what a real run would ask, and what --yes does about it.
        if (aboutForms !== null) print(`Without --dry-run this is asked first: "${aboutForms.replace(/ \(y\/N\) $/, '')}" With --yes, or with no terminal, it is not asked: nothing is changed, and the run ends with "${HOW_TO_ADD_IT_ALL_THE_SAME}"`);
        // The same for a very large change, whose question --yes does not answer either.
        if (isAVeryLargeChange(plan) && !options.allowManyFiles) print(`Without --dry-run this is asked first: "Change all ${plan.changes.length} files?" --yes does not answer it; with no terminal nothing is changed unless --allow-many-files is given.`);
        print('Dry run: nothing was changed.');
        return EXIT_CODE.done;
    }
    const pagesInAll = plan.changes.length + plan.leftOut.length;
    // A shared file that holds a sign-in form has a question of its own, whose answer is no unless it is a yes.
    // --yes is not that answer: it says yes to a change, not to an agent beside a sign-in form. Without a person to
    // ask, nothing is changed, and the last line says how to go on.
    if (aboutForms !== null && (!terminal.interactive || options.yes)) {
        print('Nothing was changed.');
        print(HOW_TO_ADD_IT_ALL_THE_SAME);
        return EXIT_CODE.failed;
    }
    if (isAVeryLargeChange(plan) && !options.allowManyFiles) {
        // A very large change has a question of its own, and --yes is not its answer.
        if (!terminal.interactive) {
            print(`Nothing was changed. A change of ${plan.changes.length} files is made with no terminal only when --allow-many-files is given${options.yes ? '' : ', with --yes'}.`);
            return EXIT_CODE.failed;
        }
        if (!isYes(await terminal.ask(`Change all ${plan.changes.length} files? (y/N) `))) {
            print('Nothing was changed.');
            return EXIT_CODE.failed;
        }
    } else if (!options.yes && aboutForms === null) {
        if (!terminal.interactive) {
            print(plan.leftOut.length > 0
                ? `Nothing was changed. To add the agent to these ${plan.changes.length} of ${pagesInAll} pages anyway, run the command again with --yes.`
                : 'Nothing was changed. To make this change, run the command again with --yes.');
            return EXIT_CODE.failed;
        }
        const question = plan.leftOut.length > 0
            ? `The agent would be added to ${plan.changes.length} of ${pagesInAll} pages. Add it to these ${plan.changes.length} anyway? (y/N) `
            : 'Make this change? (y/N) ';
        if (!isYes(await terminal.ask(question))) {
            print('Nothing was changed.');
            return EXIT_CODE.failed;
        }
    }

    if (aboutForms !== null && !isYes(await terminal.ask(aboutForms))) {
        print('Nothing was changed.');
        return EXIT_CODE.failed;
    }

    // 5 to 8.
    return signedIn(context, 'Sign in to Ronza to choose the agent.', async (accessToken) => {
        const agent = await readAgent(environment.http, environment.clock, apiUrl, accessToken);
        if (!agent.ok) {
            print(`${agent.problem} Nothing was changed.`);
            return EXIT_CODE.failed;
        }
        print(`Agent: ${printable(agent.value.agent.name)}, in the workspace ${printable(agent.value.workspace.name)}.`);
        const channel = chooseChannel(context, agent.value);
        if (channel === null) {
            print('Nothing was changed.');
            return EXIT_CODE.failed;
        }
        const values = installValuesFromAgent(agent.value, channel, { pinned });
        if (!values.ok) {
            print(`${values.problem} Nothing was changed.`);
            return EXIT_CODE.failed;
        }
        if (!pinned) print(`RONZA_API_URL is set: the script address written into this project is ${values.values.scriptAddress}`);
        if (channel !== previewValues.channel) {
            print(`${channel === 'center' ? 'Center stage' : 'The chat bubble'} it is: the line ${channel === 'center' ? 'ends in /center.js' : 'has no /center in it'}${plan.packageName === null ? '' : `, and the component ${channel === 'center' ? 'gets channel="center"' : 'gets no channel'}`}.`);
        }
        const finalPlan = planRule(rule, folder, values.values, chosen, planOptions);
        if (finalPlan.kind !== 'changes') {
            print('The project changed while the installer was running. Nothing was changed. Run the command again.');
            return EXIT_CODE.failed;
        }

        // 6. The package first (nothing of the source has changed if it fails), then the files. From the first
        // change to the last, a signal undoes all of it: the package manager is stopped and every file is put back.
        const { interruption } = context;
        const change: { manifests: FileSnapshot | null; stopPackageManager: (() => void) | null; packageManagerEnded: Promise<void> | null; undoFiles: (() => string[]) | null } = {
            manifests: null, stopPackageManager: null, packageManagerEnded: null, undoFiles: null,
        };
        interruption.rollback = async () => {
            if (change.packageManagerEnded !== null) {
                change.stopPackageManager?.();
                // Its files are put back only once it has ended, or it could write them again afterwards. A package
                // manager that does not end within five seconds is not waited for.
                let giveUp: ReturnType<typeof setTimeout> | undefined;
                await Promise.race([change.packageManagerEnded, new Promise<void>((resolve) => {
                    giveUp = setTimeout(resolve, 5000);
                })]);
                clearTimeout(giveUp);
            }
            const notPutBack = change.undoFiles?.() ?? [];
            change.manifests?.restore();
            print(notPutBack.length === 0 ? 'Stopped. Every file was put back as it was.' : `Stopped. Could not put back: ${notPutBack.map(shown).join(', ')}.`);
        };
        async function stoppedByASignal(): Promise<number> {
            await interruption.done;
            return EXIT_CODE.interrupted;
        }

        let packageCommandNotRun: string | null = null;
        if (packageCommand !== null && commandShown !== null) {
            if (options.packageInstall && packageCommand.runs) {
                // package.json and the lockfiles, in every folder the package manager may write to: from the project
                // up to the top of the repository, or up to the folder that holds the lockfile if that is higher.
                const tops = [repositoryRoot, packageManager.lockfileFolder]
                    .flatMap((top) => (top === null ? [] : [path.resolve(top)]))
                    .filter((top) => folder === top || folder.startsWith(top + path.sep))
                    .sort((first, second) => first.length - second.length);
                const manifestFolders = foldersUpTo(folder, tops[0] ?? null);
                change.manifests = snapshotFiles(manifestFolders.flatMap((manifestFolder) => ['package.json', ...LOCKFILE_NAMES].map((name) => path.join(manifestFolder, name))));
                print(`Adding the package: ${commandShown}`);
                // A package manager that cannot even be started is a failure like one that exits with an error.
                let added = false;
                let why = '';
                // Known to the signal's clean-up from before it starts, so that it is waited for whenever the signal comes.
                let markEnded: () => void = () => undefined;
                change.packageManagerEnded = new Promise<void>((resolve) => {
                    markEnded = resolve;
                });
                try {
                    added = await environment.runPackageManager(packageCommand.command, packageCommand.args, folder, (stop) => {
                        change.stopPackageManager = stop;
                    }, packageCommand.env);
                } catch (error) {
                    why = ` (${error instanceof Error ? error.message : String(error)})`;
                } finally {
                    markEnded();
                }
                if (interruption.requested) return stoppedByASignal();
                change.packageManagerEnded = null;
                change.stopPackageManager = null;
                if (!added) {
                    change.manifests.restore();
                    interruption.rollback = null;
                    print(`The package was not added: "${commandShown}" failed${why}. Nothing was changed. Run it yourself to see why, or run the installer with --no-package-install.`);
                    return EXIT_CODE.failed;
                }
            } else {
                packageCommandNotRun = commandShown;
                print(`The package was not added${options.packageInstall ? '' : ' (--no-package-install)'}. Add it yourself: ${commandShown}`);
            }
        }
        const applied = applyChanges(folder, finalPlan.changes, environment.writeFile);
        if (!applied.ok) {
            change.manifests?.restore();
            interruption.rollback = null;
            print(shown(applied.problem));
            return EXIT_CODE.failed;
        }
        change.undoFiles = applied.undo;
        // The files are written in one go, and a signal that arrived meanwhile is only handled when the writing lets
        // go. So let go once here: such a signal still finds the change unfinished, and undoes it.
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        if (interruption.requested) return stoppedByASignal();
        // The change is made. From here a signal ends the run and keeps it.
        interruption.rollback = null;
        const changedFiles = finalPlan.changes.map((written: FileChange) => written.path);
        print(changedFiles.length > MOST_FILE_NAMES_AT_THE_END ? `The agent is in ${changedFiles.length} files.` : `The agent is in ${changedFiles.map(shown).join(', ')}.`);

        // 7. Wait and confirm.
        const part: PartOfThePages | null = finalPlan.leftOut.length > 0 ? { changed: finalPlan.changes.length, all: finalPlan.changes.length + finalPlan.leftOut.length } : null;
        const outcome: WaitOutcome | null = options.wait ? await waitForTheAgent(context, accessToken, true, part) : null;
        if (outcome === 'interrupted') return EXIT_CODE.interrupted;

        // 8. What is left. The token is revoked by `signedIn` on the way out.
        whatIsLeft(context, changedFiles, rule, packageCommandNotRun, finalPlan);
        return outcome === null ? EXIT_CODE.done : exitCodeOfWait(outcome);
    });
}
