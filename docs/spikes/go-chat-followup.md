# Triage: go-chat tasks that need a plan vs. direct implementation

From the [go-chat README](../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar).
The tasks themselves are in `docs/tasks/`; the [standard-library plan](../done/standard-library-from-go-chat.md)
covers the earlier items (compiler bugs, standard library, codecs and typed rows).

## Needs a plan (or a short design note first)

- **Catch or-patterns** ([`catch-or-patterns.md`](../done/tasks/catch-or-patterns.md)): grammar, binder agreement across alternatives, ownership/modes, exhaustiveness and shared-body lowering across backends. Multi-part language change; plan first.
- **Mutual tail calls** ([`mutual-tail-calls.md`](../done/tasks/mutual-tail-calls.md)): choose SCC dispatcher vs. trampoline, result/error representation, C scope, cleanup and interactions with the existing tail-call pass. Plan first.
- **Effect-row reuse** ([`effect-row-reuse.md`](../done/tasks/effect-row-reuse.md)): named rows across modules/contracts vs. effect polymorphism; touches checker solver, contract syntax and diagnostics. Needs a design plan.
- **Shared-state server orchestration** ([`shared-state-server-orchestration.md`](../tasks/shared-state-server-orchestration.md)): spike one-instance entry/task/channel model, lifecycle/shutdown and possible compiler gaps before refactoring go-chat. Plan and spike first.
- **Fake hosted operations in tests** ([`fake-hosted-operations-in-tests.md`](../done/tasks/fake-hosted-operations-in-tests.md)): choose where fakes live/manifest field, loading API, per-test isolation and missing-fake reporting. Short plan.
- **Nested boundary type names** ([`nested-type-binding-names.md`](../done/tasks/nested-type-binding-names.md)): source-name/collision policy and whether Go only or C/TypeScript too. Short plan; Go-first scope is smaller.

## Can be addressed directly

- **Operator line breaks** ([`operator-line-breaks.md`](../done/tasks/operator-line-breaks.md)): localized grammar, generated parser/tree-sitter and formatter change; edge-case decisions are listed in the task.
- **Check/test target selection** ([`platform-check-test-targets.md`](../done/tasks/platform-check-test-targets.md)): CLI/profile selection and diagnostics; only a small explicit choice on multi-adapter and compiled-test behavior.
- **Go module vendoring** ([`go-module-vendoring.md`](../done/tasks/go-module-vendoring.md)): one prepare command plus a better missing-vendor diagnostic; assembly stays offline. Direct once the command shape is picked.

## Suggested order

1. Direct quick wins: check/test targets, operator line breaks, module vendoring.
2. Short plans: fake hosted operations (after targets), nested type names, effect-row reuse.
3. Larger plans: mutual tail calls, catch or-patterns, shared-state orchestration.
