/** Platform-neutral runtime for generated TypeScript. Never imports the evaluator. */
export class Char {
    readonly code: number;
    constructor(code: number) {
        this.code = code;
    }
}

/** Mutable, owned storage; only dup/array create independent element copies. */
export class Vector<T> {
    readonly items: (T | Empty)[];
    private readonly holes = new Set<number>();
    constructor(items: T[] = []) {
        this.items = items;
        items.forEach((value, index) => {
            if (!full(value)) this.holes.add(index);
        });
    }
    get complete(): boolean {
        return this.holes.size === 0;
    }
    append(value: T): void {
        if (!full(value)) this.holes.add(this.items.length);
        this.items.push(value);
    }
    put(index: number, value: T | Empty): T | Empty {
        const old = this.items[index]!;
        // Remember completeness at insertion: a nested vector can mutate in place.
        if (full(value)) this.holes.delete(index);
        else this.holes.add(index);
        this.items[index] = value;
        return old;
    }
}

export const EMPTY = Symbol('laminar-empty');
export type Empty = typeof EMPTY;
export type Path = readonly (string | number)[];
export type Tagged<
    Tag extends string = string,
    Items extends readonly unknown[] = readonly unknown[],
> = {
    readonly tag: Tag;
    readonly items: Items;
};

export class LaminarTrap extends Error {
    readonly code: string;
    constructor(code: string, message: string = code) {
        super(message);
        this.name = 'LaminarTrap';
        this.code = code;
    }
}

export class LaminarThrow extends Error {
    readonly value: unknown;
    constructor(value: unknown) {
        super('Laminar throw');
        this.name = 'LaminarThrow';
        this.value = value;
    }
}

/** Storage is erased inside this facade; read and write endpoints are independent. */
export interface Lens<R, W = R> {
    peek(): R | Empty;
    replace(value: W | Empty): R | Empty;
    finish(): void;
}

type TupleValue<T extends readonly unknown[]> = T extends readonly [] ? null : T;
type Reads<L extends readonly unknown[]> = {
    readonly [K in keyof L]: L[K] extends { peek(): infer R } ? Exclude<R, Empty> : never;
};
type Writes<L extends readonly unknown[]> = {
    readonly [K in keyof L]: L[K] extends { replace(value: infer W): unknown }
        ? Exclude<W, Empty>
        : never;
};

const trap = (code: string, message?: string): never => {
    throw new LaminarTrap(code, message);
};
const full = (initial: unknown): boolean => {
    const pending = [initial];
    while (pending.length) {
        const value = pending.pop();
        if (value === EMPTY) return false;
        if (value instanceof Vector) {
            if (!value.complete) return false;
            continue;
        }
        if (value !== null && typeof value === 'object') pending.push(...Object.values(value));
    }
    return true;
};

/** Static lowering resolves wrappers to ordinary `items`/index paths before calling this. */
const getPath = (value: unknown, path: Path): unknown => {
    for (const step of path) {
        if (value === null || typeof value !== 'object' || !Object.hasOwn(value, step))
            return trap('projection', 'Projection into missing storage');
        value = (value as Record<string | number, unknown>)[step];
    }
    return value;
};
const setPath = (value: unknown, path: Path, replacement: unknown): unknown => {
    if (path.length === 0) return replacement;
    const [head, ...tail] = path;
    const child = getPath(value, [head]);
    const result = Array.isArray(value) ? [...value] : { ...(value as object) };
    (result as Record<string | number, unknown>)[head] = setPath(child, tail, replacement);
    return result;
};

export type TsHost = {
    stdout?: (text: string) => void;
    stdin?: () => string;
    key?: (milliseconds: number) => string;
    seed?: number;
    readFileSync?: (path: string) => Uint8Array;
    writeFileSync?: (path: string, bytes: Uint8Array) => void;
};
export type RuntimeOptions = { debug?: boolean; onDisposeClosure?: () => void };

export function createRuntime(options: RuntimeOptions = {}) {
    const debug = options.debug ?? false;
    let host: TsHost = {};
    let disposed = 0;
    type ClosureState = {
        used: boolean;
        captures: readonly unknown[];
        linear: boolean;
        clone: () => unknown;
    };
    // Keep ordinary callable signatures; ownership metadata never appears in the ABI.
    const closures = new WeakMap<Function, ClosureState>();
    const suppliedCopies = new WeakMap<Function, () => unknown>();
    const copy = <T>(value: T): T => {
        if (typeof value === 'function') {
            const state = closures.get(value);
            if (state) {
                if (state.linear) trap('owned-lens-copy');
                return (suppliedCopies.get(value)?.() ?? state.clone()) as T;
            }
        }
        if (value instanceof Vector) return new Vector(value.items.map(copy)) as T;
        if (value instanceof Char) return value;
        if (Array.isArray(value)) return value.map(copy) as T;
        if (value && typeof value === 'object')
            return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)])) as T;
        return value;
    };
    const dispose = (value: unknown): void => {
        if (!debug) return;
        if (typeof value === 'function') {
            const state = closures.get(value);
            if (!state) return;
            if (debug && state.used) trap('affine-twice');
            if (debug && state.linear) trap('owned-lens-leak');
            state.used = true;
            state.captures.forEach(dispose);
            disposed++;
            if (debug) options.onDisposeClosure?.();
        } else if (value && typeof value === 'object' && !(value instanceof Char))
            Object.values(value).forEach(dispose);
    };
    // Factory parameters snapshot moved capture values. Copies rebuild fresh affine state.
    const closure = <C extends readonly unknown[], A extends unknown[], R>(
        factory: (...captures: C) => (...args: A) => R,
        captures: C,
        linear = false,
    ): ((...args: A) => R) => {
        const state: ClosureState = {
            used: false,
            captures,
            linear,
            clone: () => closure(factory, copy(captures), linear),
        };
        const fn = factory(...captures);
        const result = (...args: A): R => {
            if (debug && state.used) trap('affine-twice');
            state.used = true;
            return fn(...args);
        };
        closures.set(result, state);
        return result;
    };
    // Context restoration is host state restoration, never language unwinding.
    let needs: ReadonlyMap<string, unknown> = new Map();
    const under = <R>(context: ReadonlyMap<string, unknown>, body: () => R): R => {
        const before = needs;
        needs = context;
        try {
            return body();
        } finally {
            needs = before;
        }
    };
    const supply = <A extends unknown[], R>(
        fn: (...args: A) => R,
        context = new Map(needs),
    ): ((...args: A) => R) => {
        const result = (...args: A): R => under(context, () => fn(...args));
        const state = closures.get(fn);
        if (state) {
            closures.set(result, state);
            suppliedCopies.set(result, () => supply(copy(fn), context));
        }
        return result;
    };
    const checkFull = <T>(value: T | Empty, code = 'empty-place'): T => {
        if (debug && !full(value)) trap(code);
        return value as T;
    };
    const ref = <R, W = R>(get: () => R | Empty, set: (value: W | Empty) => void): Lens<R, W> => ({
        peek: get,
        replace(value) {
            const old = get();
            set(value);
            return old;
        },
        finish() {},
    });
    const cell = <R, W = R>(initial: R | Empty): Lens<R, W> => {
        let value: unknown = initial;
        return ref<R, W>(
            () => value as R | Empty,
            (next) => {
                value = next;
            },
        );
    };
    const project = <R, W = R>(base: Lens<unknown, never>, path: Path): Lens<R, W> => ({
        peek: () => getPath(base.peek(), path) as R | Empty,
        replace(value) {
            // Re-read the parent: other projections may already have rebuilt it.
            const previous = base.peek();
            const old = getPath(previous, path);
            base.replace(setPath(previous, path, value) as never);
            return old as R | Empty;
        },
        finish: () => base.finish(),
    });
    // Reborrowing drops restoration ownership and flattens reference-only paths.
    const references = new WeakMap<object, { base: Lens<unknown, never>; path: Path }>();
    const borrow = <R, W>(source: Lens<unknown, never>, path: Path): Lens<R, W> => {
        const previous = references.get(source);
        const base = previous?.base ?? source;
        const steps = [...(previous?.path ?? []), ...path];
        const result = project<R, W>(
            ref(
                () => base.peek(),
                (v) => {
                    base.replace(v as never);
                },
            ),
            steps,
        );
        references.set(result, { base, path: steps });
        return result;
    };
    const scoped = <R, W>(inner: Lens<R, W>, close: () => void): Lens<R, W> => {
        let finished = false;
        return {
            peek: () => inner.peek(),
            replace: (value) => inner.replace(value),
            finish() {
                if (debug && finished) trap('restoration-twice');
                finished = true;
                inner.finish();
                close();
            },
        };
    };
    const aggregate = (
        items: readonly Lens<unknown, never>[],
        tag?: string,
        reporting?: { opaque: string },
    ): Lens<unknown, unknown> => ({
        peek: () =>
            tag === undefined
                ? items.length
                    ? items.map((item) => item.peek())
                    : null
                : markReported({ tag, items: items.map((item) => item.peek()) }, reporting),
        replace(value) {
            let parts: readonly unknown[];
            if (value === EMPTY) parts = items.map(() => EMPTY);
            else if (tag === undefined) {
                if (!items.length && value === null) return null;
                if (!Array.isArray(value)) return trap('lens-shape');
                parts = value;
            } else {
                if (
                    !value ||
                    typeof value !== 'object' ||
                    !('tag' in value) ||
                    value.tag !== tag ||
                    !('items' in value) ||
                    !Array.isArray(value.items)
                )
                    return trap('lens-tag');
                parts = value.items;
            }
            if (parts.length !== items.length) return trap('lens-arity');
            const old = items.map((item, index) => item.replace(parts[index] as never));
            return tag === undefined
                ? items.length
                    ? old
                    : null
                : markReported({ tag, items: old }, reporting);
        },
        // Aggregate children restore in source order, unlike a call's borrowed arguments.
        finish() {
            for (const item of items) item.finish();
        },
    });
    const tupleLens = <const L extends readonly unknown[]>(
        items: L & (L extends readonly Lens<unknown, never>[] ? unknown : never),
    ): Lens<TupleValue<Reads<L>>, TupleValue<Writes<L>>> =>
        aggregate(items as readonly Lens<unknown, never>[]) as Lens<
            TupleValue<Reads<L>>,
            TupleValue<Writes<L>>
        >;
    const constructorLens = <Tag extends string, const L extends readonly unknown[]>(
        tag: Tag,
        items: L & (L extends readonly Lens<unknown, never>[] ? unknown : never),
        reporting?: { opaque: string },
    ): Lens<Tagged<Tag, Reads<L>>, Tagged<Tag, Writes<L>>> =>
        aggregate(items as readonly Lens<unknown, never>[], tag, reporting) as Lens<
            Tagged<Tag, Reads<L>>,
            Tagged<Tag, Writes<L>>
        >;
    const move = <R, W>(lens: Lens<R, W>, partialRecord = false): R => {
        const value = lens.peek();
        // Verified record spreads may consume a record with fields that they refill/remove.
        const old = partialRecord
            ? value === EMPTY
                ? trap('empty-place')
                : value
            : checkFull(value);
        // The sentinel also preserves swap's consumed-RHS semantics in release builds.
        lens.replace(EMPTY);
        return old;
    };
    const logical = (value: unknown): unknown => {
        if (value === EMPTY) return null;
        if (value instanceof Vector) return value;
        if (value instanceof Char) return value;
        if (Array.isArray(value)) return value.map(logical);
        if (value !== null && typeof value === 'object')
            return Object.fromEntries(
                Object.entries(value).map(([key, item]) => [key, logical(item)]),
            );
        return value;
    };
    const swap = <R, W>(lens: Lens<R, W>, value: W): R | null => {
        const old = lens.replace(value);
        lens.finish();
        return logical(old) as R | null;
    };
    const finishBorrowed = (lenses: readonly Lens<unknown, never>[]): void => {
        for (let index = lenses.length - 1; index >= 0; index--) lenses[index].finish();
    };
    /** Track ownership separately from storage. `give` removes without restoring. */
    const ownedLenses = () => {
        const held = new Map<string, Lens<unknown, never>>();
        return {
            hold(name: string, lens: Lens<unknown, never>) {
                held.set(name, lens);
            },
            give(name: string) {
                const lens = held.get(name);
                held.delete(name);
                return lens;
            },
            end(name: string) {
                const lens = held.get(name);
                held.delete(name);
                if (lens) {
                    checkFull(lens.peek());
                    lens.finish();
                }
            },
            checkExit() {
                if (debug && held.size) trap('owned-lens-leak');
            },
        };
    };
    const affine = <Args extends unknown[], Result>(fn: (...args: Args) => Result) => {
        let used = false;
        const consume = () => {
            if (debug && used) trap('affine-twice');
            used = true;
        };
        return {
            call(...args: Args): Result {
                consume();
                return fn(...args);
            },
            dispose() {
                consume();
                if (debug) options.onDisposeClosure?.();
            },
        };
    };
    const int = (value: number, exact: boolean): number | bigint => (exact ? BigInt(value) : value);
    const index = (value: number | bigint, parent: Vector<unknown>, exact: boolean): number => {
        if (value < 0 || value >= parent.items.length)
            throw new LaminarThrow({
                tag: 'IndexOutOfBounds',
                items: [{ index: value, length: int(parent.items.length, exact) }],
            });
        return Number(value);
    };
    const element = <T>(at: number | bigint, parent: Lens<Vector<T>>, exact: boolean): Lens<T> => {
        const current = (): Vector<T> => {
            const v = parent.peek();
            if (v === EMPTY) return trap('empty-place');
            return v;
        };
        const k = index(at, current(), exact);
        // Never retain an array snapshot: sibling writes and parent replacements stay visible.
        return {
            peek: () => current().items[k]!,
            replace(value) {
                const v = current();
                const old = v.put(k, value);
                // Refresh containing vectors even when this vector keeps its identity.
                parent.replace(v);
                return old;
            },
            finish() {},
        };
    };
    const read = <R, W>(lens: Lens<R, W>): R => checkFull(lens.peek());
    const slice = <T>(
        start: number | bigint,
        end: number | bigint,
        parent: Lens<Vector<T>>,
        exact: boolean,
    ): Lens<Vector<T>> => {
        const original = read(parent);
        if (start < 0 || end < start || end > original.items.length)
            throw new LaminarThrow({
                tag: 'InvalidSlice',
                items: [{ start, end, length: int(original.items.length, exact) }],
            });
        const first = Number(start),
            last = Number(end);
        const view = new Vector(original.items.slice(first, last) as T[]);
        const focus = cell(view);
        return scoped(focus, () => {
            const current = read(focus);
            if (current !== view || current.items.length !== last - first)
                trap('slice-integrity', 'A slice view was replaced or resized');
            const target = read(parent);
            for (let k = 0; k < current.items.length; k++) target.put(first + k, current.items[k]!);
            parent.replace(target);
        });
    };
    const hostCall = <T>(operation: string, resource: string, callback: () => T): T => {
        try {
            return callback();
        } catch (error) {
            if (error instanceof LaminarTrap || error instanceof LaminarThrow) throw error;
            throw new LaminarThrow({
                tag: 'IoError',
                items: [
                    {
                        message: error instanceof Error ? error.message : String(error),
                        operation,
                        resource,
                    },
                ],
            });
        }
    };
    const service = <K extends keyof TsHost>(key: K): NonNullable<TsHost[K]> => {
        const value = host[key];
        if (value === undefined) trap('missing-host', 'Missing ' + key);
        return value as NonNullable<TsHost[K]>;
    };
    const write = (text: string, operation = 'write'): null =>
        hostCall(operation, 'stdout', () => {
            service('stdout')(text);
            return null;
        });
    let rng = 0;
    return {
        need: <T>(name: string): T => {
            if (!needs.has(name)) return trap('missing-dependency', name);
            return copy(needs.get(name)) as T;
        },
        supply,
        context: () => needs,
        restoreContext: (context: ReadonlyMap<string, unknown>) => {
            needs = context;
        },
        enterNeed: (name: string, value: unknown): (() => void) => {
            const before = needs;
            needs = new Map(needs).set(name, value);
            return () => {
                needs = before;
                dispose(value);
            };
        },
        inject: <R>(name: string, value: unknown, body: () => R): R => {
            let result: R;
            try {
                result = under(new Map(needs).set(name, value), body);
            } catch (error) {
                if (error instanceof LaminarThrow) dispose(value);
                throw error;
            }
            dispose(value);
            return result;
        },
        element,
        slice,
        array: <T>(length: number | bigint, value: T): Vector<T> => {
            if (length < 0) {
                dispose(value);
                throw new LaminarThrow({ tag: 'InvalidArrayLength', items: [length] });
            }
            if (length > 0x7fffffff || length > Math.floor(0x7fffffff / 8)) {
                dispose(value);
                throw new LaminarThrow({
                    tag: 'ResourceLimit',
                    items: ['array exceeds the supported collection size'],
                });
            }
            const result = new Vector(Array.from({ length: Number(length) }, () => copy(value)));
            dispose(value);
            return result;
        },
        swapElements: <T>(
            i: number | bigint,
            j: number | bigint,
            parent: Lens<Vector<T>>,
            exact: boolean,
        ): null => {
            const v = read(parent),
                a = index(i, v, exact),
                b = index(j, v, exact),
                old = v.items[a]!;
            v.put(a, v.items[b]!);
            v.put(b, old);
            return null;
        },
        push: <T>(v: Vector<T>, value: T): Vector<T> => {
            v.append(value);
            return v;
        },
        write,
        getInput: (prompt: string): string => {
            write(prompt, 'getInput');
            return hostCall('getInput', 'stdin', () => service('stdin')());
        },
        waitKey: (milliseconds: number | bigint): string =>
            hostCall('waitKey', 'stdin', () => service('key')(Number(milliseconds))),
        random: (bound: number | bigint, exact: boolean): number | bigint => {
            if (bound < 1 || bound >= 2 ** 32)
                throw new LaminarThrow({ tag: 'InvalidRandomBound', items: [bound] });
            if (rng === 0) rng = (host.seed ?? Date.now()) >>> 0 || 2463534242;
            rng = (rng ^ (rng << 13)) >>> 0;
            rng = (rng ^ (rng >>> 17)) >>> 0;
            rng = (rng ^ (rng << 5)) >>> 0;
            return int(rng % Number(bound), exact);
        },
        readBytes: (path: string): Vector<number> =>
            new Vector(
                Array.from(hostCall('readBytes', path, () => service('readFileSync')(path))),
            ),
        writeBytes: (
            path: string,
            v: Vector<number | bigint>,
            checked: boolean,
            exact: boolean,
        ): null => {
            if (checked) {
                const bad = v.items.findIndex((x) => x !== EMPTY && (x < 0 || x >= 256));
                if (bad >= 0) {
                    const value = v.items[bad];
                    dispose(v);
                    throw new LaminarThrow({
                        tag: 'InvalidByte',
                        items: [{ index: int(bad, exact), value }],
                    });
                }
            }
            const bytes = Uint8Array.from(v.items.map(Number));
            const result = hostCall(checked ? 'writeFile' : 'writeBytes', path, () => {
                service('writeFileSync')(path, bytes);
                return null;
            });
            if (checked) dispose(v);
            return result;
        },
        copy,
        dispose,
        closure,
        setHost: (next: TsHost) => {
            host = next;
            rng = 0;
        },
        disposalCount: () => disposed,
        print: (text: string) => write(text + '\n', 'print'),
        ref,
        borrow,
        cell,
        project,
        scoped,
        tupleLens,
        constructorLens,
        move,
        swap,
        finishBorrowed,
        read: <R, W>(lens: Lens<R, W>): R => checkFull(lens.peek()),
        restored: (value: unknown): void => {
            checkFull(value, 'restored-empty');
        },
        affine,
        ownedLenses,
    };
}

/** Test interface, not the public ABI. Records report fields in name order. */
export function resultProtocol(value: unknown): unknown {
    const marker = reportedMarker(value);
    if (marker) return marker;
    if (value instanceof Vector) return value.items.map(resultProtocol);
    if (value instanceof Char) return String.fromCodePoint(value.code);
    if (typeof value === 'number') {
        if (Number.isNaN(value)) return { number: 'NaN' };
        if (!Number.isFinite(value)) return { number: value < 0 ? '-Infinity' : 'Infinity' };
        if (Object.is(value, -0)) return { number: '-0' };
        return value;
    }
    if (typeof value === 'bigint') return { bigint: String(value) };
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) return value.map(resultProtocol);
    if (value && typeof value === 'object') {
        if ('tag' in value && 'items' in value && Array.isArray(value.items)) {
            if (value.tag === 'nil') return [];
            if (value.tag === 'cons' && value.items.length === 2) {
                const tail = resultProtocol(value.items[1]);
                if (Array.isArray(tail)) return [resultProtocol(value.items[0]), ...tail];
            }
            return {
                tag: reportingName(String(value.tag)),
                items: value.items.map(resultProtocol),
            };
        }
        return Object.keys(value)
            .sort()
            .map((key) => resultProtocol((value as Record<string, unknown>)[key]));
    }
    return trap('result-protocol', 'Unsupported result value');
}

/** Typed IR establishes the thrown union at each catch boundary. */
export function caughtValue<T>(error: unknown): T {
    if (!(error instanceof LaminarThrow)) throw error;
    return error.value as T;
}

/** Open row subtraction has no corresponding TypeScript lacks constraint. */
export function recordRest(value: unknown, omitted: readonly string[]): unknown {
    if (value === null || typeof value !== 'object') return trap('record-shape');
    return Object.fromEntries(Object.entries(value).filter(([key]) => !omitted.includes(key)));
}

/** Lists use the same ordinary tagged representation as user nominal values. */
export type RuntimeList<T> =
    | Tagged<'nil', readonly []>
    | Tagged<'cons', readonly [T, RuntimeList<T>]>;
export function stringChars(text: string): RuntimeList<Char> {
    const points = Array.from(text);
    let value: RuntimeList<Char> = { tag: 'nil', items: [] };
    for (let k = points.length - 1; k >= 0; k--)
        value = { tag: 'cons', items: [new Char(points[k]!.codePointAt(0)!), value] };
    return value;
}

/** Metadata is copied with values; result formatting stops before the payload. */
export function markReported<T>(value: T, descriptor?: { opaque: string }): T {
    if (descriptor && value && typeof value === 'object')
        Object.assign(value, { $opaque: descriptor.opaque });
    return value;
}
export const reportedMarker = (value: unknown): string | undefined =>
    value && typeof value === 'object' && '$opaque' in value && typeof value.$opaque === 'string'
        ? value.$opaque
        : undefined;

/** Canonical nominal identities are not public output spellings. */
export const reportingName = (name: string): string => {
    if (!name.startsWith('@')) return name;
    const end = name.indexOf('@', 1);
    return end < 0
        ? name
        : name
              .slice(end + 1)
              .split('.')
              .map(decodeURIComponent)
              .join('.');
};
