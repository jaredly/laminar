# `tea-ui`: model, update, view with native values

Platforms phase 6, stage 6 ([plan](../../../docs/done/platforms-plan-phase6.md)), moved to native values by stage 6 of
the [platform unions 04 plan](../../../docs/done/platform-unions-04-boundary-recursive-types.md). The platform
`local:tea-ui` runs the model/update/view loop. The application supplies its own `Model` and `Msg` types (with derived
schemas) and the three functions; the host holds the current model between calls as the program's own **`Model`
value** (a plain object, handed back with each message), and the view crosses as a real **`Node(Msg)` tree**.
There is no JSON view string, no hex and no snapshot on the hot path; snapshots survive as the persistence entries
`platformSave` and `platformLoad`.

Both adapters select the **reference interface (ABI 3)** of the [retained-value bindings plan](../../../docs/done/platform-retained-value-bindings.md)
(stage 5 migrated them from the structural ABI 1): the host builds the program with `createProgram({})`, and `Model`,
`Msg` and `Node` values cross unchanged, so the host holds the program's own objects, reads the view in place and sends
back the very `Msg` object a button holds. Where this file says "plain object" for a model, a message or a view below, read
the program's runtime value and the generated `laminar_generated/bindings.ts` declarations; `values.host.<Type>.toHost` /
`fromHost` are the explicit conversions to and from plain data. The author-facing description is the
[platform author guide](../../../docs/platform-author-guide.md#passing-values-by-reference-on-typescript-abi-3) and the
measurements are [below](#measurements).

There is no hosted operation: the platform is Laminar modules, a manifest and two small host loops. The ts-node adapter
declares `entryPolicy: repeatable` and both hosts import the `LifecycleError` class the re-entry guard emits (to let a
re-entry error through rather than report it as a fatal). The native transport needed a nominal record to be converted
through its box on the TypeScript profiles and the prelude `Option` (a `Model` holds options) to cross as a tagged
sum there; both are in `src/` (see the plan log). The 228-command form trace of the snapshot transport and of this one
agree on every frame (status, message, snapshot bytes, model) except the two messages the boundary now refuses itself;
that was compared by hand when the transport moved.

| Directory   | Contents                                                                                                                                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/` | The package: `Node` (the view vocabulary), `Ui` (the one checked error), `Snapshot` (snapshot writer, for persistence), `Driver`, `entry.lm`, `host/ts-browser`, `host/ts`                                     |
| `apps/`     | `counter` (smallest program), `form` (every scalar shape, and a sixteen-case payload-union `Msg`), `todo` (a `List` of records in the model, a payload-union `Msg`), `fatal` (a deliberate unexpected failure) |

## Running the counter in a browser

```sh
bun cli/laminar.ts dev examples/platforms/tea-ui/apps/counter/main.lm
#   open http://127.0.0.1:5180/ (the port is printed; the next free one is used if it is taken)
```

`laminar dev` builds the counter for `ts-browser`, serves it, and watches its sources. The page keeps its state
across an edit of the application:

- **Edit `view`** (or `update`, or a helper): the page repaints from the model it holds, so the count stays and
  the new text shows without a click. A button whose message changed sends the new message when clicked.
- **Edit `Model`** (for example add a field): the page reloads and keeps its model. The model is saved before the
  reload and loaded with the new `Model`'s schema, so a new field with a default (`extra: Int = 5`) takes its default
  and the count stays. If the saved model does not load (a field's type changed, or a new field has no default), the
  page starts again from `init` with no error on the page.
- **Edit the host** (`platform/host/ts-browser`, the page, `platform.json`): the page reloads and keeps its model, as
  above.
- A reload that you make yourself (F5, or `location.reload()`) starts from `init`: only a reload by `laminar dev`
  keeps the model.
- **A type error**: an overlay shows the diagnostics and the running page is untouched; fixing the error swaps the
  code in and removes the overlay.

Browser tests of this are in `test/dev/browser.test.ts` (Chromium; set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to a
Chromium, or `LAMINAR_REQUIRE_BROWSER=1` to fail when none is found). See
[the browser dev server plan](../../../docs/done/browser-dev-server.md).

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
pure and their rows are closed, so an application that divides by a variable whole number (a checked `DivisionByZero`) or panics must handle it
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
own runtime value: `Int` is a JS number (a safe integer), `U64` a bigint, `U8`/`U32` numbers, a record a nominal box
`{tag, items: [fields]}`, an option or union case `{tag, items}` (`items` is empty without values) and a list a chain of
`cons`/`nil` cells. `values.host.<Type>.toHost` gives the plain-data form (`{tag: 'Some', items: [value]}`, nullary
cases without `items`, lists as arrays), which is also what a JSON `send` command uses. The generated schema codecs (the
dev trace's `model`, `restoreModel`) use the derived-schema text form: `Int` and `U64` are decimal text and an option is
`{tag: 'Some', value}`.

## The entries and the frame

The host calls four entries (no wrapper throws for a program-level outcome):

| Entry                      | Takes                       | Returns                    | Does                                                                                                                                |
| -------------------------- | --------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `platformStart()`          | nothing                     | `Step`                     | `init`, and its view                                                                                                                |
| `platformStep(model, msg)` | a `Model` and a `Msg` value | `Step`                     | `update`, then the new view; a rejection returns the model it was given                                                             |
| `platformSave(model)`      | a `Model`                   | `{status, bytes, message}` | the model as snapshot bytes (persistence, the dev trace)                                                                            |
| `platformLoad(bytes)`      | snapshot bytes              | `Step`                     | decodes with the derived `Model` schema and renders it; for a bad snapshot `status` is 1 and `model` is `init()` and not to be used |
| `platformView(model)`      | a `Model`                   | `Step`                     | renders a model the host already holds, without `update` (status 0, the same model); the browser host calls it after a code swap    |

`Step` is `{status, model: Model, view: Node(Msg), message}`, declared once as the alias `Driver.Step(m, n)`.

| `status` | Where             | Meaning                                                                                                       |
| -------- | ----------------- | ------------------------------------------------------------------------------------------------------------- |
| 0        | start, step, load | ok: `model` is the new model, `view` its tree                                                                 |
| 1        | load              | the bytes are not a valid `Model` (`message` lists the schema errors)                                         |
| 3        | step              | `update` threw `Ui.Rejected`; `model` is the model given and `view` renders it again; `message` is the reason |
| 4        | save              | the model cannot be saved (an infinite or NaN `Float`; `message` starts `non-finite:`)                        |

A message that is not a valid `Msg` has no program status. A `Msg` the host builds with a generated constructor
(`Msg.Add('milk')`) or takes from the view is the program's value and is passed as is; a message given as JSON (a
`send` command) is checked once by `values.host.Msg.fromHost`, which fails with an `invalid-value` trap and a path
(`Msg.Louder.items[0]: expected a safe integer`), and the hosts report that as a frame with status 2 without calling the
program. The old statuses 2 (bad message) and 5 (internal) are gone, and so is the catch-all
`try` in the entries (the wrappers still build without an error row). An unexpected failure (a trap, a host exception) is
not a status either: the host sees an exception, keeps the model it had and carries on (`fatal` app; the TypeScript
module is reusable after one, unlike a native instance).

**Cost.** A crossing copies nothing: the model, the message and the view pass by reference (O(1)), so what a step costs is
`update`, `view` and the host's own traversal of the tree. Before the migration each crossing validated and rebuilt the value;
see [Measurements](#measurements). A nominal's generated `tag` string contains the declaring module's absolute path, so the
generated `bindings.ts` differs between checkouts; the hosts here never spell it (they use `Model.fields`, constructors and
guards), and a path-independent tag is a follow-up.

**Snapshot** = the canonical `Schema.Input` byte encoding (`schemaTransportVersion` 3, the version-2 bytes; tags 1 through 10, listed in the [platform author guide](../../../docs/platform-author-guide.md#the-snapshot-and-transport-byte-format)) of the model, written by
`Schema.encodeBytes` (through the `Snapshot.lm` façade) and read by `Schema.decodeBytes`. It is canonical: equal models give equal bytes, and restoring a
snapshot and saving it again returns the same bytes. The generated TypeScript `encodeInput` writes identical bytes
(the test compares them on every frame of every trace). Limit 1 MiB.

**Nesting.** A value passed as is has no depth cap, so a view nested 2500 levels renders (the host's own recursion is the
limit). The explicit materializers (`toHost`, `fromHost`, the trace's `viewText`) still cap at 1000 nominal levels.

## The two hosts

| Host     | Adapter                                                         | What it is                                                                                                                                                                                                                                                                                                                                      |
| -------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser  | `local:tea-ui/ts-browser` (embedded, repeatable by its profile) | `index.ts`: `App` (holds the model; `send(msg)` takes a `Msg`, `sendHost(json)` a plain object), `createApp()`, the generated constructors `msgs` and `nodes`, and a DOM-free renderer (`vdom.ts`: `toVirtual`, `toHtml`, `findAction`); `mount(element, app)` in `dom.ts` puts a listener holding the actual `Msg` on each button and checkbox |
| Terminal | `local:tea-ui/ts-node` (embedded, `entryPolicy: repeatable`)    | `driver.ts`: reads JSON commands from standard input                                                                                                                                                                                                                                                                                            |

Both run the one model-holding loop in `view.ts` (`Loop`) and take the same commands (`start`, `send {msg}` with the `Msg`
as plain JSON (built into the program's `Msg` once), `click {index}`, `show`, `restore {snapshot}` (hex, to `platformLoad`), `restoreModel {model}`) and
return the same frame `{op, status, message, snapshot, model, view}`. In the trace form a frame is filled by calling
`platformSave` and decoding the bytes (`model` is the snapshot in the generated `ModelInput` form, `snapshot` its hex)
and `view` is the native tree as deterministic JSON text; a model that cannot be saved ends the entry with status 4
and leaves the host where it was. `createApp({trace: false})` skips all of that (an entry costs the program call).
`click n` takes the n-th button or checkbox of the current view in document order, the same numbering the DOM-free
tree uses in `data-action`, and sends the `Msg` value the view holds (`data-message` is its JSON text, a materialized copy for inspection that the
live `mount` path does not build).

```sh
# from ts/
bun cli/laminar.ts build examples/platforms/tea-ui/apps/counter/main.lm --target ts -o /tmp/tea
printf '%s\n' '{"op":"start"}' '{"op":"click","index":2}' '{"op":"click","index":3}' | node /tmp/tea/dist/host/ts/driver.js screen
# count: 0 (0 handled)
# [1] -  [2] +  [3] x2  [4] reset
# ...
node /tmp/tea/dist/host/ts/driver.js trace --state /tmp/tea/model.hex < commands.jsonl   # one JSON frame per line; the model survives the process
bun cli/laminar.ts build examples/platforms/tea-ui/apps/counter/main.lm --target ts-browser -o /tmp/tea-web   # dist/host/ts-browser/index.js
```

(`laminar run` refuses these embedded products.) The shared `view.ts` is byte for byte the same in both host
directories (assembly does not follow symlinks); a test pins the copies identical.

## Measurements

Optimized todo application, no tracing, ts-browser adapter, 0/10/100/1000 items, Bun 1.4.2 on Apple silicon. Three arms:
the structural ABI 1 version (extracted from git history, `1eee99e`), the shipped ABI 3 version read in place, and the ABI 3
program driven with explicit `toHost`/`fromHost` of the whole model, message and view every frame. Medians of 25 samples
(5 warmups); spreads, the program-call/traversal/persistence split and the memory evidence are in
[the stage 6 note](../../../docs/done/platform-retained-value-bindings-stage6.md), raw results in `bench/results/`.

| At 1000 items, microseconds          | structural | reference (shipped) | materialized |
| ------------------------------------ | ---------: | ------------------: | -----------: |
| model passed in, returns 0           |         87 |               0.004 |              |
| view passed in and out               |        495 |               0.016 |              |
| `platformStep`, view-created message |        604 |                 375 |              |
| a frame: step + in-place render      |       1151 |                 568 |         1204 |
| `platformSave` + bytes               |      47384 |               46303 |              |

Passing a value is flat at a few nanoseconds whatever its size; a step is about 1.5 to 2 times faster because the conversion is
gone; a frame is about twice as fast, part of which is a renderer that no longer builds JSON text for every message
(`helper.toVirtualText` in the raw results is the old renderer's work). Persistence is unchanged and two orders of magnitude
larger than a step. Reproduce: `bun bench/tea-ui-reference-compare.ts --out bench/results/tea-ui-reference-compare.jsonl`.

## What the tests establish

- **Identical traces.** For each application the same command corpus runs on the terminal host (a child process) and
  the browser host (in process): the frames are equal, in ordinary+strict and optimized+deferred builds. The `form`
  trace (228 commands) also runs against an independent TypeScript oracle of its update: models are equal step by
  step, including `Float` bits (a descent through the subnormal range to zero), 64-bit wrap-around, Unicode and
  control characters in strings, options and nested records, and a model that cannot be saved (status 4, from `platformSave`).
- **Lists and unions.** The `todo` trace (46 commands) runs on both hosts and covers clicks on list items, payload
  messages, rejections, and the boundary's refusals of a malformed message (unknown case, arity, payload type, a
  non-integer number, a non-object). Its frames are
  checked byte for byte: the program's `Schema.encodeBytes` writer (through `Snapshot.lm`) against the generated
  TypeScript `encodeInput` on every frame, with `test/snapshot-writer-lists.test.ts` pinning tags 9 and 10 and a
  2000-element model.
- **Runtime values.** The model is the program's value (read in place: `Int` a number, `U64` a bigint past 2^53, an option
  tagged), the view is its own list cells and tagged nodes, a click sends the `Msg` object the node holds (the same
  object, tested), the model goes back as the very object the step returned, a rejected message returns the model given,
  a refused JSON message keeps the model, no `toHost`/`fromHost` runs on the live path, an old view's message stays valid,
  and a view nested 2500 levels renders.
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

- **Browser coverage is the counter under `laminar dev`.** `dom.ts` is compiled with the DOM library (a type error there,
  including a handler that sends anything but a generated `Msg`, fails the build, tested) and driven against a minimal
  stand-in document by `phase6-tea-ui.test.ts`. The Chromium tests in `test/dev/browser.test.ts` run it in a real page,
  for the counter only; the other applications are not run in a browser.
- **Entry re-entry guard.** The ts-browser/ts-node re-entry guard (stage 4) cannot be exercised here: the platform has
  no hosted operation, so a program has no way to call back into an entry.
- **Negative zero** is preserved bit for bit by the shared `Schema.encodeBytes` writer (its sign is read through
  the IEEE-754 reciprocal), so every finite `Float` including `-0.0` round-trips.
- **Effects and commands.** `update` is pure; there is no `Cmd`, no subscription and no host effect. A platform that
  wants them would add hosted operations and widen `update`'s row.
- **Large models.** `Schema.encodeBytes` sizes the output and fills one vector, and every loop over a string, a
  record or a list is a tail call, so its stack depth is the nesting of the value. The language runtime is the limit: the TypeScript
  backend copies a list each time a function receives it, so a model or message list of several thousand elements
  can overflow the host stack and costs more than linear time per call (`todo` stays small for this reason).
  Snapshots are for application state, not bulk data; the 1 MiB transport limit applies.
- **Native, Go and Wasm targets** are rejected with the adapter list (`platform/unsupported-adapter`).
- Only Node 24 on macOS/arm64 was run; the CI step is the first Linux run.
