# Plan: one kind of union

Status: built on 2026-11-29, in one commit for each phase, with
[field access on nominal records](#wrappers-over-other-types) added afterwards. The current
behavior is described
in [type inference](../type-inference.md#nominal-types); the text below is the plan as it was,
with what was found while building it. It follows
[structural unions](../done/polymorphic-unions-plan.md) and
[checked exceptions](../done/exceptions-plan.md). It implements the nominal types of the
[nominal types design](../nominal-types-and-type-modules.md). The [decisions](#decisions) are all made.
This plan comes **before** the design's later phases, including mutual recursion.

This revision replaces recursive structural types with nominal types that wrap structural ones. An
earlier version made every cycle through a union legal, and added a one-constructor `newtype`.

## What we are building

There is **one kind of union**, the structural one. A declared union stops being a second kind. It
becomes a **nominal type wrapping a structural union**.

```
type Color := [Red, Green]                     // a nominal type wrapping a union
type Tree := [Leaf, Node(Tree, Int, Tree)]     // recursive, through its own name
type Point := {x: Float, y: Float}             // the same construct over a record
type UserId := Int                             // and over a scalar
type linear Conn := Int                        // linear

type Direction = [Up, Down]                    // alias: just the structural union
```

`:=` gives a new identity to a **backing type**. It works the same way whatever the backing type is.
There is no separate "nominal union" construct. Where this plan says **union-backed**, it means a
nominal type whose backing type, with aliases expanded, is a structural union. Every other nominal
type is a **wrapper** in the plain sense.

Recursion goes through nominal types only. Structural types and aliases stay finite.

```
fn total(t) {                      // (Tree) => Int, with no signature
    match t {
        Tree.Leaf -> 0
        Node(l, n, r) -> total(l) + n + total(r)
    }
}
```

The examples use proposed syntax. They have not been parsed or checked, including for ownership.

### What the wrapper is

For the checker, a nominal value has the type `Name(args)`, which is different from its backing
type. The checker looks at the backing type only where a value is built or taken apart:

- **Building** checks an expression against the backing type, with the type's parameters filled in,
  and gives `Name(args)`.
- **Matching** unwraps the scrutinee to its backing type, and the patterns match that.

Inside `Tree`'s backing type, each `Tree` is a reference by name. Nothing expands it until a value
is built or matched, so the solver never sees an infinite type.

The wrapper is a fact about types. It does not require anything extra in memory
(see [IR and backends](#ir-and-backends)).

## Where we start

Checked by running on the working tree (commit `dba0e33` plus uncommitted test changes), unless
marked "read".

### Declared and structural unions today

| | Declared | Structural |
| --- | --- | --- |
| A `match` missing a case | accepted, and traps | rejected |
| A `...rest` arm | `invalid-rest` | binds the narrower union |
| Recursion | through its own name | `infinite-type`. A recursive alias is `unknown-type`. |
| The same tag in two types | `duplicate-constructor` | allowed |
| Replacing the whole value through a one-case constructor lens | allowed (the one-case program checks) | (read) never |
| Changing a payload's type through a borrowed match | allowed, with a type parameter | rejected |
| `throw` | `throw-not-union` | allowed |
| A payload that is a closed structural union | allowed | n/a |

Also:

- (read) A declared union's constructors are schemes that return `con(Name, ...)`
  ([`typeDeclaration`](../../src/frontend/infer.ts)). The checker holds **no backing type**: there is no
  union type inside a declared union. This is the main thing that changes.
- (read) An alias is stored as syntax and expanded where it is used.
- (read) A structural constructor lens is never replaceable because, in the words of the code, its
  cases "are not all known here".
- A constructor alone fixes its type: `Circle(1)` means whatever type declares `Circle`.
- `type linear X = T` is `linear-alias`: only a declared union can be linear.
- (read) In dual mode, a declared payload's stated function kind converts what is stored in it. A
  structural case does not. The earlier version of this plan ran
  `Run(once () => Vector(Number))`, before `Number` became `Float`; it has not been rerun.
- (read) `List` and `Option` are declared unions built in by
  [`constructorTypes`](../../src/frontend/builtins.ts). Lists compile with `nil = 0` and `cons = 1`, and the C
  and Go result printers recognize a list by that order.
- (read) Layout boxing comes from
  [`deriveNominalLayoutDefinitions`](../../src/concrete-ir/layout-definitions.ts), which reads constructor imports
  and boxes any payload that mentions a nominal type.
- (read) Constructors are identified in the IR by tag alone, as `constructor/<Tag>`. One place in
  [`erase-unions.ts`](../../src/frontend/erase-unions.ts) finds a case by the end of that string.
- The earlier version counted about 110 declared union blocks in 37 files of tests and examples.
  That count has not been repeated.

## Semantics

### Declarations

- `type Name(params) := Type` declares a nominal type. `type Name(params) = Type` stays an alias.
- `type linear Name := Type` is linear, over any backing type. An alias still cannot be linear. A
  nominal type that holds a linear value must be declared linear, as `linear-field` requires now.
- A backing type may mention its own name, with its own parameters unchanged and in order. This is
  needed anyway: specialization rejects changing-specialization recursion.
- A backing type is resolved **at the declaration**, and stored as a type, not as syntax. An alias
  inside it means what it meant there.
- A backing type must be closed. An open union, record or throws row in it stays rejected, as in
  declared payloads now. A type parameter may stand for a whole one.
- A bare `=>` in a backing type means "needs nothing", as in a union declaration now.
- Mutual recursion between nominal types is [not in this plan](#not-in-this-plan). The checker's
  stored form must not rule it out: collect names and flags first, then check backing types.

### Building and matching

| Backing type | Build | Match |
| --- | --- | --- |
| union | `Color.Red` | `Color.Red` |
| record | `Point.{x: 1.0, y: 2.0}` | `Point.{x, y}` |
| anything else | `UserId.(7)` | `UserId.(n)` |

A tag is looked up **in the backing type**. So tags are no longer global: two nominal types may both
have a `Leaf`, and either may share a tag with a structural union. A tag the backing type lacks is
an error that lists the tags it has.

A type's parameters can change through a lens, as now: reading and writing use two separate
instances of the backing type.

### Bare tags and records (decided)

A bare tag or record is nominal where the expected type is **already known**, or where another arm of
the same `match` is qualified. Otherwise it is structural, except that `Some` and `None` default to
[`Option`](#the-prelude-default-for-some-and-none).

The expected type can come from a signature, from a backing type (so in `Tree.Node(Leaf, 1, Leaf)`
each `Leaf` is a `Tree`), from a parameter of an already checked function, or, for a pattern, from
the type of the value being matched.

- For the match rule, look at all of a match's patterns before checking any arm. Judge each nested
  position separately. Two different qualified types at one position are an error.
- "Already known" depends on the order in which the checker walks the program. In `[Color.Red, Blue]`
  the second element can be nominal. In `[Blue, Color.Red]` it may not be. Tests should pin down
  the order, and the documentation should state it.
- When a structural value meets a nominal type, the error should name the qualified form.

The rule applies to a tag or record **written at that place**. A variable that already has a
structural type does not convert:

```
let c = Red
paint(c)          // paint takes a Color: an error that suggests Color.Red
```

Roc does convert an inferred structural value. Laminar does not for now
([decision 6](#decisions)). Allowing it later would not break programs.

### The prelude default for `Some` and `None`

The meaning of a bare tag is chosen in this order:

1. **Context.** The expected type if it is already known, nominal or structural, or the type named by
   a qualified arm of the same `match`.
2. **Prelude default.** Otherwise a bare `Some` or `None` means `Option`.
3. **Structural.** Every other bare tag is a structural one.

```
fn first(xs) {                 // returns Option(a), with no signature
    match xs {
        [] -> None
        [x, ...rest] -> Some(x)
    }
}

type Mode := [None, Fast]

m :: () => Mode
fn m() { None }                // Mode.None: context comes first
```

- It applies to expressions and to patterns, as `Some` and `None` do today. A match whose only
  hint is a `None` arm is a match on an `Option`.
- It applies **when the checker reaches the tag**, and does not wait for later code. If the value
  meets another type afterwards, that is an error.
- So a structural union with a `Some` or `None` case needs context first. With no signature, a match
  with the arms `None` and `Many(n)` takes its value for an `Option` and rejects `Many`.
- **Thrown values stay structural.** In `throw None` the tag is structural, since a nominal value
  cannot be thrown.
- The list of defaults is fixed and belongs to the built-in prelude: `Some` and `None`. Importing a
  type adds nothing to it, so declaring a type never changes what a bare tag elsewhere means.
  Whether a later `Result` adds its tags is a separate decision.
- A default is not a reservation. Any nominal type may have a `Some` or `None` tag.
- Lists need no default, since list syntax already means `List`.

### What a nominal type inherits from its backing type

Matching unwraps to the backing type. So the default is that a union-backed type follows the
structural rules. It differs only where the reason for a structural rule does not apply, because the
checker **knows every case** from the declaration.

| Behavior | Union-backed type | Change from declared unions | Why |
| --- | --- | --- | --- |
| Missing `match` case | rejected | **yes** | The structural rule. |
| `...rest` | binds a **structural** union of the remaining cases | new | The structural rule, applied to the unwrapped value. |
| A plain catch-all `other` | keeps the nominal type | no | Nothing is unwrapped. |
| Replace the whole value through a constructor lens | allowed if the backing type has one case | no | All cases are known. |
| Borrowed match changes a payload's type | allowed where it changes the type's arguments | no | All cases are known, and the backing type says which argument each payload uses. |
| Function kinds in payloads | converted to the stated kind | no | The backing type states them. |
| Comparable, copyable, droppable | derived from the backing type | no | As now. |
| Linear | from the declaration | no | As now. |
| `throw` | rejected | no | Throws rows stay structural. |

The two lens rows keep today's behavior. The structural limits stay as they are for structural
unions. The missing-case and `...rest` rows are [decisions 3 and 4](#decisions).

An exhaustive match does what the structural rule already does for constructors: it covers tags, not
what they hold. `A(1)` alone still traps on `A(2)`.

### Wrappers over other types

- A wrapper has exactly one shape, so a lens through it, `UserId.(~n)`, is replaceable, and a
  borrowed match may change its payload's type where that changes the type's arguments.
- Equality and the other properties are derived from the backing type.
- On a type **known** to be a nominal record, `p.x` reads, assigns and lenses a field. On a value of
  unknown type, `p.x` infers a structural record, as now. So `fn get(p) { p.x }` needs a signature
  to accept a `Point`.
- An update such as `{...p, x = 2.0}` gives a structural record. Wrap it again to get a `Point`.

The last two points are about records and are not needed to replace declared unions. They can land
with phase 4 or after. **Built after phase 7.** Field paths gained one new step, from a wrapper
to what it holds ([fields](../type-inference.md#fields)). What that needed, beyond the step:

- While something under a wrapper is empty, the place needs a type with a hole in it, which its
  nominal type cannot say. The checker and the typed IR verifier give it a type of its own until
  every part is refilled.
- That type has no layout. So an assignment over a value partly moved out drops what is left
  where it is, before the new value goes in.
- A boxed payload keeps its box while it is apart, and the whole value is written back into it,
  so that an address into the box, such as a returned lens, stays good.
- A spread of a nominal value that is in no place yet takes it apart with a constructor pattern,
  which already knows that the value may be shared.

Two other representations were considered. Rewriting each access as a borrowed match cannot hold
a field moved out from one statement to the next. Storing a record wrapper as its record, with no
tag, cannot work for a recursive type: the box around the payload is what keeps its layout
finite, since a structural union inside it is stored by value.

### Structural unions

They do not change. They stay finite, with the same exhaustiveness, narrowing and borrowing rules.
Errors remain structural, and `type ParseError = [Empty, NotADigit(String)]` remains an alias. The
`infinite-type` message that suggests "declare it with `type`" should suggest `:=`.

### Signatures reach the body

This is now the first phase, since the bare rule depends on it. Before checking a body, seed the
definition's parameter and result types from its signature. Use the expected type where a tag or
record is built, so that the expected nominal type is found, and so that `fitKind` applies to
payloads. The check of the finished body against the signature stays as the real test.

`seedOwnership` and the needs and throws limits already push parts of a signature in early. This
generalizes them. It can change which error is reported, and probably improves the one for a match
that a signature disagrees with.

Without a signature, joining two function kinds in one structural case stays an error.

### `List` and `Option`

```
type List(a) := [nil, cons(a, List(a))]
type Option(a) := [Some(a), None]
```

- List syntax, `[]`, `[x, y]` and `[x, ...xs]`, always means `List`, in expressions and patterns.
- `nil` and `cons` stay lowercase and belong to `List`. No other type may have lowercase cases.
- Declared order is kept, so `nil = 0` and the result printers need no change.
- `Option` is nominal, like `List`, so that it can have an `impl` later. With the
  [prelude default](#the-prelude-default-for-some-and-none), `Some(x)` and `None` still identify it
  with no signature, as they do today.

## Type system design

**Type definitions.** Replace the union definition, a name and its parameters, with
`{params, backing, linear}`, where `backing` is a resolved type. Constructor schemes are no longer
a global table. They are derived from a union-backed definition when needed.

**Solver.** `con(Name, args)` unifies only with itself, as now. There is **no relaxed occurs check,
no cyclic types and no new unification rule**. Unwrapping is something inference does at a build or a
match, by instantiating the backing type, not something the unifier does.

**Predicates.** The summaries in `comparableUnions` and `linearUnions` stay, and read backing types
instead of constructor schemes. The fixed point must cover every nominal type, not only
union-backed ones.

**Closing matches.** `closeMatch` and `closeUnion` work on structural unions. For a union-backed
scrutinee, run the same coverage test against the known cases.

**Printing.** A nominal type prints as its name. No syntax for cyclic types is needed.

## IR and backends

The aim is that **the typed IR and the backends keep their present form** for union-backed types.

1. **Union-backed types** lower to what a declared union lowers to today: `con(Name, ...)`, with
   constructor imports derived from the backing type, in declared order. Layouts, boxing, printed
   results and host handle names should then stay as they are.
2. **Constructor identity** must become the pair of type and tag, for example
   `constructor/Color/Red`, since tags are no longer unique. Every place that takes the name apart
   needs checking: layouts, union erasure, both verifiers, the printers, C and Go name allocation,
   Zig and the legacy decomposition. This is likely the widest backend change.
3. **Wrappers** first lower to a one-case union whose tag is the type's name, so a value prints as
   `UserId(7)`. Dropping the tag from the layout is a later optimization.
4. **`...rest` on a union-backed type** converts from the nominal layout to a structural one. The
   existing `others` pattern converts between structural unions only. This is the one new
   conversion.
5. **Specialization** needs no new rule. Recursive types remain references by name.

The first two points are based on reading the code. Neither has been prototyped.

## Migration

| Today | Becomes |
| --- | --- |
| `type S { Circle(Float)\n Empty }` | `type S := [Circle(Float), Empty]` |
| `type Pair { Pair(Int, String) }` | `type Pair := (Int, String)`, built with `Pair.(1, "a")` |
| `type Meters { Meters(Float) }` | `type Meters := Float`, built with `Meters.(2.0)` |
| `type W { Wrapped(Int) }` | `type W := [Wrapped(Int)]` |
| `type linear Conn { Conn(Int) }` | `type linear Conn := Int` |
| `Circle(1.0)` where nothing says `S` | `S.Circle(1.0)` |
| a match with missing cases | add arms, or a catch-all that calls `panic` |

A one-case union whose tag is the type's name becomes a wrapper (rows 2, 3 and 5). Otherwise a
value would be written `Meters.Meters(2.0)`.

**One trap:** after `type Meters := Float`, a leftover `Meters(2.0)` is not an error by itself. It
is a structural tag called `Meters`. It fails only where it meets the nominal type. Make that
mismatch say `Meters.(2.0)`, and search for leftovers when migrating.

`List(a)` printers and `Option` results should not change. Every example must print the same output
before and after.

## Phases

Each phase ends with its targeted tests passing (`bun test <files>`, not the whole suite),
`bunx tsc --noEmit`, and a commit. Declared unions keep working until phase 7. While both exist,
they keep today's rules, and the new rules apply only to `:=` types.

1. **Signatures reach the body.** Including the function-kind cases. Useful by itself.
2. **Union-backed types, qualified only.** The `:=` grammar, with `linear`, and a check that long
   `[...]` types can span lines. Stored backing types,
   qualified construction and patterns, tags per type, recursion, predicates, constructor identity
   in the IR, and every backend. Exhaustiveness as in the table above.
3. **The bare rule.** Expected types, the qualified-arm rule, and the prelude default, which
   `Option` starts to use when it migrates in phase 6.
   **Gate:** rewrite the examples on a branch. Count the qualified names needed and read the new
   error messages. If the result is not acceptable, revisit the bare rule before migrating
   everything. [Passed](#gate-after-phase-3).
4. **Wrappers over other types:** `.(x)` and `.{...}`, replaceable lenses, borrowed retyping,
   channels of jobs, owned lenses on a linear wrapper, and nominal record fields.
5. **`...rest` on union-backed types,** with its layout conversion.
6. **Migrate.** `List`, `Option`, examples and tests. Record how many matches needed new arms and
   how many definitions needed signatures.
7. **Remove declared unions:** the `type Name { A B }` grammar, `constructorTypes`, the global
   constructor table, `duplicate-constructor` and `constructor-declared-after-use`, and any IR
   paths left unused. Update the docs.

### Gate after phase 3

Run on copies of the examples with every declared union rewritten with `:=`.

- Of the examples that declare types, only `unions.lm` needed qualified names: **3**, one pattern
  and two constructions. Its signature-free functions over a tree are what needs them.
- The other six (`snake`, `tic-tac-toe`, `guess-my-number` and the servers) needed **none**,
  because their signatures already say what is expected.
- The three likely mistakes (a function with no signature that matches only bare tags, a bare arm
  ahead of a qualified one, and a structural variable passed where a nominal type is expected) each
  give an error that names the qualified form.
- Type names written in lowercase had to be capitalized: `direction.Up` would read as a field.

### Migration record

- **Examples:** no match needed a new arm and no definition needed a signature. Eight files
  changed: their declarations, the servers' `Conn.(...)`, and three qualified names in
  `unions.lm`. All ten that can run print what they printed before, and the checked-in C and Go
  still compile.
- **Tests:** no signature was added; where context was missing, a name was qualified. Most
  declared unions needed no other change. The matches that needed new arms or a new type:
  - every `let [h, ...rest] = ~xs` and `lens [h, ...t] <- x` in the borrowed and temporary-lens
    samples, which now use a one-case type;
  - the tests of a runtime trap on a missing constructor, which now miss by a literal;
  - four definitions in the two older `.lm` corpora, which are recorded as rejected.
- **What can no longer be written:** a `let`, a lens pattern or a lens-returning `match` that
  takes only some cases of a `List`. The first two can be a `match` with a `panic` arm. A
  lens-returning match cannot, since a `panic` arm is not a lens: it can return an `Option`
  that holds the lens instead, which the caller matches.
- **A bare constructor with no context is now a structural tag,** so a linear value built that
  way is not linear. Several linear tests silently checked until their constructors were
  qualified.
- **Found on the way:** the Go backend loses a write through a lens returned from a one-case
  union stored by value. It did so with `type Row(a, b) { Row(a, b) }` before this work too.
- Constructor patterns in lens parameters, `fn f(~Row.Row(h, t))`, did not parse; they do now.

## Acceptance tests

- A function over a recursive nominal type infers its type from one qualified pattern, with no
  signature, in both modes, on every backend.
- A structural or alias cycle is still rejected. A recursive nominal type that changes its
  parameters is rejected.
- Two nominal types with a shared tag compile and run on every backend, next to a structural union
  with the same tag.
- Bare tags work from a signature, a backing type, a known parameter and a qualified arm. Without
  any of these they stay structural. A structural variable passed to a nominal parameter is an error
  that names the qualified form.
- With no context, `Some` and `None` give an `Option` in expressions and patterns. A signature or a
  qualified arm naming another type wins, as does an expected structural type. `throw None` throws a
  structural value. Other bare tags stay structural.
- A union-backed match that misses a case is rejected. A catch-all keeps the nominal type, and
  `...rest` gives a structural union.
- One-case lens replacement and payload retyping behave as they do for declared unions today.
- A linear value deep in a recursive nominal type is rejected wherever the whole value is copied or
  dropped. A recursive type holding a function is not comparable.
- `type linear N := T` rejects every program that `type linear` rejected in the existing tests.
- An alias used in a backing type keeps its meaning wherever the nominal type is used.
- Recursive values leave no live allocations, including after a throw and after narrowing.
- Layouts of former declared unions with several cases are unchanged.
- Every example gives the same output before and after migration.

## Decisions

All are decided.

| # | Question | Answer |
| --- | --- | --- |
| 1 | One union construct, with nominal types wrapping structural ones? | Yes. |
| 2 | Recursion through nominal types only, declared with `:=`? | Yes. `=` stays an alias. |
| 3 | Must a match on a union-backed type be exhaustive? | Yes, the structural rule. This changes behavior for programs that rely on the trap. |
| 4 | `...rest` on a union-backed type? | It binds a structural union of the remaining cases. |
| 5 | When is a bare tag or record nominal? | Where the expected type is already known, or another arm is qualified. |
| 6 | Does a structural **variable** convert to a nominal type? | Not for now. |
| 7 | Is `Option` nominal or an alias? | Nominal. |
| 8 | Keep both lens behaviors of declared unions for union-backed types? | Yes, since all cases are known. |
| 9 | One-case unions named like their type become wrappers? | Yes. |
| 10 | What does a bare `Some` or `None` mean with no context? | `Option`, from the prelude. Context comes first, and thrown values stay structural. |

## Not in this plan

- `impl` blocks, constants, opaque types, modules and method calls. See the
  [design](../nominal-types-and-type-modules.md#phases).
- **Mutual recursion** of types or values. It is decided for the language, and comes after this
  plan. Declared unions do not have it today, so nothing is lost meanwhile. Do not build the two at
  the same time: both change core parts of inference and the typed IR verifier.
- Recursive structural types, subtyping, throwing a nominal value, and a way to declare that a union
  is open to later extension.
- A warning for likely misspelled tags behind catch-alls.
- Removing the tag from a wrapper's layout.

## Risks

- **The bare rule may be hard to predict,** since it depends on checking order. The phase 3 gate
  exists to find out.
- **Seeding signatures may change errors** across the existing tests.
- **Constructor identity reaches every backend** and both verifiers. A place that still looks a case
  up by tag alone would pick the wrong type only when two types share a tag, so tests need shared
  tags everywhere.
- **Two sets of rules coexist** from phase 2 to phase 7, which makes the checker harder to change in
  the meantime.
- **Existing programs get longer** where they relied on a constructor fixing its type.

The earlier version's main risks, unification that might not terminate, cyclic types in every
traversal, and a canonical form for recursive types in the IR, no longer apply.
