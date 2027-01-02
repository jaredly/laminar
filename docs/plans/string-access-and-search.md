# Plan: string access, slicing, and search

Status: not started. Written 2027-01-01. Task: [String access, slicing, and
search](../tasks/string-access-and-search.md).

## Goal

Ten new `String` members and `for` loops over a `String`, which work on the string itself without
building a `List(Char)`, with the same results on the reference evaluator, TypeScript, `linear`/`js`,
C, Go and direct Wasm.

```laminar
fn command(line: String): (String, String) {
    match line.indexOf(" ") {
        Option.None -> (line, "")
        Option.Some(at) -> try {
            (String.slice(line, 0, at), String.slice(line, at + 1, line.charCount()))
        } catch { InvalidSlice(_) -> (line, "") }
    }
}
```

```laminar
for i, c in line {          // `i` counts scalars from zero; `for c in line` leaves it out
    if c == ',' { Vector.push(~commas, i) }
}
```

## The API

Every index, and `end`, counts Unicode scalar values from zero, as `String.charCount` does. `n` is
the length of the text and `m` of the other string, in bytes.

| Member                | Type                                 | Result                                                   | Cost              |
| --------------------- | ------------------------------------ | -------------------------------------------------------- | ----------------- |
| `String.charAt`       | `(String, Int) => Option(Char)`      | the scalar at the index, `None` outside `[0, charCount)` | O(n)              |
| `String.slice`        | `(String, Int, Int) => String`       | scalars `[start, end)`; throws `InvalidSlice`            | O(n)              |
| `String.startsWith`   | `(String, String) => Bool`           |                                                          | O(m)              |
| `String.endsWith`     | `(String, String) => Bool`           |                                                          | O(m)              |
| `String.contains`     | `(String, String) => Bool`           |                                                          | O(n·m) worst case |
| `String.indexOf`      | `(String, String) => Option(Int)`    | start of the first occurrence                            | O(n·m) worst case |
| `String.lastIndexOf`  | `(String, String) => Option(Int)`    | start of the last occurrence                             | O(n·m) worst case |
| `String.stripSuffix`  | `(String, String) => Option(String)` | the text before a matching suffix                        | O(n)              |
| `String.replaceFirst` | `(String, String, String) => String` | first occurrence replaced                                | O(n·m + result)   |
| `String.replaceAll`   | `(String, String, String) => String` | every non-overlapping occurrence replaced, left to right | O(n·m + result)   |

All are methods too (`text.slice(1, 3)`), and values (`let f = String.indexOf`). Only `slice`
throws.

## Design decisions

1. **Scalar indices, no byte API.** It matches `charCount`, `charList` and the offset in
   `Json.Error`, and it is the only unit that cannot land inside a character. Finding a position is
   O(n). TypeScript strings are UTF-16, so byte offsets would not be O(1) there either. Byte work
   already has a route: `String.toUtf8`, `Vector.slice`, `String.fromUtf8`.
2. **`charAt` returns `Option(Char)`.** A string is not a place, so it does not follow vector
   indexing, which throws on a lens. It follows `Map.get`. The name says what is returned.
3. **`slice` throws `InvalidSlice({start, end, length})`** unless `0 <= start <= end <= length`,
   with `length` in scalars. This is `Vector.slice`'s rule and payload. Nothing is clamped and there
   are no negative indices.
4. **A slice is an owned `String` with value semantics.** Whether it shares bytes with its source is
   not observable and not promised. C copies (a string is one cell with inline bytes, and changing
   that would change the host boundary). Wasm copies. Go's `s[a:b]` and a JavaScript substring may
   share, and so may keep the source alive. The same holds for `stripSuffix` and replacement.
5. **An empty search string occurs at every scalar boundary.** So `startsWith`, `endsWith` and
   `contains` are true, `indexOf` is `Some(0)`, `lastIndexOf` is `Some(charCount)`, `replaceFirst`
   prepends, and `replaceAll("ab", "", "-")` is `"-a-b-"` (`""` gives `"-"`). This is what
   JavaScript, Go and Rust do. It differs from `split`, which keeps its current rule.
6. **`replaceFirst` and `replaceAll`, no bare `replace`.** `replace` means the first match in
   JavaScript and every match in Go and Rust.
7. **Matching is exact.** No case folding, normalization, graphemes or regexes. A combining mark is
   its own scalar, so `contains("e\u0301", "e")` is true. NUL is ordinary.
8. **All ten are natives.** Writing any of them in Laminar over the others would allocate
   intermediate strings, or put `InvalidSlice` in the signature of a function that cannot throw.
   Each backend gets one find helper and one scalar-offset helper that the ten share.
9. **Arguments are taken as `stripPrefix` takes them**: `reads(string)`, consumed by the native.
   A shared string stays usable and results are owned.
10. **`for c in text` and `for i, c in text` scan a string.** A `String` is a built-in loop source,
    as `Range` is. `c` is a `Char`, and `i` is its scalar index, so it agrees with `charAt`, `slice`
    and `indexOf`. The whole loop is O(n) and allocates nothing. A loop of `charAt(i)` or of
    `slice(rest, 1, ...)` is O(n²), and the docs must say so. There is no `break`, so a scan that
    stops early still uses `indexOf` or `split`, or recursion.
11. **`for c` and `for mut c` only.** `for mut c in text` consumes the string and binds a mutable
    `Char`, as over a `Range`. There is no `for ~c` or `for mut ~c`: UTF-8 stores no `Char` to lend.
12. **The loop runs on a cursor that no program can see.** Three internal natives take the string:
    `stringCursorEnd(text)`, `stringCursorChar(text, cursor)` and `stringCursorNext(text, cursor)`.
    The cursor is a byte offset in C, Go and Wasm, and a UTF-16 offset in the reference evaluator and
    TypeScript. Typed IR lowers the loop to the counted loop that a vector gets, with these in place
    of `size` and indexing, so no backend needs a new kind of loop.
13. **The walkers are ordinary members.** `String.walkShared` and `String.walkOwned`, with their
    keyed forms, are added to `laminar:walkers`, so a `String` satisfies the `where` clause of a
    generic function that loops over its parameter.

Natives: `stringCharAt`, `stringSlice`, `stringStartsWith`, `stringEndsWith`, `stringContains`,
`stringIndexOf`, `stringLastIndexOf`, `stringStripSuffix`, `stringReplaceFirst`,
`stringReplaceAll`, and the three internal cursor natives of decision 12.

## Phases

Each phase ends with `bun run typecheck`, `bun run format:check` and the named tests. A native lists
only the backends that implement it so far. `bun run bundled-members` if
`test/bundled-snapshot.test.ts` fails.

### Phase 1: search and replace in the reference evaluator, TypeScript and js (simple)

The six members with no indices: `startsWith`, `endsWith`, `contains`, `stripSuffix`,
`replaceFirst`, `replaceAll`.

- Register them in `src/runtime-imports.ts` (signature, semantics, backends),
  `src/frontend/builtin-table.ts`, `src/frontend/builtin-docs.ts` and `src/native-semantics.ts`.
  Follow `stringStripPrefix` everywhere it appears.
- Reference evaluator (`src/eval-typed.ts`) and TypeScript (`src/backends/ts/runtime.ts`,
  `scalars.ts`, `names.ts`) share the runtime functions. `linear`/`js`:
  `src/linear-ir/lower-linear.ts` (`linearNatives`) and `src/backends/js/runtime.ts`.
- Pass the replacement as a function, or join pieces: `String.prototype.replace` expands `$&` in a
  replacement string.
- Tests: vectors in `src/backend/runtime-spec.ts` for ASCII, multibyte, combining marks, emoji,
  NUL, empty text, empty search, overlapping matches (`"aaa"`, `"aa"`) and `$` in a replacement.
  Run `bun test ./test/backend-runtime-spec.test.ts -t 'string-'`.

### Phase 2: indexed operations in the reference evaluator, TypeScript and js (complex)

`charAt`, `slice`, `indexOf`, `lastIndexOf`.

- Convert between UTF-16 and scalar offsets by walking the string, never with `Array.from`.
- `stringSlice` is the first string native with a checked error: add it to `checkedErrors` and mark
  it `mayThrow`. Follow how vector `slice` raises `InvalidSlice` on each target.
- `Option(Int)` and the index arguments must work with both TypeScript integer modes.
- Tests: spec vectors, including every `InvalidSlice` case (negative, reversed, past the end) with
  its payload, `start == end == charCount`, and indices after multibyte scalars.

### Phase 3: C (simple)

- Helpers in `src/backends/c/strings.ts`, dispatch in `lower/natives.ts`. Write the byte search by
  hand (`memcmp`), as `memmem` is not standard C and `strstr` stops at NUL.
- Comparing UTF-8 bytes only matches at scalar boundaries, so only indices need converting.
- Each helper drops its arguments. Cover the empty string (NULL) as input and result.
- Tests: the spec vectors on C with leak counters.

### Phase 4: Go (simple)

- `src/backends/go/lower/natives.ts`, `registry.ts`, and the native name list in `calls.ts`. Use
  package `strings`, and `utf8.RuneCountInString` for offsets.
- Tests: the spec vectors on Go.

### Phase 5: direct Wasm (complex)

- Reuse `string_find`, `string_slice` and `string_has_prefix` in `src/backends/wasm/runtime.ts`.
  Add a reverse find and a scalar-offset helper. Natives go in `lower/natives.ts`.
- Classify each in `lower/arena.ts` (`PURE_NATIVES`, `FRESH_OUTPUT_NATIVES`,
  `SCALAR_RESULT_NATIVES`). A wrong class there is a use after rewind, so every string or `Option`
  result must be freshly allocated, even when it equals an input.
- Tests: the spec vectors on Wasm, plus a loop that keeps results across iterations, so that arena
  rewinding runs.

### Phase 6: loops in the checker, reference evaluator, TypeScript and js (complex)

- Add `String` to `builtInSources` in `src/frontend/infer/walkers.ts`: modes `shared` and `owned`,
  element `Char`, key `Int`, and a `noLens` message of its own. Add it to `ownerTypes` in
  `src/frontend/walker-library.ts`.
- Add the cursor natives with `internal` visibility in `src/frontend/builtin-table.ts`.
- `src/typed-ir/lower-typed.ts`: hold the string, then count a cursor from zero to
  `stringCursorEnd`. Each pass gives the natives a shared read of the string, never a `dup`, which
  would copy it. Keep the scalar index in a second counter, only where the header binds it.
- `src/specialize/method-evidence.ts`: a generic loop that turns out to be over a `String` is lowered
  the same way.
- Check `src/frontend/captures.ts` and `infer/visit/for.ts` for assumptions about the built-in names.
- Run `bun run bundled-members`, as the walker library changed.
- Tests: all four headers with `i`, the refused lens headers, ASCII, multibyte, combining marks,
  emoji, NUL and empty text, `i` compared with `indexOf`, nested loops over one string, a body that
  throws, a body that reads or assigns the source variable as the other loop sources allow, and a
  generic function given a `String`. Use `test/for-checking.test.ts`, `for-loop-ir.test.ts`,
  `for-loops.test.ts` and `for-loop-ts-js.test.ts`.

### Phase 7: loops in C and Go (simple)

- The three cursor natives in `src/backends/c/strings.ts` and `lower/natives.ts`, and in
  `src/backends/go/lower/natives.ts` (`utf8.DecodeRuneInString`).
- Tests: the phase 6 programs on C, with leak counters, and on Go (`for-loop-native-go.test.ts`).

### Phase 8: loops in direct Wasm (complex)

- The three natives in `src/backends/wasm/lower/natives.ts`, decoding as `charList` does there. None
  allocates, so they are `SCALAR_RESULT_NATIVES` in `lower/arena.ts`.
- Tests: the phase 6 programs on Wasm, including a long loop whose body allocates.

### Phase 9: ownership tests, docs and examples (simple)

- A new `test/string-access.test.ts`, on every backend: a shared string searched twice, results from
  a record field and a vector element that stay usable afterwards, dot calls and function values,
  and that `slice` on a `Vector` still resolves to the vector member.
- Update [builtin modules](../builtin-modules.md), the [language guide](../language-guide.md) and
  the [cheatsheet](../language-cheatsheet.md), with the unit, cost, empty-search and `InvalidSlice`
  rules, and `String` in the table of loop sources.
- Replace character-list scans that only cut text up: `pathOf` in `examples/servers/` and
  `demo-net`, and `go-chat/apps/BrowserInput.lm`. Replace folds over every character with a loop,
  such as `textChars` in `game-2d/platform/Draw.lm`. Check each changed app with
  `bun run laminar check`.
- Add `examples/language/string-search.lm`.
- Mark the task done and move it and this plan to `docs/done/`.
