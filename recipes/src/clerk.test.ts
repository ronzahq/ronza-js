import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ronzaTokenForClerkUser } from './clerk.ts';
import { RonzaTokenError } from './mint.ts';
import { FROZEN_NOW, FROZEN_NOW_SECONDS, RONZA_CLAIM_NAMES, readToken, TEST_AGENT_KEY, TEST_SECRET } from './read-token.test-support.ts';

const signing = { secret: TEST_SECRET, agentKey: TEST_AGENT_KEY };

/** A Backend User as `currentUser()` returns it (clerk.com/docs/reference/backend/types/backend-user), trimmed. */
const signedInClerkUser = {
    id: 'user_2abcDEFghiJKLmnoPQRstuVWxyz',
    username: 'anapop',
    firstName: 'Ana',
    lastName: 'Pop',
    imageUrl: 'https://img.clerk.com/ana.png',
    primaryEmailAddressId: 'idn_primary',
    emailAddresses: [
        { id: 'idn_old', emailAddress: 'ana.old@example.com' },
        { id: 'idn_primary', emailAddress: 'ana@example.com' },
    ],
    phoneNumbers: [{ id: 'idn_phone', phoneNumber: '+40700000000' }],
    publicMetadata: { plan: 'pro' },
    privateMetadata: { stripeCustomerId: 'cus_private_should_not_leak' },
    unsafeMetadata: {},
    lastSignInAt: 1764669600000,
};

beforeEach(() => {
    vi.useFakeTimers({ now: FROZEN_NOW });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('ronzaTokenForClerkUser', () => {
    it('signs the user: id, primary email and full name, for this agent, for one hour', async () => {
        const { algorithm, payload } = await readToken(await ronzaTokenForClerkUser(signedInClerkUser, signing));

        expect(algorithm).toBe('HS256');
        expect(Object.keys(payload).sort()).toEqual(RONZA_CLAIM_NAMES);
        expect(payload.external_user_id).toBe('user_2abcDEFghiJKLmnoPQRstuVWxyz');
        expect(payload.attributes).toEqual({ email: 'ana@example.com', name: 'Ana Pop' });
        expect(payload.aud).toBe(TEST_AGENT_KEY);
        expect(payload.iat).toBe(FROZEN_NOW_SECONDS);
        expect(payload.exp).toBe(FROZEN_NOW_SECONDS + 3600);
    });

    it('carries nothing else from the user: no metadata, phone, username or picture', async () => {
        const serialized = JSON.stringify((await readToken(await ronzaTokenForClerkUser(signedInClerkUser, signing))).payload);
        for (const strayValue of ['cus_private_should_not_leak', 'pro', '+40700000000', 'anapop', 'img.clerk.com', 'ana.old@example.com']) {
            expect(serialized).not.toContain(strayValue);
        }
    });

    it('uses only the parts of the name it has, and no email when none is primary', async () => {
        const firstNameOnly = { ...signedInClerkUser, lastName: null, primaryEmailAddressId: null };
        expect((await readToken(await ronzaTokenForClerkUser(firstNameOnly, signing))).payload.attributes).toEqual({ name: 'Ana' });

        const noNameNoEmail = { ...signedInClerkUser, firstName: null, lastName: null, emailAddresses: [], primaryEmailAddressId: 'idn_gone' };
        expect((await readToken(await ronzaTokenForClerkUser(noNameNoEmail, signing))).payload.attributes).toEqual({});
    });

    it('refuses a user with no id, and no user at all', async () => {
        await expect(ronzaTokenForClerkUser({ ...signedInClerkUser, id: '' }, signing)).rejects.toThrow(RonzaTokenError);
        await expect(ronzaTokenForClerkUser(null, signing)).rejects.toThrow(RonzaTokenError);
    });
});
