// Declared nominal type identities, shared by the checker and the builtin tables without
// either importing the other.
import type { EffectEntry, Ty } from '../core/semantic.ts';
import type { LiteralValue } from './literal-data.ts';

/** An imported opaque identity has no source-visible representation, even when it is empty. */
export type AbstractNominalDefinition = {
    kind: 'abstract';
    declaration?: { sourceId: string; loc: number; end: number };
    params: string[];
    opaque: true;
    linear?: boolean;
    /** A platform-owned resource: an opaque linear handle owned by the selected package. */
    resource?: boolean;
    deriveEq?: { loc: number };
    /** `derive schema` was authorized by the owner; stage 2 does not expose its backing. */
    deriveSchema?: { loc: number; wire?: true };
    /** Structural facts computed in the defining module, without representation names. */
    capabilities: {
        impossible: boolean;
        required: number[];
        equalityImpossible?: boolean;
        equalityRequired?: number[];
        /** The owner authorized a schema, so importers may compose it. */
        schema?: boolean;
    };
};
/** `type Name := Backing`: a type of its own, wrapping its backing type. */
export type NominalDefinition = {
    kind: 'nominal';
    params: string[];
    linear?: boolean;
    opaque?: boolean;
    /** A platform-owned resource: an opaque linear handle owned by the selected package. */
    resource?: boolean;
    deriveEq?: { loc: number };
    /** The owner authorized a schema, and the generated member is an ordinary one. */
    deriveSchema?: { loc: number; wire?: true };
    /** What the arrows of the backing type say of their effects. */
    effects?: EffectEntry[];
    /** The variables of `backing` that stand for the parameters, in their order. */
    quantified: number[];
    /** Resolved where it was declared, so an alias in it means what it meant there. */
    backing: Ty;
    /**
     * The tags of a backing union, in the order they are declared. Over any other backing
     * type there is one, named like the type, which holds the whole backing value.
     */
    cases: string[];
    wraps?: true;
    /**
     * The checked defaults of a record backing, by field name. A defaulted field is still
     * required by the type: only construction may omit it.
     */
    defaults?: Record<string, LiteralValue>;
};
