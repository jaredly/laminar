# Shared storage and lens plumbing (phase 7 of the shared backend core)

Status: complete. Phases 1 and 2 shipped, phase 3 resolved as kept per target, phase 4 closed out. Follows the audit recorded under phase 7 of
[shared-backend-core](../plans/shared-backend-core.md); read its "Audit result" bullets first, they hold
the per-helper hook counts. Only the helpers that passed the stop rule are in scope:
`sumParts`, `endpoint`, `flush`, `incoming` (the last was later kept per target, see phase 3). `read`, `rewrap`, `splitWrapper`, `storage`
(the split function), `sumValue`, `sumWriteBack`, `onlyCase` and `element` stay per target
and must not be touched here.

Files: `src/backends/c/lower/storage.ts` (293 lines), `src/backends/go/lower/storage.ts`
(204) and `src/backends/go/lower/unions.ts` (110). The new shared module is
`src/backend/lens-storage.ts`. Its types build on the existing `Storage`, `Data` and `View`
in `src/backend/storage.ts` and on `same` in `src/backend/imperative/code.ts`.

## Design decisions

- **Functions over layouts, not a lowerer.** The shared functions take a `LayoutLookup`
  (`(id: string) => ConcreteLayout`, each target's own `layout`, which already hides boxed
  unions) and, where they need them, `program` and an `unsupported` that throws the target's
  diagnostic. These are data and diagnostics, not dialect hooks.
- **A small `LensDialect`, at most four members:** `dot(base, name)`, `star(operand)`,
  `store(pointer, value): Statement` (spells the assignment, with the C `;`) and, for
  `incoming` only, `scatteredLeaf(lens, id, union)`. `read` is passed as a function by the
  caller. If `incoming` needs more than `scatteredLeaf` to type-check, drop it from this plan
  and record it as kept per target in the parent plan, as the stop rule says.
- **Structural leaf typing.** `Leaf` differs by target (Go adds a deferred `expression` and
  `key`; C adds `lvalue`). The shared code is generic over `L extends { layout: string;
  address?: Expr }` and builds only the one leaf shape both accept
  (`{ expression, layout, address, heap: true }`) through `Storage<L>.own`. Do not widen the
  per-target `Leaf` types to make this fit.
- **`variantPointers` is shared with `sumParts`.** The "pointers of variant k, sorted by
  index, and does it hold several fields (`_` in the name)" selection is repeated in
  `sumValue`, `sumWriteBack` and `splitWrapper` in each target. The shared module exports
  it and those three per-target callers use it. This changes no emitted text.
- **Clean design over output stability, but this is a pure move.** No emitted text changes
  in either target. Any diff is a bug, not an improvement to explain.
- **`context.ts` loses the entries.** Each target's `LowerContext` stops carrying the moved
  helpers where only the storage family used them. Consumers (`closures.ts`, `projections.ts`,
  `constructs.ts`) call the shared function through a one-line wrapper that binds the target's
  `layout`, or the target's `ctx` keeps a one-line binding if three or more call sites exist.
  Do not re-export shims that nothing calls.

## Validation gates (every phase)

- Before the first edit, take a baseline from this branch's HEAD:
  `bun scripts/emit-backend-snapshot.ts /tmp/sp-before`. After each phase, take
  `/tmp/sp-after` and `diff -r` the two. **Go output must be identical.** The C diff must be
  empty too; if it is not, explain it in the commit message (none is expected, since all four
  helpers are pure moves).
- Targeted lanes only, never bare `bun test`, `bun run test`, `test:serial` or `test:full`
  (see CLAUDE.md): `bun run test:native ./test/c/lens-staging.test.ts`,
  `bun run test:native ./test/c/constructor-lens.test.ts`,
  `bun run test:native ./test/c/lens-valued-match.test.ts`,
  `bun run test:go ./test/go/lens-staging.test.ts`,
  `bun run test:go ./test/go/writeback.test.ts` and `bun run test:go ./test/go/owned-lenses.test.ts`.
  The captured-cleanup lane is `bun run test:go ./test/go/dead-values.test.ts`; add
  `./test/c/locals.test.ts` for C.
- `bun run typecheck` and `bun run format:check` (`bun run format` fixes it).
- One commit per phase, each by its own clean subagent, in order; mark the phase complete here
  when it lands.

## Phases

1. **Layout queries: `sumParts`, `variantPointers`, `endpoint`** (simple). Create
   `src/backend/lens-storage.ts` with `sumParts(layout, id)`, `variantPointers(parts, k)` and
   `endpoint(layout, program, unsupported, id, which)`, moved verbatim from
   `c/lower/storage.ts` and `go/lower/unions.ts` / `go/lower/storage.ts` (the bodies are
   identical, so copy either one). Delete both per-target copies and bind the shared ones in
   each `lower.ts` or `context.ts`. Replace the repeated sort-and-filter in `sumValue`,
   `sumWriteBack` and `splitWrapper` (both targets) with `variantPointers`. Saves about 50
   lines per target and adds about 55 shared. Simple because nothing here spells target text.
   Add a unit test, `test/backend-lens-storage.test.ts`, that builds a layout with a tag and
   `v0`, `v1_0`, `v1_1` pointer fields and checks `sumParts` and `variantPointers`.

   **Complete.** `src/backend/lens-storage.ts` holds `sumParts`, `variantPointers` and
   `endpoint`; both targets bind them in `lower.ts` through a one-line wrapper over their own
   `layout` and `program`. Both per-target copies are deleted, and `sumValue`, `sumWriteBack`
   and `splitWrapper` use `variantPointers`. Snapshot before and after is identical (C 117,911
   lines, Go 80,831). `splitWrapper` now takes `variantPointers(parts, 0)` where it used to
   take every pointer; that is equivalent because a wrapper's lens union has one case, so
   every pointer is variant 0.
2. **`flush`** (simple). Add `flush` to the shared module, parameterized by the `LensDialect`
   `dot` and `store` plus the caller's `read` and `storage`. Delete both per-target copies;
   the C `store` spells ``cc`${star(p)} = ${v};` ``, the Go one ``go`${star(p)} = ${v}` ``.
   Saves about 20 lines per target. Simple: the control flow is unchanged and the gate (lens
   and writeback lanes plus the snapshot diff) covers it directly.

   **Complete.** `flush` lives in `src/backend/lens-storage.ts`, with the dialect narrowed to
   `dot` and `store`: `star` only ever appeared inside `store`, so it is not a member. The
   `store` hooks spell the star: C ``cc`${star(p)} = ${v};` ``, Go ``go`${star(p)} = ${v}` ``.
   Both targets keep a one-line `flush` wrapper that binds their `dot`, `layout`, `storage` and
   `read`. Snapshot before and after is identical (C 117,911 lines, Go 80,831, `diff -r` empty).
   New unit tests in `test/backend-lens-storage.test.ts` cover a store through a read pointer
   and the skip for a pointer that is its own address.
3. **`incoming`** (complex, because of the leaf typing, not the amount of code). Add
   `incoming` with the `scatteredLeaf` hook: C builds `{ expression: sumValue(...), layout,
   scattered }`, Go builds the thunk with ``key: goText`scattered ${expression}` ``. The
   plain `read` pointer leaf is built in the shared code. Saves about 14 to 18 lines per
   target. If the generic `L` typing forces a cast in the shared module or any change to the
   per-target `Leaf`, stop, revert, and record `incoming` as kept per target in the parent
   plan; phases 1 and 2 stand alone.

   **Resolved: kept per target; no code changed.** The generic `L` typing does force the
   issue. `Storage<L>.own` takes `Data<L>`, and the plain pointer leaf
   `{ expression: star(dot(e, 'read')), layout, address, heap: true }` is an object literal,
   which TypeScript does not accept as a bare type parameter `L`. Sharing it needs either a
   cast in the shared module (ruled out above) or a fourth dialect hook that builds the
   pointer leaf, next to `dot`, `star` and `scatteredLeaf`. That last hook is the whole
   "shared" leaf, so the hooks leave nothing common but the control flow. Counting lines:
   the per-target `incoming` is 19 lines in C and 25 in Go; a shared version is about 25
   lines plus a per-target wrapper of about 14 (four hook lambdas, the `sumParts` and `layout`
   bindings), so each target saves about 5 lines or fewer and the module grows by 25, a net
   increase. The shared body is also only an `if sumParts / if read pointer / else map items`
   skeleton with three one-line arms, and every arm's text is a hook. `incoming` stays in
   `c/lower/storage.ts` and `go/lower/storage.ts`, unchanged. Snapshot comparison was not
   needed because nothing was edited.
4. **Close out** (simple). Record the final line counts for the three files and
   `lens-storage.ts` in the parent plan's phase 7 entry, mark phase 7 complete there, and
   move this plan to `docs/done/` (updating the link in the parent plan).

   **Complete.** Final state after the snapshot taken at this commit: C
   `c/lower/storage.ts` 226 lines (293 before), Go `go/lower/storage.ts` 170 (204),
   Go `go/lower/unions.ts` 91 (110), and `src/backend/lens-storage.ts` 132 (new). The
   snapshot is unchanged from phase 2 (C 117,911 lines with 5,982 `(void)` occurrences, Go
   80,831 lines with 0), so the phases were pure moves. The parent plan's phase 7 entry
   carries the same numbers and this plan now lives in `docs/done/`.
