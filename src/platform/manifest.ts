import { SourceRegistry, type SourceUnit } from '../sources.ts';
import { CompileError } from '../core/errors.ts';
import type { Diagnostic } from '../diagnostics.ts';
import type { Requirement } from '../frontend/ast.ts';
import { normalizeModulePath, moduleDirectory, typeIdentifier } from '../module-path.ts';
import {
    SUPPORTED_ABI_VERSIONS,
    abiAvailableOnProfile,
    type BoundaryProfile,
} from '../abi-profiles.ts';
import {
    taskServiceSlots,
    type RuntimeServiceTable,
    type TaskServiceSlot,
} from '../runtime-service-table.ts';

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
    id: string;
    profile: BoundaryProfile;
    abiVersion: number;
    runtimeServices?: RuntimeServiceTable;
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
     * again. Supported on C executables (whose host supplies `main`) and embedded products,
     * except on Go, which does not implement the repeatable lifecycle.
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
/** A contract error whose primary location is one requirement in the contract source. */
export function failRequirement(
    contract: SourceUnit,
    requirement: Requirement,
    code: string,
    message: string,
    related: Diagnostic['related'] = [],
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
                if (adapter.operations !== undefined)
                    fail(
                        source,
                        'config',
                        'The adapter "operations" table was removed: a host names each hosted operation by the rule, so `Console.print` is `console_print` in C, `ConsolePrint` in Go and `consolePrint` in TypeScript; delete the table and name the host functions that way',
                    );
                if (adapter.exports !== undefined)
                    fail(
                        source,
                        'config',
                        'The adapter "exports" table was removed: a host names each entry by the rule, so `platformRun` is `platform_run` in C, `PlatformRun` in Go and `platformRun` in TypeScript; delete the table and name the host functions that way',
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
                    'go-native',
                    'ts-node',
                    'ts-browser',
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
                (x.scheduler === undefined || typeof x.scheduler === 'boolean'),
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
