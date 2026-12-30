// The run-time half of the browser host adapter: it executes a codec plan (see
// `browser-host-plan.ts`, which builds plans from checked signatures) against one engine's value
// forms. A platform writes each hosted operation once over plain values; the plan says how each
// parameter, result and declared error payload converts.
//
// This file has no imports and no dependency on the compiler. Two places use it verbatim:
//
//   - `browser-host-adapter.ts` runs it in process, passing the compiler's runtime classes, and
//   - `emitBoundary` embeds its source in `laminar_generated/host-adapter.ts` beside a
//     JSON-serializable plan, passing the classes the generated program module exports.
//
// Every runtime class comes in through `HostRuntime` because a generated program carries its own
// copy of the runtime: `instanceof` against another copy's `LaminarThrow` would silently fail.
// Keep this file free of imports and of top-level names that collide with the runtime's
// (`LaminarThrow`, `LaminarTrap`, `Char`, `Vector`).

/** One type's plain-value conversion, derived from its checked type. */
export type CodecPlan =
    | {
          k: 'bool' | 'string' | 'float' | 'u8' | 'u32' | 'u64' | 'char' | 'unit' | 'resource';
      }
    | { k: 'int'; exact: boolean }
    | { k: 'tuple'; items: CodecPlan[] }
    | { k: 'record'; fields: { name: string; plan: CodecPlan }[] }
    | { k: 'vector'; item: CodecPlan; bytes: boolean }
    | { k: 'list'; item: CodecPlan }
    | { k: 'wrapper'; name: string; held: CodecPlan }
    | {
          k: 'union';
          name: string;
          cases: { name: string; items: CodecPlan[] }[];
      };

/** One hosted operation's conversion plan. `errors` maps a declared case to its payload plans. */
export type OperationPlan = {
    /** The Laminar qualified name (`Canvas.create`), used in diagnostics. */
    name: string;
    params: CodecPlan[];
    result: CodecPlan;
    errors: Record<string, CodecPlan[]>;
    /** Declared `!Async`: it is given a signal after its arguments, and may give a promise. */
    waits?: true;
};

/** A plain hosted operation: plain arguments in, a plain result, or a generator or promise of one, out. */
export type PlainOperation = (...args: any[]) => unknown;

/** The engine's value classes and, for the reference evaluator, its value constructors. */
export type HostRuntime = {
    engine: 'reference' | 'ts';
    LaminarThrow: new (value: unknown) => Error;
    LaminarTrap: new (code: string, message?: string) => Error;
    /** `ts` engine only. */
    Char?: new (code: number) => unknown;
    /** `ts` engine only. */
    Vector?: new (items: any[]) => { items: unknown[] };
    /** Reference engine only. */
    reference?: {
        named(values: unknown[], names: string[]): unknown;
        construct(name: string, items: unknown[]): unknown;
        list(items: unknown[]): unknown;
    };
};

/** One operation, converted for one engine: engine arguments in, an engine result out. */
export type ConvertedOperation = {
    /** Decode engine arguments into plain ones. A signal after them is passed on. */
    args(values: readonly unknown[]): unknown[];
    /** Call the plain operation, returning the engine's result or a generator of one. */
    call(plain: unknown[]): unknown;
};

type Codec = {
    /** Engine value to plain value. `at` names the position. */
    decode(value: unknown, at: string): unknown;
    /** Plain value to engine value. */
    encode(value: unknown, at: string): unknown;
};

const describeValue = (value: unknown): string =>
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
    throw new TypeError(`${at}: expected ${expected}, got ${describeValue(value)}`);
};

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null;

/** A reference borrow arrives as a lens; its focus is the value. */
const focus = (value: unknown): unknown =>
    isObject(value) && value.kind === 'lens'
        ? (value as unknown as { peek(): unknown }).peek()
        : value;

const wordLimits: Record<string, bigint> = {
    u8: 2n ** 8n,
    u32: 2n ** 32n,
    u64: 2n ** 64n,
};

const wordTypes: Record<string, string> = { u8: 'U8', u32: 'U32', u64: 'U64' };

const isPromise = (value: unknown): value is PromiseLike<unknown> =>
    isObject(value) && typeof value.then === 'function';

const isRun = (value: unknown): value is Generator<unknown, unknown, unknown> =>
    isObject(value) &&
    typeof value.next === 'function' &&
    typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function';

/** Build the conversion for one plan node under `rt`. */
export function createCodec(plan: CodecPlan, rt: HostRuntime): Codec {
    const reference = rt.engine === 'reference';
    const recur = (inner: CodecPlan) => createCodec(inner, rt);
    switch (plan.k) {
        case 'bool':
            return {
                decode: (v) => v,
                encode: (v, at) => (typeof v === 'boolean' ? v : bad(at, 'a boolean', v)),
            };
        case 'string':
            return {
                decode: (v) => v,
                encode: (v, at) => (typeof v === 'string' ? v : bad(at, 'a string', v)),
            };
        case 'float':
            return {
                decode: (v) => v,
                encode: (v, at) => (typeof v === 'number' ? v : bad(at, 'a number', v)),
            };
        case 'int': {
            const exact = plan.exact;
            return {
                decode(v, at) {
                    const n = typeof v === 'bigint' ? Number(v) : v;
                    if (Number.isSafeInteger(n)) return n;
                    throw new rt.LaminarTrap(
                        'invalid-value',
                        `${at}: ${describeValue(v)} is outside the safe integer range a plain host can hold`,
                    );
                },
                encode(v, at) {
                    if (!Number.isSafeInteger(v)) return bad(at, 'a safe integer', v);
                    return reference || exact ? BigInt(v as number) : v;
                },
            };
        }
        case 'u8':
        case 'u32': {
            const limit = wordLimits[plan.k]!;
            const type = wordTypes[plan.k]!;
            return {
                decode: (v) => (reference ? Number((v as { value: bigint }).value) : v),
                encode(v, at) {
                    if (!Number.isInteger(v) || BigInt(v as number) >= limit || (v as number) < 0)
                        return bad(at, `a ${type} (an integer below ${limit})`, v);
                    return reference ? { kind: 'word', type, value: BigInt(v as number) } : v;
                },
            };
        }
        case 'u64':
            return {
                decode: (v) => (reference ? (v as { value: bigint }).value : v),
                encode(v, at) {
                    if (typeof v !== 'bigint' || v < 0n || v >= wordLimits.u64!)
                        return bad(at, 'a U64 (a bigint below 2**64)', v);
                    return reference ? { kind: 'word', type: 'U64', value: v } : v;
                },
            };
        case 'char':
            return {
                decode: (v) => String.fromCodePoint((v as { code: number }).code),
                encode(v, at) {
                    if (typeof v !== 'string' || [...v].length !== 1)
                        return bad(at, 'a string of exactly one code point', v);
                    const code = v.codePointAt(0)!;
                    return reference ? { kind: 'char', code } : new rt.Char!(code);
                },
            };
        case 'unit':
            return { decode: () => null, encode: () => null };
        case 'resource':
            // A resource is identity: the same bare bigint on both engines.
            return {
                decode: (v, at) => (typeof v === 'bigint' ? v : bad(at, 'a resource handle', v)),
                encode: (v, at) => (typeof v === 'bigint' ? v : bad(at, 'a bigint handle', v)),
            };
        case 'tuple': {
            const items = plan.items.map(recur);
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
            const fields = plan.fields.map((f) => ({ name: f.name, codec: recur(f.plan) }));
            const names = fields.map((f) => f.name);
            return {
                decode(v, at) {
                    const out: Record<string, unknown> = {};
                    fields.forEach((f, i) => {
                        // A reference record is the array of its fields in sorted name order.
                        const field = reference ? (v as unknown[])[i] : (v as any)[f.name];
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
                    return reference
                        ? rt.reference!.named(encoded, names)
                        : Object.fromEntries(fields.map((f, i) => [f.name, encoded[i]]));
                },
            };
        }
        case 'vector': {
            const bytes = plan.bytes;
            const item = recur(plan.item);
            return {
                decode(v, at) {
                    const items = (v as { items: unknown[] }).items;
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
                    return reference ? { kind: 'vector', items } : new rt.Vector!(items);
                },
            };
        }
        case 'list': {
            const item = recur(plan.item);
            return {
                decode(v, at) {
                    const out: unknown[] = [];
                    if (reference) {
                        (v as unknown[]).forEach((x, i) => out.push(item.decode(x, `${at}[${i}]`)));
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
                    if (reference) return rt.reference!.list(items);
                    let chain: { tag: string; items: unknown[] } = { tag: 'nil', items: [] };
                    for (let i = items.length - 1; i >= 0; i--)
                        chain = { tag: 'cons', items: [items[i], chain] };
                    return chain;
                },
            };
        }
        case 'wrapper': {
            // A nominal wrapper (`type Rgb = {...}`) is transparent: it has the plain form of
            // what it holds.
            const held = recur(plan.held);
            const name = plan.name;
            return {
                decode: (v, at) => held.decode((v as { items: unknown[] }).items[0], at),
                encode(v, at) {
                    const inner = held.encode(v, at);
                    return reference
                        ? rt.reference!.construct(name, [inner])
                        : { tag: name, items: [inner] };
                },
            };
        }
        case 'union': {
            // A declared sum (`type TouchMode = [Off, Keys(List(String)), Native]`) has the public
            // form `{tag: 'Off'}` or `{tag: 'Keys', items: [payload...]}`. Nullary cases omit
            // `items` in plain values.
            const cases = new Map(
                plan.cases.map((entry) => [
                    entry.name,
                    { items: entry.items.map(recur), arity: entry.items.length },
                ]),
            );
            const typeName = plan.name;
            return {
                decode(v, at) {
                    if (!isObject(v) || Array.isArray(v)) return bad(at, `a ${typeName}`, v);
                    const tag = reference
                        ? (v as { name?: unknown }).name
                        : (v as { tag?: unknown }).tag;
                    if (typeof tag !== 'string') return bad(at, `a ${typeName}`, v);
                    const entry = cases.get(tag);
                    if (!entry) return bad(at, `a case of ${typeName}`, v);
                    const raw = (v as { items?: unknown }).items;
                    if (!Array.isArray(raw) || raw.length !== entry.arity)
                        return bad(at, `a ${typeName}.${tag} payload`, v);
                    if (!entry.arity) return { tag };
                    return {
                        tag,
                        items: raw.map((x, i) => entry.items[i]!.decode(x, `${at}.${tag}[${i}]`)),
                    };
                },
                encode(v, at) {
                    if (!isObject(v) || Array.isArray(v)) return bad(at, 'an object', v);
                    const tag = (v as { tag?: unknown }).tag;
                    if (typeof tag !== 'string') return bad(at, `a ${typeName} with a tag`, v);
                    const entry = cases.get(tag);
                    if (!entry) return bad(at, `a case of ${typeName}`, v);
                    if (!entry.arity) {
                        if ('items' in v && (v as { items?: unknown }).items !== undefined)
                            return bad(at, `a ${typeName}.${tag} without items`, v);
                        return reference ? rt.reference!.construct(tag, []) : { tag, items: [] };
                    }
                    const raw = (v as { items?: unknown }).items;
                    if (!Array.isArray(raw) || raw.length !== entry.arity)
                        return bad(at, `a ${typeName}.${tag} payload`, v);
                    const items = raw.map((x, i) =>
                        entry.items[i]!.encode(x, `${at}.${tag}[${i}]`),
                    );
                    return reference ? rt.reference!.construct(tag, items) : { tag, items };
                },
            };
        }
    }
}

/** A thrown declared case: the engine's own class, or a platform's structurally identical one. */
const thrownCase = (failure: unknown, rt: HostRuntime): { value: unknown } | undefined =>
    failure instanceof rt.LaminarThrow ||
    (isObject(failure) && failure.name === 'LaminarThrow' && 'value' in failure)
        ? (failure as unknown as { value: unknown })
        : undefined;

/** Convert one plain operation for `rt`'s engine. */
export function convertOperation(
    plan: OperationPlan,
    operation: PlainOperation,
    rt: HostRuntime,
): ConvertedOperation {
    const name = plan.name;
    const where = (what: string) => `hosted operation ${name}, ${what}`;
    const params = plan.params.map((p) => createCodec(p, rt));
    const result = createCodec(plan.result, rt);
    const cases = new Map<string, Codec[]>(
        Object.entries(plan.errors).map(([tag, items]) => [
            tag,
            items.map((p) => createCodec(p, rt)),
        ]),
    );
    const resultAt = where('result');
    /** A throw of a declared case, payload converted; anything else passes unchanged. */
    const raised = (failure: unknown): unknown => {
        const thrown = thrownCase(failure, rt);
        if (!thrown) return failure;
        const { tag, items } = (thrown.value ?? {}) as { tag?: unknown; items?: unknown };
        const payload = typeof tag === 'string' ? cases.get(tag) : undefined;
        if (!payload)
            return new rt.LaminarTrap(
                'invalid-value',
                `${where('error')}: threw ${String(tag)}, which its signature does not declare`,
            );
        if (!Array.isArray(items) || items.length !== payload.length)
            return new rt.LaminarTrap(
                'invalid-value',
                `${where(`error ${String(tag)}`)}: expected ${payload.length} payload items`,
            );
        return new rt.LaminarThrow({
            tag,
            items: payload.map((codec, i) =>
                codec.encode(items[i], where(`error ${String(tag)} item ${i}`)),
            ),
        });
    };
    return {
        args: (values) =>
            values.map((value, i) =>
                i < params.length
                    ? params[i]!.decode(focus(value), where(`argument ${i + 1}`))
                    : value,
            ),
        call(plain) {
            let outcome: unknown;
            try {
                outcome = operation(...plain);
            } catch (failure) {
                throw raised(failure);
            }
            if (plan.waits && isPromise(outcome)) {
                if (rt.engine === 'reference') {
                    outcome.then(undefined, () => {});
                    throw new rt.LaminarTrap(
                        'host-promise',
                        `hosted operation ${name} gave a promise, which the reference evaluator cannot wait for`,
                    );
                }
                return outcome.then(
                    (value) => result.encode(value, resultAt),
                    (failure) => {
                        throw raised(failure);
                    },
                );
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

/** An operation as the engine calls it: engine arguments in, an engine result out. */
export function bindOperation(
    plan: OperationPlan,
    operation: PlainOperation,
    rt: HostRuntime,
): (...args: any[]) => unknown {
    const converted = convertOperation(plan, operation, rt);
    return (...args: unknown[]) => converted.call(converted.args(args));
}
