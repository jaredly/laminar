# Make `laminar check` fast

Goal: a cold `bun laminar check examples/platforms/game-2d/apps/asteroids.lm` (about 1,400 lines
with its modules) finishes in **under 5 seconds**. "Cold" means an empty item cache.

## What was measured

At `13300269`, Bun 1.5.0, Windows 10. Timings on this machine are noisy (cold runs ranged from
12 to 19 seconds), so use them as relative sizes.

| Run | Wall time |
| --- | --- |
| asteroids, cold | about 12s (the report that started this plan: 14s) |
| asteroids, warm (498 hits, 0 misses) | 9 to 10s |
| `apps/empty.lm` (28 lines), cold | 5.5s |
| `apps/empty.lm`, warm | 4.7s |

The time is mostly not type inference of the application. A 28-line app takes about as long as the
whole budget, and a fully cached check saves only 2 to 3 seconds.

Where a cold asteroids check goes, from `bun --cpu-prof` (10.3s sampled):

| Cost | Seconds | Cached between runs? |
| --- | --- | --- |
| Checking the bundled libraries (`bundledMembers`, mostly `laminar:number`) | 2.0 | no |
| `verifyTypedProgram` on the lowered program (`src/platform/prepare.ts`) | 1.7 | no (`verified` is in memory only) |
| Inference of the app and platform modules | 1.6 | yes |
| Lowering, including constant evaluation (`lowerCheckedProgram`) | 1.0 | no |
| Encoding and writing 166 item cache entries (18 MB) | 0.8 | — |
| Loading and parsing modules (`loadModuleGraph`) | 0.8 | no |
| `Checker` construction, imports, item graph | 0.8 | no |
| `canonicalElaboration` | 0.3 | yes |
| Everything else (startup, requirement checks, boundary bindings) | 1.3 | no |

Across these, `freezeTree` and `structuredClone` cost about 1.0s in total.

Two causes explain most of it:

1. **`check` does most of a build.** `checkApplication` → `checkProject` → `preparePlatformProject`
   type checks, then lowers, evaluates constants, derives the boundary and runs the independent IR
   verifier. The verifier reports only compiler bugs (`invalid-ir`), never a user's error.
2. **The bundled libraries are checked from source in every process.**

Decoding an already checked copy of the bundled libraries (definitions, bindings and imports,
encoded with `src/cache/item-codec.ts`) took **125ms**, against 2 to 3 seconds to check them.

## Design decisions

- **IR verification is off by default everywhere**, in every command and API, and on only with
  `LAMINAR_VERIFY_IR=1` (which Bun tests set). Most call sites already do this. Two do not:
  `src/platform/prepare.ts`, which is the 1.7s above and runs for `check`, `build`, `run` and
  `emit`, and `compileLinearDefinition` in `src/compiler-core.ts` (the Lean path). `check` still
  lowers and evaluates constants, because those can report errors in user code.
- **The checked bundled libraries are a generated file in the repository**, like
  `laminar-parser.ts`. A cache written on first use would avoid the repository churn, but then
  every cold check (the case this plan is about) and every fresh clone would still pay 2 seconds.
  The browser playground gains from the checked-in file too. The cost is a large generated file
  (about 5 MB before phase 3) that changes whenever checker output changes.
- **No fallback to checking from source when the snapshot is stale.** A test fails if it is stale,
  and a command regenerates it. Two paths that should agree are a way to hide bugs.
- **Field paths carry their record types.** Record erasure reads each field's position from the IR
  instead of running the verifier to recompute it (phase 7). The clean design is preferred over a
  second flow-tracking pass that would have to agree with the verifier.
- **Freezing and cloning are assertions.** They run under `LAMINAR_VERIFY_IR`, not in normal runs.
- **No daemon or server.** A resident process would hide the cold cost, not remove it.

## Expected result

Estimates from the profile, not measurements, except where noted.

| Phase | Saves (cold) |
| --- | --- |
| 1. IR verification off by default | 1.7s (measured about 2s, noisy) |
| 2. Bundled snapshot | 1.8s |
| 3. Smaller item encoding | 0.4s |
| 4. Module loading | 0.3s |
| 5. Freeze and clone gating | 0.6s |

Phases 1 to 5 should bring the cold check from about 12s to about **7s** here, and `empty.lm` to
under 2.5s. **That does not meet the 5 second goal.** Phase 6 is what has to close the gap, and how
is not yet known.

## Phase 0: benchmark (simple) — done

Add `scripts/bench-check.ts` and a `bench:check` script. It runs the CLI `check` on
`apps/asteroids.lm` and `apps/empty.lm` in a child process, cold (`LAMINAR_CACHE` pointed at a new
temporary directory) and warm, five times each, and prints the median and the spread. Record the
numbers here as the baseline.

Baseline at `b66fb506` (Bun 1.5.0, Windows 10, `bun run bench:check`, one run of five each):

| App | Run | Median | Min | Max |
| --- | --- | --- | --- | --- |
| asteroids | cold | 6.15 s | 6.12 s | 6.46 s |
| asteroids | warm | 4.72 s | 4.68 s | 4.78 s |
| empty | cold | 2.29 s | 2.26 s | 2.31 s |
| empty | warm | 2.03 s | 1.97 s | 2.06 s |

These are well under the cold times in "What was measured" (12 to 19 s), so this machine or load
differs from the one that reported them. Compare later phases against this table, not the earlier
numbers.

## Phase 1: verify IR only under `LAMINAR_VERIFY_IR` (simple) — done

- Guard the `verifyTypedProgram` call in `preparePlatformProject` and the `verifyLinearProgram`
  call in `compileLinearDefinition` with `verifyIR`. Remove the comment saying assembly relies on
  the first one.
- Remove `VerifiedUnits` (`src/typed-ir/verified-units.ts`, `session.verified` and its test). It
  remembers verified units across edits only to make that unconditional call affordable.
- Leave the `verifyTypedProgram` call in `src/lowering/erase-records.ts` for now. It is not an
  assertion: it finds each field's position during specialization, and `check` does not reach it.
  Phase 7 removes it.

Result: `verifyIR` also guards `verifyTypedProgram` in `preparePlatformProject` and the
`verifyTypedProgram` option `verified` is gone, with `VerifiedUnits`, `session.verified` and
`test/verified-units.test.ts`. The verifier's own `observe` option stays, for `erase-records.ts`.
Two other calls were found and fixed the same way: `verifyLinearProgram` in `compileLinearDefinition`
(the Lean path) is now guarded. The verifier's `recursionGroups` and `referencesOf` stay, since
`verifyUnit` still uses the recursion groups.

Left unguarded on purpose: `verifyRuntimeAuthority` in `executionBehavior`
(`src/execution-behavior.ts`). It is part of the behavior analysis, not an IR assertion.

Benchmark (`bun run bench:check`, five runs each). The base commit `83a3d92e` was run in the same
session from a `git archive` export, since the phase 1 changes were not stashed:

| App | Run | Base (`83a3d92e`) | Phase 1 |
| --- | --- | --- | --- |
| asteroids | cold | 6.53 s (min 6.47, max 6.71) | 5.27 s (min 5.21, max 5.45) |
| asteroids | warm | 5.10 s (min 5.06, max 5.23) | 3.80 s (min 3.77, max 3.86) |
| empty | cold | 2.37 s (min 2.31, max 2.46) | 2.20 s (min 2.16, max 2.24) |
| empty | warm | 2.08 s (min 2.05, max 2.16) | 1.95 s (min 1.93, max 1.99) |

Against the phase 0 table, the asteroids cold run went from 6.15 s to 5.27 s. That is about 0.9 s
to 1.3 s saved, less than the 1.7 s estimate.

Tests run: `test/verification.test.ts`, `test/item-cache.test.ts`, `test/hot-session.test.ts`,
`test/linear-ir.test.ts`, `test/lean-backend.test.ts`, `test/platforms/assembly-defaults.test.ts`,
`test/platforms/check-context-cli.test.ts`, `test/checker-cache.test.ts`,
`test/module-check-outcomes.test.ts`, `test/aslens.test.ts`, `test/borrowed-matches.test.ts` all
pass except six tests in `test/cache-keys.test.ts` (five) and `test/item-cache.test.ts` (one,
"over every example"). Those six also fail on the base commit: the pinned salts and keys differ, and
the "over every example" test fails after about 70 s. They were not caused by this phase.

## Phase 2: snapshot the bundled libraries (complex) — done

- Add a generator (`bun run bundled-members`) that runs `checkLibrary` for the six libraries and
  writes their bindings, imports and canonical elaborations with the item codec to a generated
  module under `src/frontend/`.
- `bundledMembers()` decodes it. Decode definitions on first use, as `decodeItem` does, so a program
  pays only for what it names.
- The generator must not import the snapshot it writes (it has to run from an empty or stale one).
- Check that restored schemes behave like fresh ones: variable and effect ids in a decoded scheme
  must not collide with ids the process allocates. The item cache already restores schemes, so reuse
  its restore path rather than writing a second one.
- Add a test that regenerates in memory and compares byte for byte. This needs deterministic
  output: if encoding depends on process-global counters, renumber them in the generator.
- Mark the file `linguist-generated` in `.gitattributes`, exclude it from formatting, and document
  the command in CLAUDE.md next to `laminar-parser`.

Result: `bun run bundled-members` writes `src/frontend/bundled-snapshot.ts`
(`src/bundled-library-check.ts` does the checking, and `src/bundled-libraries.ts` holds what it
shares with the loader). `test/bundled-snapshot.test.ts` fails when the file is stale.

- The checker numbers effect variables from a process-wide counter, so the generator renumbers
  those of the schemes from 1, and the loader moves them to a range it reserves
  (`reserveEffects`). Restored schemes, imports and definitions equal freshly checked ones apart
  from the numbers of the effect variables.
- A library's definitions are decoded together, when a program first includes the library. Schemes
  and imports are decoded on the first call of `bundledMembers()`.
- The snapshot is 4.97 MB (287 KB gzipped). Decoding takes about 9 ms for the schemes and 70 ms for
  all definitions, against 1.04 s to check the libraries.
- The playground carries the snapshot in the page and in each worker: each of those files grows by
  about 5 MB (the page from 686 to 820 KB gzipped). `bun run web:build` fails on its precompile
  budget both with and without this phase; `vite build web` succeeds.

Benchmark (`bun run bench:check`, five runs each), with the base commit `3760f6b0` run in the same
session from a `git archive` export:

| App | Run | Base (`3760f6b0`) | Phase 2 |
| --- | --- | --- | --- |
| asteroids | cold | 4.82 s (min 4.76, max 4.90) | 3.86 s (min 3.81, max 3.97) |
| asteroids | warm | 3.63 s (min 3.61, max 3.69) | 2.46 s (min 2.44, max 2.48) |
| empty | cold | 1.94 s (min 1.92, max 1.95) | 1.13 s (min 1.11, max 1.13) |
| empty | warm | 1.71 s (min 1.69, max 1.72) | 0.81 s (min 0.79, max 0.86) |

## Phase 3: smaller item encoding (complex) — done

Entries average about 110 KB, and the largest is 1.2 MB, largely because long URL-encoded source
paths are repeated inside each one. A warm check spends 0.6s restoring and a cold one 0.8s storing.

- Add a string table to `item-codec.ts`, bump `ITEM_CODEC_VERSION`, and regenerate the snapshot.
- Measure encode, decode, and entry size before and after. Keep it only if the time improves.
- The first write of a process lists and stats the whole store to decide on eviction (`#trim`),
  which costs more as the store grows (here 5,000 entries, 470 MB). Smaller entries help; if it
  still shows in a profile, keep a size index.

Result: each encoded payload (`ITEM_CODEC_VERSION` 8) has a table of the strings of 8 characters
or more, and a node refers to one by index. The table is per payload, not per entry, so that
definitions still decode one at a time on their own. The snapshot was regenerated.

Measured on the 166 entries of a cold asteroids check (Bun 1.5.0, Windows 10), each run a new
process, medians of seven (five for the snapshot):

| | Before | After |
| --- | --- | --- |
| Store size | 21.55 MB | 8.42 MB |
| Average, largest entry | 130 KB, 1.42 MB | 51 KB, 477 KB |
| Decode all entries (read, digest, parse, restore) | 205 ms | 156 ms |
| Encode and write all entries | 553 ms | 523 ms |
| Encode alone, warmed up | 111 ms | 119 ms |
| Snapshot size, and gzipped | 4.97 MB, 273 KB | 2.86 MB, 252 KB |
| Snapshot: decode schemes, all definitions | 9 ms, 68 ms | 7 ms, 77 ms |

The gain is smaller than the 0.4 s estimated. Reading entries got faster and writing them a
little faster; encoding itself and decoding the snapshot's definitions did not (a reference costs
a little more to follow than a string costs to parse).

`#trim` did still show: with 5,000 entries in the store, the first write of a process spent 160 ms
of a 4 s check in it. The cost goes by the number of entries, which smaller entries do not lower.
The store now keeps a size index (`items/size`, a byte count appended per write) and scans only
when the index is missing, damaged or over the bound. The appends cost about 30 ms per 166 writes.

Benchmark (`bun run bench:check`, five runs each). The machine's timings drifted by more than this
phase changes, so base (`8e505f22`) and phase 3 were also run from two copies in temp directories,
whose long paths make both slower than in the worktree:

| App | Run | Phase 2 table | Phase 3, worktree | Base, temp copy | Phase 3, temp copy |
| --- | --- | --- | --- | --- | --- |
| asteroids | cold | 3.86 s | 3.84 s | 4.25 s | 4.22 s |
| asteroids | warm | 2.46 s | 2.42 s | 2.89 s | 2.78 s |
| empty | cold | 1.13 s | 1.18 s | 1.20 s | 1.19 s |
| empty | warm | 0.81 s | 0.81 s | 0.87 s | 0.88 s |

End to end this is within noise for a cold check, and perhaps 0.1 s for a warm asteroids check.
The bench starts from an empty store, so it does not include the `#trim` saving.

The pinned salts and keys in `test/__snapshots__/cache-keys.test.ts.snap` were not re-recorded:
the test already fails on Windows at the base commit, and the new version changes the keys, so it
needs re-recording where it passes (`--update-snapshots`).

## Phase 4: module loading (simple) — done

- `createFilesystemModuleHost` reads every parent directory of every import to verify letter case.
  Remember directory listings for the length of one compilation. The dev server and language server
  must still see new files, so the memo belongs to a compile, not to the host object's lifetime.
- Confirm each distinct source text is parsed once per check (`usesDefaultPlatform`,
  `headerItems`, `resolveRuntimeServices` and the module graph should share the session's
  `ParseMemo`), and fix any that bypass it.

Result: two changes.

- The directory listings are remembered per compilation. `loadModuleGraph` creates one token per
  call and passes it in each `ImportRequest` (`compilation`); `createFilesystemModuleHost` keeps
  listings in a `WeakMap` keyed by that token. A request without a token reads the disk, as before.
  A token lives only for its call, so the next compilation through the same host sees new files.
  `test/modules.test.ts` covers one listing per directory per compilation, a file created between
  two compilations through one host, and the letter-case rejection after that.
- Parsing: counting `parseSource` calls per text during a cold `check` of `asteroids.lm` found 20
  repeats, all from `elaborateSignature` in `src/frontend/unit-check.ts`, which parsed each
  requirement signature directly. The unit checker now takes the session's `parse` (threaded from
  `analyzeFile` in `src/module-check.ts`). The other callers (`usesDefaultPlatform`,
  `headerItems`, `resolveRuntimeServices`, the module graph) already share the memo. Counts on a
  cold check: before 48 parses of 28 distinct texts; after 28 parses, no repeats.

Benchmark (`bun run bench:check`, run twice each; base `eb26abfe` from a `git archive` export in a
temp directory, same session). The machine drifted by more than this phase changes:

| App | Run | Base, run 1 / run 2 | Phase 4, run 1 / run 2 |
| --- | --- | --- | --- |
| asteroids | cold | 4.73 s / 7.03 s | 4.31 s / 4.29 s |
| asteroids | warm | 3.02 s / 4.05 s | 3.91 s / 2.69 s |
| empty | cold | 1.32 s / 1.55 s | 1.71 s / 1.26 s |
| empty | warm | 0.95 s / 1.05 s | 1.19 s / 0.89 s |

Within noise; this phase is not measurable here. It removes about 20 parses of short texts and a
few hundred directory reads, which is less than the 0.3 s estimated above.

Tests: `test/modules.test.ts` (17 pass; the three failures are the symlink EPERM test, and two
tests that inject `/project` paths that resolve to `C:/project` on Windows, all failing the same
way on the base). `test/module-check-outcomes`, `test/module-integration`, `test/module-scopes`,
`test/where-modules`, `test/language-service/*` (five files), `test/dev/host-check`,
`test/bundled-snapshot`, `test/parse-memo`, `test/platforms/check-context-cli`,
`test/platforms/assembly-defaults`, `test/platforms/package-check`, `test/checker-cache`,
`test/internal-faults`, `test/entry` all pass. `test/dev/session.test.ts` has three failures that
also fail on the base. `test/import-rules.test.ts` has two failures, on files this phase does not
touch (`boundary-wire.ts`, `place-semantics.ts`, the C and Go `equality.ts`/`maps.ts` cycles,
and the WASM `tables.ts`/`values.ts` cycle), so they were not caused by it.

## Phase 5: freeze and clone only under verification (complex) — done

- Make the frozen-DTO assertions (`ElaborationBuilder.finish`, `Checker.publish` and `install`,
  `canonicalElaboration`, `runTypedProgram`'s `structuredClone` + `freezeTree`) conditional on
  `verifyIR`.
- First check that nothing relies on them for behavior: `Object.isFrozen` tests, and places where
  a shared object is mutated after a clone that would be removed. Each removed clone needs an
  argument that the value is not mutated; keep the clone if there is none.

Result: `freezeChecked` (`src/frontend/elaborated.ts`) freezes only under verification. It is used
by `ElaborationBuilder.finish`, `publish` and `elsewhere` in `check.ts`, the rebuilding of an
elaboration with bounds, `canonicalElaboration`, and the two places that restore definitions
(`decodeDefinition` and the item cache restore), so restored and fresh definitions stay alike.

Safety:

- Removing these freezes changes no behavior. Every normal run so far had them, and a write to a
  frozen object throws in a module, so no run that succeeded wrote to one. Nothing uses
  `Reflect.set` or asks `isFrozen` of these objects. The `isFrozen` uses are `factsOf` and the
  optimized verifier, on program bodies, whose freezing in lowering is unchanged, and the
  freezing code emitted for constants.
- The clones in `finish` and `publish` (and `elsewhere`) are kept. `finish`'s detaches the result
  from the builder's and the scheme's arrays, and `publish`'s from the checker's caller, who may
  still change its object. Showing that none does was not worth the 0.02 s and 0.09 s they cost.
- `runTypedProgram` copies and freezes under verification. Otherwise it copies only a program that
  is not frozen, or a linked run. The evaluator writes nothing to a program (it has always run a
  frozen copy). A frozen program cannot be changed by anyone (`freezeTree` is deep). A constant run
  ends before `evaluateConstants` returns, and `finalizeConstants` freezes what its pool refers to.
  A linked run is copied because `unitFingerprints` is keyed by unit, and the programs of a hot
  session share units.
- The other freezes and clones (lowering, constants, specialization, representations) are not in
  this phase and are unchanged.

In a cold asteroids profile, `freezeTree` and `structuredClone` went from about 0.58 s to about
0.11 s.

Benchmark (`bun run bench:check`, five runs each; base `c1618def` and this phase from two copies in
temp directories of equal path length, alternated):

| App | Run | Base, run 1 / run 2 | Phase 5, run 1 / run 2 |
| --- | --- | --- | --- |
| asteroids | cold | 4.25 s / 4.22 s | 3.87 s / 3.81 s |
| asteroids | warm | 2.80 s / 2.76 s | 2.44 s / 2.46 s |
| empty | cold | 1.19 s / 1.19 s | 1.14 s / 1.14 s |
| empty | warm | 0.87 s / 0.87 s | 0.84 s / 0.84 s |

Tests: 34 files around the checker, caches, evaluator, REPL, hot reload and language service, run
with `LAMINAR_VERIFY_IR` at 1 and at 0 (a second preload, since `test/setup.ts` sets it). With 1,
the failures are those of the base. With 0, the only others are six tests that assert that checker
results are frozen.

## Phase 6: reach 5 seconds (complex) — done

Re-profile after phases 1 to 5 and write down what is left before choosing. Candidates, in the
order to examine them:

- **Duplicate checking within one run.** A cold `empty.lm` check reports 104 item cache hits, so the
  same groups are visited several times (provisional then validated service bindings, and the
  requirement probe). Each visit rebuilds `Checker`, its imports and the item graph.
- **Lowering (1.0s).** `check` needs it only for the errors it can raise. Find which those are; it
  may be enough to lower constants and the definitions they reach, plus what method evidence needs.
- **Type operations.** `free`, `mapType` and printing types in `src/frontend/types.ts` are over a
  second of self time on a cold check.
- **Caching across runs** what is still recomputed on a warm check: parsed modules and lowered
  units. This helps warm checks only, so it does not count toward the goal.

Done when `bench:check` shows a cold asteroids median under 5s on the machine that reported 14s, or
this plan records why not and what it would take.

Result: the goal is met, so phase 6 changed no source code. A cold asteroids check has a median of
3.45 s on this machine.

`bun run bench:check` at `c9983bbe` (Bun 1.5.0, Windows 10, five runs each):

| App | Run | Median | Min | Max |
| --- | --- | --- | --- | --- |
| asteroids | cold | 3.45 s | 3.42 s | 3.48 s |
| asteroids | warm | 2.08 s | 2.07 s | 2.11 s |
| empty | cold | 1.08 s | 1.07 s | 1.09 s |
| empty | warm | 0.76 s | 0.76 s | 0.79 s |

This machine's timings have varied a lot (the report was 14 s, the cold runs in "What was measured"
12 to 19 s, and the phase 0 baseline 6.15 s), so the difference from 14 s is not all due to the
code. To separate the two, the starting point `b66fb506` and `c9983bbe` were run from `git archive`
copies with paths of equal length, alternating, eight runs each. The long temporary paths make
these slower than runs in the worktree.

| App | Run | `b66fb506` median | `c9983bbe` median |
| --- | --- | --- | --- |
| asteroids | cold | 5.59 s | 3.84 s |
| asteroids | warm | 4.47 s | 2.46 s |
| empty | cold | 2.03 s | 1.14 s |
| empty | warm | 1.81 s | 0.85 s |

So the code accounts for about 1.75 s (31%) of a cold asteroids check as this machine runs now.

Where a cold asteroids check goes, from `bun --cpu-prof` (about 3.4 s sampled; medians of three
profiles). Each sample is counted in one row only.

| Cost | Seconds |
| --- | --- |
| Inference of the app and platform modules | 0.86 |
| Loading and parsing modules | 0.51 |
| Per-module checker work outside inference: imports, installing bindings, item graph, dependencies | 0.50 |
| Encoding and writing item cache entries | 0.45 |
| SHA-512 hashing (the profiler loses most callers; those it keeps are cache keys) | 0.20 |
| Other cache work: keys, lookups, restoring, unit cache | 0.21 |
| Lowering, including constant evaluation | 0.17 |
| Rest of `checkGroup`, `checkGraph` and platform preparation | 0.28 |
| `canonicalElaboration` | 0.05 |
| Startup and everything else | 0.10 |

The candidates above:

- **Duplicate checking** is the one still worth doing. Each group is still visited three times
  (cold: 332 hits and 166 misses for asteroids, 104 and 52 for `empty.lm`). The two extra visits
  repeat checker setup and restoring; perhaps 0.3 to 0.5 s, which is a guess that the sampling
  profile cannot confirm.
- **Lowering** is not worth it: about 0.3 s including its unit cache keys.
- **Type operations** are no longer worth it on their own: `src/frontend/types.ts` has about 0.25 s
  of self time, against over a second before.
- **Caching across runs** helps warm checks only (now 2.1 s). Worth considering only if warm time
  becomes a goal; parsing (about 0.5 s) would be the first thing to cache.

## Phase 7: field positions without the verifier (complex) — done

`eraseRecordForms` turns field names into positions. Laminar is flow typed, so a place can hold
records with different fields at different points, and today erasure runs `verifyTypedProgram` with
an `observe` callback to follow that. It took about 0.4s of a roughly 9s native `emit` of asteroids
(one profiled run). This phase does not count toward the `check` goal.

- Give the IR its own step type: a position, `UNWRAP`, or a field name together with the type of the
  record it is a field of. The type is on the step, not beside the path, so that a pass which copies,
  slices or joins paths cannot leave it behind. `UNWRAP` needs no type: it is always position 0.
  The elaboration's `Step` does not change.
- Lowering (`src/typed-ir/lower-typed.ts`) fills the types in. **Confirm first** that it knows the
  record's type at every point where it builds a named step, including cleanups, loans, lens
  parameters and the paths it joins. If the elaboration does not record enough, add it there.
- Specialization must substitute type variables and row variables inside steps. Its rewrites that
  visit only known keys need to learn about this one.
- Path comparisons (`pathKey`, prefix and overlap tests, direct `step !== other[i]` comparisons)
  compare field names only.
- `eraseRecordForms` computes a position from the step's record type. Remove the `observe` option
  from the verifier.
- The verifier checks each step's type against the type it tracks, so tests catch a pass that gets
  one wrong. With `LAMINAR_VERIFY_IR` off, nothing does.
- Lowering also runs during `check`, so compare `bench:check` before and after.

Result: a step of the typed IR is now `IRStep` (`src/typed-ir/typed-ir.ts`): a position, `UNWRAP`,
or `{field, of}`. Erasure computes positions from the steps, and the verifier has no `observe`
option.

Confirmed first: the elaboration did **not** record enough. A binding, a loan, a loan's owners and a
loop's places had only the type at the end of their path. The checker now records, beside each such
path, the record at each field step (`records`, `PlaceEnvironment.records`). The paths of edge
drops come from states that have the type of the whole place, so lowering reads the records from it.
Specialization needed no new rewrite, since it already substitutes every type in a unit;
`lowerNeeds` builds its own field steps. Lowering throws on a field step without a record.

Decisions:

- `of` holds only the names and row of the record, with unit for each field's type (`fieldsOnly`).
  Nothing else says where a field is, and field types could go stale as the place is written.
- The verifier compares these layouts at each field step it walks.
- `linear-ir` builds paths of its own, by name, which only it reads.
- `LOWERING_VERSION` is 8. The item cache is keyed by the compiler's sources, and the bundled
  snapshot came out unchanged.

Output equivalence, against `b2cf857c`: `emit` for native, Go, Wasm, TypeScript and JS of 149 programs
(the examples and seven written for flow-changing shapes, row polymorphism, cleanups, loans, lens
parameters, focus matches and walkers) gave the same generated files, and `run` on the reference
and native targets gave the same output (Go and TypeScript `run` did not work in the capture script,
before or after). Only `recipe.json` (the lowering fingerprint) and its hash in `artifact.json` differ. Many of
the 149 do not emit for every target, before and after alike. A run of `emit` with verification
also on the input of erasure found no bad step.

Timings (Windows, quiet machine, base and change alternated from copies at equal path lengths):

| | Before | After |
| --- | --- | --- |
| `bench:check` asteroids cold (median of three runs' medians) | 3.84 s | 3.89 s |
| `bench:check` asteroids warm | 2.47 s | 2.45 s |
| `bench:check` empty cold / warm | 1.14 / 0.84 s | 1.15 / 0.83 s |
| native `emit` of asteroids, empty cache (median of 7) | 6.60 s | 6.47 s |

Found on the way, and present on the base: direct Wasm drops a write through a lens that a function
passes on to a field of a field (`bump(~r.inner)` inside a function of `mut ~r`), and writes wrong
values through a lens of two fields (`fn both(mut ~r) ~(r.left, r.right)`).
`test/record-positions.test.ts` leaves Wasm out for the programs affected.
