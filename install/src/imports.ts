import path from 'node:path';
import { parse } from '@babel/parser';
import { isFile, parseJson, readText } from './files.ts';

/**
 * What a layout renders, followed from file to file through the project's own imports. This answers one question
 * of a layout: is a sign-in form on every page, because a component the layout renders holds one?
 *
 * The answer is followed by NAME, not by file. A layout that imports `AuthProvider` from a file renders what
 * `AuthProvider` renders: its own code, the components of the same file it uses, and what those import in turn.
 * Another export of that file (a `LoginForm` that only the login page renders) is not on every page and does not
 * count. A name is followed through files that only pass it on (`export { Header } from './header'`, `export *
 * from './header'`, a folder's index file), which cost no step.
 *
 * Where a name cannot be followed the file is taken whole, which is the cautious reading (it asks, where the
 * other would say nothing): a file that cannot be read as code, a file that is not code the parser reads
 * (`.astro`, `.vue`, `.svelte`, `.mdx`: all of it, and everything it imports), a namespace import, a name the
 * file does not export in a way that is recognised, and a module imported inside a component by a path written
 * out (`import('./login-dialog')`).
 *
 * Not followed: a path that is built when the program runs, a package, and anything further than `STEPS_FOLLOWED`
 * imports from the layout or past `MOST_FILES_READ` files.
 */

/** How many imports away from the layout a component is still looked at: the header, what it renders, and two more. */
export const STEPS_FOLLOWED = 4;
/**
 * The most files read for one layout, nearest first. What a layout renders is a few dozen files in a large app;
 * this bounds an app whose layout reaches a whole component library, so that the plan still comes at once.
 */
export const MOST_FILES_READ = 200;

/** What a file that renders something is called. Styles, images and data hold no form. */
const COMPONENT_OR_CODE = /\.(?:[cm]?[jt]sx?|astro|vue|svelte|mdx)$/;
/** Code the parser reads. The other kinds are taken whole. */
const PARSED = /\.[cm]?[jt]sx?$/;
const ENDINGS = ['', '.tsx', '.jsx', '.ts', '.js', '.astro', '.vue', '.svelte', '/index.tsx', '/index.jsx', '/index.ts', '/index.js'];

/** One piece of what a layout renders: a component's own code, or a whole file. */
export interface RenderedPiece {
    /** From the project's folder, with forward slashes. */
    readonly file: string;
    readonly text: string;
}

/** Where a name of a module comes from in another file: `name` is the other file's export, `*` for all of it. */
interface From {
    readonly from: string;
    readonly name: string;
}

interface Declaration {
    readonly start: number;
    readonly end: number;
    /** The names its code uses: components it renders, functions it calls. */
    readonly uses: readonly string[];
    /** Modules it imports by a path written out, when it runs. */
    readonly importsWhenRun: readonly string[];
}

interface Code {
    readonly declarations: ReadonlyMap<string, Declaration>;
    readonly imports: ReadonlyMap<string, From>;
    /** An exported name is a name of this file (`local`), or comes from another file. */
    readonly exports: ReadonlyMap<string, { readonly local: string } | From>;
    readonly everythingFrom: readonly string[];
}

interface Module {
    readonly source: string;
    /** Null for a file that is taken whole. */
    readonly code: Code | null;
    /** For a file taken whole: everything it imports, with the names. */
    readonly allImports: readonly From[];
}

interface AstNode {
    readonly type: string;
    readonly start: number;
    readonly end: number;
    readonly [key: string]: unknown;
}

function isNode(value: unknown): value is AstNode {
    return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string' && typeof (value as { start?: unknown }).start === 'number';
}

/** Types are not rendered: a name used only as a type is not a use. */
const KEYS_THAT_ARE_NOT_CHILDREN = new Set(['loc', 'extra', 'leadingComments', 'trailingComments', 'innerComments', 'typeAnnotation', 'typeParameters', 'returnType']);

function nameOf(node: unknown): string | null {
    if (!isNode(node)) return null;
    if (node.type === 'Identifier' || node.type === 'JSXIdentifier') return typeof node.name === 'string' ? node.name : null;
    return node.type === 'StringLiteral' && typeof node.value === 'string' ? node.value : null;
}

const HAS_A_PROPERTY = new Set(['MemberExpression', 'OptionalMemberExpression', 'JSXMemberExpression']);
const HAS_A_KEY = new Set(['ObjectProperty', 'ObjectMethod', 'ClassMethod', 'ClassProperty']);

/** The names a piece of code uses, and the modules it imports by a written-out path when it runs. Names of properties and attributes are not uses. */
function usesOf(root: AstNode): { uses: string[]; importsWhenRun: string[] } {
    const uses = new Set<string>();
    const importsWhenRun: string[] = [];
    function visit(node: AstNode, parent: AstNode | null): void {
        if ((node.type === 'Identifier' || node.type === 'JSXIdentifier') && typeof node.name === 'string') {
            const isAPropertyName = parent !== null && (
                (HAS_A_PROPERTY.has(parent.type) && parent.property === node && parent.computed !== true)
                || (HAS_A_KEY.has(parent.type) && parent.key === node && parent.computed !== true && parent.shorthand !== true)
                || (parent.type === 'JSXAttribute' && parent.name === node)
            );
            if (!isAPropertyName) uses.add(node.name);
        }
        if ((node.type === 'CallExpression' && isNode(node.callee) && node.callee.type === 'Import') || node.type === 'ImportExpression') {
            const target = nameOf(node.type === 'ImportExpression' ? node.source : (node.arguments as unknown[] | undefined)?.[0]);
            if (target !== null) importsWhenRun.push(target);
        }
        for (const [key, value] of Object.entries(node)) {
            if (KEYS_THAT_ARE_NOT_CHILDREN.has(key)) continue;
            if (Array.isArray(value)) {
                for (const item of value) if (isNode(item)) visit(item, node);
            } else if (isNode(value)) {
                visit(value, node);
            }
        }
    }
    visit(root, null);
    return { uses: [...uses], importsWhenRun };
}

/** The names a declaration gives: `const { a, b: [c] } = ...` gives a and c. */
function namesGiven(pattern: unknown): string[] {
    if (!isNode(pattern)) return [];
    if (pattern.type === 'Identifier') return typeof pattern.name === 'string' ? [pattern.name] : [];
    if (pattern.type === 'ObjectPattern') return (pattern.properties as unknown[]).flatMap((property) => (isNode(property) ? namesGiven(property.type === 'RestElement' ? property.argument : property.value) : []));
    if (pattern.type === 'ArrayPattern') return (pattern.elements as unknown[]).flatMap(namesGiven);
    if (pattern.type === 'AssignmentPattern') return namesGiven(pattern.left);
    return pattern.type === 'RestElement' ? namesGiven(pattern.argument) : [];
}

/** What stands for the value of `export default <expression>`, which has no name of its own. */
const DEFAULT_EXPRESSION = '*default*';

/** The file as code: what it declares, imports and exports. Null when the parser cannot read it. */
function readAsCode(source: string, fileName: string): Code | null {
    // A `.ts` file may write a type cast as `<T>value`, which is not JSX: it is read without JSX first.
    let attempts: Array<Array<'typescript' | 'jsx'>> = [['jsx']];
    if (/\.[cm]?ts$/i.test(fileName)) attempts = [['typescript'], ['typescript', 'jsx']];
    else if (/\.tsx$/i.test(fileName)) attempts = [['typescript', 'jsx']];
    let program: AstNode | null = null;
    for (const plugins of attempts) {
        try {
            program = parse(source, { sourceType: 'module', plugins }).program as unknown as AstNode;
            break;
        } catch {
            // Not readable this way.
        }
    }
    if (program === null) return null;

    const declarations = new Map<string, Declaration>();
    const imports = new Map<string, From>();
    const exports = new Map<string, { local: string } | From>();
    const everythingFrom: string[] = [];
    function declare(names: readonly string[], node: AstNode): void {
        const declaration: Declaration = { start: node.start, end: node.end, ...usesOf(node) };
        for (const name of names) declarations.set(name, declaration);
    }
    /** Declares what a statement declares, and gives the names. */
    function declared(statement: AstNode): string[] {
        if (statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') {
            const name = nameOf(statement.id);
            if (name === null) return [];
            declare([name], statement);
            return [name];
        }
        if (statement.type !== 'VariableDeclaration') return [];
        return (statement.declarations as unknown[]).filter(isNode).flatMap((declarator) => {
            const names = namesGiven(declarator.id);
            declare(names, declarator);
            return names;
        });
    }
    for (const statement of (program.body as unknown[]).filter(isNode)) {
        const from = nameOf(statement.source);
        if (statement.type === 'ImportDeclaration') {
            if (from === null || statement.importKind === 'type' || statement.importKind === 'typeof') continue;
            for (const specifier of (statement.specifiers as unknown[]).filter(isNode)) {
                const local = nameOf(specifier.local);
                if (local === null || specifier.importKind === 'type' || specifier.importKind === 'typeof') continue;
                let name: string | null = nameOf(specifier.imported);
                if (specifier.type === 'ImportDefaultSpecifier') name = 'default';
                else if (specifier.type === 'ImportNamespaceSpecifier') name = '*';
                if (name !== null) imports.set(local, { from, name });
            }
        } else if (statement.type === 'ExportAllDeclaration') {
            if (from !== null && statement.exportKind !== 'type') everythingFrom.push(from);
        } else if (statement.type === 'ExportNamedDeclaration') {
            if (statement.exportKind === 'type') continue;
            if (isNode(statement.declaration)) for (const name of declared(statement.declaration)) exports.set(name, { local: name });
            for (const specifier of (statement.specifiers as unknown[]).filter(isNode)) {
                const exported = nameOf(specifier.exported);
                if (exported === null || specifier.exportKind === 'type') continue;
                if (specifier.type === 'ExportNamespaceSpecifier') {
                    if (from !== null) exports.set(exported, { from, name: '*' });
                    continue;
                }
                const local = nameOf(specifier.local);
                if (local !== null) exports.set(exported, from === null ? { local } : { from, name: local });
            }
        } else if (statement.type === 'ExportDefaultDeclaration') {
            const value = statement.declaration;
            if (!isNode(value)) continue;
            const named = value.type === 'Identifier' ? nameOf(value) : declared(value)[0] ?? null;
            if (named === null) declare([DEFAULT_EXPRESSION], value);
            exports.set('default', { local: named ?? DEFAULT_EXPRESSION });
        } else {
            declared(statement);
        }
    }
    return { declarations, imports, exports, everythingFrom };
}

/**
 * The imports of a file that is taken whole, as text: `import Default, { A, B as C } from './x'`, `import * as all
 * from './x'`, `import('./x')` and `export ... from './x'`.
 */
const IMPORT_AS_TEXT = /\bimport\s+(?!type\b)([\w$*{}\s,]+?)\s+from\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\bexport\s+(?!type\b)(?:\*|\{[^}]*\})\s*from\s+['"]([^'"]+)['"]/g;

function importsAsText(source: string): From[] {
    const found: From[] = [];
    for (const match of source.matchAll(IMPORT_AS_TEXT)) {
        const [, names, from, whenRun, passedOn] = match;
        if (from === undefined) {
            found.push({ from: whenRun ?? passedOn, name: '*' });
            continue;
        }
        const braces = /\{([^}]*)\}/.exec(names);
        const outside = names.replace(/\{[^}]*\}/, '').split(',').map((part) => part.trim()).filter((part) => part !== '');
        for (const part of outside) found.push({ from, name: part.startsWith('*') ? '*' : 'default' });
        for (const part of (braces?.[1] ?? '').split(',').map((entry) => entry.trim())) {
            if (part !== '' && !part.startsWith('type ')) found.push({ from, name: part.split(/\s+as\s+/)[0] });
        }
    }
    return found;
}

/** JSON as tsconfig.json is written: comments, and a comma after the last entry, are allowed there. */
function parseSettings(text: string): unknown {
    let plain = '';
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (character === '"') {
            const start = index;
            index += 1;
            while (index < text.length && text[index] !== '"') index += text[index] === '\\' ? 2 : 1;
            plain += text.slice(start, index + 1);
        } else if (character === '/' && text[index + 1] === '/') {
            const lineEnd = text.indexOf('\n', index);
            index = lineEnd === -1 ? text.length : lineEnd - 1;
        } else if (character === '/' && text[index + 1] === '*') {
            const commentEnd = text.indexOf('*/', index + 2);
            index = commentEnd === -1 ? text.length : commentEnd + 1;
        } else {
            plain += character;
        }
    }
    return parseJson(plain.replace(/,(\s*[}\]])/g, '$1'));
}

/** Where imports that name no folder are read from, by the project's `tsconfig.json` or `jsconfig.json`. */
interface BaseAndPaths {
    /** A project path, or null when none is set. */
    readonly baseUrl: string | null;
    /** `@/*` to `./src/*`: the pattern's two halves around its star (`after` is null for a pattern with none), and where it points. */
    readonly paths: ReadonlyArray<{ readonly before: string; readonly after: string | null; readonly targets: readonly string[] }>;
}

function baseAndPathsOf(folder: string): BaseAndPaths {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
        const text = readText(path.join(folder, name));
        if (text === null) continue;
        try {
            const options = (parseSettings(text) as { compilerOptions?: { baseUrl?: unknown; paths?: unknown } } | null)?.compilerOptions ?? {};
            const baseUrl = typeof options.baseUrl === 'string' ? path.posix.normalize(options.baseUrl.split('\\').join('/')) : null;
            const paths = Object.entries(typeof options.paths === 'object' && options.paths !== null ? options.paths : {}).flatMap(([pattern, targets]) => {
                if (!Array.isArray(targets)) return [];
                const star = pattern.indexOf('*');
                // What a pattern points to is read from the base folder, or from the folder of the settings file.
                const inProject = targets.filter((target): target is string => typeof target === 'string').map((target) => path.posix.normalize(path.posix.join(baseUrl ?? '.', target)));
                return [{ before: star === -1 ? pattern : pattern.slice(0, star), after: star === -1 ? null : pattern.slice(star + 1), targets: inProject }];
            });
            // The longest pattern first, as TypeScript chooses.
            return { baseUrl, paths: paths.sort((first, second) => second.before.length - first.before.length) };
        } catch {
            // Not readable: the conventions still hold.
        }
    }
    return { baseUrl: null, paths: [] };
}

/** A name of a file to look at: an export of the file, or (`local`) a name inside it. */
interface Unit {
    readonly file: string;
    readonly name: string;
    readonly local?: true;
    /** The file was reached by `export * from`: it may not have the name at all. */
    readonly passedOn?: true;
}

/**
 * Follows what layouts render in one project. Files are read once and kept. `piecesRenderedBy` gives, nearest
 * first, the pieces of code that are on the page when `file` is rendered: `whole` for a file that is all template
 * (an Astro layout), otherwise what its default export renders.
 */
export function followerOfImports(folder: string): { readonly piecesRenderedBy: (file: string, whole?: boolean) => Generator<RenderedPiece> } {
    const modules = new Map<string, Module | null>();
    const resolved = new Map<string, string | null>();
    let settings: BaseAndPaths | null = null;

    function moduleOf(file: string): Module | null {
        if (!modules.has(file)) {
            const source = readText(path.join(folder, file));
            const code = source !== null && PARSED.test(file) ? readAsCode(source, file) : null;
            modules.set(file, source === null ? null : { source, code, allImports: code === null ? importsAsText(source) : [] });
        }
        return modules.get(file) ?? null;
    }

    /**
     * The project file an import names, or null for a package and for a file that is not there. A path that starts
     * with a dot is read from the importing file's folder. Any other is tried as the project's settings say
     * (`paths`, then `baseUrl`), and then by convention: `@/x` and `~/x` from `src` and from the project's folder.
     */
    function fileOf(fromFile: string, target: string): string | null {
        const key = `${target.startsWith('.') ? path.posix.dirname(fromFile) : ''}\n${target}`;
        if (resolved.has(key)) return resolved.get(key) ?? null;
        settings ??= baseAndPathsOf(folder);
        const bases: string[] = [];
        if (target.startsWith('.')) {
            bases.push(path.posix.join(path.posix.dirname(fromFile), target));
        } else {
            for (const pattern of settings.paths) {
                const fits = pattern.after === null
                    ? target === pattern.before
                    : target.startsWith(pattern.before) && target.endsWith(pattern.after) && target.length >= pattern.before.length + pattern.after.length;
                if (!fits) continue;
                const star = pattern.after === null ? '' : target.slice(pattern.before.length, target.length - pattern.after.length);
                bases.push(...pattern.targets.map((place) => place.replace('*', star)));
                break;
            }
            if (settings.baseUrl !== null) bases.push(path.posix.join(settings.baseUrl, target));
            if (/^[@~]/.test(target)) bases.push(`src/${target.replace(/^[@~]\/?/, '')}`, target.replace(/^[@~]\/?/, ''));
        }
        let found: string | null = null;
        for (const base of bases) {
            const normal = path.posix.normalize(base);
            // Never out of the project, and never into other people's code.
            if (normal.startsWith('..') || path.posix.isAbsolute(normal) || normal.split('/').includes('node_modules')) continue;
            found = ENDINGS.map((ending) => normal + ending).find((candidate) => COMPONENT_OR_CODE.test(candidate) && isFile(path.join(folder, candidate))) ?? null;
            if (found !== null) break;
        }
        resolved.set(key, found);
        return found;
    }

    function* piecesRenderedBy(start: string, whole: boolean = false): Generator<RenderedPiece> {
        const seen = new Set<string>();
        const filesRead = new Set<string>();
        let level: Unit[] = [{ file: start, name: whole ? '*' : 'default' }];
        for (let steps = 0; steps <= STEPS_FOLLOWED && level.length > 0; steps += 1) {
            const next: Unit[] = [];
            // The level grows while it is read: a name passed on, or used in the same file, is at the same distance.
            for (let index = 0; index < level.length; index += 1) {
                const unit = level[index];
                if (seen.has(`${unit.file}\n*`)) continue;
                if (!filesRead.has(unit.file)) {
                    if (filesRead.size >= MOST_FILES_READ) continue;
                    filesRead.add(unit.file);
                }
                const module = moduleOf(unit.file);
                if (module === null) continue;
                // A file that is taken whole is looked at once, whichever of its names is asked for.
                const key = module.code === null ? `${unit.file}\n*` : `${unit.file}\n${unit.local ? 'local ' : ''}${unit.name}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const here = (name: string, more: Partial<Unit> = {}) => level.push({ file: unit.file, name, ...more });
                const elsewhere = (list: Unit[], from: From, more: Partial<Unit> = {}) => {
                    const file = fileOf(unit.file, from.from);
                    if (file !== null) list.push({ file, name: from.name, ...more });
                };
                const code = module.code;
                if (code === null) {
                    // Taken whole: all of its text, and everything it imports.
                    yield { file: unit.file, text: module.source };
                    for (const from of module.allImports) elsewhere(next, from);
                } else if (unit.name === '*' && !unit.local) {
                    // All of a file that is code: its text, what it imports, and what it passes on.
                    yield { file: unit.file, text: module.source };
                    for (const from of code.imports.values()) elsewhere(next, from);
                    for (const exported of code.exports.values()) if ('from' in exported) elsewhere(level, exported);
                    for (const from of code.everythingFrom) elsewhere(level, { from, name: '*' });
                    for (const declaration of new Set(code.declarations.values())) for (const from of declaration.importsWhenRun) elsewhere(next, { from, name: '*' });
                } else if (!unit.local) {
                    const exported = code.exports.get(unit.name);
                    if (exported === undefined) {
                        // Not an export that is written here: a file it passes everything on from may have it.
                        for (const from of code.everythingFrom) elsewhere(level, { from, name: unit.name }, { passedOn: true });
                        // Or the file exports in a way that is not read here: all of it then, unless it was only a place to look.
                        if (code.everythingFrom.length === 0 && !unit.passedOn) here('*');
                    } else if ('from' in exported) {
                        elsewhere(level, exported);
                    } else if (!code.declarations.has(exported.local) && code.imports.has(exported.local)) {
                        // Imported and exported again: passed on, like `export ... from`.
                        elsewhere(level, code.imports.get(exported.local) as From);
                    } else {
                        here(exported.local, { local: true });
                    }
                } else if (code.declarations.has(unit.name)) {
                    const declaration = code.declarations.get(unit.name) as Declaration;
                    yield { file: unit.file, text: module.source.slice(declaration.start, declaration.end) };
                    for (const name of declaration.uses) if (name !== unit.name && (code.declarations.has(name) || code.imports.has(name))) here(name, { local: true });
                    for (const from of declaration.importsWhenRun) elsewhere(next, { from, name: '*' });
                } else if (code.imports.has(unit.name)) {
                    // A name of this file that is another file's: one step further.
                    elsewhere(next, code.imports.get(unit.name) as From);
                }
            }
            level = next;
        }
    }

    return { piecesRenderedBy };
}
