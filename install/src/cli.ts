import { HELP_TEXT, parseArguments } from './arguments.ts';
import { readGitDiff, readGitState } from './git.ts';
import { INSTALLER_VERSION, requestOverHttp } from './http.ts';
import { EXIT_CODE, runInstaller } from './run.ts';
import { openInBrowser, processTerminal, runInFolder, yarnVersionIn } from './terminal.ts';

/**
 * The command: `npx @ronza.ai/install`. Reads the command line, connects the run to the real terminal, network,
 * git and package manager, and ends with the run's exit code.
 */

/** A run ended by a signal: 128 plus the signal's number, as shells expect. */
const EXIT_CODE_OF_SIGNAL = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

/** A clean-up that does not end (a server that never answers the revoke) is not waited for longer than this. */
const LONGEST_CLEAN_UP_MILLISECONDS = 15_000;

function sleep(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function main(): Promise<number> {
    const terminal = processTerminal();
    const majorVersion = Number(process.versions.node.split('.')[0]);
    if (majorVersion < 18) {
        terminal.print(`The Ronza installer needs Node 18 or newer. This is Node ${process.versions.node}.`);
        return EXIT_CODE.failed;
    }

    const parsed = parseArguments(process.argv.slice(2));
    if (parsed.kind === 'help') {
        terminal.print(HELP_TEXT);
        return EXIT_CODE.done;
    }
    if (parsed.kind === 'version') {
        terminal.print(INSTALLER_VERSION);
        return EXIT_CODE.done;
    }
    if (parsed.kind === 'error') {
        terminal.print(`${parsed.message}\nRun with --help to see the options.`);
        return EXIT_CODE.failed;
    }

    // Ctrl+C, a closed terminal, or a kill. The run says what there is to undo (run.ts): a package manager to stop,
    // files to put back, a token to revoke. That is done first, whole, and then the process ends. A second signal
    // while it is being done changes nothing: the clean-up is neither skipped nor started twice.
    let interrupt: (() => Promise<void>) | null = null;
    let stopping = false;
    function stopOn(signal: keyof typeof EXIT_CODE_OF_SIGNAL): void {
        if (stopping) return;
        stopping = true;
        const end = () => process.exit(EXIT_CODE_OF_SIGNAL[signal]);
        if (interrupt === null) {
            end();
            return;
        }
        setTimeout(end, LONGEST_CLEAN_UP_MILLISECONDS).unref();
        interrupt().then(end, end);
    }
    process.on('SIGINT', () => {
        process.stdout.write('\n');
        stopOn('SIGINT');
    });
    process.on('SIGTERM', () => stopOn('SIGTERM'));
    process.on('SIGHUP', () => stopOn('SIGHUP'));

    return runInstaller({
        options: parsed.options,
        currentFolder: process.cwd(),
        env: process.env,
        terminal,
        http: requestOverHttp,
        clock: { now: () => Date.now(), sleep },
        readGitState,
        readGitDiff,
        openBrowser: openInBrowser,
        runPackageManager: runInFolder,
        askYarnVersion: yarnVersionIn,
        onInterruptible(registered) {
            interrupt = registered;
        },
    });
}

main().then(
    (exitCode) => exitCode,
    (error: unknown) => {
        process.stderr.write(`The installer stopped on an error it did not expect: ${error instanceof Error ? error.message : String(error)}\n`);
        return EXIT_CODE.failed;
    },
).then((exitCode) => {
    // Written output first, then the end: nothing the run printed is cut off.
    process.stdout.write('', () => process.exit(exitCode));
});
