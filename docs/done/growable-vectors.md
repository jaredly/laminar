# Plan: growable vectors

Status: complete.

## Goal

`Vector(a)` can change length, with method calls:

```laminar
try {
    let mut queue = [:1, 2:]
    queue.push(3)
    queue.unshift(0)
    let last = queue.pop()      // Option.Some(3)
    let first = queue.shift()   // Option.Some(0)
    (last, first, queue)        // queue is [:1, 2:]
} catch {
    _ -> (Option.None, Option.None, [::])
}
```

| Member               | Result      | Errors             | Cost                |
| -------------------- | ----------- | ------------------ | ------------------- |
| `v.push(x)`          | `()`        | none               | amortized O(1)      |
| `v.pop()`            | `Option(a)` | none               | O(1)                |
| `v.unshift(x)`       | `()`        | none               | O(n)                |
| `v.shift()`          | `Option(a)` | none               | O(n)                |
| `v.insert(i, x)`     | `()`        | `IndexOutOfBounds` | O(n)                |
| `v.remove(i)`        | `a`         | `IndexOutOfBounds` | O(n)                |
| `v.append(other)`    | `()`        | none               | O(length of other)  |
| `v.truncate(length)` | `()`        | none               | O(elements dropped) |
| `v.clear()`          | `()`        | none               | O(n)                |

`append` consumes `other`. `truncate` to a length that is not shorter does nothing, and a negative
length counts as 0. `truncate` and `clear` drop elements, so they do not take linear elements.
`insert` accepts `i == size`.

## What exists today

- `[:push:]` consumes a vector and returns a longer one. It builds literals and is not visible in
  source.
- `[:pop:]` takes the last element through a lens. Only `for mut x` loops use it, and they know the
  vector is not empty.
- C already has `{elements, length, capacity}` and doubles the capacity. Go and TypeScript use
  growable host arrays.
- Direct Wasm has a `{data, length}` header and `[:push:]` copies every element, so building a
  literal there is quadratic.
- The reference evaluator's `[:push:]` copies the items.
- The checker already rejects the two dangerous cases. A resize while an element or slice view is
  live is `use-while-borrowed`. Replacing a `Vector.slice` view as a whole is
  `replaceable-mismatch`, so a slice cannot reach a member that takes `mut ~Vector(a)`.

## Design decisions

1. **`Vector` itself becomes growable.** There is no separate growable type. A second sequence type
   would split every API, and C, Go and TypeScript already pay for capacity.

2. **A dot call borrows the receiver of a lens-first member.** `v.push(x)` means
   `Vector.push(~v, x)`. Today a known nominal receiver never borrows, and only a `where` clause
   does. This changes the language: it applies to user `impl` members too. The rules are the ones
   `where` clauses already have: the receiver is a place, and a member that writes needs a `mut`
   binding or a `mut ~` lens. An index place (`grid[i].push(x)`) is included, since adjacency lists
   and buckets need it. `~r.m()` keeps its meaning: it borrows the call's result, not `r`.

3. **Every `Vector` member takes the vector first.** `swapElements(i, j, ~v)` and
   `slice(start, end, ~v)` become `swapElements(~v, i, j)` and `slice(~v, start, end)`, so that they
   work as methods. This breaks existing source. There is no compatibility spelling.

4. **`pop` and `shift` return `Option`.** Popping an empty vector is an ordinary way to end a work
   list, so it is not an error. `insert` and `remove` take an index, and fail as `v[i]` does.

5. **`shift` and `unshift` are O(n).** They move elements inside one buffer. An O(1) version needs a
   start offset or a ring buffer in every layout, and every index, slice and boundary copy would pay
   for it. Advancing the data pointer is not enough: Wasm allocates from an arena, so a queue would
   grow without bound. A `Deque` type can be written later if a program needs one.

6. **Three natives; the rest is Laminar.**

   - `vectorPush(mut ~v, x)`: the public `Vector.push`.
   - `vectorTakeLast(mut ~v)`: today's `[:pop:]`, for a vector known not to be empty.
   - `vectorMove(mut ~v, from, to)`: moves the element at `from` to `to` and shifts those between
     them by one. Both indexes are known to be in bounds. It is `memmove` in C and Wasm, `copy` in
     Go.

   The last two are visible only to a bundled `laminar:vector` library, as the task natives are to
   `Task`. No native copies or drops an element, so linear elements work everywhere except
   `truncate` and `clear`, which drop in Laminar where the checker can see it.

7. **Capacity is not observable.** There is no `reserve` or `capacity`, and a vector never shrinks
   its buffer.

`[:push:]` stays as the value form for literals and constants.

## Phases

Each phase ends with `bun run typecheck`, `bun run format:check` and the named tests.

### Phase 1: dot calls borrow lens receivers (complex) — complete

- In `src/frontend/methods.ts` and inference, allow a `~` first parameter on a known nominal
  receiver, and elaborate the call as the qualified call with `~receiver`. Reuse what `where` clause
  evidence does (`lensReceiver`). Keep `own ~` receivers rejected.
- Accept variables, fields and index places. An index receiver has to be seen by
  `normalizeVectors` (`src/frontend/normalize-vectors.ts`) or elaborated after it; today a bare
  `v[i]` receiver is `index-value`.
- Errors: a temporary as receiver, a shared binding with a writing member (`plain-lens`).
- Check that argument reads happen before the receiver is lent, on every backend: `v.push(v.size())`.
  The qualified form type-checks in both argument orders today.
- Check that `normalizeAssignments` still treats `v.size()` as a harmless read, as it does
  `Vector.size(~v)`.
- Update the "no automatic borrowing" text in the language guide, the playground and LSP
  completions.
- Tests: `test/method-calls.test.ts`, with `Vector.size` and user members.

### Phase 2: receiver-first `swapElements` and `slice` (simple) — complete

- Change the signatures in `src/runtime-imports.ts`, then every argument-position assumption: the
  evaluator, concrete lowering, representation inference, the four emitters, `vector-access.ts`,
  Wasm direct access, and `runtime-spec.ts`.
- Migrate all `.lm` sources, tests and docs.
- Tests: the runtime-spec helper vectors and the vector tests on every backend. Grep for the old
  spelling to finish.

### Phase 3: natives in the reference evaluator, TypeScript and `js` (complex) — complete

- Add `vectorPush` and `vectorMove` to `runtime-imports.ts`, `builtin-table.ts`, `builtin-docs.ts`
  and `native-semantics.ts`, listing only the backends that implement them. Give `vectorTakeLast` a
  library binding. All three require a replaceable lens; `[:pop:]` accepts a fixed one today.
- Evaluator (`src/eval-typed.ts`): mutate in place.
- TypeScript: add push, take and move to the `Vector` class in `backends/ts/runtime.ts`, keeping the
  hole count right.
- `js` and linear IR.
- Audit whatever assumes a vector's length or storage is fixed: `backends/ts/vector-access.ts`
  (trusted element storage and hoisted reads), `typed-ir/read-only.ts`, and the `share` flag on
  copies. A resize is a write. C shares reference-counted buffers between copies marked `share`, so
  a push to one of them would be wrong.
- Tests: push to a literal, an empty vector, `Vector.array(0, x)`, a field, a vector inside a
  vector, a lens parameter; a shared copy stays unchanged; rejected while an element, a slice or a
  loop holds the vector.

### Phase 4: C and Go (simple) — complete

- C: lens push reuses the `vectorPush` helper in `backends/c/lower/vectors.ts` and stores the
  vector back, as `popElement` does in `calls.ts`. Move is a `memmove`.
- Go: `append` and `copy`, beside `lowerPop` in `lens-natives.ts`. A slice view's capped capacity
  still holds: `slice` ends at `end`, so an `append` to a view moves it, and a copy's array is its
  own.
- Cover native values too (`let f = Vector.push`), in `native-wrappers.ts`.
- Tests: the phase 3 tests on C and Go, with leak counters for string and linear elements.

### Phase 5: direct Wasm (complex) — complete

- Change the header to `{data, length, capacity}`: construction, `array`, `slice` (capacity equals
  length), clone, the wire bridge, `loader.ts` and `boundary.ts`.
- Grow by doubling, for both the lens push and `[:push:]`. Handle planned inline element storage
  (`lower/storage.ts`). Move is a `memory.copy` of `stride` bytes per element.
- The arena does not free a plain allocation, so check what becomes of an outgrown buffer in
  `lower/arena.ts`: region reclamation must not release a new buffer that an outer vector now holds.
- Audit `lower/access.ts`: no cached data address or length may survive a resize.
- Tests: the phase 3 tests, `test/wasm/vector-storage.test.ts` with resizes, and a long
  push/shift loop whose `heapsize` stays bounded.

### Phase 6: the `laminar:vector` library (simple) — complete

- Add `src/frontend/vector-library.ts` beside `list-library.ts`: `pop`, `unshift`, `shift`,
  `insert`, `remove`, `append`, `truncate` and `clear`.
- `insert` and `remove` throw `IndexOutOfBounds({index, length})` themselves. Source can raise it.
- `pop` and `shift` must infer no errors and no effects.
- Verify that `pop`, `remove` and `append` check for linear elements, including an `Option` that
  holds one. Verify `truncate` and `clear` reject them with a message that names the member.
- Tests: every member on every backend, empty and boundary indexes, first-class use
  (`let f = Vector.pop`), dead code elimination for programs that use none.

### Phase 7: docs and measurement (simple) — complete

- Language guide ("Lists and vectors", the errors table), cheatsheet, `builtin-modules.md`, the
  backend feature matrix, and the `Vector` rows in `spikes/self-hosting.md`.
- An example that uses a vector as a stack and as a queue.
- Measure the vector benchmarks before phase 3 and after phase 6, mainly Wasm, where the header
  grows. Time a `shift` loop against a `memmove` baseline on C.

## Out of scope

- A `Deque` with O(1) `shift`.
- `reserve`, shrinking, and `map`, `filter` or `sort` on vectors.
- Method calls on a receiver whose type is not yet known. `fn f(mut ~x) { x.push(1) }` needs an
  annotation or a `where` clause, as today.

## Outcome

- `append` drains `other` with a `for mut` loop, which also consumes the emptied vector, so it takes
  linear elements.
- `insert` does not take linear elements: it can throw while it holds the new one. Its error, and
  those of `truncate` and `clear`, name the member.

## Measurements

Windows 10, comparing `main` at `7307d4d7` with this work. Medians of 9 runs; timings on this
machine varied by about 30% either way.

- Vector benchmarks (`heap`, `heap-swap`, `mergesort`, `hash-map`, `ring-queue`, `crc32`,
  `adler32-view`) at size 4096, on direct Wasm and C: same output, and no consistent change in time.
- Wasm module size grew by 1 to 24 bytes.
- 50,000 pushes then 50,000 shifts on C: 1690 ms, against 1726 ms for a hand-written `memmove` loop.
