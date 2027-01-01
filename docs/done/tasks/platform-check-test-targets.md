# Check and test explicit platform applications without a forced C target

Status: done. single-adapter platforms infer their adapter for `check`/`test` (and run/build/emit); multi-adapter `check` covers every profile, `test` defaults to the reference evaluator, and run/build/emit require `--target`; explicit `test --target` and `reference` are honoured in-process. From the [go-chat README](../../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar)
(items 13 and 14); listed in the [standard-library plan](../standard-library-from-go-chat.md).

## Problem

An explicit platform application cannot be checked or tested without naming a target that the
platform actually supports, and `test` ignores the one you name.

`laminar check examples/platforms/go-chat/apps/chat.lm` defaults the target to `native`, selects
the `c-native` profile and fails before checking:

```text
usage error [platform/unsupported-adapter]: Platform local:go-chat has no adapter for profile c-native; supported: go-native
```

`laminar test examples/platforms/go-chat/apps/chat.lm --target go` fails the same way:
`runPlatformCommand` in [`cli/laminar.ts`](../../../cli/laminar.ts) forces
`target = args.command === 'test' && !bundled ? 'native' : args.target` for explicit platforms.
So not even a pure `test` block such as a `Command` schema round trip can run.

Compiled `--target go` test blocks also need the platform's host, and handler tests need fake
hosted operations; those are handled in
[fake hosted operations in tests](fake-hosted-operations-in-tests.md).

## Goal

Target and adapter selection for explicit platform applications follows what the platform
declares:

- With no `--target`, a platform that declares exactly one adapter uses that adapter's profile
  for `check` and `test` (and, for consistency, `run`/`build`/`emit` if the same choice is
  suitable; decide and document).
- `laminar test --target go` honours the selected target on an explicit platform instead of
  forcing `native`.
- `laminar test --target reference` runs pure test blocks in-process on the reference evaluator
  with the platform's contract and modules selected. Tests that call hosted operations are a
  failure naming the missing operation unless fakes are supplied (see the fake-hosted task).
- A platform with several adapters either checks every declared profile by default (reporting
  which profile each diagnostic belongs to) or requires `--target` with a usage message listing
  the supported profiles. Decide which is cleaner; do not silently pick `c-native`.
- For compiled platform tests, decide how they assemble: run the test dispatch through the
  platform adapter's generated host when possible, or report a clear unsupported-target message
  pointing at the reference/fake path. The test must not select an adapter the platform lacks.

## Scope

- CLI target defaults and platform command flow in [`cli/laminar.ts`](../../../cli/laminar.ts),
  [`src/platform-target.ts`](../../../src/platform-target.ts) and
  [`src/platform-project.ts`](../../../src/platform-project.ts).
- Reference test path (`runTestsSplit`/`selectTestsSplit` and `runPlatformCommand`'s test
  branch) and compiled test path ([`src/compiled-test-runner.ts`](../../../src/compiled-test-runner.ts))
  if compiled platform tests are included.
- Usage/help text, `platform/unsupported-adapter` and `platform/unsupported-target` messages.
- Tests for single-adapter and multi-adapter platforms, `--target` honoured, clear errors for an
  unsupported target, and `--filter`/`rejects` blocks still working. Include the go-chat app as a
  fixture where practical (a pure test can be added for the `Command` round trip).
- Update the target table in the platform-author guide and the CLI usage text.

## Done when

- `bun run laminar check examples/platforms/go-chat/apps/chat.lm` succeeds without `--target`.
- `bun run laminar test` on that application can run a pure `test` block (for example a `Command`
  or `Event` round trip) with the inferred adapter or `--target reference`, without needing a C
  platform adapter.
- Passing `--target` to `test` on an explicit platform is respected; an unsupported target names
  the platform's supported profiles.
- Multi-adapter behaviour is defined and covered by a test.

## Depends on

- [Fake hosted operations in tests](fake-hosted-operations-in-tests.md) for handler tests that
  invoke hosted operations; pure test blocks do not depend on it.
