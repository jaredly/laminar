# `tea-ui`: model, update, view with serialized snapshots

Platforms phase 6, stage 6 ([plan](../../../docs/plans/platforms-plan-phase6.md)). The platform `local:tea-ui`
runs the model/update/view loop. The application supplies its own `Model` and `Msg` types (with derived
schemas) and the three functions; the host holds the current model between calls as a **serialized snapshot**,
not as a handle (stage 0 decided this: a model is Laminar data, and an owned resource cannot outlive an entry).

There is no hosted operation and no stage-6 `src/` change: the platform is Laminar modules, a manifest and two small
host loops, and it needs no compiler work of its own. Two details do use stage 4's additions: the ts-node adapter
declares `entryPolicy: repeatable` and both hosts import the `LifecycleError` class the stage-4 re-entry guard emits
(to let a re-entry error through rather than report it as a fatal). Checked once by hand, not in CI: with those two
lines removed from a copy, the compiler from the commit that opened phase 6 (`22c11aa`) builds the form application for
both profiles and the terminal host prints a byte-identical 228-command trace.

| Directory | Contents |
| --- | --- |
| `platform/` | The package: `Node` (the view vocabulary), `Ui` (the one checked error), `Snapshot` (snapshot writer), `Render` (view to JSON), `Driver`, `entry.lm`, `host/ts-browser`, `host/ts-node` |
| `apps/` | `counter` (smallest program), `form` (every scalar shape, and a sixteen-case payload-union `Msg`), `todo` (a `List` of records in the model, a payload-union `Msg`), `fatal` (a deliberate unexpected failure) |

Tests: `test/platforms/phase6-tea-ui.test.ts` with the shared corpus `test/platforms/tea-ui-corpus.ts` (CI job
`platform-extensibility`; it needs Node and the pinned TypeScript compiler only). Hosts are trusted foreign code and
the schema checks catch malformed input; none of this is a sandbox.

## Contract

```text
platform "local:tea-ui"
requires {
    type Model derives schema
    type Msg derives schema
    init   :: () ={![]}> Model
    update :: (Model, Msg) ={Ui.Error, ![]}> Model
    view   :: (Model) ={![]}> Node(Msg)
}
exposes [Node, Ui, Driver]
```

`Ui.Error` is `[Rejected(String)]`: an `update` that throws it leaves the model as it was. `update` and `view` are
pure and their rows are closed, so an application that divides (a checked `DivisionByZero`) or panics must handle it
itself. `Node(m)` is `Text(String)`, `Column(List(Node(m)))`, `Row(List(Node(m)))`, `Button(String, m)` and
`Checkbox(String, Bool, m)`; the `m` in a leaf is a message the host delivers on a click. An application must
annotate `init`, `update` and `view` with the contract's signatures (an inferred structural signature does not match
the nominal `Model`); the applications show the template.

### What `derive schema` allows

The generated codecs cover records, enums, **unions with payloads**, **`List(t)`**, `Option`, nested records and
`Bool`, `String`, `Float`, `U8`, `U32`, `Int` and `U64` (the full table, the error codes and the byte format are in
the [platform author guide](../../../docs/platform-author-guide.md#what-derive-schema-carries)). So:

- a `Msg` is a union whose cases carry what they need (`todo`: `Add(String)`, `Rename(Int, String)`, `ClearDone`, ...;
  `form`: `Louder(Int)`, `Rename(String)`, `Tick`, ...); a union with a payload is `{tag, items}` in the generated
  TypeScript form (`items` absent for a case without values), and its cases are sorted by name;
- a `Model` can hold a list (`todo`: `items: List(Item)`), which is a plain array in the generated form;
- a list or a union field cannot have a default (`schema-default-unsupported`);
- **recursion** is allowed when something ends it (a union case without it, a list or an option): a `Msg` that
  contains itself, directly or through a list, derives a schema; a cycle with no way out is `schema-cycle` (tested).
  A snapshot nests at most 64 levels of `Schema.Input` (`transport-depth`).

In the generated TypeScript forms `Int` and `U64` are decimal text and `U8`/`U32` are numbers.

## The entries and the frame

The host calls three entries, each returning a closed record `{status, model, view, message}` (plain data on the wire;
the wrapper never throws, which the TypeScript profiles require):

| Entry | Takes | Does |
| --- | --- | --- |
| `platformStart()` | nothing | `init`, saved and rendered |
| `platformRestore(snapshot)` | snapshot bytes | decodes with the derived `Model` schema, renders; returns the canonical re-encoding |
| `platformStep(snapshot, message)` | snapshot bytes and `Msg` bytes | decodes both, `update`, saves, renders |

| `status` | Meaning |
| --- | --- |
| 0 | ok: `model` is the new snapshot, `view` the rendered tree |
| 1 | the snapshot is not a valid `Model` (`message` lists the schema errors) |
| 2 | the message is not a valid `Msg` |
| 3 | `update` threw `Ui.Rejected`; `model` is the snapshot given and `view` renders it again; `message` is the reason |
| 4 | the new model cannot be saved (an infinite or NaN `Float`; `message` starts `non-finite:`) |
| 5 | a checked failure in the platform's own code (not expected) |

An unexpected failure (a trap, a host exception) is not a status: the host sees an exception, keeps the snapshot it
had and carries on (`fatal` app; the TypeScript module is reusable after one, unlike a native instance).

**Snapshot** = the canonical `Schema.Input` byte encoding (`schemaTransportVersion` 3, the version-2 bytes; tags 1 through 10, listed in the [platform author guide](../../../docs/platform-author-guide.md#the-snapshot-and-transport-byte-format)) of the model, written by
`Snapshot.lm` and read by `Schema.decodeBytes`. It is canonical: equal models give equal bytes, and restoring a
snapshot and saving it again returns the same bytes. The generated TypeScript `encodeInput` writes identical bytes
(the test compares them on every frame of every trace). Limit 1 MiB.

**View** = a JSON string from `Render.lm` (`{"t":"text","s":..}`, `column`/`row` with `c`, `button` with `s` and `m`,
`checkbox` with `s`, `v` and `m`); `m` is the hex of the canonical bytes of the node's message. Deterministic.

## The two hosts

| Host | Adapter | What it is |
| --- | --- | --- |
| Browser | `local:tea-ui/ts-browser` (embedded, repeatable by its profile) | `index.ts`: `App` (holds the snapshot), `createApp()`, and a DOM-free renderer (`vdom.ts`: `toVirtual`, `toHtml`, `findAction`); `mount(element, app)` in `dom.ts` |
| Terminal | `local:tea-ui/ts-node` (embedded, `entryPolicy: repeatable`) | `driver.ts`: reads JSON commands from standard input |

Both take the same commands (`start`, `send {msg}`, `click {index}`, `show`, `restore {snapshot}`, `restoreModel
{model}`, `sendBytes {message}`, `corrupt`) and return the same frame `{op, status, message, snapshot, model, view}`
(`model` is the snapshot decoded to the generated `ModelInput` form). `click n` takes the n-th button or checkbox of
the current view in document order, the same numbering the DOM-free tree uses in `data-action`.

```sh
# from ts/
bun cli/laminar.ts build examples/platforms/tea-ui/apps/counter/main.lm --target ts -o /tmp/tea
printf '%s\n' '{"op":"start"}' '{"op":"click","index":2}' '{"op":"click","index":3}' | node /tmp/tea/dist/host/ts-node/driver.js screen
# count: 0 (0 handled)
# [1] -  [2] +  [3] x2  [4] reset
# ...
node /tmp/tea/dist/host/ts-node/driver.js trace --state /tmp/tea/model.hex < commands.jsonl   # one JSON frame per line; the model survives the process
bun cli/laminar.ts build examples/platforms/tea-ui/apps/counter/main.lm --target ts-browser -o /tmp/tea-web   # dist/host/ts-browser/index.js
```

(`laminar run` refuses these embedded products.) The shared helper `view.ts` is byte for byte the same in both host
directories (assembly does not follow symlinks); a test pins the copies identical.

## What the tests establish

- **Identical traces.** For each application the same command corpus runs on the terminal host (a child process) and
  the browser host (in process): the frames are equal, in ordinary+strict and optimized+deferred builds. The `form`
  trace (228 commands) also runs against an independent TypeScript oracle of its update: models are equal step by
  step, including `Float` bits (a descent through the subnormal range to zero), 64-bit wrap-around, Unicode and
  control characters in strings, options and nested records, and a model that cannot be saved (status 4).
- **Lists and unions.** The `todo` trace (46 commands) runs on both hosts and covers clicks on list items, payload
  messages, rejections, and the host-side validation codes `union-tag`, `case-arity`, `type` and `shape`. Its frames are
  checked byte for byte: the program's `Snapshot.lm` writer against the generated TypeScript `encodeInput` on every
  frame, with `test/snapshot-writer-lists.test.ts` pinning tags 9 and 10 and a 2000-element model.
- **Save and restore.** Every snapshot of the trace restores to the same snapshot, model and view; the program reads
  what the generated encoder writes and the generated encoder writes what the program writes; a state file carries a
  model between two terminal processes; invalid snapshots (empty, unknown tag, truncated, trailing bytes, wrong shape,
  wrong field type, another application's snapshot) are structured status-1 errors that leave the host where it was.
- **Changing `Model`.** A field added, renamed, removed or retyped, a default and a description changed: each changes
  the generated `schema/model.ts`, the shape and `platform-schema` fingerprints and the build key, and `Msg`'s codec stays
  put; a `Msg` change moves only `Msg`'s; a change to `view` alone moves neither codec (and does move the build key).
  Old snapshots behave as the schema says: a new field with a default migrates (and the re-encoded snapshot carries it),
  a new field without a default, a rename, a removal and a type change are status-1 errors.

## Not covered, not advertised

- **No browser and no DOM execution.** `dom.ts` is compiled with the DOM library (a type error there fails the build,
  tested) and never run. "Mounts in a browser" is not claimed.
- **Entry re-entry guard.** The ts-browser/ts-node re-entry guard (stage 4) cannot be exercised here: the platform has
  no hosted operation, so a program has no way to call back into an entry.
- **Negative zero** is saved as positive zero: the language cannot read the sign of zero (`1.0 / -0.0` is a checked
  division by zero), so the writer cannot tell. Every other finite `Float` round-trips bit for bit.
- **Effects and commands.** `update` is pure; there is no `Cmd`, no subscription and no host effect. A platform that
  wants them would add hosted operations and widen `update`'s row.
- **Large models.** The writer sizes the output and fills one vector, and every loop over a string, a record or a list
  is a tail call, so its stack depth is the nesting of the value. The language runtime is the limit: the TypeScript
  backend copies a list each time a function receives it, so a model or message list of several thousand elements
  can overflow the host stack and costs more than linear time per call (`todo` stays small for this reason).
  Snapshots are for application state, not bulk data; the 1 MiB transport limit applies.
- **Native, Go and Wasm targets** are rejected with the adapter list (`platform/unsupported-adapter`).
- Only Node 24 on macOS/arm64 was run; the CI step is the first Linux run.
