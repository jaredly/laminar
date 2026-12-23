# Random differential tests for Wasm and TypeScript

**Status:** done (2026-12-22). Difficulty: simple.

Found by the [architecture review](../spikes/architecture-review.md#2-random-differential-tests-skip-wasm-and-typescript).

## Problem

The random owned-lens and throw generators compare compiled backends with the reference, but only C and Go
run them in CI. All 757 tests in `test/wasm/corpus.test.ts` pass while the direct Wasm backend
[runs handlers with a stale error](wasm-stale-error-in-handlers.md), a bug that `throwsProgram` hits on
97 of its first 160 seeds.

- `wasm` is not a `BackendName` in `test/backend/backends.ts`; Wasm has its own corpus runner instead.
- `ts` is a `BackendName`, but no CI lane selects it for `compiledRandomCases`
  (`test/backend/random-cases.ts`).

## Work

1. Add `wasm` to `BackendName` and `expectRun`, compiling with `compileWasmSource` and running with
   `runWasm`. It needs no external toolchain, so it is always available.
2. Run the `throws` and `owned-lens` generators on `wasm` and `ts` in the existing CI jobs for those
   backends. Leave the task variant out for `wasm`, which rejects tasks.
3. Keep `LAMINAR_LENS_SEEDS` and `LAMINAR_THROW_SEEDS` working for reproduction on both backends.
4. Update the test tables in [architecture.md](../architecture.md#tests).

For a sense of cost, a trial with IR verification on ran about two Wasm programs a second in one process.
TypeScript agreed with the reference on 65 throw seeds and 40 owned-lens seeds, and Wasm on 148 owned-lens
seeds, so only Wasm with `throws` should need a compiler fix.

## Outcome

`wasm` is a `BackendName`, and the `direct-wasm` and `typescript` CI jobs run `bun run test:random` with
`LAMINAR_BACKENDS` set to their backend: 40 seeds of each generator.

## Done when

- CI runs at least 40 seeds of each generator on both `wasm` and `ts`, and they pass.
- With the stale-error fix removed, the Wasm `throws` cases fail.
- A failing seed prints its number and source, as it does for C and Go.
