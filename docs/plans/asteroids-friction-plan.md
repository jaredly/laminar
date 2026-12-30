# Fixing the friction found writing asteroids

Fix what still gets in the way of a game like
[`asteroids.lm`](../../examples/platforms/game-2d/apps/asteroids.lm): recursions that crash instead
of looping, programs that die without a message, errors that cannot happen, `v[i].x`, and missing
library functions.

Status: all six phases are done. Written 2026-12-29 against `c758677`.

## Already done

The first draft of this plan had eight phases. These parts have landed since:

- **Numbers copy without `dup`** ([plan](../done/scalar-copy-plan.md)). Reading a scalar by name or
  field copies it.
- **Assigning in an `if` without `else`.** `if c { x = 1 }` checks, because
  [`=` drops the old value](../language-guide.md#assignment-and-lenses).
- **Looping over a vector** ([`for` loops](../done/for-loops-plan.md)).
- **A lens on a nominal record's field** no longer keeps a recursion from looping on C.
- **A message for stack exhaustion** in standalone C executables. `run` and `build` still say
  nothing (phase 2).

## Design decisions

- **Recursions are fixed in the C lowering,** not by adding a way to require that a call loops. See
  what still fails after phase 1.
- **A one-armed `if` does not discard other values.** The first draft proposed it; `=` covers the
  assignments that made it matter.
- **`laminar run` and the default platform's executables report a crash.** A host that has its own
  `main` still gets no signal handler.
- **`sin` and `cos` are added** even though the last digits can differ between backends, and the
  docs say so.
- **`Vector` does not become growable here.** That changes layouts, ownership and the host ABI, so
  it needs its own plan.

## Phase 1: recursions that crash (complex)

**Done.** The table and the causes below describe the state before it. All three shapes loop on C,
with and without `--optimize`. Two more causes came up:

- **A write in one branch and the call in another.** After the `if`, C kept the value in a local and
  wrote it back, so a recursion whose base case wrote its lens crashed too. The branches that wrote
  now store it themselves.
- **A result that is copied into a new local.** A statement before the last `if` was enough for
  that, and the loop pass did not see through it.

One shape still uses the stack: without `--optimize`, passing down a shared record that holds a
box, string or vector. It is dropped after the call.

Each shape is a function that calls itself last, 1,000,000 times, on the C backend:

| Shape of the recursion | Unoptimized | `--optimize` |
| --- | --- | --- |
| Writes a `mut ~Int` parameter, then passes it on | crashes | crashes |
| Holds `let p = dup(~v[i])`, a record of one `Int`, across the call | crashes | crashes |
| Passes a record parameter down | crashes | works |
| Lens on a vector, on a nominal record's field, or on an alias record's field | works | works |

The three that crash:

```laminar
fn walk(mut ~v: mut ~Vector(Int), mut ~total: mut ~Int, i: Int) {
    if i < Vector.size(~v) {
        total = total + dup(~v[i])
        walk(~v, ~total, i + 1)
    } else { () }
}
```

```laminar
type P = {x: Int}
fn walk(mut ~v: mut ~Vector(P), i: Int, total: Int): Int {
    if i < Vector.size(~v) {
        let p = dup(~v[i])
        walk(~v, i + 1, total + p.x)
    } else { total }
}
```

```laminar
type P = {x: Int}
fn walk(p: P, i: Int, total: Int): Int {
    if i < 1000000 { walk(p, i + 1, total + p.x) } else { total }
}
```

The emitted C shows two causes:

- **Drops that do nothing.** `drop_P` has an empty body and is still called after the self call.
  Emit no drop for a type that holds nothing to release
  ([`ownership.ts`](../../src/backends/c/lower/ownership.ts)).
- **Copying a lens that is passed on.** After the write to `total`, C copies the value into a local,
  passes the local's address and writes it back after the call. Store the value first and pass the
  original pointer ([`adapters.ts`](../../src/backends/c/lower/adapters.ts)).

A trial fix of about 25 lines made every shape loop on `6e6df003`, before the changes above. It has
not been rerun since, and the test suite was not run with it.

Before this lands:

- Check lenses passed on inside `try`, from closures, with something to restore, and under
  `--hot-reload`.
- Add the programs as native tests at `-O0`.
- Update the list of when a call stays a call in [`compiler.md`](../done/compiler.md#self-tail-calls).

[Unboxed records](unboxed-records-plan.md) changes which records need a drop. Whichever lands second
should recheck these shapes.

## Phase 2: say why a program died (simple) — complete

A program from `laminar build` that overflows its stack segfaults with no message, and `laminar run`
exits with 70 and prints nothing. The stack guard is linked only into executables whose `main` comes
from the program, and the default platform's `main` comes from its driver.

- Print the signal that [`runProject`](../../src/platform-project.ts) already gets and drops, with a
  note that a segfault is often a stack overflow.
- Link the [stack guard](../../src/backends/c/stack-guard.ts) into the default platform's C
  executables.
- Update [Runtime failures](../language-guide.md#runtime-failures) in the language guide.

## Phase 3: small fixes (simple) — complete

- Accept `fn f(x: Float): mut Float`. It is a parse error today, though the separate signature form
  works.
- Have the `field-target` hint mention the `~` view that writing needs.
- When an unannotated helper rejects a nominal record, suggest annotating the parameter.
- Update the [`game-2d` Readme](../../examples/platforms/game-2d/Readme.md): it says reading a number
  needs `dup`, and that `input.field` is rejected. Neither is true now; `pong.lm` reads `input.dt`.

Done. A `mut` result written this way is a promise: returning a shared value is `shared-into-mut`, as
under a signature. Since phase 5, `field-target` is left for a field of a call's result, such as
`f(p).x`, and of a constant, which has a hint of its own.

## Phase 4: errors only where they can happen (complex) ✅

- No `DivisionByZero` for `Float`. Division already follows IEEE when it runs, and only the checker
  asks for the error.
- No `DivisionByZero` when an integer divisor is a non-zero literal.
- No `InvalidArrayLength` when the length is a non-negative literal. `Vector.array` can still raise
  `ResourceLimit`.

The error is attached to `/` and `%` before the operand types are known
([`runtime-imports.ts`](../../src/runtime-imports.ts)), so the checker has to decide later. The IR
verifiers read the same list and have to agree. Code that is generic over numbers keeps the error.
Existing `catch` arms for these errors must stay legal.

Done. `ruledOutError` in [`runtime-imports.ts`](../../src/runtime-imports.ts) decides from the
operand types and literals, and the checker, lowering and the verifiers all call it.

## Phase 5: `v[i].x` (complex) — COMPLETE

Make `dup(~v[i].x)`, `~v[i].x` and `v[i].x = e` work, including longer paths like
`s.items[i].pos.x`. All are `field-target` errors today.

- Treat each as a view of the element and then its field, ending with the expression.
- For a write, evaluate `e` before borrowing the element.
- `IndexOutOfBounds` stays as it is.

It stays in the front end: [`normalize-vectors.ts`](../../src/frontend/normalize-vectors.ts) makes
the view, and [`normalize-assignments.ts`](../../src/frontend/normalize-assignments.ts) evaluates `e`
first, with the type of the field as what it is expected to be. The one change after it is how a
lens loop finds the loan on its source, which failed where the source was itself a view, as in
`for ~x in ~v[i].items`.

## Phase 6: library (mixed) — COMPLETE

| Add | How | Difficulty |
| --- | --- | --- |
| `abs`, `min`, `max` for `Int` and `Float` | Written in Laminar, like the `Char` helpers | simple |
| `Float.fromInteger`, for `U32` and friends | Written in Laminar | simple |
| A seeded random number generator | Written in Laminar | simple |
| `Float.sqrt`, `sin`, `cos` | A native on every backend; Wasm has no `sin` or `cos` instruction | complex |

Done, and described in [builtin modules](../builtin-modules.md). What was chosen:

- `Float.min` and `Float.max` are NaN if either argument is, and order `-0.0` before `0.0`.
  `Float.abs(-0.0)` is `0.0`. `Int.abs` of the least `Int` wraps.
- The generator is SplitMix64, in a compiler-supplied module that a program imports as `Rng`, as it does
  `Json`. The name leaves `Random` to platforms.
- Direct Wasm imports `sin` and `cos` from its host, only in a module that uses them.

## Not covered

On Wasm, a plain counting recursion of 100,000 steps fails unoptimized with `out of memory during a
heap allocation`, and passes 1,000,000 steps with `--optimize`. The record parameter shape above
fails at 1,000,000 steps even optimized. This looks like the
[arena filling up](../wasm-backend.md), not a call that failed to loop, so phase 1 does not fix it.
