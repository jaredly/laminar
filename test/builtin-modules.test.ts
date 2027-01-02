import { expect, it } from 'bun:test';
import {
    builtinMemberBindings,
    builtinSourceBindings,
    builtinSourceInventory,
    libraryBindings,
    validateBuiltinSourceInventory,
    type BuiltinSourceEntry,
} from '../src/frontend/builtin-modules.ts';
import { builtinTypes } from '../src/frontend/builtins.ts';
import { unitIdentity } from '../src/frontend/identity.ts';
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
        'Map.empty': 'mapNew',
        'Map.size': 'mapSize',
        'Map.contains': 'mapContains',
        'Map.get': 'mapGet',
        'Map.insert': 'mapInsert',
        'Map.remove': 'mapRemove',
        'Map.clear': 'mapClear',
        'Map.keys': 'mapKeys',
        'Map.values': 'mapValues',
        'Map.entries': 'mapEntries',
        'Set.empty': 'setNew',
        'Set.size': 'setSize',
        'Set.contains': 'setContains',
        'Set.insert': 'setInsert',
        'Set.remove': 'setRemove',
        'Set.clear': 'setClear',
        'Set.toList': 'setToList',
        'Vector.array': 'array',
        'Vector.size': 'size',
        'Vector.swapElements': 'swapElements',
        'Vector.slice': 'slice',
        'Vector.push': 'vectorPush',
        'String.charList': 'charList',
        'String.charCount': 'stringCharCount',
        'String.byteCount': 'stringByteCount',
        'String.split': 'stringSplit',
        'String.join': 'stringJoin',
        'String.stripPrefix': 'stringStripPrefix',
        'String.toUtf8': 'stringToUtf8',
        'String.fromUtf8': 'stringFromUtf8',
        'StringBuilder.empty': 'stringBuilderNew',
        'StringBuilder.append': 'stringBuilderAppend',
        'StringBuilder.take': 'stringBuilderTake',
        'StringBuilder.byteCount': 'stringBuilderByteCount',
        'Char.code': 'charCode',
        'Char.fromCode': 'charFromCode',
        'Float.fromInt': 'toFloat',
        'Float.round': 'round',
        'Float.floor': 'floor',
        'Float.ceil': 'ceil',
        'Float.trunc': 'trunc',
        'Float.toBits': 'floatToBits',
        'Float.fromBits': 'floatFromBits',
        'U64.mulHigh': 'u64MulHigh',
        'Float.sqrt': 'sqrt',
        'Float.sin': 'sin',
        'Float.cos': 'cos',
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

it('keeps the growable vector helpers for the bundled vector library', () => {
    const library = libraryBindings(unitIdentity('laminar:vector'));
    expect(library.has('vectorMove')).toBe(true);
    expect(library.has('vectorTakeLast')).toBe(true);
    expect(library.has('vectorPush')).toBe(false);
    const source = builtinSourceBindings();
    expect(source.has('vectorMove')).toBe(false);
    expect(source.has('vectorTakeLast')).toBe(false);
    expect(source.get('Vector.push')?.definition).toBe('native/vectorPush');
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

it('member contracts and native IDs match the legacy environment', () => {
    const legacy = builtinTypes();
    const bindings = builtinMemberBindings();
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
        { predicate: 'Copyable', parameter: 0 },
    ]);
});
