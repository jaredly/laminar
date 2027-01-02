# String access, slicing, and search

Status: open.

## Problem

The only general way to inspect the contents of a `String` is `String.charList`, which allocates a
`List(Char)` for the whole string. `String` currently has `charCount`, `byteCount`, `charList`,
`split`, `join` and `stripPrefix` ([builtin modules](../builtin-modules.md)), but no direct char
access, slicing, substring search, prefix/suffix tests beyond `stripPrefix`, or replacement.
Programs such as the parser/compiler probes and the go-chat example have to write recursive scans
over character lists or hand-rolled loops for simple text operations.

UTF-8 adds a second complication: a string has both Unicode scalar indices and byte offsets, and
naive implementations can accidentally count UTF-16 code units (TypeScript), UTF-8 bytes (C/Go),
or scalar values (reference/Wasm) differently. Any text API must make its unit explicit.

## Goal

Provide a small, predictable set of `String` members that operate directly on strings without
forcing a `List(Char)` allocation, with one Unicode unit policy across every backend.

## Design decisions to settle

- **Indexing unit and names.** Decide whether public indices count Unicode scalar values or UTF-8
  bytes. Scalar indexing is usually the user-facing choice; byte indexing can be provided by the
  bytes/first task or explicitly named `byteAt`/`byteSlice`. Object methods should state which unit
  they use for indices and returned positions. Consider whether a `Char` returned for an index is an
  `Option(Char)` (missing/out of range) or a checked error, matching existing `Vector`/`List`
  conventions.
- **Which operations are in the first slice.** Candidates: character access, `slice(start, end)`,
  `startsWith`/`endsWith`, `stripSuffix`, `contains`, `indexOf`/`lastIndexOf`, and
  `replace`/`replaceAll`. Decide whether replacement returns an owned string, whether an empty
  search value has defined behavior, and whether Unicode case folding/normalization is explicitly
  out of scope (ASCII or exact matching only). Keep regexes out of this task.
- **Slicing cost and ownership.** Decide whether a substring shares the parent string's bytes with
  a refcount/offset (cheap, important for parsers) or copies into a fresh owned string. The answer
  must account for C's refcounted strings, Go slices/strings, TypeScript's UTF-16 representation
  and the direct Wasm arena; if sharing is not uniform, specify the observable guarantees rather
  than leaking layout-dependent behavior.
- **Missing vs malformed input.** Decide whether out-of-range slices throw a checked error (like
  `InvalidSlice` for vectors) or return `Option`/`Result`, and document the error payload. Search
  operations should avoid hidden traps when a value is absent.
- **Character-level helpers.** Decide whether any operations need by-code-point scanning helpers or
  whether `String.charList` remains the escape hatch for arbitrary folds. Ensure combining marks,
  emoji and NUL are treated as scalar values, not grapheme clusters.
- **Receiver and method conventions.** Follow the receiver-first member style and existing
  read-only lens conventions; reading a string must not consume a shared string, while results are
  owned values.

## Scope

- Builtin `String` members and any small runtime primitives needed for UTF-8/slice handling;
  signatures/schemes and documentation in `src/runtime-imports.ts`, `src/frontend/builtin-table.ts`,
  `src/frontend/builtin-docs.ts`, and `src/native-semantics.ts`.
- Runtime implementations and tests for reference, TypeScript, C, Go and direct Wasm (and the
  linear/js path if supported), including ownership/copy/drop of returned strings.
- Language guide, cheatsheet, and examples that currently use character lists for simple text
  scanning.

## Done when

- The chosen string operations work without allocating a `List(Char)` and have the same results on
  ASCII, multibyte UTF-8, combining marks, emoji, NUL and empty strings on every target.
- Index units, out-of-range behavior, empty-search behavior and ownership of returned strings are
  documented and tested.
- Existing `String` members keep their behavior and performance characteristics; new tests include
  the interaction with shared strings and string fields/index places.

## Depends on

- Nothing required. Byte-specific operations may be shared with
  [string builders and Bytes](../done/tasks/string-builder-and-bytes.md), but scalar string operations can land
  independently.

## Plan

[String access, slicing, and search](../plans/string-access-and-search.md).
