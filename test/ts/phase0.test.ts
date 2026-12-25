import { describe, expect, test } from 'bun:test';
import { buildTs, runtimeSource } from '@/src/backends/ts/build.ts';
import { emitTs } from '@/src/backends/ts/emit.ts';
import { identifier, Names, printModule } from '@/src/backends/ts/syntax.ts';
import {
    createRuntime,
    EMPTY,
    LaminarTrap,
    resultProtocol,
    type Run,
} from '@/src/backends/ts/runtime.ts';
import { fixtureModule, debugModule } from './fixture.ts';

const checks = [
    'empty-place',
    'restoration-twice',
    'affine-twice',
    'restored-empty',
    'owned-lens-leak',
] as const;

describe('TypeScript Phase 0 gate', () => {
    test('one strict tsc batch, standalone generated modules under Bun and Node', () => {
        const runtime = runtimeSource();
        expect(runtime).not.toContain('eval-typed');
        const samples = [
            { name: 'fixture-debug', source: emitTs(fixtureModule(), runtime) },
            { name: 'fixture-release', source: emitTs(fixtureModule(false), runtime) },
            ...checks.map((check) => ({
                name: check,
                source: emitTs(debugModule(check), runtime),
            })),
        ];
        const build = buildTs(samples);
        // Leave artifacts if any assertion fails.
        expect(build.tscInvocations).toBe(1);
        expect(build.runs).toHaveLength(samples.length * 2);
        for (const run of build.runs) {
            expect(run.stdout).toBe('');
            if (run.name.startsWith('fixture'))
                expect(run.result).toEqual({
                    result: [
                        [9, [10, 20]],
                        5,
                        'changed',
                        'inner;outer;',
                        { tag: 'some', items: [42] },
                        [2, 'three'],
                        { tag: 'some', items: [8] },
                    ],
                });
            else expect(run.result).toEqual({ trap: run.name });
        }
        build.cleanup();
    }, 60_000);

    test('strict tsc errors retain generated artifacts and diagnostic command', () => {
        expect(() =>
            buildTs([{ name: 'bad', source: 'const wrong: string = 42; export {};' }]),
        ).toThrow('Artifacts:');
    }, 60_000);
});

test('identifier encoding is deterministic, injective and keyword safe', () => {
    expect(identifier('class')).toBe('_kw_class');
    expect(identifier('1 a')).toBe('_u31__u20_a');
    expect(identifier('_kw_class')).not.toBe(identifier('class'));
    const names = new Names();
    expect(names.get('id1', 'x')).toBe('x');
    expect(names.get('id2', 'x')).toBe('x_1');
    expect(names.get('id1', 'other')).toBe('x');
    expect(
        printModule({
            statements: [
                {
                    kind: 'function',
                    name: 'identity',
                    parameters: [{ name: 'x', type: 'T' }],
                    generics: ['T'],
                    returns: 'T',
                    body: [{ kind: 'return', value: { kind: 'name', name: 'x' } }],
                },
            ],
        }),
    ).toContain('function identity<T>(x: T): T');
});

test('swap consumes empty fields as unit and restores after replacement', () => {
    const rt = createRuntime({ debug: true });
    const slot = rt.cell<readonly [number, number]>([1, 2]);
    expect(rt.move(rt.part<number>(slot, [0]))).toBe(1);
    expect(() => rt.read(slot)).toThrow(LaminarTrap);
    let restored: unknown;
    expect(
        rt.swap(
            rt.scoped(slot, () => {
                restored = rt.read(slot);
            }),
            [3, 4],
        ) as unknown,
    ).toEqual([null, 2]);
    expect(restored).toEqual([3, 4]);
});

test('borrowed call lenses finish last first; aggregate fields finish first first', () => {
    const rt = createRuntime({ debug: true });
    const order: number[] = [];
    const lens = (id: number) =>
        rt.scoped(rt.cell(id), () => {
            order.push(id);
        });
    rt.finishBorrowed([lens(1), lens(2)]);
    rt.tupleLens([lens(3), lens(4)]).finish();
    expect(order).toEqual([2, 1, 3, 4]);
});

test('scoped restoration does not run its outer cleanup after an inner trap', () => {
    const rt = createRuntime({ debug: true });
    let closed = false;
    const inner = rt.scoped(rt.cell(1), () => {
        throw new LaminarTrap('test');
    });
    expect(() =>
        rt
            .scoped(inner, () => {
                closed = true;
            })
            .finish(),
    ).toThrow(LaminarTrap);
    expect(closed).toBe(false);
});

test('affine use/disposal checks and disposal counter', () => {
    let disposals = 0;
    const rt = createRuntime({
        debug: true,
        onDisposeClosure: () => {
            disposals++;
        },
    });
    const called = rt.affine(() => 42);
    expect(called.call()).toBe(42);
    expect(() => called.call()).toThrow(LaminarTrap);
    expect(() => called.dispose()).toThrow(LaminarTrap);
    const dropped = rt.affine(() => 0);
    dropped.dispose();
    expect(() => dropped.dispose()).toThrow(LaminarTrap);
    expect(() => dropped.call()).toThrow(LaminarTrap);
    expect(disposals).toBe(1);
});

test('owned lens give transfers cleanup responsibility', () => {
    const rt = createRuntime({ debug: true });
    const held = rt.ownedLenses();
    let count = 0;
    held.hold(
        'a',
        rt.scoped(rt.cell(1), () => {
            count++;
        }),
    );
    const given = held.give('a')!;
    held.checkExit();
    expect(count).toBe(0);
    given.finish();
    held.hold(
        'b',
        rt.scoped(rt.cell(2), () => {
            count++;
        }),
    );
    held.end('b');
    held.checkExit();
    expect(count).toBe(2);
});

test('debug checks are disabled in release mode', () => {
    const rt = createRuntime();
    expect(rt.read(rt.cell(EMPTY))).toBe(EMPTY);
    rt.restored(EMPTY);
    const lens = rt.scoped(rt.cell(0), () => {});
    lens.finish();
    lens.finish();
    const fn = rt.affine(() => 1);
    fn.call();
    fn.dispose();
    const held = rt.ownedLenses();
    held.hold('x', rt.cell(0));
    held.checkExit();
});

test('result protocol handles special numbers, records, tagged values and lists', () => {
    expect(resultProtocol([NaN, Infinity, -Infinity, -0, 42n, null])).toEqual([
        { number: 'NaN' },
        { number: 'Infinity' },
        { number: '-Infinity' },
        { number: '-0' },
        { bigint: '42' },
        null,
    ]);
    expect(resultProtocol({ z: 2, a: 1 })).toEqual([1, 2]);
    expect(resultProtocol({ tag: 'cons', items: [1, { tag: 'nil', items: [] }] })).toEqual([1]);
});

test('suspending closures settle direct calls and yield through the call bridge', () => {
    const rt = createRuntime({ suspending: true });
    const make = rt.closure(
        (base: number) =>
            function* (offset: number): Run<number> {
                return base + offset;
            },
        [10],
    );
    const direct = make as unknown as (offset: number) => number;
    expect(direct(5)).toBe(15);
    const copied = rt.copy(make) as unknown as (offset: number) => number;
    expect(copied(7)).toBe(17);

    const yielding = rt.closure(
        () =>
            function* (): Run<number> {
                const received = yield { op: 'sleep', milliseconds: 5 };
                return typeof received === 'number' ? received : -1;
            },
        [],
    );
    const run = rt.call<number>(yielding, []);
    expect(run.next()).toEqual({ value: { op: 'sleep', milliseconds: 5 }, done: false });
    expect(run.next(9)).toEqual({ value: 9, done: true });
});

test('a direct host call that yields traps unexpected-suspend', () => {
    const rt = createRuntime({ suspending: true });
    const make = rt.closure(
        () =>
            function* (): Run<number> {
                yield { op: 'sleep', milliseconds: 5 };
                return 1;
            },
        [],
    );
    const direct = make as unknown as () => number;
    let error: unknown;
    try {
        direct();
    } catch (caught) {
        error = caught;
    }
    expect(error).toBeInstanceOf(LaminarTrap);
    expect((error as LaminarTrap).code).toBe('unexpected-suspend');
});

test('rt.direct caches a settling wrapper while rt.call still yields the raw generator', () => {
    const rt = createRuntime({ suspending: true });
    let settledCalls = 0;
    const plain = function* (value: number): Run<number> {
        settledCalls++;
        return value * 2;
    };
    const settled = rt.direct(plain);
    expect(rt.direct(plain)).toBe(settled);
    expect((settled as unknown as (value: number) => number)(21)).toBe(42);
    expect(settledCalls).toBe(1);

    const suspending = function* (value: number): Run<number> {
        const received = yield { op: 'sleep', milliseconds: 1 };
        return value + (typeof received === 'number' ? received : 0);
    };
    const wrapped = rt.direct(suspending);
    let error: unknown;
    try {
        (wrapped as unknown as (value: number) => number)(1);
    } catch (caught) {
        error = caught;
    }
    expect(error).toBeInstanceOf(LaminarTrap);
    expect((error as LaminarTrap).code).toBe('unexpected-suspend');
    const run = rt.call<number>(wrapped, [2]);
    expect(run.next()).toEqual({ value: { op: 'sleep', milliseconds: 1 }, done: false });
    expect(run.next(3)).toEqual({ value: 5, done: true });
});

test('supplied suspending closures keep context and copy through the call bridge', () => {
    const rt = createRuntime({ suspending: true });
    const make = rt.closure(
        (base: number) =>
            function* (offset: number): Run<number> {
                return base + offset;
            },
        [7],
    );
    const supplied = rt.supply(make) as unknown as (offset: number) => Run<number>;
    const copied = rt.copy(supplied) as unknown as (offset: number) => Run<number>;
    expect(rt.call<number>(supplied, [3]).next()).toEqual({ value: 10, done: true });
    expect(rt.call<number>(copied, [4]).next()).toEqual({ value: 11, done: true });
});

test('a pointer into a scope does not restore it; empty tuple is unit', () => {
    const rt = createRuntime({ debug: true });
    let restored = 0;
    const base = rt.scoped(rt.cell<readonly [number, number]>([1, 2]), () => {
        restored++;
    });
    rt.part<number>(base, [0]).finish();
    expect(restored).toBe(0);
    base.finish();
    expect(restored).toBe(1);
    expect(() => base.finish()).toThrow(LaminarTrap);
    expect(restored).toBe(1);
    const unit = rt.tupleLens([]);
    const value: null = rt.read(unit);
    expect(value).toBe(null);
    expect(unit.replace(null)).toBe(null);
});
