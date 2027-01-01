# Numbers and other basics in the Lean target

Status: open, 2026-12-29. Follows the [Lean backend plan](../done/lean-linear-backend-plan.md),
which kept its first subset small on purpose. The [research spike](../spikes/lean-verification.md#scope-and-extension-points)
left integers for later.

## Problem

`laminar emit --target lean` handles `Bool`, `String`, `Option`, `List`, tuples, records and sum
types. A function that mentions a number cannot be extracted at all:

```laminar
fn add(a: Int, b: Int): Int { a + b }
```

```
backend error [unsupported-lean]: Lean extraction does not support the value type `Int`
```

So no program that counts, indexes or measures can be proved. Separately, the proof workflow that
guards the target is failing.

## Current gaps

Probed with small programs on 2026-12-29 (at `6d4df626`), with Lean 4.19.0.

| Source                                                                                           | Result                                                                           |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `Int`, `Float`, `U8`, `U32`, `U64`, `Char`, and their literals and operators                     | rejected                                                                         |
| `==` on a sum type such as `type T = [A, B]`                                                     | rejected: native `==`                                                            |
| `"v: ${a}"`                                                                                      | rejected: operation `string`                                                     |
| `match a { "x" -> … }`                                                                           | rejected: string literal patterns                                                |
| `Vector(t)`                                                                                      | rejected                                                                         |
| mutually recursive functions or types                                                            | rejected                                                                         |
| recursion that is not structural, e.g. `fn f(a: Bool): Bool { if a { f(false) } else { true } }` | emits, then Lean fails with `fail to show termination`, with no Laminar location |

The last row and mutual recursion matter less than numbers, but numbers make them matter more:
counting down with `f(n - 1)` is not structural on a machine integer.

## Goal

Ordinary first-order programs over numbers, text and data can be extracted and proved. In order of
priority:

### 0. Repair `check.sh` and keep it working

`bash examples/lean-checker/check.sh` exits 1 at `SeqLaws.lean`, and `#print axioms` reports
`sorryAx` for two theorems. The only cause is that [`SeqLaws.lean`](../../examples/state/SeqLaws.lean)
names two generic instances by their hashes, `Seq.apply.«$eac6…»` and `Seq.at.«$4887…»`, and they
are now `«$71bb…»` and `«$2f17…»`. With the two names replaced, the proofs pass.

- Give generic instances names that survive unrelated compiler and source changes, for example
  names built from the type arguments. A hand-written proof has to refer to them, so this is part of
  the target's interface. See the `Extraction` constructor in
  [`emit.ts`](../../src/backends/lean/emit.ts).
- Run `check.sh` in CI when the Lean backend, Linear IR or the proof examples change. No workflow
  runs it today, so this went unnoticed.

### 1. Integers

- `Int` as a 64-bit wrapping integer, and `U8`, `U32`, `U64` as the unsigned types.
- Literals, literal patterns, arithmetic, comparisons, equality, bit operations and conversions
  between these types.
- `/` and `%` raise `DivisionByZero`, unless the call's arguments rule it out (`ruledOutError`).
  Emit that through the existing `«$Outcome»` route so that `try`/`catch` works and the Lean definition never relies on Lean's `x / 0 = 0`. Shifts with a
  negative count raise `NegativeShift` in the same way.

### 2. Equality and text

- `==` on every type the guide calls comparable, including user sum types and records (derive `BEq`
  and, if proofs need it, `DecidableEq` on emitted types).
- `Char`, string concatenation, interpolation, string literal patterns, and number-to-string.
  [Number-to-string in Laminar](../done/tasks/number-to-string-in-laminar.md) may change how the last one lowers.

### 3. Recursion and containers

- Recursion Lean cannot prove terminating: accept it with `partial_fixpoint` or a
  `termination_by` story, or reject it with a Laminar location. Do this together with Phase 13 of
  the [for-loops plan](../done/for-loops-plan.md), which needs the same answer for loops.
- Mutually recursive types and functions.
- `Vector` as Lean `Array`, with its read and update operations and their `OutOfBounds` errors.

### 4. Float

Map to Lean `Float` so programs that carry floats still extract and run. Lean's `Float` is opaque to
proofs, so say in the docs that nothing can be proved about float results.

## Things to decide

1. **Which Lean type for `Int`?** `Int64` matches the reference target and `--ints exact`. `BitVec 64`
   has more proof automation. Lean's unbounded `Int` is easiest to prove with but is wrong on
   overflow. Recommend `Int64`. The default `ts` target traps outside ±(2^53 − 1), so a proof does
   not cover that target's behavior there ([related task](ts-int-range-trap.md)). Document that.
2. **Upgrade the toolchain first?** Recommend yes. In 4.19.0:

   - `#eval (-9223372036854775808 : Int64) / (-1)` kills `lean` with `SIGFPE`. A theorem about it
     still checks with `decide`, so the fault is in evaluation, but it blocks differential tests at
     that edge.
   - `omega` could not prove `a < b → a ≤ b` for `Int64`.

   Check both on a current release before choosing it.

## Testing

`lean-backend.test.ts` only matches strings in the output, so it cannot tell whether Lean accepts
it. For each new type and operator, evaluate the emitted definition in Lean and compare it with the
reference evaluator. Include overflow, signed division and remainder by negative numbers
(`-7 / 2` is `-3` and `-7 % 2` is `-1` in both today), the minimum `Int` divided by `-1`, shift
counts of 64 and more, and division by zero.

## Done when

- `check.sh` passes and runs in CI.
- The integer operators extract, agree with the reference evaluator on the edge cases above, and at
  least one example under `examples/lean-checker/` proves a property about arithmetic.
- Every rejection that remains is listed in [the Linear IR docs](../linear-ir.md#lean) and reported
  at a Laminar location, not by Lean.
