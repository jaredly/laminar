import { expect, it } from 'bun:test';
import { constantKeys } from '../src/constant-keys.ts';
import { defaultConstantSteps, defaultConstantValues } from '../src/constants.ts';
import { programSource } from '../src/frontend.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';
import { lowerCheckedUnits } from '../src/module-check.ts';
import type { IRUnit, TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { analyzeProgram } from './backend/checked-source.ts';

function lower(text: string) {
    const session = sessionOf(new ItemCache());
    const options = { mode: 'dual' as const, session };
    const program = lowerCheckedUnits(analyzeProgram(programSource(text, options), options));
    return { program, memo: session.lowering.constants! };
}

const named = (program: TypedProgram, name: string) =>
    program.units.find((u) => u.definition?.endsWith('%40source%40' + name))!;

it('tracks a recursive function passed as a value through another constant', () => {
    const source = `fn apply(f, x) { f(x) }
fn sum(xs) {
    match xs {
        [] -> 0
        [head, ...tail] -> head + sum(tail)
    }
}
const table = apply(sum, [1, 2])
const total = table + 1
const sibling = 7`;
    const { program, memo } = lower(source);
    const keys = constantKeys(program, memo);
    expect(keys.size).toBe(3);
    const edited = (text: string) => {
        const { program, memo } = lower(text);
        return constantKeys(program, memo);
    };
    expect(edited('fn unused() { 99 }\n' + source)).toEqual(keys);
    const changed = edited(source.replace('[] -> 0', '[] -> 1'));
    expect(changed.size).toBe(3);
    const sum = named(program, 'sum');
    const missing = constantKeys(program, {
        contentKey: (u) => (u === sum ? undefined : memo.contentKey(u)),
    });
    expect(
        constantKeys({ ...program, units: program.units.filter((u) => u !== sum) }, memo),
    ).toEqual(missing);
    for (const name of ['table', 'total']) {
        const id = named(program, name).definition!;
        expect(changed.get(id)).not.toBe(keys.get(id));
        expect(missing.has(id)).toBe(false);
    }
    const sibling = named(program, 'sibling').definition!;
    expect(changed.get(sibling)).toBe(keys.get(sibling));
    expect(missing.get(sibling)).toBe(keys.get(sibling));
});

it('uses effective budgets, integer mode and native schemes', () => {
    const { program, memo } = lower('const total = 1 + 2');
    const keys = constantKeys(program, memo);
    expect(keys.size).toBe(1);
    expect(
        constantKeys({ ...program, ints: 'default' }, memo, {
            maxSteps: defaultConstantSteps,
            maxValues: defaultConstantValues,
        }),
    ).toEqual(keys);
    expect(constantKeys({ ...program, ints: 'exact' }, memo)).not.toEqual(keys);
    expect(constantKeys(program, memo, { maxSteps: 1 })).not.toEqual(keys);
    expect(constantKeys(program, memo, { maxValues: 1 })).not.toEqual(keys);
    const imports = structuredClone(program.imports);
    imports.find((i) => i.definition === 'native/+')!.quantified.push('extra');
    expect(constantKeys({ ...program, imports }, memo)).not.toEqual(keys);
    expect(constantKeys({ ...program, imports: [] }, memo).size).toBe(0);
});

it('includes reachable result schemes, nested nominal flags and imported payloads', () => {
    const { program } = lower(`type Point := {x: Int}
type Shape := [Dot(Point), Empty]
const shape = [Shape.Empty]
const outer = (shape, 1)
const sibling = 2`);
    // Hold unit content fixed to isolate the information used by encodeEntry.
    const memo = { contentKey: (u: IRUnit) => u.definition };
    const keys = constantKeys(program, memo);
    expect(keys.size).toBe(3);
    const check = (edit: (p: TypedProgram) => void) => {
        const copy = structuredClone(program);
        edit(copy);
        const changed = constantKeys(copy, memo);
        expect(changed.size).toBe(3);
        for (const name of ['shape', 'outer']) {
            const id = named(program, name).definition!;
            expect(changed.get(id)).not.toBe(keys.get(id));
        }
        const sibling = named(program, 'sibling').definition!;
        expect(changed.get(sibling)).toBe(keys.get(sibling));
    };
    check((p) => named(p, 'shape').signature.quantified.push('extra'));
    check((p) => (named(p, 'shape').signature.bounds = [{ predicate: 'Copyable', parameter: 0 }]));
    check((p) => (named(p, 'shape').signature.type = { tag: 'tuple', items: [] }));
    check((p) => (p.nominalTypes!.find((t) => t.name.endsWith('Point'))!.resource = true));
    check((p) => (p.nominalTypes!.find((t) => t.name.endsWith('Point'))!.linear = true));
    check((p) => {
        delete p.nominalTypes;
        p.imports.find(
            (i) => i.definition.startsWith('constructor/') && i.definition.endsWith('Point'),
        )!.type = { tag: 'tuple', items: [] };
    });
});
