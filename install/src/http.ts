import { request as requestHttp } from 'node:http';
import { request as requestHttps } from 'node:https';

/**
 * The installer's few HTTP calls, made with Node's own modules. What is sent: the sign-in calls, the three install
 * reads with the token, and one GET of the prompt page. Never anything from the project.
 */
export interface HttpCall {
    readonly method: 'GET' | 'POST';
    readonly url: string;
    /** Sent as `application/x-www-form-urlencoded`. */
    readonly form?: Readonly<Record<string, string>>;
    readonly bearerToken?: string;
    readonly accept?: string;
}

export interface HttpAnswer {
    readonly status: number;
    readonly body: string;
    /** What a Retry-After header asks for, in seconds; null when the answer has none. */
    readonly retryAfterSeconds: number | null;
}

/** A Retry-After header: a number of seconds, or a date. */
export function secondsOfRetryAfter(header: string | undefined, now: number = Date.now()): number | null {
    if (header === undefined) return null;
    const text = header.trim();
    if (/^\d+$/.test(text)) return Number(text);
    // An HTTP date ends in GMT. Anything else (a word, a negative number) is not a Retry-After.
    const date = /GMT$/i.test(text) ? Date.parse(text) : Number.NaN;
    return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - now) / 1000));
}

/** True for an answer that says "not now": too many requests, or an error of the server's own. Worth asking again. */
export function isPassing(status: number): boolean {
    return status === 429 || (status >= 500 && status <= 599);
}

export type HttpClient = (call: HttpCall) => Promise<HttpAnswer>;

declare const __INSTALLER_VERSION__: string | undefined;

/** The version of this package: written in by the build; `0.0.0-source` when the source is run directly. */
export const INSTALLER_VERSION: string = typeof __INSTALLER_VERSION__ === 'string' ? __INSTALLER_VERSION__ : '0.0.0-source';

const TIMEOUT_MILLISECONDS = 20_000;
const LARGEST_ANSWER = 1024 * 1024;
const MOST_REDIRECTS = 3;

function requestOnce(call: HttpCall): Promise<HttpAnswer & { readonly location: string | null }> {
    return new Promise((resolve, reject) => {
        const address = new URL(call.url);
        if (address.protocol !== 'http:' && address.protocol !== 'https:') {
            reject(new Error(`not an http address: ${call.url}`));
            return;
        }
        const body = call.form ? new URLSearchParams(call.form).toString() : null;
        const headers: Record<string, string> = {
            accept: call.accept ?? 'application/json',
            'user-agent': `ronza-install/${INSTALLER_VERSION}`,
        };
        if (body !== null) {
            headers['content-type'] = 'application/x-www-form-urlencoded';
            headers['content-length'] = String(Buffer.byteLength(body));
        }
        if (call.bearerToken) headers.authorization = `Bearer ${call.bearerToken}`;

        const send = address.protocol === 'https:' ? requestHttps : requestHttp;
        const outgoing = send(address, { method: call.method, headers, timeout: TIMEOUT_MILLISECONDS }, (incoming) => {
            const chunks: Buffer[] = [];
            let size = 0;
            incoming.on('data', (chunk: Buffer) => {
                size += chunk.length;
                if (size > LARGEST_ANSWER) {
                    outgoing.destroy(new Error('the answer is too large'));
                    return;
                }
                chunks.push(chunk);
            });
            incoming.on('end', () => {
                const location = incoming.headers.location;
                const retryAfter = incoming.headers['retry-after'];
                resolve({
                    status: incoming.statusCode ?? 0,
                    body: Buffer.concat(chunks).toString('utf8'),
                    retryAfterSeconds: secondsOfRetryAfter(typeof retryAfter === 'string' ? retryAfter : undefined),
                    location: typeof location === 'string' ? location : null,
                });
            });
            incoming.on('error', reject);
        });
        outgoing.on('timeout', () => outgoing.destroy(new Error('no answer in time')));
        outgoing.on('error', reject);
        outgoing.end(body ?? undefined);
    });
}

/** One call. A GET follows up to three redirects; a POST never does. Rejects when the server cannot be reached. */
export const requestOverHttp: HttpClient = async (call) => {
    let current = call;
    for (let redirects = 0; ; redirects += 1) {
        const answer = await requestOnce(current);
        const redirected = answer.status >= 301 && answer.status <= 308 && answer.location !== null;
        if (!redirected || call.method !== 'GET' || redirects >= MOST_REDIRECTS || call.bearerToken) return { status: answer.status, body: answer.body, retryAfterSeconds: answer.retryAfterSeconds };
        current = { ...call, url: new URL(answer.location ?? '', current.url).toString() };
    }
};

/** The answer's body as JSON, or null when it is not JSON. */
export function jsonOf(answer: HttpAnswer): Record<string, unknown> | null {
    try {
        const value: unknown = JSON.parse(answer.body);
        return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch {
        return null;
    }
}
