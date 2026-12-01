# A focus operation for borrowed constructor patterns

Status: implemented (2026-11-29). Written 2026-11-21, revised against the current code
before implementation. Follows step 3 of [mutable boxes](mutable-boxes.md). The
typed-IR instruction is specified in [focus-spec.md](../done/focus-spec.md).

The motivation is **intelligible generated code**, not speed. A reader of the Go or C
for `bump` should see "add one to the head, recurse on the tail", not a payload copy,
a `Backing` struct and a rebuild. Performance may improve, but it is not the criterion.

## Summary

A borrowed match (`match ~xs { [head, ...tail] -> ... }`) is a projection of the owner
into its fields, like `fst(~pair)` or `v[i]`. The typed IR instead encodes it with
`aslens`: move the owner out, bind its fields in a temporary tuple, lend the copies,
rebuild the constructor at the end of the scope, and prove by verification that the
rebuild restores what was taken apart.

This plan adds a `case-focus` instruction: a case over an owner lens whose arms borrow
views of the matched fields. The owner is never emptied, so there is nothing to prove
about putting it back together. Backends choose a physical form per arm: when every
field keeps its layout, the field views are the owner's own storage and nothing is
copied or rebuilt. When a field changes layout, the owner is rebuilt once, when the
focus ends. `aslens` stays for user-written `lens x <- ...` temporaries, where
restoration really is arbitrary.

The source language does not change. The first version left the normalizer and the
checker alone too; they now produce and check the focus directly.

## Where things stood before this work

Already implemented, in C and Go:

- **Box reuse** (`retains`/`reuses`, [mutable boxes](mutable-boxes.md)).
- **A concrete-only in-place form** (`inPlace` on an `aslens`). For a same-layout match
  whose root constructor binds every field, the temporary's storage is the box payload.
  `bump` emits no payload copy, no `Backing` struct and no rebuild in its `cons` arm.
  This was "option 3" in the first version of this plan.
- **Lens-valued cases**: arms of a match that returns a lens retain their boxes, and a
  returned lens points into them (forwarding joins).

Not done: the typed IR still moves the owner out and rebuilds it. The generated code
shows it:

- `bump`'s `[]` arm writes `nil` back over `nil`, and the owner's header is written
  back after the `cons` arm although it did not change.
- `find` in `examples/deep-update.lm` builds a closure in its `None` arm whose only job
  is that same no-op write. Because one arm returns a closure, every caller has to test
  for a callback.
- A match with a literal or nested sub-pattern gets no in-place form at all.
- The backends carry repairs for a rebuild that does not happen (`scatteredHomes`,
  `constructedBy`, retained owners).

### What changed since the first version

- Declared unions are gone. `List` and `Option` are union-backed types, and before
  specialization patterns may be `variant` or `record`. `erase-unions.ts` and
  `erase-records.ts` rewrite them, so by the time representations are inferred every
  focus pattern is a tuple, constructor, literal or drop.
- Checked exceptions: a `throw` inside a borrowed arm has to restore the owner on the
  way out, so the focus must be something an unwind step can end. Box reuse currently
  gives up inside `try`.
- The sources moved into `src/frontend`, `src/typed-ir`, `src/representations`,
  `src/concrete-ir` and `src/backends`.
- The Zig backend does not compile `aslens` today and is out of scope.

## Scope: every borrowed pattern

`aslens` is for user-written `lens pat <- value; body`: an arbitrary put-back body.
Borrowed patterns have three entry points in `src/frontend/normalize-borrowed.ts`:
`match ~x`, `let <pattern> = ~x` when the pattern contains a constructor, and a
lens-typed parameter whose pattern contains one. All three become a `case` on a name
for the borrowed lens, with each arm marked as a focus arm.

So one rule in the checker and one in `lower-typed.ts` cover all of them, for tuple,
nested, literal, record and whole-value patterns, in plain-valued and lens-valued
matches.

### Checking a focus arm

The arm keeps the pattern the source wrote, so every pass that asks what an arm binds
needs no special case. The normalizer adds `focus.written`, the same pattern binding
nothing. The checker matches the pattern, lends a view in its shape, binds its names
as aliases into the view, and when the arm's lens ends rebuilds the matched shape from
the view, recording the types on `focus.written`. `lower-typed.ts` reads `pattern`
and `written` off those two trees.

The checker still holds the owner empty while a focus is open. Nothing moves at run
time, but a `throw` out of an arm, and the join of lens-valued arms, use that state.
So `lower-typed.ts` still ignores the owner when it chooses what a `try` drops, and
`branches[].held` still marks it for a lens-valued match.

## Mental model

The owner is *inaccessible* while a borrow is live. The checker already enforces that.
The IR does not need to represent the owner as empty, because nothing can observe it.

## Design

### Typed IR

`case-focus` takes the owner's lens and has `case`-like arms. Each arm names a **view
place** and a **loan**. The view holds the matched fields, in the same tuple shape the
public pattern already binds, so arm bodies are lowered exactly as before. The arm
body's cleanup releases the loan like any other borrow, which ends the focus.

That makes the focus an ordinary borrowed loan whose capability is "write these fields
back into that owner". Release, unwind on `throw`, deferred release in a lens-valued
arm, and the escape check all use the verifier's existing rules. The first spec
planned a separate capability with its own per-arm bookkeeping and estimated 250–400
verifier lines; this needs one small capability kind. See
[focus-spec.md](../done/focus-spec.md).

### Representation inference

No new `LensRep` kind is needed. The view place gets `reps.thin(readView, writeView)`,
as the `aslens` output does today, and its thin backing already records `same-layout`
or `separate-slots`.

### Concrete IR and lowering

Each concrete arm states its physical form:

- **`in-place`**: the view has equal read and write layouts and the owner's storage is
  addressable. The view is the owner's storage: `&box->item0`, a union field, or the
  owner itself. Ending the focus does nothing but end the owner's lens.
- **`rebuild`**: some field changes layout. The backend copies fields into locals, and
  when the focus ends it constructs the new value and writes the owner once.

`verify-concrete.ts` checks the form against the layouts.

A constructor lens (`lens-construct`, or a call that returns one) has a tag and field
pointers but no storage of its own. Focusing it binds the view to those pointers, and
there is nothing to write back.

## Phases

Done, one commit each. Phases 1 to 3 produced `case-focus` only when asked, so the old
and new forms ran side by side over the same programs.

1. **Typed IR.** The instruction, its verifier rules, reference semantics, the
   recognizer in `lower-typed.ts`, and the passes that only traverse typed IR.
2. **Concrete IR, `rebuild` only.** Representations, concrete lowering and
   verification, and C and Go lowering that behaved as the expansion did.
3. **`in-place`** in C and Go.
4. **Default** for every borrowed pattern.
5. **Delete** the typed `reconstruction*` fields and their verifier check, box reuse
   (`retains`/`reuses`/`inPlace`, `markBoxReuse`) and the backend repairs
   (`scatteredHomes`, `constructedBy`, retained owners).

Later (2026-12-01):

6. **Direct checking.** The normalizer stops expanding a borrowed pattern into a
   temporary lens and a rebuild expression, and the checker checks the focus itself.
7. **Box reuse in `rebuild` arms**, in C. This also fixed a heap overflow: the new box
   was allocated with the old payload's size, so a field that grew wrote past it.

## What the implementation turned out to need

- The verifier change is one capability kind (`focus`) plus entering an arm. Release,
  unwinding, lens-valued joins and the escape check needed no new rules.
- No pattern shape needed separate staging: tuple, nested, literal, record and
  whole-value patterns and all three entry points came with the recognizer.
- A backend arm is opened along its pattern and closed when its loan is released.
  Closing answers the original value when every changed part was written through an
  address, so "the owner was not written" falls out and needs no separate analysis.
- In the `rebuild` form, a forwarding join could leave a retired view holding values
  local to an arm's callback. Closing a focus now clears its view.

## Risks

- **Mixed fields.** An arm where some fields change layout and others do not uses
  `rebuild` for the whole arm.
- **Nested patterns.** `cons(Some(x), rest)` is one focus with a pattern tree, so
  there is no inner focus whose pointer could dangle. The path into the box must stay
  valid while the focus lives, which the owner's exclusivity guarantees.
- **Reordering.** Go's locals pass may move loads. Reading a field through a pointer
  after a callee writes it must not be hoisted or forwarded.
- **Aliasing.** `in-place` relies on the single-owner invariant that `dup` copies every
  allocation. In dual mode, shared storage is read-only and cannot be an owner here.

## Testing

- The emitted code for `bump` has no payload copy, no `Backing` struct for the tail,
  no `nil` rebuild and no header write-back, in C and Go.
- `find` builds no closure for its `None` arm.
- The reference evaluator and both backends agree on the corpus, with the old and new
  forms side by side during migration (`LAMINAR_EXEC=1`).
- Aliasing: `dup` a list or tree, update one copy through a focus, and check both.
- Type-changing fields, mixed fields, literal and nested patterns, a `throw` out of a
  borrowed arm and lens-valued matches each have a sample and are ASan clean in C.
- The verifiers reject a focus whose owner is used while it is live, whose view is not
  restored, or that claims `in-place` when the layouts differ.
- Readability: review the output for `examples/bump.lm` and a tree update as text.

## Not done

- Box reuse in Go `rebuild` arms. A payload that changes type needs a new Go type,
  and so a new allocation without `unsafe`. The case where only the union around it
  changes type could keep the box, but is not done.
- Removing the checker's empty-owner state while a focus is open (see
  [Checking a focus arm](#checking-a-focus-arm)).
