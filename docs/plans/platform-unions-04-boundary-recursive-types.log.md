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
