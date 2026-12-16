# Local CLI platform (platforms phases 1–4)

One application, one checked public `Console` module and one synchronous entry run on C/native,
Go/native, TypeScript/Node and the direct Wasm backend. The local bridge uses the completed
host-boundary validator, generators, assembler and artifact runner. Run these commands from
`ts/`, with clang and Go installed respectively:

```sh
bun examples/platforms/portable-cli/run.ts c-native /tmp/laminar-cli-c
bun examples/platforms/portable-cli/run.ts go-native /tmp/laminar-cli-go --optimize
bun examples/platforms/portable-cli/run.ts go-native /tmp/laminar-cli-failure --fail-output
bun examples/platforms/portable-cli/run.ts c-native /tmp/laminar-cli-unsupported --go-only
```

Each output directory must be absent or empty. Both successful runs print
`hello from Laminar — C and Go` and exit 0. The failure run prints nothing and exits 74.
The Go-only variant rejects `c-native` with `platform/unsupported-adapter` before probing a
foreign toolchain, emitting code or creating output. It supports the same Go host and contract.
Add `--emit-only` to retain generated bindings, host snapshots and recipes without compiling or
running. This convenience runner detects its local target; API callers can pass `resolveTarget`
to emit with an explicit target and no toolchain probes. `--type-errors strict` opts into strict
checking; the default is `defer`.

## Checked contract and startup

- `main.lm` supplies the fixed application name `main`. Its checked callback type is
  `() ={Console.OutputError, !Console.Stdout}> ()` (a pure function also fits).
- `Console.lm` supplies the public type module, the `OutputError = [OutputFailed]` checked error
  and the `line :: (String) ={OutputError, !Console.Stdout}> ()` operation.
- `Driver.lm` accepts the application callback, calls it once and catches `OutputFailed`,
  translating it to exit 74. It never imports the application. Success maps to 0.
- `entry.lm` is a local linking wrapper appended to the application root, with its `Driver`
  import prepended. `platformRun :: () ={!Console.Stdout}> Int` supplies `main` to `Driver.run`.
  Only this concrete wrapper is exported to the foreign host; it is an explicit reachability
  root, including in optimized builds. It retains its `Stdout` effect.
- Each foreign `main` creates an instance with its output implementation, invokes the generated
  wrapper binding once, releases output storage and destroys the instance. Fatal boundary or
  lifecycle failures map to 70. `--fail-output` deterministically returns the same checked error
  as an actual output failure, before writing anything.

Each adapter's `assembly` object in `platform.json` supplies its declarative host inputs; the
coordinator derives the host file set from it and assigns the generated binding file a fixed
reserved path. `prototype.ts` resolves the checked operation and wrapper IDs into version-1
foreign binding maps (`host_line`/`app_run` for C, `Line`/`Run` for Go). The same virtual source
paths and source bytes feed both adapters, preserving public module, operation and checked error
identities. Host source is supplied as assembly input, never injected
into Laminar or lowered through a second code generator. Go uses no cgo.

The wrapper has effects and the operation has checked errors, so this exercises the boundary API's
explicit entry path rather than assuming the low-level `compileLibrary` API supports these types.
The boundary API rejects suspending signatures and reachable tasks; this prototype promises only
one synchronous entry per instance. Async drivers remain phase 4 work.

## Source packages and checked hosted operations

`platform.lm` owns the semantic contract: its `platform` identity, fixed `requires` names
and `exposes` list. Requirements use ordinary `::` function signatures; type requirements
use `type Config`. `import ./Settings as Config` supplies that binding directly, preserving
Settings' nominal identity. There is no application export or renaming map.

`platform.json` declares the complete local module inventory, entry wrapper names and adapters.
Each adapter selects one compiler-defined profile, host ABI version and complete operation/entry
symbol maps. `preparePlatformProject` checks the source contract and application before adapter
selection or lowering. Callers supply canonical source snapshots and a `ModuleHost`; checking
needs no filesystem, C compiler or Go toolchain. Normal CLI integration and host-input cache
invalidation are implemented in the normal commands (see below).

The example linker supplies the application's `app { pf: platform "./platform" }` header and
`pf.Driver` import, then appends the ordinary Laminar `entry.lm` wrapper. `main.lm` imports
`pf.Console`. Driver is explicitly exposed for this small linking example. Other package modules
are private unless exposed. Slash imports cannot cross package boundaries or impersonate a package
alias; canonical paths returned by the host are checked too. Compiler identities combine the
platform identity and package-relative module path, independently of staging paths and adapters.

`hosted line :: ...` is a bodyless declaration. Only a module loaded with authority from the
selected platform package can declare hosted operations. The normal checker publishes its full
signature and IR import; no executable placeholder is fabricated or removed. Helpers in that
module can call it normally. The complete inventory is checked, including unused private hosted
operations, and every selected adapter must bind all of them. Existing boundary validation and
C/Go wrapper lowering supply ownership, checked errors, effects and generated foreign bindings.
`buildBoundaryFixture` remains only for boundary-specific tests.

C/native, Go/native, TypeScript/Node (`ts-node`) and direct Wasm (`wasm-direct-node`) adapters
are available here. The TypeScript adapter imports hosted operations from its host module and
compiles with the checkout's pinned TypeScript compiler. The direct Wasm adapter uses authored
ESM in `host/wasm/`: no host compilation is involved, and only Node is needed to run the host.
Emscripten Node has a separate profile and product path but is not advertised
by this example until a usable local `emcc` can run the shared corpus; application-type derivation
remains the next phase of the parent plan.

## Verification

```sh
bun test test/platforms
bun test --timeout 120000 test/boundary
bunx tsc --noEmit
```

The phase-1 gate checks stable identities/effects, bodyless checked hosted imports, explicit wrapper
roots, strict callback typing, tool-free emission and early Go-only rejection. It builds and runs
both hosts with ordinary and optimized lowering, checking success and checked failure through the
same artifact inventory. The shared boundary corpus covers transfer conversions, deferred errors,
unsupported suspension and lifecycle/cleanup behavior in more depth.

## Normal commands

`../hello-cli/main.lm` is an ordinary application with an `app` header selecting this package.
`platform.json` also declares the entry `link` (imports and `entry.lm`) and, per adapter, its
`assembly` declaration and `product`. From `ts/`:

```sh
bun cli/laminar.ts check examples/platforms/hello-cli/main.lm
bun cli/laminar.ts run examples/platforms/hello-cli/main.lm --target go --optimize
bun cli/laminar.ts run examples/platforms/hello-cli/main.lm --target native -- --fail-output   # exit 74
bun cli/laminar.ts emit examples/platforms/hello-cli/main.lm --target native -o /tmp/hello-emit
bun cli/laminar.ts build examples/platforms/hello-cli/main.lm --target go -o /tmp/hello-build
bun cli/laminar.ts run examples/platforms/hello-cli/main.lm --target ts --optimize
bun cli/laminar.ts run examples/platforms/hello-cli/main.lm --target ts -- --fail-output     # exit 74
bun cli/laminar.ts run examples/platforms/hello-cli/main.lm --target wasm
bun cli/laminar.ts run examples/platforms/hello-cli/main.lm --target wasm -- --fail-output   # exit 74
bun cli/laminar.ts emit examples/platforms/hello-cli/main.lm --target wasm -o /tmp/hello-wasm-emit
bun cli/laminar.ts build examples/platforms/hello-cli/main.lm --target wasm -o /tmp/hello-wasm-build
```

`--target ts` emits `laminar_generated/program.ts`, snapshots the TypeScript host module and
compiles both with the pinned compiler; the resulting `dist/` script runs under Node. The
application and checked-error behavior match the C and Go adapters.

`--target wasm` selects the direct Wasm adapter. `emit` and `build` write
`laminar_generated/program.wasm` plus the generated loader and stage the authored
`host/wasm/*.mjs` files; neither compiles host code nor needs clang, Go, `tsc` or `emcc`. Only
`run` needs Node, to execute the host. The driver maps a hosted `OutputFailed` to 74 and every
unexpected loader failure to 70, matching the other adapters.

`../async-cli` is a TypeScript-only platform whose contract requires a task-using `main`. Its
runtime service table authorizes `spawn`, channels and `sleep`, and exported wrappers drive the
scheduler to completion. From `ts/`:

```sh
bun cli/laminar.ts run examples/platforms/async-demo/main.lm --target ts          # 1, then 2
bun cli/laminar.ts run examples/platforms/async-demo/deadlock.lm --target ts      # exit 70
bun cli/laminar.ts run examples/platforms/async-demo/outstanding.lm --target ts   # outstanding task is dropped
```

### Task lifecycle: main-task semantics

Laminar tasks are green-thread-like, not Node promises. The run ends when `main` returns,
wherever the other tasks are; tasks still running, sleeping or blocked are dropped. This matches
the reference evaluator and Go, and it is what `outstanding.lm` demonstrates. It can surprise
people coming from Node.js, where a pending timer or I/O handle keeps the process alive.

There is deliberately no `drain`, `join` or `assert-finished` API today. `spawn` returns unit and
the language exposes no task handle or count. A platform that needs a different shutdown policy
must express it in its own entry wrapper/driver (for example, a platform-provided completion
channel that `main` waits on). Adding a platform-declared lifecycle policy remains open design
work, as does general concurrency and task cancellation.

Builds and runs use the assembly cache; set `LAMINAR_BUILD_CACHE=0` to disable it.

## Browser playground

`host/browser/` holds the playground glue (see the
[platform author guide](../../../docs/platform-author-guide.md#browser-playground-support)):
`host.ts` maps `Console.line` to stdout and publishes the exit status like the default console host,
and `view.tsx` is the shared `DefaultConsoleView` under the label `Portable CLI` (no `state.ts`, so
the shared console reducer is used). Engines are `reference` and `ts`. The runnable application is
`apps/hello.lm` (the package root's `main.lm` cannot be an app); open it in the playground and pick
either backend — it prints `hello from Laminar — C and Go` and exits 0.
