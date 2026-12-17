// Phase 5 of docs/plans/unify-browser-host-adapters.md: the shared browser host adapter. Each type
// in the plain-value mapping is checked against hand-written engine values on both engines, then
// the checked demo-io platform runs end to end through the adapter on the reference evaluator and
// the compiled TypeScript engine.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { createBrowserHostAdapter, HostAdapterError } from '../src/browser-host-adapter.ts';
import { hostedDefinitions, type HostedOperation } from '../src/browser-platform.ts';
import { compileTsJavaScript } from '../src/backends/ts/javascript.ts';
import { Char, LaminarThrow, LaminarTrap, Vector } from '../src/backends/ts/runtime.ts';
import { startTypedProgram } from '../src/eval-typed.ts';
import type { SemanticFlow, SemanticType } from '../src/frontend/elaborated.ts';
import type { ReplHosted } from '../src/repl.ts';
import { construct, fieldNames, list, named } from '../src/runtime-values.ts';
import type { IRScheme } from '../src/typed-ir/typed-ir.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
// Registers the bundled platforms the strict check resolves.
import '../web/bundled-platform-files.ts';

setDefaultTimeout(60_000);

// ---------------------------------------------------------------------------------------------
// Hand-written signatures and values.

const con = (name: string, ...args: SemanticType[]): SemanticType => ({ tag: 'con', name, args });
const tuple = (...items: SemanticType[]): SemanticType => ({ tag: 'tuple', items });
const record = (fields: Record<string, SemanticType>): SemanticType => ({
    tag: 'record',
    fields: Object.entries(fields)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, type]) => ({ name, type })),
});
const plain = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value, mode: 'shared' });
const fn = (
    args: SemanticType[],
    result: SemanticType,
    throws?: Record<string, SemanticType[]>,
): SemanticType => ({
    tag: 'fn',
    args: args.map(plain),
    result: plain(result),
    ...(throws
        ? {
              throws: record(
                  Object.fromEntries(
                      Object.entries(throws).map(([name, items]) => [name, tuple(...items)]),
                  ),
              ),
          }
        : {}),
});
const Int = con('Int');
const Str = con('String');
const unit = tuple();

/** A real hosted-operation identity, which `hostedDefinitions` resolves by qualified name. */
const demo = `// laminar: dual
app { pf: platform "./platforms/demo-io" }
import pf.Console

fn main() {
    Console.print("hi")
}
`;
const checkedDemo = checkPlaygroundSource(demo);
const OPERATION = 'Random.below';
const ID = hostedDefinitions(checkedDemo.hosted!.operations).get(OPERATION)!;

type Options = { ints?: 'default' | 'exact'; resources?: string[]; imports?: IRScheme[] };

/** One operation under the adapter, callable as either engine would call it. */
function harness(signature: SemanticType, operation: HostedOperation, options: Options = {}) {
    const hosted: ReplHosted = {
        platform: 'test',
        operations: [{ id: ID, signature }],
        resources: options.resources ?? [],
        hostOperations: new Map([[ID, 'symbol']]),
    };
    const adapter = createBrowserHostAdapter(
        { [OPERATION]: operation },
        { hosted, program: { ints: options.ints, imports: options.imports ?? [] } },
    );
    return {
        adapter,
        /** Call as the reference evaluator does: arguments are `Argument`s. */
        reference: (...args: unknown[]): any =>
            adapter.foreign.get(ID)!(args as never, { stdout() {} }),
        /** Call as compiled code does. */
        ts: (...args: unknown[]): any => adapter.hostOperations.symbol!(...args),
    };
}

const thrownBy = (action: () => unknown): unknown => {
    try {
        action();
    } catch (error) {
        return error;
    }
    throw new Error('expected a throw');
};

const word = (type: string, value: bigint) => ({ kind: 'word', type, value });

describe('scalars and unit', () => {
    it('maps Int to a number, as bigint on the reference engine', () => {
        const seen: unknown[] = [];
        const { reference, ts } = harness(fn([Int], Int), (n) => (seen.push(n), (n as number) + 1));
        expect(reference(41n)).toBe(42n);
        expect(ts(41)).toBe(42);
        expect(seen).toEqual([41, 41]);
        expect(seen.every((value) => typeof value === 'number')).toBe(true);
    });

    it('maps Int to bigint on the compiled engine under `ints exact`', () => {
        const { ts } = harness(fn([Int], Int), (n) => (n as number) * 2, { ints: 'exact' });
        expect(ts(21n)).toBe(42n);
    });

    it('traps on an Int a plain host cannot hold, and refuses a non-integer result', () => {
        const { reference, ts } = harness(fn([Int], Int), (n) => n);
        expect(thrownBy(() => reference(2n ** 60n))).toBeInstanceOf(LaminarTrap);
        expect(thrownBy(() => ts(2 ** 60))).toBeInstanceOf(LaminarTrap);
        const fractional = harness(fn([], Int), () => 1.5);
        expect(thrownBy(() => fractional.reference())).toBeInstanceOf(TypeError);
        expect(String(thrownBy(() => fractional.ts()))).toContain('hosted operation Random.below');
    });

    it('passes Float, Bool and String through', () => {
        const { reference, ts } = harness(
            fn([con('Float'), con('Bool'), Str], Str),
            (f, b, s) => `${f}|${b}|${s}`,
        );
        expect(reference(1.5, true, 'x')).toBe('1.5|true|x');
        expect(ts(1.5, true, 'x')).toBe('1.5|true|x');
        const wrong = harness(fn([], Str), () => 3);
        expect(thrownBy(() => wrong.ts())).toBeInstanceOf(TypeError);
    });

    it('maps U8 and U32 to numbers and U64 to a bigint', () => {
        const seen: unknown[] = [];
        const { reference, ts } = harness(
            fn([con('U8'), con('U32'), con('U64')], con('U64')),
            (a, b, c) => (seen.push(a, b, c), (c as bigint) + 1n),
        );
        expect(reference(word('U8', 7n), word('U32', 9n), word('U64', 2n ** 63n))).toEqual(
            word('U64', 2n ** 63n + 1n),
        );
        expect(ts(7, 9, 2n ** 63n)).toBe(2n ** 63n + 1n);
        expect(seen).toEqual([7, 9, 2n ** 63n, 7, 9, 2n ** 63n]);
    });

    it('builds U8 and U32 words on the reference engine and checks their range', () => {
        const u8 = harness(fn([], con('U8')), () => 200);
        expect(u8.reference()).toEqual(word('U8', 200n));
        expect(u8.ts()).toBe(200);
        const high = harness(fn([], con('U8')), () => 256);
        expect(thrownBy(() => high.reference())).toBeInstanceOf(TypeError);
        const u32 = harness(fn([], con('U32')), () => 2 ** 32 - 1);
        expect(u32.reference()).toEqual(word('U32', 4294967295n));
        const negative = harness(fn([], con('U32')), () => -1);
        expect(thrownBy(() => negative.ts())).toBeInstanceOf(TypeError);
        const u64 = harness(fn([], con('U64')), () => 5);
        expect(thrownBy(() => u64.ts())).toBeInstanceOf(TypeError);
    });

    it('maps Char to a one-code-point string', () => {
        const seen: unknown[] = [];
        const { reference, ts } = harness(
            fn([con('Char')], con('Char')),
            (c) => (seen.push(c), '\u{1f600}'),
        );
        expect(reference({ kind: 'char', code: 65 })).toEqual({ kind: 'char', code: 0x1f600 });
        const result = ts(new Char(65));
        expect(result).toBeInstanceOf(Char);
        expect(result.code).toBe(0x1f600);
        expect(seen).toEqual(['A', 'A']);
        const two = harness(fn([], con('Char')), () => 'ab');
        expect(thrownBy(() => two.ts())).toBeInstanceOf(TypeError);
    });

    it('maps unit to null and accepts undefined from the host', () => {
        const { reference, ts } = harness(fn([], unit), () => undefined);
        expect(reference()).toBeNull();
        expect(ts()).toBeNull();
    });
});

describe('compound types', () => {
    it('maps a tuple to an array', () => {
        const type = tuple(Int, Str);
        const { reference, ts } = harness(fn([type], type), ([n, s]: any) => [n + 1, `${s}!`]);
        expect(reference([1n, 'a'])).toEqual([2n, 'a!']);
        expect(ts([1, 'a'])).toEqual([2, 'a!']);
        const wrong = harness(fn([], type), () => [1]);
        expect(thrownBy(() => wrong.ts())).toBeInstanceOf(TypeError);
    });

    it('maps a record to an object keyed by field name', () => {
        const type = record({ b: Str, a: Int });
        const seen: unknown[] = [];
        const { reference, ts } = harness(fn([type], type), (value) => {
            seen.push(value);
            return { a: 9, b: 'out' };
        });
        // The reference record is the array of its fields in sorted name order.
        const result = reference(named([1n, 'x'], ['a', 'b']));
        expect(result).toEqual([9n, 'out']);
        expect(fieldNames.get(result)).toEqual(['a', 'b']);
        expect(ts({ a: 1, b: 'x' })).toEqual({ a: 9, b: 'out' });
        expect(seen).toEqual([
            { a: 1, b: 'x' },
            { a: 1, b: 'x' },
        ]);
        const missing = harness(fn([], type), () => ({ a: 1 }));
        expect(thrownBy(() => missing.ts())).toBeInstanceOf(TypeError);
    });

    it('treats a `:=` nominal over a record as the record it holds', () => {
        const rgb = con('Rgb');
        const fields = record({ r: con('U8'), g: con('U8'), b: con('U8'), a: con('U8') });
        const imports: IRScheme[] = [
            {
                definition: 'constructor/Rgb/Rgb',
                quantified: [],
                type: fn([fields], rgb),
            },
        ];
        const seen: unknown[] = [];
        const { reference, ts } = harness(
            fn([rgb], rgb),
            (value) => (seen.push(value), { r: 1, g: 2, b: 3, a: 255 }),
            { imports },
        );
        // Reference fields are in sorted order: a, b, g, r.
        const argument = construct('Rgb', [
            named(
                [word('U8', 255n), word('U8', 3n), word('U8', 2n), word('U8', 1n)],
                ['a', 'b', 'g', 'r'],
            ),
        ]);
        const result = reference(argument);
        expect(result).toMatchObject({ kind: 'variant', name: 'Rgb' });
        expect(result.items[0].map((w: any) => w.value)).toEqual([255n, 3n, 2n, 1n]);
        expect(fieldNames.get(result.items[0])).toEqual(['a', 'b', 'g', 'r']);
        const compiled = ts({ tag: 'Rgb', items: [{ r: 1, g: 2, b: 3, a: 255 }] });
        expect(compiled).toEqual({ tag: 'Rgb', items: [{ r: 1, g: 2, b: 3, a: 255 }] });
        expect(seen).toEqual([
            { r: 1, g: 2, b: 3, a: 255 },
            { r: 1, g: 2, b: 3, a: 255 },
        ]);
    });

    it('maps Vector(U8) to a Uint8Array', () => {
        const type = con('Vector', con('U8'));
        const seen: unknown[] = [];
        const { reference, ts } = harness(fn([type], type), (bytes) => {
            seen.push(bytes);
            return Uint8Array.of(9, 8);
        });
        expect(reference({ kind: 'vector', items: [word('U8', 1n), word('U8', 2n)] })).toEqual({
            kind: 'vector',
            items: [word('U8', 9n), word('U8', 8n)],
        });
        const compiled = ts(new Vector([1, 2]));
        expect(compiled).toBeInstanceOf(Vector);
        expect(compiled.items).toEqual([9, 8]);
        expect(seen).toEqual([Uint8Array.of(1, 2), Uint8Array.of(1, 2)]);
        expect(seen.every((value) => value instanceof Uint8Array)).toBe(true);
        // A host may also hand back a plain array of bytes.
        const array = harness(fn([], type), () => [3, 4]);
        expect(array.ts().items).toEqual([3, 4]);
    });

    it('maps Vector(Int) to an array of numbers and copies it', () => {
        const type = con('Vector', Int);
        const seen: unknown[][] = [];
        const { reference, ts } = harness(fn([type], type), (items) => {
            seen.push(items as unknown[]);
            return [(items as number[])[0]! + 10];
        });
        expect(reference({ kind: 'vector', items: [5n, 6n] })).toEqual({
            kind: 'vector',
            items: [15n],
        });
        const source = new Vector([5, 6]);
        expect(ts(source).items).toEqual([15]);
        expect(seen).toEqual([
            [5, 6],
            [5, 6],
        ]);
        // The host's copy is not the program's storage.
        seen[1]!.push(99);
        expect(source.items).toEqual([5, 6]);
    });

    it('refuses a moved-out vector element', () => {
        const type = con('Vector', Int);
        const { reference } = harness(fn([type], unit), () => null);
        expect(
            thrownBy(() => reference({ kind: 'vector', items: [1n, Symbol('empty')] })),
        ).toBeInstanceOf(TypeError);
    });

    it('maps List(T) to an array', () => {
        const type = con('List', Str);
        const seen: unknown[] = [];
        const { reference, ts } = harness(fn([type], type), (items) => {
            seen.push(items);
            return ['x', 'y'];
        });
        const result = reference(list(['a', 'b']));
        expect(result).toEqual(['x', 'y']);
        // The reference list is the marked array that `construct('cons')` builds.
        expect(construct('cons', ['x', construct('cons', ['y', construct('nil', [])])])).toEqual(
            result,
        );
        const chain = (...items: string[]) =>
            items.reduceRight<any>((tail, item) => ({ tag: 'cons', items: [item, tail] }), {
                tag: 'nil',
                items: [],
            });
        expect(ts(chain('a', 'b'))).toEqual(chain('x', 'y'));
        expect(seen).toEqual([
            ['a', 'b'],
            ['a', 'b'],
        ]);
        const empty = harness(fn([], type), () => []);
        expect(empty.reference()).toEqual([]);
        expect(empty.ts()).toEqual({ tag: 'nil', items: [] });
    });

    it('treats a resource handle as an opaque bigint, borrowed or owned', () => {
        const canvas = con('Canvas');
        const seen: unknown[] = [];
        const signature: SemanticType = {
            tag: 'fn',
            args: [
                { tag: 'flow', read: canvas, write: canvas },
                { tag: 'plain', value: canvas },
            ],
            result: { tag: 'plain', value: canvas },
        };
        const { reference, ts } = harness(
            signature,
            (borrowed, owned) => (seen.push(borrowed, owned), 7n),
            { resources: ['Canvas'] },
        );
        // A reference borrow is a lens whose focus is the handle.
        expect(reference({ kind: 'lens', peek: () => 5n }, 6n)).toBe(7n);
        expect(ts(5n, 6n)).toBe(7n);
        expect(seen).toEqual([5n, 6n, 5n, 6n]);
        const wrong = harness(fn([], canvas), () => 7, { resources: ['Canvas'] });
        expect(thrownBy(() => wrong.ts())).toBeInstanceOf(TypeError);
    });
});

describe('checked errors', () => {
    const outOfBounds = { OutOfBounds: [record({ x: Int, y: Int })], Plain: [Int] };
    const throwing = (value: unknown) => () => {
        throw new LaminarThrow(value);
    };

    it('converts a declared payload by type for each engine', () => {
        const { reference, ts } = harness(
            fn([], unit, outOfBounds),
            throwing({ tag: 'OutOfBounds', items: [{ x: 1, y: 2 }] }),
        );
        const referenceError = thrownBy(() => reference()) as LaminarThrow;
        expect(referenceError).toBeInstanceOf(LaminarThrow);
        const { tag, items } = referenceError.value as { tag: string; items: any[] };
        expect(tag).toBe('OutOfBounds');
        expect(items).toEqual([[1n, 2n]]);
        expect(fieldNames.get(items[0])).toEqual(['x', 'y']);
        expect(((thrownBy(() => ts()) as LaminarThrow).value as any).items).toEqual([
            { x: 1, y: 2 },
        ]);
        const scalar = harness(fn([], unit, outOfBounds), throwing({ tag: 'Plain', items: [4] }));
        expect(((thrownBy(() => scalar.reference()) as LaminarThrow).value as any).items).toEqual([
            4n,
        ]);
        expect(((thrownBy(() => scalar.ts()) as LaminarThrow).value as any).items).toEqual([4]);
    });

    it('recognizes a declared case thrown as a platform-local class, structurally', () => {
        // A standalone product's host cannot import the compiler's `LaminarThrow`: it throws its
        // own class named `LaminarThrow`, and the adapter re-wraps it in the engine's class.
        class PlatformThrow extends Error {
            override name = 'LaminarThrow';
            constructor(readonly value: unknown) {
                super('platform throw');
            }
        }
        const { reference, ts } = harness(fn([], unit, outOfBounds), () => {
            throw new PlatformThrow({ tag: 'Plain', items: [4] });
        });
        for (const call of [reference, ts]) {
            const failure = thrownBy(() => call()) as LaminarThrow;
            expect(failure).toBeInstanceOf(LaminarThrow);
            expect((failure.value as any).tag).toBe('Plain');
        }
    });

    it('traps on a tag outside the declared row, or a wrong payload size', () => {
        const undeclared = harness(fn([], unit, outOfBounds), throwing({ tag: 'Nope', items: [] }));
        expect(thrownBy(() => undeclared.reference())).toBeInstanceOf(LaminarTrap);
        expect((thrownBy(() => undeclared.ts()) as LaminarTrap).code).toBe('invalid-value');
        const none = harness(fn([], unit), throwing({ tag: 'OutOfBounds', items: [] }));
        expect(thrownBy(() => none.ts())).toBeInstanceOf(LaminarTrap);
        const short = harness(fn([], unit, outOfBounds), throwing({ tag: 'Plain', items: [] }));
        expect(thrownBy(() => short.reference())).toBeInstanceOf(LaminarTrap);
        const badPayload = harness(
            fn([], unit, outOfBounds),
            throwing({ tag: 'Plain', items: ['text'] }),
        );
        expect(thrownBy(() => badPayload.ts())).toBeInstanceOf(TypeError);
    });

    it('lets any other thrown value through unchanged', () => {
        const failure = new Error('disk on fire');
        const { reference, ts } = harness(fn([], unit, outOfBounds), () => {
            throw failure;
        });
        expect(thrownBy(() => reference())).toBe(failure);
        expect(thrownBy(() => ts())).toBe(failure);
    });
});

describe('generator operations', () => {
    const request = { op: 'input' } as const;

    /** Drive a generator to its end, answering each request in turn. */
    function drive(run: Generator<unknown, unknown, unknown>, replies: unknown[]) {
        const requests: unknown[] = [];
        let step = run.next();
        while (!step.done) {
            requests.push(step.value);
            step = run.next(replies.shift());
        }
        return { requests, value: step.value };
    }

    function* getInput(prompt: string): Generator<unknown, string, unknown> {
        const reply: unknown = yield request;
        return `${prompt}${reply}`;
    }

    it('delegates to the generator and converts its result, on both engines', () => {
        const { reference, ts } = harness(fn([Str], Str), getInput);
        for (const run of [reference('p:'), ts('p:')]) {
            expect(run.next).toBeFunction();
            expect(drive(run, ['hello'])).toEqual({ requests: [request], value: 'p:hello' });
        }
    });

    it('converts the result type of a generator operation', () => {
        const { reference, ts } = harness(fn([], Int), function* () {
            yield request;
            return 12;
        });
        expect(drive(reference(), [null]).value).toBe(12n);
        expect(drive(ts(), [null]).value).toBe(12);
    });

    it('converts a LaminarThrow raised after a yield', () => {
        const { reference, ts } = harness(fn([], Str, { Closed: [], Bad: [Str] }), function* () {
            const reply: unknown = yield request;
            if (reply === 'closed') throw new LaminarThrow({ tag: 'Closed', items: [] });
            throw new LaminarThrow({ tag: 'Bad', items: [String(reply)] });
        });
        for (const call of [reference, ts]) {
            const run = call();
            run.next();
            const failure = thrownBy(() => run.next('closed')) as LaminarThrow;
            expect(failure.value).toEqual({ tag: 'Closed', items: [] });
            const second = call();
            second.next();
            expect(((thrownBy(() => second.next('x')) as LaminarThrow).value as any).items).toEqual(
                ['x'],
            );
        }
        // An undeclared case raised after a yield is a trap.
        const undeclared = harness(fn([], Str), function* () {
            yield request;
            throw new LaminarThrow({ tag: 'Closed', items: [] });
        });
        const run = undeclared.ts();
        run.next();
        expect(thrownBy(() => run.next())).toBeInstanceOf(LaminarTrap);
    });

    it('converts a LaminarThrow raised before the first yield', () => {
        const { ts } = harness(fn([], Str, { Closed: [] }), function* () {
            if (request) throw new LaminarThrow({ tag: 'Closed', items: [] });
            yield request;
            return '';
        });
        const run = ts();
        expect(thrownBy(() => run.next())).toBeInstanceOf(LaminarThrow);
    });
});

describe('building the adapter', () => {
    const refuses = (signature: SemanticType, options: Options = {}) => {
        const error = thrownBy(() => harness(signature, () => null, options));
        expect(error).toBeInstanceOf(HostAdapterError);
        expect((error as Error).message).toContain('hosted operation Random.below');
        return (error as Error).message;
    };

    it('fails at build time for types the mapping does not cover', () => {
        expect(refuses(fn([con('Option', Int)], unit))).toContain('parameter 1');
        expect(refuses(fn([], con('Option', Int)))).toContain('result');
        expect(refuses(fn([], con('Mystery')))).toContain('Mystery');
        expect(refuses(fn([{ tag: 'variable', id: 'a', rigid: false }], unit))).toContain(
            'variable',
        );
        expect(refuses(fn([fn([], unit)], unit))).toContain('fn');
        const open = {
            ...record({ a: Int }),
            rest: { tag: 'variable', id: 'r', rigid: false },
        } as SemanticType;
        expect(refuses(fn([open], unit))).toContain('open records');
        expect(refuses(fn([], unit, { Case: [con('Option', Int)] }))).toContain(
            'error Case item 0',
        );
    });

    it('fails for a non-resource borrow and for an unclosed error row', () => {
        const borrow: SemanticType = {
            tag: 'fn',
            args: [{ tag: 'flow', read: Int, write: Int }],
            result: plain(unit),
        };
        expect(refuses(borrow)).toContain('non-resource');
        const unclosed: SemanticType = {
            ...(fn([], unit) as SemanticType & { tag: 'fn' }),
            throws: { tag: 'variable', id: 'e', rigid: false },
        };
        expect(refuses(unclosed)).toContain('not closed');
    });

    it('rejects an operation key the platform does not declare', () => {
        const hosted: ReplHosted = {
            platform: 'test',
            operations: [{ id: ID, signature: fn([], unit) }],
        };
        expect(() =>
            createBrowserHostAdapter(
                { 'Nope.nothing': () => null },
                { hosted, program: { imports: [] } },
            ),
        ).toThrow(/does not declare/);
    });

    it('binds nothing without a hosted platform, and skips an operation with no adapter symbol', () => {
        const empty = createBrowserHostAdapter(
            { x: () => null },
            { hosted: undefined, program: { imports: [] } },
        );
        expect(empty.foreign.size).toBe(0);
        expect(empty.hostOperations).toEqual({});
        const hosted: ReplHosted = {
            platform: 'test',
            operations: [{ id: ID, signature: fn([], unit) }],
        };
        const bound = createBrowserHostAdapter(
            { [OPERATION]: () => null },
            { hosted, program: { imports: [] } },
        );
        expect([...bound.foreign.keys()]).toEqual([ID]);
        expect(bound.hostOperations).toEqual({});
    });
});

// ---------------------------------------------------------------------------------------------
// The checked demo-io platform, end to end on both engines.

const app = (body: string) => `// laminar: dual
app { pf: platform "./platforms/demo-io" }
import pf.Console
import pf.File
import pf.Random

fn main() {
${body}
}
`;

/** The demo-io host written once, as plain operations over a file map and an output log. */
function demoOperations(out: string[], files: Map<string, Uint8Array>) {
    const ioError = (message: string, operation: string, resource: string) =>
        new LaminarThrow({ tag: 'IoError', items: [{ message, operation, resource }] });
    let state = 1;
    return {
        'Console.print': (text: string) => void out.push(`${text}\n`),
        'Console.write': (text: string) => void out.push(text),
        *'Console.getInput'(prompt: string) {
            out.push(prompt);
            const reply: unknown = yield { op: 'input' };
            if (typeof reply !== 'string') throw ioError('bad reply', 'getInput', 'stdin');
            return reply;
        },
        *'Console.waitKey'(milliseconds: number) {
            const reply: unknown = yield { op: 'key', milliseconds };
            if (typeof reply !== 'string') throw ioError('bad reply', 'waitKey', 'stdin');
            return reply;
        },
        'File.readBytes'(path: string) {
            const bytes = files.get(path);
            if (!bytes) throw ioError(`No such file: ${path}`, 'readBytes', path);
            return bytes;
        },
        'File.writeFile'(path: string, values: number[]) {
            const index = values.findIndex((value) => value < 0 || value > 255);
            if (index >= 0)
                throw new LaminarThrow({
                    tag: 'InvalidByte',
                    items: [{ index, value: values[index] }],
                });
            files.set(path, Uint8Array.from(values));
        },
        'File.writeBytes': (path: string, bytes: Uint8Array) => void files.set(path, bytes),
        'Random.below'(bound: number) {
            if (!Number.isInteger(bound) || bound < 1 || bound >= 2 ** 32)
                throw new LaminarThrow({ tag: 'InvalidRandomBound', items: [bound] });
            state = (state * 48271) % 2147483647;
            return state % bound;
        },
    };
}

/** Run `source` on one engine through the adapter, answering `input` and `key` requests. */
function runDemo(source: string, engine: 'reference' | 'ts', replies: unknown[]) {
    const checked = checkPlaygroundSource(source);
    expect(checked.diagnostics).toEqual([]);
    const out: string[] = [];
    const files = new Map<string, Uint8Array>();
    const adapter = createBrowserHostAdapter(demoOperations(out, files), {
        hosted: checked.hosted,
        program: checked.program,
    });
    const requests: unknown[] = [];
    const execution: Generator<any, any, unknown> =
        engine === 'reference'
            ? startTypedProgram(checked.program, {
                  foreign: adapter.foreign,
                  stdout: (text) => out.push(text),
                  maxSteps: Infinity,
              })
            : (compileTsJavaScript(
                  checked.program,
                  { suspending: true, hostOperations: checked.hosted!.hostOperations },
                  adapter.hostOperations,
              ).program.startProgram({ stdout: (text: string) => out.push(text) }) as Generator<
                  any,
                  any,
                  unknown
              >);
    let step = execution.next();
    while (!step.done) {
        requests.push(step.value);
        step = execution.next(replies.shift());
    }
    return { out: out.join(''), exit: Number(step.value), requests, files };
}

describe('the demo-io platform through the adapter', () => {
    const body = `    let first = Console.getInput("first? ")
    let key = Console.waitKey(100)
    Console.print("[\${first}][\${key}]")
    File.writeFile("demo.bin", [:65, 66, 67:])
    let mut back = dup(File.readBytes("demo.bin"))
    Console.print("read \${Vector.size(~back)} bytes")
    File.writeBytes("copy.bin", dup(~back))
    let a = Random.below(1000)
    let b = Random.below(1000)
    Console.print("random \${a} \${b}")`;

    it('runs every kind of operation identically on both engines', () => {
        const source = app(body);
        const reference = runDemo(source, 'reference', ['Ada', 'x']);
        const compiled = runDemo(source, 'ts', ['Ada', 'x']);
        expect(reference.exit).toBe(0);
        expect(reference.out).toMatch(/^first\? \[Ada\]\[x\]\nread 3 bytes\nrandom \d+ \d+\n$/);
        expect(compiled.out).toBe(reference.out);
        expect(compiled.exit).toBe(0);
        expect(reference.requests).toEqual([{ op: 'input' }, { op: 'key', milliseconds: 100 }]);
        expect(compiled.requests).toEqual(reference.requests);
        for (const run of [reference, compiled]) {
            expect([...run.files.get('demo.bin')!]).toEqual([65, 66, 67]);
            expect([...run.files.get('copy.bin')!]).toEqual([65, 66, 67]);
        }
    });

    it.each([
        ['a missing file (IoError)', '    File.readBytes("missing")\n    ()', 74],
        ['an invalid byte (InvalidByte)', '    File.writeFile("x", [:1, 300:])', 65],
        ['an invalid bound (InvalidRandomBound)', '    Random.below(0)\n    ()', 64],
    ])('raises checked errors the driver handles: %s', (_label, code, exit) => {
        for (const engine of ['reference', 'ts'] as const)
            expect(runDemo(app(code), engine, []).exit).toBe(exit);
    });

    it('raises the declared IoError after a generator yields a bad reply', () => {
        const source = app('    Console.getInput("name? ")\n    ()');
        for (const engine of ['reference', 'ts'] as const)
            expect(runDemo(source, engine, [42]).exit).toBe(74);
    });
});
