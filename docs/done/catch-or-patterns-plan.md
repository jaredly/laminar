# Or-patterns in match and catch arms

Status: complete, 2026-12-29. Implements [or-patterns in match and catch arms](../tasks/catch-or-patterns.md).

## Design decisions

- **Alternatives belong to an arm.** Accept `P1 | P2 | P3 -> body` in value- and lens-valued
  `match` and in `catch`. Each alternative can contain existing nested patterns, as in
  `Some(A(x)) | Some(B(x))`. Reject `Some(A(x) | B(x))` and other nested uses of `|` at the
  separator. Keep `...rest` as a standalone final arm. An arm-level `mut` applies to every
  alternative wherever it is currently valid.
- **The body gets one binding per name.** Alternatives must agree on names, inferred types,
  and binding modes, including ownership and lens modes. Binding order and source projection
  may differ. Match and bind using the selected pattern, applying the existing consumption,
  discard, loan, and restoration rules to that path. Check the body against a single binding
  environment and require each path to satisfy its ownership contract.
- **Selection is left to right.** Test alternatives in written order within each arm and keep
  arm order. Report a repeated alternative within its arm at the later occurrence. Report an
  arm as unreachable when coverage can prove that earlier arms cover all its alternatives. If
  an earlier arm covers only some alternatives, the remaining ones can still reach the body.
  A match must cover its whole scrutinee. A catch propagates unmatched values, including
  values of a tag whose payload is only partly covered. Exclude a tag from `...rest` only when
  the preceding patterns collectively cover every payload for that tag.
- **Keep one body through checking and typed IR.** Give each alternative its own match and
  binding setup and route successful paths to the same body. Preserve that structure through
  target lowering where the control-flow representation allows it. A target that needs
  branch-local code may expand the already-checked body late, with fresh target-local names
  and a code-size regression check. Use the existing loan and place bindings for borrowed
  matches so the selected path can restore the owner's original variant and projections.

## Phase 1 — Syntax and editor grammar (simple) — complete

- Add an arm-only pattern representation with an ordered list of alternatives and individual
  source locations in [the AST](../../src/frontend/ast.ts). Share its grammar rule between
  `LinearCase` and `LensCase` in [the CST grammar](../../src/frontend/laminar.cst). `CatchArms`
  already uses `LinearCase`. Keep the general `Pat` rule as the grammar for individual patterns.
- Preserve the single body and the existing arm layouts. Add parser cases for inline, semicolon,
  and multiline arm blocks, and diagnostics for a dangling `|`, nested alternatives, and mixing
  alternatives with `...rest`. Run `bun run laminar-parser` and update both generated TS files.
- Generate the Tree-sitter grammar and queries into a temporary directory with
  `bun run tree-sitter -- --out <temp-dir>`. Add a Laminar parity fixture for arm separators and
  constructor and binding captures. Verify syntax recovery and the generated editor parse with
  the focused parser tests.

Decisions made:

- An arm's `pat` is an `ArmPat`: either a `Pat`, exactly as before for an arm with one pattern, or
  `{type: "or", alternatives, loc}` with each alternative at its own `loc`. `Pat` does not include
  `or`, so the type checker finds every place that has yet to handle alternatives, and they cannot
  nest. `alternatives(pat)` and `mapAlternatives(pat, f)` in the AST read either form.
- Both kinds of arm repeat `("|" pat:Pat)` before `->`. The parser generator took such a group only
  at the end of a list; it now also takes one before other items. Alternatives are more `pat` fields
  of `match_arm`, so the scope, definition and highlight queries need no new paths.
- `|` needs a space on each side, and the patterns of an arm go on one line, since `|` does not
  continue a line. Each has its own diagnostic, as do `||`, a misplaced `mut`, and the cases above.
- Name resolution, binding modes and borrowed-match normalization already handle alternatives:
  `focus.written` has one for each, in the same order. Until phase 2, `singlePatterns` in
  [the visitors](../../src/frontend/infer/visit/alternatives.ts) refuses an arm that has them, with
  `unsupported-or-pattern`, and typed lowering fails on one. Phase 2 removes the first, and phase 3
  the second.
- The Tree-sitter parity, golden and query cases were written without the Tree-sitter CLI, so CI is
  the first to run them. If it reports a new conflict, see
  [the workflow](../tree-sitter-workflow.md#a-new-conflict).

## Phase 2 — Bindings, ownership, and coverage (complex) — complete

- In [arm inference](../../src/frontend/infer.ts) and the [match](../../src/frontend/infer/visit/case.ts)
  and [try](../../src/frontend/infer/visit/try.ts) visitors, check each alternative against
  the same scrutinee and entry ownership state. Collect bindings in isolated environments,
  compare by name, and connect each alternative's bindings to the arm's canonical bindings.
  Diagnose disagreement at the offending alternative, with a related span for the initial
  binding where available. Infer the body and record the outer branch join once per source arm.
- Pass individual patterns to nominal hints, shape closing, whole-pattern coverage, and
  residual-type calculation. Use [pattern coverage](../../src/pattern-coverage.ts) to prove
  usefulness against earlier rows where supported. Preserve literal values and other distinctions
  needed for reachability, since the [current source adapter](../../src/lowering/pattern-coverage.ts)
  groups some patterns under a generic literal tag. Keep recursive analysis conservative. Test
  repeated alternatives, partially and fully shadowed arms, and distinct subpatterns of one tag.
- In [checked error handling](../../src/frontend/infer/effects.ts), apply catchability checks,
  recursive catch bookkeeping, and trapped-body recovery to every alternative. Compute residual
  throws from collective payload coverage while preserving open rows and cancellation passthrough.
- Extend [borrowed-match normalization](../../src/frontend/normalize-borrowed.ts) and focus
  checking to retain each alternative's projection and restoration information. Validate that
  each path can provide the agreed binding modes and restore its own focus after the shared body.
  Add focused frontend tests for structural and nominal unions, a shared binding with reordered
  projections, mismatched names/types/modes, missing cases, and residual throws and `...rest`.

Decisions made:

- The names of an arm are declared once, by its first pattern. `BindingRecord.alternatives` lists the
  binder of the same name in each later pattern, in the order of the patterns, and the body, its
  scope and its branch are recorded once, on those bindings. An `or` pattern has the type of what is
  matched. `verifyElaboration` checks that each pattern binds the same names at the same types.
- Names must be the same in every pattern (`or-pattern-names`), and so must their types, by
  unification before the body is checked (`type-mismatch`, at the later binder). Modes cannot differ:
  `mut` is the whole arm's, and all names of a borrowed match are lenses. The one difference left is
  whether a part is on the owner's spine, which a lens built from constructors has fixed. A name
  that is so in any of the patterns is as fixed as the spine in all.
- A borrowed arm still has one loan, on `focus.written`. Its view is what its one name is bound to,
  or else a tuple of what its names are, in the order of the first pattern. What a pattern passes
  over with `_` is not in that view, unlike that of an arm with one pattern, since each pattern
  passes over something else. The checker rebuilds the owner through each pattern, records on each
  part of `focus.written` the type it leaves, and requires these to be the same.
- `coversPattern` in [pattern coverage](../../src/pattern-coverage.ts) says whether some rows match all
  that a pattern does. A pattern that adds nothing to those before it in its arm is a
  `repeated-pattern`, which includes one they only cover between them. An arm all of whose patterns
  the arms before it cover is an `unreachable-arm`. Only an arm with several patterns is held to
  either: the checker accepts a redundant arm with one pattern, such as a last `_`, as it always
  has. A pattern of a type without values is not reported.
- Lowering still refuses an `or` pattern, with `typed-lowering`, so no target runs one yet. Besides
  `armPattern`, phase 3 has to change what looks at an arm's `pat.type`, such as the search for a
  catch-all in `tryCatch` and `declaration`, which finds a binding by its first binder only.

## Phase 3 — Typed IR and reference execution (complex) — complete

- In [typed lowering](../../src/typed-ir/lower-typed.ts), give `case` and `case-focus` a way to
  associate ordered alternatives with one body and its canonical places. Lower catch alternatives
  through the handler's existing `case` dispatch. Keep pattern-derived drops, narrowed projections,
  and focus restoration on the selected path. Keep the common body's join cleanup at its existing
  lifetime boundary, including when the body throws or diverges.
- Update IR traversal, printing and verification for the grouped arm. Verify that every successful
  alternative initializes the places the body uses with the agreed types and modes, and that
  coverage and cleanup validation account for every path. In the [reference evaluator](../../src/eval-typed.ts),
  test without moving or lending, then perform the selected alternative's bindings and execute
  the body once. Add execution cases that expose double evaluation, double cleanup, failed-test
  mutation, and restoration through the wrong constructor.

Decisions made:

- An arm of `case` or `case-focus` has an `IRArmPattern`: an `IRPattern`, or
  `{kind: "or", type, alternatives}`. `IRPattern` does not include `or`, so the type checker finds
  every place that has yet to handle one, and they cannot nest. `armPatterns` and `mapArmPattern` in
  [typed IR](../../src/typed-ir/typed-ir.ts) read either form. The arm has one `body`, `setup` and
  `restored`, and a scope drops each bound place once, whichever pattern set it.
- In a value or catch arm, each pattern binds the places of the first, with no path. The verifier
  checks each against the matched type, and that they bind the same places at the same types.
- In a borrowed arm, the patterns of `pattern` and `written` keep their binders, unlike those of an
  arm with one pattern. Each binds a slot of the arm's one view: `place` itself if there is one name,
  or else `place` at position `i`. This is the only mapping from a pattern to the view, whose type
  `focusViewType` gives. A `_` is not in the view and has one type before and after. `written` has
  the same shape and slots in the same order, and the pattern that matched is the one to put back
  through.
- The evaluator tests every pattern before it binds or lends anything. To end a borrowed arm it
  builds the owner from what matched, with the parts of the view in their places, so what the
  pattern passed over goes back as it was.
- `optimizeTypedProgram`, which every compiled target starts with, refuses an arm with several
  patterns (`unsupported-or-pattern`, from `one-pattern.ts`). Each
  later pass that takes one pattern asks for it with `onePattern`, which refuses too. Phase 4 removes
  both, and the calls of `onePattern` are the list of what it has to change. Concrete IR still types
  an arm's pattern as one, so widening that type lists the same for the C, Go and Wasm emitters.
- Record erasure needs more than a pattern at a time: for `{x, ...r}` it makes places for the other
  fields and starts the body by building `r` from them, which must work for every pattern of the arm.
- The programs in [or-pattern-samples.ts](../../test/backend/or-pattern-samples.ts) run as written,
  and with an arm written out for each pattern, to the same result.

## Phase 4 — Backend lowering and parity (complex) — complete

- Carry grouped arms through optimized IR, specialization, and concrete IR for C, Go and direct
  Wasm. Update [generic TS branch lowering](../../src/backends/ts/lower/branches.ts) from optimized
  IR. Reuse each target's pattern tests and bind from the selected alternative before branching
  to the body. Preserve tail position through the [tail-call pass](../../src/backend/imperative/tail-calls.ts).
- Run the same observable cases on reference, C, Go, TypeScript and Wasm. Exercise every alternative
  with distinct payload paths, an unmatched catch that rethrows, a catch body that throws, and
  owned, borrowed and shared bindings. Assert exactly-once effects and cleanup, correct lens
  writeback on each path, and a tail-position call from a grouped arm. Check emitted code size with
  several alternatives and a nontrivial body if a target expands the body.

Decisions made:

- An arm of a `case` keeps one body on C, Go, direct Wasm and generic TypeScript. The arm tests its
  patterns together, a second test chooses the one that sets the places, and the body follows. On C
  and Go, `bindAny` in [lens-joins.ts](../../src/backend/lens-joins.ts) gives each place one local,
  the way paths of a branch are joined. The second test goes where the body reads none of them and
  nothing has to be freed. A case with several labels is one `switch` case.
- An arm of a `case-focus` becomes an arm for each pattern as the optimizer starts, in
  [expand-arms.ts](../../src/typed-ir/expand-arms.ts), with names of its own for all that its body
  defines, the functions of its closures included. Targets work on the parts of the owner where they
  are, so what a slot of the view is has to be known as the body is emitted. From there a borrowed arm
  has one pattern, `_` parts are in its view as in any other, and `in-place` and `rebuild` are chosen
  for each. The code grows with the number of patterns, and with their product where such matches nest.
- Record erasure writes out an arm that has a pattern with `...r` in the same way, since the body has
  to begin by building `r` for that pattern alone.
- JavaScript (linear IR) writes out every such arm, as its arms bind variables of their own. So does
  Lean, which is lowered from the same IR. The generated Lean is that of an arm for each pattern, and
  was not compiled.
- The gate is gone. `onePattern` stays where only one pattern is possible, as an internal check.
- [or-patterns-run.test.ts](../../test/or-patterns-run.test.ts) runs the samples on JavaScript and Wasm,
  and on C and Go in their lanes, and
  [ts/or-patterns.test.ts](../../test/ts/or-patterns.test.ts) on TypeScript. It also checks how many
  copies of a body each target emits.

## Phase 5 — Docs and go-chat adoption (simple) — complete

- Update the [guide](../language-guide.md) and [cheatsheet](../language-cheatsheet.md) with match
  and catch examples, binding agreement, and the rules for nesting and `...rest`.
- Combine `Constraint(m)` and `Failed(m)` in [`Driver.start`](../../examples/platforms/go-chat/platform/Driver.lm).
  Run the focused [go-chat integration test](../../test/platforms/go-chat.test.ts), then check and
  build the example with strict Go compilation.

  ```sh
  bun run laminar check examples/platforms/go-chat/apps/chat.lm
  bun run laminar build examples/platforms/go-chat/apps/chat.lm --target go --type-errors strict -o /tmp/go-chat-or-patterns
  ```

## Verification

Run `bun run typecheck` and the focused parser, diagnostics, borrowed-match, checked-error and
short-try tests. Run the new execution cases by file or name in the native and Go lanes and the
targeted TS and Wasm Bun tests, following [the backend test instructions](../../CONTRIBUTING.md#pick-a-test-slice).
Confirm compiled execution actually ran in each lane. If using the change-aware runner, preview
`bun run test:changed --dry-run` and use explicit slices if it selects broad coverage.
