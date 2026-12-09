import type { ReactNode } from 'react';
import Script from 'next/script';
import { Shell } from './shell';

export default function RootLayout({ children }: { children: ReactNode }) {
    return (
        <html lang="en" suppressHydrationWarning>
            <body className="antialiased" suppressHydrationWarning>
                <Shell content={children} />
                <Script src="/analytics.js" strategy="afterInteractive" />
            </body>
        </html>
    );
}
