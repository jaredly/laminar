# Platform unions 03: lists and vectors across the boundary

Implementation plan for [task 03](../tasks/03-boundary-lists.md), following
[task 02's union plan](platform-unions-02-boundary-payload-unions.md) (landed).

## Outcome

These declarations must emit and run on C, Go and TypeScript profiles:

```text
hosted search :: (String) ={!Read}> List({id: Int, name: String})
hosted score  :: (Vector(Float)) ={!Read}> [Found(List(String)), Missing]
exported step :: (List({id: Int, name: String})) -> List({id: Int, name: String})
```

The host passes and receives ordinary sequences (a C array view, a Go slice, a JS array) and never
sees cons cells or Laminar vector internals. Elements may be anything already transferable: scalars,
records, byte vectors, structural unions (02), and lists themselves.

## Scope and representation decisions

- **One wire shape, `list`, for both `List(t)` and `Vector(t)`.** `{ tag: 'list', element: WireTypeId }`.
  The host contract is the same for both (an ordered, finite, immutable-by-contract sequence) so the
  ABI identity is the same too. `List(Int)` and `Vector(Int)` therefore share a wire fingerprint and a
  generated host type. Which Laminar container sits behind the wire is a *per-signature* fact, carried
  on the marshalling plan (`container: 'list' | 'vector'`) and **not** in the fingerprint or the
  declaration. Rejected alternative: two shapes; it doubles every emitter branch for no host benefit.
- **`Vector(U8)` stays `bytes`.** It keeps its `lm_view` / `[]byte` / `Uint8Array` form and existing
  fingerprint. `List(U8)` is a *list* of `u8` (`number[]` in JS). `Vector(Vector(U8))` is a list of bytes.
- **`Option(t)` is out of scope.** It is a nominal sum with a different mapping (cases `None`/`Some`
  onto the union layout, an unrelated TS public form) and tea-ui's `Node(m)` does not need it. Keep its
  `boundary/unsupported-nominal` rejection but give `Option` its own message ("handled separately from
  lists") so it is no longer indistinguishable from "any other nominal". File it as a follow-up task.
- **Copy policy: `deep-copy-at-boundary`, unchanged.** Inputs are borrowed for the call and deep-copied
  into Laminar storage; outputs are copied into producer-owned storage the host releases through the
  existing outcome owner. No aliasing or no-copy fast path here (that is 05/06's measurement-driven work).
  Cost is O(n) per crossing and is documented.
- **Wire layouts.**
  - C: a generated per-element-type struct `lm_l_<fingerprint> { const <elem> *data; uint64_t length; }`,
    the same shape as `lm_view`. `data` may be `NULL` only when `length` is zero.
  - Go: a plain `[]<elem>` (nil and empty are both the empty list). No generated declaration.
  - TypeScript: `T[]`, with `T` the public element type (so `Uint8Array` for bytes, discriminated objects
    for unions). `readonly T[]` for parameters.
- **No list constructors.** The host builds a C array / Go slice / JS array with the language's own
  facilities, so 02's constructor machinery has no list analogue. A readable C typedef alias per signature
  (as 02 did for unions) is optional; do it only if the shared alias code generalizes without churn.
- **Additive, data-only, ABI 1 and 2.** Existing identities and layouts are unchanged. Advance the
  generator version and make sure cache keys include it, as in 02. No binding-file schema change.

## Current implementation points

- `src/boundary/transfer.ts`: `resolveValue` rejects `Vector` of anything but `U8` as
  `boundary/unsupported-collection`, and `List` falls into the nominal branch (the prelude nominal is a
  cons/nil sum) as `boundary/unsupported-nominal`. `WireGraphBuilder` deduplicates by canonical id and
  adds dependencies first; add a `list(element)` method. The `64`-deep nominal guard and
  `ValueState.nominals` stay as is: a list does not introduce recursion into the wire graph.
- `src/boundary/types.ts`: `WireShape` gains the `list` variant. `src/boundary/fingerprint.ts`:
  `canonicalWire` must serialize it (tag plus element id).
- `src/backend/boundary-plan.ts`, `src/boundary/emit/plan.ts`: `WireValuePlan`, `WireAggregatePlan`,
  the dependency-ordered aggregate sequence, and the byte-layout discovery walk (`findBytesLayout`).
  A `Vector(U8)` inside a list element must still find its concrete layout.
- `src/boundary/emit/{c,go}.ts` publish foreign types; the conversions live in
  `src/backends/{c,go}/lower.ts` (`cWireType`/`goWireType`, the per-direction conversion helpers, and
  `ensureBytesHelpers` as the closest template: arena output, allocated input, `LM_CONV_*` results).
- Concrete layouts (`src/concrete-ir`): `Vector` is `{ elements, length, capacity }` (`elements` indirect);
  `List` is the recursive prelude union `nil | cons(a, List(a))`, boxed in C/Go. A `slice` focus is a
  vector whose `capacity` marks borrowed elements, so output conversion reads only `elements`/`length`.
  Input always creates an owned vector with `capacity == length`.
- `src/backends/ts/wire.ts` (`containsUnion`, `unionsIn`, `toPublic`, `fromPublic`) and
  `src/boundary/emit/ts.ts`: today only unions and bytes need an adapter. Internally a `List` is
  `{tag:'cons', items:[head, tail]}` / `{tag:'nil', items:[]}` (`RuntimeList` in `backends/ts/runtime.ts`),
  and a `Vector` is the runtime `Vector` class; publicly both are arrays.
- `test/platforms/phase6-extensibility.test.ts` and the guide's table hold the current rejection
  expectations for `List`/`Option`/`Vector(t)`.

## Stage 1: wire graph, validation and fingerprints

1. Add `{ tag: 'list'; element: WireTypeId }` to `WireShape`, exclude it from the scalar-tag type, and add
   `WireGraphBuilder.list(element)` with id `["list", elementId]`. Insert the element dependency first.
2. In `resolveValue`, handle `Vector(t)` (non-U8) and the prelude `List(t)` before the nominal lookup.
   Require exactly one type argument. Resolve the element at path `...[element]` with the current state and
   `allowResource = false` (resources stay top-level only). Element failures are reported with the
   element's path and no extra "list" diagnostic on top. Keep `Option` and every other nominal on their
   existing diagnostics.
   Nested lists are fine. Do not let `ValueState.nominals` see the prelude `List`/`Option` nominal, or the
   recursive-nominal check would misfire on `List(List(Int))`.
3. Extend `canonicalWire` and graph comments. A list's fingerprint depends only on its element's
   fingerprint. Unchanged identities for every preexisting scalar, bytes, record, union and error shape.
4. Keep acceptance gated, as 02's stage 1 did, until every emitter converts lists (remove in stage 5,
   see commit 45fd1b8 for how the union gate was removed).

Tests (extend `test/boundary/{contracts,fingerprint}.test.ts`, add `test/boundary/lists.test.ts`):
acceptance of `List`/`Vector` of scalars, records, bytes, unions and lists, as parameters, results, record
fields, union payloads and checked-error payloads; precise diagnostics for an unsupported element
(`List(Chan(..))`, `List` of a function, resource element, open record, unresolved parameter); `List`
without or with two arguments; `Option` unchanged; `Vector(U8)` still `bytes`, `List(U8)` a list; same
fingerprint for `List(t)` and `Vector(t)`; deduplication across signatures; and that all pre-existing
fingerprints are byte-for-byte unchanged (the snapshots prove this).

## Stage 2: shared marshalling plan and generated API

1. Add `WireListPlan { kind: 'list'; fingerprint; container: 'list' | 'vector'; element: WireValuePlan }`
   to `WireValuePlan`, and include a list declaration in `WireAggregatePlan` (needed by C only; Go and TS
   skip it when emitting declarations but still walk it for ordering).
2. Keep one dependency-ordered aggregate sequence: an element aggregate precedes the list that uses it,
   and a list precedes a record/union containing it. Deduplicate declarations by fingerprint even when two
   signatures reach the list with different `container`s.
3. Audit every plan consumer (foreign type spellings, argument structs, outcome/error walks,
   `findBytesLayout`, `wireFingerprint`, the TS `unionsIn`/`containsUnion` helpers) for the new case.
   Exhaustive switches over `WireValueKind` should fail to compile until each is handled, so lean on `tsc`.
4. Decide concrete spellings in a compiled host example before freezing them: C
   `lm_l_<fingerprint>`; Go `[]Lm_<fp>` / `[]string`; TS `readonly Item[]`. Add the per-signature typedef
   alias only if cheap (see above).

## Stage 3: C conversions and ownership

- Emit the `lm_l_<fingerprint>` declaration after its element type in `bindings.h`.
- **Input (host to Laminar).** For each element, run the element's own `in` conversion into a freshly
  allocated concrete buffer, then wrap it.
  - `Vector`: allocate `length * sizeof(elem)` once, converting in place; `capacity = length`.
  - `List`: build the cons chain **from the back to the front, iteratively** so a long list never recurses
    in C. Construct cells with the lowerer's existing `cons` path (the code a `cons(x, xs)` expression
    lowers to) rather than hand-rolled allocation, so boxing and reference counts stay consistent.
  - Reject `data == NULL && length != 0`, a `length` above `SIZE_MAX / sizeof(elem)`, and any element
    that fails conversion with `LM_CONV_INVALID`. On any failure, release everything already built (the
    elements converted so far and the partial buffer or chain); release exactly once.
- **Output (Laminar to host).** Walk the vector or chain once to count, `lm_arena_alloc` an element array
  (check the arena's alignment is sufficient for the element struct; extend it if it only guarantees byte
  alignment), then convert each element with its `out` helper into the arena. All storage lives in the
  outcome's arena, so the existing `lm_release_arena` path frees it; nothing extra for the host to free.
  Overflow in `count * sizeof(elem)` is `LM_CONV_ALLOC`.
- Preserve borrowed synchronous inputs, producer-owned outputs and release callbacks. Host-supplied
  outcomes are released exactly once on both success and validation failure, as for unions.
- Tests under the existing sanitizers, with optimization on and off: empty list, one element, many
  (including > 8000, to prove no recursion), lists of strings and records with strings (lifetime after the
  producer releases its outcome), nested lists, lists of unions with an invalid tag at element *k* (partial
  cleanup, no leak under ASan), `NULL` with non-zero length, huge length, and a list inside a checked-error
  payload next to a real declared error.

## Stage 4: Go conversions

- `goWireType` for a list is `[]` plus the element type; no declaration. Zero value is `nil`.
- Input copies into a new concrete vector or chain (iterative, back to front for `List`), converting each
  element. Output copies into a fresh slice so no producer storage aliases the host's slice. Preserve the
  existing panic/host-fault classification and instance lifecycle rules; an invalid element is a
  validation failure like any other.
- Tests: aliasing (mutating the host slice after the call, and the returned slice after another call),
  nil versus empty, nested lists, lists of unions with an invalid case, large lists, lists in error
  payloads.

## Stage 5: TypeScript glue and publication

- Generalize `containsUnion` into "needs an adapter" (union, list, or bytes) and make `toPublic` and
  `fromPublic` handle lists: build a public array from a cons chain or a `Vector` **iteratively** (the
  stage-5 stack overflow in the schema writer, noted in the 01 log, is the cautionary case), and build the
  internal chain or `Vector` from an array. Note that the runtime already deep-copies lists passed between
  functions with a limit near 8000 elements in compiled TypeScript; the boundary adapter must not add a
  second, tighter limit, and the guide should state the existing one.
- Validate external input with the same checks used for tuples in 02: an actual `Array` (reject typed
  arrays other than for `bytes`), dense, no accessors, no cycles, each element validated at path
  `parameter 0[3].field "x"`. Copy; never keep a reference to the host's array.
- The public type text becomes `readonly T[]` for parameters and `T[]` for results. Check emitted `.d.ts`
  as well as runtime behavior. Lists need no generated namespace: no constructors, no `__is` helpers.
- Stage generated glue and include it in artifact inventories exactly as 02 did; verify Node and browser
  host imports from staged paths. Remove the stage 1 gate once C, Go and TS all convert lists.

## Stage 6: conformance, walkthrough and documentation

Use one corpus on all six profiles (`c-native`, `go-native`, `ts-node`, `emscripten-node`, `ts-browser`,
`wasm-browser`), mirroring `test/boundary/union-conformance.test.ts`: native and Node profiles execute it,
browser profiles use the existing harness, a missing toolchain is reported as `UNAVAILABLE` (never counted
as parity) and `LAMINAR_REQUIRE_*` style flags make it a failure. Cover: a hosted operation taking and
returning a list of records (the task's done-when); a list of `Found(..)`/`Missing` unions; a union that
carries a list; list of lists; `Vector(Float)`; `Vector(U8)` beside `List(U8)`; the empty list; a list in a
checked-error payload next to a real declared error; element ownership after the producer releases.

- Add `test/boundary/{c-lists,go-lists,ts-lists,list-conformance}.test.ts`, following the union files.
  Refresh only affected snapshots.
- `test/platforms/phase6-extensibility.test.ts`: move the `List`/`Vector(t)` acceptance probes into the
  accepted set; keep `Option`, tuples and callbacks as rejections; keep the historical `PHASE6_BASE`
  rejection assertion and update its comment.
- Extend `examples/platforms/author-walkthrough` only if a small step 3 variant (a list result) stays
  readable; otherwise the conformance corpus is the demonstration.
- Update `docs/platform-author-guide.md`: the "what crosses" list, the table rows for `List` and
  `Vector(t)`, the ownership and copy-cost text, JS representation, and replace the "count plus an indexed
  accessor / resource handle" workaround advice with a pointer to lists (keeping the resource-handle
  pattern where retention is the point, as `sqlite` does). Update `docs/tasks/README.md` status and add
  the `Option` follow-up.

Suggested targeted checks (never the full suite; run the new files too):

```sh
bun test test/boundary/contracts.test.ts test/boundary/fingerprint.test.ts test/boundary/emit.test.ts test/boundary/lists.test.ts
bun test test/boundary/c-lists.test.ts test/boundary/go-lists.test.ts test/boundary/ts-lists.test.ts test/boundary/list-conformance.test.ts
bun test test/boundary/union-conformance.test.ts test/boundary/conformance.test.ts
bun test test/platforms/phase6-extensibility.test.ts test/platforms/phase5-conformance.test.ts
```

## Completion criteria and risks

Done when a hosted signature taking and returning a list of records transfers and executes on all six
profiles, lists of unions and unions of lists work, ownership and invalid-value tests are clean under the
sanitizers, the guide describes the implemented contract, and no preexisting fingerprint or generated
snapshot changed except by the intended additions.

Main risks:

- **Recursion on the language side.** `List` is a recursive cons chain; every conversion loop must be
  iterative in C, Go and TS or long lists crash at the boundary.
- **Leaks on partial failure** when an element fails midway through input conversion (C especially).
- **Arena alignment** for element arrays of structs; strings and bytes only needed byte alignment.
- **Conflating `List` and `Vector`** in the plan: the container is a plan attribute, not part of the
  identity. Two signatures sharing one fingerprint but different containers must each convert correctly.
- **`ValueState.nominals` and the prelude `List`**: if resolution falls through the nominal branch the
  recursive check will wrongly reject nested lists.
- **Scope creep into recursion.** The wire graph stays acyclic here; a list of `Node(m)` is task 04's
  recursive reference, which will extend `list` with a reference element rather than change this shape.
