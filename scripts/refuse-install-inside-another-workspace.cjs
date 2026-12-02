'use strict';

/**
 * Stops `pnpm install` in this folder when the folder sits inside a larger pnpm workspace.
 *
 * Why: this folder has a workspace file of its own so that it installs and builds alone. Inside a larger workspace
 * that already lists these packages, an install started here would give them a second set of node_modules and a
 * second lockfile, and the two would drift apart without anyone noticing. There, the install belongs to the outer
 * workspace's root. On its own (a clone of this repository) there is no outer workspace and this does nothing.
 */
const fs = require('node:fs');
const path = require('node:path');

const ownRoot = path.resolve(__dirname, '..');

function findOuterWorkspaceRoot(startDirectory) {
    let directory = path.dirname(startDirectory);
    for (;;) {
        if (fs.existsSync(path.join(directory, 'pnpm-workspace.yaml'))) return directory;
        const parent = path.dirname(directory);
        if (parent === directory) return null;
        directory = parent;
    }
}

const outerWorkspaceRoot = findOuterWorkspaceRoot(ownRoot);
if (outerWorkspaceRoot !== null) {
    console.error(
        `Refused: ${ownRoot} is inside the workspace at ${outerWorkspaceRoot}.\n`
        + `Run "pnpm install" from ${outerWorkspaceRoot} instead, so these packages keep one lockfile and one set of node_modules.`,
    );
    process.exit(1);
}
