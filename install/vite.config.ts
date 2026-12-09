import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('package.json', import.meta.url)), 'utf8')) as { version: string };

/**
 * One file, dist/cli.js, with everything the program needs inside it (the parser included), so `npx` downloads this
 * package and nothing else. Not minified: anyone can read what runs on their machine. Node's own modules stay
 * imports.
 */
export default defineConfig({
    define: {
        __INSTALLER_VERSION__: JSON.stringify(manifest.version),
    },
    build: {
        ssr: fileURLToPath(new URL('src/cli.ts', import.meta.url)),
        outDir: 'dist',
        emptyOutDir: true,
        minify: false,
        target: 'node18',
        sourcemap: false,
        rollupOptions: {
            output: {
                format: 'es',
                entryFileNames: 'cli.js',
                inlineDynamicImports: true,
                banner: '#!/usr/bin/env node',
            },
        },
    },
    ssr: {
        // Bundle every dependency: the published package has none.
        noExternal: true,
    },
});
