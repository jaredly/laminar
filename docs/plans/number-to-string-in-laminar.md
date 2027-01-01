# Plan: `Number::toString` in Laminar

Status: proposed, 2026-12-31. Task: [Define `Number::toString` in
Laminar](../tasks/number-to-string-in-laminar.md).

## Goal

C, Go and direct Wasm compile one Laminar definition of Float display. The copies in
`backends/c/strings.ts` (`builder_number`), `backends/go/strings.ts` (`formatNumber`), the Wasm
host import `format_number`, and `src/backend/number-format.ts` are deleted.

## Where things stand

- **C** finds the shortest digits by calling `snprintf` and `strtod` at rising precision, up to 17
  times each. **Go** calls `strconv.FormatFloat` and builds the layout with string concatenation.
- **Direct Wasm has no routine of its own.** `format_number` is a host import, answered with JS
  `String(n)` in `wasm/run.ts`. The task describes it as a separate implementation.
- The generated platform loader (`wasm/loader.ts`) answers `format_number` with
  `JSON.stringify(encodeNumber(n))`, so interpolating NaN, an infinity or `-0` there would give an
  object such as `{"number":"NaN"}`. This is from reading the code and has not been run. Phase 7
  removes the import; add a platform test that covers these values.
- Bundled Laminar already exists (`laminar:number` and others, `src/bundled-members.ts`), but it is
  linked only when checked source names a member. A Float can reach display through a generic
  function, which is known only after specialization.
- There is no way to read a `Float`'s bits, and no 64 by 64 bit multiply with a 128-bit result.
- `bitShiftLeft` and `bitShiftRight` are typed as able to throw `NegativeShift`, even with a literal
  count. An element cannot be read straight from a constant vector (`index-value`).

## Design decisions

1. **Ryu with small tables.** Full tables are about 10 KB of `U64` pairs. The small-table variant
   computes each entry from about 60 stored words for one or two extra multiplications. Grisu needs
   a fallback for the inputs it cannot decide, and Dragonbox is harder to port and check.
2. **Integer fast path.** An integral value below `2^53` takes its digits from the bits with one
   shift and no table.
3. **A new bundled module, `laminar:float-display`, with no public spelling.** It has two functions:
   `display` (`Number::toString`) and `literal` (source form: `.0` on an integral value, and
   `-0.0`). `Float.toString` from the [number parsing plan](number-parse-and-format.md) is
   interpolation, so it follows without change.
4. **The specializer demands it.** When a reached instance displays a layout containing a Float
   (interpolation, or the assertion renderers), `display` or `literal` becomes a specialization
   root, and the concrete program records its function ID. A program with no Float display lowers
   none of it. Backends call the recorded ID instead of naming a runtime helper.
5. **Digits are built with integer arithmetic and interpolation.** The mantissa is a `U64`. The
   point is placed with `/` and `%` by a power of ten, and zeros come from literal strings. This
   needs neither string slicing nor [string builders](string-builder-and-bytes.md). The formatter
   must never interpolate a Float.
6. **Tables are `match` functions on an `Int`,** not constant vectors, so reading an entry neither
   copies nor allocates.
7. **Generic TS and the reference keep `String(x)`** and are checked against the same vectors. It is
   the standard itself, and compiled Laminar with `BigInt` words would be much slower. `linear`/`js`
   and Lean are unchanged.
8. **Two general primitives.** `Float.toBits` comes from phase 1 of the number parsing plan.
   `U64.mulHigh(a, b)` is new: the top 64 bits of the 128-bit product.
9. **Test protocol.** C and Go print finite Floats through `display` in place of `%.17g` and
   `FormatFloat(x, 'g', …)`. The object spellings of NaN, infinities and `-0` stay. Wasm reports
   protocol numbers from the host, which is not a compiled copy, and is left as it is.

## Performance gate

Each of phases 5 to 7 switches one target, and runs the phase 1 benchmark before and after.

| Set | Slowest allowed, against that target's baseline |
| --- | --- |
| small integers, typical decimals | 1.25× |
| extreme magnitudes, random bit patterns | 2× |

Confirm these once the baselines exist. A target that misses them does not switch until phase 8
closes the gap. No native routine is kept as a fallback in the finished work.

Code size is recorded, with no fixed limit proposed. Wasm will grow, since its baseline is a host
import with almost no code in the module. The C baseline is likely to be easy to beat; Go and Wasm
(`strconv` and V8) are likely to be harder. None of this has been measured.

## Phases

Each phase ends with `bun run typecheck`, `bun run format:check` and the named tests.

### 1. Benchmark and baseline (simple) — done

- `bench/number-display/`: one Laminar program per input set (small integers, typical decimals,
  extreme magnitudes, fixed-seed random bit patterns) that formats each value many times and uses
  the result, so the work cannot be removed. Build the values without `Float.fromBits` if it does
  not exist yet.
- A script that runs them on C, Go and Wasm and records time, allocation counters and the size of
  the formatting code. Commit the baseline results.

### 2. Primitives (simple) — done

The `Float.toBits` and `Float.fromBits` natives were cherry-picked from the number-parse-and-format branch (commit 03644e83), not redone here.

- If number parsing phase 1 (`Float.toBits`, `Float.fromBits`) has not landed, do it first, exactly
  as written there.
- Add `U64.mulHigh`, following the same tables. C: `unsigned __int128`. Go: `math/bits.Mul64`.
  Wasm: four 32 by 32 bit multiplications. Reference and TS: `BigInt`.
- Vectors in `src/backend/runtime-spec.ts`. Run `bun test ./test/backend-runtime-spec.test.ts`.

### 3. The formatter (complex)

- Write `src/frontend/float-display-library.ts`: classification from the bits, the integer fast
  path, Ryu digit generation, and layout.
- Neither function may have an error, effect or dependency row, or interpolation of a Float would
  gain one. Catch the `NegativeShift` and `DivisionByZero` of non-literal counts and divisors in
  the source. Check what that costs in the C and Go output. If it shows, have the checker drop the
  error for a count or divisor it can prove safe, as it does for a literal divisor.
- `test/float-display.test.ts` compiles the library source as an ordinary program, with no compiler
  linking, on reference, TS, C, Go and Wasm. Expected text comes from `String(x)`: the vectors now
  in `test/backend-text.test.ts`, every power of two and of ten with its neighbours, subnormals,
  values needing 17 digits, halfway cases, and a few thousand fixed-seed random bit patterns. Split
  them into chunks so that no one program gets slow to compile.
- The Go build currently fails on a program that interpolates `-0.0` (`"math" imported and not
  used`). Fix that first if it is still there.

### 4. Demand linking (complex)

- Make the bundled library available to every concrete compile without adding it to programs for
  other targets.
- In `src/specialize/specialize.ts`, add the root of decision 4, and carry its ID through
  `concrete-ir` and the verifier.
- No backend calls it yet, so the ID must stay alive through pruning.
- Tests: a program that shows a Float only through a generic function has the ID; programs that
  show only Ints, Bools and Strings, or only compute with Floats, contain none of the library.
  Check cached and uncached builds agree, and update the IR snapshots that change.

### 5. Switch C (simple)

- The `f64` cases of interpolation, assertion display and `print_number` call the recorded function.
- Delete `builder_number`. `builder_float_literal` goes too, replaced by `literal`.
- Update `test/c/functions.test.ts`, which names the helpers. Run the C runtime-spec tests, the
  phase 3 test and the leak counters, then the benchmark.

### 6. Switch Go (simple)

- The same for `formatNumber` and `displayFloat` in `backends/go`, including the reserved names in
  `names.ts` and the protocol printer.
- Update `test/go/types.test.ts`, `test/go/locals.test.ts`, `test/boundary/emit.test.ts`,
  `test/platforms/go-float-interpolation.test.ts` and `test/strings.test.ts`, which match the old
  name. Run them, the Go runtime-spec tests and the benchmark.

### 7. Switch direct Wasm (complex)

- Interpolation and assertion display call the compiled function.
- Remove the `format_number` and `display_float` imports from `lower/module.ts`, `run.ts`,
  `loader.ts` and the fake hosts under `test/wasm/`.
- Interpolation can now allocate many intermediate strings inside the module. Check that the arena
  reclaims them in a long output loop.
- Add the platform loader test for NaN, infinities and `-0`. Run the benchmark.

### 8. Close performance gaps (complex)

Only for sets that miss the gate. Profile and read the generated code, then fix the compiler. Likely
places, none yet confirmed:

- `match` on an `Int` lowering to a chain of comparisons where a switch or `br_table` would do;
- the temporary string built by `display` and then copied into the outer interpolation, which
  appending into the caller's builder would avoid;
- intermediate strings within the layout step;
- `try` around shifts and divisions.

Each fix gets its own test and should help other code too. Record each in the task's outcome.

### 9. Remove the TS reference and document (simple)

- Delete `src/backend/number-format.ts` and its tests in `test/backend-text.test.ts`, whose vectors
  moved in phase 3.
- Document `U64.mulHigh` in `docs/builtin-modules.md`, and update `docs/backend-feature-matrix.md`.
- Record the measured results in the task, and move this plan to `docs/done/`.

## Order

Phases 1 and 2 are independent. Phase 3 needs 2, and 4 needs 3. Phases 5 to 7 need 1 and 4, and are
independent of one another, though they touch some shared tests. Phase 9 needs all three targets
switched.
