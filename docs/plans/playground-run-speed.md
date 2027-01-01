# Run a large application in the playground in under 2 seconds

## Goal

In the playground, with the Direct Wasm backend and
`examples/platforms/game-2d/apps/asteroids.lm` already on screen and checked, pressing Run starts
the game in **under 2 seconds**, both unedited and after editing one function body.

The app and its platform are about 1,300 lines. A first load of the page (loading the compiler,
checking the built-in library, checking the app) is measured and reported, but is not held to the
2 seconds.

## Where the time goes now

Measured in Bun on an i7-4790 that was 60–100% busy with other processes, so treat every number as
rough: the same step varied by up to 2x.

Run on a Wasm platform app starts a **new worker**, which ignores the check it is handed and calls
`emitPlatformWasm(request.source)` (`runHostedWasm` in `web/repl.worker.ts`). That cold compile
takes 9–14s. One profiled run of 12.3s, with overlapping parts:

| Part | Time |
|---|---|
| Checking the app and platform (includes the built-in library) | 4.3s |
| of which the built-in library, once per worker | 1.7s |
| Verifying the typed program | 1.2s |
| Optimizing, specializing and lowering to concrete IR | 3.8s |
| Emitting Wasm | 1.2s |
| Boundary fingerprints | 0.6s |

In the browser, before the fix to the timeout: 8.6s for Run's check, then about 12s in the Run
worker before the game responded.

Other findings:

- The checker worker keeps an item cache (`src/item-cache.ts`), but `web/platform-wasm.ts` and
  `web/platform-emit.ts` don't pass it (`session`) to `prepareBundledPlatform`. Passing it in a
  trial took a repeated Wasm inspection from about 5.8s to 4.6s, much less than an edited re-check
  (0.6s) suggests it should.
- Specialization, representation inference, concrete lowering and Wasm emission are whole-program
  and not cached. Building an unchanged app again costs nearly as much as the first time.
- `specializeOptimizedProgram` calls `structuredClone` on the whole program twice.
- Showing the WAT tab builds every text view, whether or not it is open.

## Design decisions

- **Compile in the long-lived checker worker.** It already holds the checked program and the
  caches. The Run worker receives `{ wasm, loader, hosts }` and only instantiates and runs. The
  alternative, sending caches to each new Run worker, copies more and keeps two compilers warm.
- **One compile serves Run and inspection.** They currently prepare the same boundary separately.
- **No precompiled Wasm for examples.** It would make unedited examples instant but do nothing for
  an edited one, which is the case that matters.
- **IR verification stays off** unless `LAMINAR_VERIFY_IR=1`, including in
  `preparePlatformProject`. Phase 1 of the [`check` performance plan](check-performance.md) makes
  that change and removes `session.verified`. This plan does not make verification incremental. If
  that phase has not landed when phase 3 starts, do it first.
- The checker answers one request at a time, so a compile delays editor requests while it runs.
  Accept that for this plan; at 2 seconds a second worker isn't worth its memory.

## Phases

### Phase 1: a repeatable measurement (simple)

- [ ] Add `scripts/measure-playground-run.ts`, which drives the checker the way the page does and
  prints the time of each part for: first check, Run with nothing edited, and Run after editing
  one function body in `asteroids/Ship.lm`. Each scenario runs several times; report the median.
- [ ] Record a baseline in this document from an idle machine, and one Run timing from the browser.

### Phase 2: stop the quadratic lookup in the IR printer (simple)

- [x] `printOptimizedProgram` searched the block list for every value it printed. A map takes it
  from 2.2s to 0.2s, with byte-identical output. This does not affect Run.

### Phase 3: compile in the checker (complex)

- [ ] Add a checker request that returns the Wasm binary, loader text and host list for a checked
  document, passing `playgroundSession` to `prepareBundledPlatform`.
- [ ] Make `runHostedWasm` use that result and delete its call to `emitPlatformWasm`.
- [ ] Do the same for standalone documents (`runWasmDocument`), so there is one path.
- [ ] Keep Stop, superseded requests and the checker restart working while a compile is pending.

Done when Run does no checking or compiling in the Run worker. This should remove the second check
and the second built-in library check.

### Phase 4: reuse the check across profiles (complex)

- [ ] Find why preparing for `wasm-direct-browser` re-checks items the editor's `ts-browser` check
  just cached. Start at `optionsFingerprint` (`src/item-cache.ts`), which keys on the platform
  authority.
- [ ] Share every item whose result cannot differ between the profiles.

Done when preparing an unchanged, already checked app checks no items (`ItemCache.stats.misses`).

### Phase 5: compile each result once (simple)

- [ ] Keep the last compiled result by source and path, so Run after inspection, and a repeated
  Run, compile nothing.
- [ ] Build the optimized IR, concrete IR and WAT text only for the tab that is open.

### Phase 6: speed up a compile after an edit (complex)

After phases 3 to 5, an unedited Run should be quick. An edited one still pays for the whole
backend, about 5s today, so it needs to be about 3x faster. Profile again, then take the largest
costs first. Candidates from the current profile:

- [ ] Remove the repeated whole-program clones in `src/specialize/specialize.ts`.
- [ ] Reduce boundary fingerprint encoding (`src/boundary/fingerprint.ts`) and deep freezing
  (`freezeTree`).
- [ ] Cache per-unit work in representation inference and concrete lowering, as the optimizer
  already does.

It is not known yet whether the first two are enough. If per-unit caching is needed, write it up as
its own plan: specialization makes a unit's output depend on its callers.

Done when the edited scenario from phase 1 is under 2 seconds.

## Not covered

- The first check of a freshly loaded page, including why type-checking runs at only a few hundred
  lines per second. Worth its own investigation.
- The TypeScript backend's Run path. Measure it in phase 1; apply phase 3 to it if it has the same
  shape.
- [Project files](../done/playground-project-files.md) will let a Run include several edited files. Phase
  3's request and phase 5's key must take all of them, whichever lands second.
