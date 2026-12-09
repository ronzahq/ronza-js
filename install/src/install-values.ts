/**
 * What is written into a project: the install line as the server gave it, the address inside it, and the agent's
 * public key. The server's answer ends up in someone's source code, so it is checked against the exact shape of the
 * install line first, and anything else is refused.
 */

export type Channel = 'bubble' | 'center';

export interface ChannelAnswer {
    readonly on: boolean;
    readonly line: string;
}

/** `GET /v1/install/agent`. */
export interface AgentAnswer {
    readonly workspace: { readonly name: string };
    readonly agent: { readonly id: string; readonly name: string; readonly publicKey: string };
    readonly channels: { readonly bubble: ChannelAnswer; readonly center: ChannelAnswer };
}

export interface InstallValues {
    readonly publicKey: string;
    /** `<script async src="https://cdn.ronza.ai/w/pk_....js"></script>` */
    readonly line: string;
    readonly scriptAddress: string;
    /** Set only when the line is not on cdn.ronza.ai (a local or a test setup): the packages then need to be told. */
    readonly scriptOrigin: string | null;
    readonly channel: Channel;
}

export const DEFAULT_SCRIPT_ORIGIN = 'https://cdn.ronza.ai';

const PUBLIC_KEY = /^pk_[A-Za-z0-9_-]+$/;
const INSTALL_LINE = /^<script async src="((https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?)\/w\/(pk_[A-Za-z0-9_-]+)(\/center)?\.js)"><\/script>$/;

export type InstallValuesResult =
    | { readonly ok: true; readonly values: InstallValues }
    | { readonly ok: false; readonly problem: string };

/**
 * `pinned`: the run talks to the real API, so the line must be on cdn.ronza.ai exactly. What is written here is a
 * script address in someone's website: with the real service it is never taken from anywhere else. Only a run whose
 * API address was set by the person (a local setup) may write another host.
 */
export function installValuesFromAgent(answer: AgentAnswer, channel: Channel, options: { pinned: boolean } = { pinned: false }): InstallValuesResult {
    const publicKey = answer?.agent?.publicKey;
    const line = answer?.channels?.[channel]?.line;
    if (typeof publicKey !== 'string' || !PUBLIC_KEY.test(publicKey)) return { ok: false, problem: 'Ronza answered with a public key this version of the installer does not understand.' };
    const match = typeof line === 'string' ? INSTALL_LINE.exec(line) : null;
    if (!match) return { ok: false, problem: 'Ronza answered with an install line this version of the installer does not understand.' };
    const [, scriptAddress, origin, keyInTheLine, center] = match;
    if (keyInTheLine !== publicKey || (center !== undefined) !== (channel === 'center')) {
        return { ok: false, problem: 'Ronza answered with an install line that does not match the agent.' };
    }
    if (options.pinned && origin !== DEFAULT_SCRIPT_ORIGIN) {
        return { ok: false, problem: `Ronza answered with an install line that is not on ${DEFAULT_SCRIPT_ORIGIN}.` };
    }
    return { ok: true, values: { publicKey, line, scriptAddress, scriptOrigin: origin === DEFAULT_SCRIPT_ORIGIN ? null : origin, channel } };
}

function previewValues(channel: Channel): InstallValues {
    const scriptAddress = `${DEFAULT_SCRIPT_ORIGIN}/w/pk_…${channel === 'center' ? '/center' : ''}.js`;
    return { publicKey: 'pk_…', line: `<script async src="${scriptAddress}"></script>`, scriptAddress, scriptOrigin: null, channel };
}

/** The values of the diff shown before sign-in, when the key is not known yet: it is written as `pk_…`. */
export const PREVIEW_VALUES: Readonly<Record<Channel, InstallValues>> = { bubble: previewValues('bubble'), center: previewValues('center') };
