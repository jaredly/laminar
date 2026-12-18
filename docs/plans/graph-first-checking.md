# Graph-first checking: one pipeline for single files and modules

Status: proposed. Implements step 6 of [tech-debt spike §10.4](../spikes/tech-debt.md)
(findings in §3.3 and §3.4). Prerequisite for [phase-owned-caches.md](phase-owned-caches.md)
(step 7) and for the checker/lowering split the [language server plan](language-server-plan.md)
needs.

## Problem

Every language change has to be made in two checking pipelines.

- `src/frontend.ts` picks a pipeline with `hasProgramHost` (`source || host || sourceRoot || ints`).
  Without a host, `checkSourceWithItems` and `checkTests` call `analyze` from
  `src/frontend/unit-check.ts` directly. With one, they call `analyzeProgram` /
  `checkProgramTests` in `src/module-check.ts`.
- The two paths return different things. The graph path returns `items: []` and empty
  provenance. The single-file path computes them with `describeSourceItems`.
- The two test loops overlap: `checkTests` in `frontend.ts`, and `checkProgramTests` in
  `module-check.ts`.
- `analyze` has a second parse-and-gate branch (used when `items` is absent) that duplicates
  checks the loader already does. `import-loader-required` appears in
  `unit-check.ts:531` and `module-graph.ts:489`. The unauthorized-hosted checks are in both too.
- The option list is declared four times: `ModuleGraphOptions` (`module-graph.ts:53`, about 25
  fields), the inline option types of `analyzeUnit` and `analyze` (`unit-check.ts:335`, `:460`),
  and `SourceOptions`. `optionsFingerprint` in `item-cache.ts` then reads the whole graph bag.

`checkSource` has 126 test files and 12 src/cli/web files as callers, so its signature
must not change. Everything below changes what is behind it.

## Target

```
checkSource(text, opts) ─┐
checkTests(text, opts)  ─┼─► one-unit SourceGraph ─► analyzeProgram ─► CheckedProgram
checkProgram(root, opts) ┘                               │
                                                          ├─► summarize(): items + provenance
                                                          ├─► lowerCheckedProgram()
                                                          └─► checkProgramTests()
```

`CheckedProgram` is the one named return type of `analyzeProgram`. Items, throw provenance and
effect provenance are derived views of its root unit, not a different result shape.

## Design decisions

- **Public entry points keep the flat option bag.** `SourceOptions` stays what callers pass.
  It is split once, at the entry, by `splitOptions(options)` into three internal types. Callers
  keep working, and nothing past the entry sees the bag.
- **Three internal option types** (spike §3.4):
  - `GraphOptions`: `host`, `sourceRoot`, `resolveImport`, `additionalSources`, `rootImports`,
    `validateHeaders`, `authorizeHosted`, `entry`, `moduleInterfaces`. `moduleInterfaces`
    belongs here because it substitutes for loading and checking a unit.
  - `CheckOptions`: `mode`, `ints`, `typeErrors`, `published`, `onTypeErrors`.
  - `PlatformAuthority`: `selection`, `serviceBindings`, `effectAliases`, `selected`. It is
    immutable and explicit.
- **`itemCache` is left out of all three.** It stays a separate, temporary field on the
  internal call until step 7 replaces it with phase-owned memos. This plan must not touch
  cache keys, only where `optionsFingerprint` reads its inputs from.
- **`analyzeUnit` / `analyze` take `UnitCheckOptions`** (`CheckOptions` + `PlatformAuthority` +
  the per-unit fields: `items`, `outer`, `scope`, `transform`, `poisoned`, `schemaImports`,
  `docs`, `interfaces`). The inline copies are deleted.
- **Items are always present.** Single-file results keep their `items`. A host-backed
  `checkSourceWithItems` now describes the root unit's authored items too, from
  `checked.root`. The old reason for omitting them ("interfaces span files") only matters for
  imported names, and `describeSourceItems` already looks only at the root file.
- **`trapFile` goes away.** The graph path already sets `trapPath` from `source.path`
  (`unit-check.ts` `qualify`). `cli/laminar.ts:861` passes the resolved path as `source.path`
  instead.
- **The single-source parse gate is deleted, not ported.** The loader already reports
  imports with no host (`module-graph.ts:487`) and unauthorized hosted declarations. Diagnostic
  codes must stay the same; phase 1 pins them.
- **Clean design over compatibility.** Once all callers go through the graph,
  `hasProgramHost`, the `items`-absent branch of `analyze`, and the `frontend.ts` re-exports of
  `analyzeUnit` / `backendError` / `settleRejection` (if unused) are removed outright.

## Risks

- **Identities.** The single-file path defaults `unitId` to `unitIdentity(source.id)`. The
  graph path derives unit identity from the loaded unit. If these differ, definition
  identities, and so IR text, fingerprints and snapshots, change. Phase 1 must show this.
- **Diagnostics.** The graph path rewrites messages with `report()` (display names for
  identities) and adds "imported here" chains. For a one-unit graph these should be no-ops.
  Verify, do not assume.
- **REPL latency.** `repl.ts` calls `checkSourceWithItems` often. Graph setup
  (`loadModuleGraph`, `builtinSourceBindings`, interface publication) is new per-call work for
  single files. Measure before and after (phase 1 records the baseline).

## Phases

### 1. Characterization harness — simple — DONE
Add `test/check-paths-equivalence.test.ts`. For each program in a fixed corpus (all
`examples/*.lm`, plus inline snippets for: type errors, deferred errors, tests, `rejects`,
`mut` / linear policy, `ints` modes, hosted declarations without authority, imports without a
host), run both the current single-file path and the graph path, forced through a temporary
test-only entry (`analyzeProgram` on a one-unit graph). Compare diagnostics (code, spans,
message), `items`, provenance, and `TypedProgram` (after `JSON.stringify` with sorted keys).
Record each known difference in an explicit allowlist with a reason. Also record the REPL
latency baseline: time `checkSourceWithItems` over `examples/1-plain-fns.lm` ×50 and write the
number in the PR.

Run: `bun test ./test/check-paths-equivalence.test.ts`.

### 2. Triage the differences — complex — DONE
For each allowlisted difference, decide: fix the graph path, change the single-file result
(and its snapshot) deliberately, or accept and document. Identity differences get the most
care: if identities change, check that no persisted cache or fingerprint is invalidated
silently (`ITEM_CODEC_VERSION` / `compilerBuildVersion` handling). The output is an empty or
justified allowlist. No behavior change ships here except deliberate, called-out fixes.

Run: the phase 1 test, plus `bun test ./test/modules.test.ts ./test/deferred-type-errors.test.ts`.

### 3. Split the option types — simple — DONE
Introduce `GraphOptions`, `CheckOptions`, `PlatformAuthority`, `UnitCheckOptions` and
`splitOptions`. Replace the inline option types on `analyzeUnit` / `analyze` and the field
forwarding in `module-check.ts`. Type changes only; no behavior change, and the equivalence test
still passes. `optionsFingerprint` takes `CheckOptions` + `PlatformAuthority` + graph policy/ints
(not the graph bag). Its output must be byte-identical: add a one-off assertion over the cache
tests' option sets before changing, then delete it.

Run: `bun run typecheck`, `bun test ./test/item-cache.test.ts ./test/checker-cache.test.ts
./test/modules.test.ts`.

### 4. Route `checkSource` / `checkSourceWithItems` through the graph — complex
Build the one-unit graph in `checkSourceWithItems`; delete the `hasProgramHost` branch and the
local `analyze` call. Add `summarize(checked: CheckedProgram, source)` (items, provenance,
`trapFile` replacement, `declaredInts` error) and use it from every caller, including
`web/platform.ts`'s three `describeSourceItems` calls. Change `cli/laminar.ts:861` to pass
`source.path`. Update the equivalence test: the "single-file path" side is now the same path, so
convert it to snapshot-style assertions against the recorded results from phase 1.

Run: `bun test ./test/modules.test.ts ./test/web-examples.test.ts ./test/deferred-type-errors.test.ts`,
then `bun run laminar check examples/method-calls.lm` and the REPL latency measure. Stop and
report if latency regresses more than 10%.

### 5. Unify test checking — complex
`checkTests` becomes a call to `checkProgramTests` on the one-unit graph. Delete the loop in
`frontend.ts`. Check that the merged-imports logic in `checkProgramTests` gives the same
`TypedProgram` for a test as the old single-file loop did (the equivalence corpus has tests).

Run: `bun test ./test/testing-execution.test.ts ./test/deferred-type-errors.test.ts`, plus phase 1's test.

### 6. Delete the dead branches — simple
`analyze`'s `items` becomes required, and the parse, `findHosted` and import gate in it is
deleted. Remove `hasProgramHost`, unused re-exports from `frontend.ts`, and the equivalence
harness's single-file scaffolding. Update `docs/architecture.md` where it names two checking
paths. Tick step 6 in the spike's §10.4 table.

Run: `bun run typecheck`, `bun run format:check`, `bun test ./test/modules.test.ts
./test/diagnostics.test.ts`, `bun run test:changed --dry-run` to see what a wider
run would select (do not run the full suite unless asked).

## Done when

- One call to `analyzeProgram` underlies `checkSource`, `checkSourceWithItems`, `checkTests` and
  `checkProgram`.
- No option type is declared more than once; no function takes the 25-field bag past the entry.
- Single-file `checkSourceWithItems` and host-backed calls return the same shape.
- REPL latency is within 10% of the phase 1 baseline.
- This plan is moved to `docs/done/`.

## Phase 2 decisions

The phase 1 harness (`test/check-paths-equivalence.test.ts`) now compares the two paths after two
named normalizations (`unifyIdentity`, `withoutGraphMetadata`) and has one allowlist entry left:
the platform header. Each difference, and what phases 3 to 6 must know about it:

1. **Definition identity: the graph scheme wins; the switch itself lands in phase 4.** The graph
   spells a root definition `module/<enc source id>/definition/<enc @<enc source id>@name>`, other
   root ids `module/<enc source id>/...`, and a declared type `@<enc source id>@Tree`. The
   single-file `unit/definition/<name>`, `unit/test/...` and bare `Tree` are its own
   representation. No persisted cache holds a single-file identity: the single-file path never
   passes an `itemCache`, so every cached item was already keyed under graph identities, and
   `ITEM_CODEC_VERSION` is unchanged (nothing it encodes changed). The browser cache and the
   precompiled item cache are versioned by `compilerBuildVersion`, a digest of the compiler
   sources, so any source change here already invalidates them; no manual bump. The harness maps the
   graph spelling onto the single-file one (program text and item/provenance ids only, never the
   printed `type`), so a real difference in either still fails it. Phase 4 must handle what
   depends on the `unit/` spelling, found while triaging:
   - `src/backends/ts/lower.ts:324` and `:502` look an export up as
     `spec.definition ?? 'unit/definition/<name>'`; single-file callers that give only a name need
     the root binding's identity instead.
   - `src/compiler-core.ts` `checkedInput` is a third single-file branch (same `hasProgramHost`
     test, `unitId: 'unit'`, "preserve legacy source identities and ABI names"). The plan lists two
     (`checkSourceWithItems`, `checkTests`); this one needs the same treatment and a check of C, Go
     and Wasm symbol names.
   - About 400 snapshot lines mention `unit/definition` (`test/optimized-ir/*`, `print-typed`,
     `print-concrete`, `hot-runtime`, `web-inspect`, `method-calls`, ...); `definitionDisplayName`
     (`src/runtime/fingerprint.ts`) and `src/linear-ir/print-linear.ts` already shorten both forms.
   - Source ids default to `<source>.lm` (`programSource`), which the graph encodes as
     `%3Csource%3E%2Elm`; printed IR will show that unless phase 4 picks a friendlier default id.
2. **Program envelope: the graph path's superset is kept, with one exception.** Kept (additive,
   so the harness drops them from the comparison): `displayName` on bindings, `sourceId` on
   origins, an empty `hostedDeclarations`, and `source`/`sources` on test results. Changed:
   `ints`. The graph used to set `ints: 'default'` on every program; a single-file program carries
   it only when the file or the caller said so, and a backend's own option decides otherwise
   (`program.ints ?? options.ints` in `src/backends/ts/lower.ts`, and its `ints-mismatch` check).
   Always setting it would make `compileTs(checkSource(src), { ints: 'exact' })` throw once phase 4
   routes `checkSource` through the graph (`test/ts/phase1.test.ts` does exactly that) and would add
   an `ints default` line to every printed typed IR. So `ModuleGraph` now carries `declaredInts`
   (the root's pragma, else the `ints` option, else undefined) beside the always-concrete `ints`
   the schema library and `optionsFingerprint` use, and `lowerCheckedProgram` and the test
   lowering set `program.ints` from `declaredInts`. **Behavior change** for host-backed programs:
   `ints` is now absent where it used to be `'default'`.
3. **Host route returns items: fixed in the graph path.** `checkSourceWithItems` with a host,
   `source`, `sourceRoot` or `ints` now returns `describeSourceItems(source, checked.root, ...)`
   instead of `items: []` and empty provenance. **Behavior change** (more data). The same
   describe step in the graph path printed declared types as `@<source>@Tree` in an item's `type`;
   items now spell them as written (`spelledNominals`/`spelledText` in `src/frontend.ts`). This
   also fixes the same raw identity in the playground's host-backed items.
4. **Platform headers: the loader's result wins; the single-file gate is left alone.**
   `platform/header-context` (then `import-path` for each unresolvable `pf.X` import) says why the
   file cannot be checked on its own, where `import-loader-required` blamed a missing host. The
   gate is deleted in phase 6, so the 12 header examples stay allowlisted, with that reason.
5. **Wording and spans: unified on the graph form, by changing the single-file path.**
   - `unknown-ints`: `Unknown integer policy "bogus"` with a primary span at offset 0 (shared
     `unknownIntsError` in `src/frontend/policy.ts`, used by `frontend.ts` and `compiler-core.ts`;
     `test/ts/phase1.test.ts` updated). The CLI's own `--ints` message is a different check and is
     unchanged.
   - `mode-mismatch` and `unknown-mode` from `resolvePolicy` now carry a primary span at offset 0
     (new `pragmaError`), as the graph loader already added. This makes `error.location` set for
     single-file callers.
   - `platform/unauthorized-hosted`: the gate now says `Hosted declarations require selected
     platform package authority`, and `Associated effect declarations require selected platform
     type-module authority` for `platform/unauthorized-effect`, as the loader does.
   - `import-loader-required`: the loader marks the 6-character `import` keyword (it marked one
     character), which keeps `test/diagnostics/codes/import-loader-required.txt` unchanged when the
     graph becomes the only path.
6. **Lowercase import with no host: the loader now reports the missing host first.** It used to
   validate the path (and alias) before checking for a host, so `import other` gave `import-path`
   where the single-file gate gave `import-loader-required`. With nothing to load from, the host is
   the actual problem, so `import-loader-required` is checked first and path validation only
   happens when there is something to resolve against. **Behavior change** in the loader for
   host-less checks of malformed imports.

Pre-existing failures seen while running the targeted tests (also fail on the phase 1 commit):
`test/diagnostics-coverage.test.ts` (`invalid-elaboration` has no program), and the tests that build
TypeScript output with `tsc` in a temp directory (`test/ts/phase1.test.ts` batches, and the
platform tests that build the ts adapters), which cannot resolve `../../runtime/errors.ts`.
