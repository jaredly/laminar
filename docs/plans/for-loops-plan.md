# `for` loops

Add a `for` form that walks a range of integers or the elements of a vector, and lowers to a real
loop on every target.

Status: Phases 1–4 complete. Written 2026-12-28 against `9f063b6f`.

## Why

The language has no loop form, so a pass over a vector is a recursive function that carries the
index and the count. Whether it becomes a loop depends on the
[self tail call rules](../done/compiler.md#self-tail-calls), and several ordinary shapes do not
meet them: a lens on a nominal record, a `mut ~Int` written before the call, or a record copied out
of a vector and still in scope at the call. Each of those overflowed the C stack on 1,000,000
elements. An early version of `examples/platforms/game-2d/apps/asteroids.lm` crashed this way at
8,000 asteroids, before its loops were rearranged around the rules.

Of the 19 recursive loops in that game, 13 only walk a range. This one:

```laminar
fn moveAsteroids(mut ~rocks: mut ~Vector(Asteroid), i: Int, count: Int, dt: Float) {
    if i < count {
        moveAsteroid(~rocks[i], dt)
        moveAsteroids(~rocks, i + 1, count, dt)
    } else {
        ()
    }
}
```

becomes, where it is called:

```laminar
for i in 0..dup(~state.asteroidCount) {
    moveAsteroid(~state.asteroids[i], dt)
}
```

## The form

```laminar
for i in start..end { body }     // i is each Int from start up to, not including, end
for ~x in ~vector { body }       // x is a lens on each element in turn
```

`for` is an expression of type `()`.

**Ranges.** `start` and `end` are `Int`, evaluated once, left to right, before the first pass. When
`end <= start` the body never runs. `i` is a new shared binding on each pass.

**Elements.** `~vector` is any lens whose focus is a `Vector`, borrowed for the whole loop. Each
pass borrows one element, in index order, and ends that borrow before the next. `x` can be written
when the lens is writable and is read-only when it is not, as with `let x = ~v[i]` today. The body
cannot name the vector again while the loop holds it, so its length cannot change, and the loop
adds no `IndexOutOfBounds` to the function's errors.

A pool with a fixed capacity and a live count walks a slice. The slice's bounds are checked once,
before the loop:

```laminar
for ~rock in ~Vector.slice(0, count, ~rocks) {
    moveAsteroid(~rock, dt)
}
```

**Ownership.** Every binding, place and loan from outside the loop must be in the same state at the
end of the body as at its start: the same type, as full or empty, and not newly borrowed or moved.
The body may move an outer value and put one back before it ends. Anything the body creates ends
with the pass, under the rules for any block: a linear value must be consumed, a task must be
awaited, cancelled or detached, and views end. So a `once` function from outside cannot be called
in a body. A loop that runs no times leaves the state as it found it, so one check of the body is
enough.

**Accumulating.** The body may assign outer `mut` bindings and writable lenses:

```laminar
let mut total = 0
for ~x in ~values {
    total := dup(~total) + dup(~x)
}
```

**The body's value.** The value of the last expression is discarded, as for the statements before
it, so `for ... { x := 1 }` needs no trailing `()`. A linear value cannot be discarded.

**Errors, needs and effects.** Those of the body are those of the loop. A `throw` leaves the loop
after the usual cleanup of the pass it is in.

## Design decisions

- **A real loop in the IR, not a recursive function made by the front end.** A generated function
  would meet the same tail call rules this form is meant to avoid, and could not assign the outer
  bindings, since a function cannot borrow them.
- **One IR instruction, `loop`.** It holds a block that gives a `Bool`: `true` runs it again.
  Typed lowering builds both `for` forms from it, with the counter and bounds as ordinary places,
  so later passes and backends learn one thing. A `while` form or `break` could use it later.
- **`for` becomes a reserved word; `in` does not.** `in` only means something in a `for` header.
  No `.lm` program in the repository uses `for` as a name.
- **`..` is not a range value.** It is part of the `for` header only. `..` lexes as one operator
  today and nothing uses it. Operators are read greedily, so a negative end needs a space:
  `0.. -1`.
- **Only the lens form for elements.** `for x in v`, binding a copy, would hide a `dup` that the
  language otherwise makes you write.
- **No checked error for an element borrow.** The index is in range by construction. Lowering emits
  the borrow as a failure that cannot be caught, so it stays out of the inferred throws.

## Not in this plan

- `while`, `break` and `continue`. The other six loops in the game follow a linked chain, stop at
  the first match, or remove an element and look at the same index again. They stay recursive.
- Lists, strings and other collections.
- Fixing the recursive shapes that do not loop. That is still worth doing, and this form does not
  replace it.
- Field access through an index, as in `v[i].x`.

## Phases

Each phase leaves the tree passing. Until a backend's phase lands, it rejects a program with a
`loop` with a diagnostic that names the target, and never emits a recursive stand-in.

### Phase 1 — Syntax (simple) ✅

- Add the two headers to [`laminar.cst`](../../src/frontend/laminar.cst), with tree-sitter labels,
  and a `for` node to [`ast.ts`](../../src/frontend/ast.ts) and its walkers. Run
  `bun run laminar-parser`.
- The header reads a range before it reads a general expression, so `..` is never taken for an
  infix operator there.
- Update the formatter (`web/format-source.ts`), highlighting
  (`parser-generator/highlight-metadata.ts`), syntax errors and the tree-sitter golden trees.
- The checker reports `for` as unsupported for now.
- Tests: both headers parse, including calls and field reads as bounds; `for` as a name is
  rejected; formatting round-trips.

### Phase 2 — Checking (complex)

- Type the two forms. Check the body once from the state at loop entry, then require the state at
  its end to match, reusing the snapshot and join in
  [`infer/visit/case.ts`](../../src/frontend/infer/visit/case.ts).
- Report a mismatch at the loop, naming the binding and where the body moved or borrowed it.
- Carry needs, throws and effects. Handle the node in `captures.ts`, the desugarings, `pure.ts`
  and `impls.ts`.
- Tests: `rejects` cases for a value moved and not restored, a type changed by the body, the
  vector named inside an element loop, a linear value or task left over, a `once` call, and a
  lens kept past its pass.

### Phase 3 — Typed IR and the reference evaluator (complex)

- Add `loop` to [`typed-ir.ts`](../../src/typed-ir/typed-ir.ts), its printer and `nestedBlocks`.
- Lower both forms in `lower-typed.ts`. An element loop holds one loan on the vector around the
  whole loop, and one on the element inside each pass.
- Verify that the block leaves places and loans as it found them.
- Handle the instruction in `read-only.ts` and `cancellation.ts`, so a task cancelled while it
  waits inside a loop ends the views of that pass and of the loop.
- Run it in `eval-typed.ts` and `eval-tasks.ts` without growing the evaluator's stack or a chain of
  scopes per pass. A hot session must still reach a safe point in a long loop.
- Tests: results, order and cleanup against the equivalent recursion, including a throw part way
  and a `for` inside a `match` inside a `for`; 1,000,000 passes.

### Phase 4 — Optimized and concrete IR (complex) ✅

- Audit every pass that assumes a block runs at most once. A place bound outside a loop is never
  at its last use inside it: `last-use.ts` is the first to change. Also check `borrow.ts`,
  `handed.ts`, `provenance.ts`, `permissions.ts`, `focus.ts`, `expand.ts`, `simplify.ts` and the
  optimized verifier.
- Carry the instruction through `specialize/`, `representations/` and `concrete-ir/`.
- Tests: strings, lists and owned records read inside a loop and used after it; verification with
  `LAMINAR_VERIFY_IR=1`.

### Phase 5 — C and Go (complex)

- Emit a structured loop, with drops and lens restores inside each pass, on both normal and error
  exits.
- Keep the shared [tail call pass](../../src/backend/imperative/tail-calls.ts) correct for a
  function that has both: a self call inside a body is never a tail call, and a `for` before a tail
  call must not take its jump.
- Tests: the shapes under "Why", written as `for`, run over 1,000,000 elements at `-O0`; the
  owned-value cases run with `--sanitize`.

### Phase 6 — TypeScript and JavaScript (simple)

- Emit `for (;;)` from the TypeScript backend, including in generator functions that wait inside a
  body, and carry the instruction through `linear-ir/` for the `js` target.
- Tests: the shared corpus and the async cases.

### Phase 7 — Direct Wasm (complex)

- Emit `loop` and `br_if`.
- Nothing is freed on this target, so a loop that allocates each pass grows the arena. Rewind it
  per pass where the [checkpoint rules](../wasm-backend.md#arena-checkpoints-for-proven-discard-calls)
  prove that nothing survives.
- Tests: the shared corpus, and a long scalar loop whose arena use does not grow.

### Phase 8 — Lean (simple)

- Reject a program with a loop, naming the construct. Lean needs a termination argument, which is
  its own piece of work.

### Phase 9 — Documentation and use (simple)

- Document the form in the [language guide](../language-guide.md), replacing the sentence that
  says repeated work is written with recursion, and add it to the
  [backend feature matrix](../backend-feature-matrix.md).
- Rewrite the 13 range loops in `asteroids.lm` as `for`. Its headless draw log for a fixed script
  must be byte for byte what it was before.
- Move this plan to `docs/done/`.
