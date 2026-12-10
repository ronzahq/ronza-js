import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findContentSecurityPolicy } from './csp.ts';
import { copyOfTestProject, emptyTemporaryFolder, removeTemporaryFolders } from './test-support.ts';

afterAll(removeTemporaryFolders);

function projectWith(files: Record<string, string>): string {
    const folder = emptyTemporaryFolder();
    for (const [relativePath, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(folder, relativePath)), { recursive: true });
        writeFileSync(path.join(folder, relativePath), content);
    }
    return folder;
}

const HELMET = [
    'const express = require(\'express\');',
    'const helmet = require(\'helmet\');',
    'const app = express();',
    '',
    'app.use(helmet.contentSecurityPolicy({',
    '    directives: {',
    '        defaultSrc: ["\'self\'"],',
    '        scriptSrc: ["\'self\'", "\'unsafe-inline\'", \'*.google-analytics.com\'],',
    '        frameSrc: ["\'self\'", \'https://www.youtube.com\'],',
    '    },',
    '}));',
    '',
].join('\n');

describe('a Content Security Policy in the project', () => {
    it('is found in a server that sets one with helmet, with its file and line', () => {
        expect(findContentSecurityPolicy(projectWith({ 'app.js': HELMET }))).toEqual({ file: 'app.js', line: 5 });
        expect(findContentSecurityPolicy(projectWith({ 'src/server/security.ts': 'export const policy = {\n    scriptSrc: ["\'self\'"],\n};\n' }))).toEqual({ file: 'src/server/security.ts', line: 2 });
        // helmet() with no options sends a policy of its own, unless it is told not to.
        expect(findContentSecurityPolicy(projectWith({ 'server.js': 'const helmet = require("helmet");\napp.use(helmet());\n' }))).toEqual({ file: 'server.js', line: 2 });
        expect(findContentSecurityPolicy(projectWith({ 'server.js': 'const helmet = require("helmet");\napp.use(helmet({ contentSecurityPolicy: false }));\n' }))).toBeNull();
    });

    it('is found in a meta tag of a page or a template', () => {
        const meta = '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'">';
        expect(findContentSecurityPolicy(projectWith({ 'index.html': `<!doctype html>\n<html>\n<head>\n${meta}\n</head>\n<body></body>\n</html>\n` }))).toEqual({ file: 'index.html', line: 4 });
        expect(findContentSecurityPolicy(projectWith({ 'views/layout.pug': 'html\n  head\n    meta(http-equiv="Content-Security-Policy" content="script-src \'self\'")\n  body\n' }))).toEqual({ file: 'views/layout.pug', line: 3 });
        expect(findContentSecurityPolicy(projectWith({ 'src/layouts/Base.astro': `---\n---\n<html>\n<head>\n${meta}\n</head>\n<body><slot /></body>\n</html>\n` }))).toEqual({ file: 'src/layouts/Base.astro', line: 5 });
    });

    it('is found in the headers a host or a server is told to send', () => {
        expect(findContentSecurityPolicy(projectWith({ 'public/_headers': '/*\n  X-Frame-Options: DENY\n  Content-Security-Policy: default-src \'self\'\n' }))).toEqual({ file: 'public/_headers', line: 3 });
        expect(findContentSecurityPolicy(projectWith({ 'netlify.toml': '[[headers]]\n  for = "/*"\n  [headers.values]\n    Content-Security-Policy = "script-src \'self\'"\n' }))).toEqual({ file: 'netlify.toml', line: 4 });
        expect(findContentSecurityPolicy(projectWith({ 'vercel.json': '{\n  "headers": [{ "source": "/(.*)", "headers": [\n    { "key": "Content-Security-Policy", "value": "script-src \'self\'" }\n  ] }]\n}\n' }))).toEqual({ file: 'vercel.json', line: 3 });
        expect(findContentSecurityPolicy(projectWith({ 'deploy/nginx.conf': 'server {\n    add_header Content-Security-Policy "script-src \'self\'";\n}\n' }))).toEqual({ file: 'deploy/nginx.conf', line: 2 });
        expect(findContentSecurityPolicy(projectWith({ 'next.config.js': 'module.exports = {\n  async headers() {\n    return [{ source: "/(.*)", headers: [{ key: "Content-Security-Policy", value: "script-src \'self\'" }] }];\n  },\n};\n' }))).toEqual({ file: 'next.config.js', line: 3 });
    });

    it('is nothing to say when it already allows the two addresses of the agent', () => {
        const allowed = HELMET.replace('\'*.google-analytics.com\'', '\'*.google-analytics.com\', \'https://cdn.ronza.ai\'').replace('\'https://www.youtube.com\'', '\'https://www.youtube.com\', \'https://widget.ronza.ai\'');
        expect(findContentSecurityPolicy(projectWith({ 'app.js': allowed }))).toBeNull();
        // One of the two is not enough.
        expect(findContentSecurityPolicy(projectWith({ 'app.js': HELMET.replace('\'*.google-analytics.com\'', '\'https://cdn.ronza.ai\'') }))).toEqual({ file: 'app.js', line: 5 });
    });

    it('is not looked for in node_modules, build output or tests, and is not found where there is none', () => {
        expect(findContentSecurityPolicy(projectWith({
            'node_modules/helmet/index.js': HELMET,
            'dist/server.js': HELMET,
            'test/security.test.js': HELMET,
            'tests/app.js': HELMET,
            '__tests__/app.js': HELMET,
            'src/app.test.js': HELMET,
            'src/app.spec.ts': HELMET,
            'README.md': 'Set a Content-Security-Policy with script-src.\n',
            'app.js': 'const express = require("express");\n',
        }))).toBeNull();
        for (const project of ['html', 'react-vite', 'nextjs', 'astro', 'express-pug']) expect(findContentSecurityPolicy(copyOfTestProject(project)), project).toBeNull();
    });

    it('names the nearest file first when several hold one', () => {
        expect(findContentSecurityPolicy(projectWith({ 'lib/deep/headers.js': HELMET, 'app.js': HELMET }))).toEqual({ file: 'app.js', line: 5 });
    });
});

describe('a Content Security Policy, where real projects keep it', () => {
    it('is found in the settings of a Next.js app: a constant with the policy text, or the headers function', () => {
        const config = 'const ContentSecurityPolicy = "default-src \'self\'; script-src \'self\' \'unsafe-inline\' giscus.app; frame-src giscus.app";\n\nmodule.exports = {\n  async headers() {\n    return [{ source: "/(.*)", headers: [{ key: "Content-Security-Policy", value: ContentSecurityPolicy }] }];\n  },\n};\n';
        for (const name of ['next.config.js', 'next.config.mjs', 'next.config.ts']) expect(findContentSecurityPolicy(projectWith({ [name]: config })), name).toEqual({ file: name, line: 1 });
    });

    it('is found in a Next.js middleware that sets the header, with a nonce or without', () => {
        const middleware = [
            'import { NextResponse } from \'next/server\';',
            '',
            'export function middleware(request) {',
            '    const nonce = Buffer.from(crypto.randomUUID()).toString(\'base64\');',
            '    const policy = `default-src \'self\'; script-src \'self\' \'nonce-${nonce}\' \'strict-dynamic\';`;',
            '    const response = NextResponse.next();',
            '    response.headers.set(\'Content-Security-Policy\', policy);',
            '    return response;',
            '}',
            '',
        ].join('\n');
        expect(findContentSecurityPolicy(projectWith({ 'middleware.ts': middleware }))).toEqual({ file: 'middleware.ts', line: 5 });
        expect(findContentSecurityPolicy(projectWith({ 'src/middleware.js': middleware }))).toEqual({ file: 'src/middleware.js', line: 5 });
    });

    it('is found when helmet is set up in a file other than the app\'s own', () => {
        expect(findContentSecurityPolicy(projectWith({ 'app.js': 'require("./config/express")(app);\n', 'config/express.js': HELMET }))).toEqual({ file: 'config/express.js', line: 5 });
        expect(findContentSecurityPolicy(projectWith({ 'lib/csp.js': 'module.exports = {\n    directives: {\n        defaultSrc: ["\'self\'"],\n    },\n};\n' }))).toEqual({ file: 'lib/csp.js', line: 3 });
        expect(findContentSecurityPolicy(projectWith({ 'app.js': 'app.use(helmet({ contentSecurityPolicy: { directives: { scriptSrc: ["\'self\'"], frameSrc: ["\'self\'"] } } }));\n' }))).toEqual({ file: 'app.js', line: 1 });
    });

    it('says so when the header is set on one route only', () => {
        const route = 'router.get(\'/embed\', (request, response) => {\n    response.setHeader(\'Content-Security-Policy\', "script-src \'self\'");\n    response.render(\'embed\');\n});\n';
        expect(findContentSecurityPolicy(projectWith({ 'routes/embed.js': route }))).toEqual({ file: 'routes/embed.js', line: 2, somePages: true });
        const everywhere = 'app.use((request, response, next) => {\n    response.setHeader(\'Content-Security-Policy\', "script-src \'self\'");\n    next();\n});\n';
        expect(findContentSecurityPolicy(projectWith({ 'app.js': everywhere }))).toEqual({ file: 'app.js', line: 2 });
    });

    it('is found in an .htaccess file', () => {
        expect(findContentSecurityPolicy(projectWith({ '.htaccess': 'Header set X-Frame-Options "DENY"\nHeader set Content-Security-Policy "default-src \'self\'"\n', 'index.html': '<body></body>' }))).toEqual({ file: '.htaccess', line: 2 });
    });

    it('is nothing to warn about when it restricts neither scripts nor frames', () => {
        expect(findContentSecurityPolicy(projectWith({ 'app.js': 'app.use((request, response, next) => {\n    response.setHeader(\'Content-Security-Policy\', "frame-ancestors \'none\'");\n    next();\n});\n' }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'public/_headers': '/*\n  Content-Security-Policy: frame-ancestors \'self\'; upgrade-insecure-requests\n' }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'index.html': '<html><head><meta http-equiv="Content-Security-Policy" content="upgrade-insecure-requests"></head><body></body></html>\n' }))).toBeNull();
        // helmet adds its own defaults to the directives it is given, unless it is told not to.
        const onlyAncestors = (more: string) => `app.use(helmet.contentSecurityPolicy({\n    ${more}directives: { frameAncestors: ["'none'"] },\n}));\n`;
        expect(findContentSecurityPolicy(projectWith({ 'app.js': onlyAncestors('useDefaults: false,\n    ') }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'app.js': onlyAncestors('') }))).toEqual({ file: 'app.js', line: 1 });
    });
});

describe('what is not a Content Security Policy being set', () => {
    const packageWith = (helmet: string) => JSON.stringify({ name: 'site', dependencies: { express: '^4.16.0', helmet } });
    const BARE = 'const express = require("express");\nconst helmet = require("helmet");\n\nconst app = express();\napp.use(helmet());\n';

    it('helmet called with no word about a policy sends one only from version 4', () => {
        expect(findContentSecurityPolicy(projectWith({ 'package.json': packageWith('^3.11.0'), 'app.js': BARE }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'package.json': packageWith('~2.3.0'), 'app.js': BARE }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'package.json': packageWith('^4.0.0'), 'app.js': BARE }))).toEqual({ file: 'app.js', line: 5 });
        expect(findContentSecurityPolicy(projectWith({ 'package.json': packageWith('^7.1.0'), 'app.js': BARE }))).toEqual({ file: 'app.js', line: 5 });
        // A version that cannot be read is taken for a current one.
        expect(findContentSecurityPolicy(projectWith({ 'package.json': packageWith('latest'), 'app.js': BARE }))).toEqual({ file: 'app.js', line: 5 });
        expect(findContentSecurityPolicy(projectWith({ 'app.js': BARE }))).toEqual({ file: 'app.js', line: 5 });
    });

    it('an old helmet that is asked for a policy still sends one', () => {
        const asked = BARE.replace('app.use(helmet());', 'app.use(helmet());\napp.use(helmet.contentSecurityPolicy({ directives: { scriptSrc: ["\'self\'"] } }));');
        expect(findContentSecurityPolicy(projectWith({ 'package.json': packageWith('^3.11.0'), 'app.js': asked }))).toEqual({ file: 'app.js', line: 6 });
        const option = BARE.replace('helmet()', 'helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["\'self\'"] } } })');
        expect(findContentSecurityPolicy(projectWith({ 'package.json': packageWith('^3.11.0'), 'app.js': option }))).toEqual({ file: 'app.js', line: 5 });
        // Before version 5 helmet sends the directives it is given and no more.
        const ancestors = 'app.use(helmet.contentSecurityPolicy({ directives: { frameAncestors: ["\'none\'"] } }));\n';
        expect(findContentSecurityPolicy(projectWith({ 'package.json': packageWith('^3.11.0'), 'app.js': ancestors }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'package.json': packageWith('^4.6.0'), 'app.js': ancestors }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'package.json': packageWith('^7.1.0'), 'app.js': ancestors }))).toEqual({ file: 'app.js', line: 1 });
    });

    it('text that looks like a policy, in a list of examples or other data, is not one', () => {
        const component = '---\nconst rows = [\n  ["hsts", "max-age=63072000", "good"],\n  ["csp", "default-src \'self\'", "good"],\n];\n---\n<ul>{rows.map((row) => <li>{row[0]}: {row[1]}</li>)}</ul>\n';
        expect(findContentSecurityPolicy(projectWith({ 'package.json': '{"dependencies":{"astro":"^5.0.0"}}', 'src/components/HeaderList.astro': component }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'src/data/examples.ts': 'export const examples = [\n    ["Content-Security-Policy", "default-src \'self\'; script-src \'self\'"],\n];\n' }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'src/components/Docs.tsx': 'export function Docs() {\n    return <code>{"Content-Security-Policy: script-src \'self\'"}</code>;\n}\n' }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'blog/post.html': '<html><body><pre>Content-Security-Policy: default-src \'self\'</pre></body></html>\n' }))).toBeNull();
    });

    it('a header that only reports is not one that blocks', () => {
        expect(findContentSecurityPolicy(projectWith({ 'app.js': 'app.use((request, response, next) => {\n    response.setHeader(\'Content-Security-Policy-Report-Only\', "script-src \'self\'");\n    next();\n});\n' }))).toBeNull();
    });

    it('a header whose value is written in another file is still one', () => {
        expect(findContentSecurityPolicy(projectWith({ 'app.js': 'const policy = require("./policy");\napp.use((request, response, next) => {\n    response.setHeader("Content-Security-Policy", policy);\n    next();\n});\n' }))).toEqual({ file: 'app.js', line: 3 });
        expect(findContentSecurityPolicy(projectWith({ 'worker.js': 'export default {\n    fetch() {\n        return new Response("", { headers: { "Content-Security-Policy": "script-src \'self\'" } });\n    },\n};\n' }))).toEqual({ file: 'worker.js', line: 3 });
    });
});

describe('a table of header names is not a policy', () => {
    it('is nothing to warn about: a tool that lists the headers it looks for on other websites', () => {
        const checker = [
            '// Security headers this tool looks for in the answer of ANOTHER website',
            'const HEADERS = {',
            '  "content-security-policy": "contentSecurityPolicy",',
            '  "x-frame-options": "xFrameOptions",',
            '};',
            '',
            'export default async function handler(request) {',
            '  const answer = await fetch(new URL(request.url).searchParams.get("url"));',
            '  return Response.json(Object.fromEntries(Object.keys(HEADERS).map((name) => [HEADERS[name], answer.headers.get(name)])));',
            '}',
            '',
        ].join('\n');
        expect(findContentSecurityPolicy(projectWith({ 'api/http-security.js': checker }))).toBeNull();
        const tables = [
            'export const names = ["Content-Security-Policy", "X-Frame-Options"];\n',
            'export const labels = {\n    "Content-Security-Policy": "CSP",\n    "Strict-Transport-Security": "HSTS",\n};\n',
            'export const checks = [\n    { key: "Content-Security-Policy", label: "CSP", weight: 3 },\n];\n',
            'export const names = {\n    contentSecurityPolicy: "Content-Security-Policy",\n    referrerPolicy: "Referrer-Policy",\n};\n',
            'const found = answer.headers.get("Content-Security-Policy");\nif (answer.headers.has("content-security-policy")) score += 1;\n',
        ];
        for (const table of tables) expect(findContentSecurityPolicy(projectWith({ 'lib/headers.js': table })), table).toBeNull();
    });

    it('is still a policy when the name stands with a value that holds a directive, or inside what sets a response\'s headers', () => {
        expect(findContentSecurityPolicy(projectWith({ 'lib/headers.js': 'export const securityHeaders = {\n    "Content-Security-Policy": "default-src \'self\'; img-src *",\n};\n' }))).toEqual({ file: 'lib/headers.js', line: 2 });
        expect(findContentSecurityPolicy(projectWith({ 'worker.js': 'import { policy } from "./policy.js";\nexport default {\n    fetch() {\n        return new Response("", { headers: { "Content-Security-Policy": policy } });\n    },\n};\n' }))).toEqual({ file: 'worker.js', line: 4 });
        expect(findContentSecurityPolicy(projectWith({ 'server.js': 'const policy = require("./policy");\napp.use((request, response, next) => {\n    response.set({\n        "Content-Security-Policy": policy,\n    });\n    next();\n});\n' }))).toEqual({ file: 'server.js', line: 4 });
        // The settings of a framework: a name and a value side by side, the value kept in a constant.
        expect(findContentSecurityPolicy(projectWith({ 'next.config.mjs': 'import { policy } from "./policy.mjs";\nexport default {\n    async headers() {\n        return [{ source: "/(.*)", headers: [{ key: "Content-Security-Policy", value: policy }] }];\n    },\n};\n' }))).toEqual({ file: 'next.config.mjs', line: 4 });
        // A value that restricts neither scripts nor frames is still nothing to warn about.
        expect(findContentSecurityPolicy(projectWith({ 'lib/headers.js': 'export const securityHeaders = {\n    "Content-Security-Policy": "frame-ancestors \'none\'",\n};\n' }))).toBeNull();
    });
});

describe('a policy that is written is found, wherever its value is kept', () => {
    const SERVER = (middle: string[]) => ['const express = require(\'express\');', 'const app = express();', '', ...middle, '', 'app.listen(3000);', ''].join('\n');

    it('in a list of headers kept in a variable and handed over later', () => {
        const server = SERVER([
            'const policy = ["default-src \'self\'", "script-src \'self\'", "frame-src \'none\'"].join(\'; \');',
            'const headers = {',
            '    \'X-Content-Type-Options\': \'nosniff\',',
            '    \'Referrer-Policy\': \'same-origin\',',
            '    \'Content-Security-Policy\': policy,',
            '};',
            '',
            'app.use(function (request, response, next) {',
            '    response.set(headers);',
            '    next();',
            '});',
        ]);
        expect(findContentSecurityPolicy(projectWith({ 'app.js': server }))).toEqual({ file: 'app.js', line: 4 });
    });

    it('when the directive that matters comes many lines after the name', () => {
        const server = SERVER([
            'app.use(function (request, response, next) {',
            '    response.set({',
            '        \'X-Content-Type-Options\': \'nosniff\',',
            '        \'Content-Security-Policy\': [',
            '            "img-src \'self\' data:",',
            '            "style-src \'self\'",',
            '            "font-src \'self\'",',
            '            "connect-src \'self\'",',
            '            "script-src \'self\'",',
            '            "frame-src \'none\'",',
            '        ].join(\'; \'),',
            '    });',
            '    next();',
            '});',
        ]);
        expect(findContentSecurityPolicy(projectWith({ 'app.js': server }))).toEqual({ file: 'app.js', line: 7 });
        // The same list in a table that nothing near it hands to a response: the value is a policy, so it is one.
        const kept = 'export const securityHeaders = {\n    "Content-Security-Policy": [\n        "img-src *",\n        "style-src *",\n        "font-src *",\n        "media-src *",\n        "script-src \'self\'",\n    ].join("; "),\n};\n';
        expect(findContentSecurityPolicy(projectWith({ 'lib/headers.js': kept }))).toEqual({ file: 'lib/headers.js', line: 2 });
    });

    it('when the value cannot be read here: a name given a value is a policy until shown otherwise', () => {
        const imported = 'import { policy } from "./policy.js";\n\nexport const securityHeaders = {\n    "X-Frame-Options": "DENY",\n    "Content-Security-Policy": policy,\n};\n';
        expect(findContentSecurityPolicy(projectWith({ 'lib/headers.js': imported }))).toEqual({ file: 'lib/headers.js', line: 5 });
        const built = 'export function securityHeaders(nonce) {\n    return {\n        "Content-Security-Policy": buildPolicy(nonce),\n    };\n}\n';
        expect(findContentSecurityPolicy(projectWith({ 'lib/headers.js': built }))).toEqual({ file: 'lib/headers.js', line: 3 });
        const fromSettings = 'const headers = {};\nheaders["Content-Security-Policy"] = process.env.POLICY;\nmodule.exports = headers;\n';
        expect(findContentSecurityPolicy(projectWith({ 'lib/headers.js': fromSettings }))).toEqual({ file: 'lib/headers.js', line: 2 });
    });

    it('when it is written into a list of headers by its name', () => {
        const assigned = 'export function withPolicy(headers) {\n    headers[\'Content-Security-Policy\'] = "default-src \'self\'; script-src \'self\'";\n    return headers;\n}\n';
        expect(findContentSecurityPolicy(projectWith({ 'lib/headers.js': assigned }))).toEqual({ file: 'lib/headers.js', line: 2 });
    });

    it('and is still nothing to warn about when the value, followed to where it is kept, restricts neither scripts nor frames', () => {
        const kept = 'const policy = ["frame-ancestors \'none\'", "upgrade-insecure-requests"].join("; ");\nconst headers = {\n    "Content-Security-Policy": policy,\n};\nmodule.exports = headers;\n';
        expect(findContentSecurityPolicy(projectWith({ 'lib/headers.js': kept }))).toBeNull();
        const assigned = 'export function withPolicy(headers) {\n    headers["Content-Security-Policy"] = "frame-ancestors \'self\'";\n    return headers;\n}\n';
        expect(findContentSecurityPolicy(projectWith({ 'lib/headers.js': assigned }))).toBeNull();
    });
});

describe('a header name that is read or listed is not a policy', () => {
    it('is nothing to warn about, in every shape a tool that checks other websites gives it', () => {
        const reads = [
            // Compared with, in a switch over the names of the headers of an answer.
            'export function label(name) {\n    switch (name) {\n        case "content-security-policy":\n            return "CSP";\n        default:\n            return name;\n    }\n}\n',
            // Taken out of the headers of an answer.
            'export function read(answer) {\n    const { "content-security-policy": policy, "x-frame-options": frames } = answer.headers;\n    return { policy, frames };\n}\n',
            // A table of what to say about each header, and one of how each is checked.
            'export const notes = {\n    "content-security-policy": { label: "CSP", weight: 3 },\n    "x-frame-options": { label: "Frames", weight: 1 },\n};\n',
            'export const checks = {\n    "content-security-policy": (value) => value.includes("default-src"),\n    "x-frame-options": (value) => value === "DENY",\n};\n',
            'function hasPolicy(value) {\n    return Boolean(value);\n}\nexport const checks = {\n    "content-security-policy": hasPolicy,\n};\n',
            // The shape of an answer, in TypeScript.
            'export interface SecurityHeaders {\n    "content-security-policy": string;\n    "x-frame-options": string | undefined;\n}\n',
            // Looked up by its name.
            'export function grade(answer) {\n    return answer.headers["content-security-policy"] ? "A" : "F";\n}\n',
            'export const label = found ? "Content-Security-Policy" : "none";\n',
        ];
        for (const read of reads) expect(findContentSecurityPolicy(projectWith({ 'lib/headers.ts': read })), read).toBeNull();
    });
});

describe('a header whose name is kept in a constant', () => {
    const SERVER = (name: string, call: string, policy: string) => [
        'const express = require(\'express\');',
        'const app = express();',
        '',
        `const POLICY_HEADER = ${name};`,
        `const policy = ${policy};`,
        '',
        'app.use(function (request, response, next) {',
        `    ${call}`,
        '    next();',
        '});',
        '',
    ].join('\n');
    const RESTRICTS = '["default-src \'self\'", "script-src \'self\'", "frame-src \'none\'"].join(\'; \')';

    it('is found where a call sets it by that constant', () => {
        for (const call of ['response.setHeader(POLICY_HEADER, policy);', 'response.set(POLICY_HEADER, policy);', 'response.header(POLICY_HEADER, policy);', 'response.headers.append(POLICY_HEADER, policy);']) {
            expect(findContentSecurityPolicy(projectWith({ 'app.js': SERVER('\'Content-Security-Policy\'', call, RESTRICTS) })), call).toEqual({ file: 'app.js', line: 4 });
        }
        // The policy's text kept in another file: still one.
        expect(findContentSecurityPolicy(projectWith({ 'app.js': SERVER('"Content-Security-Policy"', 'response.setHeader(POLICY_HEADER, policy);', 'require("./policy")') }))).toEqual({ file: 'app.js', line: 4 });
        // On one route only.
        const route = 'const NAME = \'Content-Security-Policy\';\n\nrouter.get(\'/embed\', (request, response) => {\n    response.setHeader(NAME, "script-src \'self\'");\n    response.render(\'embed\');\n});\n';
        expect(findContentSecurityPolicy(projectWith({ 'routes/embed.js': route }))).toEqual({ file: 'routes/embed.js', line: 1, somePages: true });
    });

    it('is nothing to warn about when the constant is only read with, names the header that only reports, or the policy restricts neither', () => {
        const read = 'const POLICY_HEADER = \'content-security-policy\';\n\nexport async function grade(address) {\n    const answer = await fetch(address);\n    return answer.headers.get(POLICY_HEADER) ? \'A\' : \'F\';\n}\n';
        expect(findContentSecurityPolicy(projectWith({ 'lib/grade.js': read }))).toBeNull();
        const asked = 'const POLICY_HEADER = \'content-security-policy\';\n\nexport function policyOf(request) {\n    return request.header(POLICY_HEADER);\n}\n';
        expect(findContentSecurityPolicy(projectWith({ 'lib/grade.js': asked }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'app.js': SERVER('\'Content-Security-Policy-Report-Only\'', 'response.setHeader(POLICY_HEADER, policy);', RESTRICTS) }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'app.js': SERVER('\'Content-Security-Policy\'', 'response.setHeader(POLICY_HEADER, policy);', '"frame-ancestors \'none\'"') }))).toBeNull();
    });
});

describe('the Content Security Policy that Astro writes itself', () => {
    const CONFIG = (setting: string) => `import { defineConfig } from 'astro/config';\n\nexport default defineConfig({\n    site: 'https://example.com',\n    ${setting}\n});\n`;

    it('is found in the settings of an Astro site, under either name the switch has had, as a switch or with options', () => {
        expect(findContentSecurityPolicy(projectWith({ 'astro.config.mjs': CONFIG('experimental: {\n        csp: true,\n    },') }))).toEqual({ file: 'astro.config.mjs', line: 6, astro: { script: true, frames: false } });
        expect(findContentSecurityPolicy(projectWith({ 'astro.config.ts': CONFIG('security: { csp: true },') }))).toEqual({ file: 'astro.config.ts', line: 5, astro: { script: true, frames: false } });
        const withOptions = CONFIG('experimental: {\n        csp: {\n            algorithm: \'SHA-512\',\n            directives: ["default-src \'self\'", "img-src \'self\' https://images.example.com"],\n        },\n    },');
        expect(findContentSecurityPolicy(projectWith({ 'astro.config.mjs': withOptions }))).toEqual({ file: 'astro.config.mjs', line: 6, astro: { script: true, frames: true } });
    });

    it('is nothing to say when it is off, or already allows the agent', () => {
        expect(findContentSecurityPolicy(projectWith({ 'astro.config.mjs': CONFIG('experimental: { csp: false },') }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'astro.config.mjs': CONFIG('// experimental: { csp: true },') }))).toBeNull();
        expect(findContentSecurityPolicy(projectWith({ 'astro.config.mjs': CONFIG('integrations: [],') }))).toBeNull();
        const allowed = CONFIG('experimental: {\n        csp: {\n            scriptDirective: { resources: ["\'self\'", "https://cdn.ronza.ai"] },\n        },\n    },');
        expect(findContentSecurityPolicy(projectWith({ 'astro.config.mjs': allowed }))).toBeNull();
        // Frames are restricted too: the script's address alone is not enough.
        const framesToo = allowed.replace('scriptDirective:', 'directives: ["default-src \'self\'"],\n            scriptDirective:');
        expect(findContentSecurityPolicy(projectWith({ 'astro.config.mjs': framesToo }))).toEqual({ file: 'astro.config.mjs', line: 6, astro: { script: false, frames: true } });
        expect(findContentSecurityPolicy(projectWith({ 'astro.config.mjs': framesToo.replace('"default-src \'self\'"', '"default-src \'self\'", "frame-src https://widget.ronza.ai"') }))).toBeNull();
        // The same words in a file that is not Astro's settings say nothing.
        expect(findContentSecurityPolicy(projectWith({ 'src/settings.ts': 'export const features = {\n    experimental: { csp: true },\n};\n' }))).toBeNull();
    });
});

describe('the header\'s name in a TypeScript type', () => {
    it('is nothing to warn about: a type sets nothing, whatever its properties are typed as', () => {
        const types = [
            'type HeaderValue = string | undefined;\n\nexport interface SecurityHeaders {\n  "content-security-policy": HeaderValue;\n  "x-frame-options": HeaderValue;\n}\n',
            'import type { HeaderValue } from "./values";\n\nexport type SecurityHeaders = {\n  "content-security-policy": HeaderValue;\n};\n',
            'import type { Grade } from "./grades";\n\nexport interface Report extends Base {\n  url: string;\n  headers: {\n    "content-security-policy": Grade<string>;\n  };\n}\n',
            'export type Found = Partial<Other> & {\n  "Content-Security-Policy": Policy | null,\n};\n',
        ];
        for (const type of types) expect(findContentSecurityPolicy(projectWith({ 'src/types/headers.ts': type })), type).toBeNull();
        // A list of headers that is typed is still a list of headers.
        const typed = 'import { policy } from "./policy";\n\ninterface Headers {\n  [name: string]: string;\n}\n\nexport const securityHeaders: Headers = {\n  "Content-Security-Policy": policy,\n};\n';
        expect(findContentSecurityPolicy(projectWith({ 'src/headers.ts': typed }))).toEqual({ file: 'src/headers.ts', line: 8 });
    });
});
