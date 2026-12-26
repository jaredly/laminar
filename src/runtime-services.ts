/** Compiler-owned runtime service templates. Language values stay in the runtime ABI. */
import { canonicalJson } from './boundary/fingerprint.ts';
import { nativeScheme } from './frontend/builtins.ts';
import { Solver } from './frontend/types.ts';
import { importScheme } from './core/ir-scheme.ts';
import {
    mapSemantic,
    typeKey,
    ownershipFits,
    type IRScheme,
    type IRUnit,
    type TypedProgram,
} from './typed-ir/typed-ir.ts';
import { nativeSemantics, type NativeSemantics } from './native-semantics.ts';
import type { SemanticType } from './frontend/elaborated.ts';
import { runtimeImports } from './runtime-imports.ts';
import { hostServiceEffectSlots, isHostService } from './host-services.ts';
import type { Scheme } from './frontend/types.ts';
import {
    declaringPackage,
    decodeDeclarationIdentity,
    decodeDefinitionIdentity,
} from './frontend/identity.ts';
import { freezeTree } from './frontend/elaborated.ts';
import {
    taskServiceSlots,
    type ServiceBindingInput,
    type TaskServiceSlot,
} from './runtime-service-table.ts';
import { nativeDefinition, isNative, withoutNativePrefix } from './definition-names.ts';

export const RUNTIME_SERVICE_VERSION = 1;
export {
    taskServiceSlots,
    type RuntimeServiceTable,
    type ServiceBindingInput,
    type TaskServiceSlot,
} from './runtime-service-table.ts';
export type CompilerServiceBindings = ReadonlyMap<
    string,
    { scheme: Scheme; definition: string; validated?: true; service?: string }
>;
export type RuntimeServiceBinding = {
    operation: string;
    /** The package that declares the operation. */
    ownerId: string;
    service: string;
    version: 1;
    effects: readonly string[];
    signature: IRScheme;
    behavior: NativeSemantics & { scheduler: boolean };
};
export type RuntimeAuthority = {
    schemaVersion: 1;
    /** The selected platform. */
    ownerId: string;
    /** The packages the selected platform is built from; absent when it uses no other. */
    dependencies?: readonly string[];
    bindings: readonly RuntimeServiceBinding[];
    /** Complete selected inventory, independent of executable reachability. */
    operations: readonly { id: string; implementation: 'service' | 'foreign' }[];
    slots: Partial<Record<TaskServiceSlot, string>>;
};
/**
 * An immutable compiler input: a selected platform's authority and source-visible bindings.
 * A program that selects no platform has no selection and therefore no effectful names.
 * `effectAliases` is only used by the in-repo test platform, so low-level fixtures can keep
 * their short effect spellings; production selections never set it.
 */
export type ResolvedPlatformSelection = {
    readonly ownerId: string;
    readonly authority: RuntimeAuthority;
    readonly bindings: CompilerServiceBindings;
    readonly effectAliases?: ReadonlyMap<string, string>;
};
const taskNames: Record<TaskServiceSlot, string> = {
    spawn: 'task.spawn',
    chanNew: 'channel.new',
    chanSend: 'channel.send',
    chanRecv: 'channel.receive',
    sleep: 'clock.sleep',
};
/** Stable IDs are independent of platform spelling and canonical operation identity. */
const services = new Map(
    Object.keys(hostServiceEffectSlots).map((name) => [
        (taskNames as Record<string, string>)[name] ?? `runtime.${name}`,
        name,
    ]),
);
export function runtimeServiceName(service: string): string | undefined {
    return services.get(service);
}
export function serviceForSlot(slot: TaskServiceSlot): string {
    return taskNames[slot];
}
export function serviceScheme(service: string, effects: readonly string[]): Scheme {
    const name = services.get(service);
    if (!name) throw Error(`Unsupported runtime service ${service}`);
    const slots = hostServiceEffectSlots[name] ?? 0;
    if (effects.length !== slots || new Set(effects).size !== effects.length)
        throw Error(`Runtime service ${service} requires ${slots} distinct declared effect slots`);
    const entry = runtimeImports.find((e) => e.name === name)!;
    const scheme = nativeScheme(entry, new Solver(), effects);
    if (name === 'spawn') scheme.callsOnce = [0];
    return scheme;
}
/** A copy of a type with `mode` cleared on plain empty-tuple positions. */
function ownership(type: SemanticType): SemanticType {
    const copy = structuredClone(type);
    const clear = (value: unknown): void => {
        if (Array.isArray(value)) {
            value.forEach(clear);
            return;
        }
        if (!value || typeof value !== 'object') return;
        const record = value as Record<string, unknown>;
        const inner = record.value as { tag?: unknown; items?: unknown[] } | undefined;
        if (
            record.tag === 'plain' &&
            inner?.tag === 'tuple' &&
            Array.isArray(inner.items) &&
            !inner.items.length
        )
            delete record.mode;
        Object.values(record).forEach(clear);
    };
    clear(copy);
    return copy;
}
function normalized(type: SemanticType): SemanticType {
    const ids = new Map<string, string>();
    return mapSemantic(type, (id) => {
        if (!ids.has(id)) ids.set(id, `q${ids.size}`);
        return { tag: 'variable', id: ids.get(id)!, rigid: false };
    });
}
/** Every package whose declarations a selection may bind. */
const authorityOwners = ({
    ownerId,
    dependencies = [],
}: Pick<RuntimeAuthority, 'ownerId' | 'dependencies'>): readonly string[] => [
    ownerId,
    ...dependencies,
];
/** `owners`: the packages of the build, whose effects the operation may name. */
export function validateServiceBinding(
    binding: RuntimeServiceBinding,
    owners: readonly string[] = [binding.ownerId],
): void {
    const name = services.get(binding.service);
    if (!name || binding.version !== RUNTIME_SERVICE_VERSION)
        throw Error(`Unsupported runtime service ${binding.service}@${binding.version}`);
    if (
        !owners.includes(binding.ownerId) ||
        declaringPackage(decodeDefinitionIdentity(binding.operation)?.sourceId) !==
            binding.ownerId ||
        binding.signature.definition !== binding.operation
    )
        throw Error('Runtime service operation belongs to another platform');
    const foreign = (id: string) => {
        const owner = declaringPackage(decodeDeclarationIdentity(id)?.sourceId);
        return owner === undefined || !owners.includes(owner);
    };
    if (binding.effects.some(foreign))
        throw Error('Runtime service effect belongs to another platform');
    const semantics = nativeSemantics(nativeDefinition(name))!;
    if ((semantics.suspends || semantics.category === 'task') && binding.effects.length === 0)
        throw Error(`Runtime service ${binding.service} suspends but declares no effect`);
    const expected = importScheme(
        binding.operation,
        serviceScheme(binding.service, binding.effects),
    );
    const type = binding.signature.type;
    if (
        type.tag !== 'fn' ||
        expected.type.tag !== 'fn' ||
        typeKey(normalized(type)) !== typeKey(normalized(expected.type)) ||
        !ownershipFits(ownership(expected.type), ownership(type)) ||
        binding.signature.quantified.length !== expected.quantified.length ||
        canonicalJson(binding.signature.callsOnce ?? []) !==
            canonicalJson(expected.callsOnce ?? []) ||
        canonicalJson(binding.signature.bounds ?? []) !== canonicalJson(expected.bounds ?? []) ||
        canonicalJson(binding.signature.rows ?? []) !== canonicalJson(expected.rows ?? [])
    )
        throw Error(
            `Runtime service ${binding.service} signature/ownership does not match its template`,
        );
    if (
        canonicalJson(binding.behavior) !==
        canonicalJson({ ...semantics, scheduler: semantics.category === 'task' })
    )
        throw Error('Runtime service execution metadata disagrees with its descriptor');
    const own = type.effects?.names ?? [];
    if (own.length !== binding.effects.length || binding.effects.some((e) => !own.includes(e)))
        throw Error(`Runtime service ${binding.service} has extra or missing declared effects`);
    if (name === 'spawn') {
        const callback = type.args[0];
        if (callback?.tag !== 'plain' || callback.value.tag !== 'fn')
            throw Error('Invalid spawn callback');
        const from = callback.value.effects,
            into = type.effects;
        if (
            !from ||
            from.names.length ||
            from.limits?.length ||
            !into ||
            (from.id !== into.id && !into.includes.includes(from.id)) ||
            from.names.some((e) => !into.names.includes(e))
        )
            throw Error('Runtime spawn must propagate every callback effect');
    } else if (type.effects?.includes.length) throw Error('Runtime service effects must be closed');
}
export function createServiceBinding(
    operation: IRScheme,
    ownerId: string,
    input: ServiceBindingInput,
    owners?: readonly string[],
): RuntimeServiceBinding {
    const name = services.get(input.service);
    if (!name || input.version !== 1)
        throw Error(`Unsupported runtime service ${input.service}@${input.version}`);
    const semantics = nativeSemantics(nativeDefinition(name))!;
    const binding: RuntimeServiceBinding = {
        operation: operation.definition,
        ownerId,
        service: input.service,
        version: 1,
        effects: [...input.effects],
        signature: operation,
        behavior: { ...semantics, scheduler: semantics.category === 'task' },
    };
    validateServiceBinding(binding, owners);
    return binding;
}
export function verifyRuntimeAuthority(program: TypedProgram): void {
    const authority = program.runtimeAuthority;
    if (!authority) return;
    if (authority.schemaVersion !== 1) throw Error('Unsupported runtime authority version');
    if (new Set(authority.operations.map((o) => o.id)).size !== authority.operations.length)
        throw Error('Duplicate selected operation inventory');
    const owners = authorityOwners(authority);
    const seen = new Set<string>();
    for (const binding of authority.bindings) {
        if (!owners.includes(binding.ownerId) || seen.has(binding.operation))
            throw Error('Invalid runtime operation authority');
        seen.add(binding.operation);
        validateServiceBinding(binding, owners);
        const entry = program.imports.find((i) => i.definition === binding.operation);
        if (
            entry &&
            !program.effectsErased &&
            canonicalJson(entry) !== canonicalJson(binding.signature)
        )
            throw Error('Runtime operation changed its checked signature');
    }
    const inventory = new Map(authority.operations.map((o) => [o.id, o.implementation]));
    if (
        authority.bindings.some((b) => inventory.get(b.operation) !== 'service') ||
        authority.operations.some((o) => o.implementation === 'service' && !seen.has(o.id))
    )
        throw Error('Unbound runtime service operation');
    for (const entry of program.imports) {
        if (entry.serviceTemplate) throw Error('Provisional runtime template survived checking');
        if (
            declaringPackage(decodeDefinitionIdentity(entry.definition)?.sourceId) !== undefined &&
            !inventory.has(entry.definition)
        )
            throw Error('Imported operation is absent from selected platform inventory');
        if (isNative(entry.definition) && isHostService(withoutNativePrefix(entry.definition)))
            throw Error(
                nativeSemantics(entry.definition)?.category === 'task'
                    ? 'Ambient task native bypasses platform authority'
                    : 'Ambient effectful native bypasses platform authority',
            );
    }
    for (const [slot, operation] of Object.entries(authority.slots)) {
        const binding = authority.bindings.find((b) => b.operation === operation);
        if (
            !taskServiceSlots.includes(slot as TaskServiceSlot) ||
            binding?.service !== taskNames[slot as TaskServiceSlot]
        )
            throw Error(`Invalid runtime service slot ${slot}`);
    }
}
/** A read-only facade also prevents accidental mutation by JavaScript embedding callers. */
export function freezePlatformSelection(
    selection: ResolvedPlatformSelection,
): ResolvedPlatformSelection {
    if (selection.ownerId !== selection.authority.ownerId)
        throw Error('Resolved selection belongs to another platform');
    const owners = authorityOwners(selection.authority);
    if (selection.authority.bindings.some((binding) => !owners.includes(binding.ownerId)))
        throw Error('Resolved selection binds an operation of another platform');
    const entries = new Map(
        [...selection.bindings].map(([name, binding]) => [
            name,
            freezeTree(structuredClone(binding)),
        ]),
    );
    const bindings: CompilerServiceBindings = Object.freeze({
        get size() {
            return entries.size;
        },
        get: (name: string) => entries.get(name),
        has: (name: string) => entries.has(name),
        entries: () => entries.entries(),
        keys: () => entries.keys(),
        values: () => entries.values(),
        [Symbol.iterator]: () => entries[Symbol.iterator](),
        forEach: (
            callback: (
                value: { scheme: Scheme; definition: string; validated?: true },
                key: string,
                map: CompilerServiceBindings,
            ) => void,
            thisArg?: unknown,
        ) => entries.forEach((value, key) => callback.call(thisArg, value, key, bindings)),
    });
    return freezeTree({
        ...selection,
        ...(selection.effectAliases ? { effectAliases: new Map(selection.effectAliases) } : {}),
        authority: structuredClone(selection.authority),
        bindings,
    });
}

/** Resolve only a binding retained in this program's checked, instance-local authority. */
export function runtimeDefinition(program: TypedProgram, definition: string): string {
    const binding = program.runtimeAuthority?.bindings.find((b) => b.operation === definition);
    return binding && binding.service !== 'task.spawn'
        ? nativeDefinition(services.get(binding.service)!)
        : definition;
}

/**
 * Every definition a unit instantiates: each object in it that names one with `arguments`. A
 * frozen unit is scanned once, whichever program it is in (lowered units are shared by programs).
 */
const instantiated = new WeakMap<IRUnit, ReadonlySet<string>>();
function referencedDefinitions(unit: IRUnit): ReadonlySet<string> {
    const known = instantiated.get(unit);
    if (known) return known;
    const found = new Set<string>();
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        if ('definition' in value && 'arguments' in value)
            found.add((value as { definition: string }).definition);
        for (const child of Object.values(value)) visit(child);
    };
    visit(unit);
    if (Object.isFrozen(unit)) instantiated.set(unit, found);
    return found;
}

/** Spawn uses the compiler's ordinary detached-call instruction, behind a checked wrapper. */
export function installRuntimeWrappers(program: TypedProgram): TypedProgram {
    for (const binding of program.runtimeAuthority?.bindings ?? []) {
        if (binding.service !== 'task.spawn') continue;
        const referenced = (unit: IRUnit): boolean =>
            referencedDefinitions(unit).has(binding.operation);
        if (!program.units.some(referenced)) {
            program.imports = program.imports.filter((i) => i.definition !== binding.operation);
            continue;
        }
        const type = binding.signature.type;
        if (type.tag !== 'fn' || type.args[0]?.tag !== 'plain' || type.args[0].value.tag !== 'fn')
            throw Error('Invalid runtime spawn template');
        const callback = type.args[0].value;
        const id = binding.operation,
            origin = `${id}/runtime`,
            place = `${id}/task`;
        const moved = `${id}/callback`,
            called = `${id}/called`,
            returned = `${id}/returned`,
            result = `${id}/closure`;
        const unit: IRUnit = {
            id,
            definition: id,
            signature: binding.signature,
            origins: [{ id: origin }],
            bindings: [
                {
                    id: `${id}/binding`,
                    name: 'task',
                    place,
                    path: [],
                    kind: 'local',
                    initialType: callback,
                },
            ],
            loans: [],
            functions: [
                {
                    id: `${id}/function`,
                    origin,
                    type,
                    captures: [],
                    parameters: [
                        { pattern: { kind: 'bind', type: callback, slot: { place, path: [] } } },
                    ],
                    body: {
                        origin,
                        instructions: [
                            {
                                op: 'move',
                                slot: { place, path: [] },
                                origin,
                                out: { id: moved, type: type.args[0] },
                            },
                            {
                                op: 'call',
                                callee: moved,
                                args: [],
                                detached: true,
                                taskOperation: id,
                                origin,
                                out: { id: called, type: callback.result },
                            },
                            {
                                op: 'bind',
                                value: called,
                                origin,
                                pattern: { kind: 'drop', type: { tag: 'tuple', items: [] } },
                            },
                            {
                                op: 'constant',
                                value: null,
                                origin,
                                out: { id: returned, type: type.result },
                            },
                        ],
                        result: returned,
                        cleanup: [{ kind: 'drop-place', slot: { place, path: [] } }],
                    },
                },
            ],
            entry: {
                origin,
                instructions: [
                    {
                        op: 'closure',
                        function: `${id}/function`,
                        captures: [],
                        origin,
                        out: { id: result, type: { tag: 'plain', value: type } },
                    },
                ],
                result,
                cleanup: [],
            },
        };
        program.imports = program.imports.filter((i) => i.definition !== id);
        program.units.unshift(unit);
    }
    return program;
}
