import type { Step } from '../elaborated.ts';
import type { Ty, TypeDiagnostic } from '../types.ts';

/**
 * A value read of a place whose type was not known there. It is a copy, which leaves the place
 * full, if the type turns out to be a scalar, and a move otherwise. Until then the place holds
 * `left`, which is settled as `type` or as `()` once the item has been checked.
 */
export type Copy = {
    /** What was read. */
    type: Ty;
    /** What the place holds after the read. */
    left: Ty;
    /** What paths that did not read it left there, which a copy agrees with. */
    others: Ty[];
    /** The reads of this place on paths that meet, which are decided together. Holds this one. */
    group: Copy[];
    loc: number;
    /** The node of the read, where a mistake found once the item is checked is located. */
    site?: object;
    /** Refuses the first use that is only good after a copy. */
    refusal?: TypeDiagnostic;
    /** Which of the two it is, once decided. */
    copied?: boolean;
    /** Tells whoever lowers each read that it is a copy. */
    onCopy: (() => void)[];
    /** Asks what a move asks, where it is one. */
    onMove?: () => void;
};

/** The places of one root that a read has left undecided, by the key of their path. */
export type Copies = Map<string, { path: Step[]; copy: Copy }>;
