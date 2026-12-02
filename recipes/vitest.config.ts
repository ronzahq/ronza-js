import { defineConfig } from 'vitest/config';

// Pure unit tests: no database, no network, no provider account.
export default defineConfig({
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
    },
});
