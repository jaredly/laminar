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
  the platform modules. Phase 3 confirmed this and chose the fallback: cache the _elaborations_ and
  the rest of each dependency's analysis too (a per-dependency checked unit reused across checks),
  held in memory by the checker worker. See the Phase 3 decision.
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

## Phase 2: update docs and plan results after phase 1 (simple) — COMPLETE

Re-run the benchmark, fill in the results table below, commit. Small on purpose: it is the
checkpoint that tells us whether Phase 3 is still worth the risk. Satisfied by Phase 1's results
row (817ms, 153 elaborations).

## Phase 3: feasibility gate for dependency interfaces (complex) — COMPLETE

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

### Phase 3 decision

**Choose (a): retained dependency analyses, cached in memory per checker worker. Option (b) is
rejected, and (c) is not needed.**

Method: a throwaway patch to `analyzeProgram` (not committed) kept, per non-root unit, its
interface, bindings, `analyses` entry and its slice of `elaborations`. A later call reused them for
any unit whose key matched and whose imports were all reused. I compared the result of
`checkPlaygroundSource` with and without the cache using `Bun.deepEquals(..., strict)`.

Findings:

- **Interfaces alone cannot be lowered.** With only `moduleInterfaces` supplied (what the plan's
  original item 2 describes), `lowerCheckedProgram` has no units for the dependencies. The first
  attempt produced 38 units instead of 145, then failed `verifyTypedProgram` with
  `Unknown definition module/laminar:schema/.../Schema.decodeU8`. Lowering reads four things from
  `checked` that a supplied interface does not provide: `elaborations` (the bodies),
  `analyses` (`nominalTypes`, `interface` types for `typeAliases`, `hostedDeclarations`),
  `imports` (natives and the IR import table) and `bindings` (the platform code reads
  `bindings.values` for hosted names, and for supplied modules it holds identities, not definition
  ids).
- **Re-attaching works.** Re-attaching, per reused unit, the stored `elaborations`, `analyses` entry
  and `bindings` entry, and merging the stored `analysis.imports` into `imports`, reproduces the
  uncached result exactly. One trap: the supplied-interface path in `analyzeProgram` seeds `imports`
  from `supplied.checked.values`. For a reused unit that must be skipped, or lowering treats the
  module's own definitions as external and drops their units.
- **Equivalence checked.** `draw.lm`: `program`, `sources`, `diagnostics`, `items`, `hosted`,
  `schemas` and provenance all deep-equal the uncached run. All 10 bundled app examples that select a
  platform, in both `typeErrors: 'strict'` and `'defer'`, are deep-equal except one trap, below. Root
  edits (unknown import, type error, appended function, `main` signature mismatch) give the same
  error text or diagnostics cached and uncached. Running uncached after cached runs equals the
  uncached run before, so the shared elaborations are not mutated downstream (they are not frozen).
- **The key must include the service bindings.** `demo-net` (a platform with `runtime.slots`) differed
  until `serviceBindings` joined the key: `preparePlatformProject` checks twice with provisional then
  validated bindings, and they change the platform modules' elaborations. The key must also cover
  `typeErrors`, `platformSelected`, `platformSelection`, `effectAliases`, mode and ints, as well as
  the unit's id and text. The prototype key used id, text, `typeErrors`, `platformSelected`,
  `serviceBindings`, linear-types mode and ints, and the equivalence runs above passed with it.
- **Only clean units are stored, and reuse is transitive.** A unit is stored only when no diagnostic
  has been produced so far, and reused only if every import was reused, so a changed module
  invalidates its dependents. `laminar:schema` is imported by every module of a program that uses it,
  so it is always the first reuse.
- **Option (b) fails on size and shape.** `ModuleInterface` itself is structured-clonable: all six
  interfaces cloned in under 1ms, and the cloned interfaces deep-equal the originals. They total
  about 230 KB (`laminar:schema` 173 KB). But interfaces are not enough (above), and the bodies are
  large: the dependency elaborations serialize to about 17.9 MB (`laminar:schema` 11.5 MB), and the
  lowered dependency units are 18.3 MB. That is far above the 2.3 MB worker bundle, so bundle-time
  precomputation is out. The `analyses` entries also hold a non-clonable member (`effectSightings`),
  so they cannot cross `postMessage` without a codec. Because Phase 5 keeps one long-lived checker
  worker, an in-memory cache loses nothing.

Measurements (`draw.lm`, `checkPlaygroundSource`, strict, same process, median of 4-5 warm runs;
three repeats):

| configuration                           | check ms (warm) | elaborations |
| --------------------------------------- | --------------: | -----------: |
| Phase 1 (no dependency cache)           |         793-807 |          153 |
| (a) retained analyses, cache fill run   |         835-871 |          153 |
| (a) retained analyses, cache hit        |         375-383 |           14 |

The cache hit leaves about 380ms: two `analyzeProgram` calls (the real pass and the probe) at about
45ms each, of which about 14ms each is `loadModuleGraph` parsing every source again, and about
285ms of lowering, `structuredClone`, install wrappers and `verifyTypedProgram`. That last part is
Phase 7's target (the spike estimated about 300ms, and this matches). The cold first check costs the
same as today, so there is no regression when the cache is empty.

Risks carried into Phase 4:

- Cached elaborations are shared by every later check and are not frozen. Nothing mutates them
  today (verified above), but Phase 4 adds a test that guards this.
- A trap's diagnostic text in a dependency elaboration is rendered with display names from the units
  checked before it in `graph.order`, which depends on the root's imports. A different root can only
  change that rendering, not behavior. Accept it and note it in the code.
- A cache keyed on text alone would go stale if a dependency's own dependency changed but its text
  did not; the transitive "all imports reused" rule covers this.

## Phase 4: reuse checked dependency units in the real pass (complex, split 4a and 4b)

Implements the Phase 3 decision (option (a)). The cache is an explicit object passed in options, not
a global. The prototype used globals only to measure.

### Phase 4a: dependency cache in `analyzeProgram` (complex) — COMPLETE

- Add `src/checked-dependencies.ts` with a `CheckedDependencyCache` (a class wrapping a `Map` keyed by
  unit source id, each entry holding the unit's text, an options fingerprint, `ModuleInterface`,
  `bindings` entry, `analyses` entry, and its slice of `elaborations`). Add
  `checkedDependencies?: CheckedDependencyCache` to `ModuleGraphOptions` (`src/modules.ts`).
- In `analyzeProgram` (`src/module-check.ts`), compute the options fingerprint once per call:
  `typeErrors`, `platformSelected`, `platformSelection`, `serviceBindings` (stringified once),
  `effectAliases`, `graph.policy.linearTypes`, `graph.ints`. For each non-root unit in `graph.order`,
  reuse an entry when its text `===` the stored text, the fingerprint matches and every
  `unit.imports` target was itself reused. Reuse goes through the existing supplied-interface path
  for scope, metadata and export bookkeeping, except it must not seed `imports` from
  `supplied.checked.values`, and it additionally restores `bindings`, `analyses`, `elaborations` and
  merges the stored `analysis.imports` (same previous-entry rules as the fresh path).
- Store an entry after a unit checks cleanly, only when `diagnostics` is still empty (so deferred
  errors are never cached). Never store or reuse the root.
- When the option is absent behavior is unchanged. Do not remove `moduleInterfaces`; the probe and
  `src/boundary/fixture.ts` still use it.
- Document in the code why the fingerprint exists (the `demo-net` finding) and the trap-text caveat.

Tests (new `test/checked-dependencies.test.ts`, plus targeted existing ones):

- Check a small multi-module program twice with one cache: the result of `lowerCheckedProgram`,
  diagnostics and `imports` deep-equal an uncached run, and the second run's elaboration count
  (`scripts/count-elaborations.ts`) covers only the root.
- Changing a dependency's text invalidates it and everything importing it.
- Changing `serviceBindings` or `typeErrors` misses the cache.
- A dependency with a diagnostic under `typeErrors: 'defer'` is not cached and still reports it.
- Running uncached after cached runs equals the uncached run before (guards shared-elaboration
  mutation).
- `bun test ./test/module*.test.ts`-style targeted files that cover `analyzeProgram` stay green; run
  `bun run test:changed --dry-run` first.

Done when: tests pass, `bun run typecheck` is clean, nothing outside the option changes behavior.

### Phase 4b: wire the cache into the playground check (simple) — COMPLETE

- In `web/platform.ts`, hold one `CheckedDependencyCache` at module level (one per worker, so one per
  checker worker after Phase 5). Pass it through `prepareBundledPlatform` and `prepareDefaultPlatform`
  to `preparePlatformProject` (`src/platform.ts`), which adds it to the `options` it builds at line
  878 so both `checkPlatformApplication` passes share it. The probe already passes
  `moduleInterfaces` for non-root units and needs no change.
- Export a `clearPlaygroundDependencyCache()` for tests.
- Keep `typeErrors: 'strict'` and `'defer'` behavior and diagnostics located in dependency files
  identical.

Tests (`test/web-platforms.test.ts`):

- Check `draw.lm` twice in one process: diagnostics, program, `hosted` and `schemas` deep-equal an
  uncached run (clear the cache first). Repeat for `typeErrors: 'defer'`.
- A root edit that changes an imported name still reports the error.
- A platform with `runtime.slots` (`demo-net` conformance) is equal cached and uncached.
- The second `draw.lm` check elaborates far fewer definitions than the first (Phase 0 counter).

Done when: `bun run bench:playground` shows the Phase 3 numbers (about 380ms, about 14
elaborations), recorded in the results table.

Expected: about 817ms to about 380ms warm. The remaining time is lowering, clone and verify (Phase 7).

## Phase 5: one long-lived checker worker (complex) — COMPLETE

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

### As built

- `web/checker.worker.ts` (entry), `web/checker-core.ts` (request handling, free of `self`),
  `web/checker-protocol.ts` (`inspect` and `check` requests carrying an `id`; replies echo it),
  `web/checker-cache.ts` (pure bounded result cache), `web/checker-client.ts` (the page's side;
  spawns lazily, restarts on timeout or error), `web/shared-checker.ts` (the page-wide instance, so
  inspection and Run share one worker and one cache), `web/latest-request.ts` (pure request-id and
  stale-reply logic).
- Design decisions:
  - The cache key is (path, source, type-error mode, args, defaultPlatform). Inspection checks
    with `defer` and Run's prepare checks `strict`, so keys alone would never match. A clean result
    (no deferred errors, no diagnostics) is identical under both modes, so it answers either. A
    result with deferred errors replays them to `onTypeErrors` on a hit (a check that reported errors
    and then threw replays them before rethrowing). Throws are cached too. Bound: 8 entries, LRU.
  - Only one request is in flight, and a newer request of the same kind replaces a queued older one
    without ever posting it, so rapid edits do not stack up behind a slow stale check. The in-flight
    stale request is settled as superseded at once and its reply dropped; the worker is left to
    finish it. Only the 10s limit (or `onerror`) terminates and respawns the worker.
  - `ReplDriver` keeps owning the prepare operation (slot, Stop, status). `checkerPreparer` presents
    the shared checker to it as a one-shot worker, passed as the new required `createPreparer`
    option. Terminating it abandons the operation and leaves the checker running. A run worker
    answers a stray `prepare` request with `failed`.
  - `compiler.worker.ts` and the prepare half of `repl.worker.ts` are deleted.
- Tests: `test/latest-request.test.ts`, `test/checker-cache.test.ts` (including inspect then check
  of one document reaching the underlying check once, and client respawn on timeout and on error),
  `test/web-worker.test.ts` now exercises the checker bundle, and the session tests got
  `test/web-checker-support.ts` (an in-process checker).

## Phase 6: runner takes a checked program (complex, optional) — COMPLETE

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

### Clone findings

`scripts/probe-check-clone.ts` clones each field of a `checkPlaygroundSource` result with
`structuredClone` (Bun 1.4.2, JavaScriptCore; Chrome's V8 follows the same spec algorithm, but this
was not run in a browser) and compares it to the original with `isDeepStrictEqual`:

| field                                                    | survives | note                                                                                   |
| -------------------------------------------------------- | :------: | -------------------------------------------------------------------------------------- |
| `program`                                                |   yes    | plain data, strict-equal; the cost is its size                                         |
| `hosted` (operations, resources, `hostOperations` Map)   |   yes    | strict-equal                                                                           |
| `schemas`                                                |   yes    | descriptors and runtime text only; no functions to re-create                           |
| `diagnostics`, `items`, throw/effect provenance, `platform`, `linkedEntry` | yes | strict-equal                                                            |
| `sources` as a string (no platform)                      |   yes    |                                                                                        |
| `sources` as a `SourceRegistry` (platform documents)     | partial  | clones to a plain `{units: Map}`: the class and its `get`/`byPath`/`add` are lost      |

So nothing needs the "clonable subset plus platform id" fallback; only the registry is rebuilt, from
`SourceRegistry.list()`, on arrival. A cloned `program` is unfrozen, and every run engine took it
without complaint. Clone cost (median of 6, whole result):

| document                                | clone  |
| --------------------------------------- | -----: |
| `platforms/hello-cli/draw.lm`           | 85 ms  |
| `platforms/text-game/apps/snake-game.lm` | 6.4 ms |
| `platforms/hello-cli/main.lm`           | 0.7 ms |

That is one clone (serialize plus deserialize together). The payload crosses three: checker to main
thread, then main thread to runner. The main thread pays about half of each of the two hops it
touches, so about 85 ms of blocked main thread for `draw.lm`. See "Not done" below.

### As built

- `web/checked-run.ts`: `CheckedRun` (the clonable part: `program`, `platform`, `hosted`, `sources`
  as a string or a unit list, and the document `summary`), `checkedRunOf` (checker side) and
  `restoreChecked` (runner side; rebuilds the `SourceRegistry`). `SourceRegistry.list()` is new.
- The checker's `check` request now carries the run's `args` (they reach the platform's entry call,
  so they are part of what is checked and of the cache key). Its `prepared` reply carries
  `checked` when the document has an entry and a browser host; scope-only and compile-only documents
  send none. `checkPlaygroundDocument` takes `args` and returns the check it made.
- `ReplDriver.startPrepare` posts `args` and forwards `checked`; `ReplSession` carries `checked`
  through `#endPrepare` to `#applyReload`, `#restartHot` and a stored `ReplProposal`, and on to
  `ReplDriver.startDocument`, `HotDriver.start` and `HotDriver.reload`, which post it with the run.
- `repl.worker.ts` `startDocument` (all of reference, TS and direct Wasm) and `hot.worker.ts`
  `load` adopt `checked` and skip `checkPlaygroundSource`. The hot worker seeds its one-entry
  `precheck` cache with it, so the session's loader (`start`, `fullReload`) asks the same
  (source, path, args) and hits it. Without `checked` they check exactly as before: counted at 1
  check per `load` and 1 per one-shot run, so `load` does not check twice through the session loader.
- Behaviors kept: the checker's check is strict, so a document with type errors is still rejected at
  prepare and never reaches a runner (a runner given `checked` has no deferred type errors to
  report, and reports `''`); the ledger replay still happens in the checker; Stop and the watchdog
  still bound the prepare operation; runtime errors show as before.
- Arguments: an explicit Run checks with its own `args`. An automatic reload does not know its
  arguments until the check reports the platform and schema descriptors (`#runArgs`), so it checks
  with the remembered ones. If `#runArgs` then drops them, or otherwise picks different ones, the
  checked program is discarded and the runner checks for itself (`args === checkArgs` test).
- Tests: new `test/web-run-checked.test.ts` (clone round trip, which documents get a program, select
  plus Run through the checker is exactly one underlying `checkPlaygroundSource` call and the
  reference runner makes none, including a restart of the live program and the TS hot engine;
  one-shot reference, TS and direct Wasm runs adopt it; `args` reach the check and the run; a runner
  with no program checks once, also through the hot worker's session loader and `fullReload`; a
  hot edit is still checked by the hot worker; a rejected document starts no runner). The run
  workers are bundled with a counting `checkPlaygroundSource` (`countingWorkerBundle`, in
  `test/web-checker-support.ts`). `test/web-repl-worker.test.ts` and `test/web-hot-session.test.ts`
  assert the run request carries `checked`.
- Not done, still checked by the runner: an automatic hot edit (`swap-check`), the `hot-drop` and
  `hot-full` proposals' later `reload`, and every prompt cell (`playgroundPromptChecker` re-checks the
  document in the runner). Those are separate checks of different inputs, not duplicates of Run's.
- Not done: avoiding the main-thread clone hops. The checker could post the payload straight to a
  runner over a `MessageChannel` port, so the main thread never deserializes the program. Worth it
  only if the main-thread block (about 85 ms for `draw.lm`) shows up in a browser profile.

## Phase 7: reduce clone and freeze cost (complex, optional) — COMPLETE

Only if profiles still show it after the above.

- `src/platform.ts`: replace `structuredClone(lowerCheckedProgram(checked))` with structure
  sharing, if lowering can be shown not to alias checker-owned mutable state.
- `ElaborationBuilder.finish`: stop cloning per definition where the result is already owned.
- Make `freezeTree` a no-op unless `LAMINAR_VERIFY_IR` or a test flag is set. Bun tests already set
  `LAMINAR_VERIFY_IR=1`, so the existing suite keeps the guarantee.

### Profile (draw.lm, warm, before Phase 7: about 400 ms)

`bun --cpu-prof` plus a call-site-labelled wrapper over `structuredClone` (scratch scripts, not
committed). `structuredClone` was 200 ms of the 400 ms warm check, by call site (median over runs):

| call site                                              | ms (warm) | calls |
| ------------------------------------------------------ | --------: | ----: |
| `platform.ts` `structuredClone(lowerCheckedProgram(checked))` | 92 |     1 |
| `lower-typed.ts` `lowerTypedProgram`: `structuredClone(units)` | 88 |     1 |
| `ElaborationBuilder.finish` `structuredClone(result)`  |        14 |    14 |
| `check.ts` (other small clones), `prepare`, schemes    |       ~3  |  ~1500 |

Other inclusive costs (cold run included, so they overstate): `freezeTree` about 22 ms (6%, mostly the
fresh data `finish` freezes), `verifyTypedProgram` in `platform.ts` about 50 ms (unconditional,
separate from `verifyIR`; not part of this phase), `lowerCheckedProgram` about 26 ms once the
clones are gone. The two big clones were 90% of the clone cost, so they were the target.

### Decisions and as built

1. **Program clone and unit clone removed (done).** Lowered units are `freezeTree`d; they share only
   data that is itself frozen (elaboration fields: `finish` freezes the elaboration) or built fresh by
   lowering. The recovered/trapped unit paths alias only small plain checker data; `lowerTrappedUnit`
   now copies the diagnostic span so freezing the program cannot freeze a checker-owned object.
   Sharing frozen elaboration subtrees is also strictly safer for the Phase 4 dependency cache than
   a clone: a stray write throws instead of silently diverging. `lowerTypedProgram` no longer clones
   `units` (the array is fresh, so `installRuntimeWrappers` can still `unshift`), and `platform.ts`
   copies just the containers `installRuntimeWrappers` rewrites (`units`, `imports`) and then sets
   `runtimeAuthority`. Consumers that need a mutable program already clone it themselves
   (`eval-typed`, `specialize`, `postMessage`). The checked-dependencies mutation guard test stays
   green.
2. **`finish` clone (partly done, rest skipped).** The detaching clone also copied the whole `source`
   and `declaration` syntax trees only to overwrite them with the originals on the next line; the
   result is now built with placeholders and the originals are attached after the clone. What is
   left (about 14 ms warm, 3.5%) detaches builder-owned arrays and the scheme's `bounds`/`rows`
   (aliased from a scheme that later definitions still use), so it is a real detachment and is kept.
3. **`freezeTree` as a no-op (skipped).** At most about 22 ms (6%), and now less because the shared
   subtrees are already frozen. It is also what makes elaborations safe to share: the dependency
   cache shares them across checks and the lowered program now shares them too, so the freeze is the
   guard that turns an accidental write into an error in production, not only under
   `LAMINAR_VERIFY_IR`. The saving does not justify weakening that, and `finish` documents a frozen
   DTO.

Not done: `verifyTypedProgram` in `platform.ts` (about 50 ms cold, unconditional) is a candidate
for a later phase; it validates the checked program that platform assembly depends on, so it was
left alone here.

Result: warm `draw.lm` check 407 ms to 187 ms.

## Results

| phase    | check ms (warm, draw.lm) | elaborations | select+Run checks |
| -------- | -----------------------: | -----------: | ----------------: |
| baseline |                     1217 |          292 |                3+ |
| 1        |                      817 |          153 |                3+ |
| 3 (prototype, not committed) |           375-383 |           14 |                3+ |
| 4        |                      384 |           14 |                 — |
| 5        |   inspect 413-424, then check 1 (same document, in process) |            — | 1 (not measured in a browser) |
| 6        | check unchanged; runner `load` of `draw.lm` (cold hot worker, in process): 1084-1210 without `checked`, 257-263 with it, plus one 89-96 clone | runner: 0 | 1 (asserted by test); the runner makes 0 |
| 7        |                      187 |           14 |                 1 |

## Risks

- Phase 3 showed interfaces cannot be reused without their bodies, so Phase 4 caches the whole
  checked dependency unit in memory. The cache key must cover every option that changes a unit's
  elaborations (`serviceBindings` did, on `demo-net`); a missing key part is a silent wrong result,
  so the equivalence tests are the guard.
- Skipping or restructuring the probe can change diagnostics for signature mismatches. The
  existing mismatch tests must stay green and are the guard.
- A single checker worker means a runaway check blocks inspection until the timeout fires.
- Spike numbers come from one headless Chrome run with two workers concurrent; re-measure on a
  slower machine before declaring victory.

## Testing notes

Run targeted tests only, for example `bun test ./test/web-platforms.test.ts`, never the full suite.
Use `bun run test:changed --dry-run` before running a multi-file selection, and
`bun run typecheck` and `bun run format:check` before each commit.
