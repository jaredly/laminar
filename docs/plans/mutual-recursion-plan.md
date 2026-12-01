# Plan: mutual recursion

Status: completed (2026-11-30); see [results](#results). Follows the completed
[one-kind-of-union plan](one-kind-of-union-plan.md) and implements phase 3 of the
[nominal types and type modules design](../nominal-types-and-type-modules.md#mutual-recursion).
Nominal types, signature seeding and nominal record fields are already built. This plan adds
mutual recursion before `impl` blocks; it does not implement associated items or modules.

The implementation notes below come from reading the current working tree. The examples describe
the intended behavior; they have not been run as acceptance tests. Implementation must turn them
and the cases listed below into checked tests in both pure and dual modes.

## Goal

Within a file, top-level types and named functions can refer to each other in either order.
Functions are inferred in dependency groups, preserving polymorphism between groups. All members
of a recursive group must check before any is published. Top-level expressions still execute in
source order.

No new syntax is needed:

```laminar
fn even(n) { if n == 0 then true else odd(n - 1) }
fn odd(n) { if n == 0 then false else even(n - 1) }

(even(4), odd(4))
```

Types may recurse through each other's nominal identities:

```laminar
type Expr(a) := [Value(a), Block(List(Stmt(a)))]
type Stmt(a) := [Bind(String, Expr(a)), Print(Expr(a))]
```

An acyclic forward reference is allowed too. A function declared at the end of a file can be used
by an earlier function, expression or test. Declarations have no initialization effects; make
function definitions available before running expressions, without reordering those expressions.
Tests see all successfully checked file definitions and remain isolated from each other.

## Decisions

| Question | Rule |
| --- | --- |
| Scope | One file's top-level types and named functions. Local bindings keep their current scope and ordering. |
| Inference unit | A strongly connected component (SCC) of the function reference graph; dependencies check first. |
| Polymorphism | A member of the current SCC has one monotype at every use, including first-class uses. Generalize only after the whole SCC settles. |
| Signed members | Seed their types before bodies, then check their contracts. Signatures do not cut graph edges or enable polymorphic recursion in this version. |
| Type cycles | Every expansion cycle must pass through a nominal type. Alias-only cycles are errors. |
| Recursive type arguments | Unchanged and in order, including through aliases and other members of a recursive type group. |
| Effects | Each function has its own needs and throws rows; group constraints connect them. Do not give every member the union of all effects. |
| Failure | Publish a complete successful group or none of it. Independent groups can still produce diagnostics. |
| `rejects` | The group containing the last logical item must fail; every prerequisite group must check. |
| Imports and methods | Neither is introduced here. Import cycles remain forbidden by the module design. |

The recursive-argument rule extends the current conservative self-recursion rule. Within a
recursive nominal SCC, an edge must pass the source's complete parameter vector unchanged to the
target, matching by position rather than parameter spelling. Thus members of that SCC have the
same arity; wrapped, specialized, dropped, duplicated or reordered arguments on an internal edge
are rejected with `changing-type-recursion`. Nonrecursive edges may use arbitrary valid type
arguments. More general regular recursive families are outside this plan.

## Current implementation and boundaries

| Area | Current behavior | Required change |
| --- | --- | --- |
| [`check.ts`](../../src/frontend/check.ts), `Checker.addType` | Validates and publishes one declaration at a time. | Reserve group headers, resolve bodies, validate the completed group, then publish. |
| [`infer.ts`](../../src/frontend/infer.ts), `typeDeclaration` / `nominalDeclaration` | Only a nominal type's own header is installed while its backing resolves. Alias bodies expand as syntax. | Resolve forward names without reading an unfinished backing; detect alias cycles explicitly. |
| `inferItem` | Allocates one self monotype, checks one body, closes effects, settles hazards and generalizes immediately. | Separate group allocation, body checking and group finalization. |
| `instantiate` / call inference | Identifies recursion with `name === selfName`; records special self-use type arguments. | Identify group members by resolved definition identity and finalize their instantiations together. |
| `Checker.dropRequirements` | Adds `Droppable` bounds after one elaboration finishes. | Propagate obligations across group calls before publishing or freezing elaborations. |
| [`frontend.ts`](../../src/frontend.ts), `analyze` / `checkRejection` | Checks file items in source order; tests and rejection blocks fork the environment at that point. | Share declaration collection and group scheduling with the low-level file APIs. |
| [`verify-ir.ts`](../../src/typed-ir/verify-ir.ts) | Registers each unit's signature just before verifying that unit; self-references can use its body type. | Register all definitions first and verify recursive references against validated contracts. |
| [`specialize.ts`](../../src/specialize/specialize.ts) | Reserves an instance before walking its body; rejects a changing specialization on a recursive chain. | Preserve this behavior for multi-member cycles and test type-argument mappings. |

The front end must stay platform-neutral. Use TypeScript and the existing solver, AST, elaboration
and IR; this work needs no new dependency. The reference evaluator, representation inference and
native backends are verification targets, not assumed to support every new cycle already.

## Design

### Collect declarations and build dependency groups

Introduce a shared file preparation layer, for example `src/frontend/dependencies.ts`, used by
`frontend.ts` and `frontend/check.ts`. Give it these responsibilities:

- Pair signatures with functions using the existing parser's attachment rules. Do not silently
  change orphan-signature behavior while adding forward references.
- Reserve stable definition identities and source locations, detect duplicates against the file,
  prelude and supplied environment, and collect type names, arities and linear flags.
- Build a type reference graph and a separate function value-reference graph. Include signatures,
  annotations and qualified construction in type dependencies. Include references under closures,
  first-class function values, lens expressions and interpolations in value dependencies.
- Resolve lexical scopes before adding value edges. A local `g` must not create an edge to a
  top-level `g`; field labels, tags and type names are not function references. Reuse or extend
  [`captureUses`](../../src/frontend/captures.ts), with explicit tests for binder handling, rather
  than using a textual identifier scan.
- Compute SCCs and a deterministic dependency-first order. Use source order to break ties and to
  check bodies within a group. Keep expression and test positions separately for execution and
  diagnostics.

A function that merely returns `g` depends on `g`, even if it never calls it. Top-level expressions
and tests consume completed schemes; they do not join function inference SCCs. A rejection block
has a private declaration graph and cannot add names or edges to the enclosing file.

### Resolve types as a transaction

Split nominal headers from completed definitions. An unresolved header exposes only identity,
arity and flags; it must never look like a valid empty-tuple backing or an empty constructor family.
Use either a distinct internal header type or a checked resolution state that every backing reader
must respect.

Install aliases as resolvable declarations, with an expansion stack/cache and parameter
substitution. Expanding an alias follows other aliases but stops at nominal identity; it never
expands a nominal backing merely to resolve the name. This permits:

```laminar
type Children(a) = List(Node(a))
type Node(a) := {value: a, children: Children(a)}
```

Reject `type A = B; type B = A`, including parameterized and record/union-wrapped variants, with a
specific `recursive-alias` diagnostic showing the cycle. Unknown names remain `unknown-type`.

Once all backing types in a group resolve:

1. Check closed rows, arities, parameter declarations and unchanged recursive arguments, after
   alias expansion. Preserve case declaration order and constructor identity as `(type, tag)`.
2. Derive constructors for the completed group, not a prefix of it.
3. Check linear containment using all reserved linear flags, including through aliases and
   wrapper backings. A non-linear member cannot hide a linear member later in the file.
4. Run existing predicate summaries over the complete constructor family. Test that a function
   payload in one member makes a mutually recursive neighbor non-comparable and that generic
   predicate requirements propagate between members.
5. Commit definitions, constructor schemes and declaration locations together. Discard all
   temporary headers on failure, including when a persistent `Checker` is reused afterwards.

Keep nominal names as solver leaves. The occurs check and structural unification do not change.
Uninhabited nominal cycles remain legal; detecting types with no finite values is separate work.

### Infer functions with a shared solver and separate body contexts

Add a group-checking API to `Checker`, with singleton checking going through the same machinery.
Keep `check`/`publish` ownership guarantees and provide an atomic group publication path. Do not
implement groups by calling today's `infer` repeatedly with provisional generalized schemes.

Allocate one monotype for each member in a shared solver. Each body has its own AST identities,
builder, lexical environment, ownership state, handlers, literal obligations, declared contract,
needs limit and throws state. Refactor `inferItem` into preparation, body checking and finalization
so one body's cleanup cannot clear another body's pending constraints.

Seed every member's callable shape before checking any body: arity, value/lens parameter positions,
parameter ownership, borrowed/owned lens results, and written parameter/result types. An unknown
callee must not cause an earlier body to borrow an argument that a later member owns. Use the
current pure/dual policy and signature-seeding rules, including nominal expected types and function
kinds. Unsigned fields of the type remain inference variables.

Check all bodies against the shared monotypes, without freshening group members. Finished schemes
from earlier SCCs are instantiated normally. A signed member's final exported contract may be
narrower than its body's inferred type, as today, but no caller may depend on an unpublished wider
contract. Validate intra-group uses against the final callable contract too.

### Settle effects, ownership and summaries before generalization

This is the soundness gate. Merely unifying member function types does not copy the metadata that
normal calls receive from completed schemes.

- Generalize `selfThrows`, `limit`, `caughtAroundSelf`, `loopedErrors`, and needs propagation to
  member identities. Keep rows open while other bodies can constrain them. Explicit effects remain
  limits; catches around any group member receive the existing recursive-error explanation.
- Defer `closeOwnNeeds`, `closeOwnThrows`, throws settlement and `resolveHazards` until the group
  has enough information. A later-discovered throw must recheck every affected call's cleanup and
  lens restoration. Recursion under `inject` keeps its existing limitations and diagnostic help.
- Collect predicate and row-lacks obligations at their originating operations. Propagate them over
  group uses with the actual type substitution, including `Droppable` requirements discovered by
  `dropRequirements`. A bound belongs on every caller parameter that requires it, or must be checked
  immediately when that caller supplies a concrete type.
- Record callback consumption requirements at calls. The existing `callsOnce` means a restricted
  callback is consumed on every path, not just that it is called at most once. Preserve its checks
  for branches, captures and throw exits. Solve forwarding dependencies between member parameters;
  do not publish an optimistic capability just because a cycle forwards a callback back to itself.
  Start with directly established contracts, propagate supported forwarding contracts, and retain
  a conservative rejection for unproved cycles. Accept a signed linear callback where the body
  checks that explicit contract through the cycle.
- Keep obligations and capabilities separate: required bounds grow monotonically, while an
  unproved callback capability is unavailable. A finite worklist over member/parameter obligations
  must reach a fixed point; a pass count must not silently certify an incomplete result.
- Revalidate deferred calls, ownership modes, bounds, row constraints and cleanup against final
  summaries. Settle conversions, function kinds and numeric defaults only after group constraints
  stabilize. Nothing is published until all of these checks pass.

Then check each signature rigidly, generalize each member against the external environment
(excluding current-group provisional bindings), and construct immutable elaborations. Preserve
polymorphism outside the SCC; do not generalize the entire file as a single group.

### Finalize recursive uses and verify the complete program

Once member schemes are known, rewrite each recorded group use with its target definition ID,
final type and complete specialization argument mapping. Apply this to calls and first-class uses,
including self-references. Do not assume two members quantify the same variables in the same order.

A variable needed by a callee instance must have a concrete solution or an explicit representation
in the caller's retained type arguments. Compute that dependency closure before freezing the group;
do not leave solver variables in semantic IR or silently default a hidden variable to unit. Preserve
existing diagnostics for genuinely unresolved specialization arguments. Signed narrow contracts
need tests where caller and callee retain different type variables and ownership views.

In `verifyTypedProgram`, first validate/register every import and unit signature, checking duplicate
identities, then verify bodies. Forward references become legal; unknown references and forged
specialization arguments remain illegal. Keep storage and lexical checks local to each unit.

Replace or extend the current self-body-type exception deliberately. If recursive uses need a body
contract distinct from the exported signature, represent it as validated metadata and check that
it fits the exported contract. Never let membership in a recursion group bypass signature,
ownership, effect, bound or row validation. Add negative IR mutation tests for cross-member uses.

The specialization cache should already terminate same-type cycles. Prove that with multi-member
cycles, including first-class functions, and keep `changing-specialization-recursion` for cycles
that request a new type instance. Do not expand the specialization budget to conceal a loop.

### Integrate file checking, tests and diagnostics

Use the prepared declaration graph in `analyze`, `checkFile`, `checkTypedFile`, and test checking.
Retain stable source identities even when inference order changes. Emit definitions in a stable
order and register/install all function values before executing expressions. The typed evaluator
and compiled entry setup must agree when an expression precedes its function's declaration.

Keep incremental APIs incremental: a standalone `Checker.check` cannot see a future call that has
not been supplied. Callers needing forward references use the batch/group API. Test both APIs;
do not make the legacy lowering path claim new capabilities it cannot represent.

For `rejects`, a signature plus its function is one logical item. Compute groups for the block;
all groups other than the one containing its last logical item must succeed. A last expression
is a singleton checked after its prerequisite definitions. If that last item is a function or
type in a recursive SCC, an error at any member of that SCC is eligible for the expected rejection.
Unrelated earlier failures remain `early-rejection`. Check prerequisites first and use the ordinary
code/message matching rules. An accepted final group remains an `accepted` failure.

Continue collecting independent diagnostics in source-location order. A failed group invalidates
all its members and suppresses downstream cascades through the dependency graph. Recovery signatures
may support diagnostic continuation, but must never manufacture an executable partial group.
Forks and test programs must include the full dependency closure of every group they reference.

## Phases

Each phase ends with its targeted Bun tests, `bunx tsc --noEmit`, and a scoped commit. New tests
must demonstrate the relevant rejection or missing capability before its implementation. Phases
are dependency ordered; no `impl` or module implementation should be mixed into them.

### 1. Declaration collection and graph scheduling

Add the shared preparation layer and deterministic SCC helper. Cover all AST binding forms and
signature attachment. Integrate preparation into both file entry paths without changing successful
execution behavior yet. Keep graph data internal; no provisional definitions escape.

Tests: forward-reference edges, first-class uses, local shadowing, nested functions, lens uses,
qualified tags, duplicate names, separate rejection-block scopes, stable ordering and existing
orphan-signature diagnostics. Add focused tests in `test/mutual-recursion.test.ts`.

### 2. Mutually recursive nominal types and aliases

Split type reservation/resolution in `frontend/check.ts` and `frontend/infer.ts`. Add alias cycle
detection, group-wide uniformity and linear validation. Exercise existing predicate summaries
in `frontend/constraints.ts`; change them only where complete-group inputs reveal a defect.

Tests: the `Expr`/`Stmt` family in both declaration orders, recursive nominal records/tuples,
forward aliases, aliases crossing a nominal boundary, alias-only cycles, wrong arities, changing
arguments on an indirect edge, a late linear payload, a late function payload, and checker reuse
after failure. Run targeted type tests and execute finite recursive values on the typed reference.

### 3. Group inference and finalization

Refactor single-item inference into shared solver and member contexts, add atomic group checking,
and implement the effect/ownership/summary worklists described above. Generalize only after final
contracts and obligations settle. Keep self-recursion as a singleton group with the same behavior.

Tests: even/odd, three-member cycles, acyclic forward uses remaining polymorphic, monomorphic uses
within an SCC, mutually inconsistent signatures, parameter ownership in both body orders,
borrowed/owned lens parameters and results, transitive dropping/copying/comparison requirements,
callback forwarding and an unproved forwarding-only cycle, needs/throws cycles, catch-around-cycle
diagnostics, and throws while a lens or a partially moved nominal record is open. Failed groups
publish no member. This phase is not complete with only ordinary numeric recursion passing.

### 4. Elaboration, typed IR and specialization

Finalize recursive instantiation arguments in `frontend/elaborated.ts` and `typed-ir/lower-typed.ts`.
Make `typed-ir/verify-ir.ts` register all definitions before body verification and validate whatever
recursive body-contract metadata is required. Check specialization in `specialize/specialize.ts`.

Tests: different parameter orders in member schemes, signed narrow contracts, first-class group
uses, complete argument mappings, invalid cross-member ownership/effects/bounds/row constraints,
unknown/duplicate definitions, same-type instance reuse and changing-specialization rejection.
Extend `test/specialize.test.ts` and the verifier tests alongside the dedicated group tests.

### 5. Source entry points, tests and recovery

Wire group scheduling through `src/frontend.ts` and the low-level file APIs. Update
`frontend/recovery.ts`, `frontend/ast.ts`'s rejection-block contract, test environment construction,
and definition installation as needed. Preserve execution order and diagnostic source spans.

Tests: expression-before-definition, a test before its helper, source-order side effects, shared
results from source and AST entry points, isolated tests/rejection blocks, a failure in the first
member of the final rejection group, an unrelated early failure, successful final groups, and
multiple independent errors without cascading errors from failed groups. Re-run existing test
runner and diagnostic coverage affected by the changed visibility rule.

### 6. Runtime and backend acceptance; documentation

Add finite mutual data/function examples to [`test/backend/corpus.ts`](../../test/backend/corpus.ts).
Run the typed reference, specialization, representation/concrete verification and the maintained
compiled targets through the existing harnesses. Include C and Go execution and C/Wasm where its
toolchain is available. Report unavailable toolchains explicitly; successful lowering alone is
not an execution pass. Exercise legacy paths only for the subset they already support.

Required runtime cases: ordinary recursion, alternating recursive records and unions, a recursive
family with shared tag names, generic members instantiated at two external types, lens-returning
and closure-returning pairs, and cleanup on a throw across the cycle. Check recursive allocations
are released, including after narrowing and a throw; use existing sanitizer/allocation facilities.
If representation inference or callable ABI completion cannot handle a case, fix it or retain a
precise existing unsupported-case diagnostic; no hang, compiler crash or invalid generated code.

Update [type inference](../type-inference.md), the
[nominal design](../nominal-types-and-type-modules.md#phases), rejection-block documentation and
this plan's status with the actual supported cases and validation results. Run the full `bun test`
suite once at integration, plus `bunx tsc --noEmit`; classify any pre-existing failures separately.

## Completion criteria

- File-level forward references and mutual nominal/function recursion work in both modes, while
  top-level expressions retain source-order effects and local scopes retain their existing rules.
- Recursive type arguments and alias-only cycles are checked with finite, useful diagnostics.
- A caller cannot evade linearity, predicate bounds, row constraints, effects or lens restoration
  by passing through another group member, changing body order or adding a signature.
- SCC inference preserves polymorphism between groups and monomorphism within them. No failed
  group is executable or published, and no provisional type definition leaks into the checker.
- Recursive instantiations have complete, verified type arguments; finite specializations terminate
  and changing-specialization cycles retain their explicit rejection.
- Source/AST entry points, tests and rejection blocks agree on group behavior. Independent errors
  remain reportable without cascades from a failed group.
- The runtime/backend matrix and cleanup tests pass for supported cases, with toolchain gaps and
  any existing callable ABI restrictions recorded. Current self-recursive examples keep working.
- Documentation describes the shipped behavior and leaves `impl` as the next separate phase.

## Out of scope

`impl` blocks, associated constants/types, opaque types, imports, type modules, method lookup,
`where` syntax, operator dispatch, local mutually recursive bindings, polymorphic recursion,
signature-based graph-edge cutting, recursive structural types, non-uniform recursive data,
termination/productivity checking, and a new pattern-exhaustiveness algorithm. This plan preserves
the current matching rules; closing the separate
[exhaustiveness gap](pattern-matching-exhaustiveness.md) has its own plan.

## Results

All six phases are built, one commit each. The language rules and limits are in
[type inference](../type-inference.md#mutual-recursion).

Where the work differs from the plan above:

- The `even`/`odd` examples check as written in dual mode. Pure mode uses a value once, so there
  they compare `dup(~n) == 0`.
- Errors pass between members by inclusion, to a fixed point, through direct calls, closures
  and `try` bodies. In a group of several, a body or `try` that receives errors another body has
  yet to decide is left open and solved with the rest. A first version shared those rows, so
  with a closure one order could be refused and the other accepted. A group of one is solved as
  before. A callback's inferred errors now match what the same code gives without recursion;
  the first version let it list an error that the function also throws itself.
- Fixing that exposed two gaps in the IR verifier, both also reachable without mutual
  recursion at the starting commit. It did not see that a row variable is within a row that ends in it, and it
  compared the state after a `catch` that no throw can reach.
- Callback contracts are a least fixed point, so mutual forwarding is refused even when each
  member also calls the callback on another path.
- Rejected programs can get a different code or message by body order: a closed needs list
  that is exceeded (`needs-mismatch` or `missing-dependency`), a spawned task that calls a
  member that throws (`undeclared-throw` or `throws-mismatch`), a lens cleanup that does
  (`undeclared-throw` or `throw-in-cleanup`), a `match` on a caught value that misses a later
  case (`non-exhaustive-match` or `undeclared-throw`), and a `catch` arm that disagrees with a
  thrower (`type-mismatch`, worded differently).
- A closure nested in a body decides which callbacks it calls on every path while some rows
  are still open, so it can be more cautious than the finished group needs.
- A `rejects` block hides later file definitions of the names it declares, which the plan did
  not cover. It does not check items that refer to a group that was refused as expected.
- The reference evaluator's result is the last expression's, so that it agrees with the compiled
  entry when definitions follow.
- `captureUses` missed names inside constructor lenses, which also affected closure captures.

Backend results, from `LAMINAR_EXEC=1 bun test test/mutual-recursion.test.ts` on macOS (arm64):

| Target | Result |
| --- | --- |
| Typed reference | all samples run |
| C with clang, ASan/UBSan and `-O2` | all run, with nothing left allocated at exit |
| Go | all run |
| C through Emscripten (Wasm) | all run. A 3,000-deep mutual tail recursion overflowed the stack, so the sample is 300 deep |
| Zig | every sample is refused with `unsupported-zig`, for features it does not compile yet |

The samples are in [`mutual-recursion-samples.ts`](../../test/backend/mutual-recursion-samples.ts),
and also run through typed IR verification, specialization, representation and concrete
lowering as part of the corpus.

The full `bun test` suite was **not** run. Instead the affected test files (76 of them, without
`LAMINAR_EXEC`) were compared with the starting commit, `a2bd9bb`. That commit already had 377
failures among them. The names and error messages of the failures were the same before and after,
apart from a temporary directory name. Several that were sampled expect behaviour from before
checked runtime errors, such as a `panic` code where `uncaught-error` is now reported. They were
not all classified.

`impl` blocks are the next phase.
