import { expect, test } from 'bun:test';
import * as effects from '../../src/effects.ts';
import * as runtimeImportsModule from '../../src/runtime-imports.ts';
import * as boundaryTypes from '../../src/boundary/types.ts';
import { builtinTypes } from '../../src/frontend/builtins.ts';
import { runtimeImports } from '../../src/runtime-imports.ts';
import { hostServiceEffectSlots, isHostService } from '../../src/host-services.ts';
import {
    serviceScheme,
    serviceForSlot,
    taskServiceSlots,
    type TaskServiceSlot,
} from '../../src/runtime-services.ts';
import {
    bundledPlatformSelection,
    compatibilityOperationEffects,
    compatibilityEffectAliases,
} from '../../src/compatibility-platform.ts';
import {
    builtinSourceInventory,
    builtinSourceBindings,
} from '../../src/frontend/builtin-modules.ts';
import { checkSource } from '../../src/frontend.ts';
import { importScheme } from '../../src/typed-ir/lower-typed.ts';
import { verifyTypedProgram } from '../../src/typed-ir/verify-ir.ts';

test('no fixed global effect-name authority or builtin effect table remains', () => {
    expect('effectNames' in effects).toBe(false);
    expect('isEffectName' in effects).toBe(false);
    expect('builtinEffects' in runtimeImportsModule).toBe(false);
    expect('DEFAULT_SUSPENDING_EFFECTS' in boundaryTypes).toBe(false);
});

test('every retained and ambient native signature introduces zero effects', () => {
    for (const dual of [false, true])
        for (const [name, scheme] of builtinTypes(dual)) {
            const own = (scheme.effects ?? []).flatMap((entry) => entry.names);
            expect([name, own]).toEqual([name, []]);
        }
});

test('service descriptors, bundled declarations and runtime imports agree exactly', () => {
    const names = new Set(runtimeImports.map((entry) => entry.name));
    // The bundled platform owns a subset of the descriptors: the surviving display and heap
    // operations. The task/channel descriptors remain compiler runtime-service templates for
    // explicit platforms, with no bundled declaration.
    expect(Object.keys(compatibilityOperationEffects).sort()).toEqual([
        'heapsize',
        'print',
        'write',
    ]);
    for (const [name, slots] of Object.entries(hostServiceEffectSlots)) {
        expect(names.has(name)).toBe(true);
        if (compatibilityOperationEffects[name])
            expect(compatibilityOperationEffects[name]).toHaveLength(slots);
    }
    // Source globals never include an effectful operation as an ambient native.
    for (const dual of [false, true]) {
        for (const entry of builtinSourceInventory)
            if (isHostService(entry.native))
                // `internal` is display-only plumbing and `service` is a compiler runtime
                // template; neither is a default source binding.
                expect(['global', 'internal', 'service']).toContain(entry.visibility);
        for (const [name, binding] of builtinSourceBindings(dual, false))
            expect([name, isHostService(binding.definition.replace(/^native\//, ''))]).toEqual([
                name,
                false,
            ]);
    }
});

test('service templates take their effects only from the declared slots', () => {
    for (const [name, slots] of Object.entries(hostServiceEffectSlots)) {
        const ids = Array.from({ length: slots }, (_, i) => `declared-${name}-${i}`);
        const service = taskServiceSlots.includes(name as TaskServiceSlot)
            ? serviceForSlot(name as TaskServiceSlot)
            : `runtime.${name}`;
        const scheme = serviceScheme(service, ids);
        expect((scheme.effects ?? []).flatMap((entry) => entry.names)).toEqual(ids);
        expect(() => serviceScheme(service, [])).toThrow('declared effect slots');
        expect(() => serviceScheme(service, [ids[0]!, ids[0]!])).toThrow('declared effect slots');
    }
});

test('IR verification rejects forged native imports of every effectful service', () => {
    const program = checkSource('42', { platformSelection: bundledPlatformSelection() });
    expect(() => verifyTypedProgram(program)).not.toThrow();
    for (const name of Object.keys(hostServiceEffectSlots)) {
        const forged = structuredClone(program);
        forged.imports.push(importScheme(`native/${name}`, builtinTypes().get(name)!));
        expect(() => verifyTypedProgram(forged)).toThrow();
    }
});

test('the retained legacy effect spellings are exactly the removed operations', () => {
    const used = new Set(Object.values(compatibilityOperationEffects).flat());
    for (const effect of used) expect(compatibilityEffectAliases.has(effect)).toBe(true);
    expect(
        [...compatibilityEffectAliases.keys()]
            .filter((effect) => !used.has(effect as never))
            .sort(),
    ).toEqual(['Channel', 'Network', 'Sleep', 'Spawn']);
});
