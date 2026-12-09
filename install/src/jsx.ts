import { parse } from '@babel/parser';
import { applyEdits, endOfLine, indentationOfLine, indentUnitOf, lineEndingOf, standsOnItsOwnLines, startOfLine, type LineEnding, type TextEdit } from './text.ts';

/**
 * Changes to `.tsx` and `.jsx` files. The parser is used only to find positions (the JSX passed to `render(...)`,
 * the `<body>` of a layout, the last import); the text is then changed at those positions, so every line the
 * installer does not touch keeps its exact bytes, comments and formatting included.
 */

export type EntryResult =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly reason: 'not-readable-as-code' | 'no-render-call' | 'several-render-calls' };

export type LayoutResult =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly reason: 'not-readable-as-code' | 'no-body-element' | 'several-body-elements' | 'body-closes-itself' };

/** How a file is written, so that added lines look like the lines around them. */
export interface SourceStyle {
    readonly quote: '\'' | '"';
    readonly semicolons: boolean;
    readonly indentUnit: string;
    readonly lineEnding: LineEnding;
}

/** A node of the parser's tree, as far as this file reads it. */
interface AstNode {
    readonly type: string;
    readonly start: number;
    readonly end: number;
    readonly [key: string]: unknown;
}

const KEYS_THAT_ARE_NOT_CHILDREN = new Set(['loc', 'extra', 'leadingComments', 'trailingComments', 'innerComments', 'comments', 'tokens', 'errors']);

function isNode(value: unknown): value is AstNode {
    return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string' && typeof (value as { start?: unknown }).start === 'number';
}

function visit(node: AstNode, parent: AstNode | null, onNode: (node: AstNode, parent: AstNode | null) => void): void {
    onNode(node, parent);
    for (const [key, value] of Object.entries(node)) {
        if (KEYS_THAT_ARE_NOT_CHILDREN.has(key)) continue;
        if (Array.isArray(value)) {
            for (const item of value) if (isNode(item)) visit(item, node, onNode);
        } else if (isNode(value)) {
            visit(value, node, onNode);
        }
    }
}

/** What the parser found: the program, and every comment with its position. */
interface ParsedSource {
    readonly program: AstNode;
    readonly comments: readonly AstNode[];
}

function parseSource(source: string, fileName: string): ParsedSource | null {
    const typescript = /\.(tsx|ts|mts|cts)$/i.test(fileName);
    try {
        const file = parse(source, { sourceType: 'module', plugins: typescript ? ['typescript', 'jsx'] : ['jsx'] });
        return { program: file.program as unknown as AstNode, comments: (file.comments ?? []) as unknown as AstNode[] };
    } catch {
        return null;
    }
}

function nodesOf(node: AstNode, key: string): AstNode[] {
    const value = node[key];
    return Array.isArray(value) ? value.filter(isNode) : [];
}

function nodeOf(node: AstNode, key: string): AstNode | null {
    const value = node[key];
    return isNode(value) ? value : null;
}

/** Reads the style from the text alone: the quotes and semicolons of the import lines, the indentation, the line ending. */
export function styleOfSource(source: string): SourceStyle {
    const importLines = source.split('\n').map((line) => line.trim()).filter((line) => /^import\b.*['"];?$/.test(line));
    const doubleQuoted = importLines.filter((line) => /"\s*;?$/.test(line)).length;
    let semicolons: boolean;
    if (importLines.length > 0) semicolons = importLines.filter((line) => line.endsWith(';')).length * 2 >= importLines.length;
    else semicolons = /;\s*$/m.test(source) || !/\S/.test(source);
    return {
        quote: importLines.length > 0 && doubleQuoted * 2 > importLines.length ? '"' : '\'',
        semicolons,
        indentUnit: indentUnitOf(source),
        lineEnding: lineEndingOf(source),
    };
}

/**
 * The end of the line that holds `from`, for adding a line after a statement. A comment that begins on that line and
 * runs over the following lines is stepped over, so the new line never lands inside it. Null when something other
 * than white space and comments stands between `from` and that end: the caller then adds right at `from`.
 */
function endOfLineOutsideComments(source: string, comments: readonly AstNode[], from: number): number | null {
    let at = endOfLine(source, from);
    for (let steps = 0; steps < 100; steps += 1) {
        const running = comments.find((comment) => comment.start < at && comment.end > at);
        if (!running) break;
        at = endOfLine(source, running.end);
    }
    let between = source.slice(from, at);
    for (const comment of comments) {
        if (comment.start >= from && comment.end <= at) between = between.replace(source.slice(comment.start, comment.end), '');
    }
    return /^\s*$/.test(between) ? at : null;
}

/**
 * The import line, placed by the parser's own positions: after the last import; or, in a file that has none, after
 * its directives (`'use client'`); or else just before the first statement, which leaves a byte-order mark, a
 * hashbang and the comments at the top of the file where they are.
 */
function importEdit(source: string, parsed: ParsedSource, specifier: string, packageName: string, style: SourceStyle): TextEdit {
    const { program, comments } = parsed;
    const importLine = `import { ${specifier} } from ${style.quote}${packageName}${style.quote}${style.semicolons ? ';' : ''}`;
    const imports = nodesOf(program, 'body').filter((node) => node.type === 'ImportDeclaration');
    const lastImport = imports[imports.length - 1];
    if (lastImport) {
        const at = endOfLineOutsideComments(source, comments, lastImport.end) ?? lastImport.end;
        return { start: at, end: at, text: style.lineEnding + importLine };
    }
    const directives = nodesOf(program, 'directives');
    const lastDirective = directives[directives.length - 1];
    if (lastDirective) {
        const at = endOfLineOutsideComments(source, comments, lastDirective.end) ?? lastDirective.end;
        return { start: at, end: at, text: style.lineEnding + style.lineEnding + importLine };
    }
    const firstStatement = nodesOf(program, 'body')[0];
    const at = firstStatement ? firstStatement.start : source.length;
    return { start: at, end: at, text: importLine + style.lineEnding + style.lineEnding };
}

/** Puts `element` right after `node`: on a new line with the same indentation when the node has its line to itself, otherwise directly behind it. */
function siblingAfter(source: string, node: AstNode, element: string, style: SourceStyle): TextEdit {
    if (standsOnItsOwnLines(source, node.start, node.end)) {
        return { start: node.end, end: node.end, text: style.lineEnding + indentationOfLine(source, node.start) + element };
    }
    return { start: node.end, end: node.end, text: element };
}

/** True when moving the node's lines one step to the right would change a string that runs over several lines. */
function holdsTextOverSeveralLines(source: string, node: AstNode): boolean {
    let found = false;
    visit(node, null, (inner) => {
        if ((inner.type === 'StringLiteral' || inner.type === 'TemplateLiteral') && source.slice(inner.start, inner.end).includes('\n')) found = true;
    });
    return found;
}

/** Wraps a root component that has no wrapper in a fragment, with `element` beside it. */
function fragmentAround(source: string, node: AstNode, element: string, style: SourceStyle): TextEdit[] {
    // A comma may follow the component when it is an argument on a line of its own: `<App />,`.
    if (!standsOnItsOwnLines(source, node.start, node.end, /^[ \t]*,?[ \t]*$/)) {
        return [
            { start: node.start, end: node.start, text: '<>' },
            { start: node.end, end: node.end, text: `${element}</>` },
        ];
    }
    const indentation = source.slice(startOfLine(source, node.start), node.start);
    const nodeText = source.slice(node.start, node.end);
    const inner = holdsTextOverSeveralLines(source, node) ? '' : style.indentUnit;
    const movedText = inner === '' ? nodeText : nodeText.replace(/(\r?\n)(?=[^\r\n])/g, `$1${inner}`);
    const lineBreak = style.lineEnding;
    return [{
        start: node.start,
        end: node.end,
        text: `<>${lineBreak}${indentation}${inner}${movedText}${lineBreak}${indentation}${inner}${element}${lineBreak}${indentation}</>`,
    }];
}

function jsxName(element: AstNode): string {
    const opening = nodeOf(element, 'openingElement');
    const name = opening ? nodeOf(opening, 'name') : null;
    if (!name) return '';
    if (name.type === 'JSXIdentifier') return String(name.name);
    if (name.type === 'JSXMemberExpression') {
        const property = nodeOf(name, 'property');
        return property ? String(property.name) : '';
    }
    return '';
}

/**
 * A component that only wraps: it shows whatever children it is given and adds nothing of its own to the page, so
 * one more child beside the others is safe. Fragments, StrictMode, Suspense, context providers, routers and error
 * boundaries. Anything else may read its children (a list of routes does), so the installer never adds a child to it.
 */
function isPlainWrapper(node: AstNode): boolean {
    if (node.type === 'JSXFragment') return true;
    if (node.type !== 'JSXElement' || nodeOf(node, 'closingElement') === null) return false;
    return /^(StrictMode|Fragment|Suspense)$|Provider$|Router$|Boundary$/.test(jsxName(node));
}

function isJsx(node: AstNode | undefined): node is AstNode {
    return node !== undefined && (node.type === 'JSXElement' || node.type === 'JSXFragment');
}

/** The children that are something: not the white space between tags, not a comment in braces. */
function childrenThatCount(node: AstNode): AstNode[] {
    return nodesOf(node, 'children').filter((child) => {
        if (child.type === 'JSXText') return String(child.value).trim() !== '';
        if (child.type === 'JSXExpressionContainer') return nodeOf(child, 'expression')?.type !== 'JSXEmptyExpression';
        return true;
    });
}

/**
 * Adds the import and renders `widgetElement` once in a React entry file: beside the root component, inside the
 * wrappers (StrictMode, providers) that already wrap it. The file must call `render(...)` with JSX exactly once.
 */
export function addWidgetToEntry(source: string, options: { fileName: string; widgetElement: string }): EntryResult {
    const parsed = parseSource(source, options.fileName);
    if (!parsed) return { ok: false, reason: 'not-readable-as-code' };
    const { program } = parsed;

    const renderedTrees: AstNode[] = [];
    visit(program, null, (node) => {
        if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression') return;
        const callee = nodeOf(node, 'callee');
        const property = callee && (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') && callee.computed !== true ? nodeOf(callee, 'property') : null;
        const firstArgument = nodesOf(node, 'arguments')[0];
        if (property?.type === 'Identifier' && property.name === 'render' && isJsx(firstArgument)) renderedTrees.push(firstArgument);
    });
    if (renderedTrees.length === 0) return { ok: false, reason: 'no-render-call' };
    if (renderedTrees.length > 1) return { ok: false, reason: 'several-render-calls' };

    const style = styleOfSource(source);
    const edits: TextEdit[] = [importEdit(source, parsed, 'RonzaWidget', '@ronza.ai/react', style)];

    // Walk down through the wrappers to the root component.
    let wrapper: AstNode | null = null;
    let current = renderedTrees[0];
    let placed = false;
    while (isPlainWrapper(current)) {
        const children = childrenThatCount(current);
        if (children.length === 0) break;
        if (children.length === 1 && isJsx(children[0])) {
            wrapper = current;
            current = children[0];
            continue;
        }
        // A wrapper that already holds several things: the widget becomes its last child.
        edits.push(siblingAfter(source, children[children.length - 1], options.widgetElement, style));
        placed = true;
        break;
    }
    if (!placed) {
        if (wrapper) edits.push(siblingAfter(source, current, options.widgetElement, style));
        else edits.push(...fragmentAround(source, current, options.widgetElement, style));
    }
    return { ok: true, text: applyEdits(source, edits) };
}

/** True when the file's JSX has an `<html>` element: in a Next.js app folder, that is what makes a layout a root layout. */
export function rendersTheHtmlElement(source: string, fileName: string): boolean {
    const parsed = parseSource(source, fileName);
    if (!parsed) return false;
    let found = false;
    visit(parsed.program, null, (node) => {
        if (node.type !== 'JSXOpeningElement') return;
        const name = nodeOf(node, 'name');
        if (name?.type === 'JSXIdentifier' && name.name === 'html') found = true;
    });
    return found;
}

/**
 * Adds the import of the chat component and renders `<RonzaChat />` as the last child of the `<body>` element of a
 * Next.js root layout. That is inside the body, after the page's content, however the content is written: wrapped
 * in providers, chosen by a condition, or handed to another component. Every visitor gets it.
 *
 * The file must hold exactly one `<body>` element, with an opening and a closing tag. When the body comes from
 * another component there is nothing here to add to, and the file is not edited.
 */
export function addChatToLayout(source: string, options: { fileName: string }): LayoutResult {
    const parsed = parseSource(source, options.fileName);
    if (!parsed) return { ok: false, reason: 'not-readable-as-code' };

    const bodies: AstNode[] = [];
    visit(parsed.program, null, (node) => {
        if (node.type === 'JSXElement' && jsxName(node) === 'body') bodies.push(node);
    });
    if (bodies.length === 0) return { ok: false, reason: 'no-body-element' };
    if (bodies.length > 1) return { ok: false, reason: 'several-body-elements' };
    const body = bodies[0];
    const closingTag = nodeOf(body, 'closingElement');
    if (closingTag === null) return { ok: false, reason: 'body-closes-itself' };

    const style = styleOfSource(source);
    const children = childrenThatCount(body);
    const lastChild = children[children.length - 1];
    const component = lastChild
        ? siblingAfter(source, lastChild, '<RonzaChat />', style)
        // An empty body: the component is its first and last child.
        : { start: closingTag.start, end: closingTag.start, text: '<RonzaChat />' };
    return { ok: true, text: applyEdits(source, [importEdit(source, parsed, 'RonzaChat', './ronza-chat', style), component]) };
}

/** The new file of a Next.js app: a client component that renders the widget, for the server layout to render. */
export function chatComponentSource(options: { widgetElement: string; style: SourceStyle }): string {
    const { quote, semicolons, indentUnit, lineEnding } = options.style;
    const semicolon = semicolons ? ';' : '';
    return [
        `${quote}use client${quote}${semicolon}`,
        '',
        `import { RonzaWidget } from ${quote}@ronza.ai/react${quote}${semicolon}`,
        '',
        '/** The Ronza chat agent, for the root layout. A client component: the chat runs in the browser only. */',
        'export function RonzaChat() {',
        `${indentUnit}return ${options.widgetElement}${semicolon}`,
        '}',
        '',
    ].join(lineEnding);
}
