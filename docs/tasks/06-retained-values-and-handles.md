# 06 — Keep the model in the program: retained values and handles

Part of the platform-unions set; see [`README.md`](README.md). This is the option that removes the
snapshot roundtrip entirely.

## Goal

The host holds an opaque handle, and the model stays live as a Laminar value in the instance between
entries. A step is `update` on the stored value, with no conversion at all. Laminar values are
immutable, so structural sharing comes for free.

## Why it is blocked today

- "An owned resource cannot outlive an entry", and resources are top-level only
  (`resources: 'top-level-handle'`).
- `entryPolicy: repeatable` means the instance is ready for another entry. The guide does not say
  that program state persists across entries, and this has **not been confirmed**. If the instance
  state resets, that is a second blocker.

## Scope

- A new concept: a retained-value table, or a platform-owned state cell, with explicit release.
  - In JS this is a `Map` of values.
  - C and Go would need GC roots or refcounts. tea-ui is TypeScript-only (`ts-browser`, `ts-node`),
    so a TS-first version is a contained change.
  - It adds a new convention, so it needs a deliberate design decision.
- Lifecycle rules: what happens to handles on a failing entry, a fatal entry, and instance
  shutdown; handle-use errors (stale, double release).
- tea-ui keeps an optional `save`/`restore` pair; those are the only encode and decode calls left.
  Saving and restoring snapshots is no longer free.
- Decide the platform-author-facing API: how a platform declares and uses retained values.

## Open questions

- First verify whether program state persists across `repeatable` entries. A quick spike answers
  it.
- Does this belong in the compiler (new convention) or in the platform (a library over existing
  resources)?
- Interaction with ownership and `borrowed` wrappers (stage 4 of phase 6).

## Done when

- tea-ui steps with no model encode or decode, with a measured difference against the 05 baseline.
- Handle lifecycle behaviour (release, stale handle, failure) is covered by conformance tests.

## Depends on

05 for the baseline that justifies it. Independent of 01–04, and an alternative to 04's
"deep-copy the model each step" cost.
