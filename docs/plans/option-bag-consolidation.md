# Option consolidation: split the check options once, and declare each field once

Status: proposed. Follow-up to [graph-first-checking.md](../done/graph-first-checking.md), whose
"Done when" bullet 2 landed only in part: _no option type is declared more than once, and no
function takes the 25-field bag past the entry._ This plan finishes it. It touches no cache keys,
so it does not conflict with [phase-owned-caches.md](phase-owned-caches.md); do it first, since
that plan's `CheckMemo` wants `CheckOptions` + `PlatformAuthority` as its key inputs.

## Problem

`src/check-options.ts` declares `GraphOptions`, `CheckOptions` and `PlatformAuthority` once each,
but the flat `SourceOptions` bag still travels well past the entry, and several fields are
declared again elsewhere.

- `analyzeProgram`, `checkProgram` and `checkProgramTests` (`src/module-check.ts`) take
  `SourceOptions`. `analyzeProgram` is where `splitOptions` runs, so the split happens one call
  below the real entry (`checkSourceWithItems`, `checkedInput`, `checkPlatformApplication`).
- `CompileOptions` (`compiler-core.ts`), `TestOptions` (`test-runner.ts`), and the option types of
  `compileSource`-style helpers in `compiler-core.ts` are `SourceOptions & {...}`. Each carries the
  whole bag plus its own extras.
- `src/platform.ts` builds a `SourceOptions` (`platformSelected: true`, `host`, `resolveImport`,
  `authorizeHosted`, `entry`). That is graph and authority fields mixed in one bag, then split again
  later.
- The platform fields have two spellings. The bag says `platformSelection` / `platformSelected`;
  `PlatformAuthority` says `selection` / `selected`. `programSource` and `withPlatform`
  (`frontend.ts:53-71`) translate between them.
- Fields redeclared elsewhere: `InferOptions` (`infer.ts:301`: `effectAliases`, `platformSelected`),
  `PlatformProjectInput` (`platform.ts:776`: `sourceRoot`, `ints`, `mode`, `typeErrors`,
  `onTypeErrors`, `itemCache`), `PlaygroundCheckOptions` and the default-platform options.
- `SourceOptions` also holds `source` and `platform`, which are entry inputs and not check options.
  `platform` is resolved into `platformSelection` by `withPlatform` and then ignored.

## Design decisions

- **The entry takes the bag; everything under it takes `SplitOptions`.** Public entry points keep
  `SourceOptions`, since `checkSource` has 126 test callers and the CLI, web and scripts use the bag.
  Each calls `splitOptions` exactly once. `analyzeProgram`, `checkProgram` and `checkProgramTests`
  become `(root, split: SplitOptions)`. The bag is gone below them.
- **Resolve the platform at the entry, in one place.** `withPlatform` becomes part of the split: it
  reads `platform` (or an explicit `platformSelection`) and returns a `PlatformAuthority`. Nothing
  below the entry sees `platform`, `platformSelection` or `platformSelected`.
- **One spelling.** The bag keeps its public names (`platformSelection`, `platformSelected`). The
  internal types use only `selection` / `selected`. Rename them in the bag only if the 126 test
  callers do not use them; `grep` first. Otherwise leave the bag alone, since the split is the
  one translation point.
- **Platform builders return parts, not a bag.** `src/platform.ts` returns
  `{ graph: GraphOptions, authority: PlatformAuthority }`. The caller merges that with its own
  `CheckOptions`. This removes the `platformSelected: true` alias spelling.
- **Derive, don't redeclare.** `InferOptions` takes `Pick<PlatformAuthority, 'effectAliases'>` and
  `selected` (rename its `platformSelected` to `selected`). `PlatformProjectInput` extends `Pick<>`
  of `GraphOptions['sourceRoot']`, `CheckOptions` fields, and `itemCache`, instead of restating
  them. Keep its project-only fields.
- **Entry-only fields leave the bag's internals.** `source` and `platform` stay on `SourceOptions`
  as documented entry inputs, but `SplitOptions` carries only what checking reads. `itemCache`
  stays beside the three groups, as in the parent plan.
- **No behavior change.** This is a types-and-plumbing plan. `optionsFingerprint` output stays
  byte-identical, and the phase 3 technique (capture before, compare after, delete the capture)
  applies again for every phase that touches it.
- **Clean design over compatibility.** Delete `unitOptions`-style adapters and the translating
  helpers once nothing calls them; do not leave aliases.

## Risks

- **Silently dropped platform authority.** Phase 3 found that skipping the split drops the platform
  selection (`analyze` reads `selection`, the bag says `platformSelection`). Any call that builds an
  options object by hand is a candidate. A test that passes a selection through every entry point
  and asserts the hosted-service check fires guards this.
- **Test-only call sites.** Many tests call `analyzeProgram` / `checkProgram` / `checkProgramTests`
  directly with a bag. They need a small test helper that splits, and not a per-test edit.
- **Docs.** `docs/host-bindings-api.md` (lines 235, 342) and `docs/spikes/tech-debt.md` still say
  `ModuleGraphOptions`. `phase-owned-caches.md` (lines 23, 25, 129) does too.

## Phases

### 1. Inventory and guard test — simple
List every function that takes `SourceOptions`, every `SourceOptions & {...}` extension, and every
redeclaration of a graph, check or authority field (start from the greps behind this plan:
`SourceOptions`, `platformSelected`, `effectAliases`, `sourceRoot`). Put the list in this plan under
"Inventory". Add `test/option-split.test.ts`: for each public entry (`checkSource`,
`checkSourceWithItems`, `checkTests`, `checkProgram`, `compileSource`, `checkPlatformApplication`),
pass a platform selection and effect aliases and assert they reach the checker (an ungranted host
service reports a platform gap). It must pass before any change.

Run: `bun test ./test/option-split.test.ts`.

### 2. Split at the entry — complex
Change `analyzeProgram`, `checkProgram` and `checkProgramTests` to take `SplitOptions`. Move
`withPlatform` into the split so the platform is resolved once. Update the entries
(`checkSourceWithItems`, `checkTests`, `checkedInput`, `checkPlatformApplication`, `uncaughtMain`,
`web/platform.ts`, `cli/laminar.ts`, `scripts/`) and add a test helper for tests that call the
`module-check` functions directly. Capture `optionsFingerprint` outputs before and after (as in
phase 3 of the parent plan), then delete the capture.

Run: `bun run typecheck`, `bun test ./test/option-split.test.ts ./test/modules.test.ts
./test/item-cache.test.ts ./test/checker-cache.test.ts ./test/deferred-type-errors.test.ts`, plus the
platform tests that exercise `checkPlatformApplication` (grep for it).

### 3. Platform builders return parts — complex
`src/platform.ts` returns `{ graph, authority }` and drops the `platformSelected: true` bag. Update
`PlatformProjectInput` consumers, `default-platform.ts` and `web/bundled-platforms.ts`. Check that
`itemCache` still threads through unchanged. Do not touch its keys or its home; step 7 moves it.

Run: `bun run typecheck`, the platform tests named in phase 2, and `bun test ./test/web-examples.test.ts`.

### 4. One spelling and derived types — simple
Rename `InferOptions.platformSelected` to `selected` and make `InferOptions`, `PlatformProjectInput`,
`PlaygroundCheckOptions` and the default-platform options derive from the three groups with `Pick`.
Remove the translation lines in `frontend.ts`. Fix `grep`-able fallout only.

Run: `bun run typecheck`, `bun run format`, `bun run format:check`,
`bun test ./test/option-split.test.ts ./test/modules.test.ts`.

### 5. Docs and close-out — simple
Replace `ModuleGraphOptions` with `GraphOptions` in `docs/host-bindings-api.md`,
`docs/spikes/tech-debt.md` (live text, not the historical finding at §3.4) and
`phase-owned-caches.md`. Re-check each parent-plan "Done when" bullet and say so in the commit.
Move this plan to `docs/done/`.

Run: `bun run typecheck`, `bun run format:check`, `bun run test:changed --dry-run` (report it; do not
run a wide suite unless asked).

## Done when

- `SourceOptions` appears only at public entry points, and nothing below the entry takes it.
- No graph, check or authority field is declared outside `src/check-options.ts`, except by `Pick`.
- The platform has one spelling and is resolved at one place.
- `optionsFingerprint` output is unchanged over the cache tests' option sets.
- This plan is moved to `docs/done/`.
