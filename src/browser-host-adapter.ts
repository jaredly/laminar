// The one place that turns a browser platform's plain-JS hosted operations into each engine's
// protocol (docs/plans/unify-browser-host-adapters.md). A platform writes one function per
// operation, keyed by its Laminar qualified name (`Canvas.create`), over plain values: a `number`
// for `Int`, an object for a record, a `bigint` for a resource handle. The adapter reads the
// operation's checked signature and derives both
//
//   - the reference evaluator's `foreign` map (keyed by canonical definition identity), and
//   - the compiled TS engine's `hostOperations` (keyed by adapter symbol),
//
// converting arguments, results and thrown `LaminarThrow` payloads by declared type. A type the
// mapping cannot express fails when the adapter is built, naming the operation, not at a call.
// Worker-safe: no DOM and no React.

import { LaminarThrow, LaminarTrap, Char, Vector } from './backends/ts/runtime.ts';
import { hostedDefinitions, type HostedOperation } from './browser-platform.ts';
import type { ForeignOperation } from './eval-typed.ts';
import type { SemanticFlow, SemanticType } from './frontend/elaborated.ts';
import type { ReplHosted } from './repl.ts';
import { construct, list, named } from './runtime-values.ts';
import { wrapperStep, type TypedProgram, type WordValue } from './typed-ir/typed-ir.ts';

/** What the adapter needs of the checked program: how `Int` is represented and its nominals. */
export type BrowserHostProgram = Pick<TypedProgram, 'ints' | 'imports'>;

export type BrowserHostAdapter = {
    /** The reference evaluator's hooks, keyed by canonical definition identity. */
    foreign: Map<string, ForeignOperation>;
    /** The compiled TS engine's operations, keyed by the `ts-browser` adapter symbol. */
    hostOperations: Record<string, (...args: any[]) => unknown>;
};

type Engine = 'reference' | 'ts';

/** One type's conversion between the plain form and an engine's form. `at` names the position. */
type Codec = {
    /** Engine value to plain value. */
    decode(value: unknown, at: string): unknown;
    /** Plain value to engine value. */
    encode(value: unknown, at: string): unknown;
};

/** An unsupported type or signature, reported when the adapter is built. */
export class HostAdapterError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'HostAdapterError';
    }
}

const show = (type: SemanticType): string => {
    switch (type.tag) {
        case 'con':
            return type.args.length ? `${type.name}(${type.args.map(show).join(', ')})` : type.name;
        case 'tuple':
            return `(${type.items.map(show).join(', ')})`;
        case 'record':
            return `{${type.fields.map((f) => `${f.name}: ${show(f.type)}`).join(', ')}${type.rest ? ', ..' : ''}}`;
        default:
            return type.tag;
    }
};

const describe = (value: unknown): string =>
    typeof value === 'bigint'
        ? `${value}n`
        : typeof value === 'string'
          ? JSON.stringify(value)
          : typeof value === 'object' && value !== null
            ? Array.isArray(value)
                ? 'an array'
                : 'an object'
            : String(value);

const bad = (at: string, expected: string, value: unknown): never => {
    throw new TypeError(`${at}: expected ${expected}, got ${describe(value)}`);
};

const unrepresentable = (at: string, value: unknown): never => {
    throw new LaminarTrap(
        'invalid-value',
        `${at}: ${describe(value)} is outside the safe integer range a plain host can hold`,
    );
};

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null;

/** A reference borrow arrives as a lens; its focus is the value. */
const focus = (value: unknown): unknown =>
    isObject(value) && (value as { kind?: unknown }).kind === 'lens'
        ? (value as unknown as { peek(): unknown }).peek()
        : value;

const wordLimits: Record<string, bigint> = {
    U8: 2n ** 8n,
    U32: 2n ** 32n,
    U64: 2n ** 64n,
};

/** A plain scalar's codec; `undefined` when `name` is not one. */
function scalar(name: string, engine: Engine, exact: boolean): Codec | undefined {
    switch (name) {
        case 'Bool':
            return {
                decode: (v) => v,
                encode: (v, at) => (typeof v === 'boolean' ? v : bad(at, 'a boolean', v)),
            };
        case 'String':
            return {
                decode: (v) => v,
                encode: (v, at) => (typeof v === 'string' ? v : bad(at, 'a string', v)),
            };
        case 'Float':
            return {
                decode: (v) => v,
                encode: (v, at) => (typeof v === 'number' ? v : bad(at, 'a number', v)),
            };
        case 'Int':
            return {
                decode(v, at) {
                    if (typeof v === 'bigint') {
                        const n = Number(v);
                        return Number.isSafeInteger(n) ? n : unrepresentable(at, v);
                    }
                    return Number.isSafeInteger(v) ? v : unrepresentable(at, v);
                },
                encode(v, at) {
                    if (!Number.isSafeInteger(v)) return bad(at, 'a safe integer', v);
                    return engine === 'reference' || exact ? BigInt(v as number) : v;
                },
            };
        case 'U8':
        case 'U32': {
            const limit = wordLimits[name]!;
            return {
                decode: (v) => (engine === 'reference' ? Number((v as WordValue).value) : v),
                encode(v, at) {
                    if (!Number.isInteger(v) || BigInt(v as number) >= limit || (v as number) < 0)
                        return bad(at, `a ${name} (an integer below ${limit})`, v);
                    return engine === 'reference'
                        ? ({ kind: 'word', type: name, value: BigInt(v as number) } as WordValue)
                        : v;
                },
            };
        }
        case 'U64':
            return {
                decode: (v) => (engine === 'reference' ? (v as WordValue).value : v),
                encode(v, at) {
                    if (typeof v !== 'bigint' || v < 0n || v >= wordLimits.U64!)
                        return bad(at, 'a U64 (a bigint below 2**64)', v);
                    return engine === 'reference'
                        ? ({ kind: 'word', type: 'U64', value: v } as WordValue)
                        : v;
                },
            };
        case 'Char':
            return {
                decode: (v) => String.fromCodePoint((v as { code: number }).code),
                encode(v, at) {
                    if (typeof v !== 'string' || [...v].length !== 1)
                        return bad(at, 'a string of exactly one code point', v);
                    const code = v.codePointAt(0)!;
                    return engine === 'reference' ? { kind: 'char', code } : new Char(code);
                },
            };
        default:
            return undefined;
    }
}

/** Build the codec for `type`, or throw a `HostAdapterError` naming `where` if it has none. */
function codecFor(
    type: SemanticType,
    engine: Engine,
    program: BrowserHostProgram,
    resources: ReadonlySet<string>,
    where: string,
): Codec {
    const exact = program.ints === 'exact';
    const recur = (inner: SemanticType) => codecFor(inner, engine, program, resources, where);
    const refuse = (reason: string): never => {
        throw new HostAdapterError(`${where}: ${reason} (${show(type)})`);
    };
    switch (type.tag) {
        case 'tuple': {
            if (!type.items.length) return { decode: () => null, encode: () => null };
            const items = type.items.map(recur);
            return {
                decode: (v, at) =>
                    (v as unknown[]).map((x, i) => items[i]!.decode(x, `${at}[${i}]`)),
                encode(v, at) {
                    if (!Array.isArray(v) || v.length !== items.length)
                        return bad(at, `an array of ${items.length} items`, v);
                    return v.map((x, i) => items[i]!.encode(x, `${at}[${i}]`));
                },
            };
        }
        case 'record': {
            if (type.rest) return refuse('open records are not supported');
            const fields = type.fields.map((f) => ({ name: f.name, codec: recur(f.type) }));
            const names = fields.map((f) => f.name);
            return {
                decode(v, at) {
                    const out: Record<string, unknown> = {};
                    fields.forEach((f, i) => {
                        // A reference record is the array of its fields in sorted name order.
                        const field =
                            engine === 'reference' ? (v as unknown[])[i] : (v as any)[f.name];
                        out[f.name] = f.codec.decode(field, `${at}.${f.name}`);
                    });
                    return out;
                },
                encode(v, at) {
                    if (!isObject(v) || Array.isArray(v)) return bad(at, 'an object', v);
                    const encoded = fields.map((f) => {
                        if (!(f.name in v)) return bad(at, `an object with a "${f.name}" field`, v);
                        return f.codec.encode(v[f.name], `${at}.${f.name}`);
                    });
                    return engine === 'reference'
                        ? named(encoded, names)
                        : Object.fromEntries(fields.map((f, i) => [f.name, encoded[i]]));
                },
            };
        }
        case 'con': {
            if (resources.has(type.name)) {
                // A resource is identity: the same bare bigint on both engines.
                return {
                    decode: (v, at) =>
                        typeof v === 'bigint' ? v : bad(at, 'a resource handle', v),
                    encode: (v, at) => (typeof v === 'bigint' ? v : bad(at, 'a bigint handle', v)),
                };
            }
            const simple = scalar(type.name, engine, exact);
            if (simple) return simple;
            if (type.name === 'Vector' && type.args.length === 1) {
                const itemType = type.args[0]!;
                const bytes = itemType.tag === 'con' && itemType.name === 'U8';
                const item = recur(itemType);
                return {
                    decode(v, at) {
                        const items =
                            engine === 'reference'
                                ? (v as { items: unknown[] }).items
                                : (v as Vector<unknown>).items;
                        const plain = items.map((x, i) => {
                            if (typeof x === 'symbol')
                                return bad(`${at}[${i}]`, 'a full element', 'a moved-out element');
                            return item.decode(x, `${at}[${i}]`);
                        });
                        return bytes ? Uint8Array.from(plain as number[]) : plain;
                    },
                    encode(v, at) {
                        if (!Array.isArray(v) && !(bytes && v instanceof Uint8Array))
                            return bad(at, bytes ? 'a Uint8Array' : 'an array', v);
                        const items = Array.from(v as ArrayLike<unknown>, (x, i) =>
                            item.encode(x, `${at}[${i}]`),
                        );
                        return engine === 'reference'
                            ? { kind: 'vector', items }
                            : new Vector(items);
                    },
                };
            }
            if (type.name === 'List' && type.args.length === 1) {
                const item = recur(type.args[0]!);
                return {
                    decode(v, at) {
                        const out: unknown[] = [];
                        if (engine === 'reference') {
                            (v as unknown[]).forEach((x, i) =>
                                out.push(item.decode(x, `${at}[${i}]`)),
                            );
                            return out;
                        }
                        let cell = v as { tag: string; items: unknown[] };
                        while (cell.tag === 'cons') {
                            out.push(item.decode(cell.items[0], `${at}[${out.length}]`));
                            cell = cell.items[1] as typeof cell;
                        }
                        return out;
                    },
                    encode(v, at) {
                        if (!Array.isArray(v)) return bad(at, 'an array', v);
                        const items = v.map((x, i) => item.encode(x, `${at}[${i}]`));
                        if (engine === 'reference') return list(items);
                        let chain: { tag: string; items: unknown[] } = { tag: 'nil', items: [] };
                        for (let i = items.length - 1; i >= 0; i--)
                            chain = { tag: 'cons', items: [items[i], chain] };
                        return chain;
                    },
                };
            }
            // A nominal wrapper (`type Rgb := {...}`) is transparent: it has the plain form of
            // what it holds. Declared sums, `Option`, and anything else are not supported.
            const wrapper = wrapperStep(program.imports, type, 0);
            if (!wrapper) return refuse('this type has no plain form');
            const held = recur(wrapper.held);
            return {
                decode: (v, at) => held.decode((v as { items: unknown[] }).items[0], at),
                encode(v, at) {
                    const inner = held.encode(v, at);
                    return engine === 'reference'
                        ? construct(type.name, [inner])
                        : { tag: type.name, items: [inner] };
                },
            };
        }
        default:
            return refuse('this type has no plain form');
    }
}

const isRun = (value: unknown): value is Generator<unknown, unknown, unknown> =>
    isObject(value) &&
    typeof (value as { next?: unknown }).next === 'function' &&
    typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function';

/** One operation, converted for one engine: plain arguments in, an engine result out. */
type Converted = {
    /** Decode engine arguments into plain ones. */
    args(values: readonly unknown[]): unknown[];
    /** Call the plain operation, returning the engine's result or a generator of one. */
    call(plain: unknown[]): unknown;
};

function convert(
    name: string,
    operation: HostedOperation,
    signature: SemanticType,
    engine: Engine,
    program: BrowserHostProgram,
    resources: ReadonlySet<string>,
): Converted {
    if (signature.tag !== 'fn')
        throw new HostAdapterError(`hosted operation ${name}: not a function`);
    const where = (what: string) => `hosted operation ${name}, ${what}`;
    const params = signature.args.map((flow: SemanticFlow, index) => {
        const place = where(`parameter ${index + 1}`);
        if (flow.tag === 'flow') {
            // A `~` borrow or an owned lens is only a resource handle to a plain host: the host
            // cannot replace a borrowed place.
            if (flow.read.tag !== 'con' || !resources.has(flow.read.name))
                throw new HostAdapterError(
                    `${place}: a borrowed or owned place of a non-resource type is not supported (${show(flow.read)})`,
                );
            return codecFor(flow.read, engine, program, resources, place);
        }
        return codecFor(flow.value, engine, program, resources, place);
    });
    if (signature.result.tag === 'flow')
        throw new HostAdapterError(`${where('result')}: a place result is not supported`);
    const result = codecFor(signature.result.value, engine, program, resources, where('result'));
    // The declared error row: case name to payload codecs. An absent row declares no errors.
    const cases = new Map<string, Codec[]>();
    const row = signature.throws;
    if (row) {
        if (row.tag !== 'record')
            throw new HostAdapterError(`${where('throws')}: the error row is not closed`);
        for (const entry of row.fields) {
            if (entry.type.tag !== 'tuple')
                throw new HostAdapterError(
                    `${where(`error ${entry.name}`)}: payload is not a tuple`,
                );
            cases.set(
                entry.name,
                entry.type.items.map((item, i) =>
                    codecFor(
                        item,
                        engine,
                        program,
                        resources,
                        where(`error ${entry.name} item ${i}`),
                    ),
                ),
            );
        }
    }
    const resultAt = where('result');
    /** A `LaminarThrow` of a declared case, payload converted; anything else passes unchanged. */
    const raised = (failure: unknown): unknown => {
        if (!(failure instanceof LaminarThrow)) return failure;
        const { tag, items } = (failure.value ?? {}) as { tag?: unknown; items?: unknown };
        const payload = typeof tag === 'string' ? cases.get(tag) : undefined;
        if (!payload)
            return new LaminarTrap(
                'invalid-value',
                `${where('error')}: threw ${String(tag)}, which its signature does not declare`,
            );
        if (!Array.isArray(items) || items.length !== payload.length)
            return new LaminarTrap(
                'invalid-value',
                `${where(`error ${String(tag)}`)}: expected ${payload.length} payload items`,
            );
        return new LaminarThrow({
            tag,
            items: payload.map((codec, i) =>
                codec.encode(items[i], where(`error ${String(tag)} item ${i}`)),
            ),
        });
    };
    return {
        args: (values) =>
            values.map((value, i) => params[i]!.decode(focus(value), where(`argument ${i + 1}`))),
        call(plain) {
            let outcome: unknown;
            try {
                outcome = operation(...plain);
            } catch (failure) {
                throw raised(failure);
            }
            if (!isRun(outcome)) return result.encode(outcome, resultAt);
            // A generator operation suspends the program: each request passes through to the
            // driver unchanged, and the value it returns, or throws, is converted as above.
            const run = outcome;
            return (function* () {
                let value: unknown;
                try {
                    value = yield* run;
                } catch (failure) {
                    throw raised(failure);
                }
                return result.encode(value, resultAt);
            })();
        },
    };
}

/**
 * Build both engines' bindings for a platform's `operations`.
 *
 * `hosted` is the checked platform the program runs against (`ReplHosted`) and `program` is the
 * checked program, whose `ints` mode and nominal constructors decide the engine forms. An
 * operation the platform declares but `operations` omits is simply not bound; an `operations`
 * key that names no hosted operation is an error, as is any type the mapping cannot express.
 * Without a hosted platform there is nothing to bind and the result is empty.
 */
export function createBrowserHostAdapter(
    operations: Readonly<Record<string, HostedOperation>>,
    context: { hosted: ReplHosted | undefined; program: BrowserHostProgram },
): BrowserHostAdapter {
    const adapter: BrowserHostAdapter = { foreign: new Map(), hostOperations: {} };
    const { hosted, program } = context;
    if (!hosted) return adapter;
    const definitions = hostedDefinitions(hosted.operations);
    const signatures = new Map(hosted.operations.map((entry) => [entry.id, entry.signature]));
    const resources = new Set(hosted.resources ?? []);
    for (const [name, operation] of Object.entries(operations)) {
        const id = definitions.get(name);
        if (id === undefined)
            throw new HostAdapterError(
                `the \`${hosted.platform}\` host implements \`${name}\`, which the platform does not declare`,
            );
        const signature = signatures.get(id)!;
        const reference = convert(name, operation, signature, 'reference', program, resources);
        adapter.foreign.set(id, (args) => reference.call(reference.args(args)) as any);
        const symbol = hosted.hostOperations?.get(id);
        if (symbol !== undefined) {
            const compiled = convert(name, operation, signature, 'ts', program, resources);
            adapter.hostOperations[symbol] = (...args: unknown[]) =>
                compiled.call(compiled.args(args));
        }
    }
    return adapter;
}
