import { isPassing, jsonOf, type HttpClient } from './http.ts';

/**
 * Sign-in from a terminal: the OAuth 2.0 device flow (RFC 8628). The installer asks for a code, the person approves
 * it in the browser, and the installer receives a token that can read one agent's install line for an hour.
 *
 * The token and the device code are held in memory only. They are never printed and never written to a file, and
 * the token is revoked (RFC 7009) when the run ends.
 */

export const CLIENT_ID = 'ronza-install';
export const SCOPE = 'install:read';
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

export interface DeviceAuthorization {
    /** The installer's own secret for asking for the token. Never shown. */
    readonly deviceCode: string;
    /** The short code the person compares in the browser, `WDJB-MJHT`. */
    readonly userCode: string;
    readonly verificationAddress: string;
    readonly verificationAddressWithCode: string;
    readonly expiresInSeconds: number;
    readonly intervalSeconds: number;
}

export type DeviceAuthorizationResult =
    | { readonly ok: true; readonly authorization: DeviceAuthorization }
    | { readonly ok: false; readonly problem: string };

export type TokenResult =
    | { readonly kind: 'token'; readonly accessToken: string }
    | { readonly kind: 'denied' }
    | { readonly kind: 'expired' }
    | { readonly kind: 'failed'; readonly problem: string };

export interface Clock {
    now(): number;
    sleep(milliseconds: number): Promise<void>;
}

function webAddress(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    try {
        const address = new URL(value);
        return address.protocol === 'https:' || address.protocol === 'http:' ? address.toString() : null;
    } catch {
        return null;
    }
}

function reasonOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Where the approval page of the real service is. */
export const APPROVAL_ORIGIN = 'https://app.ronza.ai';

/** How long to wait after an answer that names no wait, and the longest wait an answer may ask for. */
const DEFAULT_RETRY_SECONDS = 5;
const LONGEST_RETRY_SECONDS = 60;

/** A wait, as a person would say it: "about 20 seconds", "about a minute", "about 12 minutes", "about 3 hours". */
export function inPlainWords(seconds: number): string {
    if (seconds < 45) return `about ${Math.max(1, Math.round(seconds))} seconds`;
    if (seconds < 90) return 'about a minute';
    if (seconds < 55 * 60) return `about ${Math.round(seconds / 60)} minutes`;
    if (seconds < 90 * 60) return 'about an hour';
    return `about ${Math.round(seconds / 3600)} hours`;
}

/**
 * `pinned`: the run talks to the real API, so the approval page must be on app.ronza.ai. An answer that names any
 * other address is refused: the installer would print it, and open it, as Ronza's own.
 */
export async function requestDeviceAuthorization(http: HttpClient, apiUrl: string, options: { pinned: boolean }): Promise<DeviceAuthorizationResult> {
    let answer;
    try {
        answer = await http({ method: 'POST', url: `${apiUrl}/v1/oauth/device_authorization`, form: { client_id: CLIENT_ID, scope: SCOPE } });
    } catch (error) {
        return { ok: false, problem: `Could not reach Ronza at ${apiUrl} (${reasonOf(error)}).` };
    }
    const body = jsonOf(answer);
    if (answer.status === 429) {
        if (answer.retryAfterSeconds === null) return { ok: false, problem: 'Ronza was asked for too many codes from this address. Try again in a while.' };
        return { ok: false, problem: `Too many sign-in attempts from this network. Try again in ${inPlainWords(answer.retryAfterSeconds)}.` };
    }
    if (answer.status !== 200 || body === null) return { ok: false, problem: `Ronza did not start the sign-in (status ${answer.status}).` };

    const verificationAddress = webAddress(body.verification_uri);
    const verificationAddressWithCode = webAddress(body.verification_uri_complete);
    const userCode = typeof body.user_code === 'string' && /^[A-Z0-9]{2,12}(-[A-Z0-9]{2,12})?$/.test(body.user_code) ? body.user_code : null;
    const deviceCode = typeof body.device_code === 'string' && body.device_code !== '' ? body.device_code : null;
    if (!verificationAddress || !verificationAddressWithCode || !userCode || !deviceCode) {
        return { ok: false, problem: 'Ronza answered the sign-in in a way this version of the installer does not understand.' };
    }
    if (options.pinned && (new URL(verificationAddress).origin !== APPROVAL_ORIGIN || new URL(verificationAddressWithCode).origin !== APPROVAL_ORIGIN)) {
        return { ok: false, problem: `Ronza answered the sign-in with an approval page that is not on ${APPROVAL_ORIGIN}. Nothing was opened.` };
    }
    const expiresInSeconds = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 900;
    // RFC 8628: 5 seconds when the server names no interval. Never faster than once a second, whatever it names.
    const intervalSeconds = typeof body.interval === 'number' && body.interval >= 1 ? body.interval : 5;
    return { ok: true, authorization: { deviceCode, userCode, verificationAddress, verificationAddressWithCode, expiresInSeconds, intervalSeconds } };
}

/**
 * Asks for the token every `interval` seconds until the person approves or denies, or the code expires.
 * `authorization_pending` waits on; `slow_down` adds 5 seconds to the interval. A server that cannot be reached, is
 * asked too often (429) or fails (5xx) is asked again, after as long as its Retry-After says (5 seconds when it says
 * nothing), until the code expires: a passing fault must not end a sign-in the person has already approved. Only a
 * denial, an expired code, or another refusal of the request ends the wait.
 */
export async function waitForToken(http: HttpClient, apiUrl: string, authorization: DeviceAuthorization, clock: Clock): Promise<TokenResult> {
    const deadline = clock.now() + authorization.expiresInSeconds * 1000;
    let intervalSeconds = authorization.intervalSeconds;
    let waitSeconds = intervalSeconds;
    for (;;) {
        await clock.sleep(waitSeconds * 1000);
        if (clock.now() >= deadline) return { kind: 'expired' };
        waitSeconds = intervalSeconds;

        let answer;
        try {
            answer = await http({
                method: 'POST',
                url: `${apiUrl}/v1/oauth/token`,
                form: { grant_type: DEVICE_CODE_GRANT, device_code: authorization.deviceCode, client_id: CLIENT_ID },
            });
        } catch {
            waitSeconds = Math.max(intervalSeconds, DEFAULT_RETRY_SECONDS);
            continue;
        }
        if (isPassing(answer.status)) {
            waitSeconds = Math.max(intervalSeconds, Math.min(answer.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS, LONGEST_RETRY_SECONDS));
            continue;
        }

        const body = jsonOf(answer);
        if (answer.status === 200 && body !== null && typeof body.access_token === 'string' && body.access_token !== '') {
            return { kind: 'token', accessToken: body.access_token };
        }
        const error = body !== null && typeof body.error === 'string' ? body.error : '';
        if (error === 'authorization_pending') continue;
        if (error === 'slow_down') {
            intervalSeconds += 5;
            waitSeconds = intervalSeconds;
            continue;
        }
        if (error === 'access_denied') return { kind: 'denied' };
        if (error === 'expired_token') return { kind: 'expired' };
        return { kind: 'failed', problem: `Ronza did not finish the sign-in (status ${answer.status}${/^[a-z_]{1,40}$/.test(error) ? `, ${error}` : ''}).` };
    }
}

/** Ends the token. Never throws: the run is ending, and the token ends by itself within the hour anyway. */
export async function revokeToken(http: HttpClient, apiUrl: string, accessToken: string): Promise<void> {
    try {
        await http({ method: 'POST', url: `${apiUrl}/v1/oauth/revoke`, form: { token: accessToken } });
    } catch {
        // Nothing to do, and nothing to say that would help.
    }
}
