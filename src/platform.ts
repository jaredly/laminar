import { freezePlatformSelection } from './runtime-services.ts';
import { requireImport } from './runtime-imports.ts';
import {
    declarationIdentity,
    decodeDeclarationIdentity,
    definitionIdentity,
    unitIdentity,
} from './frontend/identity.ts';
import {
    createServiceBinding,
    installRuntimeWrappers,
    serviceForSlot,
    serviceScheme,
    taskServiceSlots,
    type RuntimeServiceTable,
    type RuntimeAuthority,
    type TaskServiceSlot,
} from './runtime-services.ts';
import { verifyTypedProgram } from './typed-ir/verify-ir.ts';
/** Toolchain-free local package checking and adapter selection. */
import {
    analyzeProgram,
    loadModuleGraph,
    type ModuleGraphOptions,
    type ModuleHost,
    ModuleHostError,
} from './modules.ts';
import {
    importFilename,
    normalizeModulePath,
    moduleDirectory,
    typeIdentifier,
} from './module-path.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import type { Diagnostic } from './diagnostics.ts';
import {
    SUPPORTED_ABI_VERSIONS,
    abiAvailableOnProfile,
    isReferenceAbi,
    isBrowserProfile,
    isCProfile,
    isDirectWasmProfile,
    type BoundaryProfile,
} from './boundary/types.ts';
import { CompileError } from './frontend.ts';
import { parseSource } from './parse.ts';
import { helpFor } from './frontend/help.ts';
import { isElaboration } from './frontend/elaborated.ts';
import { isHeader, type HeaderItem, type Requirement } from './frontend/ast.ts';
import { resolveRequiredSchemas, type SchemaRequirementInput } from './schema-js.ts';
import { collectSchemaShapes, schemaFingerprint } from './schema-shapes.ts';
import { lowerCheckedProgram } from './modules.ts';
import type { ModuleInterface } from './module-check.ts';
import type { CheckedDependencyCache } from './checked-dependencies.ts';
import type { TargetConfig } from './backend/target.ts';
import { validateBoundary } from './boundary/validate.ts';
import type { BindingFileInput, BoundarySpec, AssemblyInput } from './boundary/types.ts';

export const defaultPlatformId = 'laminar:default';
export const defaultPlatformRoot = '/@laminar/default';
export const defaultPlatformAlias = 'pf';

export type PlatformRequirement =
    | { kind: 'type'; name: string; derives?: readonly string[] }
    | { kind: 'value'; name: string; signature: string };
export type PlatformAdapter = {
    id: string;
    profile: BoundaryProfile;
    abiVersion: number;
    operations?: Readonly<Record<string, string>>;
    runtimeServices?: RuntimeServiceTable;
    exports?: Readonly<Record<string, string>>;
    /**
     * The adapter's assembly declaration, as unvalidated JSON data. Its shape is checked by
     * `validateAssemblyDeclaration` once the profile is known; it names the host files the
     * assembly sees.
     */
    assembly?: Record<string, unknown>;
    /** `embedded` products need an external embedding host and cannot be run by `laminar run`. */
    product?: 'executable' | 'embedded';
    /**
     * `single` (the default for native and node products): an instance serves one entry.
     * `repeatable`: a successful entry returns the instance to Ready so the host that embeds
     * the product can enter again. Only an `embedded` product may declare it, because an
     * executable's own startup code makes exactly one entry.
     */
    entryPolicy?: 'single' | 'repeatable';
    /**
     * The target runtime provides the task scheduler (spawn, sleep, channels). A native adapter
     * whose runtime does so (Go's goroutines and timers) may export an entry that reaches the
     * runtime services; the boundary stays a synchronous host call.
     */
    scheduler?: boolean;
};
/** Source that links an application to the platform's entry wrappers. */
export type PlatformLink = {
    /** Modules (from the package inventory) imported into the application root. */
    imports: readonly string[];
    /** Package-relative Laminar source appended to the application root. */
    source: string;
};
export type LocalPlatform = {
    schemaVersion: number;
    id: string;
    root: string;
    exposes: readonly string[];
    requirements: readonly PlatformRequirement[];
    adapters: readonly PlatformAdapter[];
    modules?: readonly string[];
    entries?: readonly string[];
    link?: PlatformLink;
};
function fail(source: SourceUnit, code: string, message: string): never {
    throw CompileError.inSources(new SourceRegistry([source]), [
        {
            stage: 'usage',
            code: `platform/${code}`,
            message,
            primary: { sourceId: source.id, span: { start: 0, end: 1 } },
            related: [],
            help: [],
        },
    ]);
}
/** A contract error whose primary location is one requirement in the contract source. */
function failRequirement(
    contract: SourceUnit,
    requirement: Requirement,
    code: string,
    message: string,
    related: import('./diagnostics.ts').Diagnostic['related'] = [],
): never {
    const end = requirement.name.loc + requirement.name.text.length;
    throw CompileError.inSources(new SourceRegistry([contract]), [
        {
            stage: 'usage',
            code: `platform/${code}`,
            message,
            primary: {
                sourceId: contract.id,
                span: { start: requirement.loc, end: Math.max(end, requirement.loc + 1) },
            },
            related,
            help: [],
        },
    ]);
}
/**
 * JSON.parse silently keeps the last of duplicate keys; this config format refuses them. The
 * scan assumes syntactically valid JSON (the caller parses first) and reports the first
 * duplicated key, if any.
 */
function duplicateJsonKey(text: string): string | undefined {
    let at = 0;
    const skip = (): void => {
        while (at < text.length && /\s/.test(text[at]!)) at += 1;
    };
    const quoted = (): string => {
        const start = at;
        at += 1;
        while (at < text.length) {
            if (text[at] === '\\') {
                at += 2;
                continue;
            }
            if (text[at] === '"') {
                at += 1;
                break;
            }
            at += 1;
        }
        return JSON.parse(text.slice(start, at)) as string;
    };
    let duplicate: string | undefined;
    const value = (): void => {
        if (duplicate !== undefined) return;
        skip();
        const kind = text[at];
        if (kind === '{') {
            at += 1;
            const keys = new Set<string>();
            skip();
            if (text[at] === '}') {
                at += 1;
                return;
            }
            for (;;) {
                skip();
                const key = quoted();
                if (keys.has(key)) {
                    duplicate = key;
                    return;
                }
                keys.add(key);
                skip();
                if (text[at] === ':') at += 1;
                value();
                if (duplicate !== undefined) return;
                skip();
                if (text[at] === ',') {
                    at += 1;
                    continue;
                }
                if (text[at] === '}') {
                    at += 1;
                    return;
                }
                return;
            }
        }
        if (kind === '[') {
            at += 1;
            skip();
            if (text[at] === ']') {
                at += 1;
                return;
            }
            for (;;) {
                value();
                if (duplicate !== undefined) return;
                skip();
                if (text[at] === ',') {
                    at += 1;
                    continue;
                }
                if (text[at] === ']') {
                    at += 1;
                    return;
                }
                return;
            }
        }
        if (kind === '"') {
            quoted();
            return;
        }
        while (at < text.length && !',}]\n \t\r'.includes(text[at]!)) at += 1;
    };
    try {
        value();
    } catch {
        // Not valid JSON; `JSON.parse` is the authority on syntax and reports it first.
    }
    return duplicate;
}
/** Data-only config; no build scripts are evaluated. */
export function loadPlatformConfig(source: SourceUnit): LocalPlatform {
    let data: any;
    try {
        data = JSON.parse(source.text);
    } catch {
        fail(source, 'config', 'Invalid platform JSON');
    }
    const duplicate = duplicateJsonKey(source.text);
    if (duplicate !== undefined)
        fail(
            source,
            'duplicate-key',
            `Duplicate JSON key ${JSON.stringify(duplicate)} in platform config`,
        );
    if (data && typeof data === 'object') {
        if (data.assembly !== undefined)
            fail(
                source,
                'config',
                'The platform "assembly" field was removed; move the assembly declaration into each adapter',
            );
        if (Array.isArray(data.adapters))
            for (const adapter of data.adapters) {
                if (!adapter || typeof adapter !== 'object') continue;
                if (adapter.hostFiles !== undefined)
                    fail(
                        source,
                        'config',
                        'The adapter "hostFiles" field was removed; host files are derived from the adapter "assembly" declaration',
                    );
                if (adapter.output !== undefined)
                    fail(
                        source,
                        'config',
                        'The adapter "output" field was removed; use "product" to select the artifact kind',
                    );
            }
        data = { exposes: [], requirements: [], ...data };
    }
    if (
        !data ||
        typeof data.id !== 'string' ||
        !data.id ||
        typeof data.root !== 'string' ||
        !Array.isArray(data.exposes) ||
        !data.exposes.every((x: unknown) => typeof x === 'string' && typeIdentifier.test(x)) ||
        !Array.isArray(data.requirements) ||
        !data.requirements.every(
            (x: any) =>
                x &&
                typeof x.name === 'string' &&
                /^[a-zA-Z][a-zA-Z0-9_]*$/.test(x.name) &&
                (x.kind === 'type' ||
                    (x.kind === 'value' &&
                        typeof x.signature === 'string' &&
                        !/[\r\n]/.test(x.signature))),
        ) ||
        ![data.modules, data.entries].every(
            (list) =>
                list === undefined ||
                (Array.isArray(list) && list.every((name) => typeof name === 'string')),
        ) ||
        (data.link !== undefined &&
            !(
                data.link &&
                typeof data.link.source === 'string' &&
                Array.isArray(data.link.imports) &&
                data.link.imports.every((x: unknown) => typeof x === 'string')
            )) ||
        !Array.isArray(data.adapters) ||
        !data.adapters.every(
            (x: any) =>
                x &&
                typeof x.id === 'string' &&
                [
                    'c-native',
                    'emscripten-node',
                    'go-native',
                    'ts-node',
                    'ts-browser',
                    'wasm-browser',
                    'wasm-direct-node',
                    'wasm-direct-browser',
                ].includes(x.profile) &&
                Number.isInteger(x.abiVersion) &&
                (x.assembly === undefined ||
                    (!!x.assembly &&
                        typeof x.assembly === 'object' &&
                        !Array.isArray(x.assembly))) &&
                (x.product === undefined ||
                    x.product === 'executable' ||
                    x.product === 'embedded') &&
                (x.entryPolicy === undefined ||
                    x.entryPolicy === 'single' ||
                    x.entryPolicy === 'repeatable') &&
                (x.scheduler === undefined || typeof x.scheduler === 'boolean') &&
                [x.operations, x.exports].every(
                    (map) =>
                        map === undefined ||
                        (map &&
                            typeof map === 'object' &&
                            !Array.isArray(map) &&
                            Object.values(map).every(
                                (symbol) => typeof symbol === 'string' && symbol.length > 0,
                            )),
                ),
        )
    )
        fail(source, 'config', 'Invalid local platform contract');
    if (data.schemaVersion !== 1)
        fail(source, 'config', 'Platform config requires "schemaVersion": 1');
    for (const names of [
        data.exposes,
        data.requirements.map((x: any) => x.name),
        data.adapters.map((x: any) => x.id),
    ])
        if (new Set(names).size !== names.length)
            fail(source, 'duplicate-binding', 'Duplicate platform binding');
    for (const adapter of data.adapters) {
        const table = adapter.runtimeServices;
        if (table === undefined) continue;
        if (
            !table ||
            table.schemaVersion !== 1 ||
            !table.operations ||
            typeof table.operations !== 'object' ||
            Array.isArray(table.operations) ||
            Object.keys(table).some((k) => !['schemaVersion', 'operations', 'slots'].includes(k)) ||
            Object.values(table.operations).some(
                (v: any) =>
                    !v ||
                    typeof v.service !== 'string' ||
                    !Number.isInteger(v.version) ||
                    !Array.isArray(v.effects) ||
                    !v.effects.every((e: unknown) => typeof e === 'string') ||
                    Object.keys(v).some((k) => !['service', 'version', 'effects'].includes(k)),
            ) ||
            (table.slots !== undefined &&
                (!table.slots ||
                    typeof table.slots !== 'object' ||
                    Array.isArray(table.slots) ||
                    Object.entries(table.slots).some(
                        ([k, v]) =>
                            !taskServiceSlots.includes(k as TaskServiceSlot) ||
                            typeof v !== 'string',
                    )))
        )
            fail(source, 'runtime-services', 'Invalid versioned runtime service table');
    }
    return {
        ...data,
        root: normalizeModulePath(
            data.root.startsWith('/') ? data.root : `${moduleDirectory(source.path)}/${data.root}`,
        ),
    };
}
export function selectPlatformAdapter(
    platform: LocalPlatform,
    source: SourceUnit,
    profile?: BoundaryProfile,
    id?: string,
): PlatformAdapter {
    const candidates = platform.adapters.filter(
        (a) => (!profile || a.profile === profile) && (!id || a.id === id),
    );
    if (candidates.length !== 1) {
        const available = platform.adapters.map((a) => `${a.id} (${a.profile})`).join(', ');
        if (candidates.length)
            fail(
                source,
                'ambiguous-adapter',
                `Select exactly one adapter for ${platform.id}; available: ${available}`,
            );
        // A platform may support fewer backends than the CLI offers (a single-backend platform
        // such as go-http): name what was asked for and what the platform supports.
        const requested = [id && `adapter ${id}`, profile && `profile ${profile}`]
            .filter(Boolean)
            .join(' on ');
        fail(
            source,
            'unsupported-adapter',
            `Platform ${platform.id} has no adapter for ${requested || 'this target'}; supported: ${available}`,
        );
    }
    const adapter = candidates[0]!;
    if (!(SUPPORTED_ABI_VERSIONS as readonly number[]).includes(adapter.abiVersion))
        fail(source, 'abi-version', `Unsupported host ABI ${adapter.abiVersion}`);
    if (!abiAvailableOnProfile(adapter.abiVersion, adapter.profile))
        fail(
            source,
            'abi-version',
            `Adapter ${adapter.id} selects host ABI ${adapter.abiVersion} (runtime values by reference), which exists only on the ts-node and ts-browser profiles, not ${adapter.profile}`,
        );
    return adapter;
}
/** Validate lexical paths and the host's canonical paths, so symlinks cannot grant access. */
export function platformModuleOptions(
    platform: LocalPlatform,
    alias: string,
    applicationRoot: string,
    host: ModuleHost,
    packageSources: readonly SourceUnit[] = [],
    /**
     * Package-relative modules the linker injects into the application root. They are named by
     * the trusted `link.imports` declaration, so that one injected import may name a private
     * module. Application submodules still use the ordinary `exposes` rule.
     */
    linkedModules: readonly string[] = [],
    /** The application root source that receives the injected link imports. */
    linkedImporter?: string,
    implicitMain?: ModuleGraphOptions['implicitMain'],
    applicationImports: 'package' | 'filesystem' = 'package',
): ModuleGraphOptions {
    const inside = (path: string, root: string) =>
        normalizeModulePath(path).startsWith(normalizeModulePath(root).replace(/\/$/, '') + '/');
    const root = normalizeModulePath(platform.root);
    const linked = new Set(linkedModules);
    const linkedFrom = (importerId: string, name: string) =>
        linked.has(name) && (linkedImporter === undefined || importerId === linkedImporter);
    const owners = new Map<string, boolean>(packageSources.map((s) => [s.id, true]));
    return {
        host,
        platformSelected: true,
        implicitMain,
        authorizeHosted: (source) => owners.get(source.id) === true,
        resolveImport(request) {
            const owned = owners.get(request.importer.id) === true;
            const match = /^([a-z][a-zA-Z0-9_]*)\.([A-Z][a-zA-Z0-9_']*)$/.exec(request.path);
            let path = request.path;
            let sourceRoot = owned ? root : applicationRoot;
            if (match) {
                if (match[1] !== alias)
                    throw new ModuleHostError('import-path', `Unknown package ${match[1]}`);
                if (
                    !owned &&
                    !platform.exposes.includes(match[2]!) &&
                    !linkedFrom(request.importer.id, match[2]!)
                )
                    throw new ModuleHostError('import-path', `Private platform module ${match[2]}`);
                path = match[2]!;
                sourceRoot = root;
            }
            const owner = !!match || owned;
            const filename = importFilename(path, request.importer.path, sourceRoot);
            // Bundled applications keep ordinary filesystem imports (including ../). The
            // platform's own sources still require a qualified import and package authority.
            const allowed = (p: string) =>
                owner
                    ? inside(p, root)
                    : !inside(p, root) &&
                      (applicationImports === 'filesystem' || inside(p, applicationRoot));
            if (!allowed(filename))
                throw new ModuleHostError('import-path', `Import escapes package: ${request.path}`);
            let loaded = host.load({ ...request, path, sourceRoot });
            if (!allowed(loaded.path))
                throw new ModuleHostError(
                    'import-path',
                    `Canonical import escapes package: ${request.path}`,
                );
            if (owner)
                loaded = {
                    ...loaded,
                    id: `package/${encodeURIComponent(platform.id)}/${normalizeModulePath(loaded.path).slice(root.length + 1)}`,
                };
            if (owners.has(loaded.id) && owners.get(loaded.id) !== owner)
                throw new ModuleHostError(
                    'import-path',
                    'Canonical module belongs to another package',
                );
            owners.set(loaded.id, owner);
            return loaded;
        },
    };
}
type CheckedProgram = ReturnType<typeof analyzeProgram>;

/** Where an application type is declared, for a related diagnostic location. */
function applicationTypeLocation(
    checked: CheckedProgram,
    written: string,
): { sourceId: string; span: { start: number; end: number } } | undefined {
    let identity = checked.rootScope.types.get(written);
    if (identity === undefined)
        for (const edge of checked.graph.root.imports) {
            const name = edge.item.alias?.text ?? edge.target.typeName;
            if (name === written && edge.target.typeName !== undefined) {
                identity = declarationIdentity(edge.target.source.id, [edge.target.typeName]);
                break;
            }
        }
    if (identity === undefined) return undefined;
    const decoded = decodeDeclarationIdentity(identity);
    if (!decoded) return undefined;
    const name = decoded.path[decoded.path.length - 1]!;
    const unit = checked.graph.units.get(decoded.sourceId);
    const items = (unit?.items ?? []) as readonly {
        type: string;
        name?: { text: string; loc: number };
    }[];
    const declaration = items.find(
        (item) =>
            (item.type === 'type-alias' || item.type === 'nominal') && item.name?.text === name,
    );
    const loc = declaration?.name?.loc;
    return {
        sourceId: decoded.sourceId,
        span: loc === undefined ? { start: 0, end: 1 } : { start: loc, end: loc + name.length },
    };
}

/**
 * Strict mode: the generated `Driver.run(main)` call rejects a `main` that throws more than the
 * platform's contract allows, and the diagnostic lands on code the user never wrote. When every
 * diagnostic is in that generated call, re-check permissively to learn which errors escape and
 * report `uncaught-error` at the user's `main` instead. Returns undefined if this is not that case.
 */
function uncaughtMain(
    root: SourceUnit,
    options: ModuleGraphOptions,
    error: unknown,
    generatedStart: number | undefined,
): CompileError | undefined {
    if (generatedStart === undefined || !(error instanceof CompileError)) return undefined;
    const generated = (d: Diagnostic) =>
        d.stage === 'type' &&
        d.code === 'throws-mismatch' &&
        d.primary?.sourceId === root.id &&
        d.primary.span.start >= generatedStart;
    if (!error.diagnostics.length || !error.diagnostics.every(generated)) return undefined;
    let lenient: CheckedProgram;
    try {
        lenient = analyzeProgram(root, {
            ...options,
            typeErrors: 'defer',
            onTypeErrors: undefined,
        });
    } catch {
        return undefined;
    }
    // The permissive check records, at each generated call, the cases the callee cannot catch.
    const escaping = new Set<string>();
    for (const definition of lenient.elaborations)
        if (isElaboration(definition))
            for (const { expected, actual } of definition.throwsCoercions ?? []) {
                if (expected.tag !== 'fn' || actual.tag !== 'fn') continue;
                const allowed = new Set(
                    expected.throws?.tag === 'record'
                        ? expected.throws.fields.map((f) => f.name)
                        : [],
                );
                if (actual.throws?.tag === 'record')
                    for (const { name } of actual.throws.fields)
                        if (!allowed.has(name)) escaping.add(name);
            }
    if (!escaping.size) return undefined;
    const main = lenient.rootScope.values.get('main');
    const loc =
        lenient.graph.root.implicitMainLoc ??
        lenient.elaborations.find((e) => e.id === main)?.source.loc;
    if (loc === undefined) return undefined;
    const implicit = lenient.graph.root.implicitMainLoc !== undefined;
    // An explicit `main` is marked by its name rather than the `fn` keyword before it.
    const name = implicit ? -1 : root.text.indexOf('main', loc);
    const mark = {
        sourceId: root.id,
        span:
            name >= loc && name - loc < 16
                ? { start: name, end: name + 4 }
                : { start: loc, end: loc + 1 },
    };
    return CompileError.inSources(lenient.graph.sources, [
        {
            stage: 'type',
            code: 'uncaught-error',
            message: `Nothing catches ${[...escaping].join(', ')}, thrown from \`main\``,
            primary: { ...mark, label: '`main` may throw this' },
            related: implicit
                ? [
                      {
                          ...mark,
                          label: "`main` is implicit: it is made from this file's top-level expressions",
                      },
                  ]
                : [],
            help: helpFor('uncaught-error'),
        },
    ]);
}

export function checkPlatformApplication(
    root: SourceUnit,
    platform: LocalPlatform,
    options: ModuleGraphOptions,
    /** Where the compiler-appended driver call starts; text from here on is not the user's. */
    generatedStart: number | undefined = options.implicitMain?.linkStart,
) {
    let prefix = 'platformCheck';
    while (root.text.includes(prefix)) prefix += 'Internal';
    const inProbe = (d: Diagnostic) =>
        d.primary?.sourceId === root.id && d.primary.span.start >= root.text.length;
    const compare = (
        requirement: Extract<PlatformRequirement, { kind: 'value' }>,
        i: number,
        // Interfaces the real pass already checked, so the probe re-checks only the root.
        moduleInterfaces?: ReadonlyMap<string, ModuleInterface>,
    ) => {
        const declarations = `${prefix}${i} :: (${requirement.signature}) => ()\nfn ${prefix}${i}(value) { () }\nfn ${prefix}Require${i}() { ${prefix}${i}(${requirement.name}) }`;
        try {
            const compared = analyzeProgram(
                { ...root, text: `${root.text}\n${declarations}\n` },
                moduleInterfaces ? { ...options, moduleInterfaces } : options,
            );
            return compared.diagnostics.filter(inProbe);
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            return error.diagnostics;
        }
    };
    const reportMismatch = (
        sources: SourceRegistry,
        diagnostics: readonly Diagnostic[],
        name: string,
        loc: number,
        implicitMain = false,
    ): never => {
        const mark = { sourceId: root.id, span: { start: loc, end: loc + 1 } };
        const note = "`main` is implicit: it is made from this file's top-level expressions";
        throw CompileError.inSources(
            sources,
            diagnostics.map((d) => {
                if (!inProbe(d)) return d;
                return {
                    ...d,
                    primary: { ...mark, label: `required ${name} interface` },
                    related: implicitMain ? [...d.related, { ...mark, label: note }] : d.related,
                };
            }),
        );
    };
    let checked: CheckedProgram;
    try {
        checked = analyzeProgram(root, options);
    } catch (error) {
        const uncaught = uncaughtMain(root, options, error, generatedStart);
        if (uncaught) throw uncaught;
        // The linked driver may reject the inferred main before we reach the requirement probe.
        // Give the probe priority only if it confirms a contract mismatch for an implicit main.
        const linkStart = options.implicitMain?.linkStart;
        if (
            linkStart !== undefined &&
            error instanceof CompileError &&
            error.diagnostics.every(
                (d) =>
                    d.stage === 'type' &&
                    d.primary?.sourceId === root.id &&
                    d.primary.span.start >= linkStart,
            )
        ) {
            const graph = loadModuleGraph(root, options);
            const loc = graph.root.implicitMainLoc;
            if (loc !== undefined) {
                const i = platform.requirements.findIndex(
                    (r) => r.kind === 'value' && r.name === 'main',
                );
                const main = platform.requirements[i];
                if (main?.kind === 'value') {
                    const mismatch = compare(main, i).filter(inProbe);
                    if (mismatch.length)
                        reportMismatch(graph.sources, mismatch, main.name, loc, true);
                }
            }
        }
        throw error;
    }
    for (const requirement of platform.requirements) {
        // A type requirement that asks for a derivation is resolved after the program is
        // checked, so the resolver reports the more precise `platform/missing-type`.
        if (requirement.kind === 'type' && requirement.derives?.length) continue;
        const bindings =
            requirement.kind === 'value' ? checked.rootScope.values : checked.rootScope.types;
        if (!bindings.has(requirement.name))
            fail(
                root,
                'missing-requirement',
                `Application must supply ${requirement.kind} ${requirement.name}`,
            );
    }
    // Only the root text differs in the probe, and dependency interfaces do not depend on it.
    const dependencyInterfaces = new Map(
        [...checked.interfaces]
            .filter(([unit]) => unit !== checked.graph.root)
            .map(([unit, iface]) => [unit.source.id, iface] as const),
    );
    for (const [i, requirement] of platform.requirements.entries()) {
        if (requirement.kind !== 'value') continue;
        const mismatch = compare(requirement, i, dependencyInterfaces);
        if (mismatch.length) {
            const definition = checked.rootScope.values.get(requirement.name);
            const entry = checked.elaborations.find((e) => e.id === definition);
            const implicitMainLoc =
                requirement.name === 'main' ? checked.graph.root.implicitMainLoc : undefined;
            reportMismatch(
                checked.graph.sources,
                mismatch,
                requirement.name,
                implicitMainLoc ?? entry?.source.loc ?? 0,
                implicitMainLoc !== undefined,
            );
        }
    }
    return checked;
}

// Source-level package coordinator. Contract semantics live in platform.lm; JSON only selects
// the local source inventory and adapters. Foreign bindings remain the boundary API's concern.

/**
 * Where an app root receives compiler-injected imports: after its headers, before its own
 * imports and definitions. Without a header it is after any leading policy pragma, so a
 * `// laminar:` line still selects the file's mode and integer representation.
 */
export function importInsertionPoint(source: SourceUnit): {
    at: number;
    needsNewline: boolean;
} {
    const items = parseSource(source.text).items.flatMap((item) =>
        item.kind === 'valid' ? [item.value] : [],
    );
    const app = items.find((item) => item.type === 'app-header');
    if (app) {
        const line = /^[^\n]*\n?/.exec(source.text.slice(app.loc))![0];
        return { at: app.loc + line.length, needsNewline: !line.endsWith('\n') };
    }
    let at = 0;
    for (const line of source.text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !/^\/\/\s*laminar:/.test(trimmed)) break;
        at += line.length + 1;
    }
    at = Math.min(at, source.text.length);
    return { at, needsNewline: at > 0 && source.text[at - 1] !== '\n' };
}

export function headerItems(source: SourceUnit): HeaderItem[] {
    const parsed = parseSource(source.text);
    if (parsed.diagnostics.length)
        throw CompileError.inSources(
            new SourceRegistry([source]),
            parsed.diagnostics.map((d) => ({
                ...d,
                primary: d.primary && { ...d.primary, sourceId: source.id },
            })),
        );
    const items = parsed.items.flatMap((i) => (i.kind === 'valid' ? [i.value] : []));
    const headers = items.filter(isHeader);
    if (headers.some((h, i) => headers.findIndex((other) => other.type === h.type) !== i))
        fail(source, 'duplicate-header', 'Duplicate package header');
    if (
        items.some(
            (item, i) =>
                isHeader(item) && items.slice(0, i).some((previous) => !isHeader(previous)),
        )
    )
        fail(source, 'header-position', 'Package headers must precede imports and definitions');
    return headers;
}

export type PlatformProjectInput = {
    root: SourceUnit;
    /** The caller mounted the bundled package, possibly selected without a source header. */
    bundledDefault?: { linkImports: ReadonlyMap<string, string> };
    /** Optional application import root. */
    sourceRoot?: string;
    ints?: 'default' | 'exact';
    /** Host-resolved platform.lm, whose directory is the canonical package root. */
    contract: SourceUnit;
    config: SourceUnit;
    host: ModuleHost;
    /** Complete module inventory, including private and unused hosted modules. */
    modules?: readonly string[];
    profile?: BoundaryProfile;
    adapterId?: string;
    /** Source-level entry wrapper names; resolved only in the application root. */
    exports?: readonly string[];
    target: TargetConfig;
    bindings?: BindingFileInput;
    assembly?: AssemblyInput;
    mode?: 'pure' | 'dual';
    typeErrors?: 'strict' | 'defer';
    /** Trusted `link.imports` names the linker injects into the application root. */
    linkedModules?: readonly string[];
    /** End of the application text (including injected imports), before appended link source. */
    linkStart?: number;
    /** Where compiler-appended driver code starts, when that is not `linkStart`. */
    generatedStart?: number;
    /** Called with deferred diagnostics, so the caller can report what recovery accepted. */
    onTypeErrors?: (errors: CompileError) => void;
    /** Dependency units kept across checks by a long-lived host; see `CheckedDependencyCache`. */
    checkedDependencies?: CheckedDependencyCache;
};

export function preparePlatformProject(input: PlatformProjectInput) {
    const appHeaders = headerItems(input.root);
    const app = appHeaders.find((h) => h.type === 'app-header');
    const bundled =
        input.bundledDefault !== undefined &&
        (app?.path === defaultPlatformId || !appHeaders.length);
    if (
        (!bundled && !app) ||
        (app && (appHeaders.length !== 1 || !/^[a-z][a-zA-Z0-9_]*$/.test(app.alias.text)))
    )
        fail(input.root, 'application-header', 'Application requires exactly one platform alias');
    const alias = app?.alias.text ?? defaultPlatformAlias;
    if (!bundled && !app!.path.startsWith('./') && !app!.path.startsWith('../'))
        fail(
            input.root,
            'package-path',
            'Only local platform paths and laminar:default are supported',
        );
    const expectedRoot = bundled
        ? defaultPlatformRoot
        : normalizeModulePath(`${moduleDirectory(input.root.path)}/${app!.path}`);
    if (expectedRoot !== moduleDirectory(input.contract.path))
        fail(
            input.root,
            'package-path',
            'Resolved contract does not match the selected local platform',
        );
    const contractReport = parseSource(input.contract.text);
    if (contractReport.items.some((item) => item.kind === 'valid' && !isHeader(item.value)))
        fail(
            input.contract,
            'contract-body',
            'The contract file contains headers only; put implementations in package type modules',
        );
    const headers = headerItems(input.contract);
    const declaration = headers.find((h) => h.type === 'platform-header');
    const requirements = headers.find((h) => h.type === 'requires-header');
    const exposes = headers.find((h) => h.type === 'exposes-header');
    if (!declaration || !requirements || !exposes || headers.length !== 3)
        fail(
            input.contract,
            'contract-header',
            'Contract requires platform, requires and exposes headers',
        );
    const configured = loadPlatformConfig(input.config);
    if (
        configured.id !== declaration.name ||
        configured.root !== expectedRoot ||
        (bundled && configured.id !== defaultPlatformId)
    )
        fail(
            input.config,
            'contract-identity',
            'Manifest identity/root must match the source contract',
        );
    const modules = input.modules ?? configured.modules;
    const entryNames = input.exports ?? configured.entries;
    if (!modules || !entryNames)
        fail(input.config, 'module-inventory', 'Manifest requires module and entry inventories');
    if (new Set(modules).size !== modules.length || modules.some((m) => !typeIdentifier.test(m)))
        fail(
            input.config,
            'module-inventory',
            'Module inventory must contain unique type module names',
        );
    for (const requirement of requirements.items) {
        if (requirement.kind !== 'type') continue;
        const seen = new Set<string>();
        for (const derivation of requirement.derives) {
            if (derivation.text !== 'schema')
                failRequirement(
                    input.contract,
                    requirement,
                    'unsupported-derivation',
                    `Unknown derivation \`${derivation.text}\`; the supported derivation is \`schema\``,
                );
            if (seen.has(derivation.text))
                failRequirement(
                    input.contract,
                    requirement,
                    'unsupported-derivation',
                    `Duplicate derivation \`${derivation.text}\``,
                );
            seen.add(derivation.text);
        }
    }
    const platform: LocalPlatform = {
        ...configured,
        exposes: exposes.names.map((n) => n.text),
        requirements: requirements.items.map((r) =>
            r.kind === 'type'
                ? { kind: 'type', name: r.name.text, derives: r.derives.map((d) => d.text) }
                : {
                      kind: 'value',
                      name: r.name.text,
                      signature: input.contract.text.slice(
                          (r.ann as { loc?: number }).loc ?? 0,
                          (r.ann as { end?: number }).end,
                      ),
                  },
        ),
    };
    if (
        new Set(platform.exposes).size !== platform.exposes.length ||
        new Set(platform.requirements.map((r) => r.name)).size !== platform.requirements.length
    )
        fail(input.contract, 'duplicate-binding', 'Duplicate contract binding');
    if (platform.exposes.some((n) => !modules.includes(n)))
        fail(
            input.contract,
            'module-inventory',
            'Every exposed module must belong to the package inventory',
        );
    if (expectedRoot === moduleDirectory(input.root.path))
        fail(
            input.root,
            'package-path',
            'Application and platform must have separate package roots',
        );
    const main = requirements.items.find((r) => r.kind === 'value' && r.name.text === 'main');
    const options = platformModuleOptions(
        platform,
        alias,
        input.sourceRoot ?? moduleDirectory(input.root.path),
        input.host,
        [input.contract],
        input.linkedModules,
        input.root.id,
        main?.kind === 'value' && main.ann.type === 'fn'
            ? {
                  arity: main.ann.args.length,
                  linkStart: input.linkStart ?? input.root.text.length,
                  allowEmpty: bundled,
              }
            : undefined,
        bundled ? 'filesystem' : 'package',
    );
    const extras = modules.map((name) => {
        try {
            return options.resolveImport!({
                path: `${alias}.${name}`,
                importer: input.contract,
                sourceRoot: expectedRoot,
            })!;
        } catch (error) {
            if (error instanceof ModuleHostError) fail(input.config, error.code, error.message);
            throw error;
        }
    });
    // Private inventory modules are loaded with compiler package authority, independently of
    // application imports. They are still invisible to source outside this package.
    options.additionalSources = extras;
    options.validateHeaders = (source, found) => {
        if (source.id !== input.root.id || found.length !== 1 || found[0]?.type !== 'app-header')
            fail(source, 'header-context', 'Only the application root may select a platform');
        headerItems(source);
    };
    options.mode = input.mode;
    options.ints = input.ints;
    options.typeErrors = input.typeErrors ?? 'strict';
    options.onTypeErrors = input.onTypeErrors;
    options.checkedDependencies = input.checkedDependencies;
    // Contract type names resolve in the platform scope, independently of application
    // spelling. Fresh compiler-only aliases cannot be named by application source.
    let contractPrefix = 'PlatformContract';
    while (input.root.text.includes(contractPrefix)) contractPrefix += 'Internal';
    options.rootImports = extras.flatMap((source, i) => {
        const name = modules[i]!;
        const imports: NonNullable<ModuleGraphOptions['rootImports']>[number][] = [
            { source, alias: `${contractPrefix}${i}` },
        ];
        if (bundled && platform.exposes.includes(name))
            imports.push({ source, alias: name, defaultImport: true });
        const linkedAlias = bundled ? input.bundledDefault!.linkImports.get(name) : undefined;
        if (linkedAlias) imports.push({ source, alias: linkedAlias });
        return imports;
    });
    const contractPlatform = {
        ...platform,
        requirements: platform.requirements.map((requirement) => {
            if (requirement.kind === 'type') return requirement;
            let signature = requirement.signature;
            // Only rewrite module qualifiers (`Console.print`, `!Network.Network`). A bare
            // word match would also rewrite the effect name when a module's effect has the
            // module's name, turning `!Network.Network` into two copies of the alias.
            for (const [i, name] of modules.entries())
                signature = signature.replace(
                    new RegExp(`\\b${name}\\.`, 'g'),
                    `${contractPrefix}${i}.`,
                );
            return { ...requirement, signature };
        }),
    };
    const adapter = selectPlatformAdapter(platform, input.config, input.profile, input.adapterId);
    const runtimeTable = adapter.runtimeServices;
    // Resolve compiler inputs from the complete canonical inventory before inference. These
    // names never pass through application scope or foreign symbol maps.
    const declaredEffects = new Map<string, string>();
    const declaredOperations = new Map<string, string>();
    for (const source of extras) {
        const module = modules[extras.indexOf(source)]!;
        const walk = (
            items: readonly import('./frontend/ast.ts').TopItem[],
            prefix: string[] = [],
        ) => {
            for (const item of items) {
                if (item.type === 'impl') walk(item.items, [...prefix, item.name.text]);
                if (
                    (item.type === 'type-alias' && item.effectDeclaration) ||
                    (item.type === 'decl' && item.hosted)
                ) {
                    const path = [...prefix, item.name.text];
                    const name = path[0] === module ? path.join('.') : [module, ...path].join('.');
                    const identity = declarationIdentity(source.id, path);
                    (item.type === 'type-alias' ? declaredEffects : declaredOperations).set(
                        name,
                        item.type === 'type-alias'
                            ? identity
                            : definitionIdentity(unitIdentity(source.id), identity),
                    );
                }
            }
        };
        walk(parseSource(source.text).items.flatMap((i) => (i.kind === 'valid' ? [i.value] : [])));
    }
    const resolvedServices = new Map<string, import('./runtime-services.ts').ServiceBindingInput>();
    for (const [name, binding] of Object.entries(runtimeTable?.operations ?? {})) {
        const operation = declaredOperations.get(name);
        if (!operation)
            fail(input.config, 'runtime-services', `Unknown platform runtime operation ${name}`);
        const effects = binding.effects.map((name) => {
            const id = declaredEffects.get(name);
            if (!id)
                fail(input.config, 'runtime-services', `Unknown platform runtime effect ${name}`);
            return id;
        });
        try {
            serviceScheme(binding.service, effects, input.mode === 'dual');
        } catch (error) {
            fail(input.config, 'runtime-services', String(error));
        }
        resolvedServices.set(operation, { ...binding, effects });
    }
    const slots: RuntimeAuthority['slots'] = {};
    const compilerBindings = new Map<
        string,
        { scheme: import('./frontend/types.ts').Scheme; definition: string; service?: string }
    >();
    for (const [slot, name] of Object.entries(runtimeTable?.slots ?? {})) {
        const operation = declaredOperations.get(name)!;
        const binding = resolvedServices.get(operation);
        if (!binding || binding.service !== serviceForSlot(slot as TaskServiceSlot))
            fail(input.config, 'runtime-services', `Invalid runtime service slot ${slot}`);
        slots[slot as TaskServiceSlot] = operation;
        compilerBindings.set(slot, {
            definition: operation,
            scheme: serviceScheme(binding.service, binding.effects, input.mode === 'dual'),
            service: binding.service,
        });
    }
    for (const [operation, binding] of resolvedServices)
        compilerBindings.set(`#runtime/${operation}`, {
            definition: operation,
            scheme: serviceScheme(binding.service, binding.effects, input.mode === 'dual'),
            service: binding.service,
        });
    options.serviceBindings = compilerBindings;
    let checked = checkPlatformApplication(
        input.root,
        contractPlatform,
        options,
        input.generatedStart ?? input.linkStart,
    );
    checked.graph.sources.add(input.contract);
    checked.graph.sources.add(input.config);
    const hostedNames = new Map<string, string>();
    const hostedMarks = new Map<
        string,
        { sourceId: string; span: { start: number; end: number } }
    >();
    for (const [unit, bindings] of checked.bindings) {
        const mark = (items: readonly import('./frontend/ast.ts').FileItem[], prefix = '') => {
            for (const item of items) {
                if (item.type === 'impl') mark(item.items, `${prefix}${item.name.text}.`);
                if (item.type === 'decl' && item.hosted) {
                    const name = `${prefix}${item.name.text}`;
                    const id = bindings.values.get(name);
                    if (id) {
                        hostedNames.set(
                            id,
                            name.startsWith(`${unit.typeName}.`)
                                ? name
                                : `${unit.typeName}.${name}`,
                        );
                        hostedMarks.set(id, {
                            sourceId: unit.source.id,
                            span: { start: item.loc, end: item.loc + 1 },
                        });
                    }
                }
            }
        };
        mark(
            unit.items.filter(
                (i) => i.type !== 'test' && i.type !== 'rejects',
            ) as import('./frontend/ast.ts').FileItem[],
        );
    }
    const operations = checked.hostedDeclarations.map((entry) => ({
        id: entry.definition,
        ownerId: platform.id,
        signature: entry.type,
        loc: hostedMarks.get(entry.definition),
    }));
    const runtimeAuthority: RuntimeAuthority = {
        schemaVersion: 1,
        ownerId: platform.id,
        slots,
        operations: operations.map((op) => ({
            id: op.id,
            implementation: resolvedServices.has(op.id)
                ? ('service' as const)
                : ('foreign' as const),
        })),
        bindings: [...resolvedServices].map(([id, binding]) => {
            const declaration = checked.hostedDeclarations.find((d) => d.definition === id);
            if (!declaration)
                fail(input.config, 'runtime-services', `Missing checked runtime operation ${id}`);
            try {
                const service = createServiceBinding(declaration, platform.id, binding);
                requireImport(
                    `native/${service.behavior.name}`,
                    isCProfile(adapter.profile)
                        ? 'c'
                        : adapter.profile === 'go-native'
                          ? 'go'
                          : isDirectWasmProfile(adapter.profile)
                            ? 'wasm'
                            : 'ts',
                    input.target,
                );
                return service;
            } catch (error) {
                fail(input.config, 'runtime-services', String(error));
            }
        }),
    };
    // Resolve slot aliases from the checked declarations themselves. The initial templates
    // are only for the declaration cycle; no provisional scheme survives into executable IR.
    if (compilerBindings.size) {
        const values = [...checked.analyses.values()].flatMap((a) =>
            [...a.interface.values]
                .filter(([name]) => name.startsWith('@'))
                .map(([, value]) => value),
        );
        options.serviceBindings = new Map(
            [...compilerBindings].map(([name, binding]) => {
                const value = values.find((v) => v.definition === binding.definition);
                if (!value) fail(input.config, 'runtime-services', `No checked task slot ${name}`);
                return [
                    name,
                    {
                        definition: binding.definition,
                        scheme: value.scheme,
                        service: (binding as { service?: string }).service,
                        validated: true as const,
                    },
                ];
            }),
        );
        checked = checkPlatformApplication(
            input.root,
            contractPlatform,
            options,
            input.generatedStart ?? input.linkStart,
        );
        checked.graph.sources.add(input.contract);
        checked.graph.sources.add(input.config);
    }
    // Resolve `derives schema` requirements after the checked program settles and before any
    // schema-derived artifact exists. Eligibility is independent of the selected adapter.
    const schemaRequirements = requirements.items.flatMap((item, index) => {
        if (item.kind !== 'type') return [];
        const requirement = platform.requirements[index]!;
        if (requirement.kind !== 'type' || !requirement.derives?.includes('schema')) return [];
        return [
            {
                item,
                input: { name: requirement.name, loc: item.loc } satisfies SchemaRequirementInput,
            },
        ];
    });
    // The external artifact types are named for the contract's requirement (`ConfigInput`),
    // not the underlying declaration's own name (`SettingsInput`), so hosts import one stable
    // public name even through an alias.
    const resolvedSchemas = resolveRequiredSchemas(
        checked,
        schemaRequirements.map((one) => one.input),
        {
            ints: checked.graph.ints,
            typeName: (written) => `${written}Input`,
        },
    );
    for (const [index, { resolution }] of resolvedSchemas.entries()) {
        if (resolution.ok) continue;
        const { item } = schemaRequirements[index]!;
        const related = applicationTypeLocation(checked, item.name.text);
        const detail = resolution.detail
            ? ` (${resolution.detail.code}: ${resolution.detail.message})`
            : '';
        failRequirement(
            input.contract,
            item,
            resolution.reason,
            `${resolution.message}${detail}`,
            related ? [{ ...related, label: `application type \`${item.name.text}\`` }] : [],
        );
    }
    const shapes = collectSchemaShapes(checked.interfaces.values());
    const schemaArtifacts = resolvedSchemas.map(({ requirement, resolution }) => {
        if (!resolution.ok) throw Error('unreachable: failed schema resolution was reported');
        return {
            written: requirement.name,
            identity: resolution.identity,
            member: resolution.member,
            artifact: resolution.artifact,
            fingerprint: schemaFingerprint(resolution.identity, shapes),
        };
    });
    // The lowered units are frozen and share no checker-owned mutable state, so they are not cloned.
    // Only the containers `installRuntimeWrappers` rewrites (`units`, `imports`) are copied.
    const lowered = lowerCheckedProgram(checked);
    const program = { ...lowered, units: [...lowered.units], imports: [...lowered.imports] };
    program.runtimeAuthority = runtimeAuthority;
    installRuntimeWrappers(program);
    verifyTypedProgram(program);
    const foreignOperations = operations.filter((op) => !resolvedServices.has(op.id));
    if (
        (adapter.profile === 'ts-node' ||
            adapter.profile === 'ts-browser' ||
            isDirectWasmProfile(adapter.profile)) &&
        foreignOperations.length &&
        // The reference interface (ABI 3) has no static operations module: the authored host entry
        // constructs the program with `createProgram(operations)`, from wherever it keeps them.
        !isReferenceAbi(adapter.abiVersion ?? 1) &&
        typeof (adapter.assembly as { operations?: unknown } | undefined)?.operations !== 'string'
    )
        fail(
            input.config,
            'operation-bindings',
            `A ${adapter.profile} adapter with hosted operations must declare its assembly "operations" module`,
        );
    const exports = entryNames.map((name) => {
        const definition = checked.rootScope.values.get(name);
        if (!definition) fail(input.root, 'missing-entry', `No application root entry ${name}`);
        return { definition, loc: { sourceId: input.root.id, span: { start: 0, end: 1 } } };
    });
    let bindings = input.bindings;
    if (!bindings) {
        const symbols = adapter.operations ?? {};
        if (
            Object.keys(symbols).length !== foreignOperations.length ||
            foreignOperations.some((op) => !symbols[hostedNames.get(op.id)!])
        )
            fail(
                input.config,
                'operation-bindings',
                'Selected adapter must implement every hosted operation exactly once',
            );
        const exported = adapter.exports ?? {};
        if (
            Object.keys(exported).length !== entryNames.length ||
            entryNames.some((name) => !exported[name])
        )
            fail(
                input.config,
                'entry-bindings',
                'Selected adapter must bind every entry wrapper exactly once',
            );
        bindings = {
            kind: 'parsed',
            source: input.config,
            file: {
                schemaVersion: 1,
                abiVersion: adapter.abiVersion,
                hosted: foreignOperations.map((op) => ({
                    operation: op.id,
                    symbol: symbols[hostedNames.get(op.id)!]!,
                })),
                exports: exports.map((entry, i) => ({
                    definition: entry.definition,
                    symbol: exported[entryNames[i]!]!,
                })),
            },
        };
    }
    // Resource authorization comes only from declarations owned by this platform package,
    // never from a path convention or an adapter symbol. Private resources count: a hosted
    // signature may name one even when application source cannot.
    const platformSourceIds = new Set(extras.map((source) => source.id));
    const authorizedResources = new Set<string>();
    for (const [unit, analysis] of checked.analyses) {
        if (!platformSourceIds.has(unit.source.id)) continue;
        for (const [identity, definition] of [
            ...analysis.interface.types,
            ...(analysis.interface.implementation?.types ?? []),
        ])
            if (definition.kind === 'nominal' && definition.resource)
                authorizedResources.add(identity);
    }
    // The entry policy is the adapter's declaration, checked against what the product is: an
    // executable's own startup makes one entry, so only an embedded product may repeat. The Go
    // lifecycle does not implement the policy yet.
    if (adapter.entryPolicy === 'repeatable') {
        const embedded =
            adapter.product === 'embedded' ||
            (adapter.product === undefined && isBrowserProfile(adapter.profile));
        if (!embedded)
            fail(
                input.config,
                'entry-policy',
                `Adapter ${adapter.id} declares entryPolicy "repeatable" but is an executable product; only an "embedded" product is entered more than once`,
            );
        if (adapter.profile === 'go-native')
            fail(
                input.config,
                'entry-policy',
                `Adapter ${adapter.id} declares entryPolicy "repeatable", which the go-native profile does not implement`,
            );
    }
    const spec: BoundarySpec = {
        profile: adapter.profile,
        target: input.target,
        ...(adapter.entryPolicy ? { entryPolicy: adapter.entryPolicy } : {}),
        ...(adapter.scheduler ? { scheduler: true } : {}),
        abiVersion: adapter.abiVersion,
        ownerId: platform.id,
        adapterId: adapter.id,
        operations: foreignOperations,
        exports,
        authorizedResources: [...authorizedResources].sort(),
        sources: checked.graph.sources,
        languagePolicy: { mode: input.mode ?? 'pure', typeErrors: input.typeErrors ?? 'strict' },
        ...(bindings ? { bindings } : {}),
        ...(input.assembly ? { assembly: input.assembly } : {}),
    };
    return {
        checked,
        platform,
        adapter,
        program,
        operations,
        exports,
        /** Schemas required by `derives schema`, with canonical identities and fingerprints. */
        resolvedSchemas: schemaArtifacts,
        /** Canonical identities of resources the package authorizes for the foreign boundary. */
        authorizedResources: [...authorizedResources].sort(),
        spec,
        runtimeAuthority,
        /** Module-graph options of this selection, for callers that check more source with it. */
        moduleOptions: options,
        selection: freezePlatformSelection({
            ownerId: platform.id,
            authority: structuredClone(runtimeAuthority),
            bindings: new Map(
                [...(options.serviceBindings ?? [])]
                    .filter(([name]) => !name.startsWith('#runtime/'))
                    .map(([name, binding]) => [name, { ...binding, validated: true as const }]),
            ),
        }),
        validate: () => validateBoundary(program, spec),
    };
}
