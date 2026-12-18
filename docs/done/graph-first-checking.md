# Graph-first checking: one pipeline for single files and modules

Status: done (all six phases). Implements step 6 of [tech-debt spike §10.4](../spikes/tech-debt.md)
(findings in §3.3 and §3.4). Prerequisite for [phase-owned-caches.md](../plans/phase-owned-caches.md)
(step 7) and for the checker/lowering split the [language server plan](../plans/language-server-plan.md)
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

### 4. Route `checkSource` / `checkSourceWithItems` through the graph — complex — DONE
Build the one-unit graph in `checkSourceWithItems`; delete the `hasProgramHost` branch and the
local `analyze` call. Add `summarize(checked: CheckedProgram, source)` (items, provenance,
`trapFile` replacement, `declaredInts` error) and use it from every caller, including
`web/platform.ts`'s three `describeSourceItems` calls. Change `cli/laminar.ts:861` to pass
`source.path`. Update the equivalence test: the "single-file path" side is now the same path, so
convert it to snapshot-style assertions against the recorded results from phase 1.

Run: `bun test ./test/modules.test.ts ./test/web-examples.test.ts ./test/deferred-type-errors.test.ts`,
then `bun run laminar check examples/method-calls.lm` and the REPL latency measure. Stop and
report if latency regresses more than 10%.

### 5. Unify test checking — complex — DONE
`checkTests` becomes a call to `checkProgramTests` on the one-unit graph. Delete the loop in
`frontend.ts`. Check that the merged-imports logic in `checkProgramTests` gives the same
`TypedProgram` for a test as the old single-file loop did (the equivalence corpus has tests).

Run: `bun test ./test/testing-execution.test.ts ./test/deferred-type-errors.test.ts`, plus phase 1's test.

### 6. Delete the dead branches — simple — DONE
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

## Phase 4 notes

What phase 4 did, and what phases 5 and 6 inherit.

1. **One path for `checkSourceWithItems` and `compiler-core.checkedInput`.** Both call
   `analyzeProgram(programSource(...))` and lower with `lowerCheckedProgram`. `CheckedProgram` is
   now the named return type of `analyzeProgram` (`src/module-check.ts`, re-exported by
   `modules.ts`). `summarize(checked, source)` (`src/frontend.ts`) replaces `describeSourceItems`
   and is the one caller of the items/provenance builders, including `web/platform.ts`'s three
   sites. `trapFile` is gone (the CLI already passed `source.path`), and so is the `declaredInts`
   check in `frontend.ts`: the loader reports an unknown integer policy (phase 2).
2. **Still two paths: `checkTests`.** `hasProgramHost` and the single-file `analyze` call survive
   for `checkTests` until phase 5. **Tests checked that way keep `unit/...` identities** while
   everything else has `module/source/...`; phase 5 will rename them, so expect the same kind of
   snapshot churn there (`test/testing*.test.ts`, anything that prints a test program's IR).
3. **Identities.** The default source id is now `source` (`defaultSourceId`, `src/frontend/identity.ts`),
   not `<source>.lm`; the display path stays `<source>.lm`. A root definition is
   `module/source/definition/%40source%40<name>`, and a declared type `@source@<Name>`. Tests build
   these with `test/root-identity.ts` (`rootDefinition`, `rootId`, `rootType`). A bare `Checker`
   still uses `unit/...`, which a few tests build by hand (method lookup, `lowered` in
   `mutual-recursion.test.ts`).
4. **Backends.** Printed linear IR, TS type names (`src/backends/ts/types.ts`) and the shared
   layout names (`presentationName`) show a declaration's written name. TS library exports with
   no `definition` find the one definition authored under `name` (`authoredDefinitionName`), and
   say so when two modules declare it. C handle names (`laminar_<Type>`) keep their legacy plain
   spelling for the default source id; a unit a host named still carries the digest of its id, so
   a single-file C ABI is unchanged. C and Go emit in a different order (it follows a hash of the
   identity); a diff of generated code for the example corpus is otherwise identical line for line,
   and `lib|ts`, `lib|c` and headers are byte-identical.
5. **Diagnostics.** `CompileError.render`/`format` take the file name from the source registry, so
   `file` is only a fallback: a caller that wants a name in a message passes `source: { id, path }`
   (as the CLI does). Four tests that relied on the old behavior now say so. The six
   `schema-*` diagnostic fixtures gain a `// laminar: dual` line: `derive schema` needs dual mode on
   the graph path (as it always has on the CLI), and the old single-file path skipped that check.
6. **Graph-path gaps the corpus had not covered, fixed here.** `argument N of` wording for a
   declared member (`callReason` read the identity as an operator); `T.x` for a declared type
   (`unbound`: "There is no type" for one that is declared, `field-target` lost, suggestions
   missing); a refused `impl` no longer silences uses of its names (`lost` names carry the
   written spelling too); `reserved-word` for `fn catch`; the `[N] more errors` count lost by
   `analyzeUnit`'s re-wrap (`CompileError.inSources` takes the count already omitted); the
   primary label of a mismatch was dropped when the identity made it longer than 40 characters.
   Phase 5 should expect the same class of gap in test checking: it is worth one corpus case per
   kind of declaration (impl, nested type, opaque type, refused impl) before switching.
7. **Equivalence test.** `test/check-paths-equivalence.test.ts` now compares `checkSourceWithItems`
   with `test/check-paths-equivalence.recorded.json`, hashes of the single-file results recorded
   at the parent commit (header examples: the loader's result). Regenerate deliberately with
   `RECORD_CHECK_PATHS=1`. `checkTests` is still compared live with `checkProgramTests`, with the
   header allowlist for tests only. Phase 5 turns that into a recorded comparison too; phase 6
   deletes the file, `unifyIdentity` and the allowlist.
8. **Caches.** Nothing persisted keyed a single-file identity (phase 2), and `compilerBuildVersion`
   changes with any source edit; `ITEM_CODEC_VERSION` is unchanged.
9. **Latency** (`checkSourceWithItems` over `examples/1-plain-fns.lm` x50, median of five batches
   after a warm-up, alternating with the parent commit in a sibling worktree): parent 222 to 224 ms,
   graph path 229 to 235 ms (about +3 to 5%). The first cut was 260 to 285 ms (+20%): the graph
   path rebuilt every builtin contract (`builtinSourceBindings`) just to read its names, now
   `builtinSourceNames()`. The absolute figures differ from phase 1's 354 ms (a loaded machine).

## Phase 5 notes

What phase 5 did, and what phase 6 inherits.

1. **`checkTests` is `checkProgramTests(programSource(...), withPlatform(...))`.** The single-file loop,
   `hasProgramHost`, `unitOptions` and the imports they needed are gone from `src/frontend.ts`. There
   is one call to `analyzeProgram` under `checkSource`, `checkSourceWithItems`, `checkTests` and
   `checkProgram`. The merged-imports logic gives the same `TypedProgram` the old loop did: the
   corpus, recorded at the parent commit, matches hash for hash (after the identity mapping), so no
   change was needed there.
2. **No snapshot churn from identities.** Nothing in the targeted tests printed a single-file test
   program's identities; the only expectation changes were the two in `test/testing.test.ts` below.
3. **Behavior changes for single-file test results** (they now carry `source`/`sources`, like the
   host-backed ones always did): `formatReports` prefixes a report with `<source>.lm: ` and names that
   file in the failure line, so API callers that want another name pass `source: { id, path }`
   (as the CLI does); two tests in `test/testing.test.ts` now do. The platform-header examples
   report `platform/header-context` where the single-file gate said `import-loader-required` (the
   loader's result, already decided in phase 2).
4. **Two graph-path gaps found by the corpus and the targeted tests, fixed:**
   - A `rejects` block saw the file's own declarations by identity (`@source@T`), where the rules of
     an `impl` look names up as written, and its scope listed the file's own types as imported. So
     `impl T {}` for a type of the file said "imported" instead of "declared in an outer scope",
     and `member-shadows` against a file definition or type was not found (`accepted`). The fix is
     `writtenView` in `src/frontend/unit-check.ts`: `settleRejection` enters each own name under its
     written spelling as well, and leaves own names out of the imported scope. Six `impl.test.ts`
     expectations had caught it.
   - A runtime failure's code frame was dropped for any test run from a graph (the diagnostic has no one
     source text), so single-file `laminar test`-style reports lost their excerpt. `runOnReference`
     now reads the text from the attributed source. Host-backed runs had lost it too.
5. **Equivalence test.** `test/check-paths-equivalence.test.ts` now records `checkSourceWithItems` and
   `checkTests` (sections `check` and `tests` of the JSON). The corpus has about 30 new cases (impls,
   nested and opaque types, refused impls, rejects blocks naming the file's declarations, ints, host-
   backed imports with and without dependency tests). The `tests` section was recorded from the parent
   commit's `checkTests` (the old loop); the 12 header examples are the loader's. New `check` cases agree
   with the phase 3 commit's single-file `checkSourceWithItems`, apart from the known `ints` and header
   differences. Phase 6 deletes the test, the JSON, `unifyIdentity` and `withoutGraphMetadata`.
6. **For phase 6.** `frontend.ts` still re-exports `analyzeUnit`, `backendError` and `settleRejection`
   (no longer imported there); the only remaining caller of `analyze` is `analyzeUnit`
   (`unit-check.ts:410`). Known unrelated failures in the targeted lane: `--target ts` CLI test,
   `phase6-distribution` (3 tests), the compiler-core-imports test, all failing at the parent too.

## Phase 6 notes

1. **Deleted.** The `items`-absent branch of `analyze` (parse, doc index, `findHosted`, the
   `import-loader-required` gate) and `hasProgramHost` (no code references remain). `items` is
   required on `UnitCheckOptions`, so `analyzeUnit` requires it too.
2. **Tests that start from text** parse through `test/unit-items.ts` (`unitItems`, `analyzeText`).
   The helper throws the parser's diagnostics and leaves imports and the header out; it does not
   reproduce the removed gate, and no targeted test depended on it.
3. **Re-exports.** `frontend.ts` keeps only `typeDiagnostic`. `analyzeUnit` and `backendError` are
   imported from `src/frontend/unit-check.ts` by `module-check.ts`, `compiler-core.ts`,
   `test-runner.ts` and four tests. `settleRejection` is imported from `unit-check.ts` only.
4. **Equivalence harness deleted**, with `check-paths-equivalence.recorded.json`, `unifyIdentity`,
   `withoutGraphMetadata` and the header allowlist. The recorded hashes are only comparable after
   those normalizations, so keeping the file meant keeping the scaffolding. The file is in git at
   c3800051 if the corpus is needed again.
