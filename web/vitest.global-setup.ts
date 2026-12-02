import { fileURLToPath } from 'node:url';
import { build } from 'vite';

/** Builds the JavaScript the server test imports, so it always runs what a fresh build ships. */
export default async function buildBeforeTests(): Promise<void> {
    await build({
        configFile: fileURLToPath(new URL('vite.config.ts', import.meta.url)),
        logLevel: 'warn',
        // Keep the declarations a full build wrote, so a test run before `pnpm pack` leaves a complete dist/.
        build: { emptyOutDir: false },
    });
}
