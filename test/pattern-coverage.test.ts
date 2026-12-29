import { describe, expect, it, test } from 'bun:test';
import { checkSource, CompileError, compileSource } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { nestedBlocks, type IRBlock } from '../src/typed-ir/typed-ir.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import { expectRun, selectedBackends } from './backend/backends.ts';
import {
    coversPattern,
    coversPatterns,
    type CoverageDomain,
    type CoveragePattern,
} from '../src/pattern-coverage.ts';

const rejected = [
    'match false { true -> 1 }',
    'match 2 { 1 -> 3 }',
    'match Some(2) { Some(1) -> 3\n None -> 4 }',
    'match (true, false) { (true, true) -> 1\n (false, false) -> 2 }',
    'match {x: true, y: false} { {x: true, y: true} -> 1\n {x: false, y: false} -> 2 }',
    '{ let true = false\n () }',
    'fn f(true) { () }',
    'fn f(mut Some(x)) { x }',
    'fn f(mut ~true) { () }',
    '{ let mut x = false\n let true = ~x\n () }',
    '{let f = ~{lens 4 <- 1\n ()}\n f := 3}',
    'match "a" { "a" -> 1 }',
    "match 'a' { 'a' -> 1 }",
    'match 0.0 { 0.0 -> 1 }',
    'type Tree = [Leaf(Bool), Node(Tree, Tree)]\nfn f(mut t) {match t {Leaf(true) -> 1\n Node(_,_) -> 2}}',
    'match Some((true, false)) {Some((true, true)) -> 1\n Some((false, false)) -> 2\n None -> 3}',
];
for (const source of rejected)
    it(`rejects incomplete whole patterns: ${source}`, () => {
        try {
            checkSource(source);
            throw Error('accepted');
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            expect((error as CompileError).stage).toBe('type');
            expect((error as CompileError).code).toBe('non-exhaustive-match');
        }
    });
const accepted: [string, number][] = [
    [
        '{let mut x = (true, false)\n match ~x {(true, _) -> ()\n (false, true) -> ()\n (false, false) -> ()}\n 3}',
        3,
    ],
    [
        'fn count(mut xs) {match xs {[] -> 0\n mut [_, ...rest] -> 1 + count(rest)}}\n count([true, false])',
        2,
    ],
    ['type Box(a) = [Box(a)]\n fn f(mut Box.Box(x)) {x}\n f(Box.Box(3))', 3],
    ['match -0.0 {0.0 -> 3\n _ -> 4}', 3],

    ['match false { true -> 1\n false -> 2 }', 2],
    ['match 2 { 1 -> 3\n _ -> 4 }', 4],
    ['match (false, false) { (true, _) -> 1\n (false, true) -> 2\n (false, false) -> 3 }', 3],
    [
        'match {x: false, y: true} { {x: true} -> 1\n {x: false, y: true} -> 2\n {x: false, y: false} -> 3 }',
        2,
    ],
    [
        'type Tree = [Leaf(Bool), Node(Tree, Tree)]\nfn f(mut t) {match t { Leaf(true) -> 1\n Leaf(false) -> 2\n Node(_,_) -> 3 }}\nf(Leaf(true))',
        1,
    ],
    ['try { throw A(false) } catch { A(true) -> 1\n A(false) -> 2 }', 2],
    ['try {try { throw A(false) } catch { A(true) -> 1 }} catch { A(_) -> 2 }', 2],
    [
        'fn fail(mut b) { if b { throw A(true) } else { throw B } }\ntry {try { fail(false) } catch { A(true) -> 1\n A(false) -> 2\n ...rest -> throw rest }} catch { B -> 3 }',
        3,
    ],
];
for (const [source, result] of accepted)
    it(`accepts complete coverage: ${source}`, () => {
        expect(executeTypedProgram(checkSource(source))).toBe(result);
        for (const target of [goTarget('test'), cTestTarget('test')])
            expect(compileSource(source, { target }).code.length).toBeGreaterThan(0);
    });

it('independently rejects a forged incomplete case', () => {
    const p = structuredClone(checkSource('match false { true -> 1\n false -> 2 }'));
    const change = (block: IRBlock): boolean => {
        for (const i of block.instructions) {
            if (i.op === 'case') {
                i.cases.pop();
                return true;
            }
            if (nestedBlocks(i).some(change)) return true;
        }
        return false;
    };
    expect(p.units.some((u) => change(u.entry))).toBe(true);
    expect(() => verifyTypedProgram(p)).toThrow('Non-exhaustive case patterns');
});

it('independently rejects a forged refutable binding', () => {
    const p = structuredClone(checkSource('{let mut x = false\n ()}'));
    const change = (block: IRBlock): boolean => {
        for (const i of block.instructions) {
            if (i.op === 'bind') {
                i.pattern = { kind: 'literal', type: i.pattern.type, value: false };
                return true;
            }
            if (nestedBlocks(i).some(change)) return true;
        }
        return false;
    };
    expect(p.units.some((u) => change(u.entry))).toBe(true);
    expect(() => verifyTypedProgram(p)).toThrow('Refutable binding pattern');
});

it('conservatively bounds recursive coverage analysis', () => {
    const recursive: CoverageDomain = {
        key: 'recursive',
        constructors: () => [{ tag: 'Node', args: [recursive, recursive] }],
    };
    expect(coversPatterns(recursive, [])).toBe(false);
    expect(coversPatterns(recursive, [null])).toBe(true);
});

for (const backend of selectedBackends().filter((b) => b !== 'reference'))
    for (const [source, expected] of accepted)
        it(
            `${backend} executes exhaustive patterns: ${source}`,
            () => expectRun(backend, source, { expected }),
            60000,
        );

it('requires independent exclusion evidence after union erasure and serialization', () => {
    const p = checkSource(accepted.at(-1)![0]);
    const erased = specializeProgram(p, cTestTarget('test'), [
        { unit: p.units.at(-1)!.id, arguments: [] },
    ]).program;
    const detached = JSON.parse(JSON.stringify(erased));
    verifyTypedProgram(detached);
    const change = (b: IRBlock): boolean => {
        for (const i of b.instructions) {
            if (
                i.op === 'case' &&
                i.cases[0]?.pattern.kind === 'constructor' &&
                i.cases[0].pattern.name === 'A' &&
                i.cases[1]?.pattern.kind === 'constructor'
            ) {
                i.cases[1].pattern = structuredClone(i.cases[0].pattern);
                return true;
            }
            if (nestedBlocks(i).some(change)) return true;
        }
        return false;
    };
    expect(detached.units.some((u: (typeof p.units)[number]) => change(u.entry))).toBe(true);
    expect(() => verifyTypedProgram(detached)).toThrow('Non-exhaustive case patterns');
});

it('invalidates constructor exclusions after a mutable whole-value write', () => {
    const p = checkSource(accepted.at(-1)![0]);
    const erased = structuredClone(
        specializeProgram(p, cTestTarget('test'), [{ unit: p.units.at(-1)!.id, arguments: [] }])
            .program,
    );
    const change = (b: IRBlock): boolean => {
        for (const i of b.instructions) {
            if (
                i.op === 'case' &&
                i.cases[0]?.pattern.kind === 'constructor' &&
                i.cases[0].pattern.name === 'A'
            ) {
                const a = i.cases[0].pattern;
                const rest = i.cases.at(-1)!;
                if (rest.pattern.kind !== 'bind') continue;
                const type = rest.pattern.type;
                const origin = rest.body.origin;
                const bool = { tag: 'con' as const, name: 'Bool', args: [] };
                rest.body.instructions.unshift(
                    {
                        op: 'constant',
                        origin,
                        value: true,
                        out: { id: 'forged/bool', type: { tag: 'plain', value: bool } },
                    },
                    {
                        op: 'construct',
                        origin,
                        name: 'A',
                        instance: a.instance,
                        items: ['forged/bool'],
                        out: { id: 'forged/replacement', type: { tag: 'plain', value: type } },
                    },
                    {
                        op: 'acquire',
                        origin,
                        slot: rest.pattern.slot,
                        out: { id: 'forged/lens', type: { tag: 'flow', read: type, write: type } },
                    },
                    {
                        op: 'swap',
                        origin,
                        lens: 'forged/lens',
                        value: 'forged/replacement',
                        out: { id: 'forged/old', type: { tag: 'plain', value: type } },
                    },
                );
                return true;
            }
            if (nestedBlocks(i).some(change)) return true;
        }
        return false;
    };
    expect(erased.units.some((u) => change(u.entry))).toBe(true);
    expect(() => verifyTypedProgram(erased)).toThrow('Non-exhaustive case patterns');
});

it('independently rejects a forged refutable function parameter', () => {
    const p = structuredClone(checkSource('fn f(mut x) {if x { 1 } else { 2 }}\nf(true)'));
    const fn = p.units
        .flatMap((u) => u.functions)
        .find(
            (f) =>
                f.parameters[0]?.pattern.type.tag === 'con' &&
                f.parameters[0].pattern.type.name === 'Bool',
        )!;
    expect(fn).toBeDefined();
    fn.parameters[0]!.pattern = {
        kind: 'literal',
        type: fn.parameters[0]!.pattern.type,
        value: true,
    };
    expect(() => verifyTypedProgram(p)).toThrow('Refutable parameter pattern');
});

it('independently rejects a forged incomplete borrowed match', () => {
    const p = structuredClone(
        checkSource('{let mut x = false\n match ~x {true -> ()\n false -> ()}\n 1}'),
    );
    const change = (b: IRBlock): boolean => {
        for (const i of b.instructions) {
            if (i.op === 'case-focus') {
                i.cases.pop();
                return true;
            }
            if (nestedBlocks(i).some(change)) return true;
        }
        return false;
    };
    expect(p.units.some((u) => change(u.entry))).toBe(true);
    expect(() => verifyTypedProgram(p)).toThrow('Non-exhaustive case patterns');
});

it('enforces whole-pattern coverage in both language modes', () => {
    for (const pure of [false, true]) {
        expect(
            executeTypedProgram(checkSource('match false {true -> 1\n false -> 2}', { pure })),
        ).toBe(2);
        expect(() =>
            checkSource('match (true, false) {(true, true) -> 1\n (false, false) -> 2}', { pure }),
        ).toThrow('These patterns do not cover every value');
    }
});

describe('whether earlier patterns match all that one does', () => {
    const bool: CoverageDomain = {
        key: 'Bool',
        constructors: () => [
            { tag: '$true', args: [] },
            { tag: '$false', args: [] },
        ],
    };
    const int: CoverageDomain = { key: 'Int' };
    /** A union over itself, with a payload no pattern can list. */
    const tree: CoverageDomain = {
        key: 'Tree',
        constructors: () => [
            { tag: 'Leaf', args: [int] },
            { tag: 'Flag', args: [bool] },
            { tag: 'Node', args: [tree, tree] },
        ],
    };
    type Value = { tag: string; args: Value[] };
    const literals = ['1', '2'];
    const values = (domain: CoverageDomain, depth: number): Value[] =>
        domain.constructors
            ? domain.constructors().flatMap(({ tag, args }) => {
                  if (args.length && !depth) return [];
                  return args
                      .map((arg) => values(arg, depth - 1))
                      .reduce<Value[][]>(
                          (made, next) => made.flatMap((m) => next.map((v) => [...m, v])),
                          [[]],
                      )
                      .map((args) => ({ tag, args }));
              })
            : // One that no pattern names stands for all the others.
              [...literals, 'other'].map((tag) => ({ tag, args: [] }));
    const matches = (p: CoveragePattern, v: Value): boolean =>
        p === null ||
        (p.tag === v.tag && (p.args ?? []).every((arg, i) => matches(arg, v.args[i]!)));

    test('agrees with trying every value, on patterns made at random', () => {
        let seed = 7;
        const below = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
        const pattern = (domain: CoverageDomain, depth: number): CoveragePattern => {
            if (!depth || !below(3)) return null;
            if (!domain.constructors) return { tag: literals[below(2)]! };
            const made = domain.constructors();
            const { tag, args } = made[below(made.length)]!;
            return { tag, args: args.map((arg) => pattern(arg, depth - 1)) };
        };
        const every = values(tree, 3);
        let covered = 0;
        for (let n = 0; n < 1500; n++) {
            const rows = Array.from({ length: below(7) }, () => pattern(tree, 2));
            const target = pattern(tree, 2);
            const expected = every
                .filter((v) => matches(target, v))
                .every((v) => rows.some((row) => matches(row, v)));
            expect({ rows, target, found: coversPattern(tree, rows, target) }).toEqual({
                rows,
                target,
                found: expected,
            });
            if (expected) covered++;
        }
        expect(covered).toBeGreaterThan(100);
    });

    test('is not said of what is not known', () => {
        const nothing: CoverageDomain = { key: 'Never', constructors: () => [] };
        expect(coversPattern(nothing, [], null)).toBe(false);
        const cases: CoverageDomain = {
            key: 'Cases',
            constructors: () => [
                { tag: 'A', args: [nothing] },
                { tag: 'B', args: [] },
            ],
        };
        expect(coversPattern(cases, [{ tag: 'B' }], { tag: 'A', args: [null] })).toBe(false);
        expect(coversPattern(cases, [{ tag: 'B' }], null)).toBe(false);
        // A type that is not known has only what the patterns say of it.
        const a = { tag: 'A', args: [null] };
        expect(coversPattern(int, [a], a)).toBe(true);
        expect(coversPattern(int, [a], null)).toBe(false);
        // An open union may hold more than it lists.
        const open: CoverageDomain = {
            key: 'Open',
            constructors: () => [
                { tag: 'A', args: [] },
                { tag: '$open', args: [] },
            ],
        };
        expect(coversPattern(open, [{ tag: 'A' }], null)).toBe(false);
    });
});
