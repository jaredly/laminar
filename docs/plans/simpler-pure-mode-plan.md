# Simpler pure mode

Status: in progress. Task: [docs/tasks/simpler-pure-mode.md](../tasks/simpler-pure-mode.md). Phases 1 to 9 were
written on `codex/simpler-pure-mode` before read-only lenses. That branch is now merged with `main`,
and [Phase R](#phase-r-carry-the-branch-over-read-only-lenses-complex) comes next.

## Goal

Dual mode becomes *the* language. Pure mode becomes a teaching syntax: a single file, chosen by a
CLI flag or a playground toggle, that is rewritten to dual mode before checking. It is also the
only input to the linear IR view. The checker, module graph, IR and backends stop carrying a mode.
The `// laminar: pure|dual` pragma is removed.

## Order with read-only lenses

Read-only lenses land first. They leave the two languages with different lens spellings:

| Meaning | Pure today | Dual after read-only lenses |
| --- | --- | --- |
| Writable borrow | `~A` | `mut ~A` |
| Read-only borrow | none | `~A` |
| Owned lens | `mut ~A` | `own ~A` |

That affects this plan in four ways:

- **The rewrite must handle lenses.** On the branch it leaves lens patterns and lens types alone,
  because both languages spelled them alike. After read-only lenses, an unmarked `~x` parameter is
  read-only in dual, so every pure program that writes through a lens parameter would be rejected.
- **The branch's migrated sources are stale.** They gained `mut` on values and nothing on lenses.
- **There is more mode code to delete.** The read-only work adds branches on `linearTypes` for
  lens spelling. Phase 8 lists them.
- **The read-only plan leaves pure files alone**, so migrating their lens spelling happens here.

[Lens mode polymorphism](../tasks/lens-mode-polymorphism.md) may land on either side of this plan.
Its draft makes dual's `fst` same-type while pure keeps a type-changing one. Pure will use dual's
builtin table, so whichever lands second must settle programs such as `fst(~x) := true`.

## Where the mode lives today

- `src/frontend/mode.ts` defines `Mode`, `Policy { mode, linearTypes, plainBindings }`,
  `pureMode`/`dualMode` and the pragma parser. `src/frontend/policy.ts` resolves pragma vs request.
- Today dual is the one that gets rewritten: `src/frontend/desugar-plain.ts` turns plain bindings
  into `dup(~x)` reads, and a `mut` binding already behaves like a pure binding.
- Real checker differences come from `linearTypes`, in about 40 places across `src/frontend/infer.ts`,
  `infer/visit/*`, `infer/annotations.ts`, `builtins.ts` and `builtin-modules.ts`: Copyable/Droppable
  predicates, `once`/`linear` function kinds, whether function values can be copied
  (`singleUseFunctions`), the default ownership of undecided parameters in dependency function
  types (`plainEntries`), and how dependencies are read (shared in dual, owned in pure). `check.ts` also rejects `mut`,
  `const` and `type linear` in pure mode, and `module-graph.ts` rejects `derive schema` there.
- The plumbing runs through `cli/laminar.ts` (`--mode`), `compiler-core.ts` (`requireLinearMode`),
  `module-graph.ts` (resolving the mode and checking that imports agree), `default-platform.ts`
  (selection cached per mode), `test-runner.ts`, `hot/cli-runner.ts`, `platform-project.ts` and
  `src/platform/*`.
- Playground: `web/App.tsx` reads the pragma; `web/inspect.ts` shows Linear IR only for pure code.
- Corpus: about 189 files carry `// laminar: dual` and 7 carry `// laminar: pure`. Most `.lm` files
  have no pragma, so they are pure by default (much of `test/diagnostics`, half of `examples/*.lm`,
  many platform apps). The same goes for most inline programs in `test/*.test.ts`.

## Design decisions

1. **Pure means dual with every binding `mut`.** The rewrite marks every binder as `mut`: `let`,
   function and lambda parameters, match-arm patterns (as `mut` arms), and owned positions in
   written function types. It works on the parsed AST by setting the existing `mut` flags, so
   source offsets and diagnostics stay correct. Nothing is pretty-printed.
2. **Consume-once is unchanged.** Reading a `mut` binding consumes it in dual mode, whatever its
   type: `let mut n = 6; n + n` is `use-after-move`, and the first read must be `!n` / `dup(~n)`.
   The same goes for calling a `mut` function parameter or a local `fn` twice. So the rewrite keeps
   pure's central rule without any pure-specific check.
   **Local functions are `once`.** Dual lets `dup(~f)` copy a reusable function; pure forbids
   copying any function (`function-copy`). To keep that, the rewrite marks every function literal
   and local `fn` as `once`, and every written function type as `once (A) => B`. Top-level
   functions stay reusable by name, as today. This also keeps the rule that only top-level
   functions can be injected, because a dependency must be copyable.
   - Dual infers `once` from captures and has no way to request it on a literal. Add an optional
     `once` flag to the `fn` AST node, which raises the inferred kind to at least `once`. This is a
     property of one function, not a mode. It needs no surface syntax.
   - One relaxation remains: a body such as `fn ap(f) { (dup(~f)(1), f(2)) }` checks, and accepts
     a top-level function. Passing it a `once` function is an error at the call. Accept this:
     copying a top-level function is harmless.
   **Lenses are writable borrows.** `~` in pure stays writable, so the rewrite supplies the word
   that dual needs:
   - A lens parameter `~x` becomes `mut ~x`, by setting `mut` on the parameter. A written lens type
     `~A` or `A/B` becomes `mut ~A` or `mut A/B`, by setting `access: 'mut'`.
   - A written lens **result** takes its word from the parameters, following dual's rule: `mut` when
     the function borrows a lens, `own` when it borrows none.
   - Lens expressions (`f(~x)`, `let y = ~x`) need no change. Their mode comes from the place.
   - Pure has no spelling for a read-only or an owned lens parameter. `mut ~` and `own ~` are both
     `pure-syntax` errors, so the older pure annotation `mut ~A` goes away. A pure program can
     still pass a lens to a function that only reads through it.
   - Printed types and diagnostics use dual's spelling, so a pure user sees `mut ~A`. This is the
     same trade already accepted for `mut` on values.
3. **Pure-only restrictions are syntactic.** The rewrite pass rejects `mut`, `own`, `const`,
   `type linear`, `once`/`linear` function types, `derive schema` and imports. Pure is
   single-file. These become pure-surface diagnostics, and `dual-only`, `mode-mismatch`,
   `unknown-mode` and `schema-mode` are deleted.
4. **CLI flag: `--pure`, not `--target pure`.** `--target` already picks the backend, and pure code
   must still run on `reference` and the other targets. `--pure` replaces `--mode` on
   `check`/`run`/`emit`/`test`. The programmatic APIs get a matching `pure?: boolean` source
   option.
5. **No mode flag guards the linear backend.** `requireLinearMode` goes away. Linear lowering
   rejects what it cannot express (shared reads, constants, read-only lenses) with a backend error. Rewritten pure
   programs contain neither.
6. **Clean break.** Remove the pragma outright: no deprecation period and no "ignored pragma"
   warning. The `// laminar: ints …` pragma stays.
7. **Teaching examples move to `examples/pure/`.** The playground catalog takes the mode from
   that path. Every other pure-by-default file is migrated to dual source.

## Phases

### Phase 1: pure→dual rewrite and divergence inventory (complex, complete)
- Add `src/frontend/pure.ts` with `rewritePure(ast)`. It marks the binders described above and
  reports the restricted forms. It should also return the binder offsets, which phase 4 reuses.
- Add the `once` flag to `fn` nodes, honor it where `infer/visit/lambda.ts` computes a closure's
  kind, and set it in the rewrite. Check that pure programs passing local functions to library
  and user callbacks still work, since a `once` function only fits a parameter called at most once.
- Add an internal path that checks a rewritten program under `dualMode`.
- Run every currently-pure corpus program (`.lm` files with no dual pragma, `test/diagnostics`,
  `examples`) both ways, and record each program whose result changes. Group the changes by cause,
  such as function copies, function types or `need`/inject, and append the groups to this plan.
- Fix rewrite gaps: forms that should be `mut` but were missed. Two are already known:
  - `let a = #k` becomes `let mut a = #k`, which dual rejects (`shared-into-mut`). The rewrite
    must turn an owned read of a dependency into `dup(#k)`.
  - Calling an injected function whose parameters became `mut` fails with an ownership mismatch,
    because dual defaults a dependency's undecided parameters to shared. Decide between fixing
    this in the rewrite and rejecting function-valued dependencies in pure.

### Phase 2: `pure` option end to end (complex, complete)
- Add `pure?: boolean` to the compiler-core source options. When set, parse, rewrite, then check
  with the dual policy. Reject imports (single-file rule).
- Add `--pure` to the CLI next to `--mode` (`--mode` is removed in phase 7), and pass it through
  the test runner, hot runner and default platform.
- Add focused tests: pure restrictions, the single-file error, and diagnostics that point at the
  original pure source.

### Phase 3: linear lowering accepts rewritten programs (complex, complete)
- Run `compileLinear` with `pure: true`, and make linear lowering handle whatever the dual checker
  now emits for all-`mut` programs (`once` closures, Copyable/Droppable evidence).
- Replace `requireLinearMode` with structural rejection inside lowering.
- Keep the existing linear/js tests passing through the pure path.

The dedicated lowering fixtures now use `pure: true`. Four higher-order examples needed
explicit signatures so the checker could infer single-use callbacks. Their printed IR stayed
the same. The bundled driver takes its entry by ownership under the dual checker. Inline
`mut` in that driver's signature and parameter when phase 7 removes policy resolution.

The shared multi-backend corpus still uses its original source options until phases 5–6.
Forcing the teaching syntax on every unmarked shared case rejected 17 cases with explicit
`mut` in `test/flow.test.lm` and 66 cases involving callback kinds. Keep those as dual
fixtures when migrating the corpus.

### Phase 4: migration script (simple, complete)
- Write a one-off `scripts/migrate-pure.ts` that inserts `mut ` at the binder offsets from
  `rewritePure` and adds `// laminar: dual`. It edits text, so comments and formatting survive.
- Delete it in phase 7.

### Phase 5: migrate `.lm` corpora (simple, complete)
- Move the teaching examples (`*-pure.lm` and the starter examples) to `examples/pure/`.
- Run the script over the remaining pure-default `.lm` files: platform apps, `test/diagnostics`,
  `bench`, `test/platforms`, schema fixtures.
- Regenerate the diagnostic `.txt` expectations and review the diffs against the phase 1
  inventory.

The numbered starters and both `*-pure.lm` examples now live under `examples/pure/`. The
latter two compute in memory because pure syntax excludes platform imports. Their hosted
counterparts still provide interactive play and file output. The shared backend corpus
keeps its line-based IDs by adding the temporary dual pragma to the extracted prelude.
Its accepted and rejected cases are unchanged. Platform, schema and benchmark sources that
already relied on dual semantics received only the temporary pragma. The hostile
`lib-own-platform/Lib.lm` must start with its illegal header at offset zero.

The diagnostic review retired `dual-only`, `pure-constant` and `function-copy` examples and
moved the injection case to `inject-shared-closure`. The explicit dual version of
`throws-mismatch` still reaches the intended error. All other diagnostic codes were stable.
In phase 7, regenerate the diagnostics and run `bun run web:platforms` after stripping pragmas.
In phase 8, remove the four temporary exceptions in `test/diagnostics-coverage.test.ts`.

### Phase R: carry the branch over read-only lenses (complex)

Start once read-only lenses is in `main`. Its phases 1 to 6 are what matter here.

- **Start from the phase 6 snapshot.** The unfinished edits are saved on the branch as `b18e0f44`,
  untested. It includes two temporary helpers, `.check-samples.ts` and `.migrate-tests.ts`, to
  delete before merging.
- **Merge `main` into the branch.** Both sides changed `src/frontend/ast.ts`, `infer.ts`,
  `infer/visit/lambda.ts`, `types.ts` and `src/linear-ir/lower-linear.ts`. Keep both the `once` flag
  and the lens fields. `FnArg.ownedLens` and the type's `owned` flag no longer exist.
- **Extend `rewritePure`** with the lens rules in decision 2. In `src/frontend/pure.ts`:
  - `bind` returns early for a lens pattern. For a function parameter it must set `mut`. It must
    still leave borrowed `let` and `match` patterns alone.
  - `annotation` reads `t.owned`. It must read `t.access`, reject a written word and otherwise set
    one. Function types and definitions choose the word for a lens result from their parameters.
  - Add these offsets to `binderOffsets`, along with the word to insert, since it is now `mut` or
    `own`.
- **Regenerate the migrated `.lm` files instead of merging them.** The script skips files that
  already have the dual pragma, so it cannot repair the branch's versions. For each file that the
  branch migrated with inserted `mut`, take `main`'s version, run the extended script, then reapply
  the hand edits recorded under phase 5. Files that got only the pragma already held dual source;
  check whether the read-only work migrated their lenses, because without a pragma it may have
  treated them as pure.
- **Repeat the phase 1 comparison** against the new `main` and replace "Phase 1 results" below.
  Differences should still be explained by the surface restrictions.
- **Linear lowering:** rewritten programs contain only writable and owned lenses. Reject a
  read-only lens structurally with `unsupported-linear`, since no mode flag guards the backend.

Tests: a pure lens parameter that writes, one that only reads, a type-changing `A/B` lens, a lens
result with and without a borrowed parameter, a lens in a callback type, and rejection of `mut ~`
and `own ~`. Rerun the linear lowering snapshots; their IR should not change.

Exit: phases 1 to 5 hold again on top of `main`, and the phase notes above are updated to match.

### Phase 6: migrate inline test programs (simple, complete)
- Tests that check downstream behavior (IR, backends, platforms): convert the source strings to
  dual, using the script on extracted snippets.
- Tests that check pure ownership semantics: use `pure: true` where the behavior still holds, and
  delete them where decision 2 removes the behavior (copying a function held by an unannotated parameter).
- Converted snippets need the lens words too. Use the script from phase R, and recheck every
  snippet converted before it. `test/linear-owned-lens.test.ts` and `test/linear-throws.test.ts` were
  also changed by the read-only work.

The default now selects dual while the explicit mode options remain for phase 7. Inline
ownership tests use the pure rewrite where appropriate. Switching playground documents
between shared and owned results exposed a cache collision, so the interface fingerprint
now includes ownership. Refresh the cache-key snapshots after removing mode options.

### Phase 7: remove mode plumbing (simple, complete)
- Delete `Mode`, `modes`, `declaredMode`, `resolvePolicy`, the `--mode` flag, the module-graph
  mode checks, the per-mode platform cache and the mode parameters in the test and hot runners.
- Strip every `// laminar: dual` line and delete `scripts/migrate-pure.ts`.
- Keep `declaredInts` and update its comment.

### Phase 8: remove policy branches from the checker (complex, complete)
- Remove the `Policy` type. Delete `pureMode`, and the `linearTypes`/`plainBindings` options in
  `infer`, `check`, `builtins`, `builtin-modules`, `module-check`, `runtime-services` and
  `compatibility`, keeping only the dual branches.
- Remove the lens branches that the read-only work added. In `infer/lens-mode.ts`, `annotatedLensMode`
  and `writesOwnedLens` lose their `dual` argument. Drop the "`own ~` needs dual mode" error, the
  pure wording in the lens-ownership diagnostics, and the lens switch in `printType`.
- Remove `solver.singleUseFunctions` and `plainEntries`, and simplify the type printer's
  `linearTypes` argument.
- Delete the pure-only diagnostics, the `builtin-modules.test.ts` loop over both modes, and
  similar tests.

### Phase 9: playground toggle (simple, complete)
- In `web/App.tsx`, replace the pragma lookup with a Pure/Dual button group. Examples under
  `examples/pure/` default to Pure.
- Pass the setting through the worker to `inspect.ts`. Show the Linear IR tab only in Pure.

### Phase 10: docs (simple)
- Rewrite the "Ownership modes" section of `docs/language-guide.md`: dual becomes the language,
  and pure becomes a short appendix on the teaching syntax.
- Describe `~`, `mut ~` and `own ~` once, as the language's lens spellings. The pure appendix says
  that its `~` is always writable.
- Update the cheatsheet, `src/frontend/help.ts`, the CLI help, `docs/architecture.md`,
  `CLAUDE.md` and CONTRIBUTING.
- Drop pragma lines from doc snippets.
- Fix the stale claim that owned scalar reads copy, in `docs/language-guide.md` (ownership and
  assignment sections) and `docs/language-cheatsheet.md`. That behavior was built and removed; see
  Phase 1 of [mut-and-linear-plan.md](../done/mut-and-linear-plan.md).

## Phase 1 results

Measured on the branch before read-only lenses. Phase R replaces these.

The rewrite leaves the outer arrow of a named signature and a directly declared dependency
function reusable. A named definition must agree with its signature, and dependency entries
must be copyable. Nested callbacks are `once`. Written arrows take and return owned values,
except for lenses. The rewrite copies value reads with `dup` and marks dependency reads with
the calling convention for inferred parameters. This also works when a binding or a field
separates the read from the call. Keep this convention when removing `plainEntries` in phase 8.

Compared all 466 tracked `.lm` files without a dual pragma at `3dded27f` as standalone roots
through `analyzeProgram`, once with default policy and once with the rewrite. Used the Bun
test helper's platform selection (legacy bindings where needed). Compared acceptance and
ordered diagnostic codes, start offsets and messages. This checks each file independently.
Package headers, hosted declarations and imports can fail before body checking, so these
results do not establish that a platform application runs or even links.

All 20 previously accepted roots still passed. Of 193 differences, six were outside the
surface restrictions. Paths below are relative to `test/diagnostics/`.

- `codes/function-copy.lm` now passes. Its array copies a reusable top-level function.
- `codes/local-function-dependency.lm` reports `shared-closure` in place of
  `local-function-dependency`. The injected closure is single-use.
- `codes/throws-mismatch.lm` reports `shared-closure` before the throw mismatch. The callback
  escapes into a spawned closure.
- `codes/mode-mismatch.lm`, `type-mismatch-callback.lm` and `type-mismatch-not-function.lm`
  retain their codes and offsets. Their messages now show `mut` on owned types.

The remaining 187 differences add `pure-syntax`. Each file is listed under the first
restriction reported, grouped by directory. Many of these fixtures already contain dual
source despite having no pragma. Preserve that code during migration.

### `mut` (27)

- `bench/algorithms/laminar/` — `adler32-packed.lm`, `adler32-view.lm`, `adler32.lm`, `avl-tree.lm`, `crc32.lm`, `fnv1a32.lm`, `hash-map.lm`, `heap-indexed.lm`, `heap-swap.lm`, `heap.lm`, `mergesort.lm`, `ring-queue.lm`, `zlib-stored-packed.lm`, `zlib-stored.lm`
- `examples/platforms/demo-net/` — `Channel.lm`, `Clock.lm`, `Task.lm`
- `examples/platforms/go-http/platform/` — `Http.lm`, `entry.lm`, `platform.lm`
- `examples/platforms/image-draw/` — `entry.lm`
- `examples/platforms/tea-ui/platform/` — `Snapshot.lm`, `entry.lm`
- `test/diagnostics/codes/` — `dual-only.lm`, `invalid-mut.lm`, `lens-ownership-mismatch.lm`
- `test/` — `flow.test.lm`

### Imports (146)

- `examples/` — `flow.lm`, `mandelbrot-pure.lm`, `tic-tac-toe-pure.lm`
- `examples/platforms/async-cli/` — `Driver.lm`
- `examples/platforms/author-walkthrough/apps/` — `draws.lm`, `env-escape.lm`, `env-invalid.lm`, `env.lm`, `hello.lm`, `lookup.lm`, `union-attempt.lm`
- `examples/platforms/author-walkthrough/step0/` — `Driver.lm`
- `examples/platforms/author-walkthrough/step1/` — `Driver.lm`
- `examples/platforms/author-walkthrough/step2/` — `Driver.lm`
- `examples/platforms/author-walkthrough/step3/` — `Driver.lm`
- `examples/platforms/demo-io/` — `Driver.lm`, `File.lm`
- `examples/platforms/demo-io/apps/` — `bad-bound.lm`, `bad-byte.lm`, `missing-file.lm`, `probe.lm`
- `examples/platforms/demo-net/` — `Driver.lm`, `Network.lm`
- `examples/platforms/game-2d/platform/` — `Driver.lm`
- `examples/platforms/go-http/platform/` — `Driver.lm`
- `examples/platforms/hello-cli/` — `main.lm`
- `examples/platforms/image-draw-panel/` — `Settings.lm`
- `examples/platforms/image-draw/` — `Canvas.lm`, `Cli.lm`, `Driver.lm`
- `examples/platforms/portable-cli/` — `Driver.lm`, `main.lm`
- `examples/platforms/portable-cli/apps/` — `hello.lm`
- `examples/platforms/restricted/apps/` — `read.lm`
- `examples/platforms/restricted/cross/` — `FsReport.lm`, `fs-portable.lm`, `fs-restricted.lm`, `fs-walkthrough.lm`, `portable.lm`, `restricted.lm`, `walkthrough.lm`
- `examples/platforms/restricted/hostile/control-first-class/` — `main.lm`
- `examples/platforms/restricted/hostile/control-inject/` — `main.lm`
- `examples/platforms/restricted/hostile/control-read/` — `main.lm`
- `examples/platforms/restricted/hostile/control-reexport/` — `Lib.lm`, `main.lm`
- `examples/platforms/restricted/hostile/first-class-let/` — `main.lm`
- `examples/platforms/restricted/hostile/first-class-param/` — `Lib.lm`, `main.lm`
- `examples/platforms/restricted/hostile/inject-launder/` — `main.lm`
- `examples/platforms/restricted/hostile/legacy-builtin/` — `main.lm`
- `examples/platforms/restricted/hostile/lib-effect-decl/` — `main.lm`
- `examples/platforms/restricted/hostile/lib-hosted-decl/` — `main.lm`
- `examples/platforms/restricted/hostile/lib-own-platform/` — `Lib.lm`, `main.lm`
- `examples/platforms/restricted/hostile/lib-private-import/` — `Lib.lm`, `main.lm`
- `examples/platforms/restricted/hostile/lib-pure-annotated/` — `Lib.lm`, `main.lm`
- `examples/platforms/restricted/hostile/lib-resource-decl/` — `main.lm`
- `examples/platforms/restricted/hostile/lib-shadow-fs/` — `main.lm`
- `examples/platforms/restricted/hostile/lib-transitive/` — `Inner.lm`, `Outer.lm`, `main.lm`
- `examples/platforms/restricted/hostile/lib-unknown-package/` — `Lib.lm`, `main.lm`
- `examples/platforms/restricted/hostile/needs-ambient-unannotated/` — `main.lm`
- `examples/platforms/restricted/hostile/needs-ambient/` — `main.lm`
- `examples/platforms/restricted/hostile/no-write-operation/` — `main.lm`
- `examples/platforms/restricted/hostile/private-alias/` — `main.lm`
- `examples/platforms/restricted/hostile/private-import/` — `main.lm`
- `examples/platforms/restricted/hostile/private-via-driver/` — `main.lm`
- `examples/platforms/restricted/hostile/reexport-launder/` — `Lib.lm`, `main.lm`
- `examples/platforms/restricted/hostile/slash-escape/` — `main.lm`
- `examples/platforms/restricted/platform/` — `Driver.lm`
- `examples/platforms/retained-values/platform/` — `Driver.lm`
- `examples/platforms/sqlite-repl/apps/` — `repl.lm`, `trap.lm`
- `examples/platforms/sqlite-repl/platform/` — `Db.lm`, `Driver.lm`, `Query.lm`, `Stmt.lm`
- `examples/platforms/sqlite/apps/` — `bank-abort.lm`, `bank-verify.lm`, `bank.lm`, `busy.lm`, `errors.lm`, `escape.lm`, `hello.lm`, `int-range.lm`, `notes.lm`, `params.lm`, `query.lm`, `report.lm`, `statements.lm`, `types.lm`
- `examples/platforms/sqlite/leaky/` — `capture-db.lm`, `capture-statement.lm`, `close-borrowed-db.lm`, `control-manual-statement.lm`, `control-scoped.lm`, `double-finalize.lm`, `dup-db.lm`, `finalize-borrowed-statement.lm`, `leaked-connection.lm`, `leaked-statement.lm`, `owned-db-across-throw.lm`, `return-borrowed-db.lm`, `return-statement.lm`, `statement-across-throw.lm`, `statement-in-record.lm`
- `examples/platforms/sqlite/platform/` — `Db.lm`, `Driver.lm`, `Query.lm`, `Stmt.lm`
- `examples/platforms/stepper/apps/counter/` — `main.lm`
- `examples/platforms/tea-ui/apps/form/` — `Model.lm`
- `examples/platforms/tea-ui/apps/todo/` — `Model.lm`
- `examples/platforms/tea-ui/platform/` — `Driver.lm`
- `examples/platforms/test-platform/apps/` — `print.lm`
- `examples/platforms/worker-queue/platform/` — `Driver.lm`, `Queue.lm`, `Timer.lm`
- `test/diagnostics/codes/` — `import-loader-required.lm`
- `test/platforms/phase6-distribution/apps/` — `both.lm`, `diamond.lm`, `hello.lm`
- `test/platforms/phase6-distribution/libs/a/` — `A.lm`
- `test/platforms/phase6-distribution/libs/b-split/` — `B.lm`
- `test/platforms/phase6-distribution/libs/b/` — `B.lm`
- `test/platforms/phase6-stage0/apps/` — `close-failure.lm`, `deferred-trap.lm`, `host-fatal.lm`, `int-extremes.lm`, `statements.lm`, `transaction.lm`, `transport.lm`
- `test/platforms/phase6-stage0/pf/` — `Db.lm`, `Driver.lm`, `Stmt.lm`
- `test/schema-stage1/` — `Cli.lm`, `Form.lm`, `Json.lm`, `Settings.lm`
- `test/schema-stage5/` — `Cli.lm`

### `derive schema` (13)

- `examples/platforms/image-draw-panel/` — `Mode.lm`
- `examples/platforms/image-draw/` — `Rgb.lm`
- `examples/platforms/tea-ui/apps/counter/` — `Model.lm`, `Msg.lm`
- `examples/platforms/tea-ui/apps/fatal/` — `Model.lm`, `Msg.lm`
- `examples/platforms/tea-ui/apps/form/` — `Mode.lm`, `Msg.lm`, `Point.lm`
- `examples/platforms/tea-ui/apps/todo/` — `Item.lm`, `Msg.lm`
- `test/platforms/phase5-transport/` — `Settings.lm`
- `test/schema-stage5/` — `Settings.lm`

### `const` (1)

- `test/diagnostics/codes/` — `pure-constant.lm`
