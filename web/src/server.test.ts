// @vitest-environment node
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Spec 5.1: safe to import on a server. These run the BUILT files (what npm users get), in Node with no browser
 * globals: importing touches nothing, and `loadRonza` returns a promise that never settles and says nothing, so a
 * server render neither crashes nor fills its logs.
 */
const builtEsm = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const builtCommonJs = fileURLToPath(new URL('../dist/index.cjs', import.meta.url));

afterEach(() => {
    vi.restoreAllMocks();
});

function watchConsole() {
    return (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
}

async function settlesWithin(promise: Promise<unknown>, milliseconds: number): Promise<boolean> {
    let settled = false;
    promise.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
    return settled;
}

describe('on a server (no window)', () => {
    it('runs where no browser global exists', () => {
        expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
        expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');
        expect(existsSync(builtEsm), 'run the build first (pnpm build)').toBe(true);
    });

    it('the ESM build imports, and loadRonza never settles and logs nothing', async () => {
        const consoleSpies = watchConsole();
        const web = await import(builtEsm) as typeof import('./index.ts');
        const loading = web.loadRonza({ agentKey: 'pk_abc123' });
        expect(loading).toBeInstanceOf(Promise);
        expect(await settlesWithin(loading, 50)).toBe(false);
        expect(web.getRonza()).toBeNull();
        for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    });

    it('the CommonJS build requires, and loadRonza never settles and logs nothing', async () => {
        const consoleSpies = watchConsole();
        const web = createRequire(import.meta.url)(builtCommonJs) as typeof import('./index.ts');
        const loading = web.loadRonza({ agentKey: 'pk_abc123' });
        expect(await settlesWithin(loading, 50)).toBe(false);
        for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    });

    it('a bad key on a server still never settles: the browser is where it is said', async () => {
        const web = await import(builtEsm) as typeof import('./index.ts');
        expect(await settlesWithin(web.loadRonza({ agentKey: 'nope' }), 50)).toBe(false);
    });
});
