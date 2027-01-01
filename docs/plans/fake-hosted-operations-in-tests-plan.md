# Fake hosted operations in platform tests

Implements [Supply fake hosted operations to platform test blocks](../done/tasks/fake-hosted-operations-in-tests.md).
Depends on the platform test target selection task, so `laminar test` can run an explicit platform
application on the reference evaluator.

## Design decisions

- **Fakes are a TypeScript module declared by the platform**, not Laminar code and not a CLI flag.
  Add an optional `testHost` field to `platform.json` (schema version 2), a path relative to the
  platform package root. It is read only when `test` assembles a project: it never enters entry
  assembly, fingerprints or build artifacts. A module keyed by host-style names is easier to write
  than the evaluator's canonical identities, and needs no boundary ABI or compiler support.
- **Exported shape.** The module exports `createTestHost()` returning an object whose keys are
  `Module.operation` as written in the contract (`"Db.query"`, `"Socket.send"`, ...) and whose
  values are `ForeignOperation` functions from `src/eval-typed.ts`: arguments in evaluator form,
  returning a value, a `Raised` (use `foreignError`), or a generator for waiting operations. The
  factory creates fresh state for each test; mutable fakes live in its closure rather than in a
  module-level singleton. Re-export the value helpers test authors need from a small public test-host
  module so they do not import internals.
- **Name resolution stays in the adapter layer.** The runner works with canonical definition
  identities, which the evaluator's `foreign` map uses. The CLI (and a programmatic helper) maps
  exported `Module.operation` keys to the identities from the resolved platform contract, rejecting
  unknown or duplicate keys with a diagnostic naming the module and export. The compiler core stays
  browser-safe and never imports the test host module.
- **Missing fakes fail one test.** Install a fallback entry for every hosted operation in the
  platform contract. Calling an unfaked operation raises a failure naming `Module.operation`, the
  test name, and the declared `testHost` path; tests that do not call it still run. Named checked
  errors and declared effects returned or raised by a fake keep their normal checked behaviour.
- **Reference evaluator only.** This task supplies fakes to reference test runs. Compiled platform
  tests continue to use the real host or real adapters for end-to-end coverage; a declared
  `testHost` is ignored by compiled runs, and the guide says so.

## Phase 1 — Test runner fake-host API (simple)

- Extend `TestHost` in `src/test-runner.ts` with an optional per-test fake source: the canonical
  operation identities, their display names (`Module.operation`), and a `create()` callback that
  returns fresh `ReadonlyMap<string, ForeignOperation>` entries. Thread it through `TestOptions`,
  `runTests`, `runTestsSplit` and `runOnReference`; call `create()` once inside `runOnReference`, so
  every test gets an isolated evaluator and isolated fake state.
- Wrap the returned map with fallbacks for the remaining hosted operations: a call to one raises a
  named failure with the operation and test name. Keep `foreign` as the evaluator hook; the runner
  does not teach the evaluator about test hosts.
- Add Bun tests in the test-runner area: a fake returns values and raised errors, a generator fake
  waits, state does not leak between tests, and an unfaked call names the operation and test while a
  neighbouring test passes.

## Phase 2 — Platform declaration and CLI loading (complex)

- Add `testHost` to the platform config reader and `LocalPlatform` in `src/platform/manifest.ts`,
  validate it is a package-relative file path, and carry it through `prepareApplication` without
  touching entry assembly or fingerprints.
- In `runPlatformCommand`'s test branch, load the module with a dynamic import from the CLI (not
  from `src/` core), call `createTestHost`, and build the per-test fake source from the resolved
  contract's hosted operations. Map `Module.operation` to canonical identities; report malformed
  exports, unknown operation names and import failures as usage/compile errors at the test command.
- Pass the same data to `runCompiledTestsSplit` as absent, with a test proving compiled tests ignore
  a declared test host and that build output/fingerprints for the sample app are byte-identical with
  and without `testHost`.
- Expose a programmatic helper (for Bun tests and embeddings) that takes a checked project and a
  test-host module or map and returns the `TestHost` field, so callers need not use the CLI.

## Phase 3 — Fixture, go-chat tests and guide (simple)

- Add a small fixture platform with a `testHost` and tests that exercise hosted operations inside
  `test` blocks; document `testHost` and the fake function shape in
  `docs/platform-author-guide.md`.
- In go-chat, add a `testHost` module with in-memory `Socket.send`, `Rooms.broadcast`/`join`/`leave`,
  `Db.query`/`exec`, `Password.hash`/`verify` and `Log.line`, and add `test` blocks covering
  `Command` JSON/schema round trips and handler/step logic with recorded replies and broadcasts. Keep
  `test/platforms/go-chat.test.ts` as the real WebSocket/SQLite integration check.
- Verify `laminar test` on go-chat runs the faked tests without SQLite or sockets, and that
  `laminar build` produces the same artifacts as before.
