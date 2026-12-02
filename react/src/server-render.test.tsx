// @vitest-environment node
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RonzaWidget, useRonza } from './index.ts';

/** Spec 8: a server render (Next.js) must neither crash nor reach for a browser object. */
afterEach(() => {
    vi.restoreAllMocks();
});

describe('on a server (no window)', () => {
    it('renders to nothing, useRonza is null, and nothing is logged', () => {
        const consoleError = vi.spyOn(console, 'error');
        expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
        function Probe() {
            return <p>{useRonza() === null ? 'no chat' : 'chat'}</p>;
        }
        const html = renderToString(<><RonzaWidget agentKey="pk_abc123" context={{ plan: 'Pro' }} getToken={async () => 'token'} /><Probe /></>);
        expect(html).toBe('<p>no chat</p>');
        expect(consoleError).not.toHaveBeenCalled();
    });
});
