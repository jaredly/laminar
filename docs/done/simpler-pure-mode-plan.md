# Simpler pure mode

Status: all phases are complete: phases 1 to 9, [Phase R](#phase-r-carry-the-branch-over-read-only-lenses-complex-complete)
and phase 10 (docs). Task:
[docs/done/tasks/simpler-pure-mode.md](tasks/simpler-pure-mode.md). Phases 1 to 9 were written on
`codex/simpler-pure-mode` before read-only lenses, and Phase R carried them over that change.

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

That affected this plan in four ways, which Phase R settled:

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
   `type linear`, `once`/`linear` function types, `where` clauses, `derive schema` and imports. Pure is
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
  reports the restricted forms. It also returned the binder offsets for phase 4's script, until
  Phase R removed them.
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
fixtures when migrating the corpus. Phase R measured this again: see its linear lowering note.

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
moved the injection case to `inject-shared-closure`. This phase left every lens in its old spelling,
which Phase R corrected. It also missed `examples/platforms/async-cli`, whose task and channel
services did not match the ownership of their templates. The explicit dual version of
`throws-mismatch` still reaches the intended error. All other diagnostic codes were stable.
In phase 7, regenerate the diagnostics and run `bun run web:platforms` after stripping pragmas.
In phase 8, remove the four temporary exceptions in `test/diagnostics-coverage.test.ts`.

### Phase R: carry the branch over read-only lenses (complex, complete)

The branch was merged with `main` after read-only lenses landed, and then:

- **`rewritePure` handles lenses** by the rules in decision 2. A written `mut` or `own` on a lens
  parameter or a lens type is `pure-syntax`. The binder offsets are gone, since the only script that
  read them was deleted in phase 7.
- **Stale sources were respelled**: old `~A` to `mut ~A`, and old `mut ~A` to `own ~A`. A read-only
  lens can pass checking where a writable one was meant, so the sources were found by comparing them
  with `main`, and by logging the mode in which `main` checked each inline program, not by test
  failures. 20 `.lm` files and about 480 string literals changed. Programs that `main` checked as
  dual keep their read-only `~`.
- **Phase 6 had missed about 40 test files** in `test/c`, `test/go`, `test/ts`, `test/wasm` and
  `test/boundary`. The ones that failed under the dual default now have `mut` on their values, which
  restored the output they expected on `main`. The ones that still passed got the lens words only,
  so some of their programs now read shared values where they used to read owned ones.
  Several failed only when run natively, so check them with `LAMINAR_BACKENDS=native,go`.
- **Linear lowering rejects a read-only lens** as `unsupported-linear`, whether it is a parameter
  or made from shared storage. Reads by natives such as `dup(~x)` of `mut` storage are unaffected.
- **Linear IR did not change.** 829 pure programs of `main`'s linear corpora were lowered with
  `pure: true`. All 748 that check gave the same printed IR as on `main`. 64 are rejected because
  they mix single-use and reusable functions, for example a `match` with a closure in one arm and a
  top-level function in the other. That follows from local functions being `once` in decision 2. The
  other 17 are cases of `flow.test.lm`, whose prelude writes `mut`.
- **Regenerated expectations** changed only in spelling, line numbers, types that print `mut`, and
  hashes. No diagnostic code or run result changed.

One limit of the grammar remains. A result annotation has no room for a word, so
`fn f(mut ~x): mut ~A` does not parse and needs a separate signature. Pure syntax is not
affected, because its result annotations never have one.

### Phase 6: migrate inline test programs (simple, complete)
- Tests that check downstream behavior (IR, backends, platforms): convert the source strings to
  dual, using the script on extracted snippets.
- Tests that check pure ownership semantics: use `pure: true` where the behavior still holds, and
  delete them where decision 2 removes the behavior (copying a function held by an unannotated parameter).
- Converted snippets need the lens words too. Phase R added them, and migrated the test files that
  this phase had missed.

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

### Phase 10: docs (simple, complete)
- Rewrite the "Ownership modes" section of `docs/language-guide.md`: dual becomes the language,
  and pure becomes a short appendix on the teaching syntax.
- Describe `~`, `mut ~` and `own ~` once, as the language's lens spellings. The pure appendix says
  that its `~` is always writable.
- Update the cheatsheet, `src/frontend/help.ts`, the CLI help, `docs/architecture.md`,
  `CLAUDE.md` and CONTRIBUTING.
- Drop pragma lines from doc snippets.
- Fix the stale claim that owned scalar reads copy, in `docs/language-guide.md` (ownership and
  assignment sections) and `docs/language-cheatsheet.md`. That behavior was built and removed; see
  Phase 1 of [mut-and-linear-plan.md](mut-and-linear-plan.md).

Phase 10 results: the language guide's ownership section is one language, with lens spellings
described once and pure syntax as an appendix. Every guide snippet checks as its block says, except the
effect example, which needs a platform. The pure appendix checks with `--pure`, and the cheatsheet,
the Readme and the import example check too. Two cheatsheet claims were
wrong and are fixed: a `mut` read consumes its value, and `:=` returns the old value only when it
was not read first. Pragmas and `--mode` are gone from the listed docs. The `mode` field of
`languagePolicy` is removed from the host-bindings table. Stale comments are fixed in src and web,
and the playground's pure status label now reads `pure syntax`. The owned-lens hint in `types.ts`
no longer suggests `mut ~A` in pure mode, and the Go `spawn` message says "programs with shared
bindings". No diagnostic test expected either wording. `laminar.cst` was regenerated; only
`laminar-syntax.ts` changed. Not rewritten: prose that still says "pure mode" in the linear IR,
optimized IR, nominal types, wasm backend, and type-system pages, and in the Dual section of
`type-system.html`. The `demo-io` Readme still says "dual-mode sources".

## Phase 1 results

Measured in Phase R against `main` at `a5e9260f`, with read-only lenses.

The rewrite leaves the outer arrow of a named signature and a directly declared dependency
function reusable. A named definition must agree with its signature, and dependency entries
must be copyable. Nested callbacks are `once`. Written arrows take and return owned values,
except for lenses. The rewrite copies value reads with `dup` and marks dependency reads with
the calling convention for inferred parameters. This also works when a binding or a field
separates the read from the call.

Compared all 466 tracked `.lm` files without a dual pragma on `main` as standalone roots through
`analyzeProgram`: `main`'s compiler with its default policy, and this branch with `pure: true`. Both
used the Bun test helper's platform selection (legacy bindings where needed). Compared acceptance
and ordered diagnostic codes, start offsets and messages. This checks each file independently.
Package headers, hosted declarations and imports can fail before body checking, so these
results do not establish that a platform application runs or even links.

267 files gave the same result, including all 20 that `main` accepts. Of the 199 that differ, 193
add `pure-syntax`, counted here by the first restriction reported:

| Restriction | Files |
| --- | --- |
| Imports | 146 |
| `mut` | 33 |
| `derive schema` | 13 |
| `const` | 1 |

Many of these already held dual source despite having no pragma. Before read-only lenses the `mut`
count was 27. The other six are `platform.lm` and `entry.lm` files, whose lens types now say
`mut ~A`.

The remaining six are the same ones as before read-only lenses. Paths are relative to
`test/diagnostics/`.

- `codes/function-copy.lm` now passes. Its array copies a reusable top-level function.
- `codes/local-function-dependency.lm` reports `shared-closure` in place of
  `local-function-dependency`. The injected closure is single-use.
- `codes/throws-mismatch.lm` reports `shared-closure` before the throw mismatch. The callback
  escapes into a spawned closure.
- `codes/mode-mismatch.lm`, `type-mismatch-callback.lm` and `type-mismatch-not-function.lm`
  retain their codes and offsets. Their messages now show `mut` on owned types and lenses.
