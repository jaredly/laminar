# String builders and a Bytes type

Status: done. There is a builtin `StringBuilder`, and bytes are `Vector(U8)`, with no separate `Bytes` type. The rest
of this file is the original request.

## Problem

Laminar has no mutable string builder. Building a string a piece at a time therefore rebuilds or
concatenates the whole accumulated value on every step. The self-hosting notes call this out as
quadratic on C and Go ([self-hosting](../../spikes/self-hosting.md#4-the-standard-library-is-too-small-simple-but-a-lot-of-it)),
and the C runtime already has an internal `string_builder`/`builder_*` used by interpolation and
printing ([`src/backends/c/strings.ts`](../../../src/backends/c/strings.ts)). The direct Wasm runtime
has `string_concat`, which allocates on each call (`src/backends/wasm/runtime.ts`). None of that
machinery is available to ordinary Laminar code.

Byte handling is similarly limited. `String` exposes `charCount`, `byteCount`, `charList`, `split`,
`join` and `stripPrefix`, but there is no byte sequence type or UTF-8 conversion API. Programs that
need bytes use `Vector(U8)` as an ad hoc byte buffer (for example the schema/JSON codecs in
[`src/frontend/schema-library.ts`](../../../src/frontend/schema-library.ts)), and converting between
`String` and bytes requires writing UTF-8 logic by hand.

## Goal

Make appending to text and working with UTF-8 bytes ordinary, efficient source operations:

- a mutable string builder whose appends are amortized O(1) and whose finished value is a normal
  `String`;
- a byte sequence type (or a clearly defined byte-oriented companion to `Vector(U8)`) with
  conversion to and from `String` and O(1) length/access operations;
- consistent Unicode behavior across every target, with an explicit policy for invalid UTF-8.

## Design decisions to settle

- **What the builder is called and how it is owned.** Candidates are a builtin type such as
  `String.Builder` or a compiler-supplied module/type. Decide whether it is a move-only/linear
  resource that is consumed by `finish` or an ordinary mutable value that supports `dup`. The
  language already has linear types and ownership-aware lenses; a builder that cannot be duplicated
  without copying is the cleanest match to its single-owner buffer. Decide whether appending uses
  `mut ~builder` (method-style `b.append(x)`) and whether `finish(builder)` consumes it or a
  `build(~builder)` copies the current contents.
- **Builder operations.** At minimum: append a `String`, `Char`, and the standard display values
  (`Int`, `U8`, `U32`, `U64`, `Float`, `Bool`), plus a way to append a quoted/escaped value if
  interpolation needs it. Decide whether interpolation (`"${...}"`) can flow into a builder, and
  whether `String.Builder.build` clears the builder or consumes it. Keep capacity unobservable
  unless a measured need justifies `reserve`.
- **Bytes representation and relation to `Vector(U8)`.** Decide whether `Bytes` is an immutable
  value, a mutable owned buffer with index lenses, or an opaque type backed by a byte buffer. Avoid
  leaving users with two unrelated byte containers: either make `Bytes` the ergonomic byte API over
  the same storage rules as `Vector(U8)` or define explicit conversions. Settle indexing by byte,
  slicing/sharing rules, bounds errors (`Option` vs checked errors), and whether endian
  read/write helpers (U32/U64) belong in this task or a bundled helper layer.
- **UTF-8 validity.** Decide which operations validate UTF-8 and what they return for malformed
  bytes: `Result`/`Option`, replacement characters, or checked errors. `String` values should remain
  valid Unicode; a bytes-to-string conversion must not silently create invalid scalar data.
- **Where the implementation lives.** Reuse each target's existing string/builder runtime where
  possible, but expose one Laminar contract. Decide whether the builder primitives are compiler
  natives or bundled definitions over a small native append/finish core, and cover the reference
  evaluator, TypeScript, C, Go, direct Wasm, and (if in scope) `linear`/`js`.

## Scope

- Builtin type/member or compiler-supplied module definitions for the builder and bytes.
- Runtime primitives and native contracts in `src/runtime-imports.ts`, `src/frontend/builtin-table.ts`,
  `src/frontend/builtin-docs.ts`, `src/native-semantics.ts`, and the backends' string runtimes.
- Reference/TypeScript/C/Go/Wasm implementations (including ownership/drop and `dup` behavior),
  plus documentation and tests.
- A small benchmark that appends many short pieces and compares a builder against repeated
  interpolation/concatenation on C, Go and Wasm.

## Done when

- A loop that appends thousands of pieces to a builder produces the same text as the simple
  concatenation loop without quadratic copying on C, Go and Wasm; the reference and TypeScript
  paths agree.
- `String` and `Bytes` round-trip valid UTF-8 on every backend, and invalid byte sequences have
  one documented, tested outcome.
- Builder ownership, lens mutation, dropping and finishing are exercised by tests, including
  programs that pass a builder through a lens or field.
- The language guide, cheatsheet and self-hosting notes describe the new types and operations.

## Depends on

- Nothing required. It can use growable vectors internally if that lands first, but it should not
  depend on their timing.

## Plan

[String builders and bytes](../string-builder-and-bytes.md).
