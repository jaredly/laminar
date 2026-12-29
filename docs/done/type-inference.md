# AST type inference

`src/frontend/check.ts` provides the checked compiler boundary. Inference runs on `ast.Linear` before `linearToExpr` produces IR. Existing low-level decomposition and evaluator APIs remain available for unchecked experiments.

```ts
import { Checker, checkFile } from '../src/frontend/check.ts';
import { printType } from '../src/frontend/types.ts';

// `ast` is a parsed Linear; `file` is a parsed File.
const checker = new Checker();
const checked = checker.check(ast);
console.log(printType(checked.type));
const ir = checker.lower(checked);

// For a named function, check, lower, then publish its scheme:
const definition = checker.define(namedFunction, optionalDeclaration);

// Check all file items before lowering any of them:
const compiled = checkFile(file);
```

`Checker.check` returns the inferred type, exported scheme, finalized occurrence types, immutable binding records, and a frozen, identified AST snapshot. The original caller-owned AST remains untouched. `types` and `bindings` use objects from the checked snapshot as keys. `lower` only accepts handles owned by that checker and lowers a snapshot of the checked source. `define` publishes a successful definition for subsequent source-order checks. Execution remains the caller's responsibility. For an execution driver, use `check`, `lower`, evaluate, then `publish` so failed evaluation does not register the definition. Global definitions cannot be replaced: runtime global name lookup would otherwise invalidate already checked call sites.

`checkFile` and `checkTypedFile` check a whole file, whose definitions may refer to each other in either order. A `Checker` given one item at a time cannot see a definition it has not been given: use `addTypes` for types that refer to each other, and `checkGroup` then `publishGroup` for functions that do. `prepareFile` in `src/frontend/dependencies.ts` finds the groups. The legacy lowering (`lower`, and `checkFile`'s `ir`) expresses neither a mutual group nor a reference to a later definition, and says so.

`checkFile` expects ordinary language file items, rather than alternating snapshot bodies/expected values. The snapshot runner supports `runSnapshot(raw, path, verbose, { checked: true })`; it checks both sides and their result types before evaluating either side. The legacy default remains unchecked because existing fixtures include unsupported lens forms and unchecked annotations that disagree with runtime results.

## Implemented

- First-order unification with occurs checks, rank-1 top-level schemes, fresh instantiation, and stable type printing.
- Literals, tuples, homogeneous lists, nominal types and their constructors, pattern destructuring, functions, higher-order calls, [mutual recursion](#mutual-recursion), monomorphic recursion, ordinary cases, and branch state joins.
- [Type modules](#type-modules-and-imports) with explicit imports, private file helpers and canonical nominal identities.
- [`impl` blocks](#impl-blocks) with functions, constants and nested types, and [constants](#constants) at the top of a file.
- Declared signatures checked with rigid variables. A narrower declaration controls the exported scheme. Argument/return annotation syntax is supported, and `~A` means `A/A`.
- Distinct value/lens modes and n-ary arity checks. Functions and calls take any number of lens arguments, in any position. Two arguments of one call may not borrow overlapping storage; elements of one vector count as overlapping.
- Type-changing swaps, variable aliases, tuple aliases, tuple lenses, lens-returning functions, and computed lens assignments. Swaps return the previous value's type. Inference follows decomposition's lens setup order.
- Top-level definitions are reusable polymorphic schemes. All local values, including function literals and local copies of top-level functions, are affine monotypes: they may be unused, but each stored value may be consumed at most once. Writing a new value replenishes the storage.
- Persistent aliases exclusively borrow their owner until scope exit. Nested aliases suspend access through the parent alias. Lens contents may be consumed, but every borrowed focus and lens parameter must hold a value when its lifetime ends.
- Closures move captured values when created, including values taken from aliases. Borrowing an outer variable inside a closure is rejected. A captured alias must be replenished before its enclosing alias scope ends.
- Branch joins track both types and availability: a value consumed on any branch is unavailable after the join until replenished.
- Structured `TypeDiagnostic` errors with a code and source location. No implicit `any` fallback.

`builtinTypes()` derives native contracts from `src/runtime-imports.ts`, keyed by runtime name.
The default checker source environment comes from `builtinSourceBindings()`: it pairs the
[qualified builtin members](../builtin-modules.md) and retained globals with those schemes and
native definition IDs. It is separate from native-contract lookup used by IR and backends.
Supply additional closed schemes through `new Checker(environment, constructors)`; an explicit
custom environment is used as supplied, without automatic builtin members or qualification
inference. All free metavariables in external signatures must be quantified.


## Explicit method constraints

A named function can state the methods its generic receivers need:

```laminar
extract :: (c) => item where [c.get: (c) => item]
fn extract(c) c.get()
```

The body checks once against the clause. At each call or function-value use, the checker finds
one visible member on the concrete nominal or builtin receiver. Structural records with function
fields do not satisfy a clause. A selected member must fit the stated function type under the
ordinary [function conversion rules](#using-one-function-type-as-another), including ownership,
throws and dependencies; it may need or throw less. An opaque receiver uses its public members.
Lookup happens at the use, including for a member supplied by a third module.

A clause belongs only on a named function's signature, at top level or inside an `impl`.
Keep `where [` on the signature line; entries inside the brackets may span lines. `where` is
otherwise an ordinary name. Each left side is a signature type variable followed by a member
name. It must occur in the parameters or result, or be determined by an earlier clause. There is
one entry per variable/member pair, and its type must be a function whose first parameter is
that variable, passed plainly or as `mut`, `~` or `mut ~`. An `own ~` receiver, static members and
concrete or applied receivers cannot be constrained. Other parameters and results retain their ordinary ownership modes.

A variable occurring only on a clause's right side is determined by the selected member: above,
`Box(Int).get` can determine `item` as `Int`. Chained clauses can then require a method on `item`.
In a clause for `walkShared`, `walkOwned`, `walk` or `walkMut`, a variable written as the whole of
the second or third parameter (`mut ~env`, `~view`) and mentioned nowhere outside that clause or
another walker's `env` and `view` is picked anew by each use. The clause binds it, and a member must
be generic in it.
An unresolved receiver reports `ambiguous-constraint`; a missing or non-fitting concrete member
reports `unsatisfied-method`, with both types when they do not fit. A rigid receiver's missing
body clause reports `missing-constraint`. Invalid clause shapes report `invalid-where-clause`.

Constraints are written, never inferred. A generic caller must repeat the requirement:

```laminar
forward :: (c) => item where [c.get: (c) => item]
fn forward(c) extract(c)
```

Within the body, a constraint is used only as `x.get()`, not as a bound method value or `c.get(x)`.
Where the clause takes a lens on the receiver, the call borrows `x`, which must be a variable or a
field path (`method-receiver`); a shared `x` is lent only to be read (`plain-lens`).
Without a signature, `fn f(r) { r.get() }` still infers a structural function field.
A bare `=>` in a clause permits no throws and no dependencies, since it has no body to infer
from. Share an effects row with the outer function to forward them:

```laminar
visit :: (a) ={e}> () where [a.visit: (a) ={e}> ()]
fn visit(x) x.visit()
```

Owned arguments, lens restoration and cleanup follow the same rules as passing the stated
function explicitly. A clause makes no `callsOnce` promise about callback parameters. Selected
members' own constraints and builtin bounds are checked recursively, with a bounded requirement
chain. Schemes print source-form clauses beside builtin bounds, for example
`(a, mut b) => String where [a.show : (a) => String], Droppable(b)`.

Typed IR carries the selected evidence. Specialization turns constrained calls into direct
member instances and removes every clause and evidence record; backends introduce no runtime
dictionary. Definitions reached only through evidence are linked. Conservative dependencies on
same-named local members can merge recursion groups; calls inside such a group remain monomorphic.
The [completed plan](where-clauses-plan.md) records validation and scope.

## Numbers and characters

`Int` is a 64-bit signed integer, `Float` an IEEE-754 double, and `Char` a Unicode scalar
value, written `'a'`. Nothing converts between them: use `Float.fromInt`, `Float.round`, `Float.floor`, `Float.ceil`,
`Float.trunc`, `Char.code` and `Char.fromCode`.

`+ - * / %` and negation take two operands of one `Numeric` type (`Int` or `Float`), and
`< > <= >=` two of one `Ordered` type (those and `Char`). `fn add(x, y) { x + y }` has the
scheme `(a, a) => a where Numeric(a)`, and specialization makes an instance per type.

`1.0` is a `Float`. A literal without a point, such as `1`, is an `Int` or a `Float` as its
surroundings decide, and an `Int` if nothing does. This includes patterns. It never makes a
definition generic:

- `fn double(x) { x * 2 }` is `(Int) => Int`.
- `fn half(x) { x / 2 }` is `(Float) => Float` under the signature `(Float) => Float`.
- Float code whose only constants have no point, and which nothing else marks as `Float`,
  is `Int` code. Write `4.0`, or give a signature.
- A later use in the same definition can decide an earlier literal: after `let h = 1 / 2`,
  multiplying `h` by a `Float` makes it `0.5`.

A literal must fit its type: in 64 bits as an `Int`, and exactly as a `Float`. A type nothing
else decides that must be `Numeric` or `Ordered`, such as that of a parameter of a closure
nothing calls, is `Int`. [The plan](plans/numeric-types-plan.md) records why.

Patterns cannot be negative numbers.

## Current restrictions

Scoped restoration is supported for the documented forms. `aslens` accepts irrefutable identifier, wildcard, tuple, and constructor cleanup patterns; borrowed matches and constructor aliases use scoped same-constructor reconstruction. Branches producing lenses are checked with separate setup and restoration state joins; only the selected branch executes, and its pattern storage and cleanup remain live until restoration. The typed reference and legacy evaluators execute these branches. Representation and concrete lowering retain a selected-branch restoration adapter, and scalar/tuple branch cases execute on C/Wasm, including thin/scattered joins. Persistent aliases accept computed and tuple lenses, retaining an independent focus and deferred restoration while protecting their owners. Raw returned lenses must be based on a lens parameter. An `aslens` focus owns its backing until cleanup and disposal. Overlapping tuple lenses and overlapping changes to an active computed owner are rejected; disjoint sibling changes are permitted. Affine use and lens restoration are checked statically. Unused owned bindings are permitted; a stricter exactly-once resource discipline remains future work. Whole-pattern exhaustiveness is checked statically; defensive runtime checks remain for invalid IR.

Assignment returns the value currently in its target when the swap happens. If the RHS has already consumed that value, the empty slot has unit type: `fn inc(~x) { x := x + 1 }` therefore returns unit. Swapping a full slot, as in `fn take(~x) { x := () }`, returns its old type. This distinction is tracked separately from whether a slot contains an actual unit value. Existing unchecked snapshots remain available for evaluator coverage.

Run `bun test test/infer.test.ts` for inference/checked integration tests, `bun test` for the full suite, and `bunx tsc --noEmit` for TypeScript checking. The design background and remaining restoration work are described in [the research note](done/type-inference-research.md).

## Records

Records are structural and order-independent, with unique field names. There is no width
subtyping: `{x: Int}` and `{x: Int, y: Bool}` are different types. A row variable stands for
the fields a type does not list, so definitions can work on any record that has, or lacks, certain
fields.

| Expression | Needs of `m` | Result |
| --- | --- | --- |
| `{...m, name: v}` | no `name` | adds `name` |
| `{...m, name = v}` | `name` of the type of `v` | replaces its value |
| `{...m, -name}` | `name` | removes it |
| `{...m, -name = v}` | `name` | replaces value and type |
| `m.name`, `~m.name` | `name` | the field |

- `fn setName(m) { {...m, name = "Yes"} }` has scheme
  `({name: String, ...a}) => {name: String, ...a}`. Only top-level definitions are polymorphic.
- Items apply left to right. With several spreads, at most one may have unknown fields at that
  point (`unknown-spread`), and no two may share a field.
- Operands, and spreads that are not places, run first in source order. Spreads that are places
  (`m`, `m.inner`) are taken afterwards. So `{...m, -old, new: m.old}` moves one field to another
  name. A field emptied this way must be removed or replaced by the update.
- `name = v` keeps the field's type, including the type it had before being moved out.
- A dropped field needs `Droppable` (dual mode). So does the unknown remainder of a record when a
  pattern or function drops it.
- A pattern `{x, y: p}` matches a record with at least those fields. `{x, ...rest}` binds the
  others. A lens pattern leaves unnamed fields in place and cannot use `...rest`. A borrowed match
  with constructors still has to name every field of the records in it.
- Signatures write `{name: String, ...r}`, `{...r}` or `{x: Int, ..._}`, and type aliases can
  splice a parameter: `type Named(r) = {name: String, ...r}`. Labels a row must lack are not
  written. Those the types do not show print as `where a lacks tmp`, and a declared signature
  keeps whatever the body needs.
- The type a `:=` type wraps cannot hold an open record yet.

Backends never see rows. Specialization substitutes them, then stores each record as the tuple of
its fields in name order, so one definition can get a different layout at each use. Natively an
empty record prints as unit does. The legacy decomposition supports only closed records with
complete patterns. See [the plan](done/row-polymorphic-records-plan.md).

## Structural unions

There is one kind of union. A capitalized tag needs no declaration: it is a case of a
structural union, written `[Circle(Int), Empty, ...r]`: the cases it lists, and those of the
row `r`. Without `...r` it lists them all. A [nominal type](#nominal-types) may wrap such a
union, and shares its rules.

- `Circle(1)` has type `[Circle(Int), ...a]`. Branches that build different constructors join.
- A name has no global arity or type. Within one union it has one of each.
- A misspelled constructor is a new one. It usually surfaces as a type error that suggests the
  close name, but behind a catch-all the misspelled arm simply never matches.

A match must cover every value of its inferred type, including constructor payloads and
correlations between tuple or record fields. `A(1)` alone is rejected: other Int payloads
need a catch-all. Bool needs both alternatives; Int, Float, Char, and String literal patterns
need wildcard coverage. A binding or parameter must be irrefutable over its input type.
Union inference still closes `let A(x) = v` to `[A]`; declared nominal unions retain every
constructor. Analysis has conservative work and recursion limits: add a catch-all if coverage
cannot be established within them.

```
fn isEmpty(s) {              // ([Empty, ...a]) => Bool
    match s {
        Empty -> true
        _ -> false
    }
}
```

A last arm `...name` binds the union without the cases that earlier arms always take, so they
can be handed on to something that does not handle them. `A(x)` always takes `A`; `A(1)` does
not. A plain catch-all keeps the full type, which is what updating one case and passing the rest
through needs.

```
fn areaOr(shape, other) {
    match shape {
        Circle(r) -> 3 * r
        ...rest -> other(rest)     // `rest` is never a Circle
    }
}
```

- Only top-level definitions are polymorphic, and there is no subtyping: two unions match once
  their rows are solved, or not at all.
- A structural union cannot be recursive, and neither can an alias (`recursive-alias`).
  Recurse through a [nominal type](#nominal-types).
- `type Shape(r) = [Circle(Int), ...r]` splices the union `r`. Labels a row must lack are not
  written; those the type does not show print as `where a lacks Circle`.
- A union is linear, droppable, copyable or comparable according to every case. In dual mode,
  dropping an open union requires the unknown cases to be droppable.
- A borrowed match restores each case at the type it matched, so it cannot change the types a
  case holds, and it cannot bind `...rest`.
- A constructor of lenses into a structural union is never replaceable as a whole, even with one
  case: assign through a match on it instead.

After specialization each set of labels and arities becomes an ordinary tagged union, cases in
label order, so one definition can get a different layout at each use. A `...rest` arm rebuilds
its value in the smaller union, since the tags differ. See
[the plan](done/polymorphic-unions-plan.md).

## Nominal types

`type Name(params) := Type` declares a type of its own that wraps a backing type. `type Name =
Type` is an alias, and means the type it names.

```
type Color := [Red, Green]                     // wraps a union
type Tree := [Leaf, Node(Tree, Int, Tree)]     // recursive, through its own name
type Point := {x: Float, y: Float}             // wraps a record
type UserId := Int                             // wraps a scalar
type linear Conn := Int                        // linear
```

- The backing type is resolved at the declaration and must be closed. A bare `=>` in it needs
  nothing. A function in it may throw a listed row or a type parameter, not both
  (`open-throws-in-union`).
- Types may mention themselves and each other, in either order. Between types that recur
  through each other, each mention passes all of the mentioning type's parameters, unchanged and
  in order (`changing-type-recursion`), so they have the same number of them. This is judged
  after aliases are expanded. A mention that nothing comes back along may use any arguments.
- A name starts with a capital letter.
- A type that holds a linear value must be declared `type linear`, whatever it wraps. An alias
  cannot be linear.
- A transparent type is comparable, copyable and droppable as what it wraps is. An opaque
  type requires `derive eq` for comparability. A nominal value cannot itself be thrown;
  a structural error case can carry one.

| Wraps | Build | Match |
| --- | --- | --- |
| a union | `Color.Red` | `Color.Red` |
| a record | `Point.{x: 1.0, y: 2.0}` | `Point.{x, y}` |
| anything else | `UserId.(7)` | `UserId.(n)` |

Tags belong to their type, so two types may share one, with each other and with a structural
union.

### Bare tags and records

A tag or record literal written without its type's name belongs to a nominal type where that
type is **already known** there: from a signature, from what another type wraps, from a
parameter of a checked function, or, in a pattern, from the value being matched. It also does
where another arm of the same `match` names the type, at the same position:

```
fn total(t) {                      // (Tree) => Int, with no signature
    match t {
        Tree.Leaf -> 0
        Node(l, n, r) -> total(l) + n + total(r)
    }
}
```

"Already known" follows the order the checker walks the program: `[Color.Red, Blue]` is a list
of `Color`, and `[Blue, Color.Red]` is a type error. Only what is written at that place is
converted: a variable that already holds a structural value does not become nominal, and the
error says which name to write. A bare scalar never converts. An update such as `{...r, x = 1}`
gives a structural record.

Otherwise a bare tag is structural, except for `Some` and `None`. With nothing else to say what
they are, they are an `Option`'s, so a function that builds or matches them needs no signature.
A match whose only hint is a `None` arm is a match on an `Option`. An expected type, or an arm
that names another type, comes first, and what `throw` throws stays structural.

`List(a)` and `Option(a)` are built in, as `type List(a) := [nil, cons(a, List(a))]` and
`type Option(a) := [Some(a), None]` would declare them. `[]`, `[x, y]` and `[x, ...rest]`
always mean `List`.

### Matching and lenses

Matching unwraps the type, so the structural rules apply, using every case of the declaration:

- A match, a `let` or a lens pattern must cover every case. As with structural unions this is
  whole-pattern coverage: `[a, b]` leaves out lists of other lengths, which a catch-all has to take.
- A `...rest` arm binds a structural union of the cases left. A plain catch-all keeps the type.
- A lens through a constructor can replace the whole value where there is one case, which
  includes every type that wraps something other than a union.
- A borrowed match may change what a case holds where that changes the type's arguments.
- A function stored in a case is converted to the kind the declaration states.

Every arm of a lens-returning match must give a lens, and a call to `panic` is not one. Where a
case has nothing to focus, return an `Option` that holds the lens, which the caller matches:

```
fn first(~xs) ~{
    match ~xs {
        [h, ...rest] -> Some(h)     // writing to it changes the list
        [] -> None
    }
}
```

### Fields

On a type **known** to be a nominal record, `p.x` reads, assigns (`p.x := 2.0`) and lenses
(`~p.x`) a field, as on a structural one. Paths go through nested records, nominal or not:
`l.from.x`. "Known" follows the checker's order, as above. On a value of unknown type, `p.x`
means a structural record, so `fn get(p) { p.x }` takes no `Point` without a signature.

A field's type is what the declaration says, with the type's arguments filled in. It can be
moved out and refilled, but not change type. Assigning the whole value can change the type's
arguments, as for any value.

While a field is moved out the value cannot be used whole, as with a structural record: a
borrowed one must be refilled before its lens ends, and before anything throws that would
leave it empty. Assigning over the whole value drops what is left of it first. That is
allowed only where the target is a variable or a field path, not part of a tuple of places
(`partial-assign`).

Spreading or updating one takes the record out of it and gives a **structural** record:
`{...p, x = 2.0}` is not a `Point`, and `Point.{...p, x = 2.0}` wraps it again.

A linear field can only be in a type declared `type linear`. Moving it out does not consume the
value, which must still be refilled and then matched or spread.

In the typed IR a path says where it passes through a wrapper, with a step of its own before
the field's name. Record erasure makes that step the position 0. While something under a
wrapper is empty, the IR and the checker give the place a type that says what the record holds
now. Nothing of that type is ever stored. C and Go split the one-case union into what it
holds, keeping its box where it has one, and write the whole value back into the same box.

## Mutual recursion

Within a file, top-level types and named functions may refer to each other in either order.
Nothing about expressions changes: they run in the order they are written, and every function
exists before the first one runs. Tests see every definition in the file. Local bindings keep
their scope and order.

```
fn even(n) { if dup(~n) == 0 then true else odd(n - 1) }
fn odd(n) { if dup(~n) == 0 then false else even(n - 1) }

(even(4), odd(4))
```

(Dual mode copies a plain `n` by itself, so there `n == 0` is enough.)

Functions that refer to each other, whether or not they call, form a group. Groups are checked
after what they refer to, so a function is polymorphic to everything outside its group. Within
the group each member has one type at every use. All members check, or none is defined.

- **Signatures** are a member's contract. They do not remove it from its group or let others use
  it at a second type.
- **Effects** are each member's own. One member's `catch` can remove an error that another
  throws. Errors pass from member to member the same way through a direct call, a closure or a
  `try`, whichever member is written first. As elsewhere, the errors a callback may throw are
  those a signature or row leaves to it: it cannot throw one that the same row of errors also
  lists. What members call, they need, so members that call each other need the same things.
- **Ownership, bounds and cleanup** are settled over the whole group. What one member copies,
  drops or compares is required of every member that can hand it the value. Lens restoration and
  live values at a throw are judged once every member's errors are known.
- **Callbacks.** A parameter takes a closure with state, or a linear one, when every path calls
  it or hands it to a parameter already shown to. A cycle that only passes a closure round does
  not show anything, even if each member calls it on some path. A signature that writes the
  parameter as `linear () => T` works instead.
- A use of another member publishes no more than that member's signature: a result its
  signature shares is shared to the rest of the group too.

Limits:

- A program that is refused can get a different code or message depending on which member is
  written first. This was seen where a spawned task or a lens cleanup calls a member that
  throws, where a `match` on a caught value misses a case, and where a `catch` arm and a
  thrower disagree on what a case holds.
- A closure inside a body does not count on a member throwing nothing until every body is
  checked, so a callback it holds across such a call is not taken to be called on every path.
- A function that calls itself, in no larger group, still mixes what it catches around that
  call with what it throws: this can list an error that is never thrown, or refuse with
  `throws-lacks`.
- A group cannot change what it needs under an `inject`, as one recursive function cannot.
- Only a function's calls to itself in tail position become loops in compiled code. Mutual tail
  calls are real calls, so how deep they go is up to the target's stack, which is small on Wasm.

In a `rejects` block the same rules apply to the block's own items. The group holding the last
item (a signature counting with its function) must be refused with the block's code, and the
mistake may be in any of its members. Every other group must check, except one that refers to
the refused group, which cannot be checked without it. The block sees the whole file, except
that a definition written *after* the block under a name the block declares is hidden from it,
along with what depends on that definition. A name defined above the block is still taken.

## Type modules and imports

A capitalized file, such as `collections/Stack.lm`, declares a matching top-level nominal
`Stack`. The type and every member of its `impl`, recursively, form its public interface.
Other file definitions are private; public members can call private helpers. A module with no
`impl` exports only its type. Lowercase program files can contain entry expressions and cannot
be imported. Type modules have no top-level expressions or unnamed functions.

```laminar
// collections/Stack.lm
type Stack(a) := List(a)
impl Stack {
    const empty = Stack.([])
    fn push(stack, item) {
        let Stack.(items) = stack
        Stack.([item, ...items])
    }
}
```

```laminar
// main.lm
import collections/Stack as S exposing [empty, push]
push(S.push(empty, 1), 2)
```

Imports occur at file top level before any other items. Paths are unquoted, slash-separated,
with lowercase directory identifiers and a capitalized final type identifier. Apostrophes follow
the ordinary identifier rules. `./` and `../` resolve relative to the importing file; bare paths
resolve from one source root (the CLI defaults it to the entry directory). The loader appends
`.lm`, with no extension search or directory entry files. Navigation components normalize before
identity lookup. Relative paths may reach siblings outside the source root. Every requested
component must have exact case, including on case-insensitive filesystems. Canonical aliases and
symlinks share one module identity. Import cycles are errors.

`import collections/Stack` binds `Stack`; `as S` binds the same type as `S`. `exposing` selects
only direct public members: functions, constants, nested nominal types and aliases. Exposing a
nested type also permits its qualified constructors and members. There are no wildcards,
per-member aliases, case-only imports or re-export statements. Qualified access reveals only the
public interface. Import bindings cannot collide with other file bindings, retained global
builtins, or builtin/prelude type names. Removed globals such as `size` may be exposed by a
source import; `Vector` remains reserved. Builtin members need no import or loader;
local value binders may shadow imported values. Importers cannot add an `impl` to an imported
type or to a local alias of it. Equal short type names from distinct modules remain distinct.

Types are transparent by default: importing `S` permits construction, patterns, record fields and lenses
using its representation. Copying, equality, linearity, ownership and bounds retain their usual
rules across files. Public inferred schemes, written signatures, aliases and transparent backing
types cannot leak private nominal types. Aliases expand in their defining scope. An interface may
carry public types from transitive dependencies without a direct import; naming such a type in
source requires importing it. Structural fields, tags, `throws` labels and `#need` labels keep
their spellings across imports.

An empty namespace, `type Math := []`, has no constructors or runtime values and may export
functions and mutually recursive nested types through `impl Math`. Empty matches continue to
report `empty-case`; namespace support does not add empty-match elimination.

The root pragma or explicit mode selects pure/dual policy for the whole program, defaulting to
pure. Integer policy is selected once too. Unannotated dependencies inherit these policies;
conflicting explicit dependency pragmas are errors. All reachable production definitions are
checked. Tests and `rejects` blocks see their own file's private definitions and imports;
`rejects` retains the grouping and later-definition hiding rules described above.

See [compiler usage](compiler.md#multi-file-programs) for loading APIs, source roots, test
selection and backend restrictions. The [completed implementation plan](done/type-modules-plan.md)
records validation and the scope of that phase. Packages remain future work.

### Opaque types

`type opaque Token(a) := a` exports a nominal identity with a private backing. The combined
modifier order is `type linear opaque Resource := T`; opaque aliases are refused. `opaque`
and `derive` remain ordinary identifiers outside these declaration positions.

The boundary is the defining file. Private helpers, sibling `impl` blocks, nested types and
that file's tests can construct, match and borrow through the backing. Importers can name,
pass, return, borrow and replace the whole value, and call public functions and constants.
They cannot construct it, destructure it (owned or borrowed), use a constructor lens, project
or move fields, spread/update its record, or form a structural union remainder. Contextual
bare syntax follows the same rule. Whole-value names and catch-alls preserve the opaque type;
discarding still requires the ordinary drop capability. External coverage and diagnostics do
not enumerate hidden fields or cases, including when the backing is empty.

An opaque backing may mention private types. Public signatures, members, aliases and visible
type arguments still cannot leak private types. Aliases and import aliases preserve identity;
`exposing` gives access to the same public operations, without representation access.

```laminar
type opaque Token(a) := a
impl Token {
    derive eq
    fn make(value) { Token.(value) }
    fn reveal(Token.(value)) { value }
}
Token.make("example") == Token.make("example")
```

Equality is opt-in everywhere, including inside the defining file: `derive eq` in the type's
own `impl` requests structural equality of its backing. `==`, `!=`, `assertEqual` and generic
comparison share the requirement. Stored generic arguments must be comparable; recursive
requests are supported. A function or an opaque child without equality makes the request
impossible. Duplicate/unknown derives, aliases and transparent types are refused. Opacity
changes neither copying nor dropping. Dual-mode linear values still cannot be copied or
abandoned, including in closures or on throws; callers must transfer them or call an exported
consumer. Pure mode keeps its existing ownership policy.

Automatic result and assertion formatting always stops at an opaque value, even in its own
file, producing `<Token>` or `<Ast.Token>`. Equal public names are numbered deterministically,
such as `<Token#1>` and `<Token#2>`, without canonical file IDs. Redaction recurses through
containers, transparent nominal values and structural error payloads. Assertion operands are
redacted before the failure message becomes a `String`, so catching and printing the string
cannot reveal the backing. C, Go and Wasm currently use a fixed `assertEqual failed` message;
reference and TypeScript include redacted operands. Linear/JS currently refuses `assertEqual`.
No `Display` instance is added: interpolation and `print` do not accept opaque values directly.
A public operation such as `reveal` can intentionally return backing data.

Opacity is a source abstraction and normal-output rule. Compiler dumps, generated layouts and
host ABI reflection may contain representation details. Existing owned-handle/disposal ABI
conventions continue to apply; opacity does not protect process memory from a host.

## `impl` blocks

`impl Name { ... }` gives a nominal type its **members**: named functions, [constants](#constants)
and nested types. Outside the block a member is `Name.member`. Inside it, its plain name works
too. Every member is public. A known nominal receiver can also use a [method call](#receiver-method-calls),
as in `p.add(q)`.

```laminar
type Counter := {count: Int}

impl Counter {
    const zero = Counter.{count: 0}

    bumped :: (Counter) => Counter
    fn bumped(c) {
        let Counter.{count} = c
        Counter.{count: (count + 1)}
    }

    fn twice(c) { bumped(Counter.bumped(c)) }

    fn value(c: Counter) {
        let Counter.{count} = c
        count
    }
}

test "inside and outside" {
    assertEqual(Counter.value(Counter.twice(Counter.zero)), 2)
}
```

A field of a record literal is an expression like any other, but one with an operator in it needs
parentheses, as `count: (count + 1)` has here. This is not particular to `impl`.

### Where one may be

- An `impl` goes in the same scope as its type: both at the top of the file, or both in the same
  `impl`. Either may come first. A `rejects` block is a scope of its own.
- A type has at most one. An alias, a builtin, a type of the prelude (`List` and `Option`) and a
  type from an outer scope have none (`impl-alias`, `impl-without-type`, `duplicate-impl`).
- `impl Stack` names no parameters. Each signature names its own.
- It holds signatures, constants, named functions, types and `impl` items. An expression or an
  unnamed function is `impl-item`, and a test or a `rejects` block is a syntax error.
- A signature is for the function or constant right after it in the same block. One at the end of
  an `impl`, or just before one, is `orphan-declaration`.
- `impl` and `const` mean something only at the start of an item, so neither is a reserved word.

### Names

A plain name means, in order: a local, a member of this `impl`, a member of an enclosing one, a
top-level definition, then a builtin. Order within a block does not matter, and references cross
the block's edge in both directions, [recursion](#mutual-recursion) included. In printed types
and diagnostics a member has its full name.

- A member cannot have the name of a definition at the top of the file, or of a member of an
  enclosing `impl`, since it would silently take over the plain name (`member-shadows`). It can
  have a builtin's name, as in `Stack.size` or `Parser.print`, which then means the member inside
  the block. Blocks beside each other may repeat names. `!x` always copies, whatever is called
  `dup`.
- `Name.member` is a member, never a field of the tag `Name`. A name that is none is
  `unknown-member`. A plain name that is only some member's is `unbound-name`, which says what to
  write.
- A member can be called in lens position, as in `~Counter.first(~c)`.
- Name a member in lowercase. A function whose name starts with a capital can be defined, but
  `Name.Make` reads as a case or a type and a plain `Make` as a tag, so nothing refers to it.

### Nested types

An `impl` may declare types of any kind, and give each nominal one an `impl` of its own. A nested
type's full name is dotted, to any depth. It works wherever a type's name does: in types, their
lens forms (`~G.R`, `=G.R`, `A.B/C.D`) and spreads (`...G.R`), and before a case, `.{` or `.(`
in expressions, patterns and lenses. Inside the block, and the blocks in it, the plain name works
too.

```laminar
type Shapes := Int

impl Shapes {
    type Shape := [Dot, Group(List(Shapes.Shape))]
    type Named := {name: String, shape: Shapes.Shape}

    fn count(s) {
        match s {
            Shape.Dot -> 1
            Shape.Group(items) -> counts(items)
        }
    }
    fn counts(items) {
        match items {
            [] -> 0
            [first, ...rest] -> count(first) + counts(rest)
        }
    }
}

type Drawing := Shapes.Named

(
    Shapes.count(Shapes.Shape.Group([Shapes.Shape.Dot, Shapes.Shape.Dot])),
    Drawing.(Shapes.Named.{name: "dot", shape: Shapes.Shape.Dot}),
)
```

- A type's backing type is outside its own `impl`, so it writes a nested type in full:
  `type Tree := [Leaf(Tree.Info), Node(Tree, Tree)]`.
- A nested type's name starts with a capital letter, an alias's too, so that `T.name` is always a
  value and `T.Name` a type or a case. It cannot be the name of a builtin type or of `List` or
  `Option` (`type-name-case`).
- It cannot have the name of a type at the top of the file, or of one nested in an enclosing
  `impl` (`member-shadows`).
- A function's name, a member's or one at the top of a file, starts with a lowercase letter or `_`.
  A capitalized name reads as a tag, a case or a type, so the function could never be used
  (`function-name`).
- `T` cannot have both a case `N` and a nested type `N` (`member-type-case`). Only the cases of
  the type that the nested one is in count.
- What wraps a nested type is tagged with the full name: the value of `G.Id.("a")` is a `G.Id`.
  Results and diagnostics show it so.
- An empty nominal type, such as `type Math := []`, is a namespace with no constructor or runtime
  value. Its `impl` may export functions, constants and nested types.

### In `rejects` blocks

A block takes `impl` items for the types it declares itself, and sees the file's members. Where
the last item is an `impl`, the whole of it is the last item: its own rules, or any group with one
of its members, may be what is refused. A refusal found while checking an earlier type against
the `impl` is still `early-rejection`. This happens where the parent's cases mention a nested
type, as with `member-type-case`, or with `linear-field` for a linear nested type.

### What happens to it

An `impl` is name resolution alone. `src/frontend/impls.ts` replaces each with its members, as
ordinary definitions named `Type.member`, before anything else reads the file. No source name has
a dot in it, so these collide with nothing. Groups, inference, typed IR, specialization and the
backends see nothing new. `Checker.check` and `define`, which take one item at a time, do not take
`impl` or `const` items: expand them first, as `prepareFile` does.

A [host export](compiler.md) may name a member, as in `--export Point.add`. Its default C symbol
writes each dot as `_`, as in `laminar_Point_add`, and so do the names of a nested type's handle.
This can give two things one symbol, such as `A.b_c` and `A_b.c`, which is refused
(`Duplicate host symbol`). An export can be given a `symbol` of its own through `compileLibrary`.
A handle's name cannot be chosen, so there one of the types has to be renamed.

## Receiver method calls

`receiver.member(args)` selects `T.member(receiver, args)` when the receiver already has a
known nominal type `T`. Local, nested, imported, opaque and builtin types use the same rule:
the canonical type identity selects a source-visible binding, and ordinary scheme instantiation
checks its type arguments. Aliases in imports do not change the owner. A transitive type does
not make its members visible without a direct import. No new interface metadata is required.

```text
type Counter := Int
impl Counter {
    fn add(Counter.(n), amount) { Counter.(n + amount) }
    fn value(Counter.(n)) { n }
}
Counter.(4).add(3).value() // 7, as Counter.value(Counter.add(Counter.(4), 3))
```

A variable or field-path receiver is inspected without consuming it to select the member. A
temporary or chained nominal receiver is evaluated once, in first-argument position. The
selected call uses the ordinary checking path for ownership, callbacks, dependency needs,
checked throws and lens results. Plain receivers consume in pure mode; dual mode follows the
member's shared/owned parameter. There is no automatic borrowing: lens-first members require
qualification, such as `Vector.size(~v)`. Leading `~r.m()` applies to the result lens.

Structural and unresolved place receivers retain function-field inference. A nominal record
without that member can call a function field; `(r.m)(args)` explicitly selects the field.
A function member colliding with a backing record field is rejected at declaration, including
for opaque types (`member-field-collision`, with both locations). `let f = r.m` remains field
access; `let f = T.m` is a first-class member value.

Missing members report `unknown-member` with visible-name suggestions. Constants, non-functions,
zero-argument functions and lens-first members report `method-not-callable` with qualified
spelling guidance. A temporary without a known nominal type reports `method-receiver`; unknown
place receivers retain the existing record diagnostics. Errors retain the written receiver and
argument source positions. Opaque constructor/pattern/field restrictions still apply.

Before inference, direct dot calls retain candidate metadata. The same-file dependency graph
adds edges to every local member with that name, including for structural field calls and in
`rejects`; candidates never become captured values or exports. Inference selects the existing
definition or native ID, and typed IR contains ordinary calls. There is no bound method,
forwarding definition, runtime method table, new backend opcode or inferred method constraint.
See the [delivery and execution gates](method-calls-plan.md).

## Constants

`const name = value` names a value, at the top of a file or in an `impl`.

```laminar
const greeting = "hello"
const pair = (greeting, [1, 2])

half :: Float
const half = 1

const none = []

type Point := {x: Int, y: Int}
impl Point {
    const origin = Point.{x: 0, y: 0}
    const corners = [origin, Point.{x: 1, y: 1}]
}

fn double(n) { n * 2 }
const answer = double(21)

test "every use is the same value" {
    let first = greeting
    let second = greeting
    assertEqual(first, second)
    assertEqual(answer, 42)
}

(pair, half, none, Point.corners)
```

- The value is any expression. It may call functions, use operators, and read other constants,
  but it can have no effects and needs no dependency (`effect-in-constant`), and strict checking
  refuses one that lets an error escape (`uncaught-error`): handle it with `try ... catch`.
- Constants may refer to each other in either order, but not round a cycle
  (`recursive-constant`).
- A signature `name :: T` states the type of the value. It cannot be a lens
  (`annotation-mismatch`) or `mut` (`invalid-mut`). Without one, a number with no point is an
  `Int`.
- A constant can be generic, as `none` is.
- A constant can be used any number of times. In dual mode its value is shared, as if the result
  were not `mut`: `let mut` and `mut` parameters refuse it (`shared-into-mut`), a binding of it
  cannot be assigned or borrowed, and `dup(name)` makes a copy that can be changed. Pure mode has
  no shared values, so there each use is a value of its own.
- A value that is linear is `linear-constant`.
- A constant is not a place. It cannot be borrowed or assigned, whole or in part, and `!` of one
  is refused as pointless (`constant-place`). Bind it with `let` first.
- A field or element cannot be read straight from one yet, as in `Point.origin.x`
  (`field-target`), and it is not called: `greeting()` is an error.
- Its name starts with a lowercase letter or `_` (`constant-name`).

Underneath, a constant is still a function of no arguments and each reference a call of it, in typed IR
and in every backend. Exported to a host, it is such a function: `laminar_Point_origin(void)`
gives the host a new value of its own at each call. (Computed constants are being moved to
compile-time evaluation: see [the plan](computed-consts.md).)

## Ownership in function types

In dual mode a written function type says what a definition would: an unmarked position is shared,
and `mut` makes it owned. This holds in signatures, union fields, record aliases and dependency
types. Pure mode has no `mut`, and every position there is owned.

```
(String) => String            // reads its argument, returns a shared string
(String) => mut String        // returns a string the caller owns
mut (a) => mut b              // an owned function value
(mut ~a) => mut ~a            // takes an owned lens and hands one back
```

- A lens states its ownership in a result too: `~T` is borrowed and `mut ~T` is owned. It has to
  agree with the parameters ([owned lenses](owned-lenses.md)).
- A result that is not `mut` is shared, so it cannot be linear.
- A signature must agree with its definition about `mut` on parameters. It may publish an owned
  result as shared, which freezes it, but not the reverse (`shared-into-mut`).
- Parentheses around one type only group it, and `(a) => (b) => c` returns a function.
- Printed types use the same spelling. `printScheme` and `printType` have to be told when the mode
  has marks. `where` clauses and rigid variables (`!a`) do not parse.

### Kinds

| Written | A holder may | Where it comes from |
| --- | --- | --- |
| `(A) => B` | call, copy and drop it | definitions, and closures that capture nothing they could change |
| `once (A) => B` | call it once, or drop it | a closure that captured a `mut` value it could change |
| `linear (A) => B` | call it, which it must | a closure that captured a linear value or an owned lens |

`once` and `linear` cannot be shared, so each implies `mut`. A function that restricts its holder
less may go where a more restricted kind is expected, when that kind is already known: in a
parameter, a union field or a channel.

### Using one function type as another

A function value whose type is already known where it is used may be taken as another type:

| Position | The function has | The slot expects | Fits |
| --- | --- | --- | --- |
| parameter | shared | `mut` | yes |
| parameter | `mut` | shared | no |
| result | `mut` | shared | yes, if the result can be shared |
| result | shared | `mut` | no |

Inside a parameter the directions reverse. Only function types convert: a vector, record, union or
channel that already holds functions keeps its exact type. A conversion adds no code. A parameter
whose type is still being inferred keeps exact modes. A parameter that takes ownership this way
cannot be given a linear value.

`typeKey` ignores ownership inside function types, so the typed IR verifier compares it separately
(`ownershipFits`) on the program the checker produced. Specialized programs are not compared: one
instance may serve types that differ only in this.

Without a written type, a call decides the modes: a parameter is `mut` if every call passes an
owned value, and a result is owned unless something requires otherwise.

## Dependencies

A function type says which dependencies a call needs. `#name` reads one, and `inject name = value`
adds or replaces one for the rest of a block.

```
fn greet(who) { "${#now()} ${who}" }    // needs now
fn main() {
    inject now = fn () { "noon" }
    greet("Lam")
}
```

- Needs are inferred. A function's needs include those of everything it calls, so callbacks and
  their caller share one set. Schemes print them as `(a) ={now: () => b, ...c}> d`. An arrow stays
  `=>` when the function needs nothing, or when its needs are a row nothing else mentions.
- A closure's needs come from whoever calls it, not from where it was created.
- Nothing supplies a top-level expression, so it must need nothing (`missing-dependency`, reported
  at the `#name`).
- Entries are read any number of times, so they cannot be linear. A function stored in one cannot
  need dependencies itself. Injecting a function that has needs supplies them there and then.
  In pure mode the only functions that can be injected are top-level ones
  ([details](owned-lenses.md)).
- Signatures: `=>` is inferred, `={}>` needs nothing, `={Http, Clock}>` merges record aliases,
  `={log: (String) => (), ...e}>` lists fields and a row, and `={e}>` is exactly a row. On a
  definition, a closed list limits the body, and callers may hold more. Calling a value with a
  closed list passes just those entries. In a `:=` declaration `=>` means no needs, and a
  parameter of the type can stand for a row: `type Job(e) := () ={e}> ()`.
- Recursion is not polymorphic, so a function that recurses under an `inject`, by itself or
  [through others](#mutual-recursion), needs a declared closed list.
- Compiled code passes what a function needs as a hidden first parameter, a record. Functions that
  need nothing have none.

See [the plan](done/dependency-injection-plan.md), including its list of current limits.

## `if`

`if` has two forms. `if c then a else b` takes expressions and needs the `else`. `if c { ... }`
takes blocks: its `else` is optional and defaults to `()`, so without one the block must be `()`
or never return. An `else` goes on the line of the `}` before it, and takes a block or another `if`.

## Errors

A function type says what a call can throw. `throw e` throws a structural union, and
`try ... catch` matches what its body throws.

```
type HttpError = [NotFound(Int), Unauthorized(String)]

someFn :: (Int) ={HttpError}> Int
fn someFn(input) {
    if input < 12 {
        throw NotFound(23)
    }
    15
}

try {
    someFn(5)
} catch {
    NotFound(value) -> value
    Unauthorized(_) -> 14
}
```

- Errors are inferred. A caller throws at least what it calls, and may throw more, whether or not
  the callee's list is closed. `throw` and `catch` take structural unions only (`throw-not-union`).
- A `catch` arm for something the body cannot throw is `unreachable-catch`. What no arm matches
  goes on to the caller. `...rest` binds the cases the other arms leave, and a plain name binds all
  of them. A constructor leaves the residual row only when earlier arms collectively cover
  every payload: `A(true)` plus `A(false)` handles `A(Bool)`, while `A(1)` alone retains `A(Int)`.
- Nothing catches what a top-level expression throws (`uncaught-error`). Spawned tasks
  (`throw-in-task`), lens cleanups (`throw-in-cleanup`) and host exports cannot throw.
- Signatures list errors in the needs braces. A record there is a dependency and a union is thrown.
  `={}>` and `={[]}>` throw nothing, and `={HttpError}>` throws at most those. If the braces hold
  any union, that is all the arrow throws, and a variable there covers only needs, as in
  `={e, []}>`. With no union, a lone `={e}>` stands for both what is needed and what is thrown. On
  a definition, a listed row is a limit on the body. In a `:=` declaration and in a dependency's
  type, `=>` throws nothing.
- In a `:=` declaration, a function may throw a listed row (`={[A]}>`) or a parameter of the type
  (`={[...x]}>`), but not both (`open-throws-in-union`).
- A call of a definition from inside itself has the one type the definition does. So a `catch`
  around it can leave a case it names among the definition's errors although nothing throws it, or
  mix that case into the others (`throws-lacks`). A signature that lists what the definition throws
  avoids both, and the diagnostics say so.

### What a throw may leave behind

Wherever a throw can leave a scope, whether or not a `try` further out catches it:

- every lens that ends on the way must hold a value, and its cleanup runs, innermost first
  (`unrestored-lens-on-throw`);
- no linear value may be live (`linear-live-at-throw`), half-built values included;
- a function that borrowed a lens leaves it as if it had returned, with a value of the type it
  writes back.

So `fn update(~x) { x := parse(x) }` is rejected if `parse` can throw, since `x` is empty while it
runs. Write `let mut next = parse(dup(~x))` and then `x := next`. A resource that must survive a
throw belongs in a lens, whose cleanup closes it.

A callback's errors are usually unknown while its caller is checked. Where a throw from it would
leave a hole, lose a linear value, or end a lens at the wrong type, the callback must throw
nothing, and its type says so: in dual mode `fn mapInPlace(~x, f) { x := f(x) }` is
`(a/b, (mut a) ={c, []}> mut b) ={c}> mut ()`. A generic value held across the call instead gets a
`Droppable` bound, so errors pass through and linear values do not. A signature with `={e, []}>`
on the callback makes the other choice.

### One limit

Error names are unique within a row. A function that throws what is left of a callback's errors
plus an `A` of its own, say after catching `A`, cannot be given a callback that itself throws
that `A` (`throws-lacks`).

### Compiled code

A function that cannot throw compiles as before. One that can returns its result or its error:
multiple returns in Go, and a tagged struct in C and wasm. Each call tests for the error, then
runs what the scopes it leaves still owe. See [the plan](done/exceptions-plan.md), including what
differs from it.

## Vectors

`[:a, b, c:]` builds a homogeneous `Vector<a>` (`[::]` is `Vector<a>`),
`Vector.array(n, init)` makes one of length `n`, and `Vector.size(~v)` is its length. Elements
are only reached through an index lens: `dup(~v[i])`, `v[i] := x`, `f(~v[i])`,
`let x = ~v[i]`, and chains such as `v[i][j]`. A bare `v[i]` in value position is
rejected (`index-value`).

`src/frontend/normalize-vectors.ts` expands this syntax before inference, so the checked
snapshot, elaboration and typed IR contain only ordinary calls. `v[i]` becomes
`[](i, ~v)`, a lens-returning runtime import typed
`(Int, Vector<a>/Vector<a>) => a/a`, and a literal becomes
`[:push:]([:push:]([::](), a), b)`, evaluating items left to right. These import
names are not source identifiers, so definitions cannot shadow them. Because the
index lens reads and writes the element type, elements cannot change type or be
left empty, and the vector stays whole. As for any lens argument, the vector
lens is set up before the index is evaluated.

## Backend elaboration

Every successful check now includes `checked.elaboration`, the revision-1 serializable backend DTO defined in `src/frontend/elaborated.ts`. `Checker.check` structurally verifies it before issuing a lowering handle. It retains namespaced node/binding/place identities, definition-use edges, explicit type instantiations, annotated-contract/body correspondence, captures, borrow scopes, storage transitions, function regions, and branch availability snapshots. Empty storage is distinct from an initialized unit value. Generic source typing is still independent of target layout.

```ts
const checker = new Checker(undefined, undefined, 'my-module');
const checked = checker.check(ast);
const metadata = checked.elaboration;
console.log(metadata.instantiations, metadata.transitions);
const serialized = JSON.stringify(metadata); // IDs survive serialization/cloning.
```

`checkFile` accepts the unit ID as its fourth argument. Supply unique unit IDs when combining independently checked units. Named definitions have stable identities within a unit; anonymous expressions use check-order ordinals. Cross-edit incremental identity is not promised. The previous low-level `Inferencer.infer` API also returns an elaboration, with an optional construction context for callers managing their own definition IDs.

`Solver.instantiateWithArguments` exposes the quantified-variable substitution alongside the instantiated type; `instantiate` retains its previous convenience API. Binding records and elaboration metadata do not expose the checker's mutable roots or borrow sets. `verifyElaboration` checks structural references/regions and escaped type variables; it is not the future typed-IR verifier or a proof of compiler correctness. See [backend progress](backend-progress.md) for the current implementation boundary.

The [generic typed IR path](typed-ir.md) is now available through `checker.lowerTyped(checked)` and `checkTypedFile(file)`. It has its own verifier and reference interpreter, while `Checker.lower` and `checkFile` continue to use the original pointer IR.

## Pattern-bound temporary focuses

`~{lens pattern <- value
 cleanup}` evaluates `value` once into owned backing.
At restoration it stages the replacement, then binds `pattern` to the final
contents and runs `cleanup`. The pattern describes the replacement type and shape,
which may differ from the initial value. Identifier, wildcard, tuple, and irrefutable constructor patterns are supported.
The cleanup pattern must be irrefutable over its replacement type. Refutable constructor
payloads and literal constraints are rejected before execution. Owned field bindings may be
consumed without reconstructing the constructor. Nominal physical-layout
restrictions remain separate from checking and reference execution.

Cleanup variables own the temporary contents and may consume or refill them.
Borrowed lexical storage retains its ordinary refill requirements. Cleanup lexical
dependencies remain exclusively protected until restoration ends; ordinary and
nested escaping closures retain their capture restrictions. Cleanup results and
unused cleanup-local contents are disposed once. Raw local lens escapes remain
rejected; this form retains its own backing through restoration and enclosing disposal.

Elaboration retains temporary backing and the staged and cleaned states.
Typed lowering uses an `aslens` instruction, which transfers the final contents
out of backing at restoration. See [owned temporary lenses](aslens-core-ir.md).

## Borrowed patterns and constructor reconstruction

Borrowed matches, constructor alias lets, and constructor-pattern lens parameters
exclusively borrow the whole scrutinee while their field sublenses live. Each
constructor explicitly matched by the pattern is restored from the final fields.
Consumed fields must be refilled, including fields captured by ordinary closures.
Field type changes must satisfy the constructor signature. Unnamed fields remain
live and are preserved. Whole-owner replacement is allowed after the field scope,
and whole-value identifier patterns may themselves expose a whole-value alias.

Source normalization gives all three forms one shape before inference: a `case` on
a name for the borrowed lens, whose arms are marked as focus arms and keep the
patterns the source wrote. The checked source snapshot is that form; the caller's
AST is untouched. The checker lends each arm a view in the shape of its pattern, with
the pattern's names as aliases into it. Where the arm's lens ends, it rebuilds the
matched shape from the view, typing each constructor as construction, and puts the
result in the owner. Meanwhile the checker holds the owner empty, which is how a
`throw` out of the arm learns what the owner holds afterwards.

The types the arm leaves behind are recorded on a copy of the pattern that binds
nothing. Typed lowering reads the two patterns and emits `case-focus`
([specification](done/focus-spec.md)), which the typed IR verifier checks
independently. Non-exhaustive patterns are rejected before execution.

Returning a field of an owned local list or tuple remains rejected, both by the
checker and by the typed IR verifier.

## Inferred constraints

A top-level scheme can carry built-in predicates on its quantified parameters. Each
use instantiates the predicates along with the parameter types. This also applies
when a definition is used as a value, passed to a higher-order function, or
exported with a narrower declaration. `printScheme` renders inferred bounds
with `where`. There is no new annotation syntax.

| Predicate | Operation requiring it |
| --- | --- |
| `Display(a)` | Interpolating an expression of type `a` |
| `Comparable(a)` | Comparing two values with `==` or `!=` |
| `Copyable(a)` | Copying a value or binding it as shared in dual mode |
| `Droppable(a)` | Leaving an owned value unconsumed on a path in dual mode |

`fn label(x) { "${x}" }` has pure-mode scheme `(a) => String where Display(a)`.
`String`, `Char`, `Int`, `Float`, `Bool`, and tuples of displayable elements support interpolation.
Unit displays as `()`. For example, interpolating `(1, ("hi", true))` produces
`(1, ("hi", true))`, including the quotes. Nested strings escape quotes,
backslashes, interpolation openers and the control sequences understood by the
lexer. Interpolating a string directly preserves its contents. An interpolation
hole evaluates its expression once, with the ordinary ownership rules.

Equality inspects the payloads of every constructor in a union. A function
payload makes the union ineligible, including through recursive definitions.
A type parameter used only as a phantom imposes no comparison requirement.
