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
    runTests,
} from './backend/checked-source.ts';
import { moduleOptions } from './backend/module-fixtures.ts';
import { programSource } from '../src/frontend.ts';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { backendAvailable } from './backend/backends.ts';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { writeSupportFiles } from '../src/backends/ts/build.ts';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import {
    compileLinear,
    compileSource,
    compileTs,
    compileWasmSource,
} from './backend/checked-source.ts';
import { cTestTarget } from './backend/test-target.ts';
import { goTarget } from '../src/backend/target.ts';
import { lowerWasm } from '../src/backends/wasm/lower.ts';
import type { WasmModule } from '../src/backends/wasm/syntax.ts';
import { irPlain } from '../src/typed-ir/typed-ir.ts';
import { lowerCheckedUnits } from '../src/module-check.ts';
import { constantEvaluationHooks, evaluateConstants } from '../src/eval-constants.ts';
import { finalizeConstants, verifyFinalizedConstants } from '../src/finalize-constants.ts';
import {
    ConstantDiagnostic,
    constantName,
    constantPool,
    type ConstantValue,
} from '../src/constants.ts';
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

type Options = { typeErrors?: 'strict' | 'defer' };

/** The units as lowered, each constant's initializer in its unit: what is evaluated. */
const program = (source: string, options: Options = {}) => {
    // Only dual mode has constants.
    const given = { mode: 'dual' as const, ...options };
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

describe('session reuse of computed constants', () => {
    function settling<T>(expected: string[], run: () => T): T {
        const actual: string[] = [];
        constantEvaluationHooks.settled = (definition) => actual.push(constantName(definition));
        try {
            const result = run();
            expect(actual).toEqual(expected);
            return result;
        } finally {
            delete constantEvaluationHooks.settled;
        }
    }

    it('invalidates only readers of changed helpers and imported constants', () => {
        const session = sessionOf(new ItemCache());
        function compile(helper: number, scale: number, unrelated: number, expected: string[]) {
            const source = `// laminar: dual
import Limits
fn helper() { ${helper} }
fn via() { helper() }
const base = via()
const joined = (base, Limits.scale)
const sibling = [1, 2]
fn other() { ${unrelated} }
joined`;
            const options = moduleOptions({
                '/app/Limits.lm': `// laminar: dual
type Limits := []
impl Limits { const scale = ${scale} }`,
            });
            const warm = settling(expected, () => checkSource(source, { ...options, session }));
            const cold = checkSource(source, options);
            expect(warm.constants).toEqual(cold.constants);
            expect(executeTypedProgram(warm)).toEqual(executeTypedProgram(cold));
        }
        compile(1, 5, 0, ['Limits.scale', 'base', 'joined', 'sibling']);
        compile(1, 5, 0, []);
        compile(1, 5, 2, []);
        compile(3, 5, 2, ['base', 'joined']);
        compile(3, 6, 2, ['Limits.scale', 'joined']);
    });

    it('replays forward reads after eviction without following an untaken cycle', () => {
        const source = `fn viaFirst() { first }
const first = second + 1
const second = if true then 4 else viaFirst()`;
        for (const maxUnits of [1, 10]) {
            const session = sessionOf(new ItemCache({ maxUnits }));
            const compile = () => checkSource(source, { mode: 'dual', session }).constants;
            const cold = settling(['second', 'first'], compile);
            expect(settling(maxUnits === 1 ? ['second'] : [], compile)).toEqual(cold);
            expect(settling(maxUnits === 1 ? ['first'] : [], compile)).toEqual(cold);
        }
    });

    it('remembers already satisfied reads when declarations move', () => {
        const session = sessionOf(new ItemCache());
        const compile = (source: string) =>
            checkSource(source, { mode: 'dual', session }).constants;
        const cold = settling(['a', 'b'], () => compile('const a = 2\nconst b = a + a'));
        expect(settling([], () => compile('const b = a + a\nconst a = 2'))).toEqual(cold);
    });

    it('publishes no partial results and retries a failing unused initializer until repaired', () => {
        const session = sessionOf(new ItemCache());
        const compile = (n: number, divisor: number) =>
            checkSource(
                `const sibling = 1
const changed = ${n}
const unused = 4 / ${divisor}`,
                { mode: 'dual', typeErrors: 'defer', session },
            );
        settling(['sibling', 'changed', 'unused'], () => compile(2, 2));
        for (let i = 0; i < 2; i++)
            settling(['changed'], () => expect(() => compile(3, 0)).toThrow('unused'));
        settling(['changed', 'unused'], () => compile(3, 1));
    });

    it('respects both budgets and isolates values supplied by the same-check path', () => {
        const cache = new ItemCache();
        const options = { mode: 'dual' as const, session: sessionOf(cache) };
        const source = 'const a = 1 + 1\nconst b = (a, a)';
        const lowered = lowerCheckedUnits(analyzeProgram(programSource(source, options), options));
        const lowering = cache.units;
        const cold = finalizeConstants(lowered, { lowering });
        for (const budget of [{ maxSteps: 4 }, { maxValues: 1 }])
            expect(() => finalizeConstants(lowered, { lowering, ...budget })).toThrow(
                ConstantDiagnostic,
            );
        const known = constantPool([{ ...cold.constants![0]!, value: int(9) }]);
        const supplied = settling(['b'], () => finalizeConstants(lowered, { lowering, known }));
        expect(supplied.constants![1]!.value).toEqual(tuple(int(9), int(9)));
        expect(settling([], () => finalizeConstants(lowered, { lowering })).constants).toEqual(
            cold.constants,
        );
    });
});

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

    it('shares nothing a later read can change', () => {
        const v = values(
            `const v = [: 1, 2 :]
const w = try { let mut x = dup(v)
 x[0] := 9
 x } catch { _ -> [: :] }
const again = v`,
        );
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
        // Each `count` takes about 1800 steps, so reading both would not fit in 1850.
        const source = `const both = heavy + other
fn count(n: Int) { if n == 0 then 0 else count(n - 1) + 1 }
const heavy = count(100)
const other = count(100) + 1`;
        expect(named(values(source, {}, { maxSteps: 1850 }), 'both')).toEqual(int(201));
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
    if n == 0 then Chain.End else Chain.Link(chain(n - 1))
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

    it('still runs a program that has them', () => {
        const typed = checkSource(
            `const a = 20
const b = a + 1
fn f() { b * 2 }
f()`,
            { mode: 'dual' },
        );
        expect(executeTypedProgram(typed)).toBe(42);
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
        expect(typed.constants).toEqual(evaluateConstants(program(source)).entries);
        expect(typed.constants!.map((e) => e.value)).toEqual([
            int(55),
            str('w55'),
            list(int(2), int(3)),
        ]);
        expect(executeTypedProgram(typed)).toEqual([55, 'w55', [2, 3]]);
    });

    it('leaves a program without constants as it is', () => {
        const typed = program('fn f() 1\nf()');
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

    it('reads a scalar constant as a literal, and keeps the reads of what has storage', () => {
        const typed = finalized(source);
        const reader = code(unitOf(typed, 'use'));
        const calls = reader.filter((i) => i.op === 'call');
        // A string is bytes that a target keeps somewhere, so it is read like an aggregate.
        expect(calls.map((i) => i.op === 'call' && i.constant)).toEqual([
            unitOf(typed, 'word').definition,
            unitOf(typed, 'table').definition,
        ]);
        expect(reader.flatMap((i) => (i.op === 'constant' ? [i.value] : []))).toEqual([
            { int: '55' },
        ]);
        expect(reader.filter((i) => i.op === 'string')).toEqual([]);
        // Nothing names the constant that is now a literal.
        const named = reader.flatMap((i) => (i.op === 'global' ? [i.instance.definition] : []));
        expect(named).toEqual([
            unitOf(typed, 'word').definition!,
            unitOf(typed, 'table').definition!,
        ]);
    });

    it('takes a value already found for a constant, and what reads it sees that', () => {
        const raw = program(source);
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
    // Every sample with a constant, which the other targets run in impl-execution.test.ts.
    const samples = implSamples.filter((s) => /\bconst /.test(s.source));
    it('has samples to run', () => {
        expect(samples.length).toBeGreaterThan(0);
    });
    for (const sample of samples)
        it(sample.name, () => {
            const compiled = compileWasmSource(checkedEntry(sample.source));
            expect(WebAssembly.validate(compiled.bytes)).toBe(true);
            expect(runWasm(compiled.bytes).results).toEqual([returned(sample.expected)]);
        });
});

/** The definition of a constant, as the program's units name it. */
const definitionOf = (typed: TypedProgram, name: string) =>
    typed.units.find((u) => u.definition?.endsWith(`%40source%40${name}`))!.definition!;

describe('the permanent storage of constants', () => {
    const source = `// laminar: dual
const table = [:1, 2, 3:]
const word = "word"
const shape = (word, [:"a", "b":])
fn size(v) {
    let mut c = dup(v)
    Vector.size(~c)
}
fn spin(n, total) {
    if n == 0 then total else {
        let t = table
        let s = shape
        spin(n - 1, total + size(t) + size(table))
    }
}
(table, table, word, word, shape, shape, spin(50, 0))`;
    const typed = () => checkSource(source, { mode: 'dual' });

    describe('the reference evaluator', () => {
        /** A program that reads constants of `size` elements, however many times. */
        const reading = (size: number, turns: number) => `// laminar: dual
const table = [:${Array.from({ length: size }, (_, n) => n).join(', ')}:]
const shape = ("word", table)
fn size(v) {
    let mut c = dup(v)
    Vector.size(~c)
}
fn spin(n, total) {
    if n == 0 then total else {
        let t = table
        let s = shape
        spin(n - 1, total + size(t) + size(table))
    }
}
spin(${turns}, 0)`;
        const steps = (source: string) => {
            let count = 0;
            const result = executeTypedProgram(checkSource(source, { mode: 'dual' }), {
                onStep: () => count++,
            });
            return { count, result };
        };

        it('reads a constant for the same, whatever its size, and never builds it', () => {
            const small = steps(reading(3, 40));
            const large = steps(reading(300, 40));
            expect(small.result).toBe(40 * 6);
            expect(large.result).toBe(40 * 600);
            // The copies (`dup`) cost what a copy costs, which the builders do not: a read
            // that built its value would take a step for each of 300 elements.
            expect(large.count - small.count).toBeLessThan(40 * 4 * 10);
            const before = steps(reading(300, 0)).count;
            expect(large.count - before).toBeLessThan(40 * 60);
        });

        it('keeps the values frozen, so that a write through any alias is a fault', () => {
            const program = checkSource(reading(3, 1), { mode: 'dual' });
            expect(program.constants!.length).toBe(2);
            expect(executeTypedProgram(program)).toBe(6);
        });

        it('keeps a value that a copy changed intact', () => {
            const result = executeTypedProgram(
                checkSource(
                    checkedEntry(`// laminar: dual
const grid = [:[:1, 2:], [:3:]:]
{
    let mut a = dup(grid)
    a[0][1] := 9
    (a, grid)
}`),
                    { mode: 'dual' },
                ),
            );
            expect(JSON.stringify(result)).toBe(
                JSON.stringify(
                    returned([
                        [[1, 9], [3]],
                        [[1, 2], [3]],
                    ]),
                ),
            );
        });
    });

    describe('what reaches runtime', () => {
        it('holds no initializer and no read without a value', () => {
            expect(() => verifyFinalizedConstants(typed())).not.toThrow();
        });

        it('refuses a builder that still has code in it', () => {
            const program = typed();
            const damaged = structuredClone(program);
            const unit = damaged.units.find((u) => u.constant)!;
            const body = unit.functions[0]!.body;
            body.instructions.push({
                op: 'native',
                origin: body.origin,
                out: { id: 'stray', type: irPlain({ tag: 'tuple', items: [] }) },
                instance: {
                    definition: 'native/print',
                    arguments: [],
                    type: { tag: 'tuple', items: [] },
                },
                args: [],
            } as Instruction);
            expect(() => verifyFinalizedConstants(damaged)).toThrow(/still runs/);
        });

        it('refuses a read that names no value', () => {
            const damaged = structuredClone(typed());
            damaged.constants = damaged.constants!.filter(
                (e) => e.definition !== definitionOf(damaged, 'table'),
            );
            expect(() => verifyFinalizedConstants(damaged)).toThrow(/has no value/);
        });
    });

    describe('what each target emits', () => {
        const entry = checkedEntry(source);
        /** Occurrences of a text. */
        const count = (text: string, part: string) => text.split(part).length - 1;

        it('builds each constant once, in the C loader, and a read retains the kept value', () => {
            const { code } = compileSource(entry, { target: cTestTarget('test') });
            const builders = [
                ...code.matchAll(/^[\w *]+? (\w+_build)\(void \*environment\) \{/gm),
            ].map((m) => m[1]!);
            expect(builders.length).toBe(3);
            for (const build of builders) {
                // Defined once, called once: from the loader that runs before anything else.
                expect(count(code, `${build}(`)).toBe(2);
                expect(code).toMatch(
                    new RegExp(`lm_load_constants\\(void\\) \\{[^}]*${build}\\(NULL\\)`),
                );
            }
            expect(code).toContain(
                '__attribute__((constructor)) static void lm_load_constants(void)',
            );
            // The reader hands out one more reference to the kept value, whose own count is
            // out of reach of any holder, and its storage is kept apart from the heap's count.
            expect(code).toMatch(
                /return \w*share\w*\(table_pool\);|return vector_share_\w+\(table_pool\);/,
            );
            expect(code).toContain('*kept = SIZE_MAX / 2;');
            expect(code).toContain('if (*refs < SIZE_MAX / 4)');
        });

        it('builds each constant once, in a sync.Once, in Go', () => {
            const { code } = compileSource(entry, { target: goTarget('test') });
            const builders = [...code.matchAll(/^func (\w+_build)\(/gm)].map((m) => m[1]!);
            expect(builders.length).toBe(3);
            for (const build of builders) {
                expect(count(code, `${build}(`)).toBe(2);
                expect(code).toMatch(
                    new RegExp(`\\w+_once\\.Do\\(func\\(\\) \\{ \\w+_kept = ${build}\\(\\) \\}\\)`),
                );
            }
            expect(code).toContain('sync.Once');
        });

        it('builds each constant once, in the start function, in direct Wasm', () => {
            const compiled = compileWasmSource(entry);
            let module: WasmModule | undefined;
            const concrete = compileConcreteProgram(typedProgram(entry), wasmTarget(), [
                { unit: typedProgram(entry).units.at(-1)!.id, arguments: [] },
            ]);
            module = lowerWasm(concrete);
            expect(WebAssembly.validate(compiled.bytes)).toBe(true);
            expect(module.start).toBe('constants_start');
            const builders = module.functions
                .filter((f) => f.name.endsWith('_build'))
                .map((f) => f.name);
            expect(builders.length).toBe(3);
            const callers = (build: string) =>
                module!.functions
                    .filter((f) =>
                        JSON.stringify(f.body, (_, v) =>
                            typeof v === 'bigint' ? String(v) : v,
                        ).includes(`"${build}"`),
                    )
                    .map((f) => f.name);
            for (const build of builders) expect(callers(build)).toEqual(['constants_start']);
        });

        it('builds each constant once, behind a flag, in TypeScript', () => {
            const { code } = compileTs(checkSource(source, { mode: 'dual' }), {});
            const builders = [...code.matchAll(/^function (\w+_build)\(/gm)].map((m) => m[1]!);
            expect(builders.length).toBe(3);
            for (const build of builders) {
                expect(count(code, `${build}(`)).toBe(2);
                expect(code).toMatch(
                    new RegExp(
                        `if \\(!\\w+_ready\\) \\{ \\w+_kept = freezeConstant\\(${build}\\(\\)\\)`,
                    ),
                );
            }
        });
    });

    describe('the value-passing backend', () => {
        // Constants are dual-mode, and the value-passing backend takes no dual-mode program, so
        // it has nothing to keep: it refuses one, and a pure program has no constant to give it.
        it('has no constant to keep', () => {
            const code = (text: string) => {
                try {
                    compileLinear(checkedEntry(text));
                } catch (error) {
                    return (error as { code?: string }).code;
                }
                return undefined;
            };
            expect(code('// laminar: dual\nconst table = [:1, 2:]\ntable')).toBe(
                'unsupported-linear',
            );
            expect(code('const table = [:1, 2:]\ntable')).toBe('pure-constant');
        });
    });

    describe('what a host is given', () => {
        it("gets a copy of a constant of its own from a TypeScript library, never the program's", async () => {
            const code = compileTs(
                checkSource(
                    `// laminar: dual
const table = [:1, 2, 3:]
const names = ["a", "b"]
fn pair() { (table, table) }`,
                    { mode: 'dual' },
                ),
                { exports: [{ name: 'table' }, { name: 'pair' }, { name: 'names' }] },
            ).code;
            const directory = mkdtempSync(join(tmpdir(), 'laminar-constants-'));
            try {
                writeFileSync(join(directory, 'library.ts'), code);
                writeSupportFiles(directory);
                const library = await import(join(directory, 'library.ts'));
                // The program's own reads are one frozen object.
                const [a, b] = library.pair();
                expect(a).toBe(b);
                expect(Object.isFrozen(a)).toBe(true);
                // A constant given to the host is a copy: the host's to change, and not the
                // program's, whose later reads are what they were.
                const mine = library.table();
                expect(mine).not.toBe(library.table());
                expect(Object.isFrozen(mine)).toBe(false);
                mine.items.push(7);
                expect(library.table().items).toEqual([1, 2, 3]);
                expect(library.pair()[0].items).toEqual([1, 2, 3]);
                expect(library.names()).not.toBe(library.names());
            } finally {
                rmSync(directory, { recursive: true, force: true });
            }
        });
    });

    describe('the direct Wasm arena', () => {
        // A read that made its own copy of this list would take 16 bytes of the arena for each of
        // its thousand cells: the 300 reads would take almost five million, of one and a third.
        const big = `// laminar: dual
const table = [${Array.from({ length: 1000 }, (_, n) => n).join(', ')}]
fn touch(xs) { 1 }
fn spin(n, total) {
    if n == 0 then total else spin(n - 1, total + touch(table) + touch(table))
}
spin(300, 0)`;

        it('holds the constants apart from anything a run allocates, which is reset', () => {
            // 20 pages are 1.3 million bytes.
            const compiled = compileWasmSource(checkedEntry(big), { maxMemoryPages: 20 });
            expect(runWasm(compiled.bytes).results).toEqual([returned(600)]);
        });

        it('rewinds the arena to just past them, so a run starts as the last one did', () => {
            const compiled = compileWasmSource(checkedEntry(big), { maxMemoryPages: 20 });
            const first = runWasm(compiled.bytes).results;
            expect(runWasm(compiled.bytes).results).toEqual(first);
        });
    });
});

describe('the constants of a native platform program', () => {
    const app = (platform: string) => `// laminar: dual
app { pf: platform "${platform}" }
import pf.Console

const names = [:"alpha", "beta":]
const greeting = "hello constants"
fn size(v) {
    let mut c = dup(v)
    Vector.size(~c)
}
fn spin(n) {
    if n == 0 then () else {
        let kept = names
        let word = greeting
        spin(n - 1)
    }
}
spin(100)
Console.line("\${greeting}: \${size(names)}")`;
    // Three instances, two of them alive together, and the first destroyed before the last is
    // made: the constants belong to the loaded program, which no instance's end can take away.
    const host = String.raw`#include "bindings.h"
#include <stdio.h>
#include <string.h>
static int lines = 0;
static lm_status line(void *context, lm_view text, lm_line_outcome *out) {
    (void)context;
    *out = (lm_line_outcome){0};
    fwrite(text.data, 1, (size_t)text.length, stdout);
    fputc('\n', stdout);
    lines++;
    out->status = LM_STATUS_OK;
    return out->status;
}
static int round(lm_instance *instance) {
    lm_run_outcome out = {0};
    lm_status status = app_run(instance, &out);
    if (out.owner.release) out.owner.release(out.owner.context);
    return status == LM_STATUS_OK ? 0 : 1;
}
int main(void) {
    lm_host host = {.context = NULL, .host_line = line};
    lm_instance *first = NULL, *second = NULL, *third = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &first, &failure) != LM_STATUS_OK) return 70;
    if (lm_create(&host, &second, &failure) != LM_STATUS_OK) return 70;
    if (round(first) || lm_destroy(first) != LM_STATUS_OK) return 71;
    if (round(second)) return 72;
    if (lm_create(&host, &third, &failure) != LM_STATUS_OK) return 70;
    if (lm_destroy(second) != LM_STATUS_OK) return 73;
    if (round(third) || lm_destroy(third) != LM_STATUS_OK) return 74;
    return lines == 3 ? 0 : 75;
}
`;

    it('outlives every instance, which owns none of it', () => {
        if (!backendAvailable('native')) return;
        const directory = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-constants-native-')));
        try {
            const platform = relative(
                directory,
                join(import.meta.dir, '../examples/platforms/portable-cli'),
            );
            const file = join(directory, 'main.lm');
            writeFileSync(file, app(platform));
            const out = join(directory, 'out');
            const cli = join(import.meta.dir, '../cli/laminar.ts');
            const emitted = spawnSync('bun', [cli, 'emit', file, '--target', 'native', '-o', out], {
                encoding: 'utf8',
            });
            expect(emitted.stderr + emitted.stdout).toContain('emitted');
            writeFileSync(join(out, 'host/host/c/main.c'), host);
            const program = join(directory, 'program');
            const built = spawnSync(
                'clang',
                [
                    '-std=c11',
                    '-Wall',
                    '-Wextra',
                    '-Werror',
                    '-pedantic',
                    ...(process.platform === 'darwin'
                        ? ['-Wno-nullability-extension', '-Wno-nullability-completeness']
                        : []),
                    '-fsanitize=address,undefined',
                    '-fno-sanitize-recover=all',
                    `-I${join(out, 'generated')}`,
                    join(out, 'generated/program.c'),
                    join(out, 'generated/bindings.c'),
                    join(out, 'host/host/c/main.c'),
                    '-o',
                    program,
                    '-lm',
                ],
                { encoding: 'utf8' },
            );
            expect(built.stderr).toBe('');
            const run = spawnSync(program, [], { encoding: 'utf8' });
            expect([run.status, run.stderr, run.stdout]).toEqual([
                0,
                '',
                'hello constants: 2\n'.repeat(3),
            ]);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    }, 120_000);
});

/** The codes a source is refused with, or none. */
const refusals = (source: string, options: Record<string, unknown> = {}) => {
    try {
        checkSource(source, { mode: 'dual', ...options } as Parameters<typeof checkSource>[1]);
    } catch (error) {
        if (error instanceof CompileError) return error.diagnostics.map((d) => d.code);
        throw error;
    }
    return [];
};

describe('reading constants from other places', () => {
    it('reads a constant of an imported module, which may refer forward', () => {
        // A module's constants are its type's, so the module declares that type.
        const files = {
            '/app/Limits.lm': `// laminar: dual
type Limits := []
impl Limits {
    const top = scale * 2
    const scale = 5
    const table = [: dup(top), dup(scale) :]
}`,
        };
        const main = `// laminar: dual
import Limits
test "imported" {
    assertEqual((Limits.top, Limits.table), (10, [: 10, 5 :]))
}`;
        expect(runTests(main, moduleOptions(files)).map((t) => t.failure)).toEqual([undefined]);
    });

    it('stops a compilation at a failing constant of an imported module, unread', () => {
        const files = {
            '/app/Bad.lm': '// laminar: dual\ntype Bad := []\nimpl Bad { const broken = 1 / 0 }\n',
        };
        const found = refusals('// laminar: dual\nimport Bad\nfn f() 1', {
            ...moduleOptions(files),
            typeErrors: 'defer',
        });
        expect(found).toEqual(['constant-uncaught']);
    });

    it('is not stopped by a top-level expression that fails when it runs', () => {
        // The expression is run, not evaluated, so its failure is a run-time one.
        const typed = checkSource('// laminar: dual\nconst a = 1\nthrow Boom\n', {
            mode: 'dual',
            typeErrors: 'defer',
        });
        expect(typed.constants!.map((e) => e.value)).toEqual([int(1)]);
        expect(() => executeTypedProgram(typed)).toThrow();
    });
});

describe('mutating constants through aliases and projections', () => {
    const r = `type R := {items: Vector(Int)}
const r = R.{items: [: 1 :]}`;
    const cases: [string, string, string[]][] = [
        [
            'a mutable binding',
            'const v = [: 1, 2 :]\nfn f() { let mut a = v\n a }',
            ['shared-into-mut'],
        ],
        [
            'a plain binding, assigned',
            'const v = [: 1, 2 :]\nfn f() { let a = v\n a[0] := 9\n a }',
            ['plain-lens'],
        ],
        [
            'a plain binding, lent mutably',
            'const v = [: 1, 2 :]\nfn bump(mut ~x) { x[0] := 9 }\nfn f() { let a = v\n bump(~a)\n a }',
            ['plain-lens'],
        ],
        [
            'a projection of a local',
            `${r}\nfn f() { let x = r\n let mut y = x.items\n y }`,
            ['shared-into-mut'],
        ],
        [
            'a projection of a constant',
            `${r}\nfn f() { let mut y = r.items\n y }`,
            ['field-target'],
        ],
        [
            'a projection assigned in place',
            `${r}\nfn f() { r.items[0] := 9\n r }`,
            ['constant-place'],
        ],
        [
            'a copy of a vector',
            'const v = [: 1, 2 :]\nfn f() { let mut a = dup(v)\n a[0] := 9\n a }',
            [],
        ],
        [
            'a copy of a projection',
            `${r}\nfn f() { let x = r\n let mut y = dup(x.items)\n y[0] := 9\n y }`,
            [],
        ],
    ];
    for (const [name, source, expected] of cases)
        it(`${expected.length ? 'refuses' : 'allows'} ${name}`, () => {
            expect(refusals(source)).toEqual(expected);
        });

    it('keeps the value for later reads after a scope has copied and changed it', () => {
        const source = `// laminar: dual
type R := {items: Vector(Int)}
const r = R.{items: [: 1, 2 :]}
fn scoped() {
    let total = {
        let x = r
        let mut y = dup(x.items)
        y[0] := 7
        y
    }
    total
}
test "a later read is the constant" {
    let whole = r
    assertEqual((scoped(), whole.items), ([: 7, 2 :], [: 1, 2 :]))
    assertEqual(scoped(), [: 7, 2 :])
    assertEqual(whole.items, [: 1, 2 :])
}`;
        expect(runTests(source, { mode: 'dual' }).map((t) => t.failure)).toEqual([undefined]);
        // A later arena reset on the direct Wasm target cannot take the constant either.
        const entry = `${source.replace(/test "[^]*$/, '')}{\n    let whole = r\n    (scoped(), whole.items, scoped(), whole.items)\n}`;
        expect(runWasm(compileWasmSource(checkedEntry(entry)).bytes).results).toEqual([
            returned([
                [7, 2],
                [1, 2],
                [7, 2],
                [1, 2],
            ]),
        ]);
    });
});

describe('constants at the command line', () => {
    const cli = join(import.meta.dir, '../cli/laminar.ts');
    const withFile = (text: string) => {
        const directory = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-constants-cli-')));
        const file = join(directory, 'main.lm');
        writeFileSync(file, text);
        return { directory, file };
    };
    const laminar = (command: string, file: string, ...rest: string[]) =>
        spawnSync('bun', [cli, command, file, ...rest], { encoding: 'utf8' });

    it('checks a file of constants only', () => {
        const { directory, file } = withFile(`// laminar: dual
const limits = [: 1, 2, 3 :]
const record = {name: "n", items: limits}
const twice = (record, limits)
`);
        try {
            const checked = laminar('check', file);
            expect([checked.status, checked.stdout.trim()]).toEqual([0, `${file}: ok`]);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it('refuses a file of constants with a failing one, under the strict check', () => {
        const { directory, file } = withFile('// laminar: dual\nconst bad = 1 / 0\n');
        try {
            const checked = laminar('check', file);
            expect(checked.status).toBe(1);
            expect(checked.stdout + checked.stderr).toContain('[uncaught-error]');
            expect(checked.stdout + checked.stderr).not.toContain('constant-uncaught');
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it('run reports a failing constant before any cell runs', () => {
        const { directory, file } = withFile('// laminar: dual\nconst bad = 1 / 0\n"cell ran"\n');
        try {
            const ran = laminar('run', file, '--target', 'reference');
            expect(ran.status).toBe(1);
            expect(ran.stderr).toContain('[constant-uncaught]');
            expect(ran.stdout).not.toContain('cell ran');
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it('test reports a failing constant before any test runs', () => {
        const { directory, file } = withFile(
            '// laminar: dual\nconst bad = 1 / 0\ntest "never" { assertEqual(1, 1) }\n',
        );
        try {
            const tested = laminar('test', file, '--target', 'reference');
            expect(tested.status).toBe(1);
            expect(tested.stderr).toContain('[constant-uncaught]');
            expect(tested.stdout).not.toContain('never');
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it('run stops at a helper-mediated cycle before any cell runs', () => {
        const cycle = withFile(
            '// laminar: dual\nfn through() { first }\nconst first = through() + 1\n"cell ran"\n',
        );
        try {
            const ran = laminar('run', cycle.file, '--target', 'reference');
            expect(ran.status).toBe(1);
            expect(ran.stderr).toContain('[constant-cycle]');
            expect(ran.stdout).not.toContain('cell ran');
        } finally {
            rmSync(cycle.directory, { recursive: true, force: true });
        }
    });
});
