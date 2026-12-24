# Direct Wasm skips cleanups when a self tail call loops

**Status:** open (found 2026-12-24 during the [undo library](../done/undo-library-plan.md) work).

## Problem

Direct Wasm turns a self tail call into a loop. If the call sits inside a branch, the cleanups of the
blocks around that branch never run on the passes that loop. The result is wrong, with no error.

```laminar
fn held(mut n) ~{
    lens fd <- n
    try { Console.print("bye") } catch { _ -> () }
}
fn go(n: Int): () {
    let l = ~held("c")
    if n == 0 then () else go(n - 1)
}
go(2)
```

The reference evaluator and TypeScript print `bye` three times. Direct Wasm prints it once.

## Cause

`tailSelfCall` in `src/backends/wasm/lower.ts` looks for the call inside the arms of a final `case`,
`scope` or `try`, but checks for cleanups only on the innermost block.

Refusing to loop whenever an enclosing block has a cleanup would probably make many functions use stack on
every step. Separate the cleanups that can be observed, such as ending a lens or running user code, from
drops, which do nothing on Wasm because it frees no memory during a run.

## Done when

- The program above matches the reference.
- `test/wasm/tail-calls.test.ts` covers a lens in the function body and one in a block between the body and
  the call. Both tests fail without the fix.
- The deep recursion tests in that file still pass.
