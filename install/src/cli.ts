import { HELP_TEXT, parseArguments } from './arguments.ts';
import { readGitState } from './git.ts';
import { INSTALLER_VERSION, requestOverHttp } from './http.ts';
import { EXIT_CODE, runInstaller } from './run.ts';
import { openInBrowser, processTerminal, runInFolder } from './terminal.ts';

/**
 * The command: `npx @ronza.ai/install`. Reads the command line, connects the run to the real terminal, network,
 * git and package manager, and ends with the run's exit code.
 */

/** Ctrl+C: 128 plus the signal's number, as shells expect. */
const EXIT_CODE_INTERRUPTED = 130;
const EXIT_CODE_TERMINATED = 143;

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

    // A token exists only between the sign-in and the end of the run. If the run is stopped in between, the token is
    // revoked before the process ends.
    let revokeToken: (() => Promise<void>) | null = null;
    function stopWith(exitCode: number): void {
        const end = () => process.exit(exitCode);
        if (revokeToken === null) {
            end();
            return;
        }
        // Do not hang on a server that does not answer: the token ends by itself within the hour.
        setTimeout(end, 5000).unref();
        revokeToken().then(end, end);
    }
    process.on('SIGINT', () => {
        process.stdout.write('\n');
        stopWith(EXIT_CODE_INTERRUPTED);
    });
    process.on('SIGTERM', () => stopWith(EXIT_CODE_TERMINATED));

    return runInstaller({
        options: parsed.options,
        currentFolder: process.cwd(),
        env: process.env,
        terminal,
        http: requestOverHttp,
        clock: { now: () => Date.now(), sleep },
        readGitState,
        openBrowser: openInBrowser,
        runPackageManager: runInFolder,
        onToken(revoke) {
            revokeToken = revoke;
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
