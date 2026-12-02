import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/**
 * Library build: one ESM file and one CommonJS file, not minified, so a developer reading the package in their
 * node_modules sees the source as written. The declarations come from tsc (tsconfig.build.json).
 */
export default defineConfig({
    build: {
        lib: {
            entry: fileURLToPath(new URL('src/index.ts', import.meta.url)),
            formats: ['es', 'cjs'],
            fileName: (format) => (format === 'es' ? 'index.js' : 'index.cjs'),
        },
        outDir: 'dist',
        emptyOutDir: true,
        minify: false,
        rollupOptions: {
            // React and the web package are the app's own copies: bundling them would give a page two Reacts
            // (broken hooks) or two loaders' worth of state.
            external: ['react', 'react/jsx-runtime', '@ronza.ai/web'],
            output: {
                // Marks the package as client code for React Server Components (the Next.js App Router), so a
                // server layout can render <RonzaWidget /> without a wrapper file of its own.
                banner: "'use client';",
            },
        },
        target: 'es2020',
        sourcemap: false,
    },
});
