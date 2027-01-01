# Examples

Each `.lm` file starts with a comment that says what it shows.

| Folder | Contents |
|---|---|
| [`language/`](language/) | Short programs, one language feature or a few each. Start with [`flow.lm`](language/flow.lm) for a tour of lenses. |
| [`pure/`](pure/) | Programs for pure mode (`--pure`). |
| [`programs/`](programs/) | Complete programs on the `demo-io` platform: games and a Mandelbrot renderer. |
| [`servers/`](servers/) | One web server written four ways, on the `demo-net` platform. |
| [`state/`](state/) | A todo list built on the undo library in [`lib/state/`](../lib/state/), with Lean proofs. |
| [`platforms/`](platforms/) | Platform packages and the applications that run on them. See the [platform author guide](../docs/platform-author-guide.md). |
| [`lean-checker/`](lean-checker/) | Laminar modules emitted to Lean and proved there. |
| [`emitted/`](emitted/) | Checked-in compiler output (TypeScript, C and Go) for programs in `language/` and `pure/`. Do not edit it; `bash examples.sh` regenerates it. |

Run one from the repository root:

```sh
bun run laminar run examples/language/method-calls.lm --target reference
```

`bun scripts/check-examples.ts` checks every `.lm` file here. Files that are meant to fail are
listed in [`test/support/example-check-expectations.ts`](../test/support/example-check-expectations.ts).


## Platforms

Each directory under `platforms/` is a platform, its applications, or both. The
[platform author guide](../docs/platform-author-guide.md) explains how they work.

| Platform | For | Targets |
| --- | --- | --- |
| [portable-cli](platforms/portable-cli/Readme.md) | The smallest complete platform. [hello-cli](platforms/hello-cli/main.lm) is an application on it | `native`, `go`, `ts`, `wasm` |
| [author-walkthrough](platforms/author-walkthrough/Readme.md) | One platform grown in four steps | `native`, `go`, `ts` |
| [demo-io](platforms/demo-io/Readme.md) | Terminal input, files and random numbers | `native`, `go`, `ts`, `wasm` |
| [demo-net](platforms/demo-net/Readme.md) | Sockets, channels and tasks | `go` |
| [async-cli](platforms/async-cli/platform.lm) | Tasks, channels and HTTP. The applications are in [async-demo](platforms/async-demo/main.lm) | `go`, `ts` |
| [restricted](platforms/restricted/Readme.md) | Limiting what an application may do | `native`, `go`, `ts` |
| [sqlite](platforms/sqlite/Readme.md), [sqlite-repl](platforms/sqlite-repl/Readme.md) | A database, as linear resources | `native`, `ts` |
| [sqlite-core](platforms/sqlite-core/Readme.md) | The operations that the SQLite platforms share. Needs Node 24 | `ts` |
| [go-http](platforms/go-http/Readme.md), [go-chat](platforms/go-chat/Readme.md) | An HTTP handler, and a full chat server | `go` |
| [worker-queue](platforms/worker-queue/Readme.md) | Callbacks for messages, timers and signals | `go`, `ts` |
| [text-game](platforms/text-game/Readme.md) | Terminal games with a frame clock | `native`, `go`, `ts` |
| [game-2d](platforms/game-2d/Readme.md) | 2D graphics and input, including Android | `native`, `android`, `wasm-direct-browser` |
| [image-draw](platforms/image-draw/Readme.md) | Command-line parsing from a schema. [image-draw-panel](platforms/image-draw-panel/panel.lm) is an application on it | `native`, `go`, `ts-browser` |
| [tea-ui](platforms/tea-ui/Readme.md), [declarative-ui](platforms/declarative-ui/Readme.md) | Browser interfaces | `ts-browser`; `tea-ui` also `ts` |
| [retained-values](platforms/retained-values/Readme.md) | Keeping a program's values in the host between calls | `ts`, `ts-browser` |
| [stepper](platforms/stepper/platform/platform.lm) | Calling a Wasm program from Node or a page | `wasm`, `wasm-direct-browser` |
| [test-platform](platforms/test-platform/platform.lm) | The minimal platform that the compiler tests use | `native`, `go`, `ts`, `wasm` |
