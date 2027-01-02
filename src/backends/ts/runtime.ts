/** Platform-neutral runtime for generated TypeScript. Never imports the evaluator. */
import { LaminarThrow, LaminarTrap } from '../../runtime/errors.ts';
import { OpenTable } from '../../open-table.ts';
import { maxCollectionBytes } from '../../resource-limits.ts';
import { decodeUtf8, encodeUtf8 } from '../../scalars.ts';
import { hashStructural, type StructuralHashValue } from '../../structural-hash.ts';

// The shared throw vocabulary lives in `runtime/` so the evaluator and the browser host
// adapter need no edge into this backend; re-exported here so generated programs keep it.
export { LaminarThrow, LaminarTrap };

export class Char {
    readonly code: number;
    constructor(code: number) {
        this.code = code;
    }
}

export class HashMap<K, V> {
    readonly table: OpenTable<K, V>;
    constructor(table: OpenTable<K, V>) {
        this.table = table;
    }
}

export class HashSet<K> {
    readonly table: OpenTable<K, null>;
    constructor(table: OpenTable<K, null>) {
        this.table = table;
    }
}

/** Mutable, owned text and its length in UTF-8 bytes. */
export class StringBuilder {
    text = '';
    bytes = 0;
    append(added: string): void {
        const bytes = this.bytes + stringByteCount(added);
        if (bytes > maxCollectionBytes)
            trap('resource-limit', 'string builder exceeds the supported collection size');
        this.text += added;
        this.bytes = bytes;
    }
    /** Gives the text, and leaves the builder empty. */
    take(): string {
        const { text } = this;
        this.text = '';
        this.bytes = 0;
        return text;
    }
    copy(): StringBuilder {
        const copied = new StringBuilder();
        copied.text = this.text;
        copied.bytes = this.bytes;
        return copied;
    }
}

export type HashNode =
    | { kind: 'parameter'; parameter: number }
    | { kind: 'int' }
    | { kind: 'word'; word: 'U8' | 'U32' | 'U64' }
    | { kind: 'bool' | 'string' | 'char' }
    | { kind: 'tuple'; items: readonly number[] }
    | { kind: 'record'; fields: readonly (readonly [string, number])[]; rest?: number }
    | { kind: 'list'; item: number }
    | { kind: 'union'; row: number }
    | { kind: 'variant'; cases: readonly (readonly [string, readonly number[]])[] };

/** Type evidence required because JS uses numbers for Int, U8 and U32. */
export interface HashKey {
    readonly nodes: readonly HashNode[];
    readonly parameters: readonly HashKey[];
}

export const makeHashKey = (
    nodes: readonly HashNode[],
    parameters: readonly HashKey[] = [],
): HashKey => ({ nodes, parameters });

type HashLocation = readonly [HashKey, number];

function hashNode(key: HashKey, at: number): HashLocation {
    let node = key.nodes[at]!;
    while (node.kind === 'parameter') {
        key = key.parameters[node.parameter]!;
        at = 0;
        node = key.nodes[0]!;
    }
    return [key, at];
}

function hashFields(key: HashKey, at: number, fields: Map<string, HashLocation>): void {
    [key, at] = hashNode(key, at);
    const node = key.nodes[at]!;
    if (node.kind === 'tuple' && !node.items.length) return;
    if (node.kind !== 'record') return trap('hash-key', 'Invalid record key evidence');
    if (node.rest !== undefined) hashFields(key, node.rest, fields);
    for (const [name, field] of node.fields) fields.set(name, [key, field]);
}

function hashCase(key: HashKey, at: number, tag: string): [HashKey, readonly number[]] {
    [key, at] = hashNode(key, at);
    const node = key.nodes[at]!;
    if (node.kind === 'variant') {
        const found = node.cases.find(([name]) => name === tag);
        if (found) return [key, found[1]];
    } else if (node.kind === 'union') return hashCase(key, node.row, tag);
    else if (node.kind === 'record') {
        const found = node.fields.find(([name]) => name === tag);
        if (found) {
            const args = key.nodes[found[1]]!;
            if (args.kind === 'tuple') return [key, args.items];
        } else if (node.rest !== undefined) return hashCase(key, node.rest, tag);
    }
    return trap('hash-key', 'Invalid union key evidence');
}

function hashValue(key: HashKey, at: number, value: unknown): StructuralHashValue {
    [key, at] = hashNode(key, at);
    const node = key.nodes[at]!;
    switch (node.kind) {
        case 'int':
            return BigInt(value as number | bigint);
        case 'word':
            return { kind: 'word', type: node.word, value: BigInt(value as number | bigint) };
        case 'bool':
        case 'string':
            return value as boolean | string;
        case 'char':
            return { kind: 'char', code: (value as Char).code };
        case 'tuple':
            return {
                kind: 'tuple',
                items: node.items.map((item, k) => hashValue(key, item, (value as unknown[])[k])),
            };
        case 'record': {
            const record = value as Record<string, unknown>;
            if (node.rest === undefined)
                return {
                    kind: 'record',
                    items: node.fields.map(([name, item]) => hashValue(key, item, record[name])),
                };
            const fields = new Map<string, HashLocation>();
            hashFields(key, at, fields);
            return {
                kind: 'record',
                items: [...fields.keys()].sort().map((name) => {
                    const [plan, field] = fields.get(name)!;
                    return hashValue(plan, field, record[name]);
                }),
            };
        }
        case 'list': {
            const items: StructuralHashValue[] = [];
            let rest = value as Tagged<string, readonly unknown[]>;
            while (rest.tag === 'cons') {
                items.push(hashValue(key, node.item, rest.items[0]));
                rest = rest.items[1] as typeof rest;
            }
            if (rest.tag !== 'nil') return trap('hash-key', 'Invalid List key');
            return { kind: 'list', items };
        }
        case 'union':
        case 'variant': {
            const { tag, items } = value as Tagged<string, readonly unknown[]>;
            const [plan, args] = hashCase(key, at, tag);
            return {
                kind: 'variant',
                name: reportingName(tag),
                items: args.map((item, k) => hashValue(plan, item, items[k])),
            };
        }
        default:
            return trap('hash-key', 'Invalid Hashable type evidence');
    }
}

/** Mutable, owned storage; only dup/array create independent element copies. */
export class Vector<T> {
    readonly items: (T | Empty)[];
    /** How many elements are empty themselves. A hole inside an element is not counted here. */
    private holes = 0;
    /** An element has parts, which a pointer can empty without telling this vector. */
    private parts = false;
    constructor(items: T[] = []) {
        this.items = items;
        for (const value of items) this.note(value);
    }
    /** Whether no element is empty. Elements with parts have to be looked into as well: see `inner`. */
    get complete(): boolean {
        return this.holes === 0;
    }
    /** The elements that can be incomplete themselves; none for a vector that only held scalars. */
    get inner(): readonly unknown[] {
        return this.parts ? this.items : [];
    }
    push(value: T): void {
        // The array is written first: a frozen vector (debug, shared to a host) then fails with nothing changed.
        this.items.push(value);
        this.note(value);
    }
    take(): T {
        const value = this.items.pop()!;
        if (value === EMPTY) this.holes--;
        return value as T;
    }
    move(from: number, to: number): void {
        if (from === to) return;
        const value = this.items[from]!;
        if (from < to) {
            for (let index = from; index < to; index++) this.items[index] = this.items[index + 1]!;
        } else {
            for (let index = from; index > to; index--) this.items[index] = this.items[index - 1]!;
        }
        this.items[to] = value;
    }
    put(index: number, value: T | Empty): T | Empty {
        const old = this.items[index]!;
        this.items[index] = value;
        if (old === EMPTY) this.holes--;
        this.note(value);
        return old;
    }
    private note(value: T | Empty): void {
        if (value === EMPTY) this.holes++;
        else if (value !== null && typeof value === 'object' && !this.parts) this.parts = true;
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

/**
 * An error beyond the row of the scope it left, so nothing in the program names it. It is
 * deliberately not a `LaminarThrow`: every generated `catch` rethrows anything else, so a
 * `try` cannot catch it. The runner (or a host driver) reports it and exits nonzero.
 */
export class LaminarUncaught extends Error {
    readonly value: unknown;
    constructor(value: unknown) {
        super(describeUncaught(value));
        this.name = 'LaminarUncaught';
        this.value = value;
    }
}

/** A thrown value as source would write it, for a host driver that prints `error.message`. */
function describeUncaught(value: unknown): string {
    if (value instanceof Vector) return '[:' + value.items.map(describeUncaught).join(', ') + ':]';
    if (value instanceof HashMap)
        return (
            'Map([' +
            Array.from(
                value.table,
                ({ key, value }) =>
                    '(' + describeUncaught(key) + ', ' + describeUncaught(value) + ')',
            ).join(', ') +
            '])'
        );
    if (value instanceof HashSet)
        return (
            'Set([' + Array.from(value.table, ({ key }) => describeUncaught(key)).join(', ') + '])'
        );
    if (value instanceof StringBuilder) return 'StringBuilder(' + JSON.stringify(value.text) + ')';
    if (value instanceof Char) return "'" + String.fromCodePoint(value.code) + "'";
    if (Array.isArray(value)) return '(' + value.map(describeUncaught).join(', ') + ')';
    if (value && typeof value === 'object') {
        if ('tag' in value && 'items' in value && Array.isArray(value.items)) {
            const items = value.items as unknown[];
            return (
                reportingName(String(value.tag)) +
                (items.length ? '(' + items.map(describeUncaught).join(', ') + ')' : '')
            );
        }
        return (
            '{' +
            Object.keys(value)
                .sort()
                .map(
                    (key) => key + ': ' + describeUncaught((value as Record<string, unknown>)[key]),
                )
                .join(', ') +
            '}'
        );
    }
    if (typeof value === 'string') return JSON.stringify(value);
    return String(value);
}

/** Host services only the runtime's driver can answer. */
export type HostRequest =
    | { op: 'input' }
    | { op: 'key'; milliseconds: number }
    | { op: 'platform'; kind: string; payload?: unknown };
/** A host may answer a suspended request with a declared I/O failure. */
export type HostReply = string | { kind: 'host-error'; message: string };
/** What a suspending task asks of its scheduler. */
export type Request =
    /** Make a task of `run`, with the dependencies `context`. Resumed at once with it. */
    | { op: 'start'; run: Run<unknown>; context: ReadonlyMap<string, unknown> }
    /**
     * Wait for one of `tasks` to finish, and take what it gave: resumed with a `Taken`. Only their
     * one holder asks, and not again for a task that it took the result of.
     */
    | { op: 'wait'; tasks: readonly SchedulerTask[] }
    /**
     * Wait until all of `tasks` have finished, or one has thrown. Resumed with the position of the
     * one that threw first, or -1. Takes nothing.
     */
    | { op: 'waitAll'; tasks: readonly SchedulerTask[] }
    /**
     * Cancel `task` and wait for it to finish, unless it is detached. Resumed with what the task
     * gave, if nothing took it.
     */
    | { op: 'end'; task: SchedulerTask }
    /** Enter a cleanup that may wait, or leave one. */
    | { op: 'mask'; by: 1 | -1 }
    /** An operation of the host that may wait is about to run. */
    | { op: 'interruption' }
    /**
     * Wait for what an operation of the host has promised, which `controller` tells of a cancel. One
     * that `keeps` what it was given is told of none.
     */
    | { op: 'host'; pending: PromiseLike<unknown>; controller: AbortController; keeps: boolean }
    /** One that `keeps` its value is never interrupted, as that would lose something linear. */
    | { op: 'send'; channel: Channel; value: unknown; keeps?: true }
    | { op: 'receive'; channel: Channel }
    | { op: 'sleep'; milliseconds: number }
    | HostRequest;
/** Nothing is ready to run until `woken`, when a sleep is over or the host has done something. */
type Idle = { op: 'idle'; woken: Promise<void> };
/** Which of the tasks that were waited for had finished, by its position, and what it gave. */
type Taken = { at: number; result: unknown };
/** Generated functions in suspending mode are generators of requests. */
export type Run<T> = Generator<Request, T, unknown>;
/** A task, which is also its handle. Like a channel, it is one object however often it is copied. */
export class SchedulerTask {
    readonly run: Run<unknown>;
    /** The dependencies it runs with, while something else runs. */
    context: ReadonlyMap<string, unknown>;
    cancelled = false;
    /** How many cleanups it is in the middle of. */
    masks = 0;
    /** Set while it is in a wait that can be interrupted: take it out of there. */
    leave: (() => void) | undefined = undefined;
    /** Set while the host does something for it that can be interrupted: say so to the host. */
    abort: (() => void) | undefined = undefined;
    /** Once it has finished, how many had by then, which says which of two was first. */
    finished: number | undefined = undefined;
    /** What it gave, once it has finished and until something takes it. */
    result: unknown = undefined;
    /** Wakes the task that waits for this one to finish. */
    tell: (() => void) | undefined = undefined;
    /** Ending its lens leaves it alone. */
    detached = false;
    constructor(run: Run<unknown>, context: ReadonlyMap<string, unknown>) {
        this.run = run;
        this.context = context;
    }
}
/** Unbuffered: whichever side arrives first waits here for the other. */
export class Channel<_T = unknown> {
    senders: { task: SchedulerTask; value: unknown }[] = [];
    receivers: SchedulerTask[] = [];
}
/** A value that is one object of the runtime's, with nothing of the program's to copy or drop. */
const isHandle = (value: unknown): value is Channel | SchedulerTask =>
    value instanceof Channel || value instanceof SchedulerTask;
/** The reserved case, which a cancelled task throws: `CANCELLED` in `src/core/semantic.ts`. */
const CANCELLED = '%cancelled';
const interruption = (): LaminarThrow => new LaminarThrow({ tag: CANCELLED, items: [true] });
/** Whether `error` is the host's answer to being told of a cancel. */
const isAbort = (error: unknown, signal: AbortSignal): boolean =>
    signal.aborted &&
    (error === signal.reason || (error as { name?: unknown } | null)?.name === 'AbortError');
const isPromise = (value: unknown): value is PromiseLike<unknown> =>
    !!value &&
    typeof value === 'object' &&
    typeof (value as PromiseLike<unknown>).then === 'function';
const isRun = (value: unknown): value is Run<unknown> =>
    !!value &&
    typeof value === 'object' &&
    typeof (value as Run<unknown>).next === 'function' &&
    typeof (value as Run<unknown>).throw === 'function';

/** Storage is erased inside this facade; read and write endpoints are independent.
 * A suspending lens can finish lazily, because restoration may run generated cleanup. */
export interface Lens<R, W = R> {
    /** The lenses that an aggregate lens is made of. Such a lens has no object to point into. */
    readonly parts?: readonly Lens<unknown, never>[] | undefined;
    peek(): R | Empty;
    replace(value: W | Empty): R | Empty;
    finish(): void | Run<void>;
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
/** Finish a run when a host calls a function directly: it must not suspend. */
const settleDirect = (value: unknown): unknown => {
    if (!isRun(value)) return value;
    const step = value.next();
    if (step.done) return step.value;
    return trap(
        'unexpected-suspend',
        'A function without suspending effects yielded to the scheduler',
    );
};
const full = (initial: unknown): boolean => {
    const pending = [initial];
    while (pending.length) {
        const value = pending.pop();
        if (value === EMPTY) return false;
        if (value instanceof Vector) {
            if (!value.complete) return false;
            // An element's own parts are read, not remembered: a pointer writes them in place.
            for (const item of value.inner) pending.push(item);
            continue;
        }
        if (value instanceof HashMap || value instanceof HashSet) {
            for (const { key, value: item } of value.table) pending.push(key, item);
            continue;
        }
        if (value !== null && typeof value === 'object' && !isHandle(value))
            for (const item of Object.values(value)) pending.push(item);
    }
    return true;
};

/**
 * A tagged value whose last item is the rest of a list: `{tag, items: [head, tail]}`, or any
 * other value with a non-empty `items` array. Its tail is walked as a loop, not as recursion.
 */
type Spine = { items: unknown[] } & object;
const isSpine = (value: unknown): value is Spine =>
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Vector) &&
    !isHandle(value) &&
    !(value instanceof Char) &&
    Object.hasOwn(value, 'items') &&
    Array.isArray((value as Spine).items) &&
    (value as Spine).items.length > 0;

/**
 * Rebuild a chain of spines (a long list) without recursing once per link. The result is what
 * `Object.fromEntries` over the entries would give, with `leaf` applied to every other value, in
 * the order a recursive walk would visit them: the entries before `items` of each link, the
 * tail's subtree, then the entries after `items` of each link, innermost first.
 */
const rebuildSpine = (first: Spine, leaf: (value: unknown) => unknown): object => {
    type Link = {
        source: Record<string, unknown>;
        target: Record<string, unknown>;
        items: unknown[];
        after: string[];
    };
    const links: Link[] = [];
    let current: unknown = first;
    while (isSpine(current)) {
        const source = current as Record<string, unknown>;
        const sourceItems = source.items as unknown[];
        const target: Record<string, unknown> = {};
        const items: unknown[] = [];
        const after: string[] = [];
        let seenItems = false;
        for (const key of Object.keys(source)) {
            if (seenItems) after.push(key);
            else if (key === 'items') {
                seenItems = true;
                // Every item but the last is a leaf; the last is the tail, filled in below.
                for (let k = 0; k < sourceItems.length - 1; k++) items.push(leaf(sourceItems[k]));
                target[key] = items;
            } else target[key] = leaf(source[key]);
        }
        links.push({ source, target, items, after });
        current = sourceItems[sourceItems.length - 1];
    }
    let result: unknown = leaf(current);
    for (let k = links.length - 1; k >= 0; k--) {
        const link = links[k]!;
        link.items.push(result);
        for (const key of link.after) link.target[key] = leaf(link.source[key]);
        result = link.target;
    }
    return result as object;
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
/**
 * A lens is a pointer: an object, and the key in it that the lens is of. Nothing is copied to make
 * one or put back when it ends. While a writable lens is live, the checker lets nothing else use its
 * source, so no other pointer can be left aimed at an object that is replaced. One case is not
 * covered: a place lent as an argument, or assigned to, may have its root replaced by a later
 * argument or by the right side, as in `f(~p.a.b, { p := {...}; 3 })`. So a pointer is made where
 * it is used, not where its source is lent.
 */
class Slot<R, W = R> implements Lens<R, W> {
    readonly object: Record<string | number, unknown>;
    readonly key: string | number;
    constructor(object: object, key: string | number) {
        this.object = object as Record<string | number, unknown>;
        this.key = key;
    }
    peek(): R | Empty {
        return this.object[this.key] as R | Empty;
    }
    replace(value: W | Empty): R | Empty {
        const old = this.object[this.key];
        this.object[this.key] = value;
        return old as R | Empty;
    }
    finish(): void {}
}
/** A lens without its finish. It is never made of another one, so passing a lens on is not a chain. */
class Lent<R, W = R> implements Lens<R, W> {
    readonly lens: Lens<R, W>;
    readonly parts: Lens<R, W>['parts'];
    constructor(lens: Lens<R, W>) {
        this.lens = lens;
        this.parts = lens.parts;
    }
    peek(): R | Empty {
        return this.lens.peek();
    }
    replace(value: W | Empty): R | Empty {
        return this.lens.replace(value);
    }
    finish(): void {}
}
/**
 * The items of an aggregate lens, for a match to point into. There is no array that holds them, so
 * each index reads and writes the lens it stands for. Only a match sees one: `copy` makes a plain
 * array of it, and what is moved out of an aggregate comes from its lens.
 */
class PartItems extends Array<unknown> {
    declare readonly lenses: readonly Lens<unknown, never>[];
    /** `map` and the like make ordinary arrays. */
    static override get [Symbol.species]() {
        return Array;
    }
    constructor(lenses: readonly Lens<unknown, never>[]) {
        super();
        Object.defineProperty(this, 'lenses', { value: lenses });
        lenses.forEach((lens, index) =>
            Object.defineProperty(this, index, {
                enumerable: true,
                get: () => targetOf(lens),
                set: (value) => lens.replace(value as never),
            }),
        );
    }
}
/**
 * What a lens is of, to point into: the object itself, or for a lens made of others a stand-in for
 * it. `peek` builds an aggregate's value anew, and a write into that would be lost.
 */
const targetOf = (lens: Lens<unknown, never>): unknown => {
    const value = lens.peek();
    if (!lens.parts?.length) return value;
    const items = new PartItems(lens.parts);
    return Array.isArray(value) ? items : { ...(value as Tagged), items };
};
/** The pointer to a vector's element, which writes through `put` so that empty elements are counted. */
class ElementSlot<T> implements Lens<T> {
    readonly vector: Vector<T>;
    readonly index: number;
    constructor(vector: Vector<T>, index: number) {
        this.vector = vector;
        this.index = index;
    }
    peek(): T | Empty {
        return this.vector.items[this.index]!;
    }
    replace(value: T | Empty): T | Empty {
        return this.vector.put(this.index, value);
    }
    finish(): void {}
}

export type TsHost = {
    stdout?: (text: string) => void;
    stdin?: () => string;
    key?: (milliseconds: number) => string;
    seed?: number;
    readFileSync?: (path: string) => Uint8Array;
    writeFileSync?: (path: string, bytes: Uint8Array) => void;
};
export type RuntimeOptions = {
    debug?: boolean;
    onDisposeClosure?: () => void;
    /** Emit-time suspending mode: functions, finishes and natives yield to a scheduler. */
    suspending?: boolean;
};

/**
 * How Laminar's call bridge reaches the raw generator behind a direct wrapper. It is shared by the
 * runtimes of one module, since a hot session calls definitions made by one from another.
 */
const rawInvokes = new WeakMap<Function, (...args: never[]) => unknown>();

export function createRuntime(options: RuntimeOptions = {}) {
    const debug = options.debug ?? false;
    const suspending = options.suspending ?? false;
    let host: TsHost = {};
    let disposed = 0;
    type ClosureState = {
        used: boolean;
        captures: readonly unknown[];
        linear: boolean;
        /** No state or linear capture: the checker lets it be shared, so it is not affine. */
        shared: boolean;
        clone: () => unknown;
    };
    // Keep ordinary callable signatures; ownership metadata never appears in the ABI.
    const closures = new WeakMap<Function, ClosureState>();
    const suppliedCopies = new WeakMap<Function, () => unknown>();
    /** Plain wrappers for first-class globals, cached by raw callee. */
    const directWrappers = new WeakMap<Function, Function>();
    const copy = <T>(value: T): T => {
        if (typeof value === 'function') {
            const state = closures.get(value);
            if (state) {
                if (state.linear) trap('owned-lens-copy');
                return (suppliedCopies.get(value)?.() ?? state.clone()) as T;
            }
        }
        if (value instanceof Vector) return new Vector(value.items.map(copy)) as T;
        if (value instanceof HashMap) return new HashMap(value.table.copy(copy, copy)) as T;
        if (value instanceof HashSet) return new HashSet(value.table.copy(copy, () => null)) as T;
        if (value instanceof StringBuilder) return value.copy() as T;
        // A handle is shared, like a host resource, never duplicated.
        if (isHandle(value)) return value;
        if (value instanceof Char) return value;
        if (isSpine(value)) return rebuildSpine(value, copy) as T;
        if (Array.isArray(value)) return value.map(copy) as T;
        if (value && typeof value === 'object')
            return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)])) as T;
        return value;
    };
    const dispose = (value: unknown): void => {
        if (!debug) return;
        // Pending steps, last in first out. Children are pushed in reverse so they run in order,
        // and a closure's count is pushed before its captures so it runs after them.
        const work: (() => void)[] = [];
        const children = (items: readonly unknown[]): void => {
            for (let k = items.length - 1; k >= 0; k--) work.push(() => visit(items[k]));
        };
        const visit = (value: unknown): void => {
            if (typeof value === 'function') {
                const state = closures.get(value);
                if (!state) return;
                // A shared closure has no affinity: dropping one holder observes nothing.
                if (!state.shared) {
                    if (debug && state.used) trap('affine-twice');
                    if (debug && state.linear) trap('owned-lens-leak');
                    state.used = true;
                }
                work.push(() => {
                    disposed++;
                    if (debug) options.onDisposeClosure?.();
                });
                children(state.captures);
            } else if (value instanceof HashMap || value instanceof HashSet) {
                children(Array.from(value.table).flatMap(({ key, value }) => [key, value]));
            } else if (
                value &&
                typeof value === 'object' &&
                !(value instanceof Char) &&
                !isHandle(value)
            )
                children(Object.values(value));
        };
        work.push(() => visit(value));
        while (work.length) work.pop()!();
    };
    // Factory parameters snapshot moved capture values. Copies rebuild fresh affine state.
    const closure = <C extends readonly unknown[], A extends unknown[], R>(
        factory: (...captures: C) => (...args: A) => R,
        captures: C,
        linear = false,
        /** The checker found no state or linear capture, so every holder may call it. */
        shared = false,
    ): ((...args: A) => R) => {
        const state: ClosureState = {
            used: false,
            captures,
            linear,
            shared,
            clone: () => closure(factory, copy(captures), linear, shared),
        };
        const fn = factory(...captures);
        const invokeRaw = (...args: A): R => {
            if (debug && !shared && state.used) trap('affine-twice');
            if (!shared) state.used = true;
            return fn(...args);
        };
        const result: (...args: A) => R = suspending
            ? (...args: A): R => settleDirect(invokeRaw(...args)) as R
            : invokeRaw;
        rawInvokes.set(result, invokeRaw as (...args: never[]) => unknown);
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
    /** Invoke a callable with one convention: user generators delegate; plain natives return. */
    const call = function* callImpl<R>(
        fn: (...args: never[]) => unknown,
        args: readonly unknown[],
    ): Run<R> {
        const invoke = rawInvokes.get(fn) ?? fn;
        const result = (invoke as (...values: unknown[]) => unknown)(...args);
        if (isRun(result)) return (yield* result) as R;
        return result as R;
    } as <R>(fn: (...args: never[]) => unknown, args: readonly unknown[]) => Run<R>;
    /**
     * A host-callable view of a first-class global: settles a generator to completion and traps
     * if it suspends. The raw callee stays registered, so Laminar's `call` still yields it.
     */
    const direct = <A extends unknown[], R>(fn: (...args: A) => R): ((...args: A) => R) => {
        const raw = (rawInvokes.get(fn) ?? fn) as (...args: A) => R;
        const cached = directWrappers.get(raw);
        if (cached) return cached as (...args: A) => R;
        const wrapper = (...args: A): R => settleDirect(raw(...args)) as R;
        directWrappers.set(raw, wrapper);
        rawInvokes.set(wrapper, raw as (...args: never[]) => unknown);
        return wrapper;
    };
    const underRun = function* <R>(context: ReadonlyMap<string, unknown>, run: Run<R>): Run<R> {
        const before = needs;
        needs = context;
        try {
            return yield* run;
        } finally {
            needs = before;
        }
    };
    const supply = <A extends unknown[], R>(
        fn: (...args: A) => R,
        context = new Map(needs),
    ): ((...args: A) => R) => {
        const result = (suspending
            ? function* (...args: A): Run<R> {
                  return (yield* underRun(context, call(fn, args))) as R;
              }
            : (...args: A): R => under(context, () => fn(...args))) as unknown as (...args: A) => R;
        const state = closures.get(fn);
        if (state) {
            closures.set(result, state);
            suppliedCopies.set(result, () => supply(copy(fn), context));
        }
        return result;
    };
    /** Finish a lens, delegating any suspending restoration. */
    const endLens = function* endLensImpl<R, W>(lens: Lens<R, W>): Run<void> {
        const pending = lens.finish();
        if (isRun(pending)) yield* pending;
    } as <R, W>(lens: Lens<R, W>) => Run<void>;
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
    /** Storage of its own, for a value that no place of the program holds. */
    const cell = <R, W = R>(initial: R | Empty): Lens<R, W> => new Slot<R, W>([initial], 0);
    /**
     * A pointer to the key or the value of the occupied slot `at` of a table, for one pass of a loop
     * over the slots. A key is only read: it is shared, and nothing writes it.
     */
    const tableSlot = <R, W = R>(
        table: OpenTable<any, any>,
        at: number,
        part: 'key' | 'value',
    ): Lens<R, W> =>
        part === 'key'
            ? ref<R, W>(
                  () => table.at(at)!.key,
                  () => trap('table-key', 'A key of a table was written'),
              )
            : ref<R, W>(
                  () => table.at(at)!.value,
                  (next) => {
                      table.setValue(at, next);
                  },
              );
    /** A pointer to the part `key` of `value`, which a path has already been walked to. */
    const slot = <R, W = R>(value: unknown, key: string | number): Lens<R, W> =>
        value === null || typeof value !== 'object' || !Object.hasOwn(value, key)
            ? trap('projection', 'Projection into missing storage')
            : value instanceof PartItems
              ? (lent(value.lenses[key as number]!) as unknown as Lens<R, W>)
              : new Slot<R, W>(value, key);
    /** A pointer to the part at `path` of what `lens` is of. An aggregate has it in one of its lenses. */
    const part = <R, W = R>(lens: Lens<unknown, never>, path: Path): Lens<R, W> => {
        let within = lens;
        let at = 0;
        while (within.parts && at < path.length) {
            // A constructor's lenses are its `items`; a tuple's are its own.
            if (typeof path[at] === 'string') at++;
            within = within.parts[path[at++] as number]!;
        }
        // The aggregate ends its lenses.
        if (at === path.length) return lent(within) as unknown as Lens<R, W>;
        let value: unknown = within.peek();
        for (; at < path.length - 1; at++) value = getPath(value, [path[at]!]);
        return slot<R, W>(value, path[at]!);
    };
    /**
     * A lens that someone else ends, for a holder that ends what it is given. Lowering makes one only
     * where a lens is passed on to such a holder; every other reborrow is the lens itself.
     */
    const lent = <R, W>(lens: Lens<R, W>): Lens<R, W> =>
        lens instanceof Slot || lens instanceof ElementSlot || lens instanceof Lent
            ? lens
            : new Lent(lens);
    const scoped = <R, W>(inner: Lens<R, W>, close: () => void | Run<void>): Lens<R, W> => {
        let finished = false;
        return {
            parts: inner.parts,
            peek: () => inner.peek(),
            replace: (value) => inner.replace(value),
            finish() {
                if (debug && finished) trap('restoration-twice');
                finished = true;
                const ended = inner.finish();
                if (isRun(ended))
                    return (function* () {
                        yield* ended;
                        const next = close();
                        if (isRun(next)) yield* next;
                    })();
                const next = close();
                return isRun(next) ? next : undefined;
            },
        };
    };
    const aggregate = (
        items: readonly Lens<unknown, never>[],
        tag?: string,
        reporting?: { opaque: string },
    ): Lens<unknown, unknown> => ({
        parts: items,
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
        // Aggregate children end last to first, as nested scopes do.
        finish() {
            if (!suspending) {
                for (let index = items.length - 1; index >= 0; index--) items[index].finish();
                return;
            }
            return (function* () {
                for (let index = items.length - 1; index >= 0; index--) {
                    const ended = items[index].finish();
                    if (isRun(ended)) yield* ended;
                }
            })();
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
        if (value instanceof Vector || value instanceof HashMap || value instanceof HashSet)
            return value;
        if (value instanceof Char || value instanceof StringBuilder || isHandle(value))
            return value;
        if (isSpine(value)) return rebuildSpine(value, logical);
        if (Array.isArray(value)) return value.map(logical);
        if (value !== null && typeof value === 'object')
            return Object.fromEntries(
                Object.entries(value).map(([key, item]) => [key, logical(item)]),
            );
        return value;
    };
    /** A swap through a lens that has nothing to finish. */
    const exchange = <R, W>(lens: Lens<R, W>, value: W): R | null =>
        logical(lens.replace(value)) as R | null;
    /** A swap through a lens that ends with it. */
    const swap = <R, W>(lens: Lens<R, W>, value: W): R | null => {
        const old = lens.replace(value);
        lens.finish();
        return logical(old) as R | null;
    };
    const swapAsync = function* swapAsyncImpl<R, W>(lens: Lens<R, W>, value: W): Run<R | null> {
        const old = lens.replace(value);
        yield* endLens(lens);
        return logical(old) as R | null;
    } as <R, W>(lens: Lens<R, W>, value: W) => Run<R | null>;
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
            /** Remove an owned lens without ending it, so a suspending caller can. */
            take(name: string) {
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
    const endOwned = function* endOwnedImpl(
        state: ReturnType<typeof ownedLenses>,
        name: string,
    ): Run<void> {
        const lens = state.take(name);
        if (!lens) return;
        checkFull(lens.peek());
        yield* endLens(lens);
    } as (state: ReturnType<typeof ownedLenses>, name: string) => Run<void>;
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
    // A missing parent traps before any index validation or element access. Shared by the
    // element lens and the checked read through it so both report the same empty-place trap.
    const parentVector = <T>(parent: Lens<Vector<T>>): Vector<T> => {
        const v = parent.peek();
        if (v === EMPTY) return trap('empty-place');
        return v;
    };
    const element = <T>(at: number | bigint, parent: Lens<Vector<T>>, exact: boolean): Lens<T> => {
        const vector = parentVector(parent);
        return new ElementSlot(vector, index(at, vector, exact));
    };
    const read = <R, W>(lens: Lens<R, W>): R => checkFull(lens.peek());
    const slice = <T>(
        parent: Lens<Vector<T>>,
        start: number | bigint,
        end: number | bigint,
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
        });
    };
    const hostCall = <T>(operation: string, resource: string, callback: () => T): T => {
        try {
            return callback();
        } catch (error) {
            if (
                error instanceof LaminarTrap ||
                error instanceof LaminarThrow ||
                error instanceof LaminarUncaught
            )
                throw error;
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
    const injectSync = <R>(name: string, value: unknown, body: () => R): R => {
        let result: R;
        try {
            result = under(new Map(needs).set(name, value), body);
        } catch (error) {
            if (error instanceof LaminarThrow || error instanceof LaminarUncaught) dispose(value);
            throw error;
        }
        dispose(value);
        return result;
    };
    const injectGen = function* injectGenImpl<R>(
        name: string,
        value: unknown,
        body: () => Run<R>,
    ): Run<R> {
        try {
            const result = yield* underRun(new Map(needs).set(name, value), body());
            dispose(value);
            return result;
        } catch (error) {
            if (error instanceof LaminarThrow || error instanceof LaminarUncaught) dispose(value);
            throw error;
        }
    } as <R>(name: string, value: unknown, body: () => Run<R>) => Run<R>;

    const getInputSync = (prompt: string): string => {
        write(prompt, 'getInput');
        return hostCall('getInput', 'stdin', () => service('stdin')());
    };
    const waitKeySync = (milliseconds: number | bigint): string =>
        hostCall('waitKey', 'stdin', () => service('key')(Number(milliseconds)));

    const chanNew = <T = unknown>(): Channel<T> => new Channel<T>();
    const chanSend = function* chanSendImpl<T>(channel: Channel<T>, value: T): Run<null> {
        yield { op: 'send', channel, value };
        return null;
    } as <T>(channel: Channel<T>, value: T) => Run<null>;
    /** The send of a value that is not `Droppable`. */
    const chanSendLinear = function* chanSendLinearImpl<T>(
        channel: Channel<T>,
        value: T,
    ): Run<null> {
        yield { op: 'send', channel, value, keeps: true };
        return null;
    } as <T>(channel: Channel<T>, value: T) => Run<null>;
    const chanRecv = function* chanRecvImpl<T>(channel: Channel<T>): Run<T> {
        return (yield { op: 'receive', channel }) as T;
    } as <T>(channel: Channel<T>) => Run<T>;
    const sleepTask = function* sleepImpl(milliseconds: number | bigint): Run<null> {
        yield { op: 'sleep', milliseconds: Number(milliseconds) };
        return null;
    } as (milliseconds: number | bigint) => Run<null>;
    const replyText = (reply: HostReply, operation: string): string => {
        if (typeof reply === 'string') return reply;
        throw new LaminarThrow({
            tag: 'IoError',
            items: [{ message: reply.message, operation, resource: 'stdin' }],
        });
    };
    const getInputTask = function* getInputImpl(prompt: string): Run<string> {
        write(prompt, 'getInput');
        const reply = (yield { op: 'input' }) as HostReply;
        return replyText(reply, 'getInput');
    } as (prompt: string) => Run<string>;
    const waitKeyTask = function* waitKeyImpl(milliseconds: number | bigint): Run<string> {
        const reply = (yield {
            op: 'key',
            milliseconds: Number(milliseconds),
        }) as HostReply;
        return replyText(reply, 'waitKey');
    } as (milliseconds: number | bigint) => Run<string>;

    // What these ask goes to the scheduler that runs the code, which in a hot session is not always
    // that of the runtime the code was compiled against.
    /** Make a task that calls `work`. It runs once the one that starts it waits. */
    const taskStart = function* taskStartImpl(work: () => Run<unknown>): Run<unknown> {
        const context = new Map<string, unknown>();
        for (const [name, value] of needs) context.set(name, copy(value));
        return yield { op: 'start', run: call(work, []), context };
    } as (work: () => Run<unknown>) => Run<unknown>;
    /** Wait for the first of `list` to finish, and give its position and its result. */
    const taskWait = (exact: boolean) =>
        function* taskWaitImpl(list: RuntimeList<SchedulerTask>): Run<unknown> {
            const tasks: SchedulerTask[] = [];
            for (let rest = list; rest.tag === 'cons'; rest = rest.items[1])
                tasks.push(rest.items[0]);
            const { at, result } = (yield { op: 'wait', tasks }) as Taken;
            return [int(at, exact), result];
        } as (list: RuntimeList<SchedulerTask>) => Run<unknown>;
    const taskWaitAll = (exact: boolean) =>
        function* taskWaitAllImpl(list: RuntimeList<SchedulerTask>): Run<unknown> {
            const tasks: SchedulerTask[] = [];
            for (let rest = list; rest.tag === 'cons'; rest = rest.items[1])
                tasks.push(rest.items[0]);
            return int((yield { op: 'waitAll', tasks }) as number, exact);
        } as (list: RuntimeList<SchedulerTask>) => Run<unknown>;
    const taskEnd = function* taskEndImpl(task: SchedulerTask): Run<null> {
        const left = yield { op: 'end', task };
        if (left !== undefined) dispose(left);
        return null;
    } as (task: SchedulerTask) => Run<null>;
    const taskDetach = (task: SchedulerTask): null => {
        task.detached = true;
        return null;
    };
    /** Enter a cleanup that may wait, or leave one: nothing in it is told of a cancel. */
    const mask = function* maskImpl(by: 1 | -1): Run<void> {
        yield { op: 'mask', by };
    } as (by: 1 | -1) => Run<void>;
    /**
     * An operation of the host that is declared `!Async`. It is given a signal after its arguments, and
     * may give a promise. A cancelled task does not get to perform it, unless it `keeps` what it
     * is given, which would then be lost.
     */
    const waits = (operation: (...args: any[]) => unknown, keeps = false) =>
        function* (...args: any[]): Run<any> {
            if (!keeps) yield { op: 'interruption' };
            const controller = new AbortController();
            const outcome = operation(...args, controller.signal);
            if (isRun(outcome)) return yield* outcome;
            if (!isPromise(outcome)) return outcome;
            return yield { op: 'host', pending: outcome, controller, keeps };
        };
    /** What `call` gives, now or later, made the program's by `result`, or by `failure` if it throws. */
    const settled = (
        call: () => unknown,
        result: (value: any) => unknown,
        failure: (error: unknown) => unknown = (error) => error,
    ): unknown => {
        let outcome: unknown;
        const failed = (error: unknown): never => {
            throw failure(error);
        };
        try {
            outcome = call();
        } catch (error) {
            return failed(error);
        }
        return isPromise(outcome) ? outcome.then(result, failed) : result(outcome);
    };
    const hostFailure = (error: unknown): HostReply => ({
        kind: 'host-error',
        message: error instanceof Error ? error.message : String(error),
    });
    const driveHost = (request: HostRequest): HostReply => {
        if (request.op === 'platform')
            return trap('missing-host', 'Missing host for ' + request.kind);
        if (request.op === 'input') {
            const stdin = service('stdin');
            try {
                return stdin();
            } catch (error) {
                if (error instanceof LaminarUncaught) throw error;
                return hostFailure(error);
            }
        }
        const key = service('key');
        try {
            return key(request.milliseconds);
        } catch (error) {
            if (error instanceof LaminarUncaught) throw error;
            return hostFailure(error);
        }
    };
    /**
     * Cooperative scheduling, in the order that `src/eval-tasks.ts` states. Being cancelled is
     * thrown into the task where it waits, so that it unwinds as it does for any other error.
     *
     * In `real` time the program can be idle, and is then to be resumed once it is woken. Otherwise
     * time is simulated: it moves on when nothing is ready, and there is no waiting for the host.
     *
     * A task that is in an operation of the host when it is cancelled stays there until the
     * operation is over. If the host gives up, that is where the task unwinds. If it gives a result or
     * an error after all, the task goes on with that and is told at its next wait.
     */
    const schedule = function* scheduleImpl(
        main: Run<unknown>,
        real: boolean,
    ): Generator<HostRequest | Idle, unknown, unknown> {
        const outer = needs;
        const first = new SchedulerTask(main, new Map(needs));
        /** What a task goes on with: a value, or an error where it waits. */
        type Resumption = { task: SchedulerTask; received?: unknown; thrown?: { error: unknown } };
        const ready: Resumption[] = [];
        let sleeping: { task: SchedulerTask; until: number }[] = [];
        /** The operations of the host that are under way. */
        const promised = new Set<AbortController>();
        /** Ends the idling, if the program is idle. */
        let rouse: (() => void) | undefined;
        let now = 0;
        /** How many tasks have. */
        let finished = 0;
        /** When the host last had a turn. */
        let rested = real ? performance.now() : 0;
        const wake = (
            task: SchedulerTask,
            received?: unknown,
            thrown?: { error: unknown },
        ): void => {
            task.leave = undefined;
            task.abort = undefined;
            ready.push({ task, received, thrown });
        };
        const cancel = (task: SchedulerTask): void => {
            task.cancelled = true;
            if (task.masks) return;
            task.abort?.();
            if (!task.leave) return;
            task.leave();
            wake(task, undefined, { error: interruption() });
        };
        /** Wakes those whose sleep is over, and gives how long the next one still sleeps. */
        const wakeSleepers = (): number => {
            const over = sleeping.filter((s) => s.until <= now);
            if (over.length) {
                sleeping = sleeping.filter((s) => s.until > now);
                // Those that are due at the same time wake in the order they went to sleep.
                for (const { task } of over.sort((a, b) => a.until - b.until)) wake(task);
            }
            return sleeping.reduce((soonest, s) => Math.min(soonest, s.until), Infinity) - now;
        };
        /** Lets the host have its turn for at most `milliseconds`, or until something is done. */
        const idle = function* (milliseconds: number): Generator<Idle, void, unknown> {
            let timer: ReturnType<typeof setTimeout> | undefined;
            // Something else may use this runtime meanwhile.
            needs = outer;
            yield {
                op: 'idle',
                woken: new Promise((resolve) => {
                    rouse = resolve;
                    // A longer delay would be taken for none.
                    if (milliseconds < Infinity)
                        timer = setTimeout(resolve, Math.min(milliseconds, 0x7fffffff));
                }),
            };
            rouse = undefined;
            clearTimeout(timer);
            rested = performance.now();
        };
        /** Take what `task` gave, which is then no one else's. */
        const take = (task: SchedulerTask): unknown => {
            const { result } = task;
            task.result = undefined;
            return result;
        };
        /** Whether a task has finished by throwing, and nothing has taken what it threw. */
        const threw = ({ result }: SchedulerTask): boolean =>
            (result as { tag?: string } | undefined)?.tag === 'Err';
        /** Stands for a task that `firstFinished` is to pass over. */
        const unfinished = { finished: undefined } as SchedulerTask;
        /** The position of the task that finished first, or -1 if none has. */
        const firstFinished = (tasks: readonly SchedulerTask[]): number =>
            tasks.reduce(
                (first, { finished }, at) =>
                    finished !== undefined && (first < 0 || finished < tasks[first]!.finished!)
                        ? at
                        : first,
                -1,
            );
        /** One step of `task`, which finishes, cancelled and with nothing to give, if it unwinds. */
        const step = (
            task: SchedulerTask,
            received: unknown,
            thrown: { error: unknown } | undefined,
        ): IteratorResult<Request, unknown> => {
            try {
                return thrown ? task.run.throw(thrown.error) : task.run.next(received);
            } catch (error) {
                const unwound =
                    task !== first &&
                    error instanceof LaminarThrow &&
                    (error.value as Tagged | null)?.tag === CANCELLED;
                if (!unwound) throw error;
                return { done: true, value: undefined };
            } finally {
                // A step can enter or leave an injected context before it yields.
                task.context = needs;
            }
        };
        wake(first);
        try {
            for (;;) {
                if (real && (sleeping.length || promised.size)) {
                    now = performance.now();
                    wakeSleepers();
                    // Tasks that keep each other busy must not keep the host from its work.
                    if (ready.length && now - rested > 10) yield* idle(0);
                }
                const next = ready.shift();
                if (!next) {
                    if (!sleeping.length && !promised.size)
                        return trap('deadlock', 'Every task is blocked, so none can ever continue');
                    if (real) yield* idle(wakeSleepers());
                    else {
                        // One that sleeps for no time is due already, and time stands still for it.
                        const milliseconds = wakeSleepers();
                        if (ready.length) continue;
                        now += milliseconds;
                        wakeSleepers();
                    }
                    continue;
                }
                const { task } = next;
                let { received, thrown } = next;
                needs = task.context;
                // Keep running this task until it has to wait or finishes.
                running: for (;;) {
                    const { done, value } = step(task, received, thrown);
                    received = undefined;
                    thrown = undefined;
                    if (done) {
                        // Go-style lifecycle: the program ends with its main task. Other tasks,
                        // including sleeping or channel-blocked ones, are intentionally dropped.
                        if (task === first) return value;
                        task.finished = ++finished;
                        task.result = value;
                        task.tell?.();
                        break;
                    }
                    const request = value;
                    const told =
                        task.cancelled && !task.masks ? { error: interruption() } : undefined;
                    switch (request.op) {
                        case 'start': {
                            const started = new SchedulerTask(request.run, request.context);
                            wake(started);
                            received = started;
                            break;
                        }
                        case 'mask':
                            task.masks += request.by;
                            break;
                        case 'interruption':
                            thrown = told;
                            break;
                        case 'host': {
                            const { controller, keeps, pending } = request;
                            if (!real) {
                                controller.abort();
                                pending.then(undefined, () => {});
                                return trap(
                                    'host-promise',
                                    'A hosted operation gave a promise, and nothing here can wait for it',
                                );
                            }
                            promised.add(controller);
                            const over = (value: unknown, failure?: { error: unknown }) => {
                                // The program may have ended without it.
                                if (!promised.delete(controller)) return;
                                wake(task, value, failure);
                                rouse?.();
                            };
                            pending.then(
                                (value) => over(value),
                                (error) =>
                                    over(undefined, {
                                        error: isAbort(error, controller.signal)
                                            ? interruption()
                                            : error,
                                    }),
                            );
                            if (!keeps) task.abort = () => controller.abort();
                            break running;
                        }
                        case 'wait': {
                            const { tasks } = request;
                            if (told) {
                                thrown = told;
                                break;
                            }
                            const at = firstFinished(tasks);
                            if (at >= 0) {
                                received = { at, result: take(tasks[at]!) } satisfies Taken;
                                break;
                            }
                            const leave = () => tasks.forEach((t) => (t.tell = undefined));
                            tasks.forEach((awaited, at) => {
                                awaited.tell = () => {
                                    leave();
                                    wake(task, { at, result: take(awaited) } satisfies Taken);
                                };
                            });
                            task.leave = leave;
                            break running;
                        }
                        case 'waitAll': {
                            const { tasks } = request;
                            if (told) {
                                thrown = told;
                                break;
                            }
                            const failed = firstFinished(
                                tasks.map((t) => (threw(t) ? t : unfinished)),
                            );
                            let remaining = tasks.filter((t) => t.finished === undefined).length;
                            if (failed >= 0 || !remaining) {
                                received = failed;
                                break;
                            }
                            const leave = () => tasks.forEach((t) => (t.tell = undefined));
                            tasks.forEach((awaited, at) => {
                                if (awaited.finished !== undefined) return;
                                awaited.tell = () => {
                                    const failed = threw(awaited);
                                    if (!failed && --remaining > 0) return;
                                    leave();
                                    wake(task, failed ? at : -1);
                                };
                            });
                            task.leave = leave;
                            break running;
                        }
                        case 'end': {
                            const ended = request.task;
                            if (ended.detached) break;
                            if (ended.finished) {
                                received = take(ended);
                                break;
                            }
                            ended.tell = () => wake(task, take(ended));
                            cancel(ended);
                            break running;
                        }
                        case 'send': {
                            const { senders, receivers } = request.channel;
                            if (told && !request.keeps) {
                                thrown = told;
                                break;
                            }
                            const receiver = receivers.shift();
                            if (receiver) {
                                wake(receiver, request.value);
                                break;
                            }
                            const sender = { task, value: request.value };
                            senders.push(sender);
                            if (!request.keeps)
                                task.leave = () => senders.splice(senders.indexOf(sender), 1);
                            break running;
                        }
                        case 'receive': {
                            const { senders, receivers } = request.channel;
                            if (told) {
                                thrown = told;
                                break;
                            }
                            const sender = senders.shift();
                            if (sender) {
                                wake(sender.task);
                                received = sender.value;
                                break;
                            }
                            receivers.push(task);
                            task.leave = () => receivers.splice(receivers.indexOf(task), 1);
                            break running;
                        }
                        case 'sleep':
                            if (told) {
                                thrown = told;
                                break;
                            }
                            if (real) now = performance.now();
                            sleeping.push({
                                task,
                                until: now + Math.max(0, request.milliseconds || 0),
                            });
                            task.leave = () => (sleeping = sleeping.filter((s) => s.task !== task));
                            break running;
                        case 'input':
                        case 'key':
                        case 'platform':
                            received = yield request;
                            // Another program may have used this runtime meanwhile.
                            needs = task.context;
                            break;
                    }
                }
            }
        } finally {
            needs = outer;
            // What the host still does is for tasks that ended with the program.
            const left = [...promised];
            promised.clear();
            for (const controller of left) controller.abort();
        }
    } as (main: Run<unknown>, real: boolean) => Generator<HostRequest | Idle, unknown, unknown>;
    /** The program, to be given the answers to what it asks of the host. Its time is simulated. */
    const scheduleProgram = (main: Run<unknown>) =>
        schedule(main, false) as Generator<HostRequest, unknown, unknown>;
    /** Runs the program to its end before anything else runs. Its time is simulated. */
    const runProgram = (main: Run<unknown>): unknown => {
        const program = scheduleProgram(main);
        let reply: HostReply = '';
        for (;;) {
            const step = program.next(reply);
            if (step.done) return step.value;
            reply = driveHost(step.value);
        }
    };
    /** Runs the program in real time, beside whatever else the host does. */
    const runAsync = async (main: Run<unknown>): Promise<unknown> => {
        const program = schedule(main, true);
        let reply: HostReply = '';
        for (;;) {
            const step = program.next(reply);
            if (step.done) return step.value;
            if (step.value.op === 'idle') await step.value.woken;
            else reply = driveHost(step.value);
        }
    };

    const table = <K, V>(evidence: HashKey, equal: (a: K, b: K) => boolean): OpenTable<K, V> =>
        new OpenTable((key) => hashStructural(hashValue(evidence, 0, key)), equal);
    const readTable = <K, V, W>(receiver: Lens<{ table: OpenTable<K, V> }, W>): OpenTable<K, V> =>
        checkFull(receiver.peek()).table;
    const clearTable = <K, V>(table: OpenTable<K, V>): null => {
        if (debug)
            for (const { key, value } of table) {
                dispose(key);
                dispose(value);
            }
        table.clear();
        return null;
    };
    let rng = 0;
    return {
        getPath,
        slot,
        tableSlot,
        part,
        lent,
        need: <T>(name: string, shared = false): T => {
            if (!needs.has(name)) return trap('missing-dependency', name);
            const value = needs.get(name);
            return (shared ? value : copy(value)) as T;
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
        inject: (suspending ? injectGen : injectSync) as unknown as <R>(
            name: string,
            value: unknown,
            body: () => R,
        ) => R,
        call,
        endLens,
        endOwned,
        exchange,
        swapAsync,
        chanNew,
        chanSend,
        chanSendLinear,
        chanRecv,
        sleep: sleepTask,
        taskStart,
        taskWait,
        taskWaitAll,
        taskEnd,
        taskDetach,
        mask,
        waits,
        settled,
        runProgram,
        runAsync,
        scheduleProgram,
        element,
        slice,
        mapNew: <K, V>(evidence: HashKey, equal: (a: K, b: K) => boolean): HashMap<K, V> =>
            new HashMap(table(evidence, equal)),
        setNew: <K>(evidence: HashKey, equal: (a: K, b: K) => boolean): HashSet<K> =>
            new HashSet(table(evidence, equal)),
        mapGet: <K, V, W>(
            receiver: Lens<HashMap<K, V>, W>,
            key: K,
            copier: (value: V) => V = copy,
        ): RuntimeOption<V> => {
            const found = readTable(receiver).get(key);
            return found ? some(copier(found.value)) : none;
        },
        mapInsert: <K, V, W>(
            receiver: Lens<HashMap<K, V>, W>,
            key: K,
            value: V,
        ): RuntimeOption<V> => {
            const old = readTable(receiver).insert(key, value);
            if (old) dispose(key);
            return old ? some(old.value) : none;
        },
        setInsert: <K, W>(receiver: Lens<HashSet<K>, W>, key: K): boolean => {
            const old = readTable(receiver).insert(key, null);
            if (old) dispose(key);
            return old === undefined;
        },
        mapRemove: <K, V, W>(receiver: Lens<HashMap<K, V>, W>, key: K): RuntimeOption<V> => {
            const old = readTable(receiver).remove(key);
            if (old) dispose(old.key);
            return old ? some(old.value) : none;
        },
        setRemove: <K, W>(receiver: Lens<HashSet<K>, W>, key: K): boolean => {
            const old = readTable(receiver).remove(key);
            if (old) dispose(old.key);
            return old !== undefined;
        },
        mapClear: <K, V, W>(receiver: Lens<HashMap<K, V>, W>): null =>
            clearTable(readTable(receiver)),
        setClear: <K, W>(receiver: Lens<HashSet<K>, W>): null => clearTable(readTable(receiver)),
        mapKeys: <K, V, W>(receiver: Lens<HashMap<K, V>, W>): RuntimeList<K> =>
            listOf(Array.from(readTable(receiver), ({ key }) => copy(key))),
        setToList: <K, W>(receiver: Lens<HashSet<K>, W>): RuntimeList<K> =>
            listOf(Array.from(readTable(receiver), ({ key }) => copy(key))),
        mapValues: <K, V, W>(receiver: Lens<HashMap<K, V>, W>): RuntimeList<V> =>
            listOf(Array.from(readTable(receiver), ({ value }) => copy(value))),
        mapEntries: <K, V, W>(receiver: Lens<HashMap<K, V>, W>): RuntimeList<readonly [K, V]> =>
            listOf(Array.from(readTable(receiver), ({ key, value }) => [copy(key), copy(value)])),
        array: <T>(
            length: number | bigint,
            value: T,
            copier: ((value: T) => T) | null = copy,
        ): Vector<T> => {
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
            const result = new Vector(
                copier === null
                    ? Array<T>(Math.max(0, Math.floor(Number(length)) || 0)).fill(value)
                    : Array.from({ length: Number(length) }, () => copier(value)),
            );
            dispose(value);
            return result;
        },
        swapElements: <T>(
            parent: Lens<Vector<T>>,
            i: number | bigint,
            j: number | bigint,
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
            v.push(value);
            return v;
        },
        /** Turns round a vector that nothing else holds. */
        reverse: <T>(v: Vector<T>): Vector<T> => {
            v.items.reverse();
            return v;
        },
        /** Takes the last element of the vector, which has one. */
        pop: <T>(parent: Lens<Vector<T>>): T => {
            const v = parentVector(parent);
            if (!v.items.length) return trap('empty-vector');
            return checkFull(v.take());
        },
        /** Appends through a writable, replaceable lens. */
        vectorPush: <T>(parent: Lens<Vector<T>>, value: T): null => {
            const v = parentVector(parent);
            v.push(value);
            return null;
        },
        /** Takes the last element through a writable, replaceable lens. */
        vectorTakeLast: <T>(parent: Lens<Vector<T>>): T => {
            const v = parentVector(parent);
            if (!v.items.length) return trap('empty-vector');
            return checkFull(v.take());
        },
        /** Moves one element to another in-bounds index through a writable, replaceable lens. */
        vectorMove: <T>(
            parent: Lens<Vector<T>>,
            from: number | bigint,
            to: number | bigint,
        ): null => {
            const v = parentVector(parent);
            const a = Number(from),
                b = Number(to);
            if (
                !Number.isInteger(a) ||
                !Number.isInteger(b) ||
                a < 0 ||
                b < 0 ||
                a >= v.items.length ||
                b >= v.items.length
            )
                return trap('vector-move-bounds');
            v.move(a, b);
            return null;
        },
        write,
        getInput: (suspending ? getInputTask : getInputSync) as unknown as (
            prompt: string,
        ) => string,
        waitKey: (suspending ? waitKeyTask : waitKeySync) as unknown as (
            milliseconds: number | bigint,
        ) => string,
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
        toUtf8: (text: string): Vector<number> => new Vector(encodeUtf8(text)),
        /** `Ok` of the text, or `Err` of `{offset}`; the vector holds `U8`, which are numbers. */
        fromUtf8: <Offset>(
            v: Vector<number>,
            exact: boolean,
        ): Tagged<'Ok', readonly [string]> | Tagged<'Err', readonly [{ offset: Offset }]> => {
            const decoded = decodeUtf8(v.items as number[]);
            return 'text' in decoded
                ? { tag: 'Ok', items: [decoded.text] }
                : { tag: 'Err', items: [{ offset: int(decoded.offset, exact) as Offset }] };
        },
        appendText: <W>(receiver: Lens<StringBuilder, W>, text: string): null => {
            checkFull(receiver.peek()).append(text);
            return null;
        },
        takeText: <W>(receiver: Lens<StringBuilder, W>): string =>
            checkFull(receiver.peek()).take(),
        copy,
        dispose,
        closure,
        direct,
        setHost: (next: TsHost) => {
            host = next;
            rng = 0;
        },
        disposalCount: () => disposed,
        print: (text: string) => write(text + '\n', 'print'),
        ref,
        cell,
        scoped,
        tupleLens,
        constructorLens,
        move,
        swap,
        finishBorrowed,
        scalarRead: <T>(value: unknown, path: Path = []): T =>
            checkFull(getPath(value, path) as T | Empty),
        read: <R, W>(lens: Lens<R, W>): R => checkFull(lens.peek()),
        /** What a lens is of, for a match to point into. */
        target: <R, W>(lens: Lens<R, W>): R => checkFull(targetOf(lens)) as R,
        restored: (value: unknown): void => {
            checkFull(value, 'restored-empty');
        },
        affine,
        ownedLenses,
    };
}

/** A cons cell that is not a reported marker: its tail is walked in a loop by `resultProtocol`. */
export const isListCell = (value: unknown): value is { items: [unknown, unknown] } =>
    value !== null &&
    typeof value === 'object' &&
    'tag' in value &&
    value.tag === 'cons' &&
    'items' in value &&
    Array.isArray(value.items) &&
    value.items.length === 2 &&
    !reportedMarker(value);

/** Test interface, not the public ABI. Records report fields in name order. */
export function resultProtocol(value: unknown): unknown {
    // A list is walked along its tail, so a long list does not recurse once per cell.
    const cells: { items: [unknown, unknown] }[] = [];
    let rest = value;
    while (isListCell(rest)) {
        cells.push(rest);
        rest = rest.items[1];
    }
    const base = resultOf(rest);
    if (Array.isArray(base)) {
        // Each cell with a list tail is [head, ...tail].
        const out: unknown[] = cells.map((cell) => resultProtocol(cell.items[0]));
        for (const item of base) out.push(item);
        return out;
    }
    // A tail that is not a list keeps each cell in its tagged form.
    let result = base;
    for (let k = cells.length - 1; k >= 0; k--)
        result = {
            tag: reportingName('cons'),
            items: [resultProtocol(cells[k]!.items[0]), result],
        };
    return result;
}

/** `resultProtocol` for a value that is not a list cell. */
function resultOf(value: unknown): unknown {
    const marker = reportedMarker(value);
    if (marker) return marker;
    if (value instanceof Vector) return value.items.map(resultProtocol);
    if (value instanceof HashMap)
        return Array.from(value.table, ({ key, value }) => [
            resultProtocol(key),
            resultProtocol(value),
        ]);
    if (value instanceof HashSet) return Array.from(value.table, ({ key }) => resultProtocol(key));
    if (value instanceof StringBuilder) return value.text;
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
type RuntimeOption<T> = Tagged<'None', readonly []> | Tagged<'Some', readonly [T]>;
const none: Tagged<'None', readonly []> = { tag: 'None', items: [] };
const some = <T>(value: T): RuntimeOption<T> => ({ tag: 'Some', items: [value] });
const listOf = <T>(items: readonly T[]): RuntimeList<T> => {
    let list: RuntimeList<T> = { tag: 'nil', items: [] };
    for (let k = items.length - 1; k >= 0; k--) list = { tag: 'cons', items: [items[k]!, list] };
    return list;
};
export function stringChars(text: string): RuntimeList<Char> {
    const points = Array.from(text);
    let value: RuntimeList<Char> = { tag: 'nil', items: [] };
    for (let k = points.length - 1; k >= 0; k--)
        value = { tag: 'cons', items: [new Char(points[k]!.codePointAt(0)!), value] };
    return value;
}
/** The number of Unicode scalar values in a string. */
export function stringCharCount(text: string): number {
    let count = 0;
    for (const _ of text) count++;
    return count;
}
/** The number of UTF-8 bytes in a string. */
export function stringByteCount(text: string): number {
    let count = 0;
    for (const character of text) {
        const code = character.codePointAt(0)!;
        count += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
    return count;
}
/** Split on literal non-overlapping separator matches; an empty separator gives scalars. */
export function stringSplit(text: string, separator: string): RuntimeList<string> {
    const parts = separator === '' ? Array.from(text) : text.split(separator);
    let value: RuntimeList<string> = { tag: 'nil', items: [] };
    for (let k = parts.length - 1; k >= 0; k--) value = { tag: 'cons', items: [parts[k]!, value] };
    return value;
}
/** Join strings with a separator between neighbours. */
export function stringJoin(parts: RuntimeList<string>, separator: string): string {
    const out: string[] = [];
    while (parts.tag === 'cons') {
        out.push(parts.items[0]);
        parts = parts.items[1];
    }
    return out.join(separator);
}
/** The rest after a prefix, or None when the text does not start with it. */
export function stringStripPrefix(
    text: string,
    prefix: string,
): Tagged<'Some', readonly [string]> | Tagged<'None', readonly []> {
    return text.startsWith(prefix)
        ? { tag: 'Some', items: [text.slice(prefix.length)] }
        : { tag: 'None', items: [] };
}

/** Code point order, which is not `<` on JavaScript strings: that compares UTF-16 units. */
export function stringCompare(left: string, right: string): number {
    let i = 0,
        j = 0;
    while (i < left.length && j < right.length) {
        const a = left.codePointAt(i)!,
            b = right.codePointAt(j)!;
        if (a !== b) return a < b ? -1 : 1;
        i += a > 0xffff ? 2 : 1;
        j += b > 0xffff ? 2 : 1;
    }
    return i < left.length ? 1 : j < right.length ? -1 : 0;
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
