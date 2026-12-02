/**
 * The one place the Ronza identity token's claims are written, for the four sign-in recipes beside this file.
 *
 * Copy this file into your app with the recipe for your sign-in provider. It runs on your SERVER only: it needs the
 * workspace's signing secret, which must never reach a browser.
 *
 * The token Ronza accepts: a JWT signed with HS256 and the
 * signing secret, with
 *   - `external_user_id`: your own, stable id for the person (required);
 *   - `attributes`: here only `email` and `name`, when known. Shown to the agent as who it is talking to, never used to
 *     decide what the person may do;
 *   - `aud`: the public key of the agent the token is for (`pk_...`), so every other agent of the workspace refuses it;
 *   - `iat` now and `exp` one hour later, the longest Ronza accepts.
 */
import { SignJWT } from 'jose';

/** Ronza refuses a token that lives longer than an hour (`exp` at most one hour after `iat`). */
export const RONZA_TOKEN_LIFETIME_SECONDS = 60 * 60;

export interface RonzaTokenOptions {
    /** The signing secret from Ronza Chat (the "Signed-in visitors" card on the agent's Chat bubble page). Server only. */
    secret: string;
    /** The agent's public key (`pk_...`), from its install page. The token is then good for this agent only. */
    agentKey: string;
}

/** The person the token is for, as each recipe reads it from its provider. */
export interface RonzaVisitor {
    id: string;
    email?: string | null;
    name?: string | null;
}

/** Thrown instead of signing a token Ronza would refuse, or one for a person nobody can name. */
export class RonzaTokenError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'RonzaTokenError';
    }
}

function isNonBlankText(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Signs a Ronza identity token for one signed-in person. Refuses (throws `RonzaTokenError`) rather than sign a token
 * for a person with no stable id: such a token would merge different people into one visitor.
 */
export async function mintRonzaToken(visitor: RonzaVisitor, { secret, agentKey }: RonzaTokenOptions): Promise<string> {
    if (!isNonBlankText(visitor.id)) {
        throw new RonzaTokenError('The signed-in user has no stable user id, so no Ronza token was signed. Sign a token only for a user your app can name.');
    }
    if (!isNonBlankText(secret)) {
        throw new RonzaTokenError('The Ronza signing secret is missing. Set it on your server from Ronza Chat (the "Signed-in visitors" card on the Chat bubble page).');
    }
    // Without `aud` the token would be good for every agent of the workspace, so the key is required here.
    if (!isNonBlankText(agentKey)) {
        throw new RonzaTokenError('The agent key is missing. Pass the agent\'s public key (pk_...) so the token works for that agent only.');
    }
    // Catches the two values swapped: the secret passed as the key would be written, readable, into every token.
    if (!agentKey.startsWith('pk_')) {
        throw new RonzaTokenError('The agent key must be the agent\'s public key, which starts with pk_.');
    }

    // Only the two attributes Ronza shows the agent; nothing else of the provider's user object is copied.
    const attributes: { email?: string; name?: string } = {};
    if (isNonBlankText(visitor.email)) attributes.email = visitor.email.trim();
    if (isNonBlankText(visitor.name)) attributes.name = visitor.name.trim();

    const issuedAtSeconds = Math.floor(Date.now() / 1000);
    return new SignJWT({ external_user_id: visitor.id, attributes })
        .setProtectedHeader({ alg: 'HS256' })
        .setAudience(agentKey)
        .setIssuedAt(issuedAtSeconds)
        .setExpirationTime(issuedAtSeconds + RONZA_TOKEN_LIFETIME_SECONDS)
        .sign(new TextEncoder().encode(secret));
}
