# Retained values spike

> **Historical.** The API this spike proposed (an opt-in retained session with private storage, explicit
> close and transactional commit) was not built. Task 06 was implemented as passing the program's runtime
> values by reference (ABI 3 on the TypeScript profiles): see the
> [plan](../../docs/plans/platform-retained-value-bindings.md) and its
> [measurements](../../docs/plans/platform-retained-value-bindings-stage6.md). The spike's observations
> (module state persists across entries, rendering dominates) remain accurate; its measurements compare with
> a snapshot loop that no longer exists, and its recommendation is superseded. The spike script copies tea-ui
> and was written against the structural ABI, so it is not expected to run against the shipped platform.

Recommendation: pursue an opt-in, TypeScript-only retained session for tea-ui, with compiler-generated
private storage and a deliberately narrow first version. Do not relax resource lifetimes or expose
raw generated model objects as the public platform API. This is a promising performance feature,
not a completed implementation of task 06.

## Reproduce

From this worktree, using Bun 1.4.2 on macOS arm64:

```sh
bun spikes/retained-values/spike.ts
SPIKE_OPTIMIZE=1 bun spikes/retained-values/spike.ts
SPIKE_OPTIMIZE=1 SPIKE_SIZES=1000 bun spikes/retained-values/spike.ts
```

The script copies tea-ui into a temporary directory, adds platform-private experimental wrappers,
checks the real todo application, and compiles its actual Model, update, view, schema and snapshot
code with `compileTs`. Temporary files are removed. Production compiler and platform code are
unchanged. The bridge intentionally bypasses public boundary validation to pass internal values;
this is evidence for an implementation, not an existing supported platform feature.

## What persists today

`src/backends/ts/lower.ts` creates one module-local `rt = createRuntime(...)`. Its exported entry
guard is a module-local boolean, reset in `finally`. Entries do not reload the module or recreate
that runtime. The explicit persistence probe inserts a private Map into the generated module,
stores a generated Model, calls another entry, and retrieves the identical reference. Therefore
there is no TS entry-reset blocker to a generated retained-value table.

This does **not** mean ordinary Laminar globals can already hold a model. There is no application
state cell or public retain/load/release API today. TS's unit of isolation is the loaded module,
not a `createInstance()` object. A future session factory must allocate separate tables; loading
one module twice is not a sound session-isolation mechanism because module imports are cached.
The probe establishes TS behavior only, not C/Go/Wasm persistence.

Existing resources are the wrong abstraction. `src/boundary/transfer.ts` permits owned resources
only on hosted operations, and permits exported wrappers only a call-scoped borrowed resource
parameter. A wrapper cannot return an owned resource. A host-owned resource stores a foreign
handle, not an arbitrary application-specific Model. The lending design explicitly chose
snapshots for Laminar-owned data (`docs/plans/platforms-phase6-borrowed-lending.md`). Routing Model
through a hosted operation would require a wire conversion, defeating the intended private value
bridge. Passing an untyped integer does not establish resource ownership or no-forgery guarantees.

## Performance evidence

The workload is one real todo `Add("new")` from a prebuilt model of N items. Both paths decode the
same message and produce the same complete JSON view. The snapshot path is today's
`platformStep`, including host bytes-to-Vector conversion, model decode and model encode. The
retained path invokes generated update/message-decode code on a live Model and renders it, without
model serialization. It does not include DOM rendering or host JSON parsing on either side.
Setup, schema generation and compilation are outside timings.

Recorded output is in `results.jsonl`, `results-optimized.jsonl`, and `results-1000.jsonl`.
The first two use one warmup and five samples per phase through N=100 (median); N=250 and N=1000
use one sample without warmup. Phases are independently timed, so they need not add up. These are
local directional measurements, not statistically rigorous latency guarantees. The large case is
particularly sensitive to JIT/GC. Model sizes are limited by the existing snapshot transport.

| Optimized todo items | Snapshot step ms | Retained step + view ms | Ratio |
| --- | ---: | ---: | ---: |
| 0 | 1.005 | 0.443 | 2.27x |
| 10 | 2.840 | 0.889 | 3.19x |
| 100 | 20.277 | 7.957 | 2.55x |
| 250 | 61.473 | 21.168 | 2.90x |
| 1000 | 218.601 | 94.056 | 2.32x |

The unoptimized build also benefits from retention through 250 items, but optimizing the
existing program is itself a much larger improvement. Use optimized builds when deciding whether
to add a runtime feature. The current baseline is the checked-out snapshot writer (already a
two-pass vector writer), **not** task 05's proposed native/intrinsic codec baseline. Retention has
not yet been compared against those faster codecs, and it must not claim that task 05 is done.

At N=250 optimized, message decode + update measured 0.136 ms and rendering the old model 18.618 ms.
This makes retained state worthwhile but insufficient: view construction/rendering is the next
bottleneck. It does not make the entire UI step O(1). Boundary values in task 04 may still be
valuable for replacing the JSON view even if model snapshots are removed.

Plain immutable shared reads already alias after `docs/done/ts-shared-reads-plan.md`. That supports
retaining a plain model efficiently. It does not guarantee every operation structurally shares:
explicit duplication and owned storage still use `rt.copy`, vectors are mutable, updates may rebuild
lists, and rendering traverses the view. A table that holds an old JS object while passing the same
object into a consuming/mutating operation is not a general rollback implementation.

## Behavior exercised

The executable asserts, for all recorded sizes and both compiler modes:

- Generated snapshot and retained paths have equal status, equal JSON view, and byte-identical
  saved new models. This checks save as well as live stepping.
- Rejected and malformed messages retain the old view; rejection has status 3 and malformed input 2.
- An internal Model survives another exported entry with reference identity intact.
- The prototype Map supports stepping, explicit release, stale/double release errors, foreign
  session rejection, close, and use after close.
- A render exception before commit leaves the prototype's old entry unchanged.
- Checked-error recovery and an unexpected exception from malformed host arguments leave the
  generated module usable on the next entry. A separate deferred-type-error entry raises a real
  generated `LaminarTrap`; the module remains usable after that trap too.

The lifecycle assertions concern the experimental wrapper/table, not production conformance.
They do not validate mutable/linear models, resource cleanup, reentrant retained operations,
heap/GC retention, or native backends. No production lifecycle behavior was changed.

## Proposed smallest implementation

Use a compiler-recognized adapter declaration identifying private state type and init/update/view
roots, then generate an adapter-private session factory. The platform's Laminar driver should
still express message decoding, rejection handling, rendering and snapshot save/restore; the
compiler supplies typed storage and private calls across entries. A platform library alone cannot
provide arbitrary persistent typed storage under today's rules. Avoid a general language-wide
`Retain(t)` or an ABI-resource lifetime change in the first version.

The host API can be one opaque session per UI, with `start`, `send(messageBytes)`, `save`, `restore`
and `close`. A session is itself a handle; tea-ui does not need a new handle on every successful
step. If independent models are required, use session-local opaque object tokens and a Map, with
identity checks. Do not put Model in emitted public wire signatures or materialize a wire Model
on each step. Keep message snapshots initially. Save is explicit O(model) work, and restore
performs validation before replacing state. Schemas need only be required for opt-in persistence
once the public application contract is extended.

First-version lifecycle and ownership rules should be:

| Event | Proposed outcome |
| --- | --- |
| Successful update and view | Commit new Model after output construction succeeds |
| Invalid message or `Ui.Rejected` | Retain old Model and return existing status |
| Checked platform failure / failed restore | Retain old Model; discard candidate output |
| Unexpected trap or exception | Poison/close that session and drop its roots; require a new session |
| Release/close | Drop roots explicitly; close is idempotent; stale release is an error |
| Foreign/stale token or concurrent/reentrant call | Deterministic lifecycle error before touching state |
| Save | Read current model; no state change |

The fatal policy is a proposed new contract. Today's TS entry guard resets even on thrown errors;
copying the native documentation's poison semantics into a guide would not implement it.
A module-level guard also needs to cover the complete retained transaction, not just each
individual generated helper call.

Restrict initial retained state to transitively plain, shareable data with no resources, lenses,
linear closures or mutable owned storage. Validate this from semantic types, not JS object shape.
If supporting mutable models later, define transfer/consume/restore semantics or make explicit
copies and measure them. JS Map supplies GC roots, but deterministic release and session isolation
still require compiler/runtime support. Native portability would require explicit roots/refcounts,
ABI representation and cleanup rules; leave it out of this TS-first change.

## Decision and follow-up

Proceed with a narrow design/implementation after measuring task 05's optimized native-codec
baseline. Retention is especially attractive for large models with small updates and infrequent
saves. It adds less value for tiny models, frequent full-state persistence, or workloads dominated
by full view reconstruction. Keep snapshots as the portability/persistence API.

Before merging a production implementation: add manifest validation and fingerprints; ownership
rejections; instance/session isolation and reentry guards; fatal cleanup; close/release tests;
save/restore and existing todo corpus parity; and repeated optimized benchmarks including memory
and GC with many created/released sessions. Test both ts-node and ts-browser emission, without
claiming browser-engine performance from this Bun experiment.
