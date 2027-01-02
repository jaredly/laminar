// Serialization of checked items (docs/done/aggressive-caching.md, Phase 2).
//
// A checked item is what a cache needs to stand in for checking it: its elaborated definitions
// and what publishing it changed in the checker. All of it is plain data except `Map` and `Set`
// and explicitly-`undefined` properties, so the codec is a structural one: it knows these value
// kinds and nothing else, and refuses anything it cannot reproduce exactly (functions, class
// instances, cycles).
//
// The text is JSON, so the host's native `JSON.parse` does the scanning and the result gzips
// well. Objects are written by shape: one table lists each distinct key sequence once, and an
// object is `[1, shape, ...values]`. A shape marks a key whose value is `undefined` by wrapping
// it (`["end"]`), so such a property costs nothing and survives the round trip (a strict
// `Bun.deepEquals` tells `{end: undefined}` from `{}`).
//
// What repeats is written once, in a second table, and a node names it by index: `REF` followed by
// the index. Two things go there. A long string (a definition names its source file, URL-encoded,
// at every reference); a short one is written where it is, unless it starts with `REF` itself,
// which would read as a reference. And an object or array that is met more than once by identity,
// as the types of a definition are (`src/core/type-table.ts`): it reads back as one object, so what
// was shared stays shared. An entry comes after those it refers to.
import type { AnalysisDefinition } from '../frontend/elaborated.ts';
import { freezeChecked } from '../frontend/elaborated.ts';
import type { GroupDelta } from '../frontend/check.ts';

/**
 * The version of the encoding and of what an item holds. It is mixed into every item key
 * (`itemKey`), so entries written by another version are never found, and it is also written
 * into each entry, so one that is found by other means reads as a miss. Change it whenever the
 * encoding, `CheckedItem` or the shape of any checked definition changes.
 */
export const ITEM_CODEC_VERSION = 10;

/** A value the codec cannot reproduce, or text that is not an entry this codec wrote. */
export class ItemCodecError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ItemCodecError';
    }
}

type Node = null | boolean | number | string | Node[];

// Tags of the composite nodes, the first element of their array.
const ARRAY = 0;
const OBJECT = 1;
const MAP = 2;
const SET = 3;
const UNDEFINED = 4;
const NUMBER = 5;
const BIGINT = 6;

/** What a node that is a reference into the table of what repeats starts with. */
const REF = '\u007f';
/** Strings at least this long go in the table; a reference to a shorter one saves little. */
const TABLED_LENGTH = 8;

type ShapeKey = string | [string];

/** Where a walk of a value is, to say so in an error. */
type Step = string | number;

/**
 * The objects that are met more than once in `value`, by identity. This is also where a value
 * the codec cannot reproduce is refused, so what it accepts can be written without a check.
 */
function sharedObjects(value: unknown): ReadonlySet<object> {
    const shared = new Set<object>();
    /** The objects met so far, and whether each is still being walked. */
    const met = new Map<object, boolean>();
    const trail: Step[] = [];
    const refuse = (what: string): never => {
        const path = trail.map((step) => (typeof step === 'number' ? `[${step}]` : `.${step}`));
        throw new ItemCodecError(`Cannot encode ${what} at $${path.join('')}`);
    };
    const visit = (child: unknown, step: Step): void => {
        if (typeof child === 'object' ? child === null : !unwritable(child)) return;
        trail.push(step);
        walk(child);
        trail.pop();
    };
    const walk = (node: unknown): void => {
        if (typeof node !== 'object' || node === null) {
            if (unwritable(node)) refuse(`a ${typeof node}`);
            return;
        }
        const open = met.get(node);
        if (open) refuse('a cycle');
        if (open === false) {
            shared.add(node);
            return;
        }
        met.set(node, true);
        if (Array.isArray(node)) {
            for (let i = 0; i < node.length; i++) visit(node[i], i);
        } else if (node instanceof Map) {
            for (const [key, entry] of node) {
                visit(key, 'key');
                visit(entry, typeof key === 'string' ? `get(${key})` : 'get');
            }
        } else if (node instanceof Set) {
            for (const item of node) visit(item, 'item');
        } else {
            const prototype = Object.getPrototypeOf(node);
            if (prototype !== Object.prototype && prototype !== null)
                refuse(prototype?.constructor?.name ?? 'an object');
            for (const key of Object.keys(node)) visit((node as Record<string, unknown>)[key], key);
        }
        met.set(node, false);
    };
    walk(value);
    return shared;
}

const unwritable = (value: unknown): boolean =>
    typeof value === 'function' || typeof value === 'symbol';

class Encoder {
    private shapes = new Map<string, number>();
    readonly shapeKeys: ShapeKey[][] = [];
    /** The node that stands for each string and object in the table. */
    private references = new Map<string | object, string>();
    readonly table: Node[] = [];

    /** `shared` are the objects to write in the table. */
    constructor(private readonly shared: ReadonlySet<object>) {}

    node(value: unknown): Node {
        switch (typeof value) {
            case 'string':
                return value.length < TABLED_LENGTH && value[0] !== REF
                    ? value
                    : (this.references.get(value) ?? this.refer(value, value));
            case 'boolean':
                return value;
            case 'number':
                return Number.isFinite(value) && !Object.is(value, -0)
                    ? value
                    : [NUMBER, Object.is(value, -0) ? '-0' : String(value)];
            case 'bigint':
                return [BIGINT, value.toString()];
            case 'undefined':
                return [UNDEFINED];
            case 'object':
                if (value === null) return null;
                return this.shared.has(value)
                    ? (this.references.get(value) ?? this.refer(value, this.composite(value)))
                    : this.composite(value);
            default:
                // `sharedObjects` has refused it.
                throw new ItemCodecError(`Cannot encode a ${typeof value}`);
        }
    }

    /** Write `entry` in the table, and give the node that stands for it and so for `value`. */
    private refer(value: string | object, entry: Node): string {
        const node = REF + this.table.length;
        this.references.set(value, node);
        this.table.push(entry);
        return node;
    }

    private composite(value: object): Node {
        if (Array.isArray(value)) {
            const out: Node[] = [ARRAY];
            for (let i = 0; i < value.length; i++) out.push(this.node(value[i]));
            return out;
        }
        if (value instanceof Map) {
            const out: Node[] = [MAP];
            for (const [key, entry] of value) out.push(this.node(key), this.node(entry));
            return out;
        }
        if (value instanceof Set) {
            const out: Node[] = [SET];
            for (const item of value) out.push(this.node(item));
            return out;
        }
        const keys: ShapeKey[] = [];
        const values: Node[] = [];
        for (const key of Object.keys(value)) {
            const entry = (value as Record<string, unknown>)[key];
            if (entry === undefined) keys.push([key]);
            else {
                keys.push(key);
                values.push(this.node(entry));
            }
        }
        return [OBJECT, this.shape(keys), ...values];
    }

    private shape(keys: ShapeKey[]): number {
        const id = JSON.stringify(keys);
        let index = this.shapes.get(id);
        if (index === undefined) {
            index = this.shapeKeys.length;
            this.shapes.set(id, index);
            this.shapeKeys.push(keys);
        }
        return index;
    }
}

/** What a payload is wrapped in, so a reader can tell its version before it trusts the rest. */
type Envelope = [
    version: number,
    kind: string,
    shapes: ShapeKey[][],
    /** What repeats: a string stands for itself, anything else is the node of an object. */
    table: Node[],
    root: Node,
];

const write = (value: unknown, kind: string, shared: ReadonlySet<object>): string => {
    const encoder = new Encoder(shared);
    const root = encoder.node(value);
    const envelope: Envelope = [ITEM_CODEC_VERSION, kind, encoder.shapeKeys, encoder.table, root];
    return JSON.stringify(envelope);
};

/** Encode any value built from plain objects, arrays, Maps, Sets and primitives. */
export function encodeValue(value: unknown, kind = 'value'): string {
    return write(value, kind, sharedObjects(value));
}

/**
 * A text to hash `value` by. Unlike what `encodeValue` gives, it does not tell which parts of the
 * value are one object: two equal values have the same text.
 */
export function textOfValue(value: unknown): string {
    sharedObjects(value);
    return write(value, 'value', new Set());
}

class Decoder {
    /** What each entry of the table stands for. */
    private readonly known: unknown[] = [];

    constructor(
        private readonly shapes: ShapeKey[][],
        table: Node[],
    ) {
        // In order, since an entry refers only to those before it.
        for (const entry of table)
            this.known.push(typeof entry === 'string' ? entry : this.node(entry));
    }

    private reference(node: string): unknown {
        const found = this.known[Number(node.slice(1))];
        if (found === undefined) throw new ItemCodecError('Unknown reference');
        return found;
    }

    node(node: Node): unknown {
        if (typeof node === 'string') return node[0] === REF ? this.reference(node) : node;
        if (typeof node !== 'object' || node === null) return node;
        switch (node[0]) {
            case ARRAY: {
                const out = new Array<unknown>(node.length - 1);
                for (let i = 1; i < node.length; i++) out[i - 1] = this.node(node[i]!);
                return out;
            }
            case OBJECT: {
                const keys = this.shapes[node[1] as number];
                if (!keys) throw new ItemCodecError('Unknown object shape');
                const out: Record<string, unknown> = {};
                let at = 2;
                for (const key of keys) {
                    const name = typeof key === 'string' ? key : key[0];
                    const entry = typeof key === 'string' ? this.node(node[at++]!) : undefined;
                    if (name === '__proto__')
                        Object.defineProperty(out, name, {
                            value: entry,
                            enumerable: true,
                            writable: true,
                            configurable: true,
                        });
                    else out[name] = entry;
                }
                return out;
            }
            case MAP: {
                const out = new Map<unknown, unknown>();
                for (let i = 1; i < node.length; i += 2)
                    out.set(this.node(node[i]!), this.node(node[i + 1]!));
                return out;
            }
            case SET: {
                const out = new Set<unknown>();
                for (let i = 1; i < node.length; i++) out.add(this.node(node[i]!));
                return out;
            }
            case UNDEFINED:
                return undefined;
            case NUMBER:
                return node[1] === '-0' ? -0 : Number(node[1]);
            case BIGINT:
                return BigInt(node[1] as string);
            default:
                throw new ItemCodecError(`Unknown node tag ${String(node[0])}`);
        }
    }
}

/**
 * Decode what `encodeValue` wrote. Text from another codec version or of another `kind` is not
 * an error to a cache but a miss, so it gives `undefined`; text that is not an entry at all
 * throws `ItemCodecError`.
 */
export function decodeValue(text: string, kind = 'value'): { value: unknown } | undefined {
    let envelope: Envelope;
    try {
        envelope = JSON.parse(text) as Envelope;
    } catch {
        throw new ItemCodecError('Not an encoded value');
    }
    if (!Array.isArray(envelope) || typeof envelope[1] !== 'string')
        throw new ItemCodecError('Not an encoded value');
    // Before the length: another version's envelope may have another.
    if (envelope[0] !== ITEM_CODEC_VERSION || envelope[1] !== kind) return undefined;
    if (envelope.length !== 5) throw new ItemCodecError('Not an encoded value');
    try {
        return { value: new Decoder(envelope[2], envelope[3]).node(envelope[4]) };
    } catch (error) {
        throw error instanceof ItemCodecError
            ? error
            : new ItemCodecError(`Malformed entry: ${(error as Error).message}`);
    }
}

/**
 * One checked definition. Elaborations are frozen under verification when the checker makes
 * them, and decoding treats them the same: a restored definition is like a fresh one.
 */
export function encodeDefinition(definition: AnalysisDefinition): string {
    return encodeValue(definition, 'definition');
}

export function decodeDefinition(text: string): AnalysisDefinition | undefined {
    const decoded = decodeValue(text, 'definition');
    return decoded && freezeChecked(decoded.value as AnalysisDefinition);
}

/**
 * What a checked item (a strongly connected group of top-level definitions) stands for: the
 * definitions it elaborated, in the order of its members, and the `delta` of what publishing
 * it changed in the checker (its types and constructors, or its values with their schemes and
 * sightings), which is everything a later check reads of it. The interface, the imports and
 * the nominal types a unit reports are then what a checker holding these deltas reports.
 *
 * `published` is the interface hash of each definition that has one (by `refId`); one left out
 * publishes the group's own key. `layout` is the offsets the group's items held when it was
 * stored (`collectLayout`), which a restore pairs with the current ones to move every position.
 *
 * The effect sightings in the delta are already worked out: in the checker they are thunks over
 * its unification state, which no codec can reproduce.
 */
export type CheckedItem = {
    definitions: readonly AnalysisDefinition[];
    delta: GroupDelta;
    published: [string, string][];
    layout: number[];
};

/** The definitions are stored apart from the rest so a reader can decode them one at a time. */
export type EncodedItem = {
    /** The item without its definitions. */
    header: string;
    /** One entry per definition, in order. */
    definitions: string[];
};

export function encodeItem(item: CheckedItem): EncodedItem {
    const { definitions, ...rest } = item;
    return {
        header: encodeValue(rest, 'item'),
        definitions: definitions.map(encodeDefinition),
    };
}

/**
 * A restored item whose definitions decode on first use. `laminar:schema` alone is thousands of
 * definitions and a program that names a few of them should not pay for the rest.
 */
export type RestoredItem = Omit<CheckedItem, 'definitions'> & {
    readonly count: number;
    /** The definition at `index`, decoded once and then kept. */
    definition(index: number): AnalysisDefinition;
    /** Every definition, in order. */
    definitions(): AnalysisDefinition[];
};

export function decodeItem(encoded: EncodedItem): RestoredItem | undefined {
    const header = decodeValue(encoded.header, 'item');
    if (!header) return undefined;
    const decoded = new Array<AnalysisDefinition | undefined>(encoded.definitions.length);
    const definition = (index: number): AnalysisDefinition => {
        let one = decoded[index];
        if (one === undefined) {
            const text = encoded.definitions[index];
            if (text === undefined) throw new ItemCodecError(`No definition ${index}`);
            one = decodeDefinition(text);
            if (!one) throw new ItemCodecError('Definition from another codec version');
            decoded[index] = one;
        }
        return one;
    };
    return {
        ...(header.value as Omit<CheckedItem, 'definitions'>),
        count: encoded.definitions.length,
        definition,
        definitions: () => encoded.definitions.map((_, index) => definition(index)),
    };
}
