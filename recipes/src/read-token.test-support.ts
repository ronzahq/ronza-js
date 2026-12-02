import { decodeProtectedHeader, jwtVerify, type JWTPayload } from 'jose';

/** The fixed clock the recipe tests run at, so `iat` and `exp` can be compared exactly. */
export const FROZEN_NOW = new Date('2026-12-02T10:00:00.000Z');
export const FROZEN_NOW_SECONDS = Math.floor(FROZEN_NOW.getTime() / 1000);

export const TEST_SECRET = 'whsec_test_recipes_0123456789abcdef0123456789abcdef';
export const TEST_AGENT_KEY = 'pk_test_recipes_agent';

/** The claims every recipe token must have, and nothing more: a stray provider field would show up here. */
export const RONZA_CLAIM_NAMES = ['attributes', 'aud', 'exp', 'external_user_id', 'iat'];

/**
 * Checks the signature with the same secret (HS256 only), so a test reads only a token Ronza would also be able to
 * check. Ronza's own verifier is run against these recipes in Ronza's test suite, on every release; this package
 * stays independent of it.
 */
export async function readToken(token: string, secret: string = TEST_SECRET): Promise<{ algorithm: string | undefined; payload: JWTPayload }> {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), { algorithms: ['HS256'] });
    return { algorithm: decodeProtectedHeader(token).alg, payload };
}
