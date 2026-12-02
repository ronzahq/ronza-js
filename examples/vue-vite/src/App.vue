<script setup lang="ts">
import { onMounted, ref, shallowRef } from 'vue';
import { getRonza, loadRonza, type RonzaClient } from '@ronza.ai/web';

const agentKey = import.meta.env.VITE_RONZA_AGENT_KEY;
const tokenUrl = import.meta.env.VITE_RONZA_TOKEN_URL || '/api/ronza-token';
const scriptOrigin = import.meta.env.VITE_RONZA_SCRIPT_ORIGIN || undefined;

/** The chat's client once it is ready; the button waits for it. */
const ronza = shallowRef<RonzaClient | null>(null);
const lastEvent = ref('none yet');

/** The signed-in visitor's token from your server (see recipes/): empty when nobody is signed in. */
async function fetchVisitorToken(): Promise<string> {
    return (await fetch(tokenUrl)).text();
}

// onMounted runs only in the browser, never in a server render.
onMounted(async () => {
    // The token first: an identify made before the chat's script has arrived goes into its first start, so a
    // signed-in visitor's chat starts once, signed in, instead of anonymous and then again.
    const token = await fetchVisitorToken();
    const loading = loadRonza({ agentKey, scriptOrigin });
    // The client is there as soon as loadRonza is called; what it is told now waits for the chat's script.
    const client = getRonza();
    if (client) {
        if (token) client.identify({ token });
        client.context({ plan: 'Pro', product: 'Mugs' });
        client.on('ready', () => {
            lastEvent.value = 'ready';
        });
        client.on('open', () => {
            lastEvent.value = 'open';
        });
        client.on('close', () => {
            lastEvent.value = 'close';
        });
        client.on('message', (message) => {
            lastEvent.value = `message from ${message.from}: ${message.text}`;
        });
    }
    ronza.value = await loading;
});

function openChat(): void {
    ronza.value?.open();
}
</script>

<template>
    <main>
        <h1>Acme Coffee</h1>
        <p>The Pro mug: 350 ml, stoneware, dishwasher safe.</p>
        <button type="button" :disabled="!ronza" @click="openChat">Ask about this mug</button>
        <p>Last chat event: <output data-testid="last-event">{{ lastEvent }}</output></p>
    </main>
</template>
