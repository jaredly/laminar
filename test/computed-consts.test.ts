/**
 * Computed constants: evaluating each constant of a program once, at compile time, and keeping
 * its value as data (`src/eval-constants.ts`). Later phases extend this file with the shared
 * target cases.
 */
import { describe, expect, it } from 'bun:test';
import {
    analyzeProgram,
    checkProgramTests,
    checkSource,
    CompileError,
} from './backend/checked-source.ts';
import { programSource } from '../src/frontend.ts';
import { lowerCheckedUnits } from '../src/module-check.ts';
import { evaluateConstants } from '../src/eval-constants.ts';
import { finalizeConstants } from '../src/finalize-constants.ts';
import { ConstantDiagnostic, constantPool, type ConstantValue } from '../src/constants.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';
import { prepareProgram } from '../src/optimized-ir/optimize.ts';
import { implSamples } from './backend/impl-samples.ts';
import { typedProgram } from './backend/typed-program.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { wasmTarget } from '../src/backend/target.ts';
import { emitWasm } from '../src/backends/wasm/emit.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { backendError } from '../src/frontend/unit-check.ts';
import type { IRBlock, IRUnit, Instruction, TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { nestedBlocks } from '../src/typed-ir/typed-ir.ts';

type Options = { mode?: 'pure' | 'dual'; typeErrors?: 'strict' | 'defer' };

/** The units as lowered, each constant's initializer in its unit: what is evaluated. */
const program = (source: string, options: Options = {}) => {
    const given = { mode: 'pure' as const, ...options };
    return lowerCheckedUnits(analyzeProgram(programSource(source, given), given));
};
/** The value of each constant, by the name it has in the source. */
const values = (source: string, options: Options = {}, budget = {}) => {
    const pool = evaluateConstants(program(source, options), budget);
    return Object.fromEntries(
        pool.entries.map((e) => [decodeURIComponent(e.definition.split('/').at(-1)!), e.value]),
    ) as Record<string, ConstantValue>;
};
/** What stops the evaluation of a program's constants. */
const failure = (source: string, options: Options = {}, budget = {}): ConstantDiagnostic => {
    const checked = program(source, options);
    try {
        evaluateConstants(checked, budget);
    } catch (error) {
        expect(error).toBeInstanceOf(ConstantDiagnostic);
        return error as ConstantDiagnostic;
    }
    throw Error('The constants were evaluated');
};

const int = (n: number | bigint): ConstantValue => ({ tag: 'scalar', value: { int: String(n) } });
const tuple = (...items: ConstantValue[]): ConstantValue => ({ tag: 'tuple', items });
const list = (...items: ConstantValue[]): ConstantValue => ({ tag: 'list', items });
const str = (value: string): ConstantValue => ({ tag: 'string', value });
const at = (name: string) => `@source@${name}`;
const named = (v: Record<string, ConstantValue>, name: string) => v[`${at(name)}`]!;

describe('evaluating constants', () => {
    it('keeps scalars exactly', () => {
        const v = values(`const big = 4611686018427387905
const low = -9223372036854775807 - 1
const neg = -0.0
const huge = 100000000000000000000.0 * 100000000000000000000.0 * 100000000000000000000.0
const inf = huge * huge * huge * huge * huge * huge * huge * huge
const nan = inf - inf
const small = 0.1 + 0.2
const letter = 'z'
const astral = '🎈'
const byte = U8.fromInteger(255)
const word = U32.fromInteger(4294967295)
const wide = U64.fromInteger(0) - U64.fromInteger(1)
const yes = true
const text = "tab\\t, é and 🎈"
const nothing = ()`);
        expect(named(v, 'big')).toEqual(int(4611686018427387905n));
        expect(named(v, 'low')).toEqual(int(-9223372036854775808n));
        expect(named(v, 'neg')).toEqual({ tag: 'scalar', value: { number: '-0' } });
        expect(named(v, 'inf')).toEqual({ tag: 'scalar', value: { number: 'Infinity' } });
        expect(named(v, 'nan')).toEqual({ tag: 'scalar', value: { number: 'NaN' } });
        expect(named(v, 'small')).toEqual({ tag: 'scalar', value: 0.1 + 0.2 });
        expect(named(v, 'letter')).toEqual({ tag: 'scalar', value: { char: 'z' } });
        expect(named(v, 'astral')).toEqual({ tag: 'scalar', value: { char: '🎈' } });
        expect(named(v, 'byte')).toEqual({ tag: 'scalar', value: { word: '255', type: 'U8' } });
        expect(named(v, 'word')).toEqual({
            tag: 'scalar',
            value: { word: '4294967295', type: 'U32' },
        });
        expect(named(v, 'wide')).toEqual({
            tag: 'scalar',
            value: { word: '18446744073709551615', type: 'U64' },
        });
        expect(named(v, 'yes')).toEqual({ tag: 'bool', value: true });
        expect(named(v, 'text')).toEqual(str('tab\t, é and 🎈'));
        expect(named(v, 'nothing')).toEqual(tuple());
    });

    it('keeps nested aggregates with their labels, constructors and tags', () => {
        const v = values(`type Point := {x: Int, y: Int}
type Shape := [Dot(Point), Empty]
const point = Point.{y: 2, x: 1}
const shape = Shape.Dot(point)
const record = {name: "n", items: [: 1, 2 :], more: [(1, 'c')]}
const maybe = Some(Some(3))
none :: Option(Int)
const none = None
const mixed = [A(1, "x"), B]
const empty = Shape.Empty`);
        const x = { name: 'x', value: int(1) },
            y = { name: 'y', value: int(2) };
        const p: ConstantValue = {
            tag: 'construct',
            name: at('Point'),
            items: [{ tag: 'record', fields: [x, y] }],
        };
        expect(named(v, 'point')).toEqual(p);
        expect(named(v, 'shape')).toEqual({ tag: 'construct', name: 'Dot', items: [p] });
        expect(named(v, 'empty')).toEqual({ tag: 'construct', name: 'Empty', items: [] });
        expect(named(v, 'record')).toEqual({
            tag: 'record',
            fields: [
                { name: 'items', value: { tag: 'vector', items: [int(1), int(2)] } },
                {
                    name: 'more',
                    value: list(tuple(int(1), { tag: 'scalar', value: { char: 'c' } })),
                },
                { name: 'name', value: str('n') },
            ],
        });
        const some = (value: ConstantValue): ConstantValue => ({
            tag: 'construct',
            name: 'Some',
            items: [value],
        });
        expect(named(v, 'maybe')).toEqual(some(some(int(3))));
        expect(named(v, 'none')).toEqual({ tag: 'construct', name: 'None', items: [] });
        // A structural union's cases are not a nominal type's constructors.
        expect(named(v, 'mixed')).toEqual(
            list(
                { tag: 'variant', name: 'A', items: [int(1), str('x')] },
                { tag: 'variant', name: 'B', items: [] },
            ),
        );
    });

    it('keeps one value for a polymorphic constant, whatever it is used at', () => {
        const source = `const nothing = []
ints :: List(Int)
const ints = nothing
strings :: List(String)
const strings = nothing
const both = (ints, strings, nothing)`;
        const checked = program(source);
        const pool = evaluateConstants(checked);
        const entry = pool.get(
            checked.units.find((u) => u.definition?.endsWith('%40source%40nothing'))!.definition!,
        )!;
        expect(entry.value).toEqual(list());
        expect(entry.quantified).toHaveLength(1);
        expect(entry.type).toMatchObject({ tag: 'con', name: 'List' });
        expect(named(values(source), 'both')).toEqual(tuple(list(), list(), list()));
        // Each use is the same data, at the type it is used at.
        expect(pool.get(entry.definition.replace('nothing', 'ints'))!.type).toMatchObject({
            args: [{ name: 'Int' }],
        });
    });

    it('computes with functions, other constants and forward references', () => {
        const v = values(`const total = sum(table) + offset
fn sum(xs) {
    match xs {
        [] -> 0
        [head, ...tail] -> head + sum(tail)
    }
}

const table = [1, 2, 3, 4]
const offset = limit * 2
const limit = 10`);
        expect(named(v, 'total')).toEqual(int(30));
        expect(named(v, 'offset')).toEqual(int(20));
    });

    it('evaluates a constant once, however often it is read', () => {
        // Evaluating a constant again for each read takes 2^60 steps here.
        const steps = Array.from({ length: 60 }, (_, n) => `const c${n + 1} = c${n} + c${n}`);
        const v = values(`const c0 = 1\n${steps.join('\n')}`, {}, { maxSteps: 1000 });
        expect(named(v, 'c60')).toEqual(int(2n ** 60n));
    });

    it('evaluates constants nobody reads, in an order that does not change', () => {
        const source = `const last = first + 1
const unread = [1, 2, 3]
const first = 1`;
        const names = (pool: ReturnType<typeof evaluateConstants>) =>
            pool.entries.map((e) => decodeURIComponent(e.definition.split('/').at(-1)!));
        const pool = evaluateConstants(program(source));
        // Readers come after what they read.
        expect(names(pool)).toEqual([at('first'), at('last'), at('unread')]);
        expect(names(evaluateConstants(program(source)))).toEqual(names(pool));
    });

    it('catches what an initializer catches', () => {
        const v = values(`fn divide(a: Int, b: Int) { a / b }
const safe = try { divide(1, 0) } catch { _ -> -1 }`);
        expect(named(v, 'safe')).toEqual(int(-1));
    });

    it('evaluates dual mode, and shares nothing a later read can change', () => {
        const v = values(
            `// laminar: dual
const v = [: 1, 2 :]
const w = try { let mut x = dup(v)
 x[0] := 9
 x } catch { _ -> [: :] }`,
            { mode: 'dual' },
        );
        expect(named(v, 'v')).toEqual({ tag: 'vector', items: [int(1), int(2)] });
        expect(named(v, 'w')).toEqual({ tag: 'vector', items: [int(9), int(2)] });
    });

    it('does not let a pure-mode read change the constant it read', () => {
        const v = values(`const v = [: 1, 2 :]
const w = try { let x = v
 x[0] := 9
 x } catch { _ -> [: :] }
const again = v`);
        expect(named(v, 'v')).toEqual({ tag: 'vector', items: [int(1), int(2)] });
        expect(named(v, 'w')).toEqual({ tag: 'vector', items: [int(9), int(2)] });
        expect(named(v, 'again')).toEqual(named(v, 'v'));
    });

    it('freezes what it keeps', () => {
        const [entry] = evaluateConstants(program('const a = [(1, "x")]')).entries;
        expect(Object.isFrozen(entry)).toBe(true);
        expect(Object.isFrozen((entry!.value as { items: unknown[] }).items)).toBe(true);
    });
});

describe('failing constants', () => {
    const initializerOf = (source: string, text: string) => source.indexOf(text);
    /** Where the diagnostic points, as the compiler reports it. */
    const reported = (source: string, options: Options = {}, budget = {}) => {
        const checked = program(source, options);
        try {
            evaluateConstants(checked, budget);
        } catch (error) {
            const found = backendError(error, source, checked);
            return found.diagnostics[0]!;
        }
        throw Error('The constants were evaluated');
    };

    it('stops at a constant read while it is evaluated, through a helper', () => {
        const source = `fn through() { first }
const first = through() + 1`;
        const error = failure(source);
        expect(error.code).toBe('constant-cycle');
        expect(error.message).toContain('`first` is read while it is being evaluated');
        expect(error.message).toContain('first -> first');
        const found = reported(source);
        expect(found.primary!.span.start).toBe(initializerOf(source, 'through() + 1'));
        // The read inside the helper explains how.
        expect(found.related.map((r) => r.span.start)).toEqual([initializerOf(source, 'first }')]);
        expect(found.related[0]!.label).toContain('`first` is read here');
    });

    it('names the whole chain of a longer cycle', () => {
        const error = failure(`fn viaB() { b }
fn viaA() { a }
const a = viaB()
const b = viaA()`);
        expect(error.code).toBe('constant-cycle');
        expect(error.message).toContain('a -> b -> a');
        expect(error.related).toHaveLength(2);
    });

    it('stops at an initializer that does not finish', () => {
        const source = `fn spin(n: Int) { spin(n + 1) }
const forever = spin(0)`;
        const error = failure(source, {}, { maxSteps: 10_000 });
        expect(error.code).toBe('constant-budget');
        expect(error.message).toContain('`forever`');
        expect(error.message).toContain('10000 steps');
        const found = reported(source, {}, { maxSteps: 10_000 });
        expect(found.primary!.span.start).toBe(initializerOf(source, 'spin(0)'));
    });

    it('charges steps to the constant that takes them', () => {
        // Each `count` takes about 1600 steps, so reading both would not fit in 1700.
        const source = `const both = heavy + other
fn count(n: Int) { if dup(~n) == 0 then 0 else count(n - 1) + 1 }
const heavy = count(100)
const other = count(100) + 1`;
        expect(named(values(source, {}, { maxSteps: 1700 }), 'both')).toEqual(int(201));
        const error = failure(source, {}, { maxSteps: 1000 });
        expect(error.code).toBe('constant-budget');
        expect(error.message).toContain('`heavy`');
    });

    it('stops at an error that escapes, wherever it is read, and says where it came from', () => {
        const source = `fn divide(a: Int, b: Int) { a / b }
const failing = divide(1, 0)
const reader = failing + 1`;
        // Strict checking refuses it before it can be evaluated.
        expect(() => program(source)).toThrow();
        const error = failure(source, { typeErrors: 'defer' });
        expect(error.code).toBe('constant-uncaught');
        expect(error.message).toContain('`failing`');
        expect(error.message).toContain('DivisionByZero');
        const found = reported(source, { typeErrors: 'defer' });
        expect(found.primary!.span.start).toBe(initializerOf(source, 'divide(1, 0)'));
    });

    it('stops at an unread constant that fails', () => {
        expect(failure('const unused = 1 / 0\nconst used = 1', { typeErrors: 'defer' }).code).toBe(
            'constant-uncaught',
        );
    });

    it('stops at a deferred type error that it reaches', () => {
        const source = `bad :: () => Int
fn bad() { 1 + "x" }
const a = bad()`;
        const error = failure(source, { typeErrors: 'defer' });
        expect(error.code).toBe('constant-trap');
        expect(error.message).toContain('type-mismatch');
        const found = reported(source, { typeErrors: 'defer' });
        // The initializer, and the deferred error in the helper as the related place.
        expect(found.primary!.span.start).toBe(source.lastIndexOf('bad()'));
        expect(found.related.map((r) => r.span.start)).toEqual([initializerOf(source, '1 + "x"')]);
    });

    it('does not stop at a type error that it does not reach', () => {
        const source = `bad :: () => Int
fn bad() { 1 + "x" }
const a = 1`;
        expect(named(values(source, { typeErrors: 'defer' }), 'a')).toEqual(int(1));
    });

    it('stops at a value that is a function', () => {
        for (const source of [
            'fn double(x) { x * 2 }\nconst f = double',
            'const f = fn (x) { x + 1 }',
            'const pair = (1, fn (x) { x })',
        ]) {
            const error = failure(source);
            expect(error.code).toBe('constant-unsupported');
            expect(error.message).toContain('is a function');
        }
        expect(failure('const pair = (1, fn (x) { x })').message).toContain('its value at .1');
    });

    it('stops at a value that is too large', () => {
        const error = failure('const big = [1, 2, 3, 4, 5, 6]', {}, { maxValues: 4 });
        expect(error.code).toBe('constant-budget');
        expect(error.message).toContain('`big`');
        expect(() => values('const fine = [1, 2, 3]', {}, { maxValues: 4 })).not.toThrow();
    });

    it('stops at a value nested too deeply to keep', () => {
        const source = `type Chain := [End, Link(Chain)]
fn chain(n: Int) {
    if dup(~n) == 0 then Chain.End else Chain.Link(chain(n - 1))
}
const deep = chain(15000)`;
        const error = failure(source, {}, { maxSteps: 100_000_000 });
        expect(error.code).toBe('constant-budget');
        expect(error.message).toContain('`deep`');
        expect(error.message).toContain('nested too deeply');
    });
});

describe('hostless evaluation', () => {
    /** The program with the constant `a` replaced by the function `g`, called as a constant. */
    const calling = (source: string): TypedProgram => {
        const copy = structuredClone(program(source)) as TypedProgram;
        const find = (name: string) =>
            copy.units.findIndex((u) => u.definition?.endsWith(`%40source%40${name}`));
        const [constant, caller] = [find('a'), find('g')];
        const { id, definition } = copy.units[constant]!;
        copy.units[constant] = {
            ...structuredClone(copy.units[caller]!),
            id,
            definition,
            constant: true,
        };
        return copy;
    };

    it('does not give a constant a service of the host', () => {
        // Checking refuses an initializer that performs an effect, so make one the IR can.
        const bad = calling(`fn f() { print("hello") }
fn g() { f() }
const a = 1`);
        let error: unknown;
        try {
            evaluateConstants(bad);
        } catch (found) {
            error = found;
        }
        expect(error).toBeInstanceOf(ConstantDiagnostic);
        expect((error as ConstantDiagnostic).code).toBe('constant-host');
        expect((error as ConstantDiagnostic).message).toContain('`print`');
        expect((error as ConstantDiagnostic).message).toContain('needs the host');
    });

    it('does not run top-level expressions or tests', () => {
        const source = `const a = 1
test "never" { assertEqual(1, 2) }
try { print("never") } catch { _ -> () }`;
        expect(named(values(source), 'a')).toEqual(int(1));
    });

    it('refuses an initializer that reaches an effect, before any evaluation', () => {
        for (const source of ['fn f() print("x")\nconst a = f()', 'const a = sleep(1)'])
            expect(() => program(source)).toThrow(/effect|no effects/);
    });
});

describe('what the IR says about constants', () => {
    const reads = (typed: TypedProgram) => {
        const found: { definition: string; type: string }[] = [];
        const visit = (block: IRBlock) => {
            for (const i of block.instructions) {
                if (i.op === 'call' && i.constant !== undefined)
                    found.push({
                        definition: decodeURIComponent(i.constant.split('/').at(-1)!),
                        type: JSON.stringify(i.out.type),
                    });
                nestedBlocks(i).forEach(visit);
            }
        };
        for (const u of typed.units) [u.entry, ...u.functions.map((f) => f.body)].forEach(visit);
        return found;
    };

    it('marks each constant definition and each read of one', () => {
        const typed = program(`const a = 1
const b = a + 1
fn f() { b }
fn g() { 2 }
f() + g()`);
        const marked = typed.units.filter((u) => u.constant).map((u) => u.definition!);
        expect(marked.map((d) => decodeURIComponent(d.split('/').at(-1)!))).toEqual([
            at('a'),
            at('b'),
        ]);
        expect(reads(typed).map((r) => r.definition)).toEqual([at('a'), at('b')]);
        expect(reads(typed)[0]!.type).toContain('Int');
        // The read is still a call of the definition's function.
        expect(typed.units.some((u) => u.definition && !u.constant)).toBe(true);
    });

    it('still runs a program that has them, in either mode', () => {
        for (const mode of ['pure', 'dual'] as const) {
            const typed = checkSource(
                `const a = 20
const b = a + 1
fn f() { b * 2 }
f()`,
                { mode },
            );
            expect(executeTypedProgram(typed)).toBe(42);
        }
    });

    it('marks a constant that deferred checking recovered', () => {
        const typed = program(
            `a :: Int
const a = 1 + "x"
a`,
            { typeErrors: 'defer' },
        );
        expect(typed.units.find((u) => u.definition?.endsWith('%40source%40a'))!.constant).toBe(
            true,
        );
    });
});

describe('a program lowered without its nominal types', () => {
    it('still keeps the values of nominal types', () => {
        const typed = { ...program('const a = Some(1)\nconst b = [None]') } as TypedProgram;
        delete (typed as { nominalTypes?: unknown }).nominalTypes;
        expect(evaluateConstants(typed).entries).toHaveLength(2);
    });
});

describe('finalizing constants', () => {
    const finalized = (source: string, options: Options = {}) =>
        checkSource(source, { mode: 'dual', ...options });
    /** The instructions of a unit, those of its functions and nested blocks included. */
    const code = (unit: IRUnit): Instruction[] => {
        const found: Instruction[] = [];
        const visit = (block: IRBlock) => {
            for (const i of block.instructions) {
                found.push(i);
                nestedBlocks(i).forEach(visit);
            }
        };
        [unit.entry, ...unit.functions.map((f) => f.body)].forEach(visit);
        return found;
    };
    const unitOf = (typed: TypedProgram, name: string) =>
        typed.units.find((u) => u.definition?.endsWith(`%40source%40${name}`))!;
    const source = `fn fib(n: Int) { if n < 2 then n else fib(n - 1) + fib(n - 2) }
const size = fib(10)
const word = "w\${size}"
const table = [fib(3), fib(4)]
fn use() { (size, word, table) }
use()`;

    it('gives the program the value of every constant, as the evaluator found it', () => {
        const typed = finalized(source);
        expect(typed.constants).toEqual(
            evaluateConstants(program(source, { mode: 'dual' })).entries,
        );
        expect(typed.constants!.map((e) => e.value)).toEqual([
            int(55),
            str('w55'),
            list(int(2), int(3)),
        ]);
        expect(executeTypedProgram(typed)).toEqual([55, 'w55', [2, 3]]);
    });

    it('leaves a program without constants as it is', () => {
        const typed = program('fn f() 1\nf()', { mode: 'dual' });
        expect(finalizeConstants(typed)).toBe(typed);
        expect(finalized('fn f() 1\nf()').constants).toBeUndefined();
    });

    it('makes each constant a builder of its value, with none of the initializer in it', () => {
        const typed = finalized(source);
        for (const unit of typed.units.filter((u) => u.constant))
            expect(code(unit).filter((i) => i.op === 'call' || i.op === 'native')).toEqual([]);
        expect(code(unitOf(typed, 'table')).map((i) => i.op)).toEqual([
            'closure',
            'construct',
            'constant',
            'construct',
            'constant',
            'construct',
        ]);
        expect(typed.units.filter((u) => u.constant).map((u) => u.functions.length)).toEqual([
            1, 1, 1,
        ]);
    });

    it('reads a scalar or string constant as a literal, and keeps the other reads', () => {
        const typed = finalized(source);
        const reader = code(unitOf(typed, 'use'));
        const calls = reader.filter((i) => i.op === 'call');
        expect(calls.map((i) => i.op === 'call' && i.constant)).toEqual([
            unitOf(typed, 'table').definition,
        ]);
        expect(reader.flatMap((i) => (i.op === 'constant' ? [i.value] : []))).toEqual([
            { int: '55' },
        ]);
        expect(reader.flatMap((i) => (i.op === 'string' ? [i.head] : []))).toEqual(['w55']);
        // Nothing names the constants that are now literals.
        const named = reader.flatMap((i) => (i.op === 'global' ? [i.instance.definition] : []));
        expect(named).toEqual([unitOf(typed, 'table').definition!]);
    });

    it('takes a value already found for a constant, and what reads it sees that', () => {
        const raw = program(source, { mode: 'dual' });
        const found = evaluateConstants(raw);
        const size = found.entries.find((e) => e.definition.endsWith('%40size'))!;
        const known = constantPool([{ ...size, value: int(99) }]);
        const typed = finalizeConstants(raw, { known });
        expect(typed.constants!.map((e) => e.value)).toEqual([
            int(99),
            str('w99'),
            list(int(2), int(3)),
        ]);
        expect(executeTypedProgram(typed)).toEqual([99, 'w99', [2, 3]]);
    });

    it('shares the values of a program between its tests', () => {
        const tests = checkProgramTests(
            programSource(
                `// laminar: dual\nconst size = 21 * 2\ntest "a" { assertEqual(size, 42) }\ntest "b" { assertEqual(size, 42) }`,
                {},
            ),
            { mode: 'dual' },
        );
        expect(tests).toHaveLength(2);
        const [a, b] = tests.map((t) => ('program' in t ? t.program?.constants?.[0] : undefined));
        expect(a!.value).toEqual(int(42));
        expect(b).toBe(a);
    });

    it('stops a compilation at a constant that cannot be evaluated, where its source is', () => {
        const text = 'fn f() { throw Boom }\nconst c = f()\n';
        try {
            checkSource(text, { mode: 'dual', typeErrors: 'defer' });
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            const [found] = (error as CompileError).diagnostics;
            expect(found!.code).toBe('constant-uncaught');
            // The span is where the initializer, `f()`, is.
            expect(text.slice(found!.primary!.span.start).startsWith('f()')).toBe(true);
            return;
        }
        throw Error('The program was compiled');
    });

    it('keys what it makes by the values, so a cache holds each only for its own', () => {
        const cache = new ItemCache();
        const optimized = (value: number) => {
            const typed = checkSource(`const a = ${value}\nfn use() { a + 1 }\nuse()`, {
                mode: 'dual',
                session: sessionOf(cache),
            });
            const unit = prepareProgram(typed, undefined, cache.units).body.units.find((u) =>
                u.definition?.endsWith('%40use'),
            )!;
            return code(unit).flatMap((i) => (i.op === 'constant' ? [i.value] : []));
        };
        expect(optimized(1)).toEqual([{ int: '1' }, { int: '1' }]);
        const hits = cache.units.stats.optimizedHits;
        expect(optimized(1)).toEqual([{ int: '1' }, { int: '1' }]);
        expect(cache.units.stats.optimizedHits - hits).toBeGreaterThanOrEqual(2);
        expect(optimized(5)).toEqual([{ int: '5' }, { int: '1' }]);
    });
});

describe('constants on the direct Wasm target', () => {
    const samples = implSamples.filter((s) => s.name.includes('computed constants'));
    it('has a sample to run', () => {
        expect(samples.length).toBeGreaterThan(0);
    });
    for (const sample of samples)
        it(sample.name, () => {
            const typed = typedProgram(sample.source);
            expect(typed.constants).toBeDefined();
            const bytes = emitWasm(
                compileConcreteProgram(typed, wasmTarget(), [
                    { unit: typed.units.at(-1)!.id, arguments: [] },
                ]),
            );
            expect(WebAssembly.validate(bytes)).toBe(true);
            expect(runWasm(bytes).results).toEqual([sample.expected]);
        });
});
