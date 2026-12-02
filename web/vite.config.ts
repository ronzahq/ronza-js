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
        target: 'es2020',
        sourcemap: false,
    },
});
