# Plan: check files in their project context

Status: done (2026-12-30).

## Goal

`laminar check <file>` and the language server should check a file in the project context that owns it, not as an unrelated standalone source file.

Concretely:

- `bun run laminar check examples/platforms/game-2d/platform/Draw.lm` succeeds, with the file checked as a module of `local:game-2d`.
- Every semantically valid `.lm` file under `examples/` passes `laminar check`. Platform modules, platform contracts, platform entry fragments, application submodules and helper libraries must all be checked with the right platform/package/application authority.
- The language server gives the same diagnostics for those files and places diagnostics and navigation results in the edited file, not in a linked application root or another loaded module.
- Deliberately invalid fixtures and examples that require a mode (for example `examples/pure/**`) are classified explicitly rather than silently hidden or made to "pass" by weakening checks.
- `check` remains synchronously toolchain-free and does not require build inputs such as adapter host source files.

## What is failing today

A scan of the 331 `.lm` files under `examples/` with the current CLI fails on 198 of them. They fall into a few distinct categories:

1. **Platform modules are checked as standalone files.** `cli/laminar.ts` chooses the standalone/module path from the file name or header and does not know that the file belongs to a platform package. Hosted declarations, associated effects and resources then fail with errors such as `Hosted declarations require selected platform package authority`. This affects `Draw.lm`, `Input.lm` (where it has hosted/effects), `Driver.lm`, and most platform modules.

2. **Platform contracts and entry fragments are not modules.**
   - `platform.lm` fails with `platform/header-context` because headers are only accepted in an application/package resolution.
   - `entry.lm` is source appended to an application root. Checked alone, it cannot resolve `State`, `main`, `width`, `Input`, `Driver`, etc.
   - `platform.lm` and `entry.lm` are both part of a platform package, but the CLI treats them as programs.

3. **Application submodules lose their application context.** A module such as `examples/platforms/go-chat/apps/Wire.lm` or `examples/platforms/image-draw-panel/Settings.lm` contains `import pf.Json` or `import pf.Rgb`, which is valid in the application that selects the platform, but invalid as a standalone file (`Invalid import path "pf.Json"`). The language server already searches nearby application roots for some of these, but only in the same directory or ancestors, and not for platform packages.

4. **Compiler-supplied modules depend on the owning project.** `Schema` is only supplied to a graph that contains a `derive schema`. A platform module such as `examples/platforms/image-draw/Cli.lm` or `examples/platforms/tea-ui/platform/Driver.lm` uses `Schema` because the platform contract requires an application type to derive schema. Checked without that context, `Schema` is unknown.

5. **`check` validates assembly host files.** `runPlatformCommand` calls `prepareApplication`, which calls `prepareProject` and then `attachAssembly`. Assembly validation then requires adapter host files to exist. `game-2d` deliberately has a `wasm-direct-browser` adapter for the playground with no standalone `host/wasm` directory (documented in `docs/done/game-2d-wasm-playground.md`), so checking `pong.lm`, `empty.lm` or `asteroids.lm` fails with `assembly/missing-default` even though their source checks. The existing test in `test/platforms/composition.test.ts` that expects `check` to mention a deleted `shop/host.c` encodes this coupling.

6. **Entry/link source loses its file identity.** `linkApplication` appends `entry.lm` text to the application root. Diagnostics from that suffix currently belong to the application root's source id, with offsets in the linked text, rather than `entry.lm` and offsets in `entry.lm`. That is wrong for both CLI rendering and editor diagnostics/queries.

7. **The language server has the same discovery gap.** `src/language-service/filesystem.ts` only tries an application header in the document, an explicit `application` setting, or applications in the document's directory/ancestors. It does not recognize an enclosing platform package, a platform contract, an entry fragment, or a workspace-level owner of a helper module.

8. **Some files are deliberately rejected or need a mode.** These are not discovery bugs and must stay rejected:
   - `examples/platforms/restricted/hostile/**` (except `control-*`);
   - non-control `examples/platforms/sqlite/leaky/**`;
   - `examples/platforms/restricted/cross/fs-portable.lm` and `fs-walkthrough.lm`;
   - the deliberate trap applications such as `*/apps/trap.lm`, `tea-ui/apps/fatal/main.lm` and `sqlite/apps/bank-abort.lm`, which contain intentional type errors built with `--type-errors defer`;
   - `examples/pure/**`, which uses the `--pure` single-file syntax.

9. **A few examples have real issues.** For example, `examples/records.lm` defines `main` and also has a top-level `main()` call, which strict checking rejects as an unreachable top-level expression. `examples/platforms/portable-cli/main.lm` is an application fragment without an `app` header used by `prototype.ts`, which prepends a header and link source itself. These should be fixed or moved to an explicitly non-application fixture rather than special-cased in the checker.

## Design decisions

1. **One shared context resolver for the CLI and language server.**
   Add a core, filesystem-injected context resolver used by both `cli/laminar.ts check` and `src/language-service/filesystem.ts`. The compiler core still takes explicit sources, packages and authorities; only the adapters discover files. This keeps the browser/playground path unchanged and avoids two different notions of "which project owns this file".

2. **A context is an explicit discriminated union.**
   The resolver returns one of:
   - `application`: an application root (with its selected platform, if any);
   - `platform-package`: a package directory plus a role: `contract`, `module`, or `entry`;
   - `module`: a free library/module owned by one or more applications, or a standalone type module/program.

   Resolution order:
   1. an explicit `--application <file>` (CLI) or `application` setting (LSP);
   2. the file itself has an `app` header -> application root;
   3. the file is inside the nearest enclosing platform package (a directory containing both `platform.json` and `platform.lm`) -> classify by manifest/location:
      - `platform.lm` -> contract;
      - `entry.lm` -> entry fragment;
      - a name in `platform.json`'s `modules` -> package module;
      - any other `.lm` in the package -> package module candidate checked under the package rules (so a mismatch gets a clear package diagnostic rather than unauthorized-hosted noise);
   4. otherwise find applications whose module graph loads the file (same/ancestor directories first, then a cached workspace index);
   5. otherwise fall back to the existing standalone/default-platform check.

3. **Platform packages are checked without an application, under package authority.**
   A new package-check API validates the package contract/manifest from disk and checks a package module using the selected package's own module visibility, ownership and authority (`platformModuleOptions` already models this). It does not require an application header, a `main`, application requirements, an adapter toolchain or assembly files.

   Package validation checks the parts of `resolvePlatformContract` that do not need an application: manifest/contract identity, module inventory, `exposes`, `uses`, entry names, duplicate bindings, runtime services/adapters metadata as applicable. Module checking checks the requested module and its transitive imports in the package namespace, with hosted declarations, effects and resources authorized by package ownership. Checking every module in a package is just running the same operation for each module file (the corpus gate does this); a single-file check does not need to analyze unrelated sibling modules.

4. **Contract-implied compiler libraries are available to package checks.**
   When a platform contract has a type requirement with `derives schema`, any application of that platform will have the `Schema` library in the graph. Package module checking must supply it too, so `Cli.lm`, `Driver.lm` and `Snapshot.lm` typecheck without inventing an application. Represent this explicitly in graph options (for example a list of compiler libraries supplied by the selection) rather than special-casing `Schema` by text.

5. **`check` is source-only; assembly belongs to build/emit/run/test.**
   Split preparing/checking a platform application from deriving/validating its assembly host files. `check` still selects adapters and validates source/boundary rules that are profile-dependent, but it does not check that host files exist. `emit`, `build`, `run` and compiled `test` keep the assembly validation. Update the `composition.test.ts` expectation to assert the missing host file is reported by emit/build instead of check, and add a `game-2d` regression test.

6. **Platform `entry.lm` is a fragment checked through an application.**
   An entry file references names the contract requires an application to supply, so it cannot be checked in isolation. Check it with the source of an application selecting its package appended with the entry file (the same link the build uses), then report only diagnostics whose spans originate in the entry file. If several applications select the package, use a deterministic representative (sorted path, with `--application` overriding) because the contract guarantees the entry works for any valid application. If no application exists, report a clear `platform/no-application` usage diagnostic explaining that an entry fragment needs an application selecting its package (or an explicit `--application`). All example platforms with an `entry.lm` have at least one selecting application.

   Entry spans must be mapped back to the entry file for CLI diagnostics and LSP diagnostics/queries. The preferred implementation is an explicit span-origin map carried by prepared projects (the existing injection-insertion remapping is the prototype): a linked or injected region can name a different `SourceUnit`, and `analyzeDocument`/source index/diagnostic presentation apply the mapping in both directions.

7. **Free modules are checked against their owning applications.**
   For a module that is not itself an application root and is not inside a platform package, discover applications that load it. Prefer an explicit application, then same/ancestor directory applications, then a workspace index. If multiple applications load the file, check all of them and deduplicate diagnostics; a module that is only valid under one of its consumers is not valid for the project. Diagnostics can be filtered to the requested file for single-file `check`/LSP presentation where appropriate, while compiler APIs still expose the whole checked graph. Explicit `--application` lets a user pick one consumer when they want to check a platform-specific library in its intended context.

8. **Workspace discovery is cached and overlay-aware in the language server.**
   The application index is built lazily from `.lm` headers (using the session parse memo), excludes hidden/build/generated directories, and never reads outside the workspace root unless an explicit application/source-root says so. Open documents override disk for headers, contracts, entry files and imports. Directory/file change notifications and open/close/change events invalidate the affected entries. Common cases (app root, platform package, same-directory helper) must not scan the workspace.

9. **The corpus gate distinguishes valid examples from deliberate failures.**
   Add a single checked-in expectation table (in test support, not parsed by the compiler) for:
   - alternate modes such as `examples/pure/**` (`--pure`);
   - explicit application anchors for files intentionally shared across contradictory platforms;
   - expected error fixtures and their expected diagnostic codes.

   Every other `.lm` file must pass plain `laminar check` with inferred context. The test fails both on an unexpected failure and on a stale/missing expectation entry. Do not make genuinely invalid negative fixtures pass.

10. **Keep the language's authority model intact.**
    Context discovery grants authority only when the file is actually owned by the selected platform package/application through the compiler's normal package resolution. It must not treat the directory name `platform` or file extension as authority. Hostile fixtures must still be rejected when checked through their owning applications.

## Phases

### Phase 1: Separate source checking from host assembly (simple) [done]

- In `src/platform-project.ts` / `src/platform/prepare.ts`, split validation of the checked application/boundary from `attachAssembly`/`deriveAssemblyFiles`. Add a check-oriented preparation path (or a request option) that runs the same contract/adapter/profile selection and source/boundary checks but skips host file defaults and assembly derivation.
- Make `cli/laminar.ts` `check` use it while preserving lockfile/distribution handling in `cli/distribution/prepare.ts` (locked packages should still be verified; only host assembly reading is skipped).
- Remove the stale expectation in `test/platforms/composition.test.ts` that `check` reports a missing `host.c`; assert `emit` or `build` reports it instead.
- Add regression tests: `laminar check` succeeds on `examples/platforms/game-2d/apps/{pong,empty,asteroids}.lm` even though the `wasm-direct-browser` adapter has no standalone host; a profile-specific source/boundary error still fails check.

### Phase 2: Platform package checking API (complex) [done]

- Extract package-only contract validation from `src/platform/contract.ts` so a package directory can be validated without an application header or `root`: identity, manifest inventory, `exposes`, `uses`, entries, duplicate bindings and adapter metadata that do not need an application.
- Add `src/platform/check-package.ts` (or an equivalent module) with `validatePlatformPackage`, `analyzePlatformPackage`, and an editor variant. It uses `platformModuleOptions`/package loading so:
  - the target module is loaded with its canonical package source id;
  - package modules can import own modules and `uses` aliases with normal visibility rules;
  - hosted declarations, effects and resources are authorized by package ownership;
  - imports cannot escape the package or reach a private module of another package;
  - a contract-declared `derives schema` requirement makes the compiler-supplied `Schema` library available to package modules.
- Add the minimal graph option needed for selection-supplied compiler libraries rather than duplicating module-graph logic.
- Tests: `Draw.lm`, `Driver.lm` and `Input.lm` check; `platform.lm` validates; `image-draw/Cli.lm` and `tea-ui/platform/{Driver,Snapshot}.lm` resolve `Schema`; a hosted/effect/resource declaration in a non-package library is still rejected; private platform modules stay private; package contract errors point at `platform.lm`.

### Phase 3: Shared file context discovery (complex) [done]

- Add a shared context resolver with a small filesystem interface (`exists`, `read`, `readdir`, `realpath`), canonical paths, an overlay map for open documents, and optional workspace root and explicit application path.
- Implement the context union and precedence from the design decisions: explicit application, app-header root, enclosing platform package role, owning application search, standalone fallback.
- Implement the workspace application index lazily with caching; parse headers through the session parse memo; skip generated/hidden directories; use canonical paths so symlinked workspaces behave consistently. Keep the resolver free of Node APIs so Node adapters supply the filesystem implementation.
- Add CLI `--application <file>` for `check` (and document it) so ambiguous shared libraries and entry fragments can be pinned to an application. The language server's existing `application` setting uses the same override.
- Tests with temporary workspaces: package module/contract/entry classification; app submodule in a nested directory; multiple applications loading one module; symlink/canonical paths; overlay changes to an open app header or contract; workspace root boundary; deterministic selection.

### Phase 4: CLI `check` integration and source maps (complex) [done]

- Replace the ad-hoc header/standalone/platform branching in `cli/laminar.ts` with context dispatch:
  - application -> source-only platform application check (keep existing single/multi-profile check behavior);
  - platform module -> package module check;
  - platform contract -> package validation;
  - platform entry -> check through a representative selecting application with the entry text overlaid, filtering/reporting entry diagnostics;
  - free module -> owning application(s) check, deduplicated, reporting diagnostics in the requested file (and any import error that prevents it from loading);
  - standalone fallback -> existing `checkSource`/default platform behavior, including `--published` and compiler `--platform`.
- Extend prepared-project/analysis data with a span-origin map for `linkApplication` (and reuse the same mechanism for compiler-injected imports). Apply it when rendering CLI errors so an error in `entry.lm` reports `entry.lm:<line>` and the original offset, not an offset in the linked application root.
- Ensure `check` stays strict and `--type-errors` remains rejected; profile selection for explicitly selected platforms does not change.
- Tests: CLI checks `Draw.lm`, a platform contract, each kind of `entry.lm` (with an entry error located in `entry.lm`), `game-2d` modules/apps, `image-draw/Cli.lm`, `tea-ui` platform modules, `go-chat/apps/Wire.lm`, `image-draw-panel/Settings.lm`, multi-app shared module, explicit `--application`, and a hostile fixture still failing when checked through its app.

### Phase 5: Language server integration (complex) [done]

- Update `src/language-service/filesystem.ts` to use the shared context resolver with overlay-aware filesystem access. Recognize platform package files, contract files, entry fragments and workspace-owned modules in addition to application roots and same-directory helpers.
- Add package analyses to `analyzeDocument`/`DocumentAnalysis`: platform module analysis returns a checked/editor program whose unit is the opened document; contract validation returns header/package diagnostics without inventing an executable program; entry analysis uses a representative application plus the open entry overlay.
- Apply the span-origin mapping through diagnostics, declarations, occurrences, hover, definition, completion, references, rename, semantic tokens and inlay hints so editing `entry.lm` shows ranges in `entry.lm`. Translate query offsets from the opened entry file into the linked root and translate results back.
- Wire invalidation: open/change/close of an app root, contract, entry, manifest-related file or helper updates the cached context/index; changing a contract rechecks open package modules and applications that select it; `workspace/didChangeWatchedFiles` updates the workspace index.
- Keep existing settings (`application`, `sourceRoot`, `profile`, `defaultPlatform`) working; `profile` selects the adapter for package/application checking where relevant.
- Tests: `analyzeFileDocument` on a platform module (`Draw.lm`), contract, entry fragment, and helper module yields matching diagnostics; diagnostics in an open entry file land on entry offsets; hover/definition/references work in platform modules and entries; unsaved overlays in app/contract/entry are honored; changing an owner app rechecks an open helper; no full workspace scan for app/package-local files.

### Phase 6: Examples corpus gate and example repairs (simple) [done]

- Add `test/support/example-check-expectations.ts` with explicit entries for pure-mode examples, expected-error fixtures with their expected codes, and explicit application anchors for ambiguous shared files. Keep it data-only; the compiler does not interpret comments or table entries.
- Add a corpus check (`test/examples-check.test.ts` and/or `scripts/check-examples.ts`, exposed as `bun run examples:check`) that walks every `examples/**/*.lm`, resolves its context and checks it. Default is plain strict check; use the expectation table for mode/negative/anchor entries. Assert that every file is either a passing check or listed with its expected failure and that every expectation names an existing file.
- Fix genuine example bugs surfaced by the gate:
  - `examples/records.lm`: remove the unreachable top-level `main()` call or make it a proper script without a conflicting `main`;
  - `examples/platforms/portable-cli/main.lm`: make the prototype's application fragment an explicit fixture or replace it with the normal `apps/hello.lm` path in `prototype.ts`/tests/docs so it is not mistaken for a standalone file;
  - fix any other real example errors the gate finds, without editing expected behavior of deliberate negative fixtures.
- Update `test/changed.ts` so example/platform changes select the corpus check in the appropriate tier.
- Done when the corpus gate passes and all valid example `.lm` files pass both CLI check and language-server analysis.

### Phase 7: Documentation and closeout (simple) [done]

- Update CLI usage/help text for `check` context discovery, `--application`, and that `check` does not require adapter host files.
- Update `docs/language-server.md` (file discovery/context behavior, `application` override, platform package/entry diagnostics and ranges).
- Update `docs/platform-author-guide.md` to say that platform modules, contracts and entries can be checked directly and how entry fragments are checked through an application (and the explicit application override).
- Update affected example Readmes (portable-cli/prototype layout, game-2d check note if needed).
- Run targeted tests (context resolver, CLI platform tests, language-service tests, corpus gate, docs links, typecheck, formatting), then move this plan to `docs/done/`.

## Non-goals

- No change to browser/playground bundled file discovery, except where shared core package-checking code can be reused.
- No new authority source: directory layout never grants hosted/effect/resource authority outside a real package selection.
- No assembly or foreign-toolchain validation during `check`.
- No special-case parser/comment directives to make examples pass.
- No attempt to make deliberately invalid hostile/leaky/trap fixtures succeed; they stay expected failures.
