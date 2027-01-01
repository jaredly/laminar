# Plan: short `try` for exposing checked errors as a Result

Status: complete, 2026-12-25. Based on
[`docs/done/tasks/try-syntax.md`](tasks/try-syntax.md).

## Goal

Let `try expression` catch the checked errors that escape `expression` and return them as an
ordinary value instead of propagating them:

```laminar
alias Result(a, e) = [Ok(a), Err(e)]

fn parse(text): Result(Int, InputError) {
    try parseChecked(text)
}

match parse(text) {
    Ok(n) -> n
    Err(Negative(n)) -> 0 - n
}
```

The default remains checked-error fallthrough. Short `try` is the opt-in boundary that turns a
throws row into data; it is the dual of Rust's `?`.

## Is the proposal sound?

Yes, with one correction. Laminar does not have a global `Result` type today: `Schema.Result` is
a schema-local nominal type, while checked errors are a throws row carried separately from the
success value by the typed IR and every backend. Existing propagation does not wrap a Result.

The useful part of the intuition is still right: short `try` does **not** require changing calls,
throws, unwind paths, or backend error ABIs, and it does not wrap errors at each throwing call.
The error union that a normal `try/catch` would hand to a handler is moved directly into `Err` at
the short-`try` boundary, and the body's result is moved into `Ok`. That is one ordinary union
construction on each outcome, not a new exception representation.

## Design decisions

- **Syntax:** `try` takes a tight operand: a unary/postfix/primary expression, including calls,
  field and index chains, a parenthesized expression, or a braced block. It binds tighter than
  every infix operator, so `try f() + g()` means `(try f()) + g()` and `try f().x` wraps the whole
  postfix chain. Use `try (f() + g())` to wrap a larger expression. Infix operators, assignments
  and statement forms stay outside the operand. This leaves infix operators such as a future
  `??` (`Result.or_else`) at a lower precedence: `try f() ?? fallback` will mean
  `(try f()) ?? fallback`. The existing `try e catch { ... }` form is parsed first whenever
  `catch` follows, so the two forms are unambiguous.
- **Result shape:** the type is the structural union `[Ok(T), Err(E)]`, where `T` is the body
  result and `E` is the union of checked errors that escape the body. `E` may be an empty union,
  an open row from a generic callback, or several cases; it is wrapped once under `Err`.
  Matching is nested, e.g. `Err(Negative(n))`.
- **No new prelude type:** do not add a prelude `Result`. With no expected type the expression
  has the structural result above; when the context expects a nominal result with `Ok` and
  `Err` cases, such as `Schema.Result`, the ordinary constructor rules may infer that nominal
  type instead. Users can name the structural type with an alias. Reserving `Result` in the
  prelude would collide with `Schema.Result` and existing user declarations; it is a separate
  decision.
- **Lower at the syntax boundary:** desugar short `try` while building the AST into the existing
  `try` node:
  `try e` becomes the equivalent of `try { Ok(e) } catch { error -> Err(error) }`. The catch arm
  binds the whole escaping error union. No typed-IR, optimized-IR, specialization, verifier or
  backend changes are expected.
- **What is caught:** checked errors only. Effects, needs and fatal traps behave exactly as they
  do for ordinary `try/catch`; short `try` does not catch them.
- **Borrowed results:** a Result union is a value and cannot carry a lens or borrowed focus.
  Such a short `try` is rejected by the existing union/mode rules. Its diagnostic should identify
  the short `try`, not expose the synthetic `Ok`/`Err` nodes.

## Implementation phases

### Phase 1 — Parse and desugar short `try` (complex)

Status: complete.

- Add a short-`try` alternative to `src/frontend/laminar.cst` alongside the existing long
  `try ... catch` alternative, with a distinct editor label (for example `short_try_expression`)
  so the tree-sitter fields do not disagree with the long form's `cases` field.
- Give the short form a tight operand rule rather than `body:Linear`: unary/postfix/primary
  expressions and braced blocks, excluding infix, logical, assignment and statement forms.
  Factor a shared unary/postfix/primary production if that keeps the grammar smaller than
  duplicating the atom and suffix rules; do not use `Term` if it still admits infix.
- Add a parser helper that builds the existing `try` AST node for
  `try { Ok(e) } catch { error -> Err(error) }`. Give synthetic nodes the short `try`'s location,
  and use a fresh arm-local binding name for the error so it cannot capture user names.
- Keep the long alternative first. Verify `try f() catch { ... }` still parses as the long form,
  and that `try f()` and `try { ... }` parse as short form.
- Regenerate `src/frontend/laminar-parser.ts` and `src/frontend/laminar-syntax.ts` with
  `bun run laminar-parser`.
- Add syntax/check tests for both forms, braced bodies, nested short `try`, `catch` not being
  consumed as an operand, and precedence. In particular, assert the AST/tree shape for
  `try f() + g()` is an infix expression whose left side is the short `try`, not a short `try`
  whose body is the sum; likewise verify `try f().x` wraps the whole postfix chain. Include a
  parse-shape case showing an infix future operator would sit outside `try`.

Done when short `try` checks and lowers through the existing compiler path and the old
`try/catch` parse tests are unchanged.

### Phase 2 — Pin semantics, ownership and diagnostics (complex)

Status: complete.

The syntax desugaring should make most of this work already; this phase adds focused coverage and
fixes places where synthetic nodes produce a bad diagnostic or an edge case fails.

- Add `test/short-try.test.ts` (and backend samples where the existing throw suites run one
  program across targets) covering:
  - success, each failure case, multiple failure cases nested under `Err`, and matching the
    returned Result.
  - no possible checked errors (`E = []`): the type is `[Ok(T), Err([])]`, `Err` is uninhabited,
    and constructing/matching it works in the reference evaluator and every compiled target.
  - an open/generic error row, e.g. a function parameter `(g: () ={e}> Int)` whose body is
    `try g()`, preserving the row through inference and closing it at a concrete call.
  - ownership: a linear success moved into `Ok`, a linear error payload moved into `Err`, cleanup
    on a throw before `Err`, and rejection of an externally moved value that the existing
    `try/catch` rules reject. Compare against the explicit desugaring.
  - a lens/borrowed result is rejected. If the current mode error mentions the generated
    `Ok`/`Err` wrapper, add short-`try` context in the frontend and test the message.
  - effects/needs remain in the surrounding type; traps and effects are not caught.
  - interaction with pure mode, `desugar-plain`, captures, and member/impl methods.
- No IR or backend changes are planned. If an empty-union payload or a nested union exposes a
  concrete layout/verifier gap, fix it at the shared layer and add the failing target to the
  cross-target sample rather than special-casing short `try`.

Done when the new targeted tests pass in the reference evaluator and the backend tiers that run
checked-error samples, and no existing throw/ownership tests change behavior.

### Phase 3 — Editor grammar and syntax description (simple)

Status: complete.

- Run the generator from `docs/tree-sitter-workflow.md` to add the short-`try` node and update
  highlighting/queries if the keyword or fields require it.
- Update the golden syntax trees with
  `bun parser-generator/editor/tree-sitter/golden.ts --update`, then read the diff.
- Run the parser/tree-sitter parity tests affected by the new expression and confirm `try` is
  already highlighted as a keyword.

### Phase 4 — Documentation (simple)

Status: complete.

- Update the checked-errors section of `docs/language-guide.md` with short `try`, the Result
  shape, nested `Err` matching, the empty-error case, the borrowed/lens restriction, and the fact
  that effects/traps are not caught. Show both a local `alias Result(a, e) = [Ok(a), Err(e)]` and
  the explicit desugaring, and state the precedence rule with `try f() + g()` as the example.
- Add the form to `docs/language-cheatsheet.md`.
- If a new diagnostic or help string is added in Phase 2, add it to the error-code documentation
  and `src/frontend/help.ts`.

## Validation

- `bun test ./test/short-try.test.ts` plus the specific existing throw/ownership/backend tests
  touched by the new samples.
- `bun run laminar check` on documented examples and `--target reference` plus the compiled
  targets used by the checked-error samples.
- `bun run typecheck` and the generated-parser/tree-sitter checks. Do not run the full Bun suite.

## Out of scope

- Adding a prelude `Result` or renaming `Schema.Result`.
- A postfix `?` operator that re-enters automatic error propagation from a Result.
- Implementing an infix `??` (`Result.or_else`); the precedence rule only leaves room for it.
- Changing the default checked-error semantics or backend exception ABIs.
