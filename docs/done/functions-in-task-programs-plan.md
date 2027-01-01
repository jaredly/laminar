# Functions in programs that use tasks

Status: complete (phases 1 to 3). Implements the task [`docs/done/tasks/functions-in-task-programs.md`](tasks/functions-in-task-programs.md).

## Goal

A TypeScript program that uses tasks or channels compiles entirely to generators (`usesTasks` in
`src/execution-behavior.ts`). Today every function type at its ABI 3 boundary is rejected with
`boundary/suspending`, because a host calling one of the program's functions would receive an
unstarted generator. Admit a function whose closed effect row contains no suspending effect, let
the host call it directly, and keep rejecting a function whose effects include a suspending one,
naming the effect.

## Design decisions

1. **Suspending effects come from runtime metadata.** A platform's runtime service binding
   (`RuntimeServiceBinding.behavior`) says whether the service suspends or needs the scheduler.
   Each such binding already declares its effects. `programSuspendingEffects(program)` returns
   those effect names and whether every suspending operation in the program is attributed to a
   bound service:
   - `names`: the declared effects of bindings with `behavior.suspends || behavior.scheduler`.
   - `complete`: false when the program reaches a task native or detached call that no bound
     service explains (legacy ambient-task programs), or when a suspending binding declares no
     effect at all. In that case a closed effect row cannot prove a function synchronous, so the
     old blanket rejection stays.
   - `validateServiceBinding` also rejects a suspending service with no declared effect as a
     defense; the existing slot-count check already makes this unreachable for current templates.
2. **Admission is by effect row.** `resolveFunction` in `src/boundary/transfer.ts` checks only
   whether the complete effect list of the function type contains a suspending name (from
   `spec.suspendingEffects` plus `programSuspendingEffects` when the interface is the reference
   interface). A match fails with `boundary/suspending` and the message names the effects using
   `effectDisplayName` (the readable `Clock.Pause` spelling, not the raw identity). An open row
   still fails with `boundary/function-effects`; an unattributed task program keeps
   `boundary/suspending` for every function type. `checkSignature` for exported entries and
   hosted operations keeps using only `spec.suspendingEffects`, because an entry may name a
   suspending effect on the TypeScript scheduler-driving profiles (e.g. `async-cli`'s
   `platformRun`).
3. **Closures get two ways in.** In suspending mode every closure created by `rt.closure` is
   directly callable: a plain call runs the factory's generator to completion and traps with a
   new `LaminarTrap` code `unexpected-suspend` if it ever yields. Laminar code calls the same
   closure through `rt.call`, which looks up a raw invocation in a WeakMap (`rawInvokes`) and
   `yield*`s the generator, preserving suspension. This is deliberately not gated on a
   compile-time effect test: IR effect sets for closures inside generic functions can be open or
   point at unresolved body effect variables (`mk(f) { fn () { f() } }`), while the boundary
   admits or rejects the instantiated function type. Making every closure dual-path is sound:
   host calls are only admitted for non-suspending types, and a host call that does suspend
   traps instead of returning a generator. `rt.call` already tolerates both plain values and
   generators, so Laminar call sites do not change.
4. **First-class globals are wrapped.** A top-level definition, native or hosted operation used
   as a value is not created by `rt.closure`; in suspending mode it is a generator function (or
   a generator-wrapper for natives). When a `global` instruction produces a first-class value,
   the TS lowering wraps its reference with `rt.direct(...)`. `rt.direct` caches a plain wrapper
   that settles its result like a direct closure (runs a `Run` to completion, traps on yield) and
   records the raw callee in `rawInvokes`, so `rt.call` still runs the generator for Laminar.
   This is gated on `m.suspending`: programs without tasks emit no `rt.direct` and the same
   closure creation code as before.
5. **Host-supplied functions are already callable.** Laminar calls function values through
   `yield* rt.call(...)`; `rt.call` invokes them and accepts a plain return without yielding. A
   host JavaScript function therefore works, including when stored in records or lists. Tests
   cover this on both sides for task programs.
6. **Scheduler and entry rules stay as they are.** Direct host calls skip the entry guard
   (decision 5 of the functions plan); hosts call handlers only outside an active entry or from
   inside a hosted operation. A handler that starts a task requires the task's suspending effect
   and stays rejected by the boundary. No new entry guard or scheduler change is needed.

## Phases

### Phase 1: suspending effect attribution and boundary admission (complex) — complete

- In `src/execution-behavior.ts` add `SuspendingEffects` (`{ names, complete }`) and
  `programSuspendingEffects(program)`. Walk all units as `usesTasks` does:
  - collect `binding.effects` for bindings whose `behavior.suspends || behavior.scheduler`;
  - mark `complete = false` when such a binding declares no effect, when a detached call's
    `taskOperation` is not a suspending bound operation, or when a `global`/`native` instruction
    resolves to a native whose `nativeSemantics` suspends or is in category `task` without a
    binding.
  - A bound runtime service (`instruction.instance.definition` matches a `runtimeAuthority`
    binding) is attributed.
- In `src/runtime-services.ts` (`validateServiceBinding`) add an explicit error for a suspending
  service whose `effects` list is empty (defense in depth).
- In `src/boundary/transfer.ts`:
  - replace `TransferPolicy.usesTasks` with
    `unattributedTasks?: boolean` and `functionSuspendingEffects?: ReadonlySet<string>`;
  - in `resolveFunction`, keep the old blanket rejection only when `policy.unattributedTasks`;
  - after `functionEffects` succeeds, compute
    `effects.filter(name => (policy.functionSuspendingEffects ?? policy.suspendingEffects).has(name))`
    and fail with `boundary/suspending` when nonempty, naming them in `message` and `help` using
    `effectDisplayName`.
- In `src/boundary/validate.ts`, compute `programSuspendingEffects(program)` for the reference
  interface, pass `unattributedTasks: usesTasks(program) && !complete`, and set
  `functionSuspendingEffects` to the union of `spec.suspendingEffects` and the runtime names.
  Leave `checkSignature`'s use of `suspendingEffects` unchanged.
- Update tests that asserted the old blanket rejection:
  - `test/boundary/function-values.test.ts` section 5: programs using tasks/channels now accept
    function types whose effects are `={![]}>`; add a case with a function whose effects include
    a task/clock suspending effect and assert `boundary/suspending` names the readable effect.
  - `test/ts/retained-values-calls.test.ts` `tasksDiagnostics`: the `={![]}` function is
    admitted; add an `applySuspending` wrapper with `Task.Fork` (or the platform's suspending
    effect) and assert `boundary/suspending` names it.
  - `test/boundary/retained-values-conformance.test.ts` "rejects a program that uses tasks at
    compile time on both profiles": change it to reject a function type carrying the suspending
    effect, asserting the message names the effect; the running task-platform scenario is added
    in phase 3.

Mark phase complete and add an "As built" note when done.

As built: `programSuspendingEffects` returns the deduplicated declared effect identities of
suspending/scheduler bindings as `names: readonly string[]` alongside `complete`; it walks every
unit, attributes bound services by `instance.definition` in `runtimeAuthority.bindings`, and
checks detached spawn `taskOperation`s and unbound task/suspending natives.
`validateServiceBinding` rejects a suspending service with an empty `effects` list before the
template slot-count check. `resolveFunction` keeps the blanket rejection only for
`unattributedTasks`, then reports matched suspending effects with `effectDisplayName` in both
`message` and `help`; `checkSignature` still uses only `policy.suspendingEffects`. `validate.ts`
computes the runtime effects once for the reference interface and sets `functionSuspendingEffects`
to the union with `spec.suspendingEffects`. The updated tests admit empty-effect functions in
task programs and reject function types carrying `Clock.Pause` / `Task.Fork`, checking the
readable effect name in diagnostics.

### Phase 2: dual-path closures and directable globals in the TS runtime (complex) — complete

- In `src/backends/ts/runtime.ts`:
  - add `rawInvokes = new WeakMap<Function, (...args: never[]) => unknown>()` and
    `settleDirect(value)`: if `isRun(value)`, call `.next()`; return its value when `done`, else
    `trap('unexpected-suspend', ...)`.
  - change `rt.closure` so the returned function is the direct wrapper: it performs the affine
    `used` check and calls the factory function's result; in `suspending` mode it settles with
    `settleDirect`. Store the raw invocation (the affine-checked factory call returning the
    generator) in `rawInvokes` for the returned function. `clone` keeps producing an equivalent
    dual-path closure.
  - `rt.call`: invoke `rawInvokes.get(fn) ?? fn` and yield its result when `isRun`, otherwise
    return it. This makes Laminar's calls keep suspending while host calls settle.
  - add `rt.direct(fn)`: cached plain wrapper that settles `rawInvokes.get(fn) ?? fn(...args)`
    and registers the raw callee in `rawInvokes`. Export it on the runtime object.
  - `rt.supply` keeps sharing closure states for copy/dispose, but must not make `rt.call` bypass
    the supplied wrapper; leaving the supply result out of `rawInvokes` achieves this.
- In `src/backends/ts/lower/instructions.ts` `lowerGlobal`: when `m.suspending`, wrap the
  printed global reference with `rt.direct(...)` for every first-class global value (both the
  non-`directGlobals` and inline branches). Do not wrap direct-call callees (`calleeText`
  already prints the definition reference directly) and do not wrap anything when
  `!m.suspending`.
- Add focused tests:
  - a runtime unit test (in an existing TS runtime test file, e.g. `test/ts/phase0.test.ts`):
    a direct closure runs to completion in suspending mode, `rt.call` yields a scheduler request
    from a suspending closure, and a direct host call that yields throws `LaminarTrap` with code
    `unexpected-suspend`;
  - in `test/ts/library-tasks.test.ts`, add a case in the library-exports-over-tasks suite whose
    exported function returns a closure with captures and whose host consumer calls it directly
    (returns a number, not a generator), and whose exported function calls a JavaScript function
    the consumer passes in. Before this phase the returned closure would hand back a `Run`
    object, so the test exercises both dual-path closure entry points. (The production platform
    conformance across `ts-node`/`ts-browser` and ordinary/optimized builds is phase 3.)

Mark phase complete and add an "As built" note when done.

As built: `settleDirect` advances a `Run` once, returning its value on completion and trapping
with `unexpected-suspend` otherwise. `rt.closure` now returns the direct wrapper in suspending
mode (the raw affine-checked invocation otherwise) and registers that raw invocation in
`rawInvokes`, with `clone` producing the same dual-path closure. `rt.call` invokes
`rawInvokes.get(fn) ?? fn` and yields a `Run`, leaving `rt.supply` out of `rawInvokes` so its
context wrapper still runs. `rt.direct(fn)` caches a wrapper keyed by the raw callee, settles
direct calls, and registers the raw callee in `rawInvokes`; it is exported on the runtime object.
`lowerGlobal` wraps first-class global references with `rt.direct(...)` only when `m.suspending`,
so non-task modules emit no `rt.direct`. Runtime tests in `test/ts/phase0.test.ts` cover direct
settling, `rt.call` delegation, `unexpected-suspend`, copied and supplied closures, and
`rt.direct`; `test/ts/library-tasks.test.ts` adds an exported task library that calls a
consumer-supplied JS function and returns a captured closure the consumer calls directly.

### Phase 3: end-to-end task platform conformance, docs and task closeout (simple) — complete

- In `test/boundary/retained-values-conformance.test.ts`, parameterize `functionWorkspace` to
  add a tasks variant (same `FUNCTION_APP` plus an import of `pf.Task` and an unused
  `startTask :: () ={!Task.Fork}> mut ()` calling `Task.launch`; same
  `FUNCTION_HOST_COMMON` and host entry files as the non-task workspace; platform manifest adds
  the `Task` module and the `task.spawn` runtime service). Run `buildArtifact` for `ts` and
  `ts-browser` in both `optimize: false` and `optimize: true`, and assert the full
  `expectFunctionReport` output. Assert the host entry source is byte-identical between the
  non-task and task workspaces.
- In `test/boundary/function-values.test.ts` (or the conformance test), add an assertion that a
  suspending function is rejected with the effect name in the message for a platform with a task
  service.
- Update `docs/platform-author-guide.md`:
  - in the ABI 3 Functions section, replace the blanket task rejection bullet with: functions
    in programs that use tasks/channels cross when their closed effect row has no suspending
    effect; the host calls them directly, a host call runs to completion and traps with
    `unexpected-suspend` if it yields; functions whose effects include a suspending effect are
    rejected with `boundary/suspending` naming the effect; host-supplied JS functions are called
    through the call bridge and work the same;
  - update the "Availability and what stays out" residual-task sentence accordingly.
- Update `docs/done/tasks/functions-in-task-programs.md` status to complete with a link to this plan.

Mark phase complete and add an "As built" note when done. After all phases: run format,
typecheck, targeted tests, then move the plan to `docs/done/`.

As built: `functionWorkspace({ tasks })` writes the tasks variant with `platform/Task.lm`
(`type Task = {}`, `effect Fork`, `hosted launch`), exposes `[Host, Task]`, adds `Task` to the
manifest modules, and attaches the `task.spawn` runtime service (`slots: { spawn: 'Task.launch' }`)
to both `ts-node` and `ts-browser` adapters while keeping `entries`, `Host.lm` and the host entry
files unchanged. `FUNCTION_TASK_APP` adds `import pf.Task` and an unused `startTask` that calls
`Task.launch`. A new describe builds the tasks workspace for both targets in ordinary and optimized
builds and asserts the full `expectFunctionReport(..., false)` result; the host entry sources are
asserted byte-identical between the non-task and task workspaces. (`bindings.ts` is not compared
byte-for-byte because its doc comments embed each workspace's temp path; its function declarations
are asserted instead.) `docs/platform-author-guide.md` now states the effect-row admission rule,
the `unexpected-suspend` trap, the `boundary/suspending` rejection naming the effect, and that
host-supplied JS functions work through the call bridge, in both the Functions and Availability
sections. `docs/done/tasks/functions-in-task-programs.md` is absent from this worktree (untracked in the
main checkout), so its status was not updated here. Test runs for the conformance function suites,
`function-values.test.ts` and `retained-values-calls.test.ts` pass on both profiles.

## Test commands

```sh
bun test ./test/boundary/function-values.test.ts
bun test ./test/boundary/function-bindings.test.ts
bun test ./test/boundary/retained-values.test.ts
bun test ./test/boundary/fingerprint.test.ts
bun test ./test/boundary/retained-values-conformance.test.ts
bun test ./test/ts/retained-values-calls.test.ts
bun test ./test/ts/library-tasks.test.ts
bun test ./test/ts/phase0.test.ts
bun test ./test/platforms/runtime-services.test.ts
bun run typecheck
```

## Out of scope

Handlers that start tasks, a general entry guard for calls made while the scheduler is running,
per-function async coloring (option 3 in the task), C/Go/Wasm, and checked-error functions.
