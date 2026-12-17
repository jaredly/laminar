# Playground performance plan

Implements the recommendations in [the playground perf spike](../spikes/playground-perf.md).
Goal: selecting `platforms/hello-cli/draw.lm` and pressing Run checks the document **once**, and a
check costs about 300ms instead of about 1250ms. Numbers are the spike's (Apple Silicon, Bun 1.4.2,
headless Chrome); treat them as relative.

Phase order follows payoff per effort. Phases 1 to 3 shrink one check. Phases 4 and 5 make it
happen once. Phase 6 is optional.

## Design decisions

- **The probe runs against the interfaces the real pass already produced.** The requirement probe
  only needs diagnostics for the appended probe declaration, so it can analyze with
  `moduleInterfaces` for every non-root unit and re-check just the root. We keep the probe (and its
  good "required `main` interface" diagnostics) rather than replacing it with a scheme comparison,
  because the probe reuses the checker's own unification and error wording. A scheme comparison
  would duplicate that and drift.
- **Dependency interfaces for the real pass are a cache, not a build artifact.** Supplied
  `moduleInterfaces` skip a module's elaboration (`src/module-check.ts:86-121`), so its
  implementation is absent from `checked.elaborations` and therefore from lowering. Unlike the probe,
  the real pass needs those bodies. So we cannot simply feed interfaces for `laminar:schema` and
  the platform modules. Phase 3 is a feasibility gate for exactly this, and Phase 4 is only
  worth doing if the gate passes. If it does not, the fallback is to cache the _elaborations_ too
  (a per-dependency checked unit reused across checks), which is a larger change in `src/`.
- **Clean design over compatibility.** `compiler.worker.ts` and the per-edit `terminate()` are
  removed, not kept behind a flag. The `inspect` and `prepare` message shapes may change.
- **No unconditional removal of freeze/clone.** The builder's contract is a detached, frozen DTO.
  Phase 7 moves freezing behind `LAMINAR_VERIFY_IR`/tests only after everything else, and only if
  profiles still show it.
- **Request ids, not worker termination, cancel stale work.** A hung check is handled by a
  timeout that terminates and respawns the checker.

## Phase 0: baseline and benchmark harness (simple) — COMPLETE

Make the numbers reproducible so every later phase can show its win.

- Add `scripts/bench-playground-check.ts`: imports `web/bundled-platform-files.ts`, calls
  `checkPlaygroundSource` on `platforms/hello-cli/draw.lm` N times (discard the first, report median
  of the rest), and prints the elaboration count (via an env-gated counter in
  `ElaborationBuilder.finish`, or by counting `checked.elaborations`).
- Record the baseline in the plan's results table (below): about 1250ms warm, 292 elaborations.
- Add a `bun run bench:playground` script entry.

Done when: the script runs and prints median ms and elaboration count.

## Phase 1: requirement probe reuses the real pass's interfaces (complex) — COMPLETE

In `checkPlatformApplication` (`src/platform.ts:553`):

- On the success path (line 642-658), build `moduleInterfaces` from `checked.interfaces` for every
  unit except the root, and pass it in the probe's `analyzeProgram` options so only the root is
  re-checked. `compare` takes the interfaces as a parameter.
- Better still, skip the probe entirely when it cannot fail: run it for a requirement only if the
  root actually binds that name (already ensured by the missing-requirement loop). Do not
  skip it based on the pass succeeding, since a successful pass does not prove the signature matches.
- The failure path (line 598-628, implicit `main` rejected by the linked driver) has no `checked`.
  Leave it unchanged: it is rare and runs once.
- Verify the interfaces from `checked.interfaces` are valid for a second `analyzeProgram` with a
  different root text (same source ids, different root). The `supplied.source.id` check at
  `module-check.ts:91` must hold.

Tests (`bun test ./test/web-platforms.test.ts` and the platform tests under `test/platforms/`):

- Keep every existing signature-mismatch test green; they cover diagnostic text and span.
- Add one test asserting the elaboration count for an app with a platform is no longer doubled
  (using the Phase 0 counter), so the regression is caught.

Expected: about 1250ms to about 770ms.

## Phase 2: update docs and plan results after phase 1 (simple)

Re-run the benchmark, fill in the results table below, commit. Small on purpose: it is the
checkpoint that tells us whether Phase 3 is still worth the risk.

## Phase 3: feasibility gate for dependency interfaces (complex)

A throwaway-first investigation, ending in a written decision in this plan.

Question: can `analyzeProgram` take pre-checked interfaces for `laminar:schema` and the platform
modules and still produce a `checked` result that `lowerCheckedProgram` can lower, including the
dependency function bodies?

- Read how `fixture.ts` copes (it strips hosted-operation bodies deliberately) and what
  `lowerCheckedProgram` needs from `checked.elaborations` for non-root units.
- Prototype: run `analyzeProgram` once, keep `checked.interfaces` and the dependency elaborations;
  second run with `moduleInterfaces` set and check whether the dependency elaborations can be
  re-attached (or whether `ModuleInterface` can carry them) without re-inference.
- Check serialization needs: if interfaces must cross `postMessage` or be bundled at
  `web:platforms` time, find out whether `ModuleInterface` (maps, `IRScheme`) is structured-clonable.
  Per-worker in-memory caching avoids this and is the preferred option.

Output: a "Phase 3 decision" section here choosing one of
(a) interfaces plus retained elaborations, cached per checker worker;
(b) bundle-time precomputation (only if clonable and stable across compiler versions);
(c) drop item 2 and rely on Phases 1, 4, 5.

Done when: the decision is written down with measurements, and Phase 4 is rewritten to match.

## Phase 4: use dependency interfaces in the real pass (complex; scope set by Phase 3)

Implement the Phase 3 decision. Sketch for option (a):

- A `DependencyCache` in `web/platform.ts`, keyed by the unit's source id and text hash, storing
  the checked interface and the elaborations for each dependency module.
- `checkPlaygroundSource` passes it through `prepareBundledPlatform`/`prepareDefaultPlatform`
  to `analyzeProgram` as `moduleInterfaces`, and merges the stored elaborations into `checked`
  before lowering.
- Invalidation: platform and library files are bundled, so the key is stable per build. Only the
  root document changes between edits.
- Must keep `typeErrors: 'strict'` and `'defer'` behavior and diagnostics located in dependency
  files identical (a cached interface has no new diagnostics to report).

Tests:

- Check `draw.lm` twice in one process: results (diagnostics, program, `hosted`, `schemas`) deeply
  equal to an uncached run. Add this to `test/web-platforms.test.ts`.
- A root edit that changes an imported name still reports the error.

Expected: about 770ms to about 300ms warm.

## Phase 5: one long-lived checker worker (complex)

Replace `compiler.worker.ts` and the prepare half of `repl.worker.ts` with `checker.worker.ts`.

- Protocol in `web/repl-protocol.ts` (or a new `checker-protocol.ts`): requests carry an `id`,
  replies echo it. Request kinds: `inspect` (the existing `inspectSource` view data) and `check`
  (the prepare step: strict check plus ledger replay, replying `prepared`).
- A result cache inside the worker keyed by `(path, source, typeErrors, args)`, holding the
  `checkPlaygroundSource` result. `inspect` and `check` of the same document hit it, so select
  plus Run checks once. Bound it (for example the last 8 entries).
- `web/useInspection.ts`: spawn the checker once (module-level or ref), send requests with
  increasing ids, ignore replies whose id is not the latest, and drop the per-edit `terminate()`.
  Keep the 300ms debounce.
- Timeout: if a request exceeds a limit (start with 10s), terminate, respawn, and surface an
  error result. Keep the existing `onerror` fallback result.
- `repl.worker.ts` keeps only the one-shot runner role (direct Wasm, and TS when no hot worker is
  configured) until Phase 6. Its check still happens there; the gain here is for inspection and prepare.
- Update `web/repl-driver.ts` and `web/useRepl.ts` to send `check` to the checker instead of
  spawning a prepare worker.

Tests: the playground drivers are exercised by `test/web-platforms.test.ts` and any `repl-*`
tests; add a unit test of the request-id/stale-reply logic that does not need a browser (factor it
into a small pure module, for example `web/latest-request.ts`).

Manual check: build with `bun run web:build`, select the example, press Run, and confirm in the
worker timeline that only one check happens. Compare against the spike's timeline table.

## Phase 6: runner takes a checked program (complex, optional)

Only do this if profiles after Phase 5 still show the runner's own check.

- First verify, with a small script, that the pieces `checkPlaygroundSource` returns survive
  `postMessage`/`structuredClone`: `program`, `hosted` (operation tables), `schemas` (descriptors and
  encoders; functions will not survive and need re-creation on the receiving side), `sources`,
  `diagnostics`. Record which fail.
- If everything survives, change `hot.worker.ts` `load` (check at line 159) and the TS path in
  `repl.worker.ts` to accept the checker's result and skip their own check. Run becomes cache hit
  plus spawn runner, and the serial wait (`prepared` at 2667, hot worker at 2668) disappears.
- If `schemas` or `hosted` cannot be cloned, send only what is clonable plus the platform id and
  rebuild the rest from the bundled platform inside the runner. Do not re-check the source.
- Count checks inside `hot.worker.ts` (the spike did not): confirm `load` does not check twice
  through the session loader.

## Phase 7: reduce clone and freeze cost (complex, optional)

Only if profiles still show it after the above.

- `src/platform.ts:1164`: replace `structuredClone(lowerCheckedProgram(checked))` with structure
  sharing, if lowering can be shown not to alias checker-owned mutable state.
- `ElaborationBuilder.finish`: stop cloning per definition where the result is already owned.
- Make `freezeTree` a no-op unless `LAMINAR_VERIFY_IR` or a test flag is set. Bun tests already set
  `LAMINAR_VERIFY_IR=1`, so the existing suite keeps the guarantee.

Expected: about 18% of the remaining check. Verify with the Phase 0 benchmark, and run the IR
verification tests with `LAMINAR_VERIFY_IR=1`.

## Results

| phase    | check ms (warm, draw.lm) | elaborations | select+Run checks |
| -------- | -----------------------: | -----------: | ----------------: |
| baseline |                     1217 |          292 |                3+ |
| 1        |                      817 |          153 |                3+ |
| 4        |                        — |            — |                 — |
| 5        |                        — |            — |                 — |

## Risks

- Phase 3 may show dependency interfaces cannot be reused without their bodies. The plan degrades
  to Phases 1, 5 and 6, which still cut the check count from 3+ to 1.
- Skipping or restructuring the probe can change diagnostics for signature mismatches. The
  existing mismatch tests must stay green and are the guard.
- A single checker worker means a runaway check blocks inspection until the timeout fires.
- Spike numbers come from one headless Chrome run with two workers concurrent; re-measure on a
  slower machine before declaring victory.

## Testing notes

Run targeted tests only, for example `bun test ./test/web-platforms.test.ts`, never the full suite.
Use `bun run test:changed --dry-run` before running a multi-file selection, and
`bun run typecheck` and `bun run format:check` before each commit.
