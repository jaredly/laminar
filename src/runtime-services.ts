/** Compiler-owned runtime service templates. Language values stay in the runtime ABI. */
import { canonicalJson } from './boundary/fingerprint.ts';
import { nativeScheme } from './frontend/builtins.ts';
import { ASYNC, Solver } from './frontend/types.ts';
import { importScheme } from './core/ir-scheme.ts';
import {
    mapSemantic,
    typeKey,
    ownershipFits,
    type IRScheme,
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
import { freezeChecked } from './frontend/elaborated.ts';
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
    return nativeScheme(entry, new Solver(), effects);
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
    // `Async` is the template's own, which no platform declares.
    const declared = type.effects?.names ?? [],
        own = declared.filter((e) => e !== ASYNC);
    if (declared.includes(ASYNC) !== !!runtimeImports.find((e) => e.name === name)!.waits)
        throw Error(
            `Runtime service ${binding.service} must ${declared.includes(ASYNC) ? 'not ' : ''}be declared \`!Async\``,
        );
    if (own.length !== binding.effects.length || binding.effects.some((e) => !own.includes(e)))
        throw Error(`Runtime service ${binding.service} has extra or missing declared effects`);
    if (type.effects?.includes.length) throw Error('Runtime service effects must be closed');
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
/**
 * A detached copy, whose bindings are a facade with no way to write to them. The rest is frozen
 * only under verification, but nobody may change it: its fingerprint is remembered by identity.
 */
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
            freezeChecked(structuredClone(binding)),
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
    return freezeChecked({
        ...selection,
        ...(selection.effectAliases ? { effectAliases: new Map(selection.effectAliases) } : {}),
        authority: structuredClone(selection.authority),
        bindings,
    });
}

/** Resolve only a binding retained in this program's checked, instance-local authority. */
export function runtimeDefinition(program: TypedProgram, definition: string): string {
    const binding = program.runtimeAuthority?.bindings.find((b) => b.operation === definition);
    return binding ? nativeDefinition(services.get(binding.service)!) : definition;
}
