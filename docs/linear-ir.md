# Linear IR

The IR of the value-passing backend ([plan](plans/value-passing-backend-plan.md)). It is a
first-order-looking functional language in A-normal form, with no assignment, borrow, scope,
cleanup or lens form. It exists to be read and to check the compiler.

This is the contract. It is written as the plan's phases land. So far there are the types,
the printer, the verifier, a lowering of part of pure mode, and a JavaScript backend that runs
what is lowered.

```
laminar emit <file> --target linear      print the verified linear IR
laminar emit <file> --target js          print the JavaScript
laminar run  <file> --target js          run it
```

These take no ABI or layout, and none of `--concrete`, `--export`, `--specialize-lenses`,
`--optimize` or `--sanitize`. If verification fails, `emit` and `run` print the IR to stderr.
`run` prints the program's output, then the result as a JSON line, as `--target reference`
does. `compileLinear` in [`src/compiler.ts`](../src/compiler.ts) checks, lowers and verifies.

## Programs

The types are in [`src/linear-ir/linear-ir.ts`](../src/linear-ir/linear-ir.ts). A program is a
list of top-level functions and one entry block per unit. A unit with a `name` computes the
value of that global. A unit without one is an entry: a program's entries run in order, and
the last one's result is the program's. The lowering makes one for each top-level expression,
and no named units, since every definition so far is a function. Functions and named units
share one namespace.

A block is a list of statements and a result variable. A statement is `let pattern = expr`,
which traps if the pattern does not match, or `drop x`.

| Expression | Meaning |
| --- | --- |
| `constant` | A literal. Unit is the empty tuple. |
| `use` | A variable as it is. A pattern takes it apart: `let (a, b) = p`. |
| `string` | An interpolated string. |
| `tuple`, `record`, `construct` | Builds a value. |
| `global` | A definition or a native. It may be used any number of times. |
| `lambda` | A function value, which moves its free variables in. |
| `call` | Consumes the callee and the arguments. |
| `match` | Runs the first arm whose pattern matches. With none, it traps. |

There are no wildcard patterns. A record pattern without `rest` matches only a record with
exactly the fields it names, so no pattern discards anything but a literal it has matched.
Its `rest` binds the record of all the other fields.

A `record` expression may have a `rest` too: `{x: a, ..r}` is the record `r` with a field `x`
besides. It traps if `r` already has `x`, since either value would then be lost. This is how a
record whose other fields are not known, in a generic function, is taken apart and built
again. A record is not a tuple, and a record with no fields is not unit.

A variable has an `id`, unique within one top-level function or unit entry (lambdas
included), a `hint` the printer names it after, and an optional `must` mark. The mark that
counts is the one where the variable is bound. `dup` is an ordinary native, and the only way
to copy.

## Verification

[`verify-linear.ts`](../src/linear-ir/verify-linear.ts) sees only the linear IR: no typed IR,
no lowering state and no types. The IR is strictly linear, with discards written out.

1. Every variable is bound once, and used only in scope, after its binding.
2. Every variable is consumed exactly once on every path, by a use or by `drop`.
3. All arms of a `match` consume the same outer variables. Their patterns bind their own.
4. A `lambda` consumes its free variables where it is built. Its body is checked on its own.
5. `global` is not a variable and may be used any number of times.
6. A `must` variable cannot be dropped.
7. A `lambda` that captures a `must` variable must itself be bound to a `must` variable or be
   the result of its block, directly or in a tuple.

It also checks that:

- the arms of a `match` give tuples of one length, wherever both can be seen;
- a call of a global that names a function in the program has that many arguments, when the
  global is bound in the same function or unit;
- no record or record pattern names a field twice, which would lose a value;
- no two globals have one name.

A failure raises `BackendDiagnostic` with code `invalid-linear-ir`, naming the function and
the variable. The variable has the name the printer gives it, or its hint and id if the
printer folds its binding away.

`drop` is allowed on any ordinary variable, so the IR is affine in effect. Writing it out
means that a value the lowering forgets is an error. `must` covers what that misses: a
put-back function may run effects, so dropping one changes behaviour.

**Limit.** `must` is a mark that the lowering places, so the verifier cannot find a missing
mark. Without types it cannot follow a put-back function through a returned tuple into its
caller. Natives also have no known argument count.

## Printed form

[`print-linear.ts`](../src/linear-ir/print-linear.ts) writes the text. There is no parser.

```
fn @inc(x0) =
    let x1 = @+(x0, 1)
    ((), x1)

entry =
    let m0 = (1, 5)
    let (t0, !back0) = @fst(m0)
    let (r0, t1) = @inc(t0)
    drop r0
    let m1 = back0(t1)
    m1
```

`@` marks a global and `!`, where it is bound, a must-use variable. A variable is named by its
hint and a number, counted per hint in each function; a hint that ends in a digit gets a `_`
first. A unit with a name prints as `entry @name =`. The hint `t` means that nothing in the
source names the variable.

The printer folds a binding into its use in two cases: a constant or global that is used once
and has the hint `t`, and the values that make up a block's result. Only values that are just
built move this way, and a call or `match` only where it is the last statement, so no effect
is reordered. A last call stays if its result is named. A `must` constant or global stays, so
its mark can be seen, and so does anything that is dropped. Nothing is folded into a string,
where a literal would be hard to read. In invalid IR, nothing is folded in a way that would
hide the fault.

## Lowering

[`lower-linear.ts`](../src/linear-ir/lower-linear.ts) lowers verified, generic typed IR. For
each typed-IR place it keeps a tree of what the place holds: a whole variable, nothing, or the
parts of a tuple, record or wrapper. Moving or writing part of a whole value takes it apart
with a pattern, and using it whole again builds it again. This replaces all mutation with new
bindings.

| A value taken apart | Pattern | Parts |
| --- | --- | --- |
| tuple | `(a, b)` | its items |
| record | `{x: a, y: b}` | its fields |
| record that may have more fields | `{x: a, ..rest}` | the fields its type names, and the others as one record |
| wrapper, a `:=` type | `Point(p)` | what it holds |

A step of `.x` on a `:=` type over a record is two steps here: into the wrapper, then to the
field. A wrapper built again after its content changed type is the same constructor.

A lens is only a description until it is used: a place and path (`direct`), or a tuple of
lenses (`bundle`). It takes nothing when it is made, so `x := x + 1` reads `x` before the
swap does. A call reads its lens arguments after everything else, and puts their final values
back from its result. Aliases made by `let y = ~x` or `let (a, b) = ~p` are paths into the
owner, and need no code.

| Source form | Linear IR |
| --- | --- |
| borrowed lens parameter `~x` | takes the value; returns its final value next to the result |
| several lens parameters | returns `(result, x', y', ...)`, in parameter order |
| `x := v` | the old `x` is the result (unit if empty); `v` is the new `x` |
| `dup(~x)` | a native with a lens parameter: `let (r, x1) = @dup(x0)` |

**Records.** A record literal is a `record` of its values, and so is a `:=` one, which is then
constructed. A record pattern that leaves fields out binds them as `rest` and drops them,
since a linear pattern without `rest` matches no record that has more. A record update takes
each spread source apart, drops what a later part removes or replaces, and builds the result
from what is left. Where only the others of an open record are left, they are the result.

**Joins.** Each arm of a `match` is lowered from the same places. It then returns, after its
result, every outer place that some arm rebound, and the `match` binds them once. A place that
is empty after some arm is dropped in the arms that still hold it. A place taken apart in one
arm only is built whole again there. If a part is empty after some arm, the place stays in
parts, and each part is joined on its own.

**Readability.** A variable is named after the source binding it first goes into. A unit that
is known to be one gets no variable until something names it, so `x := x + 1` binds and drops
nothing. The tuple that a `bundle` held is not built if it is only discarded. A pattern goes
straight into the statement that makes an unnamed value, and a function or arm that would end
`let (r, x) = e` then `(r, x)` ends with `e`. The IR has no wildcard, so what a pattern
discards is bound to `_` and dropped.

## What is supported

Constants, string literals and interpolation, tuples, records and record updates,
constructors, moves (of fields and through wrappers too), bindings and patterns, direct and
tuple lenses, `swap`, direct aliases, borrowed lens parameters, direct calls and recursion,
owned `match`, and these natives: the scalar ones (`scalarNativeNames` in
[`runtime-values.ts`](../src/runtime-values.ts)), `dup`, `charList`, `panic`, `assert`,
`print` and `write`.

Anything else raises `unsupported-linear`, naming the construct. Nothing falls back to another
evaluator. Dual mode is rejected before checking. Not yet supported are lens results,
computed loans, lens-valued scopes and matches, constructor lenses, borrowed matches,
temporary lenses, closures, indirect calls, owned lenses, `throw`, `try` (but see below),
dependencies, tasks and every other native.

Every definition is lowered, so one that the entry never calls can still be rejected.

**Errors.** Nothing can catch yet: a failing native ends the run with `linear-runtime`. The
checker requires every error to be caught, so by itself that would put `/`, `print` and
`assert` out of reach, along with any sample run through `checkedEntry`, which puts the entry
in a `try`. So a `try` that is the last thing an entry does is lowered as its body, and its
handler is left out. Only the host would see what the handler gave. A run therefore gives
what the reference gives, or fails; it never goes on after a failure. Every other `try` is
rejected.

## JavaScript

[`emit.ts`](../src/backends/js/emit.ts) translates a verified program: `let` is `const`, a
lambda is an arrow function, a tuple is an array and unit is `null`, a record is the array of
its fields in name order with the names kept beside it, `match` is a chain of `if`s ending in
a trap, and `drop` emits nothing. A pattern that does not match traps.
`emit --target js` gives a module whose default export takes the runtime.

[`runtime.ts`](../src/backends/js/runtime.ts) implements the natives in the same calling
convention. Values are the reference evaluator's, and what they mean is shared with it in
[`runtime-values.ts`](../src/runtime-values.ts): records, equality, construction, results,
interpolation, `charList` and the scalar natives. Deep recursion uses the JavaScript stack;
no corpus sample that lowers exceeds it.

## Testing

- `linear` is a corpus backend that must be asked for: `LAMINAR_BACKENDS=linear`.
- [`linear-corpus.test.ts`](../test/linear-corpus.test.ts) runs the whole corpus on it. Its
  snapshot is the coverage ratchet: the samples rejected as `unsupported-linear`, and why.
  Any other failure fails the test. It holds a second set to the same, with its own
  snapshot: samples of records, wrappers and unions that the corpus does not include.
- [`linear-lowering.test.ts`](../test/linear-lowering.test.ts) holds snapshots of printed IR.
  Read a change to them.
- [`linear-mutation.test.ts`](../test/linear-mutation.test.ts) damages the IR lowered from the
  corpus, and from the record and wrapper samples, and requires the verifier to reject each
  result.
