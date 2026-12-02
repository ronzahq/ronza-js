# Sign-in recipes

Tell your Ronza agent who is signed in to your app. Your server signs a
short-lived Ronza identity token for the signed-in user, and your page hands
it to the chat.

This folder is not an npm package. Copy two files into your app: `src/mint.ts`
(which writes the token, the same for every provider) and the one for your
sign-in provider. Each needs only [`jose`](https://www.npmjs.com/package/jose)
(`npm install jose`).

| Your sign-in | Copy | Function |
|---|---|---|
| Auth.js (NextAuth) | `src/authjs.ts` | `ronzaTokenForAuthjsUser(session.user, { secret, agentKey })` |
| Clerk | `src/clerk.ts` | `ronzaTokenForClerkUser(await currentUser(), { secret, agentKey })` |
| Supabase | `src/supabase.ts` | `ronzaTokenForSupabaseUser(user, { secret, agentKey })` |
| Express with express-session | `src/express.ts` | `ronzaTokenForExpressUser(req.session.user, { secret, agentKey })` |

The files import `./mint.ts`. If your tsconfig does not allow imports that end
in `.ts`, change it to `./mint`.

## What the token says

- `external_user_id`: the provider's stable id for the user.
- `attributes`: the user's `email` and `name`, when known. Nothing else from
  the provider's user object is copied.
- `aud`: your agent's public key (`pk_...`). Every other agent of your
  workspace refuses the token.
- `iat` now, `exp` one hour later (the longest Ronza accepts). HS256.

A user with no stable id gets no token: the function throws `RonzaTokenError`.

## The signing secret

In Ronza Chat, open the agent's **Chat bubble** page and its **Signed-in
visitors** card. Put the secret in your server's environment (the examples
read `RONZA_CHAT_SIGNING_SECRET`).

It is a server secret. Never send it to a browser, never put it in client
code, and never in an environment variable your framework exposes to the
page (such as `NEXT_PUBLIC_...`).

The agent key (`pk_...`) is public: it is on the agent's install page.

## Auth.js (NextAuth)

1. Auth.js leaves the user id out of the session. Add it in your `auth.ts`
   callbacks (the code is at the top of `src/authjs.ts`).
2. Add the route `app/api/ronza-token/route.ts` from the top of
   `src/authjs.ts`. It calls `auth()`, answers `204` with no body when nobody
   is signed in, and the token otherwise.

## Clerk

Add the route `app/api/ronza-token/route.ts` from the top of `src/clerk.ts`.
It calls `currentUser()` from `@clerk/nextjs/server`. The token carries the
user's primary email address and first and last name.

## Supabase

Add the Supabase server client (`utils/supabase/server.ts`, as in Supabase's
Next.js guide) and the route `app/api/ronza-token/route.ts`, both at the top
of `src/supabase.ts`. The route reads the user with `supabase.auth.getUser()`,
which asks Supabase Auth. `getSession()` only reads the cookie, so never trust
it on a server. The name comes from `user_metadata.full_name` (or `name`),
which a sign-in with Google or GitHub fills in.

## Express

Your login route stores the user in the session as
`req.session.user = { id, email, name }`. Add the route `/api/ronza-token`
from the top of `src/express.ts`. A numeric id is written as text.

## In the browser

React, with `@ronza.ai/react`:

```tsx
<RonzaWidget
    agentKey="pk_YOUR_PUBLIC_KEY"
    getToken={async () => (await (await fetch('/api/ronza-token')).text()) || null}
/>
```

The `|| null` matters: the route answers an empty body when nobody is signed
in, and `getToken` must then return `null`, not an empty text.

Any other app, with `@ronza.ai/web`:

```ts
const token = await (await fetch('/api/ronza-token')).text();
if (token) ronza.identify({ token });
```

## Sign-out

When the user signs out of your app, the chat must forget them, so the next
person on this browser does not see their chats:

- With `<RonzaWidget>`, nothing to add: once `getToken` returns `null` after
  a token, the component calls `reset` for you.
- Otherwise call `ronza.reset()` (or `window.Ronza('reset')`) in your sign-out
  handler.

## How these files are tested

The tests in `src/*.test.ts` run each function with a user object shaped as
its provider documents it, and check the claims, the agent, the hour, that no
other provider field gets into the token, and the refusal of a user with no
id. Ronza's platform also checks every recipe's token with its own verifier.

The route and client code at the top of each file is documentation: it is
not run here. No Auth.js, Clerk, Supabase or Express package is installed,
and no account at any of them is used.

## License

MIT. See [LICENSE](./LICENSE).
