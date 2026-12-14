# Plan: compound data on the direct Wasm platform bridge (stage 2)

Status: done (phases 1-6 landed on `worktree-wasm-stage2`). Stage 2 of the
[Wasm platform integration plan](../plans/wasm-platform-integration-plan.md);
it builds on the stage 1 slice (`wasm-direct-node`, bridge version 1, scalars and strings only).

## Goal and exit gate

Carry `Vector(U8)`, closed records, closed payload unions, non-byte vectors and checked errors
**with payloads** across the direct Wasm bridge in both directions, including checked errors
returned by public entries. Then run the existing `demo-io` platform (`Console`, `File`,
`Random`) through `--target wasm` with the same transcripts as its C, Go and `ts-node` adapters.
Nothing here adds new ambient imports: everything is a declared platform operation.

Gate, all in the Bun/Node-only CI lane:

1. `demo-io` conformance (`test/platforms/demo-io.test.ts`) passes with `wasm` added to its
   target list, byte-for-byte against the existing transcripts.
2. A new compound conformance suite passes on `wasm-direct-node` against the `rich` fixture
   (`test/boundary/rich.ts`: every scalar, `Vector(U8)`, nested and empty records,
   `BadRecord({code, message})` / `Empty` checked errors).
3. The generated loader codec and `bridge.ts` agree on every encoding (differential fuzz).
4. Nothing still unsupported (`List`, recursive nominals, resources) is accepted silently: each is a
   validation diagnostic naming the stage that will add it.

## Starting point (verified against the tree)

- `src/backends/wasm/bridge.ts` models a wire value as `{ kind: WasmWireKind; layout }`, a flat
  scalar/string enum. `WasmBoundaryHost.errors` is `{ name, discriminator }[]`, nullary only.
  `BRIDGE_VERSION = 1`. The outcome frame is `[u32 payloadLength][u32 status][payload]`, where a
  declared error carries one `u32` discriminator and nothing else.
- `src/backends/wasm/lower.ts` encodes/decodes **inline** (`encodeBridgeValue`,
  `decodeBridgeValue`, `lowerHostWrapper`, and the `entry_<n>` thunks near the end). An entry
  that leaves the `error` global set traps with code 4. There is no per-type helper function, so
  nothing can loop or recurse yet.
- `src/boundary/validate.ts` `checkWasmWireSubset` inspects only the **top-level** shape tag of
  each parameter and result (`WASM_WIRE_KINDS`), and rejects entry error rows
  (`boundary/wasm-entry-error`) and payload cases (`boundary/wasm-error-payload`).
- `src/boundary/emit/plan.ts` `planWasmBoundary` / `wasmWireValue` accept only word-style
  `WireValuePlan` kinds and throw `unsupported-wasm` for payload cases. It already reuses
  `signaturePlan`, which yields `record` / `union` / `list` plans and the per-position
  `containers` marker.
- Guest representation (`layout.ts`, `lower.ts`): everything is boxed. A scalar is an 8-byte
  slot; a record is a block of 4-byte field references; a union is `[globalConstructorTag,
  payloadRef]`; a vector is `[dataPtr, length]` whose data is **one 4-byte reference per
  element**, each pointing at a boxed element. `Vector(U8)` is therefore not packed.
- Loader (`loader.ts`): flat codec duplicated from `bridge.ts` (no imports, so it can be copied
  into an artifact), cross-checked by `test/wasm/platform.test.ts`. An entry's declared-error
  outcome currently marks the instance `failed` and is thrown.
- `demo-io` needs: `String`, `Int` and `()` results; `Vector(U8)` result (`File.readBytes`);
  `Vector(U8)` and `Vector(Int)` parameters; errors `IoError({message, operation, resource})`
  (a record payload), `InvalidByte({index: Int, value: Int})`, `InvalidRandomBound(Int)`.
  Its only entry, `platformRun`, has no error row, because `Driver.run` catches everything.
  So public-entry errors are exercised by a separate fixture, not by `demo-io`.

## Design decisions

1. **One recursive wire-type model replaces `WasmWireKind`.** `bridge.ts` defines
   `WasmWireType = scalar | string | bytes | record{fields} | union{cases} | vector{element}`,
   each node carrying its concrete `layout` id (empty for an unreachable declared operation, as
   today). A checked-error row is a `union`, so error payloads and union values share one codec.
   Types are finite and non-recursive in stage 2, so every codec has static depth and no cycle
   can occur. A cyclic *host* value is harmless: the walk is directed by the type, not the value.
2. **Wire encoding** (little-endian, extends the bridge-1 frame):
   record = fields concatenated in declaration order; union = `u32` one-based canonical
   discriminator then the case's positional payloads in order; `bytes` = `u32` count then raw
   bytes; `vector` = `u32` count then elements. Declared-error outcome payload = a union value over
   the error row (discriminator + payloads). **`BRIDGE_VERSION` becomes 2**; the loader/bundle
   version check already refuses a mismatch before entry.
3. **Public JS data.** Mirror the TypeScript emitter so one host mental model works:
   record → plain object keyed by field name; union and checked error → `{ tag, items }` with
   `items` omitted for a nullary case (stage 1's `{ tag: 'OutputFailed' }` stays valid);
   `Vector(U8)` → `Uint8Array`; any other vector → plain `Array`. `Int`/`U64` stay `bigint`, so
   `InvalidByte.index` is a `bigint`. Nominal records/sums and structural ones share a shape
   (`nominalId` is not observable in values).
4. **Strict host input, fresh host output.** Input records must be non-null, non-array objects with
   exactly the declared own fields (missing or extra key → `invalid-value`); arrays must be
   `Array.isArray` with no holes; bytes must be a `Uint8Array` (honouring `byteOffset`/`length`;
   not `number[]`); a union must name a declared case and match its arity. Output values are
   always fresh copies: a `Uint8Array` is `new Uint8Array(n)` filled by copy, never a view of
   linear memory. Set fields with `defineProperty` where the key is `__proto__`.
5. **Guest codecs become generated helper functions**, one trio per distinct wire type,
   deduplicated by structure + layout id: `bridge_size_N(value) -> i32`,
   `bridge_write_N(value)`, `bridge_read_N() -> value`. The cursor and frame end live in two
   private mutable globals (`bridge_cursor`, `bridge_end`) so helpers recurse without
   multi-value returns. Encoding is size-then-write into one arena frame, as in stage 1.
6. **Entries with an error row return an outcome object; others still return the value.**
   `entry()` for an entry whose row is empty keeps returning the success value (the stage 1
   driver is unchanged). For a non-empty row it returns
   `{ status: 'ok', value } | { status: 'declared-error', error: { tag, items? } }`, exactly the
   host-operation convention, so a checked error is a value rather than an exception. The d.ts
   makes the distinction a type-level fact. A declared error finishes the instance normally
   (`phase = 'finished'`, no poisoning). Lifecycle stays single-entry (stage 3 changes that).
7. **`List` stays out.** In the guest a `List` is a `nil`/`cons` chain, so crossing it needs the
   iterative conversion and depth contract that stage 3 owns. `Vector(t)` positions are accepted;
   any `List(t)` position (per `containers`), recursive nominal (non-trivial SCC from
   `stronglyConnected`) or `resource` is a validation error that says it is stage 3 / ABI 2.
8. **No new representation for `Vector(U8)` yet.** It crosses as `bytes` but the guest still
   builds one boxed slot (about 12 bytes with its reference) per byte. Measure it (Phase 6)
   before touching the representation; the parent plan already defers that decision. Make the
   arena limit a knob instead (Phase 5).

## Phases

Each phase is implemented and committed by a clean, no-context subagent, per the development
cycle. Run targeted tests only (`bun test ./test/<file>.test.ts`), never the full suite.

### Phase 1: recursive wire-type model and reference codec (`bridge.ts`, `plan.ts`)

- Spike first and record findings as comments in the new test: confirm from `lower.ts` how a
  case with **zero, one and several** positional payloads is boxed in the concrete union
  (`variantLayout`, `make_union`, the `raise` helper) and what the `error` global holds for a
  payload error. Design 2/5 assume one payload reference per case, with several positional
  payloads grouped as the layout dictates; adjust the codec, not the wire format, if not.
- In `bridge.ts` add `WasmWireType`, make `WasmWireValue` an alias or remove it, and give
  `WasmBoundaryEntry` an `errors: WasmWireUnion | undefined` and `WasmBoundaryHost.errors` the
  same type. Bump `BRIDGE_VERSION`, update the header comment's frame table.
- Make `assertWireValue` / `encodedSize` / `writeWireValue` / `readWireValue` type-directed
  recursive functions with the same defensive rules as scalars: bounds before reads, `u32`
  length arithmetic in checked integers, count cap `count * minElementWidth <= remaining`
  (zero-width elements such as `Vector(())` get a fixed `2^24` element cap), UTF-8 validity,
  unpaired-surrogate rejection, strict record/union/array shapes from design 4.
- `plan.ts`: extend `wasmWireValue` to convert `WireValuePlan` records, unions and lists (with
  the position's container) into `WasmWireType`, checking each layout kind against the concrete
  layout (record/union/vector/u8...). Delete the nullary-only throw in `planWasmBoundary` and
  populate `errors` for entries as well as hosts. Throw `unsupported-wasm` for `ref`, `resource`
  and `List` defensively.
- Tests: new `test/wasm/bridge-compound.test.ts` for round trips and malformed frames (truncated
  length, count larger than the frame, bad discriminator, extra bytes, invalid UTF-8 nested
  in a record, empty vector, vector of records of vectors).

### Phase 2: boundary validation (`validate.ts`)

- Replace the top-level `WASM_WIRE_KINDS` check with a walk of the wire graph through
  `wireChildren`, covering parameters, results **and every checked-error payload** of every
  declared operation and every selected entry (unused operations too, as in stage 1).
- Accept record, union, `bytes` and vector shapes; reject `List` positions, recursive nominals
  and resources with new diagnostics (`boundary/wasm-wire-list`, `boundary/wasm-wire-recursive`,
  `boundary/wasm-wire-resource`). Keep `boundary/wasm-wire-unsupported` for anything else. Every
  diagnostic names the operation or entry symbol and a signature path such as
  `parameter 1.element.field "index"` or `error IoError.payload 0`.
- Delete `boundary/wasm-entry-error` and `boundary/wasm-error-payload`. Keep scheduler and
  suspending rejections unchanged.
- Tests: extend `test/platforms/wasm-direct.test.ts` ("unsupported wire shape rejected at
  boundary validation") with one case per rejection, including an unused declaration.

### Phase 3: guest codecs and checked errors in `lower.ts`

- Replace `encodeBridgeValue` / `decodeBridgeValue` / `bridgeValueSize` with the helper trio from
  design 5, generated lazily and deduplicated. Per kind: scalars and strings as today; `bytes`
  loops the boxed `u8` elements; `vector` allocates `count * 4` data and fills one boxed
  element per iteration; `record` allocates the record block and stores field refs; `union`
  maps the wire discriminator to the concrete tag **by case name** (`constructorTag`), exactly as
  stage 1 does for nullary errors, and builds `make_union(tag, payload)`.
- Size computation uses `i64` (or checks after each add) and traps when the total exceeds the
  bridge frame cap (`64 MiB`, the loader's `MAX_FRAME_BYTES`). Use a **new trap code 8** for
  "oversized frame" so it is distinguishable from code 7 (malformed frame); register it in the
  diagnostics table the loader reads. An arena exhaustion while decoding stays the existing
  out-of-memory failure, as the parent plan requires.
- `lowerHostWrapper`: encode args with the helpers; on status 1 decode the error row's union
  and set the `error` global to the same union the program's own `raise` would, so structured
  unwind and restoration are unchanged. An unknown discriminator remains trap 7.
- Entry thunk: after the call, if `error` is set, find the case by tag, write status 1 plus the
  error row's union value, dispose the error value, and clear `error`. Otherwise write status 0
  as today. An error whose tag is not in the declared row is trap 4 (unreachable after type
  checking, kept as defense in depth). Entry result and error values are encoded **before**
  disposal and before the loader's `reset`.
- Tests: new `test/wasm/platform-compound.test.ts` (same harness as `test/wasm/platform.test.ts`)
  running hand-written Laminar modules through `buildBoundaryFixture` with optimize off and on:
  echo of a nested record, a `Vector(Int)` sum, a union with and without payload, a hosted
  call made indirectly through a function value, a payload error caught by the program, a
  payload error propagating out of an entry, error cleanup (a later `finally`/restore still
  runs), and trap-7/trap-8 cases driven by a hand-built bad host response.

### Phase 4: generated loader and declarations (`loader.ts`)

- Replace the flat codec with the same type-directed recursive one over the embedded
  `WasmWireType` plan. The loader must remain import-free; keep it a mirror of `bridge.ts`, not
  a bundle of it. Reacquire `DataView`/typed arrays after every `allocate` and every guest call,
  and copy every output (strings, bytes, arrays) into host-owned storage before `reset`.
- Entries: implement design 6. A non-empty row returns the outcome object; a declared error
  moves `phase` to `finished`, not `failed`. Host operations convert `{status:'declared-error',
  error:{tag, items}}` through the union codec and reject unknown tags, wrong arity and
  thenables as `invalid-value`. Unit and nullary behavior from stage 1 must not change.
- Declarations: generate recursive TypeScript types (record → readonly object, union →
  discriminated `{tag, items}`, bytes → `Uint8Array`, vector → `readonly T[]`), with per-operation
  `HostOk`/`HostError<Tag, Items>` using the real error row, and `Entry` outcome unions for
  non-empty rows. Reuse the readable-alias helpers behind `ts.ts` where practical, otherwise
  inline structural types.
- Tests: extend `test/wasm/platform.test.ts` with a **differential fuzz**: seeded random typed
  values (and random corruptions) encoded by `bridge.ts` and decoded by the generated loader's
  codec, and the reverse, must agree byte-for-byte and on every rejection. Add aliasing tests:
  host mutates an input array/object/`Uint8Array` after the call; the same array is passed twice;
  a host returns one shared array/object in two result positions; a returned `Uint8Array` is not
  a view of linear memory (grow memory and mutate it afterward, the copy must not change).

### Phase 5: `demo-io` adapter, memory knob and project plumbing

- `examples/platforms/demo-io/platform.json`: add `local:demo-io/wasm-direct-node` (ABI 1,
  `product: executable`, `assembly: { module: "host/wasm", entry: "driver.mjs", operations:
  "host.mjs" }`) with the same operation names as the `ts-node` adapter. Add
  `host/wasm/host.mjs` and `driver.mjs`, ported from `host/ts/host.ts` and the `portable-cli`
  wasm driver: blocking synchronous `fs.readSync(0)` with the `EAGAIN` spin, the same
  `LAMINAR_SEED` xorshift32 (`0 -> 2463534242`), CRLF handling, `IoError` built from the caught
  Node error, `InvalidByte` raised from `writeFile` for a value outside `[0, 255]` with `bigint`
  `index`/`value`, and `InvalidRandomBound` for a bound outside `[1, 2^32)`. Exit codes stay the
  `Driver.run` ones (0, 64, 65, 74); a fatal outcome exits 70.
- Thread `maxMemoryPages` from `compiler-core.ts` / platform build options into `emitWasm` for the
  boundary path (it is currently dropped in `src/boundary/emit/index.ts`), include it in the
  artifact cache identity (compiler options are already hashed), and document the default
  (`256` pages, 16 MiB) next to the frame cap. Expose it as an adapter assembly option rather than
  a new CLI flag unless a CLI flag already exists for the standalone target.
- `test/platforms/demo-io.test.ts`: add `wasm` to `Target`/`targets` with
  `resolveTarget: () => wasmTarget()` and no toolchain gate (Node only). The existing scripted
  stdin, file round trip, seeded sequence, CRLF, `bad-bound`, `bad-byte` and `missing-file`
  transcripts must pass unchanged.
- Check `test/examples.test.ts` and `test/web-demo-io.test.ts` still enumerate adapters correctly;
  update only enumerations, not expectations.

### Phase 6: conformance, memory and docs

- **Conformance.** Add `wasm-direct-node` to `test/boundary/conformance.test.ts` (and the `rich`
  host fixtures) only for the checks it passes; add a `wasm` host to the rich-transcript suites
  with a comment where it is deliberately absent. `list-conformance.test.ts` and
  `recursive-conformance.test.ts` stay without it, with a one-line reason pointing to stage 3.
- **Memory and limits** (`test/wasm/platform-compound.test.ts`): `Vector(U8)` round trips at 0,
  1, 64 KiB and about 1 MiB; a result that forces memory growth, a result that exhausts a small
  `maxMemoryPages` arena (fatal out-of-memory, distinct from `invalid-value`), and an encoded size
  just over the frame cap (trap 8 / `invalid-value` from the loader). Record measured peak pages
  and runtime for the file-write round trip in the plan's follow-up notes; that is the data the
  parent plan wants before choosing a packed `Vector(U8)`.
- **Docs.** Update the parent plan's stage 2 entry to link here, and when this lands document the
  supported types, JS value shapes, entry-outcome convention and `maxMemoryPages` in
  `docs/wasm-backend.md` and `docs/platform-author-guide.md` (supported-types-per-profile table).
  Move this plan to `docs/done/`.

## Risks and open points

- **Multi-payload layout.** The Phase 1 spike decides how several positional payloads are
  grouped in the guest. It changes lowering only, not the wire format or public shapes.
- **`Vector(U8)` cost.** About 12 bytes of arena per byte of file means the 16 MiB default holds
  roughly a 1 MiB file. Fine for `demo-io`; a packed representation is explicitly deferred until
  Phase 6 data exists.
- **Quadratic or amplifying inputs.** A small frame can claim a huge vector, and a shared JS
  value can encode many times. The element-count cap (against remaining bytes) and the frame
  cap bound both; Phase 4's fuzz must include claimed-count attacks.
- **Entry outcome shape is a public decision.** Returning an outcome object only for entries with
  a non-empty error row is the proposal. If a uniform outcome for every entry is preferred, it
  is a small change to the stage 1 driver and declarations, best made here before stage 3 adds
  an embedded product.
- **Trap numbering.** Code 8 is new; confirm it does not collide with the loader's
  `diagnostics[trapCode - 10]` indexing before adding it.

## Follow-up notes

Phase 6 measurements (Bun 1.4.2, Apple silicon, default 256-page arena unless noted; the test
loader in `test/wasm/platform-compound.test.ts`, optimize off and on give identical numbers):

- **Arena cost of `Vector(U8)`.** Peak pages after an `echo_bytes` entry (decode arguments,
  encode the result): 64 KiB -> 23 pages, 256 KiB -> 89, 512 KiB -> 177, 768 KiB -> 265,
  1 MiB -> 353 (about 22 arena bytes per payload byte, roughly twice the 12 bytes estimated
  above because the argument vector and the result vector are both live). Through a hosted call
  (`run_bytes`: decode, encode for the host, decode the response, encode the result): 64 KiB ->
  45 pages, 256 KiB -> 177, 512 KiB -> 353, 1 MiB -> 705 (about 44 per byte). The 16 MiB default
  therefore holds about 0.7 MiB through an entry and 0.35 MiB through a hosted call;
  larger payloads need `maxMemoryPages` (the 1 MiB tests run at 2048). Entry-only time per call
  is 1-10 ms at these sizes and memory does not grow after the first call (the arena resets).
- **demo-io file round trip** (`readBytes` then `writeBytes` of the same file, built and run
  through `local:demo-io/wasm-direct-node`): the smallest `maxMemoryPages` that succeeds is
  1 for 1 KiB, 31 for 64 KiB, 121 for 256 KiB and 481 for 1 MiB (about 30 arena bytes per file
  byte). End-to-end wall time (Node process start included) is about 200-225 ms at every size
  from 1 KiB to 1 MiB, so the guest work is negligible next to process startup.
- **Decision input for a packed `Vector(U8)`.** The boxed representation caps files at roughly
  0.5 MiB under the default arena. That is fine for demo-io, but a platform moving MiB-scale
  buffers must raise `maxMemoryPages` (up to 32767 pages, 2 GiB) or wait for a packed
  representation; the runtime cost is memory, not time.
- **Out of memory** is Laminar trap 1 (loader status `fatal`), distinct from `invalid-value`.
  An encoded `Vector(Int)` of one element past the frame cap traps with code 8 in the guest.
- **Empty records.** An empty record lowers to the unit layout; the wire planner now accepts a
  zero-field record against that layout and the guest reads it as unit, so `{}` crosses both ways.
- **Nominal records.** `type T := {...}` is a one-case union layout and is rejected at the Wasm
  boundary (`unsupported-wasm`); the rich fixture declares its wire records structurally for the
  direct Wasm profile. Accepting nominal records belongs with stage 3.

## Not in this stage

`List(t)` and recursive nominals (stage 3), embedded or repeatable products, the browser profile,
resources and lending (ABI 2), host callbacks, tasks and channels, a packed `Vector(U8)`, and any
change to the arena allocator.
