# Readable TypeScript output: native operations and simple lenses

Status: **superseded**, 2026-12-02, by
[Shared generic optimization before backend lowering](shared-generic-optimization-plan.md).
Do not implement this document as a separate TypeScript-only workstream. Its
baseline observations and examples remain historical evidence; the replacement
plan owns the architecture, stages, reuse decisions, and acceptance criteria.

Follow-up to [Readable TypeScript output](ts-output-readability-plan.md).
Related: [TypeScript backend](../plans/ts-codegen-plan.md).

## Goal and evidence

Extend the readability work beyond `generic.lm`. Make ordinary arithmetic,
non-mutating scalar reads, local assignment, and simple borrowed calls recognizable
in `examples/1-plain-fns.lm` and `examples/2-little-lens.lm`. Keep generic typed IR,
the independent runtime, numeric semantics, the public lens ABI, and entry adapters.

The first plan explicitly left native, lens, and restoration fragments opaque.
These examples mostly exercise those boundaries, so formatting and more aggressive
alias propagation alone will not solve them.

Fresh default release emission on 2026-12-02 has these program-only observations,
starting at `const rt = createRuntime` and including entry adapters:

| Example | Lines | Local declarations | IIFEs | Casts | Arrow tokens | `try` blocks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `1-plain-fns.lm` | 104 | 24 | 3 | 8 | 21 | 2 |
| `2-little-lens.lm` | 68 | 13 | 2 | 8 | 8 | 1 |

Arrow tokens include function types; these are observations, not optimization input.
The ordinary CLI also includes the full runtime. Measure that separately rather
than treating its size as generated function scaffolding.

Reproduce from `ts/`:

```sh
bun cli/laminar.ts emit examples/1-plain-fns.lm --target ts
bun cli/laminar.ts emit examples/2-little-lens.lm --target ts
# External-runtime review artifacts, with imports and no runtime body:
bun cli/laminar.ts emit examples/1-plain-fns.lm --target ts --runtime ../src/backends/ts/
bun cli/laminar.ts emit examples/2-little-lens.lm --target ts --runtime ../src/backends/ts/
```

The earlier plan's `--no-runtime` option is no longer accepted. Tests should measure
`lowerTs(...).code` directly and separately verify the current CLI import boundary.
Existing generated review artifacts use the `examples/*.lm.ts` naming convention.

## What remains noisy and why

| Observed output | Implementation to change | Required proof |
| --- | --- | --- |
| `add5` allocates two arithmetic forwarding arrows and calls both through typed locals. | `scalars.ts` `scalarLowering/native`; `lower.ts` `global` and `case 'call'`. | The callee is a known native instance; operand order, evaluation count, checks, and dictionaries survive direct invocation. |
| Each `!n` in `fib` becomes `project(ref(...), [])`, a `dup` arrow, materialization, and a borrowed-call IIFE. | `lower.ts` `slot`, `materialize`, and call initialization; `scalars.ts` native `dup`. | The borrow has a known root, scalar copying is identity, and the eliminated lens has no observable restoration. |
| `fib` stores its parameter in `unknown` and ends with a move IIFE setting it to `EMPTY`. | `functionPlan`, `placeUsage`, `simpleMoves`, and `case 'move'` in `lower.ts`. | Reads do not escape; the final invalidation has no later observer on that control-flow path. |
| Boolean matching still binds and casts `matched`. | Both case lowering paths in `lower.ts`; `control.ts` `matchStatements`. | A single evaluation suffices, with no arm setup/restoration requiring the bound scrutinee. |
| `inc` copies its lens parameter into erased storage and reborrows it repeatedly. | Lens parameter binding, `slot`, acquire/move/swap lowering. | The parameter binding itself is stable; reference identity and restoration ownership are distinct. |
| Local `x := 3` constructs a lens; the subsequent call reconstructs another one. | Acquire/swap lowering and local storage planning. | The place is a local root, old-value use is known, and no projection/restoration semantics are lost. |
| `inc(~x)` gets a self-replacement, double casts, a result local, `try/catch`, `finish`, and an IIFE. | General call initialization, `unwindActions`, borrowed completion in `lower.ts`. | Materialization is identity; each omitted finish is statically empty; every other checked-throw unwind action is accounted for. |

At present, `functionPlan` collects every relevant `SlotRef` as a cell, and
`placeUsage` treats most address-taking as an escape and a possible write. That is
safe but too coarse for an immediately consumed scalar borrow. The target value pass
also stops at opaque expressions and statements. Fix the representation and analysis
that make those barriers necessary, rather than teaching the printer special cases.

## Intended output

For default release plain functions, the core should have this structure (runtime
setup and the existing `program`, `main`, `startProgram`, and `disposalCount` omitted):

```ts
function add5(x: number): number {
    return checkedInt(checkedInt(x + 2) + 3);
}
function width(): number {
    return 20;
}
function fib(n: number): number {
    if (n < 2) {
        return 1;
    } else {
        return checkedInt(fib(checkedInt(n - 1)) + n);
    }
}
```

Keep the checks at both additions in `add5`; do not fold this into `x + 5`.
The example's function named `fib` is not the conventional Fibonacci recurrence:
preserve its source expression `fib(!n - 1) + n`. Its entry result is `[25, 15]`.
There should be no lens construction, forwarding arrow, erased place, move IIFE,
borrowed cleanup, or cast anywhere in this example's program body.

For the little lens example, retain an explicit lens at the actual function boundary.
A possible release core after the proofs below is:

```ts
function inc(x: Lens<number, number>): null {
    const value = rt.move(x);
    x.replace(checkedInt(value + 1));
    return null;
}
function program(): number {
    let x: number | Empty = 2;
    x = 3;
    inc(rt.ref<number, number>(
        () => x,
        (value) => { x = value; },
    ));
    return x as number;
}
```

This is a structural target, not an exact snapshot or a new ABI. One cast at an
erased callback boundary is acceptable if TypeScript cannot express the verified
post-call state. A typed cell representation is also acceptable. Do not change
`inc` into a plain numeric function or inline it to make the example shorter.
Its result remains `null`, and the program's result is `4`.

The move before `checkedInt` is deliberate: an overflow trap occurs after the
argument has been emptied. The replacement bypasses only a proven empty reborrow
finish, never the incoming lens's restoration. Do not call `rt.swap(x, ...)` as a
shortcut: it would finish the incoming lens. Returning from `inc` must leave its
caller responsible for ending the borrowed argument.

Keeping the initial `x = 2` is fine. Dead-store elimination and constant propagation
through `inc` are unnecessary to meet this plan.

## Implementation stages

### Stage 0: broaden the baseline before changing lowering

Extend `test/ts/readability.test.ts` with both exact sources and regenerated review
artifacts. Assert fresh CLI emission, repeat determinism, and the observations above
using the existing metrics. Keep `generic.lm` as a regression gate.

Execute both examples with the evaluator and generated code under Bun and Node;
strictly type-check the generated modules. Cover release/debug and default/exact
integers, expecting bigint equivalents in exact mode. Test both inline and external
runtime assembly. The exact-artifact execution test in the current readability file
is commented out; replace it with a working external-runtime assembly check so
artifact freshness and runtime correctness test the same emitted code.

Use structural completion assertions from the target section, not just declining
line counts. Set final metric snapshots only after implementation and review.

### Stage 1: represent native invocation independently of native function values

Refactor `scalarLowering` to expose a native operation builder that takes an
`Instance` and structured operands. Use the same builder to implement first-class
native wrappers, preserving a single source of arithmetic and conversion semantics.
Lower known native calls directly through it; do not beta-reduce printed arrows.

Begin with arithmetic, comparison, and Boolean operations. Keep generic dictionary
calls, exact signed wrapping, unsigned wrapping, checked safe integers, integer
division/truncation, checked zero division, and floating-point behavior explicit.
First-class native values still receive callable wrappers and dictionary snapshots
where necessary. Do not duplicate operands for zero checks or conversions: materialize
an operand once if the operation builder uses it more than once.

Extend the target tree for required comparisons and conditional expressions. Keep
native operations structured through printing; returning a formatted source string
inside a new opaque node would preserve the current optimization dead end.

Completion: `add5` has nested checked arithmetic, with no native forwarding functions.
Test native aliases, native values passed as arguments, generic numeric functions,
division/remainder errors, overflow, exact/word wrapping, Float `-0`/NaN, and operands
with host effects. Removing a wrapper must not move a trap across another operation.

### Stage 2: track place and lens provenance, and recognize scalar reads

Introduce explicit backend facts keyed by IR identity, propagated through aliases,
borrows, and control flow:

- place representation: immutable value, typed mutable root, erased/type-changing
  storage, or incoming lens;
- read/write state and invalidation at each operation, with path-sensitive liveness;
- lens root/path, whether it escapes or is captured, and who owns restoration;
- completion behavior: proven empty, known restoration, or unknown;
- copy/materialization behavior: identity, structural rebuild/copy, or unknown.

Analyze verified operations rather than recursively classifying every address as an
escape. A borrow used only by native `dup` does not escape. A lens passed to an
unknown callee or stored in a closure remains conservative. A reborrow drops
restoration ownership; the incoming lens itself may still have nonempty restoration.
Do not use those two facts interchangeably.

For a known scalar root borrowed only for `dup`, emit a read at the original native
call point. Release scalar copying is identity. Keep a snapshot if a later write,
call, capture, or restoration could change the value before its consumer. Keep
debug fullness checks. Unknown types, vectors, records, tuples, closures, and other
identity/copy-sensitive values retain their existing copy semantics.

Completion: `!n` in `fib` reads the parameter without constructing any lens.
Test reads before and after writes/calls, branch-local reads, projected reads,
captured roots, generic copies, independent vector copies, and debug empty reads.

### Stage 3: simplify storage, moves, assignments, and Boolean conditions

Recompute storage needs after scalar borrow elimination. Let `fib` use its original
parameter, with no `unknown` cell. Replace the current whole-function single-move
criterion with a control-flow liveness proof: a final move may have earlier reads
and still need no release-mode `EMPTY` write. A previously finished nonescaping
borrow must not poison that place forever.

For root local assignment with an unused old result and proven empty completion,
emit an assignment. If the old result is used, preserve the old-value snapshot and
logical-empty conversion. Preserve RHS evaluation, consumed-RHS semantics, debug
observations, and any checks that precede replacement. Initially retain projected,
partial-record, type-changing, and escaping storage on the general path.

Represent simple lens parameters directly by their typed TypeScript parameters,
without copying them into `unknown` cells. Keep distinct storage for actual rebinding,
tail-loop iteration capture, or type-changing requirements.

Make the Boolean match consume its condition directly when there is no setup,
restoration, or repeated scrutinee use. Remove the annotation/cast/singleton scope
only with that proof. Keep general pattern matching unchanged.

Completion: the entire plain-functions example has the target structure, and the
local `x := 3` in the lens example needs no lens allocation. Cover terminal moves
after completed borrows, escaping aliases that block elimination, swaps using their
old value, branch joins, loop captures, debug restoration, and trap order.

### Stage 4: make borrowed-call preparation and completion demand-driven

Build a call plan from the signature, argument provenance, and actual unwind actions.
Treat these as independent decisions:

1. Materialization: scalar identity needs no `peek`/`replace` self-assignment. Preserve
   tuple/record rebuilding and read/write type transitions where they change storage.
2. Normal completion: omit only statically empty finishes. Preserve reverse argument
   order and deferred completion for returned lenses.
3. Checked-throw completion: emit handling only for remaining observable finishes or
   unwind actions. A potentially throwing callee alone does not require a catch if
   there is nothing for that catch to do.
4. Debug completion: retain fullness/restoration checks and affine/ownership behavior.

Do not replace the selective catch with `finally`: `LaminarTrap` bypasses language
cleanup, whereas `LaminarThrow` performs checked unwinding. Unknown restoration
always takes the existing safe path.

For `inc(~x)`, the root `rt.ref` has empty finish, scalar initialization is identity,
and there are no other observable release unwind actions. Emit a direct call with
the one required boundary lens and no cleanup IIFE/catch/result local.

Within `inc`, remove empty-path reborrow objects only where they do not transfer
restoration ownership. Preserve its move, checked increment, write, and `null` result
in that order. A known-empty reborrow swap can use `replace`; never finish the
incoming lens as a substitute.

Test multiple borrowed arguments and reverse restoration order, effectful `aslens`
cleanup, aggregate restoration order, returned lenses with deferred cleanup, checked
throws versus traps, type-changing flows, owned lenses, and incoming lenses whose
finish has an observable effect. Include overflow during `inc` to observe that the
place is already empty and its restoration has not run.

### Stage 5: structured completion and final verification

Represent the touched call preparation, reads/writes, moves, and cleanup as target
statements with stable local identities. Add structured try/catch and generator
delegation nodes as those lowering paths migrate. Use explicit return/assignment/
discard destinations instead of forcing a call result through an expression IIFE.
Unconverted complex cases may remain opaque and conservative.

Teach value simplification about effect order and place observations for these nodes.
Forward adjacent arithmetic into returns without reassociation, duplication, or
movement across effects. Omit inferable local annotations and redundant casts only
after storage and flow types justify it. Run the formatter last.

Completion: both examples satisfy their structural targets, the original generic
example remains clean, and the same rules work for renamed and slightly larger
witnesses. Keep legitimate restoration visible in complex examples; a zero-IIFE
assertion for these release examples is not a zero-cleanup policy for the backend.

## Validation and landing order

Land the stages separately, with native operations preceding scalar provenance and
storage simplification. Stage 4 depends on provenance; Stage 5 finishes the migrated
paths rather than attempting a backend-wide rewrite. Each stage carries its own
focused semantic witnesses and refreshed artifacts when output changes.

Use existing TypeScript phase tests and `phase6-gate.ts` for strict checking,
evaluator agreement, Bun/Node execution, and both integer modes. For final acceptance:

```sh
bun test test/ts
node node_modules/typescript/bin/tsc --noEmit
git diff --check
```

Also run targeted formatter checks and fresh CLI/artifact comparisons. Keep generated
example imports valid and resolve any current repository type-check failure explicitly;
do not silently repeat the temporary exclusion workaround from the earlier plan.
Record commands actually executed, final output metrics, and deliberately retained
barriers when implementation lands. This planning change does not claim those gates
have run.

## Boundaries

No source-pattern special cases, printed-text optimization, numeric constant folding,
function inlining, scalar replacement across arbitrary calls, lens ABI redesign,
specialization requirement, or runtime tree-shaking. Runtime/import size is a separate
concern. Public adapters and generator laziness retain their current contracts.

The useful end state is broader than these two files: a scalar borrow should not
force heap-shaped machinery, and a real lens should retain only the preparation and
restoration its provenance requires. Every eliminated operation needs an effect,
copy, storage, or lifetime proof; every retained complex path has a conservative fallback.
