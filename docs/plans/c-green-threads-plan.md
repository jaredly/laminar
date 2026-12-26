# Green threads for the C backend

Status: proposed. Written 2026-11-29, revised 2026-12-22 for platforms, and 2026-12-26 for the async plan. This
extends the concurrency model described in [concurrency.md](../done/concurrency.md) to generated C. It does not
change the language's ownership rules.

Tasks are part of the language now. `~async f(x)` starts a task and gives an owned lens on it, `Task.await`,
`Task.cancel` and leaving scope end it, and `Task.detach` releases it (see the [async plan](../done/async-plan.md)
and [`src/frontend/task-library.ts`](../../src/frontend/task-library.ts)). Channels and `sleep` are runtime services,
which a platform declares as `!Async` operations (`Channel.put`, `Clock.pause`) and maps in its adapter, with
`"scheduler": true`. `examples/platforms/async-cli` does this for Go and TypeScript. So the target of this plan is a
`c-native` adapter for a platform like that one. C still rejects tasks (`unsupported-async`), and the platform
boundary refuses a waiting program on C without a scheduler (`boundary/no-scheduler`).

## Direction

Implement tasks with runtime-managed, stackful green threads: the natives `taskStart`, `taskWait`, `taskEnd` and
`taskDetach` (`src/runtime-imports.ts`), with the same task order as the reference evaluator. Start with many tasks
on one native worker thread, then add an optional parallel runtime with multiple workers.

Go uses the latter model: its scheduler multiplexes goroutines across native threads, allowing
tasks to run on multiple cores. Green threads reduce the cost of each task; they do not remove
the need for native threads underneath. See the [Go runtime scheduler notes](https://go.dev/src/runtime/HACKING).

Separate task concurrency from parallel execution:

| Runtime mode | Tasks | Parallel execution | Reference counting |
| --- | --- | --- | --- |
| Sequential | One main task | No | Ordinary RC |
| Cooperative | Many tasks on one native worker | No | Ordinary RC |
| Parallel, later | Many tasks across multiple native workers | Yes | Atomic RC |

The first milestone is the cooperative runtime. It should support concurrent tasks, channels,
timers, and eventually network I/O without imposing atomic reference counting on those programs.
CPU-bound tasks will interleave, but will not execute on multiple cores.

## Existing contracts to preserve

- `~async f(x)` becomes `taskStart` of a closure that calls `f` with the evaluated arguments, which the starter
  gets a handle to at once. The closure still passes through normal callable representation inference, entries, and
  wrappers. A native that calls a closure it is given needs the call listed for each argument in `callsOnce`
  (`src/representations/native-callbacks.ts`), as Go does. C currently rejects tasks.
- A task owns its captures. Captures can move or share values, but cannot borrow the starter's
  stack. Mutable language data remains exclusive; immutable allocations may have multiple holders.
- Starting a task returns its handle immediately. Its result or error goes to whoever waits for it. A detached
  task must return `()` and throw nothing, since nobody would receive either.
- Channels are typed and unbuffered. Sending transfers ownership; receiving gives the receiver
  an owned value. A plain value is copied according to existing language semantics before transfer.
- Main returning ends the program, even if tasks remain blocked. There is no implicit join.
- A task may throw, and its errors go to its waiter. Cancellation is part of the language: a task marked for
  cancellation is unwound from its current or next wait, its cleanups run masked, and ending its lens waits until it has
  unwound. A C task must therefore be woken from any wait with a reserved `Cancelled` error, which its unwinding
  passes on. This proposal does not add channel closing or shared mutable language values.

The reference evaluator already has a cooperative scheduler in `src/eval-tasks.ts`. Use its task
and channel behavior as a semantic baseline, while allowing different runnable-task interleavings
and real elapsed time in C.

## Task representation and stack switching

Use stackful tasks so an ordinary generated C call can suspend inside a nested function without
rewriting every potentially blocking function into a state machine. A task contains its saved
execution context, stack allocation, runnable/waiting state, and scheduler links.

The scheduler owns a separate stack. Task completion switches back to it before reclaiming the
completed task's stack. Never free a stack while executing on it.

Evaluate a maintained context-switching library against a small platform-specific implementation
before choosing one. Required properties are supported native targets, compatible licensing,
guarded stack allocation, sanitizer integration, and a clear path to multiple workers. Standard
C11 alone does not provide the required independent stack-switching facility.

Initially use fixed-size, guarded stacks with an explicit overflow policy. Do not attempt Go-style
movable, growing stacks: generated C can retain addresses into its stack, and relocating it would
require substantially more compiler/runtime coordination. Make stack size configurable and measure
both reserved address space and committed memory before choosing a default.

Wasm needs its own suspension and stack strategy. Reject green-thread runtime selections for
Wasm initially rather than implying the native implementation is portable to it.

## Scheduling

Maintain a FIFO runnable queue, timer queue, and per-channel wait queues. A task runs until it
blocks, finishes, or reaches a scheduling checkpoint.

- `taskStart` materializes and transfers the callable on the starting task, then enqueues a new task.
  The new task invokes the existing callable entry/wrapper and consumes its captures normally.
- A task that is marked for cancellation throws at its next wait, even one that would not have had to wait. A send
  of a value that cannot be dropped is not a wait that is interrupted (async plan, "Being cancelled").
- `sleep` parks the task until its deadline. Waiting uses the scheduler's timer mechanism rather
  than blocking the worker. Define normalization of negative, non-finite, and oversized durations
  consistently with the language contract.
- Channel send and receive park the current task when no counterpart is waiting. A rendezvous
  transfers the value exactly once and makes the counterpart runnable.
- When no task is runnable, wait for the next timer or I/O event. If every remaining task is
  waiting on channels and no external event can make progress, report deadlock.

Compiler-inserted checkpoints at loop backedges and suitable call boundaries prevent generated
CPU-heavy code from monopolizing the worker. Checkpoints may yield only where local values and
ownership state are valid. Reference-count operations and final destruction must not yield midway
through their lifetime protocol. Arbitrary foreign C code cannot be made cooperative this way.

Start with explicit blocking points to establish the runtime, then add checkpoints before claiming
fairness for CPU-bound programs. Signal-driven preemption is outside the initial scope.

## Channels and I/O

Generate channel payload adapters from concrete layouts so the runtime can transfer values without
knowing their language representation. Cover strings, vectors, boxed unions, callable values, and
closures carrying owned cleanup state. A blocked sender retains ownership until rendezvous; no
queued message may point into storage that the sender can invalidate. Preserve the current channel
handle representation unless a separate ABI change is justified.

The single-worker runtime needs no mutex around scheduler-owned channel queues. Use predicate-based
wait protocols and explicit ownership states that can later be protected by synchronization in the
parallel runtime.

**Network calls belong to the platform's C host**, not to the compiler. A hosted operation declared `!Async`
may block on Go, and may return a promise on TypeScript, which parks its task. C has neither, so a host operation
that blocks stops every task. C needs a way for a hosted operation to park its task and be resumed when the host is
ready, in the form the TypeScript and Go contracts already use: a `!Async` operation is told when its task is cancelled
(an `AbortSignal` on TypeScript, a `context.Context` on Go). That is a boundary contract change and should be designed
before phase 4. Timers and channels do not depend on it.

With that contract, network operations must use nonblocking sockets and an event loop: an operation that would block
registers interest, parks its task, and retries when ready. Timers and I/O readiness must share the
scheduler's idle wait so neither stalls the other. Readiness does not guarantee the retry succeeds.

Synchronous stdin, filesystem operations, DNS, and foreign calls can block
the only worker. Initially document those limitations explicitly. An eventual blocking-operation
pool must receive isolated requests and return completions; it must not manipulate ordinary-RC
language objects concurrently. Do not add a `c-native` adapter to `demo-net` until its
network operations can park.

## Reference counting

Cooperative tasks on one worker can retain ordinary RC, provided all language heap access stays
on that worker and no context switch occurs inside a lifetime operation. Concurrent task lifetimes
alone do not require atomic counters. Parallel execution across workers does.

For the later parallel runtime, atomic increments and decrements are only part of the work:

1. Replace the current check-uniqueness, destroy-children, release-parent pattern with a final-release
   operation. Exactly the thread whose decrement releases the last reference destroys the contents
   and frees the allocation. Two holders can otherwise both observe a shared count and skip child
   destruction before freeing the parent.
2. Audit consuming operations that choose whether to move or copy fields based on uniqueness.
   In particular, closure invocation must not make inconsistent decisions for successive captures
   as other holders disappear. A shared-path copy still needs to dispose of the original contents
   if its eventual release becomes the final one.
3. Use an explicitly aligned allocation header supporting the selected counter type. Audit all
   allocations, including strings, vector buffers, boxed union payloads, environments, and
   restoration storage.
4. Use documented atomic ordering: relaxed retains and an acquire/release decrement for final
   destruction are a starting point. Thread publication and channel transfer require their own
   synchronization. Guard counter overflow. Established reference-count ordering is explained in
   the Rustonomicon's [clone](https://doc.rust-lang.org/nomicon/arc-mutex/arc-clone.html) and
   [drop](https://doc.rust-lang.org/nomicon/arc-mutex/arc-drop.html) discussions.
5. Make allocation accounting and other runtime globals thread-safe. Keep heap reclamation separate
   from user cleanup callbacks, which may themselves perform blocking language operations.

Keep one counter policy per build initially. Do not dynamically turn ordinary counters into atomic
counters when a second worker starts. Mixing modes for shared allocations or exchanging managed
objects between incompatible runtimes is unsupported.

## Configuration and embedding

The platform adapter selects the runtime; there is no CLI flag. `"scheduler": true` on a `c-native`
adapter includes the cooperative runtime, and an adapter without it stays sequential and pays nothing.
`src/boundary/validate.ts` already rejects programs that reach a suspending service without a
scheduler. A later parallel mode would be another value of the same adapter field.

The choice must be part of target identity and specialization keys, and emitted code must state its
runtime requirements. The runtime itself belongs in the C backend (`src/backends/c/`), linked by its
assembly driver.

Treat native executable support as the first milestone. Repeatable entries, such as a
host-owned game loop, additionally need an
explicit runtime lifecycle: how the host drives the scheduler, whether exports may be reentered,
and how outstanding tasks are stopped before teardown. Initially reject a
scheduler on repeatable entries until that contract exists. Cooperative mode does not permit concurrent host access to
managed values; parallel mode still does not permit unsynchronized mutation of the same value.

The generated executable adapter currently checks that `live_contexts` is zero on return. That
conflicts with main exiting while background tasks remain alive. Preserve process-exit semantics,
and keep strict leak assertions for tests that explicitly complete their tasks. Do not add an
implicit production join merely to satisfy allocation accounting. Process exit does not promise
to execute cleanup in abandoned tasks.

## Implementation sequence

1. **Runtime contract and configuration (complex).** Allow `scheduler` on a `c-native` adapter. Specify
   stack ownership, blocking points, main exit, and deadlock behavior. Select the context-switching
   implementation after a small native/sanitizer feasibility check.
2. **Stackful task runtime and task lowering (complex).** Implement task creation, runnable queue,
   trampoline, completion, and stack reclamation for `taskStart`, `taskEnd` and `taskDetach`. Reuse existing callable
   wrappers. Handle allocation and context-creation failures as external failures with a message, like out of memory.
3. **Timers, typed channels and cancellation (complex).** Implement the `clock.sleep` and `channel.*` services, and the
   wake-up with the reserved `Cancelled` error. Add parking/wakeup and payload transfer. Run the existing shared
   task corpus (`test/backend/async-samples.ts`, enabled per target in `asyncBackends`) on native C, preserving
   ownership and owned-lens cleanup behavior.
4. **Fairness and host integration (complex).** Add compiler checkpoints, the parking contract for
   hosted operations, and an event loop. Then add the `c-native` adapter to `demo-net` and run its
   server examples.
5. **Validation and measurement (simple).** Stress many waiting tasks, deep calls, nested tasks, stack
   limits, main exit, deadlock, and cleanup. Measure task creation, stack memory, context switches,
   channel throughput, and checkpoint overhead against sequential C and the Go backend.
6. **Parallel runtime (complex).** Fix final-release and consuming ownership protocols, add atomic RC,
   synchronize scheduler/channel/global state, then introduce multiple workers. Begin with a simple
   shared runnable queue; add work stealing only when measurements justify it. Decide task migration
   and foreign thread-affinity rules explicitly.

## Verification and performance criteria

Use the existing task samples and checker rejection cases; add tests for shared nested values,
closures sent as jobs, owned cleanup, blocked senders, recursive task creation, and runtime failures.
Use channel handshakes rather than elapsed sleeps to assert ordering. Run AddressSanitizer/UBSan
with the stack-switching support required by the selected implementation. For the parallel runtime,
run ThreadSanitizer separately and stress simultaneous final releases and invocation/disposal.

Benchmark ordinary RC and atomic RC on identical single-worker workloads before attributing a cost
to parallelism. Also measure allocation volume, deep copies, sharing contention, and multicore
scaling. Ownership transfers can avoid retain operations; performance-sensitive programs do not
automatically need to abandon automatic memory management.

Later escape analysis could keep ordinary counters for allocations proven to stay on one worker.
That optimization, growing stacks, work stealing, and structured fork/join are separate follow-up
work. The initial goal is useful cooperative concurrency with the current ownership model and no
atomic-RC tax.
