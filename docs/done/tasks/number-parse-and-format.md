# Number parsing, formatting, and float bit access

Status: done.

## Problem

Laminar can convert whole numbers to floats and narrow/truncate integer widths, but it cannot parse
text into a number or expose a general number-to-text operation apart from interpolation/display.
The compiler itself, CLI-style programs, benchmarks and the self-hosted probes need decimal (and
sometimes hex/binary) parsing and formatting. `String.charList` followed by a hand-written fold is
the current workaround.

Float display is also implemented separately by each runtime target, as tracked in
[Define Number::toString in Laminar](../../tasks/number-to-string-in-laminar.md). That task covers the internal
display algorithm; this task covers the source-facing conversion API and the missing numeric
helpers around it. There is also no way to get or construct a `Float`'s IEEE-754 bit pattern, which
is useful for encoding, hashing and exact round-trip diagnostics.

## Goal

Give source programs a well-defined way to convert between text and numeric values, and to inspect
float bit patterns, with consistent behavior across backends.

## Design decisions to settle

- **Parsing API and error model.** Decide the member names and locations (`Int.fromString`,
  `U8.parse`, `Float.parse`, etc.) and whether failure is `Option` (simple failure) or `Result`
  with an error payload. Decide how much input is accepted: leading/trailing whitespace, leading
  `+`/`-`, underscores, empty text, radix prefixes (`0x`, `0b`, `0o`), and whether parsing must
  consume the whole string. For bounded integers, choose saturation/truncation versus checked
  overflow (prefer an explicit failure; do not silently wrap).
- **Radix and formatting.** Decide whether formatting is decimal-only for now or supports explicit
  radices (`Int.toString(radix)`), uppercase/lowercase hex digits, and grouping/separators. Keep
  locale-specific formatting out of scope. State how the least `Int`, `U64`, negative zero, NaN
  and infinities print.
- **Float parsing and formatting semantics.** Decide whether parsing must be correctly rounded
  round-to-nearest-even on every target (and how to reconcile `strtod`, Go `strconv.ParseFloat`
  and JavaScript `Number` edge cases), whether `NaN`/`Infinity` spellings are accepted, and whether
  decimal formatting uses the shortest round-trip representation or a fixed/general format. Reuse
  the display algorithm from [number-to-string-in-laminar](../../tasks/number-to-string-in-laminar.md) where
  appropriate rather than adding a second subtle formatter.
- **Float bit access.** Decide the type and endianness-neutral shape of `Float.toBits` /
  `Float.fromBits` (for example `U64` or `(U32, U32)`), whether NaN payloads and signed zero are
  preserved, and whether this lives in this task or a small numeric-primitives companion. Check that
  every target can implement it without changing its normal float representation.
- **Implementation boundary.** Decide which conversions are compiler natives (needed to access
  runtime formatting/parsing) and which can be bundled Laminar definitions. Ensure `read`/ownership
  rules let shared strings be parsed without consuming them, and keep checked errors in effect
  rows.

## Scope

- Builtin scalar members and runtime primitives, if required, in `src/runtime-imports.ts`,
  `src/frontend/builtin-table.ts`, `src/frontend/builtin-docs.ts`, `src/native-semantics.ts`, and
  the numeric/string runtimes.
- Reference/TypeScript/C/Go/Wasm implementations (and linear/js where numeric natives are
  supported), including error behavior and ownership.
- Conformance vectors for integers at every width, min/max values, malformed strings, floats around
  subnormals/rounding boundaries, `-0.0`, NaN and infinity; docs and examples.

## Done when

- Parsing and formatting work in ordinary Laminar source without manual character-list folds.
- Malformed and overflow inputs have documented, tested outcomes on every backend; valid float
  inputs round-trip at the stated precision.
- Float bit conversion preserves the specified IEEE behavior, or its limitations are explicitly
  documented.
- The API is documented in the language guide and builtin-modules reference, and the relationship
  with [Number::toString](../../tasks/number-to-string-in-laminar.md) is clear.

## Depends on

- Nothing strictly required. Coordination with
  [Define Number::toString in Laminar](../../tasks/number-to-string-in-laminar.md) avoids duplicating display
  algorithms; the public API can land before or after that task.

## Plan

[Number parsing, formatting, and float bit access](../number-parse-and-format.md).
