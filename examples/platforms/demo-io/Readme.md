# demo-io

A demo/teaching platform for interactive, blocking programs: console output, line and key input,
whole-file reads and writes, and seeded random numbers. It is **not** a production platform. It exists so
that examples like `guess-my-number` and `snake` can get their input and output from a platform
declaration instead of ambient builtins (see `docs/done/no-builtin-effects.md`).

Adapters: C/native, Go/native and TypeScript/Node. Wasm is out of scope.

```lm
app { pf: platform "../platforms/demo-io" }
import pf.Console

fn main() {
    let name = Console.getInput("name? ")
    Console.print("hello ${name}")
}
```

## Modules

| Module    | Operation                                  | Effects           | Checked errors           |
| --------- | ------------------------------------------ | ----------------- | ------------------------ |
| `Console` | `print :: (String) -> ()`                  | `Stdout`          | `IoError`                |
|           | `write :: (String) -> ()`                  | `Stdout`          | `IoError`                |
|           | `getInput :: (String) -> String`           | `Stdout`, `Stdin` | `IoError`                |
|           | `waitKey :: (Int) -> String`               | `Stdout`, `Stdin` | `IoError`                |
| `File`    | `readBytes :: (String) -> Vector(U8)`      | `Read`            | `IoError`                |
|           | `writeFile :: (String, Vector(Int)) -> ()` | `Write`           | `IoError`, `InvalidByte` |
|           | `writeBytes :: (String, Vector(U8)) -> ()` | `Write`           | `IoError`                |
| `Random`  | `below :: (Int) -> Int`                    | `Draw`            | `InvalidRandomBound`     |

The semantics are the former builtins', unchanged:

- `print` writes the string and a newline. `write` writes the string and flushes.
- `getInput` writes the prompt to stdout, then reads one stdin line without its newline (and without a
  trailing carriage return). End of input ends the line, so it returns `""` once input is exhausted.
- `waitKey` flushes stdout and returns one byte of stdin as a one-character string (a byte above 0x7f
  is the Latin-1 character of that code point), or `""` at end of input.
- `readBytes` returns the file's bytes; `writeFile` takes byte values and fails with `InvalidByte` (the
  index and value) for any outside `[0, 255]` before writing anything; `writeBytes` takes bytes.
- `below(n)` is a pseudo-random integer in `[0, n)` for `n` in `[1, 2^32)`, else `InvalidRandomBound`.
  It is xorshift32 (13, 17, 5) seeded from `LAMINAR_SEED` when set (read as an unsigned integer; `0`
  becomes `2463534242`), else from the clock, so a fixed seed gives the same sequence on every adapter.

`File` reports I/O failures with `Console.Error`'s `IoError({message, operation, resource})`, because
one case name may not appear twice in a function's error list. A program that catches `IoError` catches
it for all three modules.

## Driver and exit codes

`Driver.run` calls the application once and maps an unhandled checked error to an exit status:
`0` success, `64` `InvalidRandomBound`, `65` `InvalidByte`, `74` `IoError`. `70` is the platform
convention for a trap, panic or boundary failure.

## Differences from the old ambient builtins

These are the gaps and changes to know about when migrating a program:

- **`waitKey` ignores its timeout** on every adapter (the old reference evaluator did too, but the old
  native and Go runtimes honored it). Both input operations block until a byte or end of input.
- **No suspension.** Input blocks the whole process. This keeps the operations ordinary hosted
  operations on every profile; a program that uses tasks and input together needs a different
  platform.
- **The reference evaluator is not an adapter.** `bun cli/laminar.ts run` goes through a real adapter
  (`--target ts`, `native`, `go` or `wasm`), so scripted input is supplied on the process's stdin.
- **Applications** receive shared (not `mut`) results from hosted operations; use `dup` before
  borrowing them mutably.
- `heapsize` and `sleep`/channels/sockets are not here. Servers use `demo-net`.

## Try it

Piped input reaches the program. From the repository root:

```sh
printf 'ann\nx' | LAMINAR_SEED=7 bun cli/laminar.ts run examples/platforms/demo-io/apps/probe.lm --target ts
```

Or build an artifact and run it yourself:

```sh
bun cli/laminar.ts build examples/platforms/demo-io/apps/probe.lm --target ts -o /tmp/probe
printf 'ann\nx' | LAMINAR_SEED=7 node /tmp/probe/dist/host/ts/driver.js
```

(`--target native` and `--target go` produce an executable instead; see the `build` output.) The
conformance test builds each target and feeds stdin through the artifact runner:

```sh
bun test ./test/platforms/demo-io.test.ts
```

## Browser playground

`host/browser/` holds the playground glue (see the
[platform author guide](../../../docs/platform-author-guide.md#browser-playground-support)):
`host.ts` (worker-safe: `demoIoForeign` reference hooks and `demoIoHostOperations` for the compiled
TypeScript backend, plus `MemoryFiles`), `state.ts` (the reducer: the in-memory files and the exit
status; files are snapshotted into the next worker) and `view.tsx` (the console pane with the input
line and the `FilesPanel`). Engines are `reference` and `ts`; `getInput`/`waitKey` suspend with
`input`/`key` requests the view answers. Run `examples/platforms/demo-io/apps/probe.lm` in the
playground.
