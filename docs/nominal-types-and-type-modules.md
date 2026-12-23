# Design exploration: nominal types, associated items and type modules

Status: phases 1–9 built, including opaque types, builtin type modules, receiver method calls
and explicit method constraints (updated 2026-12-03). The
[union plan](plans/one-kind-of-union-plan.md) was completed on 2026-11-29, with nominal record
field access added afterwards. [Mutual recursion](done/type-inference.md#mutual-recursion) was built
after it, and then [`impl` blocks](done/type-inference.md#impl-blocks) with
[constants](done/type-inference.md#constants), by the [`impl` blocks plan](done/impl-blocks-plan.md).
The current language rules are in [type inference](done/type-inference.md#nominal-types).

This design follows [the module system investigation](module-system-options.md) and takes up its
design 4, "type modules in the style of Roc".

Implemented:

- `type Name := ...` declares a nominal type over any closed backing type. `type Name = ...`
  stays an alias. The old `type Name { ... }` declaration has been removed.
- Recursion goes through nominal types only, with unchanged type parameters. Within a file,
  types and functions may recur through each other. Structural types and aliases stay finite.
- Qualified construction and patterns, contextual bare tags and records, the `Option` prelude
  default, wrapper lenses and nominal record fields are built.
- A match on a union-backed type must cover every case. A `...rest` arm binds a structural union
  of the remaining cases; a plain catch-all keeps the nominal type.
- `List` and `Option` are nominal. Tags belong to their type, rather than a global constructor table.

- Members go in a separate `impl Name { ... }` item, in the same scope as the type, before or
  after it. There is one per type, and none for an alias, a builtin, a prelude type or a type from
  another scope. Members see each other by plain name, and an `impl` may declare types with their
  own `impl` blocks. In dual mode, constants may be members or sit at the top of a file; pure mode
  has no constants.

Also implemented:

- Mutual recursion is allowed within a module. Import cycles are not.
- An opaque type is spelled `type opaque Name := ...`.

The [remaining decisions](#decisions-to-make) retain the original design discussion. Opaque types,
imports, receiver method calls and explicit `where` clauses are implemented.
Blocks marked `laminar` in the
[`impl` section](#impl-blocks-and-associated-items) are run by `test/impl.test.ts`. Statements
marked **ran** record checks from the original 2026-11-28 exploration (commit `3797e47` plus
uncommitted changes); they are historical evidence, not fresh checks. Where a later change has
made one out of date, the text says so.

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
- **Nominal types are built.** They wrap any closed backing type, including structural unions,
  records and scalars. They replace declared unions.
- **The completed [union plan](plans/one-kind-of-union-plan.md) avoids recursive structural types.** Recursion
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
reference as read on 2026-11-28. See [confidence](#sources-and-confidence).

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

Laminar has aliases, transparent nominal types and opaque nominal types:

| Today | Meaning |
| --- | --- |
| `type Name = T` | Alias, expanded where used. |
| `type Name := T` | A new type with backing type `T`. |
| `type linear Name := T` | A nominal type with linear ownership. |
| `type opaque Name := T` | A nominal type whose representation is private to its defining file. |
| `type linear opaque Name := T` | A linear nominal type with the same representation boundary. |

Tags are scoped to their nominal type. `Shape.Circle(1)` identifies `Shape`; bare `Circle(1)`
needs an expected type or remains structural. Two nominal types and a structural union may share
the same tag. The old declaration syntax and global constructor table are gone.

### Syntax

`:=` declares a nominal type, with any type on the right. `=` stays an alias, so **no existing alias
changes meaning**. Implemented forms include:

```
type Bytes = Vector(Int)                       // alias, unchanged
type UserId := Int                             // nominal
type linear Conn := {fd: Int}                  // linear nominal
type Color := [Red, Green, Custom(Int, Int)]   // replaces `type Color { ... }`
type Tree(a) := [Leaf, Node(Tree(a), a, Tree(a))]
type Point := {x: Float, y: Float}
```

Long `[...]` backing types can span lines. Type names start with a capital letter.

Opaque types are implemented. The forms are `type opaque Token := String` and
`type linear opaque Conn := {fd: Int}`. Roc spells an opaque type `Token :: Str`; Laminar uses
`opaque` because `::` already introduces a signature.

Aliases remain useful where any value of the same shape should be accepted. Two places need them:
named error sets, used as `={ParseError}>`, and named dependency records, merged as
`={Http, Clock}>`.

### Building and matching

| Backing | Build | Match |
| --- | --- | --- |
| tag union | `Color.Red` | `Color.Red ->` |
| record | `Point.{x: 1.0, y: 2.0}` | `Point.{x, y}` |
| anything else | `UserId.(7)` | `UserId.(n)` |

These forms are implemented. A nominal value has its own type, distinct from the backing type;
construction and matching instantiate that backing type. Wrappers lower as one-case unions, so
`UserId.(7)` prints as `UserId(7)`. Union-backed types retain their declared case order.

### When is a bare form nominal?

The implemented rule uses an expected type that is **already known**: from a signature, a
constructor's backing type, a parameter of an already checked function, or the value being matched.
Within a match, **any** arm with a qualified pattern supplies the nominal type at that position,
so other arms may be bare. Nested positions are judged separately, and different qualified types
at one position are an error. A tree function therefore needs no signature:

```
fn total(t) {
    match t {
        Tree.Leaf -> 0
        Node(l, n, r) -> total(l) + n + total(r)
    }
}
```

The checker looks at all patterns before checking the arms. Signatures now seed parameter and
result types **before** a body is checked; the finished body is still checked against the signature.

Elsewhere, checking order matters: `[Color.Red, Green]` is a list of `Color`, while
`[Green, Color.Red]` is a type error. Only a tag or record literal written at that place can become
nominal. A variable that already holds a structural value does not convert, and the mismatch
suggests the qualified form. Bare scalars never wrap implicitly.

One exception keeps `Option` convenient: without context, bare `Some` and `None` mean `Option`,
in expressions and patterns. An expected nominal or structural type, or a qualified match arm,
comes first. Thrown values stay structural, including `throw None`. The defaults are fixed by the
prelude; declaring a type does not change other bare tags. See the
[prelude rule](plans/one-kind-of-union-plan.md#the-prelude-default-for-some-and-none).

### Nominal records

Nominal record fields are implemented. If the type is **known to be a nominal record** at the
access, `p.x` reads its field, `p.x := 2.0` assigns it, and `~p.x` lenses it. Nested field paths
can pass through both nominal and structural records. Otherwise `p.x` infers a structural record:

```
type Point := {x: Float, y: Float}
fn get(p) { p.x }              // infers a structural record parameter
get(Point.{x: 1.0, y: 2.0})    // type error
```

Give `get` a signature accepting `Point` to make the field access nominal.

A field keeps its declared type with the type's arguments filled in. It may be moved out and
refilled, but its type cannot change through a field assignment. While a field is empty the value
cannot be used whole. A borrowed field must be refilled before its lens ends or anything throws
that would leave it empty. Assigning over the whole value drops what remains first; it may also
change the nominal type's arguments.

Spreading or updating a nominal record unwraps it: `{...p, x = 2.0}` gives a structural record.
`Point.{...p, x = 2.0}` wraps it again. Field access still requires a place, such as a variable or
field path. Method chains such as `a.f().g()` need a different path.

See [fields](done/type-inference.md#fields) for the ownership rules and representation details. This
support landed after the union plan's seven phases.

### Lenses

- A nominal type over anything but a multi-case union wraps exactly one thing. A lens through the
  wrapper, `UserId.(~n)`, is replaceable. A borrowed match may change the payload's type where
  that changes the nominal type's arguments.
- A nominal type over a union has no lens rules of its own kind. Matching unwraps it, so the
  structural rules apply, except where they exist only because the cases are not all known. A
  nominal type's cases are known. The
  [union plan](plans/one-kind-of-union-plan.md#what-a-nominal-type-inherits-from-its-backing-type) lists
  each behavior and how it differs from the former declared unions.
- Nominal record fields are places, so `~p.x` works.

These rules are implemented. Matches, `let` bindings and lens patterns must cover every case;
`...rest` on a union-backed value gives a structural remainder, and a plain catch-all keeps the
nominal type. This covers what the earlier union plan's `newtype` was for.

### Opaque

Opaque types are implemented. The boundary is the **defining module file**, including private
helpers and sibling or nested `impl` members. Importers can use the whole value and its public
operations, but cannot construct it, match its representation, use constructor/field lenses,
project or move fields, spread/update records, or extract a structural union remainder.
Whole-value patterns and catch-alls remain legal under ordinary ownership rules. An opaque
backing can mention private types; public signatures and visible type arguments cannot.

Automatic results and assertion messages redact opaque nodes recursively as `<Token>` or
`<Ast.Token>`, including in the defining file. Same public names are deterministically numbered
without printing file identities. Redaction happens before caught assertion messages become
strings. Explicit public reveal operations can intentionally return backing data. This adds no
`Display` instance and does not conceal compiler layouts or host ABI memory.

`linear opaque` closes the destructuring escape route for linear resources in dual mode.
Importers must transfer the whole value or consume it through a public operation; borrowing it
whole is allowed. Existing copying, dropping, closure and exception cleanup rules still apply.
Pure mode retains its existing ownership policy.

The [completed opaque types plan](done/opaque-types-plan.md) records the implementation and
cross-backend gate. See the [language rules](done/type-inference.md#opaque-types) for syntax,
equality and reporting details.

### Properties: equality, copying and dropping

Laminar derives `Comparable`, `Copyable` and `Droppable` from a type's backing type. The
transparent and opaque columns below are implemented.

| | Transparent nominal | Opaque |
| --- | --- | --- |
| `Droppable` | derived, unless `linear` | derived, unless `linear` |
| `Copyable` | derived, unless `linear` | derived, unless `linear` |
| `Comparable` (`==`) | derived | **only if it asks** |
| `Display` | no, as now for unions | no |

This departs from Roc, where even a transparent nominal type must ask for `is_eq`. Laminar derived
equality for declared unions, and nominal types retain that behavior. For an opaque
type, structural equality can expose or mislead: two sets with the same members may be stored
differently. A line `derive eq` in its own `impl` block requests structural equality. The same contract applies
inside its defining file. Impossible, duplicate or unsupported requests are diagnosed.

Derived properties of a transparent type are part of its interface: adding a function field takes
equality away from every user. That is accepted today too.

### Parameters and recursion

- Parameters are implemented: `type Pair(a, b) := (a, b)`.
- Nominal types may refer to themselves and to each other. Structural types and aliases stay
  finite.
- As in Roc, a recursive reference must pass the type parameters unchanged. Laminar specializes
  the whole program and rejects changing-specialization recursion, so a type that grows its
  arguments could not be compiled anyway.
- Backing types are resolved at the declaration and must be closed: open union, record and throws
  rows are rejected. A type parameter may stand for a whole row. A bare `=>` needs nothing.

### Errors and dependencies stay structural

Throws rows are union rows, and nominal values cannot be thrown. A thrown value is a structural
tag, though its payload may be nominal. A named set of errors stays an alias: `type ParseError = [Empty, NotADigit(String)]`.

Dependency names have the clash described in the
[earlier investigation](module-system-options.md#what-makes-this-harder). Type modules offer a
natural home for declared names, such as a `need` member in `impl Log`. That deserves its own design
and is not covered here.

## `impl` blocks and associated items

**Built**, as of 2026-12-01: see [`impl` blocks](done/type-inference.md#impl-blocks) and
[constants](done/type-inference.md#constants) for the exact rules, and the
[plan](done/impl-blocks-plan.md#results) for what was done and what differs from it. The
discussion below gives the reasons. Method calls are built. Opaque types are built. [Type modules](done/type-inference.md#type-modules-and-imports) are built.

### The shape

```laminar
// laminar: dual
type Point := {x: Float, y: Float}

impl Point {
    const origin = Point.{x: 0.0, y: 0.0}

    add :: (Point, Point) => Point
    fn add(a, b) {
        let Point.{x, y} = a
        let Point.{x: x2, y: y2} = b
        Point.{x: (x + x2), y: (y + y2)}
    }

    fn shifted(p) { add(p, Point.{x: 1.0, y: 1.0}) }

    type Bounds := {low: Point, high: Point}

    impl Bounds {
        width :: (Point.Bounds) => Float
        fn width(b) {
            let Point.Bounds.{low: Point.{x: low, y: _}, high: Point.{x: high, y: _}} = b
            distance(low, high)
        }
    }
}

distance :: (Float, Float) => Float
fn distance(low, high) { high - low }

Point.Bounds.width(Point.Bounds.{low: Point.origin, high: Point.shifted(Point.origin)})
```

This example shows scoping.

Allowed in an `impl`: signatures, functions, constants, type declarations of all kinds, and `impl`
items for those types. Not allowed: expressions and tests. The grammar takes expressions and
unnamed functions there, so that the checker can refuse them by a code that a `rejects` block can
name (`impl-item`). A test there is a syntax error.

Compared with Roc's attached `.{ }` block:

- The type's definition reads on its own.
- Members are not tied to the end of a type expression, which could be long.
- It avoids a lexing problem: after a record type, `.{` lexes differently with and without a line
  break before it (**ran**).
- It is familiar from Rust.
- A type and its members can drift apart in a file, so the rules below say where an `impl` may be.

### Rules for `impl`

| Question | Rule (built) | Why |
| --- | --- | --- |
| Where may it be? | In the same scope as its `type`: both at top level, or both in the same `impl`. Either may come first. | Only the declaring module can add methods, so there is [only one `T.m`](#generic-code-and-where). One rule covers nesting. |
| Several for one type? | One at first. | The members are all in one place. Allowing more later breaks nothing. |
| For an alias, a builtin, a prelude type or a type from another scope? | An error. An imported type will be the same. | An alias is not a type of its own, and foreign types cannot be extended. |
| How are type parameters written? | `impl Stack`, with parameters named in each signature, as now. | A header such as `impl Stack(a)` would need a rule for how `a` scopes over members, and whether they share it. |
| May it declare types? | Yes. | Nested types are how a type module exports [more than one type](#rules-to-settle). Rust does not allow this, so it may surprise. |

`impl` only has meaning at the start of an item, so like `test` it is not a reserved word. The same
goes for `const`.

### Scoping

Inside an `impl`, names resolve from the inside out: locals, then members of this `impl`, then members
of enclosing ones, then the file's top level, then builtins (and later imports). Order within a
block does not matter. Outside, a member is `Point.add`.

This keeps Roc's rule that a member is visible by its plain name. Rust instead requires
`Self::add` or `Point::add`, so readers who know Rust may expect to write `Point.add` here. That
works too, and plain names are shorter.

Roc warns when a member shadows an outer name. Laminar has no warnings, so it must choose:

- A member that has the name of a **module top-level** definition is an error. In the example, a
  member called `distance` would silently capture the call. The same goes for the name of a member
  of an enclosing `impl`.
- A member may take the name of a builtin. `Stack.size` and `List.map` have to be possible. A
  top-level `fn print` is still `duplicate-definition`, so this is an allowance of its own. A
  nested **type** may not take a builtin's name, or `List` or `Option`.

### Constants

Laminar had no top-level value bindings: `let x = 1` alone is a syntax error. Associated values
needed a new feature, `const`, which works at module top level too, **in dual mode only**: a
constant is a value that every read shares, and pure mode has no shared values. In pure mode a
`const` is the error `pure-constant`, at the declaration, in the root file or in an imported one.

A constant is an expression with no effects or dependencies, such as literal data, a call of
a function, or other constants (see [computed constants](done/computed-consts.md)); strict
checking also refuses one that lets an error escape.

- It has no effects or needs, so there is **no initialization order**. It is computed once, while
  compiling.
- A use is a shared value, so it can be read any number of times and a copy is made with `dup`.
- It cannot be linear.
- A constant cannot depend on itself.
- A constant such as an empty list can be generic, since it is a plain value. Roc generalizes only
  functions, so this is a departure.

In pure mode a computed value is written as a function: `fn table() { ... }`, read as `table()`.

### Visibility

Every member is public to whoever can see the type. A private helper is a top-level definition
outside any `impl`. It can see opaque representations, but it will not be callable as
a method. Roc has the same shape. If private methods turn out to matter, a modifier can be added
later.

## Method calls

The implementation sequence and validation gates are in the
[completed method calls plan](done/method-calls-plan.md). Current rules are in
[receiver inference](done/type-inference.md#receiver-method-calls); the discussion below records
the original alternatives.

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

The parser preserves the parenthesized field form. Declaring a function member with the same
name as a backing record field is an error, with both source locations.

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

**Built**, as of 2026-12-03: [current rules](done/type-inference.md#explicit-method-constraints) and
[completed plan](done/where-clauses-plan.md). Generic method calls state their requirements:

```
join :: (List(a)) => String where [a.to_str : (a) => String]
```

- A constraint states a whole Laminar function type, including who owns each parameter, what it
  throws and what it needs. That is the information the checker lacks in option B, so an
  **explicit** clause is much easier than an inferred one.
- It uses the signature seeding already implemented by the union plan.
- It fits specialization: each instance finds `T.to_str` for its concrete `a` and calls it
  directly. It adds no run-time dictionaries. The typed IR records selected evidence;
  specialization removes constraints and evidence before backend lowering.
- It gives the usual use of associated types for free. In
  `where [c.get : (c, Int) => item]`, the method that is found determines `item`.
- Because only a type's own module defines its methods, there is at most one `T.to_str`. No
  coherence or orphan rules are needed.

### Builtins and operators

**Built**, as of 2026-12-02: [builtin reference](builtin-modules.md) and
[completed plan](done/builtins-as-type-modules-plan.md). Compiler-provided type interfaces give
natives qualified members: `size` became `Vector.size`, and the moved global source names have
been removed. The interfaces are implicit in every file and preserve native identities,
signatures and target support. `List` and `Option` keep their existing prelude declarations;
user code cannot extend builtin/prelude types. Physical builtin import paths remain future work.

Keep operators built in. `+` stays arithmetic on `Int` and `Float`, and `==` stays structural. A
user-written `is_eq` or `plus` would need operators to resolve through methods, with rules for what
`==` may consume and throw. Nothing else here depends on it.

## Type modules

**Built**, as of 2026-12-01: see [current language rules](done/type-inference.md#type-modules-and-imports),
[CLI and loading APIs](compiler.md#multi-file-programs), and the
[completed plan](done/type-modules-plan.md). The examples below also explore future opacity.

### The rule

A file whose name starts with a capital, such as `Stack.lm`, is a **type module**. It must declare a
top-level nominal type `Stack`. That type and the members in its `impl` are the module's whole
interface. Every other top-level item is private.

```
// laminar: dual
// Stack.lm (dual mode, since `empty` is a constant)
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
  a valid empty backing type. Its nominal form is built, with no runtime constructor or value;
  empty `match` remains refused with `empty-case`.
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

**Built** for the top level of a file: see [type inference](done/type-inference.md#mutual-recursion) for
the rules and limits, and the [implementation plan](plans/mutual-recursion-plan.md) for what was
done. The discussion below is the original design outline, and describes the code as it was then.

### What the programmer sees

Within a module, every type and every top-level or associated definition can see all the others,
in any order. This is proposed; definitions currently follow source order. Top-level
**expressions** in a program will still run in order. These examples need mutual recursion:

```
fn even(n) { if n == 0 then true else odd(n - 1) }     // Unbound name odd
fn odd(n) { if n == 0 then false else even(n - 1) }

type A := [AEnd, MkA(B)]                            // Unknown type B
type B := [MkB(A)]
```

The global constructor table and `constructor-declared-after-use` were already removed by the
union plan. Mutual recursion still needs type and value names to be available before their bodies.

### Types

The steps are to collect every type name with its parameter count and `linear` and `opaque` flags,
then check the bodies.

| Concern | State today (from the code) |
| --- | --- |
| Equality | Derived properties already use a fixed point over nominal backing types. |
| Linearity | Declared, not inferred. All flags must be collected before the `linear-field` check. |
| Boxing | Nominal records and other wrappers already lower as one-case unions, using the same boxing rules as union-backed types. |
| Alias cycles | Expansion must terminate, so reject a cycle that does not pass through a nominal type. |
| Parameters | Check the unchanged-arguments rule across the whole group. |

The original exploration accepted a type with no finite value (**ran**); its current spelling is
`type Loop := [L(Loop)]`. Mutual recursion makes such mistakes easier to write across two declarations. Rejecting them is a separate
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
([`infer.ts`](../src/frontend/infer.ts), [`check.ts`](../src/frontend/check.ts)). Each must become a fact about a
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

The [union plan](plans/one-kind-of-union-plan.md) is built. There is now **one kind of union, the
structural one**. Former declared unions are nominal types that **wrap** structural unions. There is no separate nominal union construct, and `:=` works the
same way over a record or a scalar.

What changed is recursion:

| | Earlier version of the plan | Now |
| --- | --- | --- |
| Recursive data | recursive structural types and aliases | nominal types only |
| Solver | relaxed occurs check, cycle-safe traversals, unification of cyclic types | none of these |
| Typed IR | a table of recursive types with canonical IDs | nominal types use the former declared-union representation |
| New nominal construct | `newtype`, one constructor | `:=` over any backing type |
| An accidental self-reference | may infer a recursive type and fail later | stays `infinite-type` |
| `fn total(t)` on a tree, no signature | works with bare tags | works with one qualified pattern |
| Recursive data without a declaration | possible | not possible |

The plan records the differences from former declared unions, including exhaustive matches and
structural `...rest` remainders. Its migration gate passed: only `unions.lm` needed qualified names
among the examples that declared types (three names), and no example needed a new match arm or
signature. See the [migration record](plans/one-kind-of-union-plan.md#migration-record).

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
of a group with an earlier one, so mutual recursion changed the rule: the **group** holding the
last item must fail, and the others check. See [type inference](done/type-inference.md#mutual-recursion).

## Phases

Phases 1 to 9 are complete; sizes below record the original estimates.

| # | Phase | Status | Size | Needs |
| --- | --- | --- | --- | --- |
| 1 | **Signatures reach the body.** | built | medium | nothing |
| 2 | **Nominal types**: any closed backing type, qualified construction and patterns, contextual bare forms, nominal records. Declared unions removed. | built | large | 1 |
| 3 | **Mutual recursion**: types, then values. | built | medium | nothing, ordered after 2 by choice |
| 4 | **`impl` blocks and constants**, with qualified calls only. | built | medium | 2, 3 |
| 5 | **Type modules**: loading, scopes, unique identity, file names in diagnostics. | built | medium to large | 4 |
| 6 | **Opaque types.** | built | medium | 5 |
| 7 | **Builtins as type modules.** | built | medium, plus migration | 5 |
| 8 | **Method calls** on receivers of known type, not through lenses. | built | medium | 4 |
| 9 | **Explicit `where` clauses.** | built | large | 8 |

Phase 3 was delivered by the [mutual recursion plan](plans/mutual-recursion-plan.md), and phase 4
by the [`impl` blocks plan](done/impl-blocks-plan.md#results). Phase 5 was delivered by the
[type modules plan](done/type-modules-plan.md), including CLI/compiler loading, source-aware tests,
root host exports and cross-backend execution.
Phase 6 was delivered by the [opaque types plan](done/opaque-types-plan.md), including equality
opt-in, representation access restrictions and recursive automatic-output redaction.
Phase 7 was delivered by the [builtin type modules plan](done/builtins-as-type-modules-plan.md),
using phase 5's scopes without depending on opacity.
Phase 8 was delivered by the [receiver method calls plan](done/method-calls-plan.md), with
ordinary direct-call lowering and shared module execution gates.
Phase 9 was delivered by the [explicit where clauses plan](done/where-clauses-plan.md), with
written method requirements, member evidence and direct specialized calls.

Phases 1 and 2 were delivered by the [union plan](plans/one-kind-of-union-plan.md#phases),
including its seven steps and the nominal record field support added afterwards. The union plan's
phase 3 bare-rule gate passed before migration.

Mutual recursion came before `impl` blocks, whose members refer to each other in any order.
Building nominal types before it avoided implementing it for the old declared-union
representation, and let the migration gate test the bare-tag rule before more was built on it.

Opaque types come right after modules because they mean nothing before them. After phase 6 there is
a complete module system without any method syntax.

## Decisions to make

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Recursion through nominal types only, replacing recursive structural types? | **Built:** yes, through the union plan. |
| 2 | How is an opaque type spelled? | **Decided:** `type opaque N := T`. |
| 3 | When is a bare tag or record nominal? | **Built:** when the expected type is already known, or another arm is qualified. |
| 4 | Equality on nominal types? | **Built:** derived if transparent; `derive eq` opt-in if opaque. |
| 5 | Where is the opaque boundary? | **Built:** the defining module file. |
| 6 | Associated constants? | **Built:** dual mode only. Computed once at compile time and shared by every read, also at top level. |
| 7 | A member shadowing a module definition? | **Built:** an error. Shadowing a builtin is allowed. |
| 8 | Method calls at all, at first? | **Built:** known nominal receivers select visible members. |
| 9 | When they come: unknown receiver? | A field, as now. |
| 10 | When they come: lens receivers? | Qualified call only. |
| 11 | Which definitions does `.name(` depend on? | Every member of that name in the module. |
| 12 | One `impl` per type, in the type's own scope? | **Built:** yes. More can be allowed later. |
| 13 | Plain member names inside an `impl`? | **Built:** yes, unlike Rust. |
| 14 | The empty-type idiom for namespaces, or a keyword? | Start with the idiom. |

Decision 3 was tested by the union plan's [gate](plans/one-kind-of-union-plan.md#gate-after-phase-3)
and migration. The remaining choices concern the unimplemented phases.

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

**Laminar.** The implemented nominal rules above follow the completed
[union plan](plans/one-kind-of-union-plan.md), its gate and migration record, and the current
[type inference documentation](done/type-inference.md#nominal-types), including
[nominal record fields](done/type-inference.md#fields). This documentation update did not rerun the
compiler tests.

Historical parsing and checking claims marked **ran** used `readLines`, `grammar.parse` and
`checkSource` in the original exploration. For what was run when `impl` blocks and constants were
built, see the [plan's results](done/impl-blocks-plan.md#results). The method and module
analysis, and the original discussion of mutual recursion, is design work, not implementation
evidence; its backend assessments and sizes still need verification when those phases are built.
