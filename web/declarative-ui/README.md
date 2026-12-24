# A Laminar notebook

A working editor exploring **C's mounted state owner with A's typed events**.
The notebook's state, handlers, resource generations, view and event decoding are
implemented in [editor.lm](../../examples/declarative-ui/editor.lm). The browser
supplies scheduling, a generic keyed DOM renderer and asynchronous local search.
It does not implement a second notebook model in TypeScript.

## Run

From the repository root, with dependencies installed:

```sh
bun run ui-editor
```

Open [the editor](http://127.0.0.1:5175/), or
[the browser checks](http://127.0.0.1:5175/test.html) for DOM integration tests.
`bun run ui-editor:build` builds into the ignored `dist-ui-editor/` directory.
The existing playground entry point is unchanged.

Try editing, switching notes, reversing the list and searching. Drafts belong
to stable note IDs. Search retains previous results while pending and preserves
the open note's draft. Creating, deleting, validating and saving notes all run
through typed Laminar events. Saving checkpoints the draft **for this mounted
session**; there is no disk or cloud persistence. Closing resets the notebook.

“Under the hood” shows events, views, DOM changes, listeners, cancellation and
batch timing. Its failure toggle makes the next search reject so retention and
retry can be exercised. Search is a delayed local service over a catalog supplied
by Laminar. Another `SearchService` can use `fetch` with the supplied abort signal
without changing the application model.

## Boundaries

| File | Responsibility |
| --- | --- |
| [editor.lm](../../examples/declarative-ui/editor.lm) | Own drafts, decode typed events, invoke handlers with fresh model lenses, construct views, emit commands |
| [runtime.ts](runtime.ts) | Keep one evaluator paused between events, batch input, commit before effects, abort/revoke async work |
| [dom.ts](dom.ts) | Reconcile view data, preserve keyed nodes and input state, release listeners at disposal |
| [main.ts](main.ts) | Mount/unmount, connect search, show diagnostics |

The handler has type `(~Model, Event) => ()`. It borrows state only while
dispatched and captures no outer mutable lens. The instance stores the handler
and view callbacks using concrete `Model`/`Instance` signatures. These avoid the
generic callback result-ownership mismatch found in the earlier API probes.

The existing `startTypedProgram` generator supplies the host boundary. Each input
request accepts a string field, preserving body newlines. A batch ends with a
flush token. Laminar emits JSON containing the view, commands and diagnostics
through `print`. This explicit adapter is not a proposed permanent DOM ABI. No
new builtin or compiler change is required.

Search commands run after view commit. Each query gets a fresh Laminar generation,
which completions must match. The host also aborts old work and drops completions
from disposed instances. Tests use a service that ignores abort to verify late
results cannot revive a component.

## Incrementality and limits

Laminar recomputes the view once per batch. It does **not** yet use D's tracked
graph. Reconciliation updates existing text, properties and keyed elements.
Browser checks verify editing creates no new DOM nodes or unrelated rows, while
reversing moves the same row nodes. Switching notes deliberately replaces the
editor scope, releases its listeners and restores its draft from the model.

A graph has not demonstrated a benefit worth introducing into this application
API yet. One measured redundant computation was removed: the search catalog is
serialized only for search commands, rather than every keystroke. Editing does
not implicitly repeat a search; entering a query or retrying is the trigger.

The reference evaluator and JSON boundary remain expensive for long drafts. The
4,000-character transport test took roughly 2 seconds here after the catalog
change, compared with roughly 3.7 seconds before. These are individual test runs,
not controlled benchmarks. Diagnostics show full batch time separately from DOM
commit time. Titles are limited to 160 characters and bodies to 4,000, with the
maximum body exercised by a test. A faster backend or more direct typed host
boundary needs evaluation before this is a production editor.

Input properties are only assigned when changed. Focus and selection survive
unrelated commits. Active composition is left untouched and dispatched at
composition end. The automated check uses synthetic browser events; native IME
behavior across browsers remains to be checked manually.

## Checks

```sh
bun cli/laminar.ts test examples/declarative-ui/editor.lm
bun cli/laminar.ts test examples/declarative-ui/editor.lm --target native --sanitize
bun test test/declarative-ui-editor.test.ts
bun examples/declarative-ui/check.ts
bunx tsc --noEmit
bun run ui-editor:build
```

There are seven language checks, seven bridge checks using the actual Laminar
program, and eight browser checks. They cover drafts, batching, multiline/Unicode
text, maximum-size bodies, stale results, retry, DOM identity, caret preservation,
composition, validation, literal markup, listener cleanup and disposal. The full
entry also compiles/runs on native C with sanitizers and emits valid initial and
disposal JSON frames.

## How it felt to write

The ownership boundary stayed straightforward: one mutable model owner, ordinary
reusable code and typed events carrying IDs and values. Keeping drafts in that
owner made filtering and switching views unremarkable. Neither slot lookup nor a
stateful component per visual row was necessary.

The friction is in the **library surface and host boundary**: verbose attribute
and event lists, explicit copies into mutable storage, concrete callback signatures
and encoding. These are targets for another library iteration. The example did
not reveal a need to relax borrowed captures or add shared mutable closures. It
strengthens the preference for C+A, while leaving graph-based incrementality a
separate, measurable choice.

See the [Language wishlist](../../docs/plans/language-wishlist.md) for concrete
follow-up ideas, priorities and the evidence behind them.
