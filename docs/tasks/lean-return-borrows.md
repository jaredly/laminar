# Lean extraction for `borrows` clauses that release an argument

Follow-up to [return borrow annotations](../done/return-borrow-annotations-plan.md).

A lens result's `borrows` list may leave out an input the function borrows, which is then
released when the call returns. Every execution path handles this, but Lean extraction
refuses it with `unsupported-borrows`: `compileLinearDefinition` in `src/compiler-core.ts`
calls `refuseReleasedArguments`.

## Goal

Extract Lean for programs that define or call such functions.

## Notes

- The `linear`/`js` lowering already handles the split: a releasing function returns
  `(focus, back, released finals...)` and `back` returns only the retained arguments (see
  [linear IR](../linear-ir.md)). Lean extraction uses `lowerLinearProgram(program, root)`, so
  much of this may carry over. It has not been checked.
- The work is to remove the refusal, check the emitted Lean for the release fixtures in
  `test/backend/return-borrow-samples.ts` with Lean itself, and add tests.
- `refuseReleasedArguments` has no other caller, so it can be deleted with the refusal.
