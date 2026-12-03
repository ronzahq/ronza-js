/**
 * @ronza.ai/web: typed access to the Ronza loader, the script customers already load from cdn.ronza.ai.
 *
 * This package never contains the loader. It adds the same one-line install a customer would paste
 * (`<script async src="https://cdn.ronza.ai/w/<key>.js">`), so a fix or a rollback of the loader reaches npm users
 * at once, and it calls `window.Ronza(...)`, the loader's public command function, for everything else.
 *
 * Safe on a server: nothing here touches a browser global until `loadRonza` is called, and `loadRonza` without a
 * `window` returns a promise that never settles and logs nothing (a server render has no chat to wait for).
 */

/** The events the loader reports, by name. */
export type RonzaEventName = 'ready' | 'open' | 'close' | 'message' | 'error';

/** What each event's listener receives. */
export interface RonzaEventDetails {
    /** The chat is ready to use (booted, session started). */
    ready: { agentKey: string };
    /** The chat opened, by the visitor or the page. */
    open: Record<string, never>;
    /** The chat closed. */
    close: Record<string, never>;
    /** A message was added to the open conversation. `text` is what the visitor already sees on this page. */
    message: { from: 'visitor' | 'agent' | 'team'; text: string };
    /**
     * The chat could not start, or a sign-in token was refused. `code` is `boot_failed` when it could not start
     * (`identity_refused` when a signed-in session can no longer be renewed).
     */
    error: {
        code: string;
        message: string;
        /**
         * Why the chat could not start, as one of the install codes: `agent_not_found`, `website_not_allowed`,
         * `identity_token_refused`, `too_many_requests`, `frame_blocked`, `no_answer` or `start_failed`. Each is
         * explained at `https://ronza.ai/docs/install/troubleshooting#<reason>`. Absent when the chat sent none
         * (a code added later may appear too, so treat an unknown one like `start_failed`).
         */
        reason?: string;
    };
}

export type RonzaEventListener<Name extends RonzaEventName> = (detail: RonzaEventDetails[Name]) => void;

/** A page context value: a text (up to 1,000 characters), a number or true/false. */
export type PageContextValue = string | number | boolean;

/**
 * What the page tells the agent about itself, for example `{ plan: 'Pro', cartTotal: 42 }`. Names are letters,
 * digits, `_`, `-` and `.`, up to 64 characters; at most 50 fields and 12,000 characters in all. The loader keeps
 * what fits and says in the console what it dropped.
 */
export type PageContextFields = Record<string, PageContextValue>;

export interface RonzaTheme {
    /** Any CSS colour. */
    accent?: string;
    mode?: 'light' | 'dark' | 'auto';
    position?: 'bottom-right' | 'bottom-left';
    zIndex?: number;
}

export interface RonzaDisplay {
    mode?: 'widget' | 'drawer' | 'inline' | 'center';
    side?: 'left' | 'right';
    width?: number | string;
    /** CSS selector of the element `inline` mounts into. */
    target?: string;
    expandable?: boolean;
    hideHeader?: boolean;
    variant?: 'chat' | 'composer';
    composerPlaceholder?: string;
    composerCta?: string;
}

/** What `update` may change on a running chat. A key left out keeps its value; `identityToken: null` signs out. */
export interface RonzaSettingsUpdate {
    identityToken?: string | null;
    theme?: RonzaTheme;
    display?: RonzaDisplay;
}

/** The channels an install address can ask for besides the agent's own setup. Center stage is the only one. */
export type RonzaChannel = 'center';

export interface LoadRonzaOptions {
    /** The agent's public key, `pk_...`, from its install page in Ronza Chat. */
    agentKey: string;
    /** `'center'` loads Center stage (`/w/<key>/center.js`). Left out: the agent as set up in Ronza Chat. */
    channel?: RonzaChannel;
    /** A signed identity token from your server, for a signed-in visitor. */
    identityToken?: string;
    /** Start with the launcher hidden; open the chat from your own button with `open()`. */
    hideLauncher?: boolean;
    theme?: RonzaTheme;
    display?: RonzaDisplay;
    /** Where the script comes from. Default `https://cdn.ronza.ai`; another origin is for tests and self-hosting. */
    scriptOrigin?: string;
}

/** One typed method per loader command. Every call goes through `window.Ronza`, queued until the script arrives. */
export interface RonzaClient {
    readonly agentKey: string;
    open(): void;
    close(): void;
    toggle(): void;
    update(settings: RonzaSettingsUpdate): void;
    expand(): void;
    collapse(): void;
    /** Removes the chat from the page and ends the session. To sign a visitor out, use `reset`. */
    shutdown(): void;
    /** A fresh identity token for the visitor, or `{ token: null }` for an anonymous visitor. */
    identify(identity: { token: string | null }): void;
    /** Sign-out: the chat forgets the visitor and starts again as a new anonymous one. */
    reset(): void;
    /** Hides the launcher and keeps the session and the conversation. `open()` still works. */
    hide(): void;
    show(): void;
    /** Replaces the page context; `null` clears it. */
    context(fields: PageContextFields | null): void;
    /**
     * Prints a checklist of the install to the browser's console (the script's address, the agent, the chat's
     * frame, the last error with its link), then a live log. Works before the chat is ready, and when it never is.
     * What it prints holds no token, no message text and no page-context values, so it can be pasted to support.
     */
    debug(): void;
    /** Adds a listener. Returns a function that removes it. */
    on<Name extends RonzaEventName>(name: Name, listener: RonzaEventListener<Name>): () => void;
    off<Name extends RonzaEventName>(name: Name, listener: RonzaEventListener<Name>): void;
}

const DEFAULT_SCRIPT_ORIGIN = 'https://cdn.ronza.ai';

/**
 * The key grammar of the install address (`/w/pk_<letters, digits, _ or ->.js`), the same as the loader's and the
 * CDN's. A key outside it would load an address the CDN does not answer, so it is refused here, by name.
 */
const PUBLIC_KEY_PATTERN = /^pk_[A-Za-z0-9_-]+$/;

/** `window.Ronza`: the loader's dispatcher once it has arrived, the one-line queue stub before. */
type RonzaCommandFunction = ((command: string, ...args: unknown[]) => unknown) & { q?: unknown[] };

interface RonzaWindow {
    Ronza?: RonzaCommandFunction;
    __ronza?: unknown;
}

/** The one load this page runs. The loader runs one agent per page, so this module keeps one too. */
interface PageLoad {
    agentKey: string;
    channel: RonzaChannel | undefined;
    client: RonzaClient;
    ready: Promise<RonzaClient>;
}

let pageLoad: PageLoad | undefined;

function ronzaWindow(): RonzaWindow {
    return window as unknown as RonzaWindow;
}

/**
 * The one-line queue stub from the install guide (`window.Ronza=window.Ronza||function(){(Ronza.q=Ronza.q||[]).push(arguments)}`):
 * calls made before the script arrives are kept and replayed by the loader, in order. A stub or loader the page
 * already has is kept as it is.
 */
function installQueueStub(): void {
    const pageWindow = ronzaWindow();
    if (typeof pageWindow.Ronza === 'function') return;
    const queue: unknown[] = [];
    const stub: RonzaCommandFunction = Object.assign(function ronzaQueue(...args: unknown[]) {
        queue.push(args);
    }, { q: queue });
    pageWindow.Ronza = stub;
}

/** Calls the loader by its public name at call time, since the stub is replaced when the script arrives. */
function callLoader(command: string, ...args: unknown[]): void {
    installQueueStub();
    ronzaWindow().Ronza?.(command, ...args);
}

/**
 * True when the loader has already run on this page: its dispatcher (a function with no queue) is in place, or it
 * is waiting for the page's body. Then no script is added; the boot goes straight to it.
 */
function loaderIsOnPage(): boolean {
    const pageWindow = ronzaWindow();
    if (pageWindow.__ronza !== undefined) return true;
    return typeof pageWindow.Ronza === 'function' && !Array.isArray(pageWindow.Ronza.q);
}

function scriptIsOnPage(address: string): boolean {
    const scripts = document.getElementsByTagName('script');
    for (let index = 0; index < scripts.length; index += 1) {
        if (scripts[index].src === address) return true;
    }
    return false;
}

function installAddress(agentKey: string, channel: RonzaChannel | undefined, scriptOrigin: string): string {
    return new URL(`/w/${agentKey}${channel ? `/${channel}` : ''}.js`, scriptOrigin).toString();
}

function createClient(agentKey: string): RonzaClient {
    return {
        agentKey,
        open: () => callLoader('open'),
        close: () => callLoader('close'),
        toggle: () => callLoader('toggle'),
        update: (settings) => callLoader('update', settings),
        expand: () => callLoader('expand'),
        collapse: () => callLoader('collapse'),
        shutdown: () => {
            callLoader('shutdown');
            // The loader forgets the agent on shutdown, so the page may load one again (another key included).
            if (pageLoad?.client.agentKey === agentKey) pageLoad = undefined;
        },
        identify: (identity) => callLoader('identify', identity),
        reset: () => callLoader('reset'),
        hide: () => callLoader('hide'),
        show: () => callLoader('show'),
        context: (fields) => callLoader('context', fields),
        debug: () => callLoader('debug'),
        on: (name, listener) => {
            callLoader('on', name, listener);
            // Through the queue the loader's `on` returns nothing, and `off` works either way, so the unsubscribe
            // is always an `off` with the same listener.
            return () => callLoader('off', name, listener);
        },
        off: (name, listener) => callLoader('off', name, listener),
    };
}

/** The boot settings. They name the key, so the loader boots exactly this and does not read `RonzaSettings`. */
function bootSettings(options: LoadRonzaOptions): Record<string, unknown> {
    const settings: Record<string, unknown> = { appKey: options.agentKey };
    if (options.identityToken !== undefined) settings.identityToken = options.identityToken;
    if (options.hideLauncher !== undefined) settings.hideLauncher = options.hideLauncher;
    if (options.theme !== undefined) settings.theme = options.theme;
    if (options.display !== undefined) settings.display = options.display;
    // The loader turns a Center stage address into Center stage only for a boot that names no key; this boot names
    // one, so it asks for the shape itself (unless the caller chose a display).
    else if (options.channel === 'center') settings.display = { mode: 'center' };
    return settings;
}

function describeKey(value: unknown): string {
    return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

/**
 * Loads the agent on the page and resolves with its client when the chat is ready.
 *
 * Adds the install script once per page; a second call with the same key returns the same client. The loader runs
 * one agent per page, so another key is refused (call `shutdown()` on the client first to switch).
 */
export function loadRonza(options: LoadRonzaOptions): Promise<RonzaClient> {
    // Spec 5.1: on a server there is no chat to wait for, and a server log is not the place to say so.
    if (typeof window === 'undefined' || typeof document === 'undefined') return new Promise<RonzaClient>(() => {});

    const agentKey = options?.agentKey;
    if (typeof agentKey !== 'string' || !PUBLIC_KEY_PATTERN.test(agentKey)) {
        return Promise.reject(new Error(`[ronza] ${describeKey(agentKey)} is not a public key: it starts with "pk_" followed by letters, digits, "_" or "-". Copy it from your agent's install page in Ronza Chat.`));
    }
    const channel = options.channel;
    if (channel !== undefined && channel !== 'center') {
        return Promise.reject(new Error(`[ronza] channel ${describeKey(channel)} is not known: leave it out, or use "center" for Center stage.`));
    }

    if (pageLoad) {
        if (pageLoad.agentKey !== agentKey) {
            return Promise.reject(new Error(`[ronza] this page already runs the agent ${pageLoad.agentKey}, so ${agentKey} was not loaded: the loader runs one agent per page. Call shutdown() on the first one to switch.`));
        }
        if (pageLoad.channel !== channel) {
            return Promise.reject(new Error(`[ronza] this page already shows ${agentKey} ${pageLoad.channel ? `as "${pageLoad.channel}"` : 'as set up in Ronza Chat'}: use one shape per page.`));
        }
        return pageLoad.ready;
    }

    const loaderWasOnPage = loaderIsOnPage();
    installQueueStub();
    const client = createClient(agentKey);
    const boot = bootSettings(options);
    callLoader('boot', boot);
    let failLoad: (error: Error) => void = () => {};
    let onReady: (detail: RonzaEventDetails['ready']) => void = () => {};
    const ready = new Promise<RonzaClient>((resolve, reject) => {
        onReady = (detail) => {
            // A ready for another agent (one shut down earlier on this page) is not this load's.
            if (detail?.agentKey !== agentKey) return;
            client.off('ready', onReady);
            resolve(client);
        };
        failLoad = reject;
        client.on('ready', onReady);
    });
    const thisLoad: PageLoad = { agentKey, channel, client, ready };
    pageLoad = thisLoad;

    const address = installAddress(agentKey, channel, options.scriptOrigin ?? DEFAULT_SCRIPT_ORIGIN);
    if (!loaderWasOnPage && !scriptIsOnPage(address)) {
        const script = document.createElement('script');
        script.async = true;
        script.src = address;
        // An ad blocker, a proxy or a visitor offline: the script never arrives, and nothing would ever settle the
        // promise. The failure is said, the dead tag and this load's queued boot are removed, and the page is left
        // free to call loadRonza again (the same key, or another one, since this one never ran).
        script.addEventListener('error', () => {
            script.remove();
            if (pageLoad === thisLoad) pageLoad = undefined;
            forgetQueuedCalls(boot, onReady);
            failLoad(new Error(`[ronza] could not load ${address}`));
        }, { once: true });
        (document.head ?? document.body ?? document.documentElement).appendChild(script);
    }
    return ready;
}

/**
 * Takes a failed load's own calls (its `boot` and its `ready` listener) back out of the queue stub, so a retry is
 * not replayed beside them when a script finally arrives. The page's own queued calls stay where they are.
 */
function forgetQueuedCalls(boot: Record<string, unknown>, readyListener: unknown): void {
    const queue = ronzaWindow().Ronza?.q;
    if (!Array.isArray(queue)) return;
    for (let index = queue.length - 1; index >= 0; index -= 1) {
        const call = queue[index] as ArrayLike<unknown> | undefined;
        if (call && (call[1] === boot || call[2] === readyListener)) queue.splice(index, 1);
    }
}

/**
 * The page's client as soon as `loadRonza` has been called, before the chat is ready; `null` before that and on a
 * server. Its calls are queued until the script arrives, so `getRonza()?.on('error', ...)` right after `loadRonza`
 * hears a chat that could not start (whose `ready` never comes).
 */
export function getRonza(): RonzaClient | null {
    return pageLoad?.client ?? null;
}
