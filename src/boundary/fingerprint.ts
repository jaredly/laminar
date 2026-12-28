// Canonical serialization and ABI fingerprints (see the plan's "Fingerprints and cache
// correctness"). SHA-256 is applied to canonical UTF-8 JSON: sorted object keys, no whitespace,
// no undefined values, arrays in their semantic order. Semantic constants never pass through a
// lossy JSON number: integers are tagged strings and floats are IEEE-754 bit patterns.
import { stableHash } from '../stable-hash.ts';
import { compareCodePoints } from '../core/text.ts';
import type { TargetConfig } from '../backend/target.ts';
import { wireChildren } from './wire-graph.ts';
import type {
    BoundaryConventions,
    ErrorRow,
    OwnershipModel,
    ResolvedBindings,
    ValidatedOperation,
    ValidatedWrapper,
    WireFunctionPosition,
    WireShape,
    WireTypeGraph,
    WireTypeId,
} from './types.ts';

/** Encode an `Int`/word constant so it survives JSON exactly. */
export function encodeInteger(value: bigint | number | string): { integer: string } {
    return { integer: typeof value === 'string' ? value : String(value) };
}

const FLOAT_BYTES = new DataView(new ArrayBuffer(8));

/** IEEE-754 binary64 bits, 16 lowercase hex digits. NaNs are canonical; signed zero is kept. */
export function float64Bits(value: number): string {
    if (Number.isNaN(value)) return '7ff8000000000000';
    FLOAT_BYTES.setFloat64(0, value, false);
    return (
        FLOAT_BYTES.getUint32(0, false).toString(16).padStart(8, '0') +
        FLOAT_BYTES.getUint32(4, false).toString(16).padStart(8, '0')
    );
}

/** Encode a `Float` constant for canonical JSON. */
export function encodeFloat(value: number): { float64Bits: string } {
    return { float64Bits: float64Bits(value) };
}

/** Re-exported from core so existing import sites keep working. */
export { compareCodePoints } from '../core/text.ts';

class CanonicalJsonError extends Error {}

/**
 * Canonical UTF-8 JSON text for fingerprinting. `undefined` object members are omitted, as are
 * nothing else: an array containing `undefined` is an error, and a non-integer number is an
 * error because semantic numbers must be encoded with `encodeInteger`/`encodeFloat`.
 */
export function canonicalJson(value: unknown): string {
    const encode = (node: unknown): string => {
        if (node === null) return 'null';
        switch (typeof node) {
            case 'boolean':
                return node ? 'true' : 'false';
            case 'number':
                if (!Number.isFinite(node) || !Number.isInteger(node))
                    throw new CanonicalJsonError(
                        'Non-integer numbers must be encoded as tagged constants',
                    );
                return String(node);
            case 'string':
                return JSON.stringify(node);
            case 'bigint':
                throw new CanonicalJsonError('Encode big integers with encodeInteger');
            case 'undefined':
                throw new CanonicalJsonError('undefined is not a canonical JSON value');
            case 'object': {
                if (Array.isArray(node)) return `[${node.map((item) => encode(item)).join(',')}]`;
                const record = node as Record<string, unknown>;
                const keys = Object.keys(record)
                    .filter((key) => record[key] !== undefined)
                    .sort(compareCodePoints);
                return `{${keys
                    .map((key) => `${JSON.stringify(key)}:${encode(record[key])}`)
                    .join(',')}}`;
            }
            default:
                throw new CanonicalJsonError(`Cannot encode ${typeof node}`);
        }
    };
    return encode(value);
}

/** A deterministic map of semantic effects, independent of array insertion order. */
export function canonicalEffects(effects: ValidatedOperation['effects']): unknown {
    if (!effects) return null;
    return {
        names: [...effects.names].sort(compareCodePoints),
        includes: [...effects.includes].sort(compareCodePoints),
        limits: (effects.limits ?? [])
            .map((limit) => ({
                names: [...limit.names].sort(compareCodePoints),
                vars: [...limit.vars].sort(compareCodePoints),
            }))
            .sort((a, b) => compareCodePoints(canonicalJson(a), canonicalJson(b))),
    };
}

function canonicalOwnership(ownership: OwnershipModel): unknown {
    return { parameters: [...ownership.parameters], result: ownership.result };
}

function canonicalErrors(errors: ErrorRow, label: WireLabel): unknown {
    return {
        cases: errors.cases.map((entry) => ({
            name: entry.name,
            discriminator: entry.discriminator,
            payload: entry.payload.map(label),
        })),
    };
}

/** How a node is named in canonical text: its id, or for anything touching a cycle, its form. */
type WireLabel = (id: WireTypeId) => unknown;

function canonicalWireShape(shape: WireShape, label: WireLabel = (id) => id): unknown {
    switch (shape.tag) {
        case 'record':
            return {
                tag: 'record',
                ...(shape.nominalId !== undefined ? { nominalId: shape.nominalId } : {}),
                fields: shape.fields.map((field) => ({
                    name: field.name,
                    type: label(field.type),
                })),
            };
        case 'union':
            // Cases are already in canonical case-name order, so source order never matters.
            return {
                tag: 'union',
                ...(shape.nominalId !== undefined ? { nominalId: shape.nominalId } : {}),
                cases: shape.cases.map((entry) => ({
                    name: entry.name,
                    discriminator: entry.discriminator,
                    payload: entry.payload.map(label),
                })),
            };
        case 'list':
            return { tag: 'list', element: label(shape.element) };
        case 'vector':
            return { tag: 'vector', element: label(shape.element) };
        case 'tuple':
            return { tag: 'tuple', items: shape.items.map(label) };
        case 'opaque':
            return { tag: 'opaque', nominalId: shape.nominalId };
        case 'fn': {
            const position = (at: WireFunctionPosition) => ({
                ownership: at.ownership,
                type: label(at.type),
            });
            return {
                tag: 'fn',
                kind: shape.kind,
                effects: [...shape.effects],
                parameters: shape.parameters.map(position),
                result: position(shape.result),
            };
        }
        default:
            return { tag: shape.tag };
    }
}

/**
 * Names nodes in canonical text. A node that cannot reach a cycle is named by its id, exactly
 * as before recursion existed. A node on a cycle, or that contains one, is named by its
 * iso-recursive form: the node unfolded from itself as the root, a reference back to a node
 * already on the current path written `["rec", <distance up the path>]` instead of recursing.
 * That form depends only on structure and nominal identities, never on how ids are spelled or
 * which signature reached the cycle first.
 *
 * Only nodes outside every cycle are cached: their unfolding never refers above themselves. A
 * cyclic node's unfolding depends on where it was entered, so each is unfolded from itself.
 * (Unfolding enumerates simple paths through a recursive group, which stays small for any
 * group a program writes by hand.)
 */
export function wireLabeler(graph: WireTypeGraph): WireLabel {
    if (!graph.cyclic.size) return (id) => id;
    // Components are in dependency order, so a component's dependencies are settled before it.
    const touches = new Set<WireTypeId>();
    for (const component of graph.components)
        if (
            component.some(
                (id) =>
                    graph.cyclic.has(id) ||
                    wireChildren(graph.nodes.get(id)!.shape).some((child) => touches.has(child)),
            )
        )
            for (const id of component) touches.add(id);
    const unfolded = new Map<WireTypeId, unknown>();
    const unfold = (id: WireTypeId, path: readonly WireTypeId[]): unknown => {
        const node = graph.nodes.get(id);
        if (!node || !touches.has(id)) return id;
        const at = path.indexOf(id);
        if (at >= 0) return ['rec', path.length - at];
        const cached = unfolded.get(id);
        if (cached !== undefined) return cached;
        const form = canonicalWireShape(node.shape, (child) => unfold(child, [...path, id]));
        if (!graph.cyclic.has(id)) unfolded.set(id, form);
        return form;
    };
    const labels = new Map<WireTypeId, string>();
    return (id) => {
        if (!touches.has(id)) return id;
        let label = labels.get(id);
        if (label === undefined) {
            label = `rec:${stableHash(canonicalJson(unfold(id, [])))}`;
            labels.set(id, label);
        }
        return label;
    };
}

function canonicalWire(graph: WireTypeGraph, label: WireLabel): unknown {
    const nodes = [...graph.nodes.values()]
        .map((node) => ({
            id: label(node.id) as string,
            shape: canonicalWireShape(node.shape, label),
        }))
        .sort((a, b) => compareCodePoints(a.id, b.id));
    // Node order is a generation convenience, not semantic identity: sorting `nodes` by id
    // makes the fingerprint independent of the order operations/wrappers were validated in.
    return { nodes };
}

function canonicalBindings(bindings: ResolvedBindings): unknown {
    const sortByIdentity = (entries: ResolvedBindings['hosted']) =>
        [...entries]
            .sort((a, b) => compareCodePoints(a.identity, b.identity))
            .map((entry) => ({ identity: entry.identity, symbol: entry.symbol }));
    return {
        schemaVersion: bindings.schemaVersion,
        abiVersion: bindings.abiVersion,
        hosted: sortByIdentity(bindings.hosted),
        exports: sortByIdentity(bindings.exports),
    };
}

export type AbiFingerprintInput = {
    profile: string;
    target: TargetConfig;
    targetKey: string;
    abiVersion: number;
    generatorVersion: number;
    conventions: BoundaryConventions;
    operations: readonly ValidatedOperation[];
    roots: readonly ValidatedWrapper[];
    wireTypes: WireTypeGraph;
    bindings: ResolvedBindings;
};

function canonicalTarget(target: TargetConfig): unknown {
    return {
        schemaVersion: target.schemaVersion,
        triple: target.triple,
        pointerBits: target.pointerBits,
        byteOrder: target.byteOrder,
        abi: target.abi,
        toolchain: { compiler: target.toolchain.compiler, version: target.toolchain.version },
        runtime: target.runtime,
        features: [...target.features].sort(compareCodePoints),
    };
}

/**
 * The ABI fingerprint: SHA-256 over every fact that changes the generated calling convention.
 * Manifest, binding and generator format versions are separate (`abiVersion`,
 * `schemaVersion`, `generatorVersion`); none is equated with `targetKey`.
 */
export function abiFingerprint(input: AbiFingerprintInput): string {
    const label = wireLabeler(input.wireTypes);
    const operations = [...input.operations]
        .sort((a, b) => compareCodePoints(a.id, b.id))
        .map((operation) => ({
            id: operation.id,
            ownerId: operation.ownerId,
            wire: {
                parameters: operation.wire.parameters.map(label),
                result: label(operation.wire.result),
            },
            errors: canonicalErrors(operation.errors, label),
            effects: canonicalEffects(operation.effects),
            ownership: canonicalOwnership(operation.ownership),
        }));
    const exports = [...input.roots]
        .sort((a, b) => compareCodePoints(a.definition, b.definition))
        .map((wrapper) => ({
            definition: wrapper.definition,
            wire: {
                parameters: wrapper.wire.parameters.map(label),
                result: label(wrapper.wire.result),
            },
            errors: canonicalErrors(wrapper.errors, label),
            effects: canonicalEffects(wrapper.effects),
            ownership: canonicalOwnership(wrapper.ownership),
        }));
    const canonical = {
        schemaVersion: 1,
        generatorVersion: input.generatorVersion,
        abiVersion: input.abiVersion,
        profile: input.profile,
        target: canonicalTarget(input.target),
        targetKey: input.targetKey,
        conventions: {
            outcomeStatus: input.conventions.outcomeStatus,
            fatalCodes: [...input.conventions.fatalCodes],
            lifecycleStates: [...input.conventions.lifecycleStates],
            errorDiscriminatorBase: input.conventions.errorDiscriminatorBase,
            errorDiscriminatorOrder: input.conventions.errorDiscriminatorOrder,
            inputs: input.conventions.inputs,
            outputs: input.conventions.outputs,
            copies: input.conventions.copies,
            // The representation, the owned-argument rule and (reference ABI) the runtime layout
            // and helper API versions are part of the calling convention, not of the wire types.
            representation: input.conventions.representation,
            ownedArguments: input.conventions.ownedArguments,
            ...(input.conventions.reference
                ? {
                      reference: {
                          layoutVersion: input.conventions.reference.layoutVersion,
                          helperApiVersion: input.conventions.reference.helperApiVersion,
                      },
                  }
                : {}),
            fatalPoisonsInstance: input.conventions.fatalPoisonsInstance,
            lifecycleErrorsDoNotExecute: input.conventions.lifecycleErrorsDoNotExecute,
            // Version-1 products keep the historical key; only repeatable adds a field.
            oneEntryPerInstance: input.conventions.entryPolicy === 'single',
            ...(input.conventions.entryPolicy === 'repeatable'
                ? { entryPolicy: input.conventions.entryPolicy }
                : {}),
        },
        wireTypes: canonicalWire(input.wireTypes, label),
        operations,
        exports,
        bindings: canonicalBindings(input.bindings),
    };
    return `sha256:${stableHash(canonicalJson(canonical))}`;
}

/**
 * The ABI fingerprint of a boundary that publishes the program's own layouts (ABI 3 on C and Go).
 * `abiFingerprint` is made when a boundary is validated, before anything is laid out, and says
 * nothing of what an opaque type holds. So once the program is lowered, this adds `declarations`:
 * all that a host compiles against, in order and without comments. A host does not see how the
 * program calls the functions that it holds, so `called` says that apart. It is empty if it holds
 * none.
 */
export const publishedFingerprint = (
    abiFingerprint: string,
    declarations: readonly string[],
    called: string,
): string =>
    `sha256:${stableHash(canonicalJson({ schemaVersion: 1, abiFingerprint, declarations, ...(called ? { called } : {}) }))}`;

/** Canonical checked IR constants for lowering keys. IR metadata numbers remain JSON integers. */
export function canonicalCheckedProgram(value: unknown): unknown {
    if (typeof value === 'bigint') return encodeInteger(value);
    if (typeof value === 'number')
        return Number.isInteger(value) && !Object.is(value, -0) ? value : encodeFloat(value);
    if (Array.isArray(value)) return value.map(canonicalCheckedProgram);
    if (!value || typeof value !== 'object') return value;
    const node = value as Record<string, unknown>;
    if (typeof node.int === 'string') return encodeInteger(node.int);
    if (typeof node.word === 'string') return { ...encodeInteger(node.word), wordType: node.type };
    if (typeof node.number === 'string')
        return encodeFloat(
            node.number === 'NaN'
                ? NaN
                : node.number === 'Infinity'
                  ? Infinity
                  : node.number === '-Infinity'
                    ? -Infinity
                    : -0,
        );
    return Object.fromEntries(
        Object.entries(node)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [
                k,
                k === 'value' &&
                (node.op === 'constant' || node.kind === 'literal') &&
                typeof v === 'number'
                    ? encodeFloat(v)
                    : canonicalCheckedProgram(v),
            ]),
    );
}
