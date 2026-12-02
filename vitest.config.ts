import { defineConfig } from 'vitest/config';

/**
 * The fence for the whole of sdk/ (independence.fence.test.ts). Each package's own tests run from its own folder
 * with its own config; this one runs only the fence: `npx vitest run` in sdk/.
 */
export default defineConfig({
    test: {
        environment: 'node',
        include: ['independence.fence.test.ts'],
    },
});
