/**
 * A test-only explicit platform selection for low-level compiler fixtures. Many tests inspect
 * IR or generated code from sources that predate the removal of the ambient output, heap and
 * scheduler globals; those fixtures are not platform applications, so this module supplies the
 * former bare names and short effect spellings as a normal selected-platform authority.
 *
 * It is deliberately not part of `src/`: production checking has no such selection, so a
 * platformless program cannot resolve `print`, `spawn`, `!Sleep` or any other removed name.
 */
import {
    declarationIdentity,
    definitionIdentity,
    unitIdentity,
} from '../../src/frontend/identity.ts';
import {
    createServiceBinding,
    freezePlatformSelection,
    serviceForSlot,
    serviceScheme,
    taskServiceSlots,
    type CompilerServiceBindings,
    type ResolvedPlatformSelection,
    type RuntimeAuthority,
    type RuntimeServiceBinding,
    type TaskServiceSlot,
} from '../../src/runtime-services.ts';
import { importScheme } from '../../src/typed-ir/lower-typed.ts';

const ownerId = 'test:legacy-host';
const modulePath = (owner: string) => `package/${encodeURIComponent(ownerId)}/${owner}.lm`;

type LegacyEffect = 'Stdout' | 'Stdin' | 'Heap' | 'Spawn' | 'Sleep' | 'Channel' | 'Network';

/** Canonical effect identities for the short spellings fixtures still write. */
export const legacyEffectAliases: ReadonlyMap<LegacyEffect, string> = new Map([
    ['Stdout', declarationIdentity(modulePath('Console'), ['Console', 'Stdout'])],
    ['Stdin', declarationIdentity(modulePath('Console'), ['Console', 'Stdin'])],
    ['Heap', declarationIdentity(modulePath('Runtime'), ['Runtime', 'Heap'])],
    ['Spawn', declarationIdentity(modulePath('Task'), ['Task', 'Spawn'])],
    ['Sleep', declarationIdentity(modulePath('Clock'), ['Clock', 'Sleep'])],
    ['Channel', declarationIdentity(modulePath('Channel'), ['Channel', 'Channel'])],
    ['Network', declarationIdentity(modulePath('Network'), ['Network', 'Network'])],
]);

type Operation = {
    name: string;
    owner: string;
    service: string;
    effects: readonly LegacyEffect[];
    slot?: TaskServiceSlot;
};

const operations: readonly Operation[] = [
    {
        name: 'getInput',
        owner: 'Console',
        service: 'runtime.getInput',
        effects: ['Stdin', 'Stdout'],
    },
    { name: 'print', owner: 'Console', service: 'runtime.print', effects: ['Stdout'] },
    { name: 'write', owner: 'Console', service: 'runtime.write', effects: ['Stdout'] },
    { name: 'heapsize', owner: 'Runtime', service: 'runtime.heapsize', effects: ['Heap'] },
    { name: 'spawn', owner: 'Task', service: 'task.spawn', effects: ['Spawn'], slot: 'spawn' },
    {
        name: 'chanNew',
        owner: 'Channel',
        service: 'channel.new',
        effects: ['Channel'],
        slot: 'chanNew',
    },
    {
        name: 'chanSend',
        owner: 'Channel',
        service: 'channel.send',
        effects: ['Channel'],
        slot: 'chanSend',
    },
    {
        name: 'chanRecv',
        owner: 'Channel',
        service: 'channel.receive',
        effects: ['Channel'],
        slot: 'chanRecv',
    },
    { name: 'sleep', owner: 'Clock', service: 'clock.sleep', effects: ['Sleep'], slot: 'sleep' },
];

const selections = new Map<boolean, ResolvedPlatformSelection>();

/**
 * The legacy fixture selection. `linearTypes` selects the dual-mode service signatures, as the
 * compiler's own runtime templates do. Fresh per language mode, immutable per caller.
 */
export function legacySelection(linearTypes = false): ResolvedPlatformSelection {
    const cached = selections.get(linearTypes);
    if (cached) return cached;
    const bindings = new Map<
        string,
        {
            scheme: import('../../src/frontend/types.ts').Scheme;
            definition: string;
            validated: true;
        }
    >();
    const authorityBindings: RuntimeServiceBinding[] = [];
    const inventory: { id: string; implementation: 'service' }[] = [];
    const slots: RuntimeAuthority['slots'] = {};
    for (const operation of operations) {
        const module = modulePath(operation.owner);
        const definition = definitionIdentity(
            unitIdentity(module),
            declarationIdentity(module, [operation.owner, operation.name]),
        );
        const effects = operation.effects.map((effect) => legacyEffectAliases.get(effect)!);
        const service = operation.slot ? serviceForSlot(operation.slot) : operation.service;
        if (operation.slot && !taskServiceSlots.includes(operation.slot))
            throw Error(`Unknown task service slot ${operation.slot}`);
        const scheme = serviceScheme(service, effects, linearTypes);
        bindings.set(operation.name, { scheme, definition, validated: true });
        authorityBindings.push(
            createServiceBinding(importScheme(definition, scheme), ownerId, {
                service,
                effects,
                version: 1,
            }),
        );
        inventory.push({ id: definition, implementation: 'service' });
        if (operation.slot) slots[operation.slot] = definition;
    }
    const selected = freezePlatformSelection({
        ownerId,
        authority: {
            schemaVersion: 1,
            ownerId,
            bindings: authorityBindings,
            operations: inventory,
            slots,
        },
        bindings: bindings as CompilerServiceBindings,
        effectAliases: legacyEffectAliases,
    });
    selections.set(linearTypes, selected);
    return selected;
}

/** Whether a fixture refers to one of the removed names as a bare call, or a short effect. */
export function needsLegacyBindings(source: string): boolean {
    const defined = new Set(
        [...source.matchAll(/\bfn\s+([a-zA-Z_][a-zA-Z0-9_]*)/g)].map((match) => match[1]!),
    );
    const names = [
        'getInput',
        'print',
        'write',
        'heapsize',
        'spawn',
        'sleep',
        'chanNew',
        'chanSend',
        'chanRecv',
    ];
    if (
        names.some(
            (name) =>
                !defined.has(name) &&
                new RegExp(`(?<![A-Za-z0-9_.])${name}(?![A-Za-z0-9_])`).test(source),
        )
    )
        return true;
    // A written effect such as `!Sleep` or `![Stdin, Stdout]` needs the test aliases.
    return /[![\],]\s*(?:Stdout|Stdin|Heap|Spawn|Sleep|Channel|Network)\b/.test(source);
}

/** The former bare task names, for tests that select the scheduler services themselves. */
export function needsLegacyTaskBindings(source: string): boolean {
    return /(?<![A-Za-z0-9_.])(?:spawn|sleep|chanNew|chanSend|chanRecv)\b/.test(source);
}

/** A compatibility-shaped selection name kept for existing test imports. */
export const legacyTaskSelection = legacySelection;
