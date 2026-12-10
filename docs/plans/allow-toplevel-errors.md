# Uncaught errors in top-level items

Status: proposal (2026-12-10). Original request:
[`docs/tasks/allow-toplevel-errors.md`](../tasks/allow-toplevel-errors.md).

## Goal

An expression at the top of a file may throw without being caught. In the permissive
`--type-errors defer` mode (the default of `run`, `build`, `emit` and `test`) such a program
checks and runs; if the error is reached at runtime it propagates out of the throw point and out
of the program, the host reports its case and payload, and the process exits nonzero (it stops;
it does not trap). In `--type-errors strict` mode, and always in `laminar check` and `rejects`
blocks, it stays the `uncaught-error` diagnostic it is today.

This does not change functions. A definition's throws are already part of its type, and a test
body is already wrapped in `try` that reports `TestFailed`. Only the program's entry expressions
gain a way to carry a throw out of the program.

The one sentence to teach:

> In permissive mode a top-level expression may throw. An uncaught throw stops the program, like
> an uncaught exception in any other language: it unwinds normally, the host reports the error
> value, and the process exits nonzero. It is a propagated checked error, not a trap/`abort()`.

## What happens today

`Inferencer.requireNoThrows` (`src/frontend/infer.ts`) settles the item's throw row and, if it
has cases, reports `uncaught-error` ("Nothing catches A, B, thrown here"). It runs for every
member of every checked group. Named definitions normally have an empty item sink because their
throws belong to the inferred function type, so in practice the diagnostic fires for the
program's expression items (`use` units). The rule is stated in
[`docs/done/exceptions-plan.md`](../done/exceptions-plan.md), "The top of the program".

In `defer` mode the error is a `TypeDiagnostic`, so checking continues, but the entry is a `use`
unit: the `use` arm in `analyze` (`src/frontend.ts`) retries through `salvage`, which replaces the
whole top-level expression with a trap because an expression has no signature to recover. The
item never runs. `laminar check` (always strict) exits 1. Verified on 2026-12-10:

```sh
$ cat /tmp/uncaught.lmr
type E := [Gone]
fn f() { throw Gone }
f()

$ laminar check /tmp/uncaught.lmr       # exit 1: type error [uncaught-error]
$ laminar run   /tmp/uncaught.lmr       # prints the type error, then "laminar trap [uncaught-error]"
```

So defer mode technically lets the file compile, but it never runs the throwing item. That is the
gap this plan closes.

Relevant existing behavior that must not change:

- `laminar test` catches what a test body throws and reports a failing test
  (`Checker.checkTest` wraps the body in `try`; `src/test-runner.ts` maps the failure to
  `uncaught-error`).
- A host export whose type can throw is still refused (`unsupported-export` in
  `src/compiler-core.ts` and `src/backends/ts/lower.ts`). A host has no way to catch a checked
  error yet; only the program entry gains that ability here.
- `spawn`ed tasks still may not throw (`throw-in-task`).
- A `const` still must be literal data, so it cannot throw.

## Semantics

- In defer mode, a top-level expression with a nonempty throws row is checked normally and its
  row is recorded as the program entry's throws.
- Evaluating the expression runs in file order with every other top-level expression. The first
  uncaught throw stops the program there; later expressions do not run.
- The error propagates by ordinary unwinding to the program boundary; it is not converted into a
  trap. The host boundary reports the error's case and payload and exits nonzero. The program's
  own `print` output arrives first, then the report. A trap remains reserved for invalid code
  reached under defer (and for compiler-detected faults); it bypasses cleanup and reports a
  static diagnostic instead of a runtime error value.
- In strict mode the existing diagnostic and recovery behavior is unchanged.
- No diagnostic is emitted in defer mode for an uncaught top-level error. It is permitted, not a
  warning; `check` (strict) is the way to ask for the reminder.

Cleanup is unchanged: an uncaught top-level throw is still an ordinary throw point. The existing
rules apply, so the checker inserts the unwind steps for every scope the throw leaves and refuses
one that would leave an own lens unrestored (`unrestored-lens-on-throw`) or a live linear value
behind (`linear-live-at-throw`). The entry boundary owns nothing of its own, so it adds no
`finally`-like cleanup.

## Design

### 1. Checking: gate the rule, keep the row

`requireNoThrows` already does two separate jobs: settle the sink and close its row (needed by
inference), and report the diagnostic (the policy). Split them:

- Settle and close as today.
- If the body is a named definition, or the mode is strict, report `uncaught-error` exactly as
  today.
- Otherwise (an expression item in defer mode) keep the resolved row and record it.

Plumbing:

- Give `Checker` a `allowEntryThrows: boolean` constructor option, copied by `fork`. `analyze`
  sets it from `options.typeErrors === 'defer'` (`src/frontend.ts`, where `defer` is already
  computed). The `rejects` fork (`analyze`'s `checker.fork(..., hidden)`) must force it off,
  because `rejects` blocks are always strict.
- Pass it to each `Inferencer` in `Checker.checkGroup`.
- Add `itemThrows?: Ty` to `Inference`; `Inferencer.requireNoThrows` sets it only for an
  expression body whose row has cases.
- In `Inferencer.publish`, pass `this.itemThrows` to `Builder.finish`. `Builder.finish`
  (`src/frontend/elaborated.ts`) writes it to a new optional
  `Elaboration['signature'].entryThrows: SemanticType` after converting it with the existing
  `type(...)`/row conversion. It must be a **closed record row** there, matching
  `throwsProperty`'s representation, so the typed-IR checker can compare it.

Only expression items are affected; `finishGroup` decides by the AST being a named `fn`
(`ast.type === 'fn' && ast.name`) versus an expression. Constants and `impl` members never reach
this path with a nonempty row.

### 2. Typed IR: give the entry a throws row

Add an optional field to `IRUnit` (`src/typed-ir/typed-ir.ts`):

```ts
/** What evaluating this unit's entry may throw. Only a unit with no `definition` has one. */
entryThrows?: SemanticType;   // a closed record row, like a function type's `throws`
```

`lowerTypedUnit` (`src/typed-ir/lower-typed.ts`) copies `e.signature.entryThrows` into it.
`lowerTrappedUnit` and `lowerRecoveredUnit` never set it.

`verifyTypedProgram` (`src/typed-ir/verify-ir.ts`) must treat a unit with `entryThrows` as
having a boundary handler:

- Validate `entryThrows`: closed record, no variables, each case's payload a tuple. Reuse the
  `throwsWithin`/`validType` vocabulary.
- Before `verifyBlock(u.entry, state)`, install a handler of kind `'function'` with
  `row: u.entryThrows`, empty `values`, `loans` and `places`, and no lenses. That is exactly the
  state a throw may leave at a function boundary: nothing of the entry's may stay live.
  `leave` then accepts a `throw` whose row is within `entryThrows`, and checks unwinding as it
  already does for function bodies. Today the handler is `nowhere()`, which is why the IR fails
  with "Nothing can be thrown from here".
- Keep `fits(entry.type, irPlain(u.signature.type))`: the entry's result type is unchanged;
  throws are not part of the block's value.
- Require `entryThrows` only on units without a definition, and require that no `throw` reaches
  the unit boundary when the field is absent (as today).

`eraseRecordForms` (`src/frontend/erase-records.ts`) calls `verifyTypedProgram` unconditionally
before erasing, so this must land with the frontend change rather than later.

### 3. Optimize and specialize

`prepareProgram` clones the program, so the new field survives. `specializeOptimizedProgram`'s
`rewrite(copy, substitute, ...)` visits every object and substitutes `record`/`union` nodes, so
`entryThrows` is specialized with the rest of the unit. Top-level rows contain concrete cases, so
nothing is generic here; assert that the specialized row is closed.

`eraseUnions` (`src/frontend/erase-unions.ts`) must erase the bare row too. Its `types` walk
converts `fn.throws` but leaves a bare record alone. In the unit transform, replace
`entryThrows` with `this.union(this.types(entryThrows))` so layouts see a nominal union like every
other throws row.

`settleThrows` needs no change: it only touches instructions. It keeps a call's `unwind` whenever
the callee's type may throw, which is exactly the uncaught call.

### 4. Representation and concrete IR

- `RepresentationAnalysis.roots` (`src/representations/infer-representations.ts`) gains
  `error?: ValueRepresentation`. At the root work item, when `unit.entryThrows` is present, set
  `error: data(unit.entryThrows)`; verification in `verify-representations.ts` checks that
  `root.error` matches `unit.entryThrows` (and that both are absent together).
- `lowerConcreteProgram` (`src/concrete-ir/lower-concrete.ts`), when creating a non-exported
  entry, builds `abi: table.abi([], layout(root.result), root.error && storage(root.error))`.
  The root's error is a `data` representation, so its layout comes straight from `storage`.
- `verifyConcreteProgram` recomputes each entry's expected ABI
  (`aid([], storage(root.result))`); include the error layout in that expectation.
- The exported-wrapper path is untouched: it keeps using `errorTypes` for callable types.

An entry code object then has an error-bearing ABI, and `backends/c/lower.ts`'s `leave` can use
`own.error` instead of `unsupported('A function that cannot throw has an error to pass on')`.

### 5. Host entry behavior

Each host runner must handle an entry that returns an error. The report is
`laminar uncaught error: <value>`, where `<value>` is the same JSON encoding the target already
uses for results (`{"kind":"variant","name":"Gone","items":[]}`), followed by exit status 1.

| Target | Where | Change |
| --- | --- | --- |
| reference | `src/eval-typed.ts`, `main`'s `run` | `isRaised(ran)` becomes `throw new BackendDiagnostic('uncaught-error', describe(ran.error))` instead of the generic "An error nothing caught". `describe` already renders unions and payloads. |
| TypeScript | `cli/laminar.ts`'s `tsRuntime` runner | Catch `LaminarThrow` in the generated runner (it already imports `LaminarTrap`), print the report with the thrown `value`, set `process.exitCode = 1`. `emit --target ts` consumers see the uncaught `LaminarThrow`, which is documented. |
| C | `src/backends/c/lower.ts`, `runEntry` | An entry with an error ABI returns the `OutcomeN` struct. Check `.failed`; on failure print the report with the existing printer, then `return 1`. In dispatch mode the per-entry helper returns `int`, and `main` returns it. |
| Go | `src/backends/go/lower.ts`, `runEntry` | Destructure `result, err, failed := callCode(...)` when the ABI has an error; on failure print the report and `os.Exit(1)` (add `os` to imports). |
| Wasm | `src/backends/wasm/lower.ts`, entry loop | The existing `error` global already catches an entry throw and executes `trap(4)`; keep that. The error payload is not decoded yet, so wasm aborts with a trap rather than the report. Recorded as a limitation below. |
| linear / JS | `src/linear-ir/lower-linear.ts`, `entry()` | Today it calls `broken('an entry that throws')`. Add `LinearUnit.throws?: true`; when set, the entry's `Raised` path is the unit's result. `runJs` reports a `Raised` entry as the same `BackendDiagnostic`; `emitJs`'s embedding contract says the entry may return `Raised`. |

For C and Go the existing result printer writes to stdout. The first version reports the uncaught
error on stdout with the `laminar uncaught error: ` prefix; moving reports to stderr needs a
destination parameter through the generated `print_*` helpers and is a follow-up. The CLI already
forwards both streams, and the nonzero exit status disambiguates a report from a result.

### 6. CLI and diagnostics

- `laminar check` is unchanged: strict, exit 1, `uncaught-error` where the throw came from.
- `run`, `build`, `emit` and `test` with the default defer mode no longer print the
  `uncaught-error` type diagnostic for a top-level expression, and no longer trap the entry.
- A run that reaches the uncaught error exits 1. Deferred type errors still do not change a
  successful command's exit status, as today.
- Help text: the `--type-errors defer` paragraph in `cli/laminar.ts` and the corresponding
  language documentation gain one sentence: a top-level expression may throw; the error escapes
  at the program boundary.

## Stages

1. **Frontend and typed IR.** Split `requireNoThrows`, plumb the mode, record
   `entryThrows`, teach `verifyTypedProgram`, erase the row, and update the reference evaluator.
   This is the smallest end-to-end slice: defer checks and the reference target reports the
   actual error; strict keeps today's behavior. Everything else temporarily fails with a clear
   backend diagnostic rather than a wrong answer.
2. **Concrete IR and C/Go.** Root error representation, entry ABI, concrete verification, and
   the two compiled runners. This covers `run`'s non-reference targets.
3. **TypeScript.** The generated runner catches `LaminarThrow` and reports it. Cheap, and the
   target already emits working code.
4. **Wasm.** Keep the existing `trap(4)` behavior; add a decoder for the `error` global only if the
   report is worth the exported-memory plumbing. Mark it done when a test asserts a nonzero exit.
5. **linear / JS.** Add `LinearUnit.throws` and handle a `Raised` entry in `runJs`/`emitJs`, or
   leave the backend's explicit `unsupported` diagnostic and document that it cannot run such a
   program yet.
6. **Docs and task close-out.** Update the CLI help and language documentation; move this plan to
   `docs/done/` and mark the task landed.

## Testing

Add to `test/deferred-type-errors.test.ts` (all using `typeErrors: 'defer'`):

- `checkSourceWithItems` accepts `type E := [Gone]; fn f() { throw Gone }; f()` with no
  diagnostics; the same source with `typeErrors: 'strict'` (and plain `checkSource`) still throws
  `uncaught-error`.
- A case with a payload: `type E := [Failed(Int)]; fn f() { throw Failed(2) }; f()`.
- A caught top-level throw still works and runs: `try { f() } catch { Gone -> 0 }`.
- Effects and other type errors in the same file are still deferred and reported.
- A `rejects` block containing an uncaught top-level throw still rejects (strict).
- A test body that throws still produces a failing test, not a compile error.
- A definition that throws still infers its throws row and is unaffected.

Cross-backend execution cases (in the existing shape used by the deferred tests) run the program
and assert:

- reference: the reported message names the case and payload (`Gone` / `Failed(2)`), and the
  program's earlier `print` output appears first;
- native and Go: exit status 1, and the output contains `laminar uncaught error:` and the case
  name;
- TypeScript: exit status 1 and the same report;
- wasm: exit status 1 (trap), without asserting the payload for now;
- linear/JS: skipped until stage 5, with the known `unsupported` diagnostic asserted instead if
  that is the chosen outcome.

Also add a strict-mode regression in `test/throws.test.ts`: the existing
`expect(code('...f()')).toBe('uncaught-error')` cases stay green, because `code` uses strict
checking.

## Decisions and open questions

- **Report format.** Recommend `laminar uncaught error: <json>` on stdout for compiled targets and
  the same text on stderr for reference/TS until the printers can share a destination. If
  uniformity matters more than scope, make stderr support part of stage 2.
- **Wasm payload.** The value is already in the `error` global. Decoding it means exporting the
  tag/payload or a string renderer. Deferred unless the trap-only behavior looks unacceptable.
- **Earlier expressions on native/Go.** These targets already run only the last top-level
  expression (documented in the deferred-type-errors plan). An uncaught error in an earlier
  expression is therefore reported only by reference/TS/linear. Do not change that here.
- **A diagnostic in defer mode.** Recommend none. If a nudge is wanted, add a non-blocking note
  (not a type error) later rather than reusing `uncaught-error`.
- **`check --published` and libraries.** Out of scope: a published library still may not export a
  function that can throw.
- **Language server/hover.** The entry's displayed type stays its result type; `entryThrows` is
  internal. If the playground wants to show it, that is a separate display change.

## Risks

- The typed-IR cleanup rules are strict (`verify-ir.ts`, `leave`): an uncaught throw may not leave
  temporaries, loans or live owned values. The frontend already computes `unwind` steps for every
  throw point, including an entry's, so this should hold, but it is the most likely place for a
  real bug to surface. Add the `LAMINAR_VERIFY_IR=1` test run early.
- Adding a field to `IRUnit` and the entry ABI changes the concrete graph key and cache identity.
  That is expected; confirm the build cache invalidates cleanly.
- `errorTypes` builds a map keyed by function type and does not see a bare entry row. Keep the
  entry's error path separate (root `error`) rather than teaching `errorTypes` a special case.
- The reference evaluator's `describe` relies on reporting metadata for nominal types; verify the
  error payload renders as source-like text for payload unions and records.
