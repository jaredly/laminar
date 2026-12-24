// Phase 5 of docs/done/performance-architecture-plan.md: stores that skip the walk for holes, focus
// payloads written in place, and element copies made field by field.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkSource } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { createRuntime, EMPTY, Vector, type Lens } from '@/src/backends/ts/runtime.ts';
import { aggregateSamples } from '../optimized-ir/aggregate-fixtures.ts';
import { lensResultSamples } from '../backend/lens-result-samples.ts';
import { capturedCleanupSamples } from '../backend/captured-cleanup-samples.ts';
import { deferredStorageSamples } from '../backend/deferred-storage-samples.ts';
import { phase3Families } from './phase3-families.ts';
import { gate, type Sample } from './phase6-gate.ts';
import { benchmarkFunctionBody, lowerBenchmark, vectorReadSources } from './vector-read-bench.ts';

setDefaultTimeout(180_000);

const lowered = (source: string, options: Parameters<typeof lowerTs>[1] = {}) =>
    lowerTs(checkSource(checkedEntry(source)), options).code;

const listField = `fn set(i, mut ~r: mut ~{items: List(Int), count: Int}) { r.count := dup(i)
 () }
{ let mut v = Vector.array(2, {items: [1, 2, 3], count: 0})
  set(5, ~v[1])
  v }`;
const listElement = `fn push(i, mut ~l: mut ~List(Int)) { l := [dup(i), ...l]
 () }
{ let mut v = Vector.array(2, [0])
  push(1, ~v[1])
  push(2, ~v[1])
  v[0] := [7, 8]
  v }`;
const genericStore = `fn put(x, i, mut ~v) { v[i] := dup(x)
 () }
{ let mut v = Vector.array(2, [0])
  put([1, 2], 1, ~v)
  let mut w = Vector.array(1, 0)
  put(3, 0, ~w)
  (v, w) }`;
const nestedVector = `{ let mut v = Vector.array(2, (Vector.array(2, [1]), 0))
  let mut saved = dup(~v)
  { let (inner, n) = ~v[1]
    inner[0] := [4, 5]
    n := 9
    () }
  (v, saved) }`;
const focus = `type Pt = [Pt(Int, List(Int), Int)]
fn touch(i, mut ~p) { match ~p { Pt(a, b, c) -> { a := dup(i)
 b := [dup(~a), ...b]
 if i == 3 { throw Stop } else { () }
 c := dup(~a) + 1
 () } } }
{ let mut p = Pt(0, [1], 0)
  let mut saved = dup(~p)
  touch(1, ~p)
  let mut middle = dup(~p)
  touch(2, ~p)
  let stopped = try { touch(3, ~p)
   false } catch { Stop -> true }
  (saved, middle, p, stopped) }`;

describe('stores say what they know', () => {
    it('marks a concrete value that has parts', () => {
        expect(lowered(listElement)).toContain(`,"complete")`);
        expect(lowered(listField)).toContain(`,"updated")`);
        expect(lowered('[:[1], [2]:]')).toMatch(/rt\.push\(\w+,\w+,true\)/);
    });

    it('keeps the walk for generic, debug, unoptimized and suspending code', () => {
        const marks = /,"complete"\)|,"updated"\)|,true\)/;
        const put = lowered(genericStore).split('function put')[1]!.split('\nfunction ')[0]!;
        expect(put).toContain('rt.swap(');
        expect(put).not.toMatch(marks);
        for (const source of [listElement, listField, '[:[1], [2]:]'])
            for (const options of [
                { debug: true },
                { optimization: { optimize: false } },
                { suspending: true },
            ]) {
                const code = lowered(source, options);
                expect(code).not.toMatch(marks);
            }
    });
});

describe('a vector remembers its holes', () => {
    const cellOf = <T>(value: T) => createRuntime().cell<T>(value);
    for (const debug of [false, true])
        it(`through lenses and copies, debug ${debug}`, () => {
            const rt = createRuntime({ debug });
            const vector = new Vector<unknown>([[1, 2], [3, 4], 5]);
            const root = rt.cell<Vector<unknown>>(vector);
            const at = (k: number) => rt.element(k, root, false);
            const field = rt.borrow<unknown, unknown>(at(0), [1]);
            rt.move(field);
            expect([vector.complete, vector.filled(0), vector.filled(1)]).toEqual([
                false,
                false,
                true,
            ]);
            // An update of another field cannot vouch for the one that is empty.
            rt.swap(rt.borrow<unknown, unknown>(at(0), [0]), 9, 'complete');
            expect(vector.filled(0)).toBe(false);
            at(0).replace([...(at(0).peek() as unknown[])], 'updated');
            expect(vector.filled(0)).toBe(false);
            // Holes move and are copied with their elements.
            expect(rt.copy(vector).filled(0)).toBe(false);
            if (!debug) {
                const slice = rt.slice(0, 2, root, false);
                expect((slice.peek() as Vector<unknown>).filled(0)).toBe(false);
                rt.swapElements(0, 2, root, false);
                expect([0, 1, 2].map((k) => vector.filled(k))).toEqual([true, true, false]);
                rt.swapElements(0, 2, root, false);
                slice.finish();
                expect(vector.filled(0)).toBe(false);
            }
            field.replace(7, 'complete');
            expect([vector.complete, vector.items[0]]).toEqual([true, [9, 7]]);
            at(2).replace(EMPTY);
            expect(vector.complete).toBe(false);
            rt.swap(at(2), 6, 'complete');
            expect(vector.complete).toBe(true);
        });

    it('through a container of the vector', () => {
        const rt = createRuntime();
        const inner = new Vector<unknown>([1, 2]);
        const outer = new Vector<unknown>([[inner, 0]]);
        const held = rt.borrow<Vector<unknown>, Vector<unknown>>(
            rt.element(0, rt.cell<Vector<unknown>>(outer), false),
            [0],
        );
        rt.move(rt.element(0, held, false));
        rt.move(rt.element(1, held, false));
        expect(outer.complete).toBe(false);
        rt.swap(rt.element(0, held, false), 5, 'complete');
        expect([inner.complete, outer.complete]).toEqual([false, false]);
        rt.swap(rt.element(1, held, false), 6, 'complete');
        expect([inner.complete, outer.complete]).toEqual([true, true]);
    });

    it('with a lens that ignores the hint', () => {
        const rt = createRuntime();
        const vector = new Vector<unknown>([[1, 2]]);
        const root = cellOf<Vector<unknown>>(vector);
        const element = rt.element(0, root, false);
        const opaque: Lens<unknown, unknown> = {
            peek: () => element.peek(),
            replace: (value) => element.replace(value),
            finish() {},
        };
        rt.swap(rt.borrow<unknown, unknown>(opaque, [0]), [3], 'complete');
        expect([vector.complete, vector.items[0]]).toEqual([true, [[3], 2]]);
    });

    it('and is never told that an incomplete value is complete', () => {
        const samples: Sample[] = [
            ...aggregateSamples,
            ...lensResultSamples,
            ...capturedCleanupSamples,
            ...deferredStorageSamples,
            ...phase3Families.borrowedPatternSamples,
            ...phase3Families.borrowedNominalSamples,
            ...phase3Families.lensStorageJoinSamples,
            ...[listField, listElement, nestedVector, focus].map((source, k) => ({
                name: `own ${k}`,
                source,
            })),
        ];
        const { put, append } = Vector.prototype;
        let told = 0;
        const check = (value: unknown, complete: boolean | undefined) => {
            if (!complete) return;
            told++;
            if (!new Vector([value]).complete) throw Error('An incomplete value was vouched for');
        };
        Vector.prototype.put = function (index, value, complete) {
            check(value, complete);
            return put.call(this, index, value, complete);
        };
        Vector.prototype.append = function (value, complete) {
            check(value, complete);
            append.call(this, value, complete);
        };
        try {
            for (const sample of samples) {
                const program = checkSource(checkedEntry(sample.source));
                compileTsJavaScript(program).program.main({
                    stdout: () => {},
                    stdin: () => '',
                    seed: 7,
                });
            }
        } finally {
            Object.assign(Vector.prototype, { put, append });
        }
        expect(told).toBeGreaterThan(5);
    });
});

describe('a focus payload', () => {
    const body = (source: string, name: string) =>
        lowered(source).split(`function ${name}`)[1]!.split('\nfunction ')[0]!;

    it('is written in place when the arm built it', () => {
        const touch = body(focus, 'touch');
        expect(touch).toMatch(/as unknown as unknown\[\]\)\[0\]=/);
        expect(touch).not.toContain('rt.setPath');
    });

    it('is rebuilt when it is part of the matched value', () => {
        const source = `type Box = [Box((Int, Int))]
fn touch(mut ~b) { match ~b { Box(pair) -> { let (x, y) = ~pair
 x := 5
 y := 6
 () } } }
{ let mut b = Box((1, 2))
  touch(~b)
  b }`;
        expect(body(source, 'touch')).not.toContain('as unknown as unknown[])[');
        gate([{ name: 'part of the matched value', source }], 'focus_part', [false, true]);
    });

    it('is rebuilt in suspending code', () => {
        expect(lowered(focus, { suspending: true })).not.toContain('as unknown as unknown[])[');
    });
});

describe('an element copy', () => {
    it('reads and copies pairs field by field in merge and copyRange', () => {
        const { code } = lowerBenchmark('mergesort');
        for (const [name, copies] of [
            ['merge', 2],
            ['copyRange', 1],
            ['recordDigest', 1],
        ] as const) {
            const fn = benchmarkFunctionBody(code, name);
            expect(fn).not.toContain('rt.copy(');
            expect(fn.split('rt.readElement').length - 1).toBe(copies);
        }
    });

    it('stays general in debug, unoptimized and suspending code, and for other elements', () => {
        const nested = vectorReadSources.pairCopy.replaceAll('(0, 0)', '(0, [1])');
        const lists = nested.replace(/, (\d)\)\n/g, ', [$1])\n');
        expect(lowered(vectorReadSources.pairCopy)).toContain('rt.readElement');
        for (const code of [
            lowered(lists),
            lowered(vectorReadSources.pairCopy, { debug: true }),
            lowered(vectorReadSources.pairCopy, { optimization: { optimize: false } }),
            lowered(vectorReadSources.pairCopy, { suspending: true }),
        ])
            expect(code).not.toContain('rt.readElement');
        gate([{ name: 'pairs with a list', source: lists }], 'copy_lists', [false]);
    });

    it('is not fooled by a type-changing write or by a first-class use', () => {
        const reader = `fn key(mut ~item) { let (k, _) = ~item
 dup(~k) }
fn row(mut ~v) { dup(~v[0]) }`;
        const samples = [
            {
                name: 'type-changing write',
                source: `${reader}
{ let mut v = Vector.array(1, (0, 0))
  v := Vector.array(1, ([:1, 2:], 0))
  let mut k = key(~v[0])
  k[0] := 9
  let mut r = row(~v)
  { let (inner, _) = ~r
    inner[1] := 8
    () }
  (k, r, v) }`,
            },
            {
                name: 'first-class use',
                source: `${reader}
fn get(mut ~v) { key(~v[0]) }
fn apply(f, mut ~v) { f(~v) }
{ let mut v = Vector.array(1, (0, 0))
  let a = get(~v)
  let b = row(~v)
  let mut w = Vector.array(1, ([:1, 2:], 0))
  let mut k = apply(get, ~w)
  k[0] := 9
  let mut r = apply(row, ~w)
  { let (inner, _) = ~r
    inner[1] := 8
    () }
  (a, b, k, r, w) }`,
            },
        ];
        gate(samples, 'copy_unproven', [false, true]);
    });
});

it('matches the reference evaluator', () => {
    const independent = `fn copy(i, j, mut ~a, mut ~b) { b[j] := dup(~a[i])
 () }
fn set(i, x, mut ~v: mut ~Vector((Int, Int))) { let (k, _) = ~v[i]
 k := dup(x)
 () }
fn attempt(i, j, mut ~a, mut ~b) {
  try { copy(i, j, ~a, ~b)
   -1 } catch { IndexOutOfBounds({index, length}) -> index * 100 + length } }
{ let mut a = Vector.array(3, (4, 1))
  let mut b = Vector.array(2, (0, 0))
  copy(2, 0, ~a, ~b)
  set(2, 7, ~a)
  copy(0, 1, ~a, ~b)
  set(1, 8, ~b)
  let first = attempt(0, 5, ~a, ~b)
  let second = attempt(3, 5, ~a, ~b)
  let third = attempt(-1, 0, ~a, ~b)
  (a, b, first, second, third) }`;
    gate(
        [
            { name: 'field of a record with a list', source: listField },
            { name: 'list element', source: listElement },
            { name: 'generic store', source: genericStore },
            { name: 'vector in a tuple in a vector', source: nestedVector },
            { name: 'focus payload, snapshots and a throw', source: focus },
            { name: 'copied pairs are independent', source: independent },
        ],
        'vector_writes',
        [false, true],
    );
});
