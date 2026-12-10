import { RULE_NAMES, type RuleName } from './project.ts';

/** The command line: `npx @ronza.ai/install [--dir <folder>] [--framework <name>] [--channel bubble|center] [--dry-run] [--yes] ...`. */
export interface RunOptions {
    readonly dir: string | null;
    readonly framework: RuleName | null;
    readonly channel: 'bubble' | 'center' | null;
    readonly dryRun: boolean;
    readonly yes: boolean;
    readonly ignoreGitChanges: boolean;
    /** A change of more than 20 files is made without its own question. */
    readonly allowManyFiles: boolean;
    /** Sign-in, payment and administrator pages are part of the plan like any other page. */
    readonly includeSensitivePages: boolean;
    /** Print every page of the plan (changed, left out, separate projects) and change nothing. */
    readonly listPages: boolean;
    readonly wait: boolean;
    readonly packageInstall: boolean;
}

export type ParsedArguments =
    | { readonly kind: 'run'; readonly options: RunOptions }
    | { readonly kind: 'help' }
    | { readonly kind: 'version' }
    | { readonly kind: 'error'; readonly message: string };

export const HELP_TEXT = `Add your Ronza agent to this project.

Usage: npx @ronza.ai/install [options]

  --dir <folder>          the project's folder (default: the current folder)
  --framework <name>      skip the detection: ${RULE_NAMES.join(', ')}
  --channel <name>        bubble or center; without it, the chat bubble when both are on
  --dry-run               show the change and stop; needs no sign-in
  --yes                   make the change without asking
  --ignore-git-changes    go on when the project has uncommitted changes
  --allow-many-files      make a change of more than 20 files without asking about it
  --include-sensitive-pages
                          also change sign-in, payment and administrator pages,
                          which are left alone and named without it
  --list-pages            print every page of the plan and stop; changes nothing
  --no-wait               do not wait for the agent to load on your website
  --no-package-install    print the package manager's command instead of running it
  --version               print the version
  --help                  print this text

It shows the change before it makes it, and asks you to sign in to Ronza in your
browser to pick the agent. It never commits, pushes, deploys or builds anything,
and it sends nothing from your project anywhere.

Guides: https://ronza.ai/docs/install
`;

const SWITCHES: Record<string, keyof RunOptions> = {
    '--dry-run': 'dryRun',
    '--yes': 'yes',
    '--ignore-git-changes': 'ignoreGitChanges',
    '--allow-many-files': 'allowManyFiles',
    '--include-sensitive-pages': 'includeSensitivePages',
    '--list-pages': 'listPages',
};
const OFF_SWITCHES: Record<string, keyof RunOptions> = {
    '--no-wait': 'wait',
    '--no-package-install': 'packageInstall',
};
const OPTIONS_WITH_A_VALUE = new Set(['--dir', '--framework', '--channel']);

export function parseArguments(argv: readonly string[]): ParsedArguments {
    const options: { -readonly [Key in keyof RunOptions]: RunOptions[Key] } = {
        dir: null, framework: null, channel: null, dryRun: false, yes: false, ignoreGitChanges: false, allowManyFiles: false, includeSensitivePages: false, listPages: false,
        wait: true, packageInstall: true,
    };
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === '--help' || argument === '-h') return { kind: 'help' };
        if (argument === '--version' || argument === '-v') return { kind: 'version' };
        if (!argument.startsWith('--')) return { kind: 'error', message: `Unknown argument: ${argument}` };

        const equalsAt = argument.indexOf('=');
        const name = equalsAt === -1 ? argument : argument.slice(0, equalsAt);
        const inlineValue = equalsAt === -1 ? null : argument.slice(equalsAt + 1);

        if (name in SWITCHES || name in OFF_SWITCHES) {
            if (inlineValue !== null) return { kind: 'error', message: `${name} takes no value.` };
            if (name in SWITCHES) (options[SWITCHES[name]] as boolean) = true;
            else (options[OFF_SWITCHES[name]] as boolean) = false;
            continue;
        }
        if (!OPTIONS_WITH_A_VALUE.has(name)) return { kind: 'error', message: `Unknown option: ${name}` };

        let value = inlineValue;
        if (value === null) {
            const next = argv[index + 1];
            if (next === undefined || next.startsWith('--')) return { kind: 'error', message: `${name} needs a value.` };
            value = next;
            index += 1;
        }
        if (value === '') return { kind: 'error', message: `${name} needs a value.` };

        if (name === '--dir') {
            options.dir = value;
        } else if (name === '--channel') {
            if (value !== 'bubble' && value !== 'center') return { kind: 'error', message: `--channel is bubble or center, not "${value}".` };
            options.channel = value;
        } else {
            if (!(RULE_NAMES as readonly string[]).includes(value)) return { kind: 'error', message: `--framework is one of ${RULE_NAMES.join(', ')}, not "${value}".` };
            options.framework = value as RuleName;
        }
    }
    return { kind: 'run', options };
}
