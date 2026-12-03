# The `try` print

A `match` on an outcome whose `Ok` arm is the continuation and whose `Raised` arm only unwinds
prints as straight-line code. The printed linear IR shows a guarded call that may throw as a
`let`:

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

prints as

```
let (t4, !back0) = try{+player1, =board5} @[](t3, board1)
let (r6, player4) = @dup(player1)
let board4 = back0(r6)
drop t4
Ok((), player4, board4)
```

This is a **printer form only**. The `match` node stays the canonical IR. The verifier, the
emitter and the lowering are unchanged; [`print-linear.ts`](../src/linear-ir/print-linear.ts)
recognises the shape and lays it out differently. There is no parser, so the form only has to
be unambiguous to a reader.

## Syntax

```
let <payload> = try{<entries>} <outcome>
```

- `<payload>` is the `Ok` arm's pattern with the `Ok(...)` wrapper removed: `()` for no items,
  the pattern itself for one, `(a, b)` for several. A `!` mark is shown where the variable is
  bound, as everywhere else.
- `<outcome>` is what the printer would otherwise write for the match's scrutinee: a call when
  the binding is folded into the match, otherwise a variable.
- On success, the rest of the enclosing block follows, and the `let` binds the payload. The
  whole `try` line plus that rest is the success continuation.
- On `Raised(e, ...)`, the entries say what happens to the error's payload variables and to
  the live outer variables, then the match re-raises `Raised(e, <tail>)`. The error variable
  is implicit: it is always the first item of the raised form and is never printed.
- `try{}` is the common case `Raised(e) -> Raised(e)`.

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

## Entries

| Entry | Source | Effect on the failure path |
| --- | --- | --- |
| `-x` | bound by the `Raised` pattern | drop `x` |
| `--x` | bound outside the arm | drop `x` |
| `+x` | bound outside the arm | add `x` to the raised tail |
| `=x` | bound by the `Raised` pattern | pass `x` into the raised tail |

The same name cannot appear twice; every variable the arm consumes is listed exactly once.
The four tags state provenance and disposition, which a reader can also derive from where the
variable is bound; they make the failure path readable without searching.

**Order.** Drops come first, stably partitioned into `-` then `--`. Drops are effectless at
this level (a lens discard has already become a call, and a body containing one does not
qualify), so this ordering is cosmetic. Then the raised tail's items after the error come in
order, tagged `+` or `=`. The order of `+` and `=` is **semantic**: it is the order of the
`Raised` items and must not be regrouped. A function `fn f(~x, ~y)` that throws after using
only `~x` returns `Raised(e, x, y)`, which prints `{=x, +y}`: the passed item comes before the
added one.

The full annotation of an arm

```
Raised(e3, num10, bytes12) ->
    drop num10
    drop foul5
    Raised(e3, what4, bytes12)
```

is `try{-num10, --foul5, +what4, =bytes12}`.

## Recognition

A `let` statement `S` at the end of a block `B`, binding a single variable `t` and with
`B.result.id === t.id`, whose value is a `match` with exactly two arms:

1. `construct Ok(items)` with body `K`;
2. `construct Raised([e, ...ps])` with body `U`, where `e` and every `p` in `ps` are a
   `bind`.

Additionally `t` must have exactly one use (the block result). `U` must be exactly:

- zero or more `drop v` statements, then
- a final `let r = construct Raised([e, ...out])` with `U.result.id === r.id`.

Every var in `out` and every dropped var must be consumed exactly once, and the consumed set
must equal `{e} ∪ ps ∪ free(U)`. No value may be bound inside `U` except `r`: a statement such
as `let () = back0(a0)` or `let t = Pair(a2, b0)` before the construct disqualifies the match.
A dropped variable that is marked `must` also disqualifies it, so the fault stays visible.

`free(U)` is the set of variables `U` names that are neither the pattern's nor `r`. Since the
only statements are drops and the construct, the completeness check reduces to: every `p` in
`ps` is dropped or in `out`, and every free variable is dropped or in `out`, with no
repetition.

If any condition fails, the match prints exactly as a `match`. That includes malformed IR: the
fallback keeps a fault visible instead of discarding the arm that contains it.

Recognition is structural because the printer sees only the `LinearProgram`, not the
lowering's `outcomes` set. A user union whose constructors happen to be `Ok` and `Raised` and
whose match has this exact shape would print as `try`; the shape is the error protocol's, and
the print remains a faithful description, so this is accepted rather than adding provenance to
the IR.

## Which matches qualify

- **Guard matches** from `splitOn` in [`lower-linear.ts`](../src/linear-ir/lower-linear.ts),
  where the `Ok` body is the continuation. This is the main case.
- **Second matches over a body's outcome** from `closeBranches`/`attempt`, when the `Raised`
  arm is a pure drop and re-raise. The scrutinee prints as a variable. Example: the `@poke`
  snapshot ends `match t0 { Ok(pair1) -> Ok((), pair1); Raised(e1, pair2) ->
  Raised(e1, pair2) }`, which prints
  ```
  let pair1 = try{=pair2} t0
  Ok((), pair1)
  ```
- Pass-on matches that `removePassingOn` leaves in place qualify the same way.

## Printing and folding

The printer collects every view before laying out any block, because the position test needs
the enclosing block and the folding needs to know which variables the entries name.

- The view is a `TryView` in a `WeakMap` keyed by the match expression: the scrutinee, the
  `Ok` pattern and body, and the entries.
- A `+` variable is **pinned**: a binding that the annotation names must not be folded, or the
  entry would print a literal instead of a name. The fold's single-use test also rejects a
  pinned variable.
- The `Ok` payload pattern is declared before the continuation is printed, since the
  continuation reads those variables. The `Raised` pattern's variables, including the error,
  are declared afterwards, in pattern order, so variable numbers match the `match` print. The
  `Raised` arm itself is not printed: its drops and construct are represented only by the
  entries.

## Out of scope

These keep the `match` print:

- a `Raised` arm with any statement other than a drop or the final `Raised` construct:
  owned-lens put-backs (`let () = back1(b0)`), release cleanups, or a value built before the
  re-raise (`let t = Pair(a2, b0); Raised(e, t)`);
- a catch or translate handler: the error is dropped, inspected (`match e0 { Big(n) -> n }`)
  or replaced;
- a match whose result is not the enclosing block's result, such as one later destructured and
  joined (`let (t2, a3, b3) = match ...; drop t2; (a3, b3)`);
- a match whose `Raised` arm has a `must` variable dropped, or that is otherwise malformed.
