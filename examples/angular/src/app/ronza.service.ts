import { Injectable, signal } from '@angular/core';
import { getRonza, loadRonza } from '@ronza.ai/web';
import { ronzaSettings } from '../ronza-settings';

/** The chat, for the whole app: loads it once and keeps the last event it heard. */
@Injectable({ providedIn: 'root' })
export class RonzaService {
    readonly lastEvent = signal('none yet');
    private started = false;

    /** Call in the browser only (afterNextRender): loadRonza needs a page. */
    async start(): Promise<void> {
        if (this.started) return;
        this.started = true;
        // The token first: an identify made before the chat's script has arrived goes into its first start, so a
        // signed-in visitor's chat starts once, signed in, instead of anonymous and then again.
        const token = await this.fetchVisitorToken();
        const loading = loadRonza({ agentKey: ronzaSettings.agentKey, scriptOrigin: ronzaSettings.scriptOrigin });
        // The client is there as soon as loadRonza is called; what it is told now waits for the chat's script.
        const client = getRonza();
        if (client) {
            if (token) client.identify({ token });
            client.context({ plan: 'Pro', product: 'Mugs' });
            client.on('ready', () => this.lastEvent.set('ready'));
            client.on('open', () => this.lastEvent.set('open'));
            client.on('close', () => this.lastEvent.set('close'));
            client.on('message', (message) => this.lastEvent.set(`message from ${message.from}: ${message.text}`));
        }
        // Resolves when the chat is ready; a refused key rejects, and says why in the console.
        await loading;
    }

    /** The signed-in visitor's token from your server (see recipes/): empty when nobody is signed in. */
    private async fetchVisitorToken(): Promise<string> {
        return (await fetch(ronzaSettings.tokenUrl)).text();
    }
}
