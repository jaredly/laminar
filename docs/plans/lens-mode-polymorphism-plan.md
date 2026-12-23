# Lens mode polymorphism

Status: proposed. Task: [lens mode polymorphism](../tasks/lens-mode-polymorphism.md). Follow-up to
[read-only lenses](readonly-lenses-plan.md), whose phases 1 to 6 must land first.

## Goal

One borrowed-lens helper should work for read-only and writable callers, and return a lens with
the caller's access:

```laminar
// laminar: dual
fn first(lens(r) ~(x, y): (a, b)): lens(r) ~a { ~x }

first(~pair) := 5        // `pair` is `let mut`: r is writable
draw(~first(~frozen))    // `frozen` is shared: r is read-only
```

`fst`, `Vector.slice` and indexing (`v[i]`) get signatures of this kind. `r` is chosen at compile
time. There are no runtime tags.

## What the code says today

These facts shaped the design. The prerequisite is in progress on `worktree-readonly-lenses`
(phase 1 is committed as `de5288c3`, phase 2 is uncommitted), so recheck names when starting.

- `replaceable` is already a quantified lens property: `dup` and `[]` take `flow(v, v, s.fresh())`.
  It travels through typed IR as `replaceability`, is passed as an ordinary type argument
  (`$fixed` or `$replaceable`), and is removed by specialization. Lens modes can take the same route.
- `v[i]` is a call to the native `[]`, which returns a lens. It needs a mode-preserving signature
  as much as `fst` does. Neither the task nor the read-only plan mentions this.
- `fst` is type-changing: `(a, b)/(c, b) => a/c`, so `fst(~x) := true` can change a pair's type.
  The task wants a mode variable to be same-type, so both cannot hold for one signature.
- A parameter's mode comes from its pattern mark (`~x`, `mut ~x`, `own ~x`), not from the
  annotation after `:`, which is unified without modes.
- `serializedLensMode` writes an undecided mode as absent, which means writable. A quantified mode
  would silently become `WRITE` there.
- Changing-specialization recursion is rejected, so a recursive call cannot pick another mode.

## Design decisions

1. **Spelling: `lens(r)`**, before a lens type (`lens(r) ~A`, `lens(r) =A`) or a lens parameter
   (`lens(r) ~x`), where `mut` and `own` go. `lens` is already reserved. `mut(r) ~A` is
   rejected because it names a concrete mode and reads as `mut` on a parenthesized type; `~[r] A`
   because `[r]` already starts a union type. `lens(r) A/B` is an error.
2. **Implicitly bound, like type variables.** A top-level definition's signature binds `r` at
   first use. `r` must be on at least one borrowed lens parameter of that definition; one that is
   only in the result, or only inside a callback's type, is `unbound-lens-mode`. One name cannot
   be both a mode and a type variable in a signature. Type declarations and hosted
   declarations cannot use mode variables. A function literal can name its enclosing definition's
   variables but cannot bind new ones, since local functions are not generalized.
3. **Explicit only.** An unannotated `~x` stays read-only. A result with no annotation takes its
   mode from the lens it returns, so `fn first(lens(r) ~(x, y)) { ~x }` is complete. If there is
   also a `::` signature, the parameter mark must use the same variable name as the signature.
4. **Modes are ordered: `WRITE <: r <: READ`.** Inside a body `r` is rigid. A writable lens fits
   where `r` is expected, and an `r` lens fits where read-only is expected; nothing else
   converts. Joining `r` with `WRITE` gives `r`; joining it with `READ` or a different variable
   gives `READ`. `OWN` is outside the order, and a mode variable never becomes `OWN`.
5. **Calls solve bounds; they do not unify.** The read-only plan's helper unifies an unresolved
   mode with the first concrete one it meets. With `pick(lens(r) ~a, lens(r) ~b)`, that binds
   `r = WRITE` from the first argument and then wrongly rejects a read-only second one. Replace it
   with directional bounds:
   - `READ` below a variable makes it `READ`; `WRITE` above it makes it `WRITE`. Either follows
     edges to related variables at once. The other two bounds say nothing.
   - Variables still open when the call ends become `WRITE`. This is always the best choice,
     because a writable result can still weaken. The expected result type never chooses the mode.
   - The answer does not depend on argument order, and no unsolved mode or mode constraint ever
     reaches a scheme.
6. **A body that writes is rejected, not narrowed.** The body rules are exactly those for
   read-only lenses, so every "may this view write?" check has one answer for `READ` and `r`.
   Only the diagnostic differs: it suggests `mut ~`. There is no constraint syntax to print.
7. **Function values are instantiated where they are used.** Passing `fst` to a callback, or
   storing it at a typed position, solves its mode there using contravariant parameters and covariant
   results. `let f = fst` with no expected type settles to `WRITE` at the binding, not at first
   use. There are no higher-rank modes.
8. **Recursion is monomorphic in modes.** Within a recursion group, a call to a polymorphic member
   uses that member's own `r`. Passing it a read-only lens is an error that says so.
9. **Dual-mode `fst` becomes same-type.** `builtinTypes(linearTypes)` already builds a table per
   language, so pure mode keeps the type-changing signature. Dual code that needs a type change
   writes a `mut ~` helper. The alternative is to let `lens(r) A/B` exist and force `B = A` when
   `r` is `READ`. That is sound and keeps one signature, but adds a conditional rule to every
   printed type and to body checking. **Revisit this if
   [simpler pure mode](simpler-pure-mode-plan.md) lands first**: pure would then use dual's
   table, and existing pure tests rely on `fst(~x) := true`.
10. **Carry the variable through typed IR; remove it at specialization.** `SemanticFlow.lensMode`
    may also be a type variable, and an instance passes `$read-lens` or `$write-lens` as its
    argument. The scheme lists which parameters are modes, because an unsolved type argument
    defaults to unit and an unsolved mode must default to `WRITE`.
11. **Generic TypeScript needs one lens interface.** That emitter does not specialize, so one
    emitted body serves both modes. A read-only lens, including a shared-backed one, must
    therefore have the same runtime shape as a writable one there, with a writer that is never
    called. The reference evaluator has the same requirement.

## Before starting

Check these against the landed read-only work, and update this plan if one does not hold:

- A function with a `~` parameter has one body for both `mut`-backed and shared-backed callers.
  A mode-polymorphic body relies on the same property.
- `READ` is still canonical (write type is the read type, and fixed) and `flow()` still enforces it.
- How indexing through a read-only lens was made read-only. Phase 3 replaces any special case.

## Implementation phases

### Phase 1: Mode variables in the solver and schemes (complex)

- Add mode metas and mode rigids to `Solver` in `src/frontend/types.ts`. Unifying one with a value
  type, or with `OWN_LENS`, is an error, not a binding.
- Implement the bounds of decision 5 in the compatibility helper, including function-value
  variance, and the join of decision 4. Compare modes before `replaceable`: once a mode is `READ`,
  write types and replaceability follow from it and must not cause a mismatch.
- Settle a call's open modes after all its arguments and before its result is used
  (`settleLenses` in `src/frontend/infer/visit/call.ts`), and a binding's when it is made.
- Add `lensModes?: number[]` to `Scheme`, beside `rows`. Instantiation makes fresh mode metas,
  or rigids for a rigid instance.
- Unit tests on hand-built schemes: both argument orders of `pick`, joins, callbacks in both
  directions, defaulting to `WRITE`, rejecting `OWN`, and canonical `READ` after instantiation.

Exit: solver tests pass; no source program or builtin uses a mode variable.

### Phase 2: Typed IR and specialization (complex)

- Allow a variable in `SemanticFlow.lensMode`, and make `serializedLensMode` fail on an undecided
  mode instead of omitting it. Update `ElaborationBuilder` (`elaborated.ts`), `importScheme`
  (`src/core/ir-scheme.ts`), `mapSemanticFlow`, `flowKey` and `typeKey`, the typed printer, and
  `src/runtime/fingerprint.ts`. Audit every reader of `replaceability` and `lensMode`; for example,
  `sound` in `unit-check.ts` lists the keys that do not hold value types.
- Carry `lensModes` on `IRScheme`. In `specialize.ts`, substitute modes, re-canonicalize `READ`,
  and default a missing or unsolved mode to `WRITE`, including for roots (`withEmptyNeeds` is the
  model). Reject a mode argument that is not `READ` or `WRITE`.
- Verify: an abstract lens is never written, emptied or given away; no mode variable remains in
  concrete IR; specialized `READ` bodies pass the read-only checks.
- Make generic execution (reference and TypeScript) meet decision 11.
- Bump `ITEM_CODEC_VERSION`.

Exit: a hand-built polymorphic scheme elaborates, specializes to both modes, and passes with
`LAMINAR_VERIFY_IR=1`. Output of existing programs is unchanged.

### Phase 3: Mode-preserving builtins (simple)

- In `src/runtime-imports.ts`, let a signature depend on the language. In dual mode:
  - `fst`: `(lens(r) ~(a, b)) => lens(r) ~a`
  - `[]`: `(Int, lens(r) ~Vector(a)) => lens(r) ~a`
  - `Vector.slice`: `(Int, Int, lens(r) ~Vector(a)) => lens(r) =Vector(a)`
- Keep the quantified `replaceable` on the vector parameters of `[]` and `slice`, so slices can
  still be indexed and sliced again. Pure signatures do not change. `swapElements` stays `mut ~`.
- Remove any special case that made indexing a read-only lens work.
- Tests: each builtin on `mut`, read-only and shared sources; writing through a read-only
  result is rejected; `fst` passed to a callback; pure `fst(~x) := true` still works. Run the
  shared-source cases on every backend that supports shared lenses.

Exit: read-only code can use all three builtins, and writable uses compile as before.

### Phase 4: Syntax and printing (simple)

- Add `lens(r)` to `Type` and `FnArg` in `src/frontend/laminar.cst`, including parameters with a
  type annotation. Extend `access` on the lens type and the parameter mark in `ast.ts`. Run
  `bun run laminar-parser` and check in both generated files. The existing `{ lens x <- e }` form
  must still parse.
- Report `lens(r)` in pure mode as `dual-only`, and on anything but a same-type lens as a syntax
  or annotation error.
- Print mode variables as `lens(r)`, naming them from `r` and skipping names that type variables
  use. Cover `printType`, hover, and published signatures (`src/published.ts`).
- Parser tests for parameters, results, `::` signatures, function types, applied types
  (`lens(r) ~Vector(a)`) and effect suffixes. Test that printed builtin signatures parse again.

Exit: the syntax parses and prints. Annotation reports a clear "not supported yet" error until
phase 5.

### Phase 5: Scoping and polymorphic bodies (complex)

- Resolve mode names in `AnnotationResolver` (`src/frontend/infer/annotations.ts`) with their own
  scope beside type variables, following decisions 2 and 3. Count `lens(r)` as a borrow when
  deciding whether a lens result is borrowed or owned.
- Give a `lens(r)` parameter a rigid mode in `parameterLensMode`, `checkParameters` and recursion
  seeding (`seedOwnership`). Generalize it with the definition.
- Make write, replace, move-out, computed-lens and writable-argument checks treat `r` as
  read-only. Carry it through projections, borrowed patterns, aliases, branches and returns.
- Set the result's mode from where the returned lens came from, then check it against the
  annotation: an `r` result may come from an `r` or `WRITE` lens, never from `READ` or another
  variable.
- Add diagnostics: `lens-mode-write` (writing through `r`; suggests `mut ~`), `unbound-lens-mode`,
  and `lens-mode-kind` (a name used as both kinds). Extend `lens-access-mismatch` to name the
  read-only argument that made a result read-only.
- New `test/lens-mode-polymorphism.test.ts`: `first` agrees with `fst` on all three sources; two
  parameters sharing `r`; two different variables; branch joins; forwarding between polymorphic
  helpers; function values; recursion; type variables and `where` bounds beside `r`; imports
  across modules; and each rejection with its exact code.

Exit: every "Done when" item in the task is covered by a test.

### Phase 6: Backend samples, docs and examples (simple)

- Add one sample that uses a polymorphic helper at both modes to the existing lens samples for
  reference, TypeScript, C, Go and direct Wasm. Compare output across targets.
- Add an entry in `test/diagnostics/codes/` for each new code.
- Document `lens(r)`, with the order of modes and the no-write rule, in `docs/language-guide.md`
  and the cheatsheet. Replace the advice to avoid `fst` and `slice` in read-only code, and note
  dual `fst` is same-type.
- Replace duplicated read-only and writable helpers in examples, if there are any. Move this plan
  to `docs/done/`.

Exit: samples agree on all targets, and examples check in strict mode.

## Not in this work

- `OWN` polymorphism, type-changing polymorphic lenses, and mode variables in pure mode.
- Mode parameters on type declarations, higher-rank modes, and inferring mode variables.
- Mode variables in platform or hosted signatures.
- Narrowing which inputs a returned lens keeps borrowed. That is
  [return borrow annotations](return-borrow-annotations-plan.md); a `borrows` clause and `lens(r)`
  can sit on the same result without affecting each other.
