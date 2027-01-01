// Platform-neutral synchronous source graph: the loader and in-memory host. It imports neither
// the front end nor the module checker, so `modules.ts`, `module-check.ts` and `frontend.ts`
// can share it without a cycle.
import { readSourceLayoutTolerant } from '../parser-generator/lexer.ts';
import { Failed } from './frontend/recovery.ts';
import { declarationIdentity } from './frontend/identity.ts';
import { CompileError } from './core/errors.ts';
import { parseSource, type Parse } from './parse.ts';
import { indexDocComments, type DocIndex } from './frontend/doc-comments.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import { locate, type Diagnostic } from './diagnostics.ts';
import type { CheckOptions, GraphOptions } from './check-options.ts';
import { synthesizeEntry } from './document-cells.ts';
import {
    isHeader,
    isTypeDecl,
    type Decl,
    type HeaderItem,
    type ImportItem,
    type TopItem,
} from './frontend/ast.ts';
import { rewritePure } from './frontend/pure.ts';
import { declaredInts } from './frontend/mode.ts';
import {
    schemaLibrarySource,
    schemaModuleId,
    schemaModulePath,
} from './frontend/schema-library.ts';
import { jsonLibrarySource, jsonModuleId, jsonModulePath } from './frontend/json-library.ts';
import { rngLibrarySource, rngModuleId, rngModulePath } from './frontend/rng-library.ts';
import {
    taskLibrarySource,
    taskModuleId,
    taskModulePath,
    taskTypeName,
} from './frontend/task-library.ts';
import {
    importFilename,
    ModuleHostError,
    moduleDirectory,
    normalizeModulePath,
    typeIdentifier,
    validateImportPath,
} from './module-path.ts';
export { ModuleHostError } from './module-path.ts';

export type ImportRequest = {
    path: string;
    importer: SourceUnit;
    sourceRoot: string;
    /** Where the importer writes the import, if it does. */
    loc?: number;
    /**
     * The compilation this import belongs to: one object per `loadModuleGraph` call. A host may
     * remember what it learned about the files for that compilation only, never longer.
     */
    compilation?: object;
};
/** Implementations enforce exact requested spelling before canonicalizing aliases/symlinks. */
export interface ModuleHost {
    load(request: ImportRequest): SourceUnit;
}
export type ModuleEdge = { item: ImportItem; target: ModuleUnit };
export type ModuleUnit = {
    source: SourceUnit;
    /** Prepared AST without imports or headers, ready for per-file checking. */
    items: Exclude<TopItem, ImportItem | HeaderItem>[];
    imports: ModuleEdge[];
    headers: HeaderItem[];
    /** Capitalized canonical filename, or undefined for a program. */
    typeName?: string;
    /** The file's documentation index, cached with this immutable source snapshot. */
    docs: DocIndex;
    damaged?: { values: Map<string, Diagnostic>; types: Map<string, Diagnostic> };
    interruptedSignatures?: Decl[];
};

/** The compiler-supplied modules that a program imports by a bare name, with no loader. */
const importableLibraries: ReadonlyMap<string, SourceUnit> = new Map([
    ['Json', { id: jsonModuleId, path: jsonModulePath, text: jsonLibrarySource }],
    ['Rng', { id: rngModuleId, path: rngModulePath, text: rngLibrarySource }],
]);

/** Whether an import names a compiler-supplied module, which needs no file. */
export function isSuppliedImport(specifier: string): boolean {
    return importableLibraries.has(specifier);
}

const compilerModuleIds: ReadonlySet<string> = new Set([
    taskModuleId,
    schemaModuleId,
    ...[...importableLibraries.values()].map((library) => library.id),
]);

/** Whether a unit is one of the compiler's own supplied modules. */
function isCompilerModule(id: string): boolean {
    return compilerModuleIds.has(id);
}

/** Where the first `derive schema` is written, if the file has one anywhere. */
function findSchemaDerive(items: readonly unknown[]): { loc: number } | undefined {
    for (const item of items as {
        type: string;
        loc?: number;
        name?: { text: string };
        items?: readonly unknown[];
    }[]) {
        if (item.type === 'derive' && item.name?.text === 'schema') return { loc: item.loc ?? 0 };
        // A `rejects` block only states what must be refused, so it does not need the library.
        if (item.type === 'impl' && item.items) {
            const found = findSchemaDerive(item.items);
            if (found) return found;
        }
    }
    return undefined;
}

/**
 * Whether a file starts a task, or names the builtin `Task` and has no type of its own that it
 * calls that. The text is searched first, as few do.
 */
function usesTasks(text: string, items: readonly TopItem[]): boolean {
    if (!/\b(?:async|Task)\b/.test(text)) return false;
    const own = items.some((item) =>
        item.type === 'import'
            ? (item.alias?.text ?? item.path.split(/[./]/).at(-1)) === taskTypeName
            : isTypeDecl(item) && item.name.text === taskTypeName,
    );
    const visit = (n: unknown): boolean => {
        if (!n || typeof n !== 'object') return false;
        if (Array.isArray(n)) return n.some(visit);
        const { type, text, name } = n as { type?: unknown; text?: unknown; name?: unknown };
        return (
            type === 'async' ||
            (!own && [text, name].some((v) => v === taskTypeName || /^Task\./.test(String(v)))) ||
            Object.values(n).some(visit)
        );
    };
    return visit(items);
}

/** Exact spelling and canonical aliases, without Node APIs; suitable for browser projects. */
export class MemoryModuleHost implements ModuleHost {
    private files = new Map<string, string>();
    private aliases = new Map<string, string>();
    constructor(
        files: Readonly<Record<string, string>>,
        aliases: Readonly<Record<string, string>> = {},
    ) {
        for (const [path, text] of Object.entries(files))
            this.files.set(normalizeModulePath(path), text);
        for (const [path, target] of Object.entries(aliases))
            this.aliases.set(normalizeModulePath(path), normalizeModulePath(target));
    }
    load({ path, importer, sourceRoot }: ImportRequest): SourceUnit {
        let filename = importFilename(path, importer.path, sourceRoot);
        // Compare every component, so a mis-cased directory is caught as well as a basename.
        const spellings = [...this.files.keys(), ...this.aliases.keys()];
        const components = filename.split('/');
        for (let i = 0; i < components.length; i++) {
            const prefix = components.slice(0, i).join('/');
            const siblings = spellings
                .filter((p) => p.split('/').slice(0, i).join('/') === prefix)
                .map((p) => p.split('/')[i]);
            if (
                !siblings.includes(components[i]) &&
                siblings.some((p) => p?.toLowerCase() === components[i]!.toLowerCase())
            ) {
                const actual = siblings.find(
                    (p) => p?.toLowerCase() === components[i]!.toLowerCase(),
                );
                throw new ModuleHostError(
                    'import-case',
                    `Import component "${components[i]}" has actual spelling "${actual}"`,
                );
            }
        }
        const seen = new Set<string>();
        while (this.aliases.has(filename)) {
            if (seen.has(filename))
                throw new ModuleHostError(
                    'import-not-found',
                    `Circular source alias at ${filename}`,
                );
            seen.add(filename);
            filename = this.aliases.get(filename)!;
        }
        const text = this.files.get(filename);
        if (text === undefined)
            throw new ModuleHostError('import-not-found', `Cannot find module ${filename}`);
        return { id: filename, path: filename, text };
    }
}

/** Parse each canonical file once and return a deterministic dependency-first graph. No checking or execution. */
export function loadModuleGraph(
    rootSource: SourceUnit,
    options: GraphOptions & Pick<CheckOptions, 'ints'> = {},
    parse: Parse = parseSource,
    editor = false,
) {
    const compilation = {};
    const sources = new SourceRegistry([rootSource]);
    const diagnostics: Diagnostic[] = [];
    const unavailable = new Set<string>();
    const mark = (source: SourceUnit, loc: number) => ({
        sourceId: source.id,
        span: { start: loc, end: loc + 1 },
    });
    const fail = (
        code: string,
        message: string,
        source: SourceUnit,
        loc: number,
        related: Diagnostic['related'] = [],
        length = 1,
    ) => {
        unavailable.add(source.id);
        diagnostics.push({
            stage: 'usage',
            code,
            message,
            primary: { ...mark(source, loc), span: { start: loc, end: loc + length } },
            related,
            help: [],
        });
    };
    const rootInts = declaredInts(rootSource.text);
    if (rootInts && typeof rootInts === 'object')
        fail('unknown-ints', `Unknown integer policy "${rootInts.invalid}"`, rootSource, 0);
    if (typeof rootInts === 'string' && options.ints && rootInts !== options.ints)
        fail(
            'integer-policy-mismatch',
            `The root declares ${rootInts} integers but ${options.ints} was requested`,
            rootSource,
            0,
        );
    // What the root declared or the caller requested. A program carries `ints` only when this is
    // set, so a backend's own `ints` option still decides for a program that never said.
    const declaredIntegers = typeof rootInts === 'string' ? rootInts : options.ints;
    const ints = declaredIntegers ?? 'default';
    const sourceRoot = options.sourceRoot ?? moduleDirectory(rootSource.path);
    const units = new Map<string, ModuleUnit>();
    const states = new Map<string, 'visiting' | 'visited'>();
    const order: ModuleUnit[] = [];
    const stack: { source: SourceUnit; item: ImportItem }[] = [];
    // Resolution is memoized by normalized requested filename, including diamond imports.
    const resolved = new Map<string, SourceUnit>();
    /** Whether any module needs the Schema library. */
    let schemaDerive = false;
    /** Whether any module needs the `Task` library. */
    let tasks = false;
    const visit = (
        source: SourceUnit,
        incoming?: { source: SourceUnit; item: ImportItem },
    ): ModuleUnit => {
        sources.add(source);
        const existing = units.get(source.id);
        if (existing) {
            if (states.get(source.id) === 'visiting' && incoming) {
                const start = stack.findIndex((e) => e.source.id === source.id);
                const chain = stack.slice(Math.max(0, start));
                fail(
                    'import-cycle',
                    `Import cycle: ${[...chain.map((e) => e.source.path), source.path].join(' -> ')}`,
                    incoming.source,
                    incoming.item.loc,
                    chain.slice(0, -1).map((e) => ({
                        ...mark(e.source, e.item.loc),
                        label: `imports ${e.item.path}`,
                    })),
                );
            }
            return existing;
        }
        const basename = source.path.split('/').at(-1)?.replace(/\.lm$/, '') ?? '';
        const typeName = typeIdentifier.test(basename) ? basename : undefined;
        if (incoming && !typeName)
            fail(
                'import-program',
                `Cannot import program file ${source.path}`,
                incoming.source,
                incoming.item.loc,
            );
        // The schema and JSON libraries are large `impl` items; give their parse more work than user code.
        const parsed = parse(
            source.text,
            source.id === schemaModuleId || source.id === jsonModuleId
                ? { grammarLimits: { maxSteps: 5_000_000 } }
                : {},
        );
        const unit: ModuleUnit = {
            source,
            items: [],
            imports: [],
            headers: [],
            typeName,
            docs: indexDocComments(source.text, parsed),
        };
        units.set(source.id, unit);
        states.set(source.id, 'visiting');
        const syntax = parsed.diagnostics.map((d) => ({
            ...d,
            primary: d.primary && { ...d.primary, sourceId: source.id },
            related: d.related.map((r) => ({ ...r, sourceId: source.id })),
        }));
        diagnostics.push(...syntax);
        const expandHosted = (items: TopItem[], prefix: string[] = []): TopItem[] =>
            items.flatMap((item): TopItem[] => {
                if (item.type === 'impl')
                    return [
                        {
                            ...item,
                            items: expandHosted(item.items, [
                                ...prefix,
                                item.name.text,
                            ]) as typeof item.items,
                        },
                    ];
                if (item.type === 'nominal' && item.resource) {
                    if (!options.authorizeHosted?.(source)) {
                        fail(
                            'platform/unauthorized-resource',
                            'A `type resource` declaration requires selected platform package authority',
                            source,
                            item.loc,
                        );
                        return [];
                    }
                    return [item];
                }
                if (item.type === 'type-alias' && item.effectDeclaration) {
                    if (!options.authorizeHosted?.(source) || !prefix.length || !typeName) {
                        fail(
                            'platform/unauthorized-effect',
                            'Associated effect declarations require selected platform type-module authority',
                            source,
                            item.loc,
                        );
                        return [];
                    }
                    return [
                        {
                            ...item,
                            effectId: declarationIdentity(source.id, [...prefix, item.name.text]),
                        },
                    ];
                }
                if (item.type !== 'decl' || !item.hosted) return [item];
                if (!options.authorizeHosted?.(source)) {
                    fail(
                        'platform/unauthorized-hosted',
                        'Hosted declarations require selected platform package authority',
                        source,
                        item.loc,
                    );
                    return [];
                }
                if (item.ann.type !== 'fn') {
                    fail(
                        'platform/hosted-signature',
                        'Hosted declarations require a complete function signature',
                        source,
                        item.loc,
                    );
                    return [];
                }
                return [
                    item,
                    {
                        type: 'fn',
                        name: item.name.text,
                        args: item.ann.args.map((_, i) => ({
                            pat: { type: 'id', text: `arg${i}`, loc: item.loc },
                            loc: item.loc,
                        })),
                        body: { type: 'tuple', items: [], loc: item.loc },
                        hosted: true,
                        loc: item.loc,
                    },
                ];
            });
        const valid: TopItem[] = [];
        // A broken item interrupts a signature even though that item has no checkable AST.
        // Keep the signature in the editor's parse report but out of the implementation graph.
        let pending: number | undefined;
        for (const item of parsed.items) {
            if (item.kind === 'invalid') {
                if (editor) {
                    const reason = syntax[item.diagnosticIds[0]!];
                    if (reason) {
                        const damaged = (unit.damaged ??= { values: new Map(), types: new Map() });
                        const failed = new Failed();
                        failed.addUnparsed(
                            readSourceLayoutTolerant(
                                source.text.slice(item.span.start, item.span.end),
                            ).root,
                            true,
                        );
                        for (const name of failed.values.keys()) damaged.values.set(name, reason);
                        for (const name of failed.types.keys()) damaged.types.set(name, reason);
                    }
                    if (pending !== undefined) {
                        const [signature] = valid.splice(pending, 1);
                        if (signature?.type === 'decl')
                            (unit.interruptedSignatures ??= []).push(signature);
                    }
                }
                pending = undefined;
                continue;
            }
            if (item.value.type === 'decl' && !item.value.hosted) pending = valid.length;
            else if (!isTypeDecl(item.value) && item.value.type !== 'rejects') pending = undefined;
            valid.push(item.value);
        }
        const rewritten =
            options.pure && source.id === rootSource.id ? rewritePure(valid) : undefined;
        for (const d of rewritten?.diagnostics ?? []) fail(d.code, d.message, source, d.loc);
        const items = expandHosted(
            rewritten ? rewritten.ast.filter((i) => i.type !== 'import') : valid,
        );
        schemaDerive ||= findSchemaDerive(items) !== undefined;
        tasks ||= source.id !== taskModuleId && usesTasks(source.text, items);
        unit.headers = items.filter(isHeader);
        if (unit.headers.length) {
            if (options.validateHeaders) options.validateHeaders(source, unit.headers);
            else
                fail(
                    'platform/header-context',
                    'Platform headers require package resolution',
                    source,
                    unit.headers[0]!.loc,
                );
        }
        let bodyItems = items.filter((i) => !isHeader(i));
        if (
            source.id === rootSource.id &&
            !typeName &&
            options.entry &&
            !parsed.diagnostics.length
        ) {
            const result = synthesizeEntry(bodyItems, options.entry);
            if (result.kind === 'synthesized') {
                bodyItems = result.items.filter((i) => !isHeader(i));
            } else if (result.kind === 'error') {
                const { code, message, loc, mainLoc } = result;
                const detail =
                    mainLoc === undefined
                        ? message
                        : `${message}; \`main\` is defined at line ${locate(source.text, mainLoc).line}`;
                fail(`platform/${code}`, detail, source, loc);
            }
        }
        if (typeName) {
            if (!items.some((i) => i.type === 'nominal' && i.name.text === typeName))
                fail(
                    'module-type',
                    `Module ${typeName} must declare top-level nominal type ${typeName}`,
                    source,
                    0,
                );
            for (const item of bodyItems) {
                if (
                    ![
                        'import',
                        'nominal',
                        'type-alias',
                        'impl',
                        'const',
                        'decl',
                        'test',
                        'rejects',
                    ].includes(item.type) &&
                    !(item.type === 'fn' && item.name)
                )
                    fail(
                        'module-expression',
                        'Type modules cannot contain top-level expressions or unnamed functions',
                        source,
                        item.loc,
                    );
            }
        }
        if (incoming || source.id !== rootSource.id) {
            const integer = declaredInts(source.text);
            if (integer && typeof integer === 'object')
                fail('unknown-ints', `Unknown integer policy "${integer.invalid}"`, source, 0);
            else if (integer && integer !== ints)
                fail(
                    'integer-policy-mismatch',
                    `Dependency declares ${integer} integers; program uses ${ints}`,
                    incoming?.source ?? source,
                    incoming?.item.loc ?? 0,
                    [
                        {
                            ...mark(
                                source,
                                /\/\/[^\S\n]*laminar:[^\S\n]*ints\b/.exec(source.text)?.index ?? 0,
                            ),
                            label: 'dependency policy declared here',
                        },
                    ],
                );
        }
        let nonImport = false;
        for (const item of bodyItems) {
            if (item.type !== 'import') {
                nonImport = true;
                unit.items.push(item);
                continue;
            }
            if (nonImport)
                fail(
                    'import-position',
                    'Imports must precede all other file items',
                    source,
                    item.loc,
                );
            // A bare `import Json` or `import Rng` names the compiler-supplied module, with no loader.
            // A local file named `Json.lm` is imported with `./Json` instead.
            const library = importableLibraries.get(item.path);
            if (library) {
                if (item.alias && !typeIdentifier.test(item.alias.text))
                    fail(
                        'import-path',
                        'Import aliases must be capitalized type identifiers',
                        source,
                        item.loc,
                    );
                else unit.imports.push({ item, target: visit(library) });
                continue;
            }
            try {
                const found = options.resolveImport?.({
                    path: item.path,
                    importer: source,
                    sourceRoot,
                    loc: item.loc,
                });
                const packageSource = found?.source;
                // With nothing to load from, the missing host is the error; the path is not.
                if (!options.host && !packageSource) {
                    fail(
                        'import-loader-required',
                        'Imports require an explicit module host',
                        source,
                        item.loc,
                        [],
                        'import'.length,
                    );
                    continue;
                }
                if (!packageSource) validateImportPath(item.path);
                if (item.alias && !typeIdentifier.test(item.alias.text))
                    throw new ModuleHostError(
                        'import-path',
                        'Import aliases must be capitalized type identifiers',
                    );
                const key = packageSource?.id ?? importFilename(item.path, source.path, sourceRoot);
                let target = resolved.get(key);
                if (!target) {
                    target =
                        packageSource ??
                        options.host!.load({
                            path: item.path,
                            importer: source,
                            sourceRoot,
                            compilation,
                        });
                    resolved.set(key, target);
                }
                stack.push({ source, item });
                try {
                    const imported = visit(target, { source, item });
                    // A package may expose a module under another name, which the import binds.
                    const renamed =
                        !item.alias && found?.name !== undefined && found.name !== imported.typeName
                            ? { type: 'id' as const, text: found.name, loc: item.loc }
                            : undefined;
                    unit.imports.push({
                        item: renamed ? { ...item, alias: renamed } : item,
                        target: imported,
                    });
                } finally {
                    stack.pop();
                }
            } catch (e) {
                if (!(e instanceof ModuleHostError)) throw e;
                fail(e.code, e.message, source, item.loc);
            }
        }
        states.set(source.id, 'visited');
        order.push(unit);
        return unit;
    };
    for (const extra of options.additionalSources ?? []) visit(extra);
    for (const imported of options.rootImports ?? []) visit(imported.source);
    const root = visit(rootSource);
    for (const imported of options.rootImports ?? []) {
        if (
            imported.defaultImport &&
            (root.imports.some(
                (edge) =>
                    (edge.item.alias?.text ?? edge.target.typeName) === imported.alias ||
                    edge.item.exposing?.some((name) => name.text === imported.alias),
            ) ||
                root.items.some((item) => isTypeDecl(item) && item.name.text === imported.alias))
        )
            continue;
        root.imports.push({
            item: {
                type: 'import',
                compilerOnly: imported.defaultImport ? undefined : true,
                path: imported.alias,
                alias: { type: 'id', text: imported.alias, loc: 0 },
                loc: 0,
            },
            target: visit(imported.source),
        });
    }
    // A library is an ordinary type module, injected only for programs that use its feature and
    // imported by every other user module of such a program. Compiler-supplied modules themselves
    // import only what they name, so supplying them never creates a cycle.
    const supply = (source: SourceUnit, typeName: string, implicit?: true) => {
        const library = visit(source);
        const item: ImportItem = {
            type: 'import',
            path: typeName,
            loc: 0,
            ...(implicit ? { implicit } : {}),
        };
        for (const unit of units.values())
            if (unit !== library && !isCompilerModule(unit.source.id))
                unit.imports.push({ item, target: library });
    };
    if (tasks) {
        const text = taskLibrarySource;
        supply({ id: taskModuleId, path: taskModulePath, text }, taskTypeName, true);
    }
    if (schemaDerive || options.compilerLibraries?.includes('Schema'))
        supply(
            { id: schemaModuleId, path: schemaModulePath, text: schemaLibrarySource(ints) },
            'Schema',
        );
    // Compiler-supplied modules are checked first, dependencies before dependents. Their relative
    // visitation order already puts a library after everything it imports.
    const libraries = order.filter((unit) => isCompilerModule(unit.source.id));
    if (libraries.length) {
        const rest = order.filter((unit) => !isCompilerModule(unit.source.id));
        order.length = 0;
        order.push(...libraries, ...rest);
    }
    for (const diagnostic of options.validateGraph?.(sources) ?? []) {
        unavailable.add(diagnostic.primary?.sourceId ?? rootSource.id);
        diagnostics.push(diagnostic);
    }
    if (!editor && diagnostics.length) throw CompileError.inSources(sources, diagnostics);
    return {
        root,
        order,
        units,
        sources,
        ints,
        declaredInts: declaredIntegers,
        sourceRoot,
        diagnostics,
        unavailable,
    };
}
