import { expect, test } from 'bun:test';
import { createTsCopiers } from '@/src/backends/ts/copiers.ts';
import { TsNames } from '@/src/backends/ts/names.ts';
import { Channel, Char, EMPTY, Vector, createRuntime } from '@/src/backends/ts/runtime.ts';
import { con, record as rowType, semanticRecord, type SemanticType } from '@/src/core/semantic.ts';
import { constructorDefinition } from '@/src/definition-names.ts';
import { Solver, TypeDiagnostic } from '@/src/frontend/types.ts';
import type { IRScheme } from '@/src/typed-ir/typed-ir.ts';

type Nominal = Extract<SemanticType, { tag: 'con' }>;
const nominal = (name: string, ...args: SemanticType[]): Nominal => ({ tag: 'con', name, args });
const tuple = (...items: SemanticType[]): SemanticType => ({ tag: 'tuple', items });
const record = (fields: Record<string, SemanticType>, rest?: SemanticType): SemanticType =>
    semanticRecord(
        Object.entries(fields).map(([name, type]) => ({ name, type })),
        rest,
    );
const int = nominal('Int');
const variable: SemanticType = { tag: 'variable', id: 'a', rigid: false };
const plain = (value: SemanticType) => ({ tag: 'plain' as const, value });
const fn = (result: SemanticType, ...args: SemanticType[]): SemanticType => ({
    tag: 'fn',
    args: args.map(plain),
    result: plain(result),
});
const cases = (result: Nominal, entries: Record<string, SemanticType[]>): IRScheme[] =>
    Object.entries(entries).map(([tag, args]) => ({
        definition: constructorDefinition(result.name, tag),
        quantified: result.args.flatMap((arg) => (arg.tag === 'variable' ? [arg.id] : [])),
        type: fn(result, ...args),
    }));
const tagged = (tag: string, ...items: unknown[]) => ({ items, tag });
const list = (element: SemanticType) => nominal('List', element);
const listCases = cases(list(variable), { Nil: [], Cons: [variable, list(variable)] });
const transpiler = new Bun.Transpiler({ loader: 'ts' });
const rt = createRuntime({ debug: true });

function build(type: SemanticType, imports: IRScheme[] = [], javascript = false) {
    const names = new TsNames();
    const plans = createTsCopiers(
        imports,
        (key, hint) => names.get(`copy/${key}`, hint),
        javascript,
    );
    plans.reserve(type);
    plans.reserve(type);
    const name = plans.copier(type);
    const source = plans.declarations();
    const text = javascript ? source : transpiler.transformSync(source);
    const copy = new Function('rt', 'Vector', `${text}\nreturn ${name ?? '(value) => value'};`)(
        rt,
        Vector,
    ) as <T>(value: T) => T;
    return { name, source, copy };
}

/** Match the runtime copy's structure and key order and check every writable object is fresh. */
function expectCopy(original: unknown, actual: unknown, expected = rt.copy(original)): void {
    if (
        original === null ||
        typeof original !== 'object' ||
        original instanceof Char ||
        original instanceof Channel
    ) {
        expect(actual).toBe(original);
        return;
    }
    expect(actual).not.toBe(original);
    const keys = Object.keys(expected as object);
    expect(Object.keys(actual as object)).toEqual(keys);
    const property = (value: unknown, key: string) => (value as Record<string, unknown>)[key];
    for (const key of keys)
        expectCopy(property(original, key), property(actual, key), property(expected, key));
}

test('shares scalars, unit, Char and channel handles', () => {
    const examples = [
        [nominal('Bool'), true],
        [int, 42],
        [int, 42n],
        [nominal('Float'), 2.5],
        [nominal('String'), 'example'],
        [nominal('U8'), 1],
        [nominal('U32'), 2],
        [nominal('U64'), 3n],
        [nominal('Char'), new Char(42)],
        [tuple(), null],
        [nominal('Chan', variable), new Channel()],
    ] as const;
    for (const [type, value] of examples) {
        const { copy, name, source } = build(type);
        expect(name).toBeUndefined();
        expect(source).toBe('');
        expect(copy(value)).toBe(rt.copy(value));
    }
});

test('copies records, tuples and vectors, with one helper per type', () => {
    const row = record({ a: int, z: nominal('String') });
    const type = record({ rows: nominal('Vector', row), pair: tuple(row, row) });
    const value = {
        rows: new Vector([{ z: 'first', a: 1 }]),
        pair: [
            { z: 'second', a: 2 },
            { a: EMPTY, z: 'pending' },
        ],
    };
    const { copy, source } = build(type);
    expect(source.match(/function copyRecord/g)).toHaveLength(2);
    expect(source).toContain('function copyVector');
    expect(source).toContain('function copyTuple');
    expect(copy(value)).toEqual(rt.copy(value));
    expectCopy(value, copy(value));
    const scalars = build(nominal('Vector', int), [], true);
    const vector = new Vector([1, EMPTY, 3]);
    const cloned = scalars.copy(vector);
    expect(cloned).toBeInstanceOf(Vector);
    expect(cloned.complete).toBe(false);
    expectCopy(vector, cloned);
});

test('closed Laminar records reject extra fields and wider host values still copy them', () => {
    const id = { name: 'id', type: con('Int') };
    const extra = { name: 'extra', type: con('Int') };
    expect(() => new Solver().unify(rowType([id]), rowType([id, extra]), 0)).toThrow(
        TypeDiagnostic,
    );
    const { copy } = build(record({ id: int }));
    const value = { extra: { a: 2 }, id: 1 };
    expectCopy(value, copy(value));
    const key = Symbol('extra');
    const withSymbol = { id: 1, [key]: { a: 2 } };
    expect(Reflect.ownKeys(copy(withSymbol))).toEqual(Reflect.ownKeys(rt.copy(withSymbol)));
    const char = new Char(42);
    expect(build(record({ code: int })).copy(char)).toBe(rt.copy(char));
});

test('copies several nominal cases and the items array of nullary cases', () => {
    const sum = nominal('Sum');
    const imports = cases(sum, { Nothing: [], Pair: [int, int], One: [record({ a: int })] });
    const { copy } = build(sum, imports);
    for (const value of [tagged('Nothing'), tagged('Pair', 1, 2), tagged('One', { a: 3 })])
        expectCopy(value, copy(value));
    const wider = { extra: { a: 1 }, ...tagged('One', { a: 3 }) };
    expectCopy(wider, copy(wider));
});

type List = { tag: 'Nil'; items: [] } | { tag: 'Cons'; items: [{ index: number }, List] };

test('copies a 100,000-element list without growing the stack', () => {
    let value: List = { tag: 'Nil', items: [] };
    for (let index = 0; index < 100_000; index++)
        value = { tag: 'Cons', items: [{ index }, value] };
    const { copy, source } = build(list(record({ index: int })), listCases);
    expect(source).toContain('for (;;) {');
    let actual = copy(value);
    let expected = rt.copy(value);
    let original = value;
    let count = 0;
    while (original.tag === 'Cons' && actual.tag === 'Cons' && expected.tag === 'Cons') {
        if (
            actual === original ||
            actual.items === original.items ||
            actual.items[0] === original.items[0] ||
            actual.items[0].index !== expected.items[0].index
        )
            throw new Error(`Copy differs at list link ${count}`);
        original = original.items[1];
        actual = actual.items[1];
        expected = expected.items[1];
        count++;
    }
    expect(count).toBe(100_000);
    expectCopy(original, actual, expected);
});

test('uses rt.copy for unknown list elements and leaves the spine typed', () => {
    const { copy, source } = build(list(variable), listCases);
    expect(source).toContain('for (;;) {');
    expect(source).toContain('rt.copy(v.items[0])');
    const value = tagged(
        'Cons',
        { x: [1, 2] },
        tagged('Cons', new Vector([{ n: 1 }]), tagged('Nil')),
    );
    expectCopy(value, copy(value));
});

test('copies both branches of a recursive tree', () => {
    const tree = nominal('Tree');
    const imports = cases(tree, { Branch: [int, tree, tree], Leaf: [nominal('Vector', int)] });
    const { copy } = build(tree, imports);
    const leaf = tagged('Leaf', new Vector([1]));
    const value = tagged('Branch', 2, tagged('Branch', 3, leaf, leaf), leaf);
    expectCopy(value, copy(value));
});

test('uses rt.copy for mutual spines but specializes other mutual recursion', () => {
    const a = nominal('A');
    const b = nominal('B');
    const imports = [...cases(a, { A: [b] }), ...cases(b, { End: [], B: [a, int] })];
    const value = tagged('A', tagged('B', tagged('A', tagged('End')), 4));
    const typed = build(a, imports);
    expect(typed.name).toBe('copyA');
    expect(typed.source).toContain('function copyB');
    expectCopy(value, typed.copy(value));

    const spines = [...cases(a, { A: [b] }), ...cases(b, { End: [], B: [a] })];
    const runtime = build(a, spines);
    const spine = tagged('A', tagged('B', tagged('A', tagged('End'))));
    expect(runtime.name).toBe('rt.copy');
    expect(runtime.source).toBe('');
    expectCopy(spine, runtime.copy(spine));

    const recordSpine = record({ items: tuple(a) });
    expect(build(a, cases(a, { A: [recordSpine], End: [] })).name).toBe('rt.copy');
});

test('bounds the graph for recursive types with growing arguments', () => {
    const nest = (element: SemanticType) => nominal('Nest', element);
    const imports = [
        ...listCases,
        ...cases(nest(variable), { Flat: [variable], Deep: [nest(list(variable))] }),
    ];
    const { copy, name, source } = build(nest(int), imports);
    expect(name).toBe('copyNest');
    expect(source.match(/function copyNest/g)?.length).toBeGreaterThan(1);
    expect(source.match(/function copyNest/g)?.length).toBeLessThan(20);
    expect(source).toContain('case "Deep": return { ...v, items: [rt.copy(v.items[0])]');
    let value = tagged('Flat', tagged('Nil'));
    for (let k = 0; k < 30; k++) value = tagged('Deep', value);
    expectCopy(value, copy(value));
});

test('copies closure fields using the runtime, including its owned-lens trap', () => {
    const { copy, source } = build(record({ call: fn(int) }));
    expect(source).toContain('rt.copy(v["call"])');
    const value = { call: rt.closure((state) => () => ++state.n, [{ n: 1 }]) };
    const cloned = copy(value);
    expect(cloned.call).not.toBe(value.call);
    expect(value.call()).toBe(2);
    expect(cloned.call()).toBe(2);
    const linear = { call: rt.closure(() => () => 1, [], true) };
    expect(() => copy(linear)).toThrow('owned-lens-copy');
});

test('uses the runtime for open shapes and opaque types', () => {
    const types: SemanticType[] = [
        variable,
        fn(int),
        record({ a: int }, variable),
        { tag: 'union', row: record({ Ok: tuple(int) }) },
        { tag: 'needs', entries: [{ name: 'a', type: int }] },
        nominal('%open', nominal('Box'), record({ a: int })),
        nominal('$replaceable'),
        nominal('$fixed'),
        nominal('Opaque'),
    ];
    for (const type of types) {
        const { name, source } = build(type);
        expect(name).toBe('rt.copy');
        expect(source).toBe('');
    }
});
