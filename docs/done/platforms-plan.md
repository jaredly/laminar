# Plan: platforms across compiler backends

Status: phases 1–5 implemented. Emscripten Node is not advertised until a usable CI toolchain validates it (phase 4 closed 2026-12-07), and the phase-5 `wasm-browser` CI job awaits its first run (phase 5 closed 2026-12-08, [details](../done/platforms-plan-phase5.md)); phase 6 remains planned. Two requirements are settled:
this work follows [effects tracking](effects-tracking-plan.md), and only platforms introduce effects after this work
is complete. No effectful builtins remain. The architecture must also support the `imageDraw`
use case below, including application-supplied types, type-directed derivation and generated host
bindings; these need not ship in the initial CLI slice. Exact syntax and implementation choices
remain proposals. Platform-required names are matched directly in the application root scope,
including imported aliases; there is no application `provides` renaming map. Deferred type errors
remain available for every backend and for both ordinary and optimized builds, with an explicit
strict flag to fail the build.
Larger examples and normal CLI commands remain illustrative; the implemented local synchronous
package API and declaration syntax are described in phase 2 and the portable CLI example.

## Plan breakdown before implementation

Keep this document as the architecture, sequencing and acceptance criteria. Before implementing
the corresponding phases, extract the following focused implementation plans. The schema, host bindings
and effects/runtime migration plans are linked below.

| Plan to extract | Scope | When needed |
| --- | --- | --- |
| [Schema derivation](../done/derive-schema-plan.md) | `derive schema`, supported types, schema traversal, typed construction, opacity, metadata/defaults and JS conversion. This capability is useful beyond platforms. | Before the schema and `imageDraw` work in phase 5. |
| [Host bindings and artifacts](../done/host-bindings-and-artifacts-plan.md) | Standalone synchronous C/Go boundary generation in both directions, including closed records, ownership/errors, assembly specifications, artifact inventories and caching. Validated using checked-program fixtures through the production API. | Complete before platform integration in phases 1–3. Async drivers, wider backends, schema transport and resources remain later work in this parent. |
| [Platform effects and runtime migration](../done/platform-effects-and-runtime-migration-plan.md) | Move every effectful builtin behind platforms; cover task/channel integration, effect identities, the compatibility platform and deferred-error behavior. The completion gate is no builtin introducing effects. | Before the migration in phase 3, after effects tracking. |

The host bindings project can finish without platform syntax or package resolution: it accepts a
checked program, explicit operation/export identities and a selected assembly specification. Complete
its implementation sequence, then replace its fixture input builder with this plan's real checked
platform inputs. Phases 1–3 below describe integration and platform acceptance, rather than instructions
to alternate between the two plans. Later async/resource extensions do not block that project's completion.

Keep the core language feature in this plan: application/platform headers, package imports and
visibility, required-name matching (including `import ./Settings as Config`), application-supplied
type requirements and capability checking, and platform/adapter selection. Those pieces form one
coherent contract rather than independent projects.

Create two more plans when their work approaches:

- **`imageDraw` implementation:** an integration project exercising schema derivation, resource
  borrowing, native CLI products and browser artifacts against one shared application contract.
- **Package distribution:** remote fetching, content hashes, lockfiles and dependency resolution.
  Local package identities and boundaries remain part of the core platforms work; distribution
  follows independently.

Do not split out each backend, effect declaration or manifest field as a separate plan. Keep work
together where it needs one shared design and acceptance test, and preserve the cross-backend gates
in this parent document when implementation details move into child plans.

## Goal and recommendation

Give a Laminar application one selected **platform**: a package defining its application contract,
available host operations and lifecycle. A platform supplies ordinary Laminar type modules plus
one or more backend-specific host implementations. An application chooses a platform; it can then
choose any backend/environment combination that platform explicitly supports.

The central recommendation is to separate three things:

1. **Platform contract:** public type modules, required application definitions, hosted operations
   and their language-level semantics.
2. **Host adapter:** the implementation of that contract for a particular compiler backend and
   execution environment, including startup and build inputs.
3. **Compiler runtime:** the representation and machinery needed to execute Laminar correctly.
   Initially the compiler continues to own this, including ownership, lenses and task semantics.

This permits a Go-only HTTP platform without requiring C or TypeScript implementations, and a
portable command-line platform whose applications retain a choice of backends. Neither platform
is a compiler target: different platforms can use the same target configuration.

Start with local platform packages, a small hosted-call boundary and two implementations of the
same contract. Defer a registry, arbitrary build scripts and replaceable allocators/schedulers.
Build on completed effects inference: platform operations declare their effects, and application
and library code inherit them through the existing tracking rules.

## What to take from Roc

Roc makes the platform responsible for the application's I/O API and startup. Application code
uses the platform's Roc modules; a host implements the underlying operations. The host can call
application entrypoints, so the model covers both an ordinary CLI and embedding application logic
in a larger program. Roc also gives platforms allocation hooks. These are useful design goals,
but Laminar need not expose every runtime hook initially. See Roc's
[platform design](https://roc-lang.org/docs/main/langref/platforms/).

Roc's platform header distinguishes application requirements, exposed modules, functions callable
by the host, and hosted functions implemented outside Roc. It also declares target-specific link
inputs and output kinds. Consequently, target variation already belongs in the platform model;
Laminar's extra dimension is that C, Go and TypeScript need different integration mechanisms,
not just different object files. See the
[platform and hosted module reference](https://roc-lang.org/docs/main/langref/modules/#platform-modules).

Borrow the contract/implementation separation and exactly one selected platform per application.
Keep Laminar's existing type-module syntax and dependency injection. Do not copy Roc's headers,
effect syntax, memory representation or binary ABI wholesale.

## Existing Laminar foundations and constraints

These observations describe the current tree, rather than treating older plans as current code.

| Existing piece | Implication |
| --- | --- |
| [Type modules](../done/type-modules-plan.md), [opaque types](../done/opaque-types-plan.md) and [builtin type modules](../done/builtins-as-type-modules-plan.md) | Platform APIs can use the same nominal identities, `impl` members, privacy and ownership checks as other modules. There is no need for another object/module model. |
| [`modules.ts`](../../src/modules.ts) and [`module-check.ts`](../../src/module-check.ts) | A synchronous, host-neutral source graph and whole-program checker already exist. `ModuleHost` loads compiler source files; it is distinct from a platform's runtime host. |
| [`target.ts`](../../src/backend/target.ts) | `TargetConfig` already describes ABI, runtime, physical layout, toolchain and features. Its `targetKey` is a physical specialization identity, not a platform identity. |
| [`compiler-core.ts`](../../src/compiler-core.ts) | Shared checking/IR and separate lowering paths are usable integration points. Today execution normally roots the last top-level expression. A platform needs explicit entry roots. |
| [`runtime-imports.ts`](../../src/runtime-imports.ts) | Runtime imports already describe signatures, ownership conventions, host capabilities and implemented backends. This is a starting point for hosted declarations, not yet an extensible platform system. |
| [`native-semantics.ts`](../../src/native-semantics.ts) | The optimizer already needs to know whether operations throw, suspend or perform host I/O. An arbitrary host call cannot be treated like pure arithmetic. |
| [`compileLibrary`](../../src/compiler-core.ts) | Existing host exports use the C ABI and reject exported functions with unresolved dependencies, escaping throws and some linear closure results. Platform callbacks need generated wrappers; current exports are not a general platform ABI. |
| [`backends/ts/lower.ts`](../../src/backends/ts/lower.ts) | TypeScript library emission currently rejects tasks and JavaScript emission in library mode. Host-driven async entrypoints require additional work. |
| [`backends/ts/runtime.ts`](../../src/backends/ts/runtime.ts) and [`useCompiledProgram.ts`](../../web/useCompiledProgram.ts) | Generated TypeScript already separates some host input requests from its scheduler, and the playground supplies a driver. This is a useful prototype boundary, not a complete host API. |
| [`build.ts`](../../src/build.ts) and [`build-cache.ts`](../../src/build-cache.ts) | Build helpers currently assemble generated programs. Multi-file host inputs, foreign dependencies and adapter identity must become explicit build/cache inputs. |

The supported execution paths include reference evaluation, C/native, C through Emscripten and
TypeScript/JavaScript, as well as Go. Do not equate `--target` spellings directly with backend IDs:
`native` and `wasm32` share C lowering, while emitted TypeScript and in-process JavaScript share
TypeScript lowering. Reference evaluation is a separate execution adapter, not a deployment ABI.

## Platform contract

### One platform, ordinary type modules

An application selects exactly one platform package. That package exposes a named set of type
modules such as `Console`, `Clock` or `Server`. Their associated members are the API, using the
existing `type`, `opaque type` and `impl` rules. Helpers and raw hosted declarations stay private.
The compiler's pure numeric/collection builtins remain available independently of the platform.

For illustration, an application might eventually look like this:

```text
// main.lm; application headers and package imports are proposed syntax.
app { pf: platform "./platforms/portable-cli" }

import pf.Console

fn main() {
    Console.line("hello")
}
```

Use Laminar headers for the semantic contract and a separate manifest for host assembly. Package
imports such as `pf.Console` resolve a declared package alias; slash paths retain their existing
local module meaning. Preserve lowercase program files and capitalized type modules. A local
directory must not impersonate a declared package. Exact header grammar remains to be finalized.

> Note (2026-12-07): the "separate manifest for host assembly" was later folded into
> `platform.json`; each adapter now carries an `assembly` object and there is no second file or
> format. See [platform-config-consolidation-plan.md](../done/platform-config-consolidation-plan.md).

### Application requirements and startup

The platform describes the named types and values/functions it requires from the application,
including their types, ownership, checked errors and effects. The simplest CLI contract requires
one `main` function. A later server platform could require a request handler; a UI platform could
require initialization, update and render functions over an application-chosen model type.

Match those names directly against the application's root scope. A platform requiring `main`
requires that name, rather than a mapping from an arbitrarily named entry. A required type can be
supplied with `import ./Settings as Config`; that alone establishes the required binding, preserves
the original nominal identity and requires no additional export or `provides` declaration. Missing
names receive a contract diagnostic. This is separate from foreign symbol mappings described below.

Separate these requirements from the functions exposed to foreign host code. A Laminar wrapper
can supply dependencies, catch language errors, translate data and invoke the application. The
host calls the wrapper, which can be much simpler than the application's actual function type.
Do not expose a throwing Laminar function through today's non-throwing C export API.

Resolve application definitions and platform requirements through a linking/checking environment,
not by making the platform import the application. Platform modules remain an acyclic graph; the
application may import their public modules without creating a source import cycle. Generated
entry wrappers and all host-callable callbacks become explicit reachability roots before
optimization. Unused callbacks must not disappear merely because no Laminar caller references them.

Initially require concrete, closed entry types with dependencies supplied before crossing the
boundary. Preserve room for named application-supplied type parameters: a platform can require a
type `Config` and a function using that exact type, rather than recognize an unrelated declaration
by spelling. The checker binds the requirement to the application's canonical type identity and
checks every required signature under that substitution. Platform code is checked against the
declared requirements; generated entry wrappers and derivations specialize for the concrete type
before backend lowering. This must not require a platform-to-application source import.

An application-supplied type is abstract to the platform unless its contract explicitly requests
supported derivations or operations. The platform cannot inspect an arbitrary representation just
because it accepts a value of that type. General polymorphic foreign callbacks can follow later.
The initial host may invoke a generated CLI entry once; repeated entry, lifecycle shutdown and
concurrent callbacks need separate documented contracts before enabling server/UI platforms.

### Hosted operations

Use associated `effect` declarations and bodyless `hosted` signatures in platform type modules.
For example, a fragment inside the platform's `Canvas.lm`:

```text
impl Canvas {
    effect Draw

    hosted putPixel:
        (~Canvas, Int, Int, Rgb) ={BoundsError, !Canvas.Draw}> ()
}
```

`Canvas.Draw` names an effect associated with the platform's checked type-module identity.
`hosted` replaces a function body; an adapter supplies the implementation. Retain a single typing
authority in this signature, including ownership and checked errors. Completion/suspension and
foreign symbol bindings are adapter metadata validated against the shared contract. Ordinary
wrappers remain normal `fn` declarations.

The declaration is the typing authority. An adapter maps a stable operation ID to its foreign
implementation; source users call the ordinary `Console` member that wraps it. Hosted functions
can be passed as values through compiler-generated wrappers, with the same metadata as direct
calls. They are not globally registered native names that any source file can fabricate.

Only platforms may introduce effects, through authorized hosted declarations. Applications and
ordinary libraries can annotate and propagate effects, but cannot introduce new effectful primitives.
Only the selected platform's authorized implementation modules may declare hosted operations.
Pure libraries cannot import raw host hooks or recover ambient I/O through old builtin names.
Platform-private source, dependency paths and hosted authorization must be checked using package
identity, rather than a path naming convention. A local package loader therefore needs real
package boundaries even before remote package management exists.

## Multiple backends and environments

### An explicit support matrix

Declare adapters under compiler-defined target profiles such as `c-native`, `go-native`,
`ts-browser`, `ts-node` and `wasm-browser`. A profile fixes a valid backend/runtime/toolchain family;
the manifest does not independently combine `backend = c` with `runtime = go`. Profiles constrain
and resolve to `TargetConfig`, rather than introducing a competing physical layout system. Keep
OS/architecture restrictions and exact toolchain versions explicit where needed. Distinct profiles
still matter within one backend, such as TypeScript in Node versus a browser.

Each adapter supplies build inputs, host-ABI version and output packaging appropriate to that
profile. Host source is an implementation input, not a third independently selected execution axis.
Exact profile names and manifest fields below are proposed, not current CLI options.

Illustrative inventory; these are possible adapters, not support claims about current code:

| Platform | Backend/environment | Host implementation | Result |
| --- | --- | --- | --- |
| `go-http` | Go / supported server OSes | Go packages using a chosen HTTP stack | Executable |
| `portable-cli` | C / specified native triples | C source or versioned host objects | Executable |
| `portable-cli` | Go / specified OS/architecture pairs | Go source | Executable |
| `portable-cli` | TypeScript / Node or Bun | JS/TS host module and driver | Runnable JS/module |
| `portable-cli` | C / Emscripten Node | Wasm-compatible host inputs and glue | JS + Wasm assets |
| `playground` | TypeScript / browser | Browser input/output driver | Browser module |
| either testable platform | Reference / test driver | Evaluator bindings or an explicit simulation | Development execution |

Covering every compiler backend does not imply covering every environment. A browser lacks an
ordinary CLI filesystem; Go's native runtime is not a Wasm-browser adapter. A platform may support
all backends on a chosen deployment domain, or only a subset, and should describe that precisely.

For a selected adapter, require complete implementation of the platform's hosted operation set
and entry contract. Reject partial adapters at platform validation, even when one application
does not currently call a missing operation. Ordinary dead-code elimination can still omit unused
implementations from the output. If a platform wants an optional capability, express it as a
documented result or a separate contract; do not change exported types by backend.

### Choosing an adapter

1. Resolve the platform package and its shared contract.
2. Check application requirements and platform/module access without needing a host toolchain.
3. Resolve the requested compiler target and execution environment.
4. Select exactly one compatible adapter. Reject no matches or ambiguous matches before emission
   or host compilation, with the platform's supported combinations in the diagnostic.
5. Validate its operation bindings, ABI compatibility and build inputs, then lower and assemble.

An explicit backend request must never silently fall back to another backend. Without one, use
an application-configured default; a platform with one compatible adapter can select it directly.
Otherwise request a choice and show the candidates. Record the resolved choice in build metadata.

Proposed CLI behavior:

```text
laminar check main.lm                     # shared contract, no Go/C toolchain needed
laminar check main.lm --target go         # also validate adapter availability
laminar run main.lm --target go           # compatible Go adapter
laminar run main.lm --target native       # reject early for a Go-only platform
laminar platform check ./platforms/cli    # check contract and declared adapter bindings
```

Contract checking cannot prove foreign code implements the declared types; building and testing
each adapter is a separate validation stage. Portable checks should not depend on locally installed
toolchains. A future backend-listing command should report declared versus locally buildable support.

### Same language semantics, backend-specific mechanics

Public types and nominal identities must remain identical when switching adapters of one platform
version. The platform promises common observable behavior: encoding, integer conversions, error
cases, output ordering, resource cleanup and completion rules. A Go goroutine, a C task and a JS
promise are implementation details; applications should not receive different language-level APIs.

Use package identity plus module/definition identity for platform nominal types, not the selected
backend or an extracted cache path. Adapter representations can differ behind opaque resource
types, with compiler-validated ownership rules. Different platform versions remain different
identities unless deliberately unified by a later package-version design.

Keep reference support explicit. The evaluator cannot execute arbitrary Go/C/JS hosts, and a fake
filesystem is not automatically equivalent to a real one. Label simulations, permit pure checking
without an evaluator adapter, and run conformance tests on real deployment adapters too.

## Worked example: `imageDraw`

This is a design target beyond the first CLI slice. One platform supports C/native, Go,
TypeScript/JavaScript and browser Wasm while keeping the same application contract. In the current
compiler architecture the Wasm adapter uses C lowering plus Emscripten; it is a distinct deployment
profile even though it shares a backend with native C.

Conceptual contract, using illustrative rather than settled requirement syntax:

```text
Application supplies:
    type Config
    main: (Config, ~Canvas) ={!CanvasDraw}> ()

Platform supplies:
    Canvas                       // opaque platform-owned drawing resource
    Rgb                          // platform-defined color data
    putPixel: (~Canvas, Int, Int, Rgb) ={BoundsError, !CanvasDraw}> ()

Platform requests:
    configuration schema and checked construction/conversion for Config
```

The application supplies `Config` explicitly, potentially from its own type module. The requirement
is a type binding, not a demand that every application use a particular filename. Both the entry
signature and generated configuration operations refer to the same bound nominal type.

Suggested concrete contract and application header syntax:

```laminar
// platform.lm
platform "imageDraw"
requires {
    type Config derives schema
    main: (Config, ~Canvas) ={!Canvas.Draw}> ()
}
exposes [Canvas, Rgb]

// Application main.lm
app { pf: platform "./platforms/imageDraw" }
import ./Settings as Config
import pf.Canvas
import pf.Rgb

fn main(config, canvas) {
    // Application drawing code; handle BoundsError here.
}
```

Platform implementation code refers to requirements through a checker-supplied `app.Config` /
`app.main` namespace, without a source import cycle. The application defines/imports the expected
names directly; it does not repeat them in an application export list.

`main` above must handle `BoundsError` itself; a different contract could permit it to escape and
have the platform entry wrapper report it. Choose the error policy explicitly. `CanvasDraw` records
an observable platform operation even though access to the canvas also follows lens ownership rules.
The effect originates at the platform declaration and propagates into the application entry.

### Different products from the same application

| Adapter | User-facing product | Platform responsibility |
| --- | --- | --- |
| C/native | CLI executable accepting `Config` as arguments | Parse/validate arguments, allocate an image canvas, invoke the application and write the result using a documented output policy. |
| Go/native | CLI executable accepting the same configuration | Implement the same parsing/configuration and drawing contract using Go host facilities. |
| Browser Wasm | Wasm plus a JS wrapper exposing `draw(canvas, config)` | Decode a JS POJO, establish canvas access, invoke the Wasm entry and present the completed drawing. |
| TypeScript/browser | JS module rendering a configuration form and an HTML canvas | Build controls from the schema, validate input, construct `Config` and invoke the application when drawing is requested. |

The Wasm wrapper's public signature is conceptually:

```typescript
draw(canvas: HTMLCanvasElement, config: Config): void
```

`Config` here is the generated JS-facing data shape, not Laminar's internal value representation.
The wrapper is the browser API: a raw Wasm export cannot directly accept an HTML canvas object or
an arbitrary JS object. Validate/encode configuration and bridge the canvas through generated glue
and supported host bindings. Keep the raw Wasm ABI an implementation detail. If drawing later
becomes asynchronous, specify that lifecycle and completion API explicitly rather than silently
changing this synchronous contract.

Backend choice can change startup, presentation and output packaging without changing the Laminar
API or configuration meaning. Define shared drawing semantics: dimensions, coordinate origin,
channel ranges, out-of-bounds behavior and when writes become visible. A host may buffer pixels
and upload them at completion rather than cross the JS/Wasm boundary for every `putPixel`.
CLI flags, form layout and image output policy belong to the platform; compiler backends do not
hardcode a drawing UI.

### Type-directed configuration derivation

Provide a compiler-supported way for a platform to request a schema and checked construction/
conversion operations for an application-supplied type. Prefer this bounded, type-directed
derivation over unrestricted runtime reflection or arbitrary compile-time platform scripts.

Extend the existing `derive` item syntax with `derive schema` in the defining type's `impl`.
The platform requests that capability with `type Config derives schema`; the requirement checks
the owner's authorization rather than performing an implicit derive through module privacy.
Schema derivation is effect-free and does not authorize new hosted operations.

The compiler supplies the type structure and safe constructors/conversions. The platform uses
those through ordinary Laminar code or generated host bindings to implement CLI parsing, help,
form controls and POJO decoding. Platform-specific layout and parsing policy must not become
compiler special cases. A schema alone is insufficient: the platform also needs a checked way
to construct the nominal `Config` value after validation.

Define an initial supported configuration subset, for example records, booleans, specified numeric
types, strings, enums, optional fields and nested records. Decide separately whether lists and
recursive types are supported. Reject functions, lenses and unsupported shapes when checking the
contract, with a diagnostic identifying the offending field/type. Resolve the derivation before
adapter selection so changing backends does not change which `Config` definitions are accepted.

Defaults, help text, display labels and numeric ranges need an explicit metadata/customization
mechanism. They cannot reliably be inferred from the type alone. Keep the exact mechanism open;
it should refer to checked fields/types and allow deterministic validation. An opaque type requires
an owner-supplied conversion or explicit derivation authorization, respecting module privacy.
Do not expose its backing representation automatically to a platform or JS caller.

Generate a JS-facing type description and runtime decoder from the same contract, including a
documented representation for tagged cases, optional values and integers outside JS's safe number
range. Static TypeScript types do not validate arbitrary incoming POJOs. Native CLI and browser
decoders must agree on accepted values, defaults, ranges and validation failures.

### Canvas lifetime and repeated drawing

The host-facing wrapper can accept a canvas reference/handle, establish an owned platform canvas,
lend `~Canvas` only during the Laminar entry call, then present/release it. This keeps the Laminar
borrow within a checked wrapper instead of exporting a general lens ABI. Hosted drawing operations
still require a supported resource-borrowing convention; opacity is not sufficient by itself.

Native hosts can lend an image buffer, while browser hosts can bridge to a canvas or an offscreen
pixel buffer. Neither host may retain a Laminar borrow beyond its documented lifetime. Test failure
cleanup and repeated sequential draws, including changed configurations and canvas dimensions.
The form can invoke the entry repeatedly, but does not need concurrent callbacks or foreign-retained
closures. Async and concurrent drawing remain separate extensions with explicit lifetime rules.

## The runtime boundary is the hard part

### Data and ownership

Do not force every backend through a C ABI or expose Laminar's internal layouts as a universal
platform ABI. Generate per-backend bindings from one shared hosted signature:

- C: explicit wrappers, lengths and ownership transfer; copied data first, retained buffers later.
- Go: generated Go types/functions or a checked host facade, avoiding cgo for ordinary Go hosts.
- TypeScript: generated module imports and a driver that bridges completion to the Laminar runtime.
- Reference: explicit evaluator bindings, sharing the semantic operation IDs.

For the first slice support unit, booleans, specified numeric widths, strings, byte sequences and
closed non-recursive records of supported fields, with explicit conversion and recursive cleanup
rules. Generate foreign structs independently of internal layouts. Opaque values require owner
conversion wrappers; record marshalling does not require schema derivation. Reject unsupported
hosted signature shapes at declaration checking.
Defer foreign-retained closures, lenses, generic foreign functions and raw pointers. After that,
add opaque resource handles with documented creation, borrowing, release and shutdown behavior.
Opacity alone does not enforce release or prevent a dishonest host from retaining a borrowed value.
The later `imageDraw` slice needs bounded borrowing of platform resources and generated aggregate
configuration conversions. It should not require exposing general lenses or arbitrary internal
layouts to foreign callers; generate a checked entry wrapper and a narrow resource adapter.

The compiler owns duplication, lens restoration and unwinding. A host must not retain a borrow
beyond a call; a suspended operation must hold owned data or an explicit supported pin. Generate
ordinary language errors from expected host failures and keep unexpected host failures distinct
from a declared `throws` case. Test cleanup on both successful and failing paths.

### Tasks, suspension and lifecycle

A platform can control when application entrypoints are invoked without replacing Laminar's task
semantics. Initially retain the existing backend schedulers, channels, dependency contexts and
ownership machinery. Introduce an adapter protocol for completing hosted operations and driving
the program; merely emitting a library does not supply that protocol.

This preserves compiler runtime machinery, not effectful builtin APIs. Operations introducing
`Spawn`, `Channel` or `Sleep` effects must become platform operations too. Compiler intrinsics may
implement those operations underneath the authorized platform boundary, but cannot remain an
independently callable source of effects. Any retained language syntax for spawning must resolve
through the selected platform and propagate the spawned task's effects.

Specify which operations may suspend and how a host reports completion/failure. Map them to the
backend calling convention after checking. In particular, browser input can suspend where a native
host blocks; inference and exported API types must not change as a result. Preserve the current
TypeScript suspension strategy initially; the
[async coloring proposal](effects-ts-coloring-plan.md) is a later optimization, not a prerequisite.

Before async hosted calls ship, define shutdown with outstanding tasks, resource cleanup and
whether cancellation is supported. Reject host re-entry/concurrent callbacks until the runtime
has a safe contract for them. The first synchronous CLI prototype should document these restrictions
instead of implying that it already enables a production webserver host.

### Effects and dependency injection

This work depends on completed [effects tracking](effects-tracking-plan.md). That work first tracks
today's effectful builtins; this work transfers all effect introduction to platforms and removes
the effectful builtin bindings. Authorized platform declarations become the sole primitive source
of effects; public wrappers and all other functions inherit them. The compatibility platform obeys
the same rule and cannot preserve an ambient builtin escape hatch.

Preserve existing standard names such as `Stdout`; scope additional effect identities to the
declaring platform package to avoid accidental collisions. Define any cross-platform effect
equivalence explicitly, not by matching text names. Naming and annotating an existing effect does
not grant authority to implement a new primitive carrying it.

Keep effects as observation tracking, `needs`/`inject` as dependency provision, and the platform as
host authority. Injecting a logger can improve testing, but it neither erases the logger's effects
nor authorizes a second runtime host. A library should accept dependencies/callbacks when it wants
to be usable across unrelated platforms. A library importing platform modules is platform-specific
and must resolve to the application's exact selected platform identity.

Use the completed effect system in hosted signatures, exported interfaces and cache identities
from the first prototype. Keep optimizer and suspension metadata consistent with those declarations.
Do not implement arbitrary effect handlers/resumption as an accidental requirement.

### Allocation and compiler invariants

Keep allocation, value layouts, reference counting/GC choices and lens mechanics compiler-owned
initially. Go and JS allocation cannot honor arbitrary native allocator hooks. A later C adapter
may expose allocation hooks, but that is a backend-specific extension with its own lifetime rules,
not a requirement for a platform to count as portable. Likewise, custom scheduling must preserve
language semantics rather than redefining `spawn` or channels per platform.

## Packaging, builds and caching

Begin with local, versioned manifests. A platform bundle contains shared Laminar modules and
hosted declarations plus adapter-specific source/artifacts, dependencies and startup description.
Use declarative backend build recipes, not arbitrary shell commands, for the first implementation.
C hosts may use source or ABI-tagged objects; Go hosts need pinned module metadata; JS hosts need
explicit module dependencies. The adapters may require different foreign languages/toolchains.

### Profile-specific host inputs and startup

Replace independently configurable backend/runtime/host triples with profile-specific sections.
Illustrative manifest skeleton:

```toml
[platform]
contract = "platform.lm"

[targets.c-native]
sources = ["host/c/main.c", "host/c/canvas.c"]
bindings = "host/c/bindings.json"
output = "executable"

[targets.go-native]
module = "host/go"
bindings = "host/go/bindings.json"
output = "executable"

[targets.wasm-browser]
sources = ["host/wasm/canvas.c"]
module = "host/wasm/index.js"
bindings = "host/wasm/bindings.json"

[targets.ts-browser]
module = "host/browser/index.ts"
bindings = "host/browser/bindings.json"
```

Fields are validated by profile: `sources` are C inputs for these C-based profiles, `module` is a
Go module root or JS/TS entry module as appropriate. Source builds are the first case; prebuilt
objects/libraries need explicit ABI/target compatibility metadata later. This skeleton leaves the
exact binding-file schema open rather than implying that a directory alone specifies an ABI.

Profile names are compiler-defined; a platform implements a supported profile rather than inventing
one. An execution environment such as Wasmtime/WASI requires a separate profile from browser Wasm.
`output` selects an artifact kind within a profile, never its execution environment. For example,
`c-native` may allow executable, static-library and shared-library outputs; a WASI profile could
support command and reactor outputs. Each profile declares its permitted kinds. Omit `output` when
only one kind is permitted; do not repeat the profile with values such as `browser-wasm`. The browser
entries above assume one module/bundle kind. Additional output kinds need explicit profile support.

There is no ambiguous `entry = Driver.run` field. Distinguish three boundaries:

1. The application supplies the platform-required `main` in Laminar.
2. Platform Laminar wrappers invoke `app.main`, construct/borrow resources and translate errors.
   The compiler generates foreign-callable bindings for explicitly selected wrappers.
3. The foreign host owns its conventional startup: C `main`, Go `main`, or the JS/TS entry module.
   It calls generated wrapper bindings and implements hosted operations.

For a native C executable, the platform's `main.c` supplies the actual C `main`. It includes a
generated header and calls the exported platform wrapper through its generated C symbol. A linked
host object/static library could provide that startup in a later prebuilt-input design; it is not
a Laminar function magically named `Driver`. Go uses generated Go bindings and its own `main`.
The browser module exposes `draw` or mounts the form and calls generated Wasm/JS wrapper bindings;
it does not need a native process entrypoint.

Binding declarations must separately describe Laminar-wrapper-to-host exports and hosted-operation
implementations. Validate names, signatures and duplicate symbols, and root all selected wrappers
before optimization. Explicit foreign symbol mapping is useful here; it does not require renaming
application requirements. Exact export/binding syntax remains an implementation design question.

Resolution must distinguish application, platform and ordinary package roots. Enforce exposed
modules and package-private boundaries, canonicalize aliases/symlinks, and reject imports that
escape those boundaries. Today's source root is a lookup base, not this security/privacy boundary.
Keep the compiler core free of filesystem/network loading; callers supply resolved package data,
including in-memory browser projects. Remote fetching, hash verification and a lockfile can follow
the local package model without changing the semantic contract.

Have assembly produce an artifact description with its files, entry command/exports and required
assets. A browser module or JS/Wasm pair does not fit a single executable path. Keep `emit` useful
without invoking foreign tools, and make `run` reject artifacts that require an external embedding
host. Retain a low-level library export path independently of application-platform selection.

Cache shared checking by source graph, package identities, platform contract and language policy.
Cache lowering/builds additionally by adapter identity/content, host ABI version, `targetKey`,
compiler version, foreign dependency locks, build inputs and relevant flags/environment. Changing
host code must invalidate a linked build even if generated Laminar code is unchanged. The current
build cache intentionally bypasses some untracked foreign inputs; retain that conservative behavior
until all added inputs are tracked. Do not infer cache safety from the platform version string alone.
Derived schemas, configuration metadata, generated codecs/bindings and their generator version are
also build inputs. A `Config` change must invalidate CLI parsers, forms and browser wrappers even
when a cached host template is otherwise unchanged.

The platform host is trusted foreign code. Restricting available Laminar I/O is useful authority
control, but does not sandbox its host. Avoid claims of runtime isolation from module privacy alone.

### Deferred type errors and build policy

Allow deferred type errors on every backend, in both ordinary and optimized builds, including
production and published artifacts. Preserve the existing CLI policy: build/emit/run/test default
to deferral, and `--type-errors strict` makes type errors fail the build. Optimization, platform
selection or publication must not implicitly enable strict checking. `check` remains the explicit
strict validation command. Keep the low-level API's explicit `typeErrors` policy available.

Follow the existing deferred-error recovery rules: report diagnostics and trap if invalid code is
reached, without turning the trap into a catchable checked error. Preserve enough valid interface
information to generate the required host ABI. Syntax/import errors, invalid target declarations
and requirements without a recoverable executable interface still fail; this is a recovery limit,
not a production-only restriction. In particular, missing required names or an unavailable Config
schema cannot be repaired by inventing a type or ABI.

## Alternatives and tradeoffs

| Option | Benefit | Cost / recommendation |
| --- | --- | --- |
| One platform package per backend | Very simple host packaging | Duplicates APIs and makes backend changes platform migrations. Allow specialized platforms, but do not require this structure. |
| One contract with several host adapters | Shared nominal types and application source; honest support subsets | Requires adapter validation and conformance testing. Recommended core model. |
| One universal binary ABI | One host integration story | Poor fit for Go/JS and constrains ownership/suspension. Use backend bindings generated from a common semantic contract. |
| Keep effectful compiler builtins and add platform wrappers | Fast transition | Violates the settled requirement that only platforms introduce effects. Not an acceptable completed design. |
| Multiple simultaneously selected platforms | Easy apparent composition | Conflicting lifecycle/runtime authority. Prefer one platform composing libraries/host components internally. |
| General capability interfaces independent of platform identity | Libraries can target common APIs | Adds interface resolution and compatibility rules beyond current type modules. Use callbacks/needs now; revisit after real platform experience. |

## Delivery plan and acceptance gates

Prerequisite: complete effects tracking, including exported and higher-order effects, task effect
propagation and lens cleanup effects. The builtin effect table is the migration inventory, not
the final authority model.

### Phase 1: define a small contract and prove the boundary

Status: done (2026-12-06). The [local CLI prototype](../../examples/platforms/portable-cli/Readme.md)
checks one application, public `Console` module and effectful entry wrapper through the completed
boundary API. Ordinary C and Go hosts run identical source and catch the same checked output
failure (exit 74); both ordinary and optimized builds are covered by `test/platforms/phase1.test.ts`.
The Go-only selection rejects C before target/toolchain probing. The original prototype used the internal checked fixture bridge; phase 2 now replaces it with
production package and hosted declarations. The synchronous boundary entry API supplies explicit wrapper
roots without relying on `compileLibrary` or final-expression execution.

Use the completed [host bindings and artifacts project](../done/host-bindings-and-artifacts-plan.md).
Write a local CLI platform contract with one entry, output and one checked host failure. Feed its
checked declarations and wrappers into that project's boundary API, initially through the local
prototype and then through the package/contract machinery in phase 2. Implement two hosts for the
same contract using its existing C/Go generators and assembler. Do not reimplement those facilities
inside platform checking.

Gate: identical application source and public module identities run on both hosts, including a
failure case. A Go-only variant rejects native selection before invoking a compiler. No assumption
that `compileLibrary` already supports effectful/task entrypoints may remain hidden in the prototype.

### Phase 2: local package resolution and checked hosted declarations

Status: done (2026-12-06). `src/platform.ts` exposes the toolchain-free local package coordinator.
Source headers carry the contract (`app`, `platform`, `requires`, `exposes`); required value
signatures currently use `::`, and required types use `type Config`. The data-only JSON manifest
selects module/entry inventories and versioned C/native or Go/native adapter symbol maps.
`hosted name :: signature` is bodyless and accepted only under selected package authority.
The ordinary checker publishes hosted IR imports and the existing boundary validator/generators
supply backend wrappers. The portable CLI now uses this production path instead of the fixture
builder. `test/platforms/phase2.test.ts` covers package authority/privacy, lexical and canonical
escapes, fixed-name/type-alias requirements, stable identities, adapter selection and complete
bindings including unused private operations. Normal CLI integration, ambient builtin migration
and host-input cache integration remain phase 3.

Add manifest/config loading, platform-qualified imports, exposed/private module rules, application
requirement matching, hosted operation identities and adapter selection. Integrate these with
`modules.ts`, `module-check.ts`, runtime import metadata and shared IR verification. Add wrappers
to backend lowering rather than injecting foreign snippets into user code.

Gate: missing/wrong application entries, unauthorized hosted declarations, private imports, package
escapes, duplicate bindings, ambiguous adapters and incompatible ABI versions produce source-linked
diagnostics. Contract checking works in memory without foreign toolchains. Switching adapters
preserves checked interfaces and nominal identities.
Keep type requirements distinct from value requirements in the contract representation, even if
application-supplied types and derivations are implemented in a later phase.
Verify that `import ./Settings as Config` satisfies a required `Config` without a second declaration
or export map, and that required value names are matched directly.

### Phase 3: assemble artifacts and migrate ambient I/O

Status: done (2026-12-07). The
[platform effects and runtime migration plan](../done/platform-effects-and-runtime-migration-plan.md)
stages 1–5 and the [config consolidation follow-up](../done/platform-config-consolidation-plan.md) are
complete. Normal commands resolve explicit platform selections into the assembler, artifact
inventory and cache; the bundled compatibility platform preserves existing single-file/CLI behavior;
and no builtin introduces effects. The deferred/strict × ordinary/optimized error matrix is covered
on C and Go in `test/platforms/stage4-commands.test.ts`. Phases 5–6 remain planned.

Follow the [platform effects and runtime migration plan](../done/platform-effects-and-runtime-migration-plan.md)
for effect identities, runtime-service authorization, compatibility entry behavior and the implementation gates.

Connect platform-resolved host inputs to the completed assembler, artifact inventory and cache API.
Verify host-input invalidation through real platform selection. Introduce an explicit bundled compatibility
platform for existing single-file/CLI behavior, including today's final-expression result display;
it is a legacy entry adapter, not a requirement on every future platform. Embedding APIs accept a
resolved platform selection rather than relying on process-global state.

Inventory host-facing globals from the runtime-import registry. Move console, files, network,
clock/random, runtime observations and all effectful task/channel operations behind platform APIs.
Keep only effect-free builtin type modules and operations. Backend intrinsics may remain internal
implementation machinery for platform operations. During migration, explicit platforms must reject
ungranted old effectful globals; any compatibility aliases resolve to legacy-platform operations,
with the same effect tracking and authorization checks.

Gate: examples and tests retain compatibility behavior through that adapter; a restricted platform
cannot regain ambient file/network access through aliases, dependencies or first-class natives.
Host-only changes invalidate builds, and emitted artifact inventories include all required assets.
Audit every former builtin effect, including `Spawn`, `Channel`, `Sleep`, `Random` and `Heap`:
each effect now originates in a platform declaration. No builtin independently introduces an effect,
including through first-class values, spawn syntax, cleanup or compatibility entrypoints. Retained
builtins can propagate callback/cleanup effects without introducing effects of their own. This is a
completion gate for the platforms work, not an optional later cleanup.
Exercise recoverable deferred errors in ordinary and optimized platform builds on every supported
backend; the same cases must fail with `--type-errors strict`. Do not add a stricter publication mode.

### Phase 4: async drivers and wider backend coverage

Status: done (2026-12-07), with one advertised-environment limit noted below.

Add a TypeScript host/driver, overcoming the current task/library export limitation deliberately.
Then validate Emscripten Node separately from browser embedding; do not advertise either based on
native C support. Add explicit reference bindings or simulations where useful. Use a separate
browser platform when its contract differs from the CLI's.

Gate: supported adapters pass the shared operation corpus, including Unicode/bytes, checked errors,
ordering and cleanup. Async cases cover yielding, completion failures, shutdown and outstanding
tasks. Unsupported environments fail early. Simulation results are distinguished from deployment
conformance. A portable platform's CI exercises every advertised adapter/environment combination.

Implementation notes (2026-12-07):

- `ts-node` is a compiler-defined profile. `laminar ... --target ts` selects it, emits
  `laminar_generated/program.ts`, compiles the staged host and generated modules with the pinned
  TypeScript compiler, and runs the resulting Node script. Hosted operations are ordinary module
  imports in the generated program; checked errors cross that import as `LaminarThrow` values, not
  as a foreign ABI. The portable CLI example advertises C/native, Go and TypeScript adapters and
  passes the same application, checked failure, Unicode output and cache/artifact path on all
  three.
- Library exports now support tasks. A suspending exported wrapper drives the runtime scheduler to
  completion with `rt.runProgram`, and `setHost` configures input/output once per host. This keeps
  exported signatures ordinary values while preserving channels, sleep and traps, and the Go-style
  rule that main-task completion ends the run. `test/ts/library-tasks.test.ts` covers ordering,
  deadlock and host output.
- `examples/platforms/async-cli` is a TypeScript-only platform whose contract requires a task-using
  `main`. Its runtime service table binds `spawn`, channels and `sleep` to checked hosted
  declarations. `test/platforms/phase4.test.ts` covers yielding, ordering, a deadlock/completion
  failure (product exit 70), main-task completion dropping an outstanding task and unbound task
  slots.
- `emscripten-node` is a separate profile with its own target validation, recipe identity and
  Emscripten build/run path; it reuses C lowering but not the native product path. The portable
  example does not advertise it: the Emscripten installation available to this checkout cannot
  build its sysroot, so the shared corpus cannot validate it here. A manifest that selects
  Emscripten Node can still be emitted and built where `emcc` works. Browser environments are not
  advertised, and `--target` values outside `native`, `wasm32`, `go` and `ts` fail before target
  resolution or tool probing.
- No reference simulation adapter is advertised. The typed-IR evaluator remains the test oracle;
  deployment conformance is asserted only for the adapters above.

Lifecycle decision (2026-12-07): keep main-task semantics for this phase. The run ends when the
main task returns, and unfinished tasks are dropped, matching the reference evaluator and Go. This
is documented at the scheduler, the async example and the platform readme because it differs from
Node.js expectations. No source-level `drain`/`join` or platform-declared `assert-finished` policy
is added now; `spawn` still returns unit and exposes no task handle or count. A future platform may
choose a stricter convention in its entry wrapper, and a platform-declared lifecycle remains open
design work rather than an implicit runtime change.

### Phase 5: application types, derivation and `imageDraw`

Status: done (2026-12-08); implementation sequence and closure audit in
[platforms-plan-phase5.md](../done/platforms-plan-phase5.md). The `wasm-browser` CI job has not run yet.

Implement named application-supplied types, shared requirement substitution and the supported
configuration derivations. Add generated schema/constructor operations, JS-facing types and runtime
decoders, then implement a platform-owned canvas with bounded borrowing. Build the worked example
across C/native, Go, TypeScript/browser and Wasm/browser. Add repeated sequential entry with clear
canvas creation, presentation and release behavior; concurrent or asynchronous re-entry is not
required for this example.

Gate: one application and `Config` produce both native CLIs, a Wasm/JS `draw` bundle and a JS form/
canvas module. All adapters agree on configuration validation, drawing output and bounds behavior.
Compare deterministic pixel buffers rather than presentation screenshots where possible. Test
unsupported configuration fields, opacity, defaults/ranges, malformed POJOs, numeric precision,
failure cleanup and repeated calls. Changing `Config` invalidates all generated bindings and UI/
parser artifacts. No application-specific parsing/UI code or new effectful builtin is needed.

### Phase 6: richer domains and distribution

Extend resource and host-entry support to longer-lived model types, asynchronous callbacks and
concurrency only after their ownership/lifecycle rules are demonstrated. Build a Go-only HTTP
prototype to validate specialization without portability pressure. Follow with pinned remote
bundles and dependency resolution; consider allocator/scheduler extensions only with a measured
domain use case.

Status: in progress; see [platforms-plan-phase6.md](platforms-plan-phase6.md) for the example
platforms, stages and gates (including the `sqlite` resource platform). Stages 0 and 1 are done:
the extensibility gate is enforced by CI and the [platform author guide](../platform-author-guide.md)
documents both boundaries.

Gate: a platform author can add a host operation through declarations and adapter implementations
without adding a compiler builtin. New data shapes still require compiler-supported marshalling;
new instruction semantics remain compiler work. Document both boundaries for platform authors.

## Settled direction and remaining design work

The direction is settled: effects tracking precedes platforms; only platforms introduce effects;
application requirements use fixed names with imported type aliases accepted; associated effects,
hosted signatures and `derive schema` provide the declaration model. Semantic headers and dotted
package imports are the proposed surface, with a separate assembly manifest. Compiler-defined
profiles select valid backend/environment families, and output kinds vary only within a profile.
Foreign hosts own startup and invoke generated platform wrappers. Deferred errors remain available
in all build configurations, with `--type-errors strict` opting into build failure.

The remaining questions are concrete contracts, not reasons to reopen that direction:

- **Foreign binding interface (before the first prototype):** exact declarations in both directions,
  supported transferable types, generated ownership/error conversions and host-ABI versioning.
- **CLI lifecycle, tasks and effect identities:** the
  [effects/runtime migration plan](../done/platform-effects-and-runtime-migration-plan.md) specifies
  compatibility selection and entry behavior, platform-owned effect identities, authorized task
  runtime services, assembly integration and their implementation gates. Implement those contracts
  before removing effectful builtins; general foreign async lifecycle remains phase 4.
- **Schema programming interface (before `imageDraw`):** how platform code traverses a schema and
  constructs a typed Config, initial supported shapes, defaults/help/ranges, owner-authorized opaque
  conversion, JS encodings and bounded resource borrowing. Prove a parser and form against the same
  interface before fixing all derivation details.
- **Platform-specific dependencies (before package distribution):** how libraries declare and pin
  the selected platform identity and how local package boundaries evolve into locked remote bundles.

Detailed grammar, requirement substitution and code-generation mechanics can be specified during
their implementation phases within these constraints; no new application renaming mechanism or
independently selectable backend/runtime pair is needed.

The first implementation should settle the small CLI slice, rather than all of these domains at
once. Its decisive demonstration is one application and one public contract running through two
different compiler backends, alongside a deliberately Go-only platform with a clear diagnostic
when another backend is requested.
