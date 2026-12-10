# Print a `try` form for outcome matches

Status: implemented, 2026-12-02.

Related: [linear IR](../linear-ir.md), [`try` sketch](../linear-try.md),
[printer](../../src/linear-ir/print-linear.ts),
[lowering](../../src/linear-ir/lower-linear.ts).

## Goal

The printed linear IR should show a guarded call that may throw as straight-line code. A
match on an outcome

```
match @[](t3, board1) {
    Ok(t4, !back0) -> {
        let (r6, player4) = @dup(player1)
        let board4 = back0(r6)
        drop t4
        Ok((), player4, board4)
    }
    Raised(e3, board5) -> Raised(e3, player1, board5)
}
```

should read

```
let (t4, !back0) = try{+player1, =board5} @[](t3, board1)
let (r6, player4) = @dup(player1)
let board4 = back0(r6)
drop t4
Ok((), player4, board4)
```

This is a **printer form only**. The `match` node stays the canonical IR. The verifier,
the JavaScript emitter, the mutation tests, and the lowering are unchanged; the printer
recognises the shape and lays it out differently. There is no parser, so the form only has
to be unambiguous to a reader.

The rejected alternative was a new `Expr` node. That would need verifier rules, emitter
support and damage coverage for a construct with no new semantics, for output that only
the printer consumes.

## Syntax

```
let <payload> = try{<entries>} <outcome>
```

- `<payload>` is the `Ok` arm's pattern with the `Ok(...)` wrapper removed: `()` for no
  items, the pattern itself for one, `(a, b)` for several. A `!` mark is shown where the
  variable is bound, as everywhere else.
- `<outcome>` is what the printer already writes for the match's scrutinee: a call when
  the binding is folded into the match, otherwise a variable. The latter happens when the
  match is the second match over a body's `Ok`/`Raised`, as in the `@poke` snapshot.
- On success, the rest of the enclosing block follows, and the `let` binds the payload.
  The whole `try` line plus that rest is the success continuation, so the block's result is
  the continuation's result. There is no trailing `{ ... }` form.
- On `Raised(e, ...)`, the entries say what happens to the error's payload variables and
  to the live outer variables, then the match re-raises `Raised(e, <tail>)`. The error
  variable is implicit: it is always the first item of the raised form and is never
  printed.
- `try{}` is the common case `Raised(e) -> Raised(e)`.

The example above is the full annotation from the sketch:

```
Raised(e3, num10, bytes12) ->
    drop num10
    drop foul5
    Raised(e3, what4, bytes12)
```

prints as `try{-num10, --foul5, +what4, =bytes12}`.

A chain of guards flattens, with no braces:

```
let (r7, bytes9) = try{=bytes14} @putLE(28, 24, 2, bytes8)
drop r7
let r8 = try{+bytes9} @pixelBytes()
let (r9, bytes10) = try{=bytes13} @putLE(34, r8, 4, bytes9)
drop r9
let (r10, bytes11) = try{=bytes12} @putLE(38, 2835, 4, bytes10)
drop r10
@putLE(42, 2835, 4, bytes11)
```

(The sketch's two `{` after the last calls were a typo; they are removed.)

## Entries

| Entry | Source | Effect on the failure path |
| --- | --- | --- |
| `-x` | bound by the `Raised` pattern | drop `x` |
| `--x` | bound outside the arm | drop `x` |
| `+x` | bound outside the arm | add `x` to the raised tail |
| `=x` | bound by the `Raised` pattern | pass `x` into the raised tail |

The same name cannot appear twice; every variable the arm consumes is listed exactly once.
The four tags only state provenance and disposition, which a reader can also derive from
where the variable is bound; they make the failure path readable without searching.

**Order.** Drops come first, stably partitioned into `-` then `--`. Drops are effectless at
this level (a lens discard has already become a call, and a body containing one does not
qualify), so this ordering is cosmetic. Then the raised tail's items after the error come
in order, tagged `+` or `=`.

The order of `+` and `=` is **semantic**: it is the order of the `Raised` items. They must
not be regrouped. A function `fn f(~x, ~y)` that throws after using only `~x` returns
`Raised(e, x, y)`, which prints `{=x, +y}`: the passed item comes before the added one.

## Recognition

A `let` statement `S` at the end of a block `B`, binding a single variable `t` and with
`B.result.id === t.id`, whose value is a `match` with exactly two arms:

1. `construct Ok(items)` with body `K`;
2. `construct Raised([e, ...ps])` with body `U`, where `e` and every `p` in `ps` are a
   `bind`.

Additionally `t` must have exactly one use (the block result). `U` must be exactly:

- zero or more `drop v` statements, then
- a final `let r = construct Raised([e, ...out])` with `U.result.id === r.id`.

Every var in `out` and every dropped var must be consumed exactly once, and the consumed
set must equal `{e} ∪ ps ∪ free(U)`. No value may be bound inside `U` except `r`: a
statement such as `let () = back0(a0)` or `let t = Pair(a2, b0)` before the construct
disqualifies the match. A dropped variable that is marked `must` also disqualifies it, so
the fault stays visible.

`free(U)` is the set of variables `U` names that are neither the pattern's nor `r`. Since
the only statements are drops and the construct, the completeness check reduces to: every
`p` in `ps` is dropped or in `out`, and every free variable is dropped or in `out`, with no
repetition.

If any condition fails, the match prints exactly as it does today. That includes malformed
IR: the fallback keeps a fault visible instead of discarding the arm that contains it.

Recognition is structural because the printer sees only the `LinearProgram`, not the
lowering's `outcomes` set. A user union whose constructors happen to be `Ok` and `Raised`
and whose match has this exact shape would print as `try`; the shape is the error
protocol's, and the print remains a faithful description, so this is accepted rather than
adding provenance to the IR.

## Which matches qualify

- **Guard matches** from `splitOn` (`lower-linear.ts:1818`), where the `Ok` body is the
  continuation. This is the main case.
- **Second matches over a body's outcome** from `closeBranches`/`attempt`, when the
  `Raised` arm is a pure drop and re-raise. The scrutinee prints as a variable. Example:
  the `@poke` snapshot ends `match t0 { Ok(pair1) -> Ok((), pair1);
  Raised(e1, pair2) -> Raised(e1, pair2) }`, which prints
  ```
  let pair1 = try{=pair2} t0
  Ok((), pair1)
  ```
- Pass-on matches that `removePassingOn` leaves in place qualify the same way.

## Printing and folding

The change lives in `print-linear.ts`.

1. **Collect views before laying out any block.** Walk every block and record a `TryView`
   in a `WeakMap` keyed by the match expression. The walk is block-aware, because the
   position test needs the enclosing block; recurse into lambdas and every arm body.
   The view is:

   ```ts
   type Entry = { tag: '-' | '--' | '+' | '='; var: Var };
   type TryView = {
       value: Var;
       okPattern: Pattern; // the Ok arm's pattern; its items are the payload
       okBody: Block;
       entries: Entry[];   // drops first, then the raised tail in order
   };
   ```

2. **Pin the `+` variables.** The fold must not inline a binding that the annotation
   names. `this.dropped` already covers `-`/`--` (the arm's drops are in the IR), but a
   `+` variable bound by a `let` of a constant or global with hint `t` would otherwise be
   folded, and the annotation would print a literal instead of a name. Add a `pinned` set
   of every `+` variable over all views, and extend the fold's `single` test to
   `uses === 1 && !dropped.has(id) && !pinned.has(id)`.

3. **Hook `lines(block)`.** Replace the normal statement loop and trailing result when the
   block has a view:
   - print the statements before `S`, skipping those the fold took;
   - declare the `Ok` payload pattern and remember its text;
   - compute `this.lines(view.okBody)` and append those lines;
   - declare the `Raised` pattern's variables, including the error, in pattern order;
   - build the entries with `this.ref` and emit
     `` `let ${payload} = try{${entries}} ${this.ref(view.value)}` ``.

   Declaring the `Ok` pattern before `lines(okBody)` is required: the continuation reads
   those variables. Declaring the `Raised` pattern afterwards mirrors the order the old
   print used, so existing variable numbers do not churn. Text is assembled in the new
   order after the names are fixed.

4. **Do not print the `Raised` arm** (`U`). Its drops and construct are represented only
   by the entries. Its variables are still declared so `linearNames` and diagnostics keep
   the same names.

No other file changes. `linear-ir.ts`, `verify-linear.ts`, `emit.ts` and `lower-linear.ts`
are untouched.

## Out of scope

These keep the `match` print:

- a `Raised` arm with any statement other than a drop or the final `Raised` construct:
  owned-lens put-backs (`let () = back1(b0)`), release cleanups, or a value built before
  the re-raise (`let t = Pair(a2, b0); Raised(e, t)`);
- a catch or translate handler: the error is dropped, inspected (`match e0 { Big(n) -> n }`)
  or replaced;
- a match whose result is not the enclosing block's result, such as one later destructured
  and joined (`let (t2, a3, b3) = match ...; drop t2; (a3, b3)`);
- a match whose `Raised` arm has a `must` variable dropped, or that is otherwise malformed.

If the shape is wanted for handlers with calls later, the natural extension is to allow an
explicit handler body after the entries. That is a separate design; do not pre-build it.

## Tests

Add `test/linear-try.test.ts` with hand-built `LinearProgram`s printed through
`printLinearProgram`, so each rule is tested without depending on the lowering:

- `try{}` for a plain re-raise;
- each of `-`, `--`, `+`, `=`;
- the mixed annotation in the sketch's order;
- a zero-item and a one-item `Ok` payload, and a `!` mark in the payload;
- the interleaved tail `{=x, +y}`;
- a match not in result position keeps its `match`;
- a `Raised` arm with a call, with a constructed final, and with a dropped `must` keeps
  its `match`;
- a catch handler keeps its `match`;
- a `+` variable bound by an otherwise foldable constant stays declared (the pin);
- malformed IR (a second use in the arm) keeps its `match`.

Update every linear snapshot that prints a qualifying match. The files today are
`test/__snapshots__/linear-throws.test.ts.snap` and
`test/__snapshots__/linear-lowering.test.ts.snap`; check the other `linear-*` snapshots
when the suite is run. Review each diff: the IR is unchanged, so a change is a printing
change only, and variable numbers should be stable.

Targeted commands (do not run the whole suite):

```sh
bun test test/linear-try.test.ts test/linear-throws.test.ts test/linear-lowering.test.ts
bun test test/linear-throws.test.ts test/linear-lowering.test.ts --update-snapshots
```

`linear-mutation.test.ts` and `linear-corpus.test.ts` need no update: the first damages IR,
and the second's snapshot holds unsupported samples, not printed text.

## Documentation

- Rewrite `docs/linear-try.md` as the contract: the corrected syntax (no stray `{}`), the
  entry table, ordering, recognition, and the out-of-scope list. Use "added" for `+`.
- In `docs/linear-ir.md`, mention the fold under **Printed form** and cross-reference
  `linear-try.md` from **Errors**.
- Mark this plan implemented when the work lands.

## Acceptance

- The examples above print exactly as shown, including `try{}` and the flattened chain.
- No IR, verifier, emitter or runtime change; all linear tests pass with only printing
  snapshot updates.
- Every qualifying match in the throws snapshots uses `try`; every excluded shape still
  prints as a `match`.
- `linearNames` still names every variable the old print named, so diagnostics point at
  the same names.
- The new tests cover each entry, each exclusion, and the folding pin.
