import { chmodSync, copyFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('package.json', import.meta.url)), 'utf8')) as { version: string };

const launcherFile = fileURLToPath(new URL('launcher/ronza-install.cjs', import.meta.url));

/**
 * Two files in dist/. cli.js is the program, with everything it needs inside it (the parser included), so `npx`
 * downloads this package and nothing else. Not minified: anyone can read what runs on their machine. Node's own
 * modules stay imports. ronza-install.cjs is the launcher, copied as it is written: the package's command, which
 * checks the version of Node before it loads the program.
 */
export default defineConfig({
    define: {
        __INSTALLER_VERSION__: JSON.stringify(manifest.version),
    },
    plugins: [{
        name: 'copy-the-launcher',
        writeBundle(options) {
            const copy = path.join(options.dir ?? 'dist', 'ronza-install.cjs');
            copyFileSync(launcherFile, copy);
            chmodSync(copy, 0o755);
        },
    }],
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
            },
        },
    },
    ssr: {
        // Bundle every dependency: the published package has none.
        noExternal: true,
    },
});
