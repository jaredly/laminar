# Close the pattern-matching exhaustiveness gap

Status: implemented in checked-runtime-errors phase 6; see [implementation log](checked-runtime-errors-log.md). Written 2026-11-29 after auditing the typed reference evaluator.
Related: [dependent predicates and no-traps](dependent-types.md).

## Goal

Every ordinary match accepted by the checker must cover every value admitted by
its scrutinee type. Bindings and function parameters must accept every value of
their input types. A catch may remain partial because unhandled errors propagate
through the existing `throws` mechanism. Enforce these rules without requiring
dependent predicates or changing source matching order.

This is a correctness prerequisite for a no-traps guarantee. Keep the evaluator's
defensive unmatched-case check, but prevent well-typed ordinary source programs
from reaching it. Refinement-aware narrow matches are a later extension.

## Confirmed gap

These programs pass `checkSource` and fail with `unmatched-case` in
`executeTypedProgram` today:

```laminar
match false { true -> 1 }
match 2 { 1 -> 3 }
match Some(2) { Some(1) -> 3; None -> 4 }
```

The relevant implementation is:

- `src/frontend/infer.ts`, `closeMatch`: closes union rows/checks nominal tags,
  recursively considering tuple positions and record fields separately. Literal
  coverage is not established, and considering positions independently loses
  correlations between fields. The function is also called for bindings and
  parameters, not just match arms.
- `src/typed-ir/verify-ir.ts`, the `case`/`case-focus` handlers: validate arm
  patterns, types, ownership, and branch joins, but do not establish coverage.
- `src/eval-typed.ts`, `matches` and the `case`/`case-focus` execution handlers:
  choose the first matching arm, and trap if none matches.
- The evaluator's `bind` assumes pattern applicability; literal bindings currently
  dispose their input without testing equality. Fix applicability statically at
  binding sites, rather than introducing implicit runtime pattern failures.

The implementation must also test whole-pattern correlations. For example, matching
only `(true, true)` and `(false, false)` does not cover `(true, false)`, even though
both Boolean values appear in each column. The same issue arises with nested
constructor payloads and records. A direct evaluator probe confirmed that this
Boolean-pair example passes checking and traps. A second probe confirmed that
`{ let true = false; 1 }` (with the statements on separate lines) passes checking
and returns 1: literal applicability is not currently enforced at that binding.

## Intended behavior

### Ordinary matches

Reject uncovered values with `non-exhaustive-match`. Examples of accepted coverage:

```laminar
match flag { true -> 1; false -> 2 }
match number { 1 -> 3; _ -> 4 }
match option { Some(_) -> 3; None -> 4 }
match pair {
    (true, _) -> 1
    (false, true) -> 2
    (false, false) -> 3
}
```

Use the scrutinee's type, not its incidental literal initializer: `match 2 { 2 -> 3 }`
still needs a catch-all in this initial implementation. Accepting a smaller domain
based on branch facts or singleton values belongs to refinement integration later.
Preserve existing rejection of an empty match; eliminating an uninhabited type can
be a separate language decision.

### Bindings and parameters

A single binding pattern is a one-row coverage problem. Tuple/record destructuring,
one-constructor wrappers with irrefutable payloads, and ordinary variable/drop
patterns remain valid. Refutable Boolean, numeric, string, or multi-case constructor
patterns need an explicit match instead, unless the input type itself admits only
that case. Check both plain and lens parameters and bindings, including nested
patterns and compiler-generated borrowed-pattern expansions.

Do not let a partial pattern silently discard an unequal literal value at a binding
site. Use a site-specific diagnostic explaining that the pattern may not match and
suggest an explicit exhaustive match.

### Catches and remaining union cases

Partial catches remain legal. An arm such as `A(1)` must not remove all of `A(Int)`
from the residual error row. Remove a constructor from that row only if the catch
arms collectively cover every payload of that constructor. Rethrowing uncaught
values is an explicit control-flow edge, not an unmatched-case trap.

Preserve the meaning of a final `...rest`: it receives the remaining union cases.
The narrowed type may exclude a constructor only when earlier arms cover all of
its payloads. Unify the definition of payload coverage used by catches, `...rest`
narrowing, and ordinary matches; do not infer full coverage from tag presence alone.

## Coverage algorithm

Implement a typed pattern-matrix algorithm in a small reusable module. A row is
one whole pattern expanded into columns; recursive specialization retains the
relationship between every column in that row. Ask whether a wildcard query is
useful against the matrix. If it is, an uncovered value exists; construct a witness
for diagnostics where practical.

Normalize frontend and typed-IR patterns into a common, read-only coverage model:

- Variables, `_`, and omitted record fields are wildcards at their positions.
- Tuples and records are product constructors, with stable field order; an open
  record tail does not restrict unnamed fields.
- Structural unions enumerate their known constructors and payload types. A still
  open row includes an unknown remainder that requires catch-all/rest coverage.
- Nominal union-backed types expose their declared constructor family for analysis;
  one-constructor wrappers expose their backing payload, including recursive types.
- Lists specialize as nil/cons. Fixed-length list syntax with a wildcard tail and
  recursive/nested payload patterns must use the same constructor semantics.
- Bool has exactly true and false. A finite family is complete only if all of its
  alternatives are covered with their payloads, preserving row correlations.
- Int, Float, Char, and String literal patterns denote individual runtime equality
  classes. Initially require wildcard coverage for these scalar domains rather
  than enumerating their values. This conservative rule also applies to future
  numeric types such as Byte; recognizing all 256 byte values can be added later.
  Match numeric literals using their resolved type, exact Int values, and runtime
  Float equality semantics. Signed Float zero matches either sign; NaN is never
  covered by an ordinary equality-based literal pattern.

Keep type inference/union-row closure separate from coverage. Retain legitimate
existing inference of a function's accepted union cases, but validate whole-pattern
coverage against the resulting type. Never narrow Bool to true, Int to a literal,
or a declared union to a subset just to make an incomplete match pass. Generic
types with unknown shape need a wildcard rather than speculative specialization.

Use memoization and conservative recursion/work limits for recursive constructor
families and large pattern matrices. A wildcard-covered position should terminate
without unfolding recursive types forever. On analysis exhaustion, give a clear
diagnostic asking for a catch-all; never label unknown coverage exhaustive.
Dead-arm/usefulness warnings may reuse this machinery later but are not required
to close the correctness gap.

## Frontend and IR integration

Replace the positional coverage decisions in `closeMatch` with whole-pattern
analysis, while preserving union constraint inference and ownership checking.
Pass an explicit site mode: exhaustive match, irrefutable binding/parameter, or
partial catch. The current `caught` Boolean must not become blanket permission
for an ordinary match to be incomplete.

In typed IR, independently validate coverage for `case` and `case-focus`, and
applicability for parameter/binding patterns. Normalize using the IR's resolved
types and constructor definitions. Sharing a pure coverage algorithm is acceptable;
trusting a frontend `exhaustive: true` flag is not. For partial catches lowered to
cases, ensure the generated rethrow/rest arm provides the explicit remaining path.
Apply checks in contexts where a pattern is selected unconditionally, not to each
ordinary case arm individually.

Audit transformations that change pattern representation: borrowed normalization,
typed lowering, record/union erasure, specialization, and `case-focus` lowering.
Coverage must survive each transformation. If a later verifier sees erased
constructors or fields, give its adapter the corresponding transformed type shape.
No new runtime matching instruction or successful-path check is required.

Retain evaluator/backend fallback diagnostics for malformed IR or compiler bugs.
Do not remove them merely because the frontend now checks coverage. Preserve arm
ordering, disposal, lens restoration, and exception cleanup behavior.

## Phases and acceptance gates

1. **Regression examples and binding audit.** Add minimal tests for the three
   reproduced traps, Bool-product correlations, and nested constructor payloads.
   Record existing behavior at literal and refutable constructor binding/parameter
   sites. Gate: tests demonstrate the gap before the implementation change.
2. **Coverage engine.** Add normalized patterns, constructor specialization,
   whole-row analysis, witnesses, and bounded recursion. Gate: focused matrix
   tests distinguish complete coverage from the same per-column alternatives in
   incomplete combinations.
3. **Frontend.** Integrate exhaustive matches and irrefutable binding sites while
   retaining row inference. Use payload coverage for catch residuals and rest-arm
   narrowing. Gate: partial ordinary patterns fail statically; partial catches
   propagate exactly the remaining errors; existing valid patterns remain valid.
4. **IR verification and transformations.** Enforce the same invariant over typed
   cases/focuses and bindings. Add forged-IR tests and audit erasure/specialization.
   Gate: deleting an essential arm or replacing a wildcard with a literal is
   rejected before evaluation.
5. **Execution and documentation.** Run focused and full Bun suites, then compiled
   C/Go execution checks with `LAMINAR_EXEC=1` where supported. Update
   `docs/type-inference.md` and pattern diagnostics. Gate: successful exhaustive
   examples agree across the evaluator and compiled backends; partial source
   fails during checking rather than at runtime.

## Required test matrix

- Bool: one missing alternative, duplicate alternatives, complete true/false,
  and nested Boolean tuples/records with missing cross-product combinations.
- Scalars: Int/Float/Char/String literals with and without catch-all, full-width
  Int values, Float signed zero and NaN fallback behavior, duplicate literals.
- Unions/wrappers: missing tag, complete tags with incomplete payloads, several
  arms collectively covering a payload, recursive List/Option and nominal types,
  open row plus `...rest`, and a catch-all that covers nested missing patterns.
- Products: omitted record fields, open records, nested products/constructors,
  and shared columns whose individually complete coverage hides a missing row.
- Bindings: plain/mut/lens parameters, let destructuring, literal patterns,
  refutable constructors, one-constructor wrappers, and borrowed-pattern expansion.
- Exceptions: partial catch rethrows, complete payload catch removes its error,
  union-rest narrowing retains partially handled constructors, and cleanup remains
  safe when an error propagates.
- Verification: remove an arm, alter a payload literal, forge a binding pattern,
  mutate `case-focus`, and serialize/clone IR before checking. Reject malformed
  coverage without relying on evaluator execution.
- Ownership: successful and rejected patterns over linear values, lens-valued
  matches, restoration, and disposal; coverage changes grant no new copy/drop
  permissions. Exercise both pure and dual modes.

For diagnostics, show the match/binding location and a small uncovered witness,
such as `false`, `Some(_)`, or `(true, false)`. A witness containing `_` denotes a
class with an uncovered member, not a claim that every member is missing. Prefer
an exact literal witness when available. Do not suggest an unreachable `panic`
fallback as the standard way to make a no-traps program exhaustive.

## Relationship to refinement contracts

This plan requires no theorem prover or function preconditions and should proceed
independently. Later, verified facts can restrict a scrutinee's domain before the
same coverage query. Such acceptance must carry dominating evidence into typed IR;
it cannot bypass ordinary exhaustiveness merely because an expression looks
constant. This future integration also needs sound reachability reasoning, which
the initial comparison fragment deliberately does not provide.
