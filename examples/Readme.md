# Examples

Run these from the repository root. Files without an `app` header use the bundled platform and need no
setup. The `reference` target needs no toolchain:

```sh
bun run laminar run examples/method-calls.lm --target reference
```

## The language

| Example | Shows |
| --- | --- |
| [generic.lm](generic.lm) | A generic function used at two types |
| [bump.lm](bump.lm), [deep-update.lm](deep-update.lm) | Updating a list in place through a lens |
| [dual-share.lm](dual-share.lm), [readonly-lenses.lm](readonly-lenses.lm) | Shared values, and lenses that only read |
| [flow.lm](flow.lm) | The flow-typing examples that Laminar began from |
| [records.lm](records.lm), [unions.lm](unions.lm), [map-set.lm](map-set.lm) | Data types |
| [method-calls.lm](method-calls.lm), [where-clauses.lm](where-clauses.lm) | Receiver calls and method constraints |
| [errors.lm](errors.lm) | Throwing, catching, and cleaning up after a throw |
| [pure/](pure/) | The [pure teaching syntax](../docs/language-guide.md#pure-teaching-syntax). Pass `--pure` |

## Programs

| Example | Shows |
| --- | --- |
| [guess-my-number.lm](guess-my-number.lm), [snake.lm](snake.lm), [tic-tac-toe.lm](tic-tac-toe.lm) | Terminal games |
| [mandelbrot.lm](mandelbrot.lm) | Numeric code |
| [server.lm](server.lm), [server-bounded.lm](server-bounded.lm), [server-pool.lm](server-pool.lm), [server-workers.lm](server-workers.lm) | Web servers built on tasks. Need `--target go` |
| [state/main.lm](state/main.lm) | A todo list with undo, on the [state library](../docs/state-library.md) |
| [lean-checker/](lean-checker/README.md) | Extracting definitions to Lean to prove things about them |

The `*.lm.c`, `*.lm.ts` and `*.lm.go` files are compiler output, kept so that changes to it show up in
review. Regenerate them with `bash examples.sh` instead of editing them.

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
