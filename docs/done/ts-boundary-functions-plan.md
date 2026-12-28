# Functions across the TypeScript boundary

Status: complete (phases 1 to 4). Written 2026-12-24 against `d03808b0`.

## Goal

Let ordinary Laminar functions cross the TypeScript reference interface (ABI 3) as plain, typed
JavaScript functions, including inside records, unions and lists. The first user is a UI platform whose
view holds its event handlers (see the [declarative UI note](../spikes/declarative-ui.md)):

```text
type View(s) = [Text(String), Column(List(View(s))), Button(String, (mut ~s) ={![]}> ())]
```

```ts
const place = program.values.borrow(model);
handler(place);                              // the function held by the Button
model = program.values.finish(place);
```

**Hosts are trusted.** ABI 3 already relies on them not to reuse a transferred value, not to keep a borrowed
place, and to finish every borrow. Function values get the same treatment: the generated types and docs
state the rules, and nothing checks them at run time.

## What already works

Today `src/boundary/transfer.ts` rejects these types with `boundary/function-field`. A throwaway platform got
around that by hiding a view inside a `type opaque`, which ABI 3 carries without looking inside. With no
compiler change, in both ordinary and `--optimize` builds:

- JavaScript took three handlers out of the tree and called them with one `values.borrow` place. The
  finished model was correct, and an exported entry worked afterwards.
- A plain JavaScript function put in a handler's place was called correctly by Laminar.

So the work is in admitting, describing and testing these types, not in a new calling mechanism.

## Relation to the existing plan

[Function values across the platform boundary](boundary-function-values-plan.md) proposes callback handles
with a registry, generation-tagged tokens and call counting on every profile. This plan replaces it **for the
TypeScript profiles**. C and Go still need an answer for how a host calls a closure and keeps its captures
alive, so that plan stays open for them. (Since then C and Go have one too, in
[ABI 3 for C and Go](c-go-abi3-plan.md), and the older plan is retired.)

## Design decisions

1. **A function crosses as itself.** No handle, wrapper, token or registry. Its declared type is a
   TypeScript function type, and passing one costs nothing.
2. **Both directions, any position.** Parameters, results and nested data, from Laminar to the host and back.
   A function written by the host is trusted to match its Laminar type, as a hosted operation is.
3. **The host may keep a function** for as long as the program instance lives. Closures already belong to the
   instance that made them, and that rule is unchanged. There is no separate scoped or retained marker.
4. **Reusable and `once` functions cross; `linear` ones do not.** `once` appears in the generated type as
   `LmOnce<F>`, an alias of `F` that documents the rule. Debug builds already trap a second call to a Laminar
   `once` closure. `linear` stays out because linear nominals cannot cross either.
5. **Direct calls skip the entry guard.** Exported entries refuse to start while another entry is running; a
   direct call has no such check. The rule for hosts: call a function either from inside a hosted operation, or
   when no entry is running, and never start an entry from inside a function call.
6. **Programs that use tasks or channels are rejected, for now.** The backend compiles such a program
   entirely to generators, so calling one of its functions would return an unstarted generator. Report
   `boundary/suspending` at the function type. Supporting them needs a helper that runs the function on the
   instance's scheduler, plus a decision about calls made while that scheduler is already running.
7. **Checked errors stay out at first.** A function type that can throw is rejected, as an exported wrapper
   that throws already is. Platforms can return the failure as data.
8. **Effects must be visible.** A function's effect row must be closed. A hosted operation that receives a
   function must declare that function's effects among its own, or calling it would hide them. Dependency
   rows and unresolved type variables are rejected, as elsewhere at the boundary.
9. **Only ABI 3 changes.** ABI 1 and 2, C, Go and Wasm keep `boundary/function-field`.

Opaque types keep working as they do now, functions and all: the host carries them and cannot look inside.
Phase 4 writes that down and phase 3 tests it.

### Rejected alternatives

- **Generated call wrappers** that check the entry guard and integers. They would be the only checked part of
  an interface that otherwise checks nothing, and would give a function a second identity.
- **Always calling through `values.call(f, ...args)`.** It would hide the generator problem in decision 6, but
  makes every handler call clumsier to serve programs that are not supported yet.

## Phases

### Phase 1: validate and describe function types (complex) — complete

- Add a `fn` shape to `WireShape` in `src/boundary/types.ts`: its kind (reusable or `once`), its effects, and
  the type and ownership of each parameter and the result.
- In `src/boundary/transfer.ts`, admit it when `policy.reference` is set and apply decisions 4, 7 and 8 with
  specific diagnostics and paths. Parameters use the existing ownership rules, so `mut ~T` is a call-scoped
  borrow and `own ~T`, read-only `~T` and lens results stay rejected.
- Include functions in recursive types: `View(s)` reaches itself around a function field, and its state type
  is reached only through the function's parameter.
- Extend the graph walks, `src/boundary/fingerprint.ts` and `src/boundary/emit/wire-plan.ts`. Changing a
  parameter, ownership, kind or effect must change the fingerprint. Existing fingerprints must not move.
- In `src/boundary/validate.ts`, reject decision 6's programs. The test must agree with `detectsTasks` in
  `src/backends/ts/lower.ts`; share one definition if they can differ.

**Done when** validator tests cover each accepted position and each rejection, C, Go and ABI 1/2 results are
unchanged, and golden fingerprints are unchanged. Keep acceptance behind an internal policy flag until
phase 2 can print the types.

**As built**, for the later phases:

- The flag is `BoundarySpec.allowFunctionValues` (off by default). Phase 2 removes it there and in
  `TransferPolicy`, and replaces the `fn` case that throws in `ReferencePlans.plan`
  (`src/backends/ts/boundary-plan.ts`).
- `WireFunctionShape` holds `kind`, `effects`, `parameters` and `result`; each position is an
  `{ownership, type}`, and a `mut ~T` parameter is `borrowed` with `T` as its type.
- Codes: `boundary/function-linear`, `boundary/function-throws`, `boundary/function-effects` (an open row),
  `boundary/hidden-effects` (decision 8's hosted operations), `boundary/unsupported-needs`,
  `boundary/unresolved-parameter`, `boundary/lens` and `boundary/suspending`.
- A function in a parameter must state its effects (`={![]}>` for none). `={}>` leaves them open, because
  anything may be passed. A returned function may leave them to inference.
- Decision 6 and the TypeScript backend share `usesTasks` (`src/execution-behavior.ts`), which looks at every
  unit, reachable or not.
- `typeKey` ignores a function's kind, effects and ownership, so nominals over function types are identified
  by `boundaryTypeKey` (`src/boundary/function-types.ts`). Opaque types keep `typeKey`.
- Only hosted operations are checked for hidden effects, as decision 8 says. A function the host supplies as a
  value, whose own parameter is a function with effects it does not declare, is not.

### Phase 2: generate the TypeScript declarations (simple) — complete

- Add the function case to `src/backend/boundary-plan.ts` and `src/backend/boundary-reference.ts`. A `mut ~T`
  parameter prints as `LmBorrow<T>`; unit prints as `null`.
- Emit `LmOnce<F>` from `src/backends/ts/boundary-bindings.ts`, only when used, and add decisions 3 to 5 to
  the trusted-host comment at the top of the generated file.
- Treat a function as carried unchanged in the `toHost` / `fromHost` shapes, like a resource or opaque value.
- Remove the phase 1 flag.

**Done when** a generated `View` type checks in a strict host, calling a handler with the wrong state type is
a TypeScript error, and platforms without function types generate byte-identical bindings.

**As built**, for the later phases:

- `ReferenceTypePlan` has a `fn` case holding `call: 'reusable' | 'once'` and `parameters` / `result` as
  `ReferenceValuePlan` (`mode` is the wire ownership). `referenceType` prints `(a0: T, ...) => R`; a
  `once` type is `LmOnce<F>`, a `borrowed` position is `LmBorrow<T>`, and unit is `null`. The function's own
  positions always use runtime layouts, in the host spelling too, because the function is carried
  unchanged: `referenceShape` maps it to `'id'` (like a resource or opaque value), so `toHost` / `fromHost`
  pass it through.
- `LmOnce<F>` and the decisions 3 to 5 bullets in the trusted-host comment are emitted only when the
  boundary contains a function. A boundary without one generates byte-identical declarations (the
  `abi3-*` emit-golden snapshots did not change). `LmOnce` is in `REFERENCE_RESERVED_NAMES` always.
- The phase 1 flag is gone: ABI 3 admits functions by default. ABI 1/2, C, Go and Wasm still report
  `boundary/function-field`; function values remain refused on a non-TypeScript profile even for ABI 3.
- `test/boundary/function-bindings.test.ts` tests the spellings, the `id` shapes, the conditional comment
  and `LmOnce`, the pinned digest of unchanged non-function bindings, and typechecks a strict host
  against a generated recursive `View` (a `Button` handler called with the right and wrong state types).
  Existing ABI 3 tests that expected `boundary/function-field` were updated to expect acceptance; ABI 1/2
  assertions are unchanged.

### Phase 3: run it (simple) — complete

Extend the ABI 3 tests in `test/ts/retained-values-calls.test.ts` and
`test/boundary/retained-values-conformance.test.ts`, on `ts-node` and `ts-browser`, in ordinary and optimized
builds:

- A returned closure with captures is called zero, one and many times, during a hosted operation and after
  the entry has returned.
- A handler inside a recursive tree updates a borrowed model, and an exported entry runs afterwards.
- A JavaScript function passed in as a parameter, and inside data, is called by Laminar.
- A function that Laminar itself never calls still works when optimized.
- A `once` function runs once; a debug build traps the second call.
- A type opaque to the host carries a function there and back.
- A program that uses tasks is rejected at compile time.

Update the existing tests that expect `boundary/function-field` for ABI 3, keeping them for ABI 1 and 2.

**As built**, for the later phases:

- `test/ts/retained-values-calls.test.ts` section 7 adds a second fixture (`FUNCTION_MODULE`,
  `FUNCTION_HOSTED`, `FUNCTION_EXPORTS`, `FUNCTION_HOST_MODULE`) loaded by `load({ module, hosted, exports,
  hostModule, optimize, debug })`. It covers every scenario in ordinary and optimized builds, plus debug
  builds at both optimization settings, and rejects a task program through `preparePlatformProject`'s
  `validate()`. The `once` closure is made by capturing a nominal record holding a `Vector` (a non-copyable
  mutable owned value), so inference gives it kind `once` without a checked error; a plain record of scalars is
  copyable and inferred reusable.
- `test/boundary/retained-values-conformance.test.ts` builds a small `local:functions` platform in a temp
  workspace and runs the production assembler for `ts-node` and `ts-browser`, ordinary and optimized, with and
  without debug. The platform contract has `requires {}`, the app's root definitions are the manifest's
  `entries` directly (no link wrapper), and the host module exposes one `hostRepeatBack` hosted operation. The
  host entries import the generated `program.js` and generated `bindings.js` values and types (`View`, `Model`,
  `Handlers`, `LmList`, `LmBorrow`, `LmOnce`, `Carrier`) and report one JSON scenario result. A separate
  temp platform declares a `Task.launch` runtime service and asserts `emitProject` fails with
  `boundary/suspending`.
- Debug boundary builds needed a small source addition: `EmitOptions.debug` (also `emitProject` and
  `PlatformArtifactOptions`) threads into `lowerTs({ debug: true })` and is added to the lowering fingerprint
  only when set, so existing golden fingerprints are unchanged. Flipping only the emitted runtime flag is not
  a debug build: release lowering marks capture-free closures unshared, so reusable closures would trap on a
  second call. With real debug lowering, reusable closures are shared and only a `once` closure traps, with
  `LaminarTrap` code `affine-twice` (the first call returns 1; the second throws outside the entry guard).
- The remaining `boundary/function-field` assertions in boundary tests (`lists`, `unions`, `fixture`,
  `retained-values-baseline`, and the ABI 1/2 cases of `function-values`) are ABI 1 or unchanged ABI 1/2
  checks; no ABI 3 expectation of `boundary/function-field` remained after phase 2.

### Phase 4: document it (simple) — complete

- Update the ABI 3 table and the "still rejected" lists in the
  [platform author guide](../platform-author-guide.md#passing-values-by-reference-on-typescript-abi-3), with the
  borrow, call and finish example.
- Say there that an opaque type may contain functions.
- Narrow the older plan and its [roadmap](../roadmap.md) entry to C and Go.

**As built:** the guide's ABI 3 section now has a "Functions" subsection covering decisions 1 to 9, the
ownership table and availability list are updated, and opaque types containing functions are described. The
older plan and its roadmap entry are scoped to C and Go, and this plan is archived in `docs/done/`.

## Test commands

```sh
bun test ./test/boundary/retained-values.test.ts
bun test ./test/boundary/function-values.test.ts
bun test ./test/boundary/function-bindings.test.ts
bun test ./test/boundary/fingerprint.test.ts
bun test ./test/boundary/retained-values-conformance.test.ts
bun test ./test/ts/retained-values-calls.test.ts
bun test ./test/platforms/phase6-tea-ui.test.ts
bun run typecheck
```

## Out of scope

C, Go and Wasm; programs that use tasks; functions with checked errors; `linear` functions; and the UI
library itself.
