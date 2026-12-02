import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RonzaTokenError } from './mint.ts';
import { ronzaTokenForSupabaseUser } from './supabase.ts';
import { FROZEN_NOW, FROZEN_NOW_SECONDS, RONZA_CLAIM_NAMES, readToken, TEST_AGENT_KEY, TEST_SECRET } from './read-token.test-support.ts';

const signing = { secret: TEST_SECRET, agentKey: TEST_AGENT_KEY };

/** `data.user` from `supabase.auth.getUser()` after a Google sign-in (supabase.com/docs/guides/auth/users). */
const signedInSupabaseUser = {
    id: '8d0fd2b3-9ca7-4d9e-a95f-9e13dded323e',
    aud: 'authenticated',
    role: 'authenticated',
    email: 'ana@example.com',
    email_confirmed_at: '2026-11-30T09:00:00.000Z',
    phone: '40700000000',
    app_metadata: { provider: 'google', providers: ['google'] },
    user_metadata: {
        full_name: 'Ana Pop',
        name: 'Ana P.',
        avatar_url: 'https://lh3.googleusercontent.com/ana',
        email: 'ana@example.com',
        email_verified: true,
    },
    identities: [],
    created_at: '2026-11-30T09:00:00.000Z',
    updated_at: '2026-12-02T09:00:00.000Z',
};

beforeEach(() => {
    vi.useFakeTimers({ now: FROZEN_NOW });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('ronzaTokenForSupabaseUser', () => {
    it('signs the user: id, email and full name, for this agent (not Supabase\'s own "authenticated" audience), for one hour', async () => {
        const { algorithm, payload } = await readToken(await ronzaTokenForSupabaseUser(signedInSupabaseUser, signing));

        expect(algorithm).toBe('HS256');
        expect(Object.keys(payload).sort()).toEqual(RONZA_CLAIM_NAMES);
        expect(payload.external_user_id).toBe('8d0fd2b3-9ca7-4d9e-a95f-9e13dded323e');
        expect(payload.attributes).toEqual({ email: 'ana@example.com', name: 'Ana Pop' });
        expect(payload.aud).toBe(TEST_AGENT_KEY);
        expect(payload.iat).toBe(FROZEN_NOW_SECONDS);
        expect(payload.exp).toBe(FROZEN_NOW_SECONDS + 3600);
    });

    it('carries nothing else from the user: no role, phone, provider or picture', async () => {
        const serialized = JSON.stringify((await readToken(await ronzaTokenForSupabaseUser(signedInSupabaseUser, signing))).payload);
        for (const strayValue of ['authenticated', '40700000000', 'google', 'googleusercontent']) {
            expect(serialized).not.toContain(strayValue);
        }
    });

    it('falls back to user_metadata.name, and leaves the name out when the metadata has none', async () => {
        const withOnlyName = { ...signedInSupabaseUser, user_metadata: { name: 'Ana P.' } };
        expect((await readToken(await ronzaTokenForSupabaseUser(withOnlyName, signing))).payload.attributes).toEqual({ email: 'ana@example.com', name: 'Ana P.' });

        const emailSignUp = { ...signedInSupabaseUser, user_metadata: {} };
        expect((await readToken(await ronzaTokenForSupabaseUser(emailSignUp, signing))).payload.attributes).toEqual({ email: 'ana@example.com' });
    });

    it('ignores a name in user_metadata that is not text', async () => {
        const oddMetadata = { ...signedInSupabaseUser, user_metadata: { full_name: { first: 'Ana' }, name: 42 } };
        expect((await readToken(await ronzaTokenForSupabaseUser(oddMetadata, signing))).payload.attributes).toEqual({ email: 'ana@example.com' });
    });

    it('refuses a user with no id, and no user at all', async () => {
        await expect(ronzaTokenForSupabaseUser({ ...signedInSupabaseUser, id: '' }, signing)).rejects.toThrow(RonzaTokenError);
        await expect(ronzaTokenForSupabaseUser(null, signing)).rejects.toThrow(RonzaTokenError);
    });
});
