import { StrictMode } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { arriveFakeLoader, type FakeLoader } from './fake-loader.test-support.ts';
import type { RonzaEventDetails } from './index.ts';

type ReactModule = typeof import('./index.ts');

interface RonzaWindowForTests {
    Ronza?: ((...args: unknown[]) => unknown) & { q?: ArrayLike<unknown>[] };
}

const pageWindow = window as unknown as RonzaWindowForTests;

/** Both packages keep one agent per page in module state, so each test starts from fresh copies and a fresh page. */
async function freshModule(): Promise<ReactModule> {
    vi.resetModules();
    return import('./index.ts');
}

function scriptCount(): number {
    return document.querySelectorAll('script').length;
}

function commandsOf(loader: FakeLoader, command: string): unknown[][] {
    return loader.calls.filter((call) => call[0] === command);
}

beforeEach(() => {
    delete pageWindow.Ronza;
    document.head.innerHTML = '';
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe('<RonzaWidget />', () => {
    it('renders nothing', async () => {
        const { RonzaWidget } = await freshModule();
        const { container } = render(<RonzaWidget agentKey="pk_abc123" />);
        expect(container.innerHTML).toBe('');
    });

    it('under Strict Mode adds one script and boots once', async () => {
        const { RonzaWidget } = await freshModule();
        render(<StrictMode><RonzaWidget agentKey="pk_abc123" /></StrictMode>);
        expect(scriptCount()).toBe(1);
        const loader = arriveFakeLoader();
        expect(commandsOf(loader, 'boot')).toEqual([['boot', { appKey: 'pk_abc123' }]]);
        expect(commandsOf(loader, 'shutdown')).toEqual([]);
    });

    it('under Strict Mode calls getToken once and boots once, signed in', async () => {
        const { RonzaWidget } = await freshModule();
        const getToken = vi.fn().mockResolvedValue('token-1');
        render(<StrictMode><RonzaWidget agentKey="pk_abc123" getToken={getToken} /></StrictMode>);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        expect(getToken).toHaveBeenCalledTimes(1);
        expect(commandsOf(loader, 'boot')).toEqual([['boot', { appKey: 'pk_abc123', identityToken: 'token-1' }]]);
    });

    it('passes channel, hideLauncher, theme and display to the boot', async () => {
        const { RonzaWidget } = await freshModule();
        render(<RonzaWidget agentKey="pk_abc123" channel="center" hideLauncher theme={{ mode: 'dark' }} display={{ mode: 'center', side: 'left' }} />);
        expect((document.querySelector('script') as HTMLScriptElement).src).toBe('https://cdn.ronza.ai/w/pk_abc123/center.js');
        const loader = arriveFakeLoader();
        expect(commandsOf(loader, 'boot')).toEqual([['boot', {
            appKey: 'pk_abc123',
            hideLauncher: true,
            theme: { mode: 'dark' },
            display: { mode: 'center', side: 'left' },
        }]]);
    });

    it('boots anonymous when getToken resolves null at start, and does not reset', async () => {
        const { RonzaWidget } = await freshModule();
        render(<RonzaWidget agentKey="pk_abc123" getToken={async () => null} />);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        expect(commandsOf(loader, 'boot')).toEqual([['boot', { appKey: 'pk_abc123' }]]);
        expect(commandsOf(loader, 'reset')).toEqual([]);
    });

    // The chat posts two error codes to the page: `identity_refused`, the signed-in
    // session can no longer be renewed, which a fresh token fixes; and `boot_failed`, which it does not.
    it('on identity_refused hands a fresh token over with identify', async () => {
        const { RonzaWidget } = await freshModule();
        const getToken = vi.fn().mockResolvedValueOnce('token-1').mockResolvedValueOnce('token-2');
        render(<RonzaWidget agentKey="pk_abc123" getToken={getToken} />);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        act(() => loader.emit('error', { code: 'identity_refused', message: 'the sign-in can no longer be renewed' }));
        await waitFor(() => expect(commandsOf(loader, 'identify')).toEqual([['identify', { token: 'token-2' }]]));
        expect(getToken).toHaveBeenCalledTimes(2);
    });

    it.each(['boot_failed', 'expired', 'invalid_token', 'some_future_code'])('does not ask for a token on %s, which the page is not told to fix with one', async (code) => {
        const { RonzaWidget } = await freshModule();
        const getToken = vi.fn().mockResolvedValue('token-1');
        render(<RonzaWidget agentKey="pk_abc123" getToken={getToken} />);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        act(() => loader.emit('error', { code, message: 'refused' }));
        await act(async () => { await Promise.resolve(); });
        expect(getToken).toHaveBeenCalledTimes(1);
        expect(commandsOf(loader, 'identify')).toEqual([]);
    });

    // The install codes arrive as `reason` on a `boot_failed`: a token refused at start (`identity_token_refused`)
    // is a setup error, so it is not retried with a new token either.
    it.each(['agent_not_found', 'website_not_allowed', 'identity_token_refused', 'frame_blocked'])('does not ask for a token on boot_failed with the reason %s', async (reason) => {
        const { RonzaWidget } = await freshModule();
        const getToken = vi.fn().mockResolvedValue('token-1');
        render(<RonzaWidget agentKey="pk_abc123" getToken={getToken} />);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        act(() => loader.emit('error', { code: 'boot_failed', message: 'refused', reason }));
        await act(async () => { await Promise.resolve(); });
        expect(getToken).toHaveBeenCalledTimes(1);
        expect(commandsOf(loader, 'identify')).toEqual([]);
    });

    // An empty answer (a token route that replies 204 with no body) means nobody is signed in, exactly like null.
    it.each([['an empty', ''], ['a blank', '   ']])('boots anonymous when getToken resolves %s string at start', async (_label, emptyToken) => {
        const { RonzaWidget } = await freshModule();
        render(<RonzaWidget agentKey="pk_abc123" getToken={async () => emptyToken} />);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        expect(commandsOf(loader, 'boot')).toEqual([['boot', { appKey: 'pk_abc123' }]]);
        expect(commandsOf(loader, 'reset')).toEqual([]);
    });

    it.each([['an empty', ''], ['a blank', '   ']])('calls reset when getToken resolves %s string after a token, and never identifies with it', async (_label, emptyToken) => {
        const { RonzaWidget } = await freshModule();
        const getToken = vi.fn().mockResolvedValueOnce('token-1').mockResolvedValueOnce(emptyToken);
        render(<RonzaWidget agentKey="pk_abc123" getToken={getToken} />);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        act(() => loader.emit('error', { code: 'identity_refused', message: 'refused' }));
        await waitFor(() => expect(commandsOf(loader, 'reset')).toEqual([['reset']]));
        expect(commandsOf(loader, 'identify')).toEqual([]);
    });

    it('hands a real token over with identify after an empty one', async () => {
        const { RonzaWidget } = await freshModule();
        const getToken = vi.fn().mockResolvedValueOnce('').mockResolvedValueOnce('token-2');
        render(<RonzaWidget agentKey="pk_abc123" getToken={getToken} />);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        expect(commandsOf(loader, 'boot')).toEqual([['boot', { appKey: 'pk_abc123' }]]);
        act(() => loader.emit('error', { code: 'identity_refused', message: 'refused' }));
        await waitFor(() => expect(commandsOf(loader, 'identify')).toEqual([['identify', { token: 'token-2' }]]));
        expect(commandsOf(loader, 'reset')).toEqual([]);
    });

    it('calls reset when getToken resolves null after a token: the app signed its user out', async () => {
        const { RonzaWidget } = await freshModule();
        const getToken = vi.fn().mockResolvedValueOnce('token-1').mockResolvedValueOnce(null);
        render(<RonzaWidget agentKey="pk_abc123" getToken={getToken} />);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        act(() => loader.emit('error', { code: 'identity_refused', message: 'refused' }));
        await waitFor(() => expect(commandsOf(loader, 'reset')).toEqual([['reset']]));
        expect(commandsOf(loader, 'identify')).toEqual([]);
    });

    it('does not loop: one refresh at a time, none again within ten seconds, never the same token twice', async () => {
        const { RonzaWidget } = await freshModule();
        let now = 1_000_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const getToken = vi.fn().mockResolvedValueOnce('token-1').mockResolvedValueOnce('token-2').mockResolvedValue('token-2');
        render(<RonzaWidget agentKey="pk_abc123" getToken={getToken} />);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        act(() => {
            loader.emit('error', { code: 'identity_refused', message: 'refused' });
            loader.emit('error', { code: 'identity_refused', message: 'refused' });
        });
        await waitFor(() => expect(commandsOf(loader, 'identify')).toHaveLength(1));
        expect(getToken).toHaveBeenCalledTimes(2);

        act(() => loader.emit('error', { code: 'identity_refused', message: 'refused' }));
        await act(async () => { await Promise.resolve(); });
        expect(getToken).toHaveBeenCalledTimes(2);

        now += 10_001;
        act(() => loader.emit('error', { code: 'identity_refused', message: 'refused' }));
        await waitFor(() => expect(getToken).toHaveBeenCalledTimes(3));
        await act(async () => { await Promise.resolve(); });
        expect(commandsOf(loader, 'identify')).toHaveLength(1);
    });

    it('a refreshed token that is refused again does not start an unbounded run of getToken calls', async () => {
        const { RonzaWidget } = await freshModule();
        let issued = 0;
        // The worst case: the app's server mints a new token every time, and the platform refuses every one.
        const getToken = vi.fn(async () => `token-${++issued}`);
        render(<RonzaWidget agentKey="pk_abc123" getToken={getToken} />);
        await waitFor(() => expect(scriptCount()).toBe(1));
        const loader = arriveFakeLoader();
        for (let refusal = 0; refusal < 25; refusal += 1) {
            act(() => loader.emit('error', { code: 'identity_refused', message: 'refused' }));
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        }
        expect(getToken).toHaveBeenCalledTimes(2);
        expect(commandsOf(loader, 'identify')).toEqual([['identify', { token: 'token-2' }]]);
    });

    it('sends context on mount, again when it changes by value, never for an equal copy, and null when removed', async () => {
        const { RonzaWidget } = await freshModule();
        const { rerender } = render(<RonzaWidget agentKey="pk_abc123" context={{ plan: 'Pro', cartTotal: 42 }} />);
        const loader = arriveFakeLoader();
        expect(commandsOf(loader, 'context')).toEqual([['context', { plan: 'Pro', cartTotal: 42 }]]);
        expect(loader.calls.findIndex((call) => call[0] === 'boot')).toBeLessThan(loader.calls.findIndex((call) => call[0] === 'context'));

        rerender(<RonzaWidget agentKey="pk_abc123" context={{ plan: 'Pro', cartTotal: 42 }} />);
        expect(commandsOf(loader, 'context')).toHaveLength(1);

        rerender(<RonzaWidget agentKey="pk_abc123" context={{ plan: 'Team', cartTotal: 42 }} />);
        expect(commandsOf(loader, 'context')).toEqual([
            ['context', { plan: 'Pro', cartTotal: 42 }],
            ['context', { plan: 'Team', cartTotal: 42 }],
        ]);

        rerender(<RonzaWidget agentKey="pk_abc123" />);
        expect(commandsOf(loader, 'context').at(-1)).toEqual(['context', null]);
        rerender(<RonzaWidget agentKey="pk_abc123" />);
        expect(commandsOf(loader, 'context')).toHaveLength(3);
    });

    it('sees a context object changed in place', async () => {
        const { RonzaWidget } = await freshModule();
        const fields: Record<string, string | number> = { plan: 'Pro' };
        const { rerender } = render(<RonzaWidget agentKey="pk_abc123" context={fields} />);
        const loader = arriveFakeLoader();
        fields.plan = 'Team';
        rerender(<RonzaWidget agentKey="pk_abc123" context={fields} />);
        expect(commandsOf(loader, 'context')).toEqual([['context', { plan: 'Pro' }], ['context', { plan: 'Team' }]]);
    });

    it('with no context, sends one context(null) at its first client and nothing else', async () => {
        const { RonzaWidget } = await freshModule();
        const { rerender } = render(<RonzaWidget agentKey="pk_abc123" />);
        rerender(<RonzaWidget agentKey="pk_abc123" />);
        const loader = arriveFakeLoader();
        expect(commandsOf(loader, 'context')).toEqual([['context', null]]);
    });

    it('a new instance with no context clears the fields an earlier one set (route A to route B)', async () => {
        const { RonzaWidget } = await freshModule();
        const routeA = render(<RonzaWidget agentKey="pk_abc123" context={{ product: 'Mugs' }} />);
        const loader = arriveFakeLoader();
        routeA.unmount();
        render(<RonzaWidget agentKey="pk_abc123" />);
        expect(commandsOf(loader, 'context')).toEqual([['context', { product: 'Mugs' }], ['context', null]]);
    });

    it.each([['with', { plan: 'Pro' }], ['without', undefined]])('under Strict Mode %s context, sends it once', async (_label, context) => {
        const { RonzaWidget } = await freshModule();
        render(<StrictMode><RonzaWidget agentKey="pk_abc123" context={context} /></StrictMode>);
        const loader = arriveFakeLoader();
        expect(commandsOf(loader, 'context')).toEqual([['context', context ?? null]]);
    });

    it('hides on unmount and never shuts down (a route change keeps the chat)', async () => {
        const { RonzaWidget } = await freshModule();
        const { unmount } = render(<RonzaWidget agentKey="pk_abc123" />);
        const loader = arriveFakeLoader();
        const before = loader.calls.length;
        unmount();
        expect(loader.calls.slice(before).filter((call) => call[0] !== 'off')).toEqual([['hide']]);
        expect(commandsOf(loader, 'shutdown')).toEqual([]);
    });

    it('mounted again later, shows the launcher again with no second script and no second boot', async () => {
        const { RonzaWidget } = await freshModule();
        const first = render(<RonzaWidget agentKey="pk_abc123" />);
        const loader = arriveFakeLoader();
        first.unmount();
        render(<RonzaWidget agentKey="pk_abc123" />);
        expect(scriptCount()).toBe(1);
        expect(commandsOf(loader, 'boot')).toHaveLength(1);
        const hideAt = loader.calls.findIndex((call) => call[0] === 'hide');
        expect(loader.calls.findIndex((call) => call[0] === 'show')).toBeGreaterThan(hideAt);
    });

    it('with hideLauncher, a later mount leaves the launcher hidden', async () => {
        const { RonzaWidget } = await freshModule();
        const first = render(<RonzaWidget agentKey="pk_abc123" hideLauncher />);
        const loader = arriveFakeLoader();
        first.unmount();
        render(<RonzaWidget agentKey="pk_abc123" hideLauncher />);
        expect(commandsOf(loader, 'show')).toEqual([]);
    });
});

describe('a script that cannot load', () => {
    it('is reported once with one console line, and leaves no unhandled rejection', async () => {
        const { RonzaWidget } = await freshModule();
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        try {
            render(<StrictMode><RonzaWidget agentKey="pk_abc123" /></StrictMode>);
            const script = document.querySelector('script') as HTMLScriptElement;
            act(() => { script.dispatchEvent(new Event('error')); });
            await waitFor(() => expect(consoleError).toHaveBeenCalledTimes(1));
            expect(String(consoleError.mock.calls[0].join(' '))).toContain('could not load https://cdn.ronza.ai/w/pk_abc123.js');
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(unhandled).not.toHaveBeenCalled();
            expect(consoleError).toHaveBeenCalledTimes(1);
            expect(document.querySelectorAll('script')).toHaveLength(0);
        } finally {
            process.off('unhandledRejection', unhandled);
        }
    });
});

describe('useRonza', () => {
    it('is null until the chat is ready, then the client', async () => {
        const { RonzaWidget, useRonza } = await freshModule();
        function Probe() {
            const ronza = useRonza();
            return <p>{ronza ? `ready ${ronza.agentKey}` : 'not ready'}</p>;
        }
        render(<><RonzaWidget agentKey="pk_abc123" /><Probe /></>);
        expect(screen.getByText('not ready')).toBeTruthy();
        const loader = arriveFakeLoader();
        act(() => loader.emit('ready', { agentKey: 'pk_abc123' }));
        await waitFor(() => expect(screen.getByText('ready pk_abc123')).toBeTruthy());
    });

    it('works in a component rendered apart from the widget', async () => {
        const { RonzaWidget, useRonza } = await freshModule();
        let seen: unknown = 'unset';
        function Elsewhere() {
            seen = useRonza();
            return null;
        }
        render(<Elsewhere />);
        render(<RonzaWidget agentKey="pk_abc123" />);
        expect(seen).toBeNull();
        const loader = arriveFakeLoader();
        act(() => loader.emit('ready', { agentKey: 'pk_abc123' }));
        await waitFor(() => expect((seen as { agentKey?: string } | null)?.agentKey).toBe('pk_abc123'));
    });
});

describe('when the chat does not appear', () => {
    it('useRonza()?.debug() sends the loader the debug command', async () => {
        const { RonzaWidget, useRonza } = await freshModule();
        let client: ReturnType<ReactModule['useRonza']> = null;
        function Probe() {
            client = useRonza();
            return null;
        }
        render(<><RonzaWidget agentKey="pk_abc123" /><Probe /></>);
        const loader = arriveFakeLoader();
        act(() => loader.emit('ready', { agentKey: 'pk_abc123' }));
        await waitFor(() => expect(client).not.toBeNull());
        (client as ReturnType<ReactModule['useRonza']>)?.debug();
        expect(commandsOf(loader, 'debug')).toEqual([['debug']]);
    });

    it('getRonza()?.debug() works before the chat is ready, when useRonza() is still null', async () => {
        const { RonzaWidget, getRonza } = await freshModule();
        render(<RonzaWidget agentKey="pk_abc123" />);
        await waitFor(() => expect(getRonza()).not.toBeNull());
        getRonza()?.debug();
        const loader = arriveFakeLoader();
        expect(commandsOf(loader, 'debug')).toEqual([['debug']]);
    });

    it('getRonza()?.on hears a chat that could not start, with its reason', async () => {
        const { RonzaWidget, getRonza } = await freshModule();
        render(<RonzaWidget agentKey="pk_abc123" />);
        await waitFor(() => expect(getRonza()).not.toBeNull());
        const listener = vi.fn();
        getRonza()?.on('error', listener);
        const loader = arriveFakeLoader();
        act(() => loader.emit('error', { code: 'boot_failed', message: 'agent not found', reason: 'agent_not_found' }));
        expect(listener).toHaveBeenCalledWith({ code: 'boot_failed', message: 'agent not found', reason: 'agent_not_found' });
    });

    it('types the error detail with an optional reason', () => {
        expectTypeOf<RonzaEventDetails['error']>().toEqualTypeOf<{ code: string; message: string; reason?: string }>();
    });
});
