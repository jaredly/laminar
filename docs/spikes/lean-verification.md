# Proving Laminar programs in Lean

**Recommendation.** Build a small Lean 4 extraction target for strictly checked Laminar
definitions. Start with a pure, structurally recursive type checker and prove a theorem
about the emitted function. If the resulting definitions are easy to reason about, grow
the subset from there. The useful output is a Lean library that users can import into
proofs. It can also be evaluated in Lean for comparison with Laminar.

This spike examined Laminar at `8bd10621`. A follow-up implemented the checked-IR
extractor and verified the [shared-input checker](../../examples/lean-checker/README.md).
Lean 4.19.0 checked the handwritten soundness proof against the generated module and
reported no axioms. The reference evaluator and Lean agreed on all 38 expression
trees through depth two and three deeper cases. After regenerating from a checker that
accepted every addition, Lean accepted a concrete counterexample and rejected the
original proof. The owned-input example below records the earlier linear IR experiment.

## What a proof would cover

Suppose a Laminar function `infer` checks the syntax of a small expression language.
In Lean, define the typing rules independently as an inductive relation `HasType`.
Prove that whenever the extracted `infer` accepts an expression with type `t`,
`HasType expr t` holds. For a richer language with an evaluator, separately prove
progress and preservation for the declarative rules, then compose those results with
checker soundness. Completeness, which says well-typed expressions are accepted, is a
separate theorem.

There are three levels of assurance:

| Result | What it establishes |
| --- | --- |
| Lean checks the soundness theorem | The emitted function satisfies the independently written typing rules. |
| Extraction preserves source behavior | With a semantic correspondence proof, the theorem carries over to Laminar evaluation for the supported subset. Until then, the emitter and its primitive models are trusted, with differential tests as evidence. |
| A deployed executable preserves source behavior | The theorem carries over to a particular deployed artifact once that compilation and runtime path has its own correspondence argument. |

One possible statement of the second result is that if extraction succeeds for a
definition and its dependencies, then for every related input, running the checked
Laminar definition and evaluating the emitted Lean definition yield related outcomes.
Start with returned data and extend the statement explicitly if the subset gains
errors, traps or divergence. The reference evaluator is the practical test oracle.
A formal proof would need a semantics for the covered source or checked IR plus a
link to whichever executable evaluator or backend is being claimed. See the
[compiler architecture](../architecture.md) and [reference evaluator](../../src/eval-typed.ts).

## Where extraction should branch

Use strictly checked, linked `TypedProgram` before optimization. Laminar already
elaborates types, call targets, constructor identity and patterns. The checked IR
has typed values and patterns, nominal metadata, a source origin on instructions
and an explicit representation of calls and stateful operations. Reuse module
checking and lowering, then validate the requested definitions and their transitive
dependency closure. Follow dependencies through referenced types and mutually
recursive definition groups as well as calls. Reject unsupported operations with
their Laminar source spans. Keep the emitter as a browser-safe program-to-text API,
with any filesystem work or Lean invocation in the CLI adapter. See
[`lowerCheckedProgram`](../../src/module-check.ts),
[`TypedProgram`](../../src/typed-ir/typed-ir.ts), and
[the current emit entry points](../../src/compiler-core.ts).

| Route | Fit for the prototype |
| --- | --- |
| Checked typed IR to Lean definitions | Recommended. Preserve semantic types and source names, and render the supported value operations as `let`, `match` and direct calls. Keep constructor-field bindings visible so Lean can see recursive calls on subterms. |
| Existing linear IR to Lean | Useful lowering precedent. It already turns updates into value bindings and borrows into returned values or put-back functions. Its output drops function and local types, and the prototype hit a rejection for ordinary shared reads. Reuse the lowering ideas, or preserve type information if sharing the pass becomes worthwhile. |
| Optimized or concrete IR to Lean | Better suited to a future compilation-correctness project. Native expansion, specialization and layout choices add detail to the proof, and optimizations can obscure source recursion. |
| Embed Laminar syntax or checked IR and its semantics in Lean | Good for language metatheory and a future extraction correctness theorem. For a first user proof, evaluating embedded syntax adds semantic machinery to every statement and proof. A handwritten Lean copy can test proof ergonomics, but leaves the same correspondence question for each program. |

The current linear path runs through optimization and native expansion and
emits all lowered definitions. Its verifier checks consumption and scope using
the erased representation. See [linear IR lowering and coverage](../linear-ir.md)
and [the linear IR types](../../src/linear-ir/linear-ir.ts).

Aeneas is a precedent for the value-passing approach. It translates Rust into a
functional model so proofs can reason about values, including functional
representations of updates through mutable borrows. Laminar can investigate the
same approach using its own lens and cleanup rules. [Aeneas paper](https://arxiv.org/abs/2206.07185) · [Aeneas implementation](https://github.com/AeneasVerif/aeneas)

## A small type checker

The source uses literal tags, with no numeric payloads or arithmetic. The proof is
about checking expression trees, so integer representation can wait for a later
fixture. Here is the exact Laminar program used for the successful linear emission.

```laminar
type Expr = [Num, Truth, Add(Expr, Expr)]
type Ty = [Number, Boolean]
type Verdict = [Accepted(Ty), Rejected]

fn addTypes(mut left: Verdict, mut right: Verdict): Verdict {
    match (left, right) {
        mut (Verdict.Accepted(Ty.Number), Verdict.Accepted(Ty.Number)) -> Verdict.Accepted(Ty.Number)
        _ -> Verdict.Rejected
    }
}

fn infer(mut expr: Expr): Verdict {
    match expr {
        mut Expr.Num -> Verdict.Accepted(Ty.Number)
        mut Expr.Truth -> Verdict.Accepted(Ty.Boolean)
        mut Expr.Add(left, right) -> addTypes(infer(left), infer(right))
    }
}

test "nested addition is accepted" {
    assert(infer(Expr.Add(Expr.Add(Expr.Num, Expr.Num), Expr.Num)) == Verdict.Accepted(Ty.Number))
}

test "ill-typed addition is rejected" {
    assert(infer(Expr.Add(Expr.Num, Expr.Truth)) == Verdict.Rejected)
}
```

Save the block as `checker.lm` and run these commands from the repository root,
substituting its path if needed.

```sh
bun run laminar check checker.lm
bun run laminar test checker.lm --target reference --type-errors strict
LAMINAR_VERIFY_IR=1 bun run laminar emit checker.lm --target linear --type-errors strict
```

Strict checking passed, both tests passed on the reference target, and linear
emission preserved both calls on the immediate children of `Add`. Removing the
`mut` annotations leaves both tests passing but makes linear emission fail at
the tuple's read of `left` with `unsupported-linear`. The behavior and rejection
make the shared-input version a good acceptance fixture for the typed IR route.
The linear CLI output also includes application driver definitions. Extracting
`infer` by name should root only the definitions and types it needs.

### Proposed generated module

```lean
namespace Generated.Checker

inductive Expr where
  | num
  | truth
  | add (left right : Expr)

inductive Ty where
  | number
  | boolean

inductive Verdict where
  | accepted (ty : Ty)
  | rejected

def addTypes : Verdict → Verdict → Verdict
  | .accepted .number, .accepted .number => .accepted .number
  | _, _ => .rejected

def infer : Expr → Verdict
  | .num => .accepted .number
  | .truth => .accepted .boolean
  | .add left right => addTypes (infer left) (infer right)

end Generated.Checker
```

### Handwritten specification and proof goal

The proof module imports `Generated.Checker`. The specification gives one rule
per syntax form and never calls `infer`. The proposed proof uses induction on
`expr`. In the addition case, case analysis on the two results and their types
leaves one successful combination. The induction hypotheses establish that both
children have type `.number`, then `HasType.add` proves the result.

```lean
import Generated.Checker
open Generated.Checker

inductive HasType : Expr → Ty → Prop where
  | num : HasType .num .number
  | truth : HasType .truth .boolean
  | add {left right : Expr} :
      HasType left .number → HasType right .number →
      HasType (.add left right) .number

def InferSound : Prop :=
  ∀ (expr : Expr) (ty : Ty), infer expr = .accepted ty → HasType expr ty
```

Lean can justify direct recursion on inductive subterms and also supports
well-founded recursion with a decreasing measure. Keep structural recursion as
the first acceptance gate. The emitted match and recursive-call shape should
give Lean enough information to check termination. Later, try user-supplied
termination measures. A plain `partial def` is opaque in the logic, so it
cannot supply the unfolding equations this proof needs. A model based on a
partial fixpoint or on fuel and a distinct timeout outcome could support
partial-correctness proofs for more programs, with its own explicit semantics.
[Lean recursive definitions](https://lean-lang.org/doc/reference/latest/Definitions/Recursive-Definitions/)

## Scope and extension points

For the first prototype, accept monomorphic functions with plain data inputs
and outputs, closed nominal sums, tuples, `Bool`, immutable bindings,
exhaustive pattern matching, direct calls and structural self-recursion.
Allow the ordinary shared reads needed for these immutable values. Check
the reachable subset, including helper bodies. Reject open rows, unresolved
method evidence, unmodeled natives, traps and functions with lens parameters,
ownership-dependent cleanup, checked errors, dependencies or host effects.

- **Integers and primitives.** Laminar `Int` wraps at 64 bits, and division by
  zero can raise a checked error. Use Lean `Int64` or `BitVec 64` with an
  explicit primitive mapping. Test overflow, signed division and remainder,
  and division by zero against the reference evaluator before claiming
  equivalence. [Laminar scalar semantics](../language-guide.md#values-and-operators) · [Lean fixed-precision integers](https://lean-lang.org/doc/reference/latest/Basic-Types/Fixed-Precision-Integers/)
- **Lenses and state.** Translate a direct, non-escaping borrow from `A` to
  `B` as a value input `A` with a result that also carries the updated value
  `B`. The different input and output types matter in Laminar. Start with a
  direct lens and a test that observes the updated owner. Returned and
  computed lenses need a model of put-back, ordering and any cleanup on both
  ordinary and error paths. [Linear IR lens lowering](../linear-ir.md#lenses)
- **Errors and dependencies.** A closed error row can become an error sum in
  `Except`. Once lenses are supported, an exceptional outcome may have to
  carry state after unwind, which affects where the state tuple sits relative
  to `Except`. Dependencies can become explicit parameters when their
  behavior has a model. Platform effects need a specification of the host
  operations before a proof can make claims about them.
- **Proof stability.** Preserve module-qualified definition names and a
  deterministic mapping for Lean keywords and collisions. Give exported
  functions and constructors stable names. Keep generated modules and
  handwritten proofs in separate files, with Laminar spans available for
  emitter diagnostics. Pin the Lean version using `lean-toolchain`, and use
  Lake to rebuild the generated module and its consumers together.
  [Lean project setup](https://lean-lang.org/functional_programming_in_lean/Hello___-World___/Starting-a-Project/)

## Prototype acceptance criteria

1. Add a narrow program-to-Lean entry point and exercise it by selecting
   `infer` from the shared-input fixture. The CLI surface is
   `laminar emit checker.lm --target lean --definition infer`. Extract
   `infer`, `addTypes` and their types without requiring a runnable Laminar
   entry point. Emit ordinary total Lean definitions. Unsupported reachable
   code must fail with a source location and no partial output.
2. Build the generated and handwritten modules with a pinned Lean version.
   Prove `infer_sound : InferSound` with no proof holes or custom axioms and inspect its
   dependencies with `#print axioms infer_sound`. Regenerating the module
   should leave the handwritten proof editable and intact.
   [Lean axiom reporting](https://lean-lang.org/doc/reference/latest/Axioms)
3. Compare Lean evaluation and Laminar reference results for every tree up
   to depth two (38 inputs with leaves at depth zero), with deterministic
   deeper examples as well. Include positive and negative cases. As a
   proof sanity check, change the Laminar checker to accept every addition,
   regenerate, and confirm that the existing theorem fails to build.
4. Decide whether to extend the target after measuring the proof effort
   and the amount of target-specific lowering. The critical checks are
   whether the shared-input checker emits and proves cleanly, and whether
   errors point back to source. Follow with a small direct-lens example to
   see whether typed value passing can be shared with the linear backend.
