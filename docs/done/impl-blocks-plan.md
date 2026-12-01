# Plan: `impl` blocks and associated items

Status: complete (2026-12-01); see [results](#results). Implements phase 4 of the
[nominal types and type modules design](../nominal-types-and-type-modules.md#impl-blocks-and-associated-items),
after the completed [union plan](one-kind-of-union-plan.md) and
[mutual recursion plan](mutual-recursion-plan.md).

## Goal

A nominal type can have members: functions, constants and nested types, written in an `impl` item.
Outside the block a member is `Type.member`. Inside, it is also visible by its plain name.

```laminar
type Point := {x: Int, y: Int}

impl Point {
    const origin = Point.{x: 0, y: 0}

    add :: (Point, Point) => Point
    fn add(a, b) {
        let Point.{x, y} = a
        let Point.{x: x2, y: y2} = b
        Point.{x: (x + x2), y: (y + y2)}
    }

    fn shifted(p) { add(p, Point.{x: 1, y: 1}) }

    type Bounds := {low: Point, high: Point}

    impl Bounds {
        fn at(p: Point) { Bounds.{low: p, high: origin} }
    }
}

Point.Bounds.at(Point.shifted(Point.origin))
```

Constants also work at the top of a file. The example above runs, and `test/impl.test.ts` runs it
in both pure and dual modes. It was first written with `x: x + x2`, which is a syntax error in any
record literal, with or without `impl`. The rest of this plan is as it was written before the
work; [results](#results) says where what shipped differs.

## Decisions

### Already decided in the design

| Question | Rule |
| --- | --- |
| Where may an `impl` be? | In the same scope as its `type`: both at top level, or both in the same `impl`. Either may come first. |
| How many? | One per type. None for an alias, a builtin, a prelude type or a type from another scope. |
| What may it hold? | Signatures, named functions, constants, type declarations and `impl` items. No expressions or tests. |
| Type parameters | `impl Stack`, not `impl Stack(a)`. Signatures name their own parameters. |
| Plain names | Locals, then this `impl`'s members, then enclosing ones, then top level, then builtins. |
| Shadowing | A member may not take the name of a file top-level definition. It may take a builtin's. |
| Visibility | Every member is public. |
| Keyword | `impl` means something only at the start of an item, so it is not reserved. |
| Method calls | None. Only qualified and plain-name references. |

### Decided for this plan

These fill gaps in the design. All were accepted on 2026-11-30.

| # | Question | Rule | Phase |
| --- | --- | --- | --- |
| P1 | May a nested member take the name of an enclosing `impl`'s member? | No, for the same reason as at top level: it silently captures the call. Siblings may repeat names. | 1 |
| P2 | In a `rejects` block whose last item is an `impl`, what is "the last item"? | The whole block. Its own rules, or any recursion group holding one of its members, may be refused. Code and message matching keep this precise enough. Taking only the last member would make the rules of the `impl` itself untestable. | 1 |
| P3 | May `T` have both a case `N` and a nested type `N`? | No. `T.N` and `T.N(x)` mean the case, while `T.N.(x)` and `x: T.N` would mean the type. | 2 |
| P4 | May a nested type be named `Int`, `List` or another builtin type? | No. The allowance for builtins is for values such as `Stack.size`. A plain `Int` should not change meaning inside a block. | 2 |
| P5 | Must nested type names be capitalized, aliases too? | Yes, so that `T.name` is always a value and `T.Name` is a type or a case. | 2 |
| P6 | May a field be read straight from a constant, as in `Point.origin.x`? | Not yet. A constant behaves like a call, and `f().x` is refused today. Say so in the diagnostic and suggest a `let`. | 3 |

## What was checked first

Run on the working tree on 2026-11-30, with throwaway scripts.

| Check | Result |
| --- | --- |
| Lexing `impl P { ... }`, with nested blocks, one member, one signature or none | Each is one item. No lexer change is needed. |
| `fn impl(x)` and `fn const(x)`, then calls to them | Check. Neither word needs to be reserved. |
| `Point.add` and `Point.add(1, 2)` | Already parse, as a field of the tag `Point`. The checker refuses them with `field-target`, so giving them a meaning changes no accepted program. |
| `G.Color.Red` in an expression | Parses, but wrongly for us: field `Red` of the case `G.Color`. |
| `G.Rect.{...}`, `G.Id.(1)`, and `G.Rect` in any type or pattern | Parse errors. |
| `~C.first(~c)` | Parse error. `~fst(~x)` parses; no rule takes a dotted callee in lens position. |
| `const x = 1` | Lexes cleanly. [`syntax-errors.ts`](../../src/frontend/syntax-errors.ts) says "Laminar has no `const`". |
| Definitions renamed to `geo.even` and `geo.odd`, and a type to `Geo.Shape`, with mutual recursion and a function used as a value | Check, and give the same result on the typed reference, C with ASan/UBSan, and Go. Wasm and Zig were not tried. |
| Zero-parameter functions standing for constants | A generic empty list, a vector, a nested record and tags check. So does a `() => T` signature. A vector literal infers no throws. |
| `fn print(x)` at top level | `duplicate-definition`, so a member named `print` is a new allowance. |
| `type Math := []` | `unsupported-backing`. See [out of scope](#out-of-scope). |

## Approach: flatten before checking

An `impl` is name resolution, so remove it before anything else looks at the file. A new pure pass,
`src/frontend/impls.ts`, takes the parsed items and returns a flat list in source order:

- A member of `Point` becomes a function or type whose name is the string `Point.add` or
  `Point.Bounds`. Nesting extends it: `Point.Bounds.at`.
- Each reference is rewritten to the full name it resolves to.
- A constant becomes a zero-parameter function, and each reference to it a call.

No identifier in source can contain a dot, so these names cannot collide with anything the
programmer writes. Dependency groups, inference, elaboration, typed IR and specialization then
work unchanged: they see ordinary definitions. The experiment above is the evidence for this.
Diagnostics and printed types show `Point.add`, which is what the programmer would write.

The alternative is a scope chain inside the checker. It would touch environment lookup, type
lookup, constructor keys, dependency collection and recovery, for no difference in behavior. Type
modules will need a real module scope, but that can feed this same pass its outer names.

### Where it runs

[`prepareFile`](../../src/frontend/dependencies.ts) is already the one entry for
`analyze` in [`frontend.ts`](../../src/frontend.ts), `checkItems` in
[`check.ts`](../../src/frontend/check.ts) and `rejects` blocks. Run the pass at its start.

- **Signatures** attach within one block, before flattening. A signature at the end of an `impl`
  is orphaned, and does not attach to the item after the block. One before an `impl` is orphaned,
  as one before a type is.
- **Indices** are positions in the flat list. They keep source order, which result order and
  `hiddenFrom` rely on.
- **Errors** are returned with the index of their item and not thrown. `analyze` can then report
  them with other diagnostics, `checkItems` can throw the first, and `rejects` can tell an early
  refusal from the expected one.
- **Outer scope:** `prepareFile` also returns the file's member, top-level and constant names. A
  `rejects` block takes them as its outer scope, without those it hides.
- **Incremental API:** `Checker.check` and `define` do not understand `impl`. Callers expand first.

### Resolution rules

The walk must respect every binder: parameters, `let`, match and `catch` arms, `as` lenses and
named local functions. Match the scoping of [`captureUses`](../../src/frontend/captures.ts), and
test the two against each other. Return new nodes with the same positions; do not mutate the
parsed AST.

| Written | Rewritten when |
| --- | --- |
| A plain value name, in value or lens position | No local binds it, and this or an enclosing `impl` has that member. |
| A plain type name, in a type or before `.` | This or an enclosing `impl` has that nested type. Annotations inside bodies count. |
| `T.name`, a field of an unargumented tag | Always: it becomes a reference to the member `T.name`. No outer table is needed. |
| `T.U.name` | The same, with the longer path. |
| `Bounds.Case`, `Bounds.(x)` | The first segment resolves like a plain type name. A wrapper's tag name changes with its type name. |
| A bare tag, a field name, a `#need`, an `inject` name | Never. |

**Parser-made references.** The grammar writes `!x` as a call to the identifier `dup`. In an
`impl` with a member `dup`, that must still mean the builtin. Mark identifiers the grammar
invents, and never resolve them. The others are `~-` and `not`, which no member can be named.
Later desugarings run after resolution and look up the checker's environment, where members exist
only under full names.

A type's own backing type is outside its `impl`, so it writes a nested type in full:
`type Tree := [Leaf(Tree.Info), Node(Tree, Tree)]`.

### Constants

`const name = value` is a new item, at top level or in an `impl`.

- **Literal data only:** numbers, booleans, characters, strings without interpolation, tuples,
  records, vectors, lists, tags and constructors of these, and other constants. A negated number
  literal is one; operators, calls, spreads, functions and `#needs` are not.
- The pass checks this **before** it rewrites references, so it can tell a constant from a call.
- A cycle among constants is `recursive-constant`. This check is required: as hidden functions, a
  cycle would check as ordinary recursion and never return.
- A signature `name :: T` becomes `() => T`.
- A linear result is refused. The checker needs the finished type for this, so mark the hidden
  function.
- A constant is not a place. `~origin`, `origin := v` and `~origin.x` are refused. `!origin` is
  not needed, since each use is a fresh value; refuse it with that explanation.
- A constant can be generic, since the hidden function generalizes.
- A number with no point and no signature defaults at the declaration, so `const half = 1` is an
  `Int`. A signature can make it a `Float`.
- Names start with a lowercase letter or `_`.

Diagnostics about the hidden function must speak of a constant, with no mention of `()`.
Evaluating at compile time is later work.

## Grammar and AST

In [`laminar.cst`](../../src/frontend/laminar.cst), then regenerate with `bun run laminar-parser`:

- `impl Name {...}` as a `FileItem`, tried before `Linear`, so that `rejects` blocks take it.
  Its items are `FileItem`s, which already leaves tests out. Parse expressions and unnamed
  functions, so that the pass can refuse them with a code that `rejects` can name.
- `const name = value` as a `FileItem`.
- A dotted type name of any depth in `Type`, including applied types and each lens form
  (`~G.R`, `=G.R`, `G.A/G.B`). The AST name is the joined string.
- Dotted constructor paths in `Pat`, `Lens` and `handleSuffixes`: the last segment is the case,
  and the rest is the type. This includes `G.R.{...}` and `G.Id.(x)`. In an expression, extend a
  qualified tag with no arguments when another capitalized segment, `.{` or `.(` follows.
- A lens-position call of a member: `~C.first(~c)`, also as an argument and before `:=`.

`ast.ts` gains `ImplItem` and `ConstItem`. The prepared items after expansion exclude both, so
later code needs no cases for them.

## Diagnostics

Each new code needs a program under `test/diagnostics/codes/`
([coverage test](../../test/diagnostics-coverage.test.ts)).

| Code | When |
| --- | --- |
| `impl-without-type` | No type of this name is declared in the same scope. The message says which case applies: builtin, prelude, an outer scope or unknown. |
| `impl-alias` | The type is an alias. Suggest `:=`. |
| `duplicate-impl` | A second `impl` for one type. Point at both. |
| `impl-item` | An expression or unnamed function in an `impl`. |
| `member-shadows` | A member takes a top-level name, or an enclosing member's (P1). Point at both. |
| `member-type-case` | A nested type and a case share a name (P3). |
| `unknown-member` | `T.name` names no member. Suggest similar members of `T`, or say that there is no type `T`. This replaces `field-target` for this form. |
| `constant-literal` | A constant's value is not literal data. Suggest a function. |
| `recursive-constant` | Constants depend on each other. Show the cycle. |
| `linear-constant` | A constant's value is linear. |
| `constant-place` | A lens of, assignment to, or `!` of a constant. |
| `constant-name` | A constant's name starts with a capital, which would be a tag. |

Existing codes cover the rest: `duplicate-definition` for two members of one name,
`orphan-declaration`, and `type-name-case` for P4 and P5.

Also:

- An `unbound-name` whose name is some type's member should say so: "`add` is a member of `Point`;
  write `Point.add`".
- Syntactic rules apply to file top-level definitions and members only. Names from the prelude or
  a supplied environment may be reused by a member.
- When an `impl` is refused as a whole, add its members to
  [`Failed`](../../src/frontend/recovery.ts), so their uses report nothing more. A member that
  fails to check already suppresses its users by its full name.
- `P3` needs resolved cases, since an alias can splice them in. Check it in `Checker.addTypes`,
  against both the group being added and earlier constructors.

## Phases

Each phase ends with its targeted Bun tests, `bunx tsc --noEmit` and a scoped commit. Do not run
the full suite. Write the failing tests first. New tests go in `test/impl.test.ts` unless noted.

### 1. `impl` with function members

Add the `impl` item, the expansion pass, its wiring into `prepareFile`, and member calls in lens
position. Nested `impl` items and type declarations are refused until phase 2.

Tests:

- Calls inside by plain and qualified name, and outside by qualified name; members as values.
- Forward references both ways across the block's edge, including a recursion group made of a
  member and a top-level function. An `impl` before its type.
- Resolution under each kind of binder, in lenses and in string interpolation; parity with
  `captureUses`.
- A member named `size` or `print` shadows the builtin inside the block only. With a member named
  `dup`, `!x` still copies.
- Signatures: attached inside the block, orphaned at its end and before it.
- Every structural diagnostic, and no cascade after it.
- `rejects` with an `impl` as its last item (P2), as an earlier item, with its own type, and for a
  file type (`impl-without-type`). A block using file members, and file definitions it hides.
- A test block calling a member.

### 2. Nested types

Add the dotted grammar, allow types and `impl` items inside an `impl`, and add `member-type-case`.

Tests: each dotted form in types, patterns, expressions and lenses at depths two and three;
applied and parameterized nested types; plain names from inner and sibling blocks; nested nominal
types recursing with each other and with their parent, including `changing-type-recursion`; nested
aliases, including `recursive-alias`; linear nested types in dual mode and the `linear-field`
check; P3 to P5; `unsupported-backing` and other type errors that show the full name. Extend the
parser tests with strings that keep their current meaning, such as `Color.Red.x`.

### 3. Constants

Add `const` at both levels, the literal check, cycle detection, reference rewriting and the
linear and place rules. Remove the `const` entry from the foreign-word hints.

Tests: each literal form; each refused form; a constant that refers to a later one; self and
mutual cycles; a generic constant used at two types; use twice in pure mode; in dual mode, moving
a constant into a `mut` binding and changing it leaves the next use unchanged; signatures,
including `Float` and `U8`; linear values; each place form; P6; shadowing by a local; use from
tests and `rejects` blocks; a hidden constant in a `rejects` block.

### 4. Runtime, tooling and documentation

- Add runtime samples to [`test/backend/corpus.ts`](../../test/backend/corpus.ts): members and
  nested members, recursion across the block's edge, a member as a closure value, a lens-returning
  member, nested recursive types and constants of each heap-allocated kind. Check that nothing
  stays allocated. Run the typed reference, C, Go and Wasm where available, and report any missing
  toolchain.
- [`checkedEntry`](../../src/entry-boundary.ts) must treat `impl` and `const` as definitions when
  it looks for the entry.
- Host exports: allow `Point.add` as an export name, and replace the dot in the default symbol
  (`laminar_Point.add` is not a C identifier).
- [`typeDiagnostic`](../../src/frontend.ts) widens a span to cover `fn name` or `type name`; add
  `impl` and `const`.
- Check highlighting of the new forms, and syntax errors for mistakes inside an `impl`.
- Document the shipped rules in [type inference](../type-inference.md). Update the design's status,
  phase table and `ran` claims, then this plan's status and results.

## Risks

| Risk | Response |
| --- | --- |
| The walk misses a binder or a position that holds a name. A local is then captured by a member, or a member is unbound. | Exhaustive `switch`es over `Linear`, `Lens`, `Pat` and `Type`, so that a new node fails to type check; parity tests with `captureUses`. |
| Something reads a name's text and assumes it has no dot. | The experiment covered checking, reference, C and Go for definitions and one type. Phase 4 covers constructors of nested wrappers, Wasm, exports and diagnostics. Zig already derives sanitized identifiers, but was not run. |
| New dotted grammar rules change how an accepted program parses. | Add the rules narrowly and run the parser and reconciliation tests in each grammar phase. |
| Lens-position calls through a dotted callee need more than a grammar rule. | Do it in phase 1, where it can be found early. If it grows, split it out. |

## Out of scope

Imports, type modules, opaque types, method calls, `where` clauses, `impl` for builtins, several
`impl` blocks for one type, private members, computed constants and compile-time evaluation.

Namespaces such as `type Math := []` are also left out. The design lists `[]` as already valid,
but its check was of an alias; the nominal form is refused today. Allowing it belongs with type
modules, which need it. Until then, mutually recursive nested types need a parent type with at
least one case or a backing value.

## Results

All four phases are built (2026-12-01). The shipped rules are in
[type inference](../type-inference.md#impl-blocks) and [constants](../type-inference.md#constants).

### Where it differs from the plan

- **Dual-mode signatures.** A constant's signature `name :: T` is not plain `() => T` there. The
  checker takes the result as `mut T`, so that each use is owned (`Checker.statedFor`). A written
  `mut` is refused (`invalid-mut`), and so is a lens (`annotation-mismatch`).
- **Unknown names in values.** A plain name that is no constant is `constant-literal`, not
  `unbound-name`. An unknown qualified name is `unknown-member`.
- **P3** counts only the cases of the type that the nested one is declared in.
- **P4** covers the prelude's `List` and `Option` as well as builtins. Neither can have an `impl`.
- **`rejects` and P2.** Where an earlier type's cases mention a nested type, a refusal found while
  checking that type against the last-item `impl` is `early-rejection`. This was seen with
  `member-type-case` and `linear-field`.
- **Capitalized function names.** A function whose name starts with a capital could be written, in
  an `impl` or at the top of a file, but nothing could refer to it: the name reads as a tag, a case
  or a type, in lens position too. It is now refused as `function-name`, the counterpart of
  `constant-name`. This also covers top-level functions, which were accepted before. Local named
  functions are not checked.
- **Syntax errors.** Removing the `const` hint left `const x = 1;` before another item with a
  generic message. Phase 4 gave it, and the common mistakes around `impl`, messages of their own.

### Phase 4

Runtime samples are in [`impl-samples.ts`](../../test/backend/impl-samples.ts). The pure ones are
part of `backendCorpus`, and so of the shared accepted corpus.
[`impl-execution.test.ts`](../../test/impl-execution.test.ts) runs all 13 on the typed
reference, C (clang, with ASan and UBSan at `-O0`, then at `-O2`), Go 1.26.3 and Wasm through
Emscripten, and the 11 pure ones on the value-passing `linear` backend, which takes no dual
mode. The C and Wasm test programs abort if anything they allocated is still live at the end. All
passed. **Zig was not run:** the backend was removed in commit `2df5b69` before this work was
finished.

The samples and the host tests found these faults, now fixed:

- C and Go refused to emit a program whose result holds a nested wrapper (`Invalid C identifier:
  G.R`): the result printer took the dotted tag for an identifier.
- A host export of a member, or one whose type is nested, made a C symbol with a dot in it. The
  default symbol and the handle names now write `_`. Two things that this gives one symbol are
  refused as `Duplicate host symbol`; an export can be given its own `symbol`, but a handle cannot.
- `checkedEntry` wrapped a trailing `impl` or constant as if it were the entry.
- A member whose name has a `'` got `unbound-name` instead of `unknown-member`.
- A nested type written as a case, as in `G.Id("a")`, was said to be written `G.(x)`.

`typeDiagnostic` now marks `impl Name` and `const name`, which changed four diagnostic snapshots.
`impl` and `const` are highlighted as keywords. A `const` with no value yet keeps that color at the
top of a file and as the only item of an `impl`, but not after other items in one.
`stronglyConnected` moved to its own module, which ends an import cycle between `impls.ts` and
`dependencies.ts`.

Exported constants need nothing of their own: each is a function of no arguments, and each call
returns a new value that the host owns. A native host test releases them all and checks that
nothing stays live.

### Checks

`bunx tsc --noEmit` passed. The full suite was not run. A run of the targeted files for the
parts touched ran 5874 tests: 5518 passed, 349 were skipped (mostly compiled backends that were
not selected) and 7 failed. All 7 also fail at commit `833edf6`, before this work: one in
`compiler.test.ts`, five in `linear-lens-reads.test.ts` and one in `linear-corpus.test.ts`. The
last compares totals that were already 2 off; this work adds its 11 samples to both the totals and
the snapshot. After that update, `linear-corpus.test.ts`, the new samples in `corpus.test.ts` on
all four backends, and, with `LAMINAR_EXEC=1`, the union, mutual recursion, host export and
`impl` execution tests were run again.
