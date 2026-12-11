# Platform unions 04: recursive types across the boundary, in `derive schema`, and native tea-ui

Implementation plan for [task 04](../tasks/04-boundary-recursive-types.md), following the landed plans for
[01](platform-unions-01-derive-schema-lists-and-unions.md), [02](platform-unions-02-boundary-payload-unions.md)
and [03](platform-unions-03-boundary-lists.md).

## Outcome

These must work, and tea-ui must use them:

```text
type Tree := [Leaf(Int), Branch(List(Tree))]            // a recursive union through a list
type Chain := [End, Link(Int, Chain)]                   // direct recursion

hosted shape :: (Tree) ={!Read}> Tree
exported platformStep :: (Model, Msg) -> {status: Int, model: Model, view: Node(Msg), message: String}
```

The host passes and receives ordinary nested values (a JS object tree, a C tagged struct with pointers, a Go
tagged struct) and never sees boxes, cons cells or Laminar internals. `derive schema` accepts the same
types. tea-ui's `view` crosses as a real `Node(Msg)`; `Model` and `Msg` cross as real values;
`Render.lm` and the hex/JSON path are gone.

## Finding: nominal sums are a prerequisite

Task 04's text assumes 02 and 03 are enough. They are not. `Msg` (`type Msg := [Add(String), ...]`) and
`Node(m)` (`type Node(m) := [Text(String), Column(List(Node(m))), ...]`) are **nominal sums**, and
`resolveValue` in `src/boundary/transfer.ts` still rejects every nominal that is not a transparent
single-record (`cases.length !== 1 || cases[0] !== name`) as `boundary/unsupported-nominal`. Task 07 covers
only `Option`, and 02 made *structural* closed unions work. So this plan includes a stage that maps a
declared nominal sum onto the existing union wire shape (stage 1), and narrows 07 to "`Option`'s public
form and its special-casing", which then reuses this machinery. Update 07's text when this lands.

## Scope and representation decisions

- **Recursion only through nominals.** Laminar has no structural recursive types, so every cycle in the wire
  graph passes through a nominal record or sum. (Verify in stage 0; if wrong, the `ref` mechanism below
  still works but must also cover structural nodes.) A back-edge is therefore always a reference to a
  *nominal node*, and the design uses that.
- **Nominal nodes get identity before their children.** Today a node's id is built bottom-up from its
  children's ids, so it cannot be cyclic. For nominal nodes the id becomes
  `["nominal", typeKey(concreteType)]` (name plus concrete type arguments, so `Node(Msg)` and `Node(Int)`
  differ), allocated *before* the fields or cases are resolved. Resolving a nominal that is already on the
  resolution stack returns that id as a back-edge instead of `boundary/recursive-type`. Structural nodes keep
  bottom-up ids, so every pre-existing id and fingerprint is unchanged. **Acyclic nominal nodes must keep
  their existing bottom-up id too** (`["nominal", name, fields]` for records, `["nominal-union", name, cases]`
  for sums, see the stage 1 log): node ids are part of `canonicalWire`, so renaming them would move every
  existing fingerprint. Use `["nominal", typeKey]` as a *provisional* id while resolving, and re-key the node to
  its bottom-up id unless it lies on a cycle. "On a cycle" is decided on the finished graph (a strongly
  connected component of two or more nodes, or a self reference), **not** by whether a back-edge to that node
  was recorded: in `A` contains `B` contains `A`, only the entry node receives a back-edge, so the recorded-edge
  rule would give `B` a different id depending on which signature reached the group first (stage 2 log).
- **Sums reuse the `union` wire shape.** A nominal sum is `{ tag: 'union', nominalId?, cases }` with the
  02 case ordering rule (alphabetical by case name, discriminators from the same base). Nominal and
  structural unions with the same cases are different types, as nominal and structural records already are.
  A sum whose cases are all nullary is still a union on the wire; hosts see the same `{tag}` form.
- **Fingerprints of cyclic nodes use back-reference indices.** `canonicalWire` walks from the node, tracks
  the current path, and writes a back-edge as `["rec", <distance up the path>]` instead of recursing
  (iso-recursive canonical form). This makes a node's fingerprint depend only on its structure and
  nominal identities, never on traversal order or on the id scheme. Acyclic nodes serialize exactly as before.
- **Unproductive recursion stays rejected.** A cycle that does not pass through a union (`type T := {next:
  T}`) has no finite value. Keep `boundary/recursive-type` for it, reworded ("no case without recursion").
  A cycle through a union or list is accepted. The old nesting guard (`state.nominals.length > 64`) becomes a
  separate `boundary/type-too-deep` for pathological *distinct* nesting.
- **Copy policy: `deep-copy-at-boundary`, unchanged.** Inputs are borrowed and deep-copied; outputs are copied
  into producer-owned storage. Cost is O(size of the value) per crossing, which for tea-ui is O(model + view)
  per step (see the gate before stage 6).
- **Uniform depth cap on the host side of every adapter.** Recursive values have unbounded depth, and each
  adapter converts depth by recursion (the 01 log's schema-writer stack overflow near 1000 elements is the
  cautionary case). One shared constant, `LM_WIRE_MAX_DEPTH = 1000` *levels of nesting* (list length and
  breadth do not count; list conversion stays iterative as in 03). Exceeding it is an ordinary validation
  failure at a path (`LM_CONV_INVALID` in C, a validation error in Go and TS). It also protects C from a host
  that builds a cyclic pointer graph, which cannot otherwise be detected. Chosen over explicit-stack
  conversion because it is one rule on all profiles; revisit only if a real use needs deeper values.
- **Additive, data-only, ABI 1 and 2.** No existing identity or layout changes. Advance the generator
  version, and make sure cache keys include it, as in 02 and 03. No binding-file schema change.
- **Wire layouts of a recursive reference.**
  - C: a forward `typedef struct lm_u_<fp> lm_u_<fp>;` for every node on a cycle, emitted before any
    definition. A direct recursive field is `const lm_u_<fp> *` (never null for a present value, validated);
    a recursive element of a list is already behind `const <elem> *data`, so no extra pointer is needed.
  - Go: a pointer field for direct recursion (`*Lm_<fp>`); a slice element needs no pointer.
  - TypeScript: ordinary nested objects and arrays; the public type text is a named recursive alias.

## Current implementation points

- `src/boundary/transfer.ts`: `resolveValue`, `ValueState.nominals` (the recursion stack and the `> 64` guard),
  `WireGraphBuilder` (`record`, `union`, `list`, id by canonical JSON), the nominal branch (rejects a
  recursive nominal and any non-record nominal), `nominalCase(imports, type, name)` for case payloads.
- `src/boundary/types.ts` (`WireShape`, `WireTypeGraph.order` as a total dependency order) and
  `src/boundary/fingerprint.ts` (`canonicalWire`, assumes the graph is a DAG).
- `src/backend/boundary-plan.ts`, `src/boundary/emit/plan.ts`: `WireValuePlan`, the dependency-ordered
  aggregate sequence, `findBytesLayout`. Both assume a DAG; the ordering becomes strongly connected
  components.
- `src/boundary/emit/{c,go,ts}.ts` publish foreign types; conversions in `src/backends/{c,go}/lower.ts`;
  `src/backends/ts/wire.ts` (`needsAdapter`, `unionsIn`, `toPublic`, `fromPublic`, `unionAdapters`).
- Concrete layouts (`src/concrete-ir/layout-definitions.ts`) already box any variant whose payload mentions a
  nominal type ("every recursive cycle passes through such a payload"), so the *internal* representation of
  a recursive value exists on every backend. Only the wire side is new.
- `src/frontend/schema-derive.ts` (`schemaCycle`, `Shaper.named`, the `schema-cycle` diagnostics at the
  alias check and in `deriveSchema`), `src/frontend/impls.ts` (second `schemaCycle` call),
  `src/schema-shapes.ts` (`CheckedSchemaShape`, already has `{kind: 'nominal', identity, name}` as a
  reference), `src/schema-js.ts` (the `inline` pass that expands nominal references, and the
  "refers to itself" to `schema-cycle` mapping), `src/frontend/schema-library.ts` (`Descriptor`, `Input`).
- tea-ui: `examples/platforms/tea-ui/platform/{entry,Driver,Render,Snapshot,Node,platform.lm}.lm`,
  `platform.json` (ts-node and ts-browser adapters only, `entryPolicy: repeatable`),
  `host/ts-node/{driver,view}.ts`, `host/ts-browser/{index,view,vdom,dom}.ts`,
  `test/platforms/phase6-tea-ui.test.ts`, `test/platforms/tea-ui-corpus.ts`, `apps/*`.

## Stage 0: spike and verify (no code kept; write findings to a `.log.md` next to this plan)

**Done**: all four items hold; see [the log](platform-unions-04-boundary-recursive-types.log.md). Task 05's
measurements do not exist, so the 05 spike must run before stage 6.

Settle the unverified assumptions before building on them:

1. **Concrete types at link time.** Link `entry.lm` for `apps/todo` and print the checked signature of
   `platformStep` with `(Model, Msg)` parameters. Confirm `Node(Msg)` is specialized (no `variable`) when
   the boundary sees it, and that a parameterized record alias for the step result expands. The task text
   marks both "not yet verified"; if either fails, stop and fix at the link/specialization layer first.
2. **Structural recursion.** Confirm Laminar cannot write a structural recursive type, so back-edges are
   only to nominals.
3. **Ownership of exported-entry values.** Confirm an *exported* function (not `hosted`) crossing with a
   record containing a nominal sum already goes through the same `WireValuePlan` path; tea-ui only uses
   exports.
4. **The 05 gate.** Check whether task 05's measurements exist. The README asks for them before 04, and
   the O(model) per-step question below depends on them. If they do not exist, schedule the 05 spike before
   stage 6 (not before stages 1 to 5).

## Stage 1: nominal sums on the wire (no recursion yet)

**Done** (gated, see [the log](platform-unions-04-boundary-recursive-types.log.md)): the gate is
`BoundarySpec.allowNominalSums` plus an `emitBoundary`/`WirePlans` refusal; an ungated audit found no lowering
difference, so the gate can be removed as soon as emitter tests exist for each profile.

1. In `resolveValue`'s nominal branch, accept a nominal whose cases are not the transparent-record form:
   resolve each case's payload through `nominalCase`, build a union with `nominalId`, and keep every other
   nominal diagnostic. `Option` keeps its own rejection message ("handled separately", task 07). Opaque,
   linear and resource checks stay ahead of this.
2. `WireGraphBuilder.union` takes an optional `nominalId` and includes it in the id; `canonicalWire` writes it
   as it does for records. Case order and discriminators follow 02 (reuse `compareCodePoints` and
   `ERROR_CASE_DISCRIMINATOR_BASE`-style numbering already used for structural unions).
3. Audit the plan consumers: the TS adapter, C/Go union emitters and lowering must treat a nominal sum like
   a union. Check that the concrete layout of a nominal sum and a structural union convert through the same
   helpers; if the layouts differ, add the one lowering difference here.
4. Keep acceptance **gated** until the emitters pass their tests, as in 02/03.

Tests (`test/boundary/nominal-sums.test.ts`, extend `contracts`/`fingerprint`): a nominal sum as a
parameter, result, record field, union payload and list element; generic sum with concrete argument
(`Node(Int)`); nominal and structural unions with the same cases get different fingerprints; `Option`,
opaque, resource and linear nominals unchanged; all preexisting fingerprints byte-for-byte unchanged.

## Stage 2: cyclic wire graph, validation, fingerprints

**Done** (gated, see [the log](platform-unions-04-boundary-recursive-types.log.md)): recursion shares the
stage 1 flag `BoundarySpec.allowNominalSums`, and `emitBoundary`/`WirePlans.plan` refuse a cyclic graph with
`recursiveTypesNotImplemented` until stage 3. Items 1 to 4 below hold with the refinements recorded in the log:
ids are settled in a `finish` pass (SCC based), the productivity check is a least-fixed-point "a value
exists" computation, and `canonicalWire` labels every node that touches a cycle by its iso-recursive form.

1. `resolveValue`'s nominal branch: compute `nominalKey = typeKey(type)`, allocate the node (empty) with id
   `["nominal", key]` and push it on the stack *before* resolving children. A nominal already on the stack
   returns its id and records `builder.cyclic.add(id)`. Fill the node's shape after its children resolve.
   Update `WireTypeGraph`: `order` stays a dependency order for acyclic nodes, and the graph additionally
   carries `components` (strongly connected components in dependency order, via Tarjan on the finished graph).
2. Productivity check after resolution: every strongly connected component must contain a `union` node with
   a case that leaves the component (or a list, whose empty value is the base). Otherwise report
   `boundary/recursive-type` at the path that closed the cycle.
3. `canonicalWire`: path-tracking walk with `["rec", distance]` back-edges as above; cache per node only for
   acyclic nodes (a cyclic node's text depends on its entry point, so each cyclic node's fingerprint is
   computed from itself as the root). Check that a different traversal entry to the same cycle does not
   change the fingerprint of the node you started from.
4. Move `64` to `boundary/type-too-deep`; `boundary/recursive-type` no longer means "any recursion".
5. Gate stays on.

For stage 3: `WireTypeGraph` now has `components` (SCCs in dependency order, `order` is their concatenation,
members of a recursive component sorted by id) and `cyclic` (a set of ids); `wire-graph.ts` exports
`wireChildren`, `stronglyConnected` and `uninhabitedNodes`. Every cycle contains a nominal node, whose id is
`["nominal", typeKey]`; the structural list/union/record nodes inside a cycle have ordinary bottom-up ids built
on it. The stage 2 refusal sits at the top of `WirePlans.plan` and at the top of `emitBoundary`; remove those
two checks when `ref` plans land.

Tests (`test/boundary/recursive-types.test.ts`): acceptance of `Tree` (through a list), `Chain` (direct),
mutual recursion (`A` contains `B` contains `A`), recursion through a record field, through a union payload
inside a list inside a record, a generic recursive type with concrete arguments (`Node(Msg)`); rejection of
the unproductive cycle; fingerprint stability (same type reached from two entries; renaming a case changes it;
`Tree` and a structurally identical but differently named `Tree2` differ); graph dedup across signatures;
snapshots of the contract output.

## Stage 3: shared marshalling plan and generated API

**Done** (declarations only, see [the log](platform-unions-04-boundary-recursive-types.log.md)): the plan,
ordering, audit and spellings below are built and tested; `emitBoundary` still refuses a recursive boundary
because no conversion exists yet (the TypeScript, C and Go lowerers refuse a `ref` by name).

1. Add `WireRefPlan { kind: 'ref'; fingerprint; target: 'record' | 'union' }` to `WireValuePlan`: a
   back-reference to a recursive nominal whose body is declared elsewhere. The rule is uniform and does not
   depend on where a walk starts: **every edge from a node on a cycle to a nominal record or union of the same
   strongly connected component is a `ref`**, and a nominal reached from outside its component, or as a
   signature position's own type, is expanded once. A plan walk never descends through a `ref` (it has no
   children, so every walk terminates); consumers that need the target look it up in the aggregate table by
   fingerprint. (The first draft said "the aggregate being defined", a stack-based rule; that makes the
   spelling depend on the entry and cannot give C and Go one struct per fingerprint.)
2. Aggregates are emitted in component order. A recursive record or union carries `recursive: true`, every one
   gets a forward declaration before the first definition, and the definition order inside a component is a
   postorder over by-value edges (a list's element and a `ref` are behind a pointer and do not count), members
   visited in id order, so the output does not depend on which signature reached the component.
3. Audit every plan consumer for the new case and for termination: foreign type spellings, argument structs,
   outcome and error walks, `findBytesLayout` (it follows a `ref` through the aggregate table, at most once per
   layout), `wireFingerprint` (reads ids, never children), TS `needsAdapter`/`unionsIn`/`containerKey`/
   `unionsOf` (all stop at `ref`). Lean on `tsc` exhaustiveness.
4. Freeze spellings in a compiled host example first: C forward typedef and pointer field; Go pointer field;
   TS recursive alias (`type Tree = {tag:'Leaf', items:[number]} | {tag:'Branch', items:[readonly Tree[]]}`).

## Stage 4: TypeScript glue and publication (first, because tea-ui needs only TS)

**Done** (see [the log](platform-unions-04-boundary-recursive-types.log.md)): `ts-node` and `ts-browser` accept and
emit nominal sums and recursive types (the C and Go profiles, `emscripten-node` and `wasm-browser` keep both gates).
Conversions are named adapter functions per recursive union or record, called by name at a `ref` with a depth
counter checked against the new shared `LM_WIRE_MAX_DEPTH = 1000` (`src/backend/boundary-wire.ts`). Depth is the
number of recursive nominal values on a path, so `n` chain links are `n + 1` levels. `test/boundary/ts-recursive.test.ts`
covers the plan's list. The generator version was not advanced (see the log); do it with the last stage.

- `toPublic`/`fromPublic` become named, mutually recursive adapter functions per cyclic union, called by name
  where the plan has a `ref` (inline expansion cannot be unbounded). Thread a depth counter through
  `fromPublic`; exceeding `LM_WIRE_MAX_DEPTH` fails at the path. Internal-to-public conversion is trusted but
  also depth-capped so a runtime bug cannot hang a host.
- External input checks as in 02/03 (plain data, no accessors, dense arrays), plus cycle protection: the depth
  cap already bounds a cyclic JS object graph. Copy; never keep a reference to the host's value.
- Emit the recursive public type alias in the generated `.d.ts`; check the declaration compiles under `tsc
  --strict` and that discriminated-union narrowing works on `Tree`.
- Stage the generated glue and artifact inventories exactly as 02/03 did; verify Node and browser host
  imports from staged paths. Remove the stage 1 and 2 gates for the TS profiles (`ts-node`, `ts-browser`,
  and the TS-hosted `wasm-browser` host path if it uses the same adapter; check) and keep them for C and Go.

Tests: `test/boundary/ts-recursive.test.ts`: round trips of deep and wide trees, depth exactly at and over the
cap, a cyclic host object, a mutated input after the call (aliasing), `Chain` of length 900 and 1100, shared
substructure (a DAG, not a cycle) accepted, a recursive value in a checked-error payload.

## Stage 5: `derive schema` recursion

**Done** (see [the log](platform-unions-04-boundary-recursive-types.log.md)): `derive schema` accepts a type that
reaches itself (through a union case, a list or an option) and refuses a cycle with no finite value as `schema-cycle`
with a new message. The Laminar codec calls `T.schema()` at each recursive hop; the descriptor stays finite by
unfolding the other members of a cycle inline and ending every back-edge in the new `Schema.Descriptor.RefKind(name)`.
The generated JavaScript artifact labels the expansion a back-edge names with `rec` and reads a `nominal` node as a
reference to it. `schemaTransportVersion` is 3 and `schemaEncodingVersion` is 4; the bytes are unchanged, and both
writers (Laminar `Snapshot.encodeInput`, generated `encodeInput`) now refuse nesting past 64 with `transport-depth`,
exactly where `Schema.decodeBytes` does.

Independent of stages 1 to 4 (shares only the cycle-fingerprint idea); can run in parallel.

- **Shape model.** `Shaper.named` currently refuses a nominal that is being derived. Allow it: a recursive
  occurrence becomes the existing `{kind: 'nominal', identity, name}` reference, which `schema-js.ts`'s
  `inline` pass currently expands. Replace `schemaCycle` as an error with a productivity check (the cycle must
  pass through a union or list, as for the wire) and report an unproductive cycle with a new,
  more precise `schema-cycle` message. Both call sites (`deriveSchema` and `impls.ts`) change together.
- **Descriptor and fingerprint.** `Schema.Descriptor` needs a reference kind: add `RefKind(String)` (the
  nominal identity) and have `inline` stop at a back-edge instead of expanding it. The schema fingerprint
  uses the same `["rec", distance]` canonical form as the wire. Bump `schemaTransportVersion` and
  `schemaEncodingVersion` (accepted in 01); the change is additive, so existing snapshots still decode.
- **Values are unchanged.** `Schema.Input` is already a finite value tree and keeps tags 1 to 10; no new
  byte-format tag. The decoder's existing depth limit applies to nesting; record the limit and how a
  too-deep value is reported (`schema` error code and path), and make the Laminar writer and the generated
  TypeScript codec agree at exactly the limit.
- **Generated codecs.** A generated `schema()` today composes `Schema.describe(Other.schema())`, which would
  recurse forever at construction for a self-referencing type. Generate the descriptor with a `RefKind` at the
  back-edge, and generate the encode/decode functions as ordinary recursive functions per type (the language
  supports recursion). This is the part most likely to need design iteration: do the Laminar codec first, then
  the JS artifact (`src/schema-js.ts`), then assert byte agreement.
- **Iterative or capped.** The Laminar writer already sizes first and fills one vector (01 stage 5); keep that,
  and confirm its stack use is the nesting depth, not the length. The generated TS codec gets the same depth
  cap as the decoder.

Tests: extend `test/schema-stage2*.test.ts`: round trip of `Tree`/`Chain`/mutual recursion through
`Schema.encode`/`Schema.decodeBytes`; the TypeScript codec and the Laminar writer produce identical bytes;
fingerprint stability and dependence on structure; unproductive cycles still `schema-cycle`; at-the-limit and
over-the-limit nesting; a recursive type inside a record field and inside an option.

## Gate before stage 6

**Done** (see [the log](platform-unions-04-boundary-recursive-types.log.md)): task 05's measurements did not exist, so
`bench/tea-ui-step.ts` measured the step before and after stage 6 on the `todo` app (toggle at 10, 100, 400 tasks: 2.7, 23.0
and 83.2 ms before; 0.03, 0.12 and 0.27 ms after; 0.82 ms at 1000). Most of the old cost was the snapshot round trip and the
JSON and hex view, so stage 6 was the big win and 06 buys little at these sizes.

Look at task 05's measurements (stage 0, item 4). The native `Node(Msg)` removes JSON and hex but the step is
still O(model) (decode into Laminar storage, re-expose publicly) because of deep copy at the boundary. If most
of the cost was the snapshot round trip, stage 6 helps a lot; if it was view building, it helps less, and 06
is the real fix. Stage 6 is still worth doing (it deletes `Render.lm` and the hex path and is the done-when),
but record the measurement before and after.

## Stage 6: tea-ui with native values

**Done** (see [the log](platform-unions-04-boundary-recursive-types.log.md)): `Render.lm` and the hex path are gone, `Model`,
`Msg` and the view cross as real values, `platform.json` lists `platformStart`, `platformStep`, `platformSave` and
`platformLoad`, and `test/platforms/phase6-tea-ui.test.ts` passes. Deviations: `platformLoad` returns a `Step` (so a restore
has a view; bad bytes give status 1 and `init()` as a placeholder model); the real application exposed two TypeScript
boundary defects, fixed here (a declared nominal record was converted unboxed; `Option` is accepted on the TypeScript profiles
only, as a nominal sum, because `Model` holds options, a stop-gap for task 07); and the trace's frames are identical to the
old transport's except for the two host-side validation messages (226 of 228 form frames).

- **Wrappers** (`entry.lm`): `platformStart() -> Step`, `platformStep(model: Model, msg: Msg) -> Step`, where
  `Step := {status: Int, model: Model, view: Node(Msg), message: String}`. A parameterized `Step(model, msg)`
  record alias in `Driver` (`type Step(m, n) = {...}`, with `=`; stage 0 confirmed it expands at the
  boundary). Do not alias `List(...)` (`type X = List(t)` fails in the backend today, see the log).
- **Statuses shrink.** With real values, "bad snapshot" and "bad message" (1, 2) become boundary validation
  failures, handled by the adapter, not statuses. Remaining: `0` ok, `3` rejected (`model` is the model
  given; `view` renders it again; `message` is the reason). `4` (cannot save) moves to the persistence entries
  below and `5` (internal) disappears with the platform's own integer division, so the catch-all `try` can
  go. Confirm by building without it. Update the guide's status table.
- **Persistence stays, as an option.** `Snapshot.lm` and the derived schema are kept for persistence:
  `platformSave(model: Model) -> {status, bytes: Vector(U8), message}` and `platformLoad(bytes) -> {status,
  model, message}` (bad bytes become status data here, because they are untrusted file contents, not a typed
  value). Resolves the open question "does tea-ui keep `Snapshot`": yes, off the hot path.
- **Remove** `Render.lm` and its module entry, the `hexOf` path, and `Snapshot.restore` from the step path.
- **Hosts.** `host/ts-node/{driver,view}.ts` and `host/ts-browser/{index,view,vdom,dom}.ts` stop calling
  `parseView` and use the native tree: convert the public `Node` (`{tag: 'Column', items: [[...]]}`) into the
  existing `ViewNode` the renderers and `vdom.ts` use, or make the renderers consume `Node` directly where it is
  simpler. A click delivers the *`Msg` value* held in the node (a plain object), which the host passes
  straight to `platformStep`; no byte decoding. Keep `decodeSnapshot` for the persistence entries and the
  dev trace. `Int` and `U64` cross the boundary as JS number and bigint (not the decimal text of the derived
  schema form); update the host trace formatting and the corpus.
- **`Node(m)` and the model type.** `Model` is a nominal record, `Msg` a nominal sum, so both now resolve
  through stages 1 to 3. `platform.json` stays ts-browser and ts-node only.
- **Docs.** Rewrite tea-ui's Readme (the "entries and the frame" and "no recursion" parts), the guide's
  tea-ui section ("A tree is a string at the wire" becomes obsolete) and the `Node.lm` header comment.

Tests: `test/platforms/phase6-tea-ui.test.ts` and `tea-ui-corpus.ts` pass on a native `Node(Msg)` with no
`Render.lm`; the byte-identical 228-command form trace still holds (same app behavior, new transport); a
rejected message returns the unchanged model; a deep `Node` (nesting near the cap) renders; persistence
save/load round trips and rejects a corrupt file with a status, not a throw. Record the before/after step
time on the workload from 05.

## Stage 7: C conversions and ownership

**Done** (see [the log](platform-unions-04-boundary-recursive-types.log.md)): the C converters handle nominal sums and
recursive types, so `c-native`, `emscripten-node` and `wasm-browser` accept and emit them (Go keeps both gates; the
internal flag `BoundarySpec.allowNominalSums` now defaults to on for every profile but `go-native`, and an explicit
`false` restores the old rejection). The depth counter matches the TypeScript definition exactly (1000 levels, the
outermost recursive value is level 1, a `ref` hop adds one). `test/boundary/c-recursive.test.ts` runs a real C host
under ASan and UBSan with optimization off and on, plus an assembled `emscripten-node` build. Findings: a wasm stack
of 64 KiB (Emscripten's default) cannot hold 1000 levels, so a recursive Emscripten boundary now links with
`-sSTACK_SIZE` (new optional recipe field `stackBytes`); AddressSanitizer's leak check does not exist on macOS, so the
test also compiles the generated program against counting allocator wrappers.

- Forward typedefs and definitions per stage 3. Direct recursion is a pointer field; the host owns input
  storage for the call, and outputs live in the outcome arena like every other aggregate.
- **Input.** Convert a recursive value with a depth counter threaded through the element conversions;
  `depth > LM_WIRE_MAX_DEPTH` is `LM_CONV_INVALID`. Reject a `NULL` recursive pointer where a value is
  required. Construct boxed internal cases through the lowerer's existing constructor path so boxing and
  reference counts stay consistent. On any failure release everything built so far, exactly once (03's rule).
- **Output.** Allocate nested nodes from the arena (alignment as 03 settled), counting before allocating, so
  `lm_release_arena` frees the whole tree and the host frees nothing extra. Size overflow is `LM_CONV_ALLOC`.
- Sanitizers on, optimization on and off. Tests (`test/boundary/c-recursive.test.ts`): `Tree` and `Chain`
  round trips; depth at, over, and far over the cap (no stack overflow in the converter, no leak under ASan);
  a host-built cyclic pointer graph is rejected, not looped on; invalid tag deep in a tree cleans up partial
  input; output lifetime after the producer releases its outcome; a recursive value in a checked-error payload.

## Stage 8: Go conversions

**Done** (see [the log](platform-unions-04-boundary-recursive-types.log.md)): the Go converters handle nominal sums and
recursive types, so `go-native` accepts and emits them and the last gate is gone (`BoundarySpec.allowNominalSums` now defaults
to on for every profile, and the `emitBoundary` refusal and its two placeholder errors are deleted; an explicit `false` still
restores the old rejection). The depth counter matches the TypeScript and C definition exactly (1000 levels, the outermost
recursive value is level 1, a `ref` hop adds one, both directions: 1000 pass and 1001 fail). `test/boundary/go-recursive.test.ts`
runs a real Go host with the stack limit lowered to 16 MiB, optimization on and off. A missing toolchain is UNAVAILABLE
(`LAMINAR_REQUIRE_GO_RECURSIVE` makes it a failure).

- Pointer field for direct recursion, slice element for list recursion; nil pointer where a value is required
  is a validation failure; the depth cap as in C. Output copies into fresh storage so no producer memory aliases
  the host's. Preserve panic/host-fault classification and lifecycle rules.
- Tests (`test/boundary/go-recursive.test.ts`): round trips, depth cap, a cyclic Go pointer graph rejected,
  aliasing (mutating the host value after the call and the returned value after another call), nil versus empty
  lists inside a tree, a recursive value in an error payload.

## Stage 9: conformance, diagnostics and documentation

**Done** (see [the log](platform-unions-04-boundary-recursive-types.log.md)): `test/boundary/recursive-conformance.test.ts` runs
one transcript on all six profiles (`LAMINAR_REQUIRE_RECURSIVE_CONFORMANCE=1` makes a missing toolchain a failure), the generator
version is now 4 (pinned fingerprints and two snapshots refreshed, nothing else), the guide and task documents are updated, positive
probes were added beside the surviving `Option`/tuple/callback rejections, and the completion criteria are checked in the log.

One corpus on all six profiles (`c-native`, `go-native`, `ts-node`, `emscripten-node`, `ts-browser`,
`wasm-browser`) mirroring `union-conformance` and `list-conformance`: native and Node profiles execute it,
browser profiles use the existing harness, a missing toolchain is `UNAVAILABLE` (never parity) and
`LAMINAR_REQUIRE_*`-style flags make it a failure. Cover: `Tree` through a list (the task's done-when),
direct `Chain`, mutual recursion, a nominal sum with and without payloads, a generic recursive type
(`Node(Msg)` shape) crossing as parameter and result, depth at/over the cap, a recursive value in a checked-error
payload, ownership after the producer releases.

- Add `test/boundary/recursive-conformance.test.ts`; refresh only affected snapshots.
- `test/platforms/phase6-extensibility.test.ts` and `phase6-stage0.test.ts` / `phase5-requirements.test.ts`
  hold the old rejection expectations: move recursive and nominal-sum probes to accepted; keep `Option`, tuples
  and callbacks as rejections.
- Guide (`docs/platform-author-guide.md`): the table row "a recursive type" becomes accepted and gains the
  unproductive-cycle row; add nominal sums to "what crosses" and fix the "A nominal sum type becomes a union of
  its cases" advice (now literally true); document the depth cap, copy cost and the C/Go layouts; replace the
  tea-ui "tree is a string" paragraph. Update `docs/tasks/README.md` status and narrow task 07; link this plan
  from the task file.

Suggested targeted checks (never the full suite; run the new files too):

```sh
bun test test/boundary/contracts.test.ts test/boundary/fingerprint.test.ts test/boundary/emit.test.ts
bun test test/boundary/nominal-sums.test.ts test/boundary/recursive-types.test.ts test/boundary/ts-recursive.test.ts
bun test test/boundary/c-recursive.test.ts test/boundary/go-recursive.test.ts test/boundary/recursive-conformance.test.ts
bun test test/boundary/union-conformance.test.ts test/boundary/list-conformance.test.ts test/boundary/conformance.test.ts
bun test test/schema-stage2.test.ts test/schema-stage2-lists.test.ts test/snapshot-writer-lists.test.ts
bun test test/platforms/phase6-tea-ui.test.ts test/platforms/phase6-extensibility.test.ts
```

## Order and parallelism

Stages 0 to 4 are the critical path to tea-ui; 5 is independent and may run alongside 2 to 4; 6 needs 4 (and
the 05 gate); 7 and 8 need 3 and are independent of 6; 9 is last. If time is short, ship 0 to 6 (TypeScript and
tea-ui) and leave C and Go behind their gates with the diagnostics unchanged for those profiles, then finish
7 to 9. The done-when in the task requires all of them.

## Completion criteria and risks

Done when a recursive union with a list child transfers and executes on every profile that advertises it (C,
Go and the TypeScript profiles), `derive schema` accepts recursive types with identical bytes from the Laminar
writer and the TypeScript codec, tea-ui's tests pass with a native `Node(Msg)` and without `Render.lm`, the
guide describes the implemented contract, and no preexisting fingerprint or generated snapshot changed except by
the intended additions.

Main risks:

- **Nominal sums were not in the task.** They are a real prerequisite and the largest scope addition. The
  layouts of a nominal sum and a structural union may differ in the concrete IR (stage 1, item 3).
- **Fingerprint soundness for cycles.** A back-reference scheme that depends on traversal entry would make
  contracts unstable across builds. The stage 2 tests (same cycle from different entries, rename sensitivity)
  are the guard; keep acyclic canonical text byte-identical.
- **Plan walks that assume a DAG.** `findBytesLayout`, the TS `unionsIn`/`containerKey`, the aggregate ordering
  and every other recursive plan walk will loop on a `ref` unless made to stop. `tsc` exhaustiveness finds the
  new case, not the termination.
- **Host stack overflow.** Recursive conversion in C, Go and TS is bounded only by the depth cap; a missing
  threading of the counter on one path reintroduces the overflow. Test far over the cap on every profile.
- **Cyclic host input in C.** Undetectable except through the depth cap. Document that the host contract is
  "a finite tree".
- **Generated schema codecs for self-reference** (stage 5): descriptor construction recursing forever is the
  failure mode; do the Laminar codec first.
- **tea-ui is still O(model) per step** by `deep-copy-at-boundary`. This work removes JSON and hex, not the copy;
  expect 06 to be the real performance fix (the gate says so up front).
- **`Int` form differs** between the boundary (number) and the schema text form (decimal text); the host
  trace and corpus need an explicit conversion.
