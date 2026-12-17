// Serialization of checked items (docs/plans/aggressive-caching.md, Phase 2).
//
// A checked item is what a cache needs to stand in for checking it: its elaborated definitions,
// the interface entries it publishes, and the nominal and hosted metadata lowering reads. All of
// it is plain data except `Map` and `Set`, explicitly-`undefined` properties and the thunks in
// `effectSightings`, so the codec is a structural one: it knows these value kinds and nothing
// else, and refuses anything it cannot reproduce exactly (functions, class instances, cycles).
//
// The text is JSON, so the host's native `JSON.parse` does the scanning and the result gzips
// well. Objects are written by shape: one table lists each distinct key sequence once, and an
// object is `[1, shape, ...values]`. A shape marks a key whose value is `undefined` by wrapping
// it (`["end"]`), so such a property costs nothing and survives the round trip (a strict
// `Bun.deepEquals` tells `{end: undefined}` from `{}`).
import type { AnalysisDefinition } from './frontend/elaborated.ts';
import { freezeTree } from './frontend/elaborated.ts';
import type { CheckedInterface } from './frontend/check.ts';
import type { IRNominalType, IRScheme } from './typed-ir/typed-ir.ts';
import type { ThrowSighting } from './throws.ts';

/**
 * The version of the encoding and of what an item holds. It is mixed into every item key
 * (`itemKey`), so entries written by another version are never found, and it is also written
 * into each entry, so one that is found by other means reads as a miss. Change it whenever the
 * encoding, `CheckedItem` or the shape of any checked definition changes.
 */
export const ITEM_CODEC_VERSION = 1;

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

type ShapeKey = string | [string];

class Encoder {
    private shapes = new Map<string, number>();
    readonly shapeKeys: ShapeKey[][] = [];
    private active = new Set<object>();

    node(value: unknown, path: () => string): Node {
        switch (typeof value) {
            case 'string':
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
                return value === null ? null : this.composite(value, path);
            default:
                throw new ItemCodecError(`Cannot encode a ${typeof value} at ${path()}`);
        }
    }

    private composite(value: object, path: () => string): Node {
        if (this.active.has(value)) throw new ItemCodecError(`Cannot encode a cycle at ${path()}`);
        this.active.add(value);
        try {
            if (Array.isArray(value)) {
                const out: Node[] = [ARRAY];
                for (let i = 0; i < value.length; i++)
                    out.push(this.node(value[i], () => `${path()}[${i}]`));
                return out;
            }
            if (value instanceof Map) {
                const out: Node[] = [MAP];
                for (const [key, entry] of value) {
                    out.push(this.node(key, () => `${path()}.key`));
                    out.push(this.node(entry, () => `${path()}.get(${String(key)})`));
                }
                return out;
            }
            if (value instanceof Set) {
                const out: Node[] = [SET];
                for (const item of value) out.push(this.node(item, () => `${path()}.item`));
                return out;
            }
            const prototype = Object.getPrototypeOf(value);
            if (prototype !== Object.prototype && prototype !== null)
                throw new ItemCodecError(
                    `Cannot encode ${prototype?.constructor?.name ?? 'an object'} at ${path()}`,
                );
            const keys: ShapeKey[] = [];
            const values: Node[] = [];
            for (const key of Object.keys(value)) {
                const entry = (value as Record<string, unknown>)[key];
                if (entry === undefined) keys.push([key]);
                else {
                    keys.push(key);
                    values.push(this.node(entry, () => `${path()}.${key}`));
                }
            }
            return [OBJECT, this.shape(keys), ...values];
        } finally {
            this.active.delete(value);
        }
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
type Envelope = [version: number, kind: string, shapes: ShapeKey[][], root: Node];

/** Encode any value built from plain objects, arrays, Maps, Sets and primitives. */
export function encodeValue(value: unknown, kind = 'value'): string {
    const encoder = new Encoder();
    const root = encoder.node(value, () => '$');
    const envelope: Envelope = [ITEM_CODEC_VERSION, kind, encoder.shapeKeys, root];
    return JSON.stringify(envelope);
}

class Decoder {
    constructor(private readonly shapes: ShapeKey[][]) {}

    node(node: Node): unknown {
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
    if (!Array.isArray(envelope) || envelope.length !== 4)
        throw new ItemCodecError('Not an encoded value');
    if (envelope[0] !== ITEM_CODEC_VERSION || envelope[1] !== kind) return undefined;
    try {
        return { value: new Decoder(envelope[2]).node(envelope[3]) };
    } catch (error) {
        throw error instanceof ItemCodecError
            ? error
            : new ItemCodecError(`Malformed entry: ${(error as Error).message}`);
    }
}

/**
 * One checked definition. Elaborations are frozen when the checker makes them, so decoding
 * freezes them as well: a restored definition is as immutable as a fresh one.
 */
export function encodeDefinition(definition: AnalysisDefinition): string {
    return encodeValue(definition, 'definition');
}

export function decodeDefinition(text: string): AnalysisDefinition | undefined {
    const decoded = decodeValue(text, 'definition');
    return decoded && freezeTree(decoded.value as AnalysisDefinition);
}

/**
 * What a checked item (a strongly connected group of top-level definitions) stands for.
 *
 * `interface` holds the entries the group publishes: values with their schemes, types,
 * constructors, and the compiler-only implementation types. `imports`, `hosted` and
 * `nominalTypes` are the lowering metadata its definitions contribute, as the checker reports
 * them (`Checker.imports`, `hostedImports` and `nominalTypes`).
 *
 * `effectSightings` is deliberately not here: it is a map of thunks over the checker's
 * unification state and cannot be serialized. Only the editor's effect provenance reads it, for
 * the authored items of the file being edited, so a restored item has none and a host that
 * wants provenance for it checks that item again. Thrown-type sightings are plain data and are
 * kept.
 */
export type CheckedItem = {
    definitions: readonly AnalysisDefinition[];
    interface: CheckedInterface;
    imports: readonly IRScheme[];
    hosted: readonly IRScheme[];
    nominalTypes: readonly IRNominalType[];
    throwSightings?: ReadonlyMap<string, ReadonlyMap<string, readonly ThrowSighting[]>>;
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
    return { header: encodeValue(rest, 'item'), definitions: definitions.map(encodeDefinition) };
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
