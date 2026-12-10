# Shared generic optimization before backend lowering

Status: complete, 2026-12-03. Stages 0–7 are complete.
The shared optimizer canonicalizes supported scalar natives and scalar
copy reads; TypeScript lowers them without forwarding values or read lenses.
C/Go preserve both canonical forms through specialization and concrete lowering.

Supersedes [TypeScript readability: native operations and simple lenses](ts-output-readability-followup-plan.md).
Builds on [Readable TypeScript output](ts-output-readability-plan.md),
[compiler output readability](../plans/compiler-output-readability.md), and
[shared imperative backend core](../plans/shared-backend-core.md).

## Objective

Resolve target-independent operations and prove unnecessary work absent before
backends choose a representation. TypeScript should receive scalar reads, known
native invocations, and explicit facts about storage and restoration, rather than
discovering them after constructing runtime lenses and forwarding functions.
C and Go consume the same generic optimization stage before specialization.

Preserve the checked `TypedProgram` as the language-level reference and inspection
artifact. Introduce a separate, verified `OptimizedProgram` contract whose semantic
body remains generic. Reuse existing backend infrastructure where its assumptions
fit, and extract shared analyses where the current lowerers duplicate them.

Success includes both readable output and less duplicated compiler reasoning. A
TypeScript-only optimization wrapper around the existing lowerer is insufficient.

## Current architecture and relevant prior work

The relevant paths today are:

```text
checkSource / checkProgram → verified TypedProgram
  ├→ executeTypedProgram / startTypedProgram
  ├→ lowerTs → TypeScript or embedded JavaScript
  ├→ specializeProgram → representation analysis → ConcreteProgram → C / Go
  └→ lowerLinearProgram → LinearProgram → linear / JavaScript tooling (pure mode)
```

`src/compiler.ts` calls `lowerTs` directly. The CLI's external-runtime emission and
`src/backends/ts/javascript.ts` also call it directly. Native compilation enters
through `src/compiler-core.ts` and `compileConcreteProgram`. All supported entry
paths need deliberate integration; updating only `compileTs` would leave bypasses.

`CompiledProgram` in `src/backends/ts/javascript.ts` is the executable interface
containing `main` and `startProgram`, not an IR stage. Keep that name and API intact.

Existing work to reuse:

| Component                                        | Existing capability                                                                                                       | Integration decision                                                                                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `backend/storage.ts`                             | Generic logical cells, views, projection, snapshots, and replacement.                                                     | Reuse for backend storage where suitable; adapt semantic `Step` paths explicitly. Do not pretend its positional paths already handle generic records and wrappers. |
| `backend/imperative/{code,statements,locals}.ts` | Tracked references, structured expressions/control flow, local pruning, fusion, and declaration placement shared by C/Go. | Extract reusable traversal/local algorithms or provide a TS adapter after auditing effects. Avoid a second expanding TS-only local optimizer.                      |
| `backend/imperative/writeback.ts`                | Shared terminal write-back planning.                                                                                      | Keep concrete write-back there; share neutral completion sequencing if it can be separated cleanly.                                                                |
| `backend/names.ts`, `backend/local-names.ts`     | Source bindings and common naming support.                                                                                | Continue sharing provenance; keep target reservations/spelling separate.                                                                                           |
| C/Go `lower.ts`                                  | Symbolic lens views, direct native handling, snapshots, finish actions.                                                   | Extract semantic queries and ordered completion data; retain concrete adaptation, allocation, and ownership emission in backends.                                  |
| `linear-ir/lower-linear.ts`                      | Generic place state and symbolic lenses, with mutation becoming new bindings.                                             | Audit its transfer rules and exception-state handling first. Extract reusable logic or tests; do not independently rediscover the same rules.                      |

The linear path currently rejects dual mode (`compileLinear`), so adopting it as
the universal optimization IR would require a broader language-support project.
Do not make that a prerequisite. Document reusable pieces and substantive gaps
before adding new analysis implementations.

The imperative local passes are also not immediately universal: their integer
folding assumes wrapping arithmetic, and target loops/closures use opaque scopes.
TypeScript has checked default integers, debug checks, checked exceptions, and
generator delegation. Reuse requires explicit semantic policies and barriers.

## Proposed pipeline and ownership

```text
checked source
  → TypedProgram                         original, immutable reference
  → optimizeTypedProgram
      canonicalize known operations
      analyze effects, places, lenses, and completions
      apply proven generic rewrites
      verify and recompute affected facts
  → OptimizedProgram                     generic semantic body + bound facts
      ├→ lower optimized TS → target tree → shared/adapted local passes → print
      └→ specialize optimized body
           → SpecializedProgram → representation analysis → ConcreteProgram
           → C / Go lowering → existing shared imperative passes → print
```

Generic optimization owns semantic facts and canonicalization. Specialization owns
instantiation and representation discovery. Backends own physical storage, runtime
objects, dictionaries, ABI adaptation, numeric implementation, and target syntax.
Target simplification still matters, since target lowering can introduce new locals
and branches, but it should not have to reconstruct language-level provenance.

The reference evaluator continues to receive the original program by default.
Optimization must not mutate it, its origin tables, or shared nominal metadata.
Compiler results retain their existing `program` field meaning; expose `optimized`
separately when needed for inspection and tests.

## OptimizedProgram contract

Start with an envelope around the existing typed instruction vocabulary. Establish
verification and integration before introducing new semantic operations. Suggested
location: `src/optimized-ir/`, with types, analysis, optimization, verification, and
printing separated rather than one large optimizer closure.

Conceptual API, with exact names settled during implementation:

```ts
optimizeTypedProgram(input: TypedProgram): OptimizedProgram;
verifyOptimizedProgram(input: OptimizedProgram): void;
printOptimizedProgram(input: OptimizedProgram): string;
```

An `OptimizedProgram` contains a transformed `TypedProgram` semantic body, facts
bound to that exact body, and a format/version discriminator. It guarantees:

- the body passes typed-IR verification, including ownership, loans, fullness,
  read/write flow types, branch joins, checked unwinding, and nominal visibility;
- known native operations in the supported canonicalization set are explicit;
- fact tables refer to existing identities and the final transformed graph;
- unknown facts remain explicit and prevent the corresponding optimization;
- source origins, binding identities, quantifiers, constraints, entry ordering,
  dependencies, and export signatures retain their meanings;
- runtime diagnostics and cleanup order are preserved, not inferred away merely
  because an output is unused.

Do not use the envelope as an unchecked assertion that arbitrary input is optimized.
Use immutable output and identity-bound analysis tables; reject foreign or stale
tables. Any graph rewrite invalidates dependent facts. Recompute initially rather
than introducing an incremental invalidation framework prematurely.

The first version is independent of backend debug settings and numeric realization.
Keep operations needed by debug execution and attach proofs permitting release-only
elision. It must not erase a debug observation and then claim the result supports
debug compilation. If later optimizations require policies, include them explicitly
in the contract and cache identity; do not silently reuse output across policies.

### Semantic operations, introduced only when needed

Use existing `Instance` and `SemanticFlow` information; do not bake TS helper names,
`Lens<R,W>`, concrete layouts, or numeric dictionaries into generic IR.

Add optimizer-produced forms to the shared typed semantic vocabulary when the
existing forms cannot express a useful canonical operation. This lets the typed
verifier and evaluator validate transformed programs without a second evaluator.
The frontend need not emit these forms. Update all exhaustive consumers before
enabling their production.

The initial candidates are:

| Form                     | Meaning and obligations                                                                                                                                                                                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direct native invocation | `Instance`, ordered value arguments, result flow, applicable share/detached semantics, and unwind information. Same language operation as the original global/call pair. It does not imply purity or authorize argument reordering. Initially canonicalize only supported nondetached scalar natives. |
| Scalar place read        | A non-consuming read of a verified scalar place at this instruction's sequencing point, with its type and required diagnostic observations. Replaces only a proven scalar-copy borrow pattern. It does not become a delayed recipe across writes or calls.                                            |

Specify each form in IR documentation, verification, printing, and evaluator
execution before its optimizer pass lands. Prefer calling the existing native
semantic implementation from the evaluator; retain a test that evaluates the
original graph, which still uses the old forms, against the transformed graph.

For every other typed-IR consumer, either implement the semantic form or use a
deterministic expansion into the original vocabulary. Expansion must reconstruct
valid loans, cleanup, origins, and unwind state and pass verification; test it as
an explicit compatibility adapter. Do not add unreachable default cases or silently
skip operations in specialization, linear lowering, or inspection tools.

Do not add unchecked `read`, `store`, or `move-without-invalidation` instructions
just to make a target pretty. Terminal-move elision can initially be a lowering
permission attached to an ordinary semantic move.

## Shared analyses and conservative rules

Analyses use value/place/loan identities and semantic paths, never generated names
or printed target text. Index definitions and uses once; include nested blocks,
cleanup blocks, arm setup/restoration, captures, and exceptional edges.

### Effects and native semantics

Classify observations separately: mutable reads/writes, copy/allocation identity,
checked throws, traps, host I/O, suspension, context changes, restoration, disposal,
and debug observations. Unknown callees conservatively have applicable unknown
effects. A result-unused operation is removable only when all relevant observations
are absent. A scalar addition can trap; a scalar copy need not allocate.

Centralize native semantic classification instead of adding another unrelated list
next to `scalars.ts`, C/Go native dispatch, and linear native dispatch. Share semantic
properties; leave numeric evaluation/code generation under the selected integer
semantics. No arithmetic reassociation or broad constant folding in this project.

### Places, loans, and lens provenance

Track place type/state versions, reads, writes, invalidations, captures, escapes,
and liveness on normal and exceptional paths. A completed local borrow does not
make a place permanently escaping. Unknown retained aliases do block elision.
At joins, merge facts conservatively; analyze recursive summaries to a fixed point
or use unknown, never optimistic assumptions about recursion or higher-order calls.

Track lenses as root/path plus restoration ownership and ordered completion data.
Distinguish a root reference, reborrow, aggregate, scoped `aslens`, incoming lens,
and returned/unknown lens. In particular:

- a reborrow may have empty completion while its source still owns restoration;
- a scalar focus can have effectful restoration;
- borrowed call arguments complete in reverse argument order;
- aggregate children complete in source order;
- a returned lens can defer completion beyond the call;
- checked throws unwind language cleanup; traps bypass it according to the existing
  semantics; target `finally` is not an interchangeable implementation;
- debug fullness/disposal observations can remain even when release completion is
  empty.

Initially keep completion facts descriptive (`empty`, known ordered obligations,
or unknown). Preserve existing executable cleanup in the semantic body. A backend
may omit a wrapper only after accounting for every obligation on that edge.

### Type-dependent facts

Prove scalar-copy identity only for types whose language representation permits it.
An unconstrained generic `T` is not scalar. Preserve sharing versus owned-copy
semantics, vectors, closures, opaque nominals, partial records, and type-changing
flows. Specialization can discover additional facts after instantiation; rerun
appropriate analysis there instead of treating generic facts as complete.

Definition roots depend on entry/export selection. Preserve all units initially;
do not prune library definitions based only on the program entry. Nominal registries,
constructor schemes, and reporting metadata are semantic resources, not dead
declarations merely because no direct call references them.

## Worked acceptance examples

Retain the earlier plan's measured baseline as historical evidence and remeasure at
implementation start. On 2026-12-02 the default release program bodies had 104 lines,
24 locals, 3 IIFEs, and 8 casts for `1-plain-fns.lm`; the little lens example had
68 lines, 13 locals, 2 IIFEs, and 8 casts. Exclude runtime bodies and imports from
program metrics. Use structural assertions, not universal line budgets.

For `1-plain-fns.lm`, optimized generic IR should express native arithmetic and
non-consuming scalar reads, with no lens graph for `!n`. Final release TS core:

```ts
function add5(x: number): number {
    return checkedInt(checkedInt(x + 2) + 3);
}
function width(): number {
    return 20;
}
function fib(n: number): number {
    if (n < 2) return 1;
    else return checkedInt(fib(checkedInt(n - 1)) + n);
}
```

Keep both additions checked. The source recurrence is `fib(!n - 1) + n`; its entry
result is `[25, 15]`, not a conventional Fibonacci computation. Keep all normal
entry adapters. No runtime lens, arithmetic forwarding function, erased parameter
cell, cast, or cleanup IIFE should remain in this release program body.

For `2-little-lens.lm`, keep the real lens ABI and preserve mutation sequencing:

```ts
function inc(x: Lens<number, number>): null {
    const value = rt.move(x);
    x.replace(checkedInt(value + 1));
    return null;
}
function program(): number {
    let x: number | Empty = 2;
    x = 3;
    inc(
        rt.ref<number, number>(
            () => x,
            (value) => {
                x = value;
            },
        ),
    );
    return x as number;
}
```

Spelling and typed-cell alternatives are acceptable. One cast at a callback boundary
is acceptable when TS cannot express the verified post-call state. The release
program should have one actual boundary lens, no projection/reborrow objects for
empty paths, no forwarding native arrow, and no borrowed-call IIFE/catch/self-copy.
Its result is `4`; exact mode uses bigint equivalents. Do not inline `inc` or alter
its public signature to achieve this result.

`rt.move` empties the argument before checked arithmetic. On overflow it must stay
empty with no incoming restoration executed. Replacing the write with `rt.swap(x,
...)` would finish the incoming lens and is incorrect. The optimizer proves the
internal reborrow completion empty; it does not declare incoming restoration empty.

## Implementation and landing stages

### Stage 0: baseline, reuse audit, and contracts

Create focused optimized-IR tests and capture the two source examples plus renamed
witnesses. Record raw IR, generated program metrics, and evaluator results. Preserve
the generic example as a readability regression.

Audit the shared storage/local passes and linear lowering transfer rules. Record
which functions will be reused, extracted, or kept target-specific, with reasons.
Inspect shared numeric folding and exception/suspension boundaries before making
TypeScript consume any existing pass. This is a concrete implementation dependency,
not a requirement for a separate architecture document or broad refactor.

Write the OptimizedProgram and observation contracts, including debug and exact
integers, before adding transformations. Add original-versus-transformed execution
helpers that retain both programs and compare outputs/effects/errors.

Exit: reproducible baseline, an explicit reuse map, and passing no-op differential
tests. No output improvement is required yet.

Completed 2026-12-02. Contracts and the concrete function-level reuse audit are in
[optimized IR](../optimized-ir.md). `test/optimized-ir/` retains original/renamed
plain-function and little-lens witnesses, generic identity, raw typed-IR snapshots,
raw/formatted program metrics, and original-versus-independent-clone evaluator
observations. The formatted baseline reproduces 104/68 lines, 24/13 locals, 3/2
IIFEs, and 8/8 casts; results remain `[25, 15]` and `4`. Historical snapshots are
reproducible with `bun test/optimized-ir/capture-baseline.ts`.

Validation: `bun test test/optimized-ir test/ts/readability.test.ts` passed 25 tests
and 322 assertions, including the repaired exact external-runtime artifact assembly
and Bun/Node execution check. CLI emission for both examples matched their existing
`examples/*.lm.ts` artifacts byte for byte. Targeted oxfmt checks and
`git diff --check` passed. Repository `tsc --noEmit` was run and reports 14 existing
TS2304 errors for missing `scalarError` imports in `examples/errors.lm.ts` (lines
1128, 1206), `guess-my-number.lm.ts` (89, 157), `mandelbrot-pure.lm.ts` (26, 30,
200, 256, 289), and `mandelbrot.lm.ts` (26, 30, 200, 276, 309). No generated
artifacts were excluded to conceal that failure. The checked exact-artifact
assembly itself passes strict tsc with normal type erasure before JS execution.

### Stage 1: verified no-op optimization boundary

Implement the envelope, deterministic printer, indexing/walk utilities, and verifier.
Initially return a structurally independent, semantically identical typed program.
Bind facts to immutable output and test stale/foreign metadata rejection. Preserve
source and module metadata; repeated optimization must not mutate input.

Route TS standalone, external-runtime CLI, JavaScript embedding, and native/library
compilation through a single preparation boundary. Keep compatibility facades for
existing public APIs accepting TypedProgram; internal lowerers should have explicit
optimized inputs rather than ambiguously optimizing an already optimized program.
Avoid duplicate passes on nested compile calls.

Keep reference execution on original TypedProgram. Add optimized IR to inspection
without replacing the existing typed/concrete views. Allow pass disablement for
compiler development and differential tests; it need not become a user CLI option.

Exit: existing output and runtime behavior remain unchanged across all entry paths.

Completed 2026-12-02. `src/optimized-ir/` now supplies the versioned envelope,
independent immutable DTO clone, complete identity index, semantic instruction/block
walks, conservative unknown facts, verifier and deterministic printer. Verification
rejects stale/foreign body and nested-node indexes, fabricated permissions, mutable
output and unsupported versions; plain DTO validation rejects mutable collection
extensions. The checked input and all retained source/module/nominal metadata stay
independent and unchanged across repeated optimization.

`prepareProgram` is the common boundary behind the existing TypedProgram facades.
TS standalone, CLI external runtime and JavaScript embedding reach explicit
`lowerOptimizedTs`; concrete/native/library compilation reaches explicit optimized
concrete and specialization consumers without preparing again. Direct specialization
and linear compilation also prepare their input. Compile results expose `optimized`
separately from their existing `program`. Compiler-development pass disablement
retains cloning/indexing/verification. Reference checking/evaluation is unchanged.
The playground retains Typed, Linear and Concrete views and adds Optimized IR,
including native preparation output when target lowering fails. API details are in
[optimized IR](../optimized-ir.md).

Validation evidence: `bun test test/ts` passed all 134 tests and 12,667
assertions, including all 968 synchronous corpus witnesses in both integer modes
on Bun/Node, debug checks, suspension and CLI paths. The focused
optimized-IR/inspection run passed 38 tests and
244 assertions, including default/exact, debug/release, enabled/disabled passes,
module identities and nominal metadata, semantic observation comparisons, rejection
checks and a printer snapshot. Both baseline example CLI artifacts remain byte for
byte identical. Existing specialization/concrete/readability/baseline checks passed
179 tests and 690 assertions. Native/Go module and host gates passed 54 tests and
400 assertions, including C ASan/UBSan and TS module execution on Bun/Node in both
integer modes. A final specialization/concrete/host/inspection/module/linear run
passed 224 tests and 651 assertions (three optional execution skips). Targeted
formatting and `git diff --check` passed.

Reproduction commands for the focused execution evidence:

```sh
bun test test/optimized-ir test/web-inspect.test.ts
LAMINAR_EXEC=1 LAMINAR_BACKENDS=native,go,ts GOFLAGS=-p=1 GOMAXPROCS=2 TMPDIR=/private/tmp bun test test/module-backends.test.ts test/host-exports.test.ts -t '^(native|go|compiled module|TypeScript|runs a native C host)'
```

The broader core/compiler/module/host/linear/inspection run had 284 passing tests,
74 skips and one existing CLI assertion failure: `test/compiler.test.ts:113` expects
an unknown-target list without `ts`, while the unchanged CLI includes it. Repository
type checking still reports exactly the 14 pre-existing `scalarError` errors listed
under Stage 0, with no new diagnostics. A wider optional host run reached an
Emscripten cache-permission failure; compiling an independent trivial C file with
`emcc` reproduces inability to create a lock under Homebrew's
`emscripten/6.0.5/libexec/cache/symbol_lists`. Native C and Go checks are unaffected.

### Stage 2: shared native semantics and direct invocation

Introduce the native semantic classification and direct-native form, initially for
nondetached arithmetic/comparison/Boolean calls with known instances. Follow immutable
aliases only when identity and dictionary instantiation are preserved. Keep a global
function value if other uses require it. Preserve original argument evaluation order,
unwind data, origin, and sharing semantics.

Update verifier, printer, evaluator, specialization/linear consumers or their verified
adapters before enabling the rewrite. Teach TS scalar lowering to build expressions
from operands directly; first-class wrappers use the same operation builder. Ensure
multi-use operands are evaluated once. C/Go retain native numeric implementations
but consume the canonical operation identity through specialization.

Exit: `add5` has no forwarding arrows; cross-backend tests exercise the same generic
rewrite. Cover generic dictionaries, first-class natives, aliases, overflow,
division/remainder errors, Float edge cases, unsigned wrapping, and effectful operands.

Completed 2026-12-02. `src/native-semantics.ts` classifies every runtime native and marks
the initial direct-call set: nondetached arithmetic, comparison, and Boolean operations.
`typed-ir` gains a `native` instruction carrying the instance, ordered argument values,
result flow, origin, optional sharing/detachment, and unwind data. The optimizer rewrites a
`global` native and the single same-block `call` that consumes it into this form; a
first-class or aliased use, multiple uses, a detached/shared call, or an adapted/widened
global keeps the original pair. Argument values were already read, so the rewrite changes
neither order nor once-evaluation, and it preserves checked unwind steps. Facts are
recomputed and the graph re-frozen and verified after the pass.

`scalarLowering` now has one operand-level operation builder; a first-class native wraps it
and a direct `native` emits it with the actual argument names. Generic instances therefore
reference the enclosing `num_T` dictionary parameter directly. The typed verifier shares
the call contract for both forms, rejecting non-native definitions, unsupported operations,
sharing/detachment, wrong arity, type/origin mismatches, and stale unwind data. The printer
and reference evaluator execute the same operation as the original global/call pair.

Specialization and linear lowering still speak the original vocabulary. They expand
`native` through `src/optimized-ir/expand.ts`: a fresh `global` with the original instance
and a `call` with the preserved arguments and unwind steps, which is verified like any
other graph. This is the retained compatibility boundary for Stage 6, not an assertion
that C/Go have adopted the canonical identity. The same optimized generic body feeds TS
directly and C/Go through specialization.

Validation: `test/optimized-ir/native.test.ts` covers the structural rewrite, generic
dictionary scope, first-class/aliased natives, checked division/remainder/assertion errors,
safe-Int overflow traps, Float `Infinity`/`NaN`, U8 wrapping, effectful operand order and
once-evaluation, malformed direct-call rejection, verified expansion, and selected-backend
execution. `bun test test/optimized-ir test/ts/readability.test.ts` passed 56 tests and 524
assertions; specialization/concrete/representation/linear tests passed 499 tests and 1240
assertions; the TypeScript backend suite passed its existing corpus. `examples/*.lm.ts`
artifacts were regenerated and the CLI emission tests remain byte-identical. `add5` now
lowers as two `checkedInt` expressions with no forwarding arrows; additional local fusion
remains Stage 4/5 work.

### Stage 3: shared provenance and scalar-read canonicalization

Extract reusable place/lens transfer logic from existing implementations where it
fits. Add conservative effect, escape, and completion analyses with explicit unknown
states. Include exceptional paths and cleanup bodies from the start; restrict the
first rewrites to straight-line or independently proven regions.

Recognize acquire/borrow/dup chains whose scalar focus, ownership, and completion are
fully known. Replace the copy with a scalar-read operation at the original call point.
Remove the obsolete graph only after proving no remaining users or cleanup references;
update loan metadata atomically. Preserve debug fullness checks and diagnostic origins.

Exit: `!n` in `fib` no longer needs a semantic runtime-lens construction. Test read
snapshots around writes and calls, captures, branch joins, scoped restoration,
non-scalar copy counterexamples, opaque types, and dual-mode shared/owned values.

Completed 2026-12-02. `scalar-read` now represents a verified non-consuming
scalar snapshot at the original dup call, retaining output ownership, source origin
and the native instance for deterministic compatibility expansion. Same-block
single-consumer direct references and scalar dup calls lose their obsolete lens
and function values. Read-only direct lexical loans retire atomically with their
permissions, normal/checked-unwind releases and unit metadata; computed owners,
scoped cleanup, incoming restoration and unknown lens graphs remain conservative.
`fib` and its renamed witness contain two scalar reads and no acquire instructions.

`typed-ir/place-semantics.ts` extracts semantic shape/path queries and the direct
lens distinction from linear lowering. Both linear lowering and typed verification
consume these shared queries. The optimized instruction index now describes
reference/reborrow/scoped/aggregate provenance, ordered known completion
obligations, scalar-read effects, and proven nonescaping dup references, retaining
explicit unknown facts for joins, captures, calls and unproven restoration. Nested
cleanup and exceptional regions are included without optimistic cross-region facts.
Fact verification checks embedded body identities and recomputes the facts.

The typed verifier, printer, evaluator and TS lowerer implement scalar reads;
`rt.scalarRead` shares existing projection/fullness diagnostics and snapshots the
value without a runtime lens. The compatibility expander reconstructs verified
acquire/global/dup calls for specialization and linear consumers. The original
checked program remains unchanged and executable. More precise permissions and
representation/local simplification remain Stages 4–6. Details and conservative
boundaries are recorded in [optimized IR](../optimized-ir.md).

Validation: `bun test test/optimized-ir test/web-inspect.test.ts
test/ts/readability.test.ts` passed 87 tests, 739 assertions and two snapshots.
The new scalar-read suite covers original/transformed/expanded evaluation and
both TS integer/debug modes with passes enabled/disabled, including deferred
cleanup, nested loan retirement, permissions retained by writing loans, malformed
reads, snapshots after intervening mutation and incoming-restoration overflow.
The full `bun test test/ts` run passed 134 tests and 12,669 assertions, including
all 968 synchronous corpus witnesses on Bun/Node in both integer modes.

The typed verification/printing, specialization, concrete, representation and
linear suites passed 774 tests, 101,373 assertions and 167 snapshots. Selected
native C, Go and TS execution of the scalar-read suite passed 24 tests and 168
assertions; it includes C ASan/UBSan and optimized builds, Go execution, and strict
TS execution on Bun/Node for the plain example, mutation/call snapshots, scoped
restoration and computed aliases. The final repository `tsc --noEmit`, targeted
oxfmt checks and `git diff --check` all pass. CLI freshness tests validate the
refreshed plain-function artifact and unchanged little-lens artifact.

Reproduction for the selected execution gate:

```sh
LAMINAR_EXEC=1 LAMINAR_BACKENDS=native,go,ts GOFLAGS=-p=1 GOMAXPROCS=2 TMPDIR=/private/tmp bun test test/optimized-ir/scalar-read.test.ts
```

C/Go still receive scalar reads through verified expansion, and unknown effects,
escapes and restoration stay explicit. Native canonical-form adoption and more
precise liveness/completion permissions remain assigned to the later stages.

### Stage 4: generic simplification and lowering permissions

Add effect-aware dead-value and immutable-alias cleanup, conservative branch
simplification, and path-sensitive liveness for terminal moves. Do not delete a
move's semantic invalidation; record when release storage emission can omit it.
Do not remove cleanup solely because its result is unused.

Derive call preparation/completion facts: scalar materialization identity, ordered
normal/checked-throw obligations, returned-lens deferral, and debug observations.
Leave unknown incoming restoration conservative. Recompute analysis after rewrites.

Exit: semantic decisions formerly encoded by TS `placeUsage`/`simpleMoves` come from
shared analysis; negative tests prove aliases, captures, debug observations, and
restoration prevent unsafe permissions. Both normal and checked exceptional edges
are represented; traps cannot accidentally acquire cleanup.

Completed 2026-12-02. `optimized-ir/simplify.ts` removes exact-flow immutable
widen aliases and observation-free portable scalar constant/discard pairs. Literal
Bool cases simplify only when arm setup/restoration, divergent control flow and
lens-valued loan protection remain unaffected. Native calls, scalar diagnostic
reads, allocation/disposal and cleanup remain conservative. Literals requiring a
target-dependent range diagnostic remain present. Alias cleanup precedes native
and scalar-read recognition, so exposed operations are canonical in the same pass.

`optimized-ir/permissions.ts` now owns explicit place indexing and backward
structured liveness across alternatives and checked handlers. Identity-bound
release terminal-move and direct-storage permissions leave the semantic moves
unchanged. Captures, incoming lenses, projected/permitted aliases, deferred cleanup
and lexical releases prevent unsafe permissions; debug storage stays separate.
TS consumes these facts, replacing its `placeUsage`/`simpleMoves` heuristics and
arbitrary object-property slot scans. Tail, continuation and owned-lens emission
retain their additional target barriers.

Call facts describe scalar materialization identity, reverse borrowed-argument
completion with source-ordered aggregate children, normal returned-lens deferral,
checked completion before exact unwind steps, separate debug observations and
trap bypass. Detached calls, unknown incoming restoration, generic materialization
and unproven lens provenance stay unknown. Fact verification recomputes both call
and storage facts against final body identities after every rewrite. Wrapper
removal and broader representation/local optimization remain Stage 5 work.

The plain-function CLI artifact now uses the shared permission for `fib`'s terminal
move. Two linear inspection snapshots reflect literal-branch simplification, and
representation-join tests use a bound Bool so they still exercise an actual generic
join. Details and the retained boundaries are in [optimized IR](../optimized-ir.md).

Validation: `bun test test/optimized-ir test/web-inspect.test.ts
 test/ts/readability.test.ts` passed 99 tests, 812 assertions and two snapshots.
The full `bun test test/ts` run passed 134 tests and 12,669 assertions, including
all 968 synchronous corpus witnesses on Bun/Node in both integer modes. The typed
verification/printing, specialization, concrete, representation and linear suites
passed 881 tests, 100,554 assertions and 179 snapshots. The selected native C,
Go and TS permission suite passed 12 tests and 73 assertions, including C
ASan/UBSan and optimized builds plus strict TS execution on Bun/Node:

```sh
LAMINAR_EXEC=1 LAMINAR_BACKENDS=native,go,ts GOFLAGS=-p=1 GOMAXPROCS=2 TMPDIR=/private/tmp bun test test/optimized-ir/permissions.test.ts
```

Repository `tsc --noEmit`, targeted formatter checks and `git diff --check`
pass, as does typechecking an isolated archive of the exact committed tree. An
independent transient linear-IR `try` edit temporarily caused exhaustiveness
errors during validation; it was no longer present at final verification and was
not included in this stage. An additional full linear-corpus audit exposes seven existing
`getInput` host/coverage-ratchet failures; identical missing-host behavior is
reproducible with optimization explicitly disabled. That host-harness work remains
outside this stage. The relevant 16 shared-IR suites above pass without changing
that unrelated runtime behavior.

### Stage 5: TypeScript representation and shared target passes

Have TS consume the optimized forms/facts instead of independently traversing
arbitrary objects to infer place usage. Allocate typed locals or parameters where
proven safe; retain erased storage for type changes and unknown states. Emit runtime
lenses only at actual ABI/escape boundaries. Lower known root assignment directly
when old-value semantics and completion permit it.

Use call facts to omit identity materialization, empty finish, and empty catch
wrappers. Preserve `inc`'s move-before-trap order and the caller's restoration
ownership. Keep real cleanup visible for complex lenses, owned captures, exceptions,
and tasks.

Adapt/extract the existing imperative local algorithms identified in Stage 0. Keep
numeric folding disabled or policy-correct for TS. Represent migrated call/read/write
and completion constructs structurally, with explicit return/assign/discard destinations;
add try/catch and generator nodes where needed. Do not translate to printed text and
back or maintain a second parallel optimizer for the same supported constructs.
Opaque migration barriers remain valid for unsupported complex paths.

Exit: both examples meet the output contracts; generic remains clean; debug and
suspending modes remain correct. Remove superseded TS-only semantic heuristics once
their shared replacements are active, rather than leaving competing sources of truth.

Completed 2026-12-02. TypeScript consumes identity-bound typed scalar storage,
terminal-move, materialization and completion facts. Both release examples meet
their structural contracts: the plain functions have nested checked arithmetic,
direct scalar parameter reads and a direct Boolean branch; the lens example keeps
one actual boundary ref and the real incoming lens ABI, uses direct scalar root
assignments and incoming `.replace`, and has no borrowed-call wrapper or self-copy.
Debug observations and meaningful old swap results remain executable.

The shared imperative adjacent-local fusion algorithm now lives in
`backend/imperative/fusion.ts` and is consumed by C/Go and the TS structural adapter.
The old independent TS fusion loop and `completeReturn` recognizer are removed.
Supported calls, reads, assignments, branches, checked-unwind try/catch and generator
delegation are structural; unsupported cleanup/closure regions stay opaque.
TypeScript numeric folding is disabled. More details and the explicit retained
boundaries are in [optimized IR](../optimized-ir.md).

The actual CLI plain/lens artifacts are refreshed. Program-only formatted metrics
are recorded in `test/optimized-ir/stage5-metrics.json`: 30/32 lines, 1/3 locals,
zero IIFEs and zero casts. The generic artifact remains unchanged. New regressions
cover renamed forms, all TS integer/debug/suspending and pass modes, stale facts,
old swap values, snapshots, type changes, checked cleanup, deferred restoration,
ordering barriers and incoming-lens emptiness after overflow on Bun/Node.

Validation: `bun test test/optimized-ir test/ts/readability.test.ts` passed
105 tests, 1188 assertions and two snapshots. The selected C/Go/TS gate below
passed 87 tests and 342 assertions, including C ASan/UBSan and optimized builds,
Go execution, strict Bun/Node TS execution and the installed Emscripten gate.
Emscripten's cache was copied to a writable temporary directory because its
Homebrew cache cannot create lock files inside the sandbox:

```sh
EM_CACHE=/private/tmp/laminar-stage5-em-cache LAMINAR_EXEC=1 LAMINAR_BACKENDS=native,go,ts GOFLAGS=-p=1 GOMAXPROCS=2 TMPDIR=/private/tmp bun test test/c/locals.test.ts test/go/locals.test.ts test/c/optimize.test.ts test/go/simplify.test.ts test/optimized-ir/permissions.test.ts test/optimized-ir/scalar-read.test.ts
```

The complete `bun test --parallel=4 test/ts` run passed 134 tests and 12,670
assertions, including all 968 synchronous corpus witnesses on Bun/Node in both
integer modes. Debug ownership, checked-throw unwinding, tasks/channels, generator
host requests and exact-integer boundaries all pass.

The shared imperative, specialization, concrete, representation and linear gate
completed with 714 passing tests, 17 skips, 99,083 assertions and 194 passing
snapshots. Seven concrete-printer snapshots fail identically on an isolated archive
of Stage 4 commit `a9628024fe92e9626e7312d6c2dfe0112870e5bf`; they reflect the
already-landed native expansion ordering and literal-branch simplification.
`bun test /private/tmp/laminar-stage5-base/test/print-concrete.test.ts` reproduces
exactly those seven failures on that unmodified base. They remain outside Stage 5;
no snapshots were updated to hide them. The Stage 4 linear-corpus host-harness
limitations also remain outside this stage.

Repository `tsc --noEmit`, targeted oxfmt checks and `git diff --check` pass.
CLI freshness tests validate both refreshed review artifacts and the unchanged
generic artifact. The new metric capture script reproduces its checked-in JSON.

### Stage 6: specialization and C/Go adoption

Audit which pre-specialization facts survive type substitution and graph cloning.
Do not copy identity-keyed fact maps unchanged into specialized variants. Preserve
semantic canonical forms through specialization, or expand them through the verified
adapter; recompute facts for concrete instances when representations add information.

Have C and Go use the shared native/provenance/completion decisions for the supported
cases. Retain backend-specific storage snapshots, concrete lens backing, flushes,
allocation, drops/frees, and numeric code. Remove duplicated semantic recognizers or
factor them behind one shared query. Merely running a no-op prepass is not adoption.

Preserve concrete verification, lens-specialization selectors, host exports,
entry roots, representation analysis, and module/reporting metadata. Review output
changes and run C safety instrumentation and Go execution gates for affected cases.

Exit: at least native identity/scalar-read canonicalization is shared end-to-end
by TS, C, and Go, and duplicated semantic logic for those cases has been removed.
Record remaining target-specific logic with a concrete reason.

Completed 2026-12-03. Specialization preserves canonical native/scalar-read
instructions and substitutes their complete instances and annotations. No generic
identity-bound fact map is copied to a specialized graph. Shared recognizers run
again after substitution and semantic erasure, exposing scalar instances of generic
copies while preserving aggregate/unknown cases and the disabled-pass contract.
Representation inference and its independent verifier derive fresh instance-local
value/call contracts, including lens-selector variants.

Concrete IR retains scalar reads and native identity with explicit verified
wrapper/ABI/error layouts. C/Go lower these operations directly without reconstructing
function or read-lens SSA values. `backend/native-call.ts` replaces duplicated
native wrapper/definition recognition; `borrowedCompletionOrder` is shared by
provenance analysis, TS and both native lowerers. Concrete printing and all seven
previously stale snapshots now reflect the adopted vocabulary and the earlier
literal-branch simplification.

Native storage, lens backing, flushes, allocation/drop/free, numerical emission,
and target purity policies remain representation-specific for the reasons recorded
in [optimized IR](../optimized-ir.md). In particular, immutable language scalar
String still needs a C owned duplicate or shared retain; Go safely retains its
immutable GC-backed value. The typed verifier now counts scalar-read slots when
checking temporary cleanup dependency protection. Regressions cover both details,
substituted scalar/aggregate variants, original graph immutability, malformed
representation/concrete contracts, snapshots, ordered effects, first-class natives,
checked unwinding and enabled/disabled compilation.

Validation: the focused C/Go/TS adoption and local-pass gate passed 111 tests and
432 assertions, including strict TS on Bun/Node, C ASan/UBSan and optimized builds,
Go execution and installed Emscripten. The native/library ABI gate passed 206 tests
and 615 assertions across lens specialization selectors, host exports, imported
modules, reachability and owned-lens execution. The separate checked-throw execution
gate passed 125 tests, 70 assertions and 30 snapshots with native C safety
instrumentation and Go execution. The new adoption cases exercise both enabled and
disabled generic passes. The focused reproduction command is:

```sh
EM_CACHE=/private/tmp/laminar-stage5-em-cache LAMINAR_EXEC=1 LAMINAR_BACKENDS=native,go,ts GOFLAGS=-p=1 GOMAXPROCS=2 TMPDIR=/private/tmp bun test test/optimized-ir/native-adoption.test.ts test/optimized-ir/native.test.ts test/optimized-ir/scalar-read.test.ts test/optimized-ir/permissions.test.ts test/c/locals.test.ts test/go/locals.test.ts test/c/optimize.test.ts test/go/simplify.test.ts
```

The complete TypeScript backend suite passed 134 tests and 12,670 assertions,
including all 968 synchronous corpus witnesses on Bun/Node in both integer modes.
The shared-IR/optimizer/specialization/representation/concrete/linear gate passed
840 tests, with 83 intentional execution skips and 100,076 assertions, including
the independently landed linear-try printer tests on the final tree. Its
23 concrete-printer snapshots pass, including the refreshed canonical operations.
The complete sharded native/Go corpus passed 1,664 tests (830 execution witnesses
per backend plus corpus classification/restriction checks), with no failures.
Every native witness runs under C ASan/UBSan and optimized C; Go runs the same
reference expectations. Reproduce with:

```sh
LAMINAR_BACKENDS=native,go GOFLAGS=-p=1 GOMAXPROCS=2 TMPDIR=/private/tmp bun test --parallel=4 --max-concurrency=1 test/corpus
```

Repository `tsc --noEmit`, targeted formatter checks and `git diff --check` pass.

### Stage 7: final validation, inspection, and documentation

Refresh review artifacts and metric snapshots from the actual CLI. Add optimized
IR print/inspect fixtures, API documentation, and a short mapping of shared facts to
backend decisions. Record completed stages and retained conservative boundaries.

Check determinism and canonicalization stability: optimizing already canonical
semantic bodies should not oscillate or produce ever-changing IDs. Bound iterative
analysis and report internal nonconvergence clearly rather than silently trusting
partial optimistic results. Preserve deterministic fresh IDs and source provenance.

Completed 2026-12-03. Optimized printing now exposes call materialization,
normal/checked/trap completion and storage permissions with stable semantic-order
ordinals and canonical property ordering. Four print/inspect fixtures cover
scalar/native operations, incoming lenses, checked handlers and scoped restoration
across TS, C, Go and Wasm inspection. The API and shared-fact-to-backend mapping,
including the remaining representation-specific responsibilities, are documented
in [optimized IR](../optimized-ir.md).

All 827 accepted corpus witnesses pass repeated independent optimization and three
rounds from canonical bodies, comparing complete bodies, IDs, source metadata,
printed facts and original input immutability. Verified compatibility expansion is
deterministic and idempotent; explicit collision witnesses preserve origins while
selecting stable fresh IDs. Dead-value simplification now enforces an instruction-
count wave bound and reports internal nonconvergence explicitly. Structured generic
analyses remain finite and conservative for recursive/unknown callees; specialization
and representation retain their existing instance/variant/work-item budgets.

`bun test/optimized-ir/capture-stage7.ts` regenerates all three review modules
through the actual CLI and independently checks formatted lowerer agreement.
Their bytes remain unchanged. `test/optimized-ir/stage7-metrics.json` records
program-only formatted plain/lens/generic metrics of 30/32/20 lines, 1/3/1 locals,
zero IIFEs and zero casts, retaining both checked additions, the incoming lens ABI,
one boundary ref and all entry adapters. Historical measurements remain available.

Final validation repaired the previously documented linear-corpus harness failures:
the existing runtime input callback now receives sample input and captures prompts;
the linear runner reuses the shared temporary output-file fixture. All six input/
file cases execute correctly and the ratchet removes their obsolete unsupported
entries. The complete linear corpus passes 899 tests and two snapshots. No linear
language or runtime feature was added.

The complete TS suite passes 134 tests and 12,670 assertions, including all 968
synchronous corpus witnesses on Bun/Node in both integer modes. The complete
native/Go corpus passes 1,664 tests with no failures: 830 execution witnesses per
backend plus classification/restriction checks. Native witnesses run under C
ASan/UBSan and optimized C. The focused adoption/local-pass gate passes 111 tests
and 432 assertions, covering enabled/disabled optimization, strict TS on Bun/Node,
sanitized/optimized C, Go and installed Emscripten. Reproduction commands are the
Stage 6 corpus/adoption commands above and `bun test --parallel=4 test/ts`.

The final consolidated optimized-IR, typed verification/printing, specialization,
representation, concrete, linear and web inspection gate passes 2,009 tests with
12 intentional backend-execution skips, 110,499 assertions and no failures across
30 files. It includes the complete linear corpus and all final stability/print
fixtures. Repository `node node_modules/typescript/bin/tsc --noEmit`, targeted
oxfmt checks and `git diff --check` pass, including the generated example modules.
No remaining test failure is carried forward from the earlier stage records.

The optimized contract is verified and inspectable; compile entry paths share the
boundary; the original evaluator remains available; both examples meet their
structural contracts; and C/Go consume canonical native/scalar reads end-to-end.
The project completion criteria are met. Conservative aliases, generic/opaque
copies, complex/restoring lenses, debug observations and target storage/numeric
policies remain explicit in the API/reuse documentation.

## Validation strategy

Use three independent comparisons:

1. Original TypedProgram evaluator versus transformed semantic-body evaluator.
2. Original reference behavior versus optimized TS, C, and Go execution.
3. Optimizations disabled versus enabled through the same compile entry paths.

Compare results, stdout and host-effect order, checked error values, trap category
and origin where exposed, restoration traces, debug disposal/leak observations, and
lazy/suspending behavior. Normalize target representations only at test boundaries;
do not mask semantic differences such as bigint versus floating-point rounding.
Use existing integer-mode-specific oracles where native and TS numeric policies
differ; do not assert equivalence outside a shared semantic domain.

| Area               | Required witnesses                                                                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Verification       | Malformed direct calls, type mismatch, stale facts, illegal reads, dangling loans, wrong cleanup ownership, invalid joins. Rewrites and compatibility expansion pass verification. |
| Values and natives | Generic identity, first-class/aliased natives, dictionaries, arithmetic boundaries, zero division, Float `-0`/NaN, words, effectful operands evaluated once.                       |
| Storage            | Read-before-write snapshots, captures, nonescaping and escaping borrows, terminal moves after borrows, old swap results, partial records, projections, type-changing flow.         |
| Restoration        | Reverse borrowed-argument order, source-order aggregate completion, scoped cleanup, returned lens deferral, incoming effectful restoration, owned lens give/end.                   |
| Failure            | Checked throws versus traps, overflow after move, nested handlers, unwind through branch/scope, debug empty/fullness and affine diagnostics.                                       |
| Control/runtime    | Tail and type-changing recursion, dependency context, tasks/channels, suspension inside restoration, lazy `startProgram`, JavaScript embedding.                                    |
| API/metadata       | Export-only roots, generic declarations, imported modules, opaque nominals, source locations, deterministic names/IDs, nominal/reporting metadata.                                 |
| Adoption           | TS direct/standalone/external runtime paths and native/library paths all use the boundary; linear tooling handles new forms or verified expansion.                                 |

Use targeted optimizer and affected backend tests for each stage. Final validation
runs the complete TS backend suite, relevant specialization/representation/concrete
and linear suites, and the existing Go/native corpora with C ASan/UBSan gates.
Locate the current suite commands during implementation rather than guessing new
script names. Include repository type checking, targeted formatter checks, and
`git diff --check`. Do not silently exclude generated artifacts to claim type-check
success; make imports/build boundaries valid or report the exact unrelated failure.

From `ts/`, current example emission uses:

```sh
bun cli/laminar.ts emit examples/1-plain-fns.lm --target ts --runtime ../src/backends/ts/
bun cli/laminar.ts emit examples/2-little-lens.lm --target ts --runtime ../src/backends/ts/
bun test test/ts
node node_modules/typescript/bin/tsc --noEmit
git diff --check
```

The former `--no-runtime` option is not accepted. Measure `lowerTs`'s program body
or the optimized internal lowerer's equivalent, and verify CLI import assembly
separately. Repair the commented-out exact-artifact execution check in the readability
tests with a working external-runtime assembly test. Keep artifacts under the
existing `examples/*.lm.ts` convention. The completed stage records above document
the implemented gates and their results.

## Boundaries and completion criteria

No universal backend rewrite, mandatory specialization for TS, lens ABI redesign,
whole-program inlining, arithmetic reassociation, broad constant folding, runtime
tree-shaking, or extension of linear IR to dual mode as a prerequisite. No printed
text optimization or source-name special cases for these examples.

The project is complete when the optimized generic contract is verified and
inspectable, all relevant compile entry paths use it, the original evaluator remains
available, both examples meet their structural targets, and C/Go consume the shared
canonical operations with corresponding duplicated semantic logic removed. Legitimate
target-specific lowering and conservative complex-lens fallbacks remain explicit.
