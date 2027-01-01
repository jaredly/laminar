# Plan: number parsing, formatting, and float bit access

Status: proposed, 2026-12-31. Task: [Number parsing, formatting, and float bit
access](../tasks/number-parse-and-format.md).

## Goal

Source programs convert between text and every numeric type, and reach a `Float`'s IEEE-754 bits,
with the same results on every backend.

```laminar
Int.parse("-42")                 // Option.Some(-42)
U8.parse("256")                  // Option.None
U32.parseHex("DEADbeef")         // Option.Some(3735928559)
Float.parse("2.5e-3")            // Option.Some(0.0025)
Int.toString(-42)                // "-42"
U64.toHex(255u64)                // "ff"
Float.toString(0.1 + 0.2)        // "0.30000000000000004"
Float.toBits(1.0)                // 0x3FF0000000000000 as U64
Float.fromBits(bits)
```

(`255u64` is shorthand here; write the literal however a `U64` is written at the time.)

## The API

| Member | On | Type |
| --- | --- | --- |
| `parse` | `Int`, `U8`, `U32`, `U64`, `Float` | `(String) => Option(T)` |
| `parseHex`, `parseBinary` | `Int`, `U8`, `U32`, `U64` | `(String) => Option(T)` |
| `toString` | `Int`, `U8`, `U32`, `U64`, `Float` | `(T) => String` |
| `toHex`, `toBinary` | `Int`, `U8`, `U32`, `U64` | `(T) => String` |
| `toBits` | `Float` | `(Float) => U64` |
| `fromBits` | `Float` | `(U64) => Float` |

None of them throws.

### Accepted text

The whole string must match. No surrounding whitespace, no `_`, no leading `+`, no radix prefix.

- Signed integers: `-?[0-9]+`. Unsigned integers: `[0-9]+`, so `-0` is rejected. Leading zeros are
  allowed.
- `parseHex` and `parseBinary` take the same shape with their own digits; hex takes either case.
  `Int` takes a sign and a magnitude (`-ff` is -255), not a two's-complement pattern.
- Out of range is `Option.None`. Nothing wraps or saturates.
- Floats: `-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?`, or exactly `NaN`, `Infinity`, `-Infinity`.
  `.5`, `5.`, `inf` and `nan` are rejected.
- A finite float token is rounded to nearest, ties to even. One that rounds past the largest finite
  `Float` is `Option.None`. One that underflows is a zero with the token's sign.

### Printed text

- Integers: decimal, or lowercase hex, or binary; `-` then the magnitude; no prefix, padding or
  grouping. The least `Int` prints its full magnitude.
- `Float.toString` is the display form used by interpolation (`NaN`, `Infinity`, `-Infinity`, `1`,
  `1e+21`), **except that `-0.0` prints `-0`**, so that `Float.parse(Float.toString(x))` returns the
  same `Float` for every `x` that is not a NaN.

## Design decisions

1. **`Option`, not `Result`.** There is one way to fail that a caller can act on. An error payload
   (position, overflow or syntax) can be a separate member later.
2. **Decimal, hex and binary are separate members, not a radix argument.** A radix argument needs an
   answer for radix 1 or 37. Octal and other radices are left out.
3. **Parsing and integer formatting are bundled Laminar** in `laminar:number`
   ([number-library.ts](../../src/frontend/number-library.ts)). There is one definition of the
   grammar and rounding, and no `strtod`, `strconv` or `Number()` edge cases to reconcile. Direct
   Wasm gets it without a hand-written parser. The cost is a `List(Char)` per parse until
   [string access](../tasks/string-access-and-search.md) lands, when the walk can change without
   changing the API.
4. **`Float.parse` is the converter JSON decoding already has.** `jsonDecimalConvert` and its big
   integers in [schema-library.ts](../../src/frontend/schema-library.ts) move to the number library,
   and the schema code calls `Float.parse`. A fast path handles the common case: at most 15
   significant digits and a decimal exponent within ±22 is one exact multiply or divide.
5. **`toString` is interpolation.** No second float formatter. When
   [Number::toString in Laminar](../tasks/number-to-string-in-laminar.md) lands, `Float.toString`
   follows it with no change here.
6. **`toBits` and `fromBits` are natives on `U64`.** Signed zero, subnormals and infinities are
   exact. **NaN payloads are not preserved:** `toBits` of any NaN is `0x7FF8000000000000`. Targets
   disagree on the sign and payload an operation such as `0.0 / 0.0` produces, and JavaScript does
   not promise to keep payloads. No target changes how it stores a `Float`.
7. **The library asks the target for the `Int` range.** Default TypeScript integers hold only safe
   integers and trap outside them, and a bundled library is checked once for all targets. Two
   natives visible only to `laminar:number`, `intMin` and `intMax`, let `Int.parse` return
   `Option.None` instead of trapping: the 64-bit bounds everywhere, `±(2^53 - 1)` under default
   TypeScript integers. So the same out-of-safe-range text parses on C and not on default
   TypeScript; document it.

## Phases

### 1. Float bit natives (simple) — done

Add `floatToBits` and `floatFromBits` as natives, published as `Float.toBits` and `Float.fromBits`.
Follow an existing scalar native such as `sqrt` through every table:

- `src/runtime-imports.ts` (signature, and the `ts` and `wasm` sets),
  `src/frontend/builtin-table.ts`, `builtin-docs.ts`, `src/native-semantics.ts`.
- Reference: `scalarNative` in `src/runtime-values.ts`, with a `DataView`.
- TS: `src/backends/ts/scalars.ts`. C: a `memcpy` helper. Go: `math.Float64bits` and
  `math.Float64frombits`. Wasm: `i64.reinterpret_f64` and `f64.reinterpret_i64`, which
  `encode.ts` already knows, plus the native lists in `lower/arena.ts`.
- `linear`/`js`: confirm it picks these up from the reference helpers, or add them.

Every `toBits` replaces a NaN with the canonical pattern.

Check: vectors in `src/backend/runtime-spec.ts` for ±0, ±1, the smallest and largest subnormal, the
smallest and largest normal, ±Infinity, a NaN from `0.0 / 0.0`, and `fromBits` of a non-canonical
NaN followed by `toBits`. Run `bun test ./test/backend-runtime-spec.test.ts`.

### 2. Integer parsing and formatting (complex) — done

- Add `intMin` and `intMax` with `library` visibility, and make the number library able to see them
  the way the `Task` module sees its own natives.
- In `number-library.ts`, add the integer members of the table above. Accumulate a magnitude in
  `U64`, check it against the bound before each multiply and add, then convert. Keep the digit loops
  tail recursive so that long input does not grow the stack.
- `toString` is `"${value}"`. `toHex` and `toBinary` go through `U64`, with the sign handled first so
  that the least `Int` needs no negation.
- Register the spellings, and add docs in `builtin-docs.ts`.
- Check that a member named `toString` is safe wherever the compiler looks names up in a plain
  object (`Object.prototype.toString`), including completion, hover and generated TypeScript.

Check: a new `test/number-parse-format.test.ts` running one vector program on reference, TS (default
and `--ints exact`), C, Go and Wasm: every width's bounds and one past them, empty text, lone `-`,
whitespace, `+1`, `1_000`, `0x10`, `-0` for each type, a 100,000-digit input, and
parse-of-format round trips in all three radices.

### 3. Float parsing and formatting (complex) — done

- Move `jsonDecimalConvert` and the big-integer helpers into `number-library.ts` as `Float.parse`.
  Add the `NaN` and `Infinity` spellings and the exact fast path. Tighten the grammar where the
  current code accepts more than this plan (it appears to accept `.5` and `5.`).
- JSON validates its own tokens first, so its behaviour must not change: call `Float.parse` from the
  JSON `Float` decode and delete the copy in `schema-library.ts`.
- Add `Float.toString`.
- First, test a token whose significand rounds up to `2^53` on default TypeScript integers, for
  example `9007199254740991.9999`. The current code computes `quotient + 1` in an `Int`, and `2^53`
  is not a safe integer. This is from reading the code and has not been run. If it traps, fix it in
  the moved code.

Check: add float vectors to the test of phase 2: halfway cases (`2^53 + 1`, ties both ways), the
subnormal boundary (`4.9e-324`, `2.4703282292062327e-324` and `…328e-324`), the overflow boundary
(`1.7976931348623158e308`, `1.7976931348623159e308`), more than 1,100 digits, huge exponents and
`-0`. Compare bit patterns through `Float.toBits`, and generate a fixed-seed set of random bit
patterns whose `String(x)` must parse back to the same bits. Run the schema JSON tests
(`bun test ./test/schema-json.test.ts`).

### 4. Use the bit natives in the schema codec (simple) — done

In `schema-library.ts`, replace `floatFromBits` and `pow2` with `Float.fromBits`, and `putFloat`,
`normalizeFloat`, `scaleFloat` and `wholeFloat` with `Float.toBits` and byte extraction. Encoded
bytes must not change.

Check: `bun test ./test/schema-encode-bytes.test.ts` and `./test/schema-conformance.test.ts`.

### 5. Documentation and example (simple) — done

- `docs/builtin-modules.md` (member table, grammar, printed forms, NaN rule, default TypeScript
  range) and the numeric section of `docs/language-guide.md`.
- An example under `examples/` that parses and formats numbers.
- Note in [number-to-string-in-laminar](../tasks/number-to-string-in-laminar.md) that
  `Float.toString` routes through interpolation and that `Float.toBits` is now available to it.

## Out of scope

Locale-aware or fixed-precision formatting, grouping, padding, other radices, `Char` digit helpers,
parsing from a substring or `Bytes`, and preserving NaN payloads.
