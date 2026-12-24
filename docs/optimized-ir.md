# Shared generic optimization: API, contracts and reuse audit

Stages 0–7, 2026-12-03. This document fixes the contracts for the implementation in
[the staged plan](done/shared-generic-optimization-plan.md). Stage 1 implements the
verified optimization boundary; Stage 2 adds the direct native form and its first
canonicalization pass. Stage 3 adds shared provenance and scalar-read canonicalization.
Stage 4 adds shared simplification and lowering permissions; Stage 5 consumes them in
TypeScript representation and shared target-local passes. Stage 6 preserves canonical
operations through specialization and representation analysis into C/Go.
Stage 7 records the final inspection fixtures, CLI measurements and stability gates.

## Using the API

```ts
import { checkSource, compileTs } from '../src/compiler.ts';
import { optimizeTypedProgram } from '../src/optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from '../src/optimized-ir/verify.ts';
import { printOptimizedProgram } from '../src/optimized-ir/print.ts';
import { lowerOptimizedTs } from '../src/backends/ts/lower.ts';

const program = checkSource('fn plus(x) {!x + 1}\nplus(2)');
const optimized = optimizeTypedProgram(program);
verifyOptimizedProgram(optimized);
console.log(printOptimizedProgram(optimized));
const lowered = lowerOptimizedTs(optimized, { ints: 'exact' });
const compiled = compileTs(program, { optimization: { optimize: false } });
```

`lowered.code` is a program body requiring runtime assembly. `compileTs` produces
the assembled module and preserves the original `program` beside `optimized`.
`lowerTs(program, options)` prepares the boundary automatically; use
`lowerOptimizedTs` when reusing a verified envelope. `compileProgram`,
`compileLibrary`, JavaScript embedding and CLI emission also prepare this boundary.
`compileOptimizedConcreteProgram` accepts a verified envelope plus a target and
specialization roots; `compileConcreteProgram` accepts the original typed body.
The web inspector exposes separate `typed` and `optimized` views, plus linear,
concrete and target views where supported.

The passes run by default everywhere, the CLI and the web playground included. The CLI's
`--optimize` is separate: it asks the target's toolchain to optimize (`-O2` for C).
`{ optimize: false }` disables rewrites, including instance-level recognition,
while retaining cloning, verification and conservative fact construction. It is
passed under `optimization` in compiler/lowerer options. Debug, integer and
suspending policies remain backend options: the envelope is reusable across them.
Evaluate `program` with `executeTypedProgram`/`startTypedProgram` for the original
semantics, or evaluate `optimized.body` for differential observation. Neither
evaluation requires a backend. To migrate a consumer of the old vocabulary,
`expandNativeProgram(optimized.body)` returns an independent deterministic body;
run `verifyTypedProgram` before using it. Linear tooling uses this adapter.

Do not modify `optimized.body`, apply its facts to another graph, or cache facts by
printed IDs. The envelope is frozen at runtime, and `factsOf(optimized)` computes each
fact from the frozen body when it is first read. Rewrites require a fresh
optimization/analysis boundary.

## Program and fact ownership

`optimizeTypedProgram(TypedProgram)` returns a versioned `OptimizedProgram`
with a generic typed semantic body; `factsOf` gives the facts of that exact body. The checked
input remains the reference artifact: no mutation of its graph, binding/origin
tables, constraints, nominal registry, quantifiers, exports, dependencies, or entry
order. Compiler result `program` continues to mean that input; `optimized` is a
separate inspection field. The initial output is an independent immutable clone.

`verifyOptimizedProgram` validates the version, runs typed verification, and checks
that the program is frozen whole. Facts are not part of the program, so it has none to
check: `factsOf` is a function of the body, and a rewritten body has facts of its own.
Unknown is an explicit analysis result that forbids the associated elision. A
rewrite recomputes all facts; there is no incremental cache contract.
Freezing must protect collections as well as ordinary objects; readonly TypeScript
types or `Object.freeze(new Map())` alone do not enforce map immutability.

`printOptimizedProgram` must deterministically print the body and its facts without
depending on object allocation addresses or map insertion accidents. Fresh IDs
must be deterministic. Repeated optimization must not mutate either operand, and
canonicalization must converge rather than oscillate. Analysis tables do not grant
permission to bypass typed ownership, loans, fullness, type-changing flow, branch
joins, unwind, or nominal visibility checks.

The envelope is target-independent. The first version supports debug and release
lowering and both TypeScript integer realizations. Debug observations stay in the
semantic graph; release-only permissions are facts, not erased operations. Any
future policy-dependent optimization must name that policy in the contract and
cache key. Specialization clones/substitutes identities and must recompute facts;
it cannot reuse the generic body's identity-bound maps.

New semantic instructions require typed verifier, printer, evaluator, and all
exhaustive consumers (or a verified deterministic expansion) before production.
Direct native calls retain ordered arguments, `Instance`, result flow, origin,
sharing, detachment, and unwind meanings. Scalar reads are non-consuming copies at
their original sequencing point, with fullness/diagnostic observations. Neither
form implies purity or authorizes delayed reads, argument reordering, arithmetic
reassociation, or unchecked storage operations.

## Observation contract

Differential validation retains both original and transformed programs and runs
each through the typed evaluator with independent deterministic hosts. Compare
values without JSON coercion of bigint, NaN, or negative zero; compare ordered
stdout, input requests, file reads/writes, checked-raise origins, and closure
disposal observations. Compare failure category, message/payload where exposed,
and origin. Instruction count and instruction trace are diagnostic aids rather
than semantic equality requirements. A step-limit failure is a test guard, not a
language trap or an optimization equivalence oracle.

`test/optimized-ir/observations.ts` supplies this synchronous comparison scaffold:
it keeps `original` and `transformed` alongside `before`/`after`, observes all host
callbacks it supplies, uses a fixed RNG seed, and preserves diagnostic origins.
Stage 0 uses `structuredClone` as the no-op transformation and verifies/prints both
graphs. Checked throws, stdout order, scalar examples, returned-lens restoration,
dual closure disposal, and failure observation are exercised. The reference API
has no debug or exact-integer option: its Int arithmetic is 64-bit, whereas default
TS uses checked safe integers. Backend comparisons must stay inside the common
domain or use existing integer-mode-specific oracles. Do not normalize away these
numeric differences.

This scaffold does not yet claim complete runtime coverage: restoration order
needs explicit effectful cleanup witnesses, and laziness/suspension needs paired
`startTypedProgram`/target iterators. Debug fullness, affine leaks, target overflow
traps, and `startProgram` laziness require backend tests. Existing TS readability
and runtime suites retain these responsibilities while stages add focused cases.
Checked throws run language unwinding; traps bypass it. A target `finally` cannot
substitute for that distinction. Results unused by source can still have observable
allocation identity, traps, throws, host I/O, context changes, suspension, disposal,
or restoration. Unknown call effects block removal.

Completion facts initially describe `empty`, an ordered list of obligations, or
`unknown`; executable semantic cleanup remains present. Borrowed arguments finish
in reverse argument order, aggregate children in source order, and returned lenses
defer completion. A reborrow's empty finish does not transfer the source's
restoration ownership. Incoming lenses remain conservative even for scalar focus.

## Reuse audit and implementation dependencies

| Existing functions/data                                                                                         | Decision and boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/storage.ts`: `Storage.own/project/get/put/snapshot/reset`                                              | Reuse backend logical cell/version bookkeeping. `project([])` already preserves identity. Paths are numeric positions in target layouts, not semantic `Step` paths. Adapt record field names, `UNWRAP`, open records, and nominal wrapper visibility explicitly before sharing with generic analysis. Snapshots retain immutable data trees; new cells are not removed by `reset`, so branch-local cell lifetime remains the lowerer's concern.                                                               |
| `backend/imperative/code.ts`: `children`, `refs`, `precedence`, `Code`                                          | Reuse tracked references and structural expression traversal via an adapter. Keep opaque fragments barriers; never parse printed expressions to recover provenance. `same` compares emitted spelling for physical storage and must not become semantic identity.                                                                                                                                                                                                                                              |
| `backend/imperative/statements.ts`: `expressions`, `bodies`, `mapScope`, `visit`                                | Reuse/extract traversal into the TS target adapter. Transparent lists preserve sequencing anchors. `Block.head` is target text; loops/closures lack control/effect contracts. Add structured try/catch and generator/delegation barriers before optimizing such TS scopes. Traversal visits nested bodies even though their control behavior is opaque.                                                                                                                                                       |
| `backend/imperative/locals.ts`: `Locals.reads/rewriteReferences`, `simplify`, `place`                           | Reuse immutable alias/use tracking, dead-local pruning, adjacent definition-to-return/assignment fusion, and common lexical declaration placement. Initializers stay at their original point. Addressed/mutated cells and opaque references stay materialized. Extract a numeric/effect policy or disable folding before TS adoption; `place` currently calls `simplify` unconditionally, with no disable-folding policy. A `pure` flag is a caller promise, not proof of no debug/trap/cleanup observations. |
| `locals.ts`: `integer`, `numeric`, tail snapshot fusion in `simplify`                                           | Keep numeric realization target-specific. `integer` uses `BigInt.asIntN(64)` for addition/subtraction/multiplication, and refuses division folding. `numeric` uses JS number operations, including division. Neither is suitable for checked default TS Int without policy changes. Tail-load fusion's `safe` accepts binary expressions and relies on trusted target nodes; migrated calls/traps/checked arithmetic must carry explicit effect/ordering barriers. No arithmetic regrouping.                  |
| `backend/imperative/writeback.ts`: `lowerWritebacks`                                                            | Keep concrete layout/address comparisons, terminal join adjacency, fallback materialization, and physical assignments here. It is not a generic completion proof. Extract neutral obligation sequencing only if the lens audit identifies a shared independent algorithm; do not force target memory writes into generic IR.                                                                                                                                                                                  |
| `backend/names.ts`: `NameAllocator`, `sourceBinding`; `backend/local-names.ts`: `localNames`                    | Reuse retained source bindings and common provenance. Keep each target's keywords, generated-name reservations, version spelling, and physical layout names in its adapter. Preserve provenance through graph cloning.                                                                                                                                                                                                                                                                                        |
| `linear-ir/lower-linear.ts`: `Held`, `stepAt/partAt`, `shapeOf`, `exchange`, `reaches`, `assemble`, `unbuilt`   | Extract semantic path/shape queries and immutable place-transfer rules when Stage 3 needs them. This already handles tuples, named/open records, wrappers, and partial moves; do not invent another positional generic state model. `exchange` replaces the path persistently and returns its old state. Keep variable creation, destructuring, linear `Var` identities, and output rebuilding in linear lowering.                                                                                            |
| `lower-linear.ts`: `takeHeld/takeFocus`, `putFocus/putParts/putHeld`, `ownersOf/releasedOwners`, `release/lend` | Reuse the direct/bundle/constructor/scope/computed distinction and transfer/order tests. Direct loan aliases write the owner and `release` has no put-back. Computed loans take focus into a backing place and close by replacing it; scopes add cleanup and released owners. `putParts` completes source order. Extract descriptive provenance/completion data, not closures that emit linear code.                                                                                                          |
| `lower-linear.ts`: `call`, `guard/splitOn`, `reach/throwPoint/unwind`, `join/joinPaths/joinPlaces/closeOutcome` | Reuse checked exceptional-edge and ordered-restoration rules/tests. `call` reads lens arguments after argument evaluation and restores in reverse order. Returned lens focus/back defers argument restoration. `guard` forks Raised and Ok states; `throwPoint` performs local unwind and defers outer steps. Joins conservatively drop what any arm lost; normal/raised groups remain distinct. Keep SSA rebinding and linear sum encoding target-specific.                                                  |
| `lower-linear.ts`: `available`, `lambda`, unsupported paths                                                     | Substantive gaps: sharing and tasks are explicitly rejected; `available` rejects early use of storage held by an open loan in a joined lens; refutable lens parameter patterns and real dependency context are unsupported. `lambda` moves outer drops out of put-back functions under single-owner assumptions. These are not safe debug/shared transfer rules without new proofs. Linear IR is not the universal optimization IR.                                                                               |
| C/Go `lower.ts`: borrow handling, lens view/finish, snapshots and branch restoration                            | Extract shared semantic native identity, root/path provenance and ordered completion queries; preserve target backing storage, representation adaptation, flushes, allocation/free/drop, and snapshot normalization. C/Go numeric dispatch and TS `scalarLowering` currently realize natives independently: centralize semantic properties, retain target arithmetic generation.                                                                                                                              |

Stage 3 must extract the identified semantic queries/transfer tests before adding
parallel generic reasoning. Stage 5 must provide an explicit arithmetic/effect
policy and scope model before invoking `Locals.place` for TS. Stage 6 must remove
duplicated semantic recognizers for the adopted subset rather than merely call a
no-op prepass. This audit requires no broad target refactor in Stage 0.

## Reproducible baseline

`bun test/optimized-ir/capture-baseline.ts` records the original and renamed
examples plus generic identity in `test/optimized-ir/baseline/`: raw printed typed
IR and evaluator/metric JSON. The printer captures every retained unit; runtime
and imports are excluded from program metrics by measuring `lowerTs(...).code`.
Both raw and oxfmt-formatted line counts are recorded because they differ.

| Witness       | Formatted lines | Locals | IIFEs | Casts | Result       |
| ------------- | --------------: | -----: | ----: | ----: | ------------ |
| plain         |             104 |     24 |     3 |     8 | `[25, 15]`   |
| plain renamed |             104 |     24 |     3 |     8 | `[25, 15]`   |
| lens          |              68 |     13 |     2 |     8 | `4`          |
| lens renamed  |              73 |     13 |     2 |     8 | `4`          |
| generic       |              20 |      1 |     0 |     0 | `[42, true]` |

Renamed identifiers can change formatter wrapping, which is why later acceptance
uses structural contracts. These snapshots remain historical evidence; do not
regenerate them merely because an optimization improves output. Stage 0 tests
lock the original typed graph and no-op observations. The existing generic
readability test stays structural and now strictly assembles the exact CLI artifact
with copied independent runtime modules and executes emitted JavaScript on Bun
and Node, preserving its real relative import layout.

## Stage 1 API and preparation boundary

`src/optimized-ir/optimized-ir.ts` defines the `laminar-optimized` version 1 envelope.
`optimizeTypedProgram` (also named `prepareProgram`) verifies its typed input,
independently clones the complete DTO graph, constructs identity-bound indexes,
freezes every body/fact object and array, then verifies the result. There are no
semantic rewrites yet. `facts` catalogs all graph object identities, units, blocks
(including empty blocks), and instructions in semantic traversal order. Effects
and completion are explicitly `unknown`; these facts permit no elision. Captures,
loans, cleanup, arm setup/restoration, and unwind data are included in the complete
node catalog, even where they contain no nested instruction block.

The typed semantic vocabulary is plain serializable objects and arrays. Mutable
collection or custom-prototype extensions (Map, Set, Date, etc.) are rejected before
cloning/freezing; no mutable collection is exposed by the envelope. Runtime freezing
is authoritative; the body retains the existing `TypedProgram` DTO type so existing
read-only consumers need no parallel typed vocabulary. `verifyOptimizedProgram`
runs typed verification and recomputes indexes to reject foreign bodies, replaced
nested identities, missing/reordered entries, unsupported fact claims, invalid
versions, or unfrozen graphs. A rewrite must produce a new independently analyzed
and frozen envelope. `printOptimizedProgram` verifies before printing the unchanged
typed body and stable instruction ordinals with their conservative facts.

Public compiler exports include the optimize/prepare, verify, and print functions
and envelope/options types. Existing `lowerTs`, `compileConcreteProgram`, and
`specializeProgram` signatures remain TypedProgram compatibility facades. Their
implementations prepare once and call explicit `lowerOptimizedTs`,
`compileOptimizedConcreteProgram`, and `specializeOptimizedProgram` consumers;
nested concrete-to-specialization calls do not prepare again. Standalone TS,
external-runtime CLI emission, and JavaScript embedding share the TS facade.
`compileProgram`, `compileSource`, and `compileLibrary` prepare before native
specialization; `compileLinear` prepares its semantic body before linear lowering.
Reference checking and evaluation APIs still receive the original typed program.

Compiler results retain their original `program` meaning and expose `optimized`
separately, including the JavaScript embedding's existing executable `program`.
For compiler development/differential tests, pass `{ optimization: { optimize:
false } }` to a compatibility compile API, or `{ optimize: false }` directly to
`prepareProgram`. Disabling passes still clones, freezes, indexes and verifies.
Explicit optimized consumers accept an already prepared envelope and do not run
passes again. Debug/default/exact integer selection remains in backend options;
there is no policy-dependent generic optimization in this version.

The playground adds an Optimized IR view beside Typed, Linear and Concrete IR.
Native inspection uses `onOptimized` to retain that view even if target lowering
fails; the callback receives the exact envelope retained in the compile result.
Historical Stage 0 snapshots remain unchanged. Stage 1 printer fixtures and
boundary/differential tests live in `test/optimized-ir/boundary.test.ts`.

## Stage 2 direct native calls

`src/native-semantics.ts` is the shared classification of runtime natives: category,
whether the operation may raise a checked error, whether it suspends, host I/O, and
whether the optimizer may use the direct form. The initial `directCall` set is arithmetic
(`+ - * / % ~-`), comparison (`== != < > <= >=`), and Boolean (`not assert assertEqual`).
Numeric realization and code generation remain in the backends.

The typed semantic vocabulary gains:

```ts
| (Output & {
      op: 'native';
      instance: Instance;
      args: ValueId[];
      share?: true;
      detached?: true;
      unwind?: UnwindStep[];
  })
```

It means the same language operation as a `global` native plus a `call` of it, with the
argument values already evaluated in source order. It does not imply purity, authorize
moving the call, or become a delayed recipe. The instance fixes the operation and its
dictionary instantiation.

`canonicalizeNativeCalls` (`src/optimized-ir/native.ts`) rewrites `global` + single
same-block `call` pairs when the global's only use is that call, the instance is
`directCall`, the global's type is exactly the instance's own type, and the call is
neither shared nor detached. Other uses keep the first-class global. Instruction use
counting covers nested blocks, block results, captures, and unwind discard values. The
pass copies origin, result flow, arguments, and unwind data, then the envelope recomputes
its index, freezes, and verifies. Re-optimizing an already canonical body is stable.

The verifier runs the same call contract for both forms: ordered arguments and lens
restoration, `needs`, exact checked-unwind presence, arity, and result type. Direct native
calls additionally reject non-native definitions, non-`directCall` operations, and
sharing/detachment. The deterministic printer prints the instance, argument tuple, and
optional policy markers. The reference evaluator builds the native value from the instance
and uses the ordinary invocation path, preserving checked error and trap categories,
restoration, and diagnostic origins.

TypeScript lowering uses one operand-level operation builder (`nativeCall`). A first-class
native wraps that expression in the existing arrow; a direct call passes the actual
argument names, so `add5` emits `checkedInt(x + 2)` rather than a forwarding arrow and
generic instances reference their enclosing `num_T` dictionary parameter. Argument values
are already bound, so multi-use operands are not re-evaluated, and argument order is
unchanged. A checked throw wraps the expression with the existing unwind actions; a trap
bypasses them.

At Stage 2, specialization and linear lowering used the deterministic
`src/optimized-ir/expand.ts` adapter, inserting a fresh `global` native and the
original `call`, then verifying the result. Stage 6 removes that expansion from
specialization: C/Go now consume canonical identity directly. Linear lowering
retains the verified compatibility adapter. Stage 2 tests live in
`test/optimized-ir/native.test.ts`.

## Stage 3 scalar reads and shared provenance

`scalar-read` is a non-consuming scalar snapshot at its instruction, not a recipe
for a later load. It carries a `SlotRef`, the original copy call's `origin` and
output (including shared/owned mode), and `copy`, the original `native/dup`
`Instance`. The instance is semantic compatibility data, not a target dictionary.
The verifier checks the native instance, scalar identity, matching read/write and
result types, lexical visibility, active loan permissions, and fullness. Scalars
come from the central scalar table; generic variables, aggregates, closures,
vectors and opaque nominal wrappers cannot acquire scalar-copy identity through
their representation.

The pass recognizes a same-block direct `acquire` and unadapted `global native/dup`
whose only consumers are that nondetached copy call. Whole-root uses include nested
blocks and unwind discards. It replaces the call at its original sequencing point,
then removes only the now unused acquired reference and global. It does not move
reads across writes, calls, branches or cleanup. An alias through a computed,
scoped, joined, aggregate or unknown lens value keeps the original copy graph;
a direct reborrow into an existing computed/scoped owner may still be read because
that reference does not own its owner's restoration.

A direct lexical loan used solely by scalar reads can also be retired. Its source
must be one direct acquisition, with no computed owners, surviving child loans,
give/focus consumers or other permitted operations. The pass replaces each read's
permission with the parent permission and removes the source acquire, borrow,
normal/exceptional release edges and unit loan entry together. Computed loan
backing and its cleanup remain intact. Every transformed graph is reverified and
its facts recomputed before freezing; bindings, origins and nominal metadata stay
available even when a loan is removed.

`typed-ir/place-semantics.ts` extracts linear lowering's `Shape`, `shapeOf`,
`stepAt`, `partAt` and direct-lens distinction as `PlaceShape`, `placeShape` and
`directLens`. Linear lowering uses the shared queries and retains SSA/storage
transfer emission. Typed verification now uses `placeComponent`, built from those
same semantic record/tuple/wrapper paths. This extraction preserves open record
remainders and `UNWRAP`; it introduces no positional assumption into generic IR.

The instruction index now includes recomputable descriptive effects, escape,
provenance and completion. Scalar reads report mutable-read/debug-fullness effects,
no lens escape, and empty completion. Acquired references/reborrows have empty
completion independently of their source's restoration; a unique nondetached dup
consumer proves that reference does not escape. Other uses stay unknown. Scoped
lenses carry their exact cleanup block as an obligation; aggregates concatenate
known child obligations in source order. Incoming source restoration, unknown
calls, returned lenses, joins, capture retention and recursive summaries stay
unknown. Each nested region, including deferred cleanup and handlers, is analyzed
independently; facts never flow optimistically through a join. These facts grant
no permission to remove executable cleanup. Verification checks embedded body
identities as well as fact contents, rejecting structurally equal foreign blocks.

The evaluator performs the same scalar copy through the existing copy/owned
semantics. TS emits a snapshot local through `rt.scalarRead`, which uses the
existing `getPath` and `checkFull` implementations with the original projection and
empty-place diagnostics; it constructs no lens for a scalar read. Incoming storage
is peeked without ending it. `expandNativeProgram`/`expandNativeUnit` now expand
both canonical forms: a scalar read becomes a deterministic fresh acquire/global/
call sequence with its retained dup instance and sharing mode. Stage 3 used this
boundary for specialization and linear lowering; Stage 6 replaces it for native
compilation, while linear lowering retains the compatibility expansion.

`test/optimized-ir/scalar-read.test.ts` covers original/transformed/expanded
execution, enabled/disabled TS passes in both integer modes and debug settings,
read snapshots around mutation and calls, captures, joins, record projections,
lexical and computed loans, cleanup bodies, checked unwind, incoming restoration
and overflow traps, sharing, non-scalar/opaque/generic counterexamples, malformed
reads, stale facts, ordered aggregate obligations, deterministic optimization and
selected C/Go/TS backend execution. Historical Stage 0 snapshots stay unchanged;
`examples/1-plain-fns.lm.ts` is refreshed from the real CLI.

## Stage 4 simplification and lowering permissions

`optimized-ir/simplify.ts` performs strictly shrinking rewrites. An exact-flow
`widen` is an immutable value alias: its value operands, region results and checked
unwind discards are retargeted without touching place, binding, loan or origin
identities. Portable scalar constants and their explicit discard bindings can disappear
because these values have no allocation identity or disposal observation. Calls,
checked arithmetic, scalar reads, closures, and cleanup are retained even when a
result is discarded. Unknown effects never qualify for deletion. Integer literals outside the common safe
range retain their target-dependent range diagnostics, including in otherwise
unreachable arms.

A same-block literal Bool test may select a literal-only arm and replace the case
with that arm's scope. It keeps the selected block and cleanup. Arms with setup,
restoration, divergence, bindings or a lens result are excluded. In particular,
lens cases retain their joined target/loan protection proof; selecting one target
without rebuilding computed-loan ownership metadata would be invalid. Branches
that always throw remain unchanged rather than requiring a new divergence pass.

`optimized-ir/permissions.ts` indexes explicit semantic place operands and cleanup
steps, excluding storage introductions and type metadata. Each independently bound
root has `releaseCells`, `debugCells`, `releaseDirectPlaces`, and identity-bound
`releaseTerminalMoves`. A backward may-liveness analysis joins alternative branches
and propagates checked-handler observations into the protected body. Incoming
lenses, captures, projections, address taking, permitted aliases, deferred cleanup
and lexical release obligations block invalidation elision. Lexical releases are
currently a whole-root barrier. No optimistic retained-alias or recursion summary
is assumed. Debug observations retain storage and every move's invalidation.

The semantic move always remains in the body and in evaluator execution. The
release permission only allows a backend to omit its physical emptying when no
later normal or checked path can observe that storage. A direct storage permission
also requires every move from the place to be terminal on its own path. TS consumes
these facts instead of its former `placeUsage`/`simpleMoves` heuristics and arbitrary
object-property slot scans. Its tail-loop, continuation and owned-lens machinery
can impose additional representation barriers. Representation choices and broader
local fusion remain Stage 5 work.

Instruction call facts distinguish scalar argument materialization identity from
unknown generic/aggregate preparation. Borrowed argument completion concatenates
known obligations in reverse argument order; aggregate obligations still have their
original source order. Normal completion defers lens-valued results, while the
checked-throw edge completes borrowed arguments before its original ordered unwind
steps. Traps explicitly bypass cleanup. Detached/unknown callees and unproven lens
provenance retain unknown completion. Incoming source restoration is never inferred
empty from an empty reborrow. Debug fullness, disposal and restoration observations
remain separate from release completion. Stage 5 consumes these descriptive facts
to remove only proven-empty TS call wrappers.

The optimizer recomputes all facts after simplification. Verification recomputes
storage and call facts, validates embedded instruction/block identities against the
final body, and rejects forged or stale permissions. The entire envelope and its
facts remain frozen. `test/optimized-ir/permissions.test.ts` covers shrinking
rewrites, retained effectful operations, branching terminal moves, alias/capture/
incoming-lens barriers, debug storage, reverse call completion, checked unwind,
trap bypass, returned-lens deferral, and selected C/Go/TS execution. The actual CLI
plain-function artifact reflects the newly shared terminal-move permission; it
still contains scalar-read helpers and intermediate target locals until Stage 5.

## Stage 5 TypeScript representation and shared target passes

`StorageFacts.releaseTypedPlaces` binds each eligible scalar root to its stable
semantic type. It requires root-only operations, unchanged read/write types and
single-consumer acquisitions used by swaps or calls with proven empty normal
completion. Projections, permitted aliases, retained/deferred lenses, owned roots,
captures and type changes retain erased storage. Terminal-move analysis can now
look past these completed scalar borrows; the ordinary semantic move remains in
the checked graph, and a mutable/addressed root retains its actual cell. Debug
storage and cleanup are unchanged. The verifier recomputes these identity-bound
permissions against the final body.

The TS lowerer uses these permissions for `T | Empty` mutable storage and uses
parameter identities directly when no cell is required. A scalar-read from such
an immutable parameter becomes the parameter expression in release mode. Debug
reads retain `rt.scalarRead` and its fullness diagnostics. Other scalar snapshots
are structural calls at their original sequencing points, so they cannot cross a
write, an earlier call operand or an opaque control/cleanup region.

Root boundary lenses use `rt.ref<R,W>` without a projection for an empty path.
Incoming parameters can retain their typed lens representation rather than an
erased alias cell. A single-consumer root acquire used by a swap may disappear
when completion is proven empty and its old value is discarded or has unit type.
The root becomes an assignment; a borrowed incoming root becomes `.replace`,
which preserves the incoming owner's restoration. Swaps with meaningful old
results retain their runtime implementation. A move from an incoming lens still
calls `rt.move` before checked arithmetic; overflow leaves the lens empty and
never finishes its owner. This behavior is checked through an independently
constructed lens passed to the retained function ABI on Bun and Node.

Call materialization facts now describe scalar lens read types as identity
materializations too. Release calls use those facts to omit self-copy preparation,
and use empty normal/checked completion facts to omit finish/catch wrappers when
there are no unwind obligations. Tail continuation planning consumes the same
facts. Debug materialization/finish observations remain. Incoming/scoped cleanup,
returned-lens deferral, aggregate restoration and unknown completions keep their
existing runtime machinery.

`backend/imperative/fusion.ts` extracts adjacent, single-use local forwarding from
`Locals.simplify`; C and Go use it through their existing statement adapter. TS
uses the same algorithm with an evaluation-order adapter in `syntax.ts`, replacing
the former independent TS fusion loop and `completeReturn` recognizer. The adapter
tracks stable identities and explicit return/assignment/discard destinations.
Supported arithmetic, scalar reads, direct calls, writes, Boolean branches,
checked-unwind try/catch and generator delegation are structural nodes. Generator
calls carry explicit result type arguments because `rt.call` deliberately erases
its callable's return type. Complex closures, dictionary factories and restoration
regions remain opaque migration barriers. TS does not invoke C/Go's numeric
folding: both checked additions and exact-integer wrapping remain explicit, with
no reassociation or literal arithmetic folding.

Both CLI review artifacts meet the output contracts. The plain example has nested
checked additions, direct `if (n < 2)` and no program casts, forwarding arrows,
parameter cells or runtime read lenses. The lens example has one boundary ref,
typed scalar storage, direct writes and no borrowed-call IIFE/catch/self-copy.
`generic.lm.ts` remains unchanged. `test/optimized-ir/stage5-metrics.json` records
program-only observations (including the runtime instance local): the formatted
plain/lens bodies have 30/32 lines, 1/3 locals, no IIFEs and no casts. Reproduce
with `bun test/optimized-ir/capture-stage5.ts`; historical Stage 0 metrics remain
unchanged. Structural assertions, rather than line budgets, define acceptance.

Focused coverage is in `test/optimized-ir/representation.test.ts`, alongside the
existing scalar-read/permission and TS corpus suites. It includes renamed
examples, original/transformed evaluator comparison, passes enabled/disabled,
default/exact integers, debug/release, direct/suspending execution, strict Bun/Node
assembly, old swap values, consumed RHS, snapshots, type changes, deferred lenses,
checked cleanup, unknown aliases, fusion order and move-before-overflow ownership.

## Stage 6 specialization and native adoption

Specialization preserves `native` and `scalar-read` instructions and substitutes
all semantic annotations, native instances, and scalar copy instances alongside
ordinary instructions. It no longer calls `expandNativeUnit`. Native/copy
instances still request their imports and dependencies, so quantifiers, nominal
metadata, export roots and module reporting retain their existing contracts.
Generic facts belong to the original frozen body and never enter specialized
variants. After needs/union/record lowering, enabled passes rerun the shared
scalar/native recognizers: a generic `T` remains unknown until its instance is
provably scalar; aggregate, opaque and unknown copies retain their lens calls.
Disabled passes disable this instance-level canonicalization too.

The last enabled pass there, `moveLastUses` (`src/optimized-ir/last-use.ts`), turns the last shared
read of a place into a `move` and removes the drops that would follow. It runs on instances because
only there is a type known to be counted storage rather than a machine scalar. The move keeps the
read's `shared` mode, so a consumer still treats the storage as held by others too: no backend may
write it on the strength of the move alone. An arm that does not read the place drops it as it ends,
so every path that joins agrees. Owned copies, captured places, places with a loan, reads inside `try`,
and places whose scope gives a lens are left as they were.

A place in `IRUnit.shared`, which read-only lenses are of, is moved from only once each such lens was
consumed by a call that gives data. A read whose value is not used until then is delayed to that use.
The typed verifier checks this from its own state: no lens value or open loan may reach the place, and
what is moved must be `shared`.

The pass also empties a dead place before a self tail call that its drop would otherwise follow, if that
leaves nothing at all after the call. Only copyable values are dropped early, since disposing of one runs
no user code. Wasm does not get new loops from this yet; see the comment at the call of `moveLastUses`.

Representation inference computes fresh value and call annotations for each
specialized instance and each lens topology variant. A scalar read has its
semantic scalar layout and does not invalidate the source or acquire restoration.
A canonical native directly supplies its known member and ordered arguments,
without constructing a callable SSA value or rediscovering a global/call pair.
The independent representation verifier checks the native target, provenance,
argument/result contracts and call coverage against the specialized graph.

Concrete IR preserves scalar reads and adds the verified wrapper/ABI to native
instructions. The wrapper fixes concrete argument/result/error layouts; it does
not introduce a runtime forwarding function. Concrete verification checks every
native target/ABI and every read's output, slot and retained copy instance against
the semantic body. Both operations print directly, including nested cleanup and
checked handlers, and survive JSON round trips. Concrete snapshots now show
native operations and direct recursion reads; the seven stale printer snapshots
from earlier stages are updated here because their representation is directly
affected by this adoption.

C/Go lower scalar reads at their original sequence point from the shared semantic
slot. C materializes the read expression before later effects, retaining or duplicating
String backing according to the output ownership mode; Go uses its
existing storage snapshot/version mechanism, including deferred cleanup edges.
The typed verifier includes scalar reads when independently checking temporary
cleanup dependency protection. Neither backend reconstructs an acquire/dup graph
or ends the source lens. Canonical
natives use the same numeric and checked-error emission as first-class natives,
with no callable operand. `backend/native-call.ts` is the shared native identity
query for canonical operations and verified first-class wrappers, replacing the
repeated backend wrapper/definition recognizers. The shared
`borrowedCompletionOrder` query is used by generic provenance, TS and C/Go;
aggregate children retain source order and returned lenses still defer completion.

Retained target logic has specific representation responsibilities:

| Retained logic                                                  | Reason                                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| C/Go numeric emission and local folding policies                | Native Int/word arithmetic, C undefined-behavior guards and Go operations differ from TS checked/default integers. |
| C sharing/duplication, reference counts, drops and frees        | Heap ownership and allocation are physical; scalar-read does not authorize aggregate copy elision.                 |
| Go lazy aggregate copying and storage snapshots                 | GC ownership, slice backing and deferred expressions require target storage versions.                              |
| Lens backing, ABI adaptation, flushes and restoration callbacks | Thin/scattered/selected lenses and returned ownership depend on concrete layout and target memory.                 |
| First-class/indirect callable provenance and dispatch           | Canonicalization deliberately leaves escaping natives and unknown function values intact.                          |
| Native pure/removable emission classification                   | C/Go target arithmetic and allocation rules differ; generic canonical identity alone is no purity proof.           |

`test/optimized-ir/native-adoption.test.ts` checks end-to-end canonical forms,
substitution-sensitive scalar recognition, disabled passes, independent verification
of forged annotations, original graph immutability and execution parity. Its C/Go
execution compares enabled and disabled generic optimization, including sanitizer
and optimized C builds. Existing scalar-read, native, permission, lens-selector,
module/export and corpus gates cover scoped/incoming/returned restoration,
checked unwinding, first-class values, heap copies and snapshot timing.

## Shared facts and backend decisions

| Shared evidence | TypeScript decision | C/Go decision |
| --- | --- | --- |
| Canonical `native` instance and ordered operands | Emit the operation with the selected numeric dictionary/checks. | Preserve identity through specialization/concrete ABI analysis and emit the target operation directly. |
| Canonical `scalar-read`, scalar type and semantic slot | Snapshot a scalar at its sequence point; a proven immutable release parameter can be read directly. | Derive fresh instance-local representation, then snapshot storage; C retains/duplicates owned String backing. |
| Lens provenance and ordered borrowed completion | Omit only proven-empty release materialization/finish/catch wrappers. | Share native identity and reverse borrowed-argument ordering; keep physical backing, flush and ownership emission. |
| Identity-bound typed/direct storage and terminal-move permissions | Use typed scalar roots and omit unobservable release invalidation. | Do not transplant generic fact maps: concrete storage and layout require fresh representation contracts. |
| Separate debug, checked-throw and trap observations | Retain debug checks and checked unwind; traps bypass cleanup. | Preserve source operation/unwind semantics with target arithmetic and ownership implementation. |

`printOptimizedProgram` prints semantic-order instruction ordinals, call preparation,
normal/checked/trap completion, and storage permissions. Completion blocks and terminal
moves refer to stable printed ordinals rather than addresses or copied objects.
`test/optimized-ir/inspection.test.ts` keeps scalar/native, incoming-lens and checked
handler and scoped-restoration fixtures and compares their optimized views across
TS, C, Go and Wasm.

## Stability and final review artifacts

All 827 accepted corpus witnesses are optimized repeatedly, including three rounds
from an already canonical body. Tests compare the complete bodies (including IDs,
origins, bindings and reporting metadata), printed facts and original graph
immutability. Compatibility expansion is independently verified and idempotent;
collision witnesses require deterministic `#2` IDs with the original operation's
origin. The generic rewrites retain existing IDs and introduce no fresh IDs.

Generic provenance and storage analysis use finite structured traversals, treating
recursive/unknown callees conservatively rather than iterating optimistic summaries.
Dead scalar removal strictly shrinks the instruction graph. It now has an explicit
initial-instruction-count-plus-one wave bound and reports `invalid-optimized-ir`
with a nonconvergence message if exceeded. Specialization retains its `maxInstances`
budget; representation analysis retains `maxVariants`/`maxWorkItems` and its explicit
resource diagnostics. No partial optimistic analysis is accepted on budget failure.

Run `bun test/optimized-ir/capture-stage7.ts` to refresh all three review modules
through the actual external-runtime CLI and capture `stage7-metrics.json`.
The capture independently compares each CLI body with formatted lowerer output,
then excludes the two import lines from metrics. Final plain/lens/generic bodies
have 30/32/20 lines, 1/3/1 locals, zero IIFEs and zero casts. Both checked additions,
the real incoming lens ABI, boundary ref, entry adapters and generic signature remain.
The CLI files were already fresh, so regeneration leaves their bytes unchanged.
Historical Stage 0 and Stage 5 measurements are preserved.

Final validation also connects the existing linear JS host's input callback and
shared temporary file fixture setup to the linear corpus harness. The six input/file
cases previously reported as harness failures now execute, including Unicode,
end-of-input and byte output; the coverage ratchet removes their obsolete unsupported
entries. Shared reads on the linear backend, random, key input and heap size remain explicit support
boundaries, rather than extensions required by generic optimization.

Complex/scoped/returned lenses, retained aliases, generic or opaque copies,
type-changing roots, debug cleanup, target ownership and target numeric policies
retain the conservative boundaries recorded above. No universal lens elimination,
new inlining, broad constant folding or runtime tree-shaking is claimed.
