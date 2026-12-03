# @ronza.ai/web

Your Ronza agent on any web page, with typed commands and events.

This package does not contain the chat. It adds the same one line a website
pastes (`<script async src="https://cdn.ronza.ai/w/pk_....js">`) once per
page and calls the script's `window.Ronza(...)` for you, so every fix to the
chat reaches your app without a new release of yours. No runtime
dependency; ESM and CommonJS builds with types.

Guides for each framework: https://ronza.ai/docs/install

## Install

```sh
npm install @ronza.ai/web
```

## Use

```ts
import { loadRonza } from '@ronza.ai/web';

const ronza = await loadRonza({ agentKey: 'pk_YOUR_PUBLIC_KEY' });

ronza.open();
ronza.on('message', (message) => console.log(message.from, message.text));
ronza.context({ plan: 'Pro', cartTotal: 42 });
ronza.identify({ token: await fetchTokenFromYourServer() });
```

`loadRonza` resolves when the chat is ready. Calling it again with the same
key returns the same client. The chat runs one agent per page, so another
key is refused until you call `shutdown()`. If the script cannot be loaded
(an ad blocker, a proxy, no connection), the promise rejects with
`[ronza] could not load <address>` and a later call tries again.

### Options

| Option | |
|---|---|
| `agentKey` | Required. The public key, `pk_...`, from the agent's install page in Ronza Chat. |
| `channel` | `'center'` for Center stage. Left out: the agent as set up in Ronza Chat. |
| `identityToken` | A signed identity token from your server, for a signed-in visitor. |
| `hideLauncher` | Start with the launcher hidden and open the chat from your own button. |
| `theme`, `display` | The same settings as `RonzaSettings` on a pasted install. |
| `scriptOrigin` | Where the script comes from. Default `https://cdn.ronza.ai`. |

### The client

| Method | Does |
|---|---|
| `open()`, `close()`, `toggle()` | Opens or closes the chat. |
| `hide()`, `show()` | Hides or shows the launcher. The conversation stays. |
| `expand()`, `collapse()` | The larger panel and back. |
| `update(settings)` | Changes `theme`, `display` or `identityToken` on the running chat. |
| `identify({ token })` | A fresh identity token, or `{ token: null }` for an anonymous visitor. |
| `reset()` | Sign-out: the chat starts again with a new anonymous visitor. |
| `context(fields \| null)` | Tells the agent about the page, for example `{ plan: 'Pro' }`. `null` clears it. |
| `debug()` | Prints a checklist of the install to the browser's console. See below. |
| `on(event, listener)` | Listens; returns a function that stops listening. |
| `off(event, listener)` | Stops listening. |
| `shutdown()` | Removes the chat from the page. |

Events: `ready`, `open`, `close`, `message` (`{ from, text }`) and `error`
(`{ code, message, reason }`). When the chat could not start, `code` is
`boot_failed` and `reason` says why, as one of the install codes:
`agent_not_found`, `website_not_allowed`, `identity_token_refused`,
`too_many_requests`, `frame_blocked`, `no_answer` or `start_failed`. Each
one is explained at `https://ronza.ai/docs/install/troubleshooting#<reason>`.

### Before the chat is ready

`getRonza()` returns the same client as soon as `loadRonza` has been called.
Its calls are kept until the script has arrived, so you can listen for an
`error` (a chat that could not start never sends `ready`):

```ts
const loading = loadRonza({ agentKey: 'pk_YOUR_PUBLIC_KEY' });
getRonza()?.on('error', (error) => console.warn(error.code, error.message));
```

### When the chat does not appear

Call `debug()`. It works before the chat is ready, and when it never is:

```ts
getRonza()?.debug();
```

The browser's console then shows a checklist: the script's address, the
agent's key, whether the chat's frame answered, and the last error with a
link to its section of the troubleshooting page,
https://ronza.ai/docs/install/troubleshooting. Adding `?ronza_debug=1` to
the page's address does the same without a code change. The output holds no
token, no message text and no page-context values, so you can paste it into
a message to Ronza's support.

### Server rendering

Importing this package touches no browser object. On a server `loadRonza`
returns a promise that never settles and logs nothing, so call it where your
framework runs browser code (an effect, `onMounted`, `ngAfterViewInit`).

## License

MIT
