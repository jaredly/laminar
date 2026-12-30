# Declarative UI

This TypeScript ABI 3 browser platform runs the model owner, input pump, and action handlers
inside one Laminar scheduler. The browser patches the DOM and returns events to the entry.

## Run the examples

```sh
bun run laminar dev examples/platforms/declarative-ui/apps/counter/main.lm
bun run laminar dev examples/platforms/declarative-ui/apps/editable/main.lm
```

Open the URL printed by the dev server. The counter publishes each increment before its
100 ms sleep and each decrement after it. The editable list preserves input identity while
rows move and routes input changes by row ID.

To run the streaming example, start the local sample endpoint and the dev server in separate
terminals.

```sh
bun examples/platforms/declarative-ui/apps/stream/serve.ts
bun run laminar dev examples/platforms/declarative-ui/apps/stream/main.lm
```

Open the stream and use the timer or the notes control while chunks arrive. Reordering leaves
the stream running. Opening it again, cancelling it, or removing the panel stops the old job.

## Application contract

An app supplies a `Model`, `init`, a pure `view(~model)`, and `owners(~model)`, which
lists the keys with live component state. `Ui.handle` starts an independent action. Use
`Ui.job(owner, slot, handler)` when a new action should replace the running job for that
owner and slot. Removing an owner cancels all of its jobs.

Call `Ui.change(updates, patch)` at each visible checkpoint. The owner lends the patch the
current model for one synchronous turn and acknowledges it after presenting the new view.
Use `Ui.focus` for fixed children and `Ui.embed` for keyed children. Their paths resolve
against the latest model each time a child submits a patch.

A compatible code edit stops the current entry and starts a fresh model in the same page.
When building a long-running action, keep resources in its Laminar scope so cancellation
can close them while the job is waiting for input or a checkpoint.
