import { defineConfig } from 'vitest/config';

/**
 * The fence for the whole repository (independence.fence.test.ts). Each package's own tests run from its own folder
 * with its own config; this one runs only the fence: `npx vitest run` at the root.
 */
export default defineConfig({
    test: {
        environment: 'node',
        include: ['independence.fence.test.ts'],
    },
});
