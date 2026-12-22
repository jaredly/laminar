// Known disagreements the differential runner reports between the Laminar codec and the
// generated JavaScript artifact (docs/plans/schema-spec-unification.md, Phase 2, design decision
// 5: the documented contract wins, and drift is never frozen into the fixtures).
//
// A blocker is an explicit, documented failing case that a later phase of the plan resolves. The
// conformance test subtracts these from the mismatches it finds and fails on everything else, and
// it also fails when a blocker no longer reproduces, so a fixed disagreement must delete its entry
// here. Small disagreements are fixed in the implementation when they are found, not listed.
//
// Resolved by Phase 2 (kept as a record, no longer listed):
// - The Laminar library spelled every integer scalar's `type`/`missing`/`duplicate` expected text
//   `Integer`; the JS artifact and the other Laminar scalars name the scalar (`Int`, `U8`, `U32`,
//   `U64`). `Schema.integerText` now takes the scalar name.
// - The Phase 1 float printer collapsed `-0` and `0`, so signed zero was not observable through
//   the Laminar codec; the shared `showInput` now prints `-0`.
// - The missing nominal field expected text differed (`Mode` in Laminar, `enum` in the JS
//   artifact) because the JS descriptor inlined nominals. The planner's slot expected text now
//   drives both emitters (Phase 5 and Phase 6), so both report the canonical nominal name.

import type { Aspect, Mismatch } from './differential.ts';

export type Blocker = {
    /** Stable id, referenced from the plan and from emitter-phase commits. */
    id: string;
    fixture: string;
    /** Case names (or `*` for a fixture-wide check) that must reproduce the mismatch. */
    cases: readonly string[];
    aspect: Aspect;
    /** Text that must appear in the mismatch detail, to keep the blocker narrow. */
    detail: string;
    /** The plan phase that resolves it. */
    phase: 4 | 5 | 6;
    reason: string;
    resolution: string;
};

export const blockers: readonly Blocker[] = [];

const reproduces = (blocker: Blocker, one: string, found: Mismatch): boolean =>
    found.fixture === blocker.fixture &&
    found.case === one &&
    found.aspect === blocker.aspect &&
    found.detail.includes(blocker.detail);

/** Every mismatch not explained by a blocker. */
export function unexplained(found: readonly Mismatch[]): Mismatch[] {
    return found.filter(
        (one) =>
            !blockers.some((blocker) => blocker.cases.some((c) => reproduces(blocker, c, one))),
    );
}

/** Blocker cases of `fixture` that the run did not reproduce (a fixed blocker must be deleted). */
export function stale(fixture: string, found: readonly Mismatch[]): string[] {
    const missing: string[] = [];
    for (const blocker of blockers) {
        if (blocker.fixture !== fixture) continue;
        for (const one of blocker.cases)
            if (!found.some((entry) => reproduces(blocker, one, entry)))
                missing.push(`${blocker.id}/${one}`);
    }
    return missing;
}
