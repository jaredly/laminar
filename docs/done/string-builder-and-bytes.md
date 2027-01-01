# Plan: string builders and bytes

Status: done, all nine phases, 2027-01-01. Written 2026-12-31. Task: [String builders and a Bytes
type](tasks/string-builder-and-bytes.md). The [language guide](../language-guide.md#string-builders-and-utf-8-bytes) and
[builtin modules](../builtin-modules.md#string-builders-and-utf-8-bytes) document the result. Method calls do not borrow a
lens receiver yet, so read `b.append(x)` below as `StringBuilder.append(~b, x)`.

## Goal

Appending to text is amortized O(1), and text converts to and from UTF-8 bytes, with the same
results on every backend.

```laminar
fn digits(mut ~out, i) {
    if i < 10000 {
        StringBuilder.append(~out, i)
        StringBuilder.append(~out, ",")
        digits(~out, i + 1)
    }
}

let mut out = StringBuilder.empty()
digits(~out, 0)
let text = StringBuilder.take(~out)      // `out` is empty again

let mut bytes = String.toUtf8("h\u00e9")     // Vector(U8): [:104u8, 195u8, 169u8:]
let back = String.fromUtf8(~bytes)           // Result.Ok("h\u00e9")
```

(Literal and escape spellings here are shorthand.)

## The API

| Member | Type | Cost |
| --- | --- | --- |
| `StringBuilder.empty` | `() => mut StringBuilder` | no allocation |
| `StringBuilder.append` | `(mut ~StringBuilder, a) => ()` where `Display(a)` | amortized O(length of the text) |
| `StringBuilder.take` | `(mut ~StringBuilder) => String` | O(length) |
| `StringBuilder.byteCount` | `(~StringBuilder) => Int` | O(1) |
| `String.toUtf8` | `(String) => mut Vector(U8)` | O(length) |
| `String.fromUtf8` | `(~Vector(U8)) => Result(String, {offset: Int})` | O(length) |

None of them throws. Growing a builder past the resource limit fails the way vector growth does.

## Design decisions

### Builder

1. **A builtin type, `StringBuilder`.** It is flat, like `Map` and `Set`. `String.Builder` would need
   nested builtin type names, which do not exist.
2. **An ordinary owned value, not linear.** Reading it moves it, `dup(~b)` copies the buffer, and
   dropping it frees the buffer. A linear builder would have to be finished on every path, including
   throws, for a value that holds only memory. It has no equality, hash, display, schema or host
   boundary form.
3. **One `append`, for every displayable value.** `b.append(x)` adds exactly what `"${x}"` would:
   `String`, `Char`, every number, `Bool` and tuples of these. It consumes `x` as interpolation does.
   There is no `appendInt`, `appendChar` or `appendQuoted`. Strings inside tuples are already quoted
   by the display rules, and interpolation needs nothing else.
4. **`take` empties the builder; nothing consumes it.** It works the same on a local, a field or a
   lens parameter, and the place is never left empty. To read the contents and keep them, write
   `dup(~b)` and take from the copy.
5. **Capacity is not observable.** No `reserve`, matching growable vectors.
6. **Interpolation does not write into a builder specially.** `b.append("x=${n}")` builds a
   temporary string and appends it. That is still linear overall. Fusing the two is a later
   optimization if the benchmark asks for it.

### Bytes

7. **There is no `Bytes` type. Bytes are `Vector(U8)`.** The host boundary already carries
   `Vector(U8)` as bytes, and the JSON and schema codecs already use it. A second container would
   need its own indexing, slicing, ownership and boundary rules, and conversions to the first.
   Length, indexing (`b[i]`), slicing (`Vector.slice(start, end, ~b)`, a lens that shares storage), `dup`, equality
   and errors (`IndexOutOfBounds`, `InvalidSlice`) are the vector ones. Appending comes from
   [growable vectors](../plans/growable-vectors.md).
8. **Decoding is strict and returns `Result`.** Overlong forms, surrogates, values above U+10FFFF,
   stray continuation bytes and truncated sequences are errors. `offset` is the index of the first
   byte of the first ill-formed sequence. Nothing is replaced with U+FFFD. A byte order mark and NUL
   are ordinary characters. A lossy decoder can be added later.
9. **`fromUtf8` borrows and copies.** Decoding part of a buffer is
   `String.fromUtf8(~Vector.slice(start, end, ~bytes))`, with `offset` counted from the slice.
   The result never shares the vector's storage, since the vector can change afterwards.
10. **No endian helpers.** Reading and writing a `U32` or `U64` is expressible with the word
    operations. It belongs in a later bundled library.

### Implementation

11. **Natives, not bundled Laminar.** `stringBuilderNew`, `stringBuilderAppend`,
    `stringBuilderTake`, `stringBuilderByteCount`, `stringToUtf8`, `stringFromUtf8`. A builder
    written over `Vector(U8)` would depend on growable vectors and would copy byte by byte.
12. **Reference, TypeScript, C, Go and direct Wasm.** `linear`/`js` and Lean reject the new natives,
    as they do `Map` and `Set`.

## Relation to growable vectors

Nothing here needs [growable vectors](../plans/growable-vectors.md). The `growable-vectors` branch has
changed many of the same tables and has not been merged into `main` at the time of writing, so start
after it merges if possible. Until dot calls borrow lens receivers (its phase 1), only the qualified
`StringBuilder.append(~out, x)` form works; the `out.append(x)` form then needs no further work
here, only tests.

## Phases

Each phase ends with `bun run typecheck`, `bun run format:check` and the named tests. A native lists
only the backends that implement it so far.

### Phase 1: UTF-8 natives in the reference evaluator and TypeScript (simple)

Done.

- Add `stringToUtf8` and `stringFromUtf8` to `src/runtime-imports.ts`,
  `src/frontend/builtin-table.ts` (members of `String`), `builtin-docs.ts` and
  `src/native-semantics.ts`. `stringFromUtf8` takes a read-only lens.
- Evaluator (`src/eval-typed.ts`) and `src/backends/ts/`. Write the validator by hand in one place
  and return the offset. `TextDecoder` does not report one, and strips a byte order mark by default.
- Tests: a new `test/string-bytes.test.ts` with one vector program: empty, ASCII, 2, 3 and 4 byte
  scalars, NUL, byte order mark, every ill-formed class of decision 8 with its offset, a slice, and
  round trips. Add the same cases to `src/backend/runtime-spec.ts`.

### Phase 2: UTF-8 natives in C and Go (simple)

Done.

- C: move the validator now in `backends/c/boundary-marshal.ts` (`lm_utf8_valid`) into the string
  runtime, have it return the offset, and use it from both places.
- Go: a `utf8.DecodeRune` loop, which reports ill-formed input as `(RuneError, 1)`.
- Cover native values (`let f = String.toUtf8`) and drops of the input and result.
- Tests: the phase 1 vectors on C and Go, with leak counters.

### Phase 3: UTF-8 natives in direct Wasm (complex)

Done.

- A `Vector(U8)` is either inline bytes or one boxed slot per byte, depending on the storage plan
  (`lower/storage.ts`, and see the same split in `lower/wire.ts`). Both natives must work with both,
  and must not change which plan a program gets.
- Use `memory.copy` for the inline case. Write the validator in the Wasm runtime.
- Tests: the phase 1 vectors, once with a program that keeps inline storage and once with one that
  does not.

### Phase 4: builder type and reference evaluator (complex)

Done.

- Add `StringBuilder: 0` to `src/frontend/type-names.ts` and its description to `builtin-docs.ts`.
- Add the four natives. `stringBuilderAppend` requires `Display` of its second argument; use the
  native bound support added for `Map`.
- Constraints (`src/frontend/constraints.ts`): `Copyable` and `Droppable`; not `Comparable`,
  `Display` or `Hashable`.
- Reject it at host boundaries and in `derive schema` with a clear diagnostic.
- Evaluator: a value holding the text and its byte count. Teach `dup`, drop, `report` and the REPL.
- Tests: a new `test/string-builder.test.ts`: every displayable type compared with interpolation,
  `take` then reuse, `dup` independence, a builder in a field, a vector and a `List`, a lens
  parameter, a linear record that holds one, and the rejected cases (append on a shared binding,
  equality, interpolating the builder).

### Phase 5: TypeScript (simple)

Done.

- A `StringBuilder` class in `backends/ts/runtime.ts` that concatenates onto one JavaScript string
  and tracks the UTF-8 byte count. Reserve the name, map the type, and add copying, following what
  phase 4 of [Map and Set](map-and-set.md) did for its classes.
- Tests: the phase 4 tests on `ts` and `ts-browser`.

### Phase 6: concrete layout and C (complex)

Done.

- Add a `string_builder` layout kind to the concrete IR and verifier, following the `map` kind.
- C: a heap cell holding the existing `string_builder` struct. Append reuses `appendValue` and the
  `builder_*` functions, so no temporary string is made. `take` is `builder_finish` followed by a
  reset.
- Ownership: drop frees the buffer, `dup` copies it, and a shared read must not see a later append
  (follow `table_share`).
- Check that the text and parts are evaluated before the builder is lent, so that
  `b.append(b.byteCount())` is right.
- Tests: the phase 4 tests, leak counters, and an append loop whose `copied_bytes` counter grows
  linearly.

### Phase 7: Go (simple)

Done.

- A struct holding a `[]byte`. Append displayed text; `take` returns `string(buffer)` and truncates.
  `dup` copies the slice. Do not use `strings.Builder`, which panics when copied by value.
- Tests: the phase 4 tests on Go.

### Phase 8: direct Wasm (complex)

Done.

- A box `{data, length, capacity}` with doubling growth. `take` copies into a new string box.
- The arena does not free an outgrown buffer, and region reclamation must not release a buffer that
  an outer builder still holds. Reuse whatever growable vectors did for the same problem.
- No cached data address may survive an append.
- Tests: the phase 4 tests, and a long append and `take` loop with a bounded `heapsize`.

### Phase 9: documentation, example and benchmark (simple)

Done. The example is [`string-builder.lm`](../../examples/language/string-builder.lm), and the
[benchmark](../../bench/string-builder/README.md) has the numbers. The builder's time grows linearly on C and direct
Wasm. On Go an append costs about twice as much at 4 million pieces as at 256,000.

- Language guide, cheatsheet, `docs/builtin-modules.md`, the backend feature matrix, and the
  "Fast string building" and bytes rows of [self-hosting](../spikes/self-hosting.md).
- An example under `examples/`.
- Replace the hand-written UTF-8 check in `examples/platforms/go-http/platform/Http.lm` with
  `String.fromUtf8`.
- `bench/string-builder/`: append many short pieces with a builder and with `s = "${s}x"`, on C, Go
  and Wasm, at several sizes. Record that the builder's time grows linearly.

## Out of scope

A `Bytes` type, lossy decoding, endian helpers, `reserve`, fusing interpolation into `append`, and
moving the JSON or schema printers onto the builder. Substring and search operations are
[string access](../tasks/string-access-and-search.md).
