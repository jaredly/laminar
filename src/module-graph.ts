// Platform-neutral synchronous source graph: the loader and in-memory host. It imports neither
// the front end nor the module checker, so `modules.ts`, `module-check.ts` and `frontend.ts`
// can share it without a cycle.
import { declarationIdentity } from './frontend/identity.ts';
import { CompileError } from './core/errors.ts';
import { resolvePolicy, type TypeErrorMode } from './frontend/policy.ts';
import { parseSource } from './parse.ts';
import { indexDocComments, type DocIndex } from './frontend/doc-comments.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import { locate, type Diagnostic } from './diagnostics.ts';
import type { ModuleInterface } from './module-check.ts';
import { synthesizeEntry } from './document-cells.ts';
import {
    isHeader,
    isTypeDecl,
    type HeaderItem,
    type ImportItem,
    type TopItem,
} from './frontend/ast.ts';
import { declaredInts, declaredMode, type Mode } from './frontend/mode.ts';
import {
    schemaLibrarySource,
    schemaModuleId,
    schemaModulePath,
} from './frontend/schema-library.ts';
import {
    importFilename,
    ModuleHostError,
    moduleDirectory,
    normalizeModulePath,
    typeIdentifier,
    validateImportPath,
} from './module-path.ts';
export { ModuleHostError } from './module-path.ts';

export type ImportRequest = { path: string; importer: SourceUnit; sourceRoot: string };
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
};
export type ModuleGraphOptions = {
    /** Instance-local resolved compiler input for an application that selects a platform. */
    platformSelection?: import('./runtime-services.ts').ResolvedPlatformSelection;
    /** Compiler-owned checked module interfaces. No source syntax can register these. */
    moduleInterfaces?: ReadonlyMap<string, ModuleInterface>;
    /**
     * Check every unit, the root included, group by group against checks of earlier calls, and
     * keep what is checked cleanly. Unlike `moduleInterfaces` this restores everything lowering
     * needs, so the result equals an uncached check.
     */
    itemCache?: import('./item-cache.ts').ItemCache;
    host?: ModuleHost;
    /** Compiler-selected package authority; source paths alone never grant hosted access. */
    validateHeaders?: (source: SourceUnit, headers: readonly HeaderItem[]) => void;
    /** Platform contract's main signature and the end of the authored application root. */
    entry?: import('./document-cells.ts').SynthesizeEntryOptions;
    additionalSources?: readonly SourceUnit[];
    /** Compiler-injected imports: private contract names or shadowable platform defaults. */
    rootImports?: readonly {
        source: SourceUnit;
        alias: string;
        defaultImport?: true;
    }[];
    serviceBindings?: import('./runtime-services.ts').CompilerServiceBindings;
    /**
     * Short effect spellings supplied by an explicit selection. Production platform checking
     * supplies its declared effects through imports instead; test fixtures may pass aliases.
     */
    effectAliases?: ReadonlyMap<string, string>;
    /** Checking a selected platform package: ungranted host services are platform gaps. */
    platformSelected?: boolean;
    authorizeHosted?: (source: SourceUnit) => boolean;
    /** Package-aware resolver; called before ordinary slash-path resolution. */
    resolveImport?: (request: ImportRequest) => SourceUnit | undefined;
    sourceRoot?: string;
    mode?: Mode;
    ints?: 'default' | 'exact';
    /** Strict is the default; deferral only recovers regions with a declared executable interface. */
    typeErrors?: TypeErrorMode;
    /**
     * Check each type module as a published library: every export must state every part of
     * its type (`inferred-export`).
     */
    published?: boolean;
    /**
     * Called once, with every diagnostic, when checking succeeds only because errors were
     * deferred. Rendering it applies the usual limit on how many are shown.
     */
    onTypeErrors?: (errors: CompileError) => void;
};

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
export function loadModuleGraph(rootSource: SourceUnit, options: ModuleGraphOptions = {}) {
    const sources = new SourceRegistry([rootSource]);
    const diagnostics: Diagnostic[] = [];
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
        diagnostics.push({
            stage: 'usage',
            code,
            message,
            primary: { ...mark(source, loc), span: { start: loc, end: loc + length } },
            related,
            help: [],
        });
    };
    let policy;
    try {
        policy = resolvePolicy(rootSource.text, options.mode);
    } catch (e) {
        if (!(e instanceof CompileError)) throw e;
        throw CompileError.inSources(
            sources,
            e.diagnostics.map((d) => ({ ...d, primary: mark(rootSource, 0) })),
        );
    }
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
    /** The first `derive schema`, whose module graph needs the Schema library. */
    let schemaDerive: { source: SourceUnit; loc: number } | undefined;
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
        // The schema library is one large `impl` item; give its parse more work than user code.
        const parsed = parseSource(
            source.text,
            source.id === schemaModuleId ? { grammarLimits: { maxSteps: 1_000_000 } } : {},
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
        diagnostics.push(
            ...parsed.diagnostics.map((d) => ({
                ...d,
                primary: d.primary && { ...d.primary, sourceId: source.id },
                related: d.related.map((r) => ({ ...r, sourceId: source.id })),
            })),
        );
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
        const items = expandHosted(
            parsed.items.flatMap((p) => (p.kind === 'valid' ? [p.value] : [])),
        );
        if (!schemaDerive) {
            const found = findSchemaDerive(items);
            if (found !== undefined) schemaDerive = { source, loc: found.loc };
        }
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
            const mode = declaredMode(source.text),
                integer = declaredInts(source.text);
            const note = (kind: string) => {
                const pattern =
                    kind === 'ints'
                        ? /\/\/[^\S\n]*laminar:[^\S\n]*ints\b/g
                        : /\/\/[^\S\n]*laminar:[^\S\n]*(?:pure|dual)\b/g;
                return [
                    {
                        ...mark(source, pattern.exec(source.text)?.index ?? 0),
                        label: 'dependency policy declared here',
                    },
                ];
            };
            if (mode && typeof mode === 'object')
                fail('unknown-mode', `Unknown mode "${mode.invalid}"`, source, 0);
            else if (mode && mode !== policy.mode)
                fail(
                    'mode-mismatch',
                    `Dependency declares ${mode} mode; program uses ${policy.mode}`,
                    incoming?.source ?? source,
                    incoming?.item.loc ?? 0,
                    note(mode),
                );
            if (integer && typeof integer === 'object')
                fail('unknown-ints', `Unknown integer policy "${integer.invalid}"`, source, 0);
            else if (integer && integer !== ints)
                fail(
                    'integer-policy-mismatch',
                    `Dependency declares ${integer} integers; program uses ${ints}`,
                    incoming?.source ?? source,
                    incoming?.item.loc ?? 0,
                    note('ints'),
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
            try {
                const packageSource = options.resolveImport?.({
                    path: item.path,
                    importer: source,
                    sourceRoot,
                });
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
                        options.host!.load({ path: item.path, importer: source, sourceRoot });
                    resolved.set(key, target);
                }
                stack.push({ source, item });
                try {
                    unit.imports.push({ item, target: visit(target, { source, item }) });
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
    if (schemaDerive) {
        if (policy.mode === 'pure') {
            fail(
                'schema-mode',
                '`derive schema` needs dual mode: a generated codec owns the values it decodes',
                schemaDerive.source,
                schemaDerive.loc,
            );
        }
        // The capability library is an ordinary type module, injected only for programs that
        // use the feature and imported by every module of such a program.
        const schemaUnit = visit({
            id: schemaModuleId,
            path: schemaModulePath,
            text: schemaLibrarySource(ints),
        });
        order.splice(order.indexOf(schemaUnit), 1);
        order.unshift(schemaUnit);
        const item: ImportItem = { type: 'import', path: 'Schema', loc: 0 };
        for (const unit of units.values())
            if (unit !== schemaUnit) unit.imports.push({ item, target: schemaUnit });
    }
    if (diagnostics.length) throw CompileError.inSources(sources, diagnostics);
    return {
        root,
        order,
        units,
        sources,
        policy,
        ints,
        declaredInts: declaredIntegers,
        sourceRoot,
    };
}
