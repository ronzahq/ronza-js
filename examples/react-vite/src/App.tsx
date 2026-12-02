import { useEffect, useState } from 'react';
import { RonzaWidget, useRonza } from '@ronza.ai/react';

const agentKey = import.meta.env.VITE_RONZA_AGENT_KEY;
const tokenUrl = import.meta.env.VITE_RONZA_TOKEN_URL || '/api/ronza-token';
const scriptOrigin = import.meta.env.VITE_RONZA_SCRIPT_ORIGIN || undefined;

/** What this page tells the agent. Outside the component, so it is one object, though the widget compares by value anyway. */
const pageContext = { plan: 'Pro', product: 'Mugs' };

/** The signed-in visitor's token from your server (see recipes/), or `null` when nobody is signed in. */
async function getToken(): Promise<string | null> {
    return (await (await fetch(tokenUrl)).text()) || null;
}

export function App() {
    return (
        <main>
            <h1>Acme Coffee</h1>
            <p>The Pro mug: 350 ml, stoneware, dishwasher safe.</p>
            <AskButton />
            <LastChatEvent />
            <RonzaWidget agentKey={agentKey} getToken={getToken} context={pageContext} scriptOrigin={scriptOrigin} />
        </main>
    );
}

/** The page's own button: opens the chat with the package's `open()`, once the chat is ready. */
function AskButton() {
    const ronza = useRonza();

    function openChat() {
        ronza?.open();
    }

    return (
        <button type="button" disabled={!ronza} onClick={openChat}>
            Ask about this mug
        </button>
    );
}

/** The last thing the chat said happened, from its events. */
function LastChatEvent() {
    const ronza = useRonza();
    const [lastEvent, setLastEvent] = useState('none yet');

    useEffect(function listenToTheChat() {
        if (!ronza) return undefined;
        const stopListening = [
            // Added after the chat is ready, so it is called at once.
            ronza.on('ready', function onReady() {
                setLastEvent('ready');
            }),
            ronza.on('open', function onOpen() {
                setLastEvent('open');
            }),
            ronza.on('close', function onClose() {
                setLastEvent('close');
            }),
            ronza.on('message', function onMessage(message) {
                setLastEvent(`message from ${message.from}: ${message.text}`);
            }),
        ];
        return function stopAll() {
            for (const stop of stopListening) stop();
        };
    }, [ronza]);

    return (
        <p>
            Last chat event: <output data-testid="last-event">{lastEvent}</output>
        </p>
    );
}
