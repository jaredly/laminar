# 06 — Keep the model in the program: retained values and handles

Part of the platform-unions set; see [`README.md`](README.md). This is the option that removes the
snapshot roundtrip entirely.

## Implementation direction

See the proposed [platform values by reference plan](../plans/platform-retained-value-bindings.md).
It supersedes the spike's tea-ui-specific session proposal: compound values cross as their actual
TS runtime values, generated types support direct host inspection, conversion to other shapes is
explicit, and trusted hosts respect the existing Laminar signatures and ownership semantics. The current tea-ui loop already passes real
models, messages and views; the next baseline is its structural boundary conversion, not the old
snapshot loop. The spike findings below describe that earlier investigation.

## Goal

The TS host holds the actual runtime model value between entries and passes it back unchanged.
A step is `update` on that value, with no boundary conversion or separate opaque handle layer.
Plain shared Laminar values can alias without copying. Retention removes model serialization,
but ownership rules still matter: mutable owned storage and explicit duplication do not acquire
structural sharing merely by being put in a table.

## Spike findings

A TS-first investigation and executable prototype are in
[`spikes/retained-values/README.md`](../../spikes/retained-values/README.md).
The generated TS module and its runtime persist across entries; a module-local Map retains the
identical generated model across another entry. There is no automatic state-reset blocker on TS,
but there is no supported retained storage API either. Existing resource lending does not supply
one. The spike deliberately bypasses public boundary validation; it is not production support.

On the optimized todo workload, keeping the model live reduced step + JSON view time by roughly
2–3x through 250 items. Rendering dominated the retained path. These measurements compare with
the current snapshot writer, not the native-codec baseline proposed in 05. Recommendation: pursue
an opt-in compiler-generated TS session with private state, explicit close, transactional commit,
and an initial restriction to transitively plain shareable models; measure 05 before committing
to the broader runtime convention. See the spike for lifecycle rules, limitations and commands.

## Why it is blocked today

- "An owned resource cannot outlive an entry", and resources are top-level only
  (`resources: 'top-level-handle'`).
- `entryPolicy: repeatable` means the instance is ready for another entry. The guide does not say
  that arbitrary program state persists across entries. The spike confirms that generated TS
  module state persists; application-owned persistent storage still needs a new convention.
  C/Go/Wasm persistence was not established by this spike.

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

- TS module persistence is verified by the spike. Define session isolation and explicit lifecycle
  behavior; the existing TS entry guard resets in `finally`, even after unexpected errors.
- Does this belong in the compiler (new convention) or in the platform (a library over existing
  resources)?
- Interaction with ownership and `borrowed` wrappers (stage 4 of phase 6).

## Done when

- tea-ui steps with no model encode or decode, with a measured difference against the 05 baseline.
- Handle lifecycle behaviour (release, stale handle, failure) is covered by conformance tests.

## Depends on

05 for the baseline that justifies it. Independent of 01–04, and an alternative to 04's
"deep-copy the model each step" cost.
