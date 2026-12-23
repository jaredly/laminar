# Direct Wasm runs handlers and cleanups with a stale error

**Status:** done (2026-12-22). Difficulty: simple.

Found by the [architecture review](../spikes/architecture-review.md#1-wasm-runs-handlers-and-cleanups-with-a-stale-error).
Land it together with [random differential tests for Wasm and TypeScript](wasm-ts-random-differential-tests.md),
which reproduces it on most seeds.

## Problem

Generated Wasm reports a thrown error through a global named `error`, and each `try` enters its handler
when that global is non-zero. User code can run while the global still holds an error that has already
been dealt with. Any `try` in that code sees the old error and runs its own `catch`, though nothing in it
threw. The result is wrong silently if the `catch` accepts every case, and a fatal trap 2 (no matching
arm) if it does not.

Only the direct Wasm backend is known to be affected.

## Reproducers

**A. A `try` reached from a handler.** The reference prints `"fine"`; Wasm prints `"WRONG"`.

```laminar
// laminar: dual
fn safe(n) { try { if n > 100 then throw Small(n) else "fine" } catch { _ -> "WRONG" } }
{ try { if true then throw Worse(9) else "none" } catch { Worse(_) -> safe(1) } }
```

**B. A `try` reached from a cleanup during unwinding.** The reference returns unit; Wasm traps with code 2.

```laminar
// laminar: dual
fn inner(n) { try { if n > 100 then throw Small(n) else () } catch { Small(_) -> () } }
fn conn(mut n) ~{
    lens fd <- n
    inner(1)
}
{ try {
    let l = ~conn("c")
    if true then throw Worse(9) else ()
} catch { Worse(_) -> () } }
```

B also fails when the error comes from a call (`boom(true)`) instead of a `throw` in the same body.

To compare targets, use `compileWasmSource(checkedEntry(source))` with `runWasm`, and `referenceRun`, as
`test/wasm/runtime.test.ts` and `test/wasm/corpus.test.ts` do.

## Root cause

Both are in `src/backends/wasm/lower.ts`.

1. **The `try` case clears the error after the handler, not before** (around line 2121):

   ```ts
   handled.push(
       globalSet('error', i32(0)),
       set(resultLocal, blockLower(ctx, i.handler)),
   );
   ```

   `blockLower` appends the handler's instructions to `handled` while the arguments of `push` are still
   being evaluated, so the clear lands after the whole handler body.

2. **Unwinding runs cleanups with the error set.** The `throw` case (around line 2131) sets the global and
   then calls `clean(ctx, i.unwind)`. The failure branch of a call (around line 2036) finishes its lens
   adapters and calls `clean` while the callee's error is still in the global.

## Fix

1. Push the clear and the handler in two separate statements.
2. For `throw`, evaluate and save the value, run the cleanups, then set the global. For a failed call, save
   the global in a local, clear it, finish the adapters and run the cleanups, then restore it before
   branching to the handler. Keep the `uncaught` path trapping with code 4 and the payload still in `error`.
3. Check the other places that read or clear `error`: the entry thunks around lines 2318 and 2352–2362,
   where an error is encoded and disposed before the global is cleared. Decide whether user code can run
   there, and fix it the same way if so.

A trial of 1 and 2 made both reproducers and seeds 0–159 of `throwsProgram` agree with the reference; the
current code fails 97 of those 160. Fix 1 alone is not enough. The trial was reverted, and did not cover
item 3 or the platform-boundary tests.

## Outcome

Fixes 1 and 2 landed as described, with regression tests in `test/wasm/pending-error.test.ts`.

Item 3 needed no change. The entry thunks encode and dispose an error with the global still set, but no
user code can run there: a boundary error is a `WasmWireType`, which is plain data and cannot hold a
closure or a lens. Standalone `main` traps without running anything.

## Done when

- Both reproducers, and the failed-call form of B, agree with the reference and have regression tests in
  `test/wasm/`. Include a catch-all handler, since that is the case that fails silently.
- An uncaught error whose cleanup contains a `try` still reports and traps as before.
- Item 3 is resolved, with a test if anything changed.
- `bun run test:wasm` and `bun test ./test/platforms/wasm-direct-browser.test.ts` pass.
