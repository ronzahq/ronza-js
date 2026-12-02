import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { RonzaChat } from './ronza-chat';

export const metadata: Metadata = {
    title: 'Acme Coffee: the Pro mug (Next.js)',
};

/** A server component: the chat is in RonzaChat, a client component, because getToken is a function of the browser. */
export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
    return (
        <html lang="en">
            <body>
                {children}
                <RonzaChat />
            </body>
        </html>
    );
}
