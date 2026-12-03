import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { arriveFakeLoader } from './fake-loader.test-support.ts';
import type { RonzaEventDetails } from './index.ts';

type WebModule = typeof import('./index.ts');

interface RonzaWindowForTests {
    Ronza?: ((...args: unknown[]) => unknown) & { q?: ArrayLike<unknown>[] };
}

const pageWindow = window as unknown as RonzaWindowForTests;

/** The module keeps one load per page, so every test starts from a fresh copy of it and a fresh page. */
async function freshModule(): Promise<WebModule> {
    vi.resetModules();
    return import('./index.ts');
}

function scriptSources(): string[] {
    return Array.from(document.querySelectorAll('script')).map((script) => script.src);
}

function queuedCalls(): unknown[][] {
    return (pageWindow.Ronza?.q ?? []).map((call) => Array.prototype.slice.call(call));
}

/** Lets pending promise callbacks run, so a test can tell a resolved promise from a pending one. */
async function settle(): Promise<void> {
    for (let round = 0; round < 5; round += 1) await Promise.resolve();
}

beforeEach(() => {
    delete pageWindow.Ronza;
    document.head.innerHTML = '';
    document.body.innerHTML = '';
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('loadRonza: the script tag', () => {
    it('adds one async script with the install address of the key', async () => {
        const { loadRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123' });
        expect(scriptSources()).toEqual(['https://cdn.ronza.ai/w/pk_abc123.js']);
        expect((document.querySelector('script') as HTMLScriptElement).async).toBe(true);
    });

    it('asks for Center stage with the channel address', async () => {
        const { loadRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123', channel: 'center' });
        expect(scriptSources()).toEqual(['https://cdn.ronza.ai/w/pk_abc123/center.js']);
    });

    it('takes the script from another origin when asked (tests, self-hosting)', async () => {
        const { loadRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123', scriptOrigin: 'http://localhost:4173/' });
        expect(scriptSources()).toEqual(['http://localhost:4173/w/pk_abc123.js']);
    });

    it('adds the script once, and a second call with the same key returns the same client', async () => {
        const { loadRonza } = await freshModule();
        const first = loadRonza({ agentKey: 'pk_abc123' });
        const second = loadRonza({ agentKey: 'pk_abc123' });
        expect(scriptSources()).toHaveLength(1);
        const loader = arriveFakeLoader();
        loader.emit('ready', { agentKey: 'pk_abc123' });
        const [firstClient, secondClient] = await Promise.all([first, second]);
        expect(firstClient).toBe(secondClient);
        expect(loader.calls.filter((call) => call[0] === 'boot')).toHaveLength(1);
    });

    it('adds no script when the loader is already on the page (the line was pasted too)', async () => {
        const { loadRonza } = await freshModule();
        const loader = arriveFakeLoader();
        void loadRonza({ agentKey: 'pk_abc123' });
        expect(scriptSources()).toEqual([]);
        expect(loader.calls[0]).toEqual(['boot', { appKey: 'pk_abc123' }]);
    });

    it('refuses a second key: the loader runs one agent per page', async () => {
        const { loadRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123' });
        await expect(loadRonza({ agentKey: 'pk_other' })).rejects.toThrow(/already runs the agent pk_abc123.*pk_other/);
        expect(scriptSources()).toHaveLength(1);
    });

    it('refuses the same key in another shape', async () => {
        const { loadRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123' });
        await expect(loadRonza({ agentKey: 'pk_abc123', channel: 'center' })).rejects.toThrow(/one shape per page/);
    });

    it.each(['', 'abc123', 'pk_', 'sk_abc123', 'pk_abc/123', 'pk_abc.js', 'pk_abc 123', 'pk_abc%2F'])('refuses the key %j, which is not a public key', async (badKey) => {
        const { loadRonza } = await freshModule();
        await expect(loadRonza({ agentKey: badKey })).rejects.toThrow(/is not a public key/);
        expect(scriptSources()).toEqual([]);
    });

    it('refuses an unknown channel', async () => {
        const { loadRonza } = await freshModule();
        await expect(loadRonza({ agentKey: 'pk_abc123', channel: 'drawer' as 'center' })).rejects.toThrow(/channel/);
    });
});

describe('loadRonza: a script that cannot load (an ad blocker, a proxy, offline)', () => {
    function failScript(): void {
        const script = document.querySelector('script') as HTMLScriptElement;
        script.dispatchEvent(new Event('error'));
    }

    it('rejects with an error naming the address, and removes the script', async () => {
        const { loadRonza, getRonza } = await freshModule();
        const loading = loadRonza({ agentKey: 'pk_abc123' });
        failScript();
        await expect(loading).rejects.toThrow('[ronza] could not load https://cdn.ronza.ai/w/pk_abc123.js');
        expect(scriptSources()).toEqual([]);
        expect(getRonza()).toBeNull();
    });

    it('a call made while it fails gets the same rejection', async () => {
        const { loadRonza } = await freshModule();
        const first = loadRonza({ agentKey: 'pk_abc123' });
        const second = loadRonza({ agentKey: 'pk_abc123' });
        failScript();
        await expect(first).rejects.toThrow(/could not load/);
        await expect(second).rejects.toThrow(/could not load/);
    });

    it('a later call tries again with a new script, and can succeed', async () => {
        const { loadRonza } = await freshModule();
        const failed = loadRonza({ agentKey: 'pk_abc123' });
        failScript();
        await expect(failed).rejects.toThrow(/could not load/);

        const retry = loadRonza({ agentKey: 'pk_abc123' });
        expect(scriptSources()).toEqual(['https://cdn.ronza.ai/w/pk_abc123.js']);
        const loader = arriveFakeLoader();
        loader.emit('ready', { agentKey: 'pk_abc123' });
        const client = await retry;
        expect(client.agentKey).toBe('pk_abc123');
        // The failed attempt's boot is not replayed beside the retry's.
        expect(loader.calls.filter((call) => call[0] === 'boot')).toHaveLength(1);
    });

    it('after a failure, another key may be loaded (the failed one never ran)', async () => {
        const { loadRonza } = await freshModule();
        const failed = loadRonza({ agentKey: 'pk_abc123' });
        failScript();
        await expect(failed).rejects.toThrow(/could not load/);
        void loadRonza({ agentKey: 'pk_other' });
        const loader = arriveFakeLoader();
        expect(loader.calls.filter((call) => call[0] === 'boot')).toEqual([['boot', { appKey: 'pk_other' }]]);
    });
});

describe('loadRonza: the queue', () => {
    it('installs the one-line queue stub and queues the boot with the options', async () => {
        const { loadRonza } = await freshModule();
        void loadRonza({
            agentKey: 'pk_abc123',
            identityToken: 'token-1',
            hideLauncher: true,
            theme: { mode: 'dark' },
            display: { mode: 'drawer' },
        });
        expect(typeof pageWindow.Ronza).toBe('function');
        expect(queuedCalls()[0]).toEqual(['boot', {
            appKey: 'pk_abc123',
            identityToken: 'token-1',
            hideLauncher: true,
            theme: { mode: 'dark' },
            display: { mode: 'drawer' },
        }]);
    });

    it('boots Center stage as Center stage, since a boot that names its key ignores the address', async () => {
        const { loadRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123', channel: 'center' });
        expect(queuedCalls()[0]).toEqual(['boot', { appKey: 'pk_abc123', display: { mode: 'center' } }]);
    });

    it('keeps a queue the page already had, and its calls stay first', async () => {
        const pageQueue: ArrayLike<unknown>[] = [];
        const pageStub = Object.assign(function ronzaQueue(...args: unknown[]) { pageQueue.push(args); }, { q: pageQueue });
        pageWindow.Ronza = pageStub;
        pageStub('update', { theme: { mode: 'light' } });
        const { loadRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123' });
        expect(pageWindow.Ronza).toBe(pageStub);
        expect(queuedCalls().map((call) => call[0])).toEqual(['update', 'boot', 'on']);
    });

    it('queues calls made before the script arrives, and the loader replays them in order', async () => {
        const { loadRonza, getRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123' });
        const client = getRonza();
        expect(client).not.toBeNull();
        client?.open();
        client?.context({ plan: 'Pro' });
        const loader = arriveFakeLoader();
        expect(loader.calls.map((call) => call[0])).toEqual(['boot', 'on', 'open', 'context']);
    });

    it('resolves when the loader reports ready, not before', async () => {
        const { loadRonza } = await freshModule();
        let resolved = false;
        const loading = loadRonza({ agentKey: 'pk_abc123' }).then((client) => { resolved = true; return client; });
        const loader = arriveFakeLoader();
        await settle();
        expect(resolved).toBe(false);
        loader.emit('ready', { agentKey: 'pk_abc123' });
        const client = await loading;
        expect(client.agentKey).toBe('pk_abc123');
        expect(loader.listenerCount('ready')).toBe(0);
    });

    it('ignores a ready that names another agent', async () => {
        const { loadRonza } = await freshModule();
        let resolved = false;
        void loadRonza({ agentKey: 'pk_abc123' }).then(() => { resolved = true; });
        const loader = arriveFakeLoader();
        loader.emit('ready', { agentKey: 'pk_somebody_else' });
        await settle();
        expect(resolved).toBe(false);
    });

    it('queues debug made before the script arrives, so a chat that never starts can still be asked why', async () => {
        const { loadRonza, getRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123' });
        getRonza()?.debug();
        expect(queuedCalls().slice(-1)).toEqual([['debug']]);
        const loader = arriveFakeLoader();
        expect(loader.calls.map((call) => call[0])).toEqual(['boot', 'on', 'debug']);
    });

    it('getRonza is null before loadRonza is called', async () => {
        const { getRonza } = await freshModule();
        expect(getRonza()).toBeNull();
    });
});

describe('the client', () => {
    async function readyClient() {
        const { loadRonza } = await freshModule();
        const loading = loadRonza({ agentKey: 'pk_abc123' });
        const loader = arriveFakeLoader();
        loader.emit('ready', { agentKey: 'pk_abc123' });
        const client = await loading;
        loader.calls.length = 0;
        return { client, loader };
    }

    it.each([
        ['open', [], ['open']],
        ['close', [], ['close']],
        ['toggle', [], ['toggle']],
        ['expand', [], ['expand']],
        ['collapse', [], ['collapse']],
        ['reset', [], ['reset']],
        ['hide', [], ['hide']],
        ['show', [], ['show']],
        ['debug', [], ['debug']],
        ['update', [{ theme: { mode: 'dark' } }], ['update', { theme: { mode: 'dark' } }]],
        ['identify', [{ token: 'fresh' }], ['identify', { token: 'fresh' }]],
        ['identify', [{ token: null }], ['identify', { token: null }]],
        ['context', [{ plan: 'Pro', cartTotal: 42, trial: false }], ['context', { plan: 'Pro', cartTotal: 42, trial: false }]],
        ['context', [null], ['context', null]],
    ] as const)('%s calls window.Ronza with its arguments', async (method, args, expected) => {
        const { client, loader } = await readyClient();
        (client[method] as (...values: unknown[]) => void)(...args);
        expect(loader.calls).toEqual([expected]);
    });

    it('on adds a listener and returns a function that removes it with off', async () => {
        const { client, loader } = await readyClient();
        const listener = vi.fn();
        const unsubscribe = client.on('message', listener);
        expect(loader.calls).toEqual([['on', 'message', listener]]);
        loader.emit('message', { from: 'agent', text: 'Hello' });
        expect(listener).toHaveBeenCalledWith({ from: 'agent', text: 'Hello' });
        unsubscribe();
        expect(loader.calls[1]).toEqual(['off', 'message', listener]);
        loader.emit('message', { from: 'agent', text: 'Again' });
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it('on through the queue also returns an unsubscribe', async () => {
        const { loadRonza, getRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123' });
        const listener = vi.fn();
        const unsubscribe = getRonza()?.on('error', listener);
        expect(typeof unsubscribe).toBe('function');
        unsubscribe?.();
        expect(queuedCalls().slice(-2)).toEqual([['on', 'error', listener], ['off', 'error', listener]]);
    });

    it('an error listener hears the install code as reason, beside code and message', async () => {
        const { loadRonza, getRonza } = await freshModule();
        void loadRonza({ agentKey: 'pk_abc123' });
        const listener = vi.fn();
        getRonza()?.on('error', listener);
        const loader = arriveFakeLoader();
        loader.emit('error', { code: 'boot_failed', message: 'agent not found', reason: 'agent_not_found' });
        expect(listener).toHaveBeenCalledWith({ code: 'boot_failed', message: 'agent not found', reason: 'agent_not_found' });
    });

    it('types the error detail with an optional reason (a loader released before the install codes sends none)', () => {
        expectTypeOf<RonzaEventDetails['error']>().toEqualTypeOf<{ code: string; message: string; reason?: string }>();
    });

    it('off removes a listener', async () => {
        const { client, loader } = await readyClient();
        const listener = vi.fn();
        client.on('open', listener);
        client.off('open', listener);
        loader.emit('open', {});
        expect(listener).not.toHaveBeenCalled();
    });

    it('shutdown ends the session and lets the page load an agent again, with no second script', async () => {
        const { client, loader } = await readyClient();
        client.shutdown();
        expect(loader.calls).toEqual([['shutdown']]);
        const { loadRonza } = await import('./index.ts');
        void loadRonza({ agentKey: 'pk_other' });
        expect(scriptSources()).toHaveLength(1);
        expect(loader.calls[1]).toEqual(['boot', { appKey: 'pk_other' }]);
    });
});
