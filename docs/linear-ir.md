# Linear IR

The IR of the value-passing backend ([plan](plans/value-passing-backend-plan.md)). It is a
first-order-looking functional language in A-normal form, with no assignment, borrow, scope,
cleanup or lens form. It exists to be read and to check the compiler.

This is the contract. It is written as the plan's phases land. So far there are the types,
the printer and the verifier. Nothing lowers to it or runs it yet.

## Programs

The types are in [`src/linear-ir/linear-ir.ts`](../src/linear-ir/linear-ir.ts). A program is a
list of top-level functions and one entry block per unit. A unit with a `name` computes the
value of that global; the unit without one is the program's entry. Functions and named units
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
first. A unit with a name prints as `entry @name =`.

The printer folds a binding into its use in two cases: a constant or global used once, and
the values that make up a block's result, including a `match` that is the last statement.
Only values that are just built move this way, so no effect is reordered. A `must` constant or
global stays, so its mark can be seen, and so does anything that is dropped. In invalid IR,
nothing is folded in a way that would hide the fault.
