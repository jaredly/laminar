# Scalar copies

Reading a number, a `Bool` or a `Char` copies it. The place keeps its value.

Status: done, all five phases, 2026-12-29. [How it was built](#how-it-was-built) is at the end.
Written 2026-12-28 against `6e6df003`, before any of it was built, so the text above that section
says what was planned. It depended on `=`, the assignment that drops the old value
([PR #13](https://github.com/jaredly/laminar/pull/13)).

## Why

Reading a `mut` binding moves it, whatever its type, so a number that is used twice needs
`dup(~n)`, and a number read through a lens has to be put back. `dup` is there to make copies of
buffers visible, and a number has no buffer.

```laminar
fn step(mut ~state) {
    let tick = state.ticks              // today: state.ticks is now empty
    state.ticks = tick + 1
}

fn count(~s) {
    let n = s.count                     // today: readonly-lens-write
    n + 1
}
```

## The rule

**Scalars** are `Int`, `Float`, `Bool`, `Char`, `U8`, `U32`, `U64`, and a type variable with a
number bound (`Numeric`, `Ordered`, `Integer` or `Word`). `String`, nominal wrappers such as
`type Id = Int`, linear types, tuples and records are not.

- A read of a scalar by name or field leaves the place full. This holds through any lens, a
  read-only one included.
- A shared scalar may go into `mut` storage without `dup`.
- `dup` on a scalar stays legal. `dup(n)` on a `mut` scalar is no longer `dup-of-owned`.
- A closure that reads a `mut` scalar captures a copy, and the outer binding stays usable. A
  closure that writes an outer binding is still `borrowed-capture`.
- Everything else moves as it does today.

### `:=` returns the old number

An owned read empties a place today, so `n := n + 1` is `()`. With copies it is the old value of
`n`. Where `()` is expected, the statement has to be written `n = n + 1`.

```laminar
fn inc(mut ~x) { x := x + 1 }     // returns the old x
fn inc(mut ~x) { x = x + 1 }      // returns ()

if c { n := n + 1 }               // type error: an `if` without `else` gives `()`
if c { n = n + 1 }
```

### When the type is not known yet

The type of a place is often learned after it is read:

```laminar
fn f(mut n) {
    let a = n            // nothing says what n is yet
    let b = n
    a + b                // a number, so both reads were copies
}
```

The checker cannot decide at the read. If it moves whatever it does not know, then adding an
annotation changes what a function returns, and `let a = n + 0` followed by `let b = n` is
refused. So the decision waits until the definition has been checked:

- A read of a place with an unknown type puts the place in a **pending** state.
- A further read is allowed for now, and is an error at the end if the type is not a scalar.
- `:=` on a pending place gives a fresh type. At the end it is the place's type if that or the
  result turned out to be a scalar, and `()` otherwise.
- A lens that ends while a place under it is pending is treated the same way.

### Generic functions

A type that is never learned is generic, and a generic value moves. That leaves one place where an
annotation would change a result rather than narrow it:

```laminar
fn generic(mut n) {
    let a = n
    n := 5              // returns ()
}
fn annotated(mut n: Int) {
    let a = n
    n := 5              // returns the old Int
}
```

**Decision:** using the result of `:=` on a place that was read, when its type is generic, is an
error that says to annotate the type or to write `=`. A `:=` whose result is discarded stays
legal. Then every accepted generic function means the same with an annotation as without one.
This has not been prototyped.

## Design decisions

- **Always copy, rather than allowing a second read.** Keeping the move for `:=` while letting a
  later read see the number is compatible with all code that checks today, but one place then
  holds `()` for `:=` and a number for a read.
- **No compatibility mode.** Existing `:=` statements move to `=`.
- **The checker decides per definition.** Lowering must never decide from the concrete type after
  specialization: a generic definition instantiated at `Int` still moves.
- **Captures copy.** A capture is a read. This has not been prototyped.

## What a prototype showed

A throwaway checker change and a lowering change of about 30 lines were run against `6e6df003`.
Neither is in the repo.

- The IR already has `scalar-read`, a read that does not empty its slot, and the backends handle
  it. Lowering a scalar value read to it was enough for two small programs to run with
  `LAMINAR_VERIFY_IR=1`: an annotated `x := x + 1` that returns the old value, on reference, C,
  Go, Wasm and JS, and scalar reads through lenses on all but JS, which does not support
  read-only lenses yet.
- Waiting for the type made annotated and unannotated functions infer the same types in the cases
  above, generic ones aside.
- The shortcut of marking a pending place empty and remembering its type does **not** work: the
  lens type stays `()`, and the IR verifier rejects `head := head + 1` in `examples/bump.lm`. Pending
  has to be a state of its own that settles into full or empty.
- Flow state is copied and merged in more than one place. Missing the lens-valued `match` let a
  `String` be read as an `Int`.
- Of the examples, `examples/flow.lm` stops type-checking until `inc` uses `=`.

The TypeScript backend was not tried, and neither was the full test suite.

## Phases

### Phase 1: in-place updates use `=` (simple)

After `=` is merged, rewrite `:=` statements whose result is ignored to `=` in `.lm` files, in the
Laminar sources inside tests, and in the docs. Keep `:=` where the old value is used. This changes
no behavior, and can land on its own.

### Phase 2: copy scalars whose type is known (complex)

- Checker: a value read of a known scalar does not vacate the place
  (`src/frontend/infer/places.ts`, the `id` and `field` cases of `src/frontend/infer.ts`). The
  read-only refusal and `shared-into-mut` do not apply to a scalar.
- Captures of a scalar are reads (`src/frontend/infer/visit/lambda.ts`).
- Lowering: a value read and a capture of a scalar lower to `scalar-read`
  (`src/typed-ir/lower-typed.ts`). The instruction carries a `dup` instance; share the
  construction in `src/specialize/lower-needs.ts`.
- `dup-of-owned` is raised before types are known (`src/frontend/desugar-plain.ts`), so the
  check moves into the checker.
- IR verifier: `scalar-read` accepts a variable with a number bound
  (`src/typed-ir/verify-ir.ts`). A numeric generic that reads its parameter twice, as in
  `let a = n`, `let b = n`, `a + b`, failed here in the prototype.

Phase 3 must land with or right after this: until then an unknown type still moves, so results
depend on annotations.

### Phase 3: wait for unknown types (complex)

- Add the pending state to a place, and settle it when the item has been checked, before it is
  generalized.
- Carry it wherever path state is copied or merged: `pathState`, `restorePaths` and `joinStates`
  in `places.ts`, the lens-valued `match` in `infer/visit/case.ts`, and the state a `catch` starts
  from (`infer/effects.ts`, `unwind.ts`, `infer/visit/try.ts`).
- Resolve the recorded transitions, branch states and lens types of the elaboration with the same
  decision, so that the IR sees a full or an empty place and never a pending one.

### Phase 4: the generic `:=` result (simple)

Report the error described under [Generic functions](#generic-functions).

### Phase 5: diagnostics, docs and tests (simple)

- A type mismatch between `()` and a number that comes from `:=` should say to use `=`.
- Update `docs/language-guide.md` and the cheatsheet. "Reading an owned value consumes it,
  whatever its type" is no longer true, and the example under "`:=` is a swap" then gives
  `(1, 2, 5)`, not `(1, (), 5)`.
- Change the tests that expect a scalar to move.
- Add tests that each of these is still refused: a generic value read twice; a type that turns out
  to be a vector, a `String` or linear; a branch that retypes a place another branch only read,
  in a `match`, a lens-valued `match` and a `catch`; a write to a captured binding.

## How it was built

All five phases are done. Where the build differs from, or adds to, the plan above:

- `examples/flow.lm` needed `=` in `map` and `swapPair` as well as `inc`.
- A shared scalar goes into `mut` storage inside a tuple or record too, as in `(score, 0)`. It is
  then lowered as an owned copy, not a shared read.
- A read of an unknown type counts as a move when asking whether a function parameter is called
  exactly once, since what can be called is never a scalar.
- The linear IR (`run`'s JS path) has no scalar read, so it is expanded back into a `dup` there.
- The TypeScript backend keeps a place that is only copied out of as a plain variable.
- Only using the result of `:=` on a generic place is an error. A generic place that was read and
  then passed as a lens to a function that returns the old value, as in `swap(~n, 1)`, still sees
  `()` where the annotated function would see the number.
- A closure's kind is decided where it is made, so one that reads a binding whose type is not yet
  known is still treated as holding state.
