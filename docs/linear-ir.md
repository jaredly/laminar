# Linear IR

The IR of the value-passing backend ([plan](done/value-passing-backend-plan.md)). It is a
first-order-looking functional language in A-normal form, with no assignment, borrow, scope,
cleanup or lens form. It exists to be read and to check the compiler.

This contract covers the printer, verifier, lowering, and backends. See
[what is supported](#what-is-supported) for JavaScript and [Lean](#lean) for
named-definition extraction.

```
laminar emit <file> --target linear      print the verified linear IR
laminar emit <file> --target js          print the JavaScript
laminar run  <file> --target js          run it
laminar emit <file> --target lean --definition <name>
```

The `linear` and `js` targets take no ABI or layout, and none of `--concrete`,
`--export`, `--specialize-lenses`, `--optimize` or `--sanitize`. If verification fails, `emit` and `run` print the IR to stderr.
`run` prints the program's output; every expression's value is dropped, as `--target reference`
does. `compileLinear` in [`src/compiler.ts`](../src/compiler.ts) checks, lowers and verifies.

## Programs

The types are in [`src/linear-ir/linear-ir.ts`](../src/linear-ir/linear-ir.ts). A program is a
list of top-level functions and one entry block per unit. A unit with a `name` computes the
value of that global. A unit without one is an entry: a program's entries run in order, and
the last one's result is the program's. The lowering makes one for each top-level expression,
and no named units, since every definition so far is a function. Functions and named units
share one namespace.

A `construct` may carry a serializable `reporting: { opaque: "<Token>" }` descriptor.
It preserves nominal output identity through value lowering and borrowed reconstruction.
The JavaScript runtime keeps the payload for execution and comparison; normal result reporting
stops at the marker. This does not add `Display` or change the host ABI.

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
| `view` | The value twice: once for something that only reads it, and once to keep. |
| `loop` | Runs a block until it gives `false`. See [Loops](#loops). |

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
to copy. A `view` copies nothing: nothing writes the value while what it gave is in use, and
nothing of that is kept.

The lowered types describe the runtime values after borrow and error lowering.
Functions and referenced natives carry signatures. Expressions and variables carry
value types, including parameters and results of generated callbacks. The type of
a put-back marks its obligation and takes the lens's write type, which can differ
from its focus's read type. The two branches of a typed outcome have separate
payload types. A branch can be absent when it is unreachable.

Source definitions and nominal constructors retain their checked identities.
Statements carry source origins, including the call and cleanup sites that
produce synthesized statements. The verifier and Lean emitter use these origins
to report errors at the corresponding Laminar spans.

## Verification

[`verify-linear.ts`](../src/linear-ir/verify-linear.ts) works from the Linear IR.
The ownership checks require each value to be consumed exactly once, with
discards written out.

1. Every variable is bound once, and used only in scope, after its binding.
2. Every variable is consumed exactly once on every path, by a use or by `drop`.
3. All arms of a `match` consume the same outer variables. Their patterns bind their own.
4. A `lambda` consumes its free variables where it is built. Its body is checked on its own.
5. `global` is not a variable and may be used any number of times.
6. A `must` variable cannot be dropped.
7. A `lambda` that captures a `must` variable must itself be bound to a `must` variable or be
   the result of its block, directly or in tuples and `Ok`s. An `Ok` counts as a tuple does,
   since it is how a function that may throw returns what it returns.

8. The body of a `loop` names only its element and parameters and what it binds itself. It runs
   more than once, so anything else would be used more than once.
9. A `must` variable cannot be given to `view`.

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

JavaScript uses the ownership checks. Lean also requires typed verification in
[`verify-linear-types.ts`](../src/linear-ir/verify-linear-types.ts). That pass checks
bindings against their values, calls against signatures, constructor arities and
fields, match joins, and the shape of each outcome branch. The verifier tracks
put-back obligations through function types, tuples and outcomes, including when a
caller destructures a returned lens. It rejects discarding an outstanding
obligation and typed operations that would hide one in an unsupported shape.

## Printed form

[`print-linear.ts`](../src/linear-ir/print-linear.ts) writes the text. There is no parser.

```
fn inc(x) =
    let x1 = x + 1
    ((), x1)

entry =
    let m = (1, 5)
    let (t, !back) = fst(m)
    let (r, t1) = inc(t)
    drop r
    let m1 = back(t1)
    m1
```

`!`, where a variable is bound, marks a must-use variable. A global prints by its source name;
the built-in operators print infix (`x + 1`), as a sign (`-x`), or as indexing (`xs[i]`). A
variable is named by its hint, with a number only where that name is already taken in scope; a
hint that ends in a digit gets a `_` first. A unit with a name prints as `entry name =`. The
hint `t` means that nothing in the source names the variable.

The printer folds a binding into its use in two cases: a value that is just built, used once
and has the hint `t`, and the values that make up a block's result. A value with operands only
folds into a later statement's operand or the block's result, so it never becomes a free
variable of a lambda or arm. A call or `match` only folds where it is the last statement, so
no effect is reordered. A last call stays if its result is named. A `must` constant, global or
other built value stays, so its mark can be seen, and so does anything that is dropped. A
variable that a `try` annotation names as added stays too, so the annotation prints its name.
Nothing is folded into a string, where a literal would be hard to read. In invalid IR, nothing
is folded in a way that would hide the fault.

A `match` on an outcome is laid out as straight-line code when its `Ok` arm is the
continuation and its `Raised` arm only unwinds:

```
let (t4, !back) = try{+player1, =board5} board1[t3]
let (r6, player4) = dup(player1)
...
```

The form is described in [the `try` print](linear-try.md). It is a printing form only: the
`match` is still the IR.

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
| wrapper, a nominal type | `Point(p)` | what it holds |

A step of `.x` on a nominal type over a record is two steps here: into the wrapper, then to the
field. A wrapper built again after its content changed type is the same constructor.

### Lenses

A lens from `A` to `B` is a focus, an `A`, and a way to give back a `B` that returns the new
values of whatever the lens borrowed from. In the lowering it is only a description until it
is used: how to get the focus, and the code that puts it back, which is written where the
lens is used.

| Kind | Made by | Focus | Put-back, where it is used |
| --- | --- | --- | --- |
| direct | `acquire` | what the place holds then | the place takes the value |
| bundle | `lens-tuple` | the items' | the value is taken apart, and each item put back |
| constructor | `lens-construct`, `lens-variant` | the constructor over the items' | the same, by a constructor pattern |
| scope | a lens-valued `scope` | the inner lens's | the inner one, then the scope's cleanup |
| computed | a call, a `case` or `case-focus` that gives a lens, `aslens` | a value in hand | see below |

It takes nothing when it is made, so `x := x + 1` reads `x` before the swap does. A call
reads its lens arguments after everything else, and puts their final values back from its
result, the last argument first, as nested scopes end. Aliases made by `let y = ~x` or
`let (a, b) = ~p` are paths into the owner, and need no code.

**Read-only lenses.** A `~x` parameter is passed and returned as a `mut ~x` one is, so a function
that takes either is called the same way. What a read-only lens is of may be read by others while it
is in use, so where that can happen the lens gets a `view` of it, and what is put back is dropped.
That is so of a computed loan, of a call that gives a lens, of a `match`, and of two arguments that
are of one place. A borrowed match through a read-only lens takes its view apart and builds nothing
again.

Straight-line code needs no closure. The put-back becomes a `lambda`, called `back` in what
is printed, only when the lens leaves its function body or joins the lenses of other arms.

| Source form | Linear IR |
| --- | --- |
| borrowed lens parameter `~x` | takes the value; returns its final value next to the result |
| owned lens parameter `own ~x` | takes the pair `(focus, back)` as one argument; see below |
| several lens parameters | returns `(result, x', y', ...)`, in parameter order |
| `x := v` | the old `x` is the result (unit if empty); `v` is the new `x` |
| `dup(~x)` | a native with a lens parameter: `let (r, x1) = dup(x)` |
| function returning a lens | returns `(focus, back)`; `back(new)` returns the lens parameters' final values: `()` for none, the value for one, a tuple for several |
| call of one | `let (t, !back) = f(...)`, and `let (x1, ...) = back(new)` where the lens is put back |
| lens result with a `borrows` clause that releases | returns `(focus, back, z', ...)`: the released parameters' final values, which the caller puts back as the call returns; `back` returns only the retained ones |
| `let y = ~f(~x)` | `y` is the focus until its scope ends, which calls `back` |
| `lens p <- e` | the focus is `e`; the put-back binds the final value to `p` and runs the cleanup |
| `match ~x {...}` | matches `x`'s value; each arm builds it again from what the arm leaves |

**Computed loans.** A loan on anything but storage moves the focus into the loan's place,
where aliases are paths as usual, and the loan's end puts back what the place then holds. A
tuple of places is moved as it is, so a loan on one writes no code.

**A function's lens result** is `(focus, back)`, where `back` puts the new focus into the
lens, runs the cleanup of the enclosing scopes and returns the lens parameters. Where a
`match` gives the result, each arm ends the function, with a `back` of its own:

```
fn pick(side, p) =
    let (a, b) = p
    match side {
        true -> (a, \v -> (v, b))
        false -> (b, \v -> (a, v))
    }
```

The branch not taken is not lost: each `back` holds it and puts the pair together again.

**Borrowed matches** (`case-focus`) take the owner's focus and match it. Each arm binds the
parts of its view, and where the arm's loan ends, builds the value again from them by the
arm's `written` pattern and puts it back into the owner. A record pattern must name every
field.

**Joined lenses.** The arms of any other lens-valued `case` become one lens. Its *owners*
are the storage from before the `match` that the put-back of any arm writes. Each arm gives
`(focus, back, ...)`, and every `back` returns all the owners, in the order of their places
and paths. An arm's `back` holds the owners it did not borrow, and returns them as they are.
The lowering derives the owners itself, from the lenses and from what each arm's deferred
cleanup discards and releases; it does not ask the typed verifier. A `back` that would write
anything else is an internal error, and so is any IR where an owner goes missing, which the
linear verifier or the tests find.

**When a `back` is made.** A `direct` lens reads late. A joined `back` is made at the end of
its arm, which is before the lens is first used, and holds the owners from then on. That is
sound because typed IR guards the storage that a computed or joined lens focuses: nothing
can read or write it before the lens is used, though a sibling of an owner may change.
[`linear-lens-reads.test.ts`](../test/linear-lens-reads.test.ts) holds this down. There is
one exception. An arm may leave a computed loan open, in a scope whose lens focuses
something else. That loan is put back with the lens, but typed IR does not guard what only
it writes, and the checker lets the code in between use it. The lowering rejects such a use
as unsupported. (The same read of a loan outside a `case` is rejected by the checker, so
this may be a gap in the typed verifier.)

**`must`.** Every `back` that the lowering gets from elsewhere, from a call, a joined
`match` or an owned lens, is bound `!back`: it must be called. So is a variable that a join
binds to what any path gives as a `must` one. A `back` may run effects,
such as the cleanup of a temporary lens, so dropping one would change what the program does.
Rule 7 covers every `lambda` that holds one. The put-back of a lens result or of a joined
`match` is in its block's result, so it needs no mark. A closure that captured an owned lens,
and a new `back` for an owned lens that moves, are bound `!`.

**Records.** A record literal is a `record` of its values, and so is a nominal record literal, which is then
constructed. A record pattern that leaves fields out binds them as `rest` and drops them,
since a linear pattern without `rest` matches no record that has more. A record update takes
each spread source apart, drops what a later part removes or replaces, and builds the result
from what is left. Where only the others of an open record are left, they are the result.

**Put-backs are places.** A `back` that came from elsewhere is kept in a place of its own
until it is called, as the focus and `back` of an owned lens are. So a join sees which paths
have called it, as it does for any other value: where one path calls it and another leaves
it for later, the other gives it back.

**Joins of places.** Each arm of a `match` is lowered from the same places. It then returns, after its
result, every outer place that some arm rebound, and the `match` binds them once. A place that
is empty after some arm is dropped in the arms that still hold it. A place taken apart in one
arm only is built whole again there. If a part is empty after some arm, the place stays in
parts, and each part is joined on its own.

In a `match` that gives a lens, where every arm first takes the same variable apart, that is
done once, before the `match`.

A `match` with one arm that takes anything, as `catch { _ -> ... }` and
`catch { error -> ... }` are, is no choice: what it takes is bound or discarded, and the
arm's body follows.

**Readability.** A variable is named after the source binding it first goes into. A unit that
is known to be one gets no variable until something names it, so `x := x + 1` binds and drops
nothing. The tuple that a `bundle` held, or that a swap takes out of a place in parts, is not
built if it is only discarded. What a `back` would only drop is dropped outside it, and a
`back` that only calls another is that one, so `fn f(~p) ~g(~p)` is `g(p)`. A pattern goes
straight into the statement that makes an unnamed value, and a function or arm that would end
`let (r, x) = e` then `(r, x)` ends with `e`. The IR has no wildcard, so what a pattern
discards is bound to `_` and dropped.

### Function values

A closure is a `lambda`. It moves what it captures in, so a capture is simply a variable the
body names, and what the body does not use it drops. A named local function is the same.
Every function value has one calling convention, which its type alone decides: lens
parameters, a lens result, owned lens parameters. So a call of a variable is lowered as a
call of a global is, and a native may be used as a value too. In pure syntax every
local function is called at most once, and the checker refuses to copy one. The JavaScript
runtime shares a function where `dup` copies the data around it.

```
fn twice(f, g, x) =
    let (r, x1) = f(x)
    drop r
    g(x1)
```

### Owned lenses

An owned lens is the pair `(focus, back)`, where `back` ends it: it takes what the lens holds
at the end, and gives unit, since the lens borrows nothing. An `own ~x` parameter takes the
pair as one argument, `let (x, !back) = p`. While a function or closure holds one, `x` is
a place holding the focus, and `back` is held beside it, so arms and put-back functions track
both. Ending it, the typed `end` cleanup, is `let () = back(x)`.

`give` takes a lens out of its holder. From a parameter or capture it is the pair held. From
a scope's loan, `back` first puts the value into the loan, then does what releasing the loan
would. Where the lens moves, as an argument or a capture, its pair is made the way a lens
result is. In every program tried, the owned-lens fixtures and 1,000 random ones, that is
the `back` the lens already had, so no new `lambda` is made. To the checker, a temporary
lens, and a lens-valued scope or `match`, is borrowed, so none of the sources tried needs one.
That part of the general path is not tested. A closure captures the focus and the `back` as
two variables:

```
let (c, !back) = connection(3)
let !task = \() -> {
    let t = (c, back)
    end(t)
}
task()
```

Such a closure is marked where the `lambda` makes it. Where a call or a `match` then gives
it, the variable bound there is not marked, since without types nothing says that it holds a
put-back.

**No program in pure syntax has an owned parameter**, since `own ~` cannot be written there.
An ordinary program can have one. Ordinary shared reads lower through `dup`, which
takes the value at the read site and returns the snapshot and the original separately.
An explicit copy uses the same operation. Read-only lenses used by `dup` or native
indexing can feed a shared read.

## Errors

A function whose type says that it may throw returns `Ok` or `Raised`. `Ok` carries what it
would otherwise return, and `Raised` the error and then the final values of its lens
parameters, in order. Those go back where the lenses came from on both sides.

| A function | `Ok` | `Raised` |
| --- | --- | --- |
| `fn f(x)` | `Ok(r)` | `Raised(e)` |
| `fn f(~x, ~y)` | `Ok(r, x, y)` | `Raised(e, x, y)` |
| `fn f(~x) ~x` | `Ok(focus, back)`; `back` gives `x` | `Raised(e, x)` |

One that cannot throw returns what it did before, so code that cannot throw is no noisier
for this. The IR marks synthetic `Ok` and `Raised` constructors and patterns with
their outcome branch. Source constructors keep their own identities, including
constructors named `Ok` or `Raised`.

A call of such a function divides the path. What follows it is written in its `Ok` arm, and
its `Raised` arm puts the lenses back, as after a return, and then does what typed IR says
the way out has to do: drop places and temporaries, release loans, which runs their
cleanups, and end owned lenses, newest first. A `throw` is the same without the call.

```
fn deep(n) =
    let (a, !back) = logged("a", 1)
    let (b, !back1) = logged("b", 2)
    match check(n) {
        Ok(r) -> {
            drop r
            ...
        }
        Raised(e) -> {
            let () = back1(b)
            let () = back(a)
            Raised(e)
        }
    }
```

A `match` on an outcome that would give it back as it is goes unwritten, so
`fn apply(f, x) f(x)` is `f(x)`.

A `match` on an outcome whose `Ok` arm is the continuation and whose `Raised` arm only unwinds
prints as a `try`; see [the `try` print](linear-try.md).

**Inside a `match`.** The IR has no jump, so an error leaves a `match` as part of what the
`match` gives. If anything in an arm may throw, every arm gives `Ok` of its result and the
places it rebound, or `Raised` of the error and of those, and the `match` is followed by one
on that. An arm does only the unwinding of what was made inside it. What was made outside
is left for the second `match`, whose `Raised` arm is a throw there, so it is undone once,
however many places in the arms throw. Where the arms that get through use something up,
such as a loan from outside that they give away, a path that throws before that does it
itself, or gives it back in `Raised` for later, like any place.

**`try`.** Where one place in its body can throw to it, the handler is written right there,
as that `Raised` arm. Where several can, the body gives `Ok` or `Raised`, and the handler is
the `Raised` arm of a `match` on that. A `try` whose body cannot throw is its body.

**A function's lens result** may be given by a `match`, and then each arm ends the function,
with its own `Ok(focus, back)` or `Raised`.

### Loops

A `loop` in the typed IR becomes a `loop` here, whose passes hand on what is in the places from
outside that they use. Each leaf of such a place is a parameter. A place that no pass uses is not
named, since every path leaves in it the parameter that the pass was given.

```
let (l1, n1) = loop (x in l, n1 = n) {
    let (r, x1) = dup(x)
    let n2 = r * 2
    drop n1
    (true, x1, n2)
}
```

A pass gives whether to go on, then the next value of each parameter, and the loop gives the last
values. With `x in l` there is a pass for each element of the list `l`. A pass gives its element
back, and the loop gives the list of them first. `x seen in l` is a loop that only reads, which
gives neither back.

Where a pass may throw, it gives `Ok` of that, or `Raised` of the error, of its element, and of the
places it used. The second ends the loop, which gives the same with the list in place of the
element. A `match` on the outcome follows, as after a `match` that may throw. What every path out of
the loop has to undo is undone there, once.

### Rows that throw nothing

The lowering runs on the generic program, where a row variable can stand for what a function
throws. The type decides how a function is called, so the two sides of a call must agree on
whether it throws. An instance may make a row empty: its caller's types then say that
nothing is thrown, and the definition's own still say that something may be. So a definition
is lowered again for each set of its rows that its instances make empty, with those rows
filled in ([`throws-rows.ts`](../src/linear-ir/throws-rows.ts)). This is the only way in
which it is specialized. One variant keeps the definition's name, and one that throws less
is named `_nothrow` where both are used. A definition that nothing uses is lowered as it is
declared.

```
fn apply(f, n) =
    f(n)

fn apply_nothrow(f, n) =
    f(n)
```

The two bodies print alike where the function does nothing but pass the outcome on; the
second's `f` returns a bare value. A row that a unit does not quantify, which nothing can
fill, throws nothing, as the concrete backends have it. In a variant that throws nothing, an
arm such as `...rest -> throw rest` takes a value that cannot exist, and is left out.

Where typed IR widens a function that cannot throw to a type that may, the lowering wraps it
in a `lambda` that calls it and gives `Ok`.

## What is supported

The full-program Linear IR and JavaScript targets support constants, string
literals and interpolation, tuples, records and record updates, constructors, moves (of fields and through wrappers too), bindings and patterns, `swap`,
`for` loops, borrowed and read-only lens parameters, direct calls and recursion, owned and borrowed
`match`, every kind of lens above (lens results, computed loans, lens-valued scopes and matches,
constructor lenses and temporary lenses), closures and named local functions, calls of any
function value, owned lenses (in the typed IR; see above), and these natives: the scalar ones
(`scalarNativeNames` in [`runtime-values.ts`](../src/runtime-values.ts)), `dup`, `charList`,
`stringCharCount`, `stringByteCount`, `stringSplit`, `stringJoin`, `stringStripPrefix`, `stringCompare`,
`panic`, `assert`, `print`, `write`, `fst`, and the vector ones: `[::]`, `[:push:]`, `[]`,
`array`, `size`, `swapElements` and `slice`, with `[:reverse:]` and `[:pop:]`, which only loops use. Also `throw` and `try`, and so every error
that these natives throw.

Anything else raises `unsupported-linear`, naming the construct. Nothing falls back to another
evaluator. Dependencies, and tasks and channels, are left out. Also not supported are every other native (`heapsize`, those that
read input, `random`, files and the network), the early access described under joined
lenses, a `try` that gives a lens, a `match` of a value of no cases, and widening what a
function with lenses throws. No program in the tests reaches the last three; the checker
refused every way tried of writing the last.

These targets lower every definition, so one that the entry never calls can still be rejected.

## JavaScript

[`emit.ts`](../src/backends/js/emit.ts) translates a verified program: `let` is `const`, a
lambda is an arrow function, a tuple is an array and unit is `null`, a record is the array of
its fields in name order with the names kept beside it, `match` is a chain of `if`s ending in
a trap, and `drop` emits nothing. A pattern that does not match traps.
A `loop` is a `for (;;)`, which goes over a list by index and writes each element where it is. A
`view` is the value itself. `emit --target js` gives a module whose default export takes the runtime.

[`runtime.ts`](../src/backends/js/runtime.ts) implements the natives in the same calling
convention: one with a lens parameter returns its result and then what the lens holds in the
end, and one whose result is a lens, `fst`, `[]` and `slice`, returns `[focus, back]`. One
whose type says that it may throw returns `Ok` or `Raised` as above. What the errors hold is
the reference's. The scalar natives' failures are decided in `runtime-values.ts`, for both.
A host whose `stdout` fails gives `IoError`. What is left to end a run with `linear-runtime`
is a pattern that does not match and a host that provides no `stdout`.
Vectors are **changed in place**. Each `dup` recursively copies mutable data, including
vectors inside aggregates, so a write through one copy leaves the other intact. A slice
is a vector of its own, whose elements `back`
writes into the whole. Values are the reference evaluator's, and what they mean is shared with it in
[`runtime-values.ts`](../src/runtime-values.ts): records, equality, construction, results,
interpolation, `charList`, the text natives and the scalar natives. Deep recursion uses the
JavaScript stack;
no corpus sample that lowers exceeds it. No call is a jump, not even a last one, so a `for` over a
type of the user takes stack for each element. The walks in the tests reach 4,000 elements,
and some overflow at 8,000.

## Lean

`laminar emit <file> --target lean --definition <name>` strictly checks the
Laminar program, then lowers the selected definition and its transitive
dependencies from checked IR. It verifies their types and ownership before
emitting a Lean module. Lean checks the resulting definitions for
exhaustiveness and termination. Extraction reports unsupported
reachable operations with Laminar source locations.

The supported subset includes booleans, unit, tuples, closed records and sums,
strings with equality, and the built-in `Option` and `List`. The emitter supports
type parameters and uses Lean's `BEq` for comparable type parameters. It exposes
single-constructor opaque wrappers so proofs can state invariants about their
contents. Single-constructor nominal patterns can destructure values in bindings.

The subset includes ordinary shared reads, direct mutable borrows, pure put-back
functions from returned lenses, and closed checked errors.
The `dup` native and `view` map to copying an immutable Lean value. The emitter keeps
matches and their constructor fields visible to Lean's structural recursion check.
Each error outcome carries the corresponding Linear IR payload. The emitted
matches restore final lens values before running the handler, in the order
specified under [Errors](#errors).

A `loop` becomes a definition beside the function, named after it (`«f$loop1»`), that takes what a
pass is given and calls itself with what the pass gives the next. One over a list matches the list
and goes on with its tail. A loop that gives the elements back puts each on the list that the rest
of the passes give. Where the body calls the function that it is in, the two are `mutual`. A loop
over a `Range` or a `Vector` is refused by the type, `Int` or `Vector`, which the target does not
have.

Lean accepts a recursive definition as it is where each call is given something matched out of one
parameter. [`recursion.ts`](../src/backends/lean/recursion.ts) looks for such a parameter. Without
one, the definition gives an `Option`, in which `none` stands for a call that never ends, and has
`partial_fixpoint`. So does whatever calls it, without `partial_fixpoint` unless it needs that
itself. This is so of every recursive function, not only of walkers. It includes one that takes from
one list or the other in turn, as a merge does, which Lean may accept as it is. A function value
whose call may not end is refused, since its type does not say so. That includes the body of a loop
over a user type that calls such a function.

The [example workflow](../examples/lean-checker/README.md) regenerates the modules
and checks the proofs with the pinned Lean toolchain. The
[Lean backend plan](done/lean-linear-backend-plan.md) records the design and
validation. The theorems apply to the
emitted definitions. The connection to Laminar execution relies on the lowering
and emitter, with differential tests of the examples on the reference and
JavaScript backends. A general preservation proof remains a separate project.

## Testing

- [`lean-linear-examples.test.ts`](../test/lean-linear-examples.test.ts) compares
  reference and JavaScript execution of the Laminar proof examples and checks
  the call order of two put-backs on a failed scan.
- `linear` is a default backend of [`corpus.test.ts`](../test/corpus.test.ts), which skips
  what it rejects; it needs no toolchain. `LAMINAR_BACKENDS` replaces the defaults. Other
  tests that run on selected backends have it only when `LAMINAR_BACKENDS` names it, since
  some of their programs use unsupported features such as tasks.
- [`linear-corpus.test.ts`](../test/linear-corpus.test.ts) runs the whole corpus on it. Its
  snapshot is the coverage ratchet: the samples rejected as `unsupported-linear`, and why.
  Any other failure fails the test. It holds a second set to the same, with its own
  snapshot: samples of records, wrappers and unions that the corpus does not include.
- [`linear-owned-lens.test.ts`](../test/linear-owned-lens.test.ts) runs the owned-lens
  fixtures, whose output says when each lens ends, and random programs over owned lenses,
  and holds snapshots of their IR.
  [`linear-owned-lens-programs.ts`](../test/backend/linear-owned-lens-programs.ts) rewrites
  them so that they have no shared read.
- [`linear-throws.test.ts`](../test/linear-throws.test.ts) is about errors. It holds
  snapshots of printed IR, with the output that shows the order of the cleanups on the way
  out; runs the fixtures of `throws-samples.ts`, all but the two that use
  dependencies; and runs random programs that throw through owned lenses (those of
  `throws-programs.ts`) and through computed lenses
  ([`linear-throws-random.ts`](../test/backend/linear-throws-random.ts)). [`linear-throws-samples.ts`](../test/backend/linear-throws-samples.ts)
  lowers the ordinary checked IR of the shared-read fixtures.
- [`linear-lens-reads.test.ts`](../test/linear-lens-reads.test.ts) says what may happen
  between making a lens and using it, and that a cleanup which prints prints as the
  reference's does.
- [`linear-lowering.test.ts`](../test/linear-lowering.test.ts) holds snapshots of printed IR.
  Read a change to them.
- [`linear-mutation.test.ts`](../test/linear-mutation.test.ts) damages the IR lowered from the
  corpus, from the record and wrapper samples, from the owned-lens programs and from the
  programs that throw, and requires the verifier to reject each result. Some damage is also
  tried only where a path that has thrown goes. The damage includes a call of a `back`, or of a closure
  that holds one, deleted or replaced by drops, any `must` variable dropped, the mark taken
  off such a closure, and a capture used again or left behind.
