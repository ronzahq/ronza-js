import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentAnswer } from './install-values.ts';
import { TEST_CENTER_LINE, TEST_KEY, TEST_LINE } from './test-support.ts';

/**
 * A small stand-in for Ronza's API and website, in this process, for the tests: the device sign-in, the three
 * install calls and the prompt page. It records every request it gets, so a test can check what was sent.
 */

export const STAND_IN_TOKEN = 'rza_c3RhbmQtaW4tdG9rZW4tZm9yLXRlc3Rz';
export const STAND_IN_DEVICE_CODE = 'ZGV2aWNlLWNvZGUtZm9yLXRlc3RzLW9ubHk';
export const STAND_IN_USER_CODE = 'WDJB-MJHT';
export const STAND_IN_VERIFICATION_ADDRESS = 'https://app.ronza.ai/device';

export const STAND_IN_PROMPT = 'Add the Ronza chat agent to this website.\n\nThis is the install line of the agent:\n\n<script async src="https://cdn.ronza.ai/w/pk_YOUR_PUBLIC_KEY.js"></script>\n\nRules:\n- Add the agent once.';

export type TokenAnswer = 'pending' | 'slow_down' | 'approve' | 'denied' | 'expired' | 'server_error' | 'invalid_grant';

/** An answer the stand-in gives in place of its usual one, once. */
export interface OneAnswer {
    readonly status: number;
    /** The value of a Retry-After header, when the answer carries one. */
    readonly retryAfter?: string;
    readonly body?: unknown;
}

export interface Sighting {
    readonly kind: 'seen' | 'refused';
    readonly origin: string;
    readonly channel: string;
    readonly at: string;
    readonly code?: string;
}

export interface RecordedRequest {
    readonly method: string;
    readonly path: string;
    readonly headers: Record<string, string>;
    readonly body: string;
}

export interface StandInScript {
    /** What the token endpoint answers, one entry a poll; after the last, it approves. */
    tokenAnswers: TokenAnswer[];
    /** What `GET /v1/install/agent` answers. */
    agent: AgentAnswer | 'unauthorized';
    /** What `GET /v1/install/sightings` answers, one entry a poll; the last one repeats. */
    sightings: Sighting[][];
    /** The Markdown of the coding-assistant page, or null for a page that is not there. */
    promptPage: string | null;
    /** The addresses where the agent was already loading before the watch began. Undefined: the answer has no such field. */
    alreadySeenOn?: string[];
    /** Answers given first, in order, for a call named as `METHOD /path`; after the last, the usual answer. `forever` repeats one. */
    instead: Record<string, OneAnswer[]>;
    insteadForever: Record<string, OneAnswer>;
    /** Where the sign-in says the approval page is. */
    verificationAddress: string;
    /** How long the stand-in takes to answer a revoke. */
    revokeDelayMilliseconds: number;
    /** The poll interval the sign-in names. 5 as in production; a test that waits in real time sets 1. */
    intervalSeconds: number;
    /** Called for every request, after it is recorded. */
    onRequest?: (request: RecordedRequest) => void;
}

export interface StandIn {
    readonly url: string;
    readonly requests: RecordedRequest[];
    readonly script: StandInScript;
    /** The tokens handed to `/v1/oauth/revoke`. */
    readonly revoked: string[];
    requestsTo(path: string): RecordedRequest[];
    close(): Promise<void>;
}

export function agentAnswer(channels: { bubble?: boolean; center?: boolean } = { bubble: true, center: false }): AgentAnswer {
    return {
        workspace: { name: 'Acme Coffee' },
        agent: { id: '5f0c7d2e-0000-4000-8000-000000000001', name: 'Mug helper', publicKey: TEST_KEY },
        channels: {
            bubble: { on: channels.bubble ?? false, line: TEST_LINE },
            center: { on: channels.center ?? false, line: TEST_CENTER_LINE },
        },
    };
}

export const SEEN_ON_LOCALHOST: Sighting = { kind: 'seen', origin: 'http://localhost:5173', channel: 'bubble', at: '2026-01-01T10:00:00.000Z' };

function readBody(request: IncomingMessage): Promise<string> {
    return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
}

export async function startStandIn(overrides: Partial<StandInScript> = {}): Promise<StandIn> {
    const script: StandInScript = {
        tokenAnswers: [],
        agent: agentAnswer(),
        sightings: [[SEEN_ON_LOCALHOST]],
        intervalSeconds: 5,
        instead: {},
        insteadForever: {},
        verificationAddress: STAND_IN_VERIFICATION_ADDRESS,
        revokeDelayMilliseconds: 0,
        promptPage: `# Add your agent with an AI coding assistant\n\nCopy this prompt:\n\n\`\`\`text\n${STAND_IN_PROMPT}\n\`\`\`\n\nThen check the page.\n\n\`\`\`text\nnot this block\n\`\`\`\n`,
        ...overrides,
    };
    const requests: RecordedRequest[] = [];
    const revoked: string[] = [];
    let sightingPolls = 0;
    // The stand-in hands out one token value; it is good from an approval until it is revoked.
    let tokenIsGood = false;

    const server: Server = createServer((request, response) => {
        void readBody(request).then((body) => {
            const path = request.url ?? '';
            const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, String(value)]));
            const recorded: RecordedRequest = { method: request.method ?? '', path, headers, body };
            requests.push(recorded);
            script.onRequest?.(recorded);
            const form = new URLSearchParams(body);
            const isForm = (headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded');
            const route = `${request.method} ${path}`;

            function answer(status: number, value: unknown, contentType: string = 'application/json'): void {
                response.writeHead(status, { 'content-type': contentType });
                response.end(typeof value === 'string' ? value : JSON.stringify(value));
            }
            const once = script.instead[route]?.shift() ?? script.insteadForever[route];
            if (once) {
                response.writeHead(once.status, { 'content-type': 'application/json', ...(once.retryAfter === undefined ? {} : { 'retry-after': once.retryAfter }) });
                response.end(JSON.stringify(once.body ?? { error: 'server_error' }));
                return;
            }
            function authorized(): boolean {
                return headers.authorization === `Bearer ${STAND_IN_TOKEN}` && tokenIsGood && script.agent !== 'unauthorized';
            }

            if (route === 'POST /v1/oauth/device_authorization') {
                if (!isForm || form.get('client_id') !== 'ronza-install') return answer(400, { error: 'invalid_client' });
                if (form.get('scope') !== 'install:read') return answer(400, { error: 'invalid_scope' });
                return answer(200, {
                    device_code: STAND_IN_DEVICE_CODE,
                    user_code: STAND_IN_USER_CODE,
                    verification_uri: script.verificationAddress,
                    verification_uri_complete: `${script.verificationAddress}?code=${STAND_IN_USER_CODE}`,
                    expires_in: 900,
                    interval: script.intervalSeconds,
                });
            }
            if (route === 'POST /v1/oauth/token') {
                if (!isForm || form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:device_code' || form.get('client_id') !== 'ronza-install' || form.get('device_code') !== STAND_IN_DEVICE_CODE) {
                    return answer(400, { error: 'invalid_grant' });
                }
                const next = script.tokenAnswers.shift() ?? 'approve';
                if (next === 'pending') return answer(400, { error: 'authorization_pending' });
                if (next === 'slow_down') return answer(400, { error: 'slow_down' });
                if (next === 'denied') return answer(400, { error: 'access_denied' });
                if (next === 'expired') return answer(400, { error: 'expired_token' });
                if (next === 'server_error') return answer(500, { error: 'server_error', error_description: 'Something broke.' });
                if (next === 'invalid_grant') return answer(400, { error: 'invalid_grant' });
                tokenIsGood = true;
                sightingPolls = 0;
                return answer(200, { access_token: STAND_IN_TOKEN, token_type: 'Bearer', expires_in: 3600, scope: 'install:read' });
            }
            if (route === 'POST /v1/oauth/revoke') {
                const token = form.get('token');
                if (isForm && token) revoked.push(token);
                if (token === STAND_IN_TOKEN) tokenIsGood = false;
                if (script.revokeDelayMilliseconds > 0) {
                    setTimeout(() => answer(200, {}), script.revokeDelayMilliseconds);
                    return undefined;
                }
                return answer(200, {});
            }
            if (route === 'GET /v1/install/agent') {
                return authorized() ? answer(200, script.agent) : answer(401, { error: 'unauthorized' });
            }
            if (route === 'POST /v1/install/watch') {
                if (!authorized()) return answer(401, { error: 'unauthorized' });
                return answer(200, script.alreadySeenOn === undefined ? { watchSeconds: 600 } : { watchSeconds: 600, alreadySeenOn: script.alreadySeenOn });
            }
            if (route === 'GET /v1/install/sightings') {
                if (!authorized()) return answer(401, { error: 'unauthorized' });
                const sightings = script.sightings[Math.min(sightingPolls, script.sightings.length - 1)] ?? [];
                sightingPolls += 1;
                return answer(200, { sightings });
            }
            if (route === 'GET /docs/install/coding-assistant.md') {
                return script.promptPage === null ? answer(404, 'Not found', 'text/plain') : answer(200, script.promptPage, 'text/markdown; charset=utf-8');
            }
            return answer(404, { error: 'not_found' });
        });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${port}`,
        requests,
        script,
        revoked,
        requestsTo(path: string) {
            return requests.filter((request) => request.path === path);
        },
        close() {
            return new Promise((resolve) => {
                server.closeAllConnections?.();
                server.close(() => resolve());
            });
        },
    };
}
