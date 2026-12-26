# Spike: store owned lenses in data

Status: proposed spike, 2026-12-25. Picks up the "Lenses in data" open question in
[owned lenses](../done/owned-lenses.md#open-questions). Not a blocker for [async syntax](async-syntax.md).

## Motivation

An owned lens is how Laminar says "this has a cleanup": it can be moved, and it ends by itself when its
scope exits, including on a throw. That makes it the natural handle for a task, a connection or a
generator. If `async f()` returns an owned lens, leaving the scope can cancel the task.

But a lens cannot go in a tuple, record, union or list. So you can hold two tasks in two `let`s, but
not one task per URL, a record of a connection and its reader, or an `Option` of an open file.

## What works today

Tried with a mock job whose cleanup prints, on the reference evaluator, TypeScript, Go and C, except
where noted:

- **A closure can smuggle a lens into data.** `[fn () { join(~a) }, fn () { join(~b) }]` is a list of
  `linear` closures that each own a lens. It checks and runs when each closure catches its own errors.
- **It stops working when a job can throw.** Calling one closure while another is live is
  `linear-live-at-throw` (checked with a tuple), because linear data must be consumed by hand. A bare
  owned lens has no such problem: it ends itself.
- **One lens over a whole group works.** The producer focuses a linear list of raw handles, and its
  cleanup walks whatever is left. A throw halfway cancels the rest:

  ```laminar
  fn group() ~{
      lens jobs <- Jobs.Nil
      cancelAll(jobs)
  }
  ```

The group covers "fetch all these URLs" with no language change, so `Task.all` or a task group should
not wait for this spike. Its limits: each library writes its own container and cleanup, all members
share one lifetime, and they cannot be mixed into ordinary data.

## The question

Can data that contains an owned lens **end itself** the way a bare owned lens does? If it must be
consumed by hand, this adds little over closures. If it ends itself, dropping a value can run user
code, which Laminar otherwise allows only at the end of a lens. That is the real cost to judge.

## What to find out

1. **Kind.** Such data would be a third kind: it cannot be copied or shared, but may be dropped, and
   dropping it runs cleanups. The solver already separates `Copyable` from `Droppable`, so it may be
   "not `Copyable`, but `Droppable`". Check that a generic function that drops an `a` can then be
   used with it, and what happens to data holding both a lens and a linear value.
2. **Effects.** Ending a lens can have effects, and for a task it may suspend. A generic function that
   drops an `a` would gain effects its signature does not mention. This is the likeliest dealbreaker.
3. **Dropping.** The typed IR has a `drop-place` cleanup. Find out whether it can end the lenses inside a
   value on every backend, in a defined order, on normal exit, on a throw, and in partly matched data.
4. **Access.** Moving a lens out by `match` seems clear. Decide what `~r.conn` means for a stored lens
   (probably a reborrow of its focus), and what `:=` does with the lens it replaces.
5. **Spelling.** `[~a]` is a parse error now. `own ~A` could be the type in data and `~a` the move.

## Scope

- Owned lenses only. Borrowed lenses stay out of data; that would need lifetimes.
- Same-type lenses (`own ~A`) only, not `own A/B`.
- Start with tuples, then one recursive type (`List`). Leave out `Vector`, channels, and the host boundary.
- Checker and reference evaluator first. Look at C on paper before writing any backend code.

## Done when

There is a short note in `docs/spikes/` that answers the five questions and recommends one of:

- **Do it:** with a plan. These should work on the reference evaluator: a list of jobs where the second
  one throws and the rest are cancelled, a tuple dropped without being matched, and a generic `drop`.
- **Don't:** because of effects or hidden cleanup. Then document the group pattern above as the answer,
  and consider putting a reusable group in a library.

Stop early if question 2 has no good answer.
