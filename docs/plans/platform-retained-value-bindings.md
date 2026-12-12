# Plan: platform values by reference on TypeScript

Status: implemented on `ts-node` and `ts-browser` (ABI 3), 2026-12-12. Stages 0 to 6 are complete and
[task 06](../tasks/06-retained-values-and-handles.md) is closed; the stage notes below carry the results, the
measurements and the completion checklist ([stage 6](platform-retained-value-bindings-stage6.md)). The text of this
plan is the design as proposed; where a stage note records a decision or deviation, the note wins. C, Go and Wasm have no
reference ABI and none is implied.

This is the implementation direction for [task 06](../tasks/06-retained-values-and-handles.md).
It supersedes the tea-ui-specific session, retained-type declarations, checked handle tables and
transactional commit proposals in the [original spike](../../spikes/retained-values/README.md).
The spike's observations remain useful; its proposed API is not the design below.

## Decision

Pass the actual TypeScript runtime values across a new platform ABI, unchanged. Generate
accurate TS declarations for their existing representations so trusted hosts can inspect
transparent data directly. Supply constructors and traversal helpers where useful, not as a
mandatory access layer. Convert to a different host object, array or byte-buffer representation
only when explicitly asked.

Trust host code to obey Laminar's types, ownership, borrowing, cleanup and visibility semantics.
The compiler must generate the right operations and preserve language behavior, but need not
enforce foreign-code discipline with handle registries, generations, runtime move checking,
borrow counters, recursive validation or defensive copies. TypeScript types document and help
check the contract; casts can bypass it, just as foreign code can bypass other FFI contracts.

This changes representation at the boundary, not Laminar's value or ownership semantics. It adds
no `Handle<T>` abstraction, `Retained(t)` type, `retain Model` declaration, language syntax, UI
session primitive or automatic rollback rule. An adapter selects the new ABI once; every
supported compound type in its interface follows the same rule, including nested models,
messages, views and error payloads.

## Current baseline

The current checkout already implements the real-value tea-ui loop:

- `examples/platforms/tea-ui/platform/entry.lm` takes and returns `Model`, `Msg` and
  `Driver.Step(Model, Msg)`; `platformSave` and `platformLoad` handle persistence separately.
- `Driver.lm` runs update/view on those values. Its rejection behavior is ordinary Laminar code.
- `Node.lm` is a recursive union carrying actual messages. Browser and terminal hosts traverse
  the public nested objects and pass a selected message back to `platformStep`.
- `src/backends/ts/wire.ts` converts between these public objects and the generated program's
  internal representations. `src/backends/ts/lower.ts` invokes those adapters at exports and
  hosted calls. Conversion walks values even when the host merely keeps them for the next entry.

The work here removes that last mandatory translation. Do not reintroduce snapshot message
decoding or describe today's loop as snapshot based. The original spike's 2–3x measurements
compare with an older snapshot loop; they do not measure the improvement proposed here.

## Public contract and compatibility

Add ABI 3 for `ts-node` and `ts-browser`. Proposed adapter configuration:

```json
{
    "id": "local:tea-ui/ts-browser",
    "profile": "ts-browser",
    "abiVersion": 3,
    "product": "embedded"
}
```

This fragment only shows relevant fields; existing operations, exports and assembly fields stay.
ABI 3 passes runtime values directly by default, not through a per-type opt-in. ABI 1/2 keep
their existing generated interfaces and conversion behavior during migration. Unsupported
profiles reject ABI 3 clearly; C, Go, Emscripten and direct Wasm references require later
backend-specific implementations.

Update the versioned convention metadata rather than claiming both ABIs always deep-copy at the
boundary. Include representation, semantic argument modes, generated helper API version and
nominal identities and exposed runtime layouts in fingerprints/build keys. Bump the binding
generator version. Snapshot formats and schema fingerprints change only if their actual format
changes, not because the platform call representation changes.

## Laminar declarations stay ordinary

The existing tea-ui entry signatures already express the interface:

```laminar
fn platformStart(): Driver.Step(Model, Msg) { Driver.start(init, view) }

fn platformStep(model: Model, msg: Msg): Driver.Step(Model, Msg) {
    Driver.step(update, view, model, msg)
}
```

ABI 3 changes the generated foreign representation of these signatures. It does not change their
bodies or require the application to declare storage. The platform contract still requires
`Model`, `Msg`, `init`, `update` and `view`. Schema derivation remains needed by the example's
save/load features, not by reference passing itself. Include a separate fixture without schemas
to prove this independence.

## Generated TypeScript API

Use a generic generated program factory, not a tea-ui session factory. It allocates the existing
runtime and definition closures once and binds that instance's hosted operations. Public API
names below are proposed spellings to pin with generated API tests:

```ts
const p = createProgram(hostOperations);
const first = p.platformStart();      // Step<Model, Msg>, in its actual runtime layout
const model = first.model;            // actual Model value
const view = first.view;              // actual Node<Msg> value
const message = findMessage(view);   // host renderer, not compiler code
const next = p.platformStep(model, message);
const status = next.status;           // number
```

The Step example uses its record fields directly. Generated declarations must follow the actual
layout chosen by the emitter, including nominal boxes where present; do not unbox or reshape a
value just to make its public type prettier. `findMessage` belongs to the platform host. The
compiler has no button, frame, message dispatch, current-model or view-replacement concepts.
Hosts can keep multiple models and views, and an old plain message remains valid while
referenced; no frame automatically invalidates it.

Emit declarations describing the existing runtime representation: record fields, tuples, union
tags/payloads, nominal wrappers, recursive aliases, list cells and vector storage. Passing a
value is an identity operation, not an allocation, wrapping, copy, table insertion or
serialization. There is no separate handle type, hidden value slot or unwrap operation. Preserve
semantic nominal distinctions in the types where appropriate, but do not brand every compound
value into an opaque foreign handle. Shared views should be readonly where TS can express that
contract; owned/mutable access follows the checked signature rather than granting arbitrary
mutation.

This deliberately makes the runtime layout part of this generated host interface. Changes to
representations may require host changes and regeneration/typechecking of both program and host.
Do not promise layout compatibility between independently built artifacts or canonical identity
for equal values. Optional helpers can insulate hosts from layout details, but direct inspection
of transparent runtime values is supported, not an escape hatch. Language-declared opaque types
still keep their existing visibility contract; this design does not abolish Laminar opacity.

| Value | ABI 3 representation |
| --- | --- |
| Unit, Bool, numeric scalars | Existing TS primitive representation; preserve integer mode/range semantics |
| String | JS string, already the TS runtime representation; no UTF-8 roundtrip |
| Record, tuple, union/enum, Option, list | Actual generated runtime value, with accurate field/tag/payload/cell declarations (a non-empty tuple is a JS array; admitted in stage-1 planning) |
| Vector, bytes vector | Actual runtime Vector value (`List` and `Vector` are distinct types); expose its real storage/API and applicable ownership contract |
| Char | Not part of ABI 3; still rejected at the boundary (`boundary/unsupported-type`) as in ABI 1/2 |
| Declared opaque nominal | Actual runtime value, with its existing representation-visibility restrictions preserved in the public declaration |
| Existing resource | Preserve its authorized resource operations and ownership; do not reinterpret it as plain shareable data |
| Flow/lens parameter | Actual typed borrowed/owned runtime capability derived from its semantic flow; not a copied host object |

Direct value passing does not automatically add support for unresolved generic exports,
dependency rows, suspending callbacks or exported linear closures. Preserve precise diagnostics
for unsupported signatures; adding function invocation bridges and scheduler integration is
separate work.

### Generated declarations, optional helpers and explicit conversion

Generate declarations and optional helpers from checked type identities and runtime layouts, not
from user-provided shape descriptions. Root generation at exported and hosted signatures;
memoize recursive types and instantiated generic types. Provide stable readable aliases with
deterministic collision handling, as existing bindings do. Preserve nominal distinctions even
when representations match.

For transparent data, support direct access and offer helpers where the runtime layout is
inconvenient:

- Accurate record/tuple field types and constructors taking scalars or actual child values.
- Discriminated union types and optional case/payload helpers and constructors. Expose actual
  internal tags in runtime types; helpers may offer readable source case names. Never substitute
  public wire discriminators for internal tags or change tags during a call.
- Actual list-cell types plus optional empty/cons and head/tail helpers or iteration.
  Do not convert a list to an array merely to iterate it, or promise constant-time indexed access.
- Vector length and operations corresponding to its declared ownership/flow semantics. Reading
  an owned component must not accidentally duplicate it; use the corresponding borrow/move API.
- `toHost`/`fromHost` for explicitly requested materialization of supported transparent data,
  plus `copyToUint8Array`/`copyFromUint8Array` for byte transport. These may traverse/copy; ordinary
  calls and direct field access must not invoke them implicitly. Foreign shapes follow the existing
  structural ABI where applicable, but conversion is not persistence or schema validation. Call
  these materializers only when the desired host shape differs from the runtime value; direct
  reading does not need materialization.

Shared child access aliases shared storage. A host-held child JS reference keeps that storage
alive independently of its parent. A borrowed lens result instead has the lifetime prescribed by
its Laminar signature; keeping the JS object reachable does not extend permission to use it. For
owned data, document legal Laminar projections and construction on the exposed runtime layout,
and provide borrow/move helpers where useful. A reachable JS field is not permission to
duplicate or mutate it against the signature. Preserve nominal opacity in public declarations
and conversion helpers. Keep format/transport limits on explicit schema/file operations, not on
direct runtime-value passing. Explicit whole-tree materialization needs documented depth/cycle
handling of its own.

## Ownership, lifetime and errors

Derive ownership and borrow behavior from the checked semantic signature and mode, in both
directions: host entering Laminar and Laminar invoking a hosted operation. Do not infer it from
the TypeScript representation or from a parameter being a compound type.

| Existing semantic obligation | Binding behavior under the trusted-host contract |
| --- | --- |
| Plain shared value | Reusable reference; no defensive duplication on entry or return |
| Owned argument | Host transfers ownership and must stop using that owner unless the call returns it |
| Borrowed argument | Host preserves the owner and observes the existing exclusive borrow and restoration rules |
| Owned lens | Transfer its existing finish/cleanup obligation; do not invent a storage-only release |
| Borrow-dependent result | Preserve the existing result/input relationship; no promise of a longer lifetime |
| Checked error | Existing Laminar throw, cleanup and restoration behavior, with payloads passed by reference |
| Unexpected trap/host exception | Existing target failure behavior; no automatic snapshot, rollback or new poisoning policy |

For TS, normal JS references are GC roots. A global strong Map would turn this into a leak and
is unnecessary. Plain data needs no `retain`, `release`, scope registry, generation counter or
shutdown scan: the host drops its references when done. GC does not execute language-mandated
resource/lens cleanup; the host must call the legal generated cleanup/consuming operation at the
right time. Never substitute `FinalizationRegistry` for those obligations.

Do not generate runtime invalidation of aliases after a consuming call or police host borrows.
Document these obligations in generated signatures/comments, using distinct owned/borrowed TS
capability types where useful; TS cannot prove linear usage. Tests must show legal calls execute
the right semantics, not build a second ownership checker for dishonest hosts.

The separate [return-borrow annotations plan](return-borrow-annotations-plan.md) is a draft, not
implemented semantics to assume. Preserve today's checked relationships. Keep exported escaping
lens results unsupported until they can be bridged faithfully; report that limit rather than
implementing the draft lifetime syntax as a side effect of this work.

Keep existing entry overlap guards and their target behavior. Trusted ownership does not mean
silently removing a currently enforced re-entry rule. The new factory does not promise safe
cross-instance use of runtime-bound capabilities; callers must keep such values with their
originating program, particularly closures, resources and lenses.

## Implementation stages

### 0. Pin the baseline and semantic contract

Read the current real-value tea-ui loop and existing TS resource/flow/error tests. Record what
the checked signature and current lowering do for shared input, moved input, borrowed input,
checked failure and fatal failure. Use small legal fixtures rather than designing new semantics.
Identify helper operations for owned projections and call-scoped lenses from existing IR/runtime
operations. Confirm which escaping signatures must continue to be rejected.

Build an optimized current tea-ui baseline with tracing disabled. Measure model/message/view
conversion separately from update, host traversal/rendering and explicit persistence. Reuse the
spike's workload sizes, but use today's source and retain raw results and reproduction commands.

Exit: a signature-to-binding behavior table backed by fixtures and a real-value baseline.

Results: [platform-retained-value-bindings-stage0.md](platform-retained-value-bindings-stage0.md)
(table, fixtures in `test/boundary/retained-values-baseline.test.ts`, baseline script
`bench/tea-ui-boundary-baseline.ts` and raw results in `bench/results/`).

### 1. Add versioned reference interface planning

In `src/boundary/types.ts`, `src/platform.ts` and `src/boundary/transfer.ts`, accept ABI 3 only
on TS profiles and retain the semantic modes needed by bindings. Add a reference-interface plan
alongside `WireValuePlan` in `src/backend/boundary-plan.ts`; derive it in
`src/boundary/emit/plan.ts`. Keep layout/nominal identity, access visibility and recursive type
references without imposing deep-copy wire validation on every reference-shaped type.

Share type discovery/identity infrastructure where appropriate, but do not force reference
interfaces through limitations of a serializable wire graph. Update
`src/boundary/fingerprint.ts` and binding metadata to describe ABI-specific conventions.
Existing ABI 1/2 validation and diagnostics remain intact.

Exit: deterministic plans for recursive `Node(Msg)`, distinct nominal types, Option, opaque
values, vectors and each supported argument mode; negative tests for unavailable
profiles/signatures.

Results: [platform-retained-value-bindings-stage1.md](platform-retained-value-bindings-stage1.md)
(`planReferenceBoundary`, ABI 3 validation on the TS profiles, generator version 5, tests in
`test/boundary/retained-values.test.ts`). Emission of ABI 3 is refused until stage 2.

### 2. Emit runtime value declarations and optional helpers

Extend `src/boundary/emit/ts.ts` and `src/backends/ts/lower.ts` with ABI 3 declarations
describing the actual internal layouts and optional representation-aware helpers. Share
representation/type printing with the emitter so public declarations cannot drift from the
values it constructs. Add runtime helpers in `src/backends/ts/runtime.ts` only for operations
actually missing from the existing runtime. Generate recursive helper references once, without
recursively walking values during setup or call entry.

Keep the generated bindings module safe to import for types and constants. Emit
runtime-dependent helpers with the program factory so they close over the correct runtime. Do
not introduce a program/host initialization cycle by making a host import a half-initialized
program module. Explicit materializers may reuse `src/backends/ts/wire.ts` conversions when
their contracts match; `src/backend/boundary-wire.ts` continues serving ABI 1/2 public
structural spellings.

Exit: O(1) pass-through and direct field projection for shared compound values; generated types
that permit legal direct reads and narrowing for records, tuples, recursive unions, lists,
Option and bytes; constructor/helper roundtrips and explicit conversion tests. Verify declared
opaque nominals retain their visibility. No wrapper allocation, required accessor call or hidden
recursive copy.

Results: [platform-retained-value-bindings-stage2.md](platform-retained-value-bindings-stage2.md)
(`src/backend/boundary-reference.ts`, `src/backends/ts/reference.ts`, `generateTsReferenceBindings`,
tests in `test/ts/retained-values.test.ts`). ABI 3 emits as a static module; the factory is stage 4.

### 3. Bridge hosted calls and ownership faithfully

Use the same reference plan on exported wrappers and hosted arguments, results and checked-error
payloads in `src/backends/ts/lower.ts`. Replace only the ABI 3 boundary conversions. Preserve
internal ownership-required duplication, scalar normalization, effect authority, error handling
and resource cleanup. Direct value passing is not permission to remove `rt.copy` from Laminar
code that semantically requests a copy.

Adapt call-scoped flow arguments using existing lens operations. Generate legal borrow/move and
finish helpers for supported owned storage; verify restoration and cleanup against the stage-0
fixtures. Handle checked-error payload references through the current hosted error protocol;
exported wrappers that cannot throw today remain data-returning wrappers. Do not introduce a new
exception protocol as part of retaining data.

Exit: legal trusted-host calls match the evaluator/current backend for mutation, ownership,
cleanup and checked errors, and can roundtrip a compound value through a hosted operation
without translation. Escaping lens/closure cases that remain unsupported fail explicitly.

Results: [platform-retained-value-bindings-stage3.md](platform-retained-value-bindings-stage3.md)
(`referenceBorrow` in `src/boundary/transfer.ts`, `values.borrow/finish/move`, `__lm_hosted_error`,
tests in `test/ts/retained-values-calls.test.ts`). Call-scoped `~T` borrows bridge; owned lenses,
lens results and closures stay rejected.

### 4. Bind runtime state once per generated program

For ABI 3, emit `createProgram(hostOperations)` with instance-local runtime/definition closures,
entry guard and `values` helpers. Imports of program/types must not execute an application
entry. The factory returns the declared platform exports; it knows nothing about application
Model/Msg names beyond their ordinary resolved types. Ensure closures are constructed once per
factory, not once per entry. Do not introduce a strong handle table.

Update `src/boundary/emit/index.ts` and `src/platform-project.ts` assembly integration so
authored host entry code constructs the generated program and supplies its operations
implementation. Use type-only imports for the generated `HostedOperations` contract. Existing
ABI 1/2 module exports/static host imports remain available unchanged. Verify two factory
instances have independent runtime host configuration; make no need for module-cache busting.

Exit: a non-UI example keeps an arbitrary compound value across repeated entries, accesses only
one field, and exercises a hosted callback; two instances use different host implementations.

Results: [platform-retained-value-bindings-stage4.md](platform-retained-value-bindings-stage4.md)
(`createProgram(hostOperations)` in `src/backends/ts/lower.ts`, `LmProgram` in the bindings, the
`examples/platforms/retained-values` example, tests in `test/ts/retained-values-factory.test.ts` and
`test/boundary/retained-values-conformance.test.ts`). ABI 3 emits the factory only; `values` is per instance.

### 5. Migrate tea-ui as a client of the generic bindings

Switch tea-ui's two adapters to ABI 3. Update its shared `host/ts-node/view.ts` and
`host/ts-browser/view.ts` copies together, plus `ts-node/driver.ts`, browser `index.ts`,
`vdom.ts` and DOM event wiring as needed. Instantiate the program in the existing host loop.
Keep the current Laminar `Driver.Step`, `platformStart`, `platformStep`, `platformSave` and
`platformLoad` interface unless a normal platform change is needed; a Step record is the actual
runtime record and the host reads its status/model/view/message fields according to the
generated declarations.

Render Node by reading its actual tags/payloads/list cells, using optional helpers where useful.
Store actual selected `Msg` values in event handlers and pass them to `platformStep` directly.
Construct messages from new host input with generated constructors. Neither path encodes/decodes
messages or reconstructs the whole model. The host may retain old shared messages/views;
deciding when to drop UI references belongs here.

Keep persistence explicit: `platformSave` produces byte storage, copied out only for
file/transport use; `platformLoad` receives a byte vector constructed with an explicit copy
helper. Trace/JSON commands may materialize data, encode/decode external JSON or save snapshots
intentionally. Preserve trace-free execution and never benchmark tracing as the normal hot path.
Existing snapshot byte formats and malformed-file behavior must remain the same.

Exit: browser/terminal command corpus and save/load parity, identical runtime model/message
roundtrip, real DOM event typechecking, and a live view path without whole-tree boundary
conversion. No tea-ui concepts in `src/` and no application-specific retained-type declaration.

Results: [platform-retained-value-bindings-stage5.md](platform-retained-value-bindings-stage5.md)
(both adapters on ABI 3, `createProgram({})` in the shared `Loop`, listeners holding the actual `Msg`,
`Loop.sendHost` for JSON commands, tests extended in `test/platforms/phase6-tea-ui.test.ts`).

### 6. Measure, document and close the task

Compare optimized structural ABI baseline, ABI 3 selective traversal, and ABI 3 explicit full
materialization on the same workloads. Include 0/10/100/1000-item models, an unchanged-model
case, small updates, view-created messages and host-created messages. Include direct host reads
as well as helper-based traversal, and typecheck host access against actual emitted
representations. Record warmups/sample counts and median/spread; separate program call,
traversal/rendering and persistence. Confirm pass-through does not acquire model-size-dependent
work. A full renderer still pays for the nodes it visits.

Check allocation/heap behavior under repeated frames after dropping old host references. Use
optional GC tooling for memory evidence, not a flaky exact-GC-timing unit test. Assert no strong
retention registry exists. This evidence replaces the old snapshot comparison as the decision
input; there is no promised speedup threshold before measurement.

Update `docs/platform-author-guide.md`, tea-ui's README, task 06 and the tasks index. Document
direct-runtime-value defaults, layout coupling, the trusted-host contract, ownership examples,
explicit materialization, schema-independent operation, target availability and ABI 1/2
migration. Mark the spike API as historical. Keep C/Go/Wasm reference ABIs as follow-up work,
not implied parity.

Results: [platform-retained-value-bindings-stage6.md](platform-retained-value-bindings-stage6.md)
(`bench/tea-ui-reference-compare.ts` and raw results in `bench/results/`, three arms on 0 to 1000 items: the step is
1.4 to 2.1 times faster than the structural ABI, passing a value costs about 5 ns at any size, a frame is about twice as
fast; documentation in the author guide and host bindings API; completion checklist with the items not met).

## Validation and completion

Add focused suites (proposed filenames) `test/boundary/retained-values.test.ts` for planning and
fingerprints, `test/ts/retained-values.test.ts` for executed bindings/ownership, and
`test/boundary/retained-values-conformance.test.ts` for ts-node/ts-browser assembly. Extend the
existing `test/platforms/phase6-tea-ui.test.ts` corpus rather than maintaining a second UI
oracle. Run these by file/name as each stage lands. Select relevant existing
union/list/recursive/resource and flow tests for regressions; do not run the full suite by
default. Typecheck generated host sources through the production assembler and run the
repository typecheck for compiler edits.

Completion requires identity-preserving compound calls in both directions, legal
signature-driven ownership and cleanup, accurate generated runtime types, direct selective
access, explicit conversion, recursive/nominal correctness, unchanged legacy ABI behavior,
tea-ui integration and reproducible current-baseline measurements. No runtime hostile-host
enforcement, global lifetime manager, automatic rollback, new Laminar ownership syntax or new UI
session abstraction is part of this implementation.
