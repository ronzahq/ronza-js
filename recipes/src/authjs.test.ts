import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ronzaTokenForAuthjsUser } from './authjs.ts';
import { RonzaTokenError } from './mint.ts';
import { FROZEN_NOW, FROZEN_NOW_SECONDS, RONZA_CLAIM_NAMES, readToken, TEST_AGENT_KEY, TEST_SECRET } from './read-token.test-support.ts';

const signing = { secret: TEST_SECRET, agentKey: TEST_AGENT_KEY };

/** What `(await auth()).user` holds once the session callback copies the id in (authjs.dev/guides/extending-the-session). */
const signedInAuthjsUser = {
    id: 'clx9a2b3c0000qwerty123456',
    name: 'Ana Pop',
    email: 'ana@example.com',
    image: 'https://avatars.example.com/ana.png',
};

beforeEach(() => {
    vi.useFakeTimers({ now: FROZEN_NOW });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('ronzaTokenForAuthjsUser', () => {
    it('signs the session user: id, email and name, for this agent, for one hour', async () => {
        const { algorithm, payload } = await readToken(await ronzaTokenForAuthjsUser(signedInAuthjsUser, signing));

        expect(algorithm).toBe('HS256');
        expect(Object.keys(payload).sort()).toEqual(RONZA_CLAIM_NAMES);
        expect(payload.external_user_id).toBe('clx9a2b3c0000qwerty123456');
        expect(payload.attributes).toEqual({ email: 'ana@example.com', name: 'Ana Pop' });
        expect(payload.aud).toBe(TEST_AGENT_KEY);
        expect(payload.iat).toBe(FROZEN_NOW_SECONDS);
        expect(payload.exp).toBe(FROZEN_NOW_SECONDS + 3600);
    });

    it('carries nothing else from the session user (no image)', async () => {
        const token = await ronzaTokenForAuthjsUser(signedInAuthjsUser, signing);
        const { payload } = await readToken(token);
        expect(JSON.stringify(payload)).not.toContain('avatars.example.com');
    });

    it('leaves out a name and an email Auth.js has as null', async () => {
        const userWithNulls = { id: 'u1', name: null, email: null, image: null };
        const { payload } = await readToken(await ronzaTokenForAuthjsUser(userWithNulls, signing));
        expect(payload.attributes).toEqual({});
    });

    it('refuses a session user with no id: Auth.js leaves it out unless the session callback adds it', async () => {
        const userWithoutId = { name: 'Ana Pop', email: 'ana@example.com', image: null };
        await expect(ronzaTokenForAuthjsUser(userWithoutId, signing)).rejects.toThrow(RonzaTokenError);
        await expect(ronzaTokenForAuthjsUser(userWithoutId, signing)).rejects.toThrow(/session callback/);
    });

    it('refuses when nobody is signed in', async () => {
        await expect(ronzaTokenForAuthjsUser(null, signing)).rejects.toThrow(RonzaTokenError);
        await expect(ronzaTokenForAuthjsUser(undefined, signing)).rejects.toThrow(RonzaTokenError);
    });
});
