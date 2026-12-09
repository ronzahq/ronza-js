import { describe, expect, it } from 'vitest';
import { isPassing, secondsOfRetryAfter } from './http.ts';

describe('a Retry-After header', () => {
    it('is a number of seconds, or a date', () => {
        expect(secondsOfRetryAfter('7')).toBe(7);
        expect(secondsOfRetryAfter(' 120 ')).toBe(120);
        const now = Date.parse('2026-01-01T10:00:00Z');
        expect(secondsOfRetryAfter('Thu, 01 Jan 2026 10:00:30 GMT', now)).toBe(30);
        expect(secondsOfRetryAfter('Thu, 01 Jan 2026 09:00:00 GMT', now)).toBe(0);
    });

    it('is nothing when it is absent or not readable', () => {
        expect(secondsOfRetryAfter(undefined)).toBeNull();
        expect(secondsOfRetryAfter('soon')).toBeNull();
        expect(secondsOfRetryAfter('-5')).toBeNull();
    });
});

describe('an answer worth asking again for', () => {
    it('is "too many requests" or an error of the server\'s own, and no other', () => {
        for (const status of [429, 500, 502, 503, 504, 599]) expect(isPassing(status)).toBe(true);
        for (const status of [200, 400, 401, 403, 404, 409, 428]) expect(isPassing(status)).toBe(false);
    });
});
