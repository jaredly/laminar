# `for` loops

Add a `for` form that goes over a collection, sharing, moving or borrowing each element. A type
takes part by writing a walker, a function that calls `visit` on each element. Add `start..end` as
a `Range` value. A loop over a built-in source lowers to a plain counted or pointer loop on every
target.

Status: done, all fourteen phases, 2026-12-29. Written 2026-12-28 against `9f063b6f`, and rewritten
2026-12-29 against `383548d3` around walkers. Each phase says what was built. The
[language guide](../language-guide.md#for-loops) documents the forms.

## Why

The language had no loop form, so a pass over a vector was a recursive function that carried the
index and the count. Whether one becomes a loop depends on the
[self tail call rules](compiler.md#self-tail-calls), and several ordinary shapes do not
meet them: a lens on a nominal record, a `mut ~Int` written before the call, or a record copied out
of a vector and still in scope at the call. Each of those overflowed the C stack on 1,000,000
elements. An early version of `examples/platforms/game-2d/apps/asteroids.lm` crashed this way at
8,000 asteroids, before its loops were rearranged around the rules.

Of the 19 recursive loops in that game, 13 only walked a range. This one:

```laminar
fn moveAsteroids(mut ~rocks: mut ~Vector(Asteroid), i: Int, count: Int, dt: Float) {
    if i < count {
        moveAsteroid(~rocks[i], dt)
        moveAsteroids(~rocks, i + 1, count, dt)
    } else {
        ()
    }
}
```

became, where it was called:

```laminar
for mut ~rock in ~Vector.slice(0, state.asteroidCount, ~state.asteroids) {
    moveAsteroid(~rock, dt)
}
```

## The form

```laminar
for x in source { body }            // shared: x is a shared value
for mut x in source { body }        // move: x is owned
for ~x in ~source { body }          // read: x is a read-only lens on the element
for mut ~x in ~source { body }      // write: x is a writable lens on the element
```

`for` is an expression of type `()`. `x` is any irrefutable pattern, as in `let`:
`for (key, value) in entries`, `for mut ~(position, velocity) in ~particles`.

The mode is written in the header, so ownership of the source is checked without knowing its type:

| Header | Spelled like | What happens to `source` | What `x` is |
| --- | --- | --- | --- |
| `for x in source` | `fn f(x)` | passed as a plain argument | shared |
| `for mut x in source` | `fn f(mut x)` | passed as a `mut` argument, so consumed | owned |
| `for ~x in ~source` | `fn f(~x)` | borrowed for the whole loop | a read-only lens |
| `for mut ~x in ~source` | `fn f(mut ~x)` | borrowed for the whole loop | a writable lens |

The binding is spelled like a parameter, and the source like an argument at a call: `~source`,
whichever kind of lens the loop takes from it.

Two consequences follow from the existing rules, and are worth knowing:

- **A shared loop consumes a `mut` source**, because passing a `mut` binding to a plain parameter
  does. After `for x in xs`, a `mut xs` is empty. To keep it, loop over `dup(~xs)`, which copies
  the collection, or use `for ~x in ~xs` and read `dup(~x)`, or `x` where it is a number.
- **A shared source needs `dup` for the move form** (`shared-into-mut`).

A read loop takes `mut` storage or a shared value. A write loop needs `mut` storage, and is
`plain-lens` over a shared value. A write through the `x` of a read loop is
`readonly-lens-write`, even when the source is `mut`. `let x = ~v[i]` still takes its access from
the source; a loop says it.

### Ranges

`start..end` is a value of the built-in type `Range = {start: Int, end: Int}`, holding each `Int`
from `start` up to, not including, `end`. It is empty when `end <= start`. Both bounds are
evaluated once, left to right. `..` binds more loosely than every other binary operator, so
`0..n - 1` is `0..(n - 1)`. It does not chain: `a..b..c` is a syntax error. A line may end or start
with it, as with the other binary operators.

```laminar
let indices = 0..count
for i in indices { draw(i) }
```

A range is ordinary data. It can be bound, passed, stored and walked more than once. It works with
`for x` and `for mut x`, and has no lens form, because it has no element storage.

`for i in 0..n` with a `mut n` reads `n`, which [copies a number](scalar-copy-plan.md), so
`n` is still there in the body and after the loop.

## Walkers

There is no trait declaration and no iterator value. As with a
[`where` clause](where-clauses-plan.md), a type takes part by having members of the right
names and types, one for each header:

```laminar
// for x
c.walkShared : (c, mut ~env, ~view, (x, mut ~env, ~view) ={e, !f}> mut ()) ={e, !f}> mut ()
// for mut x
c.walkOwned  : (mut c, mut ~env, ~view, (mut x, mut ~env, ~view) ={e, !f}> mut ()) ={e, !f}> mut ()
// for ~x
c.walk       : (~c, mut ~env, ~view, (~x, mut ~env, ~view) ={e, !f}> mut ()) ={e, !f}> mut ()
// for mut ~x
c.walkMut    : (mut ~c, mut ~env, ~view, (mut ~x, mut ~env, ~view) ={e, !f}> mut ()) ={e, !f}> mut ()
```

Both results are `mut ()`, which is what a walker with no signature has. One that writes its
signature has to write `mut ()` too.

A walker is an ordinary function that goes through the structure and calls `visit` with each
element. It keeps its place on the stack, so a tree needs nothing more than a list does, and it can
lend an element where it sits:

```laminar
type Tree = [Tip, Node(Tree, Int, Tree)]
impl Tree {
    fn walkShared(t: Tree, mut ~env, ~view, visit) {
        match t {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walkShared(left, ~env, ~view, visit)
                visit(value, ~env, ~view)
                walkShared(right, ~env, ~view, visit)
            }
        }
    }

    fn walkMut(mut ~t: mut ~Tree, mut ~env, ~view, visit) {
        match ~t Tree.{
            Tip -> ()
            Node(left, value, right) -> {
                walkMut(~left, ~env, ~view, visit)
                visit(~value, ~env, ~view)
                walkMut(~right, ~env, ~view, visit)
            }
        }
    }
}
```

`visit` can be given a larger lens made of several places, which gives parallel arrays a loop:

```laminar
type Particles = {position: Vector(Float), velocity: Vector(Float)}
impl Particles {
    fn walkMut(mut ~p: mut ~Particles, mut ~env, ~view, visit) {
        for i in 0..Vector.size(~p.position) {
            visit(~(p.position[i], p.velocity[i]), ~env, ~view)
        }
    }
}

fn step(mut ~particles: mut ~Particles) {
    for mut ~(position, velocity) in ~particles {
        position = position + velocity
    }
}
```

A wrapper hands the walk on to what it wraps, in any of the four forms:

```laminar
type Forest = {tree: Tree}
impl Forest {
    fn walkShared(f: Forest, mut ~env, ~view, visit) {
        Tree.walkShared(f.tree, ~env, ~view, visit)
    }
}
```

**`env` and `view` carry what the body uses from outside.** A closure cannot borrow an outer
binding, so the walker is given them and hands them back to each `visit`. `env` is one lens on the
`mut` bindings and writable lenses the body uses. `view` is one lens on the read-only lenses it
reads. Either is `()` when there is nothing to carry. Shared values are captured as usual. A type
writes the walkers it supports.

### What a loop means

```text
for x in source { body }
    source.walkShared(~env, ~view, fn (x, mut ~env, ~view) { body })

for mut x in source { body }
    source.walkOwned(~env, ~view, fn (mut x, mut ~env, ~view) { body })

for ~x in ~source { body }
    walk(~source, ~env, ~view, fn (~x, mut ~env, ~view) { body })

for mut ~x in ~source { body }
    walkMut(~source, ~env, ~view, fn (mut ~x, mut ~env, ~view) { body })
```

The function, `env` and `view` are made when the loop is lowered. The body is checked as a loop
body, under the rules below, not as a closure. The loop finds the walker on the type, so one that
takes a lens first works here though a dot call cannot select it.

The source's type need not be known. A loop over a parameter that nothing else describes makes the
function generic over it, as [below](#generic-functions).

### Generic functions

A function with no signature has its loop requirement inferred. Nothing needs to be written:

```laminar
fn total(c) {
    let mut sum = 0
    for x in c {
        sum = sum + x
    }
    sum
}
```

Other `where` clauses are written, never inferred, because a call such as `r.get()` can also
read a function field of a record, and does not say how its arguments are passed. A `for` header
has neither problem. It names the member and says how the source and the element are passed, which
leaves only the element type and the errors to infer.

A function with a written signature writes the clause too, with the walker's whole type. When it is
missing, the `missing-constraint` error prints it:

```laminar
total :: (c) ={e}> mut Int where [c.walkShared : (c, mut ~env, ~view, (Int, mut ~env, ~view) ={e}> mut ()) ={e}> mut ()]
fn total(c) {
    let mut sum = 0
    for x in c {
        sum = sum + x
    }
    sum
}
```

A source whose type is reached by no parameter or result is still `ambiguous-constraint`.

`env` and `view` are chosen by each loop, not once for the function. Here the loop takes `env` as
the type of `sum`, and a second loop over `c` that changes a `String` takes another. The walker is
generic in both already.

This is particular to walkers. The type variables of any other `where` clause are picked by each caller
of the function and are fixed inside its body, so a loop could not pick `env`, and two loops could not
pick two. A clause that names the type outright, `mut ~Int` for `mut ~env`, would work for one loop, but
it would make the signature depend on which outer variables the body changes.

### Pausing and zipping

A walker runs to the end of its structure, so `for` cannot pull from two sources in step. A type
that needs to be pulled one element at a time writes its own `next` and is driven by a recursive
function; `for` does not use it. A `next` that returns `Option((x, rest))` works over shared
data, and one that returns a lens on `More(x, rest)` works over a list.

### Built-in sources

| Source | `for x` | `for mut x` | `for ~x` | `for mut ~x` |
| --- | --- | --- | --- | --- |
| `Range` | yes | yes | no | no |
| `Vector(a)` | yes | yes | yes | yes |
| `List(a)` | yes | yes | yes | yes |
| `Vector.slice(...)` of `mut` storage | | | yes | yes |

The built-in walkers are ordinary members, so they satisfy a `where` clause.

- A shared loop over a vector shares each element. It does not deep copy one.
- A move loop over a vector moves the elements out. User code cannot do that, because a vector
  element cannot be left empty, so a type that wraps a vector calls `Vector.walkOwned` from its
  own.
- A lens loop over a vector or slice borrows one element per pass, in index order. The length
  cannot change while the loop holds the vector, so the loop adds no `IndexOutOfBounds` to the
  function's errors.

A pool with a fixed capacity and a live count walks a slice. The slice's bounds are checked once,
before the loop:

```laminar
for mut ~rock in ~Vector.slice(0, count, ~rocks) {
    moveAsteroid(~rock, dt)
}
```

## Rules for the body

**Ownership.** Every binding, place and loan from outside the loop must be in the same state at the
end of the body as at its start: the same type, as full or empty, and not newly borrowed or moved.
The body may move an outer value and put one back before it ends. Reading a number, a `Bool` or a
`Char` moves nothing, so a body may read an outer one freely. Anything the body creates ends
with the pass, under the rules for any block: a linear value must be consumed, a task must be
awaited, cancelled or detached, and views end. So a `once` function from outside cannot be called
in a body. A loop that runs no times leaves the state as it found it, so one check of the body is
enough.

**Linear elements.** A walker holds the rest of them while `visit` runs, so a move loop over
linear elements cannot throw (`throws-mismatch`, or `linear-live-at-throw` where the source is a
built-in). Over other elements, leaving early drops what is left.

**Throwing part way.** A user walker lends the body the outer places it changes, so each has to hold
a value of its own type wherever the body can throw (`unrestored-lens-on-throw`), as in any function
that takes them as lenses. `acc = step(acc, x)` is refused there if `step` can throw. A loop that is
written over a built-in lends nothing, so it is allowed.

**Accumulating.** The body may assign outer `mut` bindings and writable lenses, as in `total`
above.

**The body's value** is discarded, as for the statements before it, so `for ... { x := 1 }` needs
no trailing `()`. A linear value cannot be discarded.

**Errors, needs and effects.** Those of the loop are those of the body and of the walker. A
`throw` leaves the loop after the usual cleanup of the pass it is in. A built-in source in a loop
that names it directly adds none.

## Lowering

- **One IR instruction, `loop`.** It holds a block that gives a `Bool`: `true` runs it again. A loop
  that borrows the elements of a list, or shares them, also has `each`, which gives each run a lens
  on the next element.
- **A built-in source becomes a `loop`.** The body goes into the loop, with a counter, an index or
  a pointer walk, and no function is made. A generic function instantiated with a built-in gets the
  same loop, from a pass after
  [method evidence](../../src/specialize/method-evidence.ts) is resolved.
- **On C, Go and direct Wasm a user walker is specialized for each loop that uses it.** In the copy,
  `visit` is a direct call, and a recursive call in last position is a jump. Without this a long walk
  overflows the stack. TypeScript jumps without a copy. JavaScript has neither.
- **A walker need not allocate anything per element.** `env` and `view` are lenses on places that already
  exist.

| Target | A built-in loop becomes |
| --- | --- |
| C, Go | `for (;;)` with a counter or a pointer |
| TypeScript, JavaScript | `for (;;)` |
| Direct Wasm | `loop` and `br_if` |
| Reference | a loop that grows neither the stack nor a chain of scopes |
| Lean | a recursive function that carries what the body changes |

**Lean needs to see that a loop ends, or to be told that it may not.** It accepts a plain
definition when the recursion is visibly on a smaller piece of a value. A walker that recurses on
parts it matched out of what it walks qualifies, as a list or tree walker does, and so does the
function a list loop becomes. Any other walker is emitted with
[`partial_fixpoint`](https://lean-lang.org/doc/reference/latest/Recursive-Definitions/Partial-Fixpoint-Recursion)
in the `Option` monad, where `none` stands for a walk that never ends. Lean then gives a partial
correctness theorem: a property can be proved of what a finished loop returns, but not that it
finishes. The `Option` reaches every caller of such a function.

The Lean target has no numbers or vectors today, so loops over a `Range` or a `Vector` are refused
there for that reason, not because of the loop.

## Design decisions

- **Walkers, not iterators, for all four headers.** A walker keeps its place on the stack, so it
  can lend the elements of a tree, which an iterator value cannot. A shared walker over a tree
  allocates nothing, where a `next` that returns the rest of the tree allocates on every step. One
  mechanism serves every header.
- **`for` infers its requirement; method calls still don't.** Only the header carries enough to
  write the whole clause.
- **Pausing is left to user code.** Nothing stops a type from writing `next` as well.
- **A real loop in the IR for built-ins, not a recursive function made by the front end.** A
  generated function would meet the tail call rules this form is meant to avoid.
- **A plain function argument, with no special syntax.** A `yield` form could hide `env`, `view`
  and `visit` later.
- **`env` and `view` are separate.** Writable and read-only places are never mixed in one lens.
- **One member for each header.** One function cannot satisfy two ownership signatures.
- **The header says whether a lens writes.** `for mut ~x` rather than access that follows the
  source, so the binding reads as a parameter does and a loop that only reads `mut` storage can say
  so.
- **Lean asks nothing new of a type.** `partial_fixpoint` needs no extra member. Proving that such
  a walk ends would need a size member and a proof for each type.
- **`for` becomes a reserved word; `in` does not.** `in` only means something in a `for` header.
  No `.lm` program in the repository used `for` as a name.
- **`..` is a general operator.** Operators are
  read greedily, so an end that starts with `-` or `!` needs a space: `0.. -1`, `0.. !n`. Without
  one, the error says so.
- **`Range` is a prelude type name.** A file can no longer declare a type called `Range`, as with
  `Option`. A union case may still have that name.
- **`Range` holds `Int`.** Ranges of other integer types can follow.

## Limits of this design

- A walker cannot be paused, so two loops cannot be zipped and a walk cannot be stored.
- A user walker is recursive. A recursive call in last position is a jump, but on JavaScript, and a tree
  still uses stack in proportion to its height.
- On JavaScript a loop over a user type takes stack for each element. Some walks overflow at about 8,000.
- On C, a walker whose last call lends one of its own locals uses stack for each element.
- A walker that keeps `visit` in a value gets no copy. Nor may one in the same recursion group as the
  loop: there it depends on which of the two the program reaches first. On C such a walk can use stack for
  each element, and over 1,000,000 elements examples of each overflowed.
- Nothing is freed on direct Wasm between the elements of a walk, so a long one can exhaust the arena.
- Every walker takes `env` and `view`, whether or not a loop needs them.
- A user walker built on `~items[i]` throws `IndexOutOfBounds` as far as the checker knows, so its
  loops do too.
- A walker that throws errors of its own does not satisfy a clause, written or inferred, whose two
  arrows throw the same row (`={e}`): it throws more than `visit` does. So a generic function does
  not take a type whose walker is built on `~items[i]`, unless the walker catches that error.
- A move loop over linear elements cannot throw.
- Over a user type, `acc = step(acc, x)` is refused if `step` can throw (`unrestored-lens-on-throw`), since
  it leaves `acc` empty during the call. `step(dup(~acc), x)` is accepted, and a loop over a built-in
  source allows both.
- A generic function whose move loop goes over its parameter cannot be given a `Vector` or `List` of
  linear elements (`linear-live-at-throw`), even if its body throws nothing. Neither can
  `Vector.walkOwned` or `List.walkOwned`. A loop that names such a source can go over it.
- A generic function that writes with `for mut ~x` cannot be given a slice (`replaceable-mismatch`). An
  inferred clause asks for a source that may be replaced whole, which a slice may not be.
- A type that wants both lens forms writes `walk` and `walkMut` with the same body. [Lens mode
  polymorphism](../tasks/lens-mode-polymorphism.md) would let one function serve both.

## What was checked

- The forms run on the reference evaluator, C, Go, TypeScript, JavaScript and direct Wasm:
  [`for-loops.test.ts`](../../test/for-loops.test.ts) and the test files of each phase run the programs in
  [`for-loop-samples.ts`](../../test/backend/for-loop-samples.ts). The owned-value ones run under the
  sanitizers on C.
- A loop over a range makes 1,000,000 passes on all of them. Walks of user types over 1,000,000 elements,
  whose last call is of the walker itself, run on TypeScript, Go, and C without optimization. Some
  run on direct Wasm; the others run out of its arena there.
- Lean 4.19.0, the [pinned version](../../examples/lean-checker/lean-toolchain), accepts what is emitted
  for loops, and the three [proofs about them](../../examples/lean-checker/README.md): of a list loop, of
  a tree walker, and of the partial correctness of a walker that is not structural. It also accepts loops
  that write, move, throw, are nested or generic, and walkers of a tree with any number of branches. The
  Lean files for those are not in the repository; `lean-backend.test.ts` compares the text of some.
- The 13 range loops of `asteroids.lm` are `for` loops. For two scripts, of 1,625 and 20,003 frames, its
  headless draw log is byte for byte what it was, with and without `--optimize`. They cover both modes,
  three waves, the end of a game and its restart. The host was linked with a stub of SDL2, which a
  headless run does not call.

## Not in this plan

- `while`, `break` and `continue`. The other six loops in the game follow a linked chain, stop at
  the first match, or remove an element and look at the same index again. They stay recursive.
- Pausing, zipping, and adapters such as `map`, `filter` or `enumerate`.
- A `yield` form for writing walkers.
- Iteration over strings.
- Numbers and vectors in the Lean target.
- Proofs that a walk that is not structural ends.
- Fixing the recursive shapes that do not loop. That is still worth doing, and this form does not
  replace it.
- Field access through an index, as in `v[i].x`.

## Phases

Each phase leaves the tree passing. Until a backend's phase lands, it rejects a program with a
`loop` in it, which is a `for` over a built-in source, with a diagnostic that names the target. It
never emits a recursive stand-in for a built-in loop. A loop over a user type is only a call of its
walker by then, so from Phase 7 it runs wherever such a call does, without the specialization of
Phase 10.

### Phase 1 — `Range` and `..` (simple) ✅

- Add `..` to [`laminar.cst`](../../src/frontend/laminar.cst) below `||`, and `Range` as a built-in
  nominal record, beside the [list library](../../src/frontend/list-library.ts). Run
  `bun run laminar-parser`.
- Tests: precedence, `0.. -1`, and a range bound, passed and stored.
- As built: `Range` is declared in `preludeTypes`, in
  [`builtins.ts`](../../src/frontend/builtins.ts), where `List`, `Option` and `Result` are.
  `list-library.ts` holds only the members of `List`, and `Range` has none until Phase 8.
- The parser turns `start..end` into `Range.{start: start, end: end}`, so nothing after it knows
  the operator. A tight `a..b` is one node of a spaced list, so `0..n - 1` is regrouped by
  `infixOf` in [`laminar-helpers.ts`](../../src/frontend/laminar-helpers.ts). A `for` header has to
  give its source to `infixOf` too, as `if` does with its condition.

### Phase 2 — `for` syntax (simple) ✅

- Add the four headers, with tree-sitter labels, and a `for` node to
  [`ast.ts`](../../src/frontend/ast.ts) and its walkers.
- Update the formatter (`web/format-source.ts`), highlighting
  (`parser-generator/highlight-metadata.ts`), syntax errors and the tree-sitter golden trees.
- The checker reports `for` as unsupported for now.
- Tests: each header parses, with patterns and with calls and field reads as the source; `for` as
  a name is rejected; `~x` with a source that is not a lens is rejected; formatting round-trips.
- As built: the node is `{type: 'for', pat, mut?, source, body}`. `source` is a lens exactly when
  `pat` is one, and `mut` is set for both `mut` headers. The parser refuses a `~` on one side alone,
  in either direction. An empty body is `()`, and a body may end with `place = value`.
- The formatter needed no change, since it works on tokens and has no grammar.
- The checker reports `unsupported-for`, so no loop reaches a backend and no target needs its own
  diagnostic yet. The first phase that lets one through has to add them.
- The passes that switch over every expression had to take the node now: `captures.ts`,
  `desugar-plain.ts`, `impls.ts`, `pure.ts` and `literal-data.ts` handle its scope and the mode of its
  binding, which is that of a parameter. In pure syntax `~x` is therefore `mut ~x`. Phase 6 still has
  to handle the pattern forms in `normalize-borrowed.ts`, and types for the binding in
  `language-service/inlay-hints.ts`.

### Phase 3 — `where` clauses with a `mut` receiver (simple) ✅

- Let the first parameter of a constraint be `mut a`.
- Tests: a move walker called from a generic function, over linear elements, on every backend.
- As built: only [`where-clauses.ts`](../../src/frontend/where-clauses.ts) changed. The solver, the
  verifier and evidence already carried an owned first parameter. A member that shares its receiver
  fits a `mut` clause, and one that takes it `mut` does not fit a plain clause.
- A clause for `walkOwned` has to write `mut ()` for what `visit` and the walker return, as the
  `total` example does: the inferred type of a walker has `mut ()`, and a callback's result must
  match in who owns it.
- `x.m()` on a shared `x` copies it when `m` takes its receiver `mut`, as it does for a known type.
  Phase 6 therefore cannot get `shared-into-mut` for the source of a move loop from a dot call; it
  has to pass the source as an ordinary argument.

### Phase 4 — Lens receivers in `where` clauses (complex) ✅

- Allow `~a` and `mut ~a`. Take the receiver's type out of a lens parameter in
  [`core/semantic.ts`](../../src/core/semantic.ts), and lower a required call with a lens
  receiver.
- Tests: evidence across modules, and a member whose lens mode does not fit.
- As built: `x.m()` borrows `x` when the clause gives `m` a lens receiver. A dot call on a known type
  still does not borrow. There is no other way to spell a required call, since `a.m(~x)` reads as a
  field of a local `a`. The receiver must be a variable or a field path; an indexed or computed one
  is `method-receiver`.
- The checker passes the receiver as an ordinary lens argument, and marks the call in `methodCalls`
  with `lens`, which [`lower-typed.ts`](../../src/typed-ir/lower-typed.ts) reads to lower the
  receiver as a lens, before the others. Nothing after the typed IR changed.
- A dot call on a shared value is given a copy. `desugar-plain.ts` leaves the place in reach when the
  clause has a lens receiver under that name, so the call reads the place itself, and a `mut ~` one is
  `plain-lens`.
- A member that takes `~` fits a `mut ~` clause, by the existing rule for function values. `own ~a` is
  refused in a clause.
- `missing-constraint` suggests `~a` or `mut ~a` when the receiver is such a parameter.

### Phase 5 — Walker requirements in `where` clauses (complex) ✅

- In a requirement for `walkShared`, `walkOwned`, `walk` or `walkMut`, make the types of `env` and
  `view` fresh at each use.
- [Method evidence](../../src/specialize/method-evidence.ts) picks one instance of a member for
  each requirement today. Pick one for each use, with `env` and `view` taken from it, and let
  `typed-ir/verify-ir.ts` accept any instance of the requirement's type.
- Fix the checker crash when a clause with `env` variables is refused.
- Tests: two loops over one type variable that carry different things, and a member that is not
  generic in `env`.
- As built: a clause binds these variables itself. `MethodRequirement.each`, in
  [`core/semantic.ts`](../../src/core/semantic.ts), lists them, and the function's scheme does not
  quantify them. A use in the body gets fresh ones, and a member has to fit with an arbitrary type
  for each. The member is still chosen once, and its evidence binds the same variables, so the
  function has one instance however many loops it has. Each use fills them in when evidence is
  resolved.
- `pickedByUses`, in [`where-clauses.ts`](../../src/frontend/where-clauses.ts), says which variables
  these are: those written as the whole of `mut ~env` or `~view` in a clause for a walker. One that
  the signature or another clause also mentions stays the caller's. `e` and `!f` are always the
  caller's. `walkers`, beside it, has the member for each header.
- A member that needs something of `env` or `view`, such as to copy one, is `unsatisfied-method`, as
  is one that is not generic in them.
- The crash was not particular to `env`: any clause type that the body narrowed was explained as a
  parameter of the function. It is now reported at the clause, with both types.
- The plan had `()` for the results of `visit` and the walker. The text changed and not the checker:
  letting an owned result stand for a shared one, or the reverse, is a rule for all function values.
- A walker in the same recursion group as the function that loops over its type is refused, with a
  message that says so, because a member of a group has one type within it. A walker that calls a
  generic function on its own type meets this.
- A closure does not take the types of its parameters from the clause, so a dot call on the element
  inside one fails where the element's type is a variable. Phase 6 checks the body as a loop body,
  and has to give the binding its type first.

### Phase 6 — Checking `for` (complex) ✅

- Turn each header into a requirement for its walker, solved as method requirements are. In a
  function with no signature, one that is still unsolved at the end of the group, on a type the
  signature reaches, becomes a clause of the function. Solve
  them before pending scalar places settle.
- Check the body once from the state at loop entry, then require the state at its end to match,
  reusing the snapshot and join in
  [`infer/visit/case.ts`](../../src/frontend/infer/visit/case.ts). The body is checked as a loop
  body, not as a closure.
- Report a mismatch at the loop, naming the binding and where the body moved or borrowed it.
- Carry needs, throws and effects. Handle the node in `captures.ts`, the desugarings, `pure.ts`
  and `impls.ts`.
- Tests: `rejects` cases for a value moved and not restored, a type changed by the body, the
  source named inside a lens loop, a write through a read loop, a write loop over a shared value,
  a linear value or task left over, a `once` call, a lens kept past its pass, a consumed source
  used after the loop, a source type that the signature does not reach, and a signed function
  that lacks the clause.
- Tests: an unsigned function looping over its parameter, used with two source types, called
  from another unsigned function, and in a group of mutually recursive functions.
- As built: [`infer/visit/for.ts`](../../src/frontend/infer/visit/for.ts) checks a loop, and
  [`infer/walkers.ts`](../../src/frontend/infer/walkers.ts) has the type of a walker. The loop asks
  for its member before the body is checked, so the binding has its type there. The state a pass
  leaves is compared by `loop-state`, with the join that branches use.
- A clause is inferred when the bodies of a group are done, for a walker that is still needed of a
  type variable the definition's type reaches, or that an earlier clause reaches. It may be needed
  by a loop or by the clause of a called function, so clauses pass from one unsigned function to the
  next. Other methods are still never inferred.
- [`dependencies.ts`](../../src/frontend/dependencies.ts) orders definitions before anything is
  checked. It takes each loop to use every member of its walker's name in the file, as a dot call
  does, unless its source is written `a..b`, and passes that on to what uses an unsigned function.
  Two walkers of one name that both hold a loop may therefore be checked as one group.
- A loop over a type whose walker is in the same recursion group is not refused outright, as Phase 5
  has it for a clause. The walker has one type in the group, so its loops must all carry the same
  types. It is `unsatisfied-method` when they do not.
- A shared source borrowed by a lens loop can still be named in the body, since a lens of a shared
  value locks nothing anywhere.
- A loop that names a `Range`, `Vector` or `List` needs no member. `builtInSource`, in `walkers.ts`,
  says what each holds and which headers it takes. Until Phase 8 a generic function cannot be given
  one of these types (`unsatisfied-method`, which says so).
- The elaboration lists each loop in `loops`: its mode, its element type, `builtIn` or the
  `evidence` for its walker, and the outer places that make up `env` and `view`, with their types.
  The evidence already has those types as its arguments. The loans of the source and of the element
  are in `borrows`.
- [Scalar copies](scalar-copy-plan.md) landed after this was built. A read of a type that is
  not known yet leaves its place undecided until the group is checked, so a pass may end with places
  that it found decided, or the reverse. One that only the body reads has to be a copy, since the next
  pass reads it again. One that only something before the loop read has to be a copy if the body
  fills it. Where both do, it is empty in both states or full in both, and nothing is asked. A walker
  has to be told which it is, so there a type that stays generic is `loop-state`, which asks for the
  type. Walkers are found before any of this is decided, so the type an element has counts.
- The checker accepts loops now, so `module-check.ts` refuses them (`unsupported-for`) before typed
  lowering, with the place of each. Lowering is shared, so no message names one target. Phase 7
  removes that, and from then each backend has to refuse what it cannot run.

### Phase 7 — Typed IR and the reference evaluator (complex) ✅

- Add `loop` to [`typed-ir.ts`](../../src/typed-ir/typed-ir.ts), its printer and `nestedBlocks`.
- Lower a loop over a user type to a call of its walker, making `visit` from the body and `env`
  and `view` from the places it uses, which `loops` in the elaboration lists.
- Remove `refuseLoops` from `module-check.ts`, and refuse what is not lowered yet in each backend.
- Verify that a `loop` block leaves places and loans as it found them.
- Handle the instruction in `read-only.ts` and `cancellation.ts`, so a task cancelled while it
  waits inside a loop ends the views of that pass and of the loop.
- Run it in `eval-typed.ts` and `eval-tasks.ts` without growing the evaluator's stack or a chain of
  scopes per pass. A hot session must still reach a safe point in a long loop.
- Tests: results, order and cleanup against the equivalent recursion, including a throw part way
  and a `for` inside a `match` inside a `for`.
- As built: `forLoop` in [`lower-typed.ts`](../../src/typed-ir/lower-typed.ts) lowers both kinds.
  While the body of a loop over a user type is lowered, `at` maps each place from outside to where
  `visit` has it, and drops the loans that are only held outside. Loans and bindings made in the body
  are recorded at the mapped places.
- The elaboration needed more than Phase 6 recorded. `loops` now also lists the shared values that
  the body uses (`captured`), the places that are empty as a pass starts (`local`), and the loan each
  place is reached through (`permit`). `visit` gets a copy of each shared value, as any closure does,
  so the type of one has to be `Copyable` when the source is a user type.
- Two of the types the checker gave a loop were wrong once a loop was lowered: a read loop recorded
  its source as a lens that cannot be replaced, and a generic function did not say that a walker
  wants its source replaceable.
- Of the built-in sources, `Range` and the two lens forms over a `Vector` or a slice become a `loop`
  here, since nothing else gives the evaluator one to run. The body is lowered in place, under a
  counter. `loopNotLowered` names what is left, which `module-check.ts` refuses for every target.
- `backend/loops.ts` has the refusal of each target, until Phase 13 deletes it. C, Go and direct
  Wasm refuse a `loop` in `specializeOptimizedProgram`, as soon as it is known what is reachable, and
  TypeScript as it starts to emit. JavaScript and Lean refuse the instruction in `lower-linear.ts`. A
  constant that a loop computes needs no loop at run time, so it is accepted.
- Loops over user types were run on C, Go, TypeScript and direct Wasm. They work, but a walk that is
  long, rather than deep, still uses stack for each element, until Phase 10. JavaScript refuses them
  for `view`, as before.
- `read-only.ts` needed no change, since it follows `nestedBlocks`, and neither did `eval-tasks.ts`.
  The evaluator takes about 30 µs for a pass that adds and assigns, with no growth over 1,000,000.

### Phase 8 — Built-in sources (complex) ✅

- Give `Range`, `Vector` and `List` their walkers, and turn loops over them into `loop`, both
  where the source is named and after method evidence.
- Where the source is named, what is left after Phase 7 is `for x` and `for mut x` over a `Vector`,
  and all four headers over a `List`: the cases of `loopNotLowered`, which then goes, with
  `refuseLoops` in `module-check.ts`.
- The checker already types a loop that names one, through `builtInSource`. The members have to
  agree with it, throw nothing of their own so that they satisfy a clause, and replace the message
  in `solveMethods` that refuses a built-in for a walker clause.
- A move loop over a vector takes its elements out, and drops what is left when it ends early.
- Tests: each row of the table under [Built-in sources](#built-in-sources), direct and through a
  generic function; no function is made for a direct loop; 1,000,000 passes.
- As built: [`walker-library.ts`](../../src/frontend/walker-library.ts) has the members, written in
  Laminar from the table of `builtInSource`, one `for` that calls `visit` in each. They are bundled
  as those of `List` are. A program has them only if it uses one.
- A generic function is lowered again for each built-in source it is given. `resolveMethodEvidence`
  asks for that, and the loop goes in place, as in a function that names the source. So nothing is
  inlined, and neither the walker nor a closure is made. A walker that is called by name, as from the
  walker of a type that holds a vector, is a call, whose `visit` is direct from Phase 10.
- A `for x`, `for ~x` or `for mut ~x` over a list needs a lens that moves along it, which no
  instruction could do, since a loan made in a pass ends with it. `loop` therefore has an optional
  `each: {list, element}`. `list` is a lens on a list in a place. Each run is given as `element` a
  lens on the next of its elements, and borrows and releases it as it would `v[i]`. The loop ends
  after the last one, or when the body gives `false`. A pointer walk does this on C, Go and direct
  Wasm. `for x` reads each element through that lens, without a deep copy, as it does over a vector.
- A `for mut x` over a list takes the list apart with a `case`, and needs nothing new.
- A `for mut x` over a vector uses two natives that no source can name. `[:reverse:]` turns the
  vector round once, and `[:pop:]` takes the last element in each pass. The vector then has no hole
  at any point, so an early end drops what is left as it drops any vector. Only the reference
  evaluator has these two. Phases 10 to 12 have to add them for C, Go, TypeScript, JavaScript and
  direct Wasm, and to list them in `runtime-imports.ts`.
- A pass takes about 30 µs in the evaluator, so the test of 1,000,000 passes, over a range, takes
  about 35 s. The other sources are run over 20,000 elements. A pass costs the same however long a
  list or vector is, except that a write to an element of a vector copies the vector there, and that
  taking a list apart copies the rest of it, as both did before.

### Phase 9 — Optimized and concrete IR (complex) ✅

- Audit every pass that assumes a block runs at most once. A place bound outside a loop is never
  at its last use inside it: `last-use.ts` is the first to change. Also check `borrow.ts`,
  `handed.ts`, `provenance.ts`, `permissions.ts`, `focus.ts`, `expand.ts`, `simplify.ts` and the
  optimized verifier.
- Carry the instruction, and its `each`, through `specialize/`, `representations/` and `concrete-ir/`.
  `each.element` is a value that the instruction defines, as `caught` is for a `try`. The refusal in
  `specializeOptimizedProgram` has to move after these.
- `simplify.ts`, `copy-read.ts` and `native.ts` run on generic code before any target refuses a
  `loop`. Nothing runs what they make of one yet, so they are not known to be right.
- Tests: strings, lists and owned records read inside a loop and used after it; verification with
  `LAMINAR_VERIFY_IR=1`.
- As built: four analyses had to know that a block runs again. `last-use.ts` moves nothing in a loop
  that is bound outside it. `handed.ts` does not hand over a parameter whose last reader is a loop.
  `permissions.ts` counts no move in a loop as the last one of a place from outside. `focus.ts`
  forgets, as a loop begins, which version of a place a lens was made at. `borrow.ts`,
  `provenance.ts`, `expand.ts`, `simplify.ts`, `copy-read.ts`, `native.ts` and the verifier needed no
  change.
- In the concrete IR `loop` has a body and `each: {list, element}`, where `element` has a layout.
  `element` is always one thin lens, as `v[i]` is, and so is `list`, since a list holds itself and no
  lens on one is scattered. `verify-representations.ts` checks both. The layout of a body is that of
  the `Bool`, or of the loop's own `()` where the body always throws.
- The refusal is at the start of `lowerC`, `lowerGo` and `lowerWasm`, before they ask for the
  natives, and TypeScript still refuses as it starts to emit. A phase for a target removes its own
  line.
- [`for-loop-ir.test.ts`](../../test/for-loop-ir.test.ts) runs the specialized form of each sample in
  the reference evaluator and gives the concrete form to its verifier. That finds a value used after
  it moved, but not a leak or a double free, which need a target. `ownedLoopSamples` are for that,
  and Phase 10 should run them with `--sanitize`.
- Not covered here: the helpers in `src/backend/` that walk concrete blocks one instruction at a
  time, such as `indexOutputs` in `lowering-frame.ts`, which has to record `each.element`.

### Phase 10 — C and Go (complex) ✅

- Emit a structured loop, with drops and lens restores inside each pass, on both normal and error
  exits.
- Specialize each user walker for the loop that calls it, so that `visit` is a direct call and a
  recursive call in last position is a jump.
- Keep the shared [tail call pass](../../src/backend/imperative/tail-calls.ts) correct for a
  function that has both: a self call inside a body is never a tail call, and a `for` before a tail
  call must not take its jump.
- Tests: the shapes under "Why", written as `for`, run over 1,000,000 elements at `-O0`; a user
  walker that recurses 1,000,000 times in last position; the owned-value cases with `--sanitize`.
- As built: [`loop-storage.ts`](../../src/backend/imperative/loop-storage.ts) gives everything that a
  pass may change a home for the length of the loop: where it already has an address, that, and a
  local otherwise. Each target emits `for (;;)` around it. What a pass leaves is read first and then
  written to the homes, together. A throw leaves from inside, so it needs nothing of its own. With
  `each`, a local goes along the cells of the list, and an element is lent where it is in its cell.
- `[:reverse:]` turns a vector round in place, and `[:pop:]` makes it one shorter.
- [`specialize/walkers.ts`](../../src/specialize/walkers.ts) copies walkers in the specialized program,
  before calls lend anything, so it is not particular to C and Go. The body of a loop, which lowering
  marks with `IRFunction.loop`, becomes a definition of its own that takes what it captured as
  parameters. The copy of the walker takes those in place of `visit` and hands them on. No closure is
  made. A function that a walker passes `visit` to is copied too, so this reaches through wrappers and
  helpers. A walker that does anything else with `visit`, such as to keep it in a list, is called as it
  was, with a closure, and so is one in the same recursion group as the loop. Such a walk may still use
  stack for each element.
- That does not make every last call a jump. A walker that builds what it passes itself, as a counter
  does, left that value for its caller to drop after the call. So
  [`tail-ownership.ts`](../../src/optimized-ir/tail-ownership.ts) has the copy own such a parameter,
  and drop what it holds before it calls itself. Only copies of walkers get this. Other functions
  that call themselves are as they were.
- `laminar run` and `build` do not optimize unless asked to. The copies are made and settled in either
  case, since a long walk depends on them.
- In C, a call that was lent a field of a nominal record took the record apart in the bookkeeping, and
  the walk by index over such a record was then no jump. `passAddress`, in
  [`c/lower/adapters.ts`](../../src/backends/c/lower/adapters.ts), now puts back only what differs.
  This is so of every function, not only of walkers.
- The shared tail call pass needed no change: it does not look inside a loop, and its own jump is
  always outside of one.
- A walker whose last call is given a lens on a local of its own still uses stack in C, by the rule
  that such a call stays a call. So does one with a value that it still has a lens of.
- Direct Wasm runs the copies as well. A walk that makes text for each of 1,000,000 elements still
  traps there; whether that is stack or arena was not looked into.
- [`for-loop-native-go.test.ts`](../../test/for-loop-native-go.test.ts) has the tests. The long ones
  are compiled without either optimizer. The samples run under the sanitizers on the native lane.

### Phase 11 — TypeScript and JavaScript (complex) ✅

- Emit `for (;;)` from the TypeScript backend, including in generator functions that wait inside a
  body, and carry the instruction through `linear-ir/` for the `js` target.
- Add read-only lenses to the `linear` backend, which user walkers need.
- Tests: the shared corpus and the async cases.
- As built: `lowerLoop`, in [`ts/lower/branches.ts`](../../src/backends/ts/lower/branches.ts), prints
  the body inside a `for (;;)` of the function it is in. A generator therefore waits in a pass as
  anywhere else. The places of a pass are variables of the function, as those of any block are, and
  need nothing more: no lens or closure that is made in a pass reads one after it. With `each`, a
  variable goes along the cells of the list, and each element is lent in its cell. A lens made of
  others, `~[a, ...l]`, lends its own. A hot session has its safe point in each pass.
- TypeScript has no copies of walkers and needs none. Its calls of a function by itself that come last
  were jumps already, with what is left to do after them kept in a list on the heap. The walks of
  Phase 10 run over 1,000,000 elements.
- The linear IR has two new expressions. A `loop` hands on, from pass to pass, the places from outside
  that a pass uses, and may go over a list, so nothing takes a list apart. That is the form Phase 13
  needs. A `view` gives a value to something that only reads it, and copies nothing. See
  [Linear IR](../linear-ir.md#loops).
- A `~x` parameter is passed and given back as a `mut ~x` one is. The two need one convention, since a
  member that takes `~` fits a clause that lends `mut ~`. The caller drops what comes back where the
  storage is not its own.
- `v[i]` in a loop over a vector has an error in its type that it cannot throw. `throwsNothing` in the
  typed IR says so of that call, as `uncaught` alone also means an error that ends the program. Only
  linear lowering reads it.
- JavaScript runs every sample but the one with a dependency, which that target does not have. A loop
  over a built-in source makes 1,000,000 passes. A walk of a user type takes stack for each element:
  the walks of the samples reach 4,000 elements, and some overflow at 8,000. Making a last call a jump was
  tried, and helps none of them: a walker still has its own copy of `visit`, or the lens it was
  given, to drop or give back after the call. A shared walker also copies the rest of what it walks at
  each step there, as every read of a shared value does.
- `for mut x` over a list copies the rest of the list in each pass on JavaScript, where a list is an
  array.
- Lean refuses a `loop` in its emitter now, and not in the lowering that it shares with JavaScript.
  `lower-linear.ts` therefore no longer reaches up to `backend/loops.ts`. Read-only lenses reach Lean
  as well, where a `view` is the value itself.

### Phase 12 — Direct Wasm (complex) ✅

- Emit `loop` and `br_if`, and run user walkers through the same specialization.
- Nothing is freed on this target, so a loop that allocates each pass grows the arena. Rewind it
  per pass where the [checkpoint rules](../wasm-backend.md#arena-checkpoints-for-proven-discard-calls)
  prove that nothing survives.
- Tests: the shared corpus, and a long scalar loop whose arena use does not grow.
- As built: `lowerLoop`, in [`wasm/lower/branches.ts`](../../src/backends/wasm/lower/branches.ts), emits
  a `loop` that `br_if` runs again. Nothing is handed on at the jump: a place from outside is in its
  cell, or in a local if it is a scalar one. With `each`, the helper `list_step` goes along the cells of
  the list and lends each element in its cell, and a lens made of others lends its own.
- A code that has a loop keeps a scalar place in a local even if it writes it, which no other code
  does. A loop's own counter is such a place. In a cell, each write would leave a new box that nothing
  could give back.
- `passIsDiscarded`, in [`wasm/lower/arena.ts`](../../src/backends/wasm/lower/arena.ts), says whether a
  pass may be rewound: where it writes nothing into what was there before it, as the effects that the
  checkpoints use have it. A pass with a `try`, a `throw` or a lens with a cleanup in it, or that calls
  through a function value, is not rewound. Passes that add up, build text or lists, or call functions
  that do, use the same storage however many there are, and so do those over a vector. Without the
  optimizer, one that writes the elements of a vector does not, as each write leaves a box there.
- Loops over user types use the copies of walkers that C and Go do, and needed nothing more here. The
  walks of Phase 10 by index, with text and over two lists run over 1,000,000 elements. It was the
  arena that stopped the one with text, not the stack: it takes about 14,000 pages, or 0.9 GB, where a
  program has 256 unless it asks for more. A walk is a call that jumps, not a `loop`, so nothing of it
  is given back.
- Two things that were there before stopped a walk by lens down a list or tree of the user. Each step
  projected from the lens of the last, and a read of one part of a tuple lens read every part, so the
  time and storage doubled at each level: 14 elements were too many. A projection is now the place it
  names. Dropping such a value also took stack for each level. A drop of what holds no closure or lens
  now does nothing, since it freed nothing.
- `chainWalks` runs over 100,000 elements, and needs more than the 2 GiB that a program can ask for at
  1,000,000. A value of the user that holds itself is still copied by a function that calls itself, so
  without the optimizer, which removes most copies, the second of them overflows the stack at 10,000.
- [`test/wasm/for-loops.test.ts`](../../test/wasm/for-loops.test.ts) runs the samples in a build that
  overwrites what it gives back.

### Phase 13 — Lean (complex) ✅

- Emit each loop as a helper that takes what the body changes and returns it.
- Emit a structural walker as a plain definition, and any other with `partial_fixpoint` in
  `Option`, carried to callers. The result type needs an `Inhabited` instance where Lean asks for
  one.
- Confirm that the pinned [Lean version](../../examples/lean-checker/lean-toolchain) accepts this,
  or raise the pin.
- Reject a `Range` or `Vector` loop through the existing diagnostics for `Int` and `Vector`.
- Tests: a proof about a list loop and one about a tree walker, a partial correctness proof about a
  walker that is not structural, and the two rejections.
- The pinned Lean, 4.19.0, accepts all of this, so the pin did not change. It was written before Lean was
  at hand, and one thing had to be fixed: a list that is rebuilt inside an outcome needed parentheses.
- `check.sh` has the three proofs last. The tests in Bun need no Lean: they compare text, and run
  [`loops.lm`](../../examples/lean-checker/loops.lm) on the reference and JavaScript backends.
- As built: [`emit.ts`](../../src/backends/lean/emit.ts) writes the helper of a loop beside its
  function, as `«f$loop1»`. The end of a pass is written into each arm of the `match` that ends the
  body. So `for mut x in list`, which takes the list apart itself, also goes on with the tail that it
  matched, and is as plain to Lean as the other three.
- [`recursion.ts`](../../src/backends/lean/recursion.ts) decides what is structural. A function is
  emitted as if it were, and again in `Option` if it was not. This holds for every recursive
  function, since a walker may leave the recursion to a helper. One that recursed on two parameters in
  turn was emitted as it was before, and Lean may have accepted it; it is in `Option` now.
- A walker that loops over the list of its parts, as one of a tree with any number of branches does,
  is `mutual` with the helper of that loop.
- `partial_fixpoint` in `Option` needs no `Inhabited` instance.
- A definition has only the type parameters that it names. Every walker is generic in its errors,
  and Lean could not have told from a call what those stand for.
- A function value cannot carry the `Option`, so a loop over a user type is refused if its body calls
  something that Lean cannot see to end. A loop over a list is not, since its body is no function.

### Phase 14 — Documentation and use (simple) ✅

- Document the forms, `Range` and walkers in the [language guide](../language-guide.md), replacing
  the sentence that says repeated work is written with recursion, and add them to the
  [backend feature matrix](../backend-feature-matrix.md).
- Rewrite the 13 range loops in `asteroids.lm` as `for`. Its headless draw log for a fixed script
  must be byte for byte what it was before.
- Move this plan to `docs/done/`.
- As built: the [cheatsheet](../language-cheatsheet.md) has them too. In the game, most of the 13 loops
  went into the function that called them, so nine helpers that only counted are gone. The asteroids are
  moved over a slice, as in the example under [Why](#why). What is drawn is walked by index, since
  `Vector.slice` needs a writable lens. The other six loops are still recursive.
