# Lens mode polymorphism for borrowed lenses

Status: proposed, follow-up to [read-only lenses](../plans/readonly-lenses-plan.md). That plan
keeps every function type's lens mode concrete.

## Goal

Let a borrowed-lens function or helper be polymorphic in whether its lens parameter is read-only
or writable, with the result preserving the caller's mode. One signature should cover both:

```laminar
// Placeholder spelling; final syntax is an open question below.
fn fst(~(x, y): lens(r) ~(a, b)): lens(r) ~a { ~x }
```

Instantiating `r` to `WRITE` makes both the input and result writable lenses. Instantiating it to
`READ` makes both read-only, including when the source is a shared value. Calling `fst` on a
writable pair still gives a mutable sub-lens; calling it on a read-only or shared pair gives a
read-only one.

This is a second kind of type variable, not an ordinary value-type variable: it ranges only over
lens access modes and is resolved statically.

## Why

The [read-only lens plan](../plans/readonly-lenses-plan.md) deliberately avoids capability
polymorphism. As a result, `fst` and `Vector.slice` stay writable and read-only code has to use
direct field/index projection and destructuring. User-written lens-returning helpers likewise
need separate read-only and writable definitions. Mode polymorphism would let one helper preserve
the caller's access mode without duplicating it or weakening a writable result to read-only.

Ownership stays monomorphic. This task covers borrowed `READ`/`WRITE` modes only, not a polymorphic
`OWN` mode, which would bring cleanup and move obligations into the type variable.

## Scope

- **Mode variables.** A distinct variable kind ranging over `READ` and `WRITE`. Keep `OWN` out.
  A mode-variable lens is same-type (`A/A`); type-changing `A/B` lenses remain concrete writable
  or owned lenses because a `READ` instantiation has no write side.
- **Syntax and scoping.** Add a way to write a kinded lens-mode variable in parameter types,
  results, `::` signatures, and function types, shared by all positions that refer to it. It must
  not collide with lowercase type variables or row variables. Decide whether the variable is
  bound at first use or explicitly, reject occurrences with no binder, and make printing
  round-trip. The plan's earlier `mut(r) ~A` sketch is not settled: `mut` names a concrete mode,
  `r` also includes read-only, and the spelling could be ambiguous with an ordinary `mut` applied
  to a parenthesized type. Evaluate neutral alternatives such as `lens(r) ~A` or `~[r] A`.
- **Solver and schemes.** Store lens mode as a solver `Ty`, generalize and instantiate mode
  variables in schemes, and unify them with concrete `READ`/`WRITE` at uses. Keep function-type
  variance and the writable-to-read-only compatibility check working through instantiation.
  Settle what an unconstrained mode defaults to; preserving `WRITE` when a writable argument is
  given and no other context chooses should keep `fst(~mutablePair)` writing as it does today.
- **Checking a polymorphic body.** A generic body is checked for both modes. Reading, field and
  index projection, borrowed destructuring, returning a sub-lens of the same mode, and passing
  the lens to read-only functions are valid for both. Writing through it, moving out of it, or
  passing it where writable or owned is required is only valid when the variable is `WRITE`.
  Decide whether that rejects the generic definition (prefer rejecting, so the author writes a
  concrete `mut ~` function) or constrains the variable to `WRITE`.
- **Calls, branches, and function values.** Infer a mode variable from argument modes and
  expected result modes where possible, support branch joins, and instantiate mode-polymorphic
  function values when they are passed to callbacks or stored in typed positions. Check
  interaction with the covariant/contravariant lens-mode rules.
- **Builtins and helpers.** Make `fst` and `Vector.slice` mode-preserving so read-only code can
  use the usual lens helpers. `dup` and `Vector.size` already accept read-only lenses; mutating
  members require writable. Ensure a user-written equivalent of `fst` can express the same
  signature.
- **Shared sources.** A shared value can instantiate a mode variable only as `READ`; mutable
  storage can instantiate either mode. The result of a helper called on a shared view must remain
  read-only.
- **Diagnostics.** Cover writing through an abstract mode, unbound mode variables, ambiguous or
  defaulted instantiations, and attempts to instantiate a polymorphic helper's result as writable
  from a read-only input.

Out of scope: `OWN`-mode polymorphism, runtime mode tags or backend changes (mode variables are
resolved before elaboration), storing or capturing read-only lenses, type-changing polymorphic
lenses, and capability polymorphism in pure mode.

## Open questions

- Final source spelling and whether mode variables are explicitly bound or introduced implicitly
  in a signature. Check parser ambiguity with existing `mut` type syntax, parenthesized types,
  and type applications.
- Whether an unannotated user definition should infer and generalize mode variables or require
  an explicit annotation. Explicit annotations for user code and programmatic variables for
  builtins may be enough initially.
- Whether a body that writes should fail as non-parametric or instead narrow the variable to
  `WRITE`. If narrowing is allowed, decide how that constraint is written and printed.
- Defaulting when both `READ` and `WRITE` satisfy a call, and how that interacts with expected
  types in arguments, returns, and branches.
- How constraint solving interacts with generic value type variables and `where` predicates when
  a lens mode variable appears alongside them.
- Which diagnostics and hover/printed types best explain an abstract lens mode.

## Done when

- A single signature can express a borrowed lens helper that preserves `READ`/`WRITE` from input
  to result, and `fst`/`Vector.slice` use it.
- Calls with writable, read-only, and shared-backed lenses instantiate the expected modes; a body
  that writes is rejected or correctly constrained; invalid mode instantiations have clear
  diagnostics.
- Mode variables generalize, instantiate, print, and round-trip through elaborated and typed IR
  representations, and are fully resolved before lowering; existing programs and compiled output
  are unchanged.
- Tests cover accepted and rejected cases, function-value variance, branch joins, shared sources,
  and the affected builtins.

## Depends on

- The [read-only lenses plan](../plans/readonly-lenses-plan.md): the ternary `READ`/`WRITE`/`OWN`
  lens mode, compile-time compatibility checks, read-only body checking, and shared-value lens
  sources. Mode polymorphism should be designed against the implemented concrete-mode rules, not
  developed alongside them.

Plan: [lens-mode-polymorphism-plan.md](../plans/lens-mode-polymorphism-plan.md)
