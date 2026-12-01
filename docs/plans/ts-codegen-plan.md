# Plan: TypeScript Backend for Laminar

Status (2026-12-01): **Phases 0–6 complete. Resume at Phase 7.** Phases 7–10
have not started; task/channel gates remain Phase 9. See
[the progress and handoff log](ts-codegen-progress.md). Revised 2026-11-30 for the current typed IR,
which since the first draft has gained records and structural unions, sized
integers, thrown errors, dependency injection, borrowed matches, owned lenses,
vectors, and tasks. The implemented backend lowers verified generic source
programs directly, strictly checks generated TypeScript, and executes it under
Bun and Node. All earlier non-task sample deferrals are closed; the progress
log and machine-readable manifests record the remaining task/channel cases.

Unlike C, Go, Zig, and the planned Wasm backend, this one does **not** consume
`ConcreteProgram`. It compiles verified, generic typed IR (`TypedProgram`) into
generic TypeScript, with one uniform runtime representation for lenses and
JavaScript closures for function values.

### Handoff checkpoint

Worktree: `/Users/jared/.codex/worktrees/ts-codegen/ts`; branch:
`codex/ts-codegen`. Implementation commits:

| Commit | Completed work |
| :--- | :--- |
| `6194b77` | Phases 0–3: runtime, scalar/generic lowering, lenses, matching and nominal data |
| `668bd74` | Phase 4: closures, captures and owned lenses |
| `d1b38ae` | Phase 5: mutable vectors and synchronous hosts |
| `e594e03` | Phase 6: thrown errors, dependencies and complete synchronous corpus audit |

Final full `bun test` regression: **5,217 passed, 569 existing optional skips,
zero failures**, 61 snapshots and 45,759 assertions across 151 files
(629.34 seconds). No claimed TS gate is skipped. Repository `tsc --noEmit`,
formatting and whitespace checks also passed. The Phase 6 gates cover 2,161
generated modules and 4,322 Bun/Node executions in 16 strict TypeScript batches.
Both integer modes pass every claimed synchronous corpus program.

Continue in order, using a **new clean-context subagent for each phase**, and
make a **separate commit after each completed phase** before starting the next:

1. **Phase 7 — not started:** choose per-definition integer-mark syntax, carry
   it into typed IR, and implement/test exact/default boundary adapters and
   rejected boundaries from §4. Whole-file pragmas and compiler options already
   work; per-definition marks and adapters do not.
2. **Phase 8 — not started:** public exports, declaration/package consumer,
   CLI (`--target ts`, `--ints`), required CI gate and `docs/ts-backend.md`.
3. **Phase 9 — not started:** generator/scheduler mode, tasks/channels/deadlock
   tests and compiled playground execution. Retire the 18 explicit task/channel
   inventory deferrals, including the remaining Phase 3 channel wrapper.
4. **Phase 10 — not started:** profile and compare with evaluator/Go/C, then
   optimize with each benchmark's integer mode recorded. Existing Phase 1 and
   Phase 5 measurement files are baselines, not completion of this phase.

Read the latest Phase 6 section of the progress log and the coverage manifests
before continuing; earlier per-phase deferral statements are historical. Keep
the runtime independent of the evaluator, preserve trap-versus-throw cleanup
and iterative self-tail continuations, and retain failure artifacts. Direct
style currently requires synchronous input callbacks; the Node key host blocks
without a timeout, and deep non-self recursion retains the JavaScript stack
limit. Existing frontend restrictions on lens-valued branch moves and source
lens-block injection are documented in the progress log; verified-IR fixtures
cover relevant backend continuations. Sockets remain outside this plan.

---

## 1. Objective

Emit a standalone, strictly typed ES module from `TypedProgram`. Type-check it
with `tsc`, run it under Node and Bun, and match `executeTypedProgram` on every
corpus sample the backend claims. Then make the output useful outside this
repo: readable, generic, and importable with ordinary TypeScript signatures.

```text
Generic typed IR (src/typed-ir/)
    ├──> eval-typed.ts      reference evaluator (specification and test oracle)
    ├──> TS backend         src/backends/ts/ → tsc → node / bun
    └──> specialize → representations → concrete IR → C, Go, Zig, Wasm (planned)
```

Why TypeScript:

- **Reach.** The output runs in browsers, Node, Bun, Deno, and edge runtimes,
  with no native toolchain or Wasm loader.
- **One process.** The compiler is already TypeScript, so source to runnable
  module needs nothing else, including in a browser. The web playground now
  runs programs on the evaluator and could run compiled output instead.
- **A second checker.** Generated code must pass `tsc --strict`, which checks
  much of the lowering independently.

---

## 2. Main design choice: lower from typed IR

The concrete pipeline makes three kinds of decision:

1. **Semantics and resources:** moves, loans, restoration order, cleanup,
   capture, unwinding. Typed IR states these explicitly.
2. **Representation:** thin or scattered lenses, read and write storage,
   callable slot tables, adapters, joins. Targets with fixed-size values and
   static layouts need these, after specialization.
3. **Physical layout:** specific to each target.

A target with garbage collection, closures, and dynamically shaped values needs
mainly the first. `src/eval-typed.ts` already runs generic typed IR with no
representation analysis, through one lens interface (`peek`, `replace`,
`finish`, `project`). So this backend **compiles what the evaluator
interprets**.

**Gains:**

- Generic output: polymorphic definitions stay polymorphic and keep their names.
- No representation restrictions. Programs the concrete pipeline rejects should
  run here. Each such claim needs a test.
- No port of concrete lowering. For scale, the C and Go lowerers are each about
  4,500 lines.

**Costs:**

- Lens access goes through indirect calls, and writes through a projection
  rebuild the immutable values along the path.
- Some work that specialization does for other targets needs its own answer
  here: arithmetic in generic code (§4), dependencies (§6), and records with
  open rows (§5).
- By default `Int` has a smaller range than on other targets (§4).
- This backend adds no check on representation decisions.

**Alternative considered:** lower from specialized IR
(`src/specialize/`), where records are tuples, unions are constructors, needs
are parameters, and every scalar type is known. That removes the three runtime
problems above, but gives up generic signatures and definition names, which are
the main reason to want TypeScript output. If §4's numeric dictionaries prove
too slow or awkward, specializing only the definitions that need them is the
fallback.

**No evaluator fallback.** The backend contract forbids passing a test by
evaluating instead of running generated code. Generated modules import only the
backend's runtime, which is written separately from `eval-typed.ts`. Sharing
code would let one bug hide on both sides of the differential test.
`displayValue` and `displayChar` are the likely exception: copy them into the
runtime and test the two against each other.

---

## 3. Instruction mapping

Whether a value is a lens is static: its `IRValue` type has `tag: 'flow'`. The
evaluator's `isLens` checks should not appear in generated code.

| Typed IR                                  | Generated TypeScript                                                                                                                                                                                              |
| :---------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| definition unit                           | a top-level generic function. The unit's entry only builds a closed function value, so emit it as a declaration.                                                                                                  |
| expression unit                           | a block in `main()`; earlier results are discarded                                                                                                                                                                |
| `IRFunction`                              | a function or arrow; `lensPlace` parameters are `Lens<R, W>`                                                                                                                                                      |
| value / place                             | a `const` / a `let`, named from binding records                                                                                                                                                                   |
| `constant`, `string`                      | a literal (§4); interpolation calls the runtime's display                                                                                                                                                         |
| `tuple`, `record`, `construct`, `variant` | array, object, and tagged object literals (§5)                                                                                                                                                                    |
| `global`                                  | the top-level function or a runtime native                                                                                                                                                                        |
| `move`                                    | read the place at `path`; in debug mode, leave `EMPTY` behind                                                                                                                                                     |
| `acquire`                                 | `project(ref(() => p, v => { p = v; }), path)`                                                                                                                                                                    |
| `lens-tuple`                              | `tupleLens([...])`                                                                                                                                                                                                |
| `lens-construct`, `lens-variant`          | `constructorLens(tag, [...])`                                                                                                                                                                                     |
| `swap`                                    | replace, finish the lens, and turn any `EMPTY` in the old value into unit                                                                                                                                         |
| `call`                                    | materialize unit lens contents, call, then finish borrowed lens arguments **last first**. Owned arguments belong to the callee. A lens result is wrapped in `scoped` to finish them later. With `unwind`, see §7. |
| `call` with `share`                       | the argument may be aliased instead of copied; start by copying                                                                                                                                                   |
| `call` with `detached`                    | a new task (§9)                                                                                                                                                                                                   |
| `give`                                    | take the lens out of its loan or held parameter without finishing it                                                                                                                                              |
| `closure`                                 | bind each capture to a fresh `const`, then create an arrow. JS closures capture variables, but the IR moves values at construction.                                                                               |
| `aslens`                                  | `scoped` over a cell; `finish` runs the compiled cleanup block                                                                                                                                                    |
| `bind`, `borrow`                          | destructure into places; keep the lens under its loan name                                                                                                                                                        |
| `scope`                                   | a block                                                                                                                                                                                                           |
| `case`                                    | an `if` chain of pattern tests, ending in an `unmatched-case` trap. Arm `setup` runs at once; `restored` runs at once or, for a lens result, through `scoped`.                                                    |
| `case-focus`                              | never empty the owner: build a view of the matched fields, wrap it in `scoped`, and write it back through the `written` pattern on finish                                                                         |
| `throw`, `try`                            | §7                                                                                                                                                                                                                |
| `need`, `inject`, `supply`, `widen`       | §6                                                                                                                                                                                                                |
| cleanup `release`, `end`                  | finish the loan or the held owned lens                                                                                                                                                                            |
| cleanup `drop-place`, `restored`          | nothing in release mode; debug checks (§10)                                                                                                                                                                       |

A JS closure over a `let` is a reference to that variable, which is what makes
`acquire` simple without pointers. A place that is never acquired needs no
`ref` and stays a plain local.

**Disposal** runs no user code in the evaluator, so release mode emits nothing
for it. Debug mode keeps a used flag on affine closures and a disposal counter
to stand in for `onDisposeClosure`.

**Self tail calls** must become loops from the first phase that has recursion.
The evaluator's recursion depth doesn't depend on the JS stack, and C and Go
already lower these. `src/backend/imperative/tail-calls.ts` works on finished
statement trees through a per-target dialect, so first try reusing it. Other
deep recursion will still overflow; report the `RangeError` as a distinct
runtime failure.

---

## 4. Scalars

| Laminar          | Runtime representation                                                                        |
| :--------------- | :-------------------------------------------------------------------------------------------- |
| `Int`            | `number` by default; `bigint` in exact code                                                   |
| `Float`          | `number`                                                                                      |
| `U8`, `U32`      | `number`                                                                                      |
| `U64`            | `bigint`, always                                                                              |
| `Bool`, `String` | `boolean`, `string`                                                                           |
| `Char`           | a branded wrapper class, so it differs from a one-character `String` and orders by code point |
| unit             | `null`                                                                                        |

### Default `Int`: a checked `number`

An `Int` must stay within ±(2^53 − 1). **A result outside that range traps**
with `int-range`; it is never silently rounded. So a program in the default mode
either agrees with the reference evaluator or stops with that trap, and the
evaluator remains the test oracle.

- `+`, `-`, and `*` check the result with `Number.isSafeInteger`. The check is
  sound for `*`: a true product outside the range can't round back into it.
- `/` is `Math.trunc(a / b)`, which is exact for in-range operands. `/` and `%`
  raise the checked `DivisionByZero` error on a zero divisor.
- No operation may leave `-0` in an `Int`, so normalize after `*`, `/`, `%`,
  negation, and rounding.
- Float-to-`Int` and `U64`-to-`Int` conversions trap outside the range.
- An `Int` literal or literal pattern outside the range is a compile error that
  suggests exact integers.

Code that relies on 64-bit wrapping or on large values needs exact integers.
Code that only needs wrapping unsigned arithmetic, such as many hashes, can use
`U64` in either mode.

### Exact integers

In exact code, `Int` is a `bigint` with the same semantics as other targets:
`+`, `-`, `*`, and negation wrap through `BigInt.asIntN(64, …)`. Indices,
sizes, and other natives that take or return `Int` need a form for each
representation.

Opt-in comes in two steps.

**Whole program (Phase 1).** `compileTs(program, { ints: 'exact' })` and
`--ints exact`, plus a file pragma so that a program can declare its own
requirement. The existing `// laminar:` pragma only selects `pure` or `dual`, so
`src/frontend/mode.ts` needs a second form. There are no boundaries inside the
program, so this needs no conversions.

**Per definition or module (Phase 7).** A top-level definition, including its
nested functions, can be marked exact. Laminar has no modules yet
(`docs/module-system-options.md`), so module opt-in means marking every
definition in a file until it does. The syntax is undecided. The mark must
reach typed IR (for example, `IRUnit.ints`); targets with 64-bit `Int` ignore
it.

The work here is the **boundary**: a call or definition reference between exact
and default code has one `Int` representation on each side. The compiler
inserts adapters chosen from the static type:

| Crossing type                                            | Adapter                                                                                                 |
| :------------------------------------------------------- | :------------------------------------------------------------------------------------------------------ |
| `Int`                                                    | `BigInt(n)` one way; the other way traps with `int-range` if the value doesn't fit                      |
| tuple or record                                          | rebuild, adapting each part                                                                             |
| lens                                                     | a lens that converts on `peek` and `replace`                                                            |
| function                                                 | a wrapper that adapts arguments and results, including lens arguments                                   |
| type parameter                                           | none: parametric code never inspects the value, and its numeric dictionary comes from the instantiation |
| vector, nominal type, union, or channel containing `Int` | rejected at first with an `int-boundary` diagnostic                                                     |
| `Int` in dependencies or thrown errors                   | rejected at first                                                                                       |

The rejected cases would need a deep copy, which is wrong for a mutable or
borrowed value, or a wrapper of their own. Relax them only when a real program
needs it. Adapting a function or lens must preserve its affine use and
`finish`.

A value too large for a default `Int` can't cross into default code as an
`Int`, so every function that handles it must be exact.

If these boundaries prove too restrictive, the alternative is a distinct 64-bit
signed type (`I64`). The checker would then track the difference through
containers and generics with explicit conversions, but it is a language change
for every target.

### Arithmetic in generic code

In `fn add(x, y) { x + y }`, `x + y` could be a default `Int`, an exact `Int`,
a `Float`, or an unsigned word, and most of these are a `number` at runtime.
The value can't say which rules apply.

So a generic definition that does arithmetic or bit operations on a type
variable takes a **numeric dictionary** as an extra parameter, such as
`num: Num<T>`:

- There is one dictionary each for default `Int`, exact `Int`, `Float`, `U8`,
  `U32`, and `U64`.
- It is required when the definition operates on the variable itself, or passes
  it to a definition that requires one. A bound alone doesn't require it.
- A `global` reference supplies dictionaries from its instance arguments. A
  first-class reference becomes a closure over them, and nested functions use
  their definition's dictionaries.
- Where the operand type is known, emit the operation inline with no
  dictionary.

Comparison and equality work from the values themselves. One known difference:
`assertEqual` failure messages show a whole `Float` as `1.0`, which a plain
`number` can't distinguish from an `Int`. Pass the static type where it is
known; tests compare trap codes, not that text, in generic code.

## 5. Data and types

| Semantic type    | TypeScript                                             |
| :--------------- | :----------------------------------------------------- |
| tuple            | `readonly [A, B]`                                      |
| record           | an object type, `{ readonly x: A; readonly y: B }`     |
| nominal type     | a generated discriminated union on `tag`, with `items` |
| structural union | an inline union of the same tagged shape               |
| vector           | a mutable runtime class over an array                  |
| function         | `(a: A, b: Lens<R, W>) => C`                           |
| type variable    | a generic type parameter                               |

- **Records are objects,** not the name-sorted arrays the evaluator uses. Paths
  with string steps become property access, record spreads become object
  spreads, and removal becomes destructuring. Display, equality, and the result
  protocol must still treat a record as its fields in name order.
- **`UNWRAP`** (and step `0` on a one-case `:=` wrapper) resolves statically
  with `wrapperStep`, instead of the evaluator's runtime `wraps` test.
- **Lists** (`nil`/`cons`) use ordinary tagged values. The result protocol
  converts them to arrays.
- **Vectors must mutate in place.** The evaluator copies the whole vector on
  push and on each element write; compiled output cannot. Ownership makes
  mutation safe, provided `dup` and `array` copy deeply and element lenses
  re-read their parent on every access. `slice` can start as copy-out and
  copy-back, with the evaluator's trap for a replaced or resized view.

**Where TypeScript can't follow.** Casts are expected in four places:

1. Places whose type changes over their lifetime are declared `unknown` and
   cast at each `move` and `acquire`.
2. The `Lens<R, W>` facade over `unknown` storage, inside the runtime.
3. Open-record updates, since row "lacks" constraints have no TS equivalent.
4. Adapters between exact and default code (§4).

`throws`, `needs`, ownership modes, and linearity don't appear in TS types.
Phase 1 adds a per-sample cast count, so growth in unchecked code is visible.

---

## 6. Dependencies

Specialization turns `needs` into an ordinary first parameter. Generic code
can't do that reliably: a function type may carry only a needs row variable,
which one instantiation fills and another leaves empty. Adding the parameter
only where a type shows `needs` would give those two different calling
conventions.

Use what the evaluator does: an **ambient context** in the runtime.

- `need name` copies the visible entry from the current context.
- `inject` pushes an entry, runs its body, and restores in `finally`.
- `supply` wraps a function so that it runs under a snapshot of the current
  context, restored in `finally`.
- `widen` emits nothing.
- A spawned task gets a copy of its spawner's context, and the scheduler saves
  and restores the context when it switches tasks.

This keeps signatures clean. The alternative, a hidden first parameter on every
function, avoids mutable global state but clutters all output.

---

## 7. Errors and traps

- `throw` runs its `unwind` steps, then throws `LaminarThrow`, which carries
  the union value.
- A `call` with `unwind` wraps **only the invocation** in `try`/`catch`. For a
  `LaminarThrow`, it finishes the borrowed lens arguments, runs the unwind
  steps (including `discard` of pending temporaries), and rethrows. Errors from
  normal-path cleanup must not re-enter the handler.
- `try` catches only `LaminarThrow` and binds its value to `caught`.
- A trap is a separate `LaminarTrap` class. It runs no unwinding and no `try`
  catches it. Avoid `finally` around anything that runs program cleanup, or a
  trap would run it.

---

## 8. Runtime library and host

`src/backends/ts/runtime.ts` is ordinary hand-written TypeScript, inlined into
each module or imported from a package. It holds the lens constructors (`ref`,
`project`, `tupleLens`, `constructorLens`, `scoped`), the `Char`
wrapper, numeric dictionaries, equality, deep copy, display, vectors, the needs
context, the two error classes, and the natives.

Keep it small: its size measures how much semantics live at runtime.

Host services (`stdout`, `stdin`, key input, files, random seed) come through
an injected host object. A missing service is a runtime error, as in the
evaluator. Node and browser hosts are separate modules, so the core runtime
imports nothing platform-specific.

---

## 9. Concurrency and blocking

The evaluator runs everything as generators under a cooperative scheduler
(`src/eval-tasks.ts`), so any call can block, including lens cleanup. Plain
TypeScript functions can't.

**Stage 1: direct style.** Ordinary synchronous functions. Reject a program
that has a detached call or refers to `chanSend`, `chanRecv`, or `sleep`, with
an `unsupported-import` diagnostic. A scan of `call` and `global` instructions
finds every case. `getInput` and `waitKey` work here only with a synchronous
host.

**Stage 2: suspending mode.** A program that needs tasks, or targets a host
that can't block (a browser), emits every Laminar function and lens `finish`
as a generator under a scheduler matching the evaluator's ordering and
deadlock detection.

| Option                              | Why not first                                                                               |
| :---------------------------------- | :------------------------------------------------------------------------------------------ |
| Generators everywhere               | One mode, but every program pays in speed and readability                                   |
| `async`/`await`                     | Spreads the same way, and matching the scheduler's order is harder                          |
| Color only functions that may block | Higher-order functions need one convention for callable arguments; needs an effect analysis |

Stage 1 should keep calls and `finish` behind a few lowering helpers, so stage
2 changes emission in one place. Sockets (`listen` and friends) need
asynchronous host requests the evaluator doesn't provide, so they are out of
scope.

---

## 10. Checks

| Check                                                                                                    | Debug | Release |
| :------------------------------------------------------------------------------------------------------- | :---- | :------ |
| Read from an empty place                                                                                 | yes   | no      |
| Restoration runs twice                                                                                   | yes   | no      |
| Affine closure used or disposed twice                                                                    | yes   | no      |
| `restored` place is full                                                                                 | yes   | no      |
| Function ends holding an owned lens                                                                      | yes   | no      |
| Unmatched-case, `int-range` and slice-integrity traps; checked arithmetic, conversion, bounds, assert and panic failures | yes   | yes     |

Tests use debug mode. The first group catches backend bugs that verified IR
rules out; the last row is program behaviour.

---

## 11. Output, build, and integration

- **Module:** types, runtime or import, definitions, and `main()`.
- **Erasable syntax only** (no enums, namespaces, or parameter properties), so
  Node can run the `.ts` directly and `tsc` can emit `.js` and `.d.ts`.
- **`tsc` options:** `strict`, `erasableSyntaxOnly`, `isolatedModules`,
  `noImplicitReturns`. Emit a matching `tsconfig.json`.
- **Formatting:** `oxfmt`, already a dependency.

`build.ts` runs format, `tsc --noEmit`, execution, and comparison. The tests
check all samples in **one `tsc` run** to pay its startup once. Execution is by
`import()` under Bun, with a subset also run under `node`. Compare the result
through the contract's result protocol, plus output text, written files, and
trap code. Keep artifacts on failure.

Existing code to change:

| Where                                     | Change                                                                                                             |
| :---------------------------------------- | :----------------------------------------------------------------------------------------------------------------- |
| `src/runtime-imports.ts`                  | add `'ts'` to `ImportBackend`; claim it per native as tests cover each                                             |
| `src/compiler.ts`                         | add `compileTs(program)`; `compileSource` is built around `TargetConfig` and concrete IR, neither of which applies |
| `src/frontend/mode.ts`, `src/frontend.ts` | read the exact-integer pragma                                                                                      |
| `cli/laminar.ts`                          | accept `--ints exact` and `--target ts` for `emit`, `run`, and later `test`; bypass `detectTarget`                 |
| `test/backend/backends.ts`                | add a `ts` backend to `BackendName` and `expectRun`, plus trap comparison                                          |
| `.github/workflows`                       | add the TS corpus to the execution gate; it must never skip                                                        |

---

## 12. Phases

**Progress:** Phases **0–6 complete** at `e594e03`; Phases **7–10 unstarted**.
The handoff checkpoint above records validation and the required continuation
workflow. The gates below remain the implementation contract.

Each phase passes when its samples type-check and match the evaluator. Sample
names refer to `test/backend/`.

Run samples with default integers, except those that need 64-bit range or
wrapping. List those explicitly and run them in exact mode. Every claimed sample
must also pass in whole-program exact mode.

| Phase | Work                                                                                                                                                                             | Gate                                                                                                                                                                                                                                                                                                                                              |
| :---- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0     | Runtime core, syntax tree and printer, emitter, runner with batched `tsc`, a hand-written fixture (`ref`, projections, type-changing lens, `scoped`, capture copy, tagged union) | Fixture passes under Bun and `node`; each debug check fires when violated                                                                                                                                                                                                                                                                         |
| 1     | Scalars with default and whole-program exact `Int`, numeric dictionaries, strings, tuples, records, definitions, generics, natives, self tail calls                              | Scalar, record, and generic `corpus` cases; `stringSamples`, `conversionSamples`; numeric and word tests; `int-range` tests at both limits and for `-0`; one generic definition used at every numeric type; a changing-specialization recursion case; a deep tail-recursion case. **Measure both `Int` modes, dictionary cost, and cast counts.** |
| 2     | Places, lenses, swaps, loans, lens tuples                                                                                                                                        | Lens and swap `corpus` cases, `computedAliases`, `lensResultSamples`, `aggregateResultSamples`                                                                                                                                                                                                                                                    |
| 3     | `case`, `case-focus`, nominal types, unions, constructor lenses                                                                                                                  | `nominalSamples`, `unionSamples`, `nominalUnionSamples`, `wrapperSamples`, `recordFieldSamples`, `borrowedPatternSamples`, `borrowedNominalSamples`, the branch and join samples                                                                                                                                                                  |
| 4     | Closures, first-class functions, owned lenses, `aslens`, `give`                                                                                                                  | Callable, closure, `capturedCleanupSamples`, `ownedLensSamples`, `aslensSamples`, `deferredStorageSamples`                                                                                                                                                                                                                                        |
| 5     | Vectors, byte I/O, host natives                                                                                                                                                  | `vectorSamples`, `vectorTraps`, `runtimeImportSamples`; an indexed-write loop that scales linearly                                                                                                                                                                                                                                                |
| 6     | Thrown errors and dependencies                                                                                                                                                   | `throwsSamples`, `test/throws-execution.test.ts`, `test/di.test.ts`; then every non-task sample in the corpus                                                                                                                                                                                                                                     |
| 7     | Per-definition exact integers: syntax, typed IR mark, boundary adapters (§4)                                                                                                     | Each adapter in both directions; each rejected boundary; out-of-range traps; a mixed program matching the evaluator                                                                                                                                                                                                                               |
| 8     | Exports, packaging, CLI, CI, `docs/ts-backend.md`                                                                                                                                | A sample npm consumer type-checks against the `.d.ts` and runs                                                                                                                                                                                                                                                                                    |
| 9     | Suspending mode (§9)                                                                                                                                                             | `taskSamples`, channel and deadlock tests; the playground can run compiled output                                                                                                                                                                                                                                                                 |
| 10    | Performance, guided by profiles                                                                                                                                                  | Recorded comparison with the evaluator, Go, and C on `bench/algorithms`, noting each program's `Int` mode                                                                                                                                                                                                                                         |

**Current gate qualification after Phase 6:** Phase 1 claims all 94 names;
Phase 2 claims all 95; Phase 3 claims 227/228, with only the channel wrapper
explicitly deferred to Phase 9. Phase 4 claims all 349; Phase 5 claims all
29 vector samples, 3 vector failures (the plan's `vectorTraps`) and 23
runtime-import samples. Every earlier non-task deferral now passes.

The Phase 6 inventory audits all exported sample families in `test/backend`,
including the full execution corpus, all ABI migration samples, the DI execution
fixtures and the mutual-recursion entry-first fixture: 44 inventories containing
1,665 claimed names and 18 explicit task/channel deferrals. The differential gate
deduplicates identical source texts into 935 programs, strictly checks batches
of at most 200 generated modules (one tsc invocation per batch), and executes all
of them under Bun and Node in both Int modes. Results, exact stdout, files,
affine disposal counts and checked-error union payloads match the evaluator.
No named corpus program requires an exact-only exclusion. The 63 checker-accepted
legacy `.lm` corpus bodies also pass; a separate manifest accounts for all 19
frontend-rejected bodies and 17 rejected definitions.

Task, channel and network services fail early with `unsupported-import`, before
unsupported channel/socket types can obscure that diagnostic. Direct style is
synchronous; suspending mode remains Phase 9, and sockets remain out of scope
as described in §9. Native optional-toolchain skips do not skip any TS gate.
Per-definition integer boundaries, public exports, packaging and CLI/CI routing
remain Phases 7–8. See the progress log for final checks and the existing frontend
restrictions on lens-valued branches and lens-block injection syntax.

The evaluator defaults to a limit of 1,000,000 steps; long-running samples need
a higher `maxSteps` when used as the oracle.

**Phase 8 export boundary.** Export named definitions with ordinary generic
signatures. Default `Int` exports as `number` and exact `Int` as `bigint`.
Check incoming default `Int` arguments with `Number.isSafeInteger`, and wrap
incoming exact ones. A generic export that needs a numeric dictionary must be
exported at a chosen type. As in the C backend, start by rejecting exports that
can throw, have needs, or return a closure that must be called; also keep lens
parameters and results inside the module. `Char` needs a public constructor or
conversion. Letting a TypeScript caller pass its own lens would require a
backend contract revision.

**Phase 10 candidates,** cheapest first: inline static projection paths; access
a place directly when a lens doesn't escape; skip range checks and `-0`
normalization where analysis proves them unnecessary; avoid copies for `share`;
pass fewer dictionaries by specializing hot definitions; specialize by lens
shape while keeping types generic.

## 13. Files

```text
src/backends/ts/runtime.ts     lenses, scalars, vectors, display, needs, errors, natives
src/backends/ts/hosts/         Node and browser hosts
src/backends/ts/types.ts       semantic types → TS types, nominal declarations
src/backends/ts/syntax.ts      printer, identifier and keyword escaping
src/backends/ts/lower.ts       TypedProgram → statement tree
src/backends/ts/emit.ts        emitTs
src/backends/ts/build.ts       format, tsc, execute, compare
test/ts/                       runtime, fixture, and corpus tests
docs/ts-backend.md             reference, written in Phase 8
```

`lower.ts` calls `verifyTypedProgram` first and refuses unverified input.
Split it by instruction family early; the C and Go lowerers show how large a
single file gets.

---

## 14. Risks

| Risk                                                                    | Mitigation                                                                                               |
| :---------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------- |
| A program works elsewhere but traps with `int-range` here               | The trap and the literal diagnostic name exact integers; document the difference prominently             |
| Two `Int` representations double the untested paths                     | Run every claimed sample in exact mode too                                                               |
| Per-definition boundaries are too restrictive or subtle                 | Ship whole-program exact first; add adapters case by case; consider `I64` (§4)                           |
| Dictionaries or range checks are too slow                               | Inline known types; measure in Phase 1; fall back to specializing the definitions that need dictionaries |
| Lens indirection is slow                                                | Plain locals for never-acquired places; Phase 10                                                         |
| Casts hide lowering bugs                                                | Limit them to §5's cases; track counts                                                                   |
| Cleanup order differs from the evaluator                                | Samples that print during restoration, on normal and throwing paths                                      |
| In-place vector mutation exposes aliasing the evaluator's copying hides | Aliasing tests around `dup`, `share`, `array`, slices, and element lenses                                |
| Suspending mode needs a second lowering                                 | Keep calls and `finish` behind helpers from the start                                                    |
| Deep non-tail recursion overflows the JS stack                          | Document it and report it distinctly                                                                     |
| TypeScript changes break output                                         | Use the pinned `tsc` and a conservative subset of the language                                           |

---

## 15. Decisions

Settled:

- Lower from typed IR, for generic, readable output (§2).
- `Int` is a `number` by default, with exact 64-bit integers as an opt-in (§4).
- A default `Int` result outside ±(2^53 − 1) traps rather than rounding (§4).
- The first release has no tasks; direct style ships first (§9).

Settled in Phase 1: `// laminar: ints exact` (or `default`) in the file header, alongside an optional language-mode pragma. The checker preserves it as `TypedProgram.ints`; conflicting `compileTs` options are rejected. CLI routing remains Phase 8.

Open:

- Syntax for the per-definition integer mark (Phase 7).
