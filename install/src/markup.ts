import { endOfLine, lineEndingOf, startOfLine } from './text.ts';

/**
 * The install line in an HTML page or an Astro layout: on a line of its own, just above the closing body tag.
 *
 * The edit is made only at the page's one real closing body tag. A `</body>` written inside a script (a string), a
 * style, a template or a comment is not the page's own, and a closing tag with more of the page after it is not
 * where a page ends. In both cases the page is left alone.
 */
export type ClosingBodyResult =
    | { readonly ok: true; readonly text: string }
    | { readonly ok: false; readonly reason: 'no-closing-body' | 'several-closing-bodies' | 'content-after-closing-body' };

export interface ClosingBodyOptions {
    /**
     * The file is an Astro file, not a plain HTML page. Two things differ there. An element may close itself
     * (`<script ... />`), and its attributes may hold expressions in braces, so a tag is read to its real end. And
     * the file may carry its own `<style>` and `<script>` blocks after the page's markup: they belong to the
     * component, not to the page that is sent, so they may follow the closing tag.
     */
    readonly astro?: boolean;
}

interface OpaqueSpan {
    readonly start: number;
    readonly end: number;
    readonly kind: 'top-block' | 'comment' | 'script' | 'style' | 'template';
}

const CLOSING_BODY_TAG = /<\/body\s*>/gi;
const OPENING_BODY_TAG = /<body(?=[\s>/])/gi;
const OPAQUE_OPENER = /<!--|<(script|style|template)\b/gi;
/** The code between `---` lines at the top of an Astro file (or the settings at the top of a generator's page). */
const TOP_BLOCK = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** The offset just after a quoted string that starts at `from`, with backslash escapes. */
function afterString(source: string, from: number): number {
    const quote = source[from];
    for (let index = from + 1; index < source.length; index += 1) {
        if (source[index] === '\\') index += 1;
        else if (source[index] === quote) return index + 1;
    }
    return source.length;
}

/** The offset just after a template literal that starts at `from`, stepping over each `${ ... }` in it. */
function afterTemplateLiteral(source: string, from: number): number {
    for (let index = from + 1; index < source.length; index += 1) {
        if (source[index] === '\\') index += 1;
        else if (source[index] === '`') return index + 1;
        else if (source[index] === '$' && source[index + 1] === '{') index = afterExpression(source, index + 1) - 1;
    }
    return source.length;
}

/** The offset just after the `}` that closes the `{` at `from`: braces nest, and strings and template literals are stepped over. */
function afterExpression(source: string, from: number): number {
    let index = from + 1;
    while (index < source.length) {
        const character = source[index];
        if (character === '}') return index + 1;
        if (character === '{') index = afterExpression(source, index);
        else if (character === '"' || character === '\'') index = afterString(source, index);
        else if (character === '`') index = afterTemplateLiteral(source, index);
        else index += 1;
    }
    return source.length;
}

/**
 * Reads the opening tag of an element in an Astro file, from its `<` at `start`, to its real end: a `>` inside a
 * quoted attribute value or inside an expression in braces is not the end. `selfClosing` says that the tag ends in
 * `/>`, so the element has no content and no closing tag.
 */
export function readOpeningTag(source: string, start: number): { end: number; selfClosing: boolean } {
    let index = start + 1;
    while (index < source.length) {
        const character = source[index];
        if (character === '>') return { end: index + 1, selfClosing: source[index - 1] === '/' };
        if (character === '"' || character === '\'') {
            // An attribute value in quotes has no escapes: it ends at the next quote of its kind.
            const closing = source.indexOf(character, index + 1);
            index = closing === -1 ? source.length : closing + 1;
        } else if (character === '{') {
            index = afterExpression(source, index);
        } else {
            index += 1;
        }
    }
    return { end: source.length, selfClosing: false };
}

/** The parts of the text that are not markup: comments, and what is inside script, style and template elements. */
function opaqueSpans(source: string, astro: boolean): OpaqueSpan[] {
    const spans: OpaqueSpan[] = [];
    let position = 0;
    const topBlock = TOP_BLOCK.exec(source);
    if (topBlock) {
        spans.push({ start: 0, end: topBlock[0].length, kind: 'top-block' });
        position = topBlock[0].length;
    }
    for (;;) {
        OPAQUE_OPENER.lastIndex = position;
        const opener = OPAQUE_OPENER.exec(source);
        if (!opener) return spans;
        let end = source.length;
        if (opener[0] === '<!--') {
            const closed = source.indexOf('-->', opener.index + 4);
            if (closed !== -1) end = closed + 3;
            spans.push({ start: opener.index, end, kind: 'comment' });
        } else {
            const kind = opener[1].toLowerCase() as 'script' | 'style' | 'template';
            // In an Astro file the tag is read to its real end, and may close itself: then only the tag is not
            // markup. In a plain HTML page a tag cannot close itself: the element runs on to its closing tag.
            const tag = astro ? readOpeningTag(source, opener.index) : null;
            if (tag?.selfClosing) {
                end = tag.end;
            } else {
                const closer = new RegExp(`</${kind}\\s*>`, 'gi');
                closer.lastIndex = tag ? tag.end : opener.index;
                const closed = closer.exec(source);
                if (closed) end = closed.index + closed[0].length;
            }
            spans.push({ start: opener.index, end, kind });
        }
        position = end;
    }
}

function isInside(spans: readonly OpaqueSpan[], offset: number): boolean {
    return spans.some((span) => offset >= span.start && offset < span.end);
}

/** The closing body tags that are markup, as `[start, end]`. */
function closingBodies(source: string, spans: readonly OpaqueSpan[]): Array<readonly [number, number]> {
    return [...source.matchAll(CLOSING_BODY_TAG)]
        .map((match) => [match.index, match.index + match[0].length] as const)
        .filter(([start]) => !isInside(spans, start));
}

/** How many closing body tags the page's markup has. */
export function countClosingBodies(source: string, options: ClosingBodyOptions = {}): number {
    return closingBodies(source, opaqueSpans(source, options.astro === true)).length;
}

/**
 * True when the file opens or closes a body in its own markup: it is a document, a page that is sent as it is (or a
 * layout or a component that holds the whole page), and not a piece that another file wraps.
 */
export function hasABodyOfItsOwn(source: string, options: ClosingBodyOptions = {}): boolean {
    const spans = opaqueSpans(source, options.astro === true);
    return closingBodies(source, spans).length > 0 || [...source.matchAll(OPENING_BODY_TAG)].some((match) => !isInside(spans, match.index));
}

/** The text with everything that is not markup taken out: comments, and the content of script, style and template elements. */
function markupOnly(source: string, spans: readonly OpaqueSpan[]): string {
    let markup = '';
    let position = 0;
    for (const span of spans) {
        markup += source.slice(position, Math.max(position, span.start));
        position = Math.max(position, span.end);
    }
    return markup + source.slice(position);
}

/**
 * True for a whole HTML document: it has a doctype or an html element, and it opens a head or a body. A piece that
 * a build puts into a page (a body alone, a card, a header) is not one, and is never a page to edit.
 */
export function isAWholeDocument(source: string): boolean {
    const markup = markupOnly(source, opaqueSpans(source, false));
    return /<!doctype\s+html|<html(?=[\s>])/i.test(markup) && /<(?:head|body)(?=[\s>])/i.test(markup);
}

/** True for an AMP page (`<html amp>` or `<html \u26a1>`): AMP allows no script of this kind, so the line cannot go there. */
export function isAnAmpPage(source: string): boolean {
    return /<html\b[^>]*?\s(?:amp|\u26a1)(?=[\s=>])/i.test(source);
}

const TEMPLATE_SYNTAX = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|<%[=-]?[\s\S]*?%>|@@include\(|<include\b|\$\{require\(/;

/**
 * True for a file a site generator or an include tool reads, not a page as it is sent: it starts with a block of
 * settings between `---` lines, or its markup holds template syntax (`{{ ... }}`, `{% ... %}`, `<%= ... %>`,
 * `@@include(`, `<include `, `${require(`). The same signs inside a script are a template the page fills in the
 * browser, and do not count.
 */
export function isAGeneratorTemplate(source: string): boolean {
    const spans = opaqueSpans(source, false);
    return spans.some((span) => span.kind === 'top-block') || TEMPLATE_SYNTAX.test(markupOnly(source, spans));
}

/**
 * True when only white space, comments and `</html>` follow the closing body tag; and, in an Astro file, the file's
 * own script and style blocks, read the same way as everywhere else (a self-closing one is the tag alone).
 */
function onlyTheEndFollows(source: string, from: number, spans: readonly OpaqueSpan[], astro: boolean): boolean {
    let rest = '';
    let position = from;
    for (const span of spans) {
        if (span.end <= from) continue;
        const mayFollow = span.kind === 'comment' || (astro && (span.kind === 'script' || span.kind === 'style'));
        if (!mayFollow) continue;
        rest += source.slice(position, Math.max(position, span.start));
        position = Math.max(position, span.end);
    }
    rest += source.slice(position);
    return /^\s*(?:<\/html\s*>)?\s*$/i.test(rest);
}

/** The indentation of the last line with something on it before `offset`, or null when there is none. */
function indentationOfLineBefore(source: string, offset: number): string | null {
    let lineStartOffset = offset;
    while (lineStartOffset > 0) {
        lineStartOffset = startOfLine(source, lineStartOffset - 1);
        const line = source.slice(lineStartOffset, endOfLine(source, lineStartOffset));
        if (line.trim() !== '') return /^[ \t]*/.exec(line)?.[0] ?? '';
    }
    return null;
}

export function insertAboveClosingBody(source: string, line: string, options: ClosingBodyOptions = {}): ClosingBodyResult {
    const astro = options.astro === true;
    const spans = opaqueSpans(source, astro);
    const closingTags = closingBodies(source, spans);
    if (closingTags.length === 0) return { ok: false, reason: 'no-closing-body' };
    if (closingTags.length > 1) return { ok: false, reason: 'several-closing-bodies' };

    const [tagOffset, tagEnd] = closingTags[0];
    if (!onlyTheEndFollows(source, tagEnd, spans, astro)) return { ok: false, reason: 'content-after-closing-body' };

    const lineStartOffset = startOfLine(source, tagOffset);
    const beforeTheTag = source.slice(lineStartOffset, tagOffset);
    const lineEnding = lineEndingOf(source);

    if (/^[ \t]*$/.test(beforeTheTag)) {
        // The usual page: the tag starts its line. The new line is indented like the line above it, which is the
        // last thing inside the body, unless that line is indented less than the tag itself.
        const indentationAbove = indentationOfLineBefore(source, lineStartOffset);
        const indentation = indentationAbove !== null && indentationAbove.startsWith(beforeTheTag) ? indentationAbove : beforeTheTag;
        return { ok: true, text: source.slice(0, lineStartOffset) + indentation + line + lineEnding + source.slice(lineStartOffset) };
    }

    // Something stands before the tag on its line (a page written on one line, say): the line is split there.
    const indentation = /^[ \t]*/.exec(beforeTheTag)?.[0] ?? '';
    return { ok: true, text: source.slice(0, tagOffset) + lineEnding + indentation + line + lineEnding + indentation + source.slice(tagOffset) };
}

const GENERATOR_META = /<meta\b[^>]*\bname\s*=\s*["']?generator["']?[^>]*>/i;
const CONTENT_ATTRIBUTE = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
/** What stands between "generated by" and the generator's name in a footer: spaces, a link, an image. */
const BETWEEN = '(?:\\s|&nbsp;|&#160;|<[^>]+>)*';
const KNOWN_GENERATORS: ReadonlyArray<readonly [RegExp, string]> = [
    [new RegExp(`generated\\s+(?:by|using|with)${BETWEEN}JSDoc`, 'i'), 'JSDoc'],
    [new RegExp(`generated\\s+(?:by|using|with)${BETWEEN}TypeDoc`, 'i'), 'TypeDoc'],
    [new RegExp(`(?:created|generated|built)\\s+(?:by|using|with)${BETWEEN}Sphinx`, 'i'), 'Sphinx'],
    [new RegExp(`generated\\s+(?:by|using|with|on[^<]{0,80}by)${BETWEEN}Doxygen`, 'i'), 'Doxygen'],
    // Doxygen's footer names it in the link and the image only: "Generated by <a href="https://www.doxygen.org/..."><img ...></a> 1.9.8".
    [/generated\s+(?:on[^<]{0,80})?by(?:\s|&nbsp;|&#160;)*<a\b[^>]*doxygen/i, 'Doxygen'],
    [/<!--\s*Generated by javadoc\b/i, 'Javadoc'],
    [new RegExp(`(?:generated|built|made)\\s+(?:by|using|with)${BETWEEN}MkDocs`, 'i'), 'MkDocs'],
    [new RegExp(`(?:generated|built)\\s+(?:by|using|with)${BETWEEN}(?:pdoc|rustdoc|Dokka|YARD|RDoc|ExDoc|DocFX)\\b`, 'i'), 'a documentation generator'],
];

/**
 * The program that wrote a page, when the page says that one did: the value of `<meta name="generator">` (its name,
 * without the version), or a footer or comment such as "Documentation generated by JSDoc", "Generated using
 * TypeDoc", "Created using Sphinx", "Generated by Doxygen", "Generated by javadoc". Null for a page that says
 * nothing of the kind. Such a page is written again at the generator's next run, so the line belongs in the
 * generator's template and not in the page.
 */
export function generatorOfPage(source: string): string | null {
    const meta = GENERATOR_META.exec(source);
    if (meta) {
        const content = CONTENT_ATTRIBUTE.exec(meta[0]);
        const value = (content ? (content[1] ?? content[2] ?? content[3]) : '').trim();
        // "Docusaurus v3.1.0", "Hugo 0.120.4", "mkdocs-1.5.3, mkdocs-material-9.4.6": the name is what comes before the version.
        const name = value.replace(/[\s,;-]*v?\d[\s\S]*$/, '').trim();
        return name === '' ? (value === '' ? 'a generator' : value.slice(0, 40)) : name.slice(0, 40);
    }
    for (const [pattern, name] of KNOWN_GENERATORS) if (pattern.test(source)) return name;
    return null;
}
