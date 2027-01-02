# Builtin type modules

Builtin type members are available in every file, including single-file and browser APIs,
without an import or loader. They use the existing primitive types and prelude `List`, `Option`
and `Result` identities. Builtin imports and user `impl` blocks for these types are not
supported. `List` keeps its existing constructors and adds collection members supplied as
bundled Laminar definitions; `Result(a, e)` is the prelude nominal union `[Ok(a), Err(e)]`.

| Type | Members | Previous global names |
| --- | --- | --- |
| `Vector` | `array`, `size`, `swapElements`, `slice`, `push`, `pop`, `unshift`, `shift`, `insert`, `remove`, `append`, `truncate`, `clear` | `array`, `size`, `swapElements`, `slice` |
| `Map` | `empty`, `size`, `isEmpty`, `contains`, `get`, `getOr`, `insert`, `remove`, `clear`, `keys`, `values`, `entries`, `fromList` | none |
| `Set` | `empty`, `size`, `isEmpty`, `contains`, `insert`, `remove`, `clear`, `toList`, `fromList`, `union`, `intersection`, `difference` | none |
| `String` | `charList`, `charCount`, `byteCount`, `split`, `join`, `stripPrefix` | `charList` |
| `String` | `toUtf8`, `fromUtf8` | none |
| `StringBuilder` | `empty`, `append`, `take`, `byteCount` | none |
| `Char` | `code`, `fromCode`, `isAsciiAlpha`, `isAsciiDigit`, `isAsciiAlnum` | `charCode`, `charFromCode` |
| `Float` | `fromInt`, `round`, `floor`, `ceil`, `trunc` | `toFloat`, `round`, `floor`, `ceil`, `trunc` |
| `Float` | `fromInteger`, `abs`, `min`, `max`, `sqrt`, `sin`, `cos` | none |
| `Float` | `toBits`, `fromBits` | none |
| `Int` | `fromInteger` | `toInt` |
| `Int` | `abs`, `min`, `max` | none |
| `U8`, `U32`, `U64` | `fromInteger` | `toU8`, `toU32`, `toU64`, respectively |
| `U64` | `mulHigh` | none |
| `Bool` | `not` | `not` (operator keyword) |
| `List` | `map`, `filterMap`, `all`, `tryMap` | none (`List` collection members are new) |
| `Int`, `U8`, `U32`, `U64`, `Char`, `Bool`, `Float`, `String`, `Option`, `Result`, `List` | `compare` | none (new) |
| `Ordering` | `of`, `reverse` | none (new) |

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
vector, and a dot call `items.size()` borrows the same place; `Vector.slice(~items, start, end)`
returns a fixed lens. `Vector.slice`, `Vector.swapElements` and `fst` need a writable lens
(`mut ~items`); `Vector.size` takes a read-only one. `Vector.array` requires a copyable
initializer. `fromInteger` retains the generic `Integer` bound and truncation/sign-extension
behavior; it does not add checked conversion. Float rounding still returns `Int` and may throw
`IntConversion`. Character conversion checks Unicode scalar validity.

Members can be used as values: `let measure = Vector.size`. Each use of the top-level member
instantiates its existing generic scheme. A stored local function value follows the usual
local ownership and polymorphism rules.

`Map` and `Set` members borrow their collection first. `isEmpty`, `getOr`, `fromList` and
the Set algebra operations are bundled Laminar definitions. `Set.union(~a, ~b)`,
`Set.intersection(~a, ~b)` and `Set.difference(~a, ~b)` return owned sets. See
[Maps, sets, and hashable keys](language-guide.md#maps-sets-and-hashable-keys) for
key restrictions and ownership.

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

`Int.abs`, `Int.min`, `Int.max`, `Float.abs`, `Float.min`, `Float.max` and `Float.fromInteger` are
bundled Laminar definitions too (`src/frontend/number-library.ts`, stable module identity
`laminar:number`). None of them throws. They are also methods (`n.abs()`, `x.min(limit)`).

- `Int.abs` of the least `Int` wraps to itself, as `-x` does. Under the default TypeScript integers,
  which are limited to safe numbers, that value cannot occur.
- `Float.abs(-0.0)` is `0.0`, and `Float.abs` of NaN is NaN.
- `Float.min` and `Float.max` are NaN if either argument is NaN, and treat `-0.0` as less than `0.0`.
  So the order of the arguments never matters. JavaScript's `Math.min` and IEEE 754-2019's `minimum`
  do the same; C's `fmin` and `if a < b { a } else { b }` do not.
- `Float.fromInteger` takes an `Int`, `U8`, `U32` or `U64` and gives the nearest `Float`, halves to
  even. It is right for a `U64` past the greatest `Int`, which `Float.fromInt(Int.fromInteger(n))`
  is not.

`Float.sqrt`, `Float.sin` and `Float.cos` are natives on every backend. None of them throws.

- `Float.sqrt` is correctly rounded, so every backend gives the same result. It is NaN below zero, and
  `-0.0` for `-0.0`.
- `Float.sin` and `Float.cos` take radians and are NaN for an infinity. **Their last digits can differ
  between backends**, and between machines on one backend, because each target's own math library
  computes them: `Math` for the reference evaluator, TypeScript, `js` and direct Wasm (which imports
  `sin` and `cos` from its host, as it has no instruction for them), the C library for C, and package
  `math` for Go. Do not compare them with `==`, and do not expect a simulation that uses them to
  repeat bit for bit on another target.

### Number text and bits

`Int`, `U8`, `U32` and `U64` have `parse`, `parseHex` and `parseBinary`, and `toString`, `toHex` and
`toBinary`. `Float` has `parse` and `toString`, and `Float.toBits` and `Float.fromBits` read and write its IEEE-754 bits as a
`U64`. None of them throws. They are bundled Laminar definitions in `laminar:number`, except the bit
conversions, which are natives.

For example, `Int.parse("-42")` is `Option.Some(-42)`, `U8.parse("256")` is `Option.None`,
`U32.parseHex("DEADbeef")` is `Option.Some(3735928559)`, `Float.parse("2.5e-3")` is `Option.Some(0.0025)`
and `Float.toString(0.1 + 0.2)` is `"0.30000000000000004"`. The runnable example is
[`examples/language/number-text.lm`](../examples/language/number-text.lm).

Parsing:

- The whole string must match. No surrounding whitespace, no `_`, no leading `+`, and no radix prefix
  such as `0x`.
- Signed integers are an optional `-` and then digits. Unsigned integers are digits only, so `-0` is
  rejected for `U8`, `U32` and `U64`. Leading zeros are allowed.
- `parseHex` takes hexadecimal digits in either case, and `parseBinary` takes `0` and `1`. For `Int`,
  the sign is written separately from the magnitude, so `-ff` is -255 and not a two's-complement
  pattern.
- A number out of range is `Option.None`. Nothing wraps or saturates.
- `Float.parse` takes an optional `-`, digits, an optional fraction, and an optional exponent with an
  optional sign, such as `2.5e-3`. The spellings `NaN`, `Infinity` and `-Infinity` are also accepted.
  `.5`, `5.`, `inf` and `nan` are rejected.
- A finite `Float` token is rounded to the nearest `Float`, with halves to even. A token that rounds past
  the largest finite `Float` is `Option.None`. A token too small for any `Float` is a zero with the
  token's sign.

Printing:

- Integers print in decimal, or in lowercase hexadecimal or binary, with a `-` before a negative
  number and no prefix, padding or grouping. The least `Int` prints its full magnitude, so
  `Int.toHex(-9223372036854775808)` is `-8000000000000000` on the reference evaluator.
- `Float.toString` is the display form that interpolation uses (`NaN`, `Infinity`, `-Infinity`, `1`,
  `1e+21`), except that `-0.0` prints `-0`. So `Float.parse(Float.toString(x))` gives back the same
  `Float` for every `x` that is not a NaN.
- `Float.toBits` of any NaN is `0x7FF8000000000000`. NaN payloads are not preserved, because targets
  disagree on the payload an operation such as `0.0 / 0.0` produces. Signed zero, subnormals and
  infinities keep their bits exactly.

Default TypeScript integers hold only safe integers, `-(2^53 - 1)` to `2^53 - 1`. On the reference
evaluator, `Int` is the full 64-bit range. A `const` that parses an `Int` past the safe range does not
compile on default TypeScript: `run --target ts` reports `int-range` ("Int literal exceeds the safe
range"). The same `const` runs on the reference evaluator, and with `--ints exact` it compiles on
TypeScript.

`U64.mulHigh(a, b)` is the high 64 bits of the full 128-bit product of two `U64`s, so it is never more
than 2^64 - 2 and does not wrap.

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

The `compare` members and `Ordering.of` and `Ordering.reverse` are bundled Laminar definitions
(`src/frontend/order-library.ts`, stable module identity `laminar:order`), checked like the
`List` library. `String.compare` runs over the native `stringCompare`, which orders by Unicode
scalar value and is not the `<` operator. Tuples, closed records and closed unions get `compare`
from the compiler, with no table entry. Nominal types need `derive ord` or a `compare` member of
their own. See the [language guide](language-guide.md#ordering).

### String builders and UTF-8 bytes

`StringBuilder` is a builtin type: a mutable buffer that text is appended to. All of its members are natives.
The reference evaluator, TypeScript, C, Go and direct Wasm have them and the two UTF-8 conversions;
`linear`/`js` and Lean reject them. The runnable example is
[`examples/language/string-builder.lm`](../examples/language/string-builder.lm).

| Member | Type | Cost |
| --- | --- | --- |
| `StringBuilder.empty` | `() => mut StringBuilder` | allocates nothing |
| `StringBuilder.append` | `(mut ~StringBuilder, a) => ()` where `Display(a)` | in proportion to the appended text, amortized |
| `StringBuilder.take` | `(mut ~StringBuilder) => String` | at most one copy of the text |
| `StringBuilder.byteCount` | `(~StringBuilder) => Int` | constant |
| `String.toUtf8` | `(String) => mut Vector(U8)` | one copy |
| `String.fromUtf8` | `(~Vector(U8)) => Result(String, {offset: Int})` | one copy |

None of them throws a checked error.

- `StringBuilder.append(~out, x)` adds exactly what `"${x}"` shows, so it takes strings, characters, numbers,
  `Bool`, `()` and tuples of these. It consumes `x`. The value is evaluated before the builder is borrowed, so
  `StringBuilder.append(~out, StringBuilder.byteCount(~out))` is right.
- `StringBuilder.take(~out)` returns the text and leaves the builder empty, to use again. To read the text and keep
  it, take from a copy made with `dup(~out)`.
- A builder is an ordinary owned value. Reading it moves it, `dup` copies its text, and it can be dropped or be
  a field or an element. It has no equality, hash, display, schema or host boundary form, and its capacity
  cannot be seen or set.
- Call the members by their qualified names. `out.append(x)` does not work, because a method call
  does not borrow its receiver for a lens parameter.
- `String.toUtf8(text)` gives the bytes as an ordinary `Vector(U8)`; there is no separate type for bytes.
- `String.fromUtf8(~bytes)` is strict. Overlong forms, surrogates, values above U+10FFFF, stray continuation bytes
  and truncated sequences give `Result.Err({offset})`, where `offset` is the index of the first byte of the first
  ill-formed sequence. Nothing is replaced. A byte order mark and NUL are ordinary characters, and are kept.
- The decoded string never shares storage with the vector. To decode a part, pass a slice:
  `String.fromUtf8(~Vector.slice(~bytes, start, end))`. Its `offset` counts from the start of the slice.

`text = "${text}${piece}"` in a loop copies the whole text on every pass. A builder does not. The difference is
measured in [`bench/string-builder/`](../bench/string-builder/README.md).

### Globals and host services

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
`List`, `Char` and bundled number members resolve to the bundled Laminar definitions with the same lookup and
tooltips.
Qualification introduces no runtime records, forwarding functions, synthetic source files or
exports in the current file; bundled definitions are only added to programs that reference
them. The [completed plan](done/builtins-as-type-modules-plan.md) records native migration and
execution checks, and [the standard-library plan](done/standard-library-from-go-chat.md)
records the `List`, `Result`, text and character additions.

## Compiler-supplied modules

`Schema`, `Json` and `Rng` are ordinary Laminar type modules supplied by the compiler rather than loaded
from disk. `Schema` joins a program that writes `derive schema`; `Json` and `Rng` are imported
explicitly with a bare `import Json` or `import Rng` (a local module named `Json.lm` is imported with
`./Json`). All are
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

`Rng` is a seeded pseudo-random number generator (`src/frontend/rng-library.ts`):

```laminar
import Rng

fn main() {
    let mut rng = Rng.seeded(42)
    let die = Rng.int(~rng, 1, 7)
    let x = Rng.float(~rng) * 800.0
    Console.print("${die} ${x}")
}
```

- `Rng.seeded(seed)` starts a generator from any `Int`. The same seed gives the same sequence on every
  backend. A program that wants another sequence each run needs a seed from its platform.
- `Rng.next(~rng)` is the next 64 random bits, as a `U64`.
- `Rng.float(~rng)` is a `Float` in `[0.0, 1.0)`: a multiple of 2 to the -53, each equally likely.
- `Rng.int(~rng, low, high)` is an `Int` in `[low, high)`, each equally likely. It gives `low` if the
  range is empty, instead of throwing.
- `Rng` holds one `U64`, so it can be a field of an application's state, and `dup(~rng)` makes a copy
  that gives the same numbers again.

The generator is SplitMix64. It is not for secrets: a few outputs give away the rest.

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
