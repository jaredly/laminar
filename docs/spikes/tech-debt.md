# Tech debt audit

Status: audit and proposed direction (not an implementation plan)
Date: 2026-12-17
Base: `main` at `48ba77a8`

Update (2026-12-19): the Emscripten targets (`emscripten-node` and the Emscripten
`wasm-browser`) were retired, and boundary recipes now use `profile` as their only
discriminator; see [`retire-emscripten-targets.md`](../done/retire-emscripten-targets.md).

This is a structural audit of the TypeScript compiler, evaluator, boundary/platform
layer, playground, and repository layout. It looks for dead and historical code,
duplication, unclear ownership, and dependency cycles that make changes expensive.
It assumes the project is pre-release: compatibility with existing internal shapes,
test-only entry points, and old experiments is not a reason to keep them.

## Executive summary

The compiler's individual phases are well documented and several of them have clean
contracts, but the code between and around those phases has accumulated cross-layers.
The highest-value debt is not the size of any one file; it is the number of
bidirectional dependencies and the number of places where a phase knows about the
internals of another phase.

| #   | Finding                                                               | Evidence                                                                                                                                                                              | Impact                                                                                                    |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | The phase dependency graph is not a DAG                               | A 21-module static cycle spans frontend, typed IR, boundary, specialization and caching; a 10-module value-import cycle spans erasure, typed IR, runtime services and the cache layer | Any phase change can fan out into unrelated phases; initialization order and tests become accidental      |
| 2   | Two checker pipelines are maintained side by side                     | `frontend.ts` (`analyze`, `analyzeUnit`) and `module-check.ts` (`analyzeProgram`, `checkProgramTests`) duplicate orchestration, options forwarding and test handling                  | Fixes land in one path and not the other; single-file behavior drifts from module behavior                |
| 3   | `infer.ts` is an 8,600-line god class (now 3,257 lines; see §3.1)     | `Inferencer` alone spans roughly lines 575–8588 and mixes inference, ownership, ideas of effects/throws, annotations, nominal resolution and diagnostic explanation                   | High merge/change cost; impossible to test or reason about pieces independently                           |
| 4   | Caching is woven into checking and lowering rather than wrapping them | `ModuleGraphOptions.itemCache`, `UnitItems` in `frontend.ts`, cache keys/codecs in `module-check.ts`, `lowerTypedProgram(..., cache)`                                                 | Cache bugs can corrupt semantics; non-caching callers carry cache-shaped options through every layer      |
| 5   | The boundary subsystem knows every backend                            | `boundary/emit/source.ts` imports C, Go and TS lowerers; `boundary/emit/index.ts` imports TS build and Wasm loader/bridge/emit                                                        | Adding or changing a target requires editing a supposedly target-neutral layer                            |
| 6   | C and Go lowering are still largely parallel implementations          | 6,139- and 5,742-line lowerers; 62 shared nested helper names; `go/strings.ts` imports `utf8` from `c/strings.ts`                                                                     | Duplicated fixes and behavior drift; already tracked by the shared-backend-core plan, but not finished    |
| 7   | Platform checking works by appending synthetic source and re-checking | `platform.ts:checkPlatformApplication` synthesizes probe declarations, calls `analyzeProgram` again per requirement, filters diagnostics by source offset                             | Slow, fragile around offsets and implicit-main plumbing, and depends on textual error recovery            |
| 8   | Runtime, hot reload, and playground boundaries leak                   | `eval-typed.ts` imports `LaminarThrow` from the TS backend and `DefinitionTable`/fingerprints from `hot/`; `hot/cli-runner.ts` imports `web/` and `examples/`                         | Core evaluator and CLI depend on presentation/examples; moving the playground breaks the evaluator or CLI |
| 9   | Dead experiments and test-only code remain in `src/`                  | About 6,400 lines of legacy evaluator/decomposition/IR/value-passing/flow code; `boundary/fixture.ts`, `item-interfaces.ts` shipped from `src/`                                       | Larger surface, misleading architecture docs, and tests that pin obsolete implementations                 |
| 10  | Schema and runtime semantics are reimplemented per target             | Four schema modules (~3,900 lines) and encode/decode logic in both Laminar and JS; Number/string/vector helpers duplicated across targets                                             | Semantic drift that only differential tests catch late                                                    |

What is healthy and worth preserving:

- `parser-generator/` has a clear job and a shared grammar runtime; generated parser
  files are checked in and regenerated explicitly.
- The IRs are intentionally separate and each has a verifier. This audit recommends
  sharing the vocabulary and tooling around them, not collapsing all IRs into one.
- `ModuleHost`, `ItemBacking`, `HotSession`, and the boundary's validation/planning
  stages are good seams. The problems are primarily that other code bypasses them.
- `pattern-coverage.ts` is a good example of a shared algorithm with thin adapters
  (`frontend/pattern-coverage.ts` for source patterns and `typed-ir/pattern-coverage.ts`
  for IR patterns).
- `browser-host-plan.ts` (serializable plan) plus `browser-host-interpreter.ts`
  (engine-neutral execution) is the right pattern for sharing host glue.

## Method and size baseline

Counts come from the current tree (excluding `.claude/worktrees`, `examples/`, and
generated build output):

- `src/`: 279 TypeScript files, about 121,300 lines (including a few tests placed
  inside `src/`).
- Root-of-`src/` files: 78 files, about 24,700 lines.
- Subsystems: `frontend/` ~28,000 lines; `backends/` ~27,500; `boundary/` ~12,600;
  `typed-ir/` ~5,800; `web/` ~10,400; `cli/` ~2,700.
- Import analysis was run twice: once over all static `import`/`export` edges
  (including `import type`), and once over a value-only approximation. Both are
  reported below where they differ.
- There is no architecture/import-boundary test or lint rule, so all layering rules
  currently exist only in prose and reviewer memory.

---

## 1. Source layout, dead code, and repository hygiene

### 1.1 The root of `src/` is an unbounded shared layer

The root contains entry points, diagnostics, runtime value helpers, caches, platform
configuration, schema artifact generation, store adapters, the reference evaluator,
and old experiments. It is imported by every other subsystem (`src/root -> frontend`
80 value imports, `backend` 11, `typed-ir` 14, `boundary` 5, `backends` 12,
`parser-generator` 10).

Some root files are genuinely foundational (`diagnostics.ts`, `sources.ts`,
`scalars.ts`, `runtime-values.ts`, `stable-hash.ts`). Others are not foundational
but sit at the root because there is no home for them:

- `platform.ts` (1,420 lines), `platform-project.ts` (595), `default-platform.ts`,
  `browser-platform.ts`, `module-check.ts` (1,120), `modules.ts` (576): platform and
  module orchestration.
- `item-cache.ts`, `unit-cache.ts`, `emit-cache.ts`, `build-cache.ts`,
  `item-codec.ts`, `item-layout.ts`, `item-store.ts`, `persistent-items.ts`,
  `prebuilt-items.ts`, `stage-versions.ts`: caching.
- `runtime-services.ts`, `runtime-imports.ts`, `native-semantics.ts`,
  `host-services.ts`, `eval-*.ts`, `runtime-values.ts`: runtime contracts.
- `repl.ts`, `document-cells.ts`, `implicit-main.ts`, `hot/`: live execution and REPL.
- `eval.ts`, `decompose.ts`, `expr.ts`, `flow*`, `value-passing/`, `dsl.ts`,
  `pointereval.ts`: historical pipelines (see 1.2).

**Recommendation:** create explicit top-level domains instead of using `src/` as a
miscellaneous bucket: `core/` (no internal dependencies), `syntax/`, `check/`,
`ir/{typed,optimized,concrete,linear}/`, `lowering/`, `boundary/`, `platform/`,
`backend/` and `backends/`, `runtime/`, `cache/`, `host/`. The exact directory names
matter less than the dependency rule in section 10.

### 1.2 Dead and historical code still participates in the compiler

Approximate inventory (source only, excluding tests):

| Code                                                           | Lines | Current status                                                                                                                                                               |
| -------------------------------------------------------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/eval.ts`, `src/expr.ts`, `src/decompose.ts`               | 1,943 | Old pointer evaluator and old decomposition. `decompose.ts` is still imported by `frontend/check.ts` for the legacy `Checker.lower` / `checkFile` path; otherwise only tests |
| `src/ir-parser.ts` + `src/ir.cst`                              |   706 | Generated parser for the legacy `ir->` format; only the parser-generator migration probe and tests import it                                                                 |
| `src/floweval.ts`, `flowparse.ts`, `flowtots.ts`, `flowvmc.ts` | 1,339 | Old flow-DSL experiment; only `test/example.ts` and `test/lens.ts` use it                                                                                                    |
| `src/value-passing/` (excluding its own test file)             | 2,283 | Prior value-passing prototype superseded by `src/linear-ir/`; only the parser-generator layout probe and tests use it                                                        |
| `src/dsl.ts`, `src/pointereval.ts`, `src/generate.ts`          |   122 | Empty, orphaned, or entirely commented out                                                                                                                                   |
| `src/boundary/fixture.ts`                                      |   333 | Test fixture builder published from `boundary/index.ts`; production exports it though only tests call it                                                                     |
| `src/item-interfaces.ts`                                       |    34 | Only `test/item-graph.test.ts` imports it                                                                                                                                    |
| `test/backend/legacy-reference.ts`                             |    60 | Keeps the old evaluator alive for ~15 test files                                                                                                                             |

That is roughly 6,400 lines of old compiler machinery, plus test helpers inside
production paths. More important than the line count is that the legacy path is
still reachable from current code:

- `frontend/check.ts:14` imports `linearToExpr` from `decompose.ts`; `Checker.lower`
  (`check.ts:1121`) still exists, and `checkFile` (`check.ts:1347`) exposes an `ir`
  getter that throws for programs the legacy pipeline cannot express.
- `cli/run.ts` calls `checkFile(file.value)` and also imports
  `test/backend/typed-program.ts`. `package.json` exposes it as `bun run r`.
- `cli/measure-callables.ts` imports `test/backend/execution-samples.ts`.
- `docs/architecture.md:14` says older experiments are "not the compiler pipeline
  above," but the legacy lowering is still part of the checker module and one CLI
  script.

**Recommendation:** delete the legacy evaluator/decomposition path rather than keep
it for old tests. Port any unique semantic assertions in those tests to the current
typed-IR or reference evaluator; tests whose only purpose is to exercise
`decompose`/`value-passing` internals should be deleted with the code. Remove
`src/ir.cst`/`ir-parser.ts` and the `bun run irp` script once the migration probe no
longer needs them. Then remove the legacy `Checker.lower`, `checkFile`, and the
`linear-data`/desugar helpers that only serve that path. Keep `src/linear-ir/` and
`src/backends/js/`; those are the current value-passing diagnostic backend used by
`emit --target linear|js`, the playground inspector, and differential tests.

### 1.3 Test-only APIs exported from production

`boundary/index.ts` publicly exports `buildBoundaryFixture`/`FixtureError` and
`ItemInterfaces`-style helpers. `src/entry-boundary.ts` is mostly test/browser-example
glue. `test/changed.ts` also contains a hand-maintained map from file paths to test
coverage, which must be edited whenever these files move (documented in
`docs/architecture.md`).

Move fixtures and assertion helpers to `test/` (for example
`test/boundary/fixture.ts`) and keep production barrels limited to production
contracts. `cli/run.ts` should either be removed or rewritten on top of
`checkSource`/`compileSource`; it should never import from `test/`.

### 1.4 Repository and metadata hygiene

Smaller but concrete:

- CI and documentation use `bun install`, but the only checked-in lockfile is
  `pnpm-lock.yaml`; there is no `bun.lock`/`bun.lockb`. CI therefore does not pin a
  resolved dependency graph.
- `package.json` has `"main": "index.js"` but no such file exists, and `"name": "ts"`.
  If the package is not published, the metadata should say so or be trimmed.
- Tracked root artifacts: `.stage6-go-final.log` (about 400 KB), `coverage-server.ts`
  (an unimported dev server), `examples.sh`, and an untracked `test.log`.
- Empty/dead files are tracked: `src/dsl.ts` (0 lines), `src/generate.test.ts` (0 lines).
- Stale comments: `src/boundary/index.ts:1` still says "Public surface of stage 1 ...
  nothing here generates or assembles code yet" while the same file exports
  `emitBoundary`, `runArtifact`, and assembly helpers. `docs/architecture.md` should
  be corrected once legacy code actually leaves the pipeline.

---

## 2. Dependency architecture and cycles

### 2.1 Static graph vs value-import graph

The all-imports graph (including `import type`) has nine nontrivial strongly
connected components. The largest has 21 modules and includes
`frontend/{builtins,builtin-modules,dependencies,erase-unions,impls,infer,pattern-coverage,schema-derive}`,
`typed-ir/{lower-typed,pattern-coverage,place-semantics,typed-ir,verify-ir}`,
`specialize/lower-needs`, `boundary/{fingerprint,types,wire-graph}`,
`runtime-services`, `native-semantics`, `unit-cache`, and `ir-unwind`.

Some of those edges are type-only (`boundary/types.ts` importing `TypedProgram`, for
example) and are much less dangerous than runtime cycles. A value-only pass finds
four nontrivial cycles:

1. **Typed-IR / erasure / runtime-services cluster** (up to 10 modules):
   `frontend/erase-unions.ts` → `specialize/lower-needs.ts` → `ir-unwind.ts` →
   `typed-ir/typed-ir.ts`; `typed-ir/pattern-coverage.ts` and `verify-ir.ts` import
   `erase-unions.ts`; `runtime-services.ts:5` imports `importScheme` from
   `typed-ir/lower-typed.ts`, while `lower-typed.ts` imports `runtime-services`. The
   cache module `unit-cache.ts` also imports `lower-typed.ts`.
2. **Frontend type vocabulary**: `frontend/types.ts` ↔ `frontend/elaborated.ts` ↔
   `frontend/constraints.ts` ↔ `frontend/normalize-borrowed.ts`. These are mostly
   shared type definitions and normalizers, but they are mutually importing.
3. **Builtins**: `frontend/builtins.ts` imports `constructorKey` from `infer.ts`;
   `infer.ts` imports `movedBuiltinNames` from `builtin-modules.ts`; `builtin-modules.ts`
   imports `builtinTypes` from `builtins.ts`.
4. **Frontend/modules**: `frontend.ts` imports `modules.ts` for `analyzeProgram`,
   `checkProgramTests`, and `lowerCheckedProgram`; `modules.ts` imports `CompileError`
   and `resolvePolicy` from `frontend.ts`.

The full static graph also contains a 7-module `document-cells`/`repl`/`frontend`/
`implicit-main`/`item-cache`/`module-check`/`modules` component, mostly via type
imports, and a 4-module frontend-types component. Type-only cycles should still be
reduced where a tiny utility causes them, because they obscure the real dependency
graph.

### 2.2 Concrete cross-layer edges that cause the cycles

| From                                                                                | To                                                                                                   | Why it matters                                                                                 |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `frontend/check.ts`                                                                 | `typed-ir/lower-typed.ts`, `typed-ir/verify-ir.ts`, `backend/verify-elaboration.ts`                  | The checker both checks and lowers/verifies; `Checker` must know every later phase             |
| `frontend/erase-unions.ts`, `erase-records.ts`, `type-aliases.ts`, `error-types.ts` | `typed-ir`, `specialize`, `backend/target`, `concrete-ir`                                            | These are post-checking/lowering adapters living under `frontend/`                             |
| `frontend/schema-derive.ts:12`                                                      | `boundary/fingerprint.ts`                                                                            | Imports `compareCodePoints`, a tiny text utility, pulling the boundary layer into the frontend |
| `typed-ir/lower-typed.ts`, `verify-ir.ts`                                           | `frontend/elaborated.ts`, `frontend/types.ts`, `frontend/constraints.ts`, `frontend/erase-unions.ts` | Semantic types and erasure are owned by "frontend" even though all later phases need them      |
| `runtime-services.ts:5`                                                             | `typed-ir/lower-typed.ts`                                                                            | A runtime service contract imports a lowering function only for `importScheme`                 |
| `boundary/emit/source.ts:3-8`                                                       | `backends/c/lower.ts`, `backends/go/lower.ts`, `backends/ts/lower.ts`                                | Boundary emission hardcodes every target                                                       |
| `boundary/emit/index.ts:5-20`                                                       | `backends/ts/build.ts`, `backends/wasm/{loader,bridge,emit}.ts`                                      | Boundary orchestration reaches target internals                                                |
| `backends/go/strings.ts:3`                                                          | `backends/c/strings.ts`                                                                              | One target imports another target's helper                                                     |
| `eval-typed.ts:50-57`                                                               | `backends/ts/runtime.ts`, `hot/table.ts`, `hot/fingerprint.ts`                                       | The reference evaluator depends on the TS backend and hot-reload internals                     |
| `hot/cli-runner.ts:16-26`                                                           | `web/platform.ts`, `web/bundled-platforms.ts`, `examples/platforms/.../host/browser/host.ts`         | Core CLI/hot code depends on the playground and example packages                               |
| `cli/run.ts:2`, `cli/measure-callables.ts:2`                                        | `test/backend/...`                                                                                   | Production CLI scripts depend on test helpers                                                  |

There are also good signs of direction: the boundary validator and wire planner are
typed and target-neutral; `ModuleHost` isolates filesystem access; `HotSession` is a
shared interface implemented by reference and TS engines; `ItemBacking` abstracts
memory/directory/IndexedDB/prebuilt storage.

### 2.3 No architecture enforcement

There is no test or lint rule that fails when a lower layer imports a higher layer.
Given the size and velocity of the repository, prose rules alone will not hold. After
the main cycles are broken, add a small import-boundary test (or a dependency-cruiser
rule) that asserts the allowed graph from section 10. It can be conservative at
first: forbid frontend → typed IR/backends/boundary, forbid boundary → backends,
forbid core/runtime → UI/hosts, and forbid production → test.

---

## 3. Frontend and checking

### 3.1 `infer.ts` is a god class

`src/frontend/infer.ts` was 8,614 lines at the audit. After step 10
([inferencer-decomposition.md](../done/inferencer-decomposition.md), done) it is 3,257 lines:
the `Inferencer` coordinator, `Group`, the public API, and the expression visitor core
(`linearInner`, `lensInner`, `patternInner`, ~500 lines). The concerns moved to `src/frontend/infer/`:

| module                                                                                                                     |                               lines |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------: |
| `context.ts` (`InferContext`, shared state types)                                                                          |                                 267 |
| `explain.ts` (`DiagnosticExplainer`)                                                                                       |                                 202 |
| `annotations.ts` (`AnnotationResolver`)                                                                                    |                                 589 |
| `nominal.ts` (`NominalResolver`)                                                                                           |                               1,217 |
| `effects.ts` (`EffectAndThrowChecker`)                                                                                     |                                 534 |
| `places.ts` (`PlaceEnvironment`)                                                                                           |                                 571 |
| `literals.ts` (`IntegerLiterals`)                                                                                          |                                  94 |
| `visit/context.ts`, `visit/let.ts`, `visit/try.ts`, `visit/update.ts`, `visit/case.ts`, `visit/lambda.ts`, `visit/call.ts` | 173, 241, 189, 202, 560, 842, 1,072 |

The dependency rules these modules follow are enforced by `test/infer-layout.test.ts`.

The method list below is the audit-time picture of the class; most of these now live in
the modules above:

- type inference, scheme instantiation, row/union/record solving;

- type inference, scheme instantiation, row/union/record solving;
- ownership and borrow state (`get`, `put`, `consume`, `vacate`, `vacated`,
  `movable`, `restoreCase`, `forget`, `inScope`, `hold`);
- effects and throws (`performsEnd`, `includeEnd`, `throwPoint`, `newHandler`,
  `forbidThrow`, `resolveHazards`, `requireNoThrows`);
- declaration and signature conversion (`annotation`, `parameterAnnotation`,
  `valueAnnotation`, `resultType`, `arrowEffects`, `effectSet`);
- nominal/record/union resolution and record defaults;
- numeric literal typing (`numberLiteral`);
- diagnostic explanation and suggestion text (`meant`, `armReason`,
  `explainBranchStates`, `describe`, `mismatch`).

A single class can be used from many entry points, but it cannot be replaced or
tested by concern. In particular, diagnostic wording changes are made in the same
file as ownership semantics, and a change to effect-row logic touches the same
state as type inference.

**Proposed seams** (incremental, no big-bang rewrite):

- Keep `Inferencer` as a coordinator but move independent concerns behind small
  context interfaces and modules:
    - `PlaceEnvironment` / `OwnershipState`: binding/place state, read/write/consume,
      borrow and restoration checks. It owns the `Binding`, `RawState` and `WeakMap`
      state currently spread across `Inferencer`.
    - `EffectAndThrowChecker`: effect-row and throw-row operations and `Throws`.
    - `AnnotationResolver`: converting declared `Type`/`Decl` syntax to solver types.
    - `NominalResolver`: nominal definitions, record defaults, constructor lookup.
    - `DiagnosticExplainer`: turning solver/type failures into user-facing messages;
      it should consume a plain failure object, not reach into inference internals.
- Split the expression visitor into methods grouped by AST kind, with the
  `Inferencer` retaining only orchestration and shared solver state. The existing
  `ElaborationBuilder` and `Elaborated` types can remain the contract between these
  pieces and later phases.

### 3.2 `check.ts` mixes checking with lowering and verification

`src/frontend/check.ts` (1,494 lines) contains:

- `Checker` state and grouping/recovery (`checkGroup`, `recoverGroup`, `fork`),
  which legitimately belongs to checking;
- `lower` (`:1121`) calling legacy `linearToExpr`, `desugarRecords`, etc.;
- `lowerTyped` (`:1160`) calling `lowerTypedUnit` and `verifyTypedProgram`;
- `checkFile` and `checkTypedFile` (`:1347`, `:1372`), two public entry points with
  different output contracts;
- imports of `verifyElaboration` (`:44`) from `backend/verify-elaboration.ts`.

The checker should return checked elaborations and interfaces only. Put
`checkTypedFile`/`lowerTyped` in an orchestration module (for example
`src/compile/check-and-lower.ts`) and let the checker accept an optional
validation hook if it must assert elaboration invariants. Move
`verify-elaboration.ts` next to the elaboration contract (or into `core/`) rather
than under `backend/`.

### 3.3 Two parallel checking pipelines

Single-file checking and module checking are separate implementations:

- `frontend.ts` has private `analyze` (line 943) built around `Checker`, and
  `checkSourceWithItems` branches on `hasProgramHost` (lines 97, 368) to call
  `analyzeProgram` instead.
- `module-check.ts` has `analyzeProgram` (line 62) which loops over units and calls
  `analyzeUnit` (which wraps the private `analyze`), plus its own `checkProgramTests`
  (line 1053).
- `frontend.ts:checkTests` (line 574) branches again (`:578`) to
  `checkProgramTests`; the local test/rejection/lowering loop below it overlaps with
  the module version.
- Options and even exception wrapping are forwarded through `ModuleGraphOptions` →
  `analyzeUnit` → `analyze`/`Checker`; the same list of fields
  (`serviceBindings`, `platformSelection`, `effectAliases`, `platformSelected`,
  `typeErrors`, ...) appears in several option types.

Even where behavior is kept aligned today, this is two places to implement every
language change. The module path also returns `items: []` for single-file `checkSource`
when a host option is present, so callers get different summaries depending on which
path ran.

**Proposal: one graph-first pipeline.**

- Represent a single source as a one-unit module graph (`SourceGraph` with one
  unit), owned by the module layer. `checkSource` becomes a thin adapter that builds
  that graph and calls the same `analyzeProgram` path; platform-less callers can use
  a minimal in-memory host.
- Make unit checking a pure function of a `ModuleUnit`, imported interfaces, and a
  narrow `CheckOptions` object. `analyzeProgram` owns graph ordering, interface
  publication and diagnostics.
- Return one `CheckedProgram` shape from both paths, with items/provenance as
  optional derived views rather than divergent return types.
- Remove the duplicated single-file `analyze`/test loops once both paths share the
  graph implementation. The `hasProgramHost` branch and its "items are absent when
  a host is used" special case should disappear.

### 3.4 Options bags and ambient configuration

`ModuleGraphOptions` (`src/modules.ts:52`) is a 20+ field object that combines:

- graph loading (`host`, `sourceRoot`, `resolveImport`, `additionalSources`,
  `rootImports`, `validateHeaders`);
- checking (`mode`, `ints`, `typeErrors`, `published`, `onTypeErrors`);
- platform authority (`platformSelection`, `serviceBindings`, `platformSelected`,
  `authorizeHosted`, `effectAliases`);
- checking integration (`moduleInterfaces`, `itemCache`, `implicitMain`).

It is passed through almost unchanged into `frontend.ts:analyzeUnit` and
`module-check.ts`, and similarly shaped lists appear in `PlatformProjectInput`
(`platform.ts:814`) and `PlatformProjectRequest` (`platform-project.ts:87`).
`item-cache.ts:optionsFingerprint` then hashes selected fields of this bag, so the
cache layer must know every option that can affect checking.

**Proposal:** split into phase-owned option types and pass only what each phase
needs:

```ts
type GraphOptions = {
    host: ModuleHost;
    sourceRoot?: string;
    resolveImport?: (request: ImportRequest) => SourceUnit | undefined;
    additionalSources?: readonly SourceUnit[];
    rootImports?: readonly RootImport[];
};

type CheckOptions = {
    mode?: Mode;
    ints?: 'default' | 'exact';
    typeErrors?: TypeErrorMode;
    published?: boolean;
    onTypeErrors?: (error: CompileError) => void;
};

type PlatformAuthority = {
    selection: ResolvedPlatformSelection;
    serviceBindings?: CompilerServiceBindings;
    effectAliases?: ReadonlyMap<string, string>;
};
```

`PlatformAuthority` is explicit and immutable; it is not mixed into graph-loading
options. `optionsFingerprint` takes `CheckOptions` plus the serialized authority and
policy, not the whole graph options object. The implicit-main fields belong to the
retiring implicit-main plan ([`retire-implicit-main.md`](../plans/retire-implicit-main.md)),
not to the permanent graph API.

### 3.5 Post-checking adapters in `frontend/`

`erase-unions.ts` (460 lines), `erase-records.ts` (339), `type-aliases.ts` (36),
`error-types.ts` (24) and `frontend/pattern-coverage.ts` are used by typed IR,
optimization, specialization, representations, concrete IR and boundary code. Only
`frontend/check.ts`/`infer.ts`/`elaborated.ts` are actually the checker.

Move erasure/normalization adapters into a `lowering/` or `ir-prep/` layer that both
typed IR and specialization consume. Convenient side effects:

- `erase-unions.ts` stops being part of a frontend/typed-IR cycle.
- `schema-derive.ts` can import `compareCodePoints` from a neutral text util instead
  of `boundary/fingerprint.ts`.
- `frontend/types.ts` and `elaborated.ts` can become a shared semantic type package
  (or `core/semantic.ts` plus a checker-owned builder), decoupling typed IR and
  boundary from checker implementation.

### 3.6 Builtins cycle

Break the `builtins.ts` ↔ `infer.ts` ↔ `builtin-modules.ts` cycle by moving the
pure `constructorKey` helper and `movedBuiltinNames` data into a neutral identity/
builtin table module. The inference-dependent parts of `builtin-modules` should not
be required to know about the `Inferencer`.

---

## 4. Caching and incremental compilation

### 4.1 The cache landscape

| Module                                                       | Lines | Responsibility                                                                              |
| ------------------------------------------------------------ | ----: | ------------------------------------------------------------------------------------------- |
| `src/item-cache.ts`                                          |   545 | Checked groups, options fingerprint, `UnitItems` driver; owns `UnitIRCache` and `EmitCache` |
| `src/unit-cache.ts`                                          |   283 | Lowered and optimized units; import-read tracking; imports `lower-typed`                    |
| `src/emit-cache.ts`                                          |   234 | Emitted text/binary per optimized program                                                   |
| `src/build-cache.ts`                                         |   631 | External compiler/toolchain outputs                                                         |
| `src/item-codec.ts`                                          |   296 | Versioned JSON-like codec for checked items                                                 |
| `src/item-layout.ts`                                         |   149 | Rebases source offsets when restoring cached items                                          |
| `src/item-store.ts`                                          |   227 | Directory backing store                                                                     |
| `src/persistent-items.ts`                                    |   422 | IndexedDB and tiered backing stores                                                         |
| `src/prebuilt-items.ts`                                      |   169 | Read-only prebuilt chunks                                                                   |
| `src/hot/fingerprint.ts`                                     |   387 | Interface/function fingerprints reused by caches and hot reload                             |
| `src/boundary/assemble/cache.ts` + `boundary/fingerprint.ts` |   483 | Assembly/artifact cache keys and policy                                                     |
| `src/boundary/assemble/artifact.ts` + `manifest.ts`          | 1,117 | Content-addressed artifact manifest/materialization                                         |

Some separation is intentional and good: item checks, IR lowering, target emission,
external builds, and artifact staging have different invalidation domains. The debt
is that the cache implementation knows the internals of the phases and is threaded
through their option bags.

### 4.2 Cache concerns embedded in phase code

Evidence:

- `ModuleGraphOptions.itemCache` is part of the public graph options, so every
  platform/project entry point carries a cache (`modules.ts:62`, `platform.ts:54`,
  `default-platform.ts:21`, `platform-project.ts:44`).
- `module-check.ts:32` imports `optionsFingerprint`, `unitSalt`, and `ItemChecking`
  directly. Around lines 95–160 and 476–535, `analyzeProgram` computes published
  hashes, handles unkeyable units, builds an `external` lookup, and constructs
  `ItemChecking` inline. Around line 776 it tells the cache about derived
  definitions. Checking and cache bookkeeping are interleaved in one function.
- `frontend.ts:1317` constructs `UnitItems` and passes `itemChecking` into the
  private `analyze`; `analyzeUnit` documents `itemChecking` and returns wrapped
  definitions.
- `item-cache.ts:222` (`withoutCounters`) walks frontend semantic structures by
  hard-coded field names (`effects`, `quantified`, `heldAcrossThrow`, `includes`,
  `vars`) to normalize IDs. `item-codec.ts` encodes `AnalysisDefinition`; the cache
  package therefore owns a second understanding of checker data shapes.
- `unit-cache.ts` imports `lowerTypedUnit`/`unitOrigins` and is imported by
  `optimized-ir/optimize.ts` and `item-cache.ts`; the phase module knows the cache
  type, and the cache module knows the phase implementation.
- `backends/ts/lower.ts` imports `EmitCache`/`EmitKind`; `compiler-core.ts` threads
  `emitCache` through `CompileOptions`; `hot/ts-runtime.ts`, `web/repl.worker.ts`,
  and `web/wasm-program.ts` also wire caches into their calls.

Cache correctness is semantic correctness here: a wrong hit can change a program's
type or behavior, not just its speed. The code acknowledges this explicitly in
comments (`optionsFingerprint` exists because of the `demo-net` platform bug).

### 4.3 Proposal: phase-owned memoization behind narrow interfaces

Define generic storage/key interfaces once and let each phase own its key and
serialization:

```ts
interface CacheStore {
    get(key: string): Uint8Array | undefined;
    set(key: string, value: Uint8Array): void;
}

interface Memo<Input, Output> {
    get(input: Input): Output | undefined;
    put(input: Input, output: Output): void;
}
```

Then provide phase-owned wrappers/decorators:

- `CheckMemo`: keys over normalized item group + external interface hashes + a
  serialized `CheckOptions` + compiler version; checks a group by asking the
  checker or restoring `CheckedUnit`. Its codec belongs to the check layer. It is
  created by the host/caller and attached at the `CheckerSession`/`analyzeProgram`
  boundary, not inside `GraphOptions`.
- `TypedLoweringMemo`: keys a unit by its elaboration and the import reads it made
  (the existing `ImportIndex` logic is good and should stay, just move it behind the
  lowering boundary); the unit cache should take a `lowerUnit` callback or use a
  phase interface rather than importing `lowerTypedUnit` directly.
- `OptimizationMemo`: keys optimized units by lowered unit + optimizer version.
- `EmitMemo`: already generic (`EmitKind<T>`); keep it and pass it to a backend
  emitter as an optional decorator, not as part of core compile options.
- `BuildCache` and `BoundaryArtifactCache`: separate host/toolchain concerns, can
  keep their own keys. They should not share `ItemBacking` terminology that implies
  checked-item semantics.

`ItemCache` becomes a composition object: it holds stores and memos, but the
`Checker`, `GraphOptions`, and `lowerTypedProgram` no longer mention
`ItemCache`. `ItemBacking` remains useful as a byte store adapter behind the
directory/IndexedDB/prebuilt tiers.

Existing cache tests should remain, but they should test each memo through its
phase interface rather than through `Checker` internals.

---

## 5. Backends and boundary

### 5.1 C and Go are still parallel lowerers

Measurements:

- `src/backends/c/lower.ts`: 6,139 lines; `src/backends/go/lower.ts`: 5,742 lines.
- Shared target support modules are similarly parallel: `tail-calls.ts` (159 each),
  `build.ts` (165 vs 159), `strings.ts` (353 vs 120), `syntax.ts` (137 vs 143),
  `names.ts` (49 vs 95), `storage.ts` (19 vs 20), `emit.ts` (8 vs 7).
- The two lowerers share 62 of the C lowerer's 117 nested helper names and 62 of
  Go's 98. Examples with same structure but different spelling: `vectorAt`,
  `vectorHelper`, `equalValues`, `sumWriteBack`, `wireHelper`, `rewrap`, `onlyCase`.
- `src/backends/go/strings.ts:3` imported `utf8` from `../c/strings.ts`; since step 4 it
  comes from `backend/text.ts`.

This is partially addressed by
[`docs/done/shared-backend-core.md`](../done/shared-backend-core.md) ("steps 1–4
implemented, follow-up slices in progress"). That plan already extracted the
imperative expression/statement tree, locals, writeback, naming, tag names and
structural reachability. The audit confirms the remaining debt and adds two
concrete requests:

1. Put shared text helpers (`utf8`, escape tables, string literals) in a neutral
   module such as `backend/text.ts`; remove the Go → C import immediately.
2. Finish shared structural references for Go (some function/import/type mentions
   are still lexed from printed text) and carry explicit ownership effects before
   porting demand-driven materialization/partial aggregates to C, as the plan says.

### 5.2 Boundary knows every backend

`src/boundary/emit/source.ts` imports `lowerC`/`printC`, `lowerGo`/`printGo`, and
`lowerTs`/reference helpers, then switches on profile. `src/boundary/emit/index.ts`
imports TS build/runtime generation and Wasm loader/bridge/emitter directly.
`emit/plan.ts` imports `optimized-ir`, `concrete-ir/lower-concrete`, and Wasm
bridge.

Boundary is supposed to own the target-neutral contract: validation, wire graph,
marshalling plans, assignment of hosted operations, and assembly recipes. Generating
target source and wiring target build tools is target behavior. Today adding a
backend requires touching `boundary/emit/*` and `boundary/assemble/*`, and boundary
cannot be tested without compiling the target modules.

**Proposed interface:**

```ts
// target-neutral boundary
interface BoundaryTarget {
    readonly id: string;
    readonly profiles: readonly BoundaryProfile[];
    /** Produce target source/bindings for a validated boundary. */
    emitSource(boundary: ValidatedBoundary, option: EmitOption): EmittedSource;
    /** Optional target-owned assembly recipe or toolchain requirements. */
    assemblyRecipe?(boundary: ValidatedBoundary, option: EmitOption): AssemblyRecipe;
}

interface BoundaryEmitter {
    emit(boundary: ValidatedBoundary, targets: BoundaryTargetRegistry, option: EmitOption): EmittedBoundary;
}
```

Each backend exports a `BoundaryTarget` from its own directory (for example
`src/backends/c/boundary.ts`, replacing the target branches in
`boundary/emit/source.ts` and target pieces of `assemble/toolchain.ts`). Boundary
receives the registry or a selected target implementation; it does not import the
lowerers. The TypeScript reference ABI has target-specific runtime text and can
remain a `BoundaryTarget` too. Keep `boundary/validate.ts`, `bindings.ts`,
`transfer.ts`, `types.ts`, and `wire-graph.ts` independent of backends where
possible; `types.ts` currently only uses shared type aliases and target config,
which can be narrowed to a `BoundaryProfile`/`TargetConfig` contract.

### 5.3 Runtime semantics duplication

Every target reimplements parts of the runtime contract:

- `eval-typed.ts` (reference), `backends/ts/runtime.ts`, `backends/js/runtime.ts`,
  `backends/c/strings.ts` + `numbers.ts`, `backends/go/strings.ts` + `words.ts`,
  and `backends/wasm/runtime.ts` all implement scalar/string/vector behavior.
- C and Go both hand-write ECMAScript `Number::toString` layout
  (`backends/c/strings.ts:212`, `backends/go/strings.ts:27`); C and Go both define
  `string_same`, vector bounds checks, equality helpers and printing.
- `runtime-imports.ts`, `native-semantics.ts`, `reporting.ts`, and
  `runtime-values.ts` centralize some tables and contracts, but the executable
  helpers remain per target. C/Go include many runtime helpers inline in the
  lowerers rather than declaring them in a shared runtime spec.

This duplication is partly inherent to targeting different languages/runtimes, but
the specification of each helper is not extracted. **Proposal:** define a declarative
runtime-semantics table for shared operations (name, arity/types, ownership/error
behavior, display/formatting rules, and test vectors). Targets still emit
target-specific code, but generated helper stubs, dispatch tables and tests derive
from the same spec. At minimum, move shared pure helpers (UTF-8 encoding, source
escapes, number formatting test cases) to neutral modules and add a conformance
matrix for the helpers that must match the reference evaluator.

### 5.4 Good parts to preserve

- The IR-specific verifiers are valuable: `typed-ir/verify-ir.ts`,
  `representations/verify-representations.ts`, `concrete-ir/verify-concrete.ts`,
  `linear-ir/verify-linear.ts`, `optimized-ir/verify.ts`. Do not merge them; ensure
  their entry points are invoked by a pipeline/verification facade rather than by
  scattered conditional calls in lowering code (currently `verification.ts` exposes
  an environment-controlled `verifyIR` and lowering modules call verifiers directly).
- `backend/imperative/` is the right direction for C/Go sharing. Continue moving
  behavioral decisions there, leaving printers/target capabilities thin.
- The boundary's typed validation and marshalling plan are good; keep target
  emission out of it.

---

## 6. Platform, modules, and linking

### 6.1 `platform.ts` mixes several responsibilities

`src/platform.ts` (1,420 lines) contains:

- JSON config parsing and duplicate-key rejection (`loadPlatformConfig` at :247);
- adapter selection and profile checks (`selectPlatformAdapter` :403);
- module option construction (`platformModuleOptions` :443);
- uncaught-main error analysis and re-checking (`uncaughtMain` :563);
- platform application checking (`checkPlatformApplication` :636);
- text insertion/header helpers (`importInsertionPoint`, `headerItems`);
- project preparation (`preparePlatformProject` :848), which links imports, builds
  root source, invokes the check pipeline, and handles generated start offsets.

`platform-project.ts` (595 lines) adds schema artifact files, fingerprints, assembly
file derivation, project preparation, target resolution, emission, building, and
running. `platform.ts` and `platform-project.ts` share responsibility for turning
source + platform package + config into a checked/linked application. The boundary
between "toolchain-free coordinator" and "Node filesystem/toolchain driver" is
blurry: `platform.ts` already imports `schema-js`, `validateBoundary`,
`typed-ir/verify-ir`, `module-check`, and boundary types, while `platform-project.ts`
does mostly orchestration.

### 6.2 Requirement checking by textual probes

`checkPlatformApplication` (`platform.ts:636`) checks a platform's `requires` by
appending synthetic declarations to the root and calling `analyzeProgram` again for
each value requirement (`compare`). It then filters diagnostics by source span
(`inProbe`) and handles an implicit-main fallback that reloads the module graph and
rechecks. `uncaughtMain` performs another permissive check when the strict check
fails.

Consequences:

- One check can run the whole module graph several times (once normally, once per
  requirement, plus fallback passes).
- Requirement errors are identified by text offsets and source appending rather than
  by a type-compatibility query.
- It couples platform checking to implicit-main offsets (`implicitMain.linkStart`,
  `generatedStart`) and to the exact `analyzeProgram` options/fingerprint behavior.

**Proposal:** check platform requirements against the checked root scope/interfaces
using an explicit compatibility operation:

```ts
interface PlatformRequirementChecker {
    check(
        checked: CheckedProgram,
        platform: LocalPlatform,
        locator: SourceLocator,
    ): readonly Diagnostic[];
}
```

For each requirement, compare the published `Scheme`/type against the required
signature with the same unification/compatibility code the checker already uses, but
without synthesizing source. That removes re-checks, `generatedStart` offset logic
(for platform checks generally), and fragile text filtering. The retired implicit-main
work can then remove the remaining entry-shaping special cases.

### 6.3 Proposed platform interfaces

Split along the natural boundaries:

```ts
interface PlatformManifest {
    load(contract: SourceUnit, config: SourceUnit): LocalPlatform;
    selectAdapter(platform: LocalPlatform, request: AdapterRequest): PlatformAdapter;
}

interface PlatformLinker {
    link(application: SourceUnit, platform: LocalPlatform, imports: readonly string[]): LinkedSource;
}

interface PlatformChecker {
    check(linked: LinkedSource, platform: LocalPlatform, options: CheckOptions): CheckedProgram;
}

interface PlatformProjectAssembler {
    prepare(request: PlatformProjectRequest): PreparedProject;
    emit(project: PreparedProject): EmittedProject;
    build(project: PreparedProject, options: BuildOptions): BuildResult;
    run(project: PreparedProject, options: RunOptions): RunResult;
}
```

Keep the Node/filesystem and toolchain adapters in `platform-project.ts` (or a
`platform/node.ts`); keep browser/playground host selection in `browser-platform*.ts`.
`preparePlatformProject` should orchestrate these interfaces rather than own
schema/boundary/config details itself. The `GraphOptions` split from section
3.4 is a prerequisite so platform code is not forwarding a 20-field bag blindly.

### 6.4 Implicit main

`src/implicit-main.ts` (98 lines) and the `implicitMain` fields threaded through
`modules.ts`, `platform.ts`, `default-platform.ts`, and `document-cells.ts` are
already the subject of [`retire-implicit-main.md`](../plans/retire-implicit-main.md).
Do not duplicate that work here; sequence it before or alongside the platform
refactor so the platform checker does not need to preserve offset/`generatedStart`
hacks.

---

## 7. Runtime, REPL, hot reload, and playground

### 7.1 The reference evaluator imports target and hot-reload internals

`src/eval-typed.ts` is the behavioral reference, yet it imports:

- `LaminarThrow` from `src/backends/ts/runtime.ts` (`:50`);
- `DefinitionTable` from `src/hot/table.ts` (`:51`);
- `programDefinitionFingerprints`/related helpers from `src/hot/fingerprint.ts`
  (`:57`).

So the evaluator cannot be understood or bundled without the TS backend runtime and
hot-reload internals. `DefinitionTable` is also the runtime's live definition table
for hot swapping; it is arguably core runtime state (`hot/table.ts`), not a feature
of the browser hot UI. Fingerprint code is used by `module-check.ts`, `item-cache.ts`,
`hot`, `eval-typed.ts`, and `backends/ts/lower.ts`.

**Proposal:**

- Move shared value/error vocabulary (`LaminarThrow`, `LaminarTrap` if shared,
  thrown payload representation, definition table type) to a neutral
  `runtime/` or `core/runtime-values.ts` module. The TS backend and reference
  evaluator can both import it; no evaluator → backend edge.
- Move `hot/fingerprint.ts` to a shared `identity`/`fingerprint` module (it is not
  hot-specific). Keep only actual hot-session state/fingerprinting in `hot/`.
- `hot/table.ts` becomes `runtime/definition-table.ts` if the evaluator needs it at
  runtime; the hot session consumes it like any other runtime service.

### 7.2 Hot CLI depends on the playground and examples

`src/hot/cli-runner.ts:16-26` imports:

- `checkPlaygroundSource`, `playgroundPromptChecker` from `@/web/platform.ts`;
- `playgroundRoot`, `registerPlaygroundFiles` from `@/web/bundled-platforms.ts`;
- `demoIoOperations`, `textGameOperations` and platform IDs from
  `@/examples/platforms/.../host/browser/host.ts`.

This is a real layering inversion: the CLI/hot core depends on the browser app,
generated playground bundles, and example platform host implementations. It also
means the CLI hot path is coupled to browser host modules (`browser-host-adapter.ts`)
even when running in a terminal. Move the reusable checking/platform-host code into
a core module (for example `platform/default-hosts.ts` or `host/runtime-services.ts`)
and have both `web/` and `src/hot/cli-runner.ts` depend on it. Example-specific
hosts belong in `examples/` and should be injected by the entry point, not imported
by `src/hot`.

### 7.3 Web drivers and sessions

- `web/repl-driver.ts` (624 lines) and `web/hot-driver.ts` (826) both own worker
  startup/termination, output streaming, suspension/timer handling, platform
  snapshot/reducer wiring, and stop/timeout behavior. `HotDriver` imports types and
  helpers from `ReplDriver`, then duplicates much of its lifecycle. Extract a shared
  worker-run controller for output buffering, request/response tracking, suspension
  replies, and cancellation; keep each driver for protocol-specific behavior.
- `web/repl-session.ts` is 1,818 lines in the UI package and owns document revisions,
  proposal/reload state, ledger handling, transcript bounds, and prompt execution.
  It coordinates two drivers and has its own logic for reload/cell reconciliation
  that overlaps with `src/document-cells.ts`, `src/repl.ts`, and `src/hot/session.ts`.
  Move the transport-independent state machine into a core/client-session module
  (testable without React/Worker) and keep `web/repl-session.ts` as the view-model
  adapter. The recent `repl-improvements` and `repl-feedback` work already moves in
  this direction; finish the consolidation instead of adding a third path.
- `web/checker.worker.ts`, `web/repl.worker.ts`, and `web/hot.worker.ts` share
  checking/run code through `web/platform.ts` and `web/checked-run.ts`. The protocol
  split (a checker worker plus per-operation REPL and hot workers) is reasonable,
  but platform checking and browser-host creation should come from core interfaces,
  not worker-specific copies.

### 7.4 Proposed runtime/host interfaces

```ts
interface RuntimeHost {
    // current HostRequest/reply protocol, plus foreign operations
    foreign?: ReadonlyMap<string, ForeignOperation>;
    stdout?: (text: string) => void;
}

interface LiveSession {
    advance(): HotStep;
    poll(): void;
    // swap-check/apply/eval/reply/status...
}

interface WorkerRunDriver {
    run(request: Request, options: RunOptions): Promise<RunResult>;
    stop(reason: 'user' | 'timeout' | 'reset'): void;
}
```

Both the reference and TS hot engines already implement `HotSession`; keep and
formalize that interface, and place shared table/fingerprint/throw types in core
runtime modules. Browser and Node hosts implement the same `RuntimeHost`/foreign
operation contract; the browser adapter plan (`browser-host-plan.ts`), interpreter,
and generated standalone adapter are good models.

---

## 8. Schema and cross-IR duplication

### 8.1 Schema code is large and duplicated

Four modules implement schema support:

- `src/frontend/schema-derive.ts` (1,502 lines): derive shapes from checked types and
  generate Laminar encode/decode code (`descriptorOf`, `decodeValue`, `encodeValue`,
  `decodeUnion`, ...).
- `src/frontend/schema-library.ts` (1,171): the embedded `/laminar/Schema.lm`
  library source.
- `src/schema-shapes.ts` (229): checked shape types, fingerprints, versioning.
- `src/schema-js.ts` (1,024): generate a standalone JS descriptor/runtime with
  another `__decode`/`__encodeValue` implementation (`JsShape`, `runtimeSource`).

The external artifact's decoder/encoder and the generated Laminar codec are
independent implementations of the same rules (defaults, unions, lists, integer
ranges, recursion depth, transport limits). `schema-derive.ts` has its own shape
types/descriptor generation, and `schema-js.ts` converts shapes again. This is a
large semantic surface for one feature.

**Proposal:** make one canonical schema spec/IR (the existing `SchemaShape` is a
reasonable base, possibly split into a public `SchemaSpec` and checked-shape
metadata) and generate both targets from it. Factor mapping/validation rules into a
single target-neutral planner (e.g. a list of checks/conversions over shape nodes)
that emitters consume, rather than writing the rules twice in each output language.
At minimum, derive both codecs from the same descriptor table and add a differential
conformance suite generated from one fixture list. `schema-library.ts` should be
the single in-language runtime library called by generated code, not a second
half-copy of logic.

### 8.2 Throws, effects, and provenance are represented at every layer

Effect/throw metadata exists in:

- frontend inference and elaboration: `effects.ts`, `throws.ts`,
  `effect-sightings.ts`, `throw-provenance.ts`, `unwind.ts`, `ir-unwind.ts`,
  `frontend/elaborated.ts` (`SemanticEffects`, `EffectEntry`), `linear-ir/throws-rows.ts`;
- optimized IR: `optimized-ir/errors.ts`, `provenance.ts`;
- concrete/representation verification: `concrete-ir/verify-concrete.ts`,
  `representations/verify-representations.ts`;
- per-target lowering: `optimized-ir/errors.ts` imported by C/Go/TS/Wasm, reporting
  descriptors in `reporting.ts`, `native-semantics.ts`, `runtime-imports.ts`;
- hot/repl: `hot/fingerprint.ts` includes interface fingerprints over schemes and
  effects.

Some of this is required: each IR needs its own normalized representation and
verifier. The debt is the lack of a shared "effect/throw contract" vocabulary and
the number of parallel traversals (`mapType`, `mapFlow`, `mapEffects`, `mapSemantic`,
`mapSemanticFlow`, plus verifier-local walks). Propose:

- Define shared semantic effect/throw descriptors in `core` (not inside
  `frontend/elaborated.ts`), with explicit conversion functions between IR layers.
- Extract generic traversal/visitor utilities (`map`/`fold` over semantic types and
  IR nodes) instead of each verifier/transformer writing its own walk.
- Keep per-IR verifiers, but call them through one `verifyPhase` helper in the
  pipeline rather than conditionally inside each lowering function.

### 8.3 Same-name and same-concept helpers across targets

`reporting.ts`, `native-semantics.ts`, `runtime-imports.ts`, and `runtime-values.ts`
are the right attempt to centralize semantics, but their data and the target
helpers still drift. Add a table-driven conformance suite over the shared native
names and reporting/display rules; make target runtime code generators consume the
same descriptors. This is the runtime counterpart to the schema spec.

---

## 9. Tests and tooling layout

- The test tree is larger than `src/`: about 376 test files and 139,000 lines,
  with 210 `.ts` files directly in `test/` (198 `.test.ts` at the root). It does not
  mirror the subsystem layout except for a few directories (`backend/`, `boundary/`,
  `c/`, `go/`, `ts/`, `wasm/`, `platforms/`).
- `test/backend/backends.ts` is imported by about 50 test files and centralizes
  compilation/execution helpers for all targets; it imports compiler internals plus
  target build helpers. Over time this makes test infrastructure another hub.
- `test/changed.ts` contains a hand-maintained file-to-test map for change-aware
  selection. Moving/renaming compiler files requires updating it; the map is
  already a form of implicit coupling.
- Several legacy tests pin old implementations (`test/backend/legacy-reference.ts`,
  `test/legacy-lens-cleanup.test.ts`, `test/example.ts`, `test/lens.ts`, etc.).
  Keeping old production modules to satisfy them is backwards compatibility by
  another name and should not drive decisions.

**Recommendations:**

1. When deleting legacy pipelines, delete or port their tests; do not leave
   test-only production modules.
2. Move test support code (`fixture.ts`, `item-interfaces.ts`, `legacy-reference`
   dependencies) under `test/support/` and keep `src/` importable by production only.
3. Group tests by subsystem (`test/check/`, `test/typed-ir/`, etc.) and keep
   integration/corpus tests in clearly named top-level files. This is secondary to
   the compiler layering work, but it makes ownership visible.
4. Reduce the manual `changed.ts` map where `bun test --changed` plus file-read
   declarations can cover it; keep only the genuinely non-import dependencies.

---

## 10. Target architecture, interfaces, and sequencing

### 10.1 Proposed logical layers

Directories can be chosen later; the arrows are the contract.

```text
                         core/  (source, diagnostics, errors, semantic types,
                          |      scalars, stable hash, shared runtime values)
          +---------------+----------------+------------------+
          v                                v                  v
      syntax/                          runtime/            boundary/
    (parser + AST)                   (reference eval,      (validation, wire graph,
          |                           definition table,      plans, recipes, no
          v                           shared values)         target imports)
       check/  ------------------------+                  |
    (infer/check/elaborate)             |                  |
          |                             |                  |
          v                             |                  |
    lowering/ (erasure, specialization, representations)   |
          |                             |                  |
          v                             |                  |
      typed-ir/ ------------------------+------------------+
          |                                                  |
          v                                                  |
    optimized-ir/                                            |
          |                                                  |
          v                                                  |
    concrete-ir/                                             |
          |                                                  |
          v                                                  v
     backends/ (c, go, ts, wasm, js)  <--- BackendEmitter --- boundary
          ^
          |
      platform/ --> host adapters (node filesystem, browser, CLI)
          ^
          |
      facades: compiler-core.ts, compiler.ts, cli/, web/

Cache/ sits beside phases as decorators/memos; it must not be imported by a phase
except through a phase-owned interface. Tests and examples are outside the product
dependency graph.
```

### 10.2 Dependency rules to enforce

1. `core/` imports only `core/` (and external libraries).
2. `check/` imports `core/`, `syntax/`, and checker-owned modules. It does not
   import typed/optimized/concrete IR, backends, boundary, platform, or caches.
3. `typed-ir/` imports `core/`, `syntax/` data needed by the elaboration contract,
   and `lowering/`; it does not import backend/platform/UI modules.
4. `optimized-ir/` imports typed IR + `core/`; `concrete-ir/` imports optimized +
   typed/representation contracts.
5. `backends/` imports IR/core contracts and its own modules; a backend may import
   shared `backend/` machinery but not another target's module except through a
   shared contract.
6. `boundary/` imports `core/`, IR contracts (types/plans only), and receives
   `BoundaryTarget` implementations; no imports of `backends/*` or toolchain
   drivers.
7. `platform/` imports graph/check/lowering/boundary services; it may depend on
   target descriptions but not on target implementation internals.
8. `runtime/` imports `core/`, typed IR contracts, and host protocols; reference
   evaluator does not import target runtimes or hot-session implementation state.
9. `hot/` imports runtime/repl/check contracts and may be imported by `web/` and
   `cli/`; `src/` must not import `web/` or `examples/`.
10. `src/` production code never imports `test/`.
11. No cache module is imported by a phase implementation; a phase exposes a
    memoizable interface and a cache decorator composes it from outside.

### 10.3 Interface sketches

These are contracts, not prescriptions for every method name.

**Errors/diagnostics (core)**

```ts
// core/diagnostics.ts
export type CompileStage = ...
export interface Diagnostic { ... }
export class CompileError extends Error { ... }
export class BackendDiagnostic extends Error { ... }
```

Move `CompileError` out of `frontend.ts` and `BackendDiagnostic` out of
`backend/target.ts`. `modules.ts` no longer imports `frontend.ts` just to throw;
`frontend/erase-records.ts` no longer imports the backend target.

**Checked program contract**

```ts
// check/contract.ts
export type CheckedUnit = {
    source: SourceUnit;
    definitions: readonly AnalysisDefinition[];
    interface: CheckedInterface;
    diagnostics: readonly Diagnostic[];
};

export type CheckedProgram = {
    graph: ModuleGraph;
    units: ReadonlyMap<string, CheckedUnit>;
    root: CheckedUnit;
};
```

`analyzeProgram` produces this; lowering consumes it; boundary/platform inspect it.
`AnalyzeOptions` contains only check options (not cache/platform-link options).

**Checker session**

```ts
interface CheckerSession {
    checkUnit(
        unit: ModuleUnit,
        imported: ModuleInterfaces,
        options: CheckOptions,
    ): CheckedUnit;
}

interface CheckMemo {
    get(key: CheckKey): CheckedUnit | undefined;
    put(key: CheckKey, value: CheckedUnit): void;
}
```

The memo decorator lives outside the checker. `GraphOptions.itemCache` and
`ItemChecking` disappear from the checker API.

**Pipeline/backends**

```ts
interface TypedLowerer {
    lower(checked: CheckedProgram, imported: ImportTable): TypedProgram;
}
interface Optimizer {
    optimize(program: TypedProgram, options: OptimizationOptions): OptimizedProgram;
}
interface Concretizer {
    lower(program: OptimizedProgram, target: TargetConfig): ConcreteProgram;
}
interface BackendEmitter {
    readonly id: string;
    readonly target: TargetConfig;
    emitTyped?(program: TypedProgram, options: EmitOptions): EmittedUnit;
    emitConcrete?(program: ConcreteProgram, options: EmitOptions): EmittedUnit;
    boundary?: BoundaryTarget;
}
```

`compiler-core.ts` and the CLI select emitters from a registry instead of importing
all backend modules directly. `boundary` receives `BackendEmitter.boundary` for the
selected target rather than switching on profile.

**Cache**

```ts
interface ByteStore {
    get(key: string): Uint8Array | undefined;
    set(key: string, value: Uint8Array): void;
}
interface PhaseMemo<Input, Output> {
    load(input: Input): Output | undefined;
    save(input: Input, output: Output): void;
}
```

Phase-owned codecs (`Codec<T>`) serialize phase outputs; `store` implementations
(directory, IndexedDB, prebuilt, memory) know only bytes and keys. The existing
`ItemBacking` can be the first `ByteStore` adapter.

**Platform**

```ts
interface PlatformManifestReader { load(contract: SourceUnit, config: SourceUnit): LocalPlatform }
interface PlatformLinker { link(app: SourceUnit, platform: LocalPlatform, imports: readonly string[]): LinkedSource }
interface PlatformChecker { check(linked: LinkedSource, platform: LocalPlatform, options: CheckOptions): CheckedProgram }
interface PlatformAssembler { prepare(request: PlatformProjectRequest): PreparedProject; emit(...); build(...); run(...) }
```

`checkPlatformApplication` uses `PlatformChecker` and a requirement compatibility
query; no synthetic source appending. `PlatformProjectRequest` carries only plan
inputs (application/contract/config/host root/target), not the union of all
graph/check options.

**Schema**

```ts
interface SchemaSpec { ... }          // one canonical shape/codec description
interface SchemaEmitter { emit(spec: SchemaSpec): EmittedSchema } // Laminar and JS targets
interface SchemaTarget { codec(spec: SchemaSpec): ... }
```

Use one shape model and one planner for validation/encoding rules; both the
Laminar library call and the standalone JS artifact consume it.

### 10.4 Suggested sequencing

These are roughly ordered by dependency and risk. "Simple" phases are mechanical
or localized; "complex" phases change contracts and need characterization tests.

| Step | Work                                                                                                                                                                                                       | Difficulty                |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 1    | Delete empty/orphaned files, tracked logs, stale comments; fix lockfile/package metadata                                                                                                                   | simple                    |
| 2    | Remove dead flow/pointer/value-passing/legacy IR code and test helpers; port any unique tests to current APIs                                                                                              | simple, after test review |
| 3    | Move shared primitives to `core`: `CompileError`, `BackendDiagnostic`, `compareCodePoints`, pure semantic type/effects definitions, `importScheme`; break the four runtime cycles                          | simple                    |
| 4    | Move `hot/fingerprint` and `hot/table` shared pieces, `verify-elaboration`, erasure/post-check adapters out of their current folders; fix `go/strings.ts` → `c/strings.ts`                                 | simple                    |
| 5    | Remove legacy `Checker.lower`/`checkFile`; make `cli/run.ts` use the public compiler API or delete it                                                                                                      | simple                    |
| 6    | Unify single-file and module checking onto a graph-first pipeline; split `CheckOptions` from graph/platform options. **Done**: [`graph-first-checking.md`](../done/graph-first-checking.md)                | complex                   |
| 7    | Extract cache decorators/memos and phase-owned codecs from `GraphOptions`/`check`/`lower`. **Done**: [`phase-owned-caches.md`](../done/phase-owned-caches.md)                                              | complex                   |
| 8    | Introduce `BackendEmitter`/`BoundaryTarget` registry; move target boundary source generation into backends                                                                                                 | complex                   |
| 9    | Split platform config/link/check/project; replace probe-based requirement checking with compatibility checks. **Done**: [`platform-split.md`](../done/platform-split.md)                                   | complex                   |
| 10   | Decompose `Inferencer` behind concern interfaces (ownership, effects/throws, annotations, nominal resolution, diagnostics). **Done**: [`inferencer-decomposition.md`](../done/inferencer-decomposition.md) | complex                   |
| 11   | Complete shared-backend-core remaining slices; add runtime-semantics conformance tables. **Done**: [`shared-backend-core.md`](../done/shared-backend-core.md)                                              | complex                   |
| 12   | Unify schema shape/codec specification; add a shared conformance set                                                                                                                                       | complex                   |

    *Implementation plan*: [`docs/plans/schema-spec-unification.md`](../plans/schema-spec-unification.md)
    **Done**: See [`docs/done/schema-spec-unification.md`](../done/schema-spec-unification.md) for implementation details and expectations fulfilled.

| 13 | Consolidate web/CLI worker sessions and drivers; enforce dependency boundaries with a test | complex |

Implementation plans: step 6 [`graph-first-checking.md`](../done/graph-first-checking.md) (done),
step 7 [`phase-owned-caches.md`](../done/phase-owned-caches.md) (done), step 8
[`boundary-target-registry.md`](../done/boundary-target-registry.md) (done) with assembly
drivers [`boundary-assembly-drivers.md`](../done/boundary-assembly-drivers.md) (done).
Step 9 [`platform-split.md`](../done/platform-split.md) (done).

Steps 3–5 are intentionally small and unblock the larger refactors. Step 6 should
happen before step 7 so cache decorators wrap a single pipeline instead of two.

### 10.5 Existing plans to build on

- [`shared-backend-core.md`](../done/shared-backend-core.md): shared imperative
  backend core for Go and C. Continue it; do not start a second backend-unification
  effort.
- [`retire-implicit-main.md`](../plans/retire-implicit-main.md): remove implicit
  `main`, standalone mode, and the offset plumbing that complicates platform
  checking.
- [`repl-improvements.md`](../done/repl-improvements.md): consolidates playground
  engines/session behavior; align the driver/session consolidation with it.
- [`language-server-plan.md`](../plans/language-server-plan.md): will need the
  checker extracted from lowering and a tolerant analysis API. The `CheckOptions`/
  `CheckerSession` split in this audit is a prerequisite for that work.
- [`aggressive-caching.md`](../done/aggressive-caching.md): documents why the cache
  keys contain what they do. Preserve those invalidation requirements while moving
  the cache out of `GraphOptions` and the checker internals.

### 10.6 Things not to "fix"

- Keep the phase-specific IRs (`typed-ir`, `optimized-ir`, `concrete-ir`,
  `linear-ir`) separate. They encode different invariants and have different
  targets. Share type vocabulary, traversals, and verification orchestration.
- Keep the verifiers; centralize when they run, not what they check.
- Keep the value-passing backend (`linear-ir` + `backends/js`) unless product
  direction drops it; it is a documented diagnostic backend and differential oracle,
  not just a test dependency.
- Keep boundary validation and planning; only its target emission and build-tool
  coupling need inversion.
- Keep `ModuleHost`, `ItemBacking`, `HotSession`, and the browser host plan/
  interpreter split. They show the kinds of seams the rest of the code should use.

---

## Appendix A: static cycle summary (all imports)

The largest static strongly connected component contains 21 files:

`boundary/fingerprint.ts`, `boundary/types.ts`, `boundary/wire-graph.ts`,
`frontend/builtin-modules.ts`, `frontend/builtins.ts`, `frontend/dependencies.ts`,
`frontend/erase-unions.ts`, `frontend/impls.ts`, `frontend/infer.ts`,
`frontend/pattern-coverage.ts`, `frontend/schema-derive.ts`, `ir-unwind.ts`,
`native-semantics.ts`, `runtime-services.ts`, `specialize/lower-needs.ts`,
`typed-ir/lower-typed.ts`, `typed-ir/pattern-coverage.ts`,
`typed-ir/place-semantics.ts`, `typed-ir/typed-ir.ts`, `typed-ir/verify-ir.ts`,
`unit-cache.ts`.

Other static cycles:

- `document-cells.ts` ↔ `frontend.ts` ↔ `implicit-main.ts` ↔ `item-cache.ts` ↔
  `module-check.ts` ↔ `modules.ts` ↔ `repl.ts` (7 files, largely type-only edges);
- `frontend/constraints.ts` ↔ `elaborated.ts` ↔ `normalize-borrowed.ts` ↔ `types.ts`;
- `parser-generator/layout-cursor.ts` ↔ `layout-shape.ts` ↔ `layout.ts` ↔ `lexer.ts`;
- `optimized-ir/errors.ts` ↔ `optimized-ir.ts` ↔ `permissions.ts` ↔ `provenance.ts`;
- `representations/infer-representations.ts` ↔ `representation-key.ts` ↔
  `verify-representations.ts` ↔ `specialize/lens-specialization.ts`;
- `backends/c/numbers.ts` ↔ `backends/c/strings.ts` ↔ `backends/c/syntax.ts`;
- `web/browser-platform-views.generated.tsx` ↔ `browser-platform-views.tsx` ↔
  `console-view.tsx` (generated view wiring);
- `build.ts` ↔ `compiler.ts`.

The value-only pass reduces this to the four runtime clusters listed in 2.1, which
is why the first refactoring steps target those four rather than trying to remove
every type-level cycle at once.

## Appendix B: legacy/test-only inventory (source lines)

| Path                               | Lines | Notes                                                                      |
| ---------------------------------- | ----: | -------------------------------------------------------------------------- |
| `src/eval.ts`                      |   860 | Old pointer evaluator; only tests/legacy reference                         |
| `src/expr.ts`                      |    65 | Old expression AST                                                         |
| `src/decompose.ts`                 | 1,018 | Legacy decomposition; imported by `check.ts:14` and tests                  |
| `src/ir-parser.ts` + `src/ir.cst`  |   706 | Generated legacy IR parser/grammar; migration probe/tests                  |
| `src/flowparse.ts`                 |   654 | Old flow parser                                                            |
| `src/flowtots.ts`                  |   442 | Old flow-to-TS experiment                                                  |
| `src/floweval.ts`                  |   232 | Old flow evaluator                                                         |
| `src/flowvmc.ts`                   |    11 | Empty experiment                                                           |
| `src/value-passing/` (non-test)    | 2,283 | Superseded value-passing prototype                                         |
| `src/generate.ts`                  |   107 | Commented-out generator                                                    |
| `src/pointereval.ts`               |    15 | Orphan                                                                     |
| `src/dsl.ts`                       |     0 | Empty                                                                      |
| `src/boundary/fixture.ts`          |   333 | Test fixture builder exported from production boundary API                 |
| `src/item-interfaces.ts`           |    34 | Test-only `publishChecked` helper                                          |
| `test/backend/legacy-reference.ts` |    60 | Test adapter keeping legacy evaluator alive                                |
| `cli/run.ts`                       |   117 | Dev script; imports `test/backend/typed-program.ts` and legacy `checkFile` |

Also `cli/measure-callables.ts` imports `test/backend/execution-samples.ts`, and
`coverage-server.ts` at the repository root is an unimported dev server.
