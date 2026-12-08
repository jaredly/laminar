# Design note: the concurrency contract for platform entries

Status: design note (2026-12-08), written in stage 0 of
[platforms phase 6](platforms-plan-phase6.md). It answers the four questions of settled decision 5
so stage 5 (`go-http`, sequential), stage 6 and stage 7 (concurrent entries, `worker-queue`) can be
built on a stated contract. The first slice of each platform stays sequential; nothing here blocks
it.

## What exists (measured, not assumed)

| Fact | Evidence |
| --- | --- |
| A hosted operation is synchronous (`convention: 'sync'` is the only one supported). | `src/boundary/types.ts`; `boundary/suspending` is emitted for any export that can suspend or needs a scheduler on `c-native`, `go-native`, `emscripten-*` (`test/platforms/runtime-services.test.ts`). |
| Only the TypeScript profiles (`ts-node`, `ts-browser`) own a scheduler. Their exported wrapper drives it to completion synchronously (`rt.runProgram`); main-task completion ends the run and drops outstanding tasks. | `test/platforms/phase4.test.ts`, `examples/platforms/async-cli`. |
| An instance serves one entry at a time. A second entry while one runs, a re-entrant entry from a hosted operation, a second entry on a `single` instance that finished, and `Destroy` while running all return `LifecycleError`. On Go the state is a compare-and-swap (eight goroutines race one instance: one `Ok`, seven `LifecycleError`). | `test/boundary/conformance.test.ts` and the rich C and Go hosts; stage-0 fixture confirms a second entry on C returns status 3. |
| ts-node has **no** guard: a hosted operation that re-entered `platformRun` recursed until the host table filled and the run ended as an unexpected failure. | Stage-0 spike (`REENTER`); no test pinned, because the right behavior is `LifecycleError`. |
| A fatal outcome poisons the instance; a checked error that stays inside the program does not. A trap (deferred type error) and a host fatal run **no** cleanup, so handles the program owned leak and the host must reclaim them. | Stage-0 fixture (`deferred-trap`, `host-fatal`). |
| Laminar has no shared mutable state between instances; lens restoration and `inject` scopes are entirely inside one call; an exported wrapper cannot take `needs`. | `ts-export` rejects `needs`; checker rules. |

## Decisions

### 1. Concurrency is isolated instances, not tasks inside one instance

A concurrent host (a `go-http` listener) serves overlapping requests by running **one entry per
instance, on several instances**. Each instance is the existing single-flight object, so the
guarantees above hold per instance with no new runtime machinery:

- Each instance has its own program state: dependency contexts, lens restoration and scheduler
  state are **per entry** by construction (an entry starts from `Ready`). Nothing is shared between
  instances.
- A pool of size 1 is exactly the sequential slice of stage 5, so stage 7 only widens a number.
- No scheduler work, no suspending convention and no per-task isolation are needed on the native
  profiles. `boundary/suspending` keeps rejecting Laminar tasks there, and the platforms in this
  phase do not need them.

*Rejected for this phase:* a fresh Laminar task per callback inside one native instance. It would
need a suspending completion convention, host-driven scheduler wakeups and per-task
dependency/lens isolation on C and Go. Those are compiler and runtime changes with no measured
use case; they are listed under deferred work.

### 2. Host-driven wakeups are events, not suspended operations

A Laminar task never waits for the host to wake it. Timers, queue messages and signals are
**host events**: the host decides a handler should run and enters the exported wrapper (`onTimer`,
`onMessage`) with the event as data and, if needed, a lent resource or a serialized state snapshot
(see the borrowed-lending note). The TypeScript scheduler (tasks, channels, `sleep`) remains a
TypeScript-only facility that runs to completion inside one entry; it does not interact with host
events and is not used by `go-http` or `worker-queue`.

### 3. Shared host resources need a declared concurrency mode

A resource handle may be lent to entries on different instances only if the host synchronizes it.
Each platform resource documents one of:

- **exclusive** (default): a second concurrent borrow is answered by the host with a checked
  error where the operation has an error channel and a distinct host failure otherwise
  (`sqlite` answers `Misuse("connection in use")`);
- **synchronized**: the host serializes access internally (for example a mutex per connection).

Generation-tagged handle tables make this checkable by the host; the compiler does not enforce it
(hosts are trusted foreign code).

### 4. Shutdown, cancellation and failure

- **Shutdown with outstanding work.** The host stops delivering events, waits for every in-flight
  entry to return (an instance in `Running` cannot be destroyed: `Destroy` returns `LifecycleError`),
  then destroys instances and releases host-owned resources. Entries do not outlive `Destroy`.
- **Cancellation.** Not preemptive. An entry cannot be interrupted; a platform that needs
  cooperative cancellation adds a synchronous hosted poll (`Context.cancelled(~ctx): Bool`) that the
  handler checks at its own points, and the host times out by abandoning (never reusing) a stuck
  instance. Abandoned instances count as leaks in the host's shutdown report.
- **Failure under concurrency.** A checked error that stays in the program returns data and leaves
  the instance reusable. A fatal outcome poisons **only that instance**; the host discards it,
  reclaims anything it had lent or that the entry created (a trap runs no cleanup), and takes a
  fresh instance. Resources a failed entry only borrowed are unaffected, but any open transaction
  on a lent connection is the host's to roll back before the next lend.
- **Re-entry.** Entering any instance (including another one) from a hosted operation is
  unsupported and unspecified except for the same instance, where it is `LifecycleError`. ts-node
  must add the guard (stage 4 owns it, since lending needs it).

## Conformance rules (stage 5 and 7 tests)

1. Overlapping entry on one instance is `LifecycleError` on every adapter that opts in; adapters
   that do not support concurrency fail the same way and are listed in the platform's support
   table (the gate's "documented error").
2. N concurrent requests on a pool of N instances produce the results a sequential run produces
   (order-insensitive), and a fatal in one does not change the others.
3. Shutdown while requests are in flight completes them and then reports zero live handles; a
   handler that never returns is reported at shutdown, not silently dropped.
4. No host retains a borrow: after an entry returns, the lent handle is used only through the
   host's own table.

## Deferred

Laminar tasks across native entries, suspending hosted operations on C and Go, host wakeups that
resume a suspended program, cross-instance channels, and any shared mutable state between
instances. Each needs a measured use case and its own contract before work starts.
