import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
        // The last tests run the built file, so every run builds it first (vitest.global-setup.ts).
        globalSetup: ['./vitest.global-setup.ts'],
    },
});
