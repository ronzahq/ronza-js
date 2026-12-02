import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'jsdom',
        include: ['src/**/*.test.ts'],
        // The server test runs the built files, so every run builds them first (vitest.global-setup.ts).
        globalSetup: ['./vitest.global-setup.ts'],
    },
});
