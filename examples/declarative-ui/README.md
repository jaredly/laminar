# Declarative UI API experiments

These are actual Laminar APIs checked against the unchanged compiler at `4d013e3`,
in dual mode. All `.lm` files are standalone: there is no injected prelude, missing
UI package, new host primitive, or compiler patch. They test the state/update and
incrementality mechanisms behind [the five UI models](../../docs/plans/declarative-ui.md).
The original six probes use data/string views and supplied completion messages.
There is now a [working browser notebook](../../web/declarative-ui/README.md)
using `editor.lm`, a keyed renderer and a simulated async search service.
Start it with `bun run ui-editor`.

Run everything from the repository root:

```sh
bun examples/declarative-ui/check.ts
bun examples/declarative-ui/check.ts --native
```

The first command checks each passing program and runs its language-level tests,
then checks each failing program for its exact expected diagnostic. The second
also runs the positive tests through native C with address/undefined-behavior
sanitizers. An unexpected acceptance, different diagnostic, parse error, or
behavior failure makes the command fail.

Individual examples also work with the existing CLI:

```sh
bun cli/laminar.ts check examples/declarative-ui/d-signals.lm
bun cli/laminar.ts run examples/declarative-ui/d-signals.lm --target reference
bun cli/laminar.ts test examples/declarative-ui/d-signals.lm
bun cli/laminar.ts check examples/declarative-ui/fail/borrowed-handler.lm
```

## Observed results

Checked 2026-11-30. Seven positive programs, **26 behavioral tests**, passing on
both the reference evaluator and native C with sanitizers. Five negative programs
produce the expected type errors. The native check covers execution, not just C
emission. No language changes were needed for the passing implementations.

| Program | Typechecks? | What actually runs |
| --- | --- | --- |
| [A: reducer/views](../declarative-ui.lm) | Yes | Counter, keyed editable rows, command values, out-of-order completions, disposal; 4 tests |
| [B: slots](b-slots.lm) | Yes | Named identity-backed stores, action descriptions, closure dispatch, keyed drafts; 3 tests |
| [C: instances](c-instances.lm) | Yes | Stored callbacks, fresh model lenses, batched invalidation, command descriptions, generations and closure; 3 tests |
| [D: signals](d-signals.lm) | Yes | Scope-owned cells, tracked dependency collection, conditional subscriptions, batched binding updates, epoch revocation; 3 tests |
| [E: graph](e-graph.lm) | Yes | Linear builder, nominal stage boundary, stored map callbacks, topological recomputation, equality cutoffs and keyed subgraphs; 4 tests |
| [Callback reuse probe](callback-reuse.lm) | Yes | Repeated direct local calls and repeated calls through a function parameter; 2 tests |
| [Browser notebook](editor.lm) | Yes | Mounted editor, typed events/views, drafts, save validation, async resource state and browser transport; 7 tests |

The implementations are smaller than the proposed APIs in the design document.
For example, B is a slot store rather than a general component reconciler, and
D tracks integer cells into string bindings rather than arbitrary heterogeneous
signals. These results establish that the core mechanisms can be expressed under
current ownership rules; they do not establish compatibility of every proposed
signature or syntax feature.

## APIs that fail

Every program under `fail/` intentionally fails `laminar check`. Its `// expect:`
comment is verified by the runner. Each probe isolates one failure rather than
depending on an undefined API or parser rejection.

| File | Diagnostic | Rejected API shape |
| --- | --- | --- |
| [borrowed-handler.lm](fail/borrowed-handler.lm) | `borrowed-capture` | Return a click callback that captures a caller's `~count` |
| [shared-stateful-cell.lm](fail/shared-stateful-cell.lm) | `shared-closure` | Put a closure owning a mutable vector into a plain reusable binding |
| [graph-construction-capture.lm](fail/graph-construction-capture.lm) | `borrowed-capture` | Register a runtime callback that captures the borrowed graph builder |
| [build-after-finish.lm](fail/build-after-finish.lm) | `type-mismatch` | Pass a finished `Graph` to an API requiring `~Builder` |
| [callback-result-mode.lm](fail/callback-result-mode.lm) | `mode-mismatch` | Route an explicitly typed stored callback through a generic adapter with different inferred result ownership |

The last failure is a signature/adapter incompatibility, not evidence that
callbacks cannot be stored. E unpacks its callback and calls it directly; C uses
inferred callback types. Both pass. This deserves further investigation before
settling a public callback signature, but the compiler was left unchanged here.

An initially expected failure, **calling an ordinary local closure twice**, was
accepted and executed successfully. It is now the positive `callback-reuse.lm`
probe. The current [plain-mode call lowering](../../src/frontend/desugar-plain.ts)
explicitly reads a plain callee like any other plain value. Older sections of
`docs/owned-lenses.md` describing all local direct calls as affine are stale for
this checkout. Stateful or linear captures still impose additional restrictions.

## How the working APIs fit ownership

**B keeps state outside callbacks.** `slot(~store, component, name, initial)`
initializes once; `counter` can be called again without resetting it. A `Button`
contains a slot ID and delta, and `click` reads the slot's current value when
dispatched. An ordinary closure can capture that ID and receive `~store` when
invoked. Integer and string slots use separate homogeneous stores inferred by
their call sites; this is not a heterogeneous typed slot registry.

Reordered calls to `row` preserve the draft for a component ID. Removal deletes
its entries; a write to the absent slot is ignored. A replacement incarnation
must receive a fresh component ID—the example uses 21 after removing 20. This
library does not enforce globally unique ID allocation: reusing 20 would revive
an old handle. That remains a runtime design requirement, not a proven safety
property of these slot IDs.

**C stores reusable code separately from its captured state.** The instance owns
the model, action callback and render callback. `dispatch` copies callback code
out, then lends `~instance.model` for the duration of the call. The callback can
capture immutable configuration; it need not capture its mutable model.
`flush` copies an immutable model snapshot, renders once for a batch of actions,
and publishes a string. The tests also exercise commands and generation checks
for search. Commands are only descriptions; no requests actually start.

**D uses an explicit dependency collector.** A computation is an ordinary closure
capturing cell IDs. `evaluate` builds a fresh tracker containing a snapshot and
an initially empty dependency list, then invokes the computation with `~tracker`.
Every `read(~tracker, cell)` records an edge. Re-executing a conditional computation
replaces its dependency list; changing an unread cell skips it.

`writeCell` queues changed IDs. `flush` scans bindings once and recomputes only
ones with matching dependencies. This is actual tracked invalidation, although
the scheduling algorithm scans all bindings and copies data. There are no chained
derived cells, post-commit effects, cycle detection or arbitrary async resources
yet. Epochs distinguish mount incarnations and `dispose` revokes writes. Unknown
or mismatched reads currently yield zero; opaque checked handles and better error
reporting would be needed for a public API. IDs can be constructed by users and
are conventional runtime identifiers, not unforgeable capabilities.

**E makes a construction boundary nominal.** `Builder` is linear; `finish(mut
builder)` consumes it and returns a different nominal `Graph`. Input/map/add
constructors require `~Builder`, while runtime updates require `~Graph`. A map
callback cannot borrow the outer builder into its closure. Stored pure map code
can capture immutable values and be invoked on successive updates.

Nodes are built in dependency order. `flush` visits them in that order and skips
map/add computation when input values equal those seen previously. It still
scans all nodes. `assoc` preserves an existing graph by key, changes output order,
and drops absent graphs; reinsertion creates fresh state. This minimal example
has only memory resources, so removal drops values rather than running external
disposers. Dependencies are integer IDs with assumed valid earlier-node references;
validation, duplicate-key detection and owner-tagged node handles remain work.

Crucially, **E does not enforce a global graph-construction stage**. Its fourth
test successfully builds an independent graph inside a runtime map callback.
Current types stop reusing or capturing the particular outer builder, but do not
prohibit calling `builder()` afresh. Bonsai-like global stage/purity restrictions
would need a stronger capability API or language support. It would be misleading
to label the full staging guarantee implemented merely because these examples pass.

The explicit `dup` operations are part of the result. Plain values assigned into
mutable storage often need copying, and these prototypes copy stores, snapshots,
binding lists and graph values. No performance claim follows from passing the
checker. Similarly, keyed state tests do not prove browser DOM identity, focus,
selection or input-method behavior.

## Implication for the design

B–E are viable library experiments in current Laminar, rather than models already
ruled out by its types. The important adjustment is to keep mutable state in an
explicit owner and pass a fresh lens to reusable code. Fluent methods, implicit
tracking syntax, arbitrary heterogeneous slots and strong stage/effect guarantees
remain separate ergonomic and enforcement questions.

The next comparison can implement a common DOM adapter over these APIs. These
files establish the smaller prerequisite: executable ownership-compatible state
and computation models, with rejected alternatives preserved beside them.
