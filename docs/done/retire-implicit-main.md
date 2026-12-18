# Retire the implicit `main`

Follow-up to [`repl-feedback`](../done/repl-feedback.md) (item D) and the original
[`implicit-main`](implicit-main.md) plan. Main-less default-platform documents already run their
top-level expressions as REPL cells on the reference evaluator, the playground and the hot CLI
(`src/document-cells.ts`). Everything else still goes through `src/implicit-main.ts`. This plan
moves the rest onto the cell model and deletes the "implicit main" concept.

## Decisions (from the user)

- On compiled targets a failing top-level expression may **crash out**. No per-cell failure
  isolation, no value printing.
- `laminar test` ignores top-level expressions altogether.
- A platform is not one way of running a program, it is the only way. There is no standalone
  mode: `--no-default-platform` goes away, and the APIs that are platform-less today
  (`check --published`, `emit --export ... --header ...`, `emit --concrete`, `--runtime`, the
  standalone compiler APIs) take a platform like everything else. Tests that want a pure
  compiler run use a minimal test platform.

## Findings

- `wrapImplicitMain` (`src/implicit-main.ts`, 98 lines) is an AST rewrite inside module loading
  (`src/modules.ts:379`, option `implicitMain`), driven from `src/platform.ts`. It keeps every
  `loc`, so diagnostics point at the user's expression. It already behaves as "run the expressions
  in order, the first uncaught error aborts". So for compiled targets **no new lowering is needed**;
  the crash-out decision means the existing rewrite is already the right runtime shape.
- What is wrong with it is semantic and conceptual, not mechanical:
  1. Two parsers of "what is a top-level expression": `document-cells.ts` (cells) and
     `implicit-main.ts` re-import its classifiers. Two eligibility rules, two sets of diagnostics.
  2. The **last expression is the result** and must match the contract's `main` result type, so
     a script ending in `1 + 2` is a `required main interface` mismatch. Cells never had this
     problem (values are shown, not returned).
  3. The throws row of all expressions merges into one `main` row. Mostly defused by
     [`allow-toplevel-errors`](../done/allow-toplevel-errors.md), but strict mode and `check`
     still describe a function the user never wrote (`main is implicit` related note,
     `implicitMainLoc` plumbing through `platform.ts`).
  4. `laminar test` and compiled `run`/`build`/`emit` pay for expressions nobody wanted run
     (tests) and for a `main` they cannot see.
- Scope of the remaining users: `src/modules.ts` (option and `implicitMainLoc`), `src/platform.ts`
  (probe relabelling, `uncaughtMain`, `generatedStart`), three test files
  (`test/implicit-main.test.ts`, `test/platforms/implicit-main-characterization.test.ts`,
  `test/platforms/phase5-requirements.test.ts`), docs, and the TS hot engine
  (`src/hot/ts-session.ts`), which has no cells.

## Design decisions

1. **Keep the AST-level synthesis; stop calling it `main`.** One function in
   `src/document-cells.ts` (`synthesizeEntry`) builds the entry body from the same
   `splitDocumentCells` classification the cell path uses. It is the compiled-target lowering of
   cells: expressions in source order, each value dropped, first uncaught error aborts.
   `implicit-main.ts` is deleted. This is simpler than a new IR lowering and keeps diagnostics
   anchored to the user's code.
2. **Values are discarded, not returned.** The entry returns `()`. A contract whose `main` takes
   arguments or returns anything other than `()` must define `main` explicitly
   (`platform/implicit-main-args` generalises to `platform/entry-needs-main`, with the contract
   result type in the message). This removes "last expression is the result" and with it item 2
   above. It is a behavior change for scripts on explicit platforms that relied on it; those are
   inventoried in phase 1.
3. **Compiled targets print nothing for values.** Values are shown only by the cell paths
   (playground, hot CLI, `run --target reference`). Expression effects (`Console.line`, ...) still
   run.
4. **`laminar test` skips top-level expressions.** In test mode the document is loaded with
   expressions removed (blanked, offsets preserved, as `splitDocumentCells` already does), so a
   broken or slow expression cannot fail or delay a test run, and they are not type-checked in
   that mode.
5. **Diagnostics name the expression, not a function.** Strict-mode errors keep the
   `uncaught-error` at the expression's own location (the generated-call offset plumbing,
   `generatedStart`, stays only for the default platform's `Driver.run(...)` wrapper). The
   "`main` is implicit" related note and `implicitMainLoc` go away.
6. **No standalone mode.** `--no-default-platform` and last-value printing are removed. Every
   run, check and emit selects a platform; the default is the bundled one. A minimal
   **test platform** (`requires main: () -> ()`, no throws row, no effects, plus a single
   `print` hosted op only if inventory shows tests need it) replaces the flag for compiler and
   IR tests. It lives under `examples/platforms/` so the platform tooling treats it like any
   other. The platform-less APIs listed above gain a platform parameter, defaulting to the
   bundled platform at the CLI and to the test platform in test helpers.
7. **Explicit-platform apps with no `main` and no expressions** keep
   `platform/missing-requirement`; the default platform keeps its empty `main`.

## Phases

### Phase 1: inventory and pin the new semantics (simple) (complete, see Log)

- List every example, test and doc that relies on an implicit `main` returning its last value or
  on a non-unit-result script (`grep -rn` the three test files plus `examples/`). Record the list
  in this plan's log.
- Convert each to an explicit `main`, or to a unit-valued final expression.
- Add failing tests that pin decision 2 (a script ending in `1 + 2` on a unit-`main` contract now
  runs and discards the value; a contract with a non-unit result and no `main` reports
  `platform/entry-needs-main`) and decision 4 (a broken top-level expression does not fail
  `laminar test`).

### Phase 1b: the test platform (complex) (complete, see Log)

- Create the minimal test platform and a test helper that selects it.
- Migrate every `--no-default-platform` user (about 20 test files, `Readme.md`, docs) to it,
  using the phase 1 inventory to decide which need `print`. Regenerate IR and emitted-code
  snapshots once; the platform's wrapper is tiny and stable.
- Give `check --published`, `emit --export ... --header ...`, `emit --concrete`, `--runtime`
  and the standalone compiler APIs a platform parameter, and delete the platform-less code
  paths they used. `src/compiler-core.ts` keeps its explicit-inputs shape; the platform is one
  more input.
- Keep `--no-default-platform` working as a deprecated alias until phase 5 deletes it, so the
  migration can land incrementally.

### Phase 2: one classifier, one synthesizer (complex) (complete, see Log)

- Move the eligibility and body-building logic into `src/document-cells.ts` as `synthesizeEntry`,
  driven by `splitDocumentCells`' classification. Same output as today except for decision 2
  (every expression is dropped; the tail is `()`).
- `src/modules.ts`: rename the `implicitMain` option to `entry` and `implicitMainLoc` to
  `entryLoc` mechanically first, then apply decision 5 in `src/platform.ts` (drop the "implicit"
  note, keep `uncaughtMain` pointing at the expression).
- Keep `unreachable-top-level-expression` and `implicit-main-args` behavior, with the new code
  for non-unit contracts.
- Complex because it touches module loading and the platform probe, and the diagnostics
  relabelling in `platform.ts` is subtle.

### Phase 3: `laminar test` ignores expressions (simple) (complete, see Log)

- In the test path (`src/test-runner.ts`, `src/compiled-test-runner.ts`, CLI `test`), load with
  expressions blanked. Update the pinned test from phase 1.
- Document it in `docs/language-guide.md` (tests section).

### Phase 4: TS hot engine cells (complex) (complete, see Log)

- Port the cell session shape (`HotStep {kind: 'cell'}`, `matchDocumentCells`, swap replacement)
  to `src/hot/ts-session.ts` and the web TS hot path, or explicitly decide it keeps using the
  synthesized entry. Prefer porting: the playground's TypeScript backend is currently the one
  place where a value-typed or broken expression still fails the run. If the port is large, land
  the minimum (cells for the default platform) and record the rest.
- Remove the fold-first-then-cells fallback in `checkPlaygroundDocument` (`web/platform.ts`) if the
  TS engine no longer needs the folded check.

### Phase 5: delete `implicit-main.ts` and update docs (simple) (complete, see Log)

- Delete `src/implicit-main.ts`; rewrite the three test files against `synthesizeEntry`
  (rename `implicit-main*.test.ts` to `entry-*.test.ts`).
- Delete the `--no-default-platform` flag, `--default-platform`, and the standalone code paths
  and their documentation (language guide's "pure compiler demonstration" paragraph,
  `Readme.md`). `examples/1-plain-fns.lm` documents its output as a cell value instead.
- `docs/language-guide.md`: replace the "implicit `main`" paragraph with the cell rule, the
  crash-out rule for compiled targets, and the `entry-needs-main` requirement. Update
  `docs/platform-author-guide.md` where it mentions implicit `main`. Move
  `docs/plans/implicit-main.md` to `docs/done/` with a note pointing here.

## Order and verification

Phase 1 first (it fixes the semantics in tests). 1b before 2, so the compiler tests no longer depend on standalone mode. 2 before 3, 4, 5. 3 is independent of 4. Each
phase is its own commit. Targeted tests only (`bun test ./test/<file>.test.ts`; preview
`bun run test:changed --dry-run` first, since module-loading changes select the full suite),
plus `bun run typecheck` and `bun run format:check` before each commit.

## Risks

- Decision 2 breaks scripts on explicit platforms that returned a non-unit last value. Phase 1's
  inventory bounds this; the fix per script is one explicit `main`.
- Phase 2 touches the platform probe's relabelling; the characterization tests in
  `test/platforms/implicit-main-characterization.test.ts` are the safety net, so keep them
  passing (renamed, not weakened) except where decision 2 or 5 deliberately changes the answer.
- Phase 1b is the largest single change: it touches many test files and several public
  entry points (`check --published`, `emit --export`). `emit --concrete` and `--runtime` may
  depend on the platform-less path in ways not yet inspected; phase 1b starts by auditing them.
- Phase 4 may be larger than it looks; the plan allows landing a minimal slice.

## Open questions

None blocking. If you would rather compiled targets *print* the final expression's value (as
`--no-default-platform` scripts did), that is a new phase after 2 and needs a value printer in
compiled code; it is deliberately out of scope here.

## Log

### Phase 1 inventory

**Examples and platform apps: nothing to convert.** Every platform contract under `examples/`
requires a unit `main` result (`examples/platforms/*/platform.lm`, the sqlite and tea-ui
`main :: (...) => ()` requirements, and `src/default-platform.ts`). A main-less app on a unit contract
can only type-check with a unit tail, so decision 2 changes its behavior not at all. Explicit
`main` apps are unaffected. The only examples whose value matters are the standalone ones below.

**Standalone examples (last-value reliance, no platform):** `examples/1-plain-fns.lm` (tuple tail),
`2-little-lens.lm` and `bump.lm` (`x` tail), `deep-update.lm` (`x` tail), `dual-share.lm` (tuple tail),
`generic.lm` (tuple tail), `unions.lm` (tuple tail). Their values are pinned by tests and goldens, so
none are converted in phase 1: `test/platforms/default-platform.test.ts:197` expects `[25,15]` from
`1-plain-fns`, `test/optimized-ir/*` and `test/ts/readability.test.ts` compare emitted goldens, and
`examples.sh` regenerates them. Phase 1b moves them to the test platform (where a `print` is added)
and regenerates the goldens once.

**Three test files: old behavior left for later phases.** Not edited in phase 1, because decision 2
or 5 deliberately changes the answer:

- `test/implicit-main.test.ts`
  - 30-64, 66-90, 108-118, 191-216: the fold's tail is the last expression (`main.body` is a `let`
    chain ending in the last expression). Phase 2 makes the body drop every value.
  - 161-174: pins `implicit-main-args`. Phase 2 renames it to `platform/entry-needs-main`.
  - 292-307: `run --no-default-platform` prints the last value (`42`). Phase 1b (test platform) and
    phase 5 (flag removed).
  - 309-328: standalone trailing `42` (the explicit and implicit halves). Phase 1b.
  - 219-260 (round-trip) and 330-336 are not pinned to the old tail; left alone.
- `test/platforms/implicit-main-characterization.test.ts`
  - 79-92: `Console.print("hi")` then `1 + 2` on a unit contract is `type-mismatch` at `C`. Decision 2
    deletes this answer. Phase 2 flips it; the new `it.failing` directly below is its mirror.
  - 94-119, 121-137, 141-172: unaffected (throws, module expressions, explicit main, unreachable).
- `test/platforms/phase5-requirements.test.ts`
  - 280-296: pins `platform/implicit-main-args`. Phase 2 renames it.
  - 306-326: `main :: () => Int` with a unit tail expects `type-mismatch` and the "main is implicit"
    note. Decision 2 turns this into `platform/entry-needs-main`. Phase 2 flips it. The `helper` branch
    is unaffected.
  - 328-336: `main :: Int` (a non-function requirement) with a trailing `1` expects
    `platform/missing-requirement`. Decision 2 does not say which code wins; phase 2 must decide.
  - 338-362: asserts the "main is implicit" note is absent. Decision 5 removes the note, so this stays
    true and the assertion is harmless.

**`--no-default-platform` users, grouped by what they need.** Phase 1b must add `print` only where
a printed final value is asserted.

*Assert a printed final value (need `print` on the test platform):*
- `test/implicit-main.test.ts:277` (the `run` helper behind the value-print pins)
- `test/platforms/default-platform.test.ts:197` (`1-plain-fns`, expects `[25,15]`)
- `test/wasm/cli.test.ts:20,59` (`run` expects stdout `3\n`)
- `test/ts/phase8.test.ts:168,177` (`run` expects stdout `42`, and the exact-integer run)
- `test/hot-cli-runner.test.ts:48` (prompt loop: `42 : Int`; a REPL cell, decide in 1b)
- `CLAUDE.md:16`, `CONTRIBUTING.md:5`, `Readme.md:15`, `docs/language-cheatsheet.md:192`,
  `docs/language-guide.md:903,939-940`, `docs/hot-reload.md:34`, `docs/wasm-backend.md:13`
  (docs showing a printed final value; these are docs, edit in phase 5, or in 1b when the command
  changes)

*Emit, check or status only (no `print` needed; goldens regenerate in 1b):*
- `test/compiler.test.ts:101,120` (`emit --concrete`, and the target emit)
- `test/item-store.test.ts:289,298,314,322` (cache: check only)
- `test/deferred-type-errors-defaults.test.ts:103` (exit status and diagnostic text)
- `test/throws-execution.test.ts:181` (source uses `print` already; exit status only)
- `test/linear-lowering.test.ts:1190` (exit status and stderr)
- `test/lens-specialization.test.ts:84` (emit to Go)
- `test/ts/phase8.test.ts:153` (emit with `--ints exact`)
- `test/ts/readability.test.ts:48` (emit golden)
- `test/optimized-ir/aggregate-baseline.test.ts:57`, `boundary.test.ts:218`, `capture-aggregate.ts:47`,
  `capture-aggregate-stage2.ts:27`, `capture-aggregate-stage3.ts:28`, `capture-aggregate-stage4.ts:29`,
  `capture-aggregate-stage5.ts:29`, `capture-aggregate-stage6.ts:31`, `capture-stage7.ts:25`
  (emit goldens for `examples/*.lm`)
- `examples.sh` (regenerates the standalone emit goldens)

*Flag behavior itself (pins the deprecated alias; phase 5 deletes):*
- `test/platforms/default-platform.test.ts:213,235,280,285` (`--default-platform` and
  `--no-default-platform` rejection and alias)

*CLI and source references (not users, listed for the phase 5 deletion):*
- `cli/laminar.ts:33,129,187,551`, `src/hot/cli-runner.ts:41`

*Historical docs, left alone:* `docs/done/*`, `docs/plans/implicit-main.md`,
`docs/tasks/default-platform-value-main.md`, `docs/plans/direct-layout-matching-inventory.md`.

**New pins (all `it.failing`, so the suite stays green):**

| Decision | File | Flips in |
| --- | --- | --- |
| 2: `1 + 2` ending on a unit contract runs | `test/platforms/implicit-main-characterization.test.ts` | phase 2 |
| 2: non-unit contract with no `main` reports `platform/entry-needs-main` | `test/platforms/phase5-requirements.test.ts` | phase 2 |
| 4: broken top-level expression does not fail `laminar test` | `test/implicit-main.test.ts` | phase 3 |

Phase 2 must delete the `1 + 2` pin at line 79-92 at the same time it flips the new test.

### Surprises

- Bun 1.4.2 supports `it.failing` (the plan's `test.failing`). The file style uses `it`, so the new
  pins use `it.failing`.
- `laminar test` on a header-less file with a broken expression reports
  `platform/missing-requirement` ("Application must supply value main") rather than the expression's
  error. The same file without the broken line passes. The headerless path is a second implicit route.
- Phase 5 line 328 ("`main :: Int` with a trailing `1`") is ambiguous under decision 2 (it is not a
  function, so `entry-needs-main` does not obviously apply).
- The shell's `grep` is ugrep, which does not accept `--exclude-dir`; inventory used `rg`.


### Phase 1b: the test platform

- Added `examples/platforms/test-platform` as an ordinary local platform package: contract
  `local:test-platform`, `requires { main :: () => () }`, no throws row or effects,
  `exposes [Console]`, and one pure hosted operation `Console.print :: (String) => ()`.
  A unit-returning `entry.lm` wrapper (`platformRun`) and adapters for `c-native`, `go-native`,
  `ts-node`, and `wasm-direct-node` use the same package/config tooling as every other platform.
  `apps/print.lm` exercises the operation end to end.
- Added `test/platforms/test-platform.ts`: `testPlatformDirectory`, `TEST_PLATFORM_RELATIVE`,
  `testPlatformHeader`, `testPlatformSelection()` (the compiler authority resolved through
  `prepareProject`), and `testPlatformId()`. `test/platforms/test-platform.test.ts` pins the
  contract, helper behavior, strict `check`, and `run --target ts` output of `Console.print`.
- Migrated all `--no-default-platform` test/doc/script users to the test platform:
  - CLI tests now pass `--platform <test-platform-dir>` (`examples.sh` uses the relative path);
    direct frontend/compiler API test callers go through `test/backend/checked-source.ts` (which
    supplies the test platform selection by default and still selects `test/platforms/legacy-host`
    for fixtures that use the removed ambient globals). `test/testing*.ts`, `test/compiled-*`,
    `test/hot-*`, and `test/platforms/stage5-legacy-removal.test.ts` use the same selection.
  - `test/builtin-migration.test.ts` now checks against an explicit test-platform selection and
    accepts `platform/unauthorized-operation`/`platform/unauthorized-task` for moved host services.
  - Docs (`Readme.md`, `CLAUDE.md`, `CONTRIBUTING.md`, language guide/cheatsheet, `wasm-backend.md`,
    `hot-reload.md`) show `--platform examples/platforms/test-platform` and describe
    `--no-default-platform` as its deprecated alias. CLI/hot-runner help and comments updated.
- Platform parameter and deleted platform-less paths:
  - `SourceOptions.platform` plus `requirePlatform`/`withPlatform` in `src/frontend.ts`; source
    checking/tests and `src/compiler-core.ts` resolve the platform before checking. Missing input
    throws `CompileError('usage', 'missing-platform', ...)` rather than silently using an ambient
    platform. `src/compiler-core.ts` keeps its explicit-inputs shape; `platform` is another input.
  - Added `defaultPlatformSelection(mode?)` in `src/default-platform.ts` (cached per mode) and
    `localPlatformSelection(directory)` in `src/platform-project.ts` (validates the local package
    contract/config and returns its compiler selection). CLI defaults the compiler platform to
    `laminar:default`, `--platform` selects any local package (or `laminar:default`), and the
    deprecated `--no-default-platform` maps to the test platform. REPL/playground default checks
    pass the bundled platform explicitly.
  - `check --published`, `emit --export ... --header ...`, and standalone `--runtime` receive the
    platform through the CLI's `programOptions`. Audit of `emit --concrete`: standalone already used
    the source compiler path; platform applications now also support it (via `compileBoundary`,
    re-exported from `src/boundary/index.ts`) and emit concrete IR. Audit of `--runtime`: the
    standalone TS emit path is parameterized and tested; platform-application artifacts still reject
    `--runtime` as before (`default-platform.test.ts` pins this), so supporting an external runtime
    in the full platform-app lane remains open.
  - `test/platforms/default-platform.test.ts` now checks `emit --concrete` success on the test
    platform app instead of listing it as unsupported; alias/conflict pins remain. `examples.sh`
    uses `--platform`.
- Surprises / fixes:
  - `canonicalElaboration` dropped a definition's own (unreferenced) global binding, so cached CI
    item-cache runs lost source-shaped function display names in C/Go/TS output (`_kw_function`).
    Retained the self global in canonical elaborations; cached and uncached goldens agree again.
  - `examples/*.lm` were not rewritten into platform applications or given headers: tests read them
    as pure compiler sources (including `checkSource` fixtures and IR goldens), and adding a platform
    header would move them into the application artifact lane. They now select the test platform as
    their compiler authority and their emitted output/IR goldens remain byte-identical, so no golden
    files needed regeneration. The test platform's `apps/print.lm` covers the platform wrapper/print
    path instead. (If phase 2/5 wants these examples as platform apps, that is still a follow-up.)
  - `src/hot/cli-runner.ts` treats a default-platform definitions-only document as REPL input rather
    than synthesizing an empty entry; hot CLI tests keep passing without the removed standalone flag.
  - `test/module-backends.test.ts`, `test/builtin-member-resolution.test.ts`, and
    `test/compiled-single-build.test.ts` had direct-import cleanup from the checked-source migration.
  - `bun run web:platforms` regenerated `web/bundled-platform-files.ts` so the new test platform is
    embedded just like other playground platforms.
- Targeted tests run (all passing unless noted):
  - `bun run typecheck`; `bun run format:check` (with `bun run format` applied first).
  - `test/platforms/test-platform.test.ts`, `default-platform.test.ts`, `stage5-legacy-removal.test.ts`.
  - `test/compiler.test.ts`, `host-exports.test.ts`, `wasm/cli.test.ts`, `ts/phase8.test.ts`,
    `ts/readability.test.ts`, `examples.test.ts`, `item-store.test.ts`, `lens-specialization.test.ts`,
    `implicit-main.test.ts`, `hot-cli-runner.test.ts`, `hot-cli.test.ts`, `hot-session.test.ts`,
    `doc-comments.test.ts`, `throws-execution.test.ts`, `linear-lowering.test.ts`,
    `deferred-type-errors-defaults.test.ts`, `deferred-type-errors.test.ts`, `testing.test.ts`,
    `testing-execution.test.ts`, `compiled-single-build.test.ts`, `compiled-failure-outcomes.test.ts`,
    `emit-cache.test.ts`, `item-cache.test.ts`, `unit-cache.test.ts`, `builtin-migration.test.ts`,
    `builtin-member-resolution.test.ts`, `module-backends.test.ts`, `module-integration.test.ts`,
    `module-interfaces.test.ts`, `module-scopes.test.ts`, `modules.test.ts`, `method-calls.test.ts`,
    `impl.test.ts`, `mutual-recursion.test.ts`, `opaque-*.test.ts`, `nominal-union.test.ts`,
    `parser-recovery.test.ts`, `source-units.test.ts`, `record-defaults-schema.test.ts`,
    `schema-stage*.test.ts`, `web-platforms.test.ts`, plus `optimized-ir/boundary.test.ts`,
    `copy-read.test.ts`, `focus.test.ts`, `target-structure.test.ts`, and `ts/views.test.ts`.
  - `test/optimized-ir/aggregate-baseline.test.ts` emitted C differs only in function order from the
    checked-in golden for this worktree's source path (path-dependent concrete ordering); not caused
    by the platform migration.

### Phase 2: one classifier, one synthesizer

- `src/document-cells.ts` now owns entry synthesis. `classifyDocumentItems` is the one classifier
  (explicit `main`, another binding of `main`, top-level expressions), used by both
  `splitDocumentCells` and the new `synthesizeEntry`. `synthesizeEntry` encodes the compiled-target
  cell rule: every authored expression becomes a `let _ = expr` in source order, the entry ends in
  `()`, and values are never returned. It keeps `unreachable-top-level-expression` for expressions
  beside an explicit `main`, the bundled default platform's empty definition-only `main`
  (`allowEmpty`), and ignores linked/probe text at or after `linkStart`. `src/implicit-main.ts` is
  reduced to a re-export until phase 5 deletes it.
- Decision 2: the contract's `main` signature and result type are passed to `synthesizeEntry`
  (`EntryContract`: signature text, result text, arity, `unitResult`). A contract whose `main` takes
  arguments or returns anything other than `()` and has expressions but no explicit `main` reports
  `platform/entry-needs-main` at the first expression, with the contract signature/result type in
  the message; `platform/implicit-main-args` is gone.
- `main :: Int` decision: entry synthesis runs only when the contract's `main` is a callable
  (`fn` type) requirement. A non-function `main` value requirement is never synthesized from
  expressions, so an app with a trailing `1` and `main :: Int` keeps `platform/missing-requirement`
  ("Application must supply value main"). This stays consistent with decision 2: there is no
  function signature to satisfy or report.
- `src/modules.ts`: `implicitMain` -> `entry`, `implicitMainLoc` -> `entryLoc`, using
  `synthesizeEntry`; the old `implicit-main-args` error path now surfaces `entry-needs-main` through
  the same prefixed `fail`.
- Decision 5 in `src/platform.ts`: dropped the "`main` is implicit" related note and all
  `implicitMainLoc`/entry-loc plumbing; `reportMismatch` no longer threads an implicit flag; the
  dead probe-priority catch block for an implicit main contract mismatch is removed (synthesis now
  refuses non-unit/argument contracts before checking). `uncaughtMain` locates the definition via its
  elaboration source loc (the first top-level expression for a synthesized entry), marks that
  expression with a label about the expression rather than `main`, emits no related note, and keeps
  `generatedStart` for the default platform's appended `Driver.run` wrapper (explicit platforms use
  `linkStart`).
- Tests:
  - `test/platforms/implicit-main-characterization.test.ts`: deleted the old `1 + 2` type-mismatch
    pin, flipped the decision-2 `it.failing` pin to `it`, and removed the implicit-note assertions.
  - `test/platforms/phase5-requirements.test.ts`: renamed the args pin to `platform/entry-needs-main`
    (checking the contract signature), flipped the non-unit contract pin, changed the
    main/helper-note test to expect `entry-needs-main` for `main` and no implicit note for `helper`,
    and pinned `main :: Int` keeping `platform/missing-requirement`.
  - `test/implicit-main.test.ts`: tests now call `synthesizeEntry`; expected bodies drop every
    expression and end in `()`; args test expects `entry-needs-main` and a new non-unit result test
    checks the result type in the message. The decision-4 `it.failing` pin stays failing until phase 3.
  - `test/platforms/default-platform.test.ts`: the phase 1 inventory missed this one: the default
    platform check of `examples/1-plain-fns.lm` used to fail with `required main interface` because
    its final tuple was the entry result; under decision 2 the value is discarded, so the check now
    succeeds while the standalone test-platform reference run still prints `[25,15]`. Updated the
    test accordingly.
- Surprises:
  - Removing `entryLoc` from `platform.ts` left `uncaughtMain` needing to distinguish explicit
    `main` from a synthesized entry; it uses the elaboration source loc and treats a source that
    starts with `fn` at that loc as explicit (a top-level expression can never be a `fn`
    definition).
  - `ModuleUnit.entryLoc` is still recorded by `src/modules.ts` as the renamed field but has no
    reader after decision 5; it can be deleted with `implicit-main.ts` in phase 5.
- Targeted verification: `bun test ./test/implicit-main.test.ts
  ./test/platforms/implicit-main-characterization.test.ts ./test/platforms/phase5-requirements.test.ts
  ./test/document-cells.test.ts` (59 pass), `./test/platforms/default-platform.test.ts
  ./test/platforms/allow-toplevel-errors.test.ts` (41 pass), `./test/platforms/phase2.test.ts
  ./test/platforms/effect-identities.test.ts ./test/platforms/test-platform.test.ts
  ./test/modules.test.ts ./test/web-platforms.test.ts` (64 pass), `bun run typecheck`,
  `bun run format:check`.

### Phase 3: `laminar test` ignores expressions

- `src/document-cells.ts` gains `blankExpressions(source, linkStart)`: every top-level expression
  before `linkStart` is replaced by spaces of its own length (line breaks kept, so every offset is
  preserved); items at or after `linkStart` are the platform's own appended text and are kept.
  `linkStart` defaults to the end of the source. A source that does not parse cleanly is returned
  unchanged.
- `src/test-runner.ts` `selectTests` blanks the document before `checkTests` when the file parses
  cleanly and is an application the CLI would assemble (header-less, so the bundled default
  platform, or a single `app` header). `TestOptions.linkStart` carries where platform-appended
  text begins (default: end of source). Files with other headers (platform packages), or that do
  not parse cleanly, are checked as written so their errors still report.
- CLI test preparation (`cli/laminar.ts`, `runPlatformCommand`) also blanks top-level expressions
  before `prepareProject`, so the project check never type-checks or rejects them; `runTests` and
  `runCompiledTests` both go through `selectTests`, lowering only tests from the blanked source.
- `PreparedPlatformProject` now exposes `linkStart`: `prepareProject` and `prepareDefaultPlatform`
  report where appended link/prompt text starts in `root.text`, and the CLI test path passes it in
  `TestOptions`. This keeps the platform's appended link (e.g. the test platform's
  `fn platformRun() { main() ... }`) intact while blanking only the user's expressions.
- `test/implicit-main.test.ts`: the decision-4 `it.failing` pin is now a passing `it`; a second
  case covers an explicit-platform application with an explicit `main` and a broken expression
  (which would otherwise be `platform/unreachable-top-level-expression`). Both exit 0 with empty
  stderr and `1 passed, 0 failed`. The `platform/missing-requirement` report phase 1 saw on a
  header-less file was the broken expression's `unbound-name` going through the platform probe;
  blanking removes it.
- `test/document-cells.test.ts`: tests cover in-place blanking with preserved offsets, keeping
  platform text after `linkStart`, and leaving unparseable sources unchanged.
- `docs/language-guide.md` (tests section): `laminar test` ignores top-level expressions.
- Targeted verification: `bun test ./test/document-cells.test.ts ./test/implicit-main.test.ts`
  (37 pass), plus the testing/platform suites listed in the preceding phases,
  `bun run typecheck`, and `bun run format:check`.

### Phase 4: TS hot engine cells

- `src/hot/ts-session.ts` now has the same document-cell session shape as the reference session:
  `#cells`, `#cellMode`, `#started`, `#cellSerial`, `#cellsEnded`, `#cellRun`, `#checkSource`,
  `#startDocumentCell`, `#planCells`/`#adoptCells` (`matchDocumentCells` swap replacement), and the
  `HotStep {kind: 'cell'}` path in `advance` (failing cells are reported and the rest still run;
  superseded cells are dropped after an edit). `start` compiles a cells document declarations-only
  (`startHotTsDocument(..., {declarationsOnly: true})`), so its platform entry is not run; a fully
  definition-only document with no entry also no longer keeps a paused platform entry execution.
  Document cells run on the live document runtime (`runRt`), while prompt cells keep a fresh
  scheduler runtime; both register declarations through the long-lived REPL runtime/table.
- `src/hot/ts-runtime.ts`: extracted `startHotTsCell` (registration + compile + TS result decoding
  + trap conversion) from `evalHotTsCell`, so document cells can suspend and resume through the
  session while prompt cells keep the one-shot synchronous path (`evalHotTsCell`). Exported
  `hotTsCellError` for the session's start-error path.
- Web TS hot path: `web/hot.worker.ts` now requests `cells: true` for both engines, drops the
  reference-only adoption guard so cell documents are checked in cell shape by both engines, and
  skips TS result decoding for a cells document's valueless completion. `web/platform.ts` comment
  updated for the platform entry wording.
- `checkPlaygroundDocument` fallback: kept. The TS hot engine no longer needs the folded check, but
  the fold-first strict check in `checkPlaygroundDocument` is still the single-check path that
  gives one-shot run workers a runnable folded program and lets an inspection-then-Run share the
  checker cache entry (`test/web-run-checked.test.ts`, `test/checker-cache.test.ts` pin both).
  Checking cells-only there makes one-shot workers recheck and splits the inspection cache key.
- Tests:
  - `test/document-cells.test.ts`: the document-cell session and reload suites now run against
    both `reference` and `ts` (`createTsHotSession`), covering cell order and values, failing and
    broken cells continuing, edited-cell replacement with stale ids, declarations-only reloads,
    queued cell removal/addition, gaining cells, and stop.
  - `test/web-hot-session.test.ts`: added TS engine coverage for document cells, value plus
    failing cells through the checker, prompt cells after document cells, and in-place cell
    replacement on hot swap.
- Targeted verification: `bun test ./test/document-cells.test.ts ./test/web-hot-session.test.ts
  ./test/web-run-checked.test.ts ./test/checker-cache.test.ts ./test/hot-ts.test.ts
  ./test/web-hot-worker.test.ts ./test/hot-session.test.ts ./test/hot-runtime.test.ts` (100 pass),
  `bun run typecheck`, `bun run format:check`.

### Phase 5: delete `implicit-main.ts` and update docs

- Deleted `src/implicit-main.ts` (the phase 2 re-export) and `ModuleUnit.entryLoc`. Renamed
  `test/implicit-main.test.ts` -> `test/entry.test.ts` and
  `test/platforms/implicit-main-characterization.test.ts` ->
  `test/platforms/entry-characterization.test.ts`; both already exercised `synthesizeEntry`
  (phase 2), so only stale comments and a temp-dir prefix changed. `phase5-requirements.test.ts`
  keeps its name; its negative "main is implicit" assertions stay true.
- Deleted `--no-default-platform` and `--default-platform`: CLI parsing and help
  (`cli/laminar.ts`), the `HotCommandRequest.standalone` field and its `checkPlaygroundSource` /
  `playgroundPromptChecker` arguments (`src/hot/cli-runner.ts`), and the "use
  --no-default-platform ..." hint on the unsupported-flags error.
- Removed last-value printing from the CLI: `printResult` and its call sites (the headerless
  `run --target reference` script result and the `linear`/`js` run result) are gone; a run prints
  only what the program writes. The C/Go/native, direct Wasm and generic TS hosts still print
  their own entry result protocol for pure compiler runs; removing that is backend surgery
  outside this phase (follow-up if wanted).
- Tests updated where they pinned the flags or the printed result:
  `default-platform.test.ts` (flag loops removed; the synthesized-entry run now expects empty
  stdout; unknown-flag diagnosis pinned), `entry.test.ts` (the script run now expects no stdout),
  `deferred-type-errors-defaults.test.ts` (reference and js runs print nothing; the ts module's
  result protocol still prints `2`). `wasm/cli.test.ts`, `ts/phase8.test.ts` and the native half
  of `compiler.test.ts` keep their printed values (backend protocols, unchanged).
- Docs: `Readme.md`, `CONTRIBUTING.md`, `CLAUDE.md`, `docs/language-guide.md` (cells paragraph,
  the pure compiler demonstration paragraph, and the implicit-`main` paragraph replaced with the
  synthesized-entry rule, the compiled-target crash-out rule and `platform/entry-needs-main`),
  `docs/language-cheatsheet.md`, `docs/hot-reload.md`, `docs/platform-author-guide.md`
  (`implicit-main-args` -> `entry-needs-main`), `docs/linear-ir.md` (no JSON-line result),
  `docs/tasks/implicit-main.md` (link). `examples/1-plain-fns.lm` gained a comment documenting
  its output as a cell value (the emitted goldens are unchanged; comments do not reach them).
- Moved `docs/plans/implicit-main.md` to `docs/done/implicit-main.md` with a historical note
  pointing here.
- Targeted verification: `bun test ./test/entry.test.ts
  ./test/platforms/entry-characterization.test.ts ./test/platforms/phase5-requirements.test.ts
  ./test/document-cells.test.ts` (70 pass), `./test/platforms/default-platform.test.ts
  ./test/platforms/test-platform.test.ts ./test/deferred-type-errors-defaults.test.ts
  ./test/deferred-type-errors.test.ts` (341 pass), `./test/compiler.test.ts
  ./test/hot-cli-runner.test.ts ./test/hot-cli.test.ts ./test/wasm/cli.test.ts
  ./test/ts/phase8.test.ts ./test/ts/readability.test.ts` (56 pass),
  `./test/optimized-ir/boundary.test.ts ./test/examples.test.ts ./test/item-store.test.ts`
  (44 pass), `./test/modules.test.ts ./test/module-integration.test.ts` (34 pass),
  `bun run typecheck`, `bun run format:check`.

### Final verification

- Final integration testing found that `synthesizeEntry`'s bundled empty-entry path
  (`allowEmpty`, used by the default platform for definition/test-only documents) prepended the
  synthesized `main` before the file's imports. Once Phase 3 blanked top-level expressions, a
  test command on an application with imports hit `import-position`. Fixed by inserting the
  empty entry after leading headers and imports; pinned by `test/module-integration.test.ts`
  ("CLI supplies canonical filesystem identity, source root, tests and diagnostics") and covered
  by the entry/document-cell suites (70 pass). All phases complete; plan moved to
  `docs/done/retire-implicit-main.md`.
