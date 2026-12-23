# Architecture review, steps 2 to 4

Status: in progress
Source: [architecture review](../spikes/architecture-review.md#suggested-order), findings 3, 4, 6, 10, 11 and 12

Step 1 of the review is separate work on another branch. These phases do not depend on it, and avoid
`src/backends/wasm/lower.ts`, `test/backend/backends.ts` and `.github/workflows/backend.yml` except
where a phase says otherwise, so that the two merge cleanly.

Every phase ends with `bun run typecheck`, `bun run format:check` and its own targeted tests passing,
and with one commit. Never run the full test suite. No phase may change what the compiler emits:
an updated snapshot or golden file is a sign of a mistake, unless the phase calls for it.

## Phase 1: explicit phase on `TypedProgram` (simple) (step 2, finding 3) — done

- Add a **required** `phase: 'checked' | 'specialized'` to `TypedProgram` in
  `src/typed-ir/typed-ir.ts`, with a comment saying what each promises. `lowerTypedProgram` sets
  `'checked'`; the program that `src/specialize/specialize.ts` builds (about line 421) sets
  `'specialized'`. Passes that copy a program keep its phase by spreading it.
- In `src/typed-ir/verify-ir.ts` (about line 504), `checksOwnership` becomes
  `program.phase === 'checked'`. An unknown or missing phase must fail verification.
- Nothing else may test the `spec_` prefix to learn the phase.
- Test: a specialized program whose unit ids are renamed still verifies; a checked program with a
  unit called `spec_…` that breaks ownership is still rejected.

Decision: required, not optional, so that a new producer cannot forget it. `effectsErased` stays:
it is a separate fact, true part of the way through specialization. Boundary fingerprints leave `phase`
out, since only checked programs reach a boundary.

## Phase 2: internal errors keep their cause (simple) (step 2, finding 4) — done

- `CompileError`'s `detail` takes a `cause`, passed to `Error` as the standard `cause` option.
- One helper builds the internal diagnostic for both `internalDiagnostic` and the
  non-`BackendDiagnostic` branch of `backendError` in `src/frontend/unit-check.ts`. It says that this
  is a bug in the compiler, and gives the stack under `LAMINAR_DEBUG`, or else the hint to set it.
  Checking says "while checking this item"; the backend says "while compiling this program".
- A thrown value that is not an `Error` must not break the helper.
- `BackendDiagnostic` is also kept as the `cause` of the `CompileError` made from it.
- Test both paths, with and without `LAMINAR_DEBUG`, and that `cause` is the original error.

Decision: only backend errors carry a `cause`. A fault met while checking becomes a `Diagnostic`, which
is plain data that workers post to each other, so it reports the stack as text and not the error.

Not included: verifying IR in `laminar build`. The review offers it as a related idea, not as part of
the step.

## Phase 3: unused-code flags (simple) (step 3, finding 12) — done

- Turn on `noUnusedLocals` and `noUnusedParameters` in `tsconfig.json`, and fix what they report in
  hand-written code by **deleting** it. A parameter that an interface requires gets a leading `_`.
  Look at each unused local before deleting it: keep an initializer that has an effect, and report
  one that looks like a forgotten use, not a leftover.
- `examples/*.lm.ts` are generated and must not change. Exclude them from `tsconfig.json`, and check
  them with a `tsconfig.generated.json` that extends it with the two flags off. `typecheck` runs both.
- Generated parsers (`parser-generator/self-lexer.ts`, `src/frontend/laminar-parser.ts` and so on)
  are imported, so cannot be excluded. Make the generator write only the imports that it uses, then
  regenerate with the package scripts. Do not edit them by hand.
- `noUncheckedIndexedAccess` stays off. The review wants it later, one directory at a time.

Decision: `Channel` in the emitted TypeScript runtime has a type parameter that only its users read. It is
now `_T`, which the flag ignores. This is the one change to emitted code here, and the reason that the
hashes of the TypeScript boundary golden files changed.

## Phase 4: import rules (simple) (step 3, finding 11) — done

- Add `test/import-rules.test.ts` with a table giving, for each directory of `src/` plus `cli`, `web`
  and `examples`, the directories it may import. The files directly in `src/` are one layer, `src/*`,
  which anything may import and which may import anything in `src/`, until they have directories.
- Today's violations are an explicit list of `file -> file` exceptions. The test fails on a violation
  that is not listed **and** on a listed one that is gone, so the list can only shrink.
- The intended order, lowest first: `core`; `frontend`, `schema`; `typed-ir`, `lowering`;
  `optimized-ir`; `specialize`, `representations`; `concrete-ir`, `linear-ir`; `backend`; `backends`;
  then `hot`, `cli` and `web`. `boundary` keeps its current rule. No `src/` directory may import
  `cli`, `web`, `examples` or `test`. The edges the review names must appear as exceptions, not as
  allowed: `hot` to `web` and `examples`, `typed-ir` and `optimized-ir` to `backend`, and
  `frontend/check.ts` to typed-IR lowering and verification.
- A second test asserts that there are no **runtime** import cycles over `src`, `cli`, `web` and
  `parser-generator`, leaving out type-only imports and imports whose names are all used only as
  types. On failure it prints the cycle.
- Get imports from a parser, not a regular expression. Merge the rule in
  `test/boundary/no-backend-imports.test.ts` into the table and delete that file. Update
  `docs/architecture.md`, which names it.
- Prove that each check can fail, with small in-memory graphs.

Decision: this phase moves no files. The review asks for the rule first, so moves can be seen to help.

## Phase 5: documentation link check (simple) (step 3, finding 12) — done

- Add `test/docs-links.test.ts`: every relative link in a tracked `.md` file outside `docs/done/`
  leads to a file that exists, and a `#fragment` on a link to Markdown to a heading that exists, by
  GitHub's slug rules. Ignore links in code spans and code blocks. Links **into** `docs/done/` are
  checked; that directory is a historical record, so its own links are not.
- Fix the dead links it finds. Most targets moved to `docs/done/`. Where a target no longer exists,
  remove the link and keep the text.
- It runs in CI as part of the regression tier. Check that, and do not add a workflow step.

## Phase 6: lazy `concrete` and test programs (simple) (step 4, findings 6 and 10) — done

- `Compiled.concrete` and `CompiledWasm.concrete` become a function, `concrete(): ConcreteProgram`,
  that makes the program at most once. Remove `lazyConcrete` and update all callers. Leave
  `CompiledLibrary.concrete` and the boundary plans, which are never lazy, as values.
- `compileProgram` and `compileWasmProgram` take the `diagnostics` to report, so that `compileSource`
  and `compileWasmSource` do not copy the result to add them.
- Test: an emit-cache hit through `compileSource` and `compileWasmSource` does no lowering until
  `concrete()` is called.
- `checkProgramTests` in `src/module-check.ts` builds its program through the function that
  `lowerCheckedUnits` uses, taking the elaborations and imports to lower, so `hostedDeclarations`
  and `typeAliases` are there too. Constants stay shared between tests, and errors stay per test.

## Phase 7: remove the second checking path (simple) (step 4, finding 10) — done

- Delete `checkTypedFile` and `checkItems` from `src/frontend/check.ts`, with the typed-IR imports
  that only they need, and remove the exceptions this clears from phase 4.
- Its eight test files use the real pipeline, `checkSource` from `test/backend/checked-source.ts`.
  Expect `CompileError` with the same code in place of `TypeDiagnostic`. A test that needs a syntax
  tree no source can produce uses `Checker` and `lowerTypedProgram` in the test itself.
- Do not move the deleted functions into a test helper: that would keep the second path.
- Do not weaken a test. If the pipelines disagree about a program, stop and report it, since that is
  a finding. A test whose only purpose is to compare the two pipelines can go.

## Phase 8: one hot session (complex) (step 4, finding 10) — done

- Extract `src/hot/session-core.ts`: one class that implements `HotSession` and owns the document,
  cells, status, stepping, pending swap and reload. It takes a `HotEngine`, an interface for what
  really differs: loading a document, starting a cell, evaluating a prompt cell, live fingerprints,
  registering a candidate, and refreshing the REPL definitions.
- `session.ts` and `ts-session.ts` become the two engines and their factories. The public API of
  both, and every message and status, stays the same.
- Where the two differ today, decide if it is on purpose. Keep deliberate differences in the engine.
  Report accidental ones, and do not silently change either.
- Shared types and helpers move so that no runtime import cycle appears.

Decision: an engine passed in, not an abstract base class. The engine's interface then states the
whole contract, and neither side can reach the other's state.
