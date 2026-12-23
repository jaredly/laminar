import { expect, test } from 'bun:test';
import { checkSource } from '../backend/checked-source.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { focusShape, joinViews, type ViewOwnership } from '@/src/optimized-ir/focus.ts';
import { verifyOptimizedProgram } from '@/src/optimized-ir/verify.ts';
import { focusPatternView, type IRPattern } from '@/src/typed-ir/typed-ir.ts';
import { borrowedNominalSamples } from '../backend/nominal-pattern-samples.ts';
import { differential } from './observations.ts';
import { exampleSource } from './aggregate-fixtures.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';

const int: SemanticType = { tag: 'con', name: 'Int', args: [] };
const bool: SemanticType = { tag: 'con', name: 'Bool', args: [] };
const drop = (type: SemanticType): IRPattern => ({ kind: 'drop', type });
const variant = (name: string, items: IRPattern[]): IRPattern => ({
    kind: 'variant',
    name,
    items,
    type: {
        tag: 'union',
        row: {
            tag: 'record',
            fields: [{ name, type: { tag: 'tuple', items: items.map((p) => p.type) } }],
        },
    },
});
const prepared = (source: string) => prepareProgram(checkSource(source));

test('semantic mapping keeps nested tags, named fields, literal units and unwrapped views', () => {
    const record: IRPattern = {
        kind: 'record',
        fields: [
            { name: 'head', pattern: variant('Box', [drop(int)]) },
            { name: 'tested', pattern: { kind: 'literal', type: bool, value: true } },
        ],
        type: {
            tag: 'record',
            fields: [
                { name: 'head', type: int },
                { name: 'tested', type: bool },
            ],
        },
    };
    const pattern = variant('Outer', [record]);
    const mapped = focusPatternView(pattern);
    expect(mapped.complete).toBe(true);
    expect(mapped.fields).toEqual([
        {
            source: [{ constructor: 'Outer', field: 0 }, 'head', { constructor: 'Box', field: 0 }],
            view: [0],
            type: int,
        },
    ]);
    expect(mapped.preserved.map((p) => p.kind)).toEqual(['tag', 'tag', 'literal']);
    expect(mapped.type).toEqual({ tag: 'tuple', items: [int, { tag: 'tuple', items: [] }] });
    expect(focusShape({ pattern, written: pattern }).identityShaped).toBe(true);
    const changed = structuredClone(pattern);
    if (changed.kind !== 'variant') throw Error('Expected variant');
    changed.name = 'Different';
    expect(focusShape({ pattern, written: changed }).identityShaped).toBe(false);
    const sameTypeDifferentField = structuredClone(record);
    if (sameTypeDifferentField.kind !== 'record') throw Error('Expected record');
    sameTypeDifferentField.fields[0]!.pattern = drop(bool);
    expect(focusShape({ pattern: record, written: sameTypeDifferentField }).identityShaped).toBe(
        false,
    );
    const changedLiteral = structuredClone(record);
    if (changedLiteral.kind !== 'record') throw Error('Expected record');
    changedLiteral.fields[1]!.pattern = { kind: 'literal', type: bool, value: false };
    expect(focusShape({ pattern: record, written: changedLiteral }).identityShaped).toBe(false);

    const partial = structuredClone(record);
    if (partial.kind !== 'record') throw Error('Expected record');
    partial.fields.pop();
    const partialShape = focusShape({ pattern: partial, written: partial });
    expect(partialShape.identityShaped).toBe(false);
    expect(partialShape.read.preserved.some((p) => p.kind === 'omitted')).toBe(true);
    expect(focusShape({ pattern: drop(int), written: drop(bool) }).identityShaped).toBe(false);
});

for (const name of ['bump', 'deep-update', 'errors'])
    test(`${name}: verified focus facts distinguish reconstruction from user restoration`, () => {
        const original = checkSource(exampleSource(name));
        const before = structuredClone(original);
        for (const optimize of [false, true]) {
            const p = prepareProgram(original, { optimize });
            const arms = p.facts.instructions.flatMap((f) => f.focus ?? []);
            if (name !== 'errors') expect(arms.length).toBeGreaterThan(0);
            for (const f of arms) {
                expect(f.view.owner).toBe(f.arm.loan);
                expect(f.readType).toEqual(f.read.type);
                expect(f.writeType).toEqual(f.write.type);
                expect(f.exits).toEqual({
                    normal: 'release-once',
                    checkedThrow: 'unwind-once',
                    returnedLens: 'transfer-to-consumer',
                    trap: 'bypass-cleanup',
                    debug: ['fullness', 'restoration'],
                });
                expect(Array.isArray(f.view.completion) && f.view.completion[0]?.kind).toBe(
                    'reconstruct',
                );
            }
            if (name === 'errors')
                expect(
                    p.facts.instructions.some(
                        (f) =>
                            Array.isArray(f.ownership?.completion) &&
                            f.ownership.completion.some((o) => o.kind === 'user'),
                    ),
                ).toBe(true);
            verifyOptimizedProgram(p);
            expect(differential(original, () => p.body).after).toEqual(
                differential(original, () => original).before,
            );
        }
        expect(original).toEqual(before);
    });

test('local reborrows own no cleanup, retain incoming effects and map cons fields to the root', () => {
    const p = prepared(exampleSource('bump'));
    const arm = p.facts.instructions
        .flatMap((f) => f.focus ?? [])
        .find((f) => f.read.fields.length === 2)!;
    expect(arm.identityShaped).toBe(true);
    const field = p.facts.instructions.find(
        (f) => f.instruction.op === 'acquire' && f.instruction.slot.permit === arm.arm.loan,
    )!;
    expect(field.ownership?.completion).toEqual([]);
    expect(field.ownership?.owner).toBe(arm.arm.loan);
    expect(field.ownership?.root).toEqual(arm.view.root);
    expect(field.ownership?.path).toEqual([{ constructor: 'cons', field: 0 }]);
    expect(
        Array.isArray(field.ownership?.retained) &&
            field.ownership.retained.some((o) => o.kind === 'reconstruct'),
    ).toBe(true);
    expect(
        Array.isArray(field.ownership?.retained) &&
            field.ownership.retained.some((o) => o.kind === 'incoming'),
    ).toBe(true);
});

test('returned fields transfer reconstruction once and keep incoming completion unknown', () => {
    const sample = borrowedNominalSamples.find(([name]) => name === 'returned borrowed match')!;
    const p = prepared(sample[1]);
    const fn = p.body.units
        .flatMap((u) => u.functions)
        .find((f) => f.parameters.some((p) => p.lensPlace))!;
    const summary = p.facts.completions.find((s) => s.root === fn.body)!;
    expect(summary.result).not.toBe('unknown');
    const result = summary.result as ViewOwnership;
    expect(result.root).toEqual({ place: fn.parameters[0]!.lensPlace!, path: [] });
    expect(result.path).toEqual([{ constructor: 'Row', field: 0 }]);
    expect(
        Array.isArray(result.completion) &&
            result.completion.filter((o) => o.kind === 'reconstruct'),
    ).toHaveLength(1);
    expect(
        Array.isArray(result.retained) && result.retained.some((o) => o.kind === 'incoming'),
    ).toBe(true);
    expect(
        Array.isArray(result.retained) && result.retained.some((o) => o.kind === 'reconstruct'),
    ).toBe(false);
});

test('ordered call edges reverse arguments while aggregate completion follows source order', () => {
    const p = prepared(
        'fn both(mut ~a,mut ~b) {(!a,!b)}\nboth(~{lens v <- 1\nv},~{lens v <- 2\nv})',
    );
    const users = p.facts.instructions
        .filter((f) => f.instruction.op === 'aslens')
        .map((f) => f.ownership!);
    const call = p.facts.instructions.find(
        (f) => Array.isArray(f.completionEdges?.normal) && f.completionEdges.normal.length === 2,
    )!;
    expect(call.completionEdges!.normal).toEqual(
        [...users].reverse().flatMap((u) => (Array.isArray(u.completion) ? u.completion : [])),
    );
    expect(call.completionEdges!.checkedThrow).toEqual(call.completionEdges!.normal);
    expect(call.completionEdges!.trap).toBe('bypass-cleanup');
    const tuple = prepared('fn both(mut ~x) {dup(~x)}\nboth(~({lens v <- 1\nv},{lens v <- 2\nv}))');
    const aggregate = tuple.facts.instructions.find((f) => f.instruction.op === 'lens-tuple')!;
    expect(aggregate.ownership!.completion).toEqual(
        tuple.facts.instructions
            .filter((f) => f.instruction.op === 'aslens')
            .flatMap((f) =>
                Array.isArray(f.ownership!.completion) ? f.ownership!.completion : [],
            ),
    );
});

test('nominal/type-changing witnesses preserve the oracle and conservative recursion terminates', () => {
    for (const [, source] of borrowedNominalSamples) {
        const original = checkSource(source);
        const p = prepareProgram(original);
        expect(differential(original, () => p.body).after).toEqual(
            differential(original, () => original).before,
        );
    }
    const p = prepared(exampleSource('deep-update'));
    expect(p.facts.completions.every((s) => s.calls === 'unknown')).toBe(true);
    const first = p.facts.instructions.find((f) => f.ownership)!.ownership!;
    expect(joinViews([first, { ...first, version: 'different' }]).version).toBe('unknown');
    expect(joinViews([first, first])).toEqual(first);
});

test('focus, owner, deferred completion and exit facts reject forgery and stale bodies', () => {
    const p = prepared(exampleSource('bump'));
    for (const mutate of [
        (p: ReturnType<typeof prepared>) => {
            (
                p.facts.instructions.find((f) => f.focus)!.focus![0] as { identityShaped: boolean }
            ).identityShaped = false;
        },
        (p: ReturnType<typeof prepared>) => {
            (p.facts.instructions.find((f) => f.ownership)!.ownership as { owner: string }).owner =
                'foreign';
        },
        (p: ReturnType<typeof prepared>) => {
            (p.facts.completions[0] as { calls: string }).calls = 'empty';
        },
        (p: ReturnType<typeof prepared>) => {
            (
                p.facts.instructions.find((f) => f.completionEdges)!.completionEdges as {
                    trap: string;
                }
            ).trap = 'cleanup';
        },
    ]) {
        const forged = structuredClone(p);
        mutate(forged);
        expect(() => verifyOptimizedProgram(forged)).toThrow(/stale|unsupported/);
    }
});
