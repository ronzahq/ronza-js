import { Component, afterNextRender, inject } from '@angular/core';
import { RonzaService } from './ronza.service';

@Component({
    selector: 'app-root',
    template: `
        <main>
            <h1>Acme Coffee</h1>
            <p>The Pro mug: 350 ml, stoneware, dishwasher safe.</p>
            <!-- No code of the app's own: the chat's script opens itself from any element with data-ronza-open. -->
            <button type="button" data-ronza-open>Ask about this mug</button>
            <p>Last chat event: <output data-testid="last-event">{{ ronza.lastEvent() }}</output></p>
        </main>
    `,
})
export class App {
    protected readonly ronza = inject(RonzaService);

    constructor() {
        // afterNextRender runs only in the browser, after the first render: never in a server render.
        afterNextRender(() => {
            void this.ronza.start();
        });
    }
}
