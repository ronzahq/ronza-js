import { isPassing, jsonOf, type HttpClient } from './http.ts';
import type { AgentAnswer } from './install-values.ts';
import type { Clock } from './sign-in.ts';
import { printable } from './terminal.ts';

/**
 * The three reads the token allows: the agent with its install line, the start of a watch, and what was seen since.
 * They carry no ids and nothing from the project: the token already names the workspace and the agent.
 */

export type ApiResult<Value> =
    | { readonly ok: true; readonly value: Value }
    /** `unauthorized`: the token is missing, expired or revoked, or the person has left the workspace. */
    | { readonly ok: false; readonly unauthorized: boolean; readonly problem: string };

export interface Sighting {
    readonly kind: 'seen' | 'refused';
    readonly origin: string;
    readonly channel: string;
    readonly at: string;
    readonly code?: string;
}

/** A server that is busy or failing is asked again for this long, then the call is given up. */
const KEEP_ASKING_FOR_MILLISECONDS = 60_000;
const DEFAULT_RETRY_SECONDS = 5;

/** What the server says when the agent was unpublished after the person approved the sign-in. */
const NOT_PUBLISHED = 'This agent is not published. Publish it in Ronza Chat, then run the installer again.';

/** The sentence of a refusal that carries a code: the server's own words, made safe to print. Null when it has none. */
function sentenceOfRefusal(body: Record<string, unknown> | null): string | null {
    if (body === null || typeof body.code !== 'string') return null;
    if (body.code === 'agent_not_published') return NOT_PUBLISHED;
    const sentence = [body.message, body.error].find((value): value is string => typeof value === 'string' && value.trim().includes(' '));
    return sentence === undefined ? null : printable(sentence.trim(), 300);
}

/**
 * One call with the token. A server that cannot be reached, is asked too often (429) or fails (5xx) is asked again,
 * after as long as its Retry-After says (5 seconds when it says nothing), for up to a minute.
 */
async function call(http: HttpClient, clock: Clock, method: 'GET' | 'POST', url: string, accessToken: string): Promise<ApiResult<Record<string, unknown>>> {
    const giveUpAt = clock.now() + KEEP_ASKING_FOR_MILLISECONDS;
    for (;;) {
        let problem: string;
        let waitSeconds = DEFAULT_RETRY_SECONDS;
        try {
            const answer = await http({ method, url, bearerToken: accessToken });
            const body = jsonOf(answer);
            if (answer.status === 200 && body !== null) return { ok: true, value: body };
            if (answer.status === 401) return { ok: false, unauthorized: true, problem: 'Ronza no longer accepts this sign-in. Run the command again.' };
            if (!isPassing(answer.status)) return { ok: false, unauthorized: false, problem: sentenceOfRefusal(body) ?? `Ronza answered with status ${answer.status}.` };
            problem = answer.status === 429 ? 'Ronza was asked too often. Try again in a minute.' : `Ronza answered with status ${answer.status}.`;
            waitSeconds = Math.max(1, answer.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS);
        } catch (error) {
            problem = `Could not reach Ronza (${error instanceof Error ? error.message : String(error)}).`;
        }
        if (clock.now() + waitSeconds * 1000 > giveUpAt) return { ok: false, unauthorized: false, problem };
        await clock.sleep(waitSeconds * 1000);
    }
}

function isChannel(value: unknown): value is { on: boolean; line: string } {
    return typeof value === 'object' && value !== null && typeof (value as { on?: unknown }).on === 'boolean' && typeof (value as { line?: unknown }).line === 'string';
}

export async function readAgent(http: HttpClient, clock: Clock, apiUrl: string, accessToken: string): Promise<ApiResult<AgentAnswer>> {
    const result = await call(http, clock, 'GET', `${apiUrl}/v1/install/agent`, accessToken);
    if (!result.ok) return result;
    const { workspace, agent, channels } = result.value as { workspace?: { name?: unknown }; agent?: { id?: unknown; name?: unknown; publicKey?: unknown }; channels?: { bubble?: unknown; center?: unknown } };
    if (typeof workspace?.name !== 'string' || typeof agent?.name !== 'string' || typeof agent?.publicKey !== 'string' || !isChannel(channels?.bubble) || !isChannel(channels?.center)) {
        return { ok: false, unauthorized: false, problem: 'Ronza answered about the agent in a way this version of the installer does not understand.' };
    }
    return {
        ok: true,
        value: {
            workspace: { name: workspace.name },
            agent: { id: String(agent.id ?? ''), name: agent.name, publicKey: agent.publicKey },
            channels: { bubble: { on: channels.bubble.on, line: channels.bubble.line }, center: { on: channels.center.on, line: channels.center.line } },
        },
    };
}

export interface Watch {
    /** For how many seconds the server watches. */
    readonly watchSeconds: number;
    /** The websites where the agent was already loading before the watch began. Empty when the server names none. */
    readonly alreadySeenOn: readonly string[];
}

/** Starts the watch. */
export async function startWatch(http: HttpClient, clock: Clock, apiUrl: string, accessToken: string): Promise<ApiResult<Watch>> {
    const result = await call(http, clock, 'POST', `${apiUrl}/v1/install/watch`, accessToken);
    if (!result.ok) return result;
    const { watchSeconds, alreadySeenOn } = result.value;
    return {
        ok: true,
        value: {
            watchSeconds: typeof watchSeconds === 'number' && watchSeconds > 0 ? watchSeconds : 600,
            alreadySeenOn: Array.isArray(alreadySeenOn) ? alreadySeenOn.filter((address): address is string => typeof address === 'string') : [],
        },
    };
}

export async function readSightings(http: HttpClient, clock: Clock, apiUrl: string, accessToken: string): Promise<ApiResult<Sighting[]>> {
    const result = await call(http, clock, 'GET', `${apiUrl}/v1/install/sightings`, accessToken);
    if (!result.ok) return result;
    const list = Array.isArray(result.value.sightings) ? result.value.sightings : [];
    const sightings: Sighting[] = [];
    for (const entry of list as Array<Record<string, unknown> | null>) {
        if (entry === null || typeof entry !== 'object' || (entry.kind !== 'seen' && entry.kind !== 'refused') || typeof entry.origin !== 'string') continue;
        sightings.push({
            kind: entry.kind,
            origin: entry.origin,
            channel: typeof entry.channel === 'string' ? entry.channel : '',
            at: typeof entry.at === 'string' ? entry.at : '',
            ...(typeof entry.code === 'string' ? { code: entry.code } : {}),
        });
    }
    return { ok: true, value: sightings };
}
