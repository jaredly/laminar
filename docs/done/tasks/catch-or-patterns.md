# Or-patterns in match and catch arms

Status: done. A `match` or `catch` arm takes several patterns, as in `A(x) | B(x) -> body`, on every target; see
[the guide](../../language-guide.md#several-patterns-in-one-arm). From the [go-chat README](../../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar)
(item 9); listed in the [standard-library plan](../standard-library-from-go-chat.md).

## Problem

A checked error union has to be handled one case at a time. `Driver.start` in
[`Driver.lm`](../../../examples/platforms/go-chat/platform/Driver.lm) treats `Constraint` and
`Failed` identically, but spells out both arms:

```laminar
} catch {
    Constraint(m) -> failed("setup failed: ${m}")
    Failed(m) -> failed("setup failed: ${m}")
}
```

`Constraint` and `Failed` are two cases of `Db.Error = [Constraint(String), Failed(String)]`.
The `...rest` arm only binds the whole remaining error union; there is no way to match several
chosen cases in one arm while binding their payload. The same limitation applies to `match` on
any structural or nominal union.

## Goal

Allow one arm to list several patterns, such as:

```laminar
Constraint(m) | Failed(m) -> failed("setup failed: ${m}")
```

so cases handled the same way share one body, in both `match` and `catch` (they share the same
arm pattern grammar).

## Design decisions to settle

- **Where alternatives are allowed.** At least at the top level of a `match`/`catch` arm. Decide
  whether or-patterns nest inside constructor/list/record/tuple patterns
  (`Some(A(x) | B(x))`); if not, reject them cleanly with a syntax diagnostic.
- **Binding agreement.** Every alternative must bind the same set of names with the same types
  and the same ownership/lens modes. A name bound in only one alternative, or with a different
  type, is a type error pointing at the offending alternative.
- **Exhaustiveness and reachability.** Exhaustiveness counts every alternative as a covered case;
  an arm whose alternatives are all already covered is unreachable; an alternative repeated
  within an arm is reported. An arm with `...rest` cannot be combined with alternatives (or define
  its meaning explicitly).
- **Scrutinee ownership.** Binding an owned value in an alternative must consume the same way in
  every alternative; shared reads and lens patterns keep their existing rules.
- **Lowering.** Avoid parsing-time duplication of the arm body where possible; give the
  frontend/IR an or-pattern that dispatches several cases to one body. If desugaring to duplicate
  arms is simpler, check that side effects, hygiene and the
  [tail-call pass](../../../src/backend/imperative/tail-calls.ts) still behave once per execution
  and that code size is acceptable.

## Scope

- Parser/syntax node in [`src/frontend/laminar.cst`](../../../src/frontend/laminar.cst) and generated
  parser; tree-sitter/editor grammar and error messages.
- Pattern checker and inferencer (`src/frontend/infer.ts`, `src/frontend/infer/*`): bindings,
  modes, exhaustiveness/reachability, `catch` thrown-case checking.
- Lowering through typed IR/concrete IR for the reference evaluator and C, Go, TypeScript and
  Wasm.
- Guide and cheatsheet; tests for both `match` and `catch`.

## Done when

- `Driver.start` in go-chat can write one `Constraint(m) | Failed(m) -> ...` arm and the app still
  checks and builds for Go.
- Tests cover success, payload binding, nested patterns (if allowed), exhaustiveness,
  unreachable/repeated alternatives, mismatched bindings, linear/owned values and cleanup on
  every backend that runs match tests.
- Existing `try`/`catch` behaviour, including `...rest` and short `try`, is unchanged.

[Implementation plan](../catch-or-patterns-plan.md)
