# Compose owned lenses into larger ones

Status: proposed, 2026-12-25. Answers the "Lenses in data" open question in
[owned lenses](../done/owned-lenses.md#open-questions): don't store lenses in data. Build one larger
lens over the smaller ones, as `~(a, b)` already does for borrowed lenses. Not a blocker for
[async syntax](../done/tasks/async-syntax.md).

## Motivation

An owned lens is how Laminar says "this has a cleanup": it can be moved, and it ends by itself when its
scope exits, including on a throw. That makes it the natural handle for a task or a connection. We also
want to hold several at once: a pair of tasks, an optional file, one task per URL.

A lens stored in data would need data that runs cleanup code when dropped, and generic code would gain
effects its signature does not mention. A composed lens has neither problem: it is still a lens, so its
type says that it ends and what ending it may do.

## What works today

Tried with a mock job whose cleanup prints "cancel". The first and last also ran on TypeScript, Go and
C; the others only on the reference evaluator.

- `fn startBoth(p, q) { ~(start(p), start(q)) }` returns an owned lens on the pair. After
  `let (a, b) = ~startBoth(1, 2)`, a throw while using `a` still cancels `b`.
- `~Some(start(n))` and nested tuples work the same way.
- `fn both(own ~a, own ~b) { ~(a, b) }` combines two existing lenses into an owned pair, which can be
  passed to an `own ~` parameter.
- **Any number of lenses:** a `cons(own ~head, own ~tail)` moves both focuses into a temporary list and
  puts them back when it ends. A recursive `startAll(ns)` built on it returns one owned lens over a
  whole list. When the second job throws, the third is cancelled.

## Gaps

1. **Composing locals in place.** Passing `~(a, b)` to an `own ~` parameter is `borrowed-lens-move`, even
   when `a` and `b` are both owned. It should move both, as the `both` helper does.
2. **Splitting.** `let (a, b) = ~pair` gives borrowed parts, even from an owned pair, so one part cannot
   be handed to a task. Decide whether destructuring an owned lens can move its parts out.
3. **Recursive types.** A composed lens is fixed, since it has no storage for the whole value, so
   `~Jobs.More(start(1), Jobs.Nil)` is `not-replaceable`. The `cons` above avoids this with a temporary,
   but must handle the list coming back as `Nil`, which needs a spare value for the head. A lens with a
   fixed spine and replaceable elements would remove that, and allow `~[start(n), ...startAll(rest)]`.
4. **Borrowed match on linear payloads.** `match ~jobs { Jobs.More(job, rest) -> ... }` is
   `linear-unconsumed`, so a list of linear handles cannot be walked in place. Check whether this is a bug.
5. **Captured lenses and throws.** Probably a checker bug. When an owned lens focuses a `type linear`
   value, a closure cannot capture it and lend it to a call that throws:

   ```laminar
   // open(n) returns an owned lens on a `type linear Conn`; read(mut ~conn) can throw Failed
   let conn = ~open(1)
   let mut job = fn () { read(~conn) }     // linear-live-at-throw: `conn` is still live
   ```

   The same call outside a closure is accepted, and so are a closure over a non-linear focus, catching
   inside the closure, and moving the lens to a function first (`fn readAll(own ~conn) { read(~conn) }`).
   In all of those the lens ends itself on the throw. This matters for tasks, whose bodies are closures.
6. **Ending order.** `~(start(p), start(q))` ends in the order written, but `both` ends in reverse. Pick
   one; reverse matches nested scopes.

## Suggested order

Start with 5, 1 and 4, which look like missing cases of existing rules. Then decide 2 and 6. Treat 3 as
the actual spike: work out the type of a list lens with a fixed spine, on the checker and reference
evaluator only, and stop if it needs more than one new kind of lens.

Spike results: [composing owned lenses](../spikes/composing-owned-lenses.md).
