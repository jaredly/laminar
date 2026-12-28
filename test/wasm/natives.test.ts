import { expect, it } from 'bun:test';
import { natives, resolveNative, resolveRawNative } from '@/src/backends/wasm/lower/natives.ts';
import { checkOptions, startModule } from '@/src/backends/wasm/lower/module.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { runtimeImports } from '@/src/runtime-imports.ts';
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
