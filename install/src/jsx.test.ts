import { describe, expect, it } from 'vitest';
import { addChatToLayout, addWidgetToEntry, chatComponentSource, styleOfSource } from './jsx.ts';
import { exampleFile, fixture, testProjectFile } from './test-support.ts';

const WIDGET = '<RonzaWidget agentKey="pk_test123" />';

function entryAfter(source: string, fileName: string): string {
    const result = addWidgetToEntry(source, { fileName, widgetElement: WIDGET });
    if (!result.ok) throw new Error(`not added: ${result.reason}`);
    return result.text;
}

function layoutAfter(source: string, fileName: string): string {
    const result = addChatToLayout(source, { fileName });
    if (!result.ok) throw new Error(`not added: ${result.reason}`);
    return result.text;
}

describe('the widget in a React entry file', () => {
    it('is rendered beside the root component, inside StrictMode, with its import after the last import', () => {
        expect(entryAfter(testProjectFile('react-vite', 'src/main.tsx'), 'main.tsx')).toBe([
            'import { StrictMode } from \'react\';',
            'import { createRoot } from \'react-dom/client\';',
            'import { App } from \'./App.tsx\';',
            'import { RonzaWidget } from \'@ronza.ai/react\';',
            '',
            'createRoot(document.getElementById(\'root\')!).render(',
            '    <StrictMode>',
            '        <App />',
            '        <RonzaWidget agentKey="pk_test123" />',
            '    </StrictMode>,',
            ');',
            '',
        ].join('\n'));
    });

    it('goes inside the providers that wrap the root component, and follows the file\'s quotes and indentation', () => {
        const before = fixture('react/main-providers.tsx');
        expect(entryAfter(before, 'main.tsx')).toBe(before
            .replace('import "./index.css";\n', 'import "./index.css";\nimport { RonzaWidget } from "@ronza.ai/react";\n')
            .replace('        <App />\n', `        <App />\n        ${WIDGET}\n`));
    });

    it('wraps a root component that stands alone in a fragment, on one line when it was on one line', () => {
        const before = fixture('react/main-bare.jsx');
        expect(entryAfter(before, 'main.jsx')).toBe([
            'import ReactDOM from \'react-dom/client\'',
            'import App from \'./App.jsx\'',
            'import { RonzaWidget } from \'@ronza.ai/react\'',
            '',
            `ReactDOM.createRoot(document.getElementById('root')).render(<><App />${WIDGET}</>)`,
            '',
        ].join('\n'));
    });

    it('wraps a root component on its own line in a fragment over three lines', () => {
        expect(entryAfter(fixture('react/main-bare-own-line.tsx'), 'main.tsx')).toBe([
            'import { createRoot } from \'react-dom/client\';',
            'import { App } from \'./App.tsx\';',
            'import { RonzaWidget } from \'@ronza.ai/react\';',
            '',
            'createRoot(document.getElementById(\'root\')!).render(',
            '    <>',
            '        <App />',
            `        ${WIDGET}`,
            '    </>,',
            ');',
            '',
        ].join('\n'));
    });

    it('never goes inside a component that is not a plain wrapper, such as a list of routes', () => {
        const before = fixture('react/main-routes.tsx');
        expect(entryAfter(before, 'main.tsx')).toBe(before
            .replace('import { Home } from \'./Home.tsx\';\n', 'import { Home } from \'./Home.tsx\';\nimport { RonzaWidget } from \'@ronza.ai/react\';\n')
            .replace('            </Routes>\n', `            </Routes>\n            ${WIDGET}\n`));
    });

    it('goes after the last child when the wrapper already holds several', () => {
        const before = fixture('react/main-two-children.tsx');
        expect(entryAfter(before, 'main.tsx')).toContain(`        <App />\n        <Toaster />\n        ${WIDGET}\n    </StrictMode>,`);
    });

    it('keeps CRLF line endings', () => {
        const before = testProjectFile('react-vite', 'src/main.tsx').replace(/\n/g, '\r\n');
        const after = entryAfter(before, 'main.tsx');
        expect(after).toContain(`        <App />\r\n        ${WIDGET}\r\n    </StrictMode>,\r\n`);
        expect(after).toContain('import { App } from \'./App.tsx\';\r\nimport { RonzaWidget } from \'@ronza.ai/react\';\r\n');
        expect(after.replace(/\r\n/g, '')).not.toContain('\n');
    });

    it('leaves every line it does not add byte for byte as it was', () => {
        for (const name of ['react/main-providers.tsx', 'react/main-routes.tsx', 'react/main-two-children.tsx']) {
            const before = fixture(name);
            const after = entryAfter(before, 'main.tsx');
            expect(after.split('\n').filter((line) => !line.includes('Ronza')).join('\n')).toBe(before);
        }
    });

    it('never puts the import inside a comment that starts on the last import\'s line', () => {
        const before = 'import { createRoot } from \'react-dom/client\';\nimport { App } from \'./App.tsx\'; /* the root\n   component of the app */\n\ncreateRoot(document.getElementById(\'root\')!).render(<App />);\n';
        const after = entryAfter(before, 'main.tsx');
        expect(after).toBe('import { createRoot } from \'react-dom/client\';\nimport { App } from \'./App.tsx\'; /* the root\n   component of the app */\nimport { RonzaWidget } from \'@ronza.ai/react\';\n\ncreateRoot(document.getElementById(\'root\')!).render(<><App /><RonzaWidget agentKey="pk_test123" /></>);\n');
    });

    it('keeps a line comment after the last import on that import\'s line', () => {
        const before = 'import { createRoot } from \'react-dom/client\';\nimport { App } from \'./App.tsx\'; // the root component\n\ncreateRoot(document.getElementById(\'root\')!).render(<App />);\n';
        expect(entryAfter(before, 'main.tsx')).toContain('import { App } from \'./App.tsx\'; // the root component\nimport { RonzaWidget } from \'@ronza.ai/react\';\n\n');
    });

    it('does not apply when the file renders twice, renders nothing, or cannot be read as code', () => {
        expect(addWidgetToEntry(fixture('react/main-two-renders.tsx'), { fileName: 'main.tsx', widgetElement: WIDGET })).toEqual({ ok: false, reason: 'several-render-calls' });
        expect(addWidgetToEntry('import { start } from \'./start\';\nstart();\n', { fileName: 'main.tsx', widgetElement: WIDGET })).toEqual({ ok: false, reason: 'no-render-call' });
        expect(addWidgetToEntry('const = ;\n', { fileName: 'main.tsx', widgetElement: WIDGET })).toEqual({ ok: false, reason: 'not-readable-as-code' });
    });

    it('uses the package the way the React example app does', () => {
        const example = exampleFile('react-vite/src/App.tsx');
        const after = entryAfter(testProjectFile('react-vite', 'src/main.tsx'), 'main.tsx');
        // The same named import from the same package, and the same component with the same prop for the key.
        expect(example).toMatch(/import \{[^}]*\bRonzaWidget\b[^}]*\} from '@ronza\.ai\/react';/);
        expect(after).toMatch(/import \{ RonzaWidget \} from '@ronza\.ai\/react';/);
        expect(example).toMatch(/<RonzaWidget agentKey=/);
        expect(after).toMatch(/<RonzaWidget agentKey=/);
        expect(after.match(/<RonzaWidget /g)).toHaveLength(1);
    });
});

describe('the chat component in a Next.js root layout', () => {
    it('is rendered right after the children, with its import, exactly as the Next.js example app has it', () => {
        const after = layoutAfter(testProjectFile('nextjs', 'app/layout.tsx'), 'layout.tsx');
        expect(after).toBe([
            'import type { Metadata } from \'next\';',
            'import type { ReactNode } from \'react\';',
            'import { RonzaChat } from \'./ronza-chat\';',
            '',
            'export const metadata: Metadata = {',
            '    title: \'Acme Coffee: the Pro mug (Next.js)\',',
            '};',
            '',
            'export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {',
            '    return (',
            '        <html lang="en">',
            '            <body>',
            '                {children}',
            '                <RonzaChat />',
            '            </body>',
            '        </html>',
            '    );',
            '}',
            '',
        ].join('\n'));
        const example = exampleFile('nextjs/app/layout.tsx');
        for (const line of ['import { RonzaChat } from \'./ronza-chat\';', '                {children}\n                <RonzaChat />\n            </body>']) {
            expect(example).toContain(line);
            expect(after).toContain(line);
        }
    });

    it('goes after the providers that wrap the children, as the last child of body, with the file\'s quotes', () => {
        const before = fixture('next/layout-src-app.tsx');
        expect(layoutAfter(before, 'layout.tsx')).toBe(before
            .replace('import { Providers } from "./providers";\n', 'import { Providers } from "./providers";\nimport { RonzaChat } from "./ronza-chat";\n')
            .replace('        <Providers>{children}</Providers>\n', '        <Providers>{children}</Providers>\n        <RonzaChat />\n'));
    });

    it('does not follow the children into one branch of a condition: it is the last child of body, for every visitor', () => {
        const before = fixture('next/layout-condition.jsx');
        const after = layoutAfter(before, 'layout.jsx');
        expect(after).toBe(before
            .replace('import { SignedInShell } from "./signed-in-shell";\n', 'import { SignedInShell } from "./signed-in-shell";\nimport { RonzaChat } from "./ronza-chat";\n')
            .replace('        {session ? <SignedInShell>{children}</SignedInShell> : children}\n', '        {session ? <SignedInShell>{children}</SignedInShell> : children}\n        <RonzaChat />\n'));
        expect(after).not.toContain('{children}<RonzaChat />');
    });

    it('needs no {children} in the body: children handed on as a prop, attributes on the body, and a script component as the last child', () => {
        const before = fixture('next/layout-body-attributes.tsx');
        expect(layoutAfter(before, 'layout.tsx')).toBe(before
            .replace('import { Shell } from \'./shell\';\n', 'import { Shell } from \'./shell\';\nimport { RonzaChat } from \'./ronza-chat\';\n')
            .replace('                <Script src="/analytics.js" strategy="afterInteractive" />\n', '                <Script src="/analytics.js" strategy="afterInteractive" />\n                <RonzaChat />\n'));
    });

    it('goes into a body that has nothing in it yet, and after a branch on both sides of a condition', () => {
        expect(layoutAfter('export default function RootLayout() {\n    return <html><body></body></html>;\n}\n', 'layout.js')).toContain('<html><body><RonzaChat /></body></html>');
        const twoBranches = fixture('next/layout-two-children.tsx');
        expect(layoutAfter(twoBranches, 'layout.tsx')).toContain('<body>{wide ? <div className="wide">{children}</div> : <div>{children}</div>}<RonzaChat /></body>');
    });

    it('finds props.children, keeps tabs and leaves semicolons out where the file has none', () => {
        const before = fixture('next/layout.jsx');
        expect(layoutAfter(before, 'layout.jsx')).toBe(before
            .replace('import \'./globals.css\'\n', 'import \'./globals.css\'\nimport { RonzaChat } from \'./ronza-chat\'\n')
            .replace('\t\t\t\t{props.children}\n', '\t\t\t\t{props.children}\n\t\t\t\t<RonzaChat />\n'));
    });

    it('puts the import first in a layout that has none', () => {
        const before = 'export default function RootLayout({ children }) {\n    return <html><body>{children}</body></html>;\n}\n';
        expect(layoutAfter(before, 'layout.js')).toBe('import { RonzaChat } from \'./ronza-chat\';\n\nexport default function RootLayout({ children }) {\n    return <html><body>{children}<RonzaChat /></body></html>;\n}\n');
    });

    it('puts the import after a byte-order mark, a hashbang, the comments at the top and a directive, never before them', () => {
        const layout = 'export default function RootLayout({ children }) {\n    return <html><body>{children}</body></html>;\n}\n';
        const after = 'export default function RootLayout({ children }) {\n    return <html><body>{children}<RonzaChat /></body></html>;\n}\n';
        const importLine = 'import { RonzaChat } from \'./ronza-chat\';\n\n';
        expect(layoutAfter(`\uFEFF${layout}`, 'layout.js')).toBe(`\uFEFF${importLine}${after}`);
        expect(layoutAfter(`#!/usr/bin/env node\n${layout}`, 'layout.js')).toBe(`#!/usr/bin/env node\n${importLine}${after}`);
        const header = '/*\n * Copyright Acme Coffee.\n */\n// @ts-check\n\n';
        expect(layoutAfter(`${header}${layout}`, 'layout.js')).toBe(`${header}${importLine}${after}`);
        expect(layoutAfter(`'use strict'; /* kept\n   strict */\n${layout}`, 'layout.js')).toBe(`'use strict'; /* kept\n   strict */\n\nimport { RonzaChat } from './ronza-chat';\n${after}`);
        expect(layoutAfter(`\uFEFFimport './globals.css';\n${layout}`, 'layout.js')).toBe(`\uFEFFimport './globals.css';\nimport { RonzaChat } from './ronza-chat';\n${after}`);
    });

    it('does not apply unless the file has exactly one body element with room in it', () => {
        // The body comes from another component: there is no body element in this file to add to.
        expect(addChatToLayout('import { Document } from \'./document\';\n\nexport default function RootLayout({ children }) {\n    return <html><Document>{children}</Document></html>;\n}\n', { fileName: 'layout.jsx' }))
            .toEqual({ ok: false, reason: 'no-body-element' });
        expect(addChatToLayout('export default function RootLayout({ children, dark }) {\n    return <html>{dark ? <body className="dark">{children}</body> : <body>{children}</body>}</html>;\n}\n', { fileName: 'layout.jsx' }))
            .toEqual({ ok: false, reason: 'several-body-elements' });
        expect(addChatToLayout('export default function RootLayout() {\n    return <html><body /></html>;\n}\n', { fileName: 'layout.tsx' })).toEqual({ ok: false, reason: 'body-closes-itself' });
        expect(addChatToLayout('export default function RootLayout({ children }) {\n    return <html><body children={children} /></html>;\n}\n', { fileName: 'layout.jsx' })).toEqual({ ok: false, reason: 'body-closes-itself' });
        expect(addChatToLayout('export default function (', { fileName: 'layout.tsx' })).toEqual({ ok: false, reason: 'not-readable-as-code' });
    });
});

describe('the new client component of a Next.js app', () => {
    it('is a client component that renders the widget once, as the example app\'s does', () => {
        const style = styleOfSource(testProjectFile('nextjs', 'app/layout.tsx'));
        const source = chatComponentSource({ widgetElement: WIDGET, style });
        expect(source).toBe([
            '\'use client\';',
            '',
            'import { RonzaWidget } from \'@ronza.ai/react\';',
            '',
            '/** The Ronza chat agent, for the root layout. A client component: the chat runs in the browser only. */',
            'export function RonzaChat() {',
            `    return ${WIDGET};`,
            '}',
            '',
        ].join('\n'));
        const example = exampleFile('nextjs/app/ronza-chat.tsx');
        expect(example.startsWith('\'use client\';\n')).toBe(true);
        expect(example).toMatch(/import \{[^}]*\bRonzaWidget\b[^}]*\} from '@ronza\.ai\/react';/);
        expect(example).toContain('export function RonzaChat() {');
        expect(example).toMatch(/return <RonzaWidget agentKey=/);
    });

    it('follows the layout\'s quotes, semicolons, indentation and line endings', () => {
        const style = styleOfSource(fixture('next/layout.jsx').replace(/\n/g, '\r\n').replace(/'/g, '"'));
        expect(style).toEqual({ quote: '"', semicolons: false, indentUnit: '\t', lineEnding: '\r\n' });
        expect(chatComponentSource({ widgetElement: WIDGET, style })).toBe([
            '"use client"',
            '',
            'import { RonzaWidget } from "@ronza.ai/react"',
            '',
            '/** The Ronza chat agent, for the root layout. A client component: the chat runs in the browser only. */',
            'export function RonzaChat() {',
            `\treturn ${WIDGET}`,
            '}',
            '',
        ].join('\r\n'));
    });
});
