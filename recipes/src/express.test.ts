import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ronzaTokenForExpressUser } from './express.ts';
import { RonzaTokenError } from './mint.ts';
import { FROZEN_NOW, FROZEN_NOW_SECONDS, RONZA_CLAIM_NAMES, readToken, TEST_AGENT_KEY, TEST_SECRET } from './read-token.test-support.ts';

const signing = { secret: TEST_SECRET, agentKey: TEST_AGENT_KEY };

/** What an app's login route stored in `req.session.user` (express-session leaves the shape to the app). */
const signedInSessionUser = {
    id: 'usr_42',
    email: 'ana@example.com',
    name: 'Ana Pop',
    role: 'admin',
    passwordHash: '$2b$12$should.never.leave.the.server',
};

beforeEach(() => {
    vi.useFakeTimers({ now: FROZEN_NOW });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('ronzaTokenForExpressUser', () => {
    it('signs the session user: id, email and name, for this agent, for one hour', async () => {
        const { algorithm, payload } = await readToken(await ronzaTokenForExpressUser(signedInSessionUser, signing));

        expect(algorithm).toBe('HS256');
        expect(Object.keys(payload).sort()).toEqual(RONZA_CLAIM_NAMES);
        expect(payload.external_user_id).toBe('usr_42');
        expect(payload.attributes).toEqual({ email: 'ana@example.com', name: 'Ana Pop' });
        expect(payload.aud).toBe(TEST_AGENT_KEY);
        expect(payload.iat).toBe(FROZEN_NOW_SECONDS);
        expect(payload.exp).toBe(FROZEN_NOW_SECONDS + 3600);
    });

    it('carries nothing else from the session user: no role, no password hash', async () => {
        const serialized = JSON.stringify((await readToken(await ronzaTokenForExpressUser(signedInSessionUser, signing))).payload);
        expect(serialized).not.toContain('admin');
        expect(serialized).not.toContain('should.never.leave');
    });

    it('writes a numeric database id as text', async () => {
        const { payload } = await readToken(await ronzaTokenForExpressUser({ id: 42, email: 'ana@example.com' }, signing));
        expect(payload.external_user_id).toBe('42');
        expect(payload.attributes).toEqual({ email: 'ana@example.com' });
    });

    it.each([
        ['no user in the session', undefined],
        ['a user with no id', { email: 'ana@example.com' }],
        ['a number that is not a whole id', { id: Number.NaN }],
    ])('refuses %s', async (_label, sessionUser) => {
        await expect(ronzaTokenForExpressUser(sessionUser as never, signing)).rejects.toThrow(RonzaTokenError);
    });
});
