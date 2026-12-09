import { jsonOf, type HttpClient } from './http.ts';
import type { AgentAnswer } from './install-values.ts';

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

async function call(http: HttpClient, method: 'GET' | 'POST', url: string, accessToken: string): Promise<ApiResult<Record<string, unknown>>> {
    let answer;
    try {
        answer = await http({ method, url, bearerToken: accessToken });
    } catch (error) {
        return { ok: false, unauthorized: false, problem: `Could not reach Ronza (${error instanceof Error ? error.message : String(error)}).` };
    }
    if (answer.status === 401) return { ok: false, unauthorized: true, problem: 'Ronza no longer accepts this sign-in. Run the command again.' };
    if (answer.status === 429) return { ok: false, unauthorized: false, problem: 'Ronza was asked too often. Try again in a minute.' };
    const body = jsonOf(answer);
    if (answer.status !== 200 || body === null) return { ok: false, unauthorized: false, problem: `Ronza answered with status ${answer.status}.` };
    return { ok: true, value: body };
}

function isChannel(value: unknown): value is { on: boolean; line: string } {
    return typeof value === 'object' && value !== null && typeof (value as { on?: unknown }).on === 'boolean' && typeof (value as { line?: unknown }).line === 'string';
}

export async function readAgent(http: HttpClient, apiUrl: string, accessToken: string): Promise<ApiResult<AgentAnswer>> {
    const result = await call(http, 'GET', `${apiUrl}/v1/install/agent`, accessToken);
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
export async function startWatch(http: HttpClient, apiUrl: string, accessToken: string): Promise<ApiResult<Watch>> {
    const result = await call(http, 'POST', `${apiUrl}/v1/install/watch`, accessToken);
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

export async function readSightings(http: HttpClient, apiUrl: string, accessToken: string): Promise<ApiResult<Sighting[]>> {
    const result = await call(http, 'GET', `${apiUrl}/v1/install/sightings`, accessToken);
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
