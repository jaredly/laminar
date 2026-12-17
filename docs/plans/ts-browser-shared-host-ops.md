# Share plain-JS host operations with the standalone `ts-browser` adapter

## Problem

A browser platform's hosted operations exist twice. `host/browser/host.ts` is written once in plain
JS values and bound to both engines by `src/browser-host-adapter.ts`; the playground uses only this.
`host/ts-browser/host.ts` is a hand-copied, generated-runtime-flavoured duplicate (image-draw: 123
lines each) used only by the standalone `ts-browser` product and its tests. `ts-browser/form.ts` is
likewise a copy of `browser/form.ts`. The two drift (e.g. a `boudnds` export typo in the copy).

## Design decisions

- One source of truth for operations: the `host/browser/` ops module. `ts-browser` wraps it with
  `createBrowserHostAdapter` instead of carrying its own copy.
- Clean design over compatibility: `assembly.operations` for `ts-browser` may point at a module that
  is bundled with the shared ops; no dual-format support is kept.
- The operations module must be importable from both places, so it is split from `host.ts`
  (`createHost`, state, DOM-adjacent bits) into a pure `operations.ts` with no `@/src` value imports
  except `LaminarThrow`, which is re-exported by the adapter for both contexts.
- Scope: image-draw first (the only platform with a full duplicate); demo-io, portable-cli and
  text-game have no `ts-browser` adapter and are untouched. retained-values and tea-ui have
  `ts-browser` hosts with no `browser/` twin, so they are out of scope.

## Phases

1. Investigate assembly (complex). Determine how `ts-browser` assembly resolves `module`/`entry`/
   `operations`, whether it can bundle files outside the package (`src/browser-host-adapter.ts`,
   `src/runtime-values.ts`), and what the cache key must include. Write the answer into this plan;
   pick between bundling `src/` into the product or emitting a small adapter-runtime file.
2. Make the adapter bundleable (complex). Remove or isolate any dependency of
   `browser-host-adapter.ts` that a standalone product cannot carry (`./repl.ts`, `./eval-typed.ts`
   types are type-only; verify). Expose a build-time entry that returns `hostOperations` only.
3. Split image-draw ops (simple). Move the canvas store and operations from
   `host/browser/host.ts` into `host/browser/operations.ts`; `host.ts` imports it. Pure refactor;
   playground behaviour unchanged.
4. Point `ts-browser` at shared ops (complex). Replace `ts-browser/host.ts` with a thin module that
   wraps `operations.ts` via the adapter; keep `index.ts`'s `draw`, `setTarget`, `takeBalance`,
   `reclaim` surface. Fix `Canvas.bounds` symbol naming in the process.
5. Share the form builder (simple). Delete `ts-browser/form.ts`; `ts-browser/index.ts` imports
   `host/browser/form.ts` (it must stay free of `laminar_generated` imports, which it already is
   apart from the descriptor argument). Reconcile the 253 vs 100 line difference first.
6. Tests and docs (simple). Update `test/platforms/image-draw-form.test.ts`, `phase5-*` tests and
   `docs/platform-author-guide.md` (the `ts-browser` host section) to describe the single ops file.

## Verification

Run targeted tests only: `bun test ./test/platforms/image-draw-form.test.ts`,
`./test/platforms/phase5-conformance.test.ts`, `./test/platforms/phase5-browser.test.ts`, then
`bun run typecheck` and `bun run web:build`. Confirm the playground draw still works on both the
reference and TypeScript engines.

## Risks

- Bundling `src/` into a user-facing product enlarges it and couples it to compiler internals; if
  phase 1 shows that is unacceptable, fall back to emitting a tiny adapter-runtime file in the
  product and keep `src/browser-host-adapter.ts` as its single source.
- Handles are `bigint` in the product but may differ in wasm-browser; that profile is unaffected.
