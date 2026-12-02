import { LastChatEvent } from './ronza-chat';

// Rendered on the server for each request, not once at build time, so a request to this page is a server render
// of the packages as they are now (the install-type suite checks that it renders with no error).
export const dynamic = 'force-dynamic';

export default function Home() {
    return (
        <main>
            <h1>Acme Coffee</h1>
            <p>The Pro mug: 350 ml, stoneware, dishwasher safe.</p>
            {/* No code of the page's own: the chat's script opens itself from any element with data-ronza-open. */}
            <button type="button" data-ronza-open="">
                Ask about this mug
            </button>
            <LastChatEvent />
        </main>
    );
}
