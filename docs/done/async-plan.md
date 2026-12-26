# Plan: `!Async`, `async f()` and tasks that cancel

Status: done, 2026-12-26. From [async syntax](../tasks/async-syntax.md). Generators are a
[separate task](../tasks/generators.md) for after this lands.

## Goal

Calling an async function waits for it. `async f(x)` starts it instead, and gives an owned lens on a task:

```laminar
fn loadBoth(a, b) {
    let left = ~async fetch(a)
    let right = ~async fetch(b)
    (Task.await(~left), Task.await(~right))
}
```

If the first `await` throws, `right` leaves scope, so its task is cancelled and unwound before the error
goes on. `try Task.await(~left)` gives a Result, as `try` does for any call.

Works on the reference evaluator, TypeScript and Go. C and Wasm reject it, as they reject tasks now.

## Checked before writing this

A mock using today's language runs on the reference evaluator: `type linear Job(t, e)` holds
`[Ok(t), Err(e)]` from a short `try`, behind an owned lens, with
`wait :: (own ~Job(t, [...e])) ={[...e]}> mut t`. Errors from two jobs merge, and the second is ended when the
first throws. So the handle and its types need nothing new. Starting, waiting and cancelling do.

## Design decisions

**Decided with Jared:** a task is an owned lens, `async` follows Go for arguments, the platform decides
whether an operation is async, and tasks can be cancelled, both by `Task.cancel` and by leaving scope.

Cancelling a waiting task means unwinding it, so `Task.cancel` alone already needs the reserved throw below.
Leaving scope is then only a choice of default. Waiting instead would hide an error until every sibling is
done, and hang if one never is. Code that wants to wait says so with `Task.await`.

### Syntax

- `async` is a reserved word, and its operand must be a function or method call. The callee and arguments
  are evaluated by the caller, so their errors are thrown there and waiting in them blocks the caller.
- It produces a lens, so it is written like any other: `let t = ~async f()`, `~[async f(), async g()]`,
  `fn start(u) ~{ async fetch(u) }`. As a plain value it is an error that suggests the `~`.
- Arguments move or are shared, as for a closure. An owned lens may move in; a borrowed one is rejected.
- Pure mode rejects it (`pure-syntax`).

### Types

- `Async` is a builtin effect. Unlike other effects it says how a call behaves, not what the host allows,
  so it does not reopen [no builtin effects](no-builtin-effects.md). A platform must still
  list `!Async` in what it `requires`.
- `Task(t, e)` is a builtin linear, opaque type. `async f()` is `own ~Task(t, e)!Async`: ending it can wait.
- `Task.await :: (own ~Task(t, [...e])) ={[...e], !Async}> mut t`. It takes the lens, so awaiting twice is a compile error.
- `t` and `e` must be `Droppable`, since a cancelled task's result is thrown away. A task that opens a
  linear resource must finish with it inside the task.
- `f`'s effects are charged where it is started, `!Async` included. Effect sets have no subtraction, and the
  holder is `!Async` anyway.

### Cancellation is a reserved throw

Effects are erased before specialization, so `!Async` cannot drive unwinding in the backends. Checked errors
already have all of it: linear and lens checks, `Droppable` bounds on generic code, unwind steps and an ABI
on each backend. So:

- `!Async` in a function type also puts a reserved case, `Cancelled`, in its throws row. It is never written,
  and never shown except in IR dumps.
- `catch`, a catch-all arm and short `try` do not see it. It passes through and cleanups run.
- **Every async call is therefore a point where a throw may leave.** A bare linear value cannot be live across
  it, and lenses must be full. Diagnostics should say "may be cancelled here", not "throws".
- A written signature with an effect variable but no errors, `={!e, []}>`, refuses an async callback. That is
  right: it promises never to unwind. Inferred functions accept one.
- The program's main task is never cancelled, so the entry wrapper discharges the case.

### Running

- Cancelling marks the task and wakes it if it is waiting. It unwinds from its current or next waiting
  operation. A task that only computes is not interrupted.
- Ending the lens waits until the task has unwound, so nothing it owns outlives the scope. Cleanups run
  masked: they may wait, but are not themselves cancelled.
- If a task finishes before it is cancelled, its result or error is dropped.
- Leaving two tasks cancels them newest first, one at a time, like nested scopes.
- `Task.cancel :: (own ~Task(t, e)) ={!Async}> ()` ends the lens early, so it is only `fn cancel(own ~t) { () }`. It
  returns once the task has unwound. It takes the lens, so a cancelled task can never be awaited.
- **A task that is never used is an error** (`unused-task`), since a forgotten `await` would silently cancel the
  work. It applies when the name bound to a task is never mentioned again, or an `async` lens is dropped where
  it is made. `Task.cancel(~t)` says it was meant. A task used on only some paths is allowed. It is an error
  and not a warning because the checker has no warnings.
- `Task.detach :: (own ~Task((), [])) => ()` lets a task outlive its scope. It is never cancelled, and ends with the
  program. This replaces the platform's `task.spawn` service, with no compatibility path.
- Channels and `sleep` stay platform services, and become `!Async`.
- A platform operation declared `!Async` may wait or simply block. One that is not declared so must never
  suspend. The declaration is the same for every adapter.

### Not doing

- Compiling non-suspending TypeScript functions as plain functions. `!Async` makes it easier; see the
  [measurement task](../tasks/ts-async-coloring-measurement.md).
- Splitting an owned pair of tasks (rejected by the [lens spike](../spikes/composing-owned-lenses.md)).
- Tasks that borrow from their parent, and tasks on C ([green threads](../plans/c-green-threads-plan.md)) or Wasm.

## Phases

### 1. End composed lenses in reverse (simple) ✅ Done

From the lens spike: make `~(a, b)` end `b` first on every backend, as nested scopes do. It is wide but
mechanical, and must come first because the order becomes visible as the order tasks are cancelled.

Done when the owned lens and composed lens samples agree on every backend.

Notes from doing it:
- Reversing the finish order was not enough in the linear backend. Put-back also runs each part's
  end, so `putParts` and `putHeld` now put parts back last to first. Writes to plain storage are not
  observable, so this only changes when computed parts end.
- Also changed: the reference tuple and constructor lenses, the TS runtime and `finishView`, the Wasm
  `lens_finish` loop for tuples, and the Go and C constructs.
- Samples in `test/composed-lenses.test.ts` now expect the reverse order, and two samples show a pair
  ends as two nested lets do. `test/ts/phase0.test.ts` pinned the old order for aggregates.
- `test/linear-lowering.test.ts` snapshot `fst of two fst's` changed order. `test/wasm/cost-baselines.json`
  changed by the 7 bytes of the Wasm runtime change. Only those fields were edited, not the timings.
- The checked-in examples under `examples/` are not regenerated. Regenerating them at the old commit also
  changes them, so they were already stale and the emitter change does not affect them.
- Failing before this change, and unrelated: `test/ts/views.test.ts` (`bump` is 1238 bytes, ceiling 1235);
  `test/ts/phase6-corpus.test.ts` (enumeration); `test/owned-lens-execution.test.ts` wasm sample
  "a closure keeps an owned parameter after its function returns"; 19 `linear` cases of shared-value lenses
  in `lens-result-borrows`, `shared-lenses`, `readonly-lenses` and `linear-lens-reads`.

### 2. `!Async` and the reserved throw (complex) ✅ Done

- Add the builtin effect and put `Cancelled` in the throws row of any function type that names it. Keep it out
  of printed types, `catch` coverage and unreachable-arm checks, and out of short `try`'s `Err`.
- Make every handler pass it on, including catch-all arms. Discharge it in lens cleanups and at the entry.
- Mark `sleep`, channel send and channel receive `!Async` in the service templates, then update
  `demo-net`, `async-cli` and `test-platform`.
- Give the linear and full-lens errors their own wording for async calls.

Nothing can be cancelled yet, so programs behave as before. Done when checker tests cover: a linear value live
across an async call, a generic callback, catch-all and short `try`, an async cleanup, and hidden display.

Notes from doing it:
- **The case.** `CANCELLED` (`%cancelled`) in `src/core/semantic.ts`, listed in a throws row like any other. It has
  one argument that says whether it is there: `WAITS` (`Bool`) if it is, or `()`, which is also what an undecided
  variable becomes, so the case is then dropped from the row. So "may this callback wait" is an ordinary type
  parameter, specialization needs nothing new, and a call that cannot be cancelled costs nothing.
- **Hidden.** The case never enters the row a `catch` sees, nor any union. A `try` collects it apart (`Sink.aside`) and
  throws it on. A callback's open row `[...e]` splits into the case and the rest only where a catch-all, an async call
  or a thrown value needs that. So arms, exhaustiveness and `Err` needed no exceptions, and only printing filters it.
  The printed schemes of 1,600 functions taken from the tests are the same as before.
- **Two callbacks need not agree.** Whether a function may be cancelled is worked out by inclusion, as effects
  are, and not by making rows equal (`Solver.settlePresences`).
- **Signatures.** Where an arrow says nothing of its effects they are inferred, and so is the case. But a parameter whose
  errors are a closed list (`={!e, []}>`, `={e, []}>`) refuses an async callback. To accept one with any other
  effects, leave its errors open: `={!e, [...r]}>`. `={!Async, !e}>` does not do it, because an effect variable that only
  appears beside a name brings nothing. That limit is older than this, and Phase 8 should document it.
- **An inferred type can accept more than it prints.** `fn f(g) { try { g() } catch { _ -> 1 } }` prints
  `(() ={a, [], !e}> ...)`, and takes an async callback that the same signature written out refuses.
- **Dependencies.** An injected function may wait without a signature, though it may not throw without one.
- **In the IR**, `Elaboration.cancellations` marks each `try` and cleanup. Every `catch` whose body may be cancelled gets an
  arm that throws the case on, before the written arms see what is left. A cleanup and an entry discharge it by trapping
  with `internal/cancelled` (`src/typed-ir/cancellation.ts`). An entry gets a wrapper with the definition's name, and the
  definition becomes `<name>/cancellable`. A detached call and a bare top-level expression need nothing.
- **Boundary.** No adapter lists the case, so a hosted operation declared `!Async` keeps its error numbers. One was run on
  C, Go, TypeScript and direct Wasm.
- **`spawn`** keeps its signature `(mut () ={!e}> ())`. The service template lets the callback wait.
- **Stricter code.** The four servers needed no change and still serve on Go. Three tests did: a linear job held across
  the next `recv`, a lens emptied before a `recv`, and signatures that listed `!Sleep` without `!Async`.
- On Go, `sleep` and the channel operations now go through a callable that can return the error.

### 3. `async`, `Task` and the reference evaluator (complex) ✅ Done

- Grammar for `async` in lens position; regenerate the parser. Desugar to evaluated arguments, a closure whose
  body is a short `try`, and a task-starting primitive.
- `Task`, `Task.await`, `Task.cancel` and `Task.detach`, over runtime primitives to start, wait for, cancel and release a
  task. Write as much as possible in Laminar.
- The `unused-task` check, with a hint that names `await`, `cancel` and `detach`.
- In `src/eval-tasks.ts`: cancel requests, waking from each kind of wait, masking, and a parent waiting for a
  child. Deadlock detection must count a parent that waits for a cancelled child.
- Remove the platform's `Task` modules and the `task.spawn` service. Migrate the four `server*.lm` examples,
  `demo-net`, `async-cli` and the tests to `Task.detach`.

Until phases 4 and 5, compiled targets reject `async` with a clear message; they lose `spawn` for that time,
so land 3 to 5 together.

Done when samples cover: results and errors; `Task.cancel` and leaving scope, each before start, while sleeping, on both sides of a
channel, and after finishing; cleanup order; a cleanup that waits; nested tasks; and detach.

Notes from doing it:
- **The library.** `Task` is a Laminar module, `src/frontend/task-library.ts`, which joins a program that writes `async` or
  names `Task`, as `Schema` does. `~async f(g(x))` is `let $0 = g(x)` and `~Task.start(fn () { try f($0) })`
  (`src/frontend/desugar-async.ts`). A program may have a type `Task` of its own; `async` does not go by the name.
- **The primitives**, which only that module sees, are natives in `src/runtime-imports.ts`. A handle has the type `Chan(r)`,
  where `r` is `[Ok(t), Err(e)]`, so no backend needs a new layout. A target has them once `backends` lists it.

| Native | What it does |
| --- | --- |
| `taskStart(work)` | Makes a task that calls `work` once, and gives its handle before the task runs. The task gets a copy of the dependencies, and starts neither cancelled nor masked. `work` always says it may throw the reserved case, and throws nothing else |
| `taskWait(tasks)` | Waits for one task of a list to finish (phase 7; one task before that), and gives its position and its result, which it takes. Of several that have finished it takes the first to do so. Of no tasks it waits for ever. May be cancelled, which leaves the tasks alone |
| `taskEnd(task)` | Cancels the task, waits until it has finished, and drops what it gave. Only releases one that has finished or is detached. Performs `!Async`, but is never cancelled, so it has no error result |
| `taskDetach(task)` | Makes the `taskEnd` that follows do nothing to the task |

- **Being cancelled.** `taskEnd` marks the task. A task that is marked and not masked throws the case
  (`{tag: '%cancelled', items: [true]}`) from the wait it is in, or from its next one, before that does anything and even if
  it would not have had to wait. The waits are channel send and receive, `sleep`, `taskWait` and any
  hosted operation declared `!Async`. A wait that is over, as when a value was handed over, is not undone. So a task
  cancelled before it starts still runs up to its first wait, and deals with what moved into it.
- **Masks.** The `try` around a cleanup that may wait has `masked` in the typed, optimized and concrete IR. A target adds one to
  the task's mask when it enters `body`, and takes it off after. A mark made meanwhile shows at the first wait after.
- **Task order**, for TypeScript to repeat, is stated at the top of `src/eval-tasks.ts`. Started tasks, and those whose wait is
  over, go to the end of one queue. The starter runs on. Ending a task puts it in the queue before its holder, which joins
  when the task has finished. Waiting for a finished task, or ending one, does not give way.
- **Samples** are in `test/backend/async-samples.ts`. To run them on another target, add it to `asyncBackends` in
  `test/backend/backends.ts`. That also turns on every older task test. Until then `expectRun` checks that the target
  refuses `async`, with `unsupported-async`.
- **`unused-task`** looks at what a `let` binds. `let b = ~a` counts as a use of `a`.
- **A shared result** is copied inside the task, so `Task.await` always gives a `mut t`.
- **`spawn`** is gone with the `detached` calls that every IR had for it. A `task.spawn` entry in a platform is now an
  unsupported service, and a platform refuses tasks by not listing `!Async`.
- **Two older faults, fixed here.** A `try` whose body throws nothing no longer has to consume in its `catch` what the body
  consumed. And since phase 2, a `try` in a function whose signature says that nothing waits could fail IR
  verification (`examples/platforms/sqlite/apps/bank.lm` did).
- **A send that would lose its value is not interrupted** (fixed after the phase). A cancelled send drops what it was
  sending, so a send of a value that is not `Droppable`, such as a linear one or a closure that holds an owned lens, is no
  place where a task is cancelled, neither before it nor while it waits. The mark stays, and shows at the next wait. The cost
  is that leaving a scope hangs if nothing ever receives the value.
  - The rule goes by type, and generic code does not have its types at run time on the evaluator or TypeScript. So it is
    settled once for every target, after checking (`settleSends` in `src/specialize/held-sends.ts`): such a send becomes the native
    `chanSendLinear`, and a generic definition that sends what it is given gets an instance for uses with such a type.
    A target only has to never interrupt that native.
  - The type of `chanSendLinear` still says that it may be cancelled, so the checker is as strict around it as around any send.
- Tree-sitter generation already failed before this (`Lens__with_tuple_expression names no rule`), so `async` is only a
  keyword of the built-in highlighter. That is for phase 8.

### 4. TypeScript scheduler (complex) ✅ Done

- The same primitives in `src/backends/ts/runtime.ts`, with the same task order as the evaluator. Cancelling
  resumes the generator with the reserved throw.
- Save and restore the dependency context and the mask for each task.

Done when phase 3's samples print the same on `ts-node` and `ts-browser`.

Notes from doing it:
- **Tasks.** A handle is the task itself (`SchedulerTask` in `src/backends/ts/runtime.ts`), which nothing copies, drops or looks
  into, as is now so for a channel everywhere. The scheduler is a copy of the evaluator's, step for step.
- **Cancelling** is `generator.throw` of a `LaminarThrow`, at the wait the task is in or at its next one. Generated code needed
  nothing for it, since every `catch` and cleanup already passes such an error on.
- **Masks.** A masked `try` runs its body between `rt.mask(1)` and a `finally` with `rt.mask(-1)`, inside the `try`, so the handler
  runs unmasked as in the evaluator. Code without a scheduler has none.
- **Hosted operations** declared `!Async` still run at once. `rt.waits(operation)` throws first if the task is cancelled. Phase 6
  makes them wait there.
- **Both profiles** run the same program text and runtime. The samples run on Bun and Node, with and without the debug
  checks and with both kinds of `Int`, from `test/async.test.ts` (`LAMINAR_BACKENDS=ts`) and `test/ts/phase6-corpus.test.ts`.
- **What a task asks** goes to its scheduler as a request, also `mask`, and not through a variable of the runtime. In a hot
  session a definition runs on the scheduler of the cell that calls it, which is that of another runtime.
- **Goldens.** The boundary snapshots had been stale since phase 1 (they pass at 82273e68). Compared with it, the TypeScript programs
  differ only in the text of the runtime, and those of C and Go only in the lowering fingerprint, so they were updated.
- **A run that hung** was `laminar run` reading its own stdin to the end first, though the program reads none. It waited
  for ever on a pipe that nobody closes. The program now gets that stdin itself.
- **The servers** only have a Go adapter, and cannot serve on TypeScript before phase 6: `accept` does not wait, so nothing else runs.
  They were tried with a scripted network and a `sleep` before each `accept`, and served.

### 5. Go (complex) ✅ Done

- Functions with `Cancelled` in their row get a hidden `task` parameter. It holds a done channel and the mask.
- Waiting operations `select` on done and return the reserved error through the existing error result.
- A task's result goes through a one-shot cell. Ending the lens closes done and waits for the cell.

Tasks run in parallel here, so tests must order events with channels, not timing. Done when phase 3's samples
pass, also under `go build -race`, and `server.lm` serves concurrent requests.

Notes from doing it:
- **The hidden parameter** is `task context.Context`, which is done once the task is cancelled. A function has it if the
  layout of its errors has the reserved case (`Layouts.takesTask`), so callable records, adapters and hot reload agree without
  more. The natives and the wrappers of hosted operations take it too.
- **There is no mask at run time.** In the body of a masked `try`, calls are given `context.Background()`, which is never done, and
  so is everything they call. The main task and the entries that a host calls have the same. A new task has a context of its own, so
  it is not masked where a cleanup starts it.
- **Waits** are in `src/backends/go/lower/task-natives.ts`. Each asks `task.Err()` first, since a `select` takes any case that is
  ready, and then selects on `task.Done()`. `chanSendLinear` is a send with the background context.
- **A handle** names a `hostTask` in the table of handles: how to cancel it, a channel that is closed once it has finished, and
  its result. `taskEnd` takes the handle out of the table. `taskDetach` only does that, so the `taskEnd` after it finds nothing to end.
- **A native that calls a function it is given** needed something new in the shared phases. A callable record only has entries
  for the indirect calls in the program, and nothing in it calls what `taskStart` is given. Representation inference now lists
  such a call for each argument in `callsOnce` (`src/representations/native-callbacks.ts`). C will need the same.
- **Hosted operations** declared `!Async` are not performed by a cancelled task: the wrapper asks `task.Err()` first.
- **Deadlocks** are still found by Go's runtime, also where a holder waits for a cancelled task that never finishes, but not
  under hot reload or while something waits in the host, as before. A trap in a task ends the process.
- **Samples.** Who cancels a task waits for it, so nothing can say when a mark was made. The samples about a task that is marked in
  a send or a cleanup now give the same output if the mark came late. Each was run 150 times under the race detector and
  400 times without. Seven of them stay in `test/go/tasks.test.ts` with `-race`.
- **Servers.** All four serve concurrent requests, and `server.lm` does under the race detector. A test in
  `test/platforms/demo-net.test.ts` keeps one connection silent while others are answered.
- Showing the concrete IR of a program that moves an owned lens (`give`) used to fail; every program with a task does that.

### 6. Host operations that really wait (complex) ✅ Done

Now `sleep` on TypeScript is simulated, and a host request pauses every task. Without this phase `async fetch()` gains nothing.

- **TypeScript:** an `!Async` hosted operation may return a promise. The scheduler parks that task, runs the
  others, and waits for the host only when none is ready. Entries become async, and `sleep` uses real time
  (tests keep the simulated clock). The operation gets an `AbortSignal`.
- **Go:** an `!Async` operation gets a `context.Context` that is cancelled with the task. `demo-net` must use it to
  interrupt `accept` and `recv`, or leaving scope would hang.
- Replace the `suspending` convention and name lists in `src/boundary/` with the effect. Reject `!Async` programs on
  adapters without a scheduler.
- Add a `fetch` operation and a two-request example to a TypeScript platform.

Done when two slow requests overlap, and a failure in one aborts the other, on both targets.

Notes from doing it:
- **Being interrupted.** Cancelling a task tells the host, and the task stays in the operation until that is over, on both
  targets. The host says that it stopped by throwing `signal.reason` (or any `AbortError`), or with `StatusCancelled` on Go, and
  then the task unwinds. If it gives a result or a checked error after all, the task goes on with that and is stopped at its next
  wait, so nothing the host made is lost. Reporting an interruption that nobody asked for is a fatal error.
- **An operation that is given a value that is not `Droppable`**, like `close :: (mut Conn) ={!Async}> ()`, had the problem that
  sends had: a cancelled task did not perform it and lost the value. It is now always performed and never interrupted, on the
  evaluator too (`keepsArgument` in `src/typed-ir/hosted-waits.ts`). Its type still says that it may be cancelled.
- **TypeScript.** `rt.waits` gives the operation its signal and hands a promise to the scheduler. `rt.runAsync` runs an entry in
  real time, and the scheduler yields `idle` when only the host or the clock can go on. Tasks that keep each other busy give the
  host a turn every 10 ms, or a sleep would never end beside them. When the entry ends, what is still under way is aborted.
- **An entry gives a promise if its type says `!Async`**, whether or not the program waits, so a driver need not change with the
  application. That is also so for library exports. A second entry is refused until the promise is settled, and `laminar dev` does
  not swap a program meanwhile.
- **Simulated time** stays for `main`, `startProgram` and the evaluator, so for tests, the playground and `--hot-reload`. A promise
  there stops the program with `host-promise`.
- **A program with an `!Async` hosted operation** now compiles to generators even without a task or a channel.
- **Go.** The context is the first argument of the operation, and `Host` in the generated bindings asks for it. The hidden task
  parameter of phase 5 is what is passed, so a cleanup gives one that is never done.
- **The boundary** has no `convention` and no `suspendingEffects`. `boundary/no-scheduler` refuses an entry that performs `!Async`
  on C, Wasm and a Go adapter without `"scheduler": true`; an operation that is only declared is fine anywhere. The flag stays
  for Go because it says that the host may be called by several tasks at once. Functions of such a program cannot cross
  (`boundary/async-function`). The generator version is 7.
- **Platforms.** `async-cli` has `Http.fetch` and a Go adapter, so one program runs on both: `examples/platforms/async-demo/requests.lm`, with
  `slow-server.ts` beside it. In `demo-net`, tasks that wait on one socket take turns, because a deadline is the
  socket's. Its `send` is not `!Async`, so a peer that never reads can still hold up a scope.
- **Tests** are in `test/platforms/async-host.test.ts`. Its server answers only when told, so no test depends on timing.
- Go's `random` native, which was said to race, cannot be named by any program. It has a lock now, but nothing can test it.

### 7. Groups: `Task.all` and `Task.race` (complex) ✅ Done

- `Task.all :: (own ~List(Task(t, [...e]))) ={[...e], !Async}> List(t)` keeps order, and throws the first error to *happen*,
  cancelling the rest. `Task.race` gives the first to finish. With a sleep, that is a timeout.
- Both need a "wait for any of these" primitive.
- Go refuses list lenses today (`Constructor lens over a boxed variant`). Fix that in Go here, and in C if it is
  the same change.

Done when a recursive `startAll(urls) ~{ ... }` works with both on all three targets.

Notes from doing it:
- **What they do.** Both take the lens on the list, and so end every task, the last in the list first, before they return or throw.
  - `Task.all` of no tasks is `[]`. It throws the error of the task that finished first with one, even if several had finished
    before it was called.
  - `Task.race` gives or throws what the first task to finish does, also if that was before the call. What the others gave is
    dropped, whether they finished before they were cancelled or not. `Droppable` already holds for it, as for any task's.
  - `Task.race` of no tasks **waits for ever**, or until it is cancelled. None is ever first, no error has to be handled in the
    usual case, and a race may be part of another. Where nothing else can happen it is reported as a deadlock.
- **The primitive** is `taskWait`, which now takes a list, so there is no fifth one. `Task.await` waits for a list of one. The rest is
  Laminar in `src/frontend/task-library.ts`. `Task.all` takes time in the square of the number of tasks, which is nothing for
  1,000 on TypeScript and Go, but there the evaluator passes its limit of steps.
- **Which was first** is known by a number that a task gets when it finishes (`finished`, and `Order` on Go), and not by who was
  woken. On Go it is given under the lock of the handles, and the one that waits is told by a channel of its own.
- **The signature** is `(own =List(Task(t, [...e])))`. With `own ~List` they would refuse `~[async f(), async g()]`, whose whole
  value cannot be replaced (`replaceable-mismatch`). A user's function that is given a group and has a signature needs the `=` too.
- **Errors of tasks merge in a list.** `~[async a(), async b()]` did not check if the two throw different errors, so no timeout did.
  What a task throws is now left open, as a constructor's union is: `fn start() ~{ async a() }` has the type
  `own ~Task(Int, [A, ...b])!Async`. It is closed where the task is waited for, so what functions throw, `catch` and `Err` are as before.
- **A limit** that is older: `let ts = ~[async f(), async g()]` is a borrowed lens, so `Task.all(~ts)` is `borrowed-lens-move`.
  Write the list in the call, or have a function make it (`let ts = ~startAll(urls)`).
- **Lenses on lists** now build on Go and on C, with one change: the temporary value of a constructor lens has a temporary box. On Go,
  a field that is only written through a lens used to lose the declaration of its box, and did not build.
- **`sleep(0)` twice on TypeScript** in simulated time hung since phase 6, because the clock went to infinity. Fixed; the sample
  "a loop that waits" covers it.
- **Tests.** The samples are in `test/backend/async-samples.ts`. Each new one ran 150 times on Go, and 150 under the race detector (8 each
  for the one that sleeps long), with one output. Timeouts with real requests are in `test/platforms/async-host.test.ts`, and in
  `examples/platforms/async-demo/requests.lm`.

### 8. Documentation and editor support (simple) ✅ Done, except Tree-sitter generation

- Language guide and cheatsheet: async calls, `async`, `Task.cancel` and leaving scope, unused tasks, what cannot be live across an async call,
  detach and groups. Fix the lens effect spelling: `~Int![]` parses and `~Int ![]` does not.
- Platform author guide: declaring `!Async`, promises, `AbortSignal` and `context.Context`.
- Tree-sitter, backend feature matrix, and the C green threads plan, which still describes `Task.spawn`.

Notes from doing it:
- **The language guide** has a section, "Async calls and tasks", under dependencies, errors and effects, and a
  cheatsheet section of the same name. Every Laminar block was checked with `bun run laminar check --target ts` and
  run with `bun run laminar run --target ts` on `examples/platforms/async-cli` (a `Clock.pause` platform, since the
  default platform cannot start tasks), with the header `platform "../async-cli"` from a file in a directory beside a
  copy of that platform. The other claims are ones the checker rejected with the code named, or the samples in
  `test/backend/async-samples.ts` pin.
- **Facts the examples found**, now written down: a list bound to a name is `borrowed-lens-move` for `Task.all`; a user
  function taking a group needs `own =List(...)` in its signature, and `own ~List(...)` refuses a list built in the
  call (`replaceable-mismatch`); a bare `async f()` is a syntax error and a bare `~async f()` statement too; a
  `Task.detach` task must catch its own errors; `Task.race(~[])` on its own is reported as a deadlock.
- **Lens effect spelling.** `~Int![]` checks and `~Int ![]` is a syntax error. The guide had the spaced form.
- **Platform author guide.** Added: a cancelled task on Go starts no `!Async` operation; a `!Async` entry gives a promise on
  TypeScript, and a second entry waits for it; `sleep` and channels are contract operations declared `!Async`, and there
  is no `task.spawn` service. The earlier sections already covered the signal, the context, the promise and the errors.
- **Backend feature matrix.** Status date moved, the rows for task groups and for `!Async` operations were added, and
  footnotes 12 and 14 no longer say that lists of tasks are refused.
- **The C green threads plan** now describes `async`, `taskStart`, `taskEnd` and `taskDetach`, cancellation with the reserved
  case, and the `!Async` operation contract that C must match. Its phases say `task` where they said `spawn`.
- **Tree-sitter is not fixed.** `async` was already a keyword of the highlighter (`parser-generator/highlight-metadata.ts`,
  since phase 3). Generation still fails on the base commit, because the declared conflicts name rules that no longer exist.
  Regenerating the list with `bun run tree-sitter -- --print-conflicts` (47 sets, 10 of them new with `async`) makes
  generation succeed, but three tests in `parser-generator/editor/tree-sitter/` then fail, for two reasons:
  - The refusal alternatives of `Linear` (the bare `async` and `~async` in a value, `Linear#24` and `#25`) are
    unreachable by any text the strict parser accepts, so the coverage test cannot see them.
  - The statement pass takes `~async` inside an expression (`Term#3`, `Term#4`) for a statement list, because those
    refusal alternatives are lists with the same head. The labelled-node matcher then fails on `~async f()` in a
    `let` or an argument (`at.children.at(-2)` is undefined). Fixing that means making the refusal alternatives
    non-list fields in `laminar.cst`, which needs the strict parser regenerated, and then the conflict list again.
  Neither the conflict list nor the grammar was changed here, so the editor grammar stays as it was. Tree-sitter generation
  needs its own change, after this phase.

## Main risks

- **The reserved case leaking** into messages, exhaustiveness or boundary types. Phase 2 should prove this
  before anything builds on it. If it cannot be hidden cleanly, stop and reconsider.
- **Stricter code.** Linear values live across `sleep` or a channel call are rejected after phase 2. Measure on the
  server examples first; the fix is to hold the value in an owned lens.
- **Cleanups that never finish** hang their parent. That is the cost of not leaking tasks, and is documented, not solved.

Run targeted tests only: `test/tasks.test.ts`, `test/channels.test.ts`, the owned lens and throws suites, and a new
`test/async.test.ts`.
