# Lightweight dependent predicates and disjoint vector borrows

Status: proposed. Written 2026-11-29 against the current TypeScript compiler;
expanded after auditing runtime traps and adopting no-traps as a language goal.

## Goal

Allow a function to require a relationship between its arguments, and require callers
to establish that relationship statically. The first motivating contract is `i != j`
on `swap(~vector, i, j)`. Distinct literals discharge it immediately; a runtime
comparison discharges it inside the appropriate branch. The same evidence should
allow two exclusive lenses into distinct vector elements.

Implement this as restricted refinement contracts attached to ordinary function
types, with flow-sensitive facts in the checker. Keep Hindley–Milner type inference
and the existing ownership system. There are no proof values at runtime, arbitrary
type-level evaluation, SMT dependency, or automatic insertion of runtime checks.

Initial scope includes `==` and `!=` for Comparable values, `<`, `<=`, `>`, `>=`
for Ordered values, and a trusted vector-length observation. Bounds proofs are an
early safety use case, rather than only a later optimization. Defer `sorted(v)`,
`unique(v)`, general arithmetic propositions, inferred user-function postconditions,
and user-defined logical predicates. Bounds checks remain until verified evidence
permits their elimination; checking dynamically must expose failure to the caller
in the eventual no-traps API.

## Why this is worth implementing

Disjoint borrowing alone could be supplied by a checked two-element primitive.
The broader reason for refinement contracts is that Laminar should eventually
guarantee no traps: an operation must expose failure, or accept evidence excluding
it. Returning an Option from every vector access is safe, but makes callers handle
impossible failures even after establishing bounds. Branch facts and explicit
preconditions make those guarantees usable across ordinary APIs.

Keep the proof fragment small and deterministic. Build local facts, length/version
tracking, and explicit first-order contracts before expanding callable conversions
or adding arbitrary logical predicates. Predicates establish why an operation is
safe; effect checking accounts for operations whose safety has not been proved.
The complete guarantee also needs the error and resource policies below.

## Current implementation and the actual gap

- `src/runtime-imports.ts` already registers structural `==`/`!=` and all four
  ordering operators. `src/frontend/constraints.ts` defines `Comparable` and
  `Ordered`; the latter currently permits Int, Float, and Char. Reuse the name
  **Ordered**, rather than introducing an equivalent `Orderable` bound.
- `test/equality.test.ts`, `test/constraints.test.ts`, and
  `test/numeric-operators.test.ts` cover these operations and their generic bounds.
  Comparing functions is rejected. Float equality is not reflexive because of NaN,
  including when a Float occurs inside a structurally comparable aggregate.
- `src/frontend/normalize-vectors.ts` rewrites `v[i]` to `[](i, ~v)`. This is an
  ordinary computed lens call whose provenance protects the vector. Two such calls
  therefore compete for the whole parent, even for distinct literal indices.
- `src/frontend/infer.ts` represents loans with a root, a `Step[]` path, and a
  permit. Its overlap test compares path prefixes. `Step` in
  `src/frontend/elaborated.ts` is currently a tuple position, field name, or unwrap
  step; it has no dynamic vector projection. Roots already track revisions, which
  are useful infrastructure for detecting changes, but are not value identities.
- `src/typed-ir/verify-ir.ts` independently checks ownership, including overlapping
  tuple lenses. A frontend-only exception would be incomplete.
- `test/lens.fl` already demonstrates ordinary exchange via
  `fn swap(~(a, b)) { a := b := a }`. Preserve that idiom and make it usable on a
  tuple of distinct vector focuses; do not solve this solely with a vector-swap
  builtin or require copying vector elements.

There are two coupled changes: checking value preconditions, and representing
element-level loans. Neither alone implements the requested behavior.

## Source contract

Proposed new syntax, illustrated in dual mode; these examples describe future
syntax and are not executable on the current compiler:

```laminar
fn exchange(~(a, b)) { a := b := a }

fn swap(~v, i, j) requires i != j {
    exchange(~(v[i], v[j]))
}

// Each example is considered with an available mutable vector v.
swap(~v, 0, 1)                    // accepted; bounds still checked at runtime
swap(~v, 1, 1)                    // rejected
swap(~v, i, j)                    // rejected without evidence
if i != j then swap(~v, i, j) else ()
if i == j then () else swap(~v, i, j)
if i < j then swap(~v, i, j) else ()  // strict order entails inequality
```

Self-swap is deliberately excluded by this API's contract. A total wrapper can
branch on equality and do nothing in the equal case; that wrapper has no
precondition. This distinction is useful independently of whether a particular
sorting algorithm needs swaps.

The example isolates the separation requirement during migration. In the eventual
no-traps API, its unchecked form also requires `0 <= i`, `i < len(v)`, `0 <= j`,
and `j < len(v)`. Equal indices can be a successful no-op in a total wrapper, but
that wrapper still needs bounds evidence or an explicit out-of-bounds result.

Add `requires` to function definitions, anonymous functions, and function types.
In written function types, introduce optional argument labels to name predicate
operands, for example `(i: Int, j: Int) => Bool requires i != j`. Labels are scoped
to that function type and elaborate to argument positions; renaming them does not
change type identity. Existing unlabeled types stay valid. Lens/ownership modes,
`needs`, and `throws` keep their existing meaning and compose with this suffix.
Define and test the precedence for nested function types explicitly.

A clause is a comma-separated conjunction of comparison atoms. Its operands are
argument names, typed literals, or the trusted `len(v)` observation defined below.
Reject arbitrary calls, vector indexing, field
reads, arithmetic, and side effects in clauses with an unsupported-predicate
diagnostic. Accept ordinary immutable local names as operands of branch facts.
No contract expressions execute at function entry.

Check every operand and operator with the existing type and ownership rules.
Comparison contracts add the same Comparable/Ordered bounds as comparison code.
They grant no Copyable/Droppable permission and cannot silently read a linear
resource. Comparison operands are plain value arguments, except for the trusted
length observation of a vector argument, which has explicit owner/version semantics.
General contracts about lens contents are deferred. Indices `i` and `j` are plain
Int arguments, even though the vector argument is a lens.

Preconditions are explicit. An unguarded call inside another function is an error
unless that function declares or locally establishes the needed facts. Do not
silently infer a stronger public contract from failed proof obligations.

## Small, deterministic proof engine

Add a dedicated frontend predicate module instead of overloading the existing
`Predicate` enum of type-class bounds. Represent a value predicate as a resolved
operator identity, two typed symbolic operands, and source provenance. Symbolic
operands identify value snapshots, not variable spellings or arbitrary ASTs.

Support the following proof rules initially:

1. Evaluate comparisons between supported scalar literals with Laminar semantics,
   including exact Int semantics. Do not use JavaScript Number for Int proofs.
2. Reuse an identical fact, reverse symmetric equality/inequality, and normalize
   `a > b` to `b < a` and `a >= b` to `b <= a`.
3. A comparison's true branch gains that comparison. Its false branch gains its
   logical negation. Equality and inequality negate one another; `not` reverses
   branch polarity. Only comparisons resolved to the trusted builtin qualify.
4. True strict order implies `!=` and the corresponding non-strict order. This is
   valid for existing Ordered types, including Float when the strict test is true.
5. For known total-order operands (Int and Char), normalize negated order tests
   to the opposite order relation. For Float, retain explicit negated atoms.

For v1, avoid general equality substitution, transitive order reasoning, and
arithmetic normalization. Exact fact matching plus these rules is enough for
literal calls, guarded calls, and `i < j` implying disjoint indices. Unknown proof
results reject the obligation with a useful diagnostic; they never become a
runtime assertion or a guessed fact.

NaN is a design constraint: `not (x < y)` does not establish `x >= y` for Float;
`x != x` need not be false. Do not equate source identity with reflexive runtime
equality for Comparable generally. A copied value can retain snapshot identity
without assuming its runtime equality test would succeed. Abstract generic
Comparable/Ordered parameters get only rules valid for every permitted instance.
Do not use contradictory facts to bypass ownership checks or skip checking code.

### Control flow and value lifetimes

- At function entry, assume its declared contract over symbolic parameter values.
  At each call, substitute the actual evaluated arguments and prove every atom.
  Evaluate each argument once in existing source order; do not prove an obligation
  using a read that occurs before a later argument changes the value being passed.
- Preserve comparison origin through `if` desugaring into Boolean cases. Recognize
  the equivalent `match` on a builtin comparison too. Branch snapshots carry facts
  alongside storage state. At a join retain only facts true on every continuing
  predecessor, referring to values still available there. Lens-valued branches
  and exception handlers need the same discipline.
- Start with direct comparison conditions and `not`. Tracking a Boolean alias such
  as `let different = i != j` is optional follow-up, not required for the first cut.
  An arbitrary Boolean function conveys no refinement information.
- Assign a new value identity on writes. An immutable alias can share its source's
  identity. A mutable operand is identified by its root/path and value revision;
  overlapping writes, moves/refills, lens calls, captured-state mutation, and
  restoration invalidate reuse for subsequent reads. If a call's writes are
  unknown, conservatively forget facts about the storage it might change.
- Structural Comparable values require deep stability: changing a nested field
  invalidates facts about its containing snapshot. Initially forget facts about a
  whole mutable root on any write rather than relying on incomplete alias analysis.
- Facts about captured immutable values may enter a closure body, but branch-local
  assumptions cannot become hidden requirements on an escaping closure. Reject
  reliance on such assumptions in v1 unless justified by a declared callable
  contract. Recursive calls must discharge contracts like any other call.

## Function types and separate checking

Store predicates on function types and exported schemes, normalized to parameter
positions rather than local names. Add traversal, substitution, freshening,
serialization, printing, and annotation checking wherever function types travel.
Keep type-class bounds distinct from value obligations.

A function value retains its contract through aliases, generic instantiation,
returns, record fields, closures, and higher-order calls. Partial application, if
supported, must substitute captured argument snapshots and preserve outstanding
requirements. Never erase `requires i != j` when assigning a function to an
unconstrained callback parameter.

Use alpha-equivalent, normalized contract equality for function-type unification
in v1. Unannotated value aliases preserve the inferred callable's contract. Reject
conversions between differently constrained function types, even some safe ones;
general implication-based function subtyping can follow later. For a separate
declaration and definition, assume the declaration's contract while checking the
body and reject mismatched repeated clauses. Written plain function types mean
no preconditions, rather than an unspecified contract.

## Disjoint vector projections

Introduce an explicit vector-index projection with the captured Int value identity.
Use tagged steps so vector index 0 is distinct from tuple field 0. Resolve aliases
to the same owner before checking overlap. A common root remains overlapping unless
the paths diverge at statically different fields, or at vector indices whose
captured values are provably unequal. Identical or unknown indices overlap.
Ancestor/descendant paths still overlap; nested vectors apply the rule recursively.

Treat builtin indexing as a checked projection, rather than as an opaque call that
exclusively borrows the whole vector for its entire result lifetime. Keep arbitrary
computed lens functions conservative. Change `normalize-vectors.ts` to preserve an
explicit index-focus form, or attach equivalent unforgeable builtin projection
metadata; prefer the explicit form for inference and typed IR.

Acquiring a child focus must work while a proven disjoint sibling is live. Parent
resolution checks structural validity and existing loans, without demanding a new
exclusive loan of the entire vector. Preserve the current parent-before-index
setup and evaluation behavior; do not reorder effects to make a proof work. Until
there is a precise staged acquisition rule, restrict the new sibling acquisition
path to stable local/literal indices and simple owner/field/index paths. Complex
effectful index expressions keep conservative behavior and can be bound to locals.

Element loans pin the parent storage and its allocation for their entire lifetime.
Reject resizing, replacing, moving, consuming, or lending out the whole vector
while any element focus is live. Updates through disjoint element focuses are
allowed. Existing homogeneous element-type and restoration rules still apply:
the proof grants separation, not permission to leave holes or change element types.
Verify the existing exchange helper restores both elements without a Copyable bound,
including linear payloads; its temporary storage cannot be observed or abandoned.

Capture each index once at focus creation. Reassigning source variable `i` later
does not retarget an existing lens. Evidence for the old captured index remains
attached to that loan, but cannot justify borrowing at the new `i`. A function's
entry precondition similarly describes entry values, not mutable names forever.

## Elaboration, IR, and execution

Extend `src/frontend/elaborated.ts`, `src/typed-ir/typed-ir.ts`, lowering, and their
verifiers with contracts, predicate facts, and vector projection provenance. Keep
serializable stable identities for values, argument positions, and evidence scopes.
Do not persist mutable solver objects or unchecked source strings as proofs.

The typed verifier must independently validate literal evidence, dominating branch
conditions, parameter assumptions, call substitution, and index-loan separation.
It must reject a proof from the wrong branch, changed operand, or different vector
owner. A bare `disjoint: true` flag is insufficient. Extend unwind/cleanup checking
in `src/unwind.ts` and typed IR to release the exact projected loans safely, including
failure while setting up the second focus.

Audit every path consumer: frontend availability/revisions, elaboration checking,
typed IR access/overlap, specialization, record/union erasure, representation
inference, concrete lowering/verifying, and printers. Existing structural `Step[]`
logic cannot treat dynamic indices as ordinary record fields. Prefer keeping
logical projection/evidence metadata separate from physical layout offsets.

In the typed reference evaluator and C/Go backends, project an element using the
existing bounds-checked address operation. Keep owner lifetime protection while
allowing multiple distinct pointers. Proof evidence adds no runtime arguments,
allocations, or comparisons; the programmer's `if` still executes. Only erase
evidence after the relevant verifier has checked it and preserve enough ownership
provenance for later verification. Any retained legacy lowering path must implement
the feature or explicitly reject it; it must not silently drop the contract.

## Implementation phases and acceptance gates

1. **Predicate model and syntax.** Add the restricted clause grammar, labeled
   function-type arguments, AST representation, diagnostics, printing, and the
   small proof engine, including the syntax for trusted length observations.
   Regenerate the parser with `bun run laminar-parser`.
   Gate: literal, normalization, NaN, and unsupported-clause tests pass.
2. **Contracts and flow facts.** Integrate function entry assumptions, call
   obligations, branch facts, mutation invalidation, joins, schemes, and callable
   type equality. Carry these into elaboration and typed IR verification in this
   phase. Gate: constrained scalar helpers work through literal and guarded calls;
   unguarded and higher-order contract erasure cases fail.
3. **Bounds and primitive obligations.** Track vector lengths and their versions,
   establish bounds from guards/preconditions, and define trusted obligations for
   division, allocation lengths, random bounds, and numeric conversions. Add
   independently checked IR evidence. Gate: safe accesses are proven, stale length
   proofs fail, and unproved operations retain explicit failure behavior.
4. **Index loans.** Add explicit projected focuses and proof-aware overlap checks
   in the frontend, typed IR, and cleanup paths. Gate: distinct literals and guarded
   Int indices permit simultaneous lenses; identical, unknown, or stale indices
   and whole-vector mutation remain rejected.
5. **End-to-end execution.** Update the evaluator, specialization/representation
   pipeline, concrete verifier, and C/Go lowering. Add the ordinary `swap` wrapper
   and an example of direct guarded element borrowing. Gate: exchange works with
   non-copyable elements, proven accesses omit bounds checks, and compiled execution
   agrees with the evaluator. Checked access exposes out-of-bounds failure as an
   optional result/focus; it does not convert a failed check into a trap.
6. **No-traps enforcement.** Introduce a trap effect or equivalent checked
   restriction, propagated through calls and callbacks. Discharge primitive effects
   only with verified evidence. Give external failures explicit error APIs and
   specify resource/deadlock policy. Gate: a function claiming no traps cannot hide
   an unproved operation or `panic` behind an alias, callback, or cleanup. Keep this
   gate distinct from completing refinement and disjoint-borrow support.
7. **Documentation and regression pass.** Update `docs/type-inference.md` and
   `docs/type-system.html` with syntax, supported proof rules, conservative limits,
   and diagnostics. Run the full suite and applicable compiled execution checks.
   Keep mergesort correctness/performance work in the separate
   [algorithm benchmark plan](algorithms-and-data-structures-benchmark-plan.md).

### Required tests

- Positive: distinct Int literals; true `!=` branch; false `==` branch; strict
  order; nested guards; explicit conjunctions; contract forwarding; recursive
  calls; callable aliases; disjoint nested element/record projections.
- Negative: equal literals; unguarded dynamic calls; wrong branch; facts leaking
  out of a join; shadowed operator; unsupported expressions; changed indices;
  mutation through aliases/callbacks/cleanup; contracts lost through a callback,
  annotation, record, or returned closure; generic instantiation mixing operands.
- Numeric: full-width Int literals; negative values; runtime bounds failures; NaN,
  infinities, and signed zero; aggregates containing NaN; false Float order tests
  must not establish the opposite order. No proof rule depends on wrapping
  arithmetic behaving like mathematical integers.
- Ownership: third disjoint loan; overlapping alias; nested ancestor loan;
  blocked owner replacement/resize; stable captured index after reassignment;
  cleanup on throws; lens escape; linear payload exchange without duplication,
  loss, or exposed holes. Exercise pure and dual modes.
- Verification: mutate serialized IR to forge/remove a contract, fabricate a
  literal proof, use evidence without dominance, swap argument identities, change
  a projected index, or release an owner early. Every invalid program is rejected.
- Execution: reference/C/Go agreement for swaps and guarded loops; C sanitizer
  coverage; inspect generated code for direct bounds-checked element addresses,
  no vector copy, and no extra proof checks. Run focused Bun suites during each
  phase, then `bun test` and compiled tests with `LAMINAR_EXEC=1` where supported.

### Diagnostics

Report an unproved contract at the call and label its declaration: “Cannot prove
`i != j`; this call requires distinct indices. Check `i != j` before calling.”
Distinguish a statically false predicate from an unknown one. When a fact became
stale, label the comparison and intervening write. For borrow failures, show the
two projected paths and the missing inequality, while retaining existing ownership
errors for whole-vector access. Unsupported proof syntax should describe the
accepted fragment rather than imply that every Boolean expression is provable.

## Runtime trap audit and required predicates

Audited `src/eval-typed.ts`, `src/eval-tasks.ts`, `src/runtime-imports.ts`, and
`src/scalars.ts`. Representative failures were reproduced through `checkSource`
and the typed reference evaluator. The following are source-reachable domain
failures, rather than defensive checks for malformed IR:

| Operation | Current failure | Required predicate or API |
| --- | --- | --- |
| Int `/` and `%` | Zero divisor | `divisor != 0` |
| `v[i]` | Negative or too-large index | `0 <= i`, `i < len(v)` |
| `Vector.array(n, init)` | Negative length | `n >= 0`; allocation failure is separate |
| `random(n)` | Unsupported bound | `1 <= n`, `n < 2^32` |
| `Char.fromCode(n)` | Outside Unicode scalar values | `0 <= n <= 0x10ffff` and `(n < 0xd800 or n > 0xdfff)` |
| `round`, `floor`, `ceil`, `trunc` | Rounded integral result does not fit Int, including NaN/infinity | Result in `[-2^63, 2^63)`; input in that range is a straightforward sufficient contract |
| `writeFile(path, values)` | An Int element is outside `[0, 255]` | Current API requires every element to be in range; migrate byte storage to ordinary `Byte` numeric values |
| `assert(c)` | False condition | Proof of `c`, otherwise an explicit trap effect |
| `assertEqual(a, b)` | Structural inequality | Proof of runtime `a == b`, otherwise an explicit trap effect |
| `panic(message)` | Always traps when executed | Trap effect; exclude execution from no-traps code |

Int arithmetic wraps, including minimum Int divided by -1, so overflow is not an
additional trap obligation under current semantics. Float arithmetic follows
IEEE-754: division by zero, NaN, and infinity are results, not traps. `toFloat`
can lose precision but does not trap; `charCode` is total on a valid Char.

Specify conversion obligations with the exact rounding operation, independently
of the existing trapping Float-to-Int imports: a predicate must not call `round`
just to prove that calling `round` is safe. Float range comparisons reject NaN and
infinities when both bounds must hold. Represent the upper bound as Float `2^63`,
not a conversion of maximum Int that silently rounds up. Test adjacent
representable values at both boundaries and all four rounding conventions.

Unicode scalar validity is the first concrete demand for a small disjunction.
Keep initial clauses conjunctive; a subsequent, bounded Boolean predicate fragment
or a trusted Unicode-validity observation can express the excluded surrogate
interval. An Option-returning constructor remains available when proof is absent.

### Byte is an ordinary numeric type

Add Byte through the normal scalar/numeric machinery in `src/scalars.ts` and the
numeric backend/type rules, not as a special refinement wrapper or dependent type.
`Vector(Byte)` then supplies byte-range validity structurally, so writing byte data
does not require a quantified vector predicate. Explicit Int-to-Byte conversion
can return an Option or require `0 <= n`, `n < 256`; Byte-to-Int conversion is total.
Specify arithmetic and conversion semantics as ordinary numeric-type behavior.
This extends the earlier [numeric types plan](numeric-types-plan.md), which deferred
Byte and retained runtime validation of `Vector(Int)` in `writeFile`.

During migration, the existing `Vector(Int)` API still performs its checks. Even
with `Vector(Byte)`, the actual filesystem write can fail and needs an explicit
error result or checked exception. General `forall` predicates over vectors are
not necessary to solve this byte-storage use case.

### Failures that comparison predicates do not solve

- **Pattern matching:** literal and combined-pattern coverage is incomplete.
  Checked source such as `match false { true -> 1 }`, `match 2 { 1 -> 3 }`, and
  `match Some(2) { Some(1) -> 3; None -> 4 }` reaches `unmatched-case`. Close this
  independently through [exhaustiveness checking](pattern-matching-exhaustiveness.md),
  before promising no traps. Refinement-aware partial matches can follow later.
- **Host failures:** missing host services and filesystem failures are external
  conditions. The registry also documents Go-only `listen` failing to bind a port;
  the reference evaluator does not implement the network imports. Model required
  capabilities and expose I/O failures as errors rather than claiming argument
  predicates guarantee success. A prior writable-path test cannot guarantee a
  subsequent write succeeds.
- **Deadlock:** `chanRecv` without a sender passes checking and the reference
  scheduler raises `reference-deadlock`. Decide whether no-traps permits indefinite
  blocking. A progress guarantee needs protocol/concurrency analysis, not a local
  numeric predicate. Current detection must be accounted for in the contract.
- **Resources:** nonnegative array lengths do not ensure allocatability. Array
  construction, vector growth, deep copy, and host implementation limits can still
  fail. Define whether the guarantee excludes resource exhaustion or represents it
  explicitly; it must not silently claim allocation success from `n >= 0`.
- **Evaluator budget:** `reference-step-limit` is an execution limit, not proof of
  a source-level trap or nontermination. No-traps does not imply termination.
- **Internal invariants:** empty-place access, wrong runtime shapes, unavailable
  temporaries, invalid channel handles, repeated closure use, and broken restoration
  are principally checker/verifier invariants for well-typed programs. Audit these
  as soundness obligations rather than adding value predicates for malformed IR.
  Uncaught language `throw` is already rejected with `uncaught-error`; preserve it.

### Integrating the no-traps guarantee

Annotate primitive imports with their failure conditions and trap behavior in the
runtime registry, and propagate unresolved trap possibilities through function
types, callbacks, generic instantiation, cleanup, and exported signatures. Define
the concrete effect syntax separately; the requirement is that no-traps checking
cannot lose a latent trap when a function value crosses an abstraction boundary.
Existing `throws` rows track recoverable language errors, not these runtime traps.

A proof discharges only the associated failure condition: valid byte values do
not discharge filesystem errors, and distinct indices do not discharge bounds.
A runtime `assert` cannot make no-traps code safe by itself: its condition must
already be proved, or its possible failure must remain represented. Unknown proof
obligations in no-traps code require explicit failure handling or rejection; keeping
an unmodeled runtime check is insufficient.

Extend testing with nonzero/zero divisors, negative lengths, both random-bound
edges, surrogate boundaries, conversion edges/NaN/infinities, and effect propagation
through callbacks and cleanup. Validate Byte conversion and `Vector(Byte)` I/O when
that ordinary numeric type is introduced. Include forged IR that deletes a trap
effect or mismatches evidence with the operation it claims to make safe.

Audit validation baseline: the numeric-execution, equality, and throws suites had
78 passing tests and 14 compiled-backend tests skipped. Direct evaluator probes
reproduced the listed numeric/domain traps, explicit assertion/panic failures,
partial matches, and channel deadlock. This was a reference-runtime audit, not a
complete compiled-backend or external-host audit.

## Proving vector bounds and eliminating checks

Extend predicate operands with a trusted vector-length observation. Conceptually,
an index is safe when `0 <= i` and `i < len(v)`; Laminar currently spells the runtime
length operation `Vector.size(~v)`. Choose contract syntax that denotes this observation
without evaluating an arbitrary lens call in a predicate. The upper bound alone
is insufficient because Int indices can be negative.

Associate length evidence with the exact vector owner and its current length
version. Element replacement preserves that version; resizing, replacing the
vector, or an unknown operation that might change its length invalidates it.
Snapshotting `n = Vector.size(~v)` preserves the number `n`, but `i < n` proves a current
access safe only while the connection between `n` and that vector's length remains
valid. Facts about one vector cannot justify an access into another merely because
their element types match. This is the initial, specifically permitted observation
of a lens argument's shape; arbitrary lens-content predicates remain deferred.

Use literal vector lengths, dominating runtime guards, and explicit function
preconditions as initial evidence sources. For example, inside a guard establishing
both bounds, `v[i]` can omit its redundant runtime bounds check. Propagate evidence
through calls only with verified substitution of the vector and index identities.
Loop-based elimination can follow once induction facts and wrapping Int updates
are modeled soundly; a loop condition alone must not justify unchecked arithmetic
or a later access with a changed index.

Represent a proven in-bounds projection explicitly in typed IR, with evidence the
verifier checks against the index, owner, and length version. Backends may emit an
unchecked address operation only after that validation; accesses without sufficient
evidence keep checks and expose failure through the checked API (or carry a trap
effect during migration). Test negative indices, zero-length vectors,
off-by-one guards, stale lengths after mutation, aliases, and forged IR evidence,
as well as generated code showing check elimination in proven cases. Bounds proofs
and disjointness proofs are independent: `swap` needs valid bounds for both indices
to remove both checks, as well as `i != j` to permit simultaneous exclusive loans.

## Later extensions

Add implication-based callable conversion, Boolean aliases, total-order equality
substitution, and bounded transitivity only when concrete programs need them.
Arithmetic refinements require an explicit model of wrapping numeric operations.

`sorted(v)` and `unique(v)` require more than admitting a function name in a clause:
specified semantics, trusted or checked predicate implementations, branch evidence
linked to a vector snapshot, mutation invalidation, and postconditions from
constructors/algorithms. Design them after the snapshot and contract machinery is
established. The initial comparison fragment should leave room for that work
without claiming to verify mergesort's sortedness or stability.
