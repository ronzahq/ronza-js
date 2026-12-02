# Ronza for web apps

Two small packages that put your Ronza agent into a web app you build:

| Package | For |
|---|---|
| [`@ronza.ai/web`](./web) | Any web page or framework: `loadRonza()` and a typed client |
| [`@ronza.ai/react`](./react) | React 18 and 19: `<RonzaWidget />` and `useRonza()` |

They do not contain the chat. They add the same one line a website pastes
(`<script async src="https://cdn.ronza.ai/w/pk_....js">`) and give you typed
access to it, so every fix to the chat reaches your app without a new
release of yours. Neither has a runtime dependency of its own, and both are
safe to import in server-rendered apps.

Step-by-step guides for each framework: https://ronza.ai/docs/install

## Install

```sh
npm install @ronza.ai/web
# or, in a React app
npm install @ronza.ai/react
```

Your agent's public key (`pk_...`) is on its install page in Ronza Chat.

## Any web app

```ts
import { loadRonza } from '@ronza.ai/web';

const ronza = await loadRonza({ agentKey: 'pk_YOUR_PUBLIC_KEY' });

document.querySelector('#help')?.addEventListener('click', () => ronza.open());
ronza.on('message', (message) => console.log(message.from, message.text));
ronza.context({ plan: 'Pro', product: 'Mugs' });
ronza.identify({ token: await fetchTokenFromYourServer() });
```

## React

```tsx
import { RonzaWidget, useRonza } from '@ronza.ai/react';

export function App() {
    return <RonzaWidget agentKey="pk_YOUR_PUBLIC_KEY" getToken={fetchTokenFromYourServer} context={{ plan: 'Pro' }} />;
}

export function HelpButton() {
    const ronza = useRonza(); // null until the chat is ready
    return <button disabled={!ronza} onClick={() => ronza?.open()}>Ask us</button>;
}
```

## Working on the packages

This repository installs and builds on its own, with [pnpm](https://pnpm.io) 9:

```sh
pnpm install
pnpm build       # @ronza.ai/web, then @ronza.ai/react
pnpm typecheck
pnpm test        # every package's tests
```

`recipes/` holds the sign-in recipes (Auth.js, Clerk, Supabase, Express): files to copy into your app, not a
package. `examples/` holds one small app per framework; the Angular one installs on its own
(`cd examples/angular && pnpm install --ignore-workspace`).

## License

MIT. See [LICENSE](./LICENSE).
