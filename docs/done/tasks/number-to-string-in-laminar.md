# Define `Number::toString` in Laminar

Status: done (2027-01-01). Found while doing phase 1 of
[shared-backend-core](../shared-backend-core.md).

## Goal

Write Number display (the ECMAScript `Number::toString` algorithm that string interpolation and `print` use)
once, in Laminar, so every compiled target gets the same definition from one place and no target keeps its own
hand-written copy.

## Why

The algorithm is implemented separately in at least four places:

- the reference evaluator and the generic TS target use JS `String(x)`;
- native C emits `builder_number` as C text (`src/backends/c/strings.ts`), including its own
  shortest-round-trip digit search;
- Go emits `formatNumber` as Go text (`src/backends/go/strings.ts`);
- direct Wasm has a separate implementation.

It runs inside the compiled program, so the compiler cannot call a TS function to share it. Phase 1 of the
shared-backend-core plan therefore added only `src/backend/number-format.ts`, a TS reference that tests compare
against `String(x)`. That documents the layout but enforces nothing: the C, Go and Wasm copies can still drift,
and only the few number vectors in `src/backend/runtime-spec.ts` would notice. Edge cases are where drift
hides: subnormals, `5e-324`, `1e21`, values that need 17 digits, `-0`, `NaN` and `Infinity`.

If the algorithm is a Laminar function, each backend compiles it like any other code, and the per-target
runtime text for Number display goes away. The same applies to any later runtime helper that can be written in
the language.

## Scope

- Write the digit generation (shortest round-trip digits and decimal exponent) and the layout step (positional
  versus exponent form, sign, special values) as Laminar source.
- Decide where it lives and how it is compiled: a prelude or builtin module available without an import (see
  [builtin type modules](../../builtin-modules.md)), and how a target links it only when a program interpolates or
  prints a Number, as the C string runtime already does for its other helpers.
- Decide how it reaches the primitives it needs, such as bit access to a `Float`, 64-bit unsigned integer
  arithmetic and multiplication wider than 64 bits. If the language lacks one, add it as a general primitive
  rather than a Number-display special case.
- Route string interpolation, `print`, `assertEqual` messages and any test-protocol output through it on C, Go,
  direct Wasm and generic TS. The reference evaluator may keep `String(x)` if it is checked against the Laminar
  version over the same vectors.
- Delete the per-target implementations (`builder_number` in C, `formatNumber` in Go, the Wasm routine) and
  `src/backend/number-format.ts`, or keep the latter only as the test oracle.

## Performance requirement

Number display must not become noticeably slower or larger. The current C and Go routines are hand-tuned for
speed and size, and number-heavy output loops are common in examples and benchmarks.

- Measure before changing anything: time formatting a fixed set of numbers (small integers, typical decimals,
  extreme magnitudes, random 64-bit patterns) on native C, Go and Wasm, and record the code size of the
  runtime piece. Put the benchmark in `bench/`.
- The Laminar version must stay within a small, stated factor of the baseline on each target. Propose the
  factor with the measurements, for example no more than 1.25 times slower on the typical-decimal and integer
  sets, and no more than 2 times on random 64-bit patterns.
- Prefer an algorithm that is fast in a language without arbitrary-precision numbers (Ryu or Grisu-style with
  fixed-width tables) over a bignum approach. Fast paths for integers that are exactly representable, which are
  the most common case, are expected.
- Programs that never format a Number must emit none of it (the existing reachability pruning already covers
  this) and must not pay for it.
- If a target misses the factor, do not keep a native routine for it. Find out why the compiled output is
  slower than the hand-written version (profile it and read the generated code) and improve the compiler so
  the output is faster: better lowering, simplification or specialization, a missing primitive, or a
  representation change. Those improvements should help other Laminar code too, not just Number display.
  Record what was found and changed in this task's outcome.

## Done when

- One Laminar definition of Number display is the only implementation compiled by C, Go and direct Wasm, and
  the generic TS target either uses it or is verified against it.
- A conformance test runs a large vector set, including the edge cases above and random bit patterns checked
  against JS `String(x)`, through every target.
- The benchmark meets the stated factor on every target, with the compiler optimizations that got it there
  recorded here.

## Related work

- [Number parsing, formatting, and float bit access](../number-parse-and-format.md): `Float.toString`
  routes through interpolation, so it uses this formatter, which reads a Float through `Float.toBits`.

## Depends on

- [Runtime-spec conformance tables](../shared-backend-core.md) (phase 2 of shared-backend-core), which
  provide the vector harness for every target.
- Whatever primitives the algorithm turns out to need (see Scope).

## Outcome

Done 2027-01-01. Each target was switched in phases 5 to 7 of the [plan](../number-to-string-in-laminar.md),
and its benchmark was run before and after. Phase 8 (compiler fixes for gaps) was not needed: every set met
its gate.

Official results, net ns per formatted value, before -> after (ratio). Measured on one Windows machine, 5
samples each. Several "after" samples were 30 to 90 ms, so small ratios are approximate.

| Target | Small integers | Typical decimals | Extreme magnitudes | Random bits |
| --- | --- | --- | --- | --- |
| C | 3106 -> 363 (0.12) | 5247 -> 523 (0.10) | 40053 -> 760 (0.02) | 32973 -> 824 (0.03) |
| Go | 365 -> 40 (0.11) | 421 -> 190 (0.45) | 1047 -> 308 (0.29) | 1228 -> 332 (0.27) |
| Wasm | 724 -> 166 (0.23) | 847 -> 579 (0.68) | 779 -> 632 (0.81) | 912 -> 708 (0.78) |

Every ratio is below 1, so every set passes its gate (1.25 for small integers and typical decimals, 2 for
extreme magnitudes and random bits).

Code size of the formatting part: C about 26 KB -> 18.5 KB; Go about 12 KB -> 27 KB; Wasm 1.5 KB -> 20 KB.
The Wasm baseline was a host import, so almost no code was in the module.

Fixed along the way:

- C gave one digit too many for some values. `builder_number` printed `5.9604644775390625e-8` for `2^-24`,
  because `snprintf` rounds the exact half to even, and that 16-digit text does not read back. The shortest
  text is `5.960464477539063e-8`, which the Laminar digits give.
- Go failed to build (`"math" imported and not used`) for a program that discards a pure value whose code
  names a package, such as `let _ = "${-0.0}"`. Imports are now kept only if the finished text names them.

Compiler work: no general optimisation was needed for the gate. Wasm needed two changes in phase 7: an
interpolation allocates its text once, and `Int` and `U64` digits are formatted inside the module.

Known costs:

- A program that shows a Float compiles more slowly. For a one-line program to Go, the first compile in a
  process went from about 1.0 s to 2.4 s, and later compiles from about 30 ms to 200 to 280 ms. The first is
  the library being checked and prepared; the later cost is inferring, lowering and emitting its functions,
  which happens for every program. Keeping the prepared library on disk would avoid most of the first cost.
- Sanitized (ASan) C has not been run, because this machine has no ASan runtime. The `in C under sanitizers`
  lane of `test/float-display.test.ts` is unverified here.

## Plan

[`Number::toString` in Laminar](../number-to-string-in-laminar.md).
