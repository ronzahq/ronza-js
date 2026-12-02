/**
 * A stand-in for the script on cdn.ronza.ai, for the tests. It does what the real loader does on arrival (replace
 * `window.Ronza` with its dispatcher, replay what the queue held, in order) and follows the shared contract for the
 * new commands: `on` returns an unsubscribe, `off` removes, and a
 * `ready` listener added after `ready` happened is called at once.
 */
export type LoaderCall = unknown[];

export interface FakeLoader {
    /** Every command the loader received, queued ones first, in order. */
    readonly calls: LoaderCall[];
    emit(name: string, detail: unknown): void;
    listenerCount(name: string): number;
}

interface RonzaWindowForTests {
    Ronza?: ((...args: unknown[]) => unknown) & { q?: ArrayLike<unknown>[] };
}

export function arriveFakeLoader(): FakeLoader {
    const pageWindow = window as unknown as RonzaWindowForTests;
    const queued = pageWindow.Ronza?.q ?? [];
    const calls: LoaderCall[] = [];
    const listeners = new Map<string, Set<(detail: unknown) => void>>();
    let readyDetail: unknown;

    function listenersOf(name: string): Set<(detail: unknown) => void> {
        let found = listeners.get(name);
        if (!found) {
            found = new Set();
            listeners.set(name, found);
        }
        return found;
    }

    function dispatch(command: unknown, ...args: unknown[]): unknown {
        calls.push([command, ...args]);
        if (command === 'on') {
            const [name, listener] = args as [string, (detail: unknown) => void];
            listenersOf(name).add(listener);
            if (name === 'ready' && readyDetail !== undefined) listener(readyDetail);
            return () => listenersOf(name).delete(listener);
        }
        if (command === 'off') {
            const [name, listener] = args as [string, (detail: unknown) => void];
            listenersOf(name).delete(listener);
        }
        return undefined;
    }

    pageWindow.Ronza = dispatch;
    for (const call of queued) dispatch(...(Array.prototype.slice.call(call) as [unknown, ...unknown[]]));

    return {
        calls,
        emit(name, detail) {
            if (name === 'ready') readyDetail = detail;
            for (const listener of [...listenersOf(name)]) listener(detail);
        },
        listenerCount(name) {
            return listenersOf(name).size;
        },
    };
}
