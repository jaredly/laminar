# Command-line reference

The `laminar` command checks, runs, builds and tests Laminar programs. From a checkout, run it with Bun:

```sh
bun run laminar check main.lm     # the package script
bun cli/laminar.ts check main.lm  # the same command, without the script's echo
cli/laminar check main.lm         # a shell launcher for the same file
```

This page writes `laminar` for any of them. The file comes straight after the command and options follow
it: `laminar check main.lm --error-format short`. Running `laminar` with no arguments prints the full
usage text.

## Commands

| Command | What it does |
| --- | --- |
| `check <file>` | Type-check, always strictly. Does not compile, and needs no toolchain. |
| `run <file>` | Compile and run. `--target reference` interprets instead. |
| `build <file> -o <path>` | Compile to an artifact that you can run or embed. |
| `emit <file>` | Write the generated source, or an IR, without compiling it. |
| `test <file>` | Run the file's `test` and `rejects` blocks. Exits with 1 if any fails. |
| `repl [file]` | Open a prompt, with or without a program. |
| `attach <socket>` | Attach a REPL to a running `--repl` program that uses the terminal itself. |
| `dev <file>` | Serve a browser application on `127.0.0.1`, updating the page on each edit. |
| `deps <file>` | Fetch and vendor a Go platform's third-party modules. Uses the network. |
| `lsp` | Start the [language server](language-server.md) on stdio. |
| `cache stats`, `cache clear [<store>...]` | Inspect or empty the on-disk caches. |

[Hot reload and the live REPL](hot-reload.md) covers `repl`, `attach`, `dev`, and `run` with
`--hot-reload` or `--repl`.

## Targets

`run`, `build` and `emit` default to `native`, and `test` defaults to `reference`. If a file selects a
platform with one adapter, `--target` defaults to that adapter's target. If the platform has several,
`run`, `build` and `emit` need an explicit `--target`.

| `--target` | Commands | Produces | Needs |
| --- | --- | --- | --- |
| `reference` | `run`, `test` | Nothing. Runs in the reference evaluator, which defines the language's behavior | – |
| `native` (or `c`) | `check`, `run`, `build`, `emit`, `test` | C11, compiled to an executable | `clang` |
| `go` | `check`, `run`, `build`, `emit`, `test` | Go, compiled to an executable | `go` |
| `ts` | `check`, `run`, `build`, `emit` | TypeScript for Node or Bun | – |
| `ts-browser` | `build`, `emit` | A browser module | – |
| `wasm` | `check`, `run`, `build`, `emit` | A WebAssembly binary, written directly | – |
| `wasm-direct-browser` | `build`, `emit` | A WebAssembly module for a page. Needs a platform with that adapter | – |
| `android` | `check`, `run`, `build`, `emit` | An APK or AAB. Needs a platform with that adapter | [Android tools](platform-author-guide.md#android-c-hosts-and-packaging-c-android) |
| `js` | `run`, `build`, `emit` | JavaScript from the value-passing backend | – |
| `linear` | `emit` | The [linear IR](linear-ir.md) behind `js` | – |
| `lean` | `emit` | One definition for Lean, named with `--definition <name>` | – |

`check --target` selects which of a platform's adapters to check. Language support differs between
backends: see the [backend feature matrix](backend-feature-matrix.md).

For `native`, `go`, `ts`, `ts-browser` and `android`, `emit` and `build` write a directory, so they need
`-o <directory>`. An executable is then at `<directory>/bin/program`. For `wasm` and `js`, an application
on the default platform is written as one file:

```sh
laminar build examples/method-calls.lm --target native -o /tmp/methods && /tmp/methods/bin/program
laminar build examples/method-calls.lm --target wasm -o /tmp/methods.wasm
```

## Platforms and input

A file without an `app` header runs on the bundled `laminar:default` platform, which can only write to
standard output. A header such as `app { pf: platform "../path" }` selects another one. See
[platforms and host operations](language-guide.md#platforms-and-host-operations).

Only the reference evaluator shows the values of top-level expressions. Compiled targets run them in
order and drop their values, so print what you want to see.

Piped input reaches the program, and arguments after `--` are passed to it:

```sh
printf 'ann\nx' | laminar run examples/platforms/demo-io/apps/probe.lm --target ts
laminar run examples/platforms/game-2d/apps/pong.lm -- --headless
```

## Type errors

`run`, `build`, `emit` and `test` report type errors on stderr and still produce a program. Invalid code
becomes a fatal *trap* where execution would reach it, and the rest runs. **A successful run therefore
does not mean that a program type-checks.** Use `check`, which is always strict, or pass
`--type-errors strict`.

- `try` cannot catch a trap, and a trap runs no Laminar cleanup.
- A test that reaches a trap fails, and the other tests still run. `rejects` blocks are always strict.
- In this mode a top-level expression or a platform's `main` may throw an error beyond its declared row.
  The error is reported and ends the run.
- Syntax errors, import errors and features that the backend does not support always stop the command.

The [compiler APIs](#programmatic-use) are strict unless you pass `typeErrors: 'defer'`.

## Options

| Option | Commands | Effect |
| --- | --- | --- |
| `--target <name>` | most | See [targets](#targets) |
| `-o <path>` | `build`, `emit` | Where to write the output |
| `--type-errors strict\|defer` | `run`, `build`, `emit`, `test` | See [type errors](#type-errors). The default is `defer` |
| `--error-format full\|short` | all | `short` prints one line for each error, for tools |
| `--source-root <dir>` | all | Base directory of bare imports. The default is the entry file's directory |
| `--platform <dir>` | all | The platform of a file with no `app` header |
| `--pure` | `check`, `run`, `emit`, `test` | Read the file in [pure teaching syntax](language-guide.md#pure-teaching-syntax) |
| `--no-cache` | most | Do not use the on-disk store of checked items |
| `--optimize` | `run`, `build`, `test` | Optimize the compiled program |
| `--sanitize` | `test` with `native` | Build the tests with address and undefined-behavior sanitizers. Also `run` and `build`\* |
| `--time` | `run`\* | Print how long the program ran |
| `--ints default\|exact` | `run`, `build`, `emit` with `ts` | `exact` uses 64-bit integers. See [integer modes](ts-backend.md#integer-modes) |
| `--hot-reload`, `--repl` | `run` | See [hot reload](hot-reload.md#enabling-it) |
| `--serial <id>` | `run` with `android` | The device to use |
| `--filter <text>` | `test` | Run only the tests whose names contain the text |
| `--dependencies` | `test` | Also run the tests of imported modules |
| `--application <file>` | `check` | Check a file as part of this application |
| `--published` | `check` | Check a module as a library whose exports must state their full types |
| `--export <names> --header <path>` | `emit` | Write a C library and header that export these definitions |
| `--concrete` | `emit` | Print the concrete IR |
| `--specialize-lenses <names\|*>` | `run`, `build`, `emit` with `wasm`; other targets\* | Specialize these definitions for the lenses they are given |
| `--runtime <dir>` | `emit` with `ts`\* | Import the runtime from a directory instead of including it |
| `--port <n>`, `--page <file>` | `dev` | See [browser pages](hot-reload.md#browser-pages-laminar-dev) |

\* For compiler work. An ordinary application is refused; these need a file with no `app` header and an
explicit `--platform`, such as `--platform examples/platforms/test-platform`.

## Programs of several files

`import` loads modules relative to the source root, or to the importing file for `./` and `../`. Names
must match the file's case exactly, and import cycles are errors. See
[source modules](language-guide.md#source-modules).

`check` works on any file, not only an application's entry. It looks for the application or platform
package that the file belongs to, and checks it in that context. If a shared module belongs to several
applications, pick one with `--application`.

## Exit status

The command exits with 0 on success, and with 1 for a usage, compile or test failure. `run` passes on the
program's own status. Its platform chooses what that is: many of the example platforms use 70 for a trap
and 74 for an output error.

## Environment variables

| Variable | Effect |
| --- | --- |
| `LAMINAR_CACHE` | Directory of the checked-item store. The default is `node_modules/.cache/laminar` |
| `LAMINAR_CACHE_STATS=1` | Print item cache hits and misses at exit |
| `LAMINAR_BUILD_CACHE=0` | Do not cache native and Go builds. The other `LAMINAR_BUILD_CACHE_*` variables are in the [architecture guide](architecture.md) |
| `LAMINAR_VERIFY_IR=1` | Check compiler invariants between phases, for debugging the compiler |
| `NO_COLOR` | Do not color errors |

Android builds also read the SDK, NDK and signing variables listed in the usage text.

## Programmatic use

`src/compiler-core.ts` exports checking and compilation without filesystem access, for browsers and other
embedders. `src/compiler.ts` adds the helpers that build and run artifacts.
[The TypeScript backend](ts-backend.md#quick-start) and
[the Wasm backend](wasm-backend.md#compiler-and-runner-apis) have examples.
