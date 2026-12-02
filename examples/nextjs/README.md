# Example: Next.js (App Router)

The smallest real app that puts a Ronza agent into a Next.js (App Router) app.
It is the code the guide at https://ronza.ai/docs/install/nextjs is trimmed from.

## What it shows

A Next.js app with an app folder, with `@ronza.ai/react`:

- `app/ronza-chat.tsx`: a client component (`'use client'`) with
  `<RonzaWidget />`, its `getToken` and its `context`.
- `app/layout.tsx`: a server layout that renders it once, inside the body,
  after the children. Nothing of the chat runs on the server.
- `app/page.tsx`: rendered on the server for each request, with a button
  that opens the chat through `data-ronza-open` (no code of its own), and
  the last event the chat sent.

## Run it with your agent

The app uses the packages from this repository, not from npm, so build
them first, from the folder that holds `web/` and `react/`:

```sh
pnpm install
pnpm --dir react run build   # builds @ronza.ai/web too
```

Then:

```sh
cd examples/nextjs
NEXT_PUBLIC_RONZA_AGENT_KEY=pk_YOUR_PUBLIC_KEY NEXT_PUBLIC_RONZA_TOKEN_URL=data:, pnpm dev
```

The variables can also go in a `.env.local` file in this folder.

| Variable | |
|---|---|
| `NEXT_PUBLIC_RONZA_AGENT_KEY` | Required. Your agent's public key, `pk_...`, from its install page in Ronza Chat. |
| `NEXT_PUBLIC_RONZA_TOKEN_URL` | Your token route. Default `/api/ronza-token`. |
| `NEXT_PUBLIC_RONZA_SCRIPT_ORIGIN` | Where the chat's script comes from. Default `https://cdn.ronza.ai`. |

Next.js writes `NEXT_PUBLIC_` variables into the page's code when it
builds: only public values belong in them. The agent key is public; the
signing secret of your token route never goes there.

The page asks `NEXT_PUBLIC_RONZA_TOKEN_URL` (default `/api/ronza-token`) for the signed-in
visitor's token when the chat starts. Point it at your own token route
(a sign-in recipe, https://github.com/ronzahq/ronza-js/tree/main/recipes),
or at `data:,`, an address that answers nothing, for an anonymous
visitor. Without either, the request gets an HTML page from the
development server (the app itself, or a 404 page), which is not a
token.

If **Only on my websites** is on for your workspace in Ronza Chat, add the
address the development server prints (for example
`http://localhost:3000`) to the list while you try it.

## Tested on every deploy

Ronza's install-type suite builds this app with its framework's own
production build, from the packages as they are in this repository, and
checks it in Chromium, Firefox and WebKit on every deploy of the chat:
the chat starts, its `data-ronza-open` button opens it, the page context `{ plan: 'Pro', product:
'Mugs' }` reaches the chat, and the visitor is signed in with the token
the page fetched (`getToken`). It runs against a stand-in for the chat and
for your token route, so no account is used. The page is also requested from the Next.js server itself, to prove
the packages render on a server with no error.

## License

MIT. See [LICENSE](./LICENSE).
