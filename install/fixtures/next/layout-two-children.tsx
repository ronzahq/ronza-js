import type { ReactNode } from 'react';

export default function RootLayout({ children, wide }: { children: ReactNode; wide: boolean }) {
    return (
        <html lang="en">
            <body>{wide ? <div className="wide">{children}</div> : <div>{children}</div>}</body>
        </html>
    );
}
