import { expect, test } from 'bun:test';
import { checkSource, compileTs } from '../../src/compiler.ts';
import { checkedEntry } from '../../src/entry-boundary.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';
import { buildTs } from '../../src/backends/ts/build.ts';
import { lowerTs } from '../../src/backends/ts/lower.ts';
import { declaredInts, declaredMode } from '../../src/frontend/mode.ts';
import { stringSamples } from '../backend/string-samples.ts';
import { conversionSamples } from '../backend/conversion-samples.ts';
import { backendCorpus } from '../backend/corpus.ts';
import { phase1Coverage } from './phase1-coverage.ts';
import type { TypedProgram } from '../../src/typed-ir/typed-ir.ts';

/** Normalize only the test transport, retaining -0/NaN and checked failures. */
const canonical = (v: unknown): unknown => {
    if (typeof v === 'bigint')
        return Number.isSafeInteger(Number(v)) ? Number(v) : { bigint: String(v) };
    if (typeof v === 'number')
        return Number.isNaN(v)
            ? { number: 'NaN' }
            : !Number.isFinite(v)
              ? { number: String(v) }
              : Object.is(v, -0)
                ? { number: '-0' }
                : v;
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if ('bigint' in o) return canonical(BigInt(o.bigint as string));
        if (o.kind === 'variant') return { tag: o.name, items: canonical(o.items) };
        return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, canonical(x)]));
    }
    return v;
};
const numeric = [
    [
        'all numeric instantiations',
        'fn add(x, y) {x + y}\n(add(1, 2), add(1.5, 2.5), add(U8.fromInteger(255), U8.fromInteger(1)), add(U32.fromInteger(-1), U32.fromInteger(2)), add(U64.fromInteger(-1), U64.fromInteger(3)))',
    ],
    [
        'dictionary propagation and first-class reference',
        'fn add(x, y) {x + y}\nfn twice(x) {let f = add\n f(dup(~x), x)}\n(twice(2), twice(1.5), twice(U8.fromInteger(200)), twice(U64.fromInteger(-1)))',
    ],
    [
        'generic word dictionaries',
        'fn bits(x, y) {bitXor(x, y)}\n(bits(U8.fromInteger(255), U8.fromInteger(17)), bits(U32.fromInteger(-1), U32.fromInteger(17)), bits(U64.fromInteger(-1), U64.fromInteger(17)))',
    ],
    [
        'generic shifts',
        'fn shift(x, n) {bitRotateRight(x, n)}\n(shift(U8.fromInteger(1), 1), shift(U32.fromInteger(1), -1), shift(U64.fromInteger(1), 63))',
    ],
    [
        'generic integral conversions',
        'fn small(x) {U8.fromInteger(x)}\n(small(-1), small(U32.fromInteger(257)), small(U64.fromInteger(-1)))',
    ],
    [
        'generic ordered chars',
        "fn less(x, y) {x < y}\n(less('a', '😀'), less(2, 1), less(1.0, 2.0))",
    ],
    [
        'char conversions',
        "(Char.code('😀'), Char.fromCode(233), Char.fromCode(128512), 'x' == 'x')",
    ],
    ['integer division and remainder', '(-7 / 3, 7 / -3, -7 % 3, 7 % -3)'],
    ['float IEEE', '(1.0 / 0.0, -1.0 / 0.0, 0.0 / 0.0, -0.0, -0.0 == 0.0)'],
    [
        'rounding',
        '(Float.round(2.5), Float.round(-2.5), Float.floor(-2.1), Float.ceil(-2.1), Float.trunc(-2.9), Float.fromInt(-123))',
    ],
    [
        'no negative Int zero',
        '(-0, 0 * -1, 0 / -1, -1 % 1, Float.round(-0.1), Float.floor(-0.0), Float.ceil(-0.1), Float.trunc(-0.1))',
    ],
    [
        'safe boundaries',
        '(9007199254740991, -9007199254740991, 9007199254740990 + 1, -9007199254740990 - 1)',
    ],
    [
        'word width arithmetic',
        '(U8.fromInteger(255) + U8.fromInteger(1), U32.fromInteger(-1) * U32.fromInteger(-1), U64.fromInteger(-1) + U64.fromInteger(1), -U8.fromInteger(1), U32.fromInteger(7) / U32.fromInteger(2))',
    ],
    [
        'word bits',
        '(bitAnd(U8.fromInteger(255), U8.fromInteger(17)), bitOr(U32.fromInteger(1), U32.fromInteger(8)), bitNot(U64.fromInteger(0)), bitShiftLeft(U8.fromInteger(1), 8), bitShiftRight(U32.fromInteger(-1), 32), bitRotateLeft(U64.fromInteger(1), -1))',
    ],
    ['checked zero division', 'try { 1 / 0 } catch { DivisionByZero -> 7 }'],
    [
        'checked negative shift',
        'try { bitShiftLeft(U8.fromInteger(1), -1) } catch { NegativeShift(n) -> U8.fromInteger(n) }',
    ],
    [
        'checked char code',
        'try { Char.fromCode(55296) } catch { InvalidCharCode(n) -> Char.fromCode(n - 55231) }',
    ],
    [
        'scalar natives',
        'try { assert(true)\nassertEqual(1, 1)\n(not false, heapsize()) } catch { _ -> (false, 99) }',
    ],
    ['aggregate interpolation', '"${("a", 1)} ${Char.fromCode(120)}"'],
    ['assert payload', 'try {assert(false)\n "ok"} catch {AssertionFailed(s) -> s}'],
    [
        'assertEqual scalar payload',
        'try {assertEqual(1.0, 2.0)\n "ok"} catch {AssertionFailed(s) -> s}',
    ],
    [
        'assertEqual record payload',
        'try {assertEqual({x: "a"}, {x: "b"})\n "ok"} catch {AssertionFailed(s) -> s}',
    ],
    ['panic payload', 'try {panic("message")} catch {Panic(s) -> s}'],
    ['record rest', 'fn rest({x, ...r}) {r}\nrest({x: 1, y: true, z: "s"})'],
    ['record immutable update', '{let r = {x: 1, y: true}\n {...r, x = 2, -y, z: "s"}}'],
    ['generic record update', 'fn rename(r) {{...r, -x, label: "x"}}\nrename({x: 1, y: true})'],
    [
        'deep tail recursion',
        'fn count(n) {if dup(~n) == 0 then 0 else count(n - 1)}\ncount(100000)',
    ],
] as const;

function changingProgram(): TypedProgram {
    const p = structuredClone(
        checkSource(
            'loop :: (a, Int) => Int\nfn loop(x, n) {if dup(~n) == 0 then 7 else loop(x, n - 1)}\nloop(true, 12)',
        ),
    );
    const f = p.units[0]!.functions[0]!;
    const visit = (b: typeof f.body): void => {
        for (const i of b.instructions) {
            if (i.op === 'scope') visit(i.body);
            if (i.op === 'case') i.cases.forEach((c) => visit(c.body));
            if (i.op !== 'call') continue;
            const g = b.instructions.find((v) => v.op === 'global' && v.out.id === i.callee);
            if (
                g?.op !== 'global' ||
                g.instance.definition !== p.units[0]!.definition ||
                g.instance.type.tag !== 'fn'
            )
                continue;
            const original = g.instance.arguments[0]!.type;
            const pair = {
                tag: 'tuple' as const,
                items: [original, { tag: 'tuple' as const, items: [] }],
            };
            g.instance.arguments[0]!.type = pair;
            g.instance.type.args[0] = { tag: 'plain', value: pair };
            g.out.type = { tag: 'plain', value: g.instance.type };
            b.instructions.splice(
                b.instructions.indexOf(i),
                0,
                {
                    op: 'constant',
                    origin: i.origin,
                    out: {
                        id: 'change-unit',
                        type: { tag: 'plain', value: { tag: 'tuple', items: [] } },
                    },
                    value: null,
                },
                {
                    op: 'tuple',
                    origin: i.origin,
                    out: { id: 'change-pair', type: { tag: 'plain', value: pair } },
                    items: [i.args[0]!, 'change-unit'],
                },
            );
            i.args[0] = 'change-pair';
            return;
        }
    };
    visit(f.body);
    return p;
}

function swappingProgram(): TypedProgram {
    const p = structuredClone(
        checkSource(
            'fn loop(x, y, n) {let a = dup(~x) + dup(~x)\nlet b = dup(~y) + dup(~y)\nif dup(~n) == 0 then "${a} ${b}" else loop(x, y, n - 1)}\nloop(2, 1.5, 5)',
        ),
    );
    const visit = (b: import('../../src/typed-ir/typed-ir.ts').IRBlock): void => {
        for (const i of b.instructions) {
            if (i.op === 'scope') visit(i.body);
            if (i.op === 'case') i.cases.forEach((c) => visit(c.body));
            if (i.op !== 'call') continue;
            const g = b.instructions.find((v) => v.op === 'global' && v.out.id === i.callee);
            if (
                g?.op !== 'global' ||
                g.instance.definition !== p.units[0]!.definition ||
                g.instance.type.tag !== 'fn'
            )
                continue;
            [g.instance.arguments[0]!.type, g.instance.arguments[1]!.type] = [
                g.instance.arguments[1]!.type,
                g.instance.arguments[0]!.type,
            ];
            [g.instance.type.args[0], g.instance.type.args[1]] = [
                g.instance.type.args[1],
                g.instance.type.args[0],
            ];
            g.out.type = { tag: 'plain', value: g.instance.type };
            [i.args[0], i.args[1]] = [i.args[1], i.args[0]];
        }
    };
    visit(p.units[0]!.functions[0]!.body);
    return p;
}

test('Phase 1 explicit families and numeric gate, one strict batch in both Int modes', () => {
    for (const [family, samples] of [
        ['string', stringSamples],
        ['conversion', conversionSamples],
        ['corpus', backendCorpus],
    ] as const) {
        expect(
            [
                ...phase1Coverage[family].claimed,
                ...Object.keys(phase1Coverage[family].deferred),
            ].sort(),
        ).toEqual(samples.map((s) => s.name).sort());
    }
    const named = [
        ...stringSamples.filter((s) =>
            (phase1Coverage.string.claimed as readonly string[]).includes(s.name),
        ),
        ...conversionSamples.filter((s) =>
            (phase1Coverage.conversion.claimed as readonly string[]).includes(s.name),
        ),
        ...backendCorpus.filter((s) =>
            (phase1Coverage.corpus.claimed as readonly string[]).includes(s.name),
        ),
        ...numeric.map(([name, source]) => ({ name, source })),
    ];
    const entries = named.flatMap((s, index) => {
        let adapted: string;
        try {
            adapted = checkedEntry(s.source);
        } catch (error) {
            throw new Error(s.name + ': ' + String(error));
        }
        const program = checkSource(adapted);
        const expected = canonical(executeTypedProgram(program, { maxSteps: 20_000_000 }));
        return (['default', 'exact'] as const).map((ints) => ({
            name: `s${index}-${ints}`,
            source: compileTs(program, { ints, debug: true }).code,
            expected,
        }));
    });
    for (const ints of ['default', 'exact'] as const) {
        const program = changingProgram();
        entries.push({
            name: `changing-${ints}`,
            source: compileTs(program, { ints, debug: true }).code,
            expected: 7,
        });
        expect(executeTypedProgram(program, { maxSteps: 20_000_000 })).toBe(7);
    }
    for (const ints of ['default', 'exact'] as const) {
        const program = swappingProgram();
        entries.push({
            name: `swapping-${ints}`,
            source: compileTs(program, { ints, debug: true }).code,
            expected: '3 4',
        });
        expect(executeTypedProgram(program)).toBe('3 4');
    }
    const build = buildTs(entries);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs) {
        expect(run.stdout).toBe('');
        expect(canonical(run.result)).toEqual({
            result: entries.find((s) => s.name === run.name)!.expected,
        });
    }
    build.cleanup();
}, 120_000);

test('safe-integer boundary traps bypass Laminar catches; exact Int wraps', () => {
    const traps = [
        '9007199254740991 + 1',
        '-9007199254740991 - 1',
        '9007199254740991 * 2',
        'Float.round(9007199254740992.0)',
        'Int.fromInteger(U64.fromInteger(9007199254740991) + U64.fromInteger(1))',
    ];
    const samples = traps.map((source, i) => ({
        name: `trap${i}`,
        source: compileTs(checkSource(checkedEntry(source)), { debug: true }).code,
    }));
    const wrap = checkSource(
        checkedEntry(
            '(9223372036854775807 + 1, -9223372036854775808 / -1, -(-9223372036854775808))',
        ),
    );
    samples.push({
        name: 'exact-wrap',
        source: compileTs(wrap, { ints: 'exact', debug: true }).code,
    });
    const build = buildTs(samples);
    for (const run of build.runs)
        expect(canonical(run.result)).toEqual(
            run.name === 'exact-wrap'
                ? { result: canonical(executeTypedProgram(wrap)) }
                : { trap: 'int-range' },
        );
    build.cleanup();
    for (const source of [
        '9007199254740992',
        '-9007199254740992',
        'match 0 {9007199254740992 -> 1; _ -> 0}',
    ])
        expect(() => compileTs(checkSource(source))).toThrow('exact integers');
}, 60_000);

test('verifier runs before lowering, and integer pragmas/options persist', () => {
    const invalid = structuredClone(checkSource('1'));
    invalid.units[0]!.entry.result = 'missing';
    expect(() => lowerTs(invalid)).toThrow();
    expect(declaredMode('// laminar: ints exact\n// laminar: dual\n1')).toBe('dual');
    expect(declaredInts('// laminar: dual\n// laminar: ints exact\n1')).toBe('exact');
    const p = checkSource('// laminar: dual\n// laminar: ints exact\n9007199254740992');
    expect(p.ints).toBe('exact');
    expect(compileTs(p).code).toContain('9007199254740992n');
    expect(() => compileTs(p, { ints: 'default' })).toThrow('disagrees');
    expect(() => checkSource('// laminar: ints bad\n1')).toThrow('Unknown integer mode');
    const id = compileTs(checkSource('fn id(x) x\nid(true)'));
    expect(id.code).not.toContain('num_l_unit_u2f_definition_u2f_id');
    expect(id.castCount).toBeGreaterThanOrEqual(0);
});
