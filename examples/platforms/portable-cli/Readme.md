# Local CLI platform (platforms phases 1–2)

One application, one checked public `Console` module and one synchronous entry run on C/native
and Go/native. The local bridge uses the completed host-boundary validator, generators, assembler
and artifact runner. Run these commands from `ts/`, with clang and Go installed respectively:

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

Only synchronous C/native and Go/native adapters are available here. Ambient builtin migration,
async drivers and application-type derivation remain later phases of the parent plan.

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
```

Builds and runs use the assembly cache; set `LAMINAR_BUILD_CACHE=0` to disable it.
