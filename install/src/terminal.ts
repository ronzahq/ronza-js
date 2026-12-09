import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';

/** What the installer prints and asks. Questions are only asked when a terminal is attached. */
export interface Terminal {
    /** True when a person can answer: the input is a terminal. */
    readonly interactive: boolean;
    print(text: string): void;
    /** Shows the question and resolves with the line the person types, without its line break. */
    ask(question: string): Promise<string>;
}

/** The real terminal: prints to the output, asks with Node's readline. */
export function processTerminal(): Terminal {
    return {
        interactive: process.stdin.isTTY === true,
        print(text) {
            process.stdout.write(`${text}\n`);
        },
        ask(question) {
            return new Promise((resolve) => {
                const readline = createInterface({ input: process.stdin, output: process.stdout });
                // While readline holds the terminal, Ctrl+C comes to it and not to the process: pass it on.
                readline.on('SIGINT', () => {
                    readline.close();
                    process.emit('SIGINT');
                });
                readline.question(question, (answer) => {
                    readline.close();
                    resolve(answer.trim());
                });
            });
        },
    };
}

/** Text from the server, made safe to print: no control characters (they can move the cursor or recolour the terminal), and not endless. */
export function printable(text: string, longest: number = 200): string {
    const cleaned = withoutControlCharacters(text);
    return cleaned.length > longest ? `${cleaned.slice(0, longest)}…` : cleaned;
}

/** The text without its control characters (C0, DEL and C1), except the ones named in `keep`. */
export function withoutControlCharacters(text: string, keep: string = ''): string {
    let cleaned = '';
    for (const character of text) {
        const code = character.codePointAt(0) ?? 0;
        const isControl = code < 0x20 || (code >= 0x7f && code <= 0x9f);
        if (!isControl || keep.includes(character)) cleaned += character;
    }
    return cleaned;
}

/** True for y or yes, in any case. Everything else, an empty answer included, is a no. */
export function isYes(answer: string): boolean {
    return /^(y|yes)$/i.test(answer.trim());
}

/**
 * Opens the address in the person's browser: `open` on macOS, `xdg-open` on Linux, `start` on Windows. Resolves
 * with false when that did not work, so the caller can print the address instead. Only ever given an http(s)
 * address, and no shell reads it except on Windows, where `start` is part of cmd.
 */
export function openInBrowser(address: string): Promise<boolean> {
    return new Promise((resolve) => {
        let parsed: URL;
        try {
            parsed = new URL(address);
        } catch {
            resolve(false);
            return;
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            resolve(false);
            return;
        }
        const target = parsed.toString();
        const [command, args]: [string, string[]] = process.platform === 'darwin'
            ? ['open', [target]]
            : process.platform === 'win32'
                // The empty pair of quotes is the window title `start` expects first; ^ keeps cmd from reading & as "and then".
                ? ['cmd', ['/c', 'start', '""', target.replace(/[&^|<>()%!"]/g, '^$&')]]
                : ['xdg-open', [target]];
        try {
            const child = spawn(command, args, { stdio: 'ignore', detached: process.platform !== 'win32', windowsVerbatimArguments: process.platform === 'win32' });
            // Some openers stay alive for as long as the browser does: after two seconds without a failure, it opened.
            const stillRunning = setTimeout(() => resolve(true), 2000);
            child.once('error', () => {
                clearTimeout(stillRunning);
                resolve(false);
            });
            child.once('exit', (code) => {
                clearTimeout(stillRunning);
                resolve(code === 0);
            });
            child.unref();
        } catch {
            resolve(false);
        }
    });
}

/**
 * One command line for the Windows shell. A word with white space or one of the shell's own signs in it (a path such
 * as `C:\Program Files\nodejs\npm.cmd`) is put in double quotes, with the rule of Windows programs for a quote
 * and for backslashes before a quote.
 */
export function windowsCommandLine(command: string, args: readonly string[]): string {
    return [command, ...args].map((word) => {
        if (word !== '' && !/[\s&|<>^()%!"]/.test(word)) return word;
        return `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
    }).join(' ');
}

/**
 * Runs the package manager in the project's folder, with its output in the person's terminal. Resolves with whether
 * it succeeded. `onStarted` is handed a function that stops it, for a run that is interrupted. `settings` are
 * environment variables for this command alone.
 */
export function runInFolder(command: string, args: readonly string[], folder: string, onStarted?: (stop: () => void) => void, settings: Readonly<Record<string, string>> = {}): Promise<boolean> {
    return new Promise((resolve) => {
        try {
            // `settings` are the command's own, as environment variables, on top of the person's environment.
            const env = { ...process.env, ...settings };
            // On Windows the package managers are .cmd files, which only a shell can start. The shell is given one
            // command line (the installer's own fixed words, quoted where needed), never a list for it to join.
            const child = process.platform === 'win32'
                ? spawn(windowsCommandLine(command, args), { cwd: folder, stdio: 'inherit', shell: true, env })
                : spawn(command, [...args], { cwd: folder, stdio: 'inherit', env });
            onStarted?.(() => {
                child.kill('SIGTERM');
            });
            child.once('error', () => resolve(false));
            child.once('exit', (code) => resolve(code === 0));
        } catch {
            resolve(false);
        }
    });
}

/** What `yarn --version` prints in the project's folder, or null when yarn does not answer. Changes nothing. */
export function yarnVersionIn(folder: string): string | null {
    try {
        const result = process.platform === 'win32'
            ? spawnSync(windowsCommandLine('yarn', ['--version']), { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, windowsHide: true, shell: true })
            : spawnSync('yarn', ['--version'], { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 });
        return result.status === 0 && typeof result.stdout === 'string' ? result.stdout.trim() : null;
    } catch {
        return null;
    }
}
