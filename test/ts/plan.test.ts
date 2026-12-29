/** `planFunction` on its own: what is decided about a function before any of it is printed. */
import { expect, test } from 'bun:test';
import { checkSource } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { lowerDefinitions } from '@/src/backends/ts/lower/assemble.ts';
import { prepareModule, walk, type TsOptions } from '@/src/backends/ts/lower/module.ts';
import { planFunction } from '@/src/backends/ts/lower/plan.ts';
import { vectorReadSources } from './vector-read-bench.ts';

/** Plans the function `name` of a program. */
function planned(source: string, name: string, options: TsOptions = {}) {
    const m = prepareModule(prepareProgram(checkSource(checkedEntry(source))), options);
    const unit = [...m.units.values()].find((u) => u.definition!.endsWith(`%40source%40${name}`))!;
    const closure = unit.entry.instructions.find((i) => i.op === 'closure');
    const fn = unit.functions.find((f) => closure?.op === 'closure' && f.id === closure.function)!;
    const plan = () => planFunction(m, unit, fn, unit.definition);
    /** The source names of places, in order. */
    const names = (places: Iterable<string>) =>
        [...places].flatMap((p) => unit.bindings.find((b) => b.place === p)?.name ?? []).sort();
    return { m, fn, plan, names };
}

const loop = `fn loop(mut n, mut ~x) {if dup(~n) == 0 { dup(~x) } else { loop(n - 1, ~x) }}
{let mut x = 7
(loop(3, ~x), x)}`;

test('a self tail call with a borrowed argument is a loop that rebinds its parameters', () => {
    const { plan, names } = planned(loop, 'loop');
    const p = plan();
    expect(p).toMatchObject({ tail: true, pending: false, context: false, owned: false });
    // Finishing the borrowed argument does nothing, so no work waits for the result.
    expect(p.continuations.size).toBe(0);
    // Each pass assigns the parameters again, so none of them stands for its place.
    expect(p.directParameters.size + p.directLensParameters.size).toBe(0);
    expect(names(p.cells)).toEqual(['n', 'x']);
    expect(names(p.lensPlaces)).toEqual(['x']);
    // Only a function that is not a loop has cells of one type, or moves that leave them full.
    expect(p.typedPlaces.size + p.terminalMoves.size).toBe(0);
    // The call names the definition itself, so the global is never a value.
    const [callee] = p.directGlobals.keys();
    expect(p.usedValues.has(callee!)).toBe(true);
    expect(p.firstClass.has(callee!)).toBe(false);
});

test('debug leaves the borrowed argument of a self tail call for after the result', () => {
    const { plan, fn, names } = planned(loop, 'loop', { debug: true });
    const p = plan();
    expect(p).toMatchObject({ tail: true, pending: true, context: false, owned: false });
    const calls = walk(fn.body).flatMap((i) => (i.op === 'call' ? [i.out.id] : []));
    expect([...p.continuations]).toEqual(calls);
    expect(names(p.cells)).toEqual(['n', 'x']);
});

const owned = `fn cell(n) ~{
    lens held <- n + 0
    let _ = held
    ()
}
fn set(mut ~x) { x := 9 }
fn take(own ~x) { x := 9 }
{set(~cell(1))
take(~cell(2))}`;

test('an owned lens is held, so its parameter is not used directly', () => {
    for (const debug of [false, true]) {
        const { plan, names } = planned(owned, 'take', { debug });
        const p = plan();
        expect(p).toMatchObject({ owned: true, tail: false, pending: false });
        expect(names(p.lensPlaces)).toEqual(['x']);
        expect(p.directLensParameters.size).toBe(0);
        expect(p.typedPlaces.size + p.terminalMoves.size).toBe(0);
    }
    const { plan, names } = planned(owned, 'set');
    expect(plan().owned).toBe(false);
    expect(names(plan().directLensParameters)).toEqual(['x']);
});

test('a write to a local place needs no lens, except in debug', () => {
    const source = `fn count(n) {let mut total = n + 0
total = 9
total}
count(1)`;
    const { plan, names } = planned(source, 'count');
    expect(names([...plan().directSwaps.values()].map((s) => s.place))).toEqual(['total']);
    expect(planned(source, 'count', { debug: true }).plan().directSwaps.size).toBe(0);
});

test('a place moved out of once needs no cell, except in debug', () => {
    // A list: a number would only be copied out, which is no move.
    const source = `fn next(mut n) {(n, 1)}
next([1])`;
    const { plan, names } = planned(source, 'next');
    const p = plan();
    expect(p.terminalMoves.size).toBe(1);
    expect(p.cells.size).toBe(0);
    expect(names(p.directParameters)).toEqual(['n']);
    const debug = planned(source, 'next', { debug: true });
    expect(debug.plan().terminalMoves.size).toBe(0);
    expect(debug.names(debug.plan().cells)).toEqual(['n']);
    expect(debug.plan().directParameters.size).toBe(0);
});

test('a proven reader is one checked read of its parameters', () => {
    const { plan, names } = planned(vectorReadSources.avlReaders, 'height');
    const p = plan();
    expect(p.fastReader).toMatchObject({
        kind: 'vector-field',
        lens: 1,
        index: 0,
        guarded: true,
        field: 3,
    });
    // The read replaces the body, so it uses the parameters as they arrive.
    expect(names(p.directParameters)).toEqual(['i']);
    expect(names(p.directLensParameters)).toEqual(['nodes']);

    const pair = planned(vectorReadSources.pairKey, 'key').plan();
    expect(pair.fastReader).toMatchObject({ kind: 'tuple-field', lens: 0, field: 0 });
});

test('debug keeps the whole body of a reader', () => {
    const { plan, names } = planned(vectorReadSources.avlReaders, 'height', { debug: true });
    const p = plan();
    expect(p.fastReader).toBeUndefined();
    expect(p.directParameters.size + p.directLensParameters.size).toBe(0);
    expect(names(p.cells)).toContain('i');
});

test('planning prints nothing, and does not depend on what was printed', () => {
    for (const source of [loop, owned, ...Object.values(vectorReadSources)])
        for (const debug of [false, true]) {
            const m = prepareModule(prepareProgram(checkSource(checkedEntry(source))), { debug });
            const plans = () =>
                [...m.units.values()].flatMap((u) =>
                    u.functions.map((f) => planFunction(m, u, f, u.definition)),
                );
            const names = new Map(m.moduleNames.names);
            const before = plans();
            expect(m.casts.count).toBe(0);
            expect(m.moduleNames.names).toEqual(names);
            lowerDefinitions(m);
            expect(plans()).toEqual(before);
        }
});
