# Platform unions 04, stage 0: spike findings

Spike only; no production code changed. All four assumptions of the plan's stage 0 hold. One plan hedge is
now resolved (item 1) and one plan note is sharpened (item 3). Two incidental observations are at the end.

Method: a scratch copy of `examples/platforms/tea-ui` (outside the repository) with a replacement
`platform/entry.lm` and a `platform.json` reduced to the one entry `platformStep` and the `ts-node` adapter.
Bun scripts called `prepareProject` (src/platform-project.ts) on the copy's `apps/todo/main.lm`, then
`project.validate()` and `emitProject`, and read the checked unit from `project.program.units`. The scratch
files are not committed.

## 1. Concrete types at link time: confirmed

Scratch wrapper (appended to the application root by the platform's `link` declaration, exactly as
`entry.lm` is today):

```text
fn platformStep(model: Model, msg: Msg): {status: Int, model: Model, view: Node(Msg), message: String} {
    try { let next = update(model, msg); {status: 0, model: next, view: view(next), message: ""} }
    catch { Rejected(why) -> {status: 3, model: model, view: view(model), message: why} }
}
```

It links and checks. The checked signature of the export unit (`unit.signature.type`), with identities
shortened:

```text
fn( plain Model:Model, plain Msg:Msg )
  -> plain record { message: String, model: Model:Model, status: Int, view: pkg-Node:Node(Msg:Msg) }
quantified: []   (no type variable anywhere)
```

- `Node(Msg)` is specialized: the argument is the concrete `Msg:Msg`, never a `variable`, so
  `boundary/unresolved-parameter` does not fire. `nominalCase(program.imports, Node(Msg), 'Column')` returns
  `[List(Node(Msg))]` and `Button` returns `[String, Msg]`: the instantiated payloads already name
  `Node(Msg)` again, which is the type-key recursion the plan's `["nominal", typeKey(type)]` id relies on.
- A parameterized record alias for the result expands. Replacing the result with
  `type StepA(m, n) = {status: Int, model: m, view: Node(n), message: String}` (note `=`, an alias) and
  returning `StepA(Model, Msg)` produces the identical checked signature. (A `:=` record would be a
  nominal; the plan wants the alias.)
- What the boundary says today, from `project.validate()` on the same entry:
  - parameter 0 (`Model`, a nominal record) and the result's `model`, `status`, `message` fields pass;
  - `parameter 1: nominal type Msg is not a transparent record` and
    `result.field "view": nominal type Node is not a transparent record`, both
    `boundary/unsupported-nominal`.
  This matches the plan's "nominal sums are a prerequisite" finding exactly; `Node(Msg)` is rejected for
  being a sum, not for being unresolved.
- The checked nominal records its cases in declaration order (`Text, Column, Row, Button, Checkbox`;
  `Add, ClearDone, Remove, Rename, Toggle`), so stage 1's alphabetical sort is a real reordering step, not a
  no-op.

No link or specialization fix is needed. Stages 1 to 4 can proceed.

## 2. Structural recursion: confirmed, back-edges are always to nominals

Probed with `checkSource` (src/frontend.ts):

| Declaration | Result |
| --- | --- |
| `type T = [Leaf(Int), Branch(List(T))]` | `recursive-alias`: "A type alias cannot expand to itself ... Declare one of them with `:=`" |
| `type R = {next: R}` | `recursive-alias` |
| `type L = List(L)` | `recursive-alias` |
| `type A = {b: B}`, `type B = {a: A}` | `recursive-alias` (`A -> B -> A`) |
| anonymous `[Leaf(Int), Branch(List(T))]` in a signature | `unknown-type` (no way to name the cycle) |
| `type T := [Leaf(Int), Branch(List(T))]` | accepted |
| `type C := [End, Link(Int, C)]` | accepted |
| `type R := {next: R}` | accepted (the unproductive record cycle the plan rejects at the boundary) |
| `type A := [X, Y(B)]`, `type B := [Z, W(A)]` | accepted (mutual) |
| `type T := [Leaf(Int), Branch(List(Alias))]`, `type Alias = {t: T}` | accepted (a cycle may pass through an alias that expands to a record, but still passes through the nominal `T`) |

So every cycle in a wire graph passes through a `:=` nominal, and the plan's "nominal nodes get identity
before their children" design covers all of them. The `ref` mechanism does not need to cover structural nodes.

## 3. Exported functions share the `WireValuePlan` path: confirmed

- `src/boundary/emit/plan.ts`: `signaturePlan(...)` (line 223) is the only builder of a
  `BoundarySignaturePlan`, and one `WirePlans` instance serves both `boundary.roots` (exported wrappers,
  line 425, and again at 599 for the C and Go plans) and `boundary.operations` (hosted, line 431, and 638
  for C and Go).
  Parameters, result and checked-error payloads all go through `WirePlans.plan`.
- `src/boundary/transfer.ts`: exported wrappers and hosted operations both use `checkSignature`
  (`role.role === 'wrapper'` only changes the resource rules).
- Empirically, with a structural stand-in for tea-ui's shape (`Model` nominal record plus
  `msg: [Add(String), Remove(Int)]`, result `{status, model: Model, view: List([Text(String), Num(Int)]),
  message}`), `validate()` is ok and `emitProject` (ts-node) emits `bindings.ts` with the two
  `LmU_<fingerprint>` union types, so an export with a union parameter and a record result holding a list
  of unions already crosses through the same plan.
- Sharpening for stage 3: `WirePlans.plan` builds a nested tree of plan objects and caches after finishing
  a node, so it recurses without end on a cyclic wire graph. The `ref` plan is therefore required, not an
  optimization; `plan()` must return the `ref` for a node already being built.

## 4. The 05 gate: no measurements exist

- `docs/tasks/05-tea-ui-fast-snapshot-codecs.md` still says "Not yet profiled" and its "Done when" (a
  recorded baseline and an after-measurement) is unmet. `git log` has no implementation commit for task 05 (the only
  commit touching its file is the task split, 2b38954). There is no timing in `test/platforms/phase6-tea-ui.test.ts`,
  the tea-ui Readme, `bench/` or any 01 to 03 log.
- Task 05 needs no boundary change and can run any time. Per the plan, schedule the 05 spike (a step-latency
  benchmark against model size, timed by phase: decode, update, encode, render, host parse) before stage 6.
  Stages 1 to 5 are not blocked by it.

## Plan corrections

None contradict the plan. Two small text edits were made so later stages are not misled:

1. Stage 0 now points at this log and records the outcomes in one line.
2. Stage 6's hedge "if stage 0 shows an alias expands" is resolved: a parameterized `type Step(m, n) = {...}`
   alias does expand, so use it (with `=`), and the plan now also warns against `List(...)` aliases (see below).

## Incidental observations (not plan-affecting)

- A type alias of a prelude generic is rejected in the backend as `internal: Unknown type List`:
  `type Items = List(Item)` used in an exported signature fails in `prepareProject`, and
  `type Alias = List(Int)` fails the same way under `checkSource`. User-generic aliases such as
  `type StepA(m, n) = {... Node(n)}` work. This is an existing bug outside this task; avoid
  `type X = List(...)` aliases in the new fixtures and tests (write `List(...)` inline) and consider filing it.
- The existing `state.nominals` guard is keyed by the bare nominal name, so today `Node(Int)` nested in
  `Node(Msg)` would also read as recursion. Stage 2's `typeKey` identity removes that, as planned.

# Stage 1: nominal sums on the wire (no recursion yet)

Implemented as specified. A declared nominal sum (a nominal whose cases are not the single
self-named record form) resolves through `resolveNominalSum` in `src/boundary/transfer.ts`: each case
payload is read with `nominalCase(imports, type, caseName)`, resolved through the shared `resolvePayload`
helper (also used by structural unions), and the cases are numbered with `numberCases` (code point order,
`ERROR_CASE_DISCRIMINATOR_BASE`). The node is `{tag: 'union', nominalId, cases}`; the id is
`["nominal-union", nominalId, [[name, discriminator, payload]...]]` (structural ids stay
`["union", ...]`). `nominalId` is the bare checked nominal name (such as `@%2Fapp%2FHost%2Elm@Host.Msg`),
like a nominal record's, so two instantiations of one generic sum (`Tagged(Int)`, `Tagged(String)`) share a
`nominalId` and differ by payload ids. A phantom parameter that does not change any payload would therefore
dedupe two instantiations into one node; harmless on the wire, and stage 2's `typeKey` identity removes it.
`fingerprint.ts` (`canonicalWireShape`) and `emit/plan.ts` (`wireFingerprint`) add `nominalId` only when
present, so every structural union, list and record is byte-identical (the pinned
`EXISTING_SHAPES_FINGERPRINT` and the contracts snapshots did not move).

Diagnostics. Payload problems read `parameter 0.case "Chars".payload 0: ...` and every independent one is
reported. A nominal with no cases is `boundary/empty-union`; a case without a checked constructor is
`boundary/unsupported-nominal`. `Option` still hits its own rejection first; opaque, linear and resource
checks and the `state.nominals.includes(name)` recursion check still precede the sum branch, so recursive
sums (`Chain`, `Tree`) are still `boundary/recursive-type` until stage 2.

Gate. `BoundarySpec.allowNominalSums` (to `TransferPolicy.allowNominalSums`) accepts them; without it the old
`nominal type X is not a transparent record` rejection is unchanged. `emitBoundary` and `WirePlans.plan`
refuse a boundary containing a union node with a `nominalId` (`nominalSumsNotImplemented`).

## Audit of the plan consumers (item 3): no lowering difference

Ran the gate disabled in a scratch (not committed): `Msg := [Zed, Alpha(Int), Mid(String, Int)]`,
`Wrap := [Wrap(Msg, List(Msg)), Bare]` as exported-wrapper parameters and result, and as hosted-operation
parameters and result, on `ts-node`, `c-native` and `go-native`.

- The wire-facing generated files (`bindings.h`, `bindings.c`, `bindings.go`, `bindings.ts`, the
  `bindings.json` contracts) are identical to the same program written with structural unions, modulo the
  fingerprints in names. Only `program.c`, `program.go` and `program.ts` differ, in internal type names.
- Executed round trips: C (clang, ASan and UBSan, `-O0` and `-O2`), Go (`go run`) and TS (Bun, including
  the invalid-case path `unknown case "Nope"`) all converted the nominal sums correctly, in parameters, results,
  as a case payload and as a list element. Internally the nominal layout numbers cases in declaration order and
  boxes payloads that mention a nominal (C: `Tuple_... *v0`), and `mapConcreteCase` finds them by name, so the
  existing union conversions need no change.
- So the gate is only a test-coverage gate. Remove it once each profile has emitter tests with a nominal sum
  (the stage 4 TS tests, stage 7/8 C and Go tests, or earlier if convenient). Plan consumers that walk
  `WireValuePlan` by `kind` need no change for nominal sums; the next ones that matter are the cycle-aware
  walks of stages 2 and 3.

## Plan correction (affects stage 2)

Stage 2 proposed `["nominal", typeKey]` as the id of every nominal node. Node ids are serialized by
`canonicalWire`, so that would change the id (and therefore the fingerprint) of every existing nominal
record. The plan text now says acyclic nominal nodes keep their bottom-up id, and the `typeKey` id is only a
provisional resolution id that cyclic nodes retain.

## Incidental

- Types a hosted operation exposes must be declared inside the `impl` (otherwise `Public ... exposes
  private nominal type`). Test fixtures declare nominal sums there.
- `type T := [Call(() ={}> ())]` is rejected by the checker ("must say what effects it has"), so a
  function-payload sum cannot be written in source; the function-field diagnostic stays covered by the
  structural-union tests.

# Stage 2: cyclic wire graph, validation, fingerprints

Implemented, still gated. Recursion shares the stage 1 flag (`BoundarySpec.allowNominalSums`; with it off, a
recursive record or sum keeps its old `boundary/unsupported-nominal` or `boundary/recursive-type` rejection).
`emitBoundary` and `WirePlans.plan` throw `recursiveTypesNotImplemented` for any boundary whose graph has a
cyclic node (checked before the nominal sum refusal, on all six profiles). No emitter output changed: the
contracts snapshots, `EXISTING_SHAPES_FINGERPRINT` and every stage 1 to 3 test pass unchanged apart from one
stage 1 test that asserted recursion was rejected (now asserts acceptance).

## What was built

- `src/boundary/wire-graph.ts` (new): `wireChildren(shape)`, `stronglyConnected(nodes, roots, compare)` (Tarjan;
  components in dependency order, `cyclic` set) and `uninhabitedNodes(nodes)`.
- `transfer.ts`: a nominal record or sum is resolved under the provisional id `["nominal", typeKey(type)]`, held
  on `ValueState.open`. A nominal already open returns that id as a back-edge (`builder.backEdge`, which records
  the first position) instead of failing. `WireGraphBuilder.finish()` then assigns final ids and builds the
  graph. `resolveValue` hands out provisional ids, so `checkSignature` remaps its wire parameters, result and
  checked-error payloads through `finish().remap`. `mergeWireGraphs` re-orders the merged graph.
- `types.ts`: `WireTypeGraph` gains `components` and `cyclic`; `order` is the concatenation of the components.
- `fingerprint.ts`: `wireLabeler` (exported for tests); `canonicalWire`, `canonicalErrors` and the operation and
  export wire signatures write ids through it.
- Diagnostics: `boundary/recursive-type` now means only "no case without recursion" (reported once per group, at
  the position that first referred back into it); distinct nesting beyond 64 is `boundary/type-too-deep`.

## Deviations from the plan text (and why)

1. **Which nodes keep the typeKey id.** The plan (as amended in stage 1) said to re-key a node to its bottom-up id
   "when no back-edge to it was recorded". That is entry dependent for mutual recursion: entering `A` records a
   back-edge to `A` only, so `B` would get a bottom-up id built on `A`'s typeKey id, while entering `B` gives the
   reverse; one boundary with signatures entering from both sides would hold two nodes for one type. Instead
   `finish()` runs Tarjan over the provisional graph, and a nominal keeps the typeKey id iff it is in a cyclic
   component. Structural nodes inside a cycle (the list in `Tree`, the union inside `Doc`) take bottom-up ids over
   their children's final ids, which is well defined because every cycle contains a nominal. Acyclic nodes
   keep exactly the ids of stages 0 to 1 (verified: all pre-existing fingerprints and snapshots byte-identical).
   The plan text now says this.
2. **Productivity is a fixed point, not "a union with a case that leaves the component".** A group such as
   `T := [Leaf(Int), Branch(Pair)]`, `Pair := {a: T, b: V}`, `V := [W(Pair)]` has a union with a leaving case but
   `V` and `Pair` have no value. `uninhabitedNodes` computes the least fixed point of "a value exists" (scalars,
   resources and lists always; a record needs all fields; a union needs one case with all payloads) and a
   recursive group with an uninhabited member is reported once. This accepts and rejects exactly what the plan
   intended for the listed examples.
3. **Fingerprint labels instead of renaming nodes.** `canonicalWire` still lists `{id, shape}` sorted by id, but
   `id` and every reference are written through `wireLabeler`: a node that cannot reach a cycle is named by its id
   (byte identical to before, nothing allocated when the graph has no cycle), and a node on a cycle or containing
   one is named `rec:<sha>` of its iso-recursive unfolding (back-edge `["rec", distance up the path]`). Acyclic
   nodes that contain a cycle need a label too, since their bottom-up ids embed the typeKey text. Tests check the
   label of `A` and `B` is the same entering from either side, differs between them, and that renaming a case,
   a payload or the nominal changes the ABI fingerprint.
4. **Graph order.** Roots are the builder's completion order, so for an acyclic graph `order` is exactly the old
   order (tested). Members of a recursive component are sorted by id so generated order is entry independent.

## Findings for later stages

- Nominal ids nest: an acyclic nominal's id embeds its children's ids as JSON strings inside JSON, so a chain of
  nominals nested `n` deep makes ids of size about `2^n` (a pre-existing property; 10 deep is fine, 40 deep
  ran out of memory building the id). Recursion is not affected (a cyclic nominal's id is its short
  typeKey), but a long acyclic chain of distinct nominals around a recursive type is. `boundary/type-too-deep`
  at 64 never fires first for such a chain; if a real program needs deep distinct nesting, switch acyclic ids to a
  hash of the bottom-up text (that would move every fingerprint, so it needs its own decision).
- Resolution re-walks a nominal each time it is met (as before), which is what records each list position's
  container in `containers` (keyed by path). A back-edge position is not walked, so `containers` has no entry
  for a list reached only through a `ref`; stage 3's `ref` plan must reuse the container of the first expansion
  (all positions of one type share one Laminar container only if the source says `List` and `Vector`
  consistently; check this). Unfolding and re-walking enumerate simple paths through a recursive group, which is
  small for hand-written types (tea-ui's `Node` group is one union and one list).
- Checked records list fields in code point order (`kids` before `value`), as for nominal records in stage 1.
- The checker rejects polymorphic recursion (`type P(a) := [Z, S(P(List(a)))]`: "can only mention itself with
  its own parameters"), so `type-too-deep` is reachable only by a long chain of distinct nominals; the test builds
  70 nominal records.

# Stage 3: shared marshalling plan and generated API

Implemented: the plan, ordering and declaration text, with emission still refused. `emitBoundary` keeps its
two gates (`recursiveTypesNotImplemented`, `nominalSumsNotImplemented`); the gates inside `WirePlans.plan` are
gone, so `compileBoundary` and `planTsBoundary` plan recursive and nominal-sum boundaries (the stage 1 audit
found no lowering difference, so the plan layer needs no gate). The TS, C and Go lowerers throw
`recursiveConversionNotImplemented(...)` (`src/backend/boundary-wire.ts`) when a conversion meets a `ref`.
All pre-existing snapshots and fingerprints are byte-identical (contracts, fingerprint, emit, the union and
list plan, emitter and conformance suites pass unchanged). New tests: `test/boundary/recursive-plan.test.ts`
(plan data, ordering, entry independence, byte-layout search, declarations compiled with clang/Go/tsc) with
its snapshot.

## Spellings, frozen by compiling a host example first (clang `-std=c11` and `c99 -pedantic -Werror` with
ASan/UBSan, `go vet` and `go run`, `tsc --strict`)

- C: `typedef struct lm_u_<fp> lm_u_<fp>;` (and `lm_t_<fp>` for a record) for every recursive record and union,
  in one block before the first aggregate; the definition is then a bare `struct lm_u_<fp> { ... };`. A second
  `typedef struct T {..} T;` is a C11-only feature and fails `-std=c99 -pedantic`, so do not reuse it. A `ref`
  record field, union payload item, constructor parameter and getter output is `const T *` and `const T **`; a
  `ref` as a list element is plain `T` (`lm_l_<fp>` is `{ const T *data; uint64_t length; }`).
  Non-recursive aggregates keep `typedef struct T {..} T;`, byte for byte.
- Go: a `ref` slot (field, payload field `C<d>V<i>`, constructor parameter, getter result) is `*T`; a slice
  element is `[]T`. No forward declaration is needed.
- TypeScript: a recursive union is its existing `LmU_<fp>` alias, which may name itself. A recursive *record*
  needs its own alias, `LmT_<fp>` (`export type LmT_<fp> = { readonly kids: LmT_<fp>[]; ... }`), emitted by
  `generateTsBindings` from the new `TsBoundaryOptions.records` (a bindings module is now also generated for a
  boundary with a recursive record and no union). Union payloads spell arrays as `T[]` (mutable), as for every
  union payload, so the plan's `items: [readonly Tree[]]` became `items: readonly [LmU_<fp>[]]`.

## What was built

- `WireRefPlan { kind: 'ref'; fingerprint; target: 'record' | 'union' }`; `recursive?: true` on record and union
  plans on a cycle; `TsRecordPlan`. `target` is an addition to the plan text so a spelling needs no table
  lookup.
- The `ref` rule is **uniform, not stack based**: an edge whose parent is on a cycle and whose child is a nominal
  record or union of the same component (`WirePlans.isRef`). Entry independent, so one struct per fingerprint
  and the pointer decision is the same in the declaration and the conversion. A plan expands a recursive
  nominal only at a signature position or when entered from outside its component. Plan size is linear in the
  component (no path enumeration). Every cycle contains a nominal (stage 0), so an expansion that never enters
  a `ref` is finite.
- Consequence: a `ref` is never a signature position's own type. A parameter `List(Tree)` is a list whose
  element is a `ref`, and `Tree` is then defined by an aggregate. All in-component edges to a nominal are
  pointers in C and Go even where a by-value member would have been legal (`Block := {doc: Doc}` inside
  `Doc`'s list holds `Doc` by pointer). Simpler and uniform over a marginally nicer host struct.
- **The aggregate table holds the container-accurate definition.** `containers` has no entry for a list
  reached only through a back-edge (stage 2 finding), and a `ref` hides the target's body, so `WirePlans` keeps,
  for each recursive nominal, its first expansion at a signature position, found like this: a `ref` met at a
  position whose resolver walk was not already inside that nominal queues the nominal with that position and
  the open set; `aggregates()`/`definition(fp)` expand the queue (with the signature's own `containers`). The
  entry of a recursive nominal in `aggregates` is that expansion (a recursive nominal never reached from a
  signature falls back to a site-less plan with placeholder `list` containers, which cannot happen for a real
  boundary). A recursive nominal's lists use the same containers wherever it appears (they come from its
  declaration), so "first wins" is exact. The container lives in the nominal that holds the list, never in a
  list aggregate: one list node can be `List` in one nominal and `Vector` in another, which is why a `ref`
  never targets a list. **`aggregates()` must run after every `signaturePlan`** (it settles the queue); `compileBoundary` and `planTsBoundary` were reordered.
- `aggregates()` orders each cyclic component with a postorder DFS over by-value edges (not list elements, not
  `ref`s), members in id order; acyclic components are unchanged. Test: same aggregates and declarations
  (modulo independent-component order) with the operations in either order.
- Plan cache: a plan containing a list or a `ref` is only cached when built without a site (it depends on the
  position); plans without either are shared, as before.

## Audit of plan consumers (all stop at `ref`)

`wireFingerprint` reads shape ids only. `findBytesLayout` follows a `ref` into the definition, once per
(fingerprint, layout), so a `Vector(U8)` that only a `ref` reaches still yields `bytesLayout` (tested).
`goWireType` (three copies: `emit/plan.ts`, `emit/go.ts`, `backends/go/lower.ts`), `wireCType` (`emit/c.ts`,
`backends/c/lower.ts`) and `tsWireType` spell a `ref` as the target's type name. TS `needsAdapter` (true for a
ref), `unionsIn` and the new `recursiveRecordsIn` (name the target, go no further), `containerKey` and
`unionsOf` (skip it; comments say why), `toPublic`/`fromPublic` and the lowerers' `wireHelper` (throw
`recursiveConversionNotImplemented`). `ts/lower.ts` imports the recursive-record aliases beside the union types.

## Notes for later stages

- Stage 4 (TypeScript): a `ref`'s target is found by fingerprint in `TsBoundaryOptions.aggregates` (which holds
  the definition), so generate one named internal-to-public and public-to-internal function per recursive
  union/record from that table, and call it by name at a `ref`; `unionsOf` currently collects unions only
  from signature-position plans, so a recursive union that is only reached by a `ref` there (a `List(Tree)`
  parameter) needs its adapter from the table. `internalName`'s container key is built from the plan, not the
  table; the definition fixes the containers, so key recursive adapters by fingerprint alone. The depth counter
  threads through those named functions. `needsAdapter` is true for any recursive union or record.
- Stages 7 and 8 (C and Go): `wireHelper` is already memoized by (direction, fingerprint, layout) before its body
  is generated, so a `ref` can simply call `wireHelper(definition, layout, direction)` and recursion ends at the
  cached name. Look the definition up in `compiled.c.aggregates` (or have the lowerer's boundary options carry
  the map). A `ref` field/payload is a pointer (`const T *` in C, `*T` in Go): reject NULL/nil, count depth,
  allocate the pointee from the arena on output. A `ref` list element is read in place from `data[i]`. The
  concrete layout of a boxed variant or a recursive record is a pointer to the layout; `findBytesLayout`
  already skips record fields that are not `value` fields, mirror that care in the conversion.
- Remove the `emitBoundary` gates for a profile only when its conversions and tests exist (stage 4 for the TS
  profiles). `recursiveTypesNotImplemented` wording is "planned, ... conversions not yet enabled".
- The C forward-declaration block names every recursive record and union (not only `ref` targets); it is
  harmless and keeps the rule trivial.
- `generateTsBindings` and `lower.ts` now accept recursive record aliases, but nothing consumes them until
  stage 4 turns emission on; no end-to-end TS test exists for them yet.

# Stage 4: TypeScript glue and publication

Implemented for `ts-node` and `ts-browser`. Nominal sums and recursive types are accepted and emitted on those two
profiles; every other profile is unchanged (C, Go, `emscripten-node` and `wasm-browser` all convert through the C or
Go lowerers, not the TypeScript adapter, so they keep both gates). No preexisting fingerprint, snapshot or generated
text moved: the contracts, fingerprint, emit, nominal-sum, recursive-types, recursive-plan, union and list suites
(including the C, Go and Emscripten conformance runs) pass with only two expectation edits (below). New:
`test/boundary/ts-recursive.test.ts` (45 tests, optimization on and off, Node and browser staging, tsc strict).

## Gates: how they were lifted for the TypeScript profiles only

- `validateBoundary` computes the transfer policy flag as `spec.allowNominalSums === true || profile is ts-node or
  ts-browser`. The internal `BoundarySpec.allowNominalSums` flag still exists and still gates C and Go (the stage 1
  contract and fingerprint tests that toggle it on `c-native` are untouched).
- `emitBoundary` applies the stage 1 and stage 2 refusals only when the profile is not `ts-node` or `ts-browser`
  (`recursiveTypesNotImplemented` first, then `nominalSumsNotImplemented`, as before). The gates inside `WirePlans`
  were already gone in stage 3.
- Two stale expectations changed: `recursive-plan.test.ts` asserted `toPublic` of a `ref` throws; it now asserts the
  call text. `recursive-types.test.ts` asserted every profile refuses emission; it now lists the C and Go profiles
  (the TypeScript profiles are asserted not to throw that error).

## Design of the adapters (`src/backends/ts/wire.ts`)

- **Named functions at a `ref`.** Every node with `recursive: true` (a nominal on a cycle, and the structural union
  or record inside it) gets named functions `__lm_pub_<fp>(v, d)` and `__lm_int_<fp>(v, path, d)`; a `ref` is a call
  to the target's function by name, so no expansion is unbounded. A recursive node is named by fingerprint alone
  (its declaration fixes the list containers, so the plan's container key is dropped for it); a non-recursive union
  keeps the stage 3 container key. A recursive *record* gets the same pair (inline records are unchanged).
- **Depth threading.** `deep(plan)` is true for a recursive node, a `ref`, or anything containing one. Only the
  adapters of deep plans take `d`; every other adapter, and every program without recursion, is byte-identical to
  before (`DEPTH_HELPERS` is emitted only when a recursive function exists; asserted by a test with a plain
  nominal sum). `toPublic` and `fromPublic` take a `depth` expression (`'0'` outside generated functions, `'d'`
  inside). A `ref` hop passes `d + 1`; every other edge passes `d`; each recursive function starts with
  `__lm_deep(d, path)`, which fails with `nesting is deeper than 1000 levels` when `d >= LM_WIRE_MAX_DEPTH`.
- **What a level is** (the C and Go stages must match this exactly): the depth of a value is the number of recursive
  nominal values on its longest path, outermost counted as 1, so `Chain` with `n` links ending in `End` is `n + 1`
  levels and a `Tree` of nested `Branch` values with one `Leaf` at the bottom is `branches + 1`. At most
  `LM_WIRE_MAX_DEPTH = 1000` levels are accepted (tested at exactly 1000 and 1001, and 999 versus 1000 links). The
  structural union or record inside a nominal does not count, and two components that do not refer to each other
  add (the depth is passed on, not reset). List length and breadth do not count. The constant lives in
  `src/backend/boundary-wire.ts` as `LM_WIRE_MAX_DEPTH` for the C and Go stages to share.
- **Both directions are capped.** Public to internal fails with an `invalid-value` `LaminarTrap` at a path
  (`parameter 0.Branch.items[0][0]...: nesting is deeper than 1000 levels`; `result...` for a hosted result, `hosted
  <symbol> error...` for an error payload). Internal to public is trusted but cut off the same way (path
  `internal value`). A cyclic host object (a tree whose child list contains the tree, a self-linked chain, a
  directory that lists itself) therefore fails after 1000 hops instead of looping or overflowing the stack.
- **Collecting adapters.** `unionAdapters(plans, aggregates)` now also takes the aggregate table. It walks the
  signature-position plans, emits functions for each union and each recursive record (first expansion wins, deduplicated
  by name), records every `ref` fingerprint it meets and then walks the table definition of each recursive nominal
  that had no expansion in those plans (a `List(Tree)` parameter only reaches `Tree` through a ref). The stage 3 note
  that definitions carry container-accurate lists holds: a `Tree` reached only by a ref and one reached directly produced
  one function pair each (asserted).
- **Frames.** Converting a `Tree` costs about three JS frames per level (named function, list helper, element
  closure) and a `Chain` one; depth 1000 converts under Bun and under Node's default stack (the built-artifact test runs
  a 1000-level tree through `appTree` in Node). The program's own representation of these values needs no work from
  the adapters, and the runtime did not overflow on a 1000-deep tree passed through a hosted call.
- **Public types.** The stage 3 aliases are what hosts import: `LmU_<fp>` names itself in a recursive union, a recursive
  record is `LmT_<fp>`, and `bindings.d.ts` and `program.d.ts` carry them (`readonly kids: LmT_..[]`). Narrowing on `tag`
  works through the alias for `Tree`, `Chain` and `Node(Msg)` (a driver compiled with `tsc --strict` recurses over each),
  and ill-typed callers (`items: ['1']`, a missing `kids`, a one-item `Link`, a wrong result type) are rejected.

## Test corpus (`test/boundary/ts-recursive.test.ts`)

One Laminar module with `Tree`, `Chain`, a recursive record `Dir`, mutual `A`/`B`, a plain nominal sum `Msg`, tea-ui's
`Node(Msg)` shape, a record whose field is a structural union that points back (`Cell`) and a hosted operation that
fails with a declared error carrying a `Tree`. Covers: round trips of object trees, chains, records, mutual recursion
and `Node(Msg)`; 500-deep, 20000-wide and complete binary trees; depth exactly at 1000 and one over, for hosted
results as well as parameters; chains of 900 (accepted) and 1100 (rejected); a cyclic host object in four shapes;
aliasing in both directions (the host and the program each get fresh nodes); a shared substructure (a DAG) accepted and
returned as independent copies; a recursive error payload next to a real declared error, valid and malformed;
malformed input and results at exact paths (`unknown case`, arity, non-array, null, sparse, accessor, a missing
recursive record field); the entry guard; generated text (named adapters, `d + 1` at a back-edge, one function per
fingerprint, no depth machinery in a non-recursive program, Node and browser programs identical, entry-order
independence); the Node artifact and the browser staged build; declarations under `tsc --strict`; and the C/Go gate.

## Findings and deviations

- **Generator version not advanced.** The plan says to advance it with the stage that changes output. Doing so moves
  every ABI fingerprint and cache key and every snapshot, which the task forbids for this stage, and recursive programs
  could not exist before this stage, so no stale cache entry can hold one. Advance `DEFAULT_GENERATOR_VERSION` in the
  last stage (or the first stage that enables a native profile), refreshing the pinned fingerprints in one commit.
- **Copy of a DAG is not shared.** A value that shares substructure converts to a fully expanded copy (and a DAG with
  doubling sharing per level costs exponential time in its depth). Only a bound on depth exists, as in the plan's
  `deep-copy-at-boundary` policy; the guide should say "a finite tree".
- **The checked-error recursion needs a structural alias.** `={...}>` takes closed record, union and row-variable
  names, so the corpus declares `type HostError = [Broken(String), Bad(Lookup.Tree)]` above the module's nominal
  (the alias refers to the impl's type, which resolves).
- **Not done here**: `wasm-browser` uses the C conversions, so it stays gated with C. `phase6-*` tests and the guide
  were not edited (stage 9). Task text for tea-ui (stage 6) now has what it needs: `platformStep(model, msg)` with
  `Node(Msg)` crosses as `{tag: 'Column', items: [[...]]}`, `Button` as `{tag: 'Button', items: [label, msg]}`.

# Stage 5: `derive schema` recursion

Implemented: the Laminar codec first, then the JavaScript artifact, then byte agreement. Nothing in the boundary,
emit or backend code changed; every boundary snapshot and fingerprint is byte-identical. What moved is every
*schema* fingerprint (both version constants were bumped, as the plan says) and one diagnostic message (below).
New tests: a recursion section in `test/schema-stage2-lists.test.ts` (Laminar round trips, descriptors, rejections),
`test/snapshot-writer-lists.test.ts` (writer against the generated encoder, the nesting limit, the compiled TypeScript
backend), `test/schema-lists-js.test.ts` (artifact, declarations under `tsc --strict`, validator) and
`test/schema-shapes-lists.test.ts` (fingerprints).

## Design

- **Shapes.** Unchanged in kind: a recursive occurrence was always the `{kind: 'nominal', ref, name}` node a nested
  type uses, so a recursive type is simply a published shape that refers to itself (`CheckedSchemaShape` has the same
  nominal reference). `Shaper.named` never refused a type being derived; the only refusal was `schemaCycle`, which is
  replaced.
- **Which cycles are refused.** `schemaGroup(owner)` is the strongly connected group of same-file types with a usable
  schema that the owner belongs to. `schemaCycleMessage` accepts a recursive group when a least fixed point finds the
  owner has a finite value (scalars, enums, options and lists always do; a record needs every field to; a union needs
  one case whose payloads all do), the same rule as the wire's `uninhabitedNodes`. Otherwise the new message, "refers to
  itself with no union case, list or option that ends the recursion: A -> B -> A". A group that uses a `wire`
  conversion is still `schema-cycle` (the old behavior, with its own wording). Both call sites (`deriveSchema` and
  `impls.ts`) call the one function. A type that only *reaches* a bad cycle (without being on it) is no longer reported
  as cyclic itself: it fails like any dependent of a refused schema, with `schema-missing-permission`.
- **Descriptor.** `Schema.Descriptor` gained `RefKind(String)` and `Schema.refKind(name)`: a reference to the nearest
  enclosing `NominalKind` of that name. A type on a cycle builds its descriptor by unfolding the other members of the
  cycle from their declarations (`SchemaDeriveContext.peer`, which supplies each member's own derive context, so names
  resolve in the member's scope; imported placeholders go into the owner's map) and writing `refKind` for a member that
  is already on the path. Descriptors of different entries to one cycle therefore differ (each starts at itself), which
  is the iso-recursive reading. Two members of one cycle with the same base name are `schema-unsupported` (a `RefKind`
  could not tell them apart). Nothing generated for a type that is not on a cycle changed.
- **Decode and encode.** Not restructured. The existing closures already reach a nominal field through
  `Schema.decode(Other.schema(), x)` and `Schema.encode(...)`, and `T.schema()` is an ordinary function that calls
  itself (or its peer) from inside its closures, which the type checker, the evaluator and the compiled TypeScript
  backend accept. The only thing that recursed forever was the eager descriptor, now finite. The cost is that every
  recursive hop builds the type's descriptor and closures again (O(size of the type) per node); a per-type named
  decode/encode function would avoid it and was not needed for the plan's tests.
- **Fingerprint.** `schemaFingerprint` writes a back-edge as `{kind: 'rec', distance}`, the number of nominals between
  the reference and the node it names (0 is the nearest enclosing nominal). Acyclic text is unchanged. Tests: stable,
  independent of case order, a payload or case or type name changes it, entering a mutual pair from either side gives
  each member the same fingerprint, the two members differ.
- **Artifact.** `inline` stops at a back-edge and leaves the nominal node (`identity`, `name`); the expansion the
  reference names is labelled `rec: [identity, ...]` (a list because one node can be the expansion of two nominals
  that wrap one another). A type with no cycle has neither, so its artifact, declaration and descriptor are unchanged.
  The runtime builds `__refs` (identity to labelled node) once and follows a nominal node in `__decode` and
  `__encodeValue`. The declaration names every labelled node: the root is `<TypeName>`, another one is
  `<TypeName>_<Nominal>` (for example `DocInput` and `DocInput_Tree`), and a copy of a type that is already named is
  spelled by that name. Declarations compile under `tsc --strict` and narrow on `tag`.
- **Nesting limit.** The reader (`Schema.decodeBytes`) fails with `transport-depth` ("nested at most 64 deep") at
  `Input` depth greater than 64 (a root is depth 0; a record entry, an option payload, a list item and a case payload
  are one deeper), path `[]`. The generated `encodeInput` already refused at the same depth with the same code, path
  and text. The Laminar writer did not: it wrote any depth, so a recursive value deeper than the reader accepts could
  be saved and not restored. `Snapshot.encodeInput` now checks the depth first (`withinDepth`, which stops at the limit,
  so its own stack is bounded) and returns `Err("transport-depth: nested at most 64 deep")`. Note the unit is `Input`
  levels, not recursive nominal values: a `Chain` link is one level, a `Tree` branch (case, then list) is two, so a
  chain of 64 links and a tree of 31 nested branches are the deepest each type can save. The decode and encode of an
  in-memory `Schema.Input` (`Schema.decode`, `Schema.encode`) and the generated validator (`decode`) have no depth
  limit of their own; only the byte format does (the validator only fails on a host value that is cyclic, or deeper
  than the JavaScript stack).
- **Versions.** `schemaTransportVersion` 2 to 3 (documented as: the bytes are unchanged; both writers now refuse
  nesting past the limit) and `schemaEncodingVersion` 3 to 4 (recursive types in fingerprints and artifacts). This moves
  every schema fingerprint and the platform cache keys, once. `test/schema-shapes-lists.test.ts` asserted the encoding
  version was 3 and now says 4; the docs that said "transport 2" say 3.

## Findings and deviations

- **Existing tests that asserted rejection changed.** `test/schema-stage2-lists.test.ts` ("a recursive List(Self) still
  gives schema-cycle") now asserts which cycles are accepted and which are refused. `test/platforms/phase6-tea-ui.test.ts`
  ("still rejects a recursive Msg") now accepts `Again(Msg)` and `Many(List(Msg))`; the tea-ui platform (still bytes
  at the wire) takes them. `test/platforms/phase5-requirements.test.ts` used `{next: Option(Settings)}` as its
  recursive example, which is now valid, so it uses `{next: Settings}`. `test/diagnostics/codes/schema-cycle.txt`
  changed to the new message (the plan asks for a more precise one); no other snapshot changed.
- **Exhaustive consumers of `Descriptor` need an arm.** `examples/platforms/image-draw/Cli.lm` and
  `test/schema-stage5/Cli.lm` matched every descriptor kind without a wildcard and got a `RefKind` arm. The guide says
  so.
- **The plan said "`inline` stops at a back-edge" and "`Descriptor` gets a reference kind"; the cut for the Laminar
  side is not at `inline` but in `deriveSchema`,** because the generated source is built from the declaration, not
  from the published shape. The shape stays a graph; both sides cut it at the same places (the first expansion of a
  type on a path is kept).
- **Not done here (as the plan says, later or elsewhere).** tea-ui still sends bytes, and the boundary's recursive
  types are separate stages. Per-hop descriptor rebuilding (above) is the one known inefficiency. The `phase5-cache`
  suite (slow, keyed on the two versions through symbols) was not run.

# Gate before stage 6: step time, before and after

Task 05's measurements still did not exist (stage 0), so a small one was made here, before any stage 6 change and
again after. `bench/tea-ui-step.ts` builds `apps/todo` for `ts-browser` (optimized), loads a model of N tasks and times
`platformStep` per message: a `Toggle` (the model changes, the whole view is rebuilt) and a rejected `Remove` (the
model and view come back unchanged). Each timed call is what a host does per click: the program entry plus the
host-side work on its result (in the old transport `JSON.parse` of the view and unpacking the snapshot bytes into a
`Uint8Array`; the message bytes are encoded outside the timer). Median of 20 toggles and 5 rejections after a warm-up,
Bun 1.4.2, macOS arm64, one run each (no variance estimate; the gap is far larger than any noise).
`bun bench/tea-ui-step.ts [--native] [--sizes 10,100,400] [--steps 20]`; `--native` times the stage 6 entries.

| tasks | before: toggle | before: rejected | after: toggle | after: rejected | speed-up (toggle) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 2.72 ms | 2.88 ms | 0.03 ms | 0.02 ms | about 90x |
| 100 | 22.99 ms | 30.10 ms | 0.12 ms | 0.08 ms | about 190x |
| 400 | 83.17 ms | 109.92 ms | 0.27 ms | 0.24 ms | about 310x |
| 1000 | not measured | not measured | 0.82 ms | 0.73 ms | |

Reading. Most of the old cost was the snapshot round trip and the JSON and hex view, not view building: the old step was
about 0.2 ms per task and the new one about 0.0007 ms per task (still linear: 0.27 ms at 400 and 0.82 ms at 1000, which
is `update`'s own list walks, the view, and the boundary's deep copy of model and view). A rejected message used to cost
about a third more than an accepted one (it decodes the snapshot a second time) and now costs the same. So 04 was the
right next step and 06 (retained handles) buys little for this workload at these sizes; it would matter for a model large
enough that the O(model) copy at the boundary shows. Not measured: a per-phase split (decode, update, encode, render, host
parse), the form app, a browser, or sizes beyond 1000. The task 05 intrinsic and re-encode ideas are moot for the step
path (the codecs are off the hot path now); `platformSave` and `platformLoad` still run the old codecs.

# Stage 6: tea-ui with native values

Implemented. `Render.lm`, the hex path, `Snapshot.restore` on the step path, `parseView` and the host JSON parsing are
gone; `Model` crosses as a plain object, `Msg` as a plain object and the view as the nested `Node(Msg)` tree.
`test/platforms/phase6-tea-ui.test.ts` passes (58 tests, in ordinary+strict and optimized+deferred builds), as do the
boundary and platform suites listed at the end.

## What was built

- **Wrappers (`entry.lm`).** `platformStart(): Driver.Step(Model, Msg)`, `platformStep(model: Model, msg: Msg):
  Driver.Step(Model, Msg)`, `platformSave(model: Model): Driver.Saved`, `platformLoad(mut bytes): Driver.Step(Model, Msg)`.
  `Driver` has the parameterized alias `type Step(m, n) = {status: Int, model: m, view: Node(n), message: String}` (with
  `=`, as stage 0 settled) and `type Saved = {status: Int, bytes: Vector(U8), message: String}`. `platform.json` lists the
  four entries on both adapters; `Render` left the module list. `platform.lm` is unchanged: `Msg` still `derives schema`
  (its codec is still generated, tested and a requirement of the contract, though nothing in the platform reads it now;
  dropping that requirement would be a contract change and is left to a decision of its own).
- **Statuses.** Step: `0` ok, `3` rejected (the model given comes back with a fresh view, `message` is the reason).
  Save: `0`, `4` (cannot save, `non-finite:` and the transport limit). Load: `0`, `1` (bad bytes, schema errors in
  `message`). Statuses 2 and 5 are gone. The catch-all `try` in the entries is gone and the program builds without it,
  as the plan asked to confirm: the platform's own integer division (`Snapshot.lm`'s byte arithmetic) all sits inside
  `pack`'s one `try`, which is why no wrapper needs another (a wrapper with an error row would be rejected at build time).
- **Deviation: `platformLoad` returns a `Step`, not `{status, model, message}`.** A restore has to show something: with
  the plan's shape the host would need another entry to get the view of a loaded model. A `Step` always carries a model,
  so for bad bytes (`status` 1) the model is `init()` and the view its view; the hosts ignore both on any status other than
  0 or 3. No `platformShow` entry was added (the host already holds the current view for `show`).
- **Persistence.** `Driver.save` is `Snapshot.save` with status data; `Driver.load` is `Snapshot.restore` plus the view.
  `Snapshot.lm` is unchanged.
- **Hosts.** `host/ts-node/view.ts` (byte for byte the same file in `host/ts-browser`, pinned by the existing test) now holds
  the whole model-holding loop, `Loop`, used by both `driver.ts` and `index.ts`: it keeps the program's own `Model` value and the
  current `Node` tree, calls the entries, and maps outcomes to a `Frame`. `parseView`, `ViewNode`-as-JSON, hex messages
  and the `sendBytes` and `corrupt` commands are gone. `ViewNode` is the public `Node` (`{tag: 'Column', items: [[...]]}`),
  the renderers (`renderText`, `toVirtual`) consume it directly, and a click (`Loop.click(n)`, the DOM mount's
  `data-action`) sends the `Msg` value held in the node straight to `platformStep`. The HTML keeps `data-action` and
  `data-message`, now the message as JSON text, for inspection only (DOM clicks resolve through the app, so a `U64` in a
  message never travels through an attribute). `createApp({trace: false})` (the form a page uses) costs the program call
  alone; the default (and the terminal host) is the dev trace.
- **The trace.** A `Frame` is still `{op, status, message, snapshot, model, view}`. In trace form each successful entry also
  calls `platformSave` and decodes the bytes with `decodeSnapshot` and the generated descriptor, so `snapshot` and `model`
  are exactly the old values (`Int` and `U64` as decimal text in `model`: the trace deliberately shows the schema form,
  so only the host's own values are numbers and bigints, per the plan's remark). A model `platformSave` cannot save ends
  the entry with status 4 and the host keeps the previous model, which keeps the old trace (the form app overflows a
  `Float` twice) and its oracle unchanged although the program itself now holds the infinite value happily. `view` is the
  native tree as deterministic JSON text (`{"t":"button","s":"+","m":{"tag":"Increment"}}`, a bigint written as a
  string). The boundary's refusal of a malformed message (`LaminarTrap`, code `invalid-value`, path `platformStep
  parameter 1...`) is reported as status 2 with the boundary's own message; the same failure on a returned value (a view
  nested past the cap, path `internal value`) is not a client error and is `fatal` like any trap.
- **Corpus (`tea-ui-corpus.ts`).** Messages are native objects (`{tag: 'Increment'}`, `Int` as a JS number: `{tag: 'Louder',
  items: [40]}`); the model expectations are unchanged (decimal text). The `sendBytes`/`corrupt` steps became
  boundary-refusal steps (status 2) and `restore` steps with bad bytes (status 1, `transport-tag:`, `shape:`); the
  validation messages are the boundary's (`platformStep parameter 1.Toggle.items[0]: expected a safe integer`). The form
  oracle takes numbers.

## The 228-command form trace

Checked against a dump of the old transport taken before any change (`[op, status, message, snapshot hex, decoded model]`
per command, from the browser host in process; throwaway script, not committed): the form trace is identical in 226 of 228
frames, **including every snapshot hex string, every status 3 and 4 and every model**; the two that differ are the two
host-side validation commands (`Louder` with `12.5` and `Rename` with `5`), whose message text is now the boundary's. The
todo trace is identical in 40 of 46 (the six differences are the validation messages) and the counter in 14 of 19 (the five
are the validation commands, with the two `corrupt` ops now called `restore`). The view text is not part of that comparison
(its message field is JSON now, not hex). The test suite's own check (`checkFrames`) is unchanged: the two hosts give equal
frames, the program's writer and the generated encoder agree on every frame's bytes, and the form oracle agrees step by
step.

## Two boundary defects the real application exposed (fixed here, not in the plan)

1. **A declared nominal record was converted unboxed on the TypeScript profiles.** The program holds `Model.{...}` as
   `{tag: <nominal name>, items: [record]}`, but the stage 1 to 4 adapters read and wrote the fields directly on the
   value, so the public value came out as `{}` and a program that read `model.count` failed. Stage 4's tests never saw it
   because they only echo a value (`d => d`), which converts to the same wrong shape and back. The record plan now carries
   `nominal` (the nominal id, which is also the box's tag) and `toPublic` and `fromPublic` read through `.items[0]` and write
   `{tag: nominal, items: [record]}`; a nominal record always needs an adapter. A regression test in
   `test/boundary/ts-recursive.test.ts` reads the fields of a nominal record nested in a nominal record. Only the TypeScript
   profiles changed (C and Go lower through concrete layouts and were exercised by the stage 1 audit and conformance runs).
2. **`Option` did not cross, so `form`'s `Model` could not.** `Model` holds `Option(String)` and `Option(Point)`. Task 07 owns
   `Option`; as a stop-gap for the TypeScript profiles only (where it is an ordinary tagged value, `{tag: 'Some', items:
   [x]}`) `TransferPolicy.allowOption` (set for `ts-node` and `ts-browser`) skips the rejection and the prelude `Option`
   resolves as a nominal sum with cases `None`, `Some`: public form `{tag: 'None'}` and `{tag: 'Some', items: [value]}`.
   C, Go and the other profiles keep the old rejection and message (their tests pass unchanged). The sum's case order and
   discriminators follow the stage 1 rule, so a later public-form decision for `Option` (task 07) would change `Some`'s
   spelling at one place; nothing else depended on the old rejection.

## Findings and deviations

- **Speed.** See the gate section: roughly two orders of magnitude on the todo workload.
- **A fixture quirk, not fixed.** In the boundary fixtures, an exported function that calls an impl function that is not in the
  `operations` list (`Lookup.moved` from `appShape`) fails the build with `invalid-ir: Duplicate definition` (the callee is
  imported and defined). The regression test writes the logic inline instead. Real platform code does not hit it
  (the application root and platform modules are linked differently).
- **tsc.** `examples/platforms/**/host/ts-node/**` joined the exclusions of `tsconfig.json` beside `ts` and `ts-browser`:
  the host imports the generated artifact, which exists only after emission (the assembler type-checks the host in its
  staged layout, and did so in every build here). That removes the tea-ui `driver.ts` error; the two remaining errors
  (`phase6-concurrency` and `phase6-go-http` tests, `Buffer`/`string`) are old and unrelated.
- **The generator version** was not advanced (stage 4's note stands): no pinned fingerprint or generated snapshot moved,
  and the only changed generated text is for programs with a nominal record on the TypeScript profiles.
- **Not done.** No browser or DOM execution (the mount code is type-checked only, as before; its click path is
  `app.click(Number(data-action))`). `docs/tasks/README.md`, the task files and the guide's "what crosses" table are stage 9's.
  The guide's tea-ui section and the tea-ui Readme, the `Node.lm` header and the entry/driver comments are rewritten.
  The `Msg` schema requirement stays (above).

## Tests run (targeted)

- `test/platforms/phase6-tea-ui.test.ts`: 58 pass (the new native-values section covers `Int` as number and `U64` as bigint, the
  option form, the nested view, a click holding the `Msg`, a rejected and a refused message, the no-trace form, a view at the
  1000-level cap and one level over, no `Render.lm` or hex path).
- `test/boundary/ts-recursive.test.ts` (47, with the new nominal-record and `Option` test), `contracts`, `fingerprint`, `emit`,
  `nominal-sums`, `recursive-types`, `recursive-plan`, `lists`, `unions`, `ts-lists`, `ts-unions`, `union-plan`, `list-plan`,
  `stage1-gate`, `bindings`, `resources`, `union-conformance`, `list-conformance`, `conformance`: all pass.
- `test/platforms/phase6-extensibility.test.ts`, `phase6-stage0.test.ts` (two `Option` rejection tests now expect `ok` on the `ts`
  target only and still expect the rejection on native and Go), `phase6-sqlite`, `phase6-sqlite-repl`, `phase6-restricted`,
  `phase5-conformance`, `phase5-requirements`, `test/snapshot-writer-lists.test.ts`: all pass.
- `tsc --noEmit -p .`: two errors, both old (`phase6-concurrency.test.ts`, `phase6-go-http.test.ts`).
- Not run: the full suite, native and Go conformance beyond the listed files, `phase5-cache` (slow).

# Stage 7: C conversions and ownership

Implemented. `c-native`, `emscripten-node` and `wasm-browser` (which build the same generated C) now accept, emit and
convert nominal sums and recursive types; Go keeps both gates. No preexisting fingerprint, snapshot or generated text
moved: a boundary without recursion produces byte-identical `program.c`, `bindings.h` and `bindings.c` (the C, union, list
and conformance suites pass unchanged), because every addition is conditional on a recursive aggregate or a deep plan.
New: `test/boundary/c-recursive.test.ts` (8 tests).

## What was built

- **`ref` helpers** (`src/backends/c/lower.ts`). A `ref` that is a record field, union payload item or tuple item is a
  `const T *` slot. `wireHelper` returns a separate helper for it, `lm_from_wire_ref_<fp>` and `lm_to_wire_ref_<fp>` (keyed
  `ref:`, so it cannot collide with the target's own helper):
  - in: `NULL` is `LM_CONV_INVALID` (the slot is zeroed), otherwise it calls the target's helper on `*value` with
    `depth + 1`;
  - out: allocates the pointee from the arena (`lm_arena_alloc(arena, sizeof *node)`, zeroed with `memset`), calls the
    target with `depth + 1`, and stores the pointer only on success. A failure after the allocation leaves the node in
    the arena, which `lm_release_arena` frees with everything else, so an error path has nothing to release.
  A `ref` that is a **list element** is not a slot (the list already points at its elements), so the list helper looks the
  target up in `boundary.aggregates` (`refTarget`) and converts the element with the target's own helper, passing
  `depth + 1` itself. The aggregate table holds the container-accurate expansion of a recursive nominal (stage 3).
- **Depth.** `wireDeep(plan)` (new, `src/backend/boundary-wire.ts`, the C twin of the TypeScript `deep`) is true for a
  recursive node, a `ref`, or anything containing one. Only those helpers take `uint32_t depth` (last parameter); every
  other helper keeps its signature. Every helper generated for a plan with `recursive: true` starts with
  `if (depth >= LM_WIRE_MAX_DEPTH) { zero *out; return LM_CONV_INVALID; }`, a `ref` hop passes `depth + 1`, every other
  edge passes `depth`, and a call from a signature position passes `0`. This is the stage 4 definition exactly: the
  outermost recursive value is level 1, the structural union or record inside a nominal does not count (same `depth`),
  two unrelated components add, list length and breadth do not count, and **1000 levels are accepted and 1001 are not**
  (`#define LM_WIRE_MAX_DEPTH 1000u` is emitted into `program.c` only for a recursive boundary). Both directions are capped,
  so a value the program itself grew past the cap fails on the way out (`grow`, below). A host's cyclic pointer graph (a
  link that points at itself, a tree that lists itself, a directory that contains itself, a mutual pair that points back)
  is therefore rejected after 1000 hops.
- **Ownership.** Unchanged in kind, now tested for recursion. Input is borrowed and deep-copied into program storage
  through the existing constructor path (`allocate_context` for boxed cases); every helper releases its own partial value
  and leaves its slot zero on failure, so a failure at any depth releases what was built (the existing tuple cleanup
  already releases earlier items when a later one, now a `ref`, fails; a test mutation that drops it is caught, below).
  Output nodes, list arrays and strings live in the outcome arena; the result is readable after the producer's pool was
  poisoned and freed and after `lm_destroy`, until the host releases the outcome.
- **Arena alignment.** `lm_arena_block.bytes` is `_Alignas(max_align_t)` when the boundary has a list (03) and now also
  when it has a recursive aggregate (a `Chain` has no list but its nodes hold `int64_t`). Other boundaries keep the old
  declaration.
- **Gates.** `emitBoundary` refuses nominal sums and recursion only on `go-native`. `validateBoundary` turns
  `BoundarySpec.allowNominalSums` into `spec.allowNominalSums ?? profile !== 'go-native'`: the flag defaults on for every
  profile whose conversions exist, and an explicit `false` still forces the old rejection (the stage 1 gate tests keep
  working that way). The flag's doc comment says so. `Option` stays accepted on the TypeScript profiles only.

## Emscripten: a finding that is not in the plan

Run under `emscripten-node` unchanged, the corpus died with `RuntimeError: memory access out of bounds`: Emscripten's
default stack is 64 KiB and a 1000-level conversion (plus the program's own recursive release of a value that deep) needs
more, and a wasm stack overflow is not a trap, it corrupts memory, so this had to be fixed rather than documented.
Measured at `-O0` (the largest frames): 256 KiB failed, 384 KiB passed. `AssemblyRecipe` gains an optional `stackBytes`,
set (to `LM_WASM_RECURSIVE_STACK_BYTES`, 1 MiB, `src/backend/boundary-wire.ts`) only for `emscripten-node` and
`wasm-browser` boundaries whose wire graph has a cycle; `invokeEmscripten` adds `-sSTACK_SIZE=<n>` and the cache's
`buildFlags` carry it. Every other recipe is byte-identical (the field is absent). The test asserts the field is present
for the two Emscripten profiles and absent for `c-native`, and runs the assembled `emscripten-node` artifact under Node with
optimization off and on (with the constant lowered to 64 KiB the run fails again, checked by hand). The `wasm-browser`
bundle gets the same flag; its JavaScript host is test-authored and was not run here (stage 9's corpus). Hosts that run the
converter on a thread with a small stack (secondary threads on some systems get 512 KiB) need about the same headroom;
`c-native` on a normal 8 MiB stack has a large margin.

## Tests (`test/boundary/c-recursive.test.ts`)

One Laminar module with `Tree` (a union through a list), `Chain` (direct), `Named` (a string before the recursive item),
`Dir` (a recursive record with a list of itself), mutual `A`/`B`, `Node(Msg)` with a nominal sum payload, and a hosted
operation failing with an error that carries a `Tree`; exports that echo and exports that call a hosted operation. The C
host (ASan and UBSan, `-O0` and `-O2`, `-std=c11 -Wall -Wextra -Werror -pedantic`) checks:

- round trips in both directions for every shape (the hosted operation copies and adds one, and the producer's storage is
  poisoned and freed before the host reads what the program returned): empty branch, a leaf, a 20000-wide tree, chains of
  0 to 12 links, all four mutual shapes, a mixed `Node(Msg)`, `Named`;
- the cap: a chain of 998 to 1001 links and a tree of 998 to 1001 nested branches through an export (accepted up to exactly
  1000 levels, `invalid-value` at 1001), hosted results of 999 and 1000 links or branches, `grow` (the program makes a
  999-link chain 1001 levels, which fails on the way out; 998 links succeeds), and 300000 deep (no stack overflow; it stops
  at the cap);
- host-built cyclic pointer graphs in all four shapes, and two cyclic hosted results;
- invalid values at depth: a bad tag after 50 links, a `NULL` link at 40, a bad tag in the third child of a branch under
  good siblings, a `NULL` list with a length, a zero tag, a mutual pair invalid at its far end, a bad string in a nested
  record, a button and the third `Named`, a bad far end and a `NULL` slot after three copied strings; and from a hosted
  result (a poisoned tag at depth 0, 1 and 2, `NULL` data, a `NULL` ref), where the producer's outcome is released exactly
  once;
- a recursive value in a checked-error payload (valid, next to a plain error, the ordinary result, and a malformed one);
- **leaks.** AddressSanitizer's leak check does not exist on macOS, and the runtime frees whatever an instance still
  holds when it is destroyed (`instance->allocations`), so a leak is only visible before the destroy. For an export whose
  argument is refused only the input conversion ran, so the instance must hold nothing then: 28 call sites assert it
  (`settle_input`). A program's own result is never released by the entry (it stays on the instance until destroy, by
  design), so that check is not made after a successful call. `program.c` and `bindings.c` (only those) are also compiled
  with `-include alloc_hook.h`, which routes `malloc`, `calloc`, `realloc` and `free` to counting wrappers in the host, and
  the counts must be equal after the destroy (output arenas and everything else). Mutation check: dropping the tuple
  cleanup in the union helper (the earlier items of a case when the recursive one fails) is reported by `Named`
  (`leak: a refused argument left runtime allocations`), and was restored.

Also asserted: the forward typedefs and pointer fields in the header, the depth guard and cap in `program.c`, no depth
machinery in a non-recursive boundary, and `emscripten-node` and `wasm-browser` publish a byte-identical `bindings.h`.
Other negative controls run by hand: `depth > LM_WIRE_MAX_DEPTH` instead of `>=` fails the cap tests at exactly 1001
levels; a 64 KiB Emscripten stack fails.

A missing toolchain is **UNAVAILABLE**: the native tests print `[c-recursive] UNAVAILABLE ...` and return (visible, not
parity), the Emscripten block likewise, and `LAMINAR_REQUIRE_C_RECURSIVE=1` makes either a failure. Here Apple clang 21,
emcc 6.0.5 and Node all ran, so nothing was unavailable (Linux and its LeakSanitizer were not available, so ASan's own leak
check did not run; the counters above stand in for it).

## Existing tests that changed

Only expectations about what is rejected: `nominal-sums.test.ts` (the gate: emission succeeds on C and is refused on Go; a
new test for the default), `recursive-types.test.ts` and `recursive-plan.test.ts` (the refusal moved to `go-native`),
`ts-recursive.test.ts` (the "C stays gated" test now asserts acceptance on C and an explicit `false` restoring the
rejection) and `unions.test.ts` (its "a recursive payload is rejected" probe used a cycle that is finite and is accepted
now; it uses `{next: Loop}`, which has no finite value). Their helpers set `allowNominalSums = false` explicitly when they
mean "flag off". No snapshot or pinned fingerprint changed.

## Findings and notes for later stages

- **The generator version was still not advanced** (stage 4's reason: it would move every fingerprint). Advance it in
  stage 9 with the pinned fingerprints in one commit.
- **A hosted result that fails conversion cannot be recovered**: `lm_boundary_fail` longjmps out of the program, and what
  the program still held on the C stack is the failed instance's to free at destroy. Nothing here depends on it.
- **Frames.** A recursive level costs the ref helper, the union (or record) helper, the list helper and, for a nominal
  record, the unwrapping helper: about four frames. At `-O0` under ASan 1000 levels ran on the default stack with a large
  margin; the cap is a constant, not a stack probe.
- **Stage 8 (Go) can follow this shape**: `wireHelper` memoizes before generating the body, `wireDeep` is shared, the level
  numbers are the ones above. The Go lowerer still throws `recursiveConversionNotImplemented` at a `ref`, and `emitBoundary`
  still refuses Go.
- **Not done here.** The six-profile corpus, the guide and the task documents are stage 9's. `wasm-browser` was verified to
  emit and to share the C path and the stack fix, but its browser host was not run.

## Tests run (targeted)

`test/boundary/c-recursive.test.ts` (8), `contracts`, `fingerprint`, `emit`, `nominal-sums`, `recursive-types`,
`recursive-plan`, `ts-recursive`, `union-conformance` and `list-conformance` (all six profiles, so Go, Emscripten and the
browser Wasm host too), `c-lists`, `c-unions`, `conformance`, `lists`, `unions`, `stage1-gate`, `bindings`, `native`,
`union-plan`, `list-plan`, `resources`, `payloadless-errors`, `fixture`: all pass. Platform suites and `tsc` are listed
below. Not run: the full suite.

- Platform and assembly suites: `phase6-extensibility`, `phase6-stage0`, `phase5-requirements`, `phase6-tea-ui`, `boundary/assemble`, `boundary/cache` (176 pass, 0 fail). `tsc --noEmit -p .`: the two old errors only (`phase6-concurrency`, `phase6-go-http`).

# Stage 8: Go conversions

Implemented. `go-native` now accepts, emits and converts nominal sums and recursive types, and the last gate is removed:
`BoundarySpec.allowNominalSums` defaults to on for every profile (an explicit `false` still forces the old rejection, which
the gate tests use), the `go-native` refusal in `emitBoundary` is gone, and so are its two placeholder errors
(`nominalSumsNotImplemented`, `recursiveTypesNotImplemented`) and `recursiveConversionNotImplemented`. No preexisting
fingerprint, snapshot or generated text moved: a boundary without recursion produces byte-identical `program.go` and
`bindings.go` (every addition is conditional on a recursive aggregate or a deep plan; a test asserts there is no
`lmWireMaxDepth` or `depth int` in a non-recursive program). New: `test/boundary/go-recursive.test.ts` (5 tests).

## What was built (`src/backends/go/lower.ts`)

- **`ref` helpers.** A `ref` that is a record field, union payload item or tuple item is a `*T` slot. `wireHelper` returns a
  separate helper for it (`lmBoundaryWireRefIn_<fp>`, `lmBoundaryWireRefOut_<fp>`, memoized under a `ref:` key so it cannot
  collide with the target's own helper):
  - in: `nil` is a failed conversion, otherwise it calls the target's helper on `*value` with `depth+1`;
  - out: converts the target into a fresh local with `depth+1` and returns its address, so the host gets a pointer to
    storage nothing else holds (the Go equivalent of the C arena allocation; there is no arena and nothing to release).
  A `ref` that is a **list element** is not a slot (`[]T` holds the elements), so the list helper looks the target up in
  `boundary.aggregates` (`refTarget`) and converts the element with the target's own helper, passing `depth+1` itself. This is the
  C stage's rule exactly.
- **Depth.** `wireDeep(plan)` (shared with C and TypeScript) is true for a recursive node, a `ref`, or anything containing
  one. Only those helpers take a trailing `depth int`; every other helper keeps its signature. Every helper generated for a
  plan with `recursive: true` begins with `if depth >= lmWireMaxDepth { return zero, false }`, a `ref` hop passes `depth+1`,
  every other edge passes `depth`, and a call from a signature position (argument, result, error payload, hosted argument,
  hosted result) passes `0`. This is the stage 4 and stage 7 definition: the outermost recursive value is level 1, the
  structural union or record inside a nominal does not count (same `depth`), two unrelated components add, list length and
  breadth do not count, and **1000 levels are accepted and 1001 are not**. `const lmWireMaxDepth = 1000` (from
  `LM_WIRE_MAX_DEPTH`) is declared (and pruned when unreferenced) in `program.go` only for a recursive boundary. Both
  directions are capped, so a value the program itself grew past the cap fails on the way out (`grow`), and a host's cyclic
  pointer graph (a link that points at itself, a slice that contains its own header, a directory that lists itself, a mutual
  pair that points back) is rejected after 1000 hops.
- **Failure classification and lifecycle are unchanged.** A conversion that fails returns `false`; the existing call sites
  turn that into the same fatals as before: `invalid entry argument`, `invalid entry result`, `invalid host result`,
  `invalid operation argument`, `invalid declared error` (all code `invalid-value`). Host faults (`host-fault` with the host's
  message) and host panics (a classification of their own, never `invalid-value`) are untouched, and an instance that failed
  rejects the next call with `StatusLifecycleError` and still destroys. The test asserts each of these with deep values in
  flight.
- **Aliasing.** Input: `string` is immutable, slices are copied into program storage, pointers are followed and their pointees
  copied. Output: every slice is a fresh `make`, every `ref` is a fresh pointee, so no memory of the program's is handed to the
  host and none of the host's is kept. A DAG (a shared subtree) is accepted and expands to a fully independent copy (as on
  TypeScript; the cost of a heavily shared DAG is exponential in its depth, so the host contract is "a finite tree").
- **Empty lists.** Input accepts nil or empty. Output of an empty list is `nil` (as for non-recursive lists in 03), inside a
  tree as everywhere else.
- **Go stack.** Goroutine stacks grow, so the cap is a correctness rule here rather than a stack-safety one, but the test host
  calls `debug.SetMaxStack(16 << 20)` first: a 1000-level conversion fits in it (the whole corpus passes), and a converter that did
  not stop at the cap (a million-link chain, a cyclic graph) would die of a stack overflow instead of returning a fatal. The
  test builders are iterative, so the host never needs depth either. A recursive level is a few Go frames (ref helper, union
  helper, list helper, element; not measured).

## Tests (`test/boundary/go-recursive.test.ts`)

One Laminar module with the same shapes as the C stage: `Tree` (a union through a list), `Chain` (direct), `Named` (a string
before the recursive item), `Dir` (a recursive record with a list of itself), mutual `A`/`B`, a plain nominal sum `Msg`,
`Node(Msg)`, and a hosted operation failing with an error that carries a `Tree`; exports that echo and exports that call a hosted
operation. A real Go program (`go vet` clean, built with the Go toolchain, optimization off and on) checks:

- round trips in both directions for every shape (a host that rebuilds the tree, a complete binary tree of 4096 leaves, a 20000-wide
  tree, chains of 0 to 12 links, all mutual shapes, a mixed `Node(Msg)`, `Named`, plain `Msg`);
- the cap: chains of 998 and 999 links accepted (999 and 1000 levels) and 1000, 1001 and 5000 refused; trees of 998 and 999 nested
  branches accepted and 1000, 1001, 5000 refused; the same for a recursive record and for a mutual pair (an A or a B on top);
  `grow` (the program makes a 999-link chain 1001 levels, which fails on the way out with `invalid entry result`; 998 succeeds);
  hosted results at 999 and 1000 levels accepted and at 1001 refused with `invalid host result`; a hosted call whose argument
  and result sit at the cap; 300000 and 1000000 deep chains and trees (no stack overflow under the 16 MiB limit, the hosted
  operation never runs);
- host-built cyclic pointer graphs in all four shapes, a three-link loop, and a cyclic hosted result: all refused;
- a DAG accepted and returned as independent copies;
- aliasing: the program's argument does not alias the caller's slices or pointers (including nested ones), the result does not
  alias the host's value, mutating or cutting every host-owned value after the call leaves the result unchanged, two results of
  separate calls share nothing and mutating the first leaves the second and a later call alone, and a result is readable after
  `Destroy`;
- nil versus empty lists inside a tree, a `Dir` and a hosted result: nil and empty in give the same empty list out;
- invalid values at depth (bad and zero tags, nil `*T` at depth 40 and at once, a bad string after good siblings, in a nested
  record, in a button, a mutual pair invalid at its far end): `invalid-value`, the hosted operation is never entered, the next
  call is a lifecycle error; and invalid values returned by the host at depth 0, 1 and 2;
- host fault and host panic with a 500-deep tree in flight keep their classification;
- a recursive value in a checked-error payload (valid beside the other declared error and the ordinary result, at the cap, over
  it, malformed, and cyclic).

Negative controls run by hand on the lowerer, each caught by a named assertion: `depth > lmWireMaxDepth` instead of `>=` (chain of
1000 links accepted), no nil check in the ref input helper (a nil link at depth 40), and a `ref` hop that does not count (the
hosted result check).

A missing toolchain is **UNAVAILABLE**: the conformance cases print `[go-recursive] UNAVAILABLE ...` and return (visible, not
parity), and `LAMINAR_REQUIRE_GO_RECURSIVE=1` makes it a failure at load. Here Go 1.26.3 ran, so nothing was unavailable.
The declaration tests (pointer for direct recursion, slice for list recursion, the constant and the guard in `program.go`,
same API with optimization on and off, no machinery without recursion) need no toolchain.

## Existing tests that changed

Only expectations about what is rejected on Go: `nominal-sums.test.ts` (emission succeeds on C and Go; the flag defaults on for
every profile, and the Go fixture there carries C symbols so it only asserts the nominal diagnostic is gone),
`recursive-types.test.ts`, `recursive-plan.test.ts` and `ts-recursive.test.ts` (the Go refusal moved to acceptance and a describe
name no longer says "gated"). No snapshot or pinned fingerprint changed.

## Findings and notes for stage 9

- **The generator version was still not advanced** (stage 4's reason stands: it would move every fingerprint). Advance it in stage 9
  with the pinned fingerprints in one commit.
- **One call per instance.** A Go `Instance` runs one export call; the tests make a fresh instance per scenario. This is old
  behavior but matters for a conformance harness, which cannot reuse an instance across inputs.
- **No leak or ownership work was needed on Go**: there is no arena and the garbage collector owns everything, so "output lifetime
  after the producer releases" reduces to "the result is readable after `Destroy`", which is tested.
- **The explicit flag is still there.** `BoundarySpec.allowNominalSums: false` is kept as a test-only switch (it is the only way to
  check the old diagnostics); nothing defaults it off any more.
- **Not done here.** The six-profile corpus (`recursive-conformance.test.ts`), the guide and the task documents are stage 9's.
  Linux and `go test -race` were not run.

## Tests run (targeted)

`test/boundary/go-recursive.test.ts` (5), `contracts`, `fingerprint`, `emit`, `nominal-sums`, `recursive-types`, `recursive-plan`,
`ts-recursive`, `unions`, `lists`, `go-lists`, `go-unions`, `stage1-gate`, `bindings` (202 pass, 0 fail), then `union-conformance`,
`list-conformance`, `conformance`, `c-recursive`, `native`, `resources`, `payloadless-errors`, `fixture`, `union-plan`, `list-plan`,
`assemble`, `cache` (128 pass, 0 fail). Platform suites: `phase6-stage0`, `phase6-extensibility`, `phase5-requirements` (92 pass),
`phase6-go-http` (53 pass), `phase6-tea-ui` (58 pass). `tsc --noEmit -p .`: the two old errors only (`phase6-concurrency`,
`phase6-go-http`). Not run: the full suite, `phase6-restricted`, `phase5-conformance`.

# Stage 9: conformance, diagnostics, documentation and the generator version

## What was built

- **`test/boundary/recursive-conformance.test.ts`** (13 tests: six profiles, the optimizer off and on, plus the "records which
  profiles ran" check). One Laminar module and one expected transcript, printed by a real host on each profile: a C host (shared
  by `c-native`, `emscripten-node` and, through `wasm.c` and a small JavaScript wrapper, `wasm-browser`; `c-native` runs under
  ASan and UBSan), a Go host, and a TypeScript driver (`ts-node`, and `ts-browser` imported from the built ES module). The host
  sources live next to the test (`recursive-conformance-c-host.ts`, `-go-host.ts`, `-ts-host.ts`), as `rich-c-host.ts` does. A
  missing toolchain is reported as UNAVAILABLE in the test title and a console warning and is never counted as parity;
  `LAMINAR_REQUIRE_RECURSIVE_CONFORMANCE=1` makes it a failure at load. Here every toolchain was present (clang, Go, Emscripten),
  so all six profiles ran and printed the identical transcript.
- **Corpus.** `Tree` through a list as a hosted parameter and result (the host rebuilds it with every leaf plus one; the host's own
  storage is freed, and the producer's storage poisoned and released, before the result is read), a leaf, the empty branch, 20000
  children; direct `Chain`; mutual `A`/`B` (four shapes plus the `B` side alone); the nominal sum `Msg` with and without payloads;
  the generic `Node(Msg)` (the tea-ui view shape) as parameter and result through a hosted operation; the depth cap (chains of 999
  links accepted and 1000 and 100000 refused, `grow` of 998 accepted and 999 refused on the way out, nested trees of 999 accepted
  and 1000 and 100000 refused); a host-built cyclic tree and chain refused; and a recursive value in a checked-error payload next to
  a real declared error (valid, at the cap, over the cap), through an exported wrapper that catches both.
- **Not in the conformance corpus** (covered by the per-profile suites): invalid tags deep in a value, aliasing details,
  partial-input cleanup and leak counting, stack-limit probes, hosted results at 1001 levels. The conformance transcript is
  deliberately small and portable; those need profile-specific hosts. The C host's release check is loose
  (`owners >= releases`) because a refused hosted result (the over-cap error payload) is not released by the program; the exact
  accounting is `c-recursive.test.ts`'s counting allocator.

## The generator version

`DEFAULT_GENERATOR_VERSION` is now **4** (`src/boundary/types.ts`, with its comment). Holding it back in stages 4, 6, 7 and 8 was
right (each would have moved every fingerprint mid-series); stage 9 is the one place to do it, and it is not too disruptive: the
version is already an input of the ABI fingerprint (`validate.ts`), the assembly fingerprint (`assemble/fingerprint.ts`, so cache
keys) and the recipe, and `validateBoundary` only accepts the current version, so nothing needed adding to make cache keys include it
(`cache.test.ts` already varies `generatorVersion` and asserts the key changes). Cached builds of every platform are rebuilt once.

Pinned values that moved, all caused by the bump alone (checked by diffing the snapshots: only `sha256`, `abiFingerprint` and
`loweringFingerprint` values and the `generatorVersion` field differ):

- `test/boundary/__snapshots__/contracts.test.ts.snap`: the c-native and go-native `abiFingerprint`, `loweringFingerprint`, recipe
  `sha256` entries and `"generatorVersion": 3` to `4`.
- `test/boundary/__snapshots__/recursive-types.test.ts.snap`: the two `abiFingerprint` values (Tree through a list; mutual recursion
  with a generic).
- `test/boundary/unions.test.ts`: `EXISTING_SHAPES_FINGERPRINT` (`def7528e...` to `789a94d4...`; its comment records the history
  152d4681, 71b8cbef, def7528e, 789a94d4). The wire node identities asserted in that file are unchanged.
- `test/boundary/fingerprint.test.ts`: expects 4 and rejects versions 1, 2 and 3; `ts-unions.test.ts` and `ts-lists.test.ts`: the
  emitted `generatorVersion` is 4.
- Nothing else pinned a fingerprint: `test/platforms/*` have no literal fingerprints (the only literals there are the vendored
  SQLite sources' hashes, unaffected); `phase5-cache`, `phase5-conformance` and `phase6-restricted` compute theirs.

## Rejection expectations

Earlier stages had already moved the old rejections: the `Option` probes in `phase6-stage0.test.ts` and
`phase6-extensibility.test.ts` already expect acceptance on the TypeScript target only (the stage 6 stop-gap
`TransferPolicy.allowOption`) and `boundary/unsupported-nominal` on C and Go; tuples and callbacks stay rejected;
`phase5-requirements.test.ts` keeps `type Settings := {next: Settings}` as `schema-cycle` (an unproductive cycle, still correct).
What was missing were positive probes: stage 9 adds accepted rows for a recursive union through a list, direct recursion, a nominal
sum and a generic recursive sum (`Node(Int)`) to the extensibility probe table (every target), and a recursive union and a nominal
sum to the stage 0 probe table.

## Documentation

- `docs/platform-author-guide.md`: nominal sums and recursive types in the wire subset list and a new section "Recursive types and
  nominal sums at the boundary" (the productive-cycle rule, the C/Go/TypeScript layout table, the finite-tree contract, the depth cap
  with its exact definition, copy cost, C ownership, the generator version, the conformance suite); the old table row became three
  (accepted, unproductive cycle `boundary/recursive-type`, `boundary/type-too-deep`) and the `Option` row says what the TypeScript
  stop-gap does; the union paragraph no longer lists recursion as rejected; the "a nominal sum becomes a union of its cases" advice
  now says it is literally so. The tea-ui paragraph ("A tree is a tree") had already been rewritten in stage 6 and was left alone.
- `docs/tasks/README.md` (status), `docs/tasks/04-*.md` (status line; it already linked the plan), `docs/tasks/07-boundary-option.md`
  (narrowed to `Option`'s public form and special-casing; records the TypeScript stop-gap and that C and Go still reject it).

## Completion criteria against reality

1. *A recursive union with a list child transfers and executes on every profile that advertises it (C, Go and the TypeScript
   profiles).* **Holds**: `recursive-conformance.test.ts` runs `Tree` on all six profiles. Caveat: the `wasm-browser` host is the
   repository's Node-run harness (the module instantiated in Node) and the `ts-browser` driver is imported in Node, as for unions and
   lists; no DOM was driven.
2. *`derive schema` accepts recursive types with identical bytes from the Laminar writer and the TypeScript codec.* **Holds**
   (stage 5; `schema-stage2.test.ts`, `schema-stage2-lists.test.ts` and `snapshot-writer-lists.test.ts` pass, 62 tests).
3. *tea-ui's tests pass with a native `Node(Msg)` and without `Render.lm`.* **Holds** (`phase6-tea-ui.test.ts`; `Render.lm` is gone from
   `examples/platforms/tea-ui/platform`). Stage 6 caveats stand: `platformLoad` returns a `Step`, the status codes shrank, and `Option`
   in `Model` relies on the TypeScript-only stop-gap.
4. *The guide describes the implemented contract.* **Holds** after this stage.
5. *No preexisting fingerprint or generated snapshot changed except by the intended additions.* **Holds, with the intended
   exceptions, all listed**: every ABI fingerprint, lowering fingerprint and cache key moved once because of the generator version
   bump (this stage); every schema fingerprint moved because `schemaTransportVersion` and `schemaEncodingVersion` were bumped (stage 5,
   as the plan says); generated TypeScript text changed for a program with a declared nominal record (stage 6, a defect fix: it had
   been converted unboxed). Stages 1 to 3, 7 and 8 changed no pinned value.
6. *Does not fully hold (not a stated criterion, but a plan promise):* a step is still O(model + view) because of
   `deep-copy-at-boundary` (measured at 0.27 ms for 400 tasks); avoiding the copy is tasks 05 and 06. `Option` crossing on C and Go is
   explicitly left to task 07. The depth cap is a constant, not a stack probe: the converters' native stack use per level was
   measured only indirectly (ASan `-O0` at 1000 levels on the default stack, Go with a 16 MiB limit, Emscripten with a raised stack).

## Tests run (targeted)

All pass.

- Boundary: `recursive-conformance` (13), `union-conformance`, `list-conformance`, `conformance`, `c-recursive`, `go-recursive`,
  `contracts`, `recursive-types`, `unions`, `fingerprint` (121 pass in the final run); earlier in the stage `emit`, `nominal-sums`,
  `recursive-plan`, `ts-recursive`, `lists`, `stage1-gate`, `bindings`, `union-plan`, `list-plan`, `resources`, `payloadless-errors`,
  `fixture`, `ts-unions`, `ts-lists`, `native`, `assemble`, `cache`, `c-unions`, `c-lists`, `go-unions`, `go-lists`.
- Platform: `phase6-stage0`, `phase6-extensibility`, `phase5-requirements` (98 pass with the new probe rows), `phase6-tea-ui` (58),
  `phase5-transport` (8), `phase5-browser` (20), `phase6-distribution` (45), `phase6-go-http` (53), `phase5-cache` (8, run alone, 898 s).
- Schema: `schema-stage2`, `schema-stage2-lists`, `snapshot-writer-lists` (62 pass).
- `tsc --noEmit -p .`: the two old errors only (`phase6-concurrency`, `phase6-go-http`).
- Not run: the full suite, `phase5-conformance` and `phase6-restricted` (very slow; neither pins a fingerprint, they compute theirs, so the
  bump cannot change their expectations).
