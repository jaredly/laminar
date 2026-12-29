# Reuse boxes in owned rebuilds

Status: proposed (2026-12-10; revised 2026-12-23 against `37a596c2`). Follow-up to step four of
[mutable boxes](../done/mutable-boxes.md) and its [measurements](../../bench/mutable-boxes/results.md).
The remaining measurement work is tracked separately in the
[benchmark follow-up task](../tasks/mutable-boxes-benchmark-followups.md).

## Outcome

A consuming match that rebuilds the same boxed variant writes its replacement
payload into the consumed box instead of allocating another one:

```lm
fn incr(xs) {
    match xs {
        [] -> []
        [h, ...t] -> [h + 1, ...incr(t)]
    }
}
```

For the nonempty arm, keep the box, move its fields into the existing arm bindings,
compute the new fields in the existing evaluation order, write the payload, and
return the original pointer with the same constructor tag. In C this removes the
old shell release and replacement allocation. In Go it removes the replacement
`new`; the retained pointer remains an ordinary GC reference across the call.

This is a physical optimization. Source typing, affine consumption, the typed
reference evaluator, and the result of the program stay unchanged. Borrowed
matches already use `case-focus` and direct field lenses, with per-arm `in-place`
and `rebuild` forms; this plan optimizes ordinary consuming `case` arms, without
reviving the deleted borrowed `retains`/`reuses` contract.

## Target scope

Three backends lower `ConcreteProgram`: C, Go and direct Wasm
(`src/backends/{c,go,wasm}`). The first implementation and its checks land in C
and Go. Direct Wasm uses an execution-scoped arena with no per-box release
(`src/backends/wasm/runtime.ts`), and its own
[boxing and allocation plan](../done/wasm-boxing-and-allocation-plan.md) covers arena
growth.

The concrete IR contract below is shared, so decide target support explicitly:
concrete lowering emits reuse metadata only for targets whose backend implements
it (C and Go first). A backend must reject metadata it cannot honor instead of
silently accepting a false physical claim; Wasm gets the contract only when its
in-place write is implemented and tested.

## Evidence and limits

The current source comparison found borrowed list/tree updates about 10–25 times
faster than owned reconstruction on one host. Generated owned update functions
allocate once per visited nonempty node; borrowed update functions do not allocate.
These ratios include control-flow and recursion differences. They are motivation,
not a prediction of the gain from reuse. Retaining boxes across recursive calls
also changes allocation lifetimes and may affect Go GC scanning and peak memory.

Measure the unchanged owned program with this optimization disabled and enabled.
Do not substitute the borrowed source for an optimization-off baseline, and do not
interpret native `-O2` or the C emitter optimization flag (`COptions.optimize`)
as a reuse switch.

## First implementation boundary

Accept a candidate only when all of these conditions can be independently checked:

- The ordinary `case` consumes a plain **owned** union value. Its matched variant
  is boxed. Shared values, borrowed focuses, lens-valued cases (`case-focus` and
  `case` with `lensJoin`), and unboxed variants are ineligible. Ownership must be
  established from the checked mode reaching concrete IR: the value is not in
  `verify-concrete.ts`'s shared set (`out.type.mode === 'shared'`, including
  shared aggregates and reads). In dual mode a plain source parameter or an
  unannotated case is not proof of ownership.
- The arm has one top-level constructor pattern with simple field bindings or
  drops. Start without nested constructor patterns or multiple retained shells.
  Arm `setup`/`restored` cleanups stay on their existing paths; decline a candidate
  whose cleanups can throw, touch the shell, or move payload fields outside the
  simple binding pattern.
- Its normally returned value is one construction of that same constructor, with
  the same concrete union layout and payload layout. Compare concrete layout ids
  (each `ConcreteLayout.origin` states what the layout is; the verifier rebuilds
  keys from that origin), not byte sizes, source type spellings, constructor
  names alone, or the opaque key text.
- There is one statically identifiable reconstruction in the arm. Follow only
  transparent scopes and result forwarding needed by the list/tree examples.
  Do not speculate across branches, loops, different case arms or function exits.
- Between opening the box and reconstruction there is no recoverable throw/unwind,
  `try`/handler boundary, detached call, or other exit that would leave a shell
  pending. Effects are erased during specialization (`src/specialize/specialize.ts`),
  so at concrete IR the evidence is instruction metadata: `invoke`/`native`
  carries `unwind` when the callee may throw (even when the step list is empty),
  `uncaught` when no enclosing `try` catches it, and `detached` when it runs as its
  own task; `throw` carries `unwind`, and `try` carries error `forwarding`.
  Recursive calls are permitted only when no such edge can leave the interval.
  Decline any `unwind`-bearing, `uncaught` or `detached` call, `try`, `throw`,
  `trap`, or divergent path.
- The original fields remain subject to their existing move/drop rules. Retaining
  a shell cannot make a consumed field readable again or authorize sharing.

Decline candidates conservatively. The original lowering remains the fallback for
constructor/layout changes, shared input, ambiguous reconstruction, nested control
flow, or unsupported cleanup. Such programs must continue to compile and behave
as before. Cross-arm pooling, size-compatible different layouts, generic arenas,
reference-count uniqueness checks, tail-recursion conversion and destination-passing
are outside this first implementation.

## Concrete IR contract

Implement the analysis after representation and layout decisions in
[`lower-concrete.ts`](../../src/concrete-ir/lower-concrete.ts), or in a small pass
called from `lowerConcreteProgram`. Representation analysis lives in
`src/representations/`; `ConcreteLayoutTable` in `concrete-layouts.ts` decides layout
identities. Every concrete-IR consumer (C, Go and direct Wasm) reads its result;
no backend searches independently for reuse opportunities, and target gating is as
above.

Extend [`concrete-ir.ts`](../../src/concrete-ir/concrete-ir.ts) with explicit
physical metadata pairing a consuming case arm with its reconstructing `construct`.
Treat the retained allocation as an opaque, single-use shell token. Record its
lexical identity, matched constructor, union and payload layout ids and target
construction identity. The token is not a source value, a lens, or permission to
read old fields. The exact field names are an implementation choice; do not reuse
obsolete metadata (`retains`, `reuses`, `markBoxReuse`) without defining and
verifying its new meaning.

The lifecycle is:

1. Open the selected owned variant, extract/move fields as today, and retain its
   shell instead of releasing it.
2. Carry only the shell permission through the allowed straight-line/scoped arm.
3. Evaluate all constructor operands before overwriting any payload storage.
4. Consume the permission once by writing the payload and producing the usual
   owned constructor result. No cleanup of the old payload runs at this point:
   field ownership was already transferred or disposed by the ordinary IR.

For the initial scope, every normal path from a retained shell must reach its one
reuse, and no recoverable exceptional edge may leave that interval: no `unwind` step
on an `invoke`/`native`, `throw`, `try` forwarding, `uncaught`/`detached` exit,
`trap`, or divergent branch. There is no new speculative retain on an arm that can
return/throw without rebuilding. Before supporting such arms later, extend the
contract with a shell-only release on every non-reusing exit and independently verify
those exit paths; `Cleanup`/`UnwindStep` has no shell-release step today. Releasing a
shell must never recursively drop fields that the match already moved out.

Preserve each instruction's source `origin` in the metadata and print the pairing in
[`print-concrete.ts`](../../src/concrete-ir/print-concrete.ts). Keep semantic
instructions, results, logical cleanup and evaluation order identical to the verified
input. Physical metadata must not weaken the verifier's existing exact comparison
against semantic IR.

## Independent verification

Extend [`verify-concrete.ts`](../../src/concrete-ir/verify-concrete.ts) to validate
this contract against the semantic program, storage modes, layouts, arm nesting
and control flow. The current verifier compares logical `bind`/`borrow`/`trap`
instructions, case setup/restoration and `lensJoin`, focus `form` and error
`forwarding` directly with the input; it also checks physical layout keys against
`ConcreteLayout.origin` and derives shared storage from `mode: 'shared'` outputs
(including shared aggregates). Preserve those checks and verify new physical fields
separately. Do not establish soundness by rerunning the producer's candidate matcher
or trusting its `eligible` flag.

Check that every token has one valid producer and one dominating, lexically
contained consumer; the producer's input is owned (absent from the verifier's shared
set); the variant is boxed; and constructor, source/result layout and payload layout
ids agree. Reject orphan, duplicate, cross-arm or cross-function references,
unsupported exits, calls with `unwind` (including an empty step list), `uncaught` or
`detached` calls, `try`, `throw`, `trap`, divergent paths, and reuse after
release/consumption. An absent annotation is valid conservative code; a contradictory
annotation is an internal compiler error.

Add malformed-IR tests that corrupt one fact at a time, alongside the unchanged
valid fixture. Include forged shared ownership, wrong constructor/layout,
unboxed input, missing/double consumption, foreign arm/token identity, a may-throw
call with an empty `unwind` list, a detached call, and an exceptional edge inside
the interval. Assert the intended verifier failure, without allowing an unrelated
parsing or setup failure to count as protection.

## Backend work

In [`C lowering`](../../src/backends/c/lower.ts) (now dispatching into
`src/backends/c/lower/`), keep a typed pointer to the selected shell, suppress only
its original shell release (`drop` in `lower/ownership.ts`, where a boxed variant
drops its payload only when `unique_context` holds and then calls `release_context`),
and reuse that pointer at the paired construction (`lowerConstruct` in
`lower/constructs.ts`, which currently calls `allocate_context`). Field extraction,
drops, operand evaluation and ownership of child allocations stay on their existing
paths. Shared target-neutral storage and focus helpers live in `src/backend/storage.ts`,
`lens-storage.ts`, `lens-focus.ts` and `imperative/`; use them rather than
target-local copies. Ownership and construct lowering still live in each backend's
`lower/` modules. Reused results use ordinary later disposal: no extra retained
reference or special destructor.

In [`Go lowering`](../../src/backends/go/lower.ts) (modules under `lower/`; box
allocation is `newBox` in `lower/state.ts`), keep a typed GC-visible pointer and
replace the paired allocation with a payload assignment. Do not introduce `unsafe`,
manual pools, or sharing through snapshots/adapters. Audit whether stale pointer
fields in a shell retain old subtrees across recursion; clear dead payload
references after their fields have been safely moved when needed, without changing
operand values. Record the choice and measure its GC/liveness effect separately.

Direct Wasm is the third concrete-IR consumer and stays target-gated as described in
"Target scope": it gets no reuse metadata until its arena lowering implements the
in-place write and is measured separately.

Provide a compiler-level reuse-on/off control for tests and benchmarks, initially
leaving the new analysis disabled until verification and the C and Go backends pass.
Thread it through `ConcreteCompileOptions` and the concrete-lowering entry used by
the compiler API (`compileOptimizedConcreteProgram` / `lowerConcreteProgram` in
`lower-concrete.ts`, called from `src/compiler-core.ts` and
`src/backend/boundary-compile.ts`); prove it changes the reuse contract and generated
allocation behavior. It is independent of downstream optimization flags such as
`COptions.optimize` and of `LAMINAR_VERIFY_IR`. A public CLI flag is not required
for this work. Enable by default only at the final rollout gate, with target gating
for Wasm.

## Implementation sequence and acceptance

1. **Contract and verifier.** Define the metadata, printer and independently
   rejected malformed examples. Unannotated code remains valid. No backend may
   silently ignore reuse annotations while accepting their claimed behavior; cover
   target gating too (an unsupported target receives no annotation, and a backend
   rejects metadata it does not implement).
2. **Producer and C.** Match the bounded cases, emit metadata only for supported
   targets, wire the on/off control, implement C emission, and validate list and
   tree examples including moved sibling trees and dropped fields. Keep the feature
   off by default during development.
3. **Go and semantic regressions.** Implement pointer reuse and run the same source
   fixtures on the reference evaluator, optimized C and Go. Duplicate a list/tree,
   consume/rebuild one copy and verify both complete results. Test dual-mode owned
   input and shared-input fallback. Check payloads containing owned boxes/vectors.
   Confirm target gating leaves direct Wasm output free of reuse metadata until
   Wasm support exists.
4. **Conservative and resource regressions.** Constructor/layout-changing arms,
   alternate returns, nested branches and may-throw calls (`unwind`, including
   empty step lists), `uncaught`/`detached` calls and `try`/`throw`/`trap` exits keep
   the original path. Run positive and fallback cases with C ASan/UBSan and its
   leak guard. Use deterministic allocation/free measurements from the shared
   counter work where available; source-site assertions alone are not executed
   allocation counts. For a qualifying update, replacement-box allocations should
   fall to zero while initial construction and final disposal remain balanced.
5. **Isolated measurement and rollout.** Run the unchanged owned list/tree sources
   with reuse off/on, identical build flags and batches, interleaved samples and
   retained generated code. Keep borrowed sources as a reference. Update the
   benchmark allocation audit — `bench/mutable-boxes/run.ts` currently asserts that
   owned kernels always allocate, and the README describes that source-site audit —
   to be profile-aware rather than simply disappearing. Publish time/spread,
   allocation coverage and available memory/GC observations, including regressions
   or no gain. Run focused proof/emission tests and the reference/C/Go execution
   corpus with `LAMINAR_EXEC=1` before enabling the feature by default. Record
   existing failures separately rather than presenting them as passes.

Done means the list and fixed-path tree owned rebuilds reuse their shells in C and
Go (the first-implementation targets), independent verification rejects invalid
permissions, fallback programs retain correct cleanup, and an isolated measurement
establishes the actual benefit and lifetime costs. Direct Wasm remains explicitly
gated until its own implementation and measurements exist. Broader reuse is a
separate decision based on that evidence.

## Guarding the optimization

Folded in from the retired
[resource regression plan](../done/optimization-resource-regressions-plan.md), whose own subject, the
older borrowed-reconstruction reuse, no longer exists.

- Get allocation counts from the [allocation counters plan](../done/allocation-counters-plan.md), phase 1.
- Give each safety condition in "First implementation boundary" one program that would misbehave if
  the condition were dropped: a changed constructor or layout, a may-throw call (`unwind`, even
  with no steps), a `try`/`uncaught`/`detached` exit between opening and rebuilding, shared input,
  and an ambiguous rebuild.
- Once the malformed-IR tests exist, remove one guard at a time in a temporary copy of the source and
  confirm that the mapped test fails. Do this by hand before rollout. A general mutation runner is not
  worth building for one optimization.
