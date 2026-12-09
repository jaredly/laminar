# Plan: `derive schema` for lists and payload unions

Implements [`docs/tasks/01-derive-schema-lists-and-unions.md`](../tasks/01-derive-schema-lists-and-unions.md).
Recursion is out of scope (task 04); a recursive type must keep failing with `schema-cycle`.

## Decisions (settled)

- **Byte-format version bump is accepted.** `schemaTransportVersion` 1 → 2 and `schemaEncodingVersion`
  2 → 3. The change is purely additive (two new tags), so every version-1 snapshot still decodes. The
  version is not in the byte stream; it only feeds `schemaFingerprint`, so artifacts and bundle caches
  rebuild.
- **Union cases are canonically ordered alphabetically by case name** (code-point order, the same
  comparison as the error-row numbering in `src/boundary`; reuse `compareCodePoints` from
  `src/boundary/fingerprint.ts`). Task 02 can then number cases one-based by position.

## Decisions to confirm while implementing (my recommendations)

1. **Keep `enum` as is; add `union` as a new shape.** A nominal union whose cases are all nullary stays
   an `enum` (`EnumKind`, `IEnum`, `"A" | "B"` in TypeScript, declaration order, today's fingerprints).
   A union with at least one payload case becomes `union`. Adding a payload to an enum therefore changes
   its shape kind and sorts its cases; that is acceptable and is documented.
2. **Payloads are positional and unnamed**, as in the language (`cases: {name, args: Type[]}`).
3. **`Input` additions:** `IList(List(Input))` and `ICase(String, List(Input))`. A nullary case of a
   `union` is `ICase(name, [])`, never `IEnum`.
4. **External (TypeScript/POJO) forms:** a list is a plain array; a union value is
   `{ tag: "Rect", items: [a, b] }`, with `items` absent for a nullary case. `items` matches the
   `{tag, items}` shape `LaminarThrow` already uses, which task 02's constructors can share.
5. **Error codes and paths** (must agree between the Laminar decoder and the JS validator):
   a list element has path `[...path, "<index>"]`; a payload item `[...path, "<index>"]`; new codes
   `union-tag` (expected `A|B|C`) and `case-arity` (expected `N values`); a missing list is the existing
   `missing`; an item of the wrong container kind is `shape`.
6. **Defaults for list and union fields** are out of the first cut and rejected with the existing
   `schema-default-unsupported` (stage 6 adds them).

## Current state (verified in the code)

- `Shaper.shape` (`src/frontend/schema-derive.ts`) returns `scalar | option | record | enum | nominal`.
  A `union` with any `args` fails with "payload unions are not yet supported"; `List` is in `isBuiltin`
  and also fails as a parameterized type.
- `Schema.Input` has 8 constructors and `Schema.Descriptor` has 8 (`src/frontend/schema-library.ts`). The
  canonical bytes use tags 1–8; `parseValue` rejects other tags with `transport-tag` ("1 through 8").
- The Laminar byte writer is `examples/platforms/tea-ui/platform/Snapshot.lm` (`put`); the JavaScript
  writer is `__encodeValue` in `src/schema-js.ts`. Tests assert they agree.
- The shape is published in three more forms that each need the new kinds: `CheckedSchemaShape` and
  `resolveSchemaShape`/`schemaFingerprint` (`src/schema-shapes.ts`), the `inline` pass and `typeText` in
  `src/schema-js.ts`, and the descriptor JSON in the artifact.
- `schemaCycle` already walks union payloads and `constr` arguments, so recursion through a list or a
  payload keeps reporting `schema-cycle` without change.

## Stage 1: library algebra and transport (`schema-library.ts`)

- `Input`: add `IList(List(Input))`, `ICase(String, List(Input))`.
- `Descriptor`: add `ListKind(Descriptor)` and `UnionKind(List(UnionCase))`, with
  `type UnionCase := {key: String, description: Option(String), payload: List(Descriptor)}`, and the
  constructors `listKind`, `unionKind`, `unionCase`.
- Transport tags: `9` list (u32 count, then values), `10` case (text name, u32 payload count, then
  values). `parseValue` gains the two branches; the depth rule is unchanged (a nested element is
  `depth + 1`; length does not count). Update the `transport-tag` expected text to "1 through 10".
- Make the new parsers linear. `parseEntries` uses `append(acc, ...)`, which is O(n²); share a
  `parseItems` that accumulates in reverse and reverses once (and use it for records too).
- Library helpers so generated code stays small: `decodeList(items, decodeOne, path)` (indexed paths,
  accumulating all element errors, O(n)), and an arity check helper. Verify closures with a generic
  element type type-check in the library source; if inference needs help, emit the element type text
  from the AST.
- Bump `schemaTransportVersion` to 2 (documentation comment and the `// ---- Canonical binary transport`
  heading update with it).

Tests: new cases in `test/platforms/phase5-transport.test.ts` for malformed list/case bytes
(`transport-truncated`, `transport-depth`, a count over the limit, an unknown tag 11); a version-1
byte string still decodes.

## Stage 2: shapes and generated Laminar codecs (`schema-derive.ts`)

- `SchemaShape`: add `{ kind: 'list'; item }` and
  `{ kind: 'union'; cases: { name; description?; payload: SchemaShape[] }[] }` (cases sorted by name).
- `Shaper.shape`:
  - `constr` with base name `List` and no prefix: exactly one argument, shaped with the same
    `allowEnum = false`; anything else keeps today's "parameterized type" error. `Vector` stays
    unsupported.
  - `union` at a nominal root with payloads: shape every argument at path `[...path, case, "<i>"]`;
    keep the other rejections (open, empty, structural union inside a field). Reject a case carrying
    `effectReference`.
- `descriptorOf`, `expectedOf`, `decodeValue`/`encodeValue` for `list` (via `Schema.decodeList`) and
  generated owner decoders/encoders for `union` (`decodeUnion` / `encodeUnion`), modelled on
  `decodeEnum` and `decodeRecordValue`: match `ICase(name, items)`, a chain on `name`, a list pattern on
  `items` for each case's arity (`case-arity` otherwise), payload errors concatenated, construction as
  `Type.Case(a, b)`; encoding matches `Type.Case(a, b)` and builds `ICase("Case", [..])`.
- `defaultValue` returns `schema-default-unsupported` for `list` and `union` shapes.

Tests (`test/schema-stage2.test.ts` style): a record with `List(Int)`, `List(Nominal)`, `Option(List(String))`;
a union with nullary, one-payload and two-payload cases; round trips through `Schema.encode`/`decode`;
every error code and path above; a recursive `List(Self)` still gives `schema-cycle`; a structural union
in a field still gives `schema-unsupported` with its hint.

## Stage 3: shape plumbing (`schema-shapes.ts`)

- `CheckedSchemaShape`, `resolveSchemaShape`, and the `portable` walk in `schemaFingerprint` learn
  `list` and `union` (the fingerprint covers payload structure and descriptions). Bump
  `schemaEncodingVersion` to 3.
- Update `test/platforms/phase5-transport.test.ts` line ~217: it asserts that `transportVersion: 2`
  differs from the current value, which stops being true; use `schemaTransportVersion + 1`.
  `phase5-cache.test.ts` already uses the constants.

Tests: fingerprint changes when a payload type, a case name or a case description changes, and does
**not** change when union cases are reordered in source.

## Stage 4: external JavaScript artifact (`schema-js.ts`)

- `inline`, `typeText`, `__expected`, `__decode`: arrays (`readonly T[]`, checked with `Array.isArray`,
  data properties only, no holes, no extra own keys, included in the cycle `stack`), and unions as the
  `{tag, items}` form above with the same codes and paths as Stage 2 (`union-tag`, `case-arity`).
- `__encodeValue`: tag 9 and tag 10, using the shape's sorted case order only for validation (case
  identity is the name, not an index).
- The `descriptor` export and `__shape` JSON carry the new kinds.

Tests: validator and Laminar decoder agree on valid and invalid inputs (reuse the paired-decoder
pattern in `schema-stage4.test.ts`); `encodeInput` bytes equal the Laminar writer's bytes (Stage 5).

## Stage 5: Laminar consumers and the snapshot writer

- `examples/platforms/tea-ui/platform/Snapshot.lm`: add `put` arms for `IList`/`ICase` (tags 9/10,
  count then values; build the list with `tail` threading as the file does today) and `finite` arms.
  The writer's non-tail recursion has stack depth proportional to the nesting and string/record length;
  with lists it also grows with list length. Add a test with a few thousand elements and decide whether
  `put` needs an accumulator form (task 05 may rework this anyway).
- Audit the `Schema.Descriptor`/`Schema.Input` matches in `test/schema-stage5/{Cli,Form}.lm`,
  `test/schema-stage1/*.lm` (a prototype copy of the algebra; only update it if it follows the library)
  and `examples/platforms/image-draw/Cli.lm`. Most use a wildcard arm (`UnsupportedControl`); add explicit
  `ListKind`/`UnionKind` arms only where the match is exhaustive. Also grep native-host sources for
  hand-written encoders of the byte format.

## Stage 6 (optional): defaults

`SchemaDefault` gains `list` and `case`; `defaultValue` accepts `[]`/list literals of supported defaults
and constructor expressions; `inputOf`, `portableDefault`, `__defaultValue` follow. Skip if the first
cut is enough; the diagnostic from Stage 2 stays for anything not supported.

## Stage 7: tea-ui and documentation

- Flip the two rejection tests in `test/platforms/phase6-tea-ui.test.ts` (a `List(Int)` model field and
  a payload-union `Msg`, currently `schema-unsupported`) to acceptance tests, and keep a rejection test
  for a recursive `Msg`.
- Add `examples/platforms/tea-ui/apps/todo` (list model, payload-union `Msg`) so existing counter/form
  goldens stay untouched, then rework the form app's `Msg` (`kind` + `text` + `amount` slots) as a real
  union and refresh its corpus.
- Add frames with lists and unions to the TS-codec-vs-`Snapshot.lm` agreement test.
- Docs: `docs/platform-author-guide.md` ("What `derive schema` cannot carry…", the table, the snapshot
  bullet), `docs/plans/derive-schema-plan.md` ("Defer lists…" and the algebra block), the
  `schemaTransportVersion 1` mentions in `examples/platforms/tea-ui/Readme.md` and
  `examples/platforms/image-draw/Readme.md`, and a transport-format note listing tags 1–10.

## Targeted test commands

Run only these (the whole suite is not run in this repo):

```text
bun test test/schema-stage1.test.ts test/schema-stage2.test.ts test/schema-stage3.test.ts \
         test/schema-stage4.test.ts test/schema-stage5.test.ts test/record-defaults-schema.test.ts
bun test test/platforms/phase5-transport.test.ts test/platforms/phase5-cache.test.ts \
         test/platforms/phase6-tea-ui.test.ts
```

## Risks

- **Interpreted codec performance.** Lists make the Laminar-side decode/encode cost O(model) in slow
  interpreted code, which is the problem task 05 measures. Keep new code linear, and treat deep stacks
  on long lists as a known limit until 05.
- **Closure typing in the generated lambdas.** Verified only by running Stage 1/2; the fallback is
  emitting element type text.
- **Changing shape kind when a payload is added to an enum** reorders cases and changes the fingerprint;
  documented, not a regression for existing enums.

## Out of scope

Recursion (04), crossing the platform boundary with these types (02, 03), tuples, `Vector(t)`, `Map`,
parameterized user-defined schemas.
