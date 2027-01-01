# Spike: composing owned lenses

2026-12-25. Answers [the task](../tasks/composing-owned-lenses.md). Gaps 1, 3, 4 and 5 are
prototyped on this branch, with tests in `test/composed-lenses.test.ts`. Gaps 2 and 6 are
recommendations.

**Composition works, and needs no new kind of lens.** This now checks and runs:

```laminar
fn startAll(n) ~{match n {0 -> []
 _ -> [start(n), ...startAll(n - 1)]}}

let js = ~startAll(2)
let a = ~start(7)
take(~[a, ...js])       // `take(own ~js)` ends all three
```

| Gap | Outcome | Reference, TypeScript, Wasm | Go, C |
| --- | --- | --- | --- |
| 1. Compose locals in place | fixed | works | works |
| 2. Split an owned pair | recommend no | | |
| 3. Recursive types | prototyped | works | refused, see below |
| 4. Borrowed match on linear payloads | was a bug, fixed | works | works |
| 5. Captured lens and throws | was a bug, fixed | works | works |
| 6. Ending order | recommend reverse | | |

## What was wrong

- **5.** A captured lens was not marked as storage its own end deals with, as locals and parameters
  are. A throw therefore counted its linear focus as lost.
- **4.** A borrowed match is checked against a copy of its pattern with every name replaced by `_`,
  and each `_` counted as dropping a value. A `_` over a lens now drops nothing. This also removes a
  needless `Droppable` bound from functions that match a lens, so one signature in
  `test/union.test.ts` became more general.
- **1.** Only a lens with a single binding could move. A tuple or constructor of lenses now moves when
  every part is owned. The backends needed no change.

## Two older soundness bugs, also fixed

Both were accepted by the checker on main and then failed at run time:

- `match ~Some(a) { x -> x := None }` replaced a lens that has no storage for the whole value
  (`Constructor lens tag mismatch`).
- A closure could empty its captured lens and then throw. The cleanup ran on nothing; TypeScript
  printed `close Symbol(laminar-empty)`. It is now `unrestored-lens-on-throw`, as for a local.

## Gap 3: the fixed spine

A lens built from constructors was already "fixed": its whole value cannot be replaced. That flag now
also covers parts in fields **declared** as the same type. In `More(Job, Jobs)`, `job` can be replaced
and `rest` cannot. A fixed lens can then go in a recursive field, because nothing can replace it there.

- Only the declaration counts. `Some(Some(a))` is still `not-replaceable`, since that field is a type
  variable and generic code may replace it.
- A function that replaces a tail (`rest := Nil`) now asks for a replaceable lens, so passing it a
  composed one is `replaceable-mismatch`. It still takes real storage.
- `~[a, b]` and `~[a, ...rest]` are three grammar rules. They work for borrowed places too.

Limits:

- **Go and C** refused it when this was written. They copy a constructor lens into a temporary, and a
  recursive case is boxed. The temporary now has a box of its own, so they run it too.
- Mutually recursive types, and recursion through a tuple or another type (`Node(List(Tree))`), are
  still `not-replaceable`.
- The IR verifier allows the nesting but does not itself check that a tail is never replaced. Only
  the checker does.
- The tree-sitter grammar and the language guide do not have the list form yet.

## Recommendations

**Gap 2: do not split.** An owned pair may have a single cleanup that needs both parts:

```laminar
fn duo(n) ~{
    lens (x, y) <- (n + 0, n + 1)
    say("close ${x} ${y}")
}
```

Its type is the same as that of `~(start(1), start(2))`, so allowing a split needs a second kind of
owned lens. Since locals now compose in place, code that wants separate parts can hold them
separately and compose them when needed.

**Gap 6: end in reverse.** Today the order depends on how the lens was built:

- `~(start(1), start(2))` ends 1, 2, and so does moving locals with `~(a, b)`.
- `both(~a, ~b)` and two nested `let`s end 2, 1.
- `startAll(3)` ends in the order started, but if starting fails part way, what has started ends in
  reverse.

Reverse makes all of these agree. It changes how tuple and constructor lenses finish in the reference
evaluator and every backend, and the expected output of tests that pin the order. It is best done
before async syntax makes the order visible to users.

## Still borrowed

Naming a composite loses ownership: after `let p = ~(a, b)`, `p` can neither move nor be captured. Compose
at the call, or return it from a function such as `both`. Making the `let` move its parts is the
natural next step, but it would also stop `a` and `b` being used after `p` ends.

## Next steps

1. Review and merge this branch. The fixes for 1, 4 and 5 are commits of their own; the fix for
   `x := None` is part of the fixed spine commit, since both use the same flag. (simple)
2. Reverse the ending order on every backend. (simple, but wide)
3. Constructor lenses over boxed cases in Go and C. (complex)
4. Tree-sitter and guide support for list lenses. (simple)

Seen on the way, and not caused by this: replacing a tail in real storage does not build on Go. See
[the task](../done/tasks/go-boxed-payload-write.md).
