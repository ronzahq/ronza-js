/**
 * Sign-in recipe: an Express app with express-session. Copy this file and mint.ts into your app (drop the `.ts` from
 * the import below if your tsconfig does not allow it). The code block is what you add around it; it is
 * documentation, not run here.
 *
 * express-session keeps whatever your login route stores in `req.session` (https://github.com/expressjs/session#reqsession).
 * This recipe expects your login route to have stored the user as `req.session.user = { id, email, name }`.
 *
 * ```ts
 * import express from 'express';
 * import session from 'express-session';
 * import { ronzaTokenForExpressUser, type ExpressSessionUser } from './ronza/express';
 *
 * declare module 'express-session' {
 *     interface SessionData {
 *         user?: ExpressSessionUser;
 *     }
 * }
 *
 * const app = express();
 * app.use(session({ secret: process.env.SESSION_SECRET!, resave: false, saveUninitialized: false }));
 *
 * app.get('/api/ronza-token', async (req, res, next) => {
 *     // Nobody signed in: an empty answer, so the chat stays anonymous (or signs the visitor out).
 *     if (!req.session.user) return res.status(204).end();
 *     try {
 *         const token = await ronzaTokenForExpressUser(req.session.user, {
 *             secret: process.env.RONZA_CHAT_SIGNING_SECRET!,
 *             agentKey: 'pk_YOUR_PUBLIC_KEY',
 *         });
 *         // A token names one person: never let a cache hand it to another.
 *         res.set('Cache-Control', 'no-store').type('text/plain').send(token);
 *     } catch (error) {
 *         next(error);
 *     }
 * });
 * ```
 *
 * In the browser:
 *
 * ```tsx
 * <RonzaWidget agentKey="pk_YOUR_PUBLIC_KEY" getToken={async () => (await (await fetch('/api/ronza-token')).text()) || null} />
 * // or, with @ronza.ai/web
 * ronza.identify({ token });
 * ```
 */
import { mintRonzaToken, RonzaTokenError, type RonzaTokenOptions } from './mint.ts';

/**
 * The user your login route stored in the session. express-session sets no shape of its own (its TypeScript types let
 * an app declare one on `SessionData`), so this is the shape the recipe asks the app to store.
 */
export interface ExpressSessionUser {
    /** Your database id for the person. A numeric id is written as text. */
    id: string | number;
    email?: string | null;
    name?: string | null;
}

/** A Ronza identity token for the user in an Express session. Throws `RonzaTokenError` when there is no usable id. */
export async function ronzaTokenForExpressUser(user: ExpressSessionUser | null | undefined, options: RonzaTokenOptions): Promise<string> {
    if (!user) {
        throw new RonzaTokenError('No user in the Express session: nobody is signed in, so no Ronza token was signed.');
    }
    // A database id is often a number; anything but a whole number (NaN, 1.5) is not an id anyone can rely on.
    if (typeof user.id === 'number' && !Number.isSafeInteger(user.id)) {
        throw new RonzaTokenError('The session user\'s id is not a whole number, so no Ronza token was signed.');
    }
    const id = typeof user.id === 'number' ? String(user.id) : user.id;
    return mintRonzaToken({ id, email: user.email, name: user.name }, options);
}
