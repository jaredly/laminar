# Builtin type modules

Builtin type members are available in every file, including single-file and browser APIs,
without an import or loader. They use the existing primitive types and prelude `List`, `Option`
and `Result` identities. Builtin imports and user `impl` blocks for these types are not
supported. `List` keeps its existing constructors and adds collection members supplied as
bundled Laminar definitions; `Result(a, e)` is the prelude nominal union `[Ok(a), Err(e)]`.

| Type | Members | Previous global names |
| --- | --- | --- |
| `Vector` | `array`, `size`, `swapElements`, `slice` | same member names |
| `String` | `charList`, `charCount`, `byteCount`, `split`, `join`, `stripPrefix` | `charList` |
| `Char` | `code`, `fromCode`, `isAsciiAlpha`, `isAsciiDigit`, `isAsciiAlnum` | `charCode`, `charFromCode` |
| `Float` | `fromInt`, `round`, `floor`, `ceil`, `trunc` | `toFloat`, `round`, `floor`, `ceil`, `trunc` |
| `Int` | `fromInteger` | `toInt` |
| `U8`, `U32`, `U64` | `fromInteger` | `toU8`, `toU32`, `toU64`, respectively |
| `Bool` | `not` | `not` (operator keyword) |
| `List` | `map`, `filterMap`, `all`, `tryMap` | none (`List` collection members are new) |

For example:

```laminar
try {
    let items = Vector.array(3, 7)
    let count = Vector.size(~items)
    let letters = String.charList("abc")
    (dup(~count), letters, Float.floor(Float.fromInt(count)))
} catch { _ -> (0, [], 0) }
```

Argument order, lens positions, polymorphism, ownership, bounds, checked errors and target
support follow the original native contracts. `Vector.size(~items)` explicitly borrows the
vector; `Vector.slice(start, end, ~items)` returns a fixed lens. `Vector.slice`,
`Vector.swapElements` and `fst` need a writable lens (`mut ~items`); `Vector.size` takes a read-only
one. `Vector.array` requires a copyable initializer. `fromInteger` retains the generic `Integer` bound and
truncation/sign-extension behavior; it does not add checked conversion. Float rounding still
returns `Int` and may throw `IntConversion`. Character conversion checks Unicode scalar validity.

Members can be used as values: `let measure = Vector.size`. Each use of the top-level member
instantiates its existing generic scheme. A stored local function value follows the usual
local ownership and polymorphism rules.

`List.map(xs, f)` applies a pure callback to each element in order and returns an owned
`List(b)`; `List.filterMap(xs, f)` keeps the values inside `Option.Some` and skips `None`;
`List.all(xs, p)` short-circuits on the first false predicate; `List.tryMap(xs, f)` stops at the
first `Result.Err` in input order and returns `Result(List(b), e)`. All four also resolve as
method calls (`xs.map(f)`). Callbacks take shared elements as values and must be effect-free and
dependency-free; checked errors thrown by a callback propagate. The bundled definitions
(`src/frontend/list-library.ts`, stable module identity `laminar:list`) are checked with the
compiler-supplied module pipeline, so single-file checking, imports, first-class references,
tooltips and unused-code elimination work without a file loader. Only reachable bundled
definitions are lowered into a program; programs that do not use these members are unchanged.
`tryMap` and the schema API share the prelude `Result` identity, so `Schema.Result` is no longer
a separate type spelling.

`Range`, `Vector` and `List` have the walkers that `for` loops use: `walkShared` and `walkOwned`, and,
but for `Range`, `walk` and `walkMut`. They satisfy the `where` clause of a function that loops over
its parameter, and the walker of a type that holds a vector or a list can call them
(`src/frontend/walker-library.ts`, stable module identity `laminar:walkers`). A loop over one of these
types calls none of them.

`String.charCount(text)` counts Unicode scalar values and `String.byteCount(text)` counts UTF-8
bytes; combining marks are separate scalars and NUL is one scalar and one byte.
`String.split(text, separator)` splits on literal, non-overlapping delimiter matches. Empty fields,
including leading, consecutive and trailing ones, are preserved; an empty separator splits into
one string per Unicode scalar (`String.split("", "")` is `[]` while `String.split("", ",")` is
`[""]`). `String.join(parts, separator)` puts the separator between neighbouring parts and builds
the result in one buffered pass, so appending many parts does not copy the accumulated prefix.
`String.stripPrefix(text, prefix)` returns `Option(String)`: `Some` of the suffix when the text
starts with `prefix`, `None` otherwise, and `Some(text)` for an empty prefix. `Char.isAsciiAlpha`,
`Char.isAsciiDigit` and `Char.isAsciiAlnum` use exact ASCII ranges (`A-Z`, `a-z`, `0-9`) and are
false for every other scalar. The string members resolve to runtime primitives because accessing
UTF-8 bytes and allocating results needs the representation; their scans and builder reuse each
target's string runtime machinery. The character predicates are ordinary bundled Laminar
definitions (`src/frontend/char-library.ts`, stable module identity `laminar:char`) over
`Char.code`, with the same loader-free checking, tooltips and reachability pruning as the `List`
library. All are also method calls where the owner is the first argument (`text.charCount()`,
`text.split(",")`, `text.stripPrefix("pre-")`, `ch.isAsciiAlpha()`).

The previous global spellings have been removed. An unbound `size` suggests `Vector.size`;
a user declaration or exposed source import named `size` works normally. `not false` remains
operator syntax alongside `Bool.not(false)`. Arithmetic, comparisons, indexing and vector
literals remain protected intrinsic operations under lexical shadowing.

The globals `dup`, `fst`, `panic`, `assert`, `assertEqual` and generic word/bit operations
remain global. Effectful host services (I/O, files, threads, channels, networking, key input
and randomness, including `heapsize`) are platform-provided: an application selects
`app { pf: platform "../path" }` and imports the platform's modules. There are no ambient
compatibility globals; a platformless program cannot resolve them. A platform adapter may
still route a declared operation to a compiler runtime service such as `runtime.print` or
`runtime.getInput`. This change does not add host-service namespaces or backend support.

The compiler's exhaustive inventory is in `src/frontend/builtin-modules.ts`. Native public
schemes are derived from `src/runtime-imports.ts` through `builtinTypes`; a native member
resolves directly to the existing native identity, such as `Vector.size` to `native/size`. The
`List` and `Char` members resolve to the bundled Laminar definitions with the same lookup and
tooltips.
Qualification introduces no runtime records, forwarding functions, synthetic source files or
exports in the current file; bundled definitions are only added to programs that reference
them. The [completed plan](done/builtins-as-type-modules-plan.md) records native migration and
execution checks, and [the standard-library plan](done/standard-library-from-go-chat.md)
records the `List`, `Result`, text and character additions.

## Compiler-supplied modules

`Schema` and `Json` are ordinary Laminar type modules supplied by the compiler rather than loaded
from disk. `Schema` joins a program that writes `derive schema`; `Json` is imported explicitly with
a bare `import Json` (a local module named `Json.lm` is imported with `./Json`). Both are
available in single-file checking, the compiler APIs, the CLI and the playground with no module
loader.

`Json` is a pure parser and printer over its own syntax tree, separate from `Schema.Input`:

- `Json.Value` is `Null | Bool(Bool) | Number(String) | String(String) | Array(List(Value)) |
  Object(List(Member))`; numbers keep their validated JSON lexeme text (never rounded through a
  machine float) and `Json.Member = {key: String, value: Value}` preserves object order and
  duplicate keys.
- `Json.parse(text)` returns `Result(Json.Value, Json.Error)` and accepts exactly one complete
  JSON document. Leading and trailing JSON whitespace is allowed; strings enforce JSON escapes
  and valid Unicode scalar values (surrogate pairs combine, lone surrogates are refused), numbers
  enforce the JSON number grammar, and unescaped control characters are refused. `Json.Error` is
  `Syntax({offset: Int, message: String})` with a zero-based Unicode scalar offset, `TooDeep`,
  `TooLarge`, or `InvalidNumber(String)`.
- `Json.stringify(value)` returns `Result(String, Json.Error)` and prints compact JSON with only
  the required string escapes and each `Number` lexeme exactly as stored. A non-JSON `Number`
  lexeme is `InvalidNumber`; exceeding a limit is `TooDeep` or `TooLarge`.
- Limits are 1,048,576 UTF-8 bytes for a document (parsed text or printed output) and 64 nested
  arrays/objects counting the outermost; `Json.maxBytes()` and `Json.maxDepth()` expose them.

`Schema.decodeJson(schema, text)` parses JSON, maps the `Json.Value` to `Schema.Input` by the
schema descriptor, and runs the same typed decoder as `Schema.decode`. `Schema.encodeJson(schema,
value)` runs `Schema.encode`, maps `Schema.Input` to `Json.Value`, and prints it. Both return
`Result(_, Schema.JsonError)`, whose cases keep JSON-level failures (`JsonFailure(Json.Error)`,
including parse syntax/limits and write limits) distinct from schema validation failures
(`ValidationFailure(List(Schema.ValidationError))`, with the ordinary error paths and codes).

The mapping follows the external schema conventions: records use their field names in
declaration order (`tag` and `items` are ordinary field names on a record), options use
`{tag: "None"}` and `{tag: "Some", value: ...}` so nested options stay distinct, enums are case
strings, and unions are `{tag: "Case", items: [payload...]}` with payloads positional. Union keys
are matched by name in any order, a nullary case may omit `items` (and accepts an empty list),
and an unknown or wrong-arity case reports `union-tag`/`case-arity`. Unknown keys, duplicate keys
and missing values are rejected. Integers keep their exact number lexeme through the schema range
check. Float tokens, including integer-shaped ones such as `42`, go through a checked decimal to
binary64 conversion: non-finite/overflowing tokens report `non-finite`, signed zero is preserved,
and output numbers use the shortest round-trip decimal form (`-0` for negative zero).
`encodeJson` prints payload-union members in code-point order (`items` before `tag`) so existing
wire consumers see a stable member order.
