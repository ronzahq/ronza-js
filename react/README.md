# @ronza.ai/react

Your Ronza agent in a React app (React 18 or 19): `<RonzaWidget />` and
`useRonza()`. Built on [`@ronza.ai/web`](https://www.npmjs.com/package/@ronza.ai/web),
which loads the chat from cdn.ronza.ai, so every fix to the chat reaches your
app without a new release of yours.

Guides for each framework: https://ronza.ai/docs/install

## Install

```sh
npm install @ronza.ai/react
```

## Use

```tsx
import { RonzaWidget, useRonza } from '@ronza.ai/react';

export function App() {
    return (
        <>
            <RonzaWidget
                agentKey="pk_YOUR_PUBLIC_KEY"
                getToken={async () => fetchTokenFromYourServer()}
                context={{ plan: 'Pro' }}
            />
            <HelpButton />
        </>
    );
}

function HelpButton() {
    const ronza = useRonza(); // null until the chat is ready
    return <button disabled={!ronza} onClick={() => ronza?.open()}>Ask us</button>;
}
```

### `<RonzaWidget />`

Renders nothing itself. Put it once in your app, for example in the layout.

| Prop | |
|---|---|
| `agentKey` | Required. The public key, `pk_...`, from the agent's install page in Ronza Chat. |
| `getToken` | Returns an identity token from your server for the signed-in user, or `null` when nobody is signed in (an empty or blank string counts as `null`). Called once at start, and again when the chat reports the error `identity_refused` (the signed-in session can no longer be renewed); the fresh token is handed over with `identify`. A `boot_failed` error is not retried with a new token: a token refused at start is a setup error to fix on your server. When it returns no token after a token (your user signed out), the chat is reset to an anonymous visitor. |
| `context` | What the page tells the agent, for example `{ plan: 'Pro' }`. Sent when the widget starts and again whenever it changes by value; removing it clears it, and a widget with no `context` (another route's, say) clears what an earlier one set. |
| `channel` | `'center'` for Center stage. |
| `hideLauncher` | Keep the launcher hidden and open the chat from your own button. |
| `theme`, `display`, `scriptOrigin` | As in `@ronza.ai/web`. |

`agentKey`, `channel`, `theme` and `display` are read when the widget first
mounts. Change the theme later with `useRonza()?.update({ theme })`.

Unmounting the widget hides the launcher and keeps the conversation, so a
route change does not end the chat. It is safe under Strict Mode: the double
mount loads the script once, starts the chat once and calls `getToken` once.

### `useRonza()`

The typed client from `@ronza.ai/web` (`open`, `close`, `on`, `context`,
`identify`, `reset` and the rest) once the chat is ready, and `null` before
that and on the server. It works in any component, inside or outside the
widget's part of the tree.

### Server rendering

Safe in server-rendered apps (Next.js and others): nothing runs on the server
and `useRonza()` is `null` there. The package is marked `'use client'`, so in
the Next.js App Router a server layout can render `<RonzaWidget />` directly;
`useRonza()` belongs in client components, like any hook.

## License

MIT
