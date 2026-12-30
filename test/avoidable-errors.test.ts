import { describe, expect, it } from 'bun:test';
import { goTarget } from '../src/backend/target.ts';
import { compileTs } from '../src/compiler.ts';
import { lowerLinearProgram } from '../src/linear-ir/lower-linear.ts';
import { verifyLinearProgram } from '../src/linear-ir/verify-linear.ts';
import { optimizeTypedProgram } from '../src/optimized-ir/optimize.ts';
import {
    avoidableError,
    isAvoidableError,
    ruledOutError,
    runtimeImportErrors,
} from '../src/runtime-imports.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import { nestedBlocks, type Instruction, type TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { directWasmTarget } from '../src/wasm-target.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import {
    checkSource,
    checkSourceWithItems,
    compileSource,
    CompileError,
} from './backend/checked-source.ts';
import { cTestTarget } from './backend/test-target.ts';

/** The errors that the type of `name` lists. */
const thrown = (source: string, name = 'f'): string[] =>
    checkSourceWithItems(source)
        .items.find((i) => i.name === name)!
        .throws?.map((t) => t.type) ?? [];

const errorCode = (source: string): string | undefined => {
    try {
        checkSource(source);
        return undefined;
    } catch (error) {
        if (error instanceof CompileError) return error.code;
        throw error;
    }
};

describe('what the arguments of a native rule out', () => {
    it('names only errors that the native declares', () => {
        for (const native of ['/', '%', 'array']) {
            const error = avoidableError(native)!;
            expect(runtimeImportErrors(native)).toContain(error);
            expect(isAvoidableError(error)).toBe(true);
        }
        expect(avoidableError('[]')).toBeUndefined();
        expect(isAvoidableError('IndexOutOfBounds')).toBe(false);
    });
    it('goes by types and literals', () => {
        for (const op of ['/', '%', 'native//', 'native/%']) {
            expect(ruledOutError(op, [{ type: 'Float' }, {}])).toBe('DivisionByZero');
            expect(ruledOutError(op, [{}, { type: 'Float' }])).toBe('DivisionByZero');
            expect(ruledOutError(op, [{ type: 'Int' }, { literal: -1n }])).toBe('DivisionByZero');
            expect(ruledOutError(op, [{ type: 'Int' }, { literal: 0n }])).toBeUndefined();
            expect(ruledOutError(op, [{ literal: 6n }, { type: 'Int' }])).toBeUndefined();
        }
        expect(ruledOutError('array', [{ literal: 0n }, {}])).toBe('InvalidArrayLength');
        expect(ruledOutError('array', [{ literal: -1n }, {}])).toBeUndefined();
        expect(ruledOutError('array', [{ type: 'Int' }, { literal: 1n }])).toBeUndefined();
    });
});

describe('what the checker says a function throws', () => {
    const length = ['InvalidArrayLength(Int)', 'ResourceLimit(String)'];
    for (const [source, expected] of [
        ['fn f(x: Float) {x / 2.0}', []],
        ['fn f(x: Float, y: Float) {x % y}', []],
        // Either operand says what the other is.
        ['fn f(x, y) {(x + 1.0) / y}', []],
        ['fn f(x, y) {x / (y + 1.0)}', []],
        // What follows the division, or a signature, may say it too.
        ['fn f(x, y) {let z = x / y\n z + 1.0}', []],
        ['fn f(x, y): Float {x / y}', []],
        ['fn f(x) {x / 2}', []],
        ['fn f(x) {x % -3}', []],
        ['fn f(x) {x / (2)}', []],
        ['fn f(x: U8) {x / 7}', []],
        ['fn f(x) {x / 0}', ['DivisionByZero']],
        ['fn f(x) {x / -0}', ['DivisionByZero']],
        ['fn f(x) {6 / x}', ['DivisionByZero']],
        ['fn f(x: Int, y) {x / y}', ['DivisionByZero']],
        // Only a literal counts, not a name for one.
        ['fn f(x) {let two = 2\n x / two}', ['DivisionByZero']],
        // Generic over numbers, so an Int may come.
        ['fn f(x, y) {x / y}', ['DivisionByZero']],
        ['fn f() {Vector.array(3, 1)}', ['ResourceLimit(String)']],
        ['fn f() {Vector.array(0, 1)}', ['ResourceLimit(String)']],
        ['fn f() {Vector.array(-1, 1)}', length],
        ['fn f(n) {Vector.array(n, 1)}', length],
        // A native used as a value may be given anything.
        ['fn f() {let make = Vector.array\n make(3, 1)}', length],
        // What a closure or a `try` divides has to have a type by its end.
        ['fn f(x: Float) {let half = fn (y) {y / x}\n half(1.0)}', []],
        ['fn f(x, y) {let g = fn () {x / y}\n g() + 1.0}', ['DivisionByZero']],
    ] as [string, string[]][])
        it(source, () => expect(thrown(source)).toEqual(expected));

    it('does not go by the order of mutually recursive definitions', () => {
        const isBig = (one: string) =>
            `fn isBig(x, n: Int) {if n == 0 {half(x, n) > ${one}} else {false}}`;
        const half = 'fn half(x, n: Int) {if isBig(x, n) {x / x} else {x}}';
        for (const [one, expected] of [
            ['1.0', []],
            ['1', ['DivisionByZero']],
        ] as [string, string[]][])
            for (const source of [`${isBig(one)}\n${half}`, `${half}\n${isBig(one)}`])
                expect(thrown(source, 'half')).toEqual(expected);
    });
    it('holds a signature to what the body can throw', () => {
        expect(errorCode('half :: (Float) ={[]}> Float\nfn half(x) {x / 2}')).toBeUndefined();
        expect(errorCode('half :: (Int, Int) ={[]}> Int\nfn half(x, y) {x / y}')).toBeDefined();
        const listed = 'half :: (Float) ={[DivisionByZero]}> Float\nfn half(x) {x / 2}';
        expect(thrown(listed, 'half')).toEqual(['DivisionByZero']);
        expect(errorCode('{ 7 / 2 }')).toBeUndefined();
        expect(errorCode('{ 7 / 0 }')).toBe('uncaught-error');
        expect(errorCode('{ let _ = Vector.array(3, 1)\n () }')).toBe('uncaught-error');
    });
    it('lets a cleanup and a borrowed place cross a division that cannot fail', () => {
        const cleanup = (divisor: string) =>
            `fn f(d: Int) ~{lens x <- 4\n let _ = 8 / ${divisor}\n ()}`;
        expect(errorCode(cleanup('2'))).toBeUndefined();
        expect(errorCode(cleanup('d'))).toBe('throw-in-cleanup');
    });
    it('keeps an arm for an error that nothing in the `try` raises any more', () => {
        expect(errorCode('try { 1.0 / 2.0 } catch { DivisionByZero -> 0.0 }')).toBeUndefined();
        expect(errorCode('try { 1 } catch { DivisionByZero -> 0 }')).toBeUndefined();
        expect(errorCode('try { 1 } catch { InvalidArrayLength(n) -> n }')).toBeUndefined();
        // The payload is still the error's, and any other error nothing raises is a mistake.
        expect(errorCode('try { "" } catch { InvalidArrayLength(n) -> n }')).toBe('type-mismatch');
        expect(errorCode('try { 1 } catch { Panic(_) -> 0 }')).toBe('unreachable-catch');
        expect(errorCode('try { 1 } catch { DivideByZero -> 0 }')).toBe('unreachable-catch');
        // A callback may still throw what the arm names.
        const safely = 'fn safely(g) {try {g()} catch {DivisionByZero -> 0}}';
        expect(errorCode(`${safely}\nsafely(fn () {1 / 0})`)).toBeUndefined();
    });
});

/** Everything in a program, the functions of its units included. */
const instructions = (program: TypedProgram): Instruction[] => {
    const all = (i: Instruction): Instruction[] => [
        i,
        ...nestedBlocks(i).flatMap((b) => b.instructions.flatMap(all)),
    ];
    return program.units.flatMap((u) =>
        [u.entry, ...u.functions.map((f) => f.body)].flatMap((b) => b.instructions.flatMap(all)),
    );
};
/** Turn each whole number `from` of a program into `to`, and nothing else. */
const replaceInt = (program: TypedProgram, from: string, to: string): TypedProgram => {
    const changed = structuredClone(program);
    let found = 0;
    for (const i of instructions(changed))
        if (i.op === 'constant' && (i.value as { int?: string } | null)?.int === from) {
            i.value = { int: to };
            found++;
        }
    expect(found).toBe(1);
    return changed;
};

describe('the IR verifiers', () => {
    const divide = 'fn f(x) {x / 7}\nf(3)';
    const build = 'try {let _ = Vector.array(7, 1)\n 0} catch {ResourceLimit(_) -> 1}';
    const omits = /omits checked error/;

    for (const [name, source, bad] of [
        ['a division', divide, '0'],
        ['a vector', build, '-1'],
    ] as const) {
        it(`hold ${name} to its literal in typed IR`, () => {
            const program = checkSource(source);
            expect(() => verifyTypedProgram(program)).not.toThrow();
            expect(() => verifyTypedProgram(replaceInt(program, '7', bad))).toThrow(omits);
        });
        for (const [backend, target] of [
            ['C', cTestTarget('test')],
            ['Go', goTarget('test')],
            ['Wasm', directWasmTarget],
        ] as const)
            it(`hold ${name} to its literal in what ${backend} is made from`, () => {
                const generic = checkSource(source);
                const roots = generic.units
                    .filter((u) => !u.definition)
                    .map((u) => ({ unit: u.id, arguments: [] }));
                const { program } = specializeProgram(generic, target, roots);
                expect(() => verifyTypedProgram(program)).not.toThrow();
                expect(() => verifyTypedProgram(replaceInt(program, '7', bad))).toThrow(omits);
            });
        it(`hold ${name} to its literal in what TypeScript is made from`, () => {
            const { body: program } = optimizeTypedProgram(checkSource(source));
            // A direct call, whose arguments the verifier also has.
            if (name === 'a division')
                expect(instructions(program).some((i) => i.op === 'native')).toBe(true);
            expect(() => verifyTypedProgram(program)).not.toThrow();
            expect(() => verifyTypedProgram(replaceInt(program, '7', bad))).toThrow(omits);
        });
    }

    it('hold the length of a vector to its literal in linear IR', () => {
        const program = checkSource(build);
        const lowered = lowerLinearProgram(program);
        expect(() => verifyLinearProgram(lowered, { typed: true })).not.toThrow();
        const wrong = lowerLinearProgram(replaceInt(program, '7', '-1'));
        expect(() => verifyLinearProgram(wrong, { typed: true })).toThrow(omits);
    });
    it('refuse a native that leaves out an error and is not called there', () => {
        const program = structuredClone(checkSource('fn f(x: Int, y: Int) {x / 2}\nf(3, 4)'));
        const [callee, call] = (() => {
            const all = instructions(program);
            const callee = all.find(
                (i) => i.op === 'global' && i.instance.definition === 'native//',
            )!;
            const call = all.find(
                (i) => i.op === 'call' && 'out' in callee && i.callee === callee.out.id,
            )!;
            return [callee, call] as const;
        })();
        if (callee.op !== 'global' || call.op !== 'call') throw Error('No division');
        // Its operands the other way round: nothing says that the parameter is not zero.
        call.args.reverse();
        expect(() => verifyTypedProgram(program)).toThrow(omits);
    });
    it('refuse one that is used as a value', () => {
        const program = structuredClone(
            checkSource(
                'fn f(x: Int) {let g = Vector.array\n let v = Vector.array(3, x)\n (v, g(x, x))}\nf',
            ),
        );
        const natives = instructions(program).filter(
            (i) => i.op === 'global' && i.instance.definition === 'native/array',
        );
        const [value, called] = natives;
        if (value?.op !== 'global' || called?.op !== 'global') throw Error('No natives');
        expect(() => verifyTypedProgram(program)).not.toThrow();
        value.instance = called.instance;
        value.out.type = called.out.type;
        expect(() => verifyTypedProgram(program)).toThrow(omits);
    });
    it('accept a division whose operand never gives a value', () => {
        expect(errorCode('fn f(): Int {panic("no") / 2}')).toBeUndefined();
    });
    it('do not ask a Float division for a literal', () => {
        const program = checkSource('fn f(x: Float, y) {x / y}\nf(3.0, 0.0)');
        for (const i of instructions(program))
            if (i.op === 'global' && i.instance.definition === 'native//')
                expect(i.instance.type).not.toHaveProperty('throws');
        expect(() => verifyTypedProgram(program)).not.toThrow();
    });
});

describe('what each backend makes of it', () => {
    const samples: [string, unknown][] = [
        ['{let x = 7.0\n let y = 2.0\n (x / y, x % y, x / 0.0 > 1.0)}', [3.5, 1, true]],
        ['{let x = -7\n (x / 2, x % 2, x / -1, x % -1)}', [-3, -1, 7, 0]],
        [
            '{let x = U8.fromInteger(200)\n let y = U32.fromInteger(9)\n let z = U64.fromInteger(9)\n (x / 7, x % 7, y / 2, y % 2, z / 2, z % 2)}',
            [28, 4, 4, 1, 4, 1],
        ],
        ['try {1.0 / 2.0} catch {DivisionByZero -> 0.0}', 0.5],
        // One function with a division that may fail and one that may not.
        [
            'fn f(x, y) {try {x / 2 + 6 / y} catch {DivisionByZero -> -1}}\n(f(4, 3), f(4, 0))',
            [4, -1],
        ],
        // A generic division keeps its error, at whatever type it is used.
        [
            'fn div(a, b) {a / b}\n{let a = try {div(1.0, 0.0)} catch {DivisionByZero -> 9.0}\n let b = try {div(1, 0)} catch {DivisionByZero -> 9}\n (a > 10.0, b)}',
            [true, 9],
        ],
        [
            'fn size(n) {try {let mut v = Vector.array(n, "s")\n Vector.size(~v)} catch {InvalidArrayLength(n) -> n\n ResourceLimit(_) -> 1}}\nfn three() {try {let mut v = Vector.array(3, "s")\n Vector.size(~v)} catch {ResourceLimit(_) -> -1}}\n(size(-4), three())',
            [-4, 3],
        ],
        // An arm that nothing reaches.
        [
            'try {let mut v = Vector.array(3, 1)\n Vector.size(~v)} catch {InvalidArrayLength(n) -> n\n ResourceLimit(_) -> 1}',
            3,
        ],
        // A length that is too large still raises `ResourceLimit`.
        [
            'try {let mut v = Vector.array(9007199254740991, 1)\n Vector.size(~v)} catch {ResourceLimit(_) -> -1}',
            -1,
        ],
    ];
    for (const [source, expected] of samples) {
        for (const backend of new Set([...selectedBackends(), 'linear' as const, 'wasm' as const]))
            it.skipIf(!backendAvailable(backend))(
                `${backend}: ${source}`,
                () => expectRun(backend, source, { expected }),
                60000,
            );
        it(`compiles for C, Go and TypeScript: ${source}`, () => {
            for (const target of [cTestTarget('test'), goTarget('test')])
                expect(compileSource(source, { target }).code).not.toBe('');
            expect(compileTs(checkSource(source)).code).not.toBe('');
        });
    }
    it('leaves the check for zero out of generated code', () => {
        const code = (source: string) => [
            ...[cTestTarget('test'), goTarget('test')].map(
                (target) => compileSource(source, { target }).code,
            ),
            compileTs(checkSource(source)).code,
        ];
        for (const text of code('fn f(x) {x / 7}\nf(3)'))
            expect(text).not.toMatch(/arg1 == 0|Object\.is\(.*scalarError\('DivisionByZero'\)/);
        for (const text of code('fn f(x, y) {x / y}\ntry {f(3, 2)} catch {DivisionByZero -> 0}'))
            expect(text).toContain('DivisionByZero');
    });
});
