# Plan: explicit `where` clauses

Status: complete (2026-12-03); all five phases delivered. Implements phase 9 of the
[nominal types and type modules design](../nominal-types-and-type-modules.md#generic-code-and-where).
It follows the completed phase 8 [method calls plan](../done/method-calls-plan.md). Its execution
and documentation gate passed before this work, and was revalidated during phase 1. Examples
below describe the delivered behavior. Clauses check and execute across modules and every
backend in the method-call execution gate, with default and exact integers.

## Port to current `main` (2026-12-23)

The branch was merged after 759 commits of `main`, including the effects system, the decomposed
inferencer, item and unit caches, constants, hot reload and tree-sitter generation. The phase logs
below describe the original work. What differs now:

- **Effects.** A bare `=>` in a clause lets the method perform nothing, as well as throw and need
  nothing. `={!e}>` with a variable of the signature passes effects through. The clause types are
  generalized and instantiated together with the signature, so they share its effect variables
  and limits (`withMethods` in `src/core/semantic.ts`).
- **Evidence is resolved once, before constants are evaluated**, by `resolveMethodEvidence`
  (`src/specialize/method-evidence.ts`). It instantiates only definitions with a clause, as
  `<definition>~<hash>`, and leaves every other definition its identity, which constants, hot reload,
  the REPL and the unit caches go by. The reference evaluator, the specializer and the emitters no
  longer see evidence.
- **Grammar.** `ConstrainedType` is an ordinary recursive rule in place of the re-parse of `any`
  parts, so that tree-sitter generation can read it. A constraint's receiver is a name.
- **Dependencies.** Edges to members follow the clauses of the methods that satisfy a clause.
- **Caches.** Interface fingerprints include clauses. The item codec and key versions went up.

## Goal

Let a generic function call a method on a type it does not know, by stating what it needs:

```text
join :: (List(a)) => String where [a.show : (a) => String]
fn join(items) {
    match items {
        [] -> ""
        [item, ...rest] -> "${item.show()};${join(rest)}"
    }
}

type Name := String
impl Name { fn show(Name.(s)) { s } }

join([Name.("a"), Name.("b")])
```

`join` is checked once, against the clause. Each use finds `T.show` for its concrete `a`, and
specialization turns the call into a direct call of that member. There are no run-time
dictionaries, and the linear IR and backends see nothing new.

## Decisions

### Carried from the parent design

- Constraints are written, never inferred. `fn f(r) { r.get() }` with no signature still infers a
  record with a function field.
- A constraint states a whole function type: ownership of each parameter, what it throws and what
  it needs.
- A type satisfies a constraint by having a visible member of that name and a fitting type. There
  is nothing to implement or register. Since only a type's own module gives it methods, there is at
  most one `T.m`.
- A type variable that appears only on the right of a constraint is determined by the member
  found. In `where [c.get : (c, Int) => item]`, the member decides `item`.
- Operators stay built in.

### Decided for this plan

Confirmed on 2026-12-03.

- **A bare `=>` in a constraint needs nothing and throws nothing.** A definition's signature
  infers from a bare `=>`, but a constraint has no body to infer from. This matches `:=`
  declarations and dependency types. To pass effects through, share a row with the outer arrow:

  ```text
  each :: (List(a)) ={e}> () where [a.visit : (a) ={e}> ()]
  ```

### Adopted defaults

Adopted in phase 1 on 2026-12-03. The first two change what programs mean.

1. **A member fits a constraint where `T.m` would be accepted as an argument of that function
   type.** The rules for [using one function type as another](../done/type-inference.md#using-one-function-type-as-another)
   apply, so a member may throw or need less than the clause allows. No second subtyping relation.
2. **Only nominal types and builtin types with members satisfy a constraint.** A record with a
   function field `show` does not. A field and a method are called with different arguments.
3. **A clause goes only on the signature of a named function**, at top level or in an `impl`. Not
   on constants, type declarations, parameter annotations or unnamed functions.
4. **The left of a constraint is a type variable of the signature**, written `a.name`. Not
   `List(a).name`, a concrete type or a row variable. It must appear in the parameters or result,
   or be determined by an earlier constraint.
5. **The first parameter of the constraint type is that variable, passed plainly.** This is the
   method-call eligibility rule. Lens receivers and zero-argument members are not expressible.
6. **A constraint is used only by dot call.** `x.show()` where `x : a`. No `a.show(x)`, no
   `let f = x.show`. A lowercase `a.show` already reads as a field of a local `a`.
7. **One constraint per variable and name.** Two different types for `a.show` are an error.
8. **A caller that is itself generic must state the constraint again.** Calling `join` at `b`
   needs `where [b.show : (b) => String]` on the caller. Nothing propagates it automatically.

`printScheme` already prints built-in bounds after `where`, as in `where Numeric(a)`. Print method
constraints in the source form and keep both readable together:
`(List(a)) => String where [a.show : (a) => String], Droppable(a)`. A printed built-in bound is
still not accepted as source.

## Approach

A constraint behaves like a hidden function parameter in the checker, and like a compile-time
argument to specialization.

### Syntax

Extend the `decl` rule in [`laminar.cst`](../../src/frontend/laminar.cst) with an optional
`where [name.member : Type, ...]`, then regenerate with `bun run laminar-parser`. `where` means
something only after a signature's type, so it should not be reserved, like `const` and `impl`.

Spaced types lex as one flat list. Phase 1 splits that list at contextual `where` and parses the
preceding tokens with the existing `Type` rule. Keep `where [` on the signature line. The contents
may use commas on one line or one constraint per line within the brackets; the formatter keeps
that layout and prints `a.show: (a) => String`. A separate `where` line is not a continuation in
the current lexer and is refused. `where` remains an ordinary value/member/type-variable name;
parenthesize a result type variable called `where` when adding a clause.

### Checking the constrained function

The clause is lowered to a list on the signature: receiver variable, member name, function type.
Its variables are rigid with the rest of the signature.

In [`infer.ts`](../../src/frontend/infer.ts)'s `call`, a method candidate whose receiver is a
rigid variable with a matching constraint selects that constraint. The callee has the stated type
and goes through the ordinary call path, so moves, lens restoration, throws, needs and cleanup
follow from the type. `callsOnce` assumes nothing about its callback parameters.

A rigid receiver with no matching constraint is `missing-constraint`, with the clause to add. A
function with a clause must have a signature by construction, so there is no unsigned case.

### Satisfying constraints at a use

Every instantiation of a constrained scheme, whether a call or a value use, creates one pending
requirement for each constraint. When its receiver becomes:

- **a nominal type:** look up the member as [`methods.ts`](../../src/frontend/methods.ts) does,
  instantiate it, and apply default 1. The member's own bounds and constraints become new
  requirements.
- **a rigid variable of the caller:** match the caller's clause for that name.
- **anything else, or nothing by the end of the group:** report `unsatisfied-method` or
  `ambiguous-constraint`, at the use.

Waiting until the receiver is known is safe for ownership and effects, because the caller already
took those from the constraint type. Only types that the member determines, such as `item`, can be
missing. So solve each requirement as soon as its receiver is known, and again before anything
that needs a known type, such as a method call on an `item`. Where that is still too late, ask for
an annotation. Do not re-check a body.

A member such as `Box(a).show` may itself require `a.show`. Solving then recurses on a smaller
type. Bound the depth and report the chain; a requirement that grows is the same fault as
`changing-specialization-recursion`.

### Dependency order

[`dependencies.ts`](../../src/frontend/dependencies.ts) orders definitions before types are known.
A use of `join` may need `Name.show` checked first, though the source never says `show`.

So a reference to a constrained function contributes an edge to every local member with a name in
its clause, as a `.show(` call does now. Clauses are syntax, so local ones are available when the
graph is built. Names from imported clauses must be passed in with the imported interfaces.

This can make groups larger, and calls within a group are not polymorphic. A generic `join` that
lands in one group with a member that uses it at a second type would be refused. Test this early.
If it happens in ordinary code, let a complete signature cut edges, which the parent design
already names as a later refinement.

### Typed IR and specialization

| Part | Change |
| --- | --- |
| `Scheme` in [`types.ts`](../../src/frontend/types.ts) and `IRScheme` | a list of method constraints over quantified parameters |
| Body | a callee that names constraint `i` |
| Instance of a constrained definition | one piece of evidence per constraint: a member instance, with its type arguments and its own evidence, or constraint `j` of the enclosing definition |
| [`verify-ir.ts`](../../src/typed-ir/verify-ir.ts) | check the count, each evidence type against the constraint, and that forwarded indices exist |
| [`specialize.ts`](../../src/specialize/specialize.ts) | substitute evidence, replace constraint callees with direct instances, and include evidence in the cache key |

The checker records the evidence, so specialization never looks a method up by name. After
specialization there are no constraints and no evidence, and the verifier should require that.

### Modules and opacity

A constrained function may be given a type that its own module has never imported. The evidence
then points at a member of a third module, so linking must carry that definition even though no
source in between names it. [`module-check.ts`](../../src/module-check.ts) collects imports from
what source refers to, so this needs its own path.

Lookup happens where the requirement is solved, among the members public there. An opaque type
satisfies a constraint with its public members. A private type may satisfy one inside its own
module. A public signature's clause may not mention a private type, by the existing leak check.

## Current integration points

From reading the code on 2026-12-03; the list may be incomplete.

- [`check.ts`](../../src/frontend/check.ts): signature publication, `methodMember` lookup, and the
  JSON comparison of recovered and checked contracts, which must include constraints.
- [`types.ts`](../../src/frontend/types.ts): scheme import, instantiation, generalization and
  printing. [`constraints.ts`](../../src/frontend/constraints.ts) holds the built-in predicates.
  Method constraints carry types and evidence, so keep them apart from `Bound`.
- `checkContract`, `retainArguments` and `droppable` in `infer.ts`: type variables reached only
  through a constraint must stay parameters, and a recursion group forwards evidence between
  members.
- Deferred type errors: [`recovery.ts`](../../src/frontend/recovery.ts) and `recoverySignature`
  publish an interface without a body, which must keep its clause. An unsatisfied requirement must
  trap like other type errors.
- [`elaborated.ts`](../../src/frontend/elaborated.ts),
  [`lower-typed.ts`](../../src/typed-ir/lower-typed.ts) and
  [`print-typed.ts`](../../src/typed-ir/print-typed.ts) carry and show the new records.
- [`lower-needs.ts`](../../src/specialize/lower-needs.ts) and
  [`lens-specialization.ts`](../../src/specialize/lens-specialization.ts): check whether each runs
  before or after constraint callees are replaced, and whether the typed reference evaluator ever
  sees an unspecialized one.
- Build cache keys, the playground's inferred types panel and syntax highlighting.

## Phases

### 1. Syntax and signatures

Confirm the defaults. Prototype the grammar, regenerate the parser, and carry clauses through
`impl` expansion, module renaming and signature seeding. Validate the clause itself.

Until phase 2, refuse a well-formed clause with `where-not-supported`, so that none is silently
ignored.

Validation: parser snapshots for one and several constraints, line breaks and `where` as an
ordinary name; each rejected form in defaults 3 to 7, as `rejects` blocks where possible.

#### Phase 1 results (2026-12-03)

Adopted all eight defaults above. Added source constraint records, contextual grammar and generated
parser/highlighting metadata. Single and multiple constraints, multiline bracket contents and the
formatter's output have parser snapshots. Ordinary uses of `where` still parse as before.

Clauses survive `impl` expansion, constant conversion and module identity rewriting. Referenced
concrete types contribute dependency edges even when mentioned only in a clause. The signature
preparation and recovery paths validate receiver scope/kind, function types, the plain first
parameter and duplicate variable/member pairs before checking the body. Invalid shapes report
`invalid-where-clause`; invalid types use the existing annotation diagnostics. Well-formed clauses
report `where-not-supported`, including in modules and `rejects`, so no constrained interface is
published without its requirements. No solver or scheme evidence representation is added yet.

Prerequisite gate: the completed method-call plan already records execution and documentation
results. Revalidated its shared execution fixtures, CLI commands and browser catalog after the
parser changes:

```sh
TMPDIR=/private/tmp EM_CACHE=/private/tmp/laminar-phase4-emcache LAMINAR_EXEC=1 bun test \
  test/method-calls-integration.test.ts test/module-backends.test.ts
# 286 pass, 0 fail; reference, pure linear/JS, sanitized/optimized C, Go, Wasm,
# both integer modes and the existing Bun/Node TypeScript batches
```

Phase 1 validation:

```sh
bun test test/where-clauses.test.ts test/method-calls.test.ts test/impl.test.ts \
  test/parser-recovery.test.ts test/syntax-sugar.test.ts test/module-interfaces.test.ts \
  test/mutual-recursion.test.ts test/deferred-type-errors.test.ts
# 972 pass, 216 optional execution checks skipped, 0 fail; 3 parser/formatter snapshots
bunx --no-install tsc --noEmit
bun run web:build
# both pass; existing web bundle-size advisory remains
```

The new suite itself has 9 passing tests, including rejection blocks for invalid receiver,
row-variable, whole-function and first-parameter forms, duplicate constraints and constant
signatures. Types, parameter annotations, unnamed expressions and applied receivers are refused
by syntax where no clause is allowed. Phase 2 will replace the temporary unsupported diagnostic
with constraint checking; adopted member-fit and nominal-only satisfaction semantics belong there.

### 2. Checking, in one file

Check constrained bodies, solve requirements, forward constraints, add dependency edges and print
schemes. Execution is not required.

Validation in both policies: a satisfied and an unsatisfied use; forwarding through a generic
caller; recursion and mutual recursion; a determined `item`; `Box(a).show` requiring `a.show`;
throws and needs rows; `mut` parameters and a `Droppable` bound alongside a constraint; a
constrained function used as a value; a member that does not fit, with both types in the message.

#### Phase 2 results (2026-12-03)

Constrained bodies now check against their stated method types. Scheme constraints share variables
with the signature, survive generalization and rehoming, and are compared rigidly with the body
contract, including variables reached only through constraints. Bare constraint arrows need and
throw nothing. Scheme printing includes source-form clauses alongside built-in bounds, and counts
shared effects rows across the signature and clauses.

Each call or value instantiation creates pending requirements. Solving selects visible nominal or
builtin members, forwards a caller's written clause, and recursively checks the selected member's
own requirements and built-in bounds. It runs before receiver selection, after calls determine
types, and before group publication. Missing clauses, structural receivers, unresolved receivers
and non-fitting members are refused; member-fit errors show both types. Recursive requirements
have a bounded search and report their chain. The selected function uses the ordinary widening,
kind and ownership conversion rules rather than a separate subtype relation.

References to local constrained functions add conservative edges to same-named local members,
including value uses and unused clauses. An early regression confirms that a cycle merging a
generic function with a member at another type is refused, preserving the existing monomorphic
group rule. Imported-clause edges are still part of phase 4's module integration.

The where-clause suite now has 36 tests. The phase 2 cases run through `analyzeUnit` in both
policies, without requiring execution. They cover satisfaction and refusal, forwarding, recursion
and mutual recursion, determined results (including chained dot calls), nested generic members,
throws and needs rows, function values, owned callback parameters, `Droppable` beside a clause,
selected-member bounds, member-fit diagnostics and recursive requirement termination. Existing
parser/formatter snapshots are unchanged. Constraints currently use temporary checker callee
bindings; phase 3 replaces them with typed IR callees and records solver evidence. This stage
intentionally does not provide executable constrained programs.

```sh
bun test test/where-clauses.test.ts test/method-calls.test.ts test/impl.test.ts \
  test/parser-recovery.test.ts test/syntax-sugar.test.ts test/module-interfaces.test.ts \
  test/mutual-recursion.test.ts test/deferred-type-errors.test.ts
# 999 pass, 216 optional execution checks skipped, 0 fail; 3 existing snapshots
bunx --no-install tsc --noEmit
# pass
```

### 3. Typed IR and specialization

Record evidence, verify it and specialize it away. Run through the reference evaluator, then the
other backends.

Validation: the typed IR of `join` at two types holds two instances with direct member calls and
no leftover constraint; the verifier rejects wrong, missing and extra evidence; changing types in
recursion is still reported.

#### Phase 3 results (2026-12-03)

The checker now retains selected member instances, their type arguments and nested evidence, or
an index forwarding a clause of the enclosing definition. Synthetic checker occurrences lower to
explicit indexed constraint callees rather than unresolved global definitions. Signature clauses
survive elaboration, import-scheme conversion and typed lowering; the typed printer shows clauses,
indexed callees and their evidence.

The typed verifier checks clause shape and scope, duplicate clauses, evidence counts and types,
member bounds and nested evidence, and forwarded indices. Member-fit verification uses the same
ownership and effect-widening rules as ordinary function use. Specialization substitutes forwarded
evidence, resolves callees directly from recorded instances, includes evidence in its cache identity,
and removes constraints and evidence. A member with fewer effects receives the existing `widen`
adapter. No method-name lookup or runtime dictionary is introduced.

Reference evaluation, linear compilation and TypeScript's semantic entry boundary resolve evidence
through a form-preserving specialization mode; this keeps their records, unions and dependency rows.
C, Go and Wasm use the existing concrete-specialization boundary. The linear IR and backend operation
sets are unchanged. Programs without clauses keep their existing generic path and specialization keys.

New regressions cover recursive `join` specialized at two nominal types, direct member callees with
no surviving evidence, malformed/missing/extra evidence, invalid forwarding, evidence-sensitive cache
identity without a second lookup, forwarding and mutual recursion, function values, nested generic
members, determined results, effect widening and shared throws/needs rows in both policies. The
existing changing-specialization recursion test still passes. Module linking and recovery remain
phase 4 work.

```sh
bun test test/where-clauses.test.ts test/method-calls.test.ts test/impl.test.ts \
  test/parser-recovery.test.ts test/syntax-sugar.test.ts test/module-interfaces.test.ts \
  test/mutual-recursion.test.ts test/deferred-type-errors.test.ts test/specialize.test.ts
# 1069 pass, 218 optional execution checks skipped, 0 fail; 3 snapshots
TMPDIR=/private/tmp EM_CACHE=/private/tmp/laminar-phase4-emcache \
  LAMINAR_BACKENDS=reference,linear,native,go,ts bun test test/where-clauses.test.ts
# 48 pass, 0 fail; reference, linear/JS, sanitized and optimized native C, Go,
# Bun/Node TypeScript, and Wasm in default and exact integer modes
bunx --no-install tsc --noEmit
# pass
```

Additional typed IR, throws, printer and optimization boundary/native checks produced 214 passing
tests and one existing failure: `external-runtime CLI artifacts remain byte-identical for both
baseline examples` compares generated checkout-qualified function names with older unqualified
example artifacts. The same failure was reproduced on unchanged phase 2 commit `22bbd12` in a
separate temporary checkout. Both printer snapshots passed; no example artifacts were rewritten.

### 4. Modules and recovery

Interfaces, imported constrained functions, imported satisfying types, the three-module case
above, opacity, and deferred type errors.

Validation: import aliases, nested types and diamonds; no loader needed for single-file programs;
a poisoned export with a clause traps where its cause is.

#### Phase 4 results (2026-12-03)

Published constrained schemes now contribute dependency edges to local satisfying members when
imported functions are called or used as values. The same metadata is available inside rejection
blocks. Public interface leak checks inspect the clause's types as well as the main function type,
so a private nominal cannot escape only through a constraint. Mutual-group recovery compares the
complete declared and checked contracts, including clauses.

Existing scheme import/lowering and whole-graph elaboration linking already retain constraints
and definitions reached only through evidence. New reference regressions verify this with a
constrained function and its satisfying type declared in separate modules neither imports from
the other, including function-value uses and recursively nested generic member evidence. No
additional source name or loader is introduced by evidence linking.

The new module suite has 29 passing tests across both policies. It covers import aliases and
exposed functions, transparent aliases, generic forwarding through an intermediate interface,
local-member ordering for imported calls and values, nested types and diamond imports, public
members on opaque types, private satisfying types inside their own module, refusal of members
not visible at the solving site, and private nominal leaks found only in clauses. Recovered
constrained exports and poisoned invalid clauses trap at their original source cause; mutual
constrained recovery retains valid siblings, and unsatisfied imported requirements defer at the
use. Single-file constrained checking needs no module host.

```sh
bun test test/where-modules.test.ts test/where-clauses.test.ts test/module-interfaces.test.ts \
  test/deferred-type-errors.test.ts test/method-calls.test.ts test/impl.test.ts \
  test/parser-recovery.test.ts test/syntax-sugar.test.ts test/mutual-recursion.test.ts \
  test/specialize.test.ts test/modules.test.ts test/module-backends.test.ts
# 1196 pass, 422 optional execution checks skipped, 0 fail; 3 existing snapshots
bunx --no-install tsc --noEmit
git diff --check
# both pass
```

The cross-backend module execution and documentation gate remains phase 5. The previously
recorded checkout-sensitive CLI byte snapshot issue was not re-run or changed in this phase.

### 5. Execution and documentation gate

Extend [`module-fixtures.ts`](../../test/backend/module-fixtures.ts) and run it on every backend
that the method calls gate covers, in both integer modes. Include a thrown error, a dependency, an
owned value and a determined result type, not only string results. Check CLI commands and
`bun run web:build`.

```sh
bun test test/where-clauses.test.ts test/method-calls.test.ts test/mutual-recursion.test.ts \
  test/module-interfaces.test.ts test/deferred-type-errors.test.ts test/module-backends.test.ts
bunx --no-install tsc --noEmit
LAMINAR_EXEC=1 bun test test/where-clauses.test.ts test/module-backends.test.ts
```

Document the rules in [type inference](../done/type-inference.md), mark phase 9 built in the parent
design, record results here and move this file to `docs/done/`.

#### Phase 5 results (2026-12-03)

Extended the shared module fixtures in both policies with imported constrained functions,
forwarding and function-value uses. Satisfying members from a third module are linked without
being imported by the generic module; opaque generic receivers determine Int, Bool and String
results. Additional fixtures share a dependency/throws row, restore a borrowed Int after a checked
throw, and transfer an owned linear opaque resource through a constrained member. Every fixture
runs with default and exact integers. The pure linear backend's existing dependency restriction
is asserted, and dual mode remains outside that backend's support.

The execution gate found a TypeScript narrowing defect: injection emits a callback, so TypeScript
cannot narrow a captured outer slot from `T | Empty` to `T` after lens restoration. Optimized
terminal reads now assert their verified result type for typed slots in functions with injection.
This preserves the existing runtime and move optimization, without introducing dictionaries or
backend operations. The new shared fixture is a strict generated-TypeScript regression in both
integer modes and on both Bun and Node.

Added a standalone example and CLI/browser integration. CLI check/test/run/emit covers imported
constraints, opaque satisfying members, unsatisfied requirements and representation refusal;
reference, JS and TypeScript runs agree. The browser catalog checks and emits C, Go and Wasm
without a loader. Documented clause syntax, satisfaction, forwarding, determined variables,
effects, ownership, diagnostics and specialization in the inference reference; parent phase 9
is marked built.

```sh
bun test test/where-clauses.test.ts test/method-calls.test.ts test/mutual-recursion.test.ts \
  test/module-interfaces.test.ts test/deferred-type-errors.test.ts test/module-backends.test.ts
# 600 pass, 460 optional execution checks skipped, 0 fail; 3 snapshots

TMPDIR=/private/tmp EM_CACHE=/private/tmp/laminar-phase4-emcache LAMINAR_EXEC=1 bun test \
  test/where-clauses.test.ts test/where-clauses-integration.test.ts test/module-backends.test.ts
# 387 pass, 0 fail, no skips; reference, pure linear/JS, sanitized and optimized C,
# Go, Wasm, and strict generated TypeScript on Bun/Node, with both integer modes

TMPDIR=/private/tmp EM_CACHE=/private/tmp/laminar-phase4-emcache \
  LAMINAR_BACKENDS=reference,linear,native,go,ts bun test test/where-clauses.test.ts
# 48 pass, 0 fail; includes explicit TypeScript and both Wasm integer modes

bun test test/where-modules.test.ts test/web-examples.test.ts test/web-inspect.test.ts
# 47 pass, 0 fail
TMPDIR=/private/tmp bun test test/ts/phase5.test.ts test/ts/phase6.test.ts test/ts/views.test.ts
# 17 pass, 0 fail; strict effects, ownership, views and generator regression batches
bun cli/laminar.ts check examples/where-clauses.lm
bun cli/laminar.ts test examples/where-clauses.lm --type-errors strict
# check passes; 2 tests pass
bunx --no-install tsc --noEmit
bun run web:build
git diff --check
# pass; web build retains its existing chunk-size advisory
```

All requested toolchains were available. No backend support was expanded. The checkout-sensitive
external-runtime byte snapshot failure documented in phase 3 was not rerun or changed; CLI
feature integration passes. No unfiltered repository-wide test run was used as a substitute for
the targeted gates. This plan moved to `docs/done/` after the execution and documentation gate.

## Completion gate

- A constrained function checks against its clause alone, and its callers need nothing but its
  published scheme.
- Each use either finds one visible member that fits, forwards the caller's own constraint, or is
  refused at the use.
- Ownership, throws, needs and cleanup match a version that takes the same function as an explicit
  parameter.
- No constraint or evidence survives specialization, and backend operation sets are unchanged.
- Programs without `where` check and compile as before.

## Risks and out of scope

| Risk | Where it is tested |
| --- | --- |
| The grammar cannot express the clause as written | phase 1, first |
| Conservative edges merge groups and lose polymorphism | phase 2, early |
| A type determined by a member is known too late for the code that uses it | phase 2 |
| A member reached only through evidence is not linked | phase 4 |
| A member's own bounds are dropped when it is chosen inside a generic caller | phase 2, both policies |

The parent design sizes this phase as large. Judge after phase 8 whether real code wants it: until
then, passing a function as a parameter does the same job.

The effects system has since added a third thing that a constraint's arrow states, and the bare
`=>` rule extends to it: what a clause does not allow, a member may not do.

Out of scope: inferred constraints, `where` on types or `impl` headers, structural types satisfying
constraints, lens or static members, `a.member` outside a dot call, user-defined operators or
equality, new builtin members such as `Int.show`, and run-time dispatch over mixed types.
