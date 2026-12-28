# Fix the tests that already fail

**Status:** done; section 2 is also fixed now (see the note there). What was found, where it differs from the notes below:

- **1.** Any read of an opaque constant threw, in a single file too. Values are now marked before they are frozen,
  including opaque values nested in a constant, which would otherwise have been shown in reports.
- **2.** Neither the scanner nor error recovery is at fault. `A.B/c` can be read as a `dotted_type` or an
  `effectful_type`. After an edit, the reading that tree-sitter works on first reuses all that follows in one step, and
  the other can be dropped before precedence compares them. It happens in valid programs too. In 45,000 edits
  it happened 7 times, always with the same tokens and error status, and only the names of the nodes differed. The
  test now requires equal tokens and error status for every edit, allows 2 different shapes in 1,500, and
  keeps the reduced edit as a fixed case. To close the gap, stop the type rules of `laminar.cst` from overlapping
  (`effectful_type` with `dotted_type`, and `tuple_type` with `type_arguments`).
  Later, the priorities of the two `type_identifier`s were lowered so that the wrong reading is not ahead early. The
  reduced edit now agrees, 2 of the 45,000 edits still differ, and the test allows 1 in 1,500. The rest was
  [a task of its own](non-overlapping-type-grammar.md), which removed the overlapping type rules and the three
  type priorities; now 0 of the 45,000 edits differ and the test allows none.
- **8.** Evaluation was quadratic in the depth of a value: each step walked the whole value again, and keeping it copied
  the path to each part. Both are now linear, and the chain of 15,000 takes about 0.1 s instead of 4 s.

Recorded 2026-12-23 while finishing [simpler pure mode](../done/simpler-pure-mode-plan.md). There are 25
failing tests. Unless a section says otherwise, each one also failed on `main` at `a5e9260f`, before that
work merged. Most are stale expectations; sections 1 and 2 are bugs in the product.

18 of the 408 files under `test/`, and most of `parser-generator`, were not run, so there may be more.
Run the files by name, as below, not the full suite.

| # | Cause | Tests | Kind |
| --- | --- | --- | --- |
| 1 | Opaque constant is frozen, then marked | 1 | bug |
| 2 | Tree-sitter edit differs from a fresh parse | 1 | bug, complex |
| 3 | Unit id `source` against `/playground/main.lm` | 17 | stale tests |
| 4 | Checked-in `deep-update.lm.c` is out of date | 1 | stale artifact |
| 5 | Baseline tea-ui commit has the old lens spelling | 1 | stale fixture |
| 6 | Go race program has the wrong result ownership | 1 | stale test |
| 7 | No snippet for an annotated `own` parameter | 1 | missing coverage |
| 8 | Deep constant test exceeds 5 s | 1 | slow test |
| 9 | `where` clause errors have no diagnostic sample | 1 | missing coverage |

## 1. Reading an opaque constant through an alias throws

`test/opaque-interfaces.test.ts`, "carries opaque constants through imported and exposed constant aliases":

```text
TypeError: Attempting to define property on object that is not extensible.
    at markReported (src/reporting.ts:48)
    at src/eval-typed.ts:1929
```

`permanentValue` in `src/eval-typed.ts` freezes each decoded constant, so that a write through an alias is a
fault. `markReported` then runs `Object.assign(value, { $opaque })` on it. The test has an opaque constant
in an imported module, exposed and read through a second constant. A single-file version run with
`laminar run --target reference` works, so find what differs before fixing it.

Likely fix: mark the value before freezing it. Skipping frozen values in `markReported` would lose the
marker that hides an opaque value in reports.

## 2. An incremental tree-sitter parse differs from a fresh one (complex)

`parser-generator/editor/tree-sitter/laminar-parity.test.ts`, "a parse after an edit equals a fresh parse":

```text
examples/platforms/go-http/platform/Driver.lm: deleting 1 at 528 and inserting "/" parses differently from scratch
```

The test makes 1,500 seeded edits to files from the corpus, so changing any example changes which edits it
tries. It passes on `a5e9260f` for that reason only: the same mismatch was reproduced there with a
suitable edit. Reduce this edit to a small source and keep it as a fixed case. Then find
whether the external scanner's saved state or tree-sitter's own error recovery is at fault.

## 3. Tests expect the unit id `source`

- `test/web-inspect.test.ts`: 10 tests
- `test/optimized-ir/inspection.test.ts`: `scalar-native`, `incoming-lens`, `checked-cleanup`,
  `scoped-restoration`
- `test/optimized-ir/aggregate-integration.test.ts`: `bump`, `deep-update`
- `test/optimized-ir/boundary.test.ts`: "inspection adds optimized IR while retaining typed/linear/concrete
  views"

`inspectSource` gives custom source the path `/playground/main.lm`, so ids read
`module/%2Fplayground%2Fmain%2Elm/…`. The tests expect the default, `module/source/…`.

- In `web-inspect`, pass the playground path as the second argument of `rootDefinition`
  (`test/root-identity.ts`).
- The other seven compare printed IR with `prepareProgram(checkSource(source))`. Renaming the unit is not
  enough, because place numbers differ as well (`p46` against `p3`). Check the expected program the way
  `inspectSource` does.

## 4. `examples/deep-update.lm.c` is out of date

`test/optimized-ir/aggregate-baseline.test.ts`, "aggregate capture is deterministic, exact CLI assembly and
decomposed byte accounting". The compiler now emits `replace` before `find`, and numbers temporaries
differently. The test stops at the first mismatch, so check every artifact it reads. Regenerate them after
confirming that the output is at least as good and that the order is deterministic.

## 5. The tea-ui comparison builds an old commit

`test/boundary/retained-values-closure.test.ts`, "the comparison harness". It needs a git checkout.
`bench/tea-ui-arms.ts` extracts tea-ui from `1eee99e`, which predates read-only lenses, and builds it with
today's compiler. There `bytes: ~A` was writable and is now read-only, so `Schema.decodeBytes` gives
`lens-access-mismatch`.

Respell the extracted copy: `~A` to `mut ~A`, and `mut ~A` to `own ~A`. That is the inverse of
`inOpeningSpelling` in `test/platforms/opening-spelling.ts`. If the ABI 1 comparison is no longer useful,
delete the harness and its test instead. (Later, every test that needed an earlier commit was removed. The
harness stays, with its respelling in `bench/opening-spelling.ts`.)

## 6. The Go race test does not compile

`test/function-conversion-execution.test.ts`, "do not race, by the Go race detector". It is skipped unless
Go is selected:

```sh
LAMINAR_BACKENDS=go bun test ./test/function-conversion-execution.test.ts -t 'race detector'
```

In `sharedAcrossTasks`, the signatures of `deliver` and `work` end in `=> ()`, but starting a task needed an owned
result. Change both to `=> mut ()`. This was tried, and the test passes.

## 7. No snippet covers an annotated `own` parameter

`laminar-parity.test.ts`, "the corpus and the snippets exercise every alternative that can be reached",
reports `FnArg#5`. On `a5e9260f` it reported `Type#26` too. Add `'fn x(own ~A: ~A) ()'` to
`parser-generator/editor/tree-sitter/laminar-snippets.ts`. This was tried, and the accept parity tests pass.

## 8. The deep constant test is near its time limit

`test/computed-consts.test.ts`, "stops at a value nested too deeply to keep", builds a chain 15,000 deep.
It takes about 4 s alone and 7 s on a busy machine, against Bun's 5 s limit. Find out why so few steps take
so long, since a user's constant would be as slow. If the time is justified, use a smaller depth that
still reaches the limit, or give the test a longer timeout.

## 9. The `where` clause errors have no diagnostic sample

`test/diagnostics-coverage.test.ts`, "has a program for every code, or says why none reaches it". It came in
with `where` clauses, and fails on `main` at `f50a902b`. Five codes have no program:
`ambiguous-constraint`, `changing-specialization-recursion`, `invalid-where-clause`, `missing-constraint` and
`unsatisfied-method`. Add `test/diagnostics/codes/<code>.lm` for each, with its `.txt`.
`test/where-clauses.test.ts` has a small program for every one.

## Verify

```sh
bun test ./test/web-inspect.test.ts ./test/opaque-interfaces.test.ts ./test/computed-consts.test.ts
bun test ./test/diagnostics-coverage.test.ts
bun test ./test/optimized-ir/{inspection,boundary,aggregate-integration,aggregate-baseline}.test.ts
bun test ./test/boundary/retained-values-closure.test.ts
bun test ./parser-generator/editor/tree-sitter/laminar-parity.test.ts
LAMINAR_BACKENDS=go bun test ./test/function-conversion-execution.test.ts
```
