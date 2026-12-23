# Plan: explicit `where` clauses

Status: **implemented but never merged.** All five phases are committed at `7720c857` (2026-12-03),
five commits on top of `8a25e291`. That commit is on no branch; only a detached worktree holds it. It
adds `examples/where-clauses.lm`, `test/where-clauses-integration.test.ts` and docs, and its copy of
this plan is in `docs/done/`. `main` has none of it and has moved on by about 725 commits, including
graph-first checking, the inferencer decomposition and the shared backend core.

Next step: decide between porting those commits and reimplementing from this plan, using them as a
reference. Put a branch on `7720c857` first so that it cannot be lost. The phases below describe the
original work, and their file references predate the refactors.

Implements phase 9 of the
[nominal types and type modules design](../nominal-types-and-type-modules.md#generic-code-and-where).
Its prerequisite, the [method calls plan](../done/method-calls-plan.md), is complete.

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

### Proposed defaults

Confirm these in phase 1. The first two change what programs mean.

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

Spaced types lex as one flat list, and a long clause will want its own line. Prototype this first:
it is not known that the grammar can end a type at `where`, or continue a signature onto the next
line. Settle the accepted layouts and the formatter's output before any checker work.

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

### 2. Checking, in one file

Check constrained bodies, solve requirements, forward constraints, add dependency edges and print
schemes. Execution is not required.

Validation in both policies: a satisfied and an unsatisfied use; forwarding through a generic
caller; recursion and mutual recursion; a determined `item`; `Box(a).show` requiring `a.show`;
throws and needs rows; `mut` parameters and a `Droppable` bound alongside a constraint; a
constrained function used as a value; a member that does not fit, with both types in the message.

### 3. Typed IR and specialization

Record evidence, verify it and specialize it away. Run through the reference evaluator, then the
other backends.

Validation: the typed IR of `join` at two types holds two instances with direct member calls and
no leftover constraint; the verifier rejects wrong, missing and extra evidence; changing types in
recursion is still reported.

### 4. Modules and recovery

Interfaces, imported constrained functions, imported satisfying types, the three-module case
above, opacity, and deferred type errors.

Validation: import aliases, nested types and diamonds; no loader needed for single-file programs;
a poisoned export with a clause traps where its cause is.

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

## Completion gate

- A constrained function checks against its clause alone, and its callers need nothing but its
  published scheme.
- Each use either finds one visible member that fits, forwards the caller's own constraint, or is
  refused at the use.
- Ownership, throws, needs and cleanup match a version that takes the same function as an explicit
  parameter.
- No constraint or evidence survives specialization, and backends are unchanged.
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

A future effects system would add a third thing that a constraint's arrow states. The bare `=>` rule should
extend to it: what a clause does not allow, a member may not do.

Out of scope: inferred constraints, `where` on types or `impl` headers, structural types satisfying
constraints, lens or static members, `a.member` outside a dot call, user-defined operators or
equality, new builtin members such as `Int.show`, and run-time dispatch over mixed types.
