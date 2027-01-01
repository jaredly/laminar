# Supply fake hosted operations to platform test blocks

Status: open. From the [go-chat README](../../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar)
(item 13, second half); listed in the [standard-library plan](../standard-library-from-go-chat.md).

## Problem

Once [`laminar test` can select a platform profile](platform-check-test-targets.md), a test block
in a platform application that calls a hosted operation still has no host to call. The reference
evaluator can execute selected platform operations, but only when the caller supplies the
`foreign` map in `ReferenceOptions` (see the `ForeignOperation` hook in
[`src/eval-typed.ts`](../../../src/eval-typed.ts), and how
[`test/platforms/test-host.ts`](../../../test/platforms/test-host.ts) builds one for its fixture
platform). `TestHost`/`TestOptions` in [`src/test-runner.ts`](../../../src/test-runner.ts) and the
CLI expose no way to provide one.

go-chat's handlers call `Socket.send`, `Rooms.broadcast`/`join`/`leave`, `Db.query`/`exec`,
`Password.hash`/`verify`, and `Log.line`; testing `step`, `handle` or replay logic without a real
SQLite database and WebSocket server requires replacing those hosted operations.

## Goal

A platform application's `laminar test` can run test blocks with fake implementations of its
hosted operations, without changing the production host or compiled artifacts. A test that calls
an operation with no fake fails with the operation name and test name; tests that do not touch
missing operations still run.

## Design decisions to settle

- **Where fakes live and how they are selected.**
  - Likely: a test-host module declared by the platform (e.g. a manifest field or a conventional
    `host/test` entry) exporting implementations keyed by module/operation (`Db.query`,
    `Socket.send`, ...). The CLI/test runner resolves those names to canonical operation
    identities from the checked project and passes them as `foreign` to the reference evaluator.
  - Alternatives: a command-line option naming a JS/TS module, or an in-Laminar test adapter. An
    in-Laminar fake would need compiler support to redirect hosted calls to test functions; a
    TS/JS module mirrors how real adapters already implement operations and needs no new boundary
    ABI. Pick the cleanest option that does not make fakes part of production assembly or
    fingerprints.
  - State clearly whether fakes are reference-evaluator-only initially. Compiled target tests that
    need real operations can keep using the platform's real adapter/integration tests.
- **Shape of a fake.** Decide the exported shape: operation name to function, with arguments and
  return values in the evaluator's foreign-operation form (or a nicer wrapper that the runner
  adapts). Decide whether waiting (generator) fakes are supported; go-chat's handler tests can be
  synchronous (record sends, return queued rows).
- **Fresh state per test.** `runTestsSplit` runs each test in its own evaluator. Decide whether
  the test host exports a factory invoked per test, or a single object that is reset; mutable
  fake state (recorded sends, a table of rows) must not leak between tests.
- **Missing fakes.** Report an unresolved hosted call as that test's failure, naming
  `Module.operation` and the path to the fake module if one was declared; do not fail unrelated
  tests that never call it. Named checked errors and declared effects keep their existing
  behaviour in the fake's result.
- **API surface.** Add the foreign/fake hook to `TestHost`/`TestOptions`/`runTestsSplit` so
  programmatic callers (Bun tests, embeddings) can supply fakes without the CLI, and load the
  platform's declared test host in `runPlatformCommand`.

## Scope

- Test runner API and CLI loading; platform manifest/schema if a manifest field is added; a
  reference example/platform fixture and documentation in the platform-author guide.
- go-chat test blocks: add pure tests (for example a `Command` JSON/schema round trip) and handler
  tests that call `handle`/`step` with fakes for `Socket.send`, `Db.query`/`exec`, `Rooms.*` and
  `Password.*`; keep the real WebSocket/SQLite integration test in
  `test/platforms/go-chat.test.ts` as the end-to-end check.
- No change to production host assembly, fingerprints, or runtime services.

## Done when

- A go-chat test block exercising request handling runs through `laminar test` with fake hosted
  operations, with no real database or socket, and observes recorded replies/broadcasts.
- Each test gets isolated fake state; a test calling an unfaked operation fails clearly and names
  it; other tests pass.
- Fakes are not bundled into `laminar build` artifacts and do not alter build fingerprints.
- The platform-author guide documents how to declare fakes and test hosted handlers.

## Depends on

- [Check and test explicit platform applications without a forced C target](platform-check-test-targets.md)
  for running `laminar test` on an explicit platform application.

## Plan

- [Fake hosted operations in platform tests](../../plans/fake-hosted-operations-in-tests-plan.md).
