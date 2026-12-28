# Hot reload for C and Go

`laminar run app.lm --hot-reload --target native|go`. A TypeScript harness watches, checks,
compiles and builds; the running binary only loads finished modules and publishes them. This covers
items 2 and 3 of [hot reload next steps](../tasks/hot-reload-next-steps.md) and extends
[hot reload](../hot-reload.md). `--repl` on compiled targets is out of scope.

## Model

- **A version is a whole program.** Every edit compiles the complete program again, as a C shared
  object or a Go plugin (`module`), next to the running **host** executable (version 0: generated
  program, bindings and authored platform host). No per-definition diffing.
- **Slots.** Each function that is the root of a top-level definition instance has a *slot*: an
  index in a table of function pointers. The harness assigns indexes, append-only for the life of
  the process, by a key: `[generic definition, type arguments, ownership key of the instance's
  type, ABI id]`. Concrete ABI and layout ids already hash the whole reachable structure, nominal
  schemas included, so equal keys mean interchangeable machine-level signatures. Two codes with
  the same key also add their code id.
- **Forwarding prologue, not indirect calls.** Call sites are unchanged. A slotted function starts
  by loading the current table; if its slot holds another function, it returns that function's
  result for the same arguments. Inside a self-tail-call loop the prologue is the first statement
  of the *loop body*, so an in-flight loop moves to the new code at its next iteration. Function
  values and entries the host calls are forwarded for free.
- **Publication is one atomic pointer store** of a complete table. A new table inherits entries
  that only older versions have, so older frames keep working. Nothing is ever unloaded.
- **A control thread / goroutine in the binary** reads commands, so a program that blocks in
  `getInput` or a frame wait needs no polling and platform hosts need no change: the swap is
  published while it waits and takes effect at its next call. Every C/Go platform works.
- **Channel.** One inherited duplex descriptor (node `stdio[3]`, a socketpair), named by the
  environment variable `LAMINAR_HOT_FD`. No listener, no socket path. Set close-on-exec. Without
  the variable the binary runs normally. Lines of UTF-8:
  harness → binary `load <version> <absolute path>`; binary → harness `ready 1`,
  `loaded <version>`, `failed <version> <message without newlines>`.
- **State** (heap values, host state, terminal, globals of the platform host) is untouched.

## Design decisions

1. Whole-program modules instead of per-definition patches: simple, and optimized/inlined code
   can never go stale. The rebuild cost measured in a spike is ~0.3 s for Go and less for C.
2. Forwarding at the callee instead of a table call at each call site (what the TS emitter does):
   one insertion point per backend, and in-flight tail loops, function values and host entries
   need no special cases.
3. A thread that publishes, instead of the poll hook the task brief proposed.
4. The harness does not use `HotSessionCore`: that engine runs the program in-process and
   synchronously. It shares the disagreement types, fingerprints and message renderers.
5. A candidate with type errors is **rejected**, unlike the reference engine: a deferred error
   traps, and a trap would end the process and lose its state. The first load defers as `run` does.
6. Agreement is conservative like the TS engine: each old definition must still exist with the
   same scheme fingerprint; also a nominal type both versions have must keep its constructors
   and payloads, a slot of the same instance must not have changed ABI, and the platform (hosted
   schemes, generated bindings, host files) must be the same. Anything else offers a restart.
7. Restart needs a terminal to ask. The program owns stdin, so the harness stops it (`SIGSTOP`),
   saves and resets the terminal mode, asks on `/dev/tty`, restores and continues or restarts.
   Without a terminal it reports the disagreements and keeps the running program.
8. Harness messages go to **stderr**; stdout belongs to the program.
9. Linux and macOS. Windows is refused with a diagnostic.

## Spike results (all verified on Linux)

- C (gcc and clang, `-Wall -Wextra -Werror -pedantic -std=c11`): host built `-rdynamic -pthread
  -ldl`; module built `-fPIC -shared -fvisibility=hidden -Wl,-Bsymbolic`. Hidden visibility is
  required: otherwise a module's `step` resolves to the host's exported `step`. The module's
  entry has `visibility("default")`. Casts go through `void (*)(void)` (no warning).
- A module's constants are built by its `__attribute__((constructor))` during `dlopen`, on the
  control thread, before publication. They must call the *module's* functions, so a module's table
  pointer starts at its own table and is switched to the host's cell by the entry function.
- Go: host imports `plugin` (needs `CGO_ENABLED=1`); module built `-buildmode=plugin` in the same
  Go module, from its own directory per version (the plugin path must be unique), with the same
  `-trimpath`. It imports the host's unchanged bindings package.
- Go named types are distinct per plugin. Calls across versions convert
  `*(*func(A) B)(unsafe.Pointer(&fn))`; equal layouts make this valid. `value.(T)` across versions
  fails, so a channel must carry `unsafe.Pointer(&value)`. Dot-importing the bindings package
  collides with v0's program types; declare explicit aliases. A recovered panic is recognized
  across versions by an interface with an exported method, not by type.

## Phases

### 1. Slots and C emission (complex) — complete

- `src/backend/hot.ts`: `HotSlots` (append-only key → index), `HotVersion` (one emission: `slots`,
  `module: boolean`, and the claimed `index → {key, definition, instance}` with `definition` the
  generic id and `instance` the key without the ABI), and `hotRootCodes(program)`, which finds the
  codes that are definition roots: captureless code whose function is the closure that the unit
  entry returns. Constants have slots too (their reader function).
- `EmitOptions.hot?: HotVersion`, passed through `emitCBoundarySource` to `lowerC`. Without it the
  emitted text of every target is byte-identical to today.
- C: prologue in `lower/functions.ts` after `loopSelfTailCalls`; the table after liveness is
  known, with size `slots.size`; the module entry
  `lm_hot_fn *lm_hot_module(_Atomic(lm_hot_fn *) *current, size_t *count)`; generated
  `generated/hot.h` and `generated/hot.c` (host only; text in `src/backends/c/hot-runtime.ts`) added
  to the recipe's sources. Block all signals in the control thread.
- Tests in `test/c/hot-c.test.ts` (gated like the other native tests): slot keys stable across a
  body edit and different after a layout change; build a host and two modules, drive the channel,
  check that an in-flight tail loop, a stored function value and a constant take the new code
  while a loop's local survives; no-hot output is unchanged.

### 2. Harness and CLI, driving C (complex) — complete

- `src/hot/compiled/`: `target.ts` (`CompiledHotTarget`: `buildHost(emitted, directory)`,
  `buildModule(emitted, {host, directory})`, where `host` is where the running host is staged and
  `directory` a new one inside it), `targets.ts` (which targets there are; it refuses Go until
  phase 3), `c.ts`, `agreement.ts`, `runner.ts`, `child.ts`, `watch.ts`, `terminal.ts` and
  `signals.ts`. Projects come from `prepareProject(... writeGeneratedSources: false)`; staging
  from `stageEmission`, which `emitArtifact` uses too; compile commands reuse the assembly
  driver's flag, environment and toolchain helpers.
- Poll the mtimes of every on-disk source in the checked module graph (so imported modules reload
  too), and of the platform's files, each 250 ms. A rejected edit adds the files it names. A
  build or check failure keeps the program running.
- stdio of the child is `inherit` ×3 plus the channel. Exit with the child's status; forward
  SIGINT/SIGTERM; remove the build directory at the end.
- `cli/laminar.ts`: allow `--hot-reload` with `native`/`go`; `--repl` with them stays refused,
  naming what works. Other targets are refused as before. Update the usage text.
- Tests in `test/hot-compiled.test.ts` run the real CLI on `laminar:default` and `demo-io`: a body
  swap that keeps a loop's state, an imported-module edit, a type error and a syntax error that are
  rejected with the program still running, a retyped definition and a changed nominal type that
  report disagreements, exit status, and restart (inject the confirm).

### 3. Go (complex) — complete

- Prologue, table and `lmBoundaryNewProgram(instance)` changes in `src/backends/go/`; runtime text
  in `hot-runtime.ts` as `bindings/hot.go`: the control goroutine, a registry of live instances and
  their table cells (program functions are closures *per instance*: a load patches each live
  instance, and an instance made later gets the latest module too), `HotHost(instance)`, and
  `HotShared[T](name, initial) *T`.
- Package variables that hold runtime state (`hostObjects`, `hostNext`, `hostMu`, stdin readers, key
  channels, random state) are shared across versions through `HotShared`; constants are not.
  Channels carry pointers in hot mode.
- `src/hot/compiled/go.ts`; the phase 2 tests run for both targets, plus `demo-net` (channels and
  spawned tasks keep working across a swap) and `text-game`.
- As built:
  - A module is `<go module>/laminar_generated/hot/v<n>/program.go`, the only file written for it.
    It aliases the names it uses of the bindings package, whose files are the same text in both.
  - The registry has weak pointers to the instances (`weak`, `runtime.AddCleanup`), so ended
    instances are collected and `bindings.go` did not change. This needs Go 1.24, which the
    harness checks. All tables are made before the first is published.
  - A message in a channel carries what identifies its Go type: the layout id, or the name of a
    scalar type. Only the layout id would not do, because `Int` and `Chan(a)` have different ones
    and share a receiving function. A receiver of another layout panics with a clear message.
  - Closure environments need no change: only the code of the version that made one reads it.
  - Host and modules are built with `-tags=netgo,osusergo`, so that cgo changes no other package
    from what ordinary builds use.
  - `toolchain.ts` has what the C and Go targets share. `CompiledHotTarget.handlesSignals` says
    whether a program has signal handlers, because the Go runtime catches every signal and
    `/proc` cannot tell. It looks for `os/signal.Notify` in the executable.
  - A signal that arrives during a restart decides the exit status, for both targets.
  - An edit takes about 0.9 s to be in use with Go and 0.55 s with C, for a small program on
    `demo-io`. Both include the poll interval.

### 4. Documentation (simple) — complete

- `docs/hot-reload.md` (enabling, support matrix, compiled section, limits, safety),
  `docs/backend-feature-matrix.md`, `docs/architecture.md`, `docs/platform-author-guide.md` and
  `docs/tasks/hot-reload-next-steps.md` (what is done, what remains: compiled `--repl`, TS CLI,
  Wasm). Move this plan to `docs/done/`.

## Limits to document

- Old modules are never unloaded; memory grows by one module per swap.
- C: a constant whose builder traps ends the program at load, as it does at startup. Go builds a
  constant of a new version when it is first read, so it traps then.
- C random state restarts on swap (it is a function-local static). Go's goes on.
- An edit that imports a file which does not exist yet is rejected, and is tried again when a
  watched file is saved, not when the missing one appears.
- SIGINT sent to the harness alone, while a terminal with Ctrl-C enabled runs a program that
  handles SIGINT itself, is taken for Ctrl-C and not passed on. SIGTERM always is.
- Go needs version 1.24 or later, cgo and a C compiler in hot mode, and the same Go toolchain for
  the whole session. Without a new enough Go or a C compiler the command says so and ends.
- Go: while the harness is attached, a program whose tasks all wait for each other hangs. The Go
  runtime does not report `all goroutines are asleep - deadlock!`, because the control goroutine
  waits for input.
- Go: a task that waits in `Channel.recv` when the type of the messages changes ends the program
  with a panic if it is then sent one of the new type.
