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

### Phase 1: inventory and pin the new semantics (simple)

- List every example, test and doc that relies on an implicit `main` returning its last value or
  on a non-unit-result script (`grep -rn` the three test files plus `examples/`). Record the list
  in this plan's log.
- Convert each to an explicit `main`, or to a unit-valued final expression.
- Add failing tests that pin decision 2 (a script ending in `1 + 2` on a unit-`main` contract now
  runs and discards the value; a contract with a non-unit result and no `main` reports
  `platform/entry-needs-main`) and decision 4 (a broken top-level expression does not fail
  `laminar test`).

### Phase 1b: the test platform (complex)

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

### Phase 2: one classifier, one synthesizer (complex)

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

### Phase 3: `laminar test` ignores expressions (simple)

- In the test path (`src/test-runner.ts`, `src/compiled-test-runner.ts`, CLI `test`), load with
  expressions blanked. Update the pinned test from phase 1.
- Document it in `docs/language-guide.md` (tests section).

### Phase 4: TS hot engine cells (complex)

- Port the cell session shape (`HotStep {kind: 'cell'}`, `matchDocumentCells`, swap replacement)
  to `src/hot/ts-session.ts` and the web TS hot path, or explicitly decide it keeps using the
  synthesized entry. Prefer porting: the playground's TypeScript backend is currently the one
  place where a value-typed or broken expression still fails the run. If the port is large, land
  the minimum (cells for the default platform) and record the rest.
- Remove the fold-first-then-cells fallback in `checkPlaygroundDocument` (`web/platform.ts`) if the
  TS engine no longer needs the folded check.

### Phase 5: delete `implicit-main.ts` and update docs (simple)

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
