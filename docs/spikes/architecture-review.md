# Architecture review

Status: review and recommendations (not an implementation plan)
Date: 2026-12-22
Base: `main` at `d051d0b1`

A review of the compiler for correctness, maintenance and readability. It follows the
[tech-debt audit](tech-debt.md) of 2026-12-17, whose steps 1–12 have since largely landed, so it
does not repeat that audit. It asks what the architecture looks like now, and what to do next.

## Summary

The architecture is sound. The phases are real, the IRs have independent verifiers, caching is
disciplined, and there are **no runtime import cycles**. The remaining problems are of three kinds:

1. **Wasm miscompiles checked errors.** Two bugs in one file make a `catch` run when nothing
   threw. The program either traps or silently returns the wrong value. 97 of 160 generated
   programs fail. The generator that finds them already exists, but is not run on Wasm.
2. **Several invariants live in prose, strings or key order instead of types.** Examples are which
   IR phase a program is in, what a layout is, and which backends implement a native.
3. **Files were split, but functions were not.** 36 functions are over 500 lines, and the largest
   is 2,508. This is now the main obstacle to reading the code.

| #   | Finding                                                             | Kind        | Severity | Effort  |
| --- | ------------------------------------------------------------------- | ----------- | -------- | ------- |
| 1   | [Wasm runs handlers and cleanups with a stale error](#1-wasm-runs-handlers-and-cleanups-with-a-stale-error) | correctness | **high** | simple  |
| 2   | [Random differential tests skip Wasm and TypeScript](#2-random-differential-tests-skip-wasm-and-typescript) | correctness | **high** | simple  |
| 3   | [The verifier guesses the phase from a unit-id prefix](#3-the-verifier-guesses-the-phase-from-a-unit-id-prefix) | correctness | medium   | simple  |
| 4   | [Internal errors lose their stack and location](#4-internal-errors-lose-their-stack-and-location) | correctness | medium   | simple  |
| 5   | [Checking is quadratic in definitions per file](#5-checking-is-quadratic-in-definitions-per-file) | performance | medium   | complex |
| 6   | [`compileSource` defeats the emit cache](#6-compilesource-defeats-the-emit-cache) | performance | low      | simple  |
| 7   | [Very large functions](#7-very-large-functions)                     | readability | **high** | complex |
| 8   | [Layout keys are parsed as data](#8-layout-keys-are-parsed-as-data) | maintenance | medium   | simple  |
| 9   | [Native operations are declared in many places](#9-native-operations-are-declared-in-many-places) | maintenance | medium   | complex |
| 10  | [Duplicated assembly and session code](#10-duplicated-assembly-and-session-code) | maintenance | medium   | mixed   |
| 11  | [Layering is mostly unenforced](#11-layering-is-mostly-unenforced)  | maintenance | medium   | simple  |
| 12  | [Smaller hygiene items](#12-smaller-hygiene-items)                  | maintenance | low      | simple  |

If only three things get done: fix 1, do 2 in the same change, then start on 7 with
`analyzeProgram`.

## What is working

These are worth protecting while changing the rest.

- **No runtime cycles.** Over 436 non-test files in `src/`, `cli/`, `web/` and
  `parser-generator/`, the value-import graph is acyclic. The previous audit found a 10-module
  value cycle.
- **Independent verification.** Typed, optimized, representation, concrete and linear IR each have
  a verifier that recomputes facts instead of trusting the producer. `verify-ir.ts` tracks slots,
  loans, held lenses and throw edges on its own.
- **A reference evaluator as oracle**, with a shared corpus across backends. This is what made
  finding 1 easy to prove.
- **Honest types.** `src/` and `cli/` have no `@ts-ignore`, about 28 `as any` and 12
  `as unknown as`. IR switches often end in `satisfies never`.
- **Careful caching.** Keys are full SHA-256, cached lowering records what it read from its
  imports, and the reasons are written down next to the code.
- **The boundary registry.** `src/boundary/` is target-neutral and a test keeps it that way. Use it
  as the model for finding 11.
- **Readable inference visitors.** `call()` in `src/frontend/infer/visit/call.ts:127` is a list of
  named steps. It is the best example in the repository of how to break up a large function.

## Correctness

### 1. Wasm runs handlers and cleanups with a stale error

Generated Wasm reports a thrown error through a global named `error`, and each `try` enters its
handler if that global is non-zero. Two places in `src/backends/wasm/lower.ts` run user code while
it still holds an error that has already been dealt with. Any `try` in that code then sees the old
error and runs its own `catch`.

This program returns `"fine"` on the reference evaluator and `"WRONG"` on Wasm:

```
// laminar: dual
fn safe(n) { try { if n > 100 { throw Small(n) } else { "fine" } } catch { _ -> "WRONG" } }
{ try { if true { throw Worse(9) } else { "none" } } catch { Worse(_) -> safe(1) } }
```

If the inner `catch` names its cases instead of using `_`, no arm matches the stale error and the
program stops with trap 2.

**Bug A: the error is cleared after the handler, not before** (`lower.ts:2121`).

```ts
handled.push(
    globalSet('error', i32(0)),
    set(resultLocal, blockLower(ctx, i.handler)),
);
```

`blockLower` appends the handler's instructions to `handled` while the arguments of `push` are
still being evaluated. The clear therefore lands after the whole handler body. Splitting this into
two `push` calls fixes it.

**Bug B: cleanups run with the error set** (`lower.ts:2131` for `throw`, `lower.ts:2036` for a
call that fails). Unwinding runs lens cleanups, which can call functions containing a `try`. The
error should be held in a local, the global cleared while cleanups run, and then restored before
the branch.

Task: [Direct Wasm runs handlers and cleanups with a stale error](../done/wasm-stale-error-in-handlers.md) (done).

Evidence, using the existing generator in `test/backend/throws-programs.ts`:

| Seeds 0–159 of `throwsProgram` | Agree with reference | Trap |
| ------------------------------ | -------------------- | ---- |
| Current code                   | 63                   | 97   |
| With both fixes (trial, reverted) | 160               | 0    |

Fixing only A is not enough: a cleanup with a catch-all `try` still runs the wrong handler. The
trial fix was not checked against the platform-boundary paths (`lower.ts:2318`, `lower.ts:2357`),
which also read and clear `error`.

The underlying hazard is that a `Builder` appends to a mutable `body` while expressions are being
built, so the order of emitted code depends on JavaScript argument order. A search found no other
instance of bug A's shape, but nothing prevents one. A helper such as
`b.into(body, () => { ... })`, with a rule that no call that emits may be an argument of `push`,
would make it harder to repeat.

### 2. Random differential tests skip Wasm and TypeScript

All 757 tests in `test/wasm/corpus.test.ts` pass with both bugs above present. The hand-written
corpus has no `try` reached from a handler or a cleanup. The random generators produce that shape
constantly, but `compiledRandomCases` in `test/backend/random-cases.ts` runs only the backends in
`BackendName`:

- `wasm` is not a `BackendName` at all (`test/backend/backends.ts:27`), so Wasm has its own
  corpus runner.
- `ts` is one, but no CI lane selects it, so random programs never reach it.

For this review the generators were run on both. TypeScript agreed on all 65 `throws` seeds and 40
owned-lens seeds tried, and Wasm agreed on 148 owned-lens seeds.

Task: [Random differential tests for Wasm and TypeScript](../done/wasm-ts-random-differential-tests.md) (done).

**Recommendation.** Add `wasm` to `BackendName` and run both generators on `ts` and `wasm` in CI.
Wasm needs no toolchain and ran about two programs a second with verification on, so 40 seeds per
generator is affordable. Land this with the fix for finding 1. More generally, a new backend should
join the shared harness, and not bring its own.

### 3. The verifier guesses the phase from a unit-id prefix

`src/typed-ir/verify-ir.ts:497` decides whether to check ownership like this:

```ts
const checksOwnership = !program.units.some((u) => u.id.startsWith('spec_'));
```

One specialized unit turns off ownership *and* effect checking for the whole program. If the
naming in `specialize.ts:360` changes, the checks come on or go off with no error.

This is a symptom of a wider gap. `TypedProgram` is one type for at least three phases: as lowered,
as optimized, and as specialized. The differences are in comments. `Instruction` and `IRPattern`
describe several variants as "specialization turns it into" something else, and `positions()` casts
a path to `number[]` because "records are gone" by then. Nothing stops a consumer of specialized IR
from receiving a `record` instruction except a runtime failure.

**Recommendation.** First, replace the prefix test with an explicit field, for example
`phase: 'checked' | 'specialized'`, set by the pass. `effectsErased` already works this way. Later,
consider `SpecializedInstruction = Exclude<Instruction, { op: 'record' | 'variant' | ... }>`, so
the compiler enforces what the comments say. This does not need new IRs.

### 4. Internal errors lose their stack and location

`backendError` (`src/frontend/unit-check.ts:1210`) turns any unexpected exception into
`CompileError('backend', 'internal', message)`. The stack is dropped, there is no `cause`, and
`LAMINAR_DEBUG=1` does not help. A `TypeError` deep in lowering is reported as a one-line message.
`internalDiagnostic` in the same file does this properly for checking: it says it is a compiler bug
and prints the stack under `LAMINAR_DEBUG`.

**Recommendation.** Give `CompileError` a `cause`, and route both paths through one helper.

Related: IR verification runs only with `LAMINAR_VERIFY_IR=1`, so users never get it. Always
running it would roughly double compile time (437 ms to 866 ms for C and 441 ms to 855 ms for Wasm
on a 60-function program). A middle ground is one `verifyConcreteProgram` before emission in
`laminar build`, or rerunning with verification when an internal error occurs, so that bug reports
name the phase that broke the invariant.

## Performance with architectural causes

### 5. Checking is quadratic in definitions per file

One-line functions, no cache, verification off:

| Definitions | Total   | Per definition |
| ----------- | ------- | -------------- |
| 200         | 0.46 s  | 2.3 ms         |
| 400         | 1.31 s  | 3.3 ms         |
| 800         | 4.26 s  | 5.3 ms         |
| 1,600       | 15.18 s | 9.5 ms         |

Each group of definitions does work proportional to the whole environment:

- `new Inferencer` renumbers the type variables of **every** visible scheme
  (`src/frontend/infer.ts:330`), about 15% of the time at 1,600 definitions.
- `checkGroup` rebuilds the import list for every binding (`check.ts:1060`), about 12%, and copies
  every name (`check.ts:1086`).
- `structuredClone` is 27% of self time across checking.

The cause is that environments are copied for safety, where they could be shared safely. Schemes
are already effectively immutable once published.

**Recommendation.** Freeze schemes when they are published, then import them into a solver on first
lookup instead of all at once. Keep one import index per `Checker` that `publishGroup` extends. The
item cache hides this cost on edits, but not on a cold check, and the cost of each miss still grows
with the file.

Plan: [Share published schemes and import them on demand](../done/shared-published-schemes-plan.md) (done).
Its profile found a larger cost than those above: every elaboration carried a binding for every global in
scope. At the end of that plan, `bench:check-scaling` gave 0.23 to 0.24 ms per definition for 800 one-line
functions, against 3.6 to 3.7 ms on the code before it, and 0.06 to 0.07 ms per type against 1.6 to 1.8 ms.

### 6. `compileSource` defeats the emit cache

On an emit-cache hit, `compileProgram` returns a result whose `concrete` is a lazy getter, so that
lowering is skipped unless someone reads it. `compileSource` and `compileWasmSource` then build
their result with `{ ...compileProgram(...), diagnostics }` (`src/compiler-core.ts:149` and `:172`).
Spreading an object reads its getters, so the lowering always runs.

On a 60-function program, a Wasm cache hit takes 0.19 ms, and 119 ms once spread. No production
caller passes `emitCache` to these two functions today, so this breaks a documented promise and not
a current user. Pass `diagnostics` into `compileProgram`, and make `concrete` an explicit function,
since a getter that does 100 ms of work is easy to trigger by accident.

## Readability and maintenance

### 7. Very large functions

| Lines | Function                | Location                                  |
| ----- | ----------------------- | ----------------------------------------- |
| 2,508 | `emitOptimizedTs`       | `src/backends/ts/lower.ts:268`            |
| 2,394 | `verifyTypedProgram`    | `src/typed-ir/verify-ir.ts:144`           |
| 2,254 | `lowerWasm`             | `src/backends/wasm/lower.ts:173`          |
| 1,633 | `runTypedProgram`       | `src/eval-typed.ts:406`                   |
| 1,424 | `lowerTypedUnit`        | `src/typed-ir/lower-typed.ts:288`         |
| 1,319 | `lowerC`                | `src/backends/c/lower.ts:86`              |
| 1,051 | `lowerGo`               | `src/backends/go/lower.ts:80`             |
| 879   | `analyzeProgram`        | `src/module-check.ts:97`                  |
| 706   | `analyze`               | `src/frontend/unit-check.ts:494`          |

Of about 11,000 functions, 236 are over 100 lines and 36 are over 500 (nested functions are counted
as well as the ones that contain them).

These are closures over shared mutable locals, so no part can be read, typed or tested alone. The
bugs in finding 1 sit inside a 2,254-line one.

The C and Go lowerers have been split into "families", which helped file size but not coupling.
Every family takes a `LowerContext` of about 70 members (`src/backends/c/lower/context.ts`), many of
them forwarding arrows such as `variant: (id, n) => variant(id, n)` that exist because the
functions refer to each other before they are defined. A family's real dependencies are visible only
in its destructuring.

**Recommendation.** Follow `visit/call.ts`: small top-level functions, an explicit context, and
named intermediate values. In order of value:

1. **`analyzeProgram`.** It is one loop body that resolves imports, builds scopes, checks, computes
   exports, finds private-type leaks, builds schemas and publishes an interface. These steps are
   nearly independent, and it sits on every compile path. It also casts `ReadonlyMap` to `Map` in
   eight places to update `metadata`, whose declared type is wrong while it is being built.
   Plan: [Break up `analyzeProgram`](../done/break-up-analyze-program.md) (done).
2. **`lowerWasm`**, one function per instruction, alongside the fix for finding 1.
3. **`emitOptimizedTs`**, separating the decision about how each function is emitted from printing.
4. **The C and Go contexts**, split into four or five cohesive objects (naming, layout queries,
   expression building, helper registry) so each family states what it needs.

Plan for 2 to 4: [Layout facts, and breaking up the backend lowerers](../done/architecture-review-steps-7-8.md) (done).

`verifyTypedProgram` is best left until last. It is long, but it is stable and self-contained.

### 8. Layout keys are parsed as data

A `ConcreteLayout` has a `key`, a JSON string that gives it an identity. Several consumers parse it
to recover facts that the layout does not state:

- `JSON.parse(layout(id).key)[2] === 'lens'` in `wasm/lower.ts:290` and `wasm/layout.ts:14`
- `JSON.parse(JSON.parse(key)[3])[1]` in `concrete-ir/layout-definitions.ts:72`
- also `c/lower.ts:1169`, `backend/type-names.ts:9` and `:35`, and `reporting.ts:39`

The position of an element in a cache key is thus part of the interface to the C, Go and Wasm
backends, and TypeScript cannot see it. Put the facts on the layout (`origin: { kind: 'lens', ... }`) and treat
`key` as opaque.

The same applies, less urgently, to definition identities. About 30 places test or slice prefixes
such as `native/` and `constructor/`. One module with `nativeName(id)` and `isConstructor(id)`
would do. `importName` in `runtime-imports.ts` is already most of it.

Plan: [Layout facts, and breaking up the backend lowerers](../done/architecture-review-steps-7-8.md),
part B (done).

### 9. Native operations are declared in many places

Adding a native such as `bitAnd` means editing the signature list, `tsImports` and `wasmImports`
in `src/runtime-imports.ts`, `native-semantics.ts`, `frontend/builtin-table.ts`,
`runtime-values.ts`, `backend/runtime-spec.ts`, and each backend. The name `bitAnd` appears in nine
source files, and `charCode` in eleven.

Implementations per backend are unavoidable, but the facts are not. Whether a native can throw is
stated both by `checkedErrors` and by `mayThrow`, and commit `da1c15ba` had to correct a
disagreement between them (a test now compares the two). Backend support is a separate list of names per backend.

**Recommendation.** One record per native holding its signature, errors, category and source name.
Derive `mayThrow` from the errors. Let each backend export its implementations as a table, and
derive `backends` from those tables.

### 10. Duplicated assembly and session code

- **Hot sessions.** `#planCells` and `#adoptCells` are identical, 89 lines, in
  `src/hot/session.ts:754` and `src/hot/ts-session.ts:664`. The two classes implement one interface
  and share most of their state handling. Extract a common core that takes an engine. *(simple)*
- **Test programs.** `checkProgramTests` (`src/module-check.ts:1036`) assembles a program by hand
  instead of using `lowerCheckedUnits`, and leaves out `hostedDeclarations` and `typeAliases`.
  Nothing that runs tests reads them today, but the next field added to a program will be missed in
  the same way. *(simple)*
- **A second checking path.** `checkTypedFile` and `checkItems` (`src/frontend/check.ts:1327`) are
  used only by eight test files, although the [architecture guide](../architecture.md) says there
  is one pipeline. Those tests exercise code that users never run. *(simple)*
- **C and Go lowering.** Between 14% and 68% of lines match across paired family files, with
  `matches.ts` at 60%, and 94 commits have touched both backends. The
  [shared backend core](../done/shared-backend-core.md) work deliberately stopped at some of these,
  so this is not a call to unify everything. `matches.ts` is the one worth another look.
  *(complex)*

### 11. Layering is mostly unenforced

Only the `src/boundary/` rule has a test. The audit's step 13 is still open, and these edges remain:

- `src/hot/cli-runner.ts:16` imports `web/` and `examples/`. The CLI's REPL therefore depends on the
  playground and on two example platforms' host code.
- `typed-ir` and `optimized-ir` import `backend/target.ts`, mostly to get `BackendDiagnostic`. That
  class belongs in `core/`. The file has 67 importers, second only to the IR definitions and the AST.
- `frontend/check.ts` imports typed-IR lowering and verification.
- There is a 49-file cycle through **type** imports, from `cache-types.ts` through the checker to
  `repl.ts`. It is harmless at run time, but it means none of those modules can be understood or
  extracted alone.

A further 69 files, 18,500 lines, sit directly in `src/`, with no directory to say which layer they
are in.

**Recommendation.** Generalize `test/boundary/no-backend-imports.test.ts` into a table of allowed
directory dependencies, with today's violations listed as exceptions that may only shrink. Do this
before moving files, so each move can be seen to help. Assert that there are no runtime cycles too,
since that is true now and easy to lose.

### 12. Smaller hygiene items

- **Compiler flags.** `noUnusedLocals` and `noUnusedParameters` report 177 lines in `src/`, `cli/`
  and `web/`, many of them imports left over from file splits. `noUncheckedIndexedAccess` reports
  280 errors in 24 files, 85 of them in `wasm/lower.ts`. Turn on the first two now, and the third
  one directory at a time.
- **Exports.** Of 1,244 exported values in `src/`, 81 are used in no other file and 64 only by tests.
- **Documentation links.** 31 links to `.md` or `.ts` files in the live docs are dead, mostly
  because plans moved to `docs/done/`. A cleanup on 2026-12-22 fixed about 50 more. A link check in
  CI would keep them fixed.
- **Cache version.** `compilerSourceFiles` ignores a missing directory, so a CLI packaged without
  its sources would get the same version for every release and could serve stale cache entries.
  It is fine while the CLI runs from source. Make an empty file list an error before packaging it.

## Suggested order

| Step | Work                                                                                     | Difficulty |
| ---- | ---------------------------------------------------------------------------------------- | ---------- |
| 1    | Fix both Wasm error bugs, and run the random generators on `wasm` and `ts` in CI (1, 2)   | simple     |
| 2    | Explicit phase on `TypedProgram`; keep the cause of internal errors (3, 4)                | simple     |
| 3    | Import-rule test, no-runtime-cycle test, unused-code flags, link check (11, 12)           | simple     |
| 4    | Remove the hot-session, test-program and `checkTypedFile` duplicates; fix the spread (6, 10) | simple  |
| 5    | Break up `analyzeProgram` (7)                                                             | complex    |
| 6    | Share published schemes and import them on demand (5)                                     | complex    |
| 7    | Facts on layouts instead of parsed keys (8)                                               | simple     |
| 8    | Break up `lowerWasm`, then `emitOptimizedTs`, then the C and Go contexts (7)              | complex    |
| 9    | One record per native operation (9)                                                       | complex    |

Steps 1 to 8 are done (2026-12-23): see the [Wasm error fix](../done/wasm-stale-error-in-handlers.md),
the [plan for steps 2 to 4](../done/architecture-review-steps-2-4.md), the
[plan for step 5](../done/break-up-analyze-program.md), the
[plan for step 6](../done/shared-published-schemes-plan.md) and the
[plan for steps 7 and 8](../done/architecture-review-steps-7-8.md).

Steps 1 to 4 are independent of each other. Step 5 before 6 makes the change to environments easier
to see.

## Method and limits

- Import graph, function lengths and export use were computed by scripts over the tracked files.
  Function lengths come from a parsed syntax tree. Imports and export use were matched by text, so
  treat those counts as approximate.
- Timings are single runs on one Apple Silicon machine, with verification off unless stated. Use
  the ratios, not the absolute numbers.
- The Wasm fix was tried in a scratch worktree and reverted. No compiler code changes with this
  document.
- Read closely: module checking, the checker's group handling, caching, IR definitions, compiler
  entry points, and the parts of the Wasm lowerer named above. Sampled: the inferencer, the verifier,
  and the C, Go and TypeScript lowerers. Not reviewed: the parser generator, platform host code, the
  boundary marshallers, the playground UI, and the soundness of the type system itself.
- The full test suite was not run.
