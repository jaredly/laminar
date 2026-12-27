# Standard library and portable data types from go-chat

The [go-chat README](../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar)
shows what an application has to build around the existing primitives. The first release should
support three tasks directly: traversing a list with a callback, working with Unicode text and
ASCII identifiers, and encoding or decoding a derived type over a text or byte transport.
Use go-chat to prove the JSON path and typed row decoding, go-http to prove the string API,
and tea-ui to prove binary compatibility.

## Design decisions

- Expose common operations as qualified members on the existing `List`, `String`, and `Char`
  types. Use ordinary Laminar definitions for algorithms and add runtime primitives where
  representation access or allocation requires them. Preserve the existing type identities and
  make the members available in compiler APIs, the CLI, and the playground without a file loader.
- Make the first list callbacks pure and pass elements as values. Follow existing ownership and
  closure rules. Include a fallible traversal for conversions that must report the first error.
  Keep effectful traversal and borrowed-element callbacks as follow-ups informed by callers.
- Add an explicitly imported, compiler-supplied `Json` module with a public data model and a
  pure parser and printer. Expose typed JSON operations through `Schema`. The schema descriptor
  determines how a JSON value maps to `Schema.Input`, and the existing derived decoder validates
  the result. WebSocket framing and database access remain platform operations.
- Use ordered entries with named fields for record-like portable data. Migrate
  `Schema.Input.IRecord` to a list of `Schema.InputField` records with `key` and `value` fields.
  This is a source migration for consumers that construct or match `IRecord`. Preserve its
  order and duplicate semantics, the existing record tag, and the binary payload layout.
  Closed records already have a platform transfer model, so this delivers a route to hosted
  interoperability without requiring a new tuple ABI.
- Keep `Vector(U8)` as the binary codec buffer. Consider a dedicated byte buffer after measuring
  the codec with existing storage and identifying an operation the current API cannot support.

## Phase 1 — Establish compiler baselines (complex) — complete

- Turn the README's shared-value aggregate and Float interpolation examples into focused
  regressions. Exercise the recursive aggregate on C and Go with `LAMINAR_VERIFY_IR=1` and verify
  that the borrowed or shared payload has the expected representation. Run the equivalent
  program on the reference evaluator and generic TS for comparison. Fix any remaining shared
  aggregate propagation issue before building the recursive JSON model.
- Compile and execute Float interpolation in both a standalone Go program and a hosted Go
  app. [Go lowering](../../src/backends/go/lower.ts) branches to boundary assembly before its
  standalone string-helper registration. Check that both paths register the helpers required by
  reachable interpolation and that unused helpers still disappear. Keep this fix focused on
  availability and use the [number formatting task](../tasks/number-to-string-in-laminar.md)
  as the reference for a later implementation shared across targets.
- Record which cases reproduce on the implementation branch. Use the small fixtures even when
  the go-chat integration test skips because its Go modules are unavailable.

## Phase 2 — Add list operations (complex) — complete

1. Extend [builtin member resolution](../../src/frontend/builtin-modules.ts) to resolve bundled
   Laminar definitions alongside native members. Use [compiler-supplied modules](../../src/module-graph.ts)
   as the model for stable source identities and loader-free checking. Give source definitions the
   same type-member lookup and tooltips as native members. Verify single-file checking, imports,
   method calls, first-class member references, and unused-code elimination.
2. Ship `List.map(xs, f)`, `List.filterMap(xs, f)`, `List.all(xs, predicate)`, and
   `List.tryMap(xs, f)`. `filterMap` skips `Option.None`, `all` short-circuits, and `tryMap`
   stops at the first error in input order. Resolve a common `Result(a, e)` identity for the last
   operation by promoting the existing `Schema.Result` shape to a prelude type and retaining
   `Schema.Result` member spelling through an alias if the checker supports it. If it does not,
   migrate the schema API and its callers together. Keep list code independent of schema imports.
3. Preserve order on transformations. Use an iterative lowering or a tail-recursive accumulator
   and reversal where needed. Verify empty lists, captured callbacks, shared inputs, a long list,
   and early exit. Check callbacks and aggregate results on the reference evaluator, generic TS,
   C, Go, and direct Wasm. Verify that element ownership follows ordinary calls and that list
   results contain data values.

Use the four conversions in [Wire.lm](../../examples/platforms/go-chat/apps/Wire.lm) as the
initial API probes. The JSON migration can then remove that module.

## Phase 3 — Add text and character operations (complex) — complete

- Ship `String.charCount(text)`, `String.byteCount(text)`,
  `String.split(text, separator)`, `String.join(parts, separator)` and
  `String.stripPrefix(text, prefix)`. Specify counts in Unicode scalar values and UTF-8 bytes,
  respectively. Split on literal, non-overlapping delimiter matches. Preserve empty fields,
  including leading and trailing ones, and define an empty separator as splitting into scalar
  strings. `stripPrefix` returns `Option(String)` and returns the whole text for an empty prefix.
- Add `Char.isAsciiAlpha`, `Char.isAsciiDigit`, and `Char.isAsciiAlnum` with exact ASCII
  ranges. Rewrite go-chat's name check with `charCount` and `List.all`, preserving its
  1–32 character limit and the explicit allowance for hyphen and underscore.
- Use the [go-http header helpers](../../examples/platforms/go-http/platform/Http.lm) to check
  that split and prefix removal express existing behavior, including that caller's handling of
  trailing empty lines. Reuse string runtime machinery for linear scans and buffered assembly.
  Check that joining many parts does not repeatedly copy the accumulated prefix.
- Verify empty inputs, consecutive separators, multiscalar separators, NUL, combining marks,
  and non-BMP characters across targets. Measure large input allocation and traversal costs
  against the existing hand-written helpers.

## Phase 4 — Generalize the binary schema codec (complex) — complete

- Replace the `IRecord` entry tuples in the
  [Laminar schema library](../../src/frontend/schema-library.ts) with `InputField`.
  Update derived constructors, lookup and validation, the binary reader, and direct Input
  consumers. Keep the JavaScript codec and Laminar decoder interoperable through the
  [transport rules](../../src/schema/plan.ts).
- Add `Schema.encodeBytes(schema, value)`, returning the existing validation result form
  with a `Vector(U8)` on success. Implement the writer against the shared tag and layout rules.
  Reuse the sizing and writing approach from [tea-ui Snapshot](../../examples/platforms/tea-ui/platform/Snapshot.lm)
  where applicable. Enforce byte, depth, and entry limits before allocating or writing
  out of bounds. Keep integers as canonical decimal text and floats as finite binary64.
- Compare writer output byte-for-byte with the existing generated JavaScript writer and round-trip
  through `Schema.decodeBytes`. Cover every Input tag, signed zero, nested options, list
  and union payloads, defaulted fields, exact integer extremes, and limit failures. Migrate the
  tea-ui writer and verify that its TypeScript consumers read the new output.
- Round-trip a recursive `Schema.Input` across one hosted Go boundary to prove the record
  migration uses the general transfer machinery. Check that record entry order and duplicates
  arrive intact. Broader adapter parity belongs in the shared boundary tests.

## Phase 5 — Ship JSON and migrate go-chat (complex) — complete

1. Implement a reusable `Json.Value` with ordered `Json.Member` records and number lexemes
   stored as strings. Add `Json.parse(text)` and `Json.stringify(value)` with result types.
   Specify one complete document per parse, strict escape and number grammar, valid Unicode
   scalars, and explicit size and nesting limits. Report syntax errors with an offset.
   Preserve duplicate keys in the parsed representation so validation can report them.
2. Add `Schema.decodeJson(schema, text)` and `Schema.encodeJson(schema, value)`. Define the
   typed mapping using the [schema conventions](../done/derive-schema-plan.md).
   Match union keys by name in any order, accept omitted `items` for a nullary case, and
   retain positional payload order. Distinguish `None` and `Some` with the existing tagged
   option forms, including nested options. Keep exact integers as number lexemes through the
   schema range check. Route Float tokens through a checked finite decimal conversion,
   including integer-shaped Float tokens. Reuse the existing field/default rules and preserve
   validation paths. Keep syntax failures distinct from schema failures in the typed API.
3. Update go-chat's socket and room contracts to transport text. Decode `Command` from the
   received frame in Laminar, encode `Event` once for send or fan-out, and delete the app's
   `Wire` module and Go's JSON conversion. Preserve the client protocol and the app's malformed
   request handling. Keep UTF-8 frame validation and transport limits at the WebSocket edge.
4. Add platformless command and event fixtures that execute against the codec without SQLite
   or sockets. Cover both JSON member orders, duplicate and unknown keys, missing and extra
   payload values, record fields named `tag` and `items`, nested options, malformed escapes,
   non-BMP text, exact integers and Float overflow. Run the existing real-client integration
   suite to verify request handling, replies, broadcasts and replay.

## Phase 6 — Decode named database rows (complex) — complete

- Pilot a named-row query alongside the existing positional query in the
  [go-chat database contract](../../examples/platforms/go-chat/platform/Db.lm).
  Return column names once per result set and preserve row order and SQL aliases. Keep
  positional query calls where shape matching already expresses the operation clearly.
- In Laminar, check column counts and convert cells into `Schema.InputField` entries.
  Use explicit `SELECT` aliases matching derived record fields. Use `List.tryMap` and
  `Schema.decode` for room list and replay, preserving row index and schema field path on
  failure. Decode all rows before sending replay messages so a later shape failure produces
  no partial replay. Route shape failures through the app's database error handling.
- Test reordered columns, missing and duplicate aliases, SQL NULL, wrong cell types, and row
  order. Treat NULL according to the expected field type, including optional fields. Keep
  the row helper in the example until another database platform exercises the same contract.

## Verification and follow-up

Use focused tests from [the contributing guide](../../CONTRIBUTING.md) and the repository's
[backend lanes](../architecture.md#tests). Start with
`bun test ./test/builtin-modules.test.ts ./test/builtin-member-resolution.test.ts` for member
resolution, `bun test ./test/schema-conformance.test.ts ./test/schema-stage4.test.ts` for the
schema contract, and `bun test ./test/platforms/go-chat.test.ts` for the real-client check.
Run the new fixtures through compiled C, Go, generic TS, and direct Wasm in addition to the
reference evaluator. Count the Go integration gate only when its tests execute. Update the
[builtin inventory](../builtin-modules.md) and [language guide](../language-guide.md) as APIs land.

Track the remaining README friction as language, platform, or tooling work. This includes operator
line breaks, effect-row repetition, checked-error catch syntax, mutual tail calls, hosted test
target selection and fakes, nested Go binding names, shared-state orchestration, and dependency
vendoring. The typed codec fixtures give the example portable tests while the hosted test runner
is addressed separately.
