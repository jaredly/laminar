# Preparing and compiling for direct Wasm takes too long

Running `examples/platforms/game-2d/apps/asteroids.lm` (about 1,400 lines with its modules) in the
playground on direct Wasm takes many seconds from pressing Run to the game starting. The target is
**under 2 seconds** for an app that is already open and checked, both unedited and after editing one
function body.

## Where the time goes

Bun 1.5.0 on an i7-4790 with other processes running, so use these as relative sizes. A cold
`emitPlatformWasm` took 9 to 14s. One profiled run of 12.3s, with overlapping parts:

| Part | Time |
| --- | --- |
| Checking the app and platform (includes the built-in library) | 4.3s |
| of which the built-in library, once per worker | 1.7s |
| Verifying the typed program | 1.2s |
| Optimizing, specializing and lowering to concrete IR | 3.8s |
| Emitting Wasm | 1.2s |
| Boundary fingerprints | 0.6s |

## Causes

- Run starts a new worker that ignores the check it is handed and compiles from source
  (`runHostedWasm` in `web/repl-worker-runtime.ts`).
- `web/platform-wasm.ts` does not pass the item cache session to `prepareBundledPlatform`. Even
  with it, preparing for `wasm-direct-browser` reuses much less than an edited re-check does.
- Specialization, representation inference, concrete lowering and Wasm emission are whole-program
  and not cached.
- `specializeOptimizedProgram` calls `structuredClone` on the whole program twice.

## Related

[`check` performance plan](../plans/check-performance.md) covers the checking and verification
parts. IR verification is to be off unless `LAMINAR_VERIFY_IR=1`, which its phase 1 does.

## Plan

[Run a large application in the playground in under 2 seconds](../plans/playground-run-speed.md).

Plan for the optimizing, specializing and lowering row:
[Make optimizing, specializing and lowering to concrete IR faster](../plans/lowering-to-concrete-speed.md).
