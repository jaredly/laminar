# Runtime failure ledger

Companion to [the plan](checked-runtime-errors-plan.md). Audited for phase C, 2026-12-29, by class of
site; search the named file for the `abort()`, `panic`, `trap` or `throw` to find each one.
`src/runtime-errors.ts` defines the public error payloads.

Dispositions:

- **checked**: a `catch`-able error on the throws row.
- **static**: checking rejects the program.
- **guard**: a compiler or runtime bug diagnostic that checked source cannot reach.
- **external**: an execution failure outside the language, which no `catch` sees.
- **tool**: a build, configuration or test-runner diagnostic.

## Why the guards are unreachable

| Key | Argument |
| --- | --- |
| E | Exhaustiveness. The checker rejects incomplete matches, bindings and parameters (`non-exhaustive-match`), and the typed-IR verifier checks coverage again before and after union and record erasure. |
| F | Fixed lenses. A constructor lens with several cases, and a `slice` view, cannot be replaced as a whole (`not-replaceable`, `replaceable-mismatch`). This holds through tuples, constructors, lens branches, recursion, function values and generic calls (`test/checked-vectors.test.ts`). The IR verifier rejects a forged replaceable constructor lens. |
| W | Wrappers check first. A native with a throws row is always called through its wrapper, which tests the arguments and raises before any helper runs. The typed-IR verifier requires the row (`runtimeImportErrors`). |
| H | Handles cannot be forged. A `Chan` comes only from `Channel.new`, or from `taskStart`, which only the compiler's `Task` module can name. `Task` is opaque and linear, a number is not a `Chan`, the boundary refuses `Chan` (`boundary/resource`), and a channel is never released. |
| O | Ownership. Both IR verifiers check moves, drops, loans, call counts and unwinding. Shared data is immutable, so counted data has no cycles. |
| T | Types. Layouts, tags, arities and ABIs are checked by the typed and concrete IR verifiers. A union with no cases has no values. |

## Source domain and representation failures

| Failure | Disposition |
| --- | --- |
| Integer and word `/` `%` by zero; negative shift; `charFromCode`; `round` `floor` `ceil` `trunc` out of range | checked (all backends that have the native) |
| `v[i]`, `swapElements`, `slice` out of bounds | checked |
| `array` with a negative or unrepresentable length | checked (`InvalidArrayLength`, `ResourceLimit`) |
| `panic`, `assert`, `assertEqual` | checked |
| `print`, `write`, `getInput` failure (reference, C, Go, TS, direct Wasm runner, linear JS `print`/`write`) | checked (`IoError`) |
| File, network and random operations | checked: platform operations, whose hosts raise the declared errors |
| Incomplete match or pattern | static (E) |
| Replacing a fixed lens or a slice view | static (F) |
| Default TypeScript `Int` leaving ±(2^53 − 1) (`int-range`) | **external, and an open exception to the end claim**: see below. A literal out of range is static |

## C (`src/backends/c/`)

| Site | Disposition |
| --- | --- |
| `numbers.ts`: zero divisor, negative shift, float-to-Int range, invalid Char | guard (W) |
| `lower/vectors.ts`: `slice`, `swapElements`, `array` length, element index | guard (W) |
| `lower/matches.ts`: no arm matched | guard (E) |
| `lower/cases.ts`: no arm of a lens branch selected | guard (T): the selector is set by whichever arm ran |
| `lower/storage.ts`, `lower/constructs.ts`: constructor lens tag changed | guard (F) |
| `lower/ownership.ts`: dropping a `slice` view (`capacity == SIZE_MAX`) | guard (F) |
| `lower/unions.ts`: error outside the converted row | guard (T) |
| `lower/branches.ts`: throw of a union with no cases; `lower/functions.ts`: end of a diverging body | guard (T) |
| `lower/runtime.ts`: releasing NULL or with nothing live; `lower/entries.ts`: allocations left at exit | guard (O) |
| `lower/runtime.ts`: `laminar_out_of_memory`, and its callers in `strings.ts`, `lower/natives.ts`, `lower/vectors.ts`, `lower/published.ts` | external: names the operation, exit 71 |
| `lower/errors.ts`: an error reaches the entry boundary (`exit(1)`) | tool: the test runner's report. Strict checking gives ordinary entries an empty row |
| `lower/runtime.ts`: `laminar_trap` | tool: deferred type errors only |
| `boundary-marshal.ts`, `boundary-bindings.ts`: `lm_boundary_fail`, with `abort` when there is no frame to return to | external: the host broke the boundary contract, or a boundary allocation or transfer limit was hit |
| Stack exhaustion (`stack-guard.ts`) | external: standalone executables say so and exit 71; see the open exceptions for hosts and libraries |

## Go (`src/backends/go/`)

| Site | Disposition |
| --- | --- |
| `lower/natives.ts`: invalid Char, float-to-Int range | guard (W) |
| `lower/vectors.ts`: `slice`, `array` length; implicit index panics | guard (W) |
| Implicit divide-by-zero and negative-shift panics in word and Int helpers | guard (W) |
| `lower/matches.ts`, `lower/cases.ts`, `lower/conversions.ts`: unmatched | guard (E, T) |
| `lower/storage.ts`, `lower/constructs.ts`: constructor lens tag changed | guard (F) |
| `lower/branches.ts`, `lower/functions.ts`, `lower/task-natives.ts`: `panic("unreachable")` | guard (T) |
| `lower/task-natives.ts`: not a channel handle; unchecked `*hostTask` assertions | guard (H, O) |
| Type assertions on closure environments and messages | guard (T) |
| `lower/errors.ts`: `os.Exit(1)`; `lower/entries.ts`: unknown entry index (`os.Exit(2)`) | tool: the test runner's report and protocol |
| `lower/declarations.ts`: `laminarFatal` | tool: deferred type errors only |
| `boundary-*.ts`: `lmBoundaryFailure` panics | external: host contract, as in C |
| `hot-runtime.ts`: a message of an older layout | tool: hot reload only |
| Out of memory, stack exhaustion, deadlock | external: the Go runtime's own report |

## Direct Wasm (`src/backends/wasm/`)

Natives raise their checked errors in `lower/natives.ts`.

| Trap | Sites | Disposition |
| --- | --- | --- |
| 1 | arena and size limits (`runtime.ts`, `lower/natives.ts`, `values.ts`, `wire.ts`) | external: the runner and loader report out of memory |
| 2 | no arm matched (`lower/branches.ts`) | guard (E) |
| 4 | an error at an entry or `uncaught` throw (`lower/entries.ts`, `branches.ts`, `failure.ts`) | guard: strict entries have an empty row. Deferred type errors can reach it |
| 4 | wire union tag outside its cases (`lower/wire.ts`) | guard (T) |
| 5 | union or constructor tag mismatch (`lower/values.ts`, `runtime.ts`) | guard (T, F) |
| 6 | unknown entry index (`lower/entries.ts`) | tool |
| 7, 8 | invalid or oversized bridge frame | external: host contract and the 64 MiB transfer limit |
| 9 | value deeper than the wire depth cap | external: transfer limit, reported as `invalid-value` |
| 10+ | deferred type errors | tool |

Stack exhaustion is external, as the engine's `RangeError`. A failing `print`, `write` or
`getInput` under the `run.ts` runner is checked (`IoError`); an end of input is an empty line.
The generated platform loader has no console to fail: it discards `print` and `write`, and
platform targets refuse `getInput`. If a target with `stdin` ever reaches that loader, a throwing
`options.stdin` would surface as a host failure.

## TypeScript and linear JavaScript

| Site | Disposition |
| --- | --- |
| `ts/runtime.ts` traps `projection`, `empty-place`, `record-shape`, `lens-*`, `owned-lens-*`, `affine-twice`, `restoration-twice` | guard (O, T) |
| `ts` `slice-integrity`; `js/runtime.ts` "A slice view was replaced or resized" | guard (F) |
| `ts` `unmatched-case`; `js/emit.ts` "did not match" | guard (E) |
| `js/runtime.ts` record spread traps; `ts/numeric.ts` `word-type` | guard (T) |
| `ts` `deadlock` | external run outcome |
| `ts` `missing-host`, `missing-dependency`, `unexpected-suspend`, `host-promise`, `result-protocol`, `invalid-value`; `js` missing `stdout` | tool or host contract |
| `ts/wire.ts`, `ts/reference.ts` boundary validation | external: host contract and transfer limits |
| `ts` `int-range` | open: see below |
| Stack and memory exhaustion | external: the engine's `RangeError` |

The Lean backend emits proofs input, not a running program, and refuses a reachable `trap`.

## Reference evaluator (`src/eval-typed.ts`)

| Site | Disposition |
| --- | --- |
| `error(...)` (`reference-runtime`): missing places, loans and temporaries, shape, tag and arity mismatches, double restoration or call, cleanup that threw | guard (O, T, F, E) |
| Guards in `native()` that repeat a check `invoke` has already raised | guard (W) |
| Cases for names that are no longer runtime imports (`random`, `readBytes`, `writeFile`, `writeBytes`, `waitKey`) | dead: these are platform operations. The TS and Wasm backends keep similar dead cases, all checked or unreachable |
| `constant-host`, step limit, missing host or definition | tool |
| Deadlock | external run outcome |
| `out-of-memory`, stack `RangeError` | external |

`BackendDiagnostic` thrown while checking, lowering, emitting or building (`src/backends/*`,
`src/runtime-imports.ts`) is tool.

## Open exceptions to the end claim

1. **Default TypeScript integers.** `sq(sq(1000000))` checks with an empty row and throws
   `LaminarTrap('int-range')` on the `ts` target, while other backends wrap. Arithmetic has no
   throws row, so it cannot become a checked error without changing every numeric signature. The
   choice (make exact integers the default, or accept and document the profile's limit) needs the
   owner's decision.
2. **Stack exhaustion messages in C outside standalone executables.** `build`, `run`, `test` and
   the REPL link `stack-guard.c` beside the program, which reports exhaustion of the main stack
   on Unix. Still silent: platform builds with a host's own `main`, libraries, hot-reload hosts
   (all leave process signals to the host), C from `laminar emit` built by hand, threads other
   than the main one, and an unlimited stack limit.
3. **Transfer limits.** A valid program can pass a value too deep or too large for a host
   boundary. This fails the call through the boundary's own failure contract.
