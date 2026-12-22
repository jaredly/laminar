# Simpler pure mode

Status: proposed. Task: [docs/tasks/simpler-pure-mode.md](../tasks/simpler-pure-mode.md).

## Goal

Dual mode becomes *the* language. Pure mode becomes a teaching syntax: a single file, chosen by a
CLI flag or a playground toggle, that is rewritten to dual mode before checking. It is also the
only input to the linear IR view. The checker, module graph, IR and backends stop carrying a mode.
The `// laminar: pure|dual` pragma is removed.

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
3. **Pure-only restrictions are syntactic.** The rewrite pass rejects `mut`, `const`,
   `type linear`, `once`/`linear` function types, `derive schema` and imports. Pure is
   single-file. These become pure-surface diagnostics, and `dual-only`, `mode-mismatch`,
   `unknown-mode` and `schema-mode` are deleted.
4. **CLI flag: `--pure`, not `--target pure`.** `--target` already picks the backend, and pure code
   must still run on `reference` and the other targets. `--pure` replaces `--mode` on
   `check`/`run`/`emit`/`test`. The programmatic APIs get a matching `pure?: boolean` source
   option.
5. **No mode flag guards the linear backend.** `requireLinearMode` goes away. Linear lowering
   rejects what it cannot express (shared reads, constants) with a backend error. Rewritten pure
   programs contain neither.
6. **Clean break.** Remove the pragma outright: no deprecation period and no "ignored pragma"
   warning. The `// laminar: ints …` pragma stays.
7. **Teaching examples move to `examples/pure/`.** The playground catalog takes the mode from
   that path. Every other pure-by-default file is migrated to dual source.

## Phases

### Phase 1: pure→dual rewrite and divergence inventory (complex)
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

### Phase 2: `pure` option end to end (complex)
- Add `pure?: boolean` to the compiler-core source options. When set, parse, rewrite, then check
  with the dual policy. Reject imports (single-file rule).
- Add `--pure` to the CLI next to `--mode` (`--mode` is removed in phase 7), and pass it through
  the test runner, hot runner and default platform.
- Add focused tests: pure restrictions, the single-file error, and diagnostics that point at the
  original pure source.

### Phase 3: linear lowering accepts rewritten programs (complex)
- Run `compileLinear` with `pure: true`, and make linear lowering handle whatever the dual checker
  now emits for all-`mut` programs (`once` closures, Copyable/Droppable evidence).
- Replace `requireLinearMode` with structural rejection inside lowering.
- Keep the existing linear/js tests passing through the pure path.

### Phase 4: migration script (simple)
- Write a one-off `scripts/migrate-pure.ts` that inserts `mut ` at the binder offsets from
  `rewritePure` and adds `// laminar: dual`. It edits text, so comments and formatting survive.
- Delete it in phase 7.

### Phase 5: migrate `.lm` corpora (simple)
- Move the teaching examples (`*-pure.lm` and the starter examples) to `examples/pure/`.
- Run the script over the remaining pure-default `.lm` files: platform apps, `test/diagnostics`,
  `bench`, `test/platforms`, schema fixtures.
- Regenerate the diagnostic `.txt` expectations and review the diffs against the phase 1
  inventory.

### Phase 6: migrate inline test programs (simple, lengthy; split by test directory if needed)
- Tests that check downstream behavior (IR, backends, platforms): convert the source strings to
  dual, using the script on extracted snippets.
- Tests that check pure ownership semantics: use `pure: true` where the behavior still holds, and
  delete them where decision 2 removes the behavior (copying a function held by an unannotated parameter).

### Phase 7: remove mode plumbing (simple)
- Delete `Mode`, `modes`, `declaredMode`, `resolvePolicy`, the `--mode` flag, the module-graph
  mode checks, the per-mode platform cache and the mode parameters in the test and hot runners.
- Strip every `// laminar: dual` line and delete `scripts/migrate-pure.ts`.
- Keep `declaredInts` and update its comment.

### Phase 8: remove policy branches from the checker (complex)
- Remove the `Policy` type. Delete `pureMode`, and the `linearTypes`/`plainBindings` options in
  `infer`, `check`, `builtins`, `builtin-modules`, `module-check`, `runtime-services` and
  `compatibility`, keeping only the dual branches.
- Remove `solver.singleUseFunctions` and `plainEntries`, and simplify the type printer's
  `linearTypes` argument.
- Delete the pure-only diagnostics, the `builtin-modules.test.ts` loop over both modes, and
  similar tests.

### Phase 9: playground toggle (simple)
- In `web/App.tsx`, replace the pragma lookup with a Pure/Dual button group. Examples under
  `examples/pure/` default to Pure.
- Pass the setting through the worker to `inspect.ts`. Show the Linear IR tab only in Pure.

### Phase 10: docs (simple)
- Rewrite the "Ownership modes" section of `docs/language-guide.md`: dual becomes the language,
  and pure becomes a short appendix on the teaching syntax.
- Update the cheatsheet, `src/frontend/help.ts`, the CLI help, `docs/architecture.md`,
  `CLAUDE.md` and CONTRIBUTING.
- Drop pragma lines from doc snippets.
- Fix the stale claim that owned scalar reads copy, in `docs/language-guide.md` (ownership and
  assignment sections) and `docs/language-cheatsheet.md`. That behavior was built and removed; see
  Phase 1 of [mut-and-linear-plan.md](../done/mut-and-linear-plan.md).
