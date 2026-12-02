'use client';

import { useEffect, useState } from 'react';
import { RonzaWidget, useRonza } from '@ronza.ai/react';

// Next.js writes NEXT_PUBLIC_ variables into the page's code at build time: only public values belong in them.
const agentKey = process.env.NEXT_PUBLIC_RONZA_AGENT_KEY ?? '';
const tokenUrl = process.env.NEXT_PUBLIC_RONZA_TOKEN_URL || '/api/ronza-token';
const scriptOrigin = process.env.NEXT_PUBLIC_RONZA_SCRIPT_ORIGIN || undefined;

/** What this site tells the agent. Outside the component, so it is one object, though the widget compares by value anyway. */
const pageContext = { plan: 'Pro', product: 'Mugs' };

/** The signed-in visitor's token from your server (see recipes/), or `null` when nobody is signed in. */
async function getToken(): Promise<string | null> {
    return (await (await fetch(tokenUrl)).text()) || null;
}

/** The chat, for the server layout: nothing of it runs on the server. */
export function RonzaChat() {
    return <RonzaWidget agentKey={agentKey} getToken={getToken} context={pageContext} scriptOrigin={scriptOrigin} />;
}

/** The last thing the chat said happened, from its events. */
export function LastChatEvent() {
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
