# demo-net

A demo/teaching platform for programs with sockets and tasks: console output, blocking TCP
listeners and connections, channels and sleep. It is **not** a production platform.
It exists so that the `server*.lm` examples get their concurrency and networking from a platform
declaration instead of ambient builtins (see `docs/done/no-builtin-effects.md`, stage 2b).

It is the networking sibling of `demo-io`: input, files and random numbers stay there, and this
platform provides only what the servers use.

```lm
app { pf: platform "../platforms/demo-net" }
import pf.Console
import pf.Network

fn main() {
    let listener = Network.listen(8080)
    Console.print("listening")
    let conn = Network.accept(listener)
    Network.send(conn, "hello\n")
    Network.closeHandle(conn)
}
```

## Modules

| Module    | Operation                     | Effects            | Checked errors             |
| --------- | ----------------------------- | ------------------ | -------------------------- |
| `Console` | `print :: (String) -> ()`     | `Stdout`           | `IoError`                  |
| `Network` | `listen :: (Int) -> Int`      | `Network`          | `InvalidPort`, `IoError`   |
|           | `accept :: (Int) -> Int`      | `Network`, `Async` | `InvalidHandle`, `IoError` |
|           | `recv :: (Int) -> String`     | `Network`, `Async` | `InvalidHandle`, `IoError` |
|           | `send :: (Int, String) -> ()` | `Network`          | `InvalidHandle`, `IoError` |
|           | `closeHandle :: (Int) -> ()`  | `Network`          | `InvalidHandle`, `IoError` |
| `Channel` | `new :: () -> Chan(a)`        | `Channel`          | —                          |
|           | `send :: (Chan(a), a) -> ()`  | `Channel`, `Async` | —                          |
|           | `recv :: (Chan(a)) -> a`      | `Channel`, `Async` | —                          |
| `Clock`   | `sleep :: (Int) -> ()`        | `Sleep`, `Async`   | —                          |

`Network` reports I/O failures with `Console.Error`'s `IoError({message, operation, resource})`,
because one case name may not appear twice in a function's error list. A program that catches
`IoError` catches it from both modules.

## Semantics (the former builtins', unchanged)

- `print` writes the string and a newline to stdout. The host serializes whole lines under a lock,
  so concurrent tasks never interleave them.
- `listen(port)` binds a TCP listener on every interface and returns an integer handle. A port
  outside `0..65535` is `InvalidPort`; a bind failure is `IoError`.
- `accept(listener)` waits for one connection and returns a handle for it. An unknown or
  non-listener handle is `InvalidHandle`; an accept failure is `IoError`.
- `recv(connection)` returns what one read returns, up to 8192 bytes, as text. End of input is
  `""`; an `InvalidHandle` for a non-connection, or `IoError` when an error came with no bytes.
- Cancelling a task interrupts its `accept` or `recv`, and the listener or connection stays as good as it was. Tasks that
  wait on the same one take turns. `send` is not interrupted, so a peer that never reads can hold it up.
- `send(connection, text)` writes all of the text, looping over partial writes. A failure is
  `InvalidHandle` or `IoError` (bytes already written may remain).
- `closeHandle(handle)` closes a listener or connection. Closing the same handle twice, or closing
  an unknown handle, is harmless.
- Starting a task is the language's `~async f(x)`, not an operation of this platform. Its arguments
  move or are shared and are never borrowed, so two tasks cannot reach the same mutable data.
- Channels are unbuffered: `send` blocks until a task receives, and `recv` blocks until a task
  sends. A function sent over a channel must be called exactly once.
- `sleep(milliseconds)` blocks the current task while other tasks keep running.

`Channel.send` takes its value as `mut`. A shared value (including a
channel handle returned by `Channel.new`, or a value captured by a task) must be `dup`ed before it
is sent; the server examples do this when they send a reply channel or return a recycled slot. A
closure that ends in a `try`/`catch` returns a shared `()`; the `server-workers` job adds a
final `()` so the closure's result is owned and fits the channel's element type.

## Driver and exit codes

`Driver.run` calls the application once. An unhandled checked error becomes an exit status:
`0` success and `74` for any `IoError`, `InvalidPort` or `InvalidHandle` (I/O and network failure).
`70` is the platform convention for a trap, panic or boundary failure.

The example servers never return, so stopping them with `SIGTERM` does not go through the driver;
the process exits with the signal. A program that finishes normally exits `0`.

## Why Go only

`src/runtime-imports.ts` declares every network operation (`listen`, `accept`, `recv`, `send`,
`closeHandle`) as `backends: ['go']`. A platform adapter must implement every foreign hosted
operation, so no C, TypeScript, reference or Wasm adapter can exist without inventing a socket
implementation for it. This is exactly the gap the pre-migration compatibility path had: sockets
were Go-only there too. The Go host in `host/go/main.go` is the only adapter.

Sleep and the channel operations are compiler runtime services rather than host calls (see
`runtimeServices` in `platform.json`); the Go code generator implements them with timers and Go
channels, and runs each task that `async` starts as a goroutine. Its tasks call the host at the same time, which the
adapter allows with `"scheduler": true`; the host still calls the entry synchronously. The C and Wasm
profiles have no task implementation.

## Try it

```sh
bun cli/laminar.ts run examples/servers/server.lm --target go
curl localhost:8080/            curl localhost:8080/count
```

The conformance test builds `apps/conformance.lm` on a free port, sends one HTTP request and
expects a clean exit:

```sh
bun test ./test/platforms/demo-net.test.ts
```
