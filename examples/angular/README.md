# Example: Angular

The smallest real app that puts a Ronza agent into a Angular app.
It is the code the guide at https://ronza.ai/docs/install/angular is trimmed from.

## What it shows

An Angular app with standalone components, with `@ronza.ai/web`:

- `src/app/ronza.service.ts`: loads the chat once, with the visitor's token
  fetched first and handed over with `identify`, sets `context`, and keeps
  the last event the chat sent.
- `src/app/app.ts`: starts the service in `afterNextRender`, which runs only
  in the browser, and has a button that opens the chat through
  `data-ronza-open` (no code of its own).

## Run it with your agent

The app uses the packages from this repository, not from npm, so build
them first, from the folder that holds `web/` and `react/`:

```sh
pnpm install
pnpm --dir react run build   # builds @ronza.ai/web too
```

Then:

This app has a lockfile of its own (`pnpm-lock.yaml` in this folder), so
it is installed on its own:

```sh
cd examples/angular
pnpm install --frozen-lockfile --ignore-workspace
```

Then set your key in `angular.json`, under the build's options, `define`:
`"RONZA_AGENT_KEY": "'pk_YOUR_PUBLIC_KEY'"`, and for an anonymous visitor
`"RONZA_TOKEN_URL": "'data:,'"`. Then:

```sh
pnpm start
```

Or build with the values on the command line:

```sh
pnpm ng build --define "RONZA_AGENT_KEY='pk_YOUR_PUBLIC_KEY'" --define "RONZA_TOKEN_URL='data:,'"
```

Angular has no build-time environment variables, so the values are put
into the code when the app builds, with `define` (`src/ronza-settings.ts`
reads them):

| Name | |
|---|---|
| `RONZA_AGENT_KEY` | Required. Your agent's public key, `pk_...`, from its install page in Ronza Chat. |
| `RONZA_TOKEN_URL` | Your token route. `/api/ronza-token` in `angular.json`. |
| `RONZA_SCRIPT_ORIGIN` | Where the chat's script comes from. `undefined` is `https://cdn.ronza.ai`. |

Only public values belong there: they end up in the page.

The page asks `RONZA_TOKEN_URL` (default `/api/ronza-token`) for the signed-in
visitor's token when the chat starts. Point it at your own token route
(a sign-in recipe, https://github.com/ronzahq/ronza-js/tree/main/recipes),
or at `data:,`, an address that answers nothing, for an anonymous
visitor. Without either, the request gets an HTML page from the
development server (the app itself, or a 404 page), which is not a
token.

If **Only on my websites** is on for your workspace in Ronza Chat, add the
address the development server prints (for example
`http://localhost:4200`) to the list while you try it.

## Tested on every deploy

Ronza's install-type suite builds this app with its framework's own
production build, from the packages as they are in this repository, and
checks it in Chromium, Firefox and WebKit on every deploy of the chat:
the chat starts, its `data-ronza-open` button opens it, the page context `{ plan: 'Pro', product:
'Mugs' }` reaches the chat, and the visitor is signed in with the token
the page fetched (`identify`). It runs against a stand-in for the chat and
for your token route, so no account is used.

## License

MIT. See [LICENSE](./LICENSE).
