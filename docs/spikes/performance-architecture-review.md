# Performance architecture review

Status: items 1–6 are implemented ([results](#items-16-as-implemented)). Item 7 is done, in the
[borrowed shared parameters plan](../done/borrowed-shared-parameters-plan.md). The rest are recommendations.
Date: 2026-12-22. Base: `main` at `d051d0b1`. Apple M5 Pro, Bun 1.4.2, macOS arm64.

This covers the compiler, the CLI, the edit loop, generated code on every target, the reference
evaluator and the cost of tests. It builds on the [playground performance work](../done/playground-perf.md),
[caching](../done/aggressive-caching.md) and the [TS/Wasm benchmark spike](ts-wasm-bench-results.md).

## Summary

There are two main problems.

1. **The compiler repeats work.** It re-parses the same text, rebuilds the same builtin table,
   re-verifies the same program, and computes optimizer facts that most backends never read. Small
   prototypes removed much of this with identical output.
2. **Generated code copies values at their last use.** A value passed on for the last time is
   copied, then the original is dropped after the call. This blocks tail-call loops and in-place
   reuse in C, and makes Wasm memory grow quadratically on a simple list loop.

| Measured with throwaway prototypes | Before | After | Change |
| --- | ---: | ---: | ---: |
| Re-check after an edit, tea-ui `form` | 254 ms | 112 ms | 2.3× |
| Re-check after an edit, `flow.lm` | 73–103 ms | 45 ms | 1.6–2.3× |
| Optimize stage for C/Go/Wasm, tea-ui `form` | 388–418 ms | 72 ms | 5.5× |
| Optimize and emit for TS, tea-ui `form` | 403–433 ms | 159–167 ms | 2.6× |
| CLI `check flow.lm`, warm disk cache | 474 ms | 267 ms | 1.8× |
| CLI `run unions.lm --target wasm` | 397 ms | 274 ms | 1.4× |
| Reference evaluator, 4,000-element vector loop | over 12 s | 0.9 s | quadratic → linear |
| C list build and sum, hand-edited to move at last use | 1,893 ms | 1,003 ms | 1.9× |

**Do first:** items 1–6 below. They are small, and each is already prototyped. **Then** build
last-use moves (item 7, now done), which has the largest effect on generated code. **Longer term**, intern types
(item 11, now done for the checker, typed IR and item codec), which addresses the cause of most cloning, hashing and comparison cost.

## Recommendations in order

| # | Change | Helps | Size | Evidence |
| ---: | --- | --- | --- | --- |
| 1 | Make optimizer `facts` lazy, and drop the unused ones | C, Go, Wasm, TS compile | simple | prototype |
| 2 | Validate, clone and freeze units in one walk | all compiled targets | simple | prototype |
| 3 | Reuse parses within a compile session | every check | simple | prototype |
| 4 | Stop fully verifying the program on every platform check | every check | simple | prototype |
| 5 | Build the default platform selection only when it is used; build builtin tables once | CLI, every check | simple | prototype |
| 6 | Flatten reborrow chains in the reference evaluator | reference runs, tests, playground | simple | prototype |
| 7 | **Done** ([plan](../done/borrowed-shared-parameters-plan.md)): turn the last copy of an owned value into a move | all generated code | complex | hand-edited C |
| 8 | Verify each IR once in tests | test suite, CI | simple | counted |
| 9 | Unbox scalars and direct field access in Wasm; finish TS phases 5–6 | Wasm, TS runtime | complex | benchmark |
| 10 | Share one builtin environment between definition groups | cold checks | complex | profile |
| 11 | **Done for the checker, typed IR and item codec** ([plan](../done/shared-checked-types-plan.md)): intern semantic types | whole compiler | complex | counted |
| 12 | Append to uniquely owned strings in place | C, Go | complex | scaling test |

## Items 1–6 as implemented

Medians in one process, before and after on the same machine and paths, with verification off.
Checked programs, optimized bodies, and the TS, C, Go and Wasm output of the 13 programs compared
were identical.

| | Before | After |
| --- | ---: | ---: |
| Re-check after an edit, tea-ui `form` | 206 ms | 62 ms |
| Re-check after an edit, `flow.lm` | 56 ms | 34 ms |
| Optimize, tea-ui `form` | 295 ms | 50 ms |
| Optimize and emit for TS, tea-ui `form` | 336 ms | 129 ms |
| CLI `check flow.lm` | 240 ms | 170 ms |
| CLI `run unions.lm --target wasm` | 220 ms | 170 ms |

- **1:** facts left `OptimizedProgram`. `factsOf(program)` computes each on first use, so
  `verifyOptimizedProgram` no longer compares them. The `nodes` and `units` facts are gone.
- **2:** validating and copying are one walk. Freezing is still a second, since the passes run
  between them. `specializeOptimizedProgram` still clones the program twice.
- **3:** `session.parse`. The checker's small generated texts are still parsed each time.
- **4:** the second option. `session.verified` remembers a unit with the signatures its verification
  read. The first check of a process, and one without a session, verify everything.

## Where compile time goes

Uncached per-stage times from `bun run bench:playground`, cold / warm JIT, in ms:

| Example (Wasm target) | Check | Optimize | Emit | Total |
| --- | ---: | ---: | ---: | ---: |
| `flow.lm`, 567 lines | 279 / 250 | 100 / 91 | 143 / 130 | 544 / 496 |
| `tic-tac-toe.lm`, 153 lines | 103 / 96 | 76 / 70 | 106 / 84 | 301 / 260 |
| `unions.lm`, 62 lines | 41 / 20 | 18 / 12 | 70 / 42 | 138 / 76 |

With the item cache warm and the source unchanged, `flow.lm` falls to 58 ms in total. That work
paid off. What remains is mostly whole-program work that runs even on a cache hit.

One check, counted by instrumenting the functions:

| One-comment edit, warm cache | `flow.lm` | tea-ui `form` |
| --- | ---: | ---: |
| `parseSource` calls / distinct texts | 17 / 8 | 28 / 19 |
| Time parsing | 53–57 ms | 84 ms |
| `builtinTypes` rebuilds | 10 | 20 |
| Time in `verifyTypedProgram` | 16–20 ms | 165–180 ms |
| Whole check, instrumented | 115–126 ms | 392–404 ms |

### 1. Optimizer facts nobody reads (simple)

`optimizeTypedProgram` always calls `indexProgram` (`src/optimized-ir/walk.ts`). It computes uses,
views, completions, storage, checked errors and a sorted list of every node in the program.

- The TS backend reads only `instructions`, `checked` and `storage`.
- The path to C, Go and Wasm reads none of it. `specializeOptimizedProgram` uses only `body`.
- `nodes`, `uses`, `completions` and `blocks` are read only by the printer and the verifier.

It is also whole-program work, so the per-unit optimization cache cannot save it. Compute each fact
on first use. In the prototype this took the tea-ui optimize stage from 388–418 to 184–219 ms. The
whole cost moves to TS emission, so splitting the facts matters there: TS should not pay for `nodes`.

**Risk:** tests under `test/optimized-ir/` clone and forge `facts`, and the prototype's
non-enumerable getter breaks them. The real change needs an explicit API, such as `factsOf(program)`
backed by a `WeakMap`, and those tests updated.

### 2. Three walks to copy one unit (simple)

`optimizeUnit` walks the unit to validate it, runs `structuredClone`, then walks and sorts every
object's keys again to freeze it. One recursive copy that rejects non-plain objects does the same job
and keeps shared identities. With item 1, tea-ui optimize drops to 72 ms. The TS and Wasm outputs
compared were byte-identical.

`structuredClone` is also 12% of a tea-ui check, and `specializeOptimizedProgram` clones the whole
program twice before cloning each instance.

### 3. Repeated parsing (simple)

Header detection, platform linking, dependency ordering and the module graph each call `parseSource`
on the same text. Keep a parse memo in `CompileSession`, keyed by text and options and bounded by
size. Unchanged modules then never parse again. This alone took a warm `flow.lm` edit from 73–103 to
51–52 ms. It assumes parsed items are never mutated. The checks and tests below passed with sharing,
but freeze the items in tests to enforce it.

### 4. An unconditional full verify (simple)

`preparePlatformProject` calls `verifyTypedProgram` on every check (`src/platform/prepare.ts:115`).
Every other call used only as an assertion is behind `LAMINAR_VERIFY_IR`. On tea-ui it is over 40% of a warm
check. Skipping it took a warm edit from 254 to 140–168 ms.

The earlier playground plan kept it on purpose, because platform assembly depends on a valid program.
Two options keep that guarantee: verify only at `emit`/`build`, or remember verified units (they are
frozen) and check just new ones plus cross-unit references. I recommend the second.

`eraseRecordForms` also calls the verifier, but uses it to compute field positions. Keep that call.

### 5. CLI startup work (simple)

`cli/laminar.ts:509` builds `defaultPlatformSelection` for every command. That checks an empty program
against the whole default platform, without the item cache. Application commands never use the result.
Making it lazy saved 40–50 ms per command (220 → 171 ms on `1-plain-fns.lm`).

`builtinTypes` is a pure function of one boolean, but is rebuilt 10–20 times per check, about 6–13 ms.
Memoize it and return a fresh `Map` over shared, frozen schemes.

Bundling the CLI saved only 14 ms (86 → 72 ms for `--help`), so it is not worth prioritizing.
Bytecode was not measured.

### 10. Every definition group re-imports the environment (complex)

`Inferencer`'s constructor (`src/frontend/infer.ts:330`) copies every visible scheme into a new
solver, and one is built per definition group. Cost grows with groups × visible names. A cold tea-ui
check builds 234 and re-homes 28,933 schemes; `flow.lm` builds 102 and re-homes 6,699. The profile
puts this at roughly 5–6% of checking, so it is a scaling risk more than today's bottleneck. Import a
scheme when a name is first looked up. Variable numbering changes, so check cache keys and
diagnostics carefully.

### 11. Types are trees, not shared values (complex) — done for the checker, typed IR and item codec

Semantic types are plain nested objects. They are copied by `structuredClone`, compared by building
JSON strings, and hashed by serializing them again.

| Lowered program | Units | Type nodes | Distinct types | JSON size |
| --- | ---: | ---: | ---: | ---: |
| `flow.lm` | 41 | 6,340 | 716 (9× repeated) | 1.0 MB |
| tea-ui `form` | 188 | 94,598 | 7,999 (12× repeated) | 16.6 MB |

Intern types so equal types are the same frozen object, with a small id. Then equality is `===`,
`typeKey` is a field read, clones stop at types, and cached items can store a type table plus ids.
This would shrink the cost behind items 1, 2, 4 and 8 and the 16.6 MB program. No prototype exists,
so I have not estimated the gain. Do it one phase at a time: typed IR first, then the item codec, then
specialization and concrete layouts. Unsolved inference variables must stay out of the table.

**What was done** ([plan](../done/shared-checked-types-plan.md)): the checker gives each solved type of a definition
one object, lowering keeps it, and the item codec writes an object once and restores it as one. This differs
from the proposal above: the table lives for one definition, so `===` proves that two types are equal but not that
they differ, `typeKey` is still computed, and types are frozen only under `LAMINAR_VERIFY_IR`.

| | asteroids before | after | tea-ui `form` before | after |
| --- | ---: | ---: | ---: | ---: |
| Type objects in the lowered units | 51,430 | 7,214 | 124,647 | 14,216 |
| Distinct types, counted per unit | 5,917 | 5,917 | 11,108 | 11,108 |
| One uncached check, in process | 707 ms | 615 ms | 1,345 ms | 1,169 ms |
| `laminar check`, empty cache | 1.86 s | 1.57 s | 2.85 s | 2.43 s |
| `laminar check`, warm cache | 0.95 s | 0.83 s | 1.27 s | 1.07 s |

Most of the uncached gain is from no longer freezing in a normal run. Still open: one table for the whole program,
with `typeKey` as a field read, for specialization and concrete layouts. `check` does not justify it, so start
from a profile of `build`.

## Generated code

Median process time against the handwritten version for the same target, size 256, three samples on
an uncontrolled machine. Startup is included, so short runs understate the gap. C and Go ran 200
batches; TS and Wasm ran 4.

| Workload | C | Go | TS | Wasm |
| --- | ---: | ---: | ---: | ---: |
| AVL tree | 1.6–1.7× | 2.1–2.9× | 9–26× | 4.5–12× |
| Merge sort | 1.1–1.4× | 1.1–1.8× | 4.0–5.5× | 1.7–2.5× |
| Hash map | 1.0–1.2× | 1.0–1.6× | 2.2–3.3× | 1.9–2.3× |
| Heap | 0.7–2.4× | 0.9–1.8× | 1.6–4.3× | 1.5–2.1× |
| Ring queue | 0.4–1.2× | 1.0–1.5× | 2.1–2.6× | 1.8–2.6× |
| CRC-32 | 1.0–1.5× | 0.8–1.1× | 1.5–2.4× | 1.1–1.8× |

C is close to handwritten on these array-heavy kernels. They contain almost no lists or strings,
which is why they miss the next problem.

### 7. Move at last use (complex, highest value) — done

This program builds a list with an accumulator:

```text
fn build(n, acc) { if n == 0 { acc } else { build(n - 1, [n, ...acc]) } }
```

The generated C for the recursive branch is, in outline:

```c
List_Int acc_3 = share_List_Int(acc);   // retain, though acc is never used again
... v2 = build(NULL, int_sub(n, 1), v6);
drop_List_Int(acc);                      // after the call, so it is not a tail call
```

Consequences:

The figures in this item are from before the change, at `d051d0b1`.

- **C:** the call stays recursive. A 200,000-element list overflows the stack and crashes with
  SIGSEGV. Moving `acc` instead runs in constant stack and is 1.9× faster.
- **C:** the extra reference keeps the count above one, so `unique_context` fails and in-place reuse
  is lost.
- **Wasm:** `copy-read` calls a deep `clone`, so each step copies the whole list and the arena never
  frees it:

  | List length | 250 | 500 | 1,000 | 2,000 |
  | --- | ---: | ---: | ---: | ---: |
  | Wasm memory, MiB | 3.0 | 11.8 | 46.3 | 184.2 |

  At the default memory limit, a **1,000-element list traps**. At 4,000, with the limit raised, it
  overflows the call stack.

Done, in the [borrowed shared parameters plan](../done/borrowed-shared-parameters-plan.md). Values are moved at
their last use, shared parameters are borrowed instead of counted at each call, and a parameter that a function keeps is
handed over, so `build` is a loop in C. With `--optimize`, the list program now sums 200,000 elements in an 8 MB stack
(5.4 ms of CPU and 10.5 MB at peak), and direct Wasm memory grows with the length. The plan's phase 4 table has the
Wasm sizes: 0.37 MiB at 2,000 elements, against 61.6 MiB in the phase 3 tree.

The acceptance criteria were the list program at 200,000 elements in C, linear Wasm memory and disposal counts that
match the reference. The [resource regression plan](../done/optimization-resource-regressions-plan.md) describes
suitable checks.

This also applies to [owned box reuse](../plans/owned-box-reuse.md), which depends on seeing unique
values.

### 9. Wasm and TS representation (complex)

The [Wasm boxing plan](../done/wasm-boxing-and-allocation-plan.md) is still the right next step for
AVL-like code: every scalar place is an allocation and every field access goes through a lens
descriptor. Do item 7 first, because it changes which values escape.

For TS, AVL remains 9–26× slower. Two costs remain beyond the current plan's phases:

- `Vector.put` runs `full(value)`, which walks the whole stored value, even in release builds.
  Writing a list or nested record into a vector therefore costs its size. Only values that can hold
  a hole need the walk, and lowering knows which those are.
- `setPath` rebuilds each container along the path on every field write.

### 12. Strings (complex)

Appending in a loop is quadratic on C and Go. Growing from 16,000 to 64,000 appends took C from 78 to
884 ms and Go from 100 to 584 ms. TS stayed flat to 8,000 appends. In C, a uniquely owned string can
grow in place with spare capacity. That needs item 7, or the string is never unique. Go strings are
immutable, so Go needs a builder for accumulator loops or a documented limit.

## 6. Reference evaluator (simple)

The evaluator was quadratic on a tail-recursive loop over a vector: 1.0 s at 1,000 elements, 4.6 s at
2,000 and over 12 s at 4,000. Each pass wraps the borrowed vector in another forwarding lens, so a
read walks a chain as long as the loop has run. This is the bug already fixed in Wasm by
[reborrow flattening](../done/wasm-reborrow-flattening-plan.md).

In `reference` (`src/eval-typed.ts:591`), point a new forwarding lens at the original target. The
prototype ran 4,000 elements in 0.9 s including startup. The evaluator also runs the reference corpus
and playground programs, so both should benefit; I did not measure that.

Two linear costs remain per operation: `owned` checks the whole value for holes on many reads, and
`setPath` copies whole tuples and records.

## 8. Test cost (simple)

Tests set `LAMINAR_VERIFY_IR=1`. For one small Wasm compile that doubles the time:

| `unions.lm` to Wasm, warm | Time | `verifyTypedProgram` calls |
| --- | ---: | ---: |
| Verification off | 94 ms | 2 |
| Verification on | 180–191 ms | 15 |

Verifiers call each other: concrete verification re-verifies representations, which re-verifies typed
IR. Of the 15 calls, 7 receive a program object that was already verified, and 90 of 150 units had
been seen before. Remember verified programs in a `WeakSet`, only when they are deeply frozen, and
verify each phase's output once. Tests that forge IR pass new objects, so they still verify fully.

I did not run the full suite, so I have no suite-wide estimate.

One latent hazard: `canonical` in `src/representations/verify-representations.ts:45` calls
`JSON.stringify` on already-stringified children, so escaping grows about 4× per nesting level. A
179-byte type nested 8 deep becomes 874 KB. Fixing it did not change small programs, but deep types
could make verification hang. Order the keys first, then stringify once.

## Other bugs found

- **Go build failure:** a program that fills a vector and prints `"${sum}"` fails with
  `undefined: printString` in the generated Go. The equivalent list program builds.
- **Constants test timeout:** `test/computed-consts.test.ts`, "stops at a value nested too deeply to
  keep", exceeds its 5 s limit on unmodified `main` on this machine.
- **Optimized-IR tests:** seven tests fail on unmodified `main` on this machine: four in
  `inspection.test.ts`, two in `aggregate-integration.test.ts` and one in `boundary.test.ts`. Their expected
  output has old module names (`module/source` instead of `module/%2Fplayground%2Fmain%2Elm`).
- **Benchmark label:** `bench:playground` reports 0 elaborations for `draw.lm` because its default
  session caches. Its median also includes JIT warm-up (367, 359, 283, 195, 186 ms).

## Keep these measured

The existing benchmarks report time only, and miss lists, strings and scaling. Add:

- **Counters in tests:** parses per distinct text, verifier calls per compile, and schemes re-homed.
  Counts are stable where timings are not.
- **Scaling tests:** run lists, strings and vectors at n and 2n on each target, and fail if the
  operation count or memory grows about 4×.
- **List and string kernels** in `bench/algorithms/`.

## What was not covered

Browser timings, web bundle size, platform boundary marshalling, C and Go compiler time, concurrency,
and the full test suite. Memory use of a long-lived compiler process was not measured either.

## Method

- Each prototype was behind an environment flag and removed afterwards. For the check changes, I
  compared a hash of the lowered program and diagnostics. For the optimizer changes, I compared
  emitted TS and Wasm bytes. All matched.
- Timings are medians in one process, or alternating fresh processes for CLI rows. Ranges show
  separate runs. Scaling runs shared the machine with other work, so read them as growth rates.
- `1-plain-fns.lm` CLI numbers vary by session (220 and 263 ms), so compare only within a row.
- The C last-use figure comes from a standalone copy of the generated functions compiled with
  `clang -O2`, building and summing 20,000 elements 2,000 times.
- The CLI rows use all prototypes that apply, including memoized native hashing, which had
  little effect alone.
- I ran targeted tests with the prototypes on: item cache, modules, evaluator, hot session, examples
  and optimized IR. Apart from the `facts` tests described in item 1, every failure also occurs on
  unmodified source.
