'use strict';

/**
 * Runs before a pack, right after the build (prepack), and before a publish (prepublishOnly). The published package
 * is two built files, dist/ronza-install.cjs (the command) and dist/cli.js (the program), and dist/ is not in the
 * repository. A pack builds them first, so they are never left over from an older state of the source; this then
 * checks that what was built is there and starts, and that the package has no run-time dependency: `npx` should
 * download this package and nothing else.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const packageRoot = path.join(__dirname, '..');
const manifest = require(path.join(packageRoot, 'package.json'));
const launcher = path.join(packageRoot, 'dist', 'ronza-install.cjs');
const program = path.join(packageRoot, 'dist', 'cli.js');

function refuse(reason) {
    console.error(`[ronza] refused: ${reason} Run \`pnpm run build\` in ${packageRoot} and try again.`);
    process.exit(1);
}

for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    if (Object.keys(manifest[field] || {}).length > 0) refuse(`package.json has ${field}; the installer is one bundled file with no run-time dependency.`);
}
if (!fs.existsSync(launcher) || !fs.existsSync(program)) refuse('dist/ronza-install.cjs and dist/cli.js are not built.');
if (manifest.bin['ronza-install'] !== './dist/ronza-install.cjs') refuse('package.json does not name dist/ronza-install.cjs as the command.');
if (!fs.readFileSync(launcher, 'utf8').startsWith('#!/usr/bin/env node\n')) refuse('dist/ronza-install.cjs does not start as a command.');

const version = spawnSync(process.execPath, [launcher, '--version'], { encoding: 'utf8' });
if (version.status !== 0 || version.stdout.trim() !== manifest.version) {
    refuse(`the built command says it is version "${(version.stdout || '').trim()}", and package.json says ${manifest.version}.`);
}
