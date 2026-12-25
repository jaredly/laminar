# Direct Wasm skips cleanups when a self tail call loops

**Status:** done (2026-12-24). Found during the [undo library](undo-library-plan.md) work.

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

The compiler searched each function for one self call to turn into a jump, and checked for cleanups only
on the innermost block. A jump never comes back, so everything due after the call was skipped. That was
wrong in four ways:

- a lens held in the function body never ended;
- nor did one held in a block between the body and the call;
- nor did a lens passed to the call, as in `go(n - 1, ~held("c"))`;
- an enclosing `try` did not catch the call's error, which escaped to the caller.

## Fix

`src/backends/wasm/lower.ts` now decides at each self call, while lowering it, when the pending cleanups
are known. The call becomes a jump only if nothing observable is due after it. Only ending a lens runs
program code, and most lenses are plain borrows with nothing to restore, so passing `~state` along still
loops. Dropping a value never prevents a loop.

Every self call in tail position can now jump, not only the first one found. Across the test samples,
examples and benchmarks no function stopped looping, and some that used stack on every step now loop.

`test/wasm/tail-calls.test.ts` covers all four cases.
