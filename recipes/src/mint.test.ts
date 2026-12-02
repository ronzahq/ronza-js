import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mintRonzaToken, RONZA_TOKEN_LIFETIME_SECONDS, RonzaTokenError } from './mint.ts';
import { FROZEN_NOW, FROZEN_NOW_SECONDS, RONZA_CLAIM_NAMES, readToken, TEST_AGENT_KEY, TEST_SECRET } from './read-token.test-support.ts';

const signing = { secret: TEST_SECRET, agentKey: TEST_AGENT_KEY };

beforeEach(() => {
    vi.useFakeTimers({ now: FROZEN_NOW });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('mintRonzaToken', () => {
    it('signs the Ronza claims with HS256: the id, email and name, the agent, now, and one hour', async () => {
        const token = await mintRonzaToken({ id: 'user_123', email: 'ana@example.com', name: 'Ana Pop' }, signing);
        const { algorithm, payload } = await readToken(token);

        expect(algorithm).toBe('HS256');
        expect(Object.keys(payload).sort()).toEqual(RONZA_CLAIM_NAMES);
        expect(payload.external_user_id).toBe('user_123');
        expect(payload.attributes).toEqual({ email: 'ana@example.com', name: 'Ana Pop' });
        expect(payload.aud).toBe(TEST_AGENT_KEY);
        expect(payload.iat).toBe(FROZEN_NOW_SECONDS);
        expect(payload.exp).toBe(FROZEN_NOW_SECONDS + 3600);
        expect(RONZA_TOKEN_LIFETIME_SECONDS).toBe(3600);
    });

    it('leaves out an email or a name that is not known', async () => {
        const onlyEmail = await readToken(await mintRonzaToken({ id: 'u1', email: 'ana@example.com', name: null }, signing));
        expect(onlyEmail.payload.attributes).toEqual({ email: 'ana@example.com' });

        const nothingKnown = await readToken(await mintRonzaToken({ id: 'u2', email: '', name: '   ' }, signing));
        expect(nothingKnown.payload.attributes).toEqual({});
    });

    it.each([
        ['undefined', undefined],
        ['null', null],
        ['empty', ''],
        ['blank', '   '],
    ])('refuses to sign for a user whose id is %s', async (_label, missingId) => {
        await expect(mintRonzaToken({ id: missingId as unknown as string }, signing)).rejects.toThrow(RonzaTokenError);
        await expect(mintRonzaToken({ id: missingId as unknown as string }, signing)).rejects.toThrow(/stable user id/);
    });

    it('refuses to sign without the signing secret', async () => {
        await expect(mintRonzaToken({ id: 'u1' }, { secret: '', agentKey: TEST_AGENT_KEY })).rejects.toThrow(/signing secret/);
        await expect(mintRonzaToken({ id: 'u1' }, { secret: undefined as unknown as string, agentKey: TEST_AGENT_KEY })).rejects.toThrow(/signing secret/);
    });

    it('refuses to sign without the agent key, since a token with no agent would be good for every agent', async () => {
        await expect(mintRonzaToken({ id: 'u1' }, { secret: TEST_SECRET, agentKey: '' })).rejects.toThrow(/agent key/);
    });

    it('refuses an agent key that is not a public key (the signing secret passed by mistake, say)', async () => {
        await expect(mintRonzaToken({ id: 'u1' }, { secret: TEST_SECRET, agentKey: TEST_SECRET })).rejects.toThrow(/pk_/);
    });

    it('signs with the secret it is given: another secret cannot check the token', async () => {
        const token = await mintRonzaToken({ id: 'u1' }, signing);
        await expect(readToken(token, 'another-workspace-secret')).rejects.toThrow();
    });
});
