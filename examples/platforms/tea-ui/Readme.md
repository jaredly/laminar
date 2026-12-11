# `tea-ui`: model, update, view with native values

Platforms phase 6, stage 6 ([plan](../../../docs/plans/platforms-plan-phase6.md)), moved to native values by stage 6 of
the [platform unions 04 plan](../../../docs/plans/platform-unions-04-boundary-recursive-types.md). The platform
`local:tea-ui` runs the model/update/view loop. The application supplies its own `Model` and `Msg` types (with derived
schemas) and the three functions; the host holds the current model between calls as the program's own **`Model`
value** (a plain object, handed back with each message), and the view crosses as a real **`Node(Msg)` tree**.
There is no JSON view string, no hex and no snapshot on the hot path; snapshots survive as the persistence entries
`platformSave` and `platformLoad`.

There is no hosted operation: the platform is Laminar modules, a manifest and two small host loops. The ts-node adapter
declares `entryPolicy: repeatable` and both hosts import the `LifecycleError` class the re-entry guard emits (to let a
re-entry error through rather than report it as a fatal). The native transport needed a nominal record to be converted
through its box on the TypeScript profiles and the prelude `Option` (a `Model` holds options) to cross as a tagged
sum there; both are in `src/` (see the plan log). The 228-command form trace of the snapshot transport and of this one
agree on every frame (status, message, snapshot bytes, model) except the two messages the boundary now refuses itself;
that was compared by hand when the transport moved.

| Directory | Contents |
| --- | --- |
| `platform/` | The package: `Node` (the view vocabulary), `Ui` (the one checked error), `Snapshot` (snapshot writer, for persistence), `Driver`, `entry.lm`, `host/ts-browser`, `host/ts-node` |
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
`Checkbox(String, Bool, m)`; the `m` in a leaf is the message value the host delivers on a click. An application must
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

Two forms exist and differ for integers. What crosses the boundary (`Model` and `Msg` values, the view) is the program's
public form: `Int` is a JS number (a safe integer), `U64` a bigint, `U8`/`U32` numbers, an option `{tag: 'None'}` or
`{tag: 'Some', items: [value]}`, a union case `{tag, items}` (`items` absent without values) and a record a plain object.
The generated schema codecs (the dev trace's `model`, `restoreModel`) use the derived-schema text form: `Int` and `U64`
are decimal text and an option is `{tag: 'Some', value}`.

## The entries and the frame

The host calls four entries (no wrapper throws for a program-level outcome):

| Entry | Takes | Returns | Does |
| --- | --- | --- | --- |
| `platformStart()` | nothing | `Step` | `init`, and its view |
| `platformStep(model, msg)` | a `Model` and a `Msg` value | `Step` | `update`, then the new view; a rejection returns the model it was given |
| `platformSave(model)` | a `Model` | `{status, bytes, message}` | the model as snapshot bytes (persistence, the dev trace) |
| `platformLoad(bytes)` | snapshot bytes | `Step` | decodes with the derived `Model` schema and renders it; for a bad snapshot `status` is 1 and `model` is `init()` and not to be used |

`Step` is `{status, model: Model, view: Node(Msg), message}`, declared once as the alias `Driver.Step(m, n)`.

| `status` | Where | Meaning |
| --- | --- | --- |
| 0 | start, step, load | ok: `model` is the new model, `view` its tree |
| 1 | load | the bytes are not a valid `Model` (`message` lists the schema errors) |
| 3 | step | `update` threw `Ui.Rejected`; `model` is the model given and `view` renders it again; `message` is the reason |
| 4 | save | the model cannot be saved (an infinite or NaN `Float`; `message` starts `non-finite:`) |

A message that is not a valid `Msg` has no status: the boundary refuses it before the program runs and the host sees an
`invalid-value` error with a path (`platformStep parameter 1.Louder.items[0]: expected a safe integer`), which the hosts
report as a frame with status 2. The old statuses 2 (bad message) and 5 (internal) are gone, and so is the catch-all
`try` in the entries (the wrappers still build without an error row). An unexpected failure (a trap, a host exception) is
not a status either: the host sees an exception, keeps the model it had and carries on (`fatal` app; the TypeScript
module is reusable after one, unlike a native instance).

**Cost.** Each crossing copies the value (`deep-copy-at-boundary`), so a step is O(model + view). What it no longer pays is
the snapshot decode and encode, the view JSON and its hex messages; the before and after times are in the plan log.

**Snapshot** = the canonical `Schema.Input` byte encoding (`schemaTransportVersion` 3, the version-2 bytes; tags 1 through 10, listed in the [platform author guide](../../../docs/platform-author-guide.md#the-snapshot-and-transport-byte-format)) of the model, written by
`Snapshot.lm` and read by `Schema.decodeBytes`. It is canonical: equal models give equal bytes, and restoring a
snapshot and saving it again returns the same bytes. The generated TypeScript `encodeInput` writes identical bytes
(the test compares them on every frame of every trace). Limit 1 MiB.

**Nesting.** A recursive value (a `Msg`, a view) is converted at most 1000 levels deep (`LM_WIRE_MAX_DEPTH`); a view nested
deeper fails the entry as an unexpected failure.

## The two hosts

| Host | Adapter | What it is |
| --- | --- | --- |
| Browser | `local:tea-ui/ts-browser` (embedded, repeatable by its profile) | `index.ts`: `App` (holds the model), `createApp()`, and a DOM-free renderer (`vdom.ts`: `toVirtual`, `toHtml`, `findAction`); `mount(element, app)` in `dom.ts` |
| Terminal | `local:tea-ui/ts-node` (embedded, `entryPolicy: repeatable`) | `driver.ts`: reads JSON commands from standard input |

Both run the one model-holding loop in `view.ts` (`Loop`) and take the same commands (`start`, `send {msg}` with the `Msg`
as a plain object, `click {index}`, `show`, `restore {snapshot}` (hex, to `platformLoad`), `restoreModel {model}`) and
return the same frame `{op, status, message, snapshot, model, view}`. In the trace form a frame is filled by calling
`platformSave` and decoding the bytes (`model` is the snapshot in the generated `ModelInput` form, `snapshot` its hex)
and `view` is the native tree as deterministic JSON text; a model that cannot be saved ends the entry with status 4
and leaves the host where it was. `createApp({trace: false})` skips all of that (an entry costs the program call).
`click n` takes the n-th button or checkbox of the current view in document order, the same numbering the DOM-free
tree uses in `data-action`, and sends the `Msg` value the view holds (`data-message` is its JSON text, for inspection).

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

(`laminar run` refuses these embedded products.) The shared `view.ts` is byte for byte the same in both host
directories (assembly does not follow symlinks); a test pins the copies identical.

## What the tests establish

- **Identical traces.** For each application the same command corpus runs on the terminal host (a child process) and
  the browser host (in process): the frames are equal, in ordinary+strict and optimized+deferred builds. The `form`
  trace (228 commands) also runs against an independent TypeScript oracle of its update: models are equal step by
  step, including `Float` bits (a descent through the subnormal range to zero), 64-bit wrap-around, Unicode and
  control characters in strings, options and nested records, and a model that cannot be saved (status 4, from `platformSave`).
- **Lists and unions.** The `todo` trace (46 commands) runs on both hosts and covers clicks on list items, payload
  messages, rejections, and the boundary's refusals of a malformed message (unknown case, arity, payload type, a
  non-integer number, a non-object). Its frames are
  checked byte for byte: the program's `Snapshot.lm` writer against the generated TypeScript `encodeInput` on every
  frame, with `test/snapshot-writer-lists.test.ts` pinning tags 9 and 10 and a 2000-element model.
- **Native values.** The model is the program's value (`Int` a number, `U64` a bigint past 2^53, an option tagged), the view is a
  nested object tree, a click sends the `Msg` value the node holds, a rejected message returns the unchanged model and
  view, a refused message keeps the model, and a view nested at the 1000-level cap renders while one level more is an
  unexpected failure that leaves the host usable.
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
