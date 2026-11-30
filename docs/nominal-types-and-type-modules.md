# Design exploration: nominal types, associated items and type modules

Status: exploration (2026-11-28). Nothing here is built, and only a few things are decided. It follows
[the module system investigation](module-system-options.md) and takes up its design 4, "type
modules in the style of Roc".

Already decided:

- Mutual recursion, for types and for values, is allowed within a module.
- Import cycles are not allowed.
- A nominal type is declared with `type Name := ...`. `type Name = ...` stays an alias.
- Its members go in a separate top-level `impl Name { ... }` item, not in a `.{ }` block attached
  to the type.
- An opaque type is spelled `type opaque Name := ...`.
- An `impl` is in the same scope as its type, before or after it. There is one per type for now,
  and none for an alias, a builtin or an imported type.
- Members of an `impl` see each other by plain name.
- An `impl` may declare types, which may have their own `impl`.
- Recursion goes through nominal types only. There are no recursive structural types.
- A bare tag or record is nominal where the expected type is already known, or where another arm of
  the same match is qualified. With neither, a bare `Some` or `None` is an `Option`
  ([the prelude default](plans/one-kind-of-union-plan.md#the-prelude-default-for-some-and-none)).
- An `impl` member may not take the name of a module top-level definition. It may take a builtin's.
- The [union plan's decisions](plans/one-kind-of-union-plan.md#decisions), among them: a match on a
  union-backed type must cover every case, and `Option` is nominal.
- The union plan comes first. Mutual recursion follows it.

Everything else here, including the [remaining decisions](#decisions-to-make), is still open.

Statements marked **ran** were checked against the working tree (commit `3797e47` plus
uncommitted changes). Laminar examples of new features are **proposed syntax**. None of them has
been parsed or checked.

## Contents

1. [Summary](#summary)
2. [How Roc does it](#how-roc-does-it)
3. [Nominal types in Laminar](#nominal-types-in-laminar)
4. [`impl` blocks and associated items](#impl-blocks-and-associated-items)
5. [Method calls](#method-calls)
6. [Type modules](#type-modules)
7. [Mutual recursion](#mutual-recursion)
8. [What this changes in other plans](#what-this-changes-in-other-plans)
9. [Phases](#phases)
10. [Decisions to make](#decisions-to-make)
11. [Sources and confidence](#sources-and-confidence)

## Summary

- **It fits better than I said before.** I earlier sized this design as large and a weaker fit,
  because Laminar's data is mostly structural. Roc's data is too: records and tags stay structural,
  and nominal types sit on top.
- **Nominal types generalize what Laminar has.** A declared union is a nominal type whose backing
  type is a union. The proposal lets the backing be any type.
- **It replaces the hardest part of [one kind of union](plans/one-kind-of-union-plan.md).** Recursion
  goes through nominal types only, as in Roc. So Laminar needs no recursive structural types, which
  removes that plan's main risk: unification that may not terminate.
- **`impl` blocks and type modules are mostly name resolution.** They need little from the type
  system.
- **Method calls (`x.m()`) are the hard part.** Laminar tracks ownership while it infers, so it
  must know a method's signature at the call. `~` and `.` also compete for the same syntax. Method
  calls can come last, and everything else works without them.
- **Mutual recursion is independent of all this**, except that method calls hide dependencies. Most
  of the backend work looks done already. The risk is in the checker, where several facts about a
  recursive function are worked out one definition at a time.

## How Roc does it

Roc is being rewritten and its documentation may change. This section describes the language
reference as of today. See [confidence](#sources-and-confidence).

### Three kinds of type declaration

| Roc | Meaning |
| --- | --- |
| `Bytes : List(U8)` | Alias. The same type as its target. Cannot be recursive. |
| `UserId := U64` | Nominal. A new type. Its backing type is visible everywhere. |
| `Token :: Str` | Opaque nominal. Outside its module, nobody can build it from the backing value, take it apart or see the backing type. |

The backing type can be anything: a number, a record, a tuple or a tag union.

### Building and matching

A value is built by qualifying with the type's name: `Distance.(26)`, `Point.{ x: 1, y: 2 }`,
`Color.Red`. Patterns use the same forms.

Where the expected type is already known to be nominal, the bare form works for records and tags:
`Red` where a `Color` is expected. This applies to a value whose structural type was **inferred**.
A value whose structural type was written in an annotation does not convert. Numbers and strings
never wrap implicitly, although a type can opt into literals with `from_numeral` or `from_quote`.

### Associated items

A nominal type may be followed by a `.{ }` block of functions, constants and nested types. Inside
the block, a member's plain name means that member, whatever the declaration order, and shadowing
an outer name this way is a warning. A function member may call itself. A constant may not refer to
itself. Outside, a member is `Type.member`. Nested types chain: `Geometry.Rectangle`.

"Associated types" here means **nested types**. It does not mean Rust's associated types, which are
types that a trait implementation chooses.

### Static dispatch

`value.method(a)` means `Type.method(value, a)`, where `Type` is the value's static type. Methods
are the functions in a nominal type's block. Generic code states what it needs with `where`:

```
join : List(a) -> Str where [a.to_str : a -> Str]
```

A function without an annotation gets its `where` clause inferred. There are no interfaces to
implement: a type satisfies a constraint by having a method of that name and type. Operators are
methods (`==` is `is_eq`, `+` is `plus`). Structural types derive `is_eq`, hashing and encoding when
their parts support them. A nominal type must opt in, with `is_eq : _`, or write its own.

I found nothing that lets a module add methods to a type declared elsewhere.

### Type modules

A file such as `Url.roc` must declare a nominal type `Url`. That type and its associated items are
what the file exports, and every other top-level definition is private. A module that is only a
namespace declares an empty type, as in `Math :: [].{ ... }`. Import cycles are not allowed.
Mutually recursive types must live in one module, usually nested in such a namespace.

### What is attractive about it

One idea, the nominal type with its members, does the work of four: new types, abstract types,
namespaces and methods. Laminar can keep that while writing the members in an `impl` item. Visibility needs no keyword. And since only a type's own module can give it
methods, two libraries can never disagree about what `x.to_str()` means. This is the coherence that
trait systems get from orphan rules, here with no rules to learn.

## Nominal types in Laminar

### What exists today

Laminar has two of Roc's three kinds already, in part:

| Today | Roc equivalent |
| --- | --- |
| `type Name = T`, expanded where used | alias |
| `type Name { A(T)\n B }` | `:=` with a tag union backing |
| nothing | `:=` with any other backing |
| nothing | `::` |

Also today:

- A declared constructor fixes its type. `Circle(1)` alone means `Shape`.
- Constructor names are global to the program.
- A capitalized name that nothing declares is a structural tag.
- A one-constructor declared union gives a replaceable constructor lens, and a borrowed match on it
  may change the payload's type.

### Syntax

`:=` declares a nominal type, with any type on the right. `=` stays an alias, so **no existing alias
changes meaning**. Modifiers follow `type`, as `type linear` does now:

```
type Bytes = Vector(Int)                       // alias, unchanged
type UserId := Int                             // nominal
type opaque Token := String                    // opaque nominal
type linear opaque Conn := {fd: Int}           // linear and opaque
type Color := [Red, Green, Custom(Int, Int)]   // replaces `type Color { ... }`
type Tree(a) := [Leaf, Node(Tree(a), a, Tree(a))]
type Point := {x: Float, y: Float}
```

`type Color := [Red, Green]` already lexes (**ran**). Only the grammar rejects it. Long unions need
`[...]` to span lines, which the union plan notes is unchecked.

The leading `type` matters. Without it, `Color := [Red, Green]` parses today as assignment to the
constructor lens `Color` (**ran**).

Roc spells an opaque type `Token :: Str`. Laminar uses `type opaque Token := String` instead: in
Laminar `::` introduces a signature, and a word is easier to tell apart from `:=` than a second
operator.

Aliases remain useful where any value of the same shape should be accepted. Two places need them:
named error sets, used as `={ParseError}>`, and named dependency records, merged as
`={Http, Clock}>`.

### Building and matching

| Backing | Build | Match | Today |
| --- | --- | --- | --- |
| tag union | `Color.Red` | `Color.Red ->` | The expression lexes and parses as a field of the tag `Color`. The pattern fails with `Expected an operator` (**ran**). |
| record | `Point.{x: 1.0, y: 2.0}` | `Point.{x, y}` | Lexes. The grammar rejects it (**ran**). |
| anything else | `UserId.(7)` | `UserId.(n)` | Lexes. The grammar rejects it with `bad suffix` (**ran**). |

None of these has a meaning today, so they can be added without changing existing programs. A
capitalized head followed by `.` always names a type or a type module.

### When is a bare form nominal?

This is the first real design choice. Today `Circle(1)` determines `Shape`. Under Roc's rule a bare
`Circle(1)` is a structural tag unless something already says `Shape`.

| Option | Rule | For | Against |
| --- | --- | --- | --- |
| A. Always qualify | `Shape.Circle(1)` | Simple. Types never depend on the order of inference. | Verbose, above all in matches. |
| B. Known expected type | Bare is nominal where the checker **already** knows it expects `Shape`: from a signature, a constructor's payload, a parameter of a known function, or the type of a match's value. | Covers most uses. No new kind of constraint. | "Already" depends on the order the checker walks in. Moving an expression can break a program. |
| C. Flexible literals | A structural literal stays able to become any nominal type with a matching backing, until something fixes it. | Closest to Roc. | A new constraint in the solver. A generic function that returns a literal needs a qualified type, "this union or any nominal type over it". |
| D. Unique tag | If exactly one visible nominal type has the tag, a bare tag means it. | Closest to today. | Declaring a type changes what structural tags elsewhere mean. This is today's `constructor-declared-after-use` problem. |

**Decided: B**, with one addition: within a match, **any** arm with a qualified pattern gives the
type of the matched value, and the other arms may then be bare. So tree functions still need no
signature:

```
fn total(t) {
    match t {
        Tree.Leaf -> 0
        Node(l, n, r) -> total(l) + n + total(r)
    }
}
```

The checker would have to look at all of a match's patterns before checking any arm. B needs
signatures to be applied **before** a body is checked. Today only parts of a signature are, and the
[union plan](plans/one-kind-of-union-plan.md#signatures-reach-the-body) already schedules the rest.

One exception keeps `Option` convenient: with no context, a bare `Some` or `None` is an `Option`.
This is not option D. The list is fixed by the built-in prelude, so declaring a type changes
nothing elsewhere. The
[union plan](plans/one-kind-of-union-plan.md#the-prelude-default-for-some-and-none) has the rules.

When a bare tag has already become structural and then meets a nominal type, the error should say
so and suggest `Shape.Circle`.

### Nominal records

Field access is where nominal records need care. On a value of unknown type, `r.x` makes `r` a
structural record, and passing a nominal value there fails:

```
type P {
    P({x: Int})
}
fn get(p) { p.x }
get(P({x: 1}))        // Cannot unify {x: a, ...b} with P
```

(**ran**, with today's nearest equivalent). The rule would be:

- If the type is **known to be a nominal record** at the access, `p.x` reads its field. Reading,
  assigning with `p.x := 2.0` and lensing all work as on a structural record.
- Otherwise `p.x` infers a structural record, as now.

So `fn get(p) { p.x }` needs a signature to accept a `Point`. Roc's records have the same split
between structural and nominal, though I did not confirm how it infers this case.

An update such as `{...p, x = 2.0}` should give a structural record. Writing
`Point.{...p, x = 2.0}` wraps it again, with the shape checked.

Today a field can be taken only from a variable or from another field (`field-target`, read from
`fieldPlace` in [`infer.ts`](../src/infer.ts)). That stays true for fields. Method calls need a
different path, since `a.f().g()` is the point of them.

### Lenses

- A nominal type over anything but a multi-case union wraps exactly one thing. A lens through the
  wrapper, `UserId.(~n)`, is replaceable, and a borrowed match may change the payload's type, as
  with a one-constructor union today.
- A nominal type over a union has no lens rules of its own kind. Matching unwraps it, so the
  structural rules apply, except where they exist only because the cases are not all known. A
  nominal type's cases are known. The
  [union plan](plans/one-kind-of-union-plan.md#what-a-nominal-type-inherits-from-its-backing-type) lists
  each behavior and how it differs from today's declared unions.
- Nominal record fields are places, so `~p.x` works.

This covers what the union plan's `newtype` was for.

### Opaque

Outside the module that declares it, an opaque type must hide:

- construction and every pattern, owned or borrowed;
- constructor lenses, field access and field lenses;
- its representation in printed values, including the entry's result and the planned
  `assertEqual`, which could print `<Conn>`.

I would follow Roc in making the boundary the **module**, not the type's members. Helpers elsewhere
in the file, including the other types of a mutually recursive set, can then see inside. With `impl`
as a separate item, this is also the least surprising rule.

The payoff is with linear types. Today any code can discard a linear value by matching it
([shown in the earlier investigation](module-system-options.md#what-makes-this-harder)). With
`linear opaque`, only the module can:

```
// Conn.lm
type linear opaque Conn := {fd: Int}

impl Conn {
    open :: (Int) => mut Conn
    fn open(port) { Conn.{fd: listen(port)} }

    close :: (mut Conn) => ()
    fn close(mut conn) {
        let Conn.{fd} = conn
        closeHandle(fd)
    }
}
```

Every caller of `Conn.open` now has to reach `Conn.close`, or hand the connection to something
that will. The checker already enforces the rest.

### Properties: equality, copying and dropping

Laminar derives `Comparable`, `Copyable` and `Droppable` from a type's structure.

| | Transparent nominal | Opaque |
| --- | --- | --- |
| `Droppable` | derived, unless `linear` | derived, unless `linear` |
| `Copyable` | derived, unless `linear` | derived, unless `linear` |
| `Comparable` (`==`) | derived | **only if it asks** |
| `Display` | no, as now for unions | no |

This departs from Roc, where even a transparent nominal type must ask for `is_eq`. Laminar derives
equality for declared unions today, so deriving it keeps existing programs working. For an opaque
type, structural equality can expose or mislead: two sets with the same members may be stored
differently. A possible spelling for asking is a line `derive eq` in the `impl` block.

Derived properties of a transparent type are part of its interface: adding a function field takes
equality away from every user. That is accepted today too.

### Parameters and recursion

- Parameters work as they do for declared unions: `type Pair(a, b) := (a, b)`.
- Nominal types may be recursive and mutually recursive. Aliases may not form a cycle unless it
  passes through a nominal type.
- As in Roc, a recursive reference must pass the type parameters unchanged. Laminar specializes
  the whole program and rejects changing-specialization recursion, so a type that grows its
  arguments could not be compiled anyway.
- An open row in a backing type stays rejected, as `open-union-in-union` and
  `open-record-in-union` are now.

### Errors and dependencies stay structural

Throws rows are union rows, and today a declared union cannot be thrown (`throw-not-union`, from the
union plan's notes). Leave it so. A thrown value is a structural tag, though its payload may be
nominal. A named set of errors stays an alias: `type ParseError = [Empty, NotADigit(String)]`.

Dependency names have the clash described in the
[earlier investigation](module-system-options.md#what-makes-this-harder). Type modules offer a
natural home for declared names, such as a `need` member in `impl Log`. That deserves its own design
and is not covered here.

## `impl` blocks and associated items

### The shape

```
type Point := {x: Float, y: Float}

impl Point {
    const origin = Point.{x: 0.0, y: 0.0}

    add :: (Point, Point) => Point
    fn add(a, b) { Point.{x: a.x + b.x, y: a.y + b.y} }

    fn shifted(p) { add(p, Point.{x: 1.0, y: 1.0}) }

    type Bounds := {low: Point, high: Point}

    impl Bounds {
        fn contains(b, p) { inside(b.low.x, b.high.x, p.x) }
    }
}

fn inside(low, high, v) { low <= v && v <= high }
```

This example shows scoping, and is not checked for ownership. In pure mode in particular, reading
two fields of one value twice would need `!`.

Allowed in an `impl`: signatures, functions, constants, type declarations of all kinds, and `impl`
items for those types. Not allowed: expressions and tests. An `impl` with members of these kinds
lexes as one item, and only the grammar rejects it (**ran**).

Compared with Roc's attached `.{ }` block:

- The type's definition reads on its own.
- Members are not tied to the end of a type expression, which could be long.
- It avoids a lexing problem: after a record type, `.{` lexes differently with and without a line
  break before it (**ran**).
- It is familiar from Rust.
- A type and its members can drift apart in a file, so the rules below say where an `impl` may be.

### Rules for `impl`

| Question | Rule (decided) | Why |
| --- | --- | --- |
| Where may it be? | In the same scope as its `type`: both at top level, or both in the same `impl`. Either may come first. | Only the declaring module can add methods, so there is [only one `T.m`](#generic-code-and-where). One rule covers nesting. |
| Several for one type? | One at first. | The members are all in one place. Allowing more later breaks nothing. |
| For an alias, a builtin or an imported type? | An error. | An alias is not a type of its own, and foreign types cannot be extended. |
| How are type parameters written? | `impl Stack`, with parameters named in each signature, as now. | A header such as `impl Stack(a)` would need a rule for how `a` scopes over members, and whether they share it. |
| May it declare types? | Yes. | Nested types are how a type module exports [more than one type](#rules-to-settle). Rust does not allow this, so it may surprise. |

`impl` only has meaning at the start of an item, so like `test` it need not be a reserved word.

### Scoping

Inside an `impl`, names resolve from the inside out: locals, then members of this `impl`, then members
of enclosing ones, then the module's top level, then imports and builtins. Order within a block
does not matter. Outside, a member is `Point.add`.

This keeps Roc's rule that a member is visible by its plain name. Rust instead requires
`Self::add` or `Point::add`, so readers who know Rust may expect to write `Point.add` here. That
works too, and plain names are shorter.

Roc warns when a member shadows an outer name. Laminar has no warnings, so it must choose.
**Decided:**

- A member that has the name of a **module top-level** definition is an error. In the example, a
  member called `inside` would silently capture the call.
- A member may take the name of a builtin. `Stack.size` and `List.map` have to be possible. Today a
  top-level `fn print` is `duplicate-definition` (**ran**), so this is a new allowance.

### Constants

Laminar has no top-level value bindings: `let x = 1` alone is a syntax error. Associated values
need a new feature, and it should apply at module top level too.

I recommend that a constant be **literal data**: numbers, strings, booleans, tuples, records,
vectors, constructors and other constants. No calls and no operators at first.

- It has no effects, needs, throws or traps, so there is **no initialization order**.
- Each use makes a fresh copy. This fits affine values in pure mode: using a constant twice is not a
  use after move.
- It cannot be linear.
- A constant cannot depend on itself.
- A constant such as an empty list can be generic, since it is a plain value. Roc generalizes only
  functions, so this is a departure.

The simplest implementation turns each constant into a hidden function with no parameters and a
call at each use, which needs nothing new in the backends. Evaluating at compile time can come
later.

A computed value is written as a function: `fn table() { ... }`.

### Visibility

Every member is public to whoever can see the type. A private helper is a top-level definition
outside any `impl`. It can see opaque representations, but it cannot be called as a method. Roc has
the same shape. If private methods turn out to matter, a modifier can be added later.

## Method calls

`x.m(a)` means `T.m(x, a)`, where `T` is the nominal type of `x`. It is shorthand: every method can
also be called by its qualified name. So the rest of this design can ship first, and method calls
can be judged by how much `Type.member(x)` hurts in real code.

### Field or method?

`.name(` already means "read a field and call it". `m.run(2)` on a record works today, and so does
`m.bump(~x)` (**ran**).

| Receiver | `x.m(a)` means |
| --- | --- |
| a structural record | call the function in field `m`, as now |
| a nominal type | call the method `T.m` |
| a nominal record with a function field `m` | the method. Call the field as `(x.m)(a)`. |

The last form needs the parser to keep the parentheses, which I have not checked. Declaring a
method with the same name as a field should be an error, so that one name never has two meanings.

### When the receiver's type is unknown

`fn f(r) { r.get() }` is accepted today and infers that `r` is a record with a function field
(**ran**).

| Option | Rule | For | Against |
| --- | --- | --- | --- |
| A. Known now, or a field | A method only if the type is known when the checker reaches the call. | No change to existing programs. Small. | Order matters. A missing signature shows up as a confusing record mismatch. |
| B. Resolve at the end of the definition | Keep the call pending until the type is known. | Order matters much less. | Hard here: see below. |
| C. Inferred `where` | Like Roc: an unresolved call becomes a constraint on the function. | Generic code with no annotations. | The largest. `fn f(r) { r.get() }` changes meaning, or becomes ambiguous with records. |

**Why B is harder in Laminar than in most languages.** The checker does more than infer types. As it
walks a body it tracks which values have been moved, which lenses are open and what a throw could
leave behind. At a call it needs to know, for each parameter, whether the callee borrows, takes
ownership or takes a lens, and what the callee may throw. Some checks are already deferred, but
waiting for the whole **signature** of a callee is a bigger step. I have not shown that it cannot
work.

I recommend **A**, with the error for a failed record unification naming the method it might have
meant. C can be considered later through explicit clauses.

### How is the receiver passed?

This is specific to Laminar, and Roc offers no guidance. Laminar makes lens passing visible. Passing
`x` to a `~c` parameter without the `~` is `mode-mismatch` (**ran**).

| First parameter | `x.m()` | Concern |
| --- | --- | --- |
| plain, reads | pass `x` | None. |
| `mut`, takes ownership | move `x` | None: passing to a `mut` parameter already moves without a marker. In pure mode every plain pass consumes. |
| `~`, a lens | ? | Where does the `~` go? |

For a lens receiver:

| Spelling | For | Against |
| --- | --- | --- |
| `c.bump()`, lens taken from the signature | Short. Like Rust's automatic borrowing. | Hides mutation, which Laminar otherwise shows. |
| `~c.bump()` | Reads well. | **Taken.** A `~` term covers the whole expression: it means the lens that the call returns, as in `~fst(~x)`. |
| `c.~bump()` | Visible and unambiguous. `.~` lexes as one operator (**ran**). | New syntax, and unusual to read. |
| No dot form: `Counter.bump(~c)` | Nothing to design. Already says what happens. | No method syntax for the methods that change things. |

I recommend starting with the last: a method whose first parameter is a lens must be called by its
qualified name. Add `c.~bump()` if that proves tiresome. A method that **returns** a lens is
unaffected, and `~p.first()` can mean the lens it returns.

### Generic code and `where`

Without constraints, `x.m()` works only on a concrete type. A later step would allow:

```
join :: (List(a)) => String where [a.to_str : (a) => String]
```

- A constraint states a whole Laminar function type, including who owns each parameter, what it
  throws and what it needs. That is the information the checker lacks in option B, so an
  **explicit** clause is much easier than an inferred one.
- It requires signatures to be applied before bodies.
- It fits specialization: each instance finds `T.to_str` for its concrete `a` and calls it
  directly. It adds no run-time dictionaries. Specialization, the typed IR and its verifier would
  all need to know about the constraint.
- It gives the usual use of associated types for free. In
  `where [c.get : (c, Int) => item]`, the method that is found determines `item`.
- Because only a type's own module defines its methods, there is at most one `T.to_str`. No
  coherence or orphan rules are needed.

### Builtins and operators

`List`, `Vector`, `String`, `Int` and `Float` would need `impl` blocks of their own, as built-in type
modules, so that natives become members: `size` becomes `Vector.size`. This changes existing
programs and is the standard library step of the earlier investigation.

Keep operators built in. `+` stays arithmetic on `Int` and `Float`, and `==` stays structural. A
user-written `is_eq` or `plus` would need operators to resolve through methods, with rules for what
`==` may consume and throw. Nothing else here depends on it.

## Type modules

### The rule

A file whose name starts with a capital, such as `Stack.lm`, is a **type module**. It must declare a
top-level nominal type `Stack`. That type and the members in its `impl` are the module's whole
interface. Every other top-level item is private.

```
// Stack.lm
type opaque Stack(a) := List(a)

impl Stack {
    const empty = Stack.([])

    fn push(stack, item) {
        let Stack.(items) = stack
        Stack.([item, ...items])
    }

    fn pop(stack) {
        match stack {
            Stack.([]) -> None
            Stack.([item, ...rest]) -> Some((item, Stack.(rest)))
        }
    }

    fn of(items) { fill(empty, items) }
}

// private
fn fill(stack, items) {
    match items {
        [] -> stack
        [item, ...rest] -> fill(Stack.push(stack, item), rest)
    }
}

test "pop returns the last push" {
    ...
}
```

```
// main.lm
import collections/Stack

{
    let s = Stack.push(Stack.empty, 1)
    ...
}
```

`private` here is only a comment. Note that references cross the `impl` block's edge both ways: `of` calls
the private `fill`, which calls `Stack.push`. No order of the file would satisfy today's
define-before-use rule, so this needs the order independence of
[mutual recursion](#mutual-recursion). With method calls, `Stack.push(Stack.empty, 1)` could be
`Stack.empty.push(1)`.

### Other kinds of file

- **A namespace module** holds functions with no type of its own. It declares an empty type,
  `type Math := []`, and puts the functions in `impl Math`. No value of it can be made. `[]` is
  already a valid type (**ran**, as an alias).
- **A program** is a lowercase file such as `main.lm`. It may hold top-level expressions and cannot
  be imported. Every current single-file program stays valid.

### Importing

```
import collections/Stack                      // `Stack`
import collections/Stack as S                 // `S`
import ./Ast exposing [Expr, Stmt]            // nested types, unqualified
```

- An import names a type module. Directories are lowercase and only organize files.
- `exposing` lists members to use unqualified. There is no wildcard.
- The file name must match in case, exactly, even on a file system that ignores case, as macOS
  usually does. Otherwise a program could build on one machine and fail on another.

**A benefit over the Gleam-style design:** module names are capitalized and values are not, so
`Stack.push` can never be confused with a field of a local called `stack`. The earlier
investigation needed a rule about locals shadowing modules. This needs none.

Capitals also mean constructors and tags. There is no clash: `Stack` alone is a tag, and `Stack.`
followed by anything is a qualified name. A field of a tag has no meaning today.

### Rules to settle

- **A public signature may not mention a private type.** Otherwise a caller holds a value it cannot
  name or use. I did not find Roc's rule.
- **A member's signature may use a private alias**, which is expanded in the interface. As the
  earlier investigation found, aliases must be resolved in their own module.
- **Tests** are top-level items of a module and see everything in it. Tests in another file see only
  the interface.
- **Mutually recursive public types** share a module. One can be the module's type, or both can be
  declared inside the `impl` of a namespace:

```
// Ast.lm
type Ast := []

impl Ast {
    type Expr := [Num(Int), Add(Expr, Expr), Block(List(Stmt))]
    type Stmt := [Bind(String, Expr), Print(Expr)]
}
```

Users then write `Ast.Expr`, or import with `exposing`.

### Costs of this style

- One top-level public type per file. Libraries of related types become nested namespaces, with
  deeper names and more indentation.
- The public functions and any further public types are indented inside an `impl`.
- A function-only module needs the empty-type idiom, which looks like a workaround. A keyword such
  as `module Math { ... }` could replace it without changing any meaning.
- File names are tied to type names, so renaming a type renames a file.

### Compared with `pub`

| | `pub` / `pub opaque` | Type modules |
| --- | --- | --- |
| What is exported | marked per item | the type and whatever is in its `impl` |
| Several public types | direct | nested |
| Method syntax later | needs a rule for which functions belong to which type | built in |
| Confusing a module with a local | needs a rule | cannot happen |
| Private items | the default | everything else |

## Mutual recursion

### What the programmer sees

Within a module, every type and every top-level or associated definition can see all the others,
in any order. Top-level **expressions** in a program still run in order. Today both of these fail
(**ran**):

```
fn even(n) { if n == 0 then true else odd(n - 1) }     // Unbound name odd
fn odd(n) { if n == 0 then false else even(n - 1) }

type A {
    AEnd
    MkA(B)                                             // Unknown type B
}
type B {
    MkB(A)
}
```

Declaring everything first also removes `constructor-declared-after-use` within a module.

### Types

The steps are to collect every type name with its parameter count and `linear` and `opaque` flags,
then check the bodies.

| Concern | State today (from the code) |
| --- | --- |
| Equality | `comparableUnions` already iterates to a fixed point over all declared unions. |
| Linearity | Declared, not inferred. All flags must be collected before the `linear-field` check. |
| Boxing | A payload that mentions any nominal type is boxed, so every cycle through a union payload is. A nominal record or tuple must go through the same rule, for example as a one-case union. |
| Alias cycles | Expansion must terminate, so reject a cycle that does not pass through a nominal type. |
| Parameters | Check the unchanged-arguments rule across the whole group. |

A type with no finite value, such as `type Loop { L(Loop) }`, is accepted today (**ran**). Mutual
recursion makes such mistakes easier to write across two declarations. Rejecting them is a separate
choice, and not required.

### Values

The standard method:

1. Build the graph of which definitions refer to which.
2. Split it into strongly connected components, the groups of mutually recursive definitions.
3. Check the groups, dependencies first.
4. Within a group, give every member one unknown type, check every body, then generalize them all.

Inside a group, calls are therefore not polymorphic, as self-calls are not today. Generalizing
per group, and not over the whole module, keeps everything else polymorphic.

A member with a complete signature could be left out of the graph's edges: callers can use the
signature without checking the body first. That makes groups smaller. It needs signatures to be
trusted before bodies, and should be a later refinement.

### What the checker does for self-recursion

This is the main risk. Several facts are handled for **the** definition being checked
([`infer.ts`](../src/infer.ts), [`check.ts`](../src/check.ts)). Each must become a fact about a
group. The list comes from reading the code and may be incomplete.

| Today | For a group |
| --- | --- |
| The name is bound to one unknown type. | Bind every member before checking any body. |
| `seedOwnership` gives a self-call its parameter ownership from the syntax, where owned lenses are involved. Otherwise an unknown callee **borrows**. | Seed every member first. Check whether "unknown means borrows" still gives the right answer when `f` calls a `g` that is not yet checked and takes ownership. |
| `selfThrows` and `limit` stand for what a self-call throws and needs. | One row of each per member, all open until the group is done. |
| Cleanup at throw points and open rows are settled after the body (`resolveHazards`, `closeOwnThrows`). | Settle after **all** bodies. |
| `caughtAroundSelf` and `loopedErrors` explain errors caused by `try` around a self-call. | A call of any member counts. |
| `dropRequirements` finds `Droppable` bounds from one body, after checking it. | **Soundness trap.** If `g` drops a generic value that `f` passed it, `f` needs the bound too. `f` never instantiates a finished scheme of `g`, so nothing copies the bound across. It needs a fixed point over the group. |
| `callsOnce` records parameters that may be called only once. | Likely the same fixed point. |
| A self-call is recorded with no type arguments, and the verifier has a special case for it. | Calls between members need their type arguments, filled in after generalization. A type variable of `g` that does not appear in `f`'s type has to be accounted for in `f`. |
| A definition is published only if it checks. | Publish a whole group or none of it. |

Recursion under `inject` already fails for a function with no declared needs. Expect the same for a
group, and extend the diagnostic.

### IR and backends

| Part | Reading of the code |
| --- | --- |
| Typed IR verifier | It registers each definition just before verifying it, so a use may refer only to itself or earlier ones. It needs to register all signatures first, and to apply its self-reference rule to a group. |
| Specialization | An instance is cached before its body is walked, so mutual calls at the same types should end. At changing types it reports `changing-specialization-recursion`, as it should. |
| Reference evaluator | Definitions are looked up by ID when called, so order should not matter. |
| C and Go | Go allows any order. The C backend prints prototypes. |
| Representation inference | It has an approximation loop for recursive members. |
| Concrete lowering | Reports `Recursive callable ABI needs an explicit recursive signature` in some cases. Mutual recursion may reach this in new ways. |

None of this has been run with mutually recursive input, because the checker cannot produce it yet.
Test lens-returning and closure-returning pairs on every backend.

### Method calls hide dependencies

The graph in step 1 is built before types are known. But which definition `x.size()` refers to
depends on the type of `x`:

```
type Tree := [Leaf, Node(Forest)]
type Forest := [Empty, Cons(Tree, Forest)]

impl Tree {
    fn size(t) { ... Node(f) -> f.size() ... }
}
impl Forest {
    fn size(f) { ... Cons(t, rest) -> t.size() + rest.size() ... }
}
```

| Option | For | Against |
| --- | --- | --- |
| Assume `.size(` may mean **any** member called `size` in this module. | Simple, and never misses an edge. | Groups can be larger than needed, which costs polymorphism. A record field call with the same name adds an edge too. |
| Require a signature on any method called with `.` in its own module. | Exact. | An annotation burden with a reason that is hard to explain. |
| Check on demand: on reaching `x.size()`, check the target first, and restart as a group if that loops. | Exact, with no annotations. | The checker was not built to pause or restart. |

I recommend the first. Once signatures can cut edges, adding one gives back the lost polymorphism.
Calls to other modules are not affected, because those are already checked. This is one more
reason to build method calls after mutual recursion.

## What this changes in other plans

### One kind of union

The [union plan](plans/one-kind-of-union-plan.md) has been revised to match this design. Its main idea
stays: there is **one kind of union, the structural one**. A declared union becomes a nominal type
that **wraps** a structural union. There is no separate nominal union construct, and `:=` works the
same way over a record or a scalar.

What changed is recursion:

| | Earlier version of the plan | Now |
| --- | --- | --- |
| Recursive data | recursive structural types and aliases | nominal types only |
| Solver | relaxed occurs check, cycle-safe traversals, unification of cyclic types | none of these |
| Typed IR | a table of recursive types with canonical IDs | nominal types lower as declared unions do now |
| New nominal construct | `newtype`, one constructor | `:=` over any backing type |
| An accidental self-reference | may infer a recursive type and fail later | stays `infinite-type` |
| `fn total(t)` on a tree, no signature | works with bare tags | works with one qualified pattern |
| Recursive data without a declaration | possible | not possible |

The plan also lists the places where wrapping a structural union behaves differently from today's
declared unions. The main one is that a `match` must cover every case.

### The module system investigation

If this design is adopted, it replaces that document's recommendation of `pub` and `pub opaque`,
its advice that a module qualifier be lowercase, and its assessment of design 4. Its rejection of
import cycles stands. So do its findings about loading, file names in diagnostics, unique type
identity, alias resolution, modes and packages. All of them are still needed.

Its point that cycle bans cost nothing "because there is no mutual recursion" no longer applies. The
ban now has a cost: mutually recursive definitions must share a file.

### The testing plan

[`rejects` blocks](done/testing-plan.md#rejects) are now built. In one, every item but the last must
check, and the last must fail. With order independence inside the block, the last item may be part
of a group with an earlier one. Mutual recursion needs to change the rule, for example to say that
every **group** without the last item checks.

## Phases

Each is useful by itself. Sizes are relative guesses.

| # | Phase | Size | Needs |
| --- | --- | --- | --- |
| 1 | **Signatures reach the body.** | medium | nothing |
| 2 | **Nominal types**: any backing type, qualified construction and patterns, the expected-type rule, nominal records. Move declared unions onto them. | large | 1 |
| 3 | **Mutual recursion**: types, then values. | medium | nothing, ordered after 2 by choice |
| 4 | **`impl` blocks and constants**, with qualified calls only. | medium | 2, 3 |
| 5 | **Type modules**: loading, scopes, unique identity, file names in diagnostics. | medium to large | 4 |
| 6 | **Opaque types.** | medium | 5 |
| 7 | **Builtins as type modules.** | medium, plus migration | 5 |
| 8 | **Method calls** on receivers of known type, not through lenses. | medium | 4 |
| 9 | **Explicit `where` clauses.** | large | 8 |

Phases 1 and 2 are the [union plan](plans/one-kind-of-union-plan.md#phases), which breaks them into seven
steps and has a checkpoint after its third. The other phases have only the outline here.

**Why nominal types come before mutual recursion:**

- Mutually recursive types built first would likely need support in declared unions, which the
  union plan then removes. Afterwards only aliases and nominal types need it.
- The bare-tag rule has the largest effect on how programs read, and the union plan's checkpoint
  tests it before more is built on it.
- Nothing blocks it. It only needs a type to refer to itself, as declared unions do now.

Mutual recursion must come before `impl` blocks, whose members refer to each other in any order. If
mutually recursive **functions** are needed sooner, that half does not depend on nominal types. It
should still not be built at the same time as the union plan, since both change core parts of
inference and the typed IR verifier. The union plan should collect type names before checking
backing types, so that mutual recursion is easy to add.

Opaque types come right after modules because they mean nothing before them. After phase 6 there is
a complete module system without any method syntax.

For mutual recursion, the tests I would write first are the traps: a bound that must cross from one
member to another, ownership between members in both orders, a throw while a lens is open in a
cycle, and pairs that return lenses and closures, on every backend.

## Decisions to make

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Recursion through nominal types only, replacing recursive structural types? | **Decided:** yes. The union plan is revised. |
| 2 | How is an opaque type spelled? | **Decided:** `type opaque N := T`. |
| 3 | When is a bare tag or record nominal? | **Decided:** when the expected type is already known, or another arm is qualified. |
| 4 | Equality on nominal types? | Derived if transparent. On request if opaque. |
| 5 | Where is the opaque boundary? | The module. |
| 6 | Associated constants? | Literal data, copied at each use, also at top level. |
| 7 | A member shadowing a module definition? | **Decided:** an error. Shadowing a builtin is allowed. |
| 8 | Method calls at all, at first? | No. Ship qualified calls and judge. |
| 9 | When they come: unknown receiver? | A field, as now. |
| 10 | When they come: lens receivers? | Qualified call only. |
| 11 | Which definitions does `.name(` depend on? | Every member of that name in the module. |
| 12 | One `impl` per type, in the type's own scope? | **Decided:** yes. More can be allowed later. |
| 13 | Plain member names inside an `impl`? | **Decided:** yes, unlike Rust. |
| 14 | The empty-type idiom for namespaces, or a keyword? | Start with the idiom. |

Decision 3 is the one that most affects how programs read. Converting `examples/` on paper would
show how often a qualified name is needed.

## Sources and confidence

**Roc.** Read on 2026-11-28 from the language reference sources:
[types](https://raw.githubusercontent.com/roc-lang/roc/main/docs/langref/types.md),
[static dispatch](https://raw.githubusercontent.com/roc-lang/roc/main/docs/langref/static-dispatch.md),
[modules](https://raw.githubusercontent.com/roc-lang/roc/main/docs/langref/modules.md),
[operators](https://raw.githubusercontent.com/roc-lang/roc/main/docs/langref/operators.md),
[records](https://raw.githubusercontent.com/roc-lang/roc/main/docs/langref/records.md),
[tag unions](https://raw.githubusercontent.com/roc-lang/roc/main/docs/langref/tag-unions.md),
[pattern matching](https://raw.githubusercontent.com/roc-lang/roc/main/docs/langref/pattern-matching.md)
and the
[new compiler tutorial](https://github.com/roc-lang/roc/blob/main/docs/mini-tutorial-new-compiler.md).

- These were read through a fetching tool that mostly summarized. The Roc forms shown here are
  short fragments and have not been run on a Roc compiler. Check exact syntax at the source.
- Not found: what happens when a field and a method share a name, so the `(x.m)(a)` form above is a
  proposal for Laminar; whether foreign types can be extended (nothing showed a way); the rule for
  private types in public signatures; and how `==` on an opaque type behaves from outside.
- Whether the documentation matches the nightly compiler was not checked.

**Laminar.** Parsing and checking claims marked **ran** were run with `readLines`,
`grammar.parse` and `checkSource`. Claims about the verifier, specialization, evaluator, backends,
boxing, predicates and self-recursion come from reading the code. Nothing was built or prototyped,
and sizes are estimates.
