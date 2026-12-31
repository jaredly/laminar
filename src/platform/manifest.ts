import { SourceRegistry, type SourceUnit } from '../sources.ts';
import { CompileError } from '../core/errors.ts';
import type { Diagnostic } from '../diagnostics.ts';
import type { Requirement } from '../frontend/ast.ts';
import { moduleDirectory } from '../module-path.ts';
import {
    SUPPORTED_ABI_VERSIONS,
    abiAvailableOnProfile,
    type BoundaryProfile,
} from '../abi-profiles.ts';
import { taskServiceSlots, type RuntimeServiceTable } from '../runtime-service-table.ts';

/** The platform contract and local package config: load, validate, and select an adapter. */
export const defaultPlatformId = 'laminar:default';
export const defaultPlatformRoot = '/@laminar/default';
export const defaultPlatformAlias = 'pf';
/** What the coordinator supplies when it mounts the bundled package itself. */
export type BundledDefault = {
    /** Fresh application-root aliases of the package modules the link source uses. */
    linkImports: ReadonlyMap<string, string>;
    /**
     * The entry's fixed Laminar name, which hosts see. The linked definition may have another
     * name, because the application can already use this one.
     */
    entryName: string;
};
export type PlatformRequirement =
    | { kind: 'type'; name: string; derives?: readonly string[] }
    | { kind: 'value'; name: string; signature: string };
export type PlatformAdapter = {
    /** Derived: `<platform id>/<profile>`. */
    id: string;
    profile: BoundaryProfile;
    abiVersion: number;
    runtimeServices?: RuntimeServiceTable;
    /** The `uses` aliases whose entire operations module this adapter reuses. */
    reuseOperations?: readonly string[];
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
     * `repeatable`: a successful entry returns the instance to Ready so the host can enter
     * again. Supported on C and Go executables (whose host supplies `main`) and embedded
     * products.
     */
    entryPolicy?: 'single' | 'repeatable';
    /**
     * The target runtime provides the task scheduler (tasks, sleep, channels). A native adapter
     * whose runtime does so (Go's goroutines and timers) may export an entry that reaches the
     * runtime services; the boundary stays a synchronous host call.
     */
    scheduler?: boolean;
    /** Entry wrappers for this profile; replaces the platform's `entries` when stated. */
    entries?: readonly string[];
};
/**
 * The package file with a platform's entry wrappers, which is appended to the application root.
 * Every platform with top-level or adapter `entries` has one.
 */
export const platformEntryFile = 'entry.lm';
export type LocalPlatform = {
    id: string;
    /** The package directory: the one that holds the manifest. */
    root: string;
    exposes: readonly string[];
    requirements: readonly PlatformRequirement[];
    /** At most one per profile. */
    adapters: readonly PlatformAdapter[];
    modules?: readonly string[];
    entries?: readonly string[];
    /** Modules (from the package inventory) imported into the application root. */
    linkImports: readonly string[];
    /**
     * The platform reads or draws on the terminal itself, so nothing else may share it:
     * `laminar run --repl` then puts the prompt in another terminal. Default false.
     */
    usesStdio?: boolean;
};
export function fail(source: SourceUnit, code: string, message: string): never {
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
/** A contract error at one span of the contract source. */
export function failAt(
    contract: SourceUnit,
    span: { start: number; end: number },
    code: string,
    message: string,
    related: Diagnostic['related'] = [],
    /** The other sources `related` points into. */
    sources: readonly SourceUnit[] = [],
): never {
    throw CompileError.inSources(new SourceRegistry([contract, ...sources]), [
        {
            stage: 'usage',
            code: `platform/${code}`,
            message,
            primary: { sourceId: contract.id, span },
            related,
            help: [],
        },
    ]);
}
/** A contract error whose primary location is one requirement in the contract source. */
export function failRequirement(
    contract: SourceUnit,
    requirement: Requirement,
    code: string,
    message: string,
    related: Diagnostic['related'] = [],
): never {
    const end = requirement.name.loc + requirement.name.text.length;
    failAt(
        contract,
        { start: requirement.loc, end: Math.max(end, requirement.loc + 1) },
        code,
        message,
        related,
    );
}
/**
 * JSON.parse silently keeps the last of duplicate keys; this config format refuses them. The
 * scan assumes syntactically valid JSON (the caller parses first) and reports the first
 * duplicated key, if any.
 */
export function duplicateJsonKey(text: string): string | undefined {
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
const boundaryProfiles = [
    'c-native',
    'c-android',
    'go-native',
    'ts-node',
    'ts-browser',
    'wasm-direct-node',
    'wasm-direct-browser',
] as const satisfies readonly BoundaryProfile[];

/** What replaced a field that a manifest author may still expect. */
const removedFields: Readonly<Record<string, string>> = {
    exposes: '; platform.lm declares it',
    requirements: '; platform.lm declares them',
    operations:
        '; a host names each hosted operation by the rule, so `Console.print` is `console_print` in C, `ConsolePrint` in Go and `consolePrint` in TypeScript',
    exports:
        '; a host names each entry by the rule, so `platformRun` is `platform_run` in C, `PlatformRun` in Go and `platformRun` in TypeScript',
    output: '; "product" selects the artifact kind',
};

/** Reads JSON values of a platform config; a value of the wrong shape fails with its name. */
function configReader(source: SourceUnit, code: string) {
    const invalid = (message: string): never => fail(source, code, message);
    return {
        invalid,
        /** An object with no fields but `known` (any, when it is omitted). */
        object(value: unknown, what: string, known?: readonly string[]): Record<string, unknown> {
            if (!value || typeof value !== 'object' || Array.isArray(value))
                return invalid(`${what} must be an object`);
            for (const field of Object.keys(value))
                if (known && !known.includes(field))
                    invalid(
                        `Unknown field ${JSON.stringify(field)} in ${what}${Object.hasOwn(removedFields, field) ? removedFields[field] : ''}`,
                    );
            return value as Record<string, unknown>;
        },
        string(value: unknown, what: string): string {
            return typeof value === 'string' && value
                ? value
                : invalid(`${what} must be a non-empty string`);
        },
        integer(value: unknown, what: string): number {
            return Number.isInteger(value)
                ? (value as number)
                : invalid(`${what} must be an integer`);
        },
        boolean(value: unknown, what: string): boolean {
            return typeof value === 'boolean' ? value : invalid(`${what} must be true or false`);
        },
        strings(value: unknown, what: string): readonly string[] {
            return Array.isArray(value) && value.every((item) => typeof item === 'string')
                ? value
                : invalid(`${what} must be an array of strings`);
        },
        oneOf<T extends string>(value: unknown, choices: readonly T[], what: string): T {
            return choices.includes(value as T)
                ? (value as T)
                : invalid(
                      `${what} must be ${choices.map((choice) => JSON.stringify(choice)).join(' or ')}`,
                  );
        },
    };
}

function loadRuntimeServices(source: SourceUnit, value: unknown, what: string) {
    const read = configReader(source, 'runtime-services');
    const table = read.object(value, what, ['schemaVersion', 'operations', 'slots']);
    if (table.schemaVersion !== 1) read.invalid(`${what} requires "schemaVersion": 1`);
    for (const [name, entry] of Object.entries(
        read.object(table.operations, `"operations" of ${what}`),
    )) {
        const where = `operation ${JSON.stringify(name)} of ${what}`;
        const service = read.object(entry, where, ['service', 'version', 'effects']);
        read.string(service.service, `"service" of ${where}`);
        read.integer(service.version, `"version" of ${where}`);
        read.strings(service.effects, `"effects" of ${where}`);
    }
    if (table.slots !== undefined) {
        const slots = read.object(table.slots, `"slots" of ${what}`, taskServiceSlots);
        for (const [slot, operation] of Object.entries(slots))
            read.string(operation, `slot ${JSON.stringify(slot)} of ${what}`);
    }
    return table as RuntimeServiceTable;
}

function loadAdapter(
    source: SourceUnit,
    platformId: string,
    key: string,
    value: unknown,
): PlatformAdapter {
    const read = configReader(source, 'config');
    const profile = boundaryProfiles.find((name) => name === key);
    if (!profile)
        return read.invalid(
            `Unknown profile ${JSON.stringify(key)} in "adapters"; expected one of ${boundaryProfiles.join(', ')}`,
        );
    const what = `the ${profile} adapter`;
    const data = read.object(value, what, [
        'abiVersion',
        'product',
        'entryPolicy',
        'scheduler',
        'entries',
        'runtimeServices',
        'reuseOperations',
        'assembly',
    ]);
    const {
        abiVersion = 1,
        product,
        entryPolicy,
        scheduler,
        entries,
        runtimeServices,
        assembly,
    } = data;
    const reuseOperations =
        data.reuseOperations === undefined
            ? undefined
            : read.strings(data.reuseOperations, `"reuseOperations" of ${what}`);
    const aliases = new Set<string>();
    for (const alias of reuseOperations ?? []) {
        read.string(alias, `An alias in "reuseOperations" of ${what}`);
        if (aliases.has(alias))
            fail(
                source,
                'reuse-operations',
                `Duplicate reuseOperations alias \`${alias}\` in ${what}`,
            );
        aliases.add(alias);
    }
    if (scheduler !== undefined && typeof scheduler !== 'boolean')
        read.invalid(`"scheduler" of ${what} must be true or false`);
    const adapterEntries =
        entries === undefined ? undefined : read.strings(entries, `"entries" of ${what}`);
    return {
        id: `${platformId}/${profile}`,
        profile,
        abiVersion: read.integer(abiVersion, `"abiVersion" of ${what}`),
        ...(product !== undefined && {
            product: read.oneOf(product, ['executable', 'embedded'], `"product" of ${what}`),
        }),
        ...(entryPolicy !== undefined && {
            entryPolicy: read.oneOf(
                entryPolicy,
                ['single', 'repeatable'],
                `"entryPolicy" of ${what}`,
            ),
        }),
        ...(scheduler !== undefined && { scheduler: scheduler as boolean }),
        ...(adapterEntries !== undefined && { entries: adapterEntries }),
        ...(reuseOperations !== undefined && { reuseOperations }),
        ...(runtimeServices !== undefined && {
            runtimeServices: loadRuntimeServices(
                source,
                runtimeServices,
                `"runtimeServices" of ${what}`,
            ),
        }),
        ...(assembly !== undefined && {
            assembly: read.object(assembly, `"assembly" of ${what}`),
        }),
    };
}

/** Data-only config; no build scripts are evaluated. */
export function loadPlatformConfig(source: SourceUnit): LocalPlatform {
    const read = configReader(source, 'config');
    let json: unknown;
    try {
        json = JSON.parse(source.text);
    } catch {
        read.invalid('Invalid platform JSON');
    }
    const duplicate = duplicateJsonKey(source.text);
    if (duplicate !== undefined)
        fail(
            source,
            'duplicate-key',
            `Duplicate JSON key ${JSON.stringify(duplicate)} in platform config`,
        );
    const what = 'the platform config';
    // The version decides which fields exist, so it is reported before any of them.
    if (read.object(json, what).schemaVersion !== 2)
        read.invalid(
            'Platform config requires "schemaVersion": 2, which keys "adapters" by profile, replaces "link" with "linkImports" and always links entry.lm, and derives host function names; see docs/platform-author-guide.md',
        );
    const data = read.object(json, what, [
        'schemaVersion',
        'id',
        'modules',
        'entries',
        'linkImports',
        'usesStdio',
        'adapters',
    ]);
    const id = read.string(data.id, '"id"');
    return {
        id,
        root: moduleDirectory(source.path),
        // platform.lm declares these; `resolvePlatformContract` fills them in.
        exposes: [],
        requirements: [],
        ...(data.modules !== undefined && { modules: read.strings(data.modules, '"modules"') }),
        ...(data.entries !== undefined && { entries: read.strings(data.entries, '"entries"') }),
        linkImports: read.strings(data.linkImports ?? [], '"linkImports"'),
        ...(data.usesStdio !== undefined && {
            usesStdio: read.boolean(data.usesStdio, '"usesStdio"'),
        }),
        adapters: Object.entries(read.object(data.adapters, '"adapters"')).map(([profile, value]) =>
            loadAdapter(source, id, profile, value),
        ),
    };
}

export function selectPlatformAdapter(
    platform: LocalPlatform,
    source: SourceUnit,
    profile: BoundaryProfile,
): PlatformAdapter {
    const adapter = platform.adapters.find((candidate) => candidate.profile === profile);
    // A platform may support fewer backends than the CLI offers (a single-backend platform
    // such as go-http): name what was asked for and what the platform supports.
    if (!adapter)
        fail(
            source,
            'unsupported-adapter',
            `Platform ${platform.id} has no adapter for profile ${profile}; supported: ${platform.adapters.map((a) => a.profile).join(', ')}`,
        );
    if (!(SUPPORTED_ABI_VERSIONS as readonly number[]).includes(adapter.abiVersion))
        fail(source, 'abi-version', `Unsupported host ABI ${adapter.abiVersion}`);
    if (!abiAvailableOnProfile(adapter.abiVersion, adapter.profile))
        fail(
            source,
            'abi-version',
            `Adapter ${adapter.id} selects host ABI ${adapter.abiVersion} (runtime values by reference), which the ${adapter.profile} profile does not have`,
        );
    return adapter;
}
