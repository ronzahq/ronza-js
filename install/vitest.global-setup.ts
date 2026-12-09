import { fileURLToPath } from 'node:url';
import { build } from 'vite';

/** Builds the one file the built-file tests run, so they always run what a fresh build ships. */
export default async function buildBeforeTests(): Promise<void> {
    await build({
        configFile: fileURLToPath(new URL('vite.config.ts', import.meta.url)),
        logLevel: 'warn',
    });
}
