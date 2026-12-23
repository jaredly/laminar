# Read-only lenses

Status: implemented. This changed dual-mode lens syntax and added a read-only lens capability.
Follow-up task (not in this work): [lens mode polymorphism](../tasks/lens-mode-polymorphism.md).

## Is this a good idea?

Yes, in a narrower form than the task sketch suggests.

The real gap is in dual mode. Owned `let mut state` storage can be mutated through a lens, copied
with `dup`, or moved. It has no non-copying way to be observed without granting mutation rights.
Shared values are already immutable and cheap to pass, but they cannot be used through lens-based
APIs (indexing, projection, or a lens-taking helper), so a reader over mutable state and a reader
over frozen state do not share one signature today. A mutable lens signature also cannot tell a
caller that the callee only reads, so `step` and `draw` look the same even though one must mutate
and the other must not.

A read-only lens fills that gap: it borrows mutable or shared immutable storage, lets the callee
read or copy through it, cannot mutate or move out of the focus, and cannot escape into a closure.
It can cover both sources with one type: a read-only lens over a shared value needs no exclusive
loan because the source can never be written, while one over `mut` storage keeps the existing
exclusive-borrow rule.

What is **not** worth doing now:

- **Shared read borrows of mutable storage.** Allowing two live read-only lenses into the same
  `mut` place, or reads during a write, is a larger aliasing and backend change. Multiple
  read-only views of a genuinely shared immutable value are safe and in scope; multiple views of
  mutable storage are not.
- **Capturing or storing a read-only lens.** Borrowed lenses already cannot be captured, and this
  keeps the guarantee that a read-only lens never outlives its owner.
- **Changing pure mode.** Pure mode has one lens kind and no shared values; its `~` stays mutable.
  Changing 94 pure examples and tests buys none of the dual-mode benefit. Dual mode is a separate
  language, so it can have the cleaner default without splitting pure programs.
- **Capability-polymorphic lens functions.** Do not infer or quantify lens modes (`fst` returning
  writable for writable input and read-only for read-only input). The cost and the reason to defer
  are in design decision 4.
- **Promising zero-copy reads everywhere.** `dup(~x)` stays the explicit way to obtain values,
  scalars included; read-only lenses avoid copying the owner, not every element read.

The alternatives are weaker: mutable lens discipline has no enforcement, `dup` copies and lets
values escape, and getter records are indirect and do not compose with lens projection or pattern
matching. The cost is one lens-mode dimension in the type system and checker, plus shared-source
lowering; read-only code has no runtime capability test. Lowering can erase the capability because
read-only code never writes through it.

Terminology: call these **read-only lenses**, not immutable lenses. “Immutable” suggests a value
that can be shared and aliased, which this is not.

## Final syntax (dual mode)

| Spelling | Meaning |
| --- | --- |
| `~A` | read-only borrowed lens from `mut` or shared storage; cannot write, replace, or move out |
| `mut ~A` | writable borrowed lens (today's `~A`), from `mut` storage only |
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

Pure mode keeps its current meaning: `~A` is the writable borrowed lens, and `own` on lenses is a
dual-only error. A pure-mode type annotation `mut ~A` still means an owned lens (`examples/flow.lm`
uses it), and `mut` on a lens parameter is a dual-only error. Existing owned-lens spelling in dual
mode moves from `mut ~` to `own ~`.

## Semantics

A read-only lens has the read side of its source lens and no write side:

- Reading is explicit: `dup(~x)` copies the focus, scalars included. A bare `x` or `x.n` is a
  move, as it is through a writable lens, so it is rejected (decided after Phase 3; allowing
  bare scalar reads would be a wider change to both kinds of lens).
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
- Source: a read-only lens may be made from `let mut` storage, another read-only or writable lens
  parameter, or a shared immutable binding. Writable and owned lenses still require `mut`-backed
  storage. A read-only lens from a shared value opens no exclusive loan and may coexist with other
  read-only views of that value; one from `mut` storage still uses the existing exclusive borrow.
- Reading a shared-backed read-only lens returns what reading shared storage already yields:
  repeated reads and copies do not consume or empty the source.

## Design decisions

1. **One ternary lens mode, not two independent flags.** Replace the current `owned` field
   (`OWNED_LENS`/`BORROWED_LENS`) with a single `lensMode` field whose values are `READ`, `WRITE`,
   and `OWN`. This makes `read-only + owned` unrepresentable instead of adding a separate access
   flag that can disagree with ownership. In canonical `READ` mode the write type is the read type
   and `replaceable` is fixed; `replaceable` remains meaningful only for `WRITE` and `OWN`. Like
   the existing mode fields, `lensMode` is a `Ty` so it unifies, generalizes, instantiates,
   prints, and round-trips with existing machinery.
2. **Compatibility is compile-time only; writable weakens to read-only, not the reverse.** Add a
   directional check during checking/elaboration at call arguments, returns, branch joins, and
   function values. Value position: writable is a subtype of read-only. Function position:
   parameters are contravariant in lens mode and results are covariant, while ownership stays
   exact. This is a static type-checking rule; it emits no runtime tag or capability test.
   Symmetric unification stays exact except where a boundary explicitly permits weakening.
3. **Read-only propagation is transitive.** The checker's `View` carries lens mode and whether its
   source is `mut` or shared. Projection, borrowed destructuring, aliases, constructors, and calls
   preserve or weaken read-only mode. There is no operation that creates a writable view from a
   read-only one. Shared-backed read-only views require no exclusive loan; mut-backed ones keep
   the existing loan rules.
4. **No capability polymorphism.** Every function type has one concrete lens mode per lens
   position, as owned lenses already do. Do not quantify lens mode or infer it from the body.
   `dup`, `Vector.size`, and other value-returning readers take a read-only lens, so writable
   arguments weaken into them. Lens-returning builtins stay concrete: `fst` and `Vector.slice`
   remain writable, and read-only code projects fields/indexes and destructures pairs directly
   instead. A user helper that returns a sub-lens has a read-only version and, if needed, a
   separate writable version. Quantifying lens mode would touch solver generalization, function
   variance, and diagnostic defaults, and would recreate the ownership-polymorphism problem that
   owned lenses deliberately avoided; the benefit is only avoiding duplicated helpers and two
   builtin signatures. Revisit only if read-only lens-returning helpers prove common; the
   follow-up [task](../tasks/lens-mode-polymorphism.md) tracks that work. To keep that future path
   open, `lensMode` stays a solver `Ty` and the compatibility helper must accept unresolved mode
   metas by unifying them before applying the concrete directional check.
5. **IR carries the mode; lowering erases it for mut-backed lenses.** The mode belongs in
   `SemanticFlow`/typed IR so the verifier can reject `swap` and `give` through a read-only lens.
   A mut-backed read-only lens lowers as the existing borrowed lens pair with the same
   read/write type and no write instructions, needing no new runtime representation. Shared-backed
   read-only lenses need a read-only lens shape over shared storage with no writeback or restore;
   that is a separate lowering phase.
6. **Exclusive borrows for mutable storage.** Do not change overlap checks for `mut` storage.
   `draw(~state, ~state)` and simultaneous read/write borrows remain rejected. Read-only views of
   a shared immutable value do not conflict because the value cannot be written.
7. **Dual only.** Pure mode keeps today's syntax and behavior. Mode-specific annotation and
   printing already exist (`linearTypes` in `src/frontend/infer/annotations.ts` and
   `printType`), so use that switch rather than adding a new pragma.

## Implementation phases

### Phase 1: One ternary lens mode in the core type model (simple) ✅ complete

Replace the two-valued ownership field with one coherent lens mode, without changing source
behavior.

- In `src/core/semantic.ts`, replace the lens `owned` field
  (`OWNED_LENS`/`BORROWED_LENS`) with a `lensMode` `Ty` field and three constants: `READ_LENS`,
  `WRITE_LENS`, and `OWN_LENS`. Existing generated lenses use `WRITE_LENS`; owned lens sites use
  `OWN_LENS`. Canonicalize `READ_LENS` to write===read and fixed replaceability so read-only and
  owned states cannot be combined incoherently. Update `mapFlow`, `flow` construction,
  equality/keys, `lensOwnership` callers, and printers.
- Thread the field through `src/frontend/types.ts`, `elaborated.ts`, `verify-elaboration.ts`,
  `src/typed-ir/typed-ir.ts`, `print-typed.ts`, and `src/published.ts`. Grep every `flow(`
  call and every `tag === 'flow'` site; do not let a copied type silently reset to write mode.
- Add focused type tests that read, write, and owned modes are distinct, carry through
  map/generalize/instantiate, and print predictably.

Exit: existing tests and dual examples pass; no source syntax has changed.

### Phase 2: Dual-mode lens syntax and corpus migration (complex) ✅ complete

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

Implementation notes:

- The AST keeps the spelling: a lens `Type` has `access?: 'mut' | 'own'` and a lens `FnArg` has
  `mut`/`own`. The dual-mode desugar turns a lens parameter into `lensMode?: 'read' | 'own'`
  (absent is a writable borrow); `src/frontend/infer/lens-mode.ts` maps spellings to modes.
- `own` is not a reserved word: it is a keyword only where a type or a parameter starts with it
  and a lens follows, so identifiers named `own` still work.
- Pure mode keeps its older spelling exactly, because pure programs must not change: `~A` is
  writable and a type written `mut ~A` is still an owned lens (`examples/flow.lm` uses it).
  Only `own` is a dual-only error there, as is `mut ~x` on a parameter, which already was.
- Interim compatibility is `lensArgument` in `lens-mode.ts`, used by direct calls: a lens
  argument passed to a parameter that is already known to be read-only weakens to read-only.
  Phase 4 replaces it with the directional rule. Not yet enforced: a read-only lens may still
  go to a writable or owned parameter, and reads of a read-only parameter are unchecked in the
  body (Phase 3); returns, branch joins and function values are exact (Phase 4).

### Phase 3: Read-only view checking for mutable storage (complex) ✅ complete

Enforce read-only mode inside a body.

- Carry lens mode and source kind on `Binding`/`View` in `src/frontend/infer/places.ts`,
  `context.ts`, and `src/frontend/infer.ts`. Propagate read-only mode through `lensInner`,
  aliases/computed aliases in `visit/let.ts`, borrowed patterns, constructors, and tuple/index
  refinement.
- Reject assignment through a read-only view (`assign` in `infer.ts`), whole-value movement or
  replacement (`visit/update.ts`), moving an aggregate focus out, and passing a read-only focus as
  an owned or writable argument. Allow `dup(~x)`, including of scalars.
- Reject constructing a computed lens (`aslens`) over a read-only source and reject read-only
  type-changing lens annotations.
- Add `readonly-lens-write` and `lens-access-mismatch` diagnostics in the checker's error table
  and tests with exact codes. Keep `borrowed-capture` for closure capture.

Exit: new `test/readonly-lenses.test.ts` covers accepted reads, projections, patterns, and copies,
and rejects writes, moves, computed lenses, and closure capture.

Implementation notes:

- Read-only is a property of the `Root` (`Root.readOnly`, set by `lensParameter` for a `~A`
  parameter), so every alias, projection, destructured name and borrowed-match view of it is
  read-only without being tracked one by one. `View.readOnly` says the same of a view, and
  `lens()` derives it from the targets or from a call result of read mode. Its `source` is
  `'either'` for a parameter; `'mut'`/`'shared'` are for Phase 5.
- Moves are refused in `PlaceEnvironment.consume`/`vacate`; `:=` in `assign`; a read-only lens
  to a writable or owned parameter in `call.ts` (`lens-access-mismatch`); a writable result from
  a read-only parameter in `checkLensBody`. A closure that captures one is `borrowed-capture`.
- `dup`, `Vector.size` and `v[i]` keep their writable signatures (flipping `size`/`dup` would
  break callbacks of unknown mode such as `apply(Vector.size, ~s)` before Phase 4's function-value
  rule). `call.ts` lets a read-only lens through to those three native imports instead (`readers`),
  and the view `v[i]` gives is read-only because its target is. Phase 4 should flip the signatures
  and delete `readers`.

### Phase 4: Calls, returns, and function types (complex) ✅ complete

Make read-only lenses compose across function boundaries, with concrete modes only.

- Implement the compile-time one-way compatibility check: writable actuals weaken to read-only
  expectations; a read-only actual cannot satisfy a writable or owned expectation. Apply it at
  call arguments, returns, branch joins, and assignment to annotated function types. Do not add
  runtime tags or capability checks.
- Implement function-value compatibility with contravariant lens-mode parameters and covariant
  lens-mode results. Lens ownership remains exact. Update unknown-callee and recursive seeding in
  `infer/places.ts` and call handling in `visit/call.ts`/`infer.ts` so an unresolved mode does not
  default to writable and admit a write.
- Check returned lenses by provenance: a returned read-only lens may come from a writable or
  read-only parameter; a returned writable lens may not come from a read-only parameter. Keep the
  existing owned-lens producer rule.
- Keep every lens mode concrete; no mode variables and no mode inference. Update
  `src/runtime-imports.ts` signatures so value-returning readers (`dup`, `Vector.size`) take
  read-only lenses, while `fst`, `Vector.slice`, and `Vector.swapElements` stay writable.
  Document that read-only code uses direct field/index projection and destructuring instead of
  `fst`/`slice`.
- Keep the compatibility helper written against `lensMode` as a `Ty`: if either side is an
  unresolved meta, unify it; apply the one-way writable-to-read-only rule only to concrete modes.
  This keeps the follow-up [mode-polymorphism task](../tasks/lens-mode-polymorphism.md) additive,
  without exposing a mode variable in source yet.
- Add call-boundary tests: `step`/`draw` game loop, read-only forwarding, writable weakening at a
  call, higher-order callback compatibility, branch joins, and rejection of read-only-to-writable
  calls and returns.

Exit: the dual-mode checker behavior in the semantics section is covered by tests.

Implementation notes:

- The rule is `lensFits` in `src/core/semantic.ts`. The checker applies it in `lens-mode.ts`
  (`lensArgument` for a direct call, `openLens` for a function value) and in `checkLensBody`; the
  verifier applies it in `ownershipFits`.
- Function values follow the plain-ownership conversion: `Inferencer.convert` leaves a lens
  position that may weaken open, with what it was as its default, and settles it when the item is
  done. A call settles the callee first, so a function is called as what it is. Containers of
  functions still match exactly, and a type-changing lens never becomes read-only. An owned mode
  cannot fill an open one.
- An unknown callee takes a read-only argument read-only, and a writable one writably. What it
  gives is read-only if all it borrows is. So `h(~w) + h(~r)` with an unannotated `h` is refused,
  though `h(~r) + h(~w)` checks; annotating `h` as `(~A) => B` allows both.
- A borrowed result has the mode its annotation or signature says, and otherwise the old default.
  In dual mode a lens annotation has to agree with the parameter or result it is on.
- `v[i]` is the one import that takes a read-only lens by exception (`picksPart`); `dup` and
  `Vector.size` have read-only signatures, in pure mode too, where nothing prints or checks
  differently.
- `typeKey` no longer tells function types apart by lens access or replaceability, since compiled
  code does not depend on them; `ownershipKey` does. A read-only lens of a union may be scattered
  or thin, so where both can reach one place (a branch, an indirect call) it is made thin.
- Hosted operations still cannot take a `~A` parameter (`referenceBorrow` wants a replaceable lens).

### Phase 5: Shared values as read-only lens sources (complex) ✅ complete

Let a read-only lens view immutable shared storage, with no exclusive loan.

- Allow creating `~` from a shared binding (`let view = ~shared`, passing `~shared` to a read-only
  parameter). Keep rejecting writable/owned lens creation from shared storage. Read-only views of
  a shared value do not open loans and may overlap; views of `mut` storage still follow the
  exclusive rules. A read-only parameter type accepts both sources.
- Carry the source kind through views, patterns, and calls so reads return shared semantics for a
  shared-backed lens and normal copy/consume rules for a mut-backed one. A shared-backed
  read-only lens cannot be written regardless of view.
- Extend elaborated IR for a read-only lens over a shared root: no writeback, release, or restore
  is required, and the shared owner stays live for the borrow. Update lowering for shared
  references in the affected backends (start with reference/TS/Go, then C/direct Wasm) so
  indexing/projection through the lens does not copy the whole shared value.
- Add tests for shared record/vector views, multiple simultaneous read-only views of one shared
  value, passing shared and `mut` state to the same `draw(~state)` function, and rejection of
  writable/owned lenses over shared values.

Exit: shared-backed read-only lenses check and execute on the backends that support shared values,
with multiple views allowed and no mutation.

Implementation notes:

- **One layout, and no write-back.** A shared-backed lens is passed exactly as a `mut`-backed one,
  so `typeKey` stays as it is and a `~` function called as `mut ~` needs no adapter. What makes
  that safe is that nothing is put back through any read-only lens, whatever it is of: not by a
  `~A` parameter, a lens result, a choice of lenses, a borrowed match or an adapter between lens
  layouts. A lens producer's own restoration still runs. Telling the two apart in the layout would
  have needed a second copy of every reader, or a wrapper wherever one is weakened.
- **What is only read** is worked out by `readOnlyLenses` (`src/typed-ir/read-only.ts`) from two
  facts: which parameters are `~A`, and `IRUnit.shared` (from `Elaboration.shared`), the places of
  shared values that a lens was written of. C, Go and TypeScript ask it; direct Wasm never wrote
  back. The reference evaluator does not: there, replacing through a read-only lens is an error,
  so running a program checks the rule. `shared` is absent where no lens of a shared value is
  written, so what other programs compile to changes only in the bodies of `~A` functions.
- **Nothing is borrowed.** The desugar marks a lens of a plain binding (`Id.shared`), and the
  checker then sets `Root.shared`. Such a place opens no loan, its lenses may overlap, and a
  borrowed match does not empty it. `let view = ~s` is another name for the place, with no `borrow`
  in the IR. A focus that stands only on shared places is shared too. A lens that may be of `mut`
  storage is not, nor is a `~A` parameter, so both keep the exclusive rule.
- **Constants** are sources. `~config` is a lens of a plain binding of its value, made by name
  resolution (`impls.ts`). Reading a field by value straight from one (`config.a`) is still refused.
- **Diagnostics.** A writable use of a shared value stays `plain-lens`, and of a constant
  `constant-place`, through an alias or a match too, since the fix is at that binding.
  `lens-access-mismatch` would say to change a parameter. Moving out of a view is
  `readonly-lens-write`, and capturing one `borrowed-capture`.
- `dup(~s)` and `!s` of a plain binding are now allowed, and mean `dup(s)`.
- Top-level fields are lent by a pointer into the holder's own copy of the record's header, as for
  `mut` storage; elements, boxes and strings are not copied and no reference count changes.
- Direct Wasm took an error it had caught for one thrown by the handler's first call; fixed here.

### Phase 6: IR verification and execution (simple) ✅ complete

Confirm the lens mode is erased safely after checking.

- Add IR verification checks that no `swap`, whole-value replacement, `give`, or mutation of an
  owned-lens place targets a read-only lens, that read-only parameters never receive a write type
  that differs from their read type, and that shared-backed lenses do not emit writeback or
  restore.
- Add a small read-only sample to the backend execution tests (reference, direct Wasm, C, Go,
  and TypeScript where the existing lens samples already run). Verify the owner is unchanged and
  the copied values match. No lowering change is expected; fix any backend that assumes every
  borrowed lens writes back or is replaceable.
- Run with `LAMINAR_VERIFY_IR=1` on the focused checker tests.

Exit: focused IR and backend tests pass; read-only samples produce identical output on supported
targets.

Implementation notes:

- `verifyCall` refuses a read-only lens (`reading.lenses`, or a lens typed `read`) passed to a
  parameter that is not `~A`, in `checksOwnership` programs only. The exemption is `v[i]`
  (`INDEX_DEFINITION`, by `global` or direct `native`). In practice the earlier key check usually
  reports `Value/lens type mismatch` first, since a read-only lens is non-replaceable and a
  writable position is not; the new message is what a fixed writable position gets.
- `give` refuses a read-only lens as the moved value or as the loan it moves; `swap` also checks
  the lens's own type. A computed lens (`aslens`) typed `read` is refused. A read-only type must
  write what it reads and be fixed (`validFlow`, as `verifyElaboration` does).
- Not added: a check that a computed loan of a read-only lens writes nothing back. Its release
  still runs the producer's restoration, which `write` checks as equal-only for shared places.
- Known gap: the IR types a lens of a shared place, or the result of `v[i]` on a read-only lens,
  as a plain writable lens (no `lensMode`). Protection depends on `readOnlyLenses`, not the type.
  Fixing it means the checker's elaborated type, not the verifier, so it is left for later.
- Execution: no new samples. `test/shared-lenses.test.ts` (`accepted`) runs read-only programs
  that check owners are unchanged and copies match on reference, TS, direct Wasm, C and Go.
  `test/readonly-lens-functions.test.ts` covers function boundaries on the same backends.

### Phase 7: Documentation and examples (simple) ✅ complete

- Update `docs/language-guide.md`, `docs/language-cheatsheet.md`, and platform/boundary notes that
  mention `mut ~` owned lenses. Document the three dual spellings, the exclusive-borrow limit,
  and the no-escape rule.
- Add a small dual read-only example (for example a state update plus a read-only renderer) under
  `examples/` or the guide, and replace mutable lens signatures on read-only helpers in dual
  examples where it clarifies the API.
- Mark this plan's status and move it to `docs/done/` when implemented.

Exit: docs describe the implemented syntax and all examples check with strict mode.

Implementation notes:

- The docs that changed are the language guide and cheatsheet, the platform author guide (hosted
  borrows are `mut ~T`, owned lenses `own ~x`), the linear IR and backend matrix, `host-bindings-api`,
  and the built-in module notes. `docs/owned-lenses.md` does not exist; the owned-lens reference is
  the language guide. Historical notes and `docs/done/` were not rewritten.
- `examples/readonly-lenses.lm` is the dual example. It names `laminar:default` in its header
  (explicit, so the reference target accepts it, and the test helpers can run it), and prints
  through `Console.print`. It prints the same lines on reference, TypeScript, C, Go and Wasm.
  `test/examples.test.ts` checks its TypeScript output.
- Dual examples: `guess-my-number`'s `nextGuess` takes `~` now, since it only reads. The
  `server*` examples say `own ~` in the comment on their owned lens. The other `mut ~` parameters
  write, or are hosted-operation borrows, which must stay writable.
- Hosted operations cannot take a read-only `~T`: `referenceBorrow` admits only a replaceable
  call-scoped borrow, so `mut ~T` is the spelling. The platform examples already use `mut ~`. A read-only resource borrow (`~Canvas`) still
  emits.
- `~pair.0` on a tuple is not a projection in either mode, so read-only code destructures a pair.
  This is not a change from before this plan.

## Not in this work

These are deliberate follow-ups, not missing pieces of the plan:

- multiple simultaneous read-only borrows of the same `mut` storage;
- read-only computed lenses with cleanup;
- owned read-only lenses or capturing a read-only lens in a closure (including shared-backed
  views, which could safely retain a shared reference, but are kept non-escaping for now);
- capability-polymorphic lens functions, including mode-preserving `fst`/`Vector.slice` (see
  design decision 4 and the [follow-up task](../tasks/lens-mode-polymorphism.md));
- a pure-mode read-only syntax or default change;
- runtime capability tags or optimizations unique to read-only lenses.
