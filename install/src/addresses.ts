/**
 * Website addresses, as the server reports them for a sighting (`http://localhost:5173`, `https://www.example.com`).
 * Used to tell a load from the project that was just changed apart from a load on a website where the agent was
 * already live.
 */

function parsed(address: string): URL | null {
    try {
        return new URL(address);
    } catch {
        return null;
    }
}

/** True when the two name one website: the same scheme, host and port, whatever the letter case or a closing slash. */
export function sameAddress(first: string, second: string): boolean {
    const firstAddress = parsed(first);
    const secondAddress = parsed(second);
    if (firstAddress === null || secondAddress === null) return first.trim() === second.trim();
    return firstAddress.origin === secondAddress.origin;
}

/**
 * True for an address only a developer's own machine or network can serve: localhost and names under it, names that
 * end in `.test` or `.local` (kept for exactly this use), the loopback addresses (127.0.0.0/8, [::1]), 0.0.0.0, and
 * the private networks 10.0.0.0/8, 172.16.0.0/12 and 192.168.0.0/16. A load from such an address is always the developer's own, never a public website's visitors.
 */
export function isDeveloperMachineAddress(address: string): boolean {
    const host = parsed(address)?.hostname.toLowerCase();
    if (!host) return false;
    if (host === 'localhost' || host === '[::1]' || /\.(localhost|test|local)$/.test(host)) return true;
    const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!parts) return false;
    const [first, second] = [Number(parts[1]), Number(parts[2])];
    return host === '0.0.0.0' || first === 127 || first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}
