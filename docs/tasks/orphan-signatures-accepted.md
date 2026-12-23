# Some signatures with no implementation are accepted

**Status:** open. Found while removing the second checking path
([phase 7](../plans/architecture-review-steps-2-4.md)).

A signature that nothing implements is reported only when a test or an expression comes right after it.
At the end of a file, or before another signature, `checkSource` accepts it without a diagnostic:

| Program | `checkSource` |
| --- | --- |
| `f :: () => Int` | accepted |
| `f :: () => Int`, `g :: () => Int`, `fn g() { 1 }` | accepted, though nothing defines `f` |
| `a :: Int`, `b :: Int`, `const b = 1` | accepted, though nothing defines `a` |
| `f :: () => Int`, `test "t" { () }` | `orphan-declaration` |
| `f :: () => Int`, `1` | `declaration-name` |

A type between a signature and its function is a different case, and is fine: the signature applies.

The removed `checkTypedFile` refused all of these with `orphan-declaration`. Production has always
differed, and "keep their handling in source checking" in `test/mutual-recursion.test.ts` asserts it.

Decide if this is intended, perhaps for a file that is being edited. If not, report
`orphan-declaration` in each case. Preparation already finds them (`orphan` and `pending` in
`src/frontend/dependencies.ts`), and tests in `test/impl.test.ts` and `test/infer.test.ts` cover that part.
