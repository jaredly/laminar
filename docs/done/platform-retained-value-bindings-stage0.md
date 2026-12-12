# Stage 0 results: baseline and semantic contract

Status: complete, 2026-12-12. Implements "0. Pin the baseline and semantic contract" of
[platform-retained-value-bindings.md](platform-retained-value-bindings.md). No compiler, runtime
or platform behavior changed; this stage adds a test, a benchmark, raw results and this note.

| Deliverable | Where |
| --- | --- |
| Signature-to-binding behavior table | [below](#signature-to-binding-behavior-table), backed by `test/boundary/retained-values-baseline.test.ts` |
| Fixtures | the same test file (data, lens, error, resource and rejection fixtures, optimized and unoptimized) |
| Baseline measurement script | `bench/tea-ui-boundary-baseline.ts` |
| Raw results | `bench/results/tea-ui-boundary-baseline.jsonl` (ts-browser), `bench/results/tea-ui-boundary-baseline-ts-node.jsonl` (ts-node) |

Reproduce (Bun 1.4.2, macOS arm64; run from the repository root):

```sh
bun test ./test/boundary/retained-values-baseline.test.ts       # the behavior table, executed
bun test ./test/platforms/phase6-tea-ui.test.ts -t 'what crosses'   # the existing real-value loop corpus
bun bench/tea-ui-boundary-baseline.ts --out bench/results/tea-ui-boundary-baseline.jsonl
bun bench/tea-ui-boundary-baseline.ts --target ts --out bench/results/tea-ui-boundary-baseline-ts-node.jsonl
```

## What was read

- The real-value tea-ui loop: `examples/platforms/tea-ui/platform/{entry,Driver,Node}.lm`,
  `platform.json`, the shared `host/ts-{node,browser}/view.ts` (`Loop`, with `trace` off a frame
  costs the program call alone) and `vdom.ts`, and `test/platforms/phase6-tea-ui.test.ts`
  ("what crosses: real values, not bytes", unchanged and passing).
- The boundary validator `src/boundary/transfer.ts` (`checkSignature`, `ownership`), the TS
  lowering `src/backends/ts/lower.ts` (exported wrappers around line 380, hosted calls around 530),
  `src/backends/ts/wire.ts` (the public/internal adapters) and the runtime `src/backends/ts/runtime.ts`.
- Existing coverage: `test/boundary/resources.test.ts` (borrowed resource, ABI 2),
  `test/boundary/ts-recursive.test.ts` (recursive values, re-entry, malformed results),
  `test/boundary/fixture.test.ts` (validator codes), `test/ts/phase0.test.ts` with
  `test/ts/fixture.ts` (lens, cell, scoped, owned-lens runtime operations), `test/fatal-trap.test.ts`.

## Signature-to-binding behavior table

All rows are today's ABI 1/2 on `ts-node` (`ts-browser` shares the lowering). "Validator" is the
`OwnershipModel` `checkSignature` records (`shared`, `owned`, `borrowed`). "Executed" means a
passing test in `retained-values-baseline.test.ts` (names in quotes) exercises it with optimization
on and off. The last column states what ABI 3 must preserve or change.

| Semantic obligation (checked signature) | Validator | Current lowering and observed behavior | ABI 3 obligation |
| --- | --- | --- | --- |
| **Shared input**, plain compound (`f :: (Pt) => Pt`) | `shared` | The wrapper validates the host object (`__lm_object`, `__lm_prop`, `__lm_int`, ...) and builds a **new** internal value (a nominal record is boxed `{tag: "@...Probe.Pt", items: [{x, y}]}`); result is rebuilt as a new public object. Host object never read again or mutated. A hosted operation receives yet another fresh object. Executed: "copies shared compound input and result in both directions" (input, program result and hosted-seen object are three distinct objects). | Identity pass-through in both directions; host may keep and reuse the same reference. Preserve the nominal box in declarations. |
| **Owned input** (`mut`) at an exported wrapper | `owned` | Same validation and conversion as shared. The program owns and mutates the **converted copy** (`b_2 = b`; `b_2 = EMPTY` on move-out), so the host's object and its arrays are unchanged afterwards and may be reused. Nothing is transferred. Executed: "leaves the host owner of a moved argument intact". | The host *transfers* the owner and must not use it again unless the call returns it (contract, no runtime check). Today's defensive copy disappears; the program mutates the host's own storage. |
| **Owned input** at a hosted operation (`hosted take :: (mut Bag) => Int`) | `owned` | The program converts its internal owner to a fresh public value (`__lm_to_array` for vectors); the host gets a copy and the program's owner is consumed by the call. Executed: "gives a hosted operation an owned argument as a fresh public value". | Host receives the program's actual storage; it must treat it as owned (it may keep or mutate it). |
| **Borrowed input**, resource (`~Canvas`) | `borrowed` (wrapper and operation) | The host passes a bare `bigint` handle; the wrapper wraps it in `rt.cell({tag: <resource>, items: [handle]})`, the program borrows it, nothing is stored or released, the same handle can be lent again. Executed: "passes a call-scoped borrow as a bare handle..." (ABI 2). | Keep: resources are not plain shareable data; stay call-scoped and unreinterpreted. |
| **Borrowed input**, non-resource (`~Pt`, `~Vector(Int)`) | rejected `boundary/lens` | No binding is generated for a wrapper or a hosted operation. Executed in "signatures the boundary keeps rejecting". | Still rejected until a faithful call-scoped lens bridge exists (stage 3). Inside the program the same value is an ordinary `~` borrow (see helper operations). |
| **Owned lens input** (`mut ~x`) | rejected `boundary/lens` (also `unresolved-parameter`) | Wrapper never accepts an owned lens. | Rejected; owned storage crosses as an owned value, not as a lens. |
| **Owned resource** at a wrapper (`mut Canvas`) | rejected `boundary/resource` | Only a call-scoped `~Resource` is accepted at a wrapper (the program can neither release nor keep it). Executed: "refuses an owned resource at an exported wrapper". | Unchanged. |
| **Shared result** | `shared` | Converted to a fresh public value (above). | Identity. |
| **Owned result** (`=> mut Bag`) | `owned` | Fresh public value; the program's owner is gone. Executed ("moved"). | Transfer to host: it becomes the sole owner. |
| **Lens / borrow-dependent result** (`=> ~String`) | rejected `boundary/lens` | Wrapper and operation results may never be lenses. Executed. | Remains unsupported; no draft return-borrow syntax. |
| **Checked error from a hosted operation** (`={Err}>` row) | n/a | The host throws `new LaminarThrow({tag, items})`; the generated shim converts payloads that need an adapter (`__lm_thrown`), the program's `try/catch` receives the value (`caughtValue`) and may return it as data. Executed: "returns a hosted checked error as data the program catches". Payload conversion copies. | Payloads pass by reference through the same protocol; no new exception protocol. |
| **Checked error from an exported wrapper** | rejected by the backend, `ts-export` ("it can throw X, which a host cannot catch yet") | A wrapper whose body can throw (for example `10 / n`, an index) cannot be exported at all, so a wrapper never throws a program-level outcome; program-level failures travel as ordinary result data (tea-ui's `Step.status`). Executed. | Unchanged: data-returning wrappers. |
| **Undeclared error case from a host** (`LaminarThrow({tag: 'Nope'})`) | not validated | No `catch` arm matches, the function falls out without a value and the wrapper's result conversion fails with a plain `TypeError`. Not a `LaminarThrow`, not a `LaminarTrap`. Pinned as observed, **not as intent**; the guard resets and the next entry works. | Decide in stage 3 whether a trusted host is simply trusted here (identity pass cannot validate). |
| **Fatal host exception** (any non-Laminar `Error` from a hosted operation) | n/a | Propagates unchanged through the wrapper; `entryActive` is reset in `finally`; no poisoning, rollback or snapshot; the next entry runs. Executed: "propagates a fatal host exception unchanged and releases the entry guard". | Unchanged (plan: no new poisoning policy). |
| **Invalid argument** (wrong field type) | n/a | `LaminarTrap` `code: 'invalid-value'` before the program or any host call runs; guard released. Executed. | Not applicable on the identity path (trusted host); keep for ABI 1/2. |
| **Invalid host result** (hosted op returns a malformed record) | n/a | `LaminarTrap` `invalid-value` from the result adapter (`... result`). Executed: "turns a result the program refuses into an invalid-value trap". | Same as above. |
| **Re-entry** (hosted operation calls an exported wrapper) | n/a | `LifecycleError('entry is not available')`; outer entry unwinds; guard resets. Executed: "keeps the entry overlap guard". | Keep exactly (plan). |
| **Function value** at a boundary (`((Int) => Int) => Int`, closure result) | rejected `boundary/function-field` (plus `unresolved-parameter` for an open effect row) | Executed. | Still rejected; no function bridge in this work. |
| **Generic / unresolved** (`(a) => a`) | rejected `boundary/unresolved-parameter` | The backend also refuses a type-parameterized export without `typeArguments`. Executed. | Unchanged. |
| **Dependency row** (`n + #base`) | rejected `boundary/wrapper-needs` | Executed. | Unchanged. |
| **Tuple, `Char`** | rejected `boundary/unsupported-tuple`, `boundary/unsupported-type` | Executed. | **Gap:** the plan's representation table lists tuples. Stage 1 must either admit them for ABI 3 or amend the table. |
| **`Option(t)`** | accepted on TS only (`allowOption` stop-gap, a nominal sum) | Crosses as `{tag: 'None'}` / `{tag: 'Some', items: [v]}` via the adapter (`ts-recursive`/`ts-unions` tests). | Pass the real tagged value; keep the C/Go refusal. |

### Helper operations for owned projections and call-scoped lenses

These already exist in `src/backends/ts/runtime.ts` and are what generated code calls today (the
unoptimized program in the fixture shows them one-to-one; "names the helper operations..." pins
the idioms). Stage 3 can build its legal borrow/move/finish helpers from them rather than adding
new semantics.

| Need | Existing operation | Observed use |
| --- | --- | --- |
| Local owner as a call-scoped lens | `rt.ref(get, set)` over a local (`b_2`, `own`) | `rt.ref(()=>own, v=>{own=v})` passed to a callee that takes `~Bag` |
| Callee reborrow of a field | `rt.borrow(lens, path)` (flattens reference-only paths) | `rename(~b)`: `rt.borrow<string,string>(b, ["items",0,"name"])` |
| Owned projection | `rt.project(base, path)`; the path crosses the nominal box (`"items", 0, field`) | `b.name := "moved"` on an owned `Bag` |
| Write through a lens | `rt.swap(lens, value)` returns the old value; `Lens.replace/peek` | `(rt.swap(tmp, "moved") as string)` |
| Read / copy | `rt.read(lens)` (checks the place is full in debug), `rt.copy(value)` (deep; vectors, closures aware) | `rt.copy(rt.read(a0))` for a `dup` |
| Move out of an owner | `const value = own; own = EMPTY; return value` (no runtime call) | the moved result of `moved` and `viaLens` |
| Aggregate and constructor lenses | `rt.tupleLens(items)`, `rt.constructorLens(tag, items)` | `test/ts/fixture.ts` |
| Restoration at scope end | `rt.scoped(lens, close)` then `.finish()`; `rt.finishBorrowed(lenses)` ends in reverse order | `test/ts/phase0.test.ts` |
| Owned lenses passed to a callee | `rt.ownedLenses()` (`hold`, `give`, `take`, `end`, `checkExit`) | `owned-lens-leak` debug check |
| Fresh local storage | `rt.cell(initial)` | `test/ts/fixture.ts` |

An exported wrapper's borrowed resource uses `rt.cell({tag: <resource identity>, items: [handle]})`
(`lower.ts`, `borrowedHandle`). There is no existing "start a lens, hand it to the host, finish it
later" operation: every lens above is created and finished inside one program call, which is why an
escaping lens result stays unsupported.

## Real-value tea-ui baseline

What the loop does today (confirmed by reading the code and by the executed identity facts below):
`platformStep(model, msg)` takes the host's previous public `Model` and a public `Msg`, converts
both in (`__lm_object`/`__lm_list`/`__lm_int` validation, building internal boxed values and cons
cells), runs `update` and `view`, and converts `Step` (model, `Node(Msg)` tree, message) back out.
Every crossing is a fresh object: the returned model is never the input object, even for a rejected
message (status 3, "the model given, unchanged"); two steps from the same model share no objects; a
view's embedded `Msg` is a new object per call. The host does not decode or encode messages and
there is no snapshot in the loop; `platformSave`/`platformLoad` are off the hot path.

### Method

`bench/tea-ui-boundary-baseline.ts` builds the shipped todo app for `ts-browser` (or `ts`)
optimized (`optimize: true`, build cache disabled) with **no tracing** (`Loop` with `trace: false`,
no entry saves a model or fills a frame). Boundary conversion is not callable separately, so the
script copies tea-ui to a temporary directory and adds a few extra entries to the copy's
`entry.lm`, `Driver.lm` and `platform.json` (the shipped sources are untouched; the shipped
`platformStep` is what the `step.*` phases time). Each phase is the mean of `inner` back-to-back
calls (about 2 ms per sample), 3 warmup rounds, 15 samples. Reported: median with min and p90 in
ms; raw per-sample values and an environment header are in the JSONL.

Workloads use the spike's sizes (0, 10, 100, 1000 todo items, half done) plus a view-created
message (a checkbox's `Toggle`, taken from the actual view), a host-created message (`Add`) and a
rejected message (`Remove` of a missing id; the model comes back unchanged).

### Results (ts-browser, ms, median of 15 samples)

| phase | 0 | 10 | 100 | 1000 |
| --- | ---: | ---: | ---: | ---: |
| `in.model` model in | 0.0001 | 0.0009 | 0.0086 | 0.0820 |
| `in.msg` message in | 0.0001 | 0.0001 | 0.0001 | 0.0001 |
| `echo.model` model in and out | 0.0001 | 0.0010 | 0.0090 | 0.0930 |
| `in.view` view tree in | 0.0006 | 0.0051 | 0.0424 | 0.4172 |
| `echo.view` view tree in and out | 0.0007 | 0.0051 | 0.0466 | 0.4788 |
| `view.out` model in, view built, view out | 0.0004 | 0.0039 | 0.0388 | 0.4147 |
| `update.only` model and msg in, update, status out | 0.0004 | 0.0025 | 0.0193 | 0.1989 |
| `step.toggle.viewMsg` shipped step | 0.0011 | 0.0054 | 0.0504 | 0.5328 |
| `step.add.hostMsg` shipped step | 0.0011 | 0.0052 | 0.0456 | 0.4839 |
| `step.reject.unchanged` shipped step | 0.0011 | 0.0055 | 0.0468 | 0.4935 |
| `save` platformSave + bytes | 0.0310 | 0.3540 | 3.4124 | 44.7023 |
| `load` platformLoad from bytes | 0.0338 | 0.4249 | 4.7068 | 56.8875 |
| `host.actions` walk view for actions | 0.0000 | 0.0002 | 0.0016 | 0.0157 |
| `host.toVirtual` DOM-free tree | 0.0004 | 0.0048 | 0.0424 | 0.4658 |
| `host.toHtml` tree + HTML text | 0.0016 | 0.0161 | 0.1451 | 1.5830 |
| `loop.send.reject` `Loop.send`, trace off | 0.0011 | 0.0056 | 0.0512 | 0.5557 |

Spread (min to p90) for the shipped step at 1000 items is 0.516 to 0.743 ms; every other row's
spread is in `bench/results/*.jsonl`. Numbers vary a few percent between runs (an earlier run of
the same command gave step 0.544 / 0.471 / 0.511 ms at 1000); treat the third digit as noise. The
`ts-node` adapter result file agrees within that noise (it shares the lowering).

Derived (differences of medians, estimates not exact attributions), ms:

| items | conversion in (model+msg) | model out | view out | build view | update | shipped step |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 0.0002 | 0.0001 | 0.0001 | 0.0003 | 0.0002 | 0.0011 |
| 10 | 0.0010 | 0.0000 | -0.0001 | 0.0031 | 0.0015 | 0.0054 |
| 100 | 0.0087 | 0.0004 | 0.0042 | 0.0259 | 0.0107 | 0.0504 |
| 1000 | 0.0821 | 0.0109 | 0.0617 | 0.2710 | 0.1168 | 0.5328 |

### Findings the next stages need

1. **Boundary conversion is about a quarter of the program call, not most of it.** At 1000 items
   conversion in + model out + view out is about 0.155 ms of a 0.533 ms step (about 29%; about 26%
   at 100, about 20% at 10). View construction (about 0.27 ms, 51%) and `update` (about 0.12 ms,
   22%) are untouched by by-reference passing. Entering is where the cost sits: input
   validation and rebuilding of the model (0.082 ms) and, for a whole view tree, 0.42 ms; the
   output direction is far cheaper (model out about 0.01 ms, view out about 0.06 ms). A message
   crossing is negligible.
2. **The step is not the hot spot of a rendered frame.** The host's own traversal of the returned
   view (`toVirtual` 0.47 ms, `toHtml` 1.58 ms at 1000 items) costs one to three times the whole
   program call, and explicit persistence is two orders of magnitude larger (save 44.7 ms, load
   56.9 ms at 1000). Stage 6's decision input should therefore report the program call, traversal
   and persistence separately, as planned, and expect a ceiling on the program-call improvement
   of roughly the conversion share above; there is no premature speedup claim.
3. **Everything is O(model) today and fresh every time**, as the identity records show
   (`stepModelIsInput`, `rejectedModelIsInput`, `sameStepTwiceSameModelObject`,
   `sameViewTwiceSameObject` are all false; `echo` returns an equal model with fresh object and
   item array). An `unchanged-model` case (rejected message) costs the same as a change, so
   by-reference passing should show up as `step.reject.unchanged` no longer growing with
   conversion; its update and view cost remain.
4. **The old numbers do not apply.** `bench/tea-ui-step.ts` (kept) takes one timed call per step
   with no batching and no phase split; `spikes/retained-values/results*.jsonl` compare against the
   removed snapshot loop.

### Other things stage 1 onwards must know

- Wrapper validation (`transfer.ts`) and the backend export check (`lower.ts`) are two separate
  rejection layers with different diagnostics (`boundary/*` versus `ts-export`); ABI 3 planning
  has to keep both honest.
- Tuples and `Char` are refused at the boundary today although the plan's table lists tuples.
- An undeclared host error tag is a silent fall-through plus a `TypeError` today (row above).
- Owned arguments currently get an *implicit defensive copy* from conversion, so the plan's
  "owned input transfers" contract is a behavior change for hosts, not just a representation
  change, and needs doc and declaration comments.
- The unoptimized fixture program keeps `rt.copy(rt.read(...))` where a shared value is read into a
  call (visible in the generated `shared`/`viaLens`); the optimized build is what the tea-ui
  baseline and the stage 6 comparison use, and the copy behavior of optimized code was not
  separately audited here.
- Re-entry from a hosted operation is a `LifecycleError` and the guard is module-wide; a stage 4
  factory with per-instance guards changes where that state lives, not whether it exists.
