# Uncaught errors in top-level items and at platform boundaries

Status: proposal (2026-12-10). Original request:
[`docs/tasks/allow-toplevel-errors.md`](../tasks/allow-toplevel-errors.md). The platform case
was added the same day; see [Platform applications](#platform-applications).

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

## Stages

1. **Top-level entry, reference and TS.** Split `requireNoThrows`, plumb the mode, mark the
   entry's throw uncaught, permit it in verification, and report in the reference evaluator and
   the generated TS runner. This is the smallest end-to-end slice for ordinary files.
2. **C and Go entry.** Lower an uncaught throw to unwind + report + nonzero exit. No ABI change.
3. **Platform coercion checking.** Allow the wider-to-narrower throws fit in defer, record
   `throwsCoercions`, and stop the duplicate `throws-mismatch` reports at the two platform sites.
4. **Platform coercion lowering.** Synthesize the adapter and its uncatchable rest arm. Cover
   reference and TS first (async-cli), then C/Go.
5. **Wasm.** Keep the trap behavior; add a payload decoder only if the report is worth the
   exported-memory plumbing.
6. **linear / JS.** Allow and report an entry `Raised`, or keep an explicit unsupported diagnostic
   and document it.
7. **Docs and close-out.** Update the CLI help and language documentation; move this plan to
   `docs/done/` and mark the task landed.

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
