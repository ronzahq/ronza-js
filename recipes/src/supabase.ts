/**
 * Sign-in recipe: Supabase Auth in a Next.js app. Copy this file and mint.ts into your app (drop the `.ts` from the
 * import below if your tsconfig does not allow it). The code blocks are what you add around it; they are
 * documentation, not run here.
 *
 * The server client, utils/supabase/server.ts, as in Supabase's guide
 * (https://supabase.com/docs/guides/auth/server-side/nextjs):
 *
 * ```ts
 * import { createServerClient } from '@supabase/ssr';
 * import { cookies } from 'next/headers';
 *
 * export async function createClient() {
 *     const cookieStore = await cookies();
 *     return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
 *         cookies: {
 *             getAll() {
 *                 return cookieStore.getAll();
 *             },
 *             setAll(cookiesToSet) {
 *                 cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
 *             },
 *         },
 *     });
 * }
 * ```
 *
 * The server route, app/api/ronza-token/route.ts:
 *
 * ```ts
 * import { createClient } from '@/utils/supabase/server';
 * import { ronzaTokenForSupabaseUser } from '@/lib/ronza/supabase';
 *
 * export async function GET() {
 *     const supabase = await createClient();
 *     // getUser asks Supabase Auth, so the user is checked. getSession only reads the cookie: never trust it on a server.
 *     const { data: { user } } = await supabase.auth.getUser();
 *     // Nobody signed in: an empty answer, so the chat stays anonymous (or signs the visitor out).
 *     if (!user) return new Response(null, { status: 204 });
 *     const token = await ronzaTokenForSupabaseUser(user, {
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
 * Supabase's User (`data.user` from `supabase.auth.getUser()`, https://supabase.com/docs/reference/javascript/auth-getuser;
 * fields: https://supabase.com/docs/guides/auth/users), with only the fields this recipe reads.
 */
export interface SupabaseAuthUser {
    id: string;
    email?: string | null;
    /** Filled from the sign-in provider's profile, and editable by the user: used for a display name only. */
    user_metadata?: Record<string, unknown> | null;
}

function textOrNull(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

/** A Ronza identity token for a Supabase user. Throws `RonzaTokenError` when there is no user or it has no id. */
export async function ronzaTokenForSupabaseUser(user: SupabaseAuthUser | null | undefined, options: RonzaTokenOptions): Promise<string> {
    if (!user) {
        throw new RonzaTokenError('No Supabase user: nobody is signed in, so no Ronza token was signed.');
    }
    // OAuth providers (Google, GitHub, ...) write `full_name` and often `name`; an email sign-up writes neither.
    const metadata = user.user_metadata ?? {};
    const displayName = textOrNull(metadata.full_name)?.trim() || textOrNull(metadata.name);
    return mintRonzaToken({ id: user.id, email: user.email, name: displayName }, options);
}
