import { expect, it } from 'bun:test';
import {
    builtinMemberBindings,
    builtinSourceInventory,
    validateBuiltinSourceInventory,
    type BuiltinSourceEntry,
} from '../src/frontend/builtin-modules.ts';
import { builtinTypes } from '../src/frontend/builtins.ts';
import { pureMode, dualMode } from '../src/frontend/mode.ts';
import {
    checkConventions,
    checkReads,
    requireImport,
    runtimeImports,
} from '../src/runtime-imports.ts';

it('classifies every native exactly once and fixes the agreed member API', () => {
    validateBuiltinSourceInventory();
    expect(
        Object.fromEntries(
            builtinSourceInventory.flatMap((entry) =>
                entry.visibility === 'member'
                    ? [[`${entry.owner}.${entry.member}`, entry.native]]
                    : [],
            ),
        ),
    ).toEqual({
        'Vector.array': 'array',
        'Vector.size': 'size',
        'Vector.swapElements': 'swapElements',
        'Vector.slice': 'slice',
        'String.charList': 'charList',
        'Char.code': 'charCode',
        'Char.fromCode': 'charFromCode',
        'Float.fromInt': 'toFloat',
        'Float.round': 'round',
        'Float.floor': 'floor',
        'Float.ceil': 'ceil',
        'Float.trunc': 'trunc',
        'Int.fromInteger': 'toInt',
        'U8.fromInteger': 'toU8',
        'U32.fromInteger': 'toU32',
        'U64.fromInteger': 'toU64',
        'Bool.not': 'not',
    });
});

it('requires a visibility decision when a native is added', () => {
    const future = { ...runtimeImports[0], name: 'futureNative' };
    expect(() =>
        validateBuiltinSourceInventory(builtinSourceInventory, [...runtimeImports, future]),
    ).toThrow('Unclassified builtin native: futureNative');
});

const member = (native: string, owner: string, name: string): BuiltinSourceEntry => ({
    native,
    visibility: 'member',
    owner,
    member: name,
});

for (const [name, inventory, error] of [
    [
        'missing target',
        [member('missing', 'Vector', 'size')],
        'Unknown builtin native target: missing',
    ],
    ['unknown owner', [member('size', 'Missing', 'size')], 'Unknown builtin member owner: Missing'],
    [
        'invalid member',
        [member('size', 'Vector', 'bad.name')],
        'Invalid builtin member name: Vector.bad.name',
    ],
    [
        'duplicate member',
        [member('size', 'Vector', 'size'), member('array', 'Vector', 'size')],
        'Duplicate builtin member: Vector.size',
    ],
    [
        'duplicate classification',
        [member('size', 'Vector', 'size'), { native: 'size', visibility: 'global' }],
        'Duplicate builtin native classification: size',
    ],
] satisfies [string, BuiltinSourceEntry[], string][]) {
    it(`rejects ${name} in the builtin inventory`, () => {
        expect(() => validateBuiltinSourceInventory(inventory)).toThrow(error);
    });
}

for (const policy of [pureMode, dualMode]) {
    it(`${policy.mode}: member contracts and native IDs match the legacy environment`, () => {
        const legacy = builtinTypes(policy.linearTypes);
        const bindings = builtinMemberBindings(policy.linearTypes);
        for (const entry of builtinSourceInventory) {
            if (entry.visibility !== 'member') continue;
            const binding = bindings.get(`${entry.owner}.${entry.member}`)!;
            expect(binding.scheme).toEqual(legacy.get(entry.native)!);
            expect(binding.definition).toBe(`native/${entry.native}`);
            // The alias selects an existing contract; no new backend/capability claims exist.
            const contract = runtimeImports.find(
                (native) => binding.definition === `native/${native.name}`,
            )!;
            expect(contract).toBeDefined();
            for (const backend of contract.backends)
                expect(requireImport(binding.definition, backend)).toBe(contract);
            checkConventions(contract, binding.scheme.body);
            checkReads(contract, binding.scheme.body);
        }
        expect(bindings.get('Vector.array')!.scheme.bounds).toContainEqual({
            predicate: 'Copyable',
            parameter: 0,
        });
        for (const owner of ['Int', 'U8', 'U32', 'U64'])
            expect(bindings.get(`${owner}.fromInteger`)!.scheme.bounds).toEqual([
                { predicate: 'Integer', parameter: 0 },
            ]);
        // Phase 1 supplies metadata only. Existing source environments are unchanged.
        expect(legacy.has('size')).toBe(true);
        expect(legacy.has('Vector.size')).toBe(false);
        expect(legacy.get('assertEqual')!.bounds).toEqual([
            { predicate: 'Comparable', parameter: 0 },
            ...(policy.linearTypes ? [{ predicate: 'Copyable' as const, parameter: 0 }] : []),
        ]);
    });
}
