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
