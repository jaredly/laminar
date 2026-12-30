# Declarative UI implementation proposal

Proposed from the [declarative UI spike](../spikes/declarative-ui.md) and the
[incremental counter sketch](../tasks/declarative-ui-try.md).

## Scope and choice

Build a TypeScript ABI 3 browser platform alongside `tea-ui`. Both options run application
work in Laminar tasks. The counter should show an increment before `sleep(100)` finishes and a
decrement afterward. A second example should publish chunks from a streaming request while the
rest of the UI remains interactive.

Use **direct state updates** to try the spike's component-local handlers and lens-based
composition. Use **command dispatch** if the first application needs typed action logs and replay.
Both let app authors write sequential async code. They differ in what that code submits to the
model owner at each checkpoint.

## Common architecture

- Start one named `platformRun` entry per mount. Its contract includes `!Async` and it owns the
  Laminar scheduler for the lifetime of the mount. The browser calls it once and keeps its
  promise. ABI 3 rejects function values that carry `!Async`, and a second entry on the same
  instance is refused while the first is pending. Keep all handlers and command runners inside
  Laminar. [Function rules](../platform-author-guide.md#functions).
  [Async entry rules](../platform-author-guide.md#operations-that-wait-async).
- Expose a synchronous hosted `Browser.present(DomTree)` and an asynchronous hosted
  `Browser.nextEvent()`. The browser sees a platform-defined data tree with action IDs and
  returns typed DOM events such as click, text input and unmount. It never calls a handler
  directly. A Laminar input task forwards browser events to the same mailbox used by app tasks.
  Bind the existing sleep and channel runtime services as in
  [`async-cli`](../../examples/platforms/async-cli/platform.json). Use its `!Async` hosted
  `Http.fetch` pattern for external I/O and add a cancellable read operation for streaming.
- One Laminar loop owns the mutable model. It receives an action or update, borrows the model for
  a synchronous turn, finishes the loan, builds a pure view from `~Model`, and calls
  `Browser.present`. An app task can await acknowledgment of a checkpoint so its next operation
  starts after the DOM patch. Fast checkpoints may share a browser paint. Tests can hold a task
  at its next wait to verify that intermediate content is visible.
- Rebuild the view on each commit. During projection to the data tree, keep the actions in a
  Laminar table. Each event carries the action ID and the frame it came from. Resolve it against
  that frame's action, with a mounted-element validity check. For the prototype, let the browser
  return a frame-retirement marker in input order once it no longer queues events for it, so
  Laminar can drop old action tables. Render keyed siblings by key and compatible kind,
  unkeyed siblings by position, and reject duplicate sibling keys. Reuse DOM listeners, updating
  the action they refer to. Preserve input identity and caret and defer controlled writes during
  IME composition.
- Launch a scoped Laminar task for each accepted async action or command. Give each run an
  identity with an optional stable component owner. Invalidate the run before requesting
  cancellation on owner removal, replacement or unmount. Check it again when applying a queued
  update and acknowledge a discarded checkpoint so a sender can unwind. Use a fresh identity on
  replacement. Start with scope-owned task handles and prototype the dynamic job supervisor
  before settling its storage. Handles remain owned lenses. A group can use one owned lens on
  a collection as in [the async examples](../../examples/platforms/async-demo/requests.lm).
- On unmount or code swap, close the input pump, cancel the task scope and await entry settlement.
  Let hosted reads respect the scheduler's `AbortSignal`. Restart the model after a code swap
  during the prototype. Expected failures can publish an error state. An unexpected owner-loop
  failure ends the mount.

## Option A. Direct handlers with state checkpoints

Use `View(s)` with handlers that run inside Laminar. An async handler receives an ordinary
`Ui.Updates(s)` capability scoped to its job. `Ui.change` sends a synchronous
`(mut ~s) ={![]}> ()` callback to the model owner and waits for the render acknowledgment. The
callback gets a fresh lens each time. The handler can keep local values between waits.

Proposed application code:

```laminar
alias Counter = {count: Int}

bump :: (Ui.Updates(Counter)) ={!Clock.Pause, !Channel.Transfer, !Async}> ()
fn bump(updates) {
    Ui.change(updates, fn (mut ~state) {
        state.count := state.count + 1
        ()
    })
    sleep(100)
    Ui.change(updates, fn (mut ~state) {
        state.count := state.count - 1
        ()
    })
}

fn counter(~state) {
    View.Column([
        View.Text("Count: ${!state.count}"),
        View.Button("+ for 100 ms", bump),
    ])
}
```

The first change renders before the sleep. A second click can start another task while the
first is parked. When each task resumes it changes the latest count. For a stream, the same
handler can read a chunk with an `!Async` operation, submit an append callback and read again.
That acknowledgment gives backpressure. Async callbacks may capture shared values such as a row
ID or a decoded chunk. They receive model access only inside `Ui.change`.

Implement `focus` for fixed children and `embed` for optional keyed children by adapting the
child's update capability to compose each synchronous patch with a fresh path lookup. A removed
child gets no update. Repeated components can accept a precomposed path to avoid walking and
rebuilding the child view at every nesting layer. For the prototype, declare the closed set of
async platform effects that view handlers can use. Probe how to generalize the handler effect row
after the core path works.

**Tradeoff.** State writes stay with the handler, and a sequence of waits uses ordinary local
variables and control flow. Replaying arbitrary patch functions requires a separate application
action protocol. The update capability and child-path adapter are extra library machinery.

## Option B. Command dispatch with async command bodies

Use `Node(Msg)`. Buttons carry messages; text inputs map the new string to a message. A synchronous
`update :: (mut ~Model, Msg) ={![]}> List(Cmd)` commits each message and describes which work to
start. The platform starts the application's `perform` function in a Laminar task per command.
`Ui.dispatch` sends a typed message to the same model owner and waits for its render acknowledgment.

Proposed application code:

```laminar
alias Counter = {count: Int}

type Msg = [Clicked, Finished]
type Cmd = [UndoAfter(Int)]

fn counter(~state) {
    Node.Column([
        Node.Text("Count: ${!state.count}"),
        Node.Button("+ for 100 ms", Msg.Clicked),
    ])
}

fn update(mut ~state, msg) {
    match msg {
        Msg.Clicked -> {
            state.count := state.count + 1
            [Cmd.UndoAfter(100)]
        }
        Msg.Finished -> {
            state.count := state.count - 1
            []
        }
    }
}

perform :: (Cmd, Ui.Dispatch(Msg)) ={!Clock.Pause, !Channel.Transfer, !Async}> ()
fn perform(command, out) {
    match command {
        Cmd.UndoAfter(ms) -> {
            sleep(ms)
            Ui.dispatch(out, Msg.Finished)
        }
    }
}
```

The first message renders the increment before the runtime starts the command task. A streaming
command can read a chunk, dispatch a typed `Chunk(text)` message, and continue reading. It can
also dispatch a final result or an expected failure. Local variables in `perform` hold work in
progress. Put information needed by the view in the model, and include a job or row ID in the
message when routing depends on it. Reducers can issue follow-on commands from any message.

**Tradeoff.** The reducer receives every visible transition as typed data. Schema-backed message
traces can replay progress from a known initial model with live commands disabled and compare the
commands separately. Nested components need message mapping and reducer routing. Async workflow
control flow can still live in one `perform` function.

## Implementation phases

### Phase 1. Validate the browser scheduler and contract (complex, complete)

- Under `examples/platforms/declarative-ui/`, set up a browser ABI 3 fixture with a single
  `!Async` entry, hosted presentation and input, and the existing runtime clock and channel
  services. Verify browser timer behavior and that binding signatures carry cancellation through
  an async hosted input operation in ordinary and optimized builds.
- Prototype both counter contracts against the mailbox. Check that an internal async view handler
  can be invoked by a scoped task, that a synchronous callback crosses the internal channel and
  applies with a fresh loan, and that a command body can dispatch a message across a wait. Assert
  that a second click reaches the owner while the first timer is parked.
- Prove the job supervisor can retire completed jobs and cancel parked jobs at row removal or
  unmount, including jobs waiting for checkpoint acknowledgment. Test shutdown until the entry
  promise settles. Choose the application contract after the probes.

The [scheduler probes](../../examples/platforms/declarative-ui/probes/main.lm) verified both
contracts. A scoped task invoked an internal async handler, sent a closure with a captured delta
through the mailbox, and waited while the owner applied it with a fresh model loan and rendered.
The reducer in the command probe committed the click before starting a command that slept and
dispatched its result. Both printed the initial and final count around the timer and accepted
another click with the first job parked. **Use Option A** for the component implementation.

Laminar can await or race a group through an owned list lens. A pattern match on that lens borrows
its elements, so an individual handle cannot be moved into `Task.cancel`. The probe uses one
supervisor per job with a scoped race between the worker and its stop channel. The owner
invalidates the job and then stops and joins its supervisor. A worker that finishes naturally
races its completion notice against stop so row removal can still join it while the notice
waits for the mailbox. Tests cover retirement, cancellation during timers and checkpoint
acknowledgments, and input cancellation before entry settlement.

The [targeted tests](../../test/platforms/declarative-ui-probes.test.ts) passed in Bun and real
Chromium through ordinary and optimized `ts-browser` ABI 3 builds. The filesystem adapter now
converts native Windows paths to the compiler's portable module paths and keeps exact-case
checks on the native filesystem.

### Phase 2. Build the chosen component and DOM path (complex, complete)

- Add the application contract, view constructors, entry wrapper and browser adapter, using
  [`tea-ui`](../../examples/platforms/tea-ui/Readme.md) for dev assembly and generated types.
  Implement action projection, frame retirement and the keyed renderer in
  `host/ts-browser/dom.ts`. Ship text, children, keys, attributes, buttons and text inputs.
- Add `focus` and `embed` for A or child message mapping and a nested reducer for B. Use a
  keyed editable list in the [Chromium harness](../../test/dev/browser.test.ts) to verify identity,
  focus, caret, composition, and action routing after reorder, deletion or a code swap.

The [counter](../../examples/platforms/declarative-ui/apps/counter/main.lm) and
[editable list](../../examples/platforms/declarative-ui/apps/editable/main.lm) use the direct
handler API with a fresh model loan per checkpoint. `Ui.focus` lends a fixed child, and
`Ui.embed` lends a keyed child through a path that resolves against the current model.
Handlers use the closed effect row for timers, channels, streaming reads, and async work.
Function signatures can forward a caller's effect row through `!e`. Nominal types have no
effect parameters, so an action type storing a handler with an open row produces `open-effects`.
Supporting that directly would require effect parameters on the stored action type.

The browser renderer tracks keyed element identity and retires frames in input order. Chromium
verified focus, caret, composition, routing after reorder or deletion, and model restart on a code
swap. The standalone editable list also built with the strict `ts-browser` adapter after the
binding generator learned to parenthesize readonly tuple elements in an array type.

### Phase 3. Exercise incremental progress and cancellation (complex, complete)

- Add a hosted streaming HTTP reader with `!Async` and cancellation. Decode text incrementally,
  flush the decoder before completion, and release the reader on success, failure and cancellation.
  The example application drives the read loop in Laminar and awaits each UI checkpoint.
- In targeted platform tests, cover overlapping clicks, ordered chunks, failure after progress,
  explicit cancellation, owner removal, same-key job replacement, and shutdown. Exercise a stale
  update already in the mailbox when its job is invalidated. For A, check a child patch after
  reorder. For B, replay recorded progress and compare the commands and model at each step.
- Under Chromium, hold the timer or stream open until the intermediate DOM is visible. Interact
  with another control while work is pending, then release the next step. Verify `0 → 1 → 0` for
  one timer and partial text before a streamed response finishes.

The [stream example](../../examples/platforms/declarative-ui/apps/stream/main.lm) owns each
response body in its Laminar task and waits for each chunk's render acknowledgment. The host
decodes incremental UTF-8 and releases the reader on completion, failure, or cancellation.
Six Chromium cases verified timed and overlapping clicks, ordered chunks across a keyed
reorder, interaction before EOF, partial text after failure, replacement, explicit cancellation,
owner removal, and unmount. The stale checkpoint was acknowledged without applying in both
ordinary and optimized builds. Seven reader unit cases passed.

### Phase 4. Measure the composed view (simple, complete)

- Run a notebook-style fixture with 1,000 keyed rows, text inputs and a progress panel. Measure
  state update, view projection and DOM patch separately. For A compare nested `embed` and root
  paths. For B measure reducer routing and message-valued views with tracing disabled.
- Run targeted platform and Chromium cases by file or name and record the adapter, build modes
  and whether a real Chromium run completed.

Run [the benchmark](../../bench/declarative-ui.ts) with `bun bench/declarative-ui.ts`. It
builds the editable example with 1,000 keyed inputs and a progress panel in a temporary
platform copy. Both variants edit the last row. The nested variant embeds the list within the
model and the row within the list. The root path adapts the row directly to the model.

Headless Chromium 159.0.8154.113 on Windows x64 completed the optimized `ts-browser` ABI 3
builds. Times are medians in milliseconds over 50 edits after 10 warmups.

| Path | Model patch | View and action projection | DOM patch |
| --- | ---: | ---: | ---: |
| Nested embed | 0.30 | 40.80 | 11.30 |
| Root path | 0.30 | 24.90 | 9.95 |

The model patch timing starts after dequeueing the checkpoint. The DOM patch timing excludes
host tree conversion, browser layout, and paint. The ordinary 1,000-row startup exceeded the
two-minute measurement window. The scheduler and stale-checkpoint tests exercised both build
modes, and the keyed DOM and streaming tests ran in real Chromium through `laminar dev`.
