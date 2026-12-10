# Readable TypeScript output

Status: implemented in Stages 0–5 on 2026-12-02. Validation and retained
conservative boundaries are recorded below.
Related: [TypeScript backend plan](../plans/ts-codegen-plan.md),
[compiler output readability](../plans/compiler-output-readability.md), and
[shared imperative backend core](../plans/shared-backend-core.md).

## Goal

Make generated TypeScript recognizable as the Laminar program it came from. Remove
implementation machinery that a particular function does not use, keep source names and
source-shaped control flow, and reserve generated helpers for semantics that actually
need them. Formatting is the last step, not the cleanup strategy.

The immediate example is `examples/generic.lm`:

```laminar
fn identity(x) { x }

(identity(42), identity(true))
```

The current command

```sh
bun cli/laminar.ts emit examples/generic.lm --target ts --no-runtime
```

produces 130 lines. `identity` alone occupies 61 lines and contains a continuation
stack, a self-tail loop, dependency-context restoration, an owned-lens tracker, an
IIFE for a parameter move, and lens construction for release-only disposal. The entry
body is emitted twice. None of the function-level machinery is needed by this program.

The goal is not minimal JavaScript, better benchmark numbers, or a change to Laminar's
value representation. The generic typed-IR architecture, strict TypeScript checking,
checked errors, lens cleanup order, debug checks, tasks, and public entry protocol stay
in place.

## Target output

With the runtime omitted, default release output for the example should be equivalent
to the following. Small spelling differences required by the formatter or type checker
are fine; the retained structure is the point.

```ts
const rt = createRuntime({ debug: false });

function identity<T>(x: T): T {
    return x;
}

function program(): readonly [number, boolean] {
    return [identity(42), identity(true)];
}

export function disposalCount() {
    return rt.disposalCount();
}

export function main(host: TsHost = {}) {
    rt.setHost(host);
    return program();
}

export function* startProgram(host: TsHost = {}) {
    rt.setHost(host);
    return program();
}
```

In particular, the checked-in `examples/generic.ts` should no longer contain:

- `N_List`, `N_Option`, or other nominal declarations that no emitted type uses;
- internal unit paths such as `l_unit_u2f_definition_u2f_identity` or numbered values
  for literals, direct calls, and the returned tuple;
- `entryContext`, `pending`, `drain`, `settle`, `tail:`, or `ownedState` in `identity`;
- a fresh arrow around every reference to `identity`;
- an IIFE for `main`, a move whose invalidated place is immediately dead, or a
  release-mode disposal expression; and
- a second copy of the entry computation in `startProgram`.

Keep `disposalCount`, `main`, and `startProgram` unless their public contract is changed
in a separate proposal. `rt.setHost` and the generator's lazy start behavior are part of
that protocol, not presentation noise. Debug output may retain checks and disposal that
release output omits; both modes must remain correct.

## Why the output is noisy

The problems are localized and mostly independent of runtime semantics.

| Cause | Current implementation | Consequence |
| --- | --- | --- |
| Unconditional function prologue/epilogue | `src/backends/ts/lower.ts:837` | Every named function gets context saving, pending continuations, draining, settling, `try/catch/finally`, and a tail loop. |
| Unconditional ownership tracking and erased places | `src/backends/ts/lower.ts:848` | Every body gets `ownedState`; every discovered place starts as `let …: unknown`, even immutable scalar parameters. |
| Eager instruction materialization | `src/backends/ts/lower.ts:785` | Every instruction output becomes a typed `const`, including literals, globals, and an immediately returned aggregate. |
| Indirect known functions | `src/backends/ts/lower.ts:331` | A global becomes a new arrow even with no dictionaries, and a direct call first stores that arrow in a local. |
| Release cleanup still constructs lenses | `src/backends/ts/lower.ts:433` | `drop-place` constructs a projection, replaces a slot with `EMPTY`, and passes it to `rt.dispose`; `dispose` itself returns immediately in release mode (`runtime.ts:191`). |
| Identifier paths used as display names | `src/backends/ts/lower.ts:129` | IR identity and compiler-generated quantifier IDs leak into every function, value, and type name. |
| All imported nominal declarations emitted | `src/backends/ts/types.ts:71` | A scalar/tuple example still declares `List` and `Option`, using constructor-derived type-variable names. |
| Duplicated direct entry lowering | `src/backends/ts/lower.ts:862` | `main` and `startProgram` each inline the same expression units. |
| String-based lowering bypasses the syntax tree | `src/backends/ts/lower.ts:349`, `syntax.ts:1` | The existing structured printer is used for fixtures, but the real compiler concatenates strings, making safe expression and statement simplification difficult. |
| Type annotations encoded as expressions | `src/backends/ts/lower.ts:755` | A match uses `(value: T) => value` solely to give its scrutinee a TypeScript type. |

The existing Go readability work is useful evidence for the approach: demand-driven
materialization, source provenance, structured expressions, and declaration reachability
remove much more noise than formatting. It is not a requirement to route the TypeScript
backend through `ConcreteProgram` or the Go/C imperative lowerer. Generic functions,
runtime lenses, JavaScript closures, generators, and the scheduler require a
TypeScript-specific target tree.

## Emission architecture

Move the real backend toward this pipeline, one tested lowering family at a time:

```text
TypedProgram
  → program analysis
      definition/type reachability;
      per-function tail, continuation, context, and ownership requirements;
      source-name and type-name maps
  → structured TypeScript declarations, statements, and expressions
  → semantics-preserving target passes
      direct known calls;
      dead/pure value elimination and copy propagation;
      dead place stores and terminal moves;
      scope/IIFE/control-flow simplification
  → precedence-aware printer
  → oxfmt for final presentation
  → optional runtime assembly (unchanged `--no-runtime` boundary)
```

Extend `src/backends/ts/syntax.ts` to cover everything the backend actually emits:
generator functions, `yield`/`yield*`, loops and labeled continue, `throw`,
`try/catch/finally`, uninitialized mutable declarations, unary operators, type aliases,
and named function declarations. Statements and expressions must remain trees until the
final print. `javascript: true` becomes a printer mode that omits type syntax, not a
second lowering implementation.

During migration, an explicitly opaque native/runtime expression node can keep an
unconverted lowering working. Treat it as effectful and non-duplicable unless it carries
accurate metadata. Remove opaque fragments as scalar, pattern, and native lowering gain
real expression builders. Do not add a regex or printed-text substitution pass.

Every local must have a stable identity separate from its display name. Record its
initializer, reads, writes, captures, declaration scope, and evaluation behavior.
Optimization operates on those identities and nodes. Display names are assigned only
after reservations and collisions are known. In particular, eliminate the public wrapper
implementation's textual `replaceAll` of encoded type names (`lower.ts:327`) in favor of
a shared type-name map.

Classification must be conservative:

- literals and immutable aliases can normally be copied without changing program order;
- a local read is not stable across a write to that place or a restoration closure;
- calls, host operations, allocation of identity-bearing mutable values, lens operations,
  cleanup, `yield`, and checked/range traps are not freely movable or removable;
- arithmetic is not automatically pure merely because its syntax is `+`: numeric range
  checks, division errors, and generic numeric dictionaries can trap;
- moving one use of a pure expression to its consumer must not move it across another
  effect, duplicate it, or change the timing of a trap; and
- release-only erasure must not remove `EMPTY` writes needed by `swap`, consumed RHS
  values, later reads, restoration, or debug verification.

## Implementation stages

Each stage should land independently with focused tests and a regenerated
`examples/generic.ts`. Keep the semantic corpus green after each stage; do not combine
all of the changes into one emitter rewrite.

### Stage 0: add a readability and semantic baseline

Add `test/ts/readability.test.ts` and keep `examples/generic.ts` as a generated review
artifact, not a hand-maintained idealization.

The focused test should:

- run the no-runtime CLI path, compare the artifact with `examples/generic.ts`, and check
  that repeated emission is deterministic;
- assemble the same lowered code with the independent runtime, strictly check it, and
  execute it under Bun and Node through the existing build helpers;
- count program-only lines, local declarations, IIFEs, casts, generated arrows, and
  occurrences of each piece of optional scaffolding, excluding the inlined runtime;
- include small leaf, direct-call, recursion, lens, DI, checked-throw, and task examples
  so a smaller snapshot cannot hide lost semantics; and
- check the API emitted in direct, suspending, library, and JavaScript modes.

Record the current 130-line example as the starting observation. Use the target structure
above as the completion assertion, rather than imposing a line-count budget on arbitrary
programs that legitimately need restoration or scheduling.

### Stage 1: emit machinery only when a function requires it

Precompute a per-function `FunctionPlan` from verified typed IR and from the exact
lowering constructs used. Do not infer necessity by searching generated strings.

| Emitted construct | Emit only when |
| --- | --- |
| `tail: while (true)` | The declaration has a lowered self-tail call. |
| `pending`, `drain`, and checked-throw drain handling | Lowering can call `pendingEntry` for this declaration. |
| `settle` | A pending continuation must run or be prepared/deferred at function exit. |
| `entryContext`, `restoreContext`, and their `finally` | Tail-positioned injection or another explicit path can leave ambient context changed on exit; ordinary `rt.inject`/`under` already restores its own context. |
| `ownedState` | A parameter/capture hold, `give`, `end`, or required debug exit check uses it. |
| Erased mutable place cells | The place needs storage beyond a directly represented immutable value or parameter. |
| Entry `ownedState` and cleanup | The expression unit actually performs those operations. |

The context, pending, and tail-loop decisions are independent. A self-tail function with
no continuation or injection should get a loop without an entry context or drain stack.
A nonrecursive checked-throw function should not inherit tail-call machinery merely
because throws exist.

Also address two local, high-confidence cases in this stage:

1. In release mode, omit `drop-place` cleanup rather than evaluating a fresh lens whose
   `replace(EMPTY)` is passed to the no-op `dispose`. Preserve the complete operation in
   debug mode and preserve `release`, `end`, restoration, unwinding, and their order in
   both modes.
2. Build a single internal `program()` for direct entry units. `main(host)` sets the host
   and returns `program()`; direct `startProgram(host)` sets the host and returns
   `program()` without adding suspension. Keep the existing generated `program` for
   suspending mode. This preserves `startProgram`'s generator laziness because its body
   still runs only when the iterator is advanced.

Tests must include non-tail leaf functions, 100,000-iteration self-tail recursion,
increasing-type recursion, tail calls across scopes/cases, tail injection, checked throws
versus traps, borrowed and returned lenses, owned parameters/captures, debug leak checks,
and task/channel scheduling.

### Stage 2: lower known globals and direct calls directly

A reference to a named generic function with no numeric dictionary should be the function
name, not a fresh forwarding arrow. Preserve explicit TypeScript type arguments from the
`Instance` where inference does not retain the required instantiation.

For a `call` whose callee value is produced by such a `global`, emit a direct call to the
named function. Remove the global local only if no other use needs the first-class value.
Keep evaluation and cleanup in the original call path; this change is about callable
representation, not moving or inlining the callee's body.

Keep the existing wrapper/factory when a generic first-class value must capture numeric
dictionaries. Initial work must not remove `rt.closure` around local closure operations:
capture copying, affine use, linear/owned-lens diagnostics, and disposal tracking still
need their release/debug semantics. Consider capture-free local closures only as a later,
separately tested refinement.

Cover direct and first-class references, generic values instantiated at different types,
numeric dictionary capture, native calls, recursion, indirect calls, calls with borrowed
lens cleanup, calls returning lenses, checked invocation unwinding, and suspending calls
through `rt.call`.

### Stage 3: simplify values and scopes on the structured tree

Replace eager "`const` for every instruction" with demand-aware target construction.
Reserve the original evaluation point for effectful operations. Pure values can remain
expression recipes until demanded, but a materialized read that must observe an earlier
place state retains that point even if its consumer appears later.

Start with transformations that require no sophisticated purity inference:

- inline literals, immutable aliases, and named function references into their consumers;
- remove unreferenced pure constants and aliases, while emitting discarded effectful
  calls as statements;
- forward a directly returned initializer into `return` when no cleanup or other
  evaluation separates them;
- use a declaration annotation such as `const matched: T = value` instead of an identity
  arrow whose only purpose is to carry `T`;
- let TypeScript infer uncomplicated literal and call results where annotation removal
  does not widen tuples, empty constructors, erased places, or public signatures;
- flatten a block IIFE in statement/tail position when its scope and return can be
  represented directly; retain IIFEs where an expression context truly needs one; and
- collapse harmless singleton scopes only after checking captured places, deferred
  cleanup, name bindings, and generator delegation.

Give the block emitter an explicit completion/destination (for example, return a value,
assign a result, or delegate a run) instead of forcing every nested block to return from
an IIFE. This enables direct statement-shaped `scope`, `case`, and `try` output without
rewriting source semantics.

Add release-only place simplification after the AST has real read/write information:

- represent a simple source parameter directly as its TypeScript parameter when no
  separate loop storage, naming, capture, or ownership constraint requires a second cell;
- when a moved place is immediately dead and no restoration/debug check can observe the
  `EMPTY` store, return/consume the old value without constructing a move IIFE; and
- eliminate assignments and declarations for erased storage that no remaining operation
  reads, without extending this to lenses, vectors, partial records, or swap RHS semantics
  by syntactic similarity.

The `identity` body should become `return x` through these semantics-aware rules, not a
special case for functions named `identity`. Debug output must retain fullness, affine
use, restoration, and disposal observations.

Focused cases need effect/trap ordering, mutable reads on both sides of calls and writes,
constant tuples and records, closures capturing places, branch results, partial moves,
swaps, deferred restoration, yielded expressions, and both integer modes. Do not add
broad numeric constant folding in this stage; range error location and floating-point
behavior deserve separate work if profiling or readability measurements justify it.

Stage 3 implementation observation (2026-12-02): `examples/generic.ts` now has
42 program-only lines, one local declaration (`rt`), and zero IIFEs, casts, or
arrows. Its generic function directly returns its parameter and `program` returns
the tuple of direct calls. Structured local identities, literal/alias recipes,
adjacent call/tuple forwarding, conservative place read/write/escape accounting,
and explicit return/assignment completions drive these changes. Native, lens,
restoration, and complex control-flow fragments remain opaque optimization barriers;
annotations remain where inference would widen tuples or constructors. Debug moves
and observable backing storage remain explicit. Names, nominal reachability, and the
final completion assertion remain work for Stages 4 and 5.

### Stage 4: preserve names and make type declarations reachable

Create one TypeScript naming context for module values/types and one per function for
parameters/locals. Reuse the neutral `sourceBinding`/`patternSlots` ideas from
`src/backend/names.ts`, but apply them directly to generic `IRUnit` and `IRFunction`
records.

- Top-level function names come from the unit's global binding: `identity`, not the
  encoded `unit/definition/identity` path.
- Parameters and bound places prefer source names. Nested closures use an enclosing-name
  prefix when useful; genuinely anonymous intermediates use short `tmp`, `result`, or
  `match` families rather than entire IR IDs.
- Generic parameters use deterministic `T`, `U`, … in quantified order. Public wrappers
  and internal definitions use the same map, so `identity<T>(x: T): T` needs no string
  replacement afterward.
- Reserve TypeScript keywords, runtime exports, public entry/export names, generated
  helpers, and all reachable module symbols before allocating locals. Escape source words
  injectively and add numeric suffixes only on collision. Shadowed source bindings keep
  distinct names.
- Name nominal types from source (`List<T>`, `Option<T>`, `Pair<T>`) rather than `N_…`
  plus constructor IDs. Type and value names must not collide with required runtime or
  export declarations.

Make nominal declaration emission demand-driven. Record nominal uses while rendering
signatures, local annotations, and helper types; then emit the transitive closure needed
by those types, including recursive payloads. Do not root every constructor scheme in
`program.imports`. Type aliases may refer forward to one another, but names and ordering
must remain deterministic. Preserve only actually needed expression-unit quantifier
aliases as well.

Update the package consumer and declaration tests intentionally: public `.d.ts` output is
part of the readability contract. Test generic export types, recursive and mutually
recursive nominals, nominal types referenced only inside other nominal types, shadowing,
keywords, runtime/export collisions, duplicate source names, anonymous functions, and
repeated emission.

Stage 4 implementation observation (2026-12-02): shared module/function naming
contexts now preserve source global, parameter, and place names; quantified types
use `T`, `U`, … in order, shared by definitions and public wrappers without textual
replacement. Injective escaping and reservations cover runtime declarations,
entry/export names, module symbols, generic parameters, and opaque helper binders
(including the lens setter callback). Nominal declarations are rooted by type
rendering and closed transitively over recursive payloads in deterministic order.
Expression-unit aliases are retained only when rendered types use them.
`examples/generic.ts` is now 19 program-only lines with one local declaration (`rt`)
and zero IIFEs, casts, arrows, or optional scaffolding. The source-shaped completion
assertion is active; explicit instantiation arguments remain as required by Stage 2.
Package consumers validate source-spelled generic signatures, recursive and mutually
recursive nominals, payload-only reachability, and runtime/type collisions; naming
witnesses cover shadowing, keywords, duplicate names, anonymous closures, helper
collisions, and deterministic emission. Stage 5 control-flow and precedence work
remains outstanding.

Stage 4 validation: `bun test test/ts/names.test.ts test/ts/readability.test.ts
test/ts/phase8.test.ts` passed 38 tests. `bun test test/ts/phase1.test.ts
test/ts/phase2.test.ts test/ts/phase3.test.ts test/ts/phase4.test.ts
test/ts/phase6.test.ts test/ts/phase9.test.ts` passed 21 tests (both integer modes,
strict generated modules, Bun/Node execution, and evaluator agreement).
Repository `tsc --noEmit`, targeted source `oxfmt --check`, and `git diff --check`
passed. The generated example remains byte-identical to CLI output; standalone
oxfmt's additional blank-line preference for that artifact remains presentation
work for Stage 5.

### Stage 5: finish source-shaped control flow and presentation

Once values and names are stable, simplify structured statements without crossing cleanup
boundaries:

- emit Boolean matches as `if`/`else`, and exhaustive tag or string matches as suitable
  `switch` statements where pattern guards and evaluation rules permit;
- use `else if`/`else` for mutually exclusive arms, but retain ordered tests and the
  unmatched-case trap when exhaustiveness or distinctness is not established;
- return branch results directly in tail position rather than constructing a result local
  and then immediately returning it;
- keep arm `setup`, `restored`, block cleanup, and borrowed-argument completion exactly in
  their current order, including deferred lens-result cleanup;
- print member accesses and binary calls with precedence-aware parentheses, and avoid
  defensive parentheses around every expression; and
- run `refmtTS`/oxfmt only after the structural output is correct.

Keep top-level program definitions before the entry adapters and nominal declarations in
a stable, readable order. Do not move the large inlined runtime into the middle of program
code, and do not let source comments alter evaluation or declaration reachability.

Stage 5 implementation observation (2026-12-02): Boolean matches now use
structured `if`/`else`; exhaustive distinct tag and string heads use structured
`switch` statements, with an explicit default for open string domains. Payload
guards and duplicate heads retain ordered `else if` tests and the unmatched-case
trap unless an irrefutable arm closes the chain. Tail arms return directly, and
non-tail arms assign their destination without a match IIFE. The existing arm
setup, restoration, crossed-block cleanup, borrowed-call completion, and deferred
lens ordering remain explicit optimization barriers. Native arithmetic and target
member/call expressions use precedence-aware printing, including right-nested
binary expressions and negative literals. Program definitions precede public entry
adapters; nominal declaration order remains deterministic. CLI formatting now uses
oxfmt after lowering, with the same settings as repository checks.

The regenerated `examples/generic.ts` is 20 program-only lines: the additional
blank line separates `program()` from its adapters. It still contains one local
(`rt`) and zero casts, arrows, IIFEs, or optional function scaffolding. The active
completion assertion, fresh CLI equality, repeated emission, strict independent
runtime assembly, Bun/Node execution, and direct/suspending/library/JavaScript
entry checks remain in place. Complex native, lens, and restoration bodies remain
opaque barriers rather than being simplified without effect and lifetime proofs.

Stage 5 final validation: `bun test test/ts` passed all 134 tests across 14
files (12,670 assertions), including all 968 synchronous corpus programs, legacy
lm enumeration, Phases 0–6/8/9, both integer modes, strict generated modules,
Bun/Node execution, evaluator agreement, ownership/disposal, dependencies,
exports, scheduler and JavaScript checks. `bun cli/laminar.ts emit
examples/generic.lm --target ts --no-runtime -o /tmp/stage5-final-generic.ts`
and `cmp examples/generic.ts /tmp/stage5-final-generic.ts` confirmed artifact
freshness. `bunx oxfmt --check src/backends/ts/control.ts
src/backends/ts/lower.ts src/backends/ts/scalars.ts src/backends/ts/syntax.ts
cli/laminar.ts test/ts/control.test.ts test/ts/readability.test.ts
examples/generic.ts` and `git diff --check` passed.

The raw repository command `node node_modules/typescript/bin/tsc --noEmit`
currently fails because the concurrent `a0a75cd` example-generation commit added
no-runtime `examples/*.lm.ts` files to the repository compiler's default inputs.
Those files lack the standalone runtime declarations and were left untouched.
An equivalent clean-source check passed with
`node node_modules/typescript/bin/tsc --noEmit -p .stage5-tsconfig.json`, using a
temporary config extending `./tsconfig.json` and setting
`exclude: ["examples/generic.ts", "examples/*.lm.ts"]`; the temporary config was
removed afterward. Strict runtime-assembled generated-module checks in the test
suite passed independently. The concurrent commit also included the regenerated
20-line `generic.ts` artifact, so Stage 5's repeat emission is byte-identical to it.

## Validation matrix

Readability changes are unsafe if tested only with scalar examples. The affected focused
test files should run at every stage; there is no need to run the repository's full test
suite for each iteration.

| Area | Required evidence |
| --- | --- |
| Starting example | `examples/generic.ts` matches fresh no-runtime emission and has the target structure. |
| Type safety | Existing strict generated-module build passes under both default and exact integers; repository `tsc --noEmit` passes for compiler changes. |
| Runtime semantics | Focused generated modules execute under Bun and Node and agree with `executeTypedProgram`, including stdout, traps, and checked throws. |
| Recursion and continuations | Existing Phase 1/2/3 focused tests cover deep self-tail loops, type-changing recursion, deferred lens results, and cleanup ordering. |
| Captures and ownership | Existing Phase 4 tests plus debug-only disposal/leak/affine cases pass; release erasure is tested separately from debug behavior. |
| Native and host effects | Relevant Phase 5 cases retain input/output ordering, vector mutation, and host errors when temporaries are removed. |
| Errors and dependencies | Relevant Phase 6 cases cover checked invocation unwinding, `inject`/`supply`, `LaminarThrow` versus `LaminarTrap`, and disposal. |
| Exports and CLI | Phase 8 tests validate public signatures, declaration output, collisions, exact/default integers, and no-runtime/ordinary CLI emission. |
| Tasks and JavaScript | Phase 9 tests validate scheduler behavior, host requests, lazy `startProgram`, and type-free JavaScript execution. |
| Naming and determinism | Repeated compilation is byte-identical; collisions and shadowing do not change which IR entity a local denotes. |
| Presentation | `git diff --check` and targeted formatter checks pass; metrics count only program code when reviewing the no-runtime example. |

Use targeted commands such as:

```sh
bun test test/ts/readability.test.ts test/ts/phase8.test.ts
bun test test/ts/phase1.test.ts test/ts/phase2.test.ts test/ts/phase3.test.ts
bun test test/ts/phase4.test.ts test/ts/phase6.test.ts test/ts/phase9.test.ts
node node_modules/typescript/bin/tsc --noEmit
git diff --check
```

Select the rows relevant to a stage rather than treating all of those commands as a single
mandatory iteration loop. The final stage should run the complete set of affected
TypeScript backend gates and state exactly which tests executed.

## Risks and explicit non-goals

The highest-risk transformations are not naming or formatting; they are context/lens
lifetime, evaluation order, and generator laziness. If a useful simplification cannot
prove those properties from typed IR and structured target metadata, leave the explicit
form in place. Readability is not grounds for deleting a trap, restoration, or host call.

Do not:

- change the evaluator-independent runtime or invoke the evaluator from generated code;
- route TypeScript through specialization merely to reuse Go/C cleanup passes;
- remove generic numeric dictionaries, change lens representation, or alter the callable
  ABI as part of presentation cleanup;
- use regular expressions over generated TypeScript for optimization or reachability;
- benchmark only the 130-line example and claim a general performance improvement; or
- couple this work to tree-shaking the 1,000-line inlined runtime, external runtime
  packaging, numeric constant folding, or broader JavaScript minification.

Runtime reachability and performance tuning can be evaluated after this plan, using the
existing Phase 10 measurements. The first success criterion is that a reader can open a
small generated module and see the source program, while every retained piece of runtime
machinery has a stated semantic reason to be there.
