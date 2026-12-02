# Example: React with Vite

The smallest real app that puts a Ronza agent into a React with Vite app.
It is the code the guide at https://ronza.ai/docs/install/react is trimmed from.

## What it shows

A React 18 app built with Vite, in Strict Mode, with `@ronza.ai/react`:

- `<RonzaWidget />` once, at the root of the app (`src/App.tsx`).
- `getToken`, which asks your server for the signed-in visitor's token.
- `context`, what the page tells the agent.
- A button of the page's own that opens the chat with `useRonza()?.open()`,
  and the last event the chat sent (`ready`, `open`, `close`, `message`).

Strict Mode mounts the widget twice in development: the script still loads
once and the chat starts once.

## Run it with your agent

The app uses the packages from this repository, not from npm, so build
them first, from the folder that holds `web/` and `react/`:

```sh
pnpm install
pnpm --dir react run build   # builds @ronza.ai/web too
```

Then:

```sh
cd examples/react-vite
VITE_RONZA_AGENT_KEY=pk_YOUR_PUBLIC_KEY VITE_RONZA_TOKEN_URL=data:, pnpm dev
```

The variables can also go in a `.env.local` file in this folder.

| Variable | |
|---|---|
| `VITE_RONZA_AGENT_KEY` | Required. Your agent's public key, `pk_...`, from its install page in Ronza Chat. |
| `VITE_RONZA_TOKEN_URL` | Your token route. Default `/api/ronza-token`. |
| `VITE_RONZA_SCRIPT_ORIGIN` | Where the chat's script comes from. Default `https://cdn.ronza.ai`. |

The page asks `VITE_RONZA_TOKEN_URL` (default `/api/ronza-token`) for the signed-in
visitor's token when the chat starts. Point it at your own token route
(a sign-in recipe, https://github.com/ronzahq/ronza-js/tree/main/recipes),
or at `data:,`, an address that answers nothing, for an anonymous
visitor. Without either, the request gets an HTML page from the
development server (the app itself, or a 404 page), which is not a
token.

If **Only on my websites** is on for your workspace in Ronza Chat, add the
address the development server prints (for example
`http://localhost:5173`) to the list while you try it.

## Tested on every deploy

Ronza's install-type suite builds this app with its framework's own
production build, from the packages as they are in this repository, and
checks it in Chromium, Firefox and WebKit on every deploy of the chat:
the chat starts, its button opens it with `open()`, the page context `{ plan: 'Pro', product:
'Mugs' }` reaches the chat, and the visitor is signed in with the token
the page fetched (`getToken`). It runs against a stand-in for the chat and
for your token route, so no account is used. The same app is also built in development mode, where Strict Mode
mounts it twice, to prove the double mount starts one chat.

## License

MIT. See [LICENSE](./LICENSE).
