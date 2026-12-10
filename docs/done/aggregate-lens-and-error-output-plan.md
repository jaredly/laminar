# Smaller aggregate-lens and checked-error output

Status: implemented through Stage 6, 2026-12-03. Historical baselines and
per-stage evidence below distinguish the original design from the final behavior.

Builds on [Readable TypeScript output](ts-output-readability-plan.md) and
[Shared generic optimization](shared-generic-optimization-plan.md). Retain their
completed behavior and verified `OptimizedProgram` boundary. Related:
[compiler output readability](../plans/compiler-output-readability.md) and
[shared backend core](../plans/shared-backend-core.md).

## Goal

Make `bump.lm`, `deep-update.lm`, and `errors.lm` recognizable in generated source.
Move semantic focus, copy, and completion reasoning into optimized generic IR so
TypeScript and C/Go consume the same proofs. Keep physical storage and error ABI
choices in the appropriate lowerers. Improve `errors` in C/Go as well as TS.

There are three workstreams: aggregate lens views and restoration; checked-error
control flow and cleanup; and target declaration/control-flow presentation.
Formatting or extracting repeated text into runtime helpers cannot by itself
satisfy the goal. Measure generated code, runtime work, and compiler duplication.

## Current evidence

Fresh default release emission on 2026-12-03 agrees with all nine checked-in
TS/C/Go artifacts for the three examples. TS measurements below use formatted
`lowerTs(checkSource(source)).code`, excluding the two external-runtime imports
and separator, and including entry adapters. Arrow tokens include function types.

| Example         | TS lines | TS bytes | Locals | IIFEs | Casts | Arrow tokens | Go lines | C lines |
| --------------- | -------: | -------: | -----: | ----: | ----: | -----------: | -------: | ------: |
| `1-plain-fns`   |       30 |      656 |      1 |     0 |     0 |            0 |        — |       — |
| `2-little-lens` |       32 |      648 |      3 |     0 |     0 |            2 |        — |       — |
| `bump`          |      161 |    6,409 |     28 |     2 |    29 |           16 |       89 |     146 |
| `deep-update`   |      449 |   19,045 |     91 |    11 |    98 |           57 |      153 |     213 |
| `errors`        |    1,384 |   63,733 |    192 |    28 |    65 |          134 |      905 |   1,353 |

Go/C counts are complete CLI modules, including required helpers, layouts, and
result printers. They are useful within-target baselines, not runtime-normalized
comparisons with TS. Go bytes are 1,947 / 3,875 / 33,134 respectively. C bytes are
4,929 / 7,998 / 65,730.

Reproduce from `ts/`:

```sh
bun cli/laminar.ts emit examples/bump.lm --target ts --runtime ../src/backends/ts/
bun cli/laminar.ts emit examples/deep-update.lm --target ts --runtime ../src/backends/ts/
bun cli/laminar.ts emit examples/errors.lm --target ts --runtime ../src/backends/ts/
bun cli/laminar.ts emit examples/errors.lm --target go
bun cli/laminar.ts emit examples/errors.lm --target native
```

### Borrowed patterns dominate bump and deep-update

TS `lower.ts`'s `armStart` always opens a focus into `rt.cell(view(...))` and
`rt.scoped`, with a callback rebuilding the constructor and replacing the owner.
Even a nil arm gets a cell and reconstruction callback. Subsequent accesses
reborrow this temporary view through erased `unknown` places and casts.

`bump` then needs pending continuations to reconstruct each enclosing cons after
the recursive call. `replace` has the same structure. `find` additionally builds
an `Option` lens and defers arm and argument completion until its result ends.
The TS artifacts contain 2 / 10 `rt.scoped` calls and 1 / 2 pending pushes.

C/Go already have useful machinery:

- `concrete-ir/lower-concrete.ts` marks a focus arm `in-place` when
  `typeKey(pattern.type) === typeKey(written.type)`, otherwise `rebuild`.
  `verify-concrete.ts` checks that permission.
- Go `lower.ts:enterFocus` opens symbolic storage views; `open`/close and
  `backend/storage.ts` preserve cell identity across updates. Compatible boxed
  payloads can be addressed directly. `bump` becomes a loop over head/tail fields.
- Go `forwardable` can forward a returned lens or package its real restoration
  as a closure. This is why `find` can return fields pointing into list storage.

The semantic shape test and restoration reasoning can be shared. Native pointers,
boxed payload lifetime, concrete layout equality, and write-back emission cannot
simply move into generic IR. TS currently exposes readonly tuples/constructors;
equal input/output types do not alone authorize mutating shared JS payloads or
discarding reconstruction. The plan must prove representation eligibility too.

### Errors has several independent sources of growth

`errors` contains real work: IO failures, vector bounds failures, partial handlers,
effect-polymorphic callbacks, and the cleanup of an escaping `log` lens. These
cannot disappear just because the successful run is simple.

The current output also contains avoidable machinery:

- TS expands structural error unions repeatedly in declarations, casts, and
  `caughtValue` type arguments. `ts/types.ts` names nominals but prints structural
  unions inline; `log`'s handler is a particularly large example.
- TS emits catch-and-rethrow wrappers with no effective release cleanup, throws
  inside IIFEs, and intermediate branch/unit results. Many relevant operations
  still enter its target tree as opaque text, blocking local simplification.
- Fourteen `rt.dispose` calls remain in release `errors` output, including
  discarded scalars and function references. The release no-op alone does not
  justify deleting evaluation of an arbitrary argument or lens completion.
- `optimized-ir/native.ts:countUses` counts unwind `discard` references as uses.
  Consequently a known native such as the addition in `digits` may retain a
  forwarding function even when its only computational use is a direct call.
  Other natives (`dup`, element access, print, character-list conversion) are
  outside the initial direct-call/scalar-read subset.
- `digits` copies recursive lists via borrow + `dup` wrappers. `replace`/`find`
  must copy generic `T`; the scalar identity rule cannot apply to arbitrary `T`.
- Go/C emit explicit result/error/failed protocols, per-row union declarations,
  conversion helpers, callable adapters, and handler routing. Go already caches
  `converted` helpers by source/target layout: adding the same cache again is
  not a new optimization. Some conversions are necessary because tags differ.
- CLI native names currently encode full canonical module paths. TS recovers
  short names. This inflates native bytes independently of control-flow size.

## Ownership of the new work

| Shared generic optimization                                           | Specialization / concrete / target lowering                      |
| --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Semantic focus shape and path mapping; root/version/loan identity     | Layout compatibility, addressability, JS backing strategy        |
| Ordered completion ownership and observable obligations by exit       | Callback allocation, pending stack, pointer/context fields       |
| Copy/read operation with explicit language copy semantics             | `rt.copy`, scalar identity, storage-specific copy implementation |
| Computational versus cleanup uses; known callees and error rows       | Numeric dictionaries, native spellings, concrete callable ABI    |
| Checked-error edge summaries; identity/composed row mappings          | Go/C result protocol and tag conversion implementation           |
| Permissions for dead storage/invalidation and release cleanup elision | TS AST simplification, aliases, Go local declarations and names  |

Extend `optimized-ir/{provenance,permissions,optimized-ir,walk,verify,print}.ts`
and the central native semantics rather than introducing a parallel analyzer in
TS. Current provenance is deliberately limited: `Observation` has only mutable
read/debug-fullness, facts are block-local, and completions are descriptive
cleanup lists. They are not an existing general effect or completion proof.

Keep the original `TypedProgram` immutable and executable as the oracle. New
permissions must be recomputed and checked against the exact transformed body,
including exceptional paths. Version the contract if its interpretation changes.
If a new executable operation is required, update typed verification, evaluator,
specialization, concrete verification, printing, and the verified linear
compatibility expansion before enabling it. Facts alone can support initial
lowering permissions; do not add an instruction solely to abbreviate TS text.

## Implementation stages

### 0. Capture a decomposed baseline and executable witnesses

Extend the existing `test/optimized-ir` capture/metrics helpers without replacing
historical stage records. Add these three examples and preserve plain/lens/generic
controls. Capture fresh CLI artifacts, exact external-runtime assembly, enabled
and disabled optimization, and deterministic output.

Report per-function bodies, type declarations, ABI/runtime helpers, result
printers, and adapters separately. Count focus cells/rebuilds, copied values,
completion obligations, pending entries, catch/rethrow wrappers, type bytes,
error conversions, callable adapters, and total emitted bytes. Use IR/AST counts
where possible; text counts are observations, never optimization logic.

Run the examples through the original evaluator and each affected backend.
`bump` returns `[2,3,4]`; `deep-update` returns `[1,5,3,4]`. Record the exact
reference result and output trace for `errors`, including both log closing
messages, and add injected IO/bounds failures. The successful example alone
cannot validate its cleanup behavior.

Exit: reproducible metrics and semantic witnesses identify what each later stage
removes. Do not implement a large optimizer before establishing this baseline.

### 1. Describe focus views and completion ownership in shared IR

Extract the semantic portion of concrete focus classification and audit it
against `linear-ir/lower-linear.ts`, evaluator view/rebuild semantics, and the
existing borrowed-pattern/nominal/lens-result samples. Keep one implementation
of semantic pattern-to-view mapping; do not copy Go's `Data`/layout logic.

For each focus arm, describe the selected constructor, semantic field paths,
read/write view types, preserved fields/tag, root and version, loan owner, and
whether reconstruction is semantically identity-shaped. Track nested wrappers,
records, literal-tested fields, and partial/type-changing views explicitly.

Represent ordered completion obligations and their owner separately from the
view. Include normal, checked-throw, deferred returned-lens, trap, and debug
behavior. A local reborrow can have empty completion while its parent owns
nonempty cleanup. Incoming lens cleanup remains unknown unless contractually
known; returned sublenses retain the root and deferred obligations.

Add conservative joins and recursive summaries with bounded fixed points or
explicit unknown. Preserve reverse argument completion, source-order aggregate
completion, exactly-once cleanup, and checked-throw versus trap behavior.

Exit: inspectable verified facts distinguish structural reconstruction from user
cleanup for all three list functions. Concrete lowering consumes the shared
shape permission and adds its physical checks; remove its duplicate semantic
test. Unknown/type-changing/restoring cases retain the existing fallback.

Stage 1 implementation (2026-12-03): `typed-ir/focusPatternView` now supplies
both the existing view type query and semantic source/view paths, constructor
and literal preservation, and explicit partial-record coverage. Shared
`optimized-ir/focus.ts` classifies reconstruction independently of user/incoming
cleanup. The audit follows evaluator `viewOf`/`rebuild` and linear `view`/`unview`:
one-field constructors unwrap, tuples/records retain positions, literal tests
produce unit views, and `others` keeps the whole value. Inexact records remain
ineligible; the frontend/linear restrictions are unchanged.

The immutable index records root snapshots, loan owners, source-order aggregate
completion, reverse borrowed argument completion, parent-owned retained cleanup,
and deferred block cleanup on returned views. Inspection prints cleanup bodies
by block ordinal. Verification recomputes these facts against the exact body.
Different joins, recursive calls and callbacks use explicit unknown summaries;
there is no optimistic recursion assumption. Incoming completion is explicitly
opaque. Traps bypass completion, checked errors run the existing unwind protocol,
and debug observations remain recorded and executable. A throwing cleanup still
follows its original propagation policy; these facts do not authorize elision.

Concrete lowering recomputes the shared shape permission after specialization,
then checks physical layout identity. Its verifier uses the same semantic
classifier. The old duplicated whole-pattern type comparison is gone. No JS
mutation, restoration removal, or target allocation changes are enabled here;
those remain Stage 2 work. Stage 0 output/metrics remain unchanged.

Stage 1 validation: all 129 optimized-IR tests, 134 TS tests (including all 968
corpus cases), and 1,745 affected typed/specialization/representation/concrete/
linear and ownership tests pass. All 110 focused C/Go staging, writeback,
tail-call, constructor-lens and naming tests pass with execution enabled, including
C sanitizers and optimized execution. Type checking and targeted formatting pass.
The broad native/Go tiers also expose existing test debt: three C printer
expectations, ten callable-join expectations, and one CLI target-list expectation
fail identically in an isolated archive of Stage 0. Emscripten execution is
additionally blocked by its Homebrew cache lock permissions in this sandbox;
a Stage 0 Wasm witness reproduces the same error. These are not Stage 1
regressions or repaired by this stage.
The known-red exhaustive runs were stopped after 6,685 native and 5,155 Go
passes; native had the 14 baseline failures plus 69 Wasm cache failures, and Go
had the same 14 baseline failures. Final exhaustive gates remain Stage 6 work.

### 2. Lower symbolic views before allocating runtime lenses

Give TS lowering a typed symbolic lens descriptor: direct root/path, selected
focus view, aggregate of views, or opaque runtime lens, together with completion
ownership. Keep these descriptors until an actual ABI escape or unsupported
operation requires a runtime `Lens`. Consume Stage 1 facts rather than finding
the same proof in emitted expressions. Reuse neutral storage/view algorithms;
adapt constructor/record paths instead of forcing semantic paths into positional
`backend/storage.ts` paths without a mapping.

Lower projected reads, moves, replacements, and dead old swap results directly
where permissions allow. Preserve snapshots across writes/calls and preserve
generic copying. Empty nil arms need no held payload cell. Aggregate `Some`
lenses should carry the existing view and its obligations, rather than copying
out contents and reconstructing wrappers merely to match them again.

For TS, make physical update eligibility an explicit, tested decision:

1. Establish whether existing owned backing permits private payload updates
   without changing copy isolation, readonly public types, snapshot behavior,
   reporting metadata, or debug observations. Use typed internal backing/views
   where justified; a broad cast that mutates readonly values is not the proof.
2. If eligible, use direct backing projections and preserve only actual cleanup.
   Otherwise retain functional reconstruction, represented as a compact ordered
   update plan. Do not erase reconstruction to achieve a snapshot target.
3. Keep the public `Lens<R,W>` ABI; materialize at incoming/escaping boundaries.
   Arbitrary host/incoming lenses can have observable `replace`/`finish` behavior.

After view lowering, recompute which tail calls need pending continuations.
Remove per-element entries only when they contain no remaining obligations.
Structural reconstruction under an immutable strategy may legitimately retain
O(depth) work; measure that explicitly. Returned `find` views must keep their
backing alive and defer restoration until the consumer ends them.

Exit: `bump`/`replace` lower as a tag test, head update, and tail traversal with
minimal boundary adaptation. No unconditional focus cell/scoped pair for each
arm. `find` remains generic and returns a selected view with exactly its required
restoration. Prove whether constant auxiliary storage is achieved; if blocked by
the backing strategy, record the exact remaining obligation and its measured
cost. Hiding the same closure stack in a helper does not meet that objective.

Stage 2 implementation (2026-12-03): TS now keeps typed root/path, selected
focus, aggregate and opaque descriptors with Stage 1 ownership facts. A selected
identity-shaped focus uses a lexical typed payload and one shared ordered update
plan. `focusBacking` explicitly chooses functional storage: the current readonly
JS payloads do not establish private mutable backing. No readonly mutation or
language-copy change is authorized. Debug, inexact and type-changing shapes keep
the existing runtime focus path.

Direct projected moves and dead-old-result swaps reuse the runtime's immutable
`getPath`/`setPath` algorithms without constructing a lens. The existing TS path
mapping translates semantic wrapper projections to `items` paths. A runtime root
adapter is emitted only when a view needs an ABI operation, and is shared by its
projections. Empty nil arms allocate neither a held payload cell nor a scoped
focus. Known aggregates retain their children and source-order completion;
reborrowing clears their own completion and retains the parent's obligations.
Calls materialize a typed aggregate adapter once, preserving quantified element
types. Opaque incoming and returned lenses keep the public `Lens<R,W>` ABI and
their observable replacement/completion behavior. In particular, a returned
`find` view retains its lexical backing and defers its update plan until its
consumer ends it. Generic `dup` still copies `T`; its call scaffolding is Stage 3.

Immutable reconstruction remains actual work. Tail planning retains every
per-cons restoration continuation; none is empty after view lowering. Identical
normal/lens continuations share their callback, while branch exits share one
focus update plan. This is not constant auxiliary storage: a 10,000-element
Bun/Node execution records exactly 10,000 pending pushes, and a trap at element
256 records 255 pushes without restoring the incoming root. Each pending entry
retains that iteration's payload and reconstruction closure. Escaping finds
add the existing deferred completion adapters; no closure stack was hidden in a
runtime helper. The original input objects remain unchanged across updates.

`aggregate-stage2.json` preserves the Stage 0 decomposition and enabled/disabled
measurements. The dedicated capture command refreshes only the TS review modules;
C/Go and `errors` output are unchanged in this stage. Program-only measurements:

| Example       | Stage 0 lines/bytes | Stage 2 lines/bytes |
| ------------- | ------------------: | ------------------: |
| `bump`        |         161 / 6,409 |         145 / 5,550 |
| `deep-update` |        449 / 19,045 |        419 / 17,531 |

The `bump`, `replace`, and `find` declarations shrink from 5,169 / 7,140 / 7,562
bytes to 4,310 / 6,504 / 7,261 respectively. Focus cell sites are zero in both
examples; `rt.scoped` sites fall from 2 to 0 and 10 to 4. The four retained sites
in `deep-update` implement actual deferred restoration/returned-lens completion.
Plain/lens/generic controls remain byte-for-byte unchanged, including the 30/32
line controls. Tests compare each aggregate function body against its historical
Stage 0 size without applying a universal line budget.

Stage 2 validation includes the release borrowed-pattern, nominal, returned-lens,
storage-join, captured-cleanup and deferred/scattered continuation witnesses under
strict TS and Bun/Node in both integer modes; debug uses its existing path.
Dedicated witnesses cover empty/singleton lists, generic copying and duplicate
list isolation, replace/find hit/miss writes, incoming host replace/finish effects,
long traversal, halfway arithmetic traps and forced generator completion. The
five aggregate examples/failure injections also pass executing C (sanitized and
optimized), Go, enabled/disabled TS, and the original evaluator, including the
exact cleanup stdout and injected host IO failure.
All 129 optimized-IR tests and 140 TS tests (including the full 968-case corpus)
pass. The final seven Stage 2 tests pass independently after the last emission
change. Type checking, targeted formatting and `git diff --check` pass. No shared
typed/specialization/concrete/linear operation or verifier contract changed here;
their Stage 1 coverage remains applicable. Known-red broad native/Go gates remain
Stage 6 work as recorded above.

### 3. Canonicalize generic copy reads and more known calls

Generalize scalar-read recognition to an explicit copy-read of a known place or
symbolic view. Preserve language copy behavior: `copy-read<T>` may invoke
`rt.copy`, whereas scalar-copy identity is a stronger proof. Do not treat `T`,
lists, vectors, or closures as scalar because the example instantiates numbers.
Never move the read past a mutation, effectful restoration, or throwing call.

Separate computational uses from disposal/debug references in the shared use
index. Canonicalize known direct natives when cleanup-only references can be
preserved or discharged correctly in every supported policy. Do not simply stop
counting unwind operands; remaining debug cleanup must still reference a valid
value, and consuming/discarding affine values can be observable.

Extend native eligibility incrementally for the operations these examples use:
copy, character-list conversion, print, and element access. Each retains its
copy/allocation behavior, checked error row, argument completion, and dictionaries.
Direct invocation is independent of purity. Keep genuinely first-class and
effect-polymorphic callbacks, including both uses of `twice`.

Exit: `digits` and generic equality operands no longer construct a lens and
forwarding arrow just to copy a known view. `digits`'s addition is direct despite
cleanup-only callee references. Both arithmetic checks and evaluation order stay
intact. C/Go consume the canonical forms; remove superseded recognition code.

Stage 3 implementation (2026-12-03): the shared recognizer now emits `copy-read`
for known generic/aggregate/closure places and symbolic focus paths. `scalar-read`
remains a separate stronger permission; substitution upgrades a copy read only
when its actual type proves scalar identity. Reads stay at the original call's
sequencing point, including across intervening writes. Typed verification,
reference execution, specialization, representation/concrete verification,
printing, and verified linear expansion all accept the canonical form. The
original typed oracle remains immutable. The optimized contract is version 2 for
the new executable vocabulary and verified use index.

TS emits the language `rt.copy` for generic reads. Opaque incoming lens reads
retain their ABI preparation adapter and observable `replace`, without taking
the parent's `finish`; lexical focus reads need neither a runtime lens nor a
forwarding native arrow. C consumes the form with its existing owned-copy/shared
retain operations. Go shares one copy/snapshot implementation with opaque `dup`,
including deep copies of owned vector/boxed storage; a snapshot alone would alias
mutable buffers and is not a language copy.

The verified shared index separates computational and unwind-discard references.
Known, capture-free native globals with one computational call can become direct
operations even when earlier exceptional edges mention their disposal. Only
those stateless native references are discharged, under both release and debug;
affine closures, arguments, incoming lenses and user cleanup remain executable.
`dup`, character-list conversion, print and element access now join the eligible
native set. Direct invocation does not imply purity: instance dictionaries,
checked rows, argument order, reverse completion, deferred returned-lens
completion, and trap behavior remain intact. TS now uses the ordinary call's
materialization/completion emitter for native calls too, removing the earlier
separate scalar-only invocation path. Both effect-polymorphic calls in `twice`
remain indirect.

`aggregate-stage3.json` preserves the earlier decomposed records and enabled /
disabled measurements; the Stage 3 capture command refreshes affected review
modules through the CLI. Program-only TS lines/bytes change as follows:

| Example       | Stage 2 lines/bytes | Stage 3 lines/bytes |
| ------------- | ------------------: | ------------------: |
| `bump`        |         145 / 5,550 |         145 / 5,550 |
| `deep-update` |        419 / 17,531 |        385 / 15,779 |
| `errors`      |      1,384 / 63,733 |      1,003 / 44,498 |

`digits` shrinks from 2,942 to 1,616 bytes and its addition becomes direct despite
cleanup-only references. Generic equality operands use explicit copy reads.
`twice` shrinks from 2,438 to 958 bytes while retaining both callback calls and
their open effects. The C `errors` module falls from 1,353 / 60,404 to
1,332 / 59,120 lines/bytes; Go stays at 905 lines and falls from 29,164 to 29,146
bytes. These are the same API decomposition as the historical records; CLI path
names remain Stage 5 work. Plain/lens/generic controls and `bump` are unchanged.
No general cleanup-elision or checked-edge normalization is implemented here.

Stage 3 validation: 139 optimized-IR tests pass, including all ten final
copy/native witnesses and the new index/shape checks.
All 360 selected typed, specialization, representation, concrete and linear
verification tests pass. Executing C/Go aggregate/failure and lens-staging /
writeback witnesses pass 83 focused tests, including enabled/disabled copies,
C sanitizers and optimized C. The new witnesses cover vector/closure copy
isolation, opaque incoming replacement/completion, direct print/character lists,
checked element failure, generic equality, both `twice` calls, arithmetic
sequencing, forged scalar proof and stale use-index rejection. All 141 TS tests pass, including all 968 corpus cases, strict generated TS,
both integer modes and Bun/Node execution. Type checking, targeted formatting
and `git diff --check` pass. The previously documented broad native/Go and Wasm baseline failures
remain Stage 6 work.

### 4. Normalize checked-error edges and effective cleanup

Add shared summaries of possible checked errors, handlers/residual rows, live
cleanup operands, and ordered cleanup obligations per exceptional edge. Account
for user functions, native effects, callback error variables, and cleanup bodies
that can themselves fail. Unknown/open rows remain conservative.

Classify discard observations separately from lens ending/restoration. Attach
release elision permissions without removing debug semantics from the reusable
optimized body. Filter no-op obligations before backends decide to allocate
catch wrappers, locals, or pending entries. A catch that only rethrows the same
error with no effective cleanup can disappear; a source handler or `log` cleanup
cannot. Scalar/native callee discards must not keep otherwise dead forwarding
values alive in release output.

Describe identity, injection, and residual error-row mappings semantically.
Compose redundant mappings before representation lowering when provenance and
ownership permit. Concrete targets still remap differing physical tags. Preserve
public inferred/annotated throws contracts; narrower internal facts do not
silently change exported function types or the reference program.

Exit: no release catch wrapper whose only work is no-op disposal plus rethrow.
Partial catches continue propagating unhandled cases, `twice` retains callback
errors, checked unwinding closes the log once, and traps follow their existing
cleanup policy. C/Go avoid provably redundant routing/conversion chains while
retaining their existing error ABI.

Stage 4 implementation (2026-12-03): optimized contract version 3 adds
recomputed checked-edge, handler and execution-root summaries. Edges retain
possible and destination rows, the nearest handler, ordered unwind steps,
release-observation permissions, live value/place/loan operands, borrowed
argument obligations, deferred cleanup roots and trap/debug policy. Declared
user/native/callback signatures remain conservative call contracts; open rows
and opaque or potentially failing completion remain explicitly unknown. Body
summaries do not narrow any exported or annotated throws type. Deferred cleanup
is analyzed at its own execution root, including its local handlers.

Shared cleanup permissions distinguish plain disposal/fullness observations
from ending lenses and executing restoration. TS filters release observations
before deciding to allocate catches, pending continuations or first-class callee
values. Debug retains the original lists and closure/leak diagnostics. Discarded
pattern expressions and cleanup results still execute; only their release
`dispose` calls disappear. Of the 34 indexed unwind steps in optimized `errors`,
33 are release-only observations and the remaining step ends the escaping log
lens. Borrowed argument completion is queried separately
from a returned lens's own deferred completion, so a returned lens does not by
itself require an empty argument-finishing adapter. The `log` cleanup and source
handlers remain executable. `errors` has no release `rt.dispose` sites; its
observed catch sites fall from 19 to 8 and rethrow tokens from 26 to 4.

Semantic row mappings describe identities, injections and residual domains and
compose by case identity, including cancellation of an injection followed by a
residual projection. A shared symbolic handler proof recognizes an unchanged
error moved/repackaged through a partial handler, including specialization's
union-erasure conversion. It rejects calls, copying, reads, changed payloads and
other handler work. Concrete lowering recomputes and verifies the permission
against the specialized body. C/Go bypass an intermediate caught union only when
every possible source case forwards with the same ordered cleanup; external
cleanup and ownership moves remain intact. Both targets consume the shared row
mapping for remaining physical tag conversions, preserving their ABI, caches,
boxed storage releases and differing tag numbers. There is no universal error
union or target-text rewrite.

`aggregate-stage4.json` preserves earlier records and the enabled/disabled
capture; the dedicated CLI capture refreshes the affected review modules. The
plain/lens/generic controls and `bump` are byte-for-byte unchanged. Program-only
measurements:

| Example / target | Stage 3 lines/bytes | Stage 4 lines/bytes |
| ---------------- | ------------------: | ------------------: |
| `deep-update` TS |        385 / 15,779 |        372 / 15,309 |
| `errors` TS      |      1,003 / 44,498 |        912 / 40,922 |
| `errors` Go      |        905 / 29,146 |        898 / 28,745 |
| `errors` C       |      1,332 / 59,120 |      1,325 / 58,583 |

The remaining TS throw IIFEs, repeated row declarations and target presentation
work remain Stage 5. Immutable aggregate restoration retains Stage 2's measured
per-cons cost. Unknown cleanup and open callback errors retain their fallback.

Stage 4 validation: all 148 optimized-IR tests, all 141 TS tests (including the
full 968-case corpus, strict generated TS, both integer modes and Bun/Node), and
377 selected specialization/representation/concrete/linear verification tests
pass. The five aggregate/failure witnesses pass executing enabled/disabled TS,
C with sanitizers and optimization, Go, and the original oracle. All 81 focused
C/Go staging/writeback/tail/constructor-lens tests pass with execution enabled.
The nine new checked-edge tests cover row composition, callback/partial-handler
facts, release/debug output, unchanged contracts, forwarding payloads, observable
handlers, and rejection of forged generic/concrete permissions; their four
routing witnesses also pass executing C/Go in both optimization modes. Type
checking, targeted formatting and `git diff --check` pass. The previously recorded
broad native/Go and Wasm baseline failures remain Stage 6 work; those known-red
exhaustive tiers were not repeated here.

### 5. Finish target structure and declaration reuse

This can start alongside Stages 1–2 after Stage 0; it does not depend on proving
private aggregate mutation.

For TS, migrate affected focus/call/throw/try/handler fragments to real syntax
nodes with return, assignment, discard, and unreachable completions. Emit direct
`throw new LaminarThrow(value)` in statement position. Share the traversal and
local-use infrastructure already adopted by the earlier plan; extend effect
barriers rather than adding another text optimizer. Keep needed result storage
when cleanup separates evaluation from use. Eliminate unused unit join variables
and cast/identity scaffolding only with correct scope and type narrowing.

Intern repeated structural error types using semantic type identity, with stable
short names and deterministic free-type-variable parameterization. Prefer source
aliases such as `ParseError` when retained metadata makes them available; otherwise
use deterministic generated names. `ts/types.ts` currently has nominal naming,
so structural alias support is new work. Reuse aliases in `caughtValue`, signatures,
and locals; let inference carry simple intermediates. Preserve open rows, recursive
nominals, `.d.ts` exports, and distinct nominal identities.

For C/Go, inspect the Stage 0 breakdown before choosing the largest remaining
reductions. Remove unused error return components and empty branches through
structured target passes; prune declarations/adapters after reachability changes.
Keep one cached conversion per genuinely needed layout pair and simplify
identity/composed conversions using Stage 4 facts. Share canonical equivalent
layout/helper definitions only when ABI and nominal identity allow it. Do not
widen every function to one program-wide error union merely to save declarations.

Repair source display provenance at the module boundary so CLI native functions
use `digit`, `session`, etc., reserving canonical paths for identity. Extend
`backend/names.ts` and existing naming tests; do not strip module strings with a
regex. Test same-named imports, shadowing, keywords, and specialization suffixes.

Exit: `errors` uses reusable error names and source-shaped handlers. TS has no
throw IIFEs in statement position and no repeated large inline row for the same
type. C/Go show fewer measured helper/routing declarations, without weakening
typed errors or moving all program-specific logic into an unmeasured runtime.

Stage 5 implementation (2026-12-03): TS focus branches, scopes, handlers and
checked calls now build the existing target statement tree with return,
assignment, discard and unreachable/throw completions. A throw is emitted at its
original statement position, without an expression IIFE. Discarded scope/case/try
results need no join storage; evaluation and ordered completion still run.
Calls separated from their use by cleanup retain result storage. The existing
adjacent-local traversal includes constructor throws and keeps opaque restoration
and generator boundaries conservative. Discriminant-widening casts remain where
TypeScript would otherwise narrow a known constructor and reject another valid
source arm; the strict corpus witnesses require these casts.

Structural TS rows are interned by semantic identity, alpha-normalizing free
variables in occurrence order and preserving nominal identities. Large singleton
record-payload rows are interned too. Alias declarations own their generic
parameters and can discover further structural rows and recursive nominals;
declaration generation reaches a fixed point. Optional presentation metadata
retains expanded source union aliases through API and module checking, so the
example reuses `ParseError`. Open rows keep their mapped remainder type. Aliases
are reused in signatures, locals and `caughtValue`, and exported library aliases
survive strict `.d.ts` generation and an external Bun/Node consumer.

The Stage 0 native breakdown identified conversion routing as an independent
remaining cost. Closed singleton error injections now transfer their payload once
at the original sequencing point without a tag branch or conversion helper. Both
targets still cache the three genuinely multi-case layout pairs in `errors`,
using Stage 4's semantic mappings and retaining physical tag remaps. This reduces
conversion helpers from twelve to three in both C and Go. Go binds unused success
components as `_` rather than introducing and then suppressing a value local;
the existing tail pass recognizes the resulting forwarding form. Unreachable Go
handlers are skipped before requesting their declarations or adapters. The shared
structured local pass negates an empty first arm with a live else, preserving
single evaluation, effects, traps and lexical scope. C retains its result/error
union ABI, and Go retains its result/error/failed ABI. No program-wide error union,
nominal merging or duplicated conversion cache is introduced.

Module checking now retains a source display spelling on binding metadata,
separately from canonical declaration identity. Native function naming consumes
that provenance, so CLI output uses `digit`, `session` and source closure names.
Same-named imports disambiguate deterministically; specialization suffixes,
shadowing and keyword reservations retain their existing policy. Nominal type
identity and its target layout names are unchanged.

`aggregate-stage5.json` preserves previous decomposed records and disabled-path
measurements. The dedicated capture refreshes review modules through the CLI.
Plain/lens/generic controls and TS `bump` remain byte-for-byte unchanged.
Program-only API measurements:

| Example / target | Stage 4 lines/bytes | Stage 5 lines/bytes |
| ---------------- | ------------------: | ------------------: |
| `deep-update` TS |        372 / 15,309 |        368 / 15,259 |
| `errors` TS      |        912 / 40,922 |        575 / 22,112 |
| `errors` Go      |        898 / 28,745 |        807 / 27,270 |
| `errors` C       |      1,325 / 58,583 |      1,262 / 57,566 |

CLI `errors` bytes additionally include module naming: Go falls from 32,711 to
27,269, and C from 63,909 to 57,566. Structural aliases move type syntax out of
function bodies into shared declarations; the top-level type section therefore
grows while repeated inline type syntax and total bytes fall. Native singleton
injections move their short payload construction to callers while removing actual
routing tests and helper declarations; those caller bytes remain measured.
Immutable aggregate restoration retains Stage 2's per-cons cost. Opaque incoming
lens completion, open checked rows, generic copying and actual source handlers
retain their conservative behavior. Final integration/ratchets remain Stage 6.

Stage 5 validation: all 155 optimized-IR tests and all 141 TS tests pass,
including the full 968-case corpus, strict generated TS, both integer modes and
Bun/Node. The seven new structural witnesses cover alpha-equivalent/open rows,
nominal separation, source alias retention, exported `.d.ts` consumers, module
naming/collisions/specializations, native helper reductions and effectful empty
branches. All 95 focused C/Go naming, staging, writeback and tail-call tests pass
with execution enabled. The 17 checked-error and aggregate/failure witnesses pass
executing C with sanitizers and optimization, Go and enabled/disabled TS, against
the original oracle. All 341 selected typed/specialization/concrete/linear/module
and local tests and 194 representation tests pass. All 29 local-pass tests also
pass with C/Go execution enabled. The final 27 strict completion,
view and cleanup tests pass after the last target-tree cache change. Type checking,
source/plan/capture formatting and `git diff --check` pass; generated review files
remain exact CLI emission. An extra execution-enabled optimized sweep had one
five-second timeout under concurrent compilation; the affected native file passes
all 11 tests on rerun. The previously recorded broad native/Go and Wasm baseline
failures remain Stage 6 work and those exhaustive gates were not repeated here.

### 6. Integrate, regenerate, and ratchet

Run all relevant compilation paths through the extended boundary: TS direct,
standalone/external runtime, embedded JS, libraries and exported declarations;
C/Go entry/library compilation; inspection and linear compatibility expansion.
Verify metadata and facts after transformations, and preserve the disabled path.

Regenerate all three examples through the CLI and retain the earlier control
artifacts. Record per-stage metrics and reasons for retained fallback machinery.
Add structural assertions tied to proofs, plus per-example byte/line regression
ceilings established from the resulting implementation. Do not invent a universal
line budget or claim success from alias formatting alone.

Stage 6 integration (2026-12-03): `capture-aggregate-stage6.ts` regenerates all
nine aggregate review artifacts through the actual CLI and preserves all six TS
controls/examples. TS/C and the other Go artifacts already matched fresh emission;
`errors` Go is refreshed after final checked-result liveness. `aggregate-stage6.json`
adds a final historical record, including enabled/disabled paths, exact external-runtime
assembly, deterministic hashes, complete byte partitions, function bodies and shared
IR facts. Earlier
stage records remain intact.

The final live ratchet checks each example against its own byte/line ceiling,
rechecks every aggregate function against Stage 0, and ties structural assertions
to verified identity-shaped reconstruction, generic copy reads, effective cleanup,
source error aliases and retained pending entries. The TS API ceilings are
150/5,600 (`bump`), 375/15,500 (`deep-update`) and 585/22,500 (`errors`) lines/bytes.
C/Go have independent ceilings for each example; required layouts, helpers,
printers and adapters stay within the measured module. Controls retain exact
30/32/20 lines, 656/648/457 bytes and zero casts.

| Example / target | Stage 0 lines/bytes |  Final lines/bytes |
| ---------------- | ------------------: | -----------------: |
| `bump` TS        |         161 / 6,409 |        145 / 5,550 |
| `deep-update` TS |        449 / 19,045 |       368 / 15,259 |
| `errors` TS      |      1,384 / 63,733 |       575 / 22,112 |
| `errors` Go      |    905 / 33,134 CLI |   794 / 27,217 CLI |
| `errors` C       |  1,353 / 65,730 CLI | 1,262 / 57,566 CLI |

The `bump`, `replace` and `find` function declarations fall from
5,169/7,140/7,562 to 4,310/5,628/6,226 bytes. Native API `errors` is
794/27,218 (Go) and 1,262/57,566 (C); checkout-path CLI provenance explains the
historical API/CLI distinction. All three targets are smaller independently of
structural TS alias formatting. Native conversion helpers fall from twelve to
three. Shared semantic focus classification, copy reads, checked cleanup and row
mappings are consumed by the target lowerers; physical storage, JS reconstruction,
ABI tags and restoration emission remain target responsibilities.

The new integration matrix exercises all three examples through direct TS,
embedded JS, forced suspending entry, C/Go entry compilation, inspection and the
verified native-operation compatibility expansion with optimization on and off.
Original metadata stays unchanged and every boundary verifies its current facts.
Existing strict standalone/external runtime and exported `.d.ts` consumer gates
continue to cover Bun/Node. C host libraries pass the extended boundary too.
Go host-library exports remain explicitly unsupported by the existing C-only host
ABI; the integration test checks that diagnostic. The dual-mode `errors` example
retains its explicit unsupported-linear diagnostic while its compatibility
expansion verifies as typed IR; inspection preserves typed/optimized/concrete
views. Pure aggregate examples also compile through linear IR.

Necessary fallback costs remain explicit: readonly TS backing uses functional
reconstruction, so a list of length N keeps N pending payload/closure entries
(the existing 10,000-element and halfway-trap witnesses measure this directly).
There is no constant-space claim. Returned views keep real restoration alive,
generic values copy, incoming host lenses retain observable replacement/finish,
open callback rows stay conservative, and the one release cleanup step in
`errors` closes the escaping log. Debug retains its observations and fallback.

The exhaustive native gate also found and repaired a Stage 5 integration defect:
retained alias metadata could refer to a transitive opaque nominal missing from
its local interface. Alias expansion now receives the graph's canonical type
context, with public abstract definitions overriding private backing. The existing
opaque diamond-import witness and alias/declaration/output suites verify the fix;
presentation metadata no longer rejects an otherwise valid program.

A second integration repair selects Go checked-call success components after
local simplification, using the existing structured reference/liveness traversal.
A pure `Vector.size` consumer can disappear after requesting a `Vector.array`
result; the call now binds `_` when no surviving expression reads that component,
while allocation, checked failure and routing stay at their original point.
Registered result references also remove unnecessary success aliases, reducing
`errors` Go from Stage 5's 807/27,270 to 794/27,218 API lines/bytes. The numeric
failure suite and a new executed demand regression cover this case. This is an
AST/reference decision, with no target-text scan or dummy use statement.

The exhaustive native gate additionally reached an unrelated existing formatter
failure in `flow.lm`: replacing whitespace after a multiline block comment with
a space joined adjacent source statements. The formatter now preserves an
original newline boundary after the comment. Its structural guard, new minimal
regression and every repository example pass; source examples remain unchanged.

The broad gates' stale shape expectations are repaired without weakening their
semantics: callable verifier/adaptor fixtures now use a runtime boolean through a
function boundary so literal-branch simplification cannot erase the join being
corrupted; C full-output expectations reflect scalar-read IDs and a constant
branch; the CLI target list includes TS in its actual order. Shared-read invocation
corruption tests explicitly retain the disabled path, and a new enabled-path test
checks canonical copy reads keep both shared output modes. A writable copy of the
installed Emscripten cache (`EM_CACHE=/tmp/laminar-stage6-emcache`) resolves the
previous sandbox lock failures without writing to the toolchain installation.

Stage 6 final validation: all 160 optimized-IR tests pass. All 141 TS tests pass,
including the full 968-case synchronous corpus, strict generated TypeScript,
default/exact integers, Bun/Node, external runtime modules and exported declaration
consumers. The full native tier passes 8,205 tests with 401 existing tier/legacy
skips and zero failures across 229 files; this includes executing C with sanitizers
and optimization and Wasm using the writable cache. The full Go tier passes
8,251 tests with 395 existing tier/legacy skips and zero failures across 229 files.
Both exhaustive tiers use the repository driver with `--timeout 30000` to avoid
five-second build-test timeouts under concurrent compilation; no files or cases
are filtered out. Both full tiers complete with successful exit status.

The affected typed/specialization/representation/concrete/linear verification
sweep passes 1,839 tests (12 execution-tier skips), including 203 snapshots.
Focused Go numeric/demand/tail/local execution passes 56 tests; final Go demand
and aggregate/oracle/failure execution passes all 24 tests. Opaque/interface/output
and final integration checks pass all 41 tests, and the live final ratchet/target
structure subset passes all 12 tests. Whole-project `tsc --noEmit`, all 15 targeted
TS/Markdown/JSON formatter checks and `git diff --check` pass. Generated review
artifacts are included in type checking and retain exact CLI emission. Historical
captures and concurrent user files are preserved. Remaining costs and existing
unsupported API paths are explicitly documented above; no unverified environment
block remains.

## Validation and completion

Use original evaluator versus transformed evaluator, original behavior versus
each backend, and optimization disabled versus enabled. Normalize only target
representation at test boundaries. Compare values, stdout/host-effect order,
checked errors, trap category/origin, restoration order, disposal/leak diagnostics,
and lazy/suspending entry behavior.

Extend existing borrowed-pattern, nominal, lens-result, captured-cleanup,
checked-error, and module fixtures. Required focused witnesses include:

- Empty/singleton/long lists; replace hit/miss; returned find view hit/miss;
  consumer write through that view, and escape beyond the producing call.
- Generic element copies, duplicate lists used after updates, nested focuses,
  type-changing fields, partial moves, old swap results, and snapshots across calls.
- Custom incoming lens replacement/finish effects; reverse argument versus
  aggregate completion; nested cleanup, and exactly-once deferred restoration.
- Successful and failing log cleanup, partial handlers, rethrow, open error rows,
  callback errors, arithmetic traps, vector bounds, and injected IO failures.
- Long recursion measuring stack safety, pending entries, and allocations.
  Test failure partway through traversal as well as successful completion.
- Debug versus release; default/exact integers; Bun and Node; C with sanitizers
  and optimization; Go; tasks/generator paths affected by the lowering changes.

Start with focused tests in `test/optimized-ir`, `test/ts/readability.test.ts`,
`test/go/{lens-staging,writeback,tail-calls,names}.test.ts`, and the existing C
counterparts. Before completion run the full affected suites and corpus gates:

```sh
bun test test/optimized-ir
bun test --parallel=4 test/ts
bun run test:native
bun run test:go
node node_modules/typescript/bin/tsc --noEmit
git diff --check
```

Also run the affected specialization/representation/concrete/linear verification
suites and targeted formatter checks, using their current repository commands.
Do not exclude generated artifacts to obtain a passing type check.

Completion requires demonstrably smaller function bodies for both aggregate
examples, smaller TS declarations/control flow and smaller C/Go output for
`errors`, shared proofs actually consumed by TS and native lowerers, and removal
of the corresponding duplicate semantic reasoning. Preserve the 30/32-line
plain/lens controls structurally. Record necessary target-specific work and
remaining asymptotic costs rather than treating native pointer behavior as a
portable generic guarantee.

No mandatory TS monomorphization, universal concrete backend, dual-mode linear
IR project, public lens ABI redesign, broad inlining, arithmetic reassociation,
unchecked mutation, error ABI replacement, or printed-text cleanup is required.
Implement Stages 0–2 first to establish the aggregate strategy; Stages 3–4 then
reduce executable scaffolding, and Stage 5 removes the independent presentation
cost. Each stage should be reviewable and validated on its own.
