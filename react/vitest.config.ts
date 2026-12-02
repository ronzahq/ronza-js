import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: {
        // The tests run against the web package's source, so they need no build of it first. The packed install
        // test (and the build) use the real package.
        alias: { '@ronza.ai/web': fileURLToPath(new URL('../web/src/index.ts', import.meta.url)) },
    },
    test: {
        environment: 'jsdom',
        include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    },
});
