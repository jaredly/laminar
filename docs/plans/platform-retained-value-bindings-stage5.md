# Stage 5 results: tea-ui as a client of the generic bindings

Status: complete, 2026-12-12. Implements "5. Migrate tea-ui as a client of the generic bindings" of
[platform-retained-value-bindings.md](platform-retained-value-bindings.md). Both tea-ui adapters select
`abiVersion: 3`; the terminal and browser hosts build the program with `createProgram({})`, hold the program's own
`Model` and view, send back the very `Msg` object a button holds, and read the view in place. The Laminar side of the
platform (`entry.lm`, `Driver.lm`, `Node.lm`, `Snapshot.lm`, schemas) is unchanged except for comments, and nothing in
`src/` changed in this stage.
Tests: `test/platforms/phase6-tea-ui.test.ts` (extended, 67 tests; the existing command corpus, the save/load tests and
the cache tests are kept as the one oracle) and `test/boundary/retained-values-conformance.test.ts` (the tea-ui row now
asserts the factory).

```sh
bun test ./test/platforms/phase6-tea-ui.test.ts -t 'layout and contract'
bun test ./test/platforms/phase6-tea-ui.test.ts -t 'DOM|renders|what crosses'
bun test ./test/platforms/phase6-tea-ui.test.ts -t 'identical model and message traces|schema-derived save'
bun test ./test/boundary/retained-values-conformance.test.ts -t 'tea-ui'
bun run laminar build examples/platforms/tea-ui/apps/todo/main.lm --target ts --optimize -o /tmp/tea
printf '%s\n' '{"op":"start"}' '{"op":"click","index":1}' | node /tmp/tea/dist/host/ts-node/driver.js screen
```

## What changed

| File | Change |
| --- | --- |
| `platform/platform.json` | both adapters `abiVersion: 3` (no operations module, nothing else) |
| `platform/host/ts-node/view.ts`, `host/ts-browser/view.ts` (identical copies, still pinned by a test) | `Program` is the generated `LmProgram`; `Msg`, `Model`, `ViewNode` are the generated `bindings.ts` types; `Loop` reads `Node` through `LmList.iterate`, stores the actual `Msg` in `Action`, sends it back unchanged, copies snapshot bytes only with `values.copyToUint8Array` / `copyFromUint8Array`, imports `LifecycleError` from the program module. New `Loop.sendHost(json)` for a JSON command (`values.host.Msg.fromHost`, status 2 on `invalid-value`); `viewText(view, messageText)` materializes messages for the trace only. `bytesOf` and the `Msg = unknown` / hand-written `ViewNode` types are gone. |
| `host/ts-node/driver.ts` | `createProgram({})` instead of `import * as program` plus a cast; terminal renderer walks list cells with `LmList.iterate`. |
| `host/ts-browser/index.ts` | `App` owns `createProgram({})`; `send(msg: Msg)` takes the program's value, `sendHost(json)` the JSON form; `virtual({messageText})`; re-exports the generated constructors as `msgs` and `nodes`. |
| `host/ts-browser/vdom.ts` | `VNode.message` holds the actual `Msg` on a button and on a checkbox `input`; `data-message` (a materialized copy) is built only when `toVirtual` is given `messageText`. |
| `host/ts-browser/dom.ts` | each button gets a `click` listener and each checkbox a `change` listener closing over its own `Msg`; no `data-action` lookup, delegation or JSON; typed against `Event` and the generated `Msg`. `mount` builds the live tree without `data-message`. |
| `platform/*.lm`, `Readme.md` | comments and the README describe the runtime-value host (the README measurement and author-guide rewrite stay stage 6). |
| `test/platforms/tea-ui-corpus.ts` | the refusal messages of a malformed JSON message now come from `fromHost` (`Msg.Louder.items[0]: expected a safe integer`) instead of the structural wrapper (`platformStep parameter 1.Louder...`). Statuses are unchanged. |

## Evidence against the exit criteria

| Criterion | Evidence |
| --- | --- |
| Both adapters on ABI 3, no `src/` or retained-type declaration for tea-ui | layout test (manifest `abiVersion` 3; hosts contain `createProgram({})`, no `import * as program`, no `Node`/`Model` `toHost`/`fromHost`; no file under `src/` mentions `platformStep`, `platformStart`, `Driver.Step` or `retain Model`); conformance test (factory emitted on both profiles, no static `platformStep`, no host import) |
| Browser/terminal command corpus | the whole existing corpus (counter, form 228 commands with the TypeScript oracle, todo, fatal; ordinary+strict and optimized+deferred) runs on both hosts and yields identical frames; the checks against the generated JS encoder, snapshot bytes and screens are unchanged |
| Save/load parity, byte formats and malformed files unchanged | the snapshot-restore, JSON-restore, state-file, invalid-snapshot and cross-application tests pass unchanged; a one-off differential run of an 11-command form trace (messages, a rejection, a refusal, a bad snapshot, a non-savable model) against the commit before this stage (ABI 1) gave byte-identical frames (snapshot hex, model, view text, messages) except the one refusal message above; new test "transports snapshots only as explicit copies" (copy out and in do not alias, one file loads repeatedly, malformed bytes are status 1 data) |
| Identical runtime model/message roundtrip | optimized build with a spying program: the model passed to `platformStep` `===` the model the loop held, the message `===` the object inside the view, the loop then holds the Step's own model and view, a rejection returns the model given |
| Real DOM event typechecking | the build fails when `dom.ts` sends a string where a `Msg` is required and when a handler has the wrong event shape; `mount` is also executed against a minimal stand-in document: the listener sends the very `Msg` object the view holds, the tree is rebuilt, a detached mount no longer reacts, the live tree has no `data-message` |
| Live view path without whole-tree boundary conversion | a spy over `values.host` records no `toHost` or `fromHost` call across start, 5 constructed messages, clicks and `actions()` (entries are exactly one `platformStart` and `platformStep` calls); only `sendHost` calls `Msg.fromHost` and only the trace calls `Msg.toHost` (never `Model` or `Node`); a view nested 2500 levels renders (the structural 1000 cap no longer applies to a value passed as is) |
| Host may retain old messages/views | test: the `Add` message of the very first view is sent after five more steps, the first model branches independently of the held one |
| Messages from new host input use generated constructors | `Msg.Add('milk')` and the JSON `{tag:'Add', items:['milk']}` produce identical frames for six messages |

## Decisions and deviations

- **Message text of a refused JSON message changed.** A refused message is still status 2 and the program does not run, but
  the text is now `fromHost`'s (`Msg.<case>...`). A message from the view or a constructor cannot be refused: a trusted host
  is not validated (the plan's contract). The corpus expectations were updated, not a second oracle added.
- **`send` takes a `Msg`, `sendHost` takes JSON.** `App.send(msg)` previously took a plain object. The JSON `send` command
  still does and now goes through `Loop.sendHost`, so every script in the corpus is unchanged.
- **Host files name the application's types by source name** (`Model`, `Msg`, `Node` from `bindings.ts`). The platform
  contract fixes `Model` and `Msg`; if an application declared several instantiations of `Node` the generated names would carry
  fingerprint suffixes and `view.ts` would fail to typecheck (a build error, not silent). No application does.
- **`data-message` remains for inspection** (`App.virtual()` and `html()` build it with `Msg.toHost`); the live `mount` path
  does not. `findAction` returns an empty string for a tree without it.
- **Checkbox events use `change`**, buttons `click` (previously one delegated `click`).
- **The depth cap is gone from the live path.** The old "fails one entry one level past the cap" test was replaced by renders of
  1000, 1001 and 2500 levels. The explicit materializers (`toHost`, `fromHost`, the trace's `viewText`) keep their 1000 cap.
- **Generated tag strings contain the absolute source path** of a nominal (`@%2FUsers%2F...%2FModel%2Elm@Model`) in
  `bindings.ts`. Hosts here never touch it (they use `Model.fields` or `toHost`), but it makes the generated bindings differ
  between checkouts; stage 6 or a follow-up may want a path-independent tag in declarations.
- `bench/tea-ui-boundary-baseline.ts` and `bench/tea-ui-step.ts` copy or build the shipped tea-ui, which is now ABI 3 with the
  new hosts, so they no longer measure the structural baseline their raw results record. They were not run or edited; stage 6
  should extract tea-ui from the commit before this stage (`git archive 1eee99e examples/platforms/tea-ui`) for the baseline
  arm.

## Open for stage 6

- Measurements of the three arms on the same workloads and the docs (`docs/platform-author-guide.md`, `docs/host-bindings-api.md`,
  tea-ui README numbers, task 06, tasks index).
- The baseline and step benchmarks above need the old tea-ui as a separate source.
- The playground and other docs do not mention tea-ui hosts; none needed changes.
