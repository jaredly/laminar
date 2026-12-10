// Canonical serialization and ABI fingerprints (see the plan's "Fingerprints and cache
// correctness"). SHA-256 is applied to canonical UTF-8 JSON: sorted object keys, no whitespace,
// no undefined values, arrays in their semantic order. Semantic constants never pass through a
// lossy JSON number: integers are tagged strings and floats are IEEE-754 bit patterns.
import { stableHash } from '../stable-hash.ts';
import type { TargetConfig } from '../backend/target.ts';
import type {
    BoundaryConventions,
    ErrorRow,
    OwnershipModel,
    ResolvedBindings,
    ValidatedOperation,
    ValidatedWrapper,
    WireShape,
    WireTypeGraph,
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

/** Compare strings by Unicode scalar value, not UTF-16 code unit. */
export function compareCodePoints(a: string, b: string): number {
    const left = [...a];
    const right = [...b];
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
        const x = left[i]!.codePointAt(0)!;
        const y = right[i]!.codePointAt(0)!;
        if (x !== y) return x < y ? -1 : 1;
    }
    return left.length - right.length;
}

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

function canonicalErrors(errors: ErrorRow): unknown {
    return {
        cases: errors.cases.map((entry) => ({
            name: entry.name,
            discriminator: entry.discriminator,
            payload: [...entry.payload],
        })),
    };
}

function canonicalWireShape(shape: WireShape): unknown {
    switch (shape.tag) {
        case 'record':
            return {
                tag: 'record',
                ...(shape.nominalId !== undefined ? { nominalId: shape.nominalId } : {}),
                fields: shape.fields.map((field) => ({ name: field.name, type: field.type })),
            };
        case 'union':
            // Cases are already in canonical case-name order, so source order never matters.
            return {
                tag: 'union',
                ...(shape.nominalId !== undefined ? { nominalId: shape.nominalId } : {}),
                cases: shape.cases.map((entry) => ({
                    name: entry.name,
                    discriminator: entry.discriminator,
                    payload: [...entry.payload],
                })),
            };
        case 'list':
            return { tag: 'list', element: shape.element };
        default:
            return { tag: shape.tag };
    }
}

function canonicalWire(graph: WireTypeGraph): unknown {
    const nodes = [...graph.nodes.values()]
        .sort((a, b) => compareCodePoints(a.id, b.id))
        .map((node) => ({ id: node.id, shape: canonicalWireShape(node.shape) }));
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
    const operations = [...input.operations]
        .sort((a, b) => compareCodePoints(a.id, b.id))
        .map((operation) => ({
            id: operation.id,
            ownerId: operation.ownerId,
            wire: {
                parameters: [...operation.wire.parameters],
                result: operation.wire.result,
            },
            errors: canonicalErrors(operation.errors),
            effects: canonicalEffects(operation.effects),
            ownership: canonicalOwnership(operation.ownership),
        }));
    const exports = [...input.roots]
        .sort((a, b) => compareCodePoints(a.definition, b.definition))
        .map((wrapper) => ({
            definition: wrapper.definition,
            wire: {
                parameters: [...wrapper.wire.parameters],
                result: wrapper.wire.result,
            },
            errors: canonicalErrors(wrapper.errors),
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
            synchronous: input.conventions.synchronous,
            outcomeStatus: input.conventions.outcomeStatus,
            fatalCodes: [...input.conventions.fatalCodes],
            lifecycleStates: [...input.conventions.lifecycleStates],
            errorDiscriminatorBase: input.conventions.errorDiscriminatorBase,
            errorDiscriminatorOrder: input.conventions.errorDiscriminatorOrder,
            inputs: input.conventions.inputs,
            outputs: input.conventions.outputs,
            copies: input.conventions.copies,
            fatalPoisonsInstance: input.conventions.fatalPoisonsInstance,
            lifecycleErrorsDoNotExecute: input.conventions.lifecycleErrorsDoNotExecute,
            // Version-1 products keep the historical key; only repeatable adds a field.
            oneEntryPerInstance: input.conventions.entryPolicy === 'single',
            ...(input.conventions.entryPolicy === 'repeatable'
                ? { entryPolicy: input.conventions.entryPolicy }
                : {}),
        },
        wireTypes: canonicalWire(input.wireTypes),
        operations,
        exports,
        bindings: canonicalBindings(input.bindings),
    };
    return `sha256:${stableHash(canonicalJson(canonical))}`;
}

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
