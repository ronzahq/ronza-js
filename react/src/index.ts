/**
 * @ronza.ai/react: the Ronza chat agent in a React app. `<RonzaWidget />` loads it (through @ronza.ai/web, which
 * adds the script from cdn.ronza.ai) and `useRonza()` gives any component the typed client once the chat is ready.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getRonza, loadRonza } from '@ronza.ai/web';

/**
 * The page's client as soon as `<RonzaWidget />` has started loading the chat, before it is ready; `null` before
 * that and on a server. `useRonza()` stays `null` for a chat that never starts, so this is how to reach one:
 * `getRonza()?.debug()` prints the install checklist, and `getRonza()?.on('error', ...)` hears why it failed.
 */
export { getRonza };
import type { LoadRonzaOptions, PageContextFields, PageContextValue, RonzaClient, RonzaEventDetails } from '@ronza.ai/web';

export type {
    LoadRonzaOptions,
    PageContextFields,
    PageContextValue,
    RonzaChannel,
    RonzaClient,
    RonzaDisplay,
    RonzaEventDetails,
    RonzaEventListener,
    RonzaEventName,
    RonzaSettingsUpdate,
    RonzaTheme,
} from '@ronza.ai/web';

export interface RonzaWidgetProps {
    /** The agent's public key, `pk_...`. Read when the widget first mounts. */
    agentKey: string;
    /**
     * Returns an identity token from your server for the signed-in user, or `null` (or an empty string) when nobody
     * is signed in. Called once at start, and again when the chat reports `identity_refused` (the signed-in session
     * can no longer be renewed). Resolving to no token after a token signs the visitor out (`reset`).
     */
    getToken?: () => Promise<string | null> | string | null;
    /**
     * What the page tells the agent (`{ plan: 'Pro' }`). Sent when the widget starts (left out, it clears what an
     * earlier widget on the page set), then again whenever it changes by value.
     */
    context?: PageContextFields | null;
    /** `'center'` for Center stage. Read when the widget first mounts. */
    channel?: LoadRonzaOptions['channel'];
    /** Keep the launcher hidden; open the chat from your own button with `useRonza()?.open()`. */
    hideLauncher?: boolean;
    /** Read when the widget first mounts; change it later with `useRonza()?.update({ theme })`. */
    theme?: LoadRonzaOptions['theme'];
    /** Read when the widget first mounts. */
    display?: LoadRonzaOptions['display'];
    /** Where the script comes from. Default `https://cdn.ronza.ai`. */
    scriptOrigin?: string;
}

/**
 * The one error code a fresh identity token can fix. The chat posts two codes to the page:
 * `identity_refused`, the signed-in session can no longer be renewed and the page
 * must hand over a fresh token; and `boot_failed`, the chat could not start. A token refused at boot is a setup
 * error (the wrong secret, the wrong agent), so asking the app again would only loop; `boot_failed` is left alone.
 */
const FRESH_TOKEN_ERROR_CODE = 'identity_refused';

/**
 * A refused token that is refused again (a server signing for the wrong agent, say) must not turn into a loop of
 * requests to the app's server and the chat's. One refresh at a time, and none sooner than this after the last.
 */
const MIN_MILLISECONDS_BETWEEN_TOKEN_REFRESHES = 10_000;

/**
 * The client once the chat is ready, for `useRonza`. Module state rather than a React context on purpose:
 * `<RonzaWidget />` renders nothing, so it has no children to provide to, and the loader runs one agent per page
 * anyway, so one holder per page is exactly the truth. Any component, anywhere in the tree, sees the same client.
 */
let readyClient: RonzaClient | null = null;
const readyClientSubscribers = new Set<() => void>();

function setReadyClient(client: RonzaClient | null): void {
    if (readyClient === client) return;
    readyClient = client;
    for (const notify of readyClientSubscribers) notify();
}

function subscribeToReadyClient(notify: () => void): () => void {
    readyClientSubscribers.add(notify);
    return () => {
        readyClientSubscribers.delete(notify);
    };
}

function readReadyClient(): RonzaClient | null {
    return readyClient;
}

/** On a server there is never a chat. */
function readServerClient(): RonzaClient | null {
    return null;
}

/** The typed client once the chat is ready; `null` before, and on a server. */
export function useRonza(): RonzaClient | null {
    return useSyncExternalStore(subscribeToReadyClient, readReadyClient, readServerClient);
}

type PlainValue = PageContextValue | null | undefined | PlainValue[] | { [name: string]: PlainValue };

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

/** Compares by value, so a context written inline (a new object every render) is not sent again on every render. */
function isSameValue(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (Array.isArray(left) && Array.isArray(right)) {
        return left.length === right.length && left.every((item, index) => isSameValue(item, right[index]));
    }
    if (isPlainObject(left) && isPlainObject(right)) {
        const leftNames = Object.keys(left);
        if (leftNames.length !== Object.keys(right).length) return false;
        return leftNames.every((name) => Object.prototype.hasOwnProperty.call(right, name) && isSameValue(left[name], right[name]));
    }
    return false;
}

/** A copy of what was sent, so a context object the app changes in place is still seen as a change. */
function copyPlain(value: unknown): PlainValue {
    if (Array.isArray(value)) return value.map(copyPlain);
    if (isPlainObject(value)) {
        const copy: Record<string, PlainValue> = {};
        for (const name of Object.keys(value)) copy[name] = copyPlain(value[name]);
        return copy;
    }
    return value as PlainValue;
}

/**
 * What `getToken` answered, as the chat should take it: a token, or `null` for nobody signed in. An empty or blank
 * string counts as `null` (a token route that answers 204 with no body), so a sign-out still resets the chat and no
 * empty token is ever handed to the loader, which ignores one anyway.
 */
function normaliseToken(answer: string | null | undefined): string | null {
    if (typeof answer !== 'string') return null;
    const token = answer.trim();
    return token === '' ? null : token;
}

function reportError(message: string, error: unknown): void {
    console.error(`[ronza] ${message}`, error);
}

/**
 * Loads the agent and keeps it in step with the app: the signed-in user (`getToken`), the page context
 * (`context`), and the launcher, hidden while the component is unmounted. Renders nothing.
 *
 * Strict Mode safe: its double mount loads the script once, boots once and calls `getToken` once.
 */
export function RonzaWidget(props: RonzaWidgetProps): null {
    // The latest props, for the work that runs later (a token refresh); kept current by the first effect below.
    const latestProps = useRef(props);
    /** The client this widget started, from the moment the boot was queued (before the chat is ready). */
    const [startedClient, setStartedClient] = useState<RonzaClient | null>(null);
    const startedClientRef = useRef<RonzaClient | null>(null);
    /** Survives Strict Mode's unmount and remount of the same instance, so the second mount does not start again. */
    const startRequestedRef = useRef(false);
    const mountedRef = useRef(false);
    /** The token the chat was last given (`null`: anonymous), to tell a sign-out from a visitor who never signed in. */
    const lastTokenRef = useRef<string | null>(null);
    const refreshInFlightRef = useRef(false);
    const lastRefreshAtRef = useRef(Number.NEGATIVE_INFINITY);
    /** What this instance's `context` last sent; `undefined` until its first send. */
    const lastSentContextRef = useRef<PlainValue>(undefined);

    useEffect(() => {
        latestProps.current = props;
    });

    useEffect(() => {
        mountedRef.current = true;

        function adoptClient(client: RonzaClient, chatWasAlreadyLoaded: boolean): void {
            startedClientRef.current = client;
            setStartedClient(client);
            // A widget mounted again (a route came back) finds the launcher its unmount hid.
            if (chatWasAlreadyLoaded && !latestProps.current.hideLauncher) client.show();
        }

        async function start(): Promise<void> {
            const chatWasAlreadyLoaded = getRonza() !== null;
            let token: string | null = null;
            const getToken = latestProps.current.getToken;
            if (getToken) {
                try {
                    token = normaliseToken(await getToken());
                } catch (error) {
                    // An anonymous chat is better than none; the app's own sign-in is what failed, and it is said.
                    reportError('getToken failed, so the chat starts without a signed-in visitor:', error);
                }
                if (!mountedRef.current) {
                    // Unmounted while the token was on its way: nothing is loaded, and a later mount starts again.
                    startRequestedRef.current = false;
                    return;
                }
            }
            lastTokenRef.current = token;
            const options = latestProps.current;
            const loading = loadRonza({
                agentKey: options.agentKey,
                channel: options.channel,
                identityToken: token ?? undefined,
                hideLauncher: options.hideLauncher,
                theme: options.theme,
                display: options.display,
                scriptOrigin: options.scriptOrigin,
            });
            // The rejection (a script that could not load, a refused key) is handled here, once, so it is never an
            // unhandled rejection; web's own message already names what failed.
            loading.then(setReadyClient, (error: unknown) => {
                if (error instanceof Error && error.message.startsWith('[ronza] ')) console.error(error.message);
                else reportError('the chat could not be loaded:', error);
            });
            const client = getRonza();
            // A refused load (another agent already on the page) leaves that agent's client in place: not ours.
            if (client && client.agentKey === options.agentKey) adoptClient(client, chatWasAlreadyLoaded);
        }

        if (!startRequestedRef.current) {
            startRequestedRef.current = true;
            void start();
        } else if (startedClientRef.current && !latestProps.current.hideLauncher) {
            // Strict Mode's second mount of the same instance: its cleanup just hid the launcher.
            startedClientRef.current.show();
        }

        return () => {
            mountedRef.current = false;
            // Hide, never shut down: a route change keeps the conversation, and the next mount shows it again.
            startedClientRef.current?.hide();
        };
    }, []);

    useEffect(() => {
        if (!startedClient) return undefined;
        const client = startedClient;

        async function refreshToken(): Promise<void> {
            const getToken = latestProps.current.getToken;
            if (!getToken || refreshInFlightRef.current) return;
            const now = Date.now();
            if (now - lastRefreshAtRef.current < MIN_MILLISECONDS_BETWEEN_TOKEN_REFRESHES) return;
            lastRefreshAtRef.current = now;
            refreshInFlightRef.current = true;
            let token: string | null;
            try {
                token = normaliseToken(await getToken());
            } catch (error) {
                reportError('getToken failed, so the refused sign-in was not renewed:', error);
                return;
            } finally {
                refreshInFlightRef.current = false;
            }
            if (token === null) {
                // The app's user signed out since the chat was given a token.
                if (lastTokenRef.current !== null) {
                    lastTokenRef.current = null;
                    client.reset();
                }
                return;
            }
            // The token just refused, handed over again, would only be refused again.
            if (token === lastTokenRef.current) return;
            lastTokenRef.current = token;
            client.identify({ token });
        }

        function onError(detail: RonzaEventDetails['error']): void {
            if (detail?.code === FRESH_TOKEN_ERROR_CODE) void refreshToken();
        }

        return client.on('error', onError);
    }, [startedClient]);

    useEffect(() => {
        if (!startedClient) return;
        const next = props.context ?? null;
        const previous = lastSentContextRef.current;
        // The first time this instance has a client it always sends, null included: the loader keeps the fields an
        // earlier instance set (another route's) for the whole page, and they are not this page's. After that, only
        // a change by value is sent.
        if (previous !== undefined && isSameValue(previous, next)) return;
        // The chat gets a copy too: what it holds is exactly what was compared, even if the app changes its object.
        const sent = copyPlain(next) as PageContextFields | null;
        lastSentContextRef.current = sent;
        startedClient.context(sent);
    });

    return null;
}
