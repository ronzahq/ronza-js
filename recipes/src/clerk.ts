/**
 * Sign-in recipe: Clerk in a Next.js app. Copy this file and mint.ts into your app (drop the `.ts` from the import
 * below if your tsconfig does not allow it). The code blocks are what you add around it; they are documentation, not
 * run here.
 *
 * The server route, app/api/ronza-token/route.ts (`currentUser()`: https://clerk.com/docs/references/nextjs/current-user):
 *
 * ```ts
 * import { currentUser } from '@clerk/nextjs/server';
 * import { ronzaTokenForClerkUser } from '@/lib/ronza/clerk';
 *
 * export async function GET() {
 *     const user = await currentUser();
 *     // Nobody signed in: an empty answer, so the chat stays anonymous (or signs the visitor out).
 *     if (!user) return new Response(null, { status: 204 });
 *     const token = await ronzaTokenForClerkUser(user, {
 *         secret: process.env.RONZA_CHAT_SIGNING_SECRET!,
 *         agentKey: 'pk_YOUR_PUBLIC_KEY',
 *     });
 *     // A token names one person: never let a cache hand it to another.
 *     return new Response(token, { headers: { 'Cache-Control': 'no-store' } });
 * }
 * ```
 *
 * The route must not be public in your Clerk middleware, so `currentUser()` sees the session.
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
 * Clerk's Backend User, with only the fields this recipe reads
 * (https://clerk.com/docs/reference/backend/types/backend-user). The email is found through `primaryEmailAddressId`
 * rather than the `primaryEmailAddress` getter, so a plain copy of the user (JSON) works too.
 */
export interface ClerkBackendUser {
    id: string;
    firstName: string | null;
    lastName: string | null;
    primaryEmailAddressId: string | null;
    emailAddresses: ReadonlyArray<{ id: string; emailAddress: string }>;
}

/** A Ronza identity token for a Clerk user. Throws `RonzaTokenError` when there is no user or it has no id. */
export async function ronzaTokenForClerkUser(user: ClerkBackendUser | null | undefined, options: RonzaTokenOptions): Promise<string> {
    if (!user) {
        throw new RonzaTokenError('No Clerk user: nobody is signed in, so no Ronza token was signed.');
    }
    // Only the primary address: another of the user's addresses may be old or unverified.
    const primaryEmail = user.emailAddresses.find((address) => address.id === user.primaryEmailAddressId)?.emailAddress ?? null;
    // The same as Clerk's `fullName` getter: the parts it has, joined.
    const fullName = [user.firstName, user.lastName].filter((part) => typeof part === 'string' && part.trim().length > 0).join(' ');
    return mintRonzaToken({ id: user.id, email: primaryEmail, name: fullName }, options);
}
