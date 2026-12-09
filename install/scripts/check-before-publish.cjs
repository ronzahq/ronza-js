'use strict';

/**
 * Runs before a pack and before a publish (prepack, prepublishOnly). The published package is one built file,
 * dist/cli.js, and dist/ is not in the repository, so a pack from a fresh clone, or after a version change without
 * a build, would publish nothing that runs, or an old program under a new version. This refuses both, and it
 * refuses a run-time dependency: `npx` should download this package and nothing else.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const packageRoot = path.join(__dirname, '..');
const manifest = require(path.join(packageRoot, 'package.json'));
const builtFile = path.join(packageRoot, 'dist', 'cli.js');

function refuse(reason) {
    console.error(`[ronza] refused: ${reason} Run \`pnpm run build\` in ${packageRoot} and try again.`);
    process.exit(1);
}

for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    if (Object.keys(manifest[field] || {}).length > 0) refuse(`package.json has ${field}; the installer is one bundled file with no run-time dependency.`);
}
if (!fs.existsSync(builtFile)) refuse('dist/cli.js is not built.');
if (!fs.readFileSync(builtFile, 'utf8').startsWith('#!/usr/bin/env node\n')) refuse('dist/cli.js does not start as a command.');

const version = spawnSync(process.execPath, [builtFile, '--version'], { encoding: 'utf8' });
if (version.status !== 0 || version.stdout.trim() !== manifest.version) {
    refuse(`dist/cli.js says it is version "${(version.stdout || '').trim()}", and package.json says ${manifest.version}.`);
}
