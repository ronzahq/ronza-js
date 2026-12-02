/**
 * Sign-in recipe: Auth.js (NextAuth v5) in a Next.js app. Copy this file and mint.ts into your app (drop the `.ts`
 * from the import below if your tsconfig does not allow it). The code blocks are what you add around it; they are
 * documentation, not run here.
 *
 * Auth.js leaves the user id out of the session unless you add it (https://authjs.dev/guides/extending-the-session).
 * In auth.ts, with the JWT session strategy:
 *
 * ```ts
 * callbacks: {
 *     jwt({ token, user }) {
 *         if (user) token.id = user.id;
 *         return token;
 *     },
 *     session({ session, token }) {
 *         session.user.id = token.id as string;
 *         return session;
 *     },
 * },
 * ```
 *
 * The server route, app/api/ronza-token/route.ts:
 *
 * ```ts
 * import { auth } from '@/auth';
 * import { ronzaTokenForAuthjsUser } from '@/lib/ronza/authjs';
 *
 * export async function GET() {
 *     const session = await auth();
 *     // Nobody signed in: an empty answer, so the chat stays anonymous (or signs the visitor out).
 *     if (!session?.user) return new Response(null, { status: 204 });
 *     const token = await ronzaTokenForAuthjsUser(session.user, {
 *         secret: process.env.RONZA_CHAT_SIGNING_SECRET!,
 *         agentKey: 'pk_YOUR_PUBLIC_KEY',
 *     });
 *     // A token names one person: never let a cache hand it to another.
 *     return new Response(token, { headers: { 'Cache-Control': 'no-store' } });
 * }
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
 * `session.user` as Auth.js types it (the `User` of https://authjs.dev/reference/core/types#user), with only the
 * fields this recipe reads. `id` is there only once the session callback above copies it in.
 */
export interface AuthjsSessionUser {
    id?: string | null;
    name?: string | null;
    email?: string | null;
}

/** A Ronza identity token for the user of an Auth.js session. Throws `RonzaTokenError` when the user has no id. */
export async function ronzaTokenForAuthjsUser(user: AuthjsSessionUser | null | undefined, options: RonzaTokenOptions): Promise<string> {
    if (!user) {
        throw new RonzaTokenError('No Auth.js user: nobody is signed in, so no Ronza token was signed.');
    }
    if (typeof user.id !== 'string' || user.id.trim().length === 0) {
        // The usual cause, named so the developer knows where to look.
        throw new RonzaTokenError('The Auth.js session user has no id, so no Ronza token was signed. Copy the user id into the session in the session callback (authjs.dev/guides/extending-the-session).');
    }
    return mintRonzaToken({ id: user.id, email: user.email, name: user.name }, options);
}
