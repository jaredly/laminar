# Playground performance spike: `platforms/hello-cli/draw.lm`

Selecting `platforms/hello-cli/draw.lm` in the playground and pressing Run takes seconds at
every stage. A 34-line program should be near-instant. This spike measures where the time goes.
It changes no product code. The numbers come from an Apple Silicon Mac, Bun 1.4.2 and headless
Google Chrome. Treat them as relative sizes, not absolute budgets.

## Summary

The program is tiny, but it is an application of the `image-draw` platform. Checking it means
checking the platform's package source (`Cli.lm`, `Text.lm`, `Driver.lm`, …) and the
`laminar:schema` library, because `Config` uses `derive schema`. The playground does this from
source, from scratch, **in a fresh cold worker, three or more times per select-and-run**. Each
check costs about 1.25s warm. The causes, largest first:

1. **Each check analyzes the whole module graph twice.** `checkPlatformApplication` re-runs
   `analyzeProgram` over the entire graph as a "requirement probe" for each of the platform's value
   requirements, even when the first pass succeeded. This is about 480ms of 1250ms (39%).
2. **Dependency modules are re-checked from source every time.** `laminar:schema` (42 KB) alone costs
   about 270ms per analysis, so about 540ms per check once the doubling above is counted. The
   platform's own modules cost about 190ms per analysis. `AnalyzeProgram` already accepts
   pre-checked `moduleInterfaces`, but the playground never supplies them.
3. **The playground checks the same document in three separate workers**, and the compile worker is
   thrown away after every edit. Nothing is shared or cached between them.
4. **Cloning and freezing is a significant tax.** The whole-program `structuredClone` and the
   `freezeTree` calls are about 25–30% of the check (details below).

## What the user sees

Timeline from headless Chrome against the production build (`bun run web:build`, served
statically). Times are ms since page load. "Compiler" is `compiler.worker`, "REPL" is
`repl.worker`, "hot" is `hot.worker`.

| t (ms) | event                                                                                  |
| -----: | -------------------------------------------------------------------------------------- |
|    418 | compiler worker spawned for the default "Hello" source; replies in 209ms               |
|   1276 | example `hello-cli/draw.lm` selected; compiler worker spawned after the 300ms debounce |
|   1471 | REPL worker spawned (it also checks the document)                                      |
|   2667 | REPL worker reports `prepared` (1.2s after spawn)                                      |
|   2668 | hot worker spawned for Run                                                             |
|   2994 | compiler worker replies: **1.7s** after spawn                                          |
|   4072 | hot worker `ready` / `document-complete`: **1.4s** after spawn                         |

So selecting the example takes about 1.7s to get a compile result, and Run takes a further
1.4s on top of the REPL worker's own 1.2s. The two phases are serial: the hot worker starts only
once the REPL worker is `prepared`. The trivial default program compiles in 209ms, including
worker startup. Fetching and evaluating the 2.3 MB worker bundle is therefore at most about 200ms,
and the rest is checking `draw.lm`'s platform.

## Where a check goes

`checkPlaygroundSource` on `draw.lm`, steady state in Bun (about 1250ms; the first call is about
1.9s with a cold JIT). A trivial pure program takes about 50ms through the same function.

| phase                                     |   ms | notes                                                                                                     |
| ----------------------------------------- | ---: | --------------------------------------------------------------------------------------------------------- |
| `analyzeProgram`, real pass               | ~460 | `laminar:schema` 267, `Cli.lm` 50, `Text.lm` 50, `draw.lm` 35, `Driver.lm` 19, `Rgb.lm` 20, `Canvas.lm` 8 |
| `analyzeProgram`, requirement probe       | ~460 | same graph again, with a probe declaration appended to the root (`compare` in `src/platform.ts`)          |
| `lowerCheckedProgram`                     | ~155 |                                                                                                           |
| `structuredClone` of the lowered program  |  ~90 | `src/platform.ts`, `structuredClone(lowerCheckedProgram(checked))`                                        |
| install wrappers and `verifyTypedProgram` |  ~40 |                                                                                                           |

Instrumenting `ElaborationBuilder.finish` confirms the doubling: 292 elaborations per check,
against 145 typed units in the result.

CPU profile (`bun --cpu-prof`, six checks): `structuredClone` is 32% of self time. It is called
from `ElaborationBuilder.finish` (once per elaborated definition, about 40% of the clones by
sample), `preparePlatformProject` and `lowerTypedProgram`. `Object.freeze` and `freezeTree` add
about 5% more self time.

### Experiments

Both experiments were throwaway edits, reverted afterwards.

| change                                                         |                         check time |
| -------------------------------------------------------------- | ---------------------------------: |
| baseline                                                       |                             1250ms |
| `freezeTree` no-op                                             |                             1100ms |
| `freezeTree` no-op and no clone in `ElaborationBuilder.finish` |                             1020ms |
| skip the requirement probe (`compare`)                         | **770ms** (elaborations 292 → 145) |

Removing the probe is the largest single win. Clone and freeze removal is worth about 18% and
is not safe to do unconditionally, because the builder's contract is a detached, frozen DTO.

## Recommendations

Roughly in order of payoff per effort. Items 1 and 2 make one check cheap. Items 3 and 4 make
sure it happens once. Item 5 is a smaller, riskier win.

1. **Do not re-analyze the whole graph for the requirement probe.** The probe exists to produce a
   good diagnostic when `main` does not match the platform's signature. Options: run it only after
   the real pass fails; or check the requirement's signature against the already-inferred scheme
   (no second analysis); or probe with `moduleInterfaces` for every dependency, so only the root is
   re-checked. Saves about 480ms per check.
2. **Feed pre-checked interfaces for dependencies.** `analyzeProgram` takes
   `moduleInterfaces` and `src/boundary/fixture.ts` already uses it. Precompute the interfaces of
   `laminar:schema` and each bundled platform package at bundle time (`bun run web:platforms`), or
   lazily once per checker worker (item 3 makes "once per worker" cheap). That removes about 270ms
   (schema) and about 190ms (platform modules) per analysis. Together with item 1, a check drops
   from about 1250ms to roughly 300ms (root module, lowering, verify).
3. **Replace the compiler worker and the REPL worker's prepare step with one long-lived checker
   worker** ([step 1 of the consolidation](#worker-consolidation)). It keeps one cache keyed by
   source and path, so selecting an example and pressing Run check it once instead of twice, and
   it stays JIT-warm (the first check in a worker is about 50% slower than later ones).
   Cancellation becomes a request id that discards stale replies, replacing the per-edit
   `terminate()` in `web/useInspection.ts`; respawn the checker only if a request exceeds a
   timeout.
4. **Make the runner take a checked program instead of source**
   ([step 2](#worker-consolidation)). `hot.worker`'s `load`, and the TS-engine path in
   `repl.worker`, would accept the checker's result and skip their own check. Run then becomes
   "checker cache hit, spawn a runner", which also removes the serial wait between the prepare
   step and the hot worker that the timeline shows (`prepared` at 2667, hot worker spawned at
   2668). No separate "overlap the phases" work is needed. Verify first that the hosted-operation
   tables and schema descriptors survive `postMessage`.
5. **Reduce clone and freeze cost.** Have the lowering stage structure-share instead of cloning
   the whole program, and freeze only in tests or under `LAMINAR_VERIFY_IR`. Worth about 20%, but
   it touches immutability guarantees, so do it after the items above. It matters less once a
   check runs once.

Suggested order: 1 and 2 together (they are about the checker itself), then 3, then 4 if the
runner's own check still shows up in profiles, then 5.

## Worker consolidation

Do we need three workers? The split follows the history in
[the hot-reload plan](../done/hot-reload.md), not a requirement that three be separate. The
hot-reload phases added a persistent worker next to the existing REPL worker without retiring it.

| worker            | lifetime                                 | does                                                                                                                                                                                                                               |
| ----------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compiler.worker` | one per edit, terminated after one reply | the inspection views (typed IR, optimized IR, generated code, types)                                                                                                                                                               |
| `repl.worker`     | one per operation                        | (a) the **prepare** step: strict check of a candidate document plus replay of the REPL ledger, replying `prepared`; (b) the one-shot runner for engines with no hot support (direct Wasm, and TS when no hot worker is configured) |
| `hot.worker`      | one per running document                 | a persistent reference or TS session: `load`, `swap-check`, `swap-apply`, `eval`, `reply`, `stop`                                                                                                                                  |

Two things in the plan explain the duplicated check on Run:

- Phase 4b says: "Explicit Run while a live program exists is a restart: the prepare worker still
  performs the strict check and ledger replay, then `HotDriver.reload` starts a fresh worker."
  So Run is prepare (check #1, in `repl.worker`) followed by a fresh hot worker (check #2, in
  `hot.worker`). This matches the timeline above, where the hot worker spawns at 2668 right after
  `prepared` at 2667.
- Phase 4a says the hot worker's `load` checks "through the playground checker (cached by source
  and path, so the first load checks once)". That cache lives inside one worker. Because a full
  reload is a fresh worker, it is cold every time and never sees the prepare worker's result.

What each split is actually for:

- **Prepare as a separate step** is a gate. A candidate that fails its strict check is rejected
  before anything touches the live program. That is a decision about the checker's result, and
  it does not need its own worker.
- **A runner separate from the checker** is worth keeping. Stop must be able to kill a running
  program, and a long-running program should not block checking. The hot worker's persistent
  design already has this property.
- **The compiler worker** is separate only so that a fresh worker cancels stale work. A request
  id does the same job without the per-edit cold start. It does not appear in the hot-reload plan
  at all.

Proposed shape, in two steps:

1. **One long-lived checker worker** for the inspection views and the prepare step. They then share
   one cache keyed by source and path, so selecting an example and pressing Run check it once instead of
   twice. This is a modest change: both are already "check this source, return a result" requests.
   Cancellation becomes a request id that discards stale replies. The cost is that a runaway check
   can no longer be killed by terminating the worker. The fallback is to terminate and respawn the
   checker only when a request exceeds a timeout.
2. **Make the runner take a checked program instead of source.** `hot.worker` `load` would
   accept the checker's output and skip its own check. The lowered program is documented as a
   detached, serializable DTO, so it should survive `postMessage`. I did not verify that the hosted
   operation tables and schema descriptors that `checkPlaygroundSource` also returns survive it,
   and they are the likely sticking point. This step is more work, and it also needs the TS-engine
   path in `repl.worker` (the non-hot runner) to take a program instead of source.

Ordering: this section's steps are recommendations 3 and 4. Recommendations 1 and 2 (drop the
probe, supply dependency interfaces) shrink a check to roughly 300ms, which makes the current
three checks tolerable. Consolidation is the structural fix that stops the cost multiplying again
as the platform grows. Step 1 is cheap enough to do alongside them. Step 2 is optional after that.

## Caveats and things not verified

- Browser numbers are from one headless Chrome run, with the compiler and REPL workers running
  concurrently. Two workers on a busy or low-core machine will be slower than shown.
- I did not count the checks the hot worker performs internally. `web/hot.worker.ts` calls
  `checkPlaygroundSource` once at line 159, and the load path may check again through the session
  loader. If it does, Run is slower than this measurement suggests.
- Only the TypeScript backend was exercised in the browser. In Bun, `inspect` for the TS backend
  adds about 0.7s on top of the check (lowering and printing); the C and Go views add 1.4–2.3s
  and currently fail for this platform with an adapter-bindings error, which is a separate issue.
- The probe skip was measured, not validated: it removes the diagnostics for signature
  mismatches against the platform's requirements, so a real change needs tests for that path.

## Reproducing

```sh
bun run web:build                  # production build into dist/web
# serve dist/web statically, open it, switch to "Generated source",
# select platforms/hello-cli/draw.lm, and watch worker spawn/reply times
```

In-process timing and CPU profile, with the bundled platform files imported first:

```ts
import './web/bundled-platform-files.ts';
const { checkPlaygroundSource } = await import('./web/platform.ts');
checkPlaygroundSource(src, { path: '/playground/platforms/hello-cli/draw.lm', typeErrors: 'defer' });
// bun --cpu-prof --cpu-prof-md script.ts
```
