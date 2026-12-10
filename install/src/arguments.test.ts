import { describe, expect, it } from 'vitest';
import { parseArguments } from './arguments.ts';

describe('the command line', () => {
    it('has every switch off by default', () => {
        expect(parseArguments([])).toEqual({
            kind: 'run',
            options: { dir: null, framework: null, channel: null, dryRun: false, yes: false, ignoreGitChanges: false, allowManyFiles: false, includeSensitivePages: false, listPages: false, wait: true, packageInstall: true },
        });
    });

    it('reads every switch of the command', () => {
        expect(parseArguments(['--dir', 'site', '--framework', 'astro', '--channel', 'center', '--dry-run', '--yes', '--ignore-git-changes', '--allow-many-files', '--include-sensitive-pages', '--list-pages', '--no-wait', '--no-package-install'])).toEqual({
            kind: 'run',
            options: { dir: 'site', framework: 'astro', channel: 'center', dryRun: true, yes: true, ignoreGitChanges: true, allowManyFiles: true, includeSensitivePages: true, listPages: true, wait: false, packageInstall: false },
        });
        expect(parseArguments(['--dir=site', '--channel=bubble'])).toMatchObject({ kind: 'run', options: { dir: 'site', channel: 'bubble' } });
    });

    it('answers --help and --version without running', () => {
        expect(parseArguments(['--help'])).toEqual({ kind: 'help' });
        expect(parseArguments(['-h'])).toEqual({ kind: 'help' });
        expect(parseArguments(['--version'])).toEqual({ kind: 'version' });
    });

    it('refuses what it does not know, naming it', () => {
        expect(parseArguments(['--force'])).toEqual({ kind: 'error', message: 'Unknown option: --force' });
        expect(parseArguments(['site'])).toEqual({ kind: 'error', message: 'Unknown argument: site' });
        expect(parseArguments(['--dir'])).toEqual({ kind: 'error', message: '--dir needs a value.' });
        expect(parseArguments(['--channel', 'drawer'])).toEqual({ kind: 'error', message: '--channel is bubble or center, not "drawer".' });
        expect(parseArguments(['--framework', 'rails'])).toEqual({ kind: 'error', message: '--framework is one of html, react-vite, nextjs, astro, express-pug, not "rails".' });
        expect(parseArguments(['--yes=no'])).toEqual({ kind: 'error', message: '--yes takes no value.' });
    });
});
