import { expect, it } from 'bun:test';
import { natives, resolveNative, resolveRawNative } from '@/src/backends/wasm/lower/natives.ts';
import { checkOptions, startModule } from '@/src/backends/wasm/lower/module.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { nativeSemantics } from '@/src/native-semantics.ts';
import { runtimeImports } from '@/src/runtime-imports.ts';
import type { ValueType } from '@/src/backends/wasm/syntax.ts';
import { typedProgram } from '../backend/typed-program.ts';

// The native table is keyed by runtime import name. These are the known differences, and each one
// is kept on purpose. Changing the table or the imports means changing this list too.
const tableOnly = ['random'];
const importOnly: string[] = [];

it('the Wasm native table has the Wasm runtime imports, except the known differences', () => {
    const imports = runtimeImports.filter((i) => i.backends.includes('wasm')).map((i) => i.name);
    const names = [...natives.keys()];
    expect(names.filter((n) => !imports.includes(n))).toEqual(tableOnly);
    expect(imports.filter((n) => !names.includes(n))).toEqual(importOnly);
});

it('every native row has a boxed or raw implementation, and raw rows use owned scalar modes', () => {
    const imports = new Map(runtimeImports.map((i) => [i.name, i]));
    for (const [name, entry] of natives) {
        expect(entry.boxed !== undefined || entry.raw !== undefined).toBe(true);
        if (!entry.raw) continue;
        const runtime = imports.get(name);
        expect(runtime).toBeDefined();
        expect(runtime!.arguments.every((mode) => mode === 'owned')).toBe(true);
        expect(runtime!.result).toBe('owned');
    }
});

it('resolves canonical identities, concrete layouts and argument modes through the table', () => {
    const typed = typedProgram('(1, true, "x", 1.5)');
    const program = compileConcreteProgram(typed, wasmTarget(), [
        { unit: typed.units.at(-1)!.id, arguments: [] },
    ]);
    const low = startModule(program, {}, checkOptions(program, {}));
    const layoutOf = (kind: string): string => {
        const found = program.layouts.find((candidate) => candidate.kind === kind);
        if (!found) throw Error(`Missing ${kind} layout`);
        return found.id;
    };
    const int = layoutOf('i64'),
        bool = layoutOf('bool'),
        f64 = layoutOf('f64'),
        string = layoutOf('string'),
        unit = layoutOf('unit');

    const resolved = resolveNative(low, 'native/+');
    expect(resolved.canonical).toBe('native/+');
    expect(resolved.name).toBe('+');
    expect(resolved.entry.raw).toBeDefined();

    const raw = resolveRawNative(low, 'native/+', [int, int], int);
    expect(raw?.native.name).toBe('+');
    expect(raw?.kinds).toEqual(['i64', 'i64']);
    expect(raw?.types).toEqual(['i64', 'i64']);
    expect(raw?.resultKind).toBe('i64');
    expect(raw?.resultType).toBe('i64');
    expect(resolveRawNative(low, 'native/+', [int, bool], int)).toBeUndefined();
    expect(resolveRawNative(low, 'native/+', [f64, f64], f64)?.resultType).toBe('f64');
    expect(resolveRawNative(low, 'native/==', [string, string], bool)).toBeUndefined();
    expect(resolveRawNative(low, 'native/print', [string], unit)).toBeUndefined();
    expect(() => resolveNative(low, 'native/not-a-native')).toThrow(/No runtime import/);
});

it('resolves raw rounding, conversion and checked scalar rows by canonical identity and layout', () => {
    const typed = typedProgram(
        `(1, true, "x", 1.5, U8.fromInteger(1), U32.fromInteger(1), U64.fromInteger(1), 'A')`,
    );
    const program = compileConcreteProgram(typed, wasmTarget(), [
        { unit: typed.units.at(-1)!.id, arguments: [] },
    ]);
    const low = startModule(program, {}, checkOptions(program, {}));
    const layoutOf = (kind: string): string => {
        const found = program.layouts.find((candidate) => candidate.kind === kind);
        if (!found) throw Error(`Missing ${kind} layout`);
        return found.id;
    };
    const i64 = layoutOf('i64'),
        u8 = layoutOf('u8'),
        u32 = layoutOf('u32'),
        u64 = layoutOf('u64'),
        f64 = layoutOf('f64'),
        char = layoutOf('char');

    const cases: {
        readonly name: string;
        readonly args: readonly string[];
        readonly result: string;
        readonly kinds: readonly string[];
        readonly types: readonly ValueType[];
        readonly resultKind: string;
        readonly resultType: ValueType;
    }[] = [
        {
            name: 'floor',
            args: [f64],
            result: i64,
            kinds: ['f64'],
            types: ['f64'],
            resultKind: 'i64',
            resultType: 'i64',
        },
        {
            name: 'ceil',
            args: [f64],
            result: i64,
            kinds: ['f64'],
            types: ['f64'],
            resultKind: 'i64',
            resultType: 'i64',
        },
        {
            name: 'trunc',
            args: [f64],
            result: i64,
            kinds: ['f64'],
            types: ['f64'],
            resultKind: 'i64',
            resultType: 'i64',
        },
        {
            name: 'round',
            args: [f64],
            result: i64,
            kinds: ['f64'],
            types: ['f64'],
            resultKind: 'i64',
            resultType: 'i64',
        },
        {
            name: 'toFloat',
            args: [i64],
            result: f64,
            kinds: ['i64'],
            types: ['i64'],
            resultKind: 'f64',
            resultType: 'f64',
        },
        {
            name: 'toInt',
            args: [u8],
            result: i64,
            kinds: ['u8'],
            types: ['i32'],
            resultKind: 'i64',
            resultType: 'i64',
        },
        {
            name: 'toInt',
            args: [u32],
            result: i64,
            kinds: ['u32'],
            types: ['i32'],
            resultKind: 'i64',
            resultType: 'i64',
        },
        {
            name: 'toInt',
            args: [u64],
            result: i64,
            kinds: ['u64'],
            types: ['i64'],
            resultKind: 'i64',
            resultType: 'i64',
        },
        {
            name: 'toU8',
            args: [i64],
            result: u8,
            kinds: ['i64'],
            types: ['i64'],
            resultKind: 'u8',
            resultType: 'i32',
        },
        {
            name: 'toU32',
            args: [i64],
            result: u32,
            kinds: ['i64'],
            types: ['i64'],
            resultKind: 'u32',
            resultType: 'i32',
        },
        {
            name: 'toU64',
            args: [i64],
            result: u64,
            kinds: ['i64'],
            types: ['i64'],
            resultKind: 'u64',
            resultType: 'i64',
        },
        {
            name: 'charCode',
            args: [char],
            result: i64,
            kinds: ['char'],
            types: ['i32'],
            resultKind: 'i64',
            resultType: 'i64',
        },
        {
            name: 'charFromCode',
            args: [i64],
            result: char,
            kinds: ['i64'],
            types: ['i64'],
            resultKind: 'char',
            resultType: 'i32',
        },
        {
            name: 'bitAnd',
            args: [u32, u32],
            result: u32,
            kinds: ['u32', 'u32'],
            types: ['i32', 'i32'],
            resultKind: 'u32',
            resultType: 'i32',
        },
        {
            name: 'bitShiftLeft',
            args: [u64, i64],
            result: u64,
            kinds: ['u64', 'i64'],
            types: ['i64', 'i64'],
            resultKind: 'u64',
            resultType: 'i64',
        },
        {
            name: 'sqrt',
            args: [f64],
            result: f64,
            kinds: ['f64'],
            types: ['f64'],
            resultKind: 'f64',
            resultType: 'f64',
        },
    ];
    for (const one of cases) {
        const raw = resolveRawNative(low, `native/${one.name}`, one.args, one.result);
        expect(raw).toBeDefined();
        expect(raw!.native.canonical).toBe(`native/${one.name}`);
        expect(raw!.kinds).toEqual(one.kinds);
        expect(raw!.types).toEqual(one.types);
        expect(raw!.resultKind).toBe(one.resultKind);
        expect(raw!.resultType).toBe(one.resultType);
        expect(nativeSemantics(raw!.native.canonical)?.directCall).toBe(true);
    }

    expect(resolveRawNative(low, 'native/floor', [i64], i64)).toBeUndefined();
    expect(resolveRawNative(low, 'native/floor', [f64], f64)).toBeUndefined();
    expect(resolveRawNative(low, 'native/toFloat', [f64], f64)).toBeUndefined();
    expect(resolveRawNative(low, 'native/toInt', [f64], i64)).toBeUndefined();
    expect(resolveRawNative(low, 'native/bitAnd', [u8, u32], u8)).toBeUndefined();
    expect(resolveRawNative(low, 'native/bitShiftLeft', [u64, u32], u64)).toBeUndefined();
    expect(resolveRawNative(low, 'native/charFromCode', [i64], i64)).toBeUndefined();
});

it('marks every raw scalar native row direct-callable in the shared native semantics', () => {
    for (const [name, entry] of natives) {
        if (!entry.raw) continue;
        expect(nativeSemantics(`native/${name}`)?.directCall).toBe(true);
    }
});
