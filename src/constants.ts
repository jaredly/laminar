/**
 * Computed constants as data. The reference evaluator (`eval-constants.ts`) produces a
 * `ConstantValue` that a compile session can reuse across edits. It contains typed data
 * without evaluator objects, closures or host resources.
 */
import { decodeDeclarationIdentity } from './frontend/identity.ts';
import type { SemanticType } from './frontend/elaborated.ts';
import { decodeLiteral, type EncodedLiteral } from './typed-ir/typed-ir.ts';
import { BackendDiagnostic } from './backend/target.ts';
import type { Data } from './eval-typed.ts';
import { list, named } from './runtime-values.ts';

/**
 * What a constant holds. The shape follows the constant's semantic type, so a value says what
 * kind of aggregate it is without the type, and holds nothing that depends on one: a value of
 * a polymorphic type is the same data at every instantiation, which is why a type variable is
 * never met while encoding (only empty collections and payload-free cases are polymorphic).
 */
export type ConstantValue =
    /** `Int`, `Float`, `Char`, `U8`, `U32` or `U64`, with the exact bits the evaluator held. */
    | { tag: 'scalar'; value: EncodedLiteral }
    | { tag: 'bool'; value: boolean }
    | { tag: 'string'; value: string }
    /** A tuple, or `()` with no items. */
    | { tag: 'tuple'; items: ConstantValue[] }
    /** A record, its fields in name order. */
    | { tag: 'record'; fields: { name: string; value: ConstantValue }[] }
    /** A case of a nominal type, by the tag its constructor has. */
    | { tag: 'construct'; name: string; items: ConstantValue[] }
    /** A case of a structural union. */
    | { tag: 'variant'; name: string; items: ConstantValue[] }
    | { tag: 'list'; items: ConstantValue[] }
    | { tag: 'vector'; items: ConstantValue[] };

export type ConstantEntry = {
    /** The canonical definition of the constant. */
    definition: string;
    /** The type it was evaluated at, which may name type variables that `quantified` lists. */
    type: SemanticType;
    quantified: readonly string[];
    value: ConstantValue;
    /** The number of values in `value`, as the budget counted them. */
    size: number;
};

/** Every constant of a program, in the order they were first evaluated, which is stable. */
export type ConstantPool = {
    readonly entries: readonly ConstantEntry[];
    get(definition: string): ConstantEntry | undefined;
};

/** A pool of `entries`, which must be in dependency order. */
export function constantPool(entries: readonly ConstantEntry[]): ConstantPool {
    const byDefinition = new Map(entries.map((e) => [e.definition, e]));
    return { entries, get: (definition) => byDefinition.get(definition) };
}

export type ConstantPoolOptions = {
    /** Instructions one constant may run, not counting those of the constants it reads. */
    maxSteps?: number;
    /** Values one constant may have, nested ones included. */
    maxValues?: number;
    /**
     * Constants already evaluated from the same check, by definition. A program that has one of
     * them takes the value instead of evaluating it again: the tests of a file share the
     * constants of the program they are run with.
     */
    known?: ConstantPool;
};
export const defaultConstantSteps = 5_000_000;
export const defaultConstantValues = 1 << 20;

/**
 * A constant that cannot be evaluated or kept. `node` is the origin of its initializer, and
 * `related` the other places that explain it, as origins of the program's units. The
 * diagnostic codes are:
 *
 * - `constant-cycle`: a constant is read while it is being evaluated
 * - `constant-budget`: the initializer ran out of steps, or its value is too large
 * - `constant-uncaught`: an error escaped the initializer
 * - `constant-trap`: the initializer reached a deferred type error
 * - `constant-host`: it reached an effect, a host service or a task operation
 * - `constant-unsupported`: its value cannot be kept as data
 * - `constant-failed`: any other fault in evaluating it
 */
export class ConstantDiagnostic extends BackendDiagnostic {
    constructor(
        code: string,
        message: string,
        node: string | undefined,
        /** The constant at fault. */
        public definition: string,
        related: { node: string; label: string }[] = [],
    ) {
        super(code, message, node);
        this.related = related;
        this.name = 'ConstantDiagnostic';
    }
}

/** A constant as source writes it: `Type.name`, or `name`. */
export function constantName(definition: string): string {
    const encoded = definition.split('/definition/')[1];
    if (encoded === undefined) return definition;
    const name = decodeURIComponent(encoded);
    return decodeDeclarationIdentity(name)?.path.join('.') ?? name;
}

/**
 * The evaluator's value for a constant's data: what `encodeEntry` read it from, and a value of
 * its own that no one else holds.
 */
export function decodeConstant(value: ConstantValue): Data {
    const all = (items: readonly ConstantValue[]) => items.map(decodeConstant);
    switch (value.tag) {
        case 'scalar':
            return decodeLiteral(value.value) as Data;
        case 'bool':
        case 'string':
            return value.value;
        case 'tuple':
            return value.items.length ? all(value.items) : null;
        case 'record':
            return named(
                value.fields.map((f) => decodeConstant(f.value)),
                value.fields.map((f) => f.name),
            );
        case 'construct':
        case 'variant':
            return { kind: 'variant', name: value.name, items: all(value.items) };
        case 'list':
            return list(all(value.items));
        case 'vector':
            return { kind: 'vector', items: all(value.items) };
    }
}
