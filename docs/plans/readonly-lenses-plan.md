# Read-only lenses

Status: proposed. This changes dual-mode lens syntax and adds a read-only lens capability.

## Is this a good idea?

Yes, in a narrower form than the task sketch suggests.

The real gap is in dual mode. Owned `let mut state` storage can be mutated through a lens, copied
with `dup`, or moved. It has no non-copying way to be observed without granting mutation rights.
Shared values do not solve this: they are copied to become owned and cannot be lensed. A mutable
lens signature also cannot tell a caller that the callee only reads, so `step` and `draw` look the
same even though one must mutate and the other must not.

A read-only lens fills that gap: it borrows owned storage, lets the callee read or copy through it,
cannot mutate or move out of the focus, and cannot escape into a closure. It is a capability
restriction on the existing exclusive borrow, not a new sharing mechanism.

What is **not** worth doing now:

- **Shared read borrows.** Allowing two live read-only lenses into the same place, or reads during
  a write, is a larger aliasing and backend change. The game-loop example does not need it. Keep
  the existing exclusive-borrow rules, so a read-only lens is still one active borrow.
- **Capturing or storing a read-only lens.** Borrowed lenses already cannot be captured, and this
  keeps the guarantee that a read-only lens never outlives its owner.
- **Changing pure mode.** Pure mode has one lens kind and no shared values; its `~` stays mutable.
  Changing 94 pure examples and tests buys none of the dual-mode benefit. Dual mode is a separate
  language, so it can have the cleaner default without splitting pure programs.
- **Promising zero-copy reads everywhere.** `dup(~x)` and scalar reads stay the explicit way to
  obtain values; read-only lenses avoid copying the owner, not every element read.

The alternatives are weaker: mutable lens discipline has no enforcement, `dup` copies and lets
values escape, and getter records are indirect and do not compose with lens projection or pattern
matching. The cost is one capability dimension in the type system and checker, not new runtime
representation. Lowering can erase the capability because read-only code never writes through it.

Terminology: call these **read-only lenses**, not immutable lenses. “Immutable” suggests a value
that can be shared and aliased, which this is not.

## Final syntax (dual mode)

| Spelling | Meaning |
| --- | --- |
| `~A` | read-only borrowed lens; cannot write, replace, or move out |
| `mut ~A` | writable borrowed lens (today's `~A`) |
| `own ~A` | owned, writable lens (today's `mut ~A`) |
| `mut A/B`, `mut =A` | writable borrowed lens with differing endpoints or fixed whole value |
| `own A/B` | owned lens with differing endpoints |

Use `own` rather than `my`: it says what changes (cleanup/ownership moves) and leaves `mut` to
mean writable access. Owned lenses are always writable; there is no read-only owned lens.

The target example is:

```laminar
// laminar: dual
fn step(state: mut ~State) { ... }
fn draw(state: ~State) { ... }

fn loop() {
    let mut state = init()
    while (true) {
        step(~state)
        draw(~state)
    }
}
```

Pure mode keeps its current meaning: `~A` is the writable borrowed lens, and `mut`/`own` on lenses
are dual-only errors. Existing owned-lens spelling in dual mode moves from `mut ~` to `own ~`.

## Semantics

A read-only lens has the read side of its source lens and no write side:

- Reading a scalar, `dup(~x)`, or copying a copyable focus is allowed.
- `x := value`, replacing the whole focus, and moving out of the focus are rejected.
- Field, index, and borrowed-pattern views of a read-only lens are themselves read-only.
- Passing a read-only lens to another read-only parameter is allowed. Passing a writable lens to a
  read-only parameter weakens it at the call; the callee still cannot write.
- Passing a read-only lens to a `mut ~` or `own ~` parameter is rejected. A read-only lens cannot
  be returned as writable.
- A writable lens may return as `~A`; a read-only parameter may only return `~A`.
- Borrow lifetime and cleanup: a plain read-only borrowed lens writes nothing back, so it has no
  write-back effect. A read-only view may not build a computed lens (`~{ ... }`), because the
  producer's cleanup could write through the owner; computed read-only lenses are a follow-up.
- Read-only lenses are same-type only (`A/A`). A type-changing lens `A/B` cannot be weakened to
  read-only in the first version; the caller may need the `B` write side on return.
- Borrowed-lens capture remains rejected (`borrowed-capture`). Read-only lenses cannot be put in a
  closure, task, record, list, or other stored data.
- Building a read-only lens from a shared value remains rejected: shared bindings still cannot be
  lensed. The source must be `let mut` storage or another writable lens parameter.

## Design decisions

1. **Capability, not a new lens representation.** `FlowTy` gains an access flag alongside
   `replaceable` and `owned`: writable or read-only. It is a `Ty`, like the other modes, so it
   unifies, generalizes, instantiates, prints, and round-trips with existing machinery.
2. **Writable values weaken to read-only; not the reverse.** Add a directional compatibility check
   at call arguments, returns, branch joins, and function values. Value position: writable is a
   subtype of read-only. Function position: parameters are contravariant in lens access and
   results are covariant, while ownership stays exact. Symmetric unification stays exact except
   where a boundary explicitly permits weakening.
3. **Read-only propagation is transitive.** The checker's `View` carries access. Projection,
   borrowed destructuring, aliases, constructors, and calls preserve or weaken it. There is no
   operation that creates a writable view from a read-only one.
4. **Read-only builtins preserve capability.** `dup` only needs read access. `fst` and
   `Vector.slice` return a view of their argument, so they must return writable when given a
   writable lens and read-only when given a read-only lens. Give those signatures a shared access
   variable (the same solver mechanism as a lens permission) rather than duplicating builtins.
   `Vector.swapElements` and other mutating builtins require writable.
5. **IR carries the capability; lowering erases it.** The capability belongs in
   `SemanticFlow`/typed IR so the verifier can reject `swap` and `give` through a read-only lens,
   but no backend needs a new runtime representation. A read-only lens lowers as the existing
   borrowed lens pair with the same read/write value type and no write instructions.
6. **Exclusive borrows.** Do not change overlap checks. `draw(~state, ~state)` and simultaneous
   read/write borrows remain rejected in this work.
7. **Dual only.** Pure mode keeps today's syntax and behavior. Mode-specific annotation and
   printing already exist (`linearTypes` in `src/frontend/infer/annotations.ts` and
   `printType`), so use that switch rather than adding a new pragma.

## Implementation phases

### Phase 1: Lens access in the core type model (simple)

Add the access dimension without changing source behavior.

- In `src/core/semantic.ts`, add `writable`/`access` as a `Ty` field on `flow` with constants
  `WRITABLE_LENS` and `READONLY_LENS`. Keep the `flow()` default writable so existing generated
  lenses are unchanged. Update `mapFlow`, `flow` construction, equality/keys, and printers.
- Thread the field through `src/frontend/types.ts`, `elaborated.ts`, `verify-elaboration.ts`,
  `src/typed-ir/typed-ir.ts`, `print-typed.ts`, and `src/published.ts`. Grep every `flow(`
  call and every `tag === 'flow'` site; do not give the new field a default at sites that copy a
  type, or the capability will silently reset.
- Add focused type tests that a writable and read-only lens with the same read/write types are
  distinct but carry through map/generalize/instantiate and print predictably.

Exit: existing tests and dual examples pass; no source syntax has changed.

### Phase 2: Dual-mode lens syntax and corpus migration (complex)

Implement the final spellings and keep the two languages separate.

- Update `src/frontend/laminar.cst`, `ast.ts`, and generated parser files (`bun run
  laminar-parser`; check in both generated outputs). Add an `own` form for owned lenses. In dual
  mode, `~` without `mut` is read-only, `mut ~` is writable borrowed, and `own ~` is owned. In
  pure mode, keep `~` writable and reject `mut`/`own` lens forms as dual-only.
- Update `src/frontend/desugar-plain.ts`, `src/frontend/infer/annotations.ts`, result-type rules,
  and all lens printers. In dual mode, `~A` annotates read-only, `mut ~A` writable borrowed, and
  `own ~A` owned. Borrowed results use the same spelling as parameters instead of today's
  asymmetric `~A`/`mut ~A`.
- Update dual examples and tests from `~` to `mut ~` where they mutate, and from `mut ~` to
  `own ~` where they owned a lens. Pure examples and tests must not change. Update printed-type
  and diagnostic expectations. Functions that only read can use `~` as read-only during migration.
- Remove the old `mut ~` owned-lens meaning from dual annotations and diagnostics; keep the
  ownership semantics themselves unchanged.

Exit: all targeted lens, dual-mode, diagnostics, and example tests pass with the new syntax and
no semantic behavior beyond spelling changed.

### Phase 3: Read-only view checking (complex)

Enforce the capability inside a body.

- Carry access on `Binding`/`View` in `src/frontend/infer/places.ts`, `context.ts`, and
  `src/frontend/infer.ts`. Propagate access through `lensInner`, aliases/computed aliases in
  `visit/let.ts`, borrowed patterns, constructors, and tuple/index refinement.
- Reject assignment through a read-only view (`assign` in `infer.ts`), whole-value movement or
  replacement (`visit/update.ts`), moving an aggregate focus out, and passing a read-only focus as
  an owned or writable argument. Allow `dup(~x)`, scalar reads, and copies of copyable data.
- Reject constructing a computed lens (`aslens`) over a read-only source and reject read-only
  type-changing lens annotations. Reject read-only views of shared or constant values using the
  existing shared-binding messages.
- Add `readonly-lens-write` and `lens-access-mismatch` diagnostics in the checker's error table
  and tests with exact codes. Keep `borrowed-capture` for closure capture.

Exit: new `test/readonly-lenses.test.ts` covers accepted reads, projections, patterns, and copies,
and rejects writes, moves, computed lenses, and closure capture.

### Phase 4: Calls, returns, and function types (complex)

Make read-only lenses compose across function boundaries.

- Implement the one-way compatibility check: writable actuals weaken to read-only expectations; a
  read-only actual cannot satisfy a writable or owned expectation. Apply it at call arguments,
  returns, branch joins, and assignment to annotated function types.
- Implement function-value compatibility with contravariant lens-access parameters and covariant
  lens-access results. Lens ownership remains exact. Update unknown-callee and recursive seeding
  in `infer/places.ts` and call handling in `visit/call.ts`/`infer.ts` so an unresolved access does
  not default to writable and admit a write.
- Check returned lenses by provenance: a returned read-only lens may come from a writable or
  read-only parameter; a returned writable lens may not come from a read-only parameter. Keep the
  existing owned-lens producer rule.
- Update `src/runtime-imports.ts` signatures for `dup`, `fst`, `Vector.slice`, `Vector.size`, and
  mutating vector members so read-only arguments work and returned sub-lenses preserve access.
- Add call-boundary tests: `step`/`draw` game loop, read-only forwarding, writable weakening at a
  call, higher-order callback compatibility, branch joins, and rejection of read-only-to-writable
  calls and returns.

Exit: the full dual-mode checker behavior in the semantics section is covered by tests.

### Phase 5: IR verification and execution (simple)

Confirm the capability is erased safely after checking.

- Add IR verification checks that no `swap`, whole-value replacement, `give`, or mutation of an
  owned-lens place targets a read-only lens, and that read-only parameters never receive a write
  type that differs from their read type.
- Add a small read-only sample to the backend execution tests (reference, direct Wasm, C, Go,
  and TypeScript where the existing lens samples already run). Verify the owner is unchanged and
  the copied values match. No lowering change is expected; fix any backend that assumes every
  borrowed lens writes back or is replaceable.
- Run with `LAMINAR_VERIFY_IR=1` on the focused checker tests.

Exit: focused IR and backend tests pass; read-only samples produce identical output on supported
targets.

### Phase 6: Documentation and examples (simple)

- Update `docs/language-guide.md`, `docs/language-cheatsheet.md`, and platform/boundary notes that
  mention `mut ~` owned lenses. Document the three dual spellings, the exclusive-borrow limit,
  and the no-escape rule.
- Add a small dual read-only example (for example a state update plus a read-only renderer) under
  `examples/` or the guide, and replace mutable lens signatures on read-only helpers in dual
  examples where it clarifies the API.
- Mark this plan's status and move it to `docs/done/` when implemented.

Exit: docs describe the implemented syntax and all examples check with strict mode.

## Not in this work

These are deliberate follow-ups, not missing pieces of the plan:

- shared/multiple simultaneous read-only borrows;
- read-only computed lenses with cleanup;
- read-only lenses over shared or frozen values;
- owned read-only lenses or capturing a read-only lens in a closure;
- user-written capability-polymorphic lens functions (builtins are the exception);
- a pure-mode read-only syntax or default change;
- runtime representations or optimizations unique to read-only lenses.
