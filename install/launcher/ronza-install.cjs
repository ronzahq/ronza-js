#!/usr/bin/env node
/*
 * The file `npx @ronza.ai/install` starts. It checks the version of Node and then loads the program (cli.js).
 *
 * It is kept apart from the program, and written in the oldest syntax there is, for one reason: the program uses
 * syntax that a Node older than 18 cannot even read, so a version check inside it would never run, and a person on
 * an old Node would get a syntax error from the middle of a bundled file. This file every Node can read.
 */
'use strict';

var majorVersion = parseInt(String(process.versions.node).split('.')[0], 10);
if (majorVersion < 18) {
    console.error('The Ronza installer needs Node 18 or newer. This is Node ' + process.versions.node + '.');
    process.exit(1);
}

// The program is an ES module. Written out, the call that loads one is itself a syntax error to an old parser, so it
// is made from text, and only reached on a Node that has it.
var loadModule = new Function('address', 'return import(address);');
var programAddress = require('url').pathToFileURL(require('path').join(__dirname, 'cli.js')).href;
loadModule(programAddress).catch(function (error) {
    console.error('The Ronza installer could not start: ' + (error && error.message ? error.message : String(error)));
    process.exit(1);
});
