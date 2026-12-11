# Uncaught errors in top-level items and at platform boundaries

Status: landed (2026-12-10). Original request:
[`docs/tasks/allow-toplevel-errors.md`](../tasks/allow-toplevel-errors.md). The platform case
was added the same day; see [Platform applications](#platform-applications).

## Landed behavior and per-target limits

Implemented in phases 0-8; this section records what shipped.

- **Reference.** `run` exits nonzero and prints `<file>: error [uncaught-error]: <value>` on
  stderr, using the CLI's `BackendDiagnostic` formatting. The value is source-style, e.g.
  `Failed(2)`.
- **TypeScript.** Prints `laminar uncaught error: <value>` on stderr and exits 1; a program-level
  `try` cannot catch it. In async-cli the host driver puts the case on stderr and exits 70.
- **C (native) and Go.** Print `laminar uncaught error: <JSON>` on stdout and exit 1, because the
  result printer writes to stdout; moving the report to stderr is a follow-up. Compiled platform
  adapters abort with the report and exit 1, bypassing the host's 70 convention (the TypeScript
  control keeps 70).
- **Wasm.** Traps (`wasm-runtime`, `Laminar trap 4`) with a nonzero exit; the payload is not
  decoded.
- **linear/JS.** Explicitly unsupported: `unsupported-linear`, "The linear backend does not
  support a top-level expression that throws yet". No runtime report.
- **Unchanged.** Host exports whose type can throw are still refused (`unsupported-export`);
  `spawn`ed tasks still may not throw; a `const` still cannot throw.

## Goal

An expression at the top of a file may throw without being caught. A platform application's
`main` may throw more errors than the platform's `requires` signature allows. In the permissive
`--type-errors defer` mode (the default of `run`, `build`, `emit` and `test`) both check and run;
if the error is reached at runtime it is an **uncaught error**: it unwinds the scopes it leaves,
is reported, and terminates the run with a nonzero exit. In `--type-errors strict` mode, and
always in `laminar check` and `rejects` blocks, both stay type errors.

This does not change functions. A definition's throws are already part of its type. Errors within
a documented row keep flowing through the typed error channel; only errors *beyond* a declared
row get the new treatment.

The one sentence to teach:

> In permissive mode an error may exceed a declared row. It is not caught by anything that does
> not name it; it unwinds and aborts the run with a report, like an uncaught exception.

## What happens today

### Top-level expressions

`Inferencer.requireNoThrows` (`src/frontend/infer.ts`) settles the item's throw row and, if it has
cases, reports `uncaught-error` ("Nothing catches A, B, thrown here"). Named definitions normally
have an empty item sink because their throws belong to the inferred function type, so the
diagnostic fires for the program's expression items.

In `defer` mode the error is a `TypeDiagnostic`, so checking continues, but the entry is a `use`
unit: the `use` arm in `analyze` (`src/frontend.ts`) retries through `salvage`, which replaces the
whole top-level expression with a trap because an expression has no signature to recover. The
item never runs. Verified on 2026-12-10: `check` exits 1; `run` prints the type error and then
`laminar trap [uncaught-error]`.

### Platform applications

A platform contract in `platform.lm` states what the host expects, e.g.
`examples/platforms/async-cli/platform.lm`:

```text
requires { main :: () ={Console.OutputError, !Console.Stdout, !Task.Fork,
                         !Channel.Transfer, !Clock.Pause}> () }
```

The check is ordinary function compatibility, not a special platform rule. Two calls enforce it:

- the linker appends `entry.lm`, whose `platformRun` calls `Driver.run(main)`;
- `checkPlatformApplication` (`src/platform.ts`) appends a synthetic
  `platformCheck0 :: (<requirement>) => ()` and calls `platformCheck0(main)`.

`Driver.run` (`examples/platforms/async-cli/Driver.lm`) is typed to accept a callback that throws
at most `Console.OutputError`, and its body catches only `OutputFailed`. Today an app whose
`main` also throws, say, `Boom` gets a `throws-mismatch` at `Driver.run(main)` and at the synthetic
check, then `checkPlatformRequire` relabels one at `main`. `run --type-errors defer` prints the
diagnostics and still exits nonzero without running the program.

This matters beyond one diagnostic: allowing the call means an error can escape `Driver.run` and
`platformRun`, whose declared types say they cannot throw. It cannot travel through their typed
error returns. It has to become fatal.

Relevant existing behavior that must not change:

- `laminar test` catches what a test body throws and reports a failing test
  (`Checker.checkTest` wraps the body in `try`; `src/test-runner.ts` maps the failure to
  `uncaught-error`).
- A host export whose type can throw is still refused (`unsupported-export`). A host could not
  catch the extra error; the same fatal escape could later lift this, but not in this plan.
- `spawn`ed tasks still may not throw (`throw-in-task`).
- A `const` still must be literal data, so it cannot throw.
- Effects and dependency requirements are not relaxed, only throws.

## Semantics

- **Within a declared row**, errors are values and behave exactly as today. `try`/`catch`,
  platform `catch` arms, and `unsupported-throw` checks are unchanged.
- **Beyond a declared row** (the program entry's empty row, or a platform contract row), an error
  is uncaught. No `try` that does not name it catches it. It unwinds the scopes it leaves, is
  reported, and terminates the run. The process exits nonzero.
- A top-level expression runs in file order with every other one. The first uncaught throw stops
  the program there; later expressions do not run.
- In defer mode no diagnostic is emitted for the allowed case. `check` (strict) is how to ask for
  the reminder.
- In strict mode the existing diagnostic and recovery behavior is unchanged.
- For a platform, the contract's throws row is what the platform's own code and host can catch.
  In defer mode the app may exceed it; anything beyond it is uncaught at the platform boundary,
  so the platform's normal handling still works (`OutputFailed` -> 74 for async-cli), while an
  extra error aborts with a report using the platform's fatal-exit convention (70 for the
  async-cli host driver).

Cleanup is unchanged for the scopes between the throw and the escape point: the existing
throw-point rules apply (`unrestored-lens-on-throw`, `linear-live-at-throw`). Frames between the
escape point and the program boundary are not unwound, because their types cannot carry a
handler; in defer mode this is the documented price of running a program that does not type
check. A trap remains reserved for invalid code reached under defer and for compiler faults.

## Design

The mechanism is a **fatal uncaught escape**, not a widened error ABI. An uncaught error is
lowered to a throw that is marked uncatchable. Each backend reports its value and terminates.
This works for the entry and for a platform boundary without threading a new error channel
through every frame.

### 1. Checking

#### Top-level expressions

Split `requireNoThrows`'s two jobs: settle and close the row (needed by inference), and report
the diagnostic (the policy).

- Settle and close as today.
- A named definition, or strict mode, reports `uncaught-error` exactly as today.
- An expression item in defer mode reports nothing. Its throws stay in the IR as `throw`
  instructions outside any `try`, which lowering marks uncaught. No new elaboration field is
  needed for the top-level case.

Only expression items are affected; `finishGroup` decides by the AST being a named `fn` versus an
expression. Constants never reach this with a nonempty row.

#### Platform requirement coercion

In defer mode, allow a function value whose throws row is not contained in the expected row,
provided every case name present in **both** rows has the same payload type. Cases only in the
actual row become uncaught; cases only in the expected row can never be thrown. The rest of the
function type must still fit as it does today: arguments, result and capture unify, the
dependency row fits, and effects are within the expected set. Record a `throwsCoercions` entry on
the elaboration: the node, the expected function type and the actual function type. Do not record
anything when the actual row is already within the expected row; that direction is handled by
`widen` today.

This is deliberately narrow:

- Only shared cases must match. A case with a different payload type, a different result or
  argument type, more effects, or a different dependency row remains an error even in defer.
- The two platform sites (`Driver.run(main)` and `platformCheckN(main)`) are ordinary argument
  fits, so both go through the same path. The synthetic check's adapter is never called; building
  it is harmless.
- `rejects` blocks force the off mode, as they do for the top-level rule.

The existing `widen`/`unifyThrows` machinery (`src/frontend/types.ts`, `src/frontend/infer.ts`)
stays as it is for the accepted direction. The coercion is caught where an argument is fitted to
a parameter, where both function types are in hand.

This is a general defer-mode relaxation, not a platform-only hook. The platform `requires` check
is what motivates it, but the two enforcing calls are ordinary source calls and the compiler does
not tag them as platform-specific. Applying the rule to every argument fit is simpler and
consistent: in defer mode a callback may exceed what its consumer promises to catch, and the
excess is fatal if it happens.

### 2. IR: mark the escape

Add an optional flag to the typed-IR `throw` instruction:

```ts
/** This throw cannot be caught: no enclosing `try` names its cases. It reports and aborts. */
uncaught?: true;
```

`lowerTypedUnit` sets it in two situations:

1. **The program entry.** A throw whose nearest handler is the unit boundary (there is none) is
   uncaught. This is exactly today's IR shape; the verifier currently rejects it with "Nothing
   can be thrown from here". Mark these after `insertUnwind` fills in their unwind steps: a
   `throw` in the entry block, outside any `try` body or handler, is uncaught regardless of how
   deeply it is nested in `scope`/`case` blocks.
2. **A throws coercion adapter.** For each `throwsCoercions` entry, lowering synthesizes a
   wrapper closure of the expected function type. The sketch below shows it as a function of the
   original for readability; the value handed to the caller is a closure capturing the original:
   ```text
   wrap :: (<expected>) => (<expected>)
   fn wrap(entry) {
       try {
           entry()
       } catch {
           OutputFailed -> throw OutputFailed     // each case shared with the actual row
           rest -> <uncaught rest>               // everything only in the actual row
       }
   }
   ```
   The wrapper's body calls the original with its actual throws; the handler is exhaustive over
   the actual row, with the `rest` arm covering the difference. The `rest` arm's throw is marked
   uncaught because the wrapper's declared row is the contract's. Lowering synthesizes this
   directly (it has both semantic types); it does not re-enter inference.

The verifier (`src/typed-ir/verify-ir.ts`):

- Permits an `uncaught` throw at a boundary with no handler. Its `unwind` steps still have to
  leave no live linear value, loan or owned lens, at the same point a normal throw does.
- A throw without the flag that reaches a boundary still fails as today; this keeps ordinary
  functions sound.
- The wrapper's `uncaught` arm is checked like any other throw for the difference union.

No change to `IRUnit.signature`, `IRFunction.type`, specialization, representations or the
concrete entry ABI is needed. That removes the entry-throws-row design from the first draft of
this plan.

### 3. Backends

An `uncaught` throw runs its unwind steps and then reports, in the target's own way.

| Target | Lowering |
| --- | --- |
| C (`src/backends/c/lower.ts`) | The `leave` fallback for a throw with no handler currently calls `unsupported('A function that cannot throw has an error to pass on')`. For an `uncaught` throw, run the unwind, print the error's JSON value with the existing printer, then `return 1` from the source function; `main`/the entry runner propagates a nonzero exit. An unflagged throw keeps the existing diagnostic. |
| Go (`src/backends/go/lower.ts`) | Same shape: unwind, print the error value, `os.Exit(1)` (or `laminarFatal` with a dynamic message). The unflagged fallback is unchanged. |
| Wasm (`src/backends/wasm/lower.ts`) | Set the existing `error` global from the value, then `unreachable`/trap. The payload is not decoded yet; recorded as a limitation. |
| TypeScript (`src/backends/ts/lower.ts`) | Throw a distinct class, `LaminarUncaught`, that does not extend `LaminarThrow`. Enclosing `catch` handlers rethrow it (`if (!(error instanceof LaminarThrow)) throw error`), so it is uncatchable by the program. The generated runner and host drivers catch it, report the value, and exit nonzero. |
| reference (`src/eval-typed.ts`) | Throw a `BackendDiagnostic('uncaught-error', describe(value))` rather than returning `Raised`; it is not a language error and no `catch` sees it. |
| linear / JS (`src/linear-ir/lower-linear.ts`, `src/backends/js/emit.ts`) | Allow the entry's `Raised` path (today `broken('an entry that throws')`), and report it in `runJs`/`emitJs` rather than treating it as a value. |

The adapter wrapper's extra-case arm is a normal `uncaught` throw, so it needs no wrapper kind in
the concrete IR: it is just a function whose body ends in an uncaught throw. For an indirect call
through a callable contract, the adapter closure is created at the coercion site, exactly like
any other closure.

### 4. Reporting

The report is `laminar uncaught error: <value>`, where `<value>` is the same JSON encoding the
target already uses for results (`{"kind":"variant","name":"Boom","items":[]}`), followed by a
nonzero exit. The program's own output arrives first. Reference and TypeScript write to stderr;
C and Go reuse the result printer, which writes to stdout, with the prefix (moving it to stderr
needs a destination parameter through the generated `print_*` helpers and is a follow-up).

For a platform, the host driver's fatal-exit convention applies. In async-cli the driver catches
any `Error`, writes its message and exits 70; a `LaminarUncaught` must carry a message that names
the case and payload. Compiled platform adapters abort directly (C/Go) or trap (wasm).

### 5. CLI

- `laminar check` is unchanged: strict, exit 1, `uncaught-error` or `throws-mismatch` where the
  problem is.
- `run`, `build`, `emit` and `test` in defer mode no longer print the `uncaught-error` or the
  platform `throws-mismatch` diagnostics for the allowed cases, and no longer trap the entry.
- A run that reaches an uncaught error exits nonzero. Deferred type errors still do not change a
  successful command's exit status, as today.
- Help text: the `--type-errors defer` paragraph gains one sentence: a top-level expression and a
  platform `main` may throw beyond their declared rows; the error escapes and aborts the run.

## Phases and steps, in order

Each phase ends in a state that can be built and tested. Do not start a phase until its
predecessor's gate is green. Gates are targeted test runs, not the whole suite:

```sh
LAMINAR_VERIFY_IR=1 bun test test/<relevant>.test.ts
```

Where a phase changes a compiler stage, also run the smallest end-to-end command that exercises
it (for example `laminar run --target reference`), and keep the strict-mode suites green.

| Phase | End state | Main risk |
| --- | --- | --- |
| 0 | Current behavior pinned by tests | None |
| 1 | Top-level uncaught errors check in defer and report on the reference target | Verifier permits too much |
| 2 | TypeScript target reports and exits nonzero | The error is caught as a `LaminarThrow` |
| 3 | C and Go targets report and exit nonzero | Cleanup on the uncaught path |
| 4 | Platform contract mismatch is accepted by the checker in defer | Accepting a payload/effect change |
| 5 | async-cli app with extra `main` errors runs on TS/reference | Adapter synthesis |
| 6 | C/Go platform adapters | Concrete callable ABI |
| 7 | Wasm traps | Payload decoding |
| 8 | linear/JS reports or documents | `Raised` entry contract |
| 9 | Docs and close-out | None |

### Phase 0 — Pin today's behavior

1. Add characterization tests that record the current outcomes: strict `check` rejects a
   top-level throw with `uncaught-error`; defer `run` traps the entry; an async-cli app whose
   `main` throws an extra error fails at `Driver.run(main)` and `platformCheck0(main)` in defer.
2. Confirm the baseline:
   `LAMINAR_VERIFY_IR=1 bun test test/throws.test.ts test/deferred-type-errors.test.ts test/checked-entry.test.ts`.
3. Make no behavior change.

Gate: the baseline is green and the new tests fail for the reasons above where they are meant to
change, so later phases can flip them deliberately.

### Phase 1 — Top-level checking and typed IR, reference target

1. Thread an `allowEntryThrows` flag from `analyze`'s `defer` through `Checker` to every
   `Inferencer`. `fork` copies it; the `rejects` fork forces it off.
2. Split `requireNoThrows`: always settle and close the row; report `uncaught-error` for a named
   definition or in strict mode; report nothing for an expression item in defer.
3. Add `uncaught?: true` to the typed-IR `throw` instruction (`src/typed-ir/typed-ir.ts`).
4. In `lowerTypedUnit`, after `insertUnwind`, mark every `throw` in the unit's entry block that
   is outside any `try` body or handler as uncaught. The adapter case is not needed yet.
5. Teach `verifyTypedProgram` to permit an uncaught throw at the unit boundary, while keeping the
   existing unwind-cleanup checks. An unflagged throw at a boundary still fails.
6. In the reference evaluator, an uncaught throw runs its unwind and throws
   `BackendDiagnostic('uncaught-error', describe(value))` instead of returning `Raised`.
7. Flip the top-level tests: defer accepts; the reference run reports the case and payload; the
   caught-top-level, `rejects`, test-body and definition cases are unchanged.

Gate: the targeted suites above pass with `LAMINAR_VERIFY_IR=1`, and
`laminar run <sample> --target reference` exits nonzero naming the case. Other backends may still
fail; do not assert them yet.

### Phase 2 — TypeScript target

1. Add a `LaminarUncaught` class to the TS runtime. It must not extend `LaminarThrow`, so existing
   `catch` handlers rethrow it (`if (!(error instanceof LaminarThrow)) throw error`).
2. Lower an uncaught throw to `throw new LaminarUncaught(value)` after its unwind steps.
3. Catch it in the CLI's generated `tsRuntime` runner, print `laminar uncaught error: ...`, and
   set a nonzero exit. Update the example host drivers (async-cli, portable-cli) only where their
   message would not name the error.
4. Add the TS execution case and a test that an enclosing `try` in the program does not catch it.

Gate: `laminar run <sample> --target ts` exits nonzero with the report; the targeted TS suites
pass.

### Phase 3 — C and Go entry

1. In the C `leave`, add the `uncaught` path: run the unwind, print the value with the existing
   printer, and return nonzero from the source function. Keep the existing diagnostic for an
   unflagged no-handler throw.
2. Do the same in Go, using `os.Exit(1)` or `laminarFatal` with a dynamic message.
3. Cover both dispatch and non-dispatch entry runners.
4. Add native and Go execution cases to the cross-backend test.

Gate: the native and Go runs exit nonzero with the report; the targeted backend suites pass.

### Phase 4 — Platform contract coercion, checking only

1. Add `throwsCoercions` to the elaboration: node, expected function type, actual function type.
2. At an argument fit in defer mode, when the actual and expected function types differ only in
   their throws rows, allow it when every shared case name has the same payload type. Record the
   coercion. Cases only in the actual row are the uncaught extras; cases only in the expected row
   never occur.
3. Leave the existing `widen` path (actual row within expected) untouched, and keep strict mode
   and `rejects` at the current behavior.
4. Keep a wrong result/argument type, a payload change, more effects, or a different dependency
   row as errors in every mode.
5. Verify that the two platform sites no longer emit deferred `throws-mismatch` diagnostics: the
   linker's `Driver.run(main)` and the synthetic `platformCheck0(main)`.

Gate: an analysis-level test (no lowering) on the async-cli extra-error app shows no diagnostics
in defer and the same `throws-mismatch` in strict. `prepareProject` may still fail; that is
Phase 5.

### Phase 5 — Platform coercion lowering, reference and TypeScript

1. From each coercion, synthesize the adapter closure in lowering: the expected function type,
   capturing the original value; the body calls the original and catches its actual throws.
2. Give the handler one arm per shared case that rethrows the same case, and a `rest` arm whose
   throw is marked uncaught.
3. Implement it for the reference evaluator and the TS target first. Verify the synthetic
   `platformCheck0` adapter is built but never called.
4. Add the async-cli end-to-end tests: normal return unchanged; `OutputFailed` still 74; `Boom`
   exits with the host's fatal code (70) and names `Boom`.

Gate: the async-cli extra-error app runs under `runProject` with `--target ts` and defer, with the
three outcomes above. This is the user's motivating case; stop and evaluate before Phase 6.

### Phase 6 — Platform coercion on C and Go

1. Lower the synthesized adapter to a C/Go function whose ABI is the contract's error row.
2. Make the adapter's `rest` arm the uncaught report/abort path (the same `leave` work as
   Phase 3).
3. Add a minimal C- or Go-profile platform fixture if the existing async-cli example stays
   TS-only, so the compiled adapter path has a test.

Gate: the fixture runs in defer; a contract error is handled as before; an extra error aborts with
the report.

### Phase 7 — Wasm

1. Lower an uncaught throw to setting the existing `error` global and trapping.
2. Add a nonzero-exit test; do not assert the payload.
3. Add a decoder only if the report is worth exporting the value or a renderer.

Gate: the wasm run exits nonzero on an uncaught error.

### Phase 8 — linear / JS

1. Allow the entry `Raised` path and report it in `runJs`; decide what `emitJs` promises to its
   embedder.
2. Alternatively keep an explicit unsupported diagnostic and document that this backend cannot run
   such a program yet.

Gate: the chosen behavior is tested.

### Phase 9 — Docs and close-out

1. Update the CLI help (`--type-errors defer`) and the language documentation.
2. Move this plan to `docs/done/`, mark the task landed, and note the platform limit per target.
3. Re-run the targeted suites from every phase, plus the smallest real platform example.

## Testing

### Top-level

Add to `test/deferred-type-errors.test.ts` (all with `typeErrors: 'defer'`):

- `checkSourceWithItems` accepts `type E := [Gone]; fn f() { throw Gone }; f()` with no
  diagnostics; plain `checkSource` and `typeErrors: 'strict'` still throw `uncaught-error`.
- A payload case: `type E := [Failed(Int)]; fn f() { throw Failed(2) }; f()`.
- A caught top-level throw still works and runs: `try { f() } catch { Gone -> 0 }`.
- Other type errors in the same file are still deferred and reported.
- A `rejects` block containing an uncaught top-level throw still rejects (strict).
- A test body that throws still produces a failing test, not a compile error.
- A definition that throws still infers its throws row and is unaffected.

Execution cases, in the existing cross-backend shape:

- reference: the report names the case and payload, after the program's earlier `print` output;
- native and Go: exit status nonzero and the report contains `laminar uncaught error:` and the
  case name;
- TypeScript: exit status nonzero and the same report;
- wasm: nonzero exit (trap) without asserting the payload yet;
- linear/JS: skipped until stage 6, with the known diagnostic asserted if that is the outcome.

Add the strict-mode regression to `test/throws.test.ts`: the existing
`expect(code('...f()')).toBe('uncaught-error')` cases stay green because `code` is strict.

### Platform

In `test/platforms/phase4.test.ts` (async-cli) or a sibling:

- App `main` throws `Boom` (in addition to `Console.line`'s `OutputFailed`):
  - `check` (strict) fails with `throws-mismatch`, including the `required main interface`
    label at `main`;
  - `prepareProject` with defer succeeds; `runProject` with defer runs;
  - when `main` returns normally, behavior is unchanged;
  - when `main` throws `OutputFailed`, the platform still returns 74;
  - when `main` throws `Boom`, the run exits with the host driver's fatal code (70) and stderr
    names `Boom` (or the generated report).
- The same app with a wrong `main` result type, a wrong argument type, or an effect outside the
  contract still fails in defer.
- A platform `main` that throws *fewer* errors than the contract still works (existing `widen`
  path).
- A platform whose adapter is C or Go, if one is added, exercises the compiled uncaught path.

## Decisions and open questions

- **Fatal escape vs. widened ABI.** Recommend fatal. Propagating an out-of-contract error needs
  every intermediate frame (`Driver.run`, `platformRun`) to carry an error its type says it
  cannot throw. That means either widening every actual ABI (a large, cascading change) or
  aborting at the escape point. Aborting matches defer mode's existing promise for invalid code
  and the user's expectation that an uncaught error stops the program. The top-level case gets
  simpler as a result.
- **Adapter synthesis.** Recommend lowering synthesize it from the recorded coercion; the
  checker only records types. If that proves awkward, the alternative is to record the coercion
  at the call node in the elaboration and have `lower-typed.ts` build the wrapper there.
- **Report format.** Recommend `laminar uncaught error: <json>`; compiled targets print to stdout
  in the first version, reference/TS to stderr. Make stderr uniform later.
- **Wasm payload.** The value is already in the `error` global; decoding means exporting it or a
  renderer. Deferred unless the trap-only behavior is unacceptable.
- **Earlier expressions on native/Go.** These targets already run only the last top-level
  expression (documented in the deferred-type-errors plan). Do not change that here.
- **A diagnostic in defer mode.** Recommend none. A non-blocking note can come later.
- **Exports.** Still rejected. The same fatal escape could eventually let a host export exceed
  its declared row, but that is separate.
- **`check --published`.** Unchanged: a published library still may not export a function that
  can throw.
- **Language server/hover.** The entry's displayed type stays its result type; the coercion and
  the uncaught flag are internal.

## Risks

- The typed-IR cleanup rules are strict (`verify-ir.ts`, `leave`): an uncaught throw may not leave
  temporaries, loans or live owned values. The frontend already computes `unwind` for every throw
  point, so this should hold, but it is the most likely place for a real bug. Add the
  `LAMINAR_VERIFY_IR=1` test run early.
- The checker's coercion must be direction-aware. Allowing a value's row to exceed the expected
  one is new; shared case names must have identical payloads, cases only in the actual row become
  uncaught, and this applies only in defer. A mistaken symmetric check would accept a payload
  change and make the consumer's catch arm bind the wrong value.
- The platform check exercises the same conversion twice (the linker call and the synthetic
  check). Both must record the coercion, and neither may emit a deferred diagnostic, or the
  duplicate reports seen today remain.
- The TS adapter's extra path must not be a `LaminarThrow`; otherwise the platform's own `try`
  catches it and turns it into an `unmatched-case` trap instead of a boundary report.
- The reference evaluator must throw a `BackendDiagnostic` for an `uncaught` throw rather than
  returning `Raised`. Build its message with `describe` so the report names the case and payload,
  and use the `uncaught-error` code the CLI already formats.
- Compiled platform adapters and the host's exit convention may disagree (1/2 from
  `abort`/`os.Exit` vs 70 from the async-cli driver). State the convention per profile in the docs
  and test the TS path first.
