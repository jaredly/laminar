# Shared instruction-lowering bookkeeping (phase 8 of the shared backend core)

Status: complete. Phases 1 to 8 landed; the parent plan's phase 8 is marked done. Follows the
audit recorded under phase 8 of [shared-backend-core](../plans/shared-backend-core.md); read its "Audit result" bullets first, they hold
the per-unit hook counts and the "Kept per target" list. Only the units that passed the stop
rule are in scope. The instruction handlers (`lowerCall`, `lowerConstruct`, `lowerClosure`,
`lowerBranch`, `adapt`, `closureLens`, `leave`, `open`, `bind`, `emitMatch`, `matches`,
`literal`, `simpleNative`) stay per target and must not be touched here.

Files: `src/backends/{c,go}/lower/{calls,constructs,closures,matches,projections,function}.ts`
and the `block` walk and frame in `src/backends/{c,go}/lower.ts`. The new shared modules are
`src/backend/lens-focus.ts`, `src/backend/lens-joins.ts`, `src/backend/lens-forward.ts` and
`src/backend/lowering-frame.ts`. They build on `variantPointers` in
`src/backend/lens-storage.ts`, on `Storage`, `Data`, `Cell` and `View` in
`src/backend/storage.ts`, and on `Expr` and `Statement` in `src/backend/imperative/`.

Estimated saving: about 320 lines come out of each target (about 100 for storage joins and
lens-map bookkeeping, 60 for storage identity and focus write-back, 65 for the forwarding
trial, 90 for the frame, 5 for the `variantPointers` sites), against about 270 shared lines
and about 60 of per-target wiring: roughly 350 lines net over both targets. These are
estimates; each phase records the measured sizes when it lands.

## Design decisions

- **The units are bookkeeping, not handlers.** What passes is code that decides what
  storage a lens or a join denotes, with at most three one-line spelling hooks. Do not add a
  dialect to a handler to make it fit; if a phase needs a fourth hook, or a cast to build a
  target `Leaf`, drop that unit and record it as kept in the parent plan (`incoming` in phase 7
  is the precedent).
- **Generic over the leaf, never building one.** Shared code is generic over
  `L extends { layout: string; address?: Expr; heap?: boolean }` and only reads, compares and
  rearranges `Data<L>`. Any step that must create a leaf (`nothing`, a joined variable) is a
  hook that returns a `Data<L>`, so no cast is needed. Do not widen either target's `Leaf`.
- **Hooks are closures the target already has.** `phi`, `nothing`, `through`, `store`,
  `dot`, the `lens` literal and the trial flush are existing one-line closures wrapped in a
  small `*Dialect` object per module. A module takes its dialect as an argument; there is no
  global registry. `LensDialect` in `lens-storage.ts` is reused where `dot` and `store` are
  enough (focus write-back).
- **Predicates are parameters, not hooks.** The three storage-join early-return rules
  (agree and equal; agree and either more than one path or equal; those or a heap leaf) and
  the error message are passed per call site as data. They are the same in both targets, so
  they are not dialect.
- **Go first, then C, where a unit changes structure.** Joins, lens-map bookkeeping and the
  forwarding trial touch control flow with different per-target orderings, so each has a Go
  phase and a C phase. Pure moves of identical text (identity predicates, frame helpers,
  `variantPointers` sites) land as one phase with a Go commit and then a C commit.
- **Clean design over output stability, but these are pure moves.** No emitted text changes
  in either target. Any diff is a bug, not an improvement to explain. If a C diff is
  unavoidable (the phase 4 join predicate in C is the one place it could happen), the commit
  message says what changed and why.
- **No new `Statement` or `Leaf` type.** Both targets already use the shared
  `Statement` from `src/backend/imperative/statements.ts` through their `syntax.ts`; the
  shared modules import that one.
- **`context.ts` loses the entries.** Each target's `LowerContext` and `FunctionContext`
  stop carrying the moved helpers where only these families used them; consumers call the
  shared function through a one-line wrapper that binds the target's `layout`, `storage` and
  dialect. Do not leave shims that nothing calls.

## Validation gates (every phase)

- Before the first edit, take a baseline from this branch's HEAD:
  `bun scripts/emit-backend-snapshot.ts /tmp/sil-before`. After each phase take
  `/tmp/sil-after` and `diff -r` the two. **Go output must be identical** (818 programs;
  Go 80,831 lines, C 117,911 lines with 5,982 `(void)` at the start). The C diff must be empty
  too; if it is not, explain it in the commit message.
- Boundary and platform programs depend on the checkout path, so the snapshot does not cover
  them. Emit the `.lm` examples that name a platform through the CLI
  (`bun run laminar emit <file> --target native -o <dir>` and `--target go`) before and after
  from the same checkout path (take the "before" at HEAD, edit in place, take the "after" in
  the same directory), and compare the exit status, stdout, stderr and every emitted file.
  Run this at phases 4, 5, 6 and 7, where `adapt`, `forwardable` and `block` can influence
  them.
- Targeted lanes only, never bare `bun test`, `bun run test`, `test:serial`, `test:changed`
  without `--dry-run`, or `test:full` (see CLAUDE.md):
  `bun run test:native ./test/c/lens-staging.test.ts`,
  `bun run test:native ./test/c/constructor-lens.test.ts`,
  `bun run test:native ./test/c/lens-valued-match.test.ts`,
  `bun run test:native ./test/c/control-flow.test.ts`,
  `bun run test:native ./test/c/locals.test.ts`,
  `bun run test:go ./test/go/lens-staging.test.ts`,
  `bun run test:go ./test/go/writeback.test.ts`,
  `bun run test:go ./test/go/owned-lenses.test.ts`,
  `bun run test:go ./test/go/control-flow.test.ts` and
  `bun run test:go ./test/go/dead-values.test.ts`. A phase runs the lanes that cover what it
  touched (each phase names them) plus the snapshot.
- `bun run typecheck` and `bun run format:check` (`bun run format` fixes it).
- One commit per step named below, each by its own clean subagent, in order; mark the phase
  complete here when it lands.

## Phases

1. ✅ **`variantPointers` adoption** (simple, complete). Replace the repeated
   `pointers.filter((p) => p.variant === n).sort((a, b) => a.index - b.index)` with
   `variantPointers(parts, n)` from `src/backend/lens-storage.ts`. Go: `lower/constructs.ts`
   (`lens-construct`), `lower/projections.ts` (`openScattered`), `lower/closures.ts`
   (`sumUnion`). C: `lower/constructs.ts` and `lower/projections.ts`. Zero hooks; about 2
   lines per site. Go commit first, then C. Lanes: `lens-staging` and `constructor-lens`
   (C), `lens-staging` and `owned-lenses` (Go). Simple because no logic moves.
   **Done.** Five sites adopted `variantPointers` (Go `constructs.ts`, `projections.ts`,
   `closures.ts`; C `constructs.ts`, `projections.ts`), each a 2 to 3 line change, with no
   output change: the snapshot is identical (C 117,911 lines with 5,982 `(void)`; Go 80,831
   with 0). Go commit first, then C.

2. ✅ **Lens identity and focus write-back** (simple, two steps, complete). New
   `src/backend/lens-focus.ts`.
   - 2a. `homogeneous(layout, id)` and `sameStorage(storage, a, b)`, moved from both
     `closures.ts` (identical bodies, 0 hooks, 22 lines each). Go commit, then C. Keep each
     target's `fn.homogeneous` and `fn.sameStorage` as one-line wrappers because `adapt` and
     the case bodies read them through `FunctionContext`.
   - 2b. `rememberHome`, `home`, `fieldLayout`, `settle` and `writeBack`, moved from both
     `projections.ts`. Hooks: `through(leaf)` and the existing `LensDialect.store`. Go's
     `through` takes an address, so change its callers in `constructs.ts` (`swap`) and
     `projections.ts` to pass the leaf; C's already takes a leaf and keeps its `lvalue`
     preference. The homes map and in-place cell set are arguments of a small
     `homeTracker` factory so the state stays in `fn`. Go commit, then C. Lanes:
     `lens-staging`, `writeback` (Go), `owned-lenses`, `constructor-lens` (C),
     `lens-valued-match` (C). Simple: the bodies are identical once `through` agrees.

   **Done.** Four commits, Go then C for each step: 2a `084d68c7` (Go) and `d03bd41c` (C)
   share `homogeneous` and `sameStorage`; 2b `91c85b3e` (Go) and `c089a722` (C) share
   `fieldLayout`, `settle` and `writeBack` through `focusWriter`, and `rememberHome` and
   `home` through `homeTracker`. Two deviations from the text above, both recorded here
   rather than worked around: (1) the write-back's hooks are `through(leaf)`, which now takes
   the leaf in both targets, and `assign(lvalue, value)`, not `LensDialect.store`. `store` writes `star(pointer)`, and the write-back needs the lvalue
   itself (C's `lvalue` preference, Go's `&x` to `x` stripping), so reusing it would change
   text; `dot` is not needed here. (2) The C commit also removed two imports the Go step
   left unused. No unit needed more hooks or casts, so nothing was kept per target. Output
   is identical: snapshot C 117,911 lines with 5,982 `(void)`, Go 80,831 with 0, `diff -r`
   empty after every commit. Measured sizes after the phase: `go/lower/projections.ts` 359
   lines (was 387), `c/lower/projections.ts` 357 (was 385), `go/lower/closures.ts` 271 (was
   289), `c/lower/closures.ts` 325 (was 341), new `src/backend/lens-focus.ts` 123. Shared
   unit tests are in `test/backend-lens-storage.test.ts` (9 tests now).

3. ✅ **Lens-map bookkeeping, `forgetGone`, `irrefutable`** (simple, two steps, complete). New
   `src/backend/lens-joins.ts`, first half. `LensMaps` wraps the pair `[loans, held]`: a
   `snapshot()`, a `restore(snapshot)`, and `forgetEnded(joining, nothing)` for the
   "an ended or moved lens leaves nothing to join" loop. It replaces the three
   save-and-restore blocks in `leave`, the `restoreLenses` and `entering` code in `try` and
   the `pending` bookkeeping in `case` (about 12 + 8 + 22 lines per target). `forgetGone`
   takes the `nothing` hook (the existing closure from `projections.ts`; in Go this replaces
   the inline `{ ...unitLeaf, layout: unit.id }`, in C `{ expression: zero(unit.id), ... }`).
   `irrefutable` moves as a plain function. Go commit, then C. Lanes: `control-flow`,
   `lens-valued-match` (C), `owned-lenses` (Go), `dead-values` (Go). Simple because the
   data being copied and reset is the same in both and only `nothing` varies.

   **Done.** Two commits, Go `eb0ca8cf` then C `eb0caaeb`, plus a docs commit. Deviations,
   recorded rather than worked around: (1) `LensMaps` is a factory, `lensMapPair(loans,
   held)`, returning `{ maps, snapshot, restore }`; `maps` is the live pair, which the case
   needs to delete and count gone keys. (2) `forgetEnded(storage, nothing, paths, ended)`
   takes the ended lenses as a list, not `(joining, nothing)`: the case computes which keys
   are gone from its per-arm sets, and the try's `forgetGone(storage, nothing, paths,
   entering)` computes its own list and calls `forgetEnded`. Each path still sees the same
   reset, put, snapshot sequence, so output is unchanged. (3) The case's per-arm gone sets
   stay in `matches.ts`. (4) `irrefutable` and `forgetGone` left `FunctionContext` and the
   `lower.ts` wiring, since only `matches.ts` used them. (5) `leave`'s `drop-place` keeps its
   inline `{ ...unitLeaf }` (out of scope). Nothing was kept per target: no unit needed a
   fourth hook or a cast. Output is identical: snapshot C 117,911 lines with 5,982 `(void)`,
   Go 80,831 with 0, `diff -r` empty after each commit. Measured sizes after the phase:
   `go/lower/matches.ts` 799 lines (was 847), `c/lower/matches.ts` 752 (was 798),
   `go/lower.ts` 1171 (was 1179), `c/lower.ts` 1335 (was 1343), and both
   `function.ts` files lose 5 lines. New `src/backend/lens-joins.ts` is 65 lines. Shared
   unit tests are in `test/backend-lens-storage.test.ts` (12 tests now: `forgetGone`,
   `lensMapPair` and `irrefutable` added). Lanes: Go `lens-staging`, `writeback`,
   `owned-lenses`, `control-flow`, `dead-values`; C `lens-staging`, `constructor-lens`,
   `lens-valued-match`, `control-flow`, `locals`. All pass.

4. ✅ **Storage joins, Go** (complex, complete). `src/backend/lens-joins.ts`, second half:
   `joinData(storage, paths, before, options)`, the recursive `merge` that Go writes twice
   (`joinStorage`, and `join` inside `case-focus`'s `lensJoin`). `options` carries the keep
   predicate for the site (`'versions'`: equal or more than one path; `'scoped'`: equal;
   `'owner'`: equal, more than one path, or a heap leaf), the adapter message, and one hook
   `phi(layout, inputs)` that returns a `Data`. Go's hook is its existing `phi` with the
   `JoinGroup` and `declarations` bound at the call site. `joinStorage` keeps its signature
   (`group`, `scoped`) as a wrapper so `try` and plain `case` are unchanged. Gate: the
   snapshot diff is empty; run the Go boundary example comparison. Complex because Go's
   `phi` is deferred and records into `pendingJoins`, so the hook must not evaluate it
   early. Lanes: `control-flow`, `dead-values`, `lens-staging`, `owned-lenses`, `writeback`
   (Go).

   **Done.** One commit. Go's two `merge` copies (`joinStorage`, and `join` in
   `case-focus`) are now calls to `joinData(storage, paths, before, { keep, adapter,
   unsupported, phi })` in `src/backend/lens-joins.ts`. Deviations, recorded rather than
   worked around: (1) the option is `keep: 'versions' | 'scoped' | 'owner'` (the predicate as
   data), with `adapter` the message, and `phi(layout, inputs)` the one spelling hook; Go
   binds `declarations`/`group` (or `into`) in a closure, and `phi` is called exactly where
   the inline copy called it, so its deferral is untouched. (2) `unsupported` is also
   passed, as `lens-storage.ts` already does for its shared code: the diagnostic code differs
   per target (`unsupported-go`, `unsupported-c`) and it is the target's existing closure,
   not a spelling hook. (3) `joinStorage` keeps its signature and maps `scoped` to
   `'scoped'` or `'versions'`; `try` and plain `case` are unchanged. No unit needed a second
   hook or a cast, so nothing was kept per target. Output is identical: snapshot C 117,911
   lines with 5,982 `(void)`, Go 80,831 with 0, `diff -r` empty; the 130 platform examples
   emitted to native and go from this checkout before and after (260 runs, 85 succeed, 175
   report the same error) are identical in status, stdout, stderr and every file. Measured
   sizes: `go/lower/matches.ts` 737 lines (was 799), `lens-joins.ts` 140 (was 65). Shared
   unit tests are in `test/backend-lens-storage.test.ts` (16 tests now, 4 for `joinData`).
   Lanes: Go `lens-staging`, `writeback`, `owned-lenses`, `control-flow`, `dead-values`,
   `locals`, `tail-calls`; C `lens-staging`, `constructor-lens`, `lens-valued-match`. All
   pass. Phase 5 can reuse `joinData` with `keep` `scoped` (`joinPaths`), `versions` (plain
   `case`) and `owner` (`lensJoin`).

5. ✅ **Storage joins, C** (complex, complete). Replace C's three `merge` copies (`joinPaths`,
   `lensJoin`'s `join`, the plain `case`'s `merge`) with `joinData`. The C `phi` hook is
   `declare` plus an assignment at the end of each arm (what each copy does inline). The
   keep predicates are `scoped` for `joinPaths`, `versions` for the plain `case` (arms that
   are not `diverges`), and `owner` for `lensJoin`. The C `joinPaths` also drops its own
   `unsupported` message in favor of the shared one only if the text is unchanged; keep the
   message a parameter so no diagnostics text changes. Gate as phase 4 plus the C
   boundary examples. Complex because three differently-guarded copies become one and a
   wrong predicate changes join placement (not necessarily output text, but ownership of
   restored lenses). Lanes: `control-flow`, `lens-staging`, `lens-valued-match`,
   `constructor-lens`, `locals` (C).

   **Done.** One commit. C's three `merge` copies (`joinPaths`, the `lensJoin` `join`, the
   plain `case`'s `merge`) are now calls to `joinData` with `keep` `'scoped'`, `'owner'` and
   `'versions'`, each passing its own adapter message (`Storage version join requires an
   adapter`, `Branch owner storage requires an adapter`, `Storage version join requires an
   adapter`) and C's `unsupported`, so no diagnostic text changed. The one `phi` hook is a
   new closure in `matches.ts`, `phi(layout, inputs, into)`: `declare` in `into`, then
   `locals.assign` at the end of each input's body, called where each inline copy called it.
   The plain `case` keeps its `if (joining.length)` guard. No hook beyond the plan's and no
   cast was needed, so nothing was kept per target. C needed no simplification Go had, so
   the output is identical: snapshot C 117,911 lines with 5,982 `(void)`, Go 80,831 with 0,
   `diff -r` empty (C diff empty, so no `cc` check was needed); the 130 platform examples
   emitted to native and go from this checkout before and after (260 runs, 85 succeed, 175
   report the same error) are identical in status, stdout, stderr and every file once the
   output directory name in the log lines is normalized. Measured sizes: `c/lower/matches.ts`
   674 lines (was 752). Lanes: C `lens-staging`, `constructor-lens`, `lens-valued-match`,
   `control-flow`, `locals`, `captured-cleanup`, `owned-lens-execution`, `branch-print`,
   `output-shape`; Go `lens-staging`, `writeback`, `control-flow`, `owned-lenses`,
   `dead-values`; `backend-lens-storage` (16 tests). All pass.

6. ✅ **Forwarding trial** (complex, three steps, complete). New `src/backend/lens-forward.ts` with
   `forwardable(deps, dialect, lens, arm, id)` and `quiet(deps, dialect, rest)`, the
   try, snapshot, trial-restore, reset skeleton shared by `forwardable` and the
   `returnsForwarded` closure in each `lower.ts`. Dialect (3 hooks): `directLens(id, address)`
   (the `read` struct literal: ``cc`(${type(id)}){.read=${d.address}}` `` against
   ``go`${type(id)}{read: ${d.address}}` ``), `flushTrial(body)` (C: `flushParameters`; Go:
   the direct `flush` loop, because Go's `flushParameters` queues a deferred write-back and
   must not run in a trial), and `mark(): () => void` (C records `variables.length` and
   returns the reset; Go returns a no-op). `Lens<L>`, `ForwardPlan<L>` and `Completion` move
   into the shared module as generic types, with `FunctionContext` re-exporting them.
   - 6a. Go: move `forwardable`, then `returnsForwarded` in `lower.ts`.
   - 6b. C: the same.
   - 6c. Move the `Lens`, `ForwardPlan`, `Completion` and `Lowerable` type declarations
     (identical text in both `function.ts`) into the shared module and delete the copies.
   Gate: snapshot and boundary diffs empty. Lanes: `lens-staging`, `lens-valued-match` (C),
   `owned-lenses`, `dead-values` (Go). Complex because the trial depends on `storage`
   snapshot and reset ordering with `enclosingFinishes`, and Go's early-failure path
   (`BackendDiagnostic`) must still return `undefined`.

   **Done.** Two commits, Go `b92920d5` then C (hash in the log), each covering 6a or 6b and its half of 6c.
   `src/backend/lens-forward.ts` (160 lines) holds `forwardable(deps, dialect, lens, arm,
   id)`, `quiet(deps, dialect, rest)` and the generic types `Lens<L, E>`, `ForwardPlan<L>`,
   `Completion` and `Lowerable`; each `function.ts` re-exports them as `Lens = Lens<Leaf>`
   (C: `Lens<Leaf, string>`, since its forwarded expression is a string), `ForwardPlan` and
   the two re-exported types. Deviations, recorded rather than worked around: (1) `deps` is
   `{ storage, layout, parameters, enclosingFinishes, incoming, count }`, all existing
   closures, built once per function in `callFamily`, which now also returns
   `forwardsQuietly` (the `quiet` trial bound to the target's deps) for `returnsForwarded` in
   `lower.ts`. (2) The three hooks are as planned: `directLens`, `flushTrial` and `mark`.
   C's `flushTrial` is `flushParameters` and Go's is its direct `flush` loop. (3) The
   plan's C snapshot reset ordering is kept: storage is reset, then `mark`'s undo runs.
   (4) The `Lens` types are not identical text (Go `expression: Expr`, C `string`), hence
   the second type parameter. Nothing needed a fourth hook or a cast, so nothing was kept per
   target. C lacked no simplification Go had, so output is identical: snapshot C 117,911
   lines with 5,982 `(void)`, Go 80,831 with 0, `diff -r` empty after each commit; the 130
   platform examples emitted to native and go from this checkout before and after (260 runs,
   85 succeed, 175 report the same error) are identical in status, stdout, stderr and every
   file once the output directory name is normalized. Measured sizes: `go/lower/calls.ts` 648
   lines (was 693), `c/lower/calls.ts` 454 (was 499), `go/lower.ts` 1154 (was 1171),
   `c/lower.ts` 1318 (was 1335), `go/lower/function.ts` 202 (was 220) and `c/lower/function.ts`
   197 (was 222). Shared unit
   tests are in `test/backend-lens-storage.test.ts` (22 tests now, 6 for `forwardable` and
   `quiet`). Lanes: Go `lens-staging`, `writeback`, `control-flow`, `owned-lenses`,
   `dead-values`, `tail-calls`; C `lens-staging`, `constructor-lens`, `lens-valued-match`,
   `control-flow`, `locals`, `functions`, `branch-print`, `output-shape`; root
   `captured-cleanup`, `owned-lens-execution`, `callable-focus`, `callable-joins`,
   `callable-storage`, `tail-calls`. All pass.

7. ✅ **Block frame helpers** (simple, two steps, complete). New `src/backend/lowering-frame.ts`.
   - 7a. `markReturned`, `movesArgument`, `count`, `indexOutputs` (the `index` closure with
     an optional `onValue` callback so C can record `sharedValues`), and the `borrow` and
     `give` instruction bodies. 0 hooks. Go commit, then C.
   - 7b. The end-of-block lens wrapper (24 lines, identical) and the block-cleanup
     walker `finish` (1 hook, `dropPlace(slot, body)`: C drops the slot's data and resets
     it, Go only resets). If the `leave` step loop turns out to share it cleanly with the
     same two hooks (`dropPlace`, `discard`), fold that in; if it needs a `placed` guard
     flag and a third hook, leave `leave` alone and record that. Go commit, then C. Lanes:
     `control-flow`, `locals`, `lens-staging` (C); `control-flow`, `owned-lenses`,
     `dead-values` (Go). Gate: snapshot and boundary diffs empty.
   Simple: identical text and one one-line hook.

   **Done.** Three code commits: Go `956e073e` (the shared module, the Go wiring and 8 unit
   tests in `test/backend-lens-storage.test.ts`), Go `2f10d1f4` (drops the two imports Go's
   `lower.ts` no longer reads) and C `81b1e5f0` (the C wiring; C needed no import cleanup).
   Deviations, recorded rather than worked around: (1) `movesArgument` and `count` left
   `FunctionContext`. `calls.ts` in each target imports `movesArgument(outputTypes, value, n)`
   and `countStatements` directly, so no wrapper is left. (2) `markReturned` and
   `indexOutputs` take their state as arguments. C's `sharedValues` record is the
   `onOutput` callback, which sees every defined value as C's inline check did, `trap`
   included; Go's layouts and types still skip `trap`. (3) `borrowLoan` takes the unit's
   loans and the target's `unsupported`, not a hook, so each target's borrow case is one
   call. (4) `leave` is kept per target. Its step loop deletes entries from the loan and
   held maps, guards `drop-place` on `places.has`, and has a fifth step kind, `discard`;
   sharing it would need the guard flag and a third hook, so the rule in the parent plan
   drops it. The dispatch switch and operand capture stay per target, as planned. The one
   hook is `dropPlace(slot, body)`. Output is identical: snapshot C 117,911 lines with
   5,982 `(void)`, Go 80,831 with 0, `diff -r` empty after each commit. The 130 platform
   examples emitted to native and go from this checkout before and after (260 runs) are
   identical in status, stdout, stderr and every file once the output directory name is
   normalized. Measured sizes: `go/lower.ts` 1093 lines (was 1154), `c/lower.ts` 1258 (was
   1318), `go/lower/calls.ts` 655 (was 648, the `deps` literal is now multi-line),
   `c/lower/calls.ts` 461 (was 454), `go/lower/function.ts` 200 (was 202), `c/lower/function.ts`
   195 (was 197). New `src/backend/lowering-frame.ts` is 154 lines, 31 of them doc comments.
   The saving is below the estimate: about 56 lines per target, 111 over both, against 154
   new shared lines, so the net over both targets is about 43 lines more, not fewer. Unit
   tests: 30 in `test/backend-lens-storage.test.ts` (8 for this phase). Lanes: Go
   `lens-staging`, `writeback`, `control-flow`, `owned-lenses`, `dead-values`, `tail-calls`;
   C (`test:native`) `lens-staging`, `constructor-lens` (3 Go-execution cases skip in the
   native lane by design), `lens-valued-match`, `control-flow`, `locals`, `functions`;
   `bun test` `constructor-lens`, `tail-calls`, `captured-cleanup`, `owned-lens-execution`,
   `backend-lens-storage`. All pass. Typecheck and `format:check` exit 0.

8. ✅ **Close out** (simple, complete). Record the measured sizes of the touched files and the new
   shared modules, update phase 8 of the parent plan with a one-paragraph summary and mark it
   complete, record any unit that dropped out under the stop rule, and move this plan to
   `docs/done/` (updating the link in the parent plan). Re-take the snapshot once and record
   the line counts.

   **Done.** This phase changed no code. Snapshot (`scripts/emit-backend-snapshot.ts`, 818
   programs, 0 skipped): C 117,911 lines with 5,982 `(void)`, Go 80,831 with 0, the same as the
   phase 0 baseline and the phase 7 measurements.

   Sizes at the start of the plan (`9b1b0e2a^`, `2860090a`) and now (`062c5a6d`, unchanged by
   this phase, so phase 8's own net is 0):

   | File(s) | Start | Now | Net |
   | --- | ---: | ---: | ---: |
   | `c/lower.ts` | 1,343 | 1,258 | -85 |
   | `c/lower/*.ts` (15 files) | 4,581 | 4,341 | -240 |
   | C total | 5,924 | 5,599 | **-325** |
   | `go/lower.ts` | 1,179 | 1,093 | -86 |
   | `go/lower/*.ts` (15 files) | 4,929 | 4,707 | -222 |
   | Go total | 6,108 | 5,800 | **-308** |
   | `lens-storage.ts` (pre-existing, `variantPointers`) | 132 | 132 | 0 |
   | `lens-focus.ts` / `lens-joins.ts` / `lens-forward.ts` / `lowering-frame.ts` (new) | 0 | 123 / 140 / 160 / 154 = 577 | +577 |

   Net over both targets and the shared modules: -633 + 577 = **-56 lines**. Phase 7 alone was a
   net +43 (its shared frame module cost more lines than it saved), and phase 8 changed no
   code, so the plan's total stands. The estimate at the top of this plan was about -350; the measured
   saving is far smaller because the shared modules carry their doc comments and the per-target
   wiring. The gain is in one implementation of the storage, forwarding and frame rules, not
   in line count.

   **Units dropped under the stop rule.** `leave` (the drop-place step loop and its `discard`
   step, phase 7b), `incoming` (phase 7, kept per target), and the instruction handlers and
   the block dispatch named in the parent plan's phase 8 "Kept per target" list. No unit needed
   a fourth hook or a cast in phases 1 to 7. Phase 8 is docs only: no code, no emitted text
   and no test changed.

## Out of scope

- The instruction handlers and the "Kept per target" list in the parent plan's phase 8.
- Moving the Go `defer`/`phi`/`snapshot`/`copyRead` family, which has no C counterpart.
- Replacing the inline `{ ...unitLeaf, layout: unit.id }` in Go with `nothing()`: a
  within-target cleanup that does not share anything, so it is separate from this plan.
- Native purity sets (Go's list in `calls.ts`, C's `pure`/`effect`): the same idea with
  different members, which belongs in `native-semantics.ts` as data if anyone wants it.
