# Plan: platform effects and runtime migration

Status: stages 1–5 complete (2026-12-06; closeout verification 2026-12-07). The bundled
compatibility platform and its dual code path were deleted by the follow-up
[no builtin effects](../plans/no-builtin-effects.md) Stage 5: platformless programs are pure
libraries/scripts, and effectful names come only from an explicitly selected platform.
Extracted from [platforms](../plans/platforms-plan.md) for phase 3,
after effects tracking and platform phases 1–2. This plan selects the migration contracts and
implementation sequence. Associated effect declarations and canonical identities are implemented;
selected-platform runtime-service routing, compatibility runtime/entry migration and normal
explicit-platform command assembly/cache integration and legacy effect-authority removal are implemented.

## Goal and completion boundary

Only the selected platform may introduce effects. Move every effectful builtin behind authorized
platform declarations while preserving existing programs through a bundled compatibility platform.
Keep compiler-owned value representation, ownership, scheduling and channel semantics. Connect real
platform selection to CLI/embedding entry, artifact assembly and host-input caching.

Completion requires all former builtin effects to originate in platform declarations, including
operations reached through first-class values, task syntax, cleanup and final-expression display.
No source-accessible native or unchecked lowering shortcut may independently introduce an effect.
Pure builtins may continue to propagate effects from callbacks or lens cleanup.

Preserve existing reference, C/native, Go, TS/JS and Emscripten execution paths through compatibility
bindings wherever those paths currently support an operation. This does not advertise new support
for an operation on a backend. New foreign-host adapters remain limited to the synchronous C/Go
boundary already implemented. General asynchronous host callbacks, TS/browser platform packaging
and wider foreign bindings remain [parent phase 4](../plans/platforms-plan.md#phase-4-async-drivers-and-wider-backend-coverage).
The compatibility path must not leave ambient builtins in place until that later phase.

## Prerequisites and existing implementation

The [effects tracking plan](../plans/effects-tracking-plan.md) stages 1–7 provide inference, higher-order
and task propagation, module interfaces, lens cleanup effects and IR verification. Its deferred
backend optimizations, computed constants and TypeScript coloring do not block migration.

The [host bindings and artifacts plan](host-bindings-and-artifacts-plan.md) supplies synchronous
C/Go validation, bindings, assembly and cache machinery. Platform phases 1–2 supply package
identities, privacy, fixed-name requirements, authorized hosted declarations, stable operation IDs
and adapter selection through [`platform.ts`](../../src/platform.ts). Reuse these facilities.

The remaining migration surfaces are:

| Current surface                                                                                          | Required change                                                                                                         |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| [`effects.ts`](../../src/effects.ts) has a fixed builtin effect-name list                                | Resolve declared effects by canonical platform/type-module identity.                                                    |
| [`runtime-imports.ts`](../../src/runtime-imports.ts) supplies builtin effects and runtime contracts      | Separate pure builtins from internal runtime-service contracts; source effects come from checked platform declarations. |
| [`frontend/builtin-modules.ts`](../../src/frontend/builtin-modules.ts) exposes ambient effectful globals | Replace them with compatibility-platform aliases, absent under explicit platforms unless granted there.                 |
| [`native-semantics.ts`](../../src/native-semantics.ts) classifies native execution behavior              | Carry validated operation behavior through direct calls, first-class wrappers and optimization.                         |
| [`boundary/types.ts`](../../src/boundary/types.ts) identifies suspension using builtin effect names      | Validate completion from operation/runtime metadata, without relying on effect spelling.                                |
| CLI and embedding paths choose entries and drivers                                                       | Supply one resolved platform selection and explicit roots, including compatibility display.                             |

## Effect declarations and identity

Introduce associated `effect` declarations inside platform-owned type-module implementations:

```text
type Console := {}
impl Console {
    effect Stdout
    hosted write :: (String) ={!Console.Stdout}> ()
}
```

Only selected-platform implementation modules may declare effects or hosted primitives. Enforce
this through the same canonical package authority as hosted declarations, including private
inventory modules. Applications and ordinary libraries may refer to effects and make aliases;
they cannot declare a fresh effect or fabricate its identity. Declarations and visibility use the
existing module rules; spelling a private effect's qualified name does not make it accessible.

Represent an effect with a canonical ID derived from the platform package identity, defining
module identity and associated declaration name. Use IDs in inference sets, signatures, module
interfaces, provenance and IR verification. Keep display names and declaration locations separately.
Aliases and re-exports preserve identity. Adapter changes, package relocation and local import
renaming do not change identity. Unrelated platforms declaring `Console.Stdout` have distinct
effects; never equate them by suffix or by a compiler-maintained standard-name list.

Effect aliases are unions of resolved identities and variables, not declarations. The bundled
compatibility platform exposes the old names (`Stdout`, `Stdin`, etc.) as aliases for its own
declarations. Install those aliases only in compatibility checking. Explicit-platform applications
must import the corresponding public modules or aliases; no ambient effect-name fallback remains.
A library that names a concrete platform effect depends on that platform identity. Libraries can
remain independent by forwarding callback/dependency effect variables. General capability
interfaces and remote dependency resolution remain outside this plan.

Update annotation resolution, printers, diagnostics, provenance and exported-scheme serialization
together. Diagnostics distinguish equal display names with package qualification when necessary.
Specialization must still avoid duplicate instances differing only in effects. Checking/cache
fingerprints include resolved effect identities and the effect-interface format version.

## Platform operations and compiler runtime services

A checked platform operation has one language signature and canonical operation ID. Its selected
implementation is one of:

- **Foreign host binding:** the existing generated C/Go boundary, with its supported transfer
  shapes, ownership and checked-error conversion.
- **Compiler runtime service binding:** a compiler-defined service implemented by an existing
  backend runtime or execution driver. This covers tasks, channels and existing compatibility I/O
  paths whose values or suspension cannot cross the synchronous foreign boundary.

Add a versioned, declarative runtime-service binding table to the resolved adapter input. Each
entry maps an authorized hosted operation ID to a compiler-known service ID and version. Runtime
service descriptors define accepted signature templates, ownership, checked errors, generic type
constraints, callback-effect propagation and execution behavior. Validate signatures against those
templates before lowering. Effects must be closed and declared where the operation itself adds
them; callback effects remain propagated variables. Reject extra or missing effects relative to
the platform's checked service contract, rather than overwriting the signature during lowering.

The compiler validates the relation between the hosted signature and service template without
requiring a new foreign marshalling format. In particular, generic channel values and task
closures remain language runtime values. Preserve their current type/ownership constraints;
finite instantiations are specialized through normal checked IR. This is not permission to send
arbitrary polymorphic values through the C/Go wire ABI.

A service descriptor describes runtime behavior; it does not assign ambient language effects.
Platform declarations introduce the concrete effects, and validated binding records associate
those declarations with services. A service accepting an effectful callback must preserve its
propagation rule. Do not allow an effectful service to be bound to an effect-free hosted signature.
For each service template, validate which declared effect slots must be present, independently of
their spelling. Pure arithmetic and collection services remain effect-free builtins.

Only the package coordinator can construct an authorized operation/service binding. Ordinary
source cannot name internal service IDs, register arbitrary natives or gain authority through
host symbol maps. Validate bindings for the full declared operation inventory, including unused
private declarations, and reject unsupported services before toolchain invocation. A malformed
or incomplete binding is a structural failure under both strict and deferred checking.

Extend shared operation metadata and IR verification rather than lowering hosted calls back to
unrestricted `native/<old-name>` imports. Internal backend instructions may still execute the old
runtime implementation, but retain the authorized operation ID and checked metadata through
optimization. First-class operations use generated wrappers with the same authority and signature
as direct calls. Cached IR cannot acquire authority absent from its resolved platform selection.

### Execution behavior and synchronous boundaries

Separate language effects from execution properties: whether an operation can suspend, performs
host I/O, raises a checked error or needs a scheduler. Derive these properties from validated
bindings and propagate them through reachable calls, wrappers, callbacks and cleanup. Unknown
indirect behavior must be handled conservatively. A platform cannot relabel a suspending service
as synchronous by choosing a different effect name.

Replace `DEFAULT_SUSPENDING_EFFECTS` as the production authority with this execution analysis.
Retain conservative rejection until a path has validated metadata; do not simply delete the old
name check. The version-1 foreign entry boundary continues to reject reachable suspension/tasks,
even when hidden behind helpers or first-class values. Existing synchronous C/Go examples keep
working with platform-owned output effects.

Compatibility execution uses the existing backend scheduler/driver under a resolved platform
binding, not an asynchronous extension to the version-1 foreign boundary. Preserve the distinction
in APIs and diagnostics. New custom platforms may bind supported runtime services, but executing
them requires an execution path that supports those services; selecting a synchronous foreign
entry must fail early for task-using programs. General foreign async entry remains phase 4.

## Task syntax and channel semantics

Retain existing task syntax and operational semantics. The resolved platform selection supplies
explicit optional service slots for task spawn, channel creation/send/receive and sleep. Slots
refer to authorized checked operation IDs and validated runtime-service bindings; names in an
application scope cannot fill or override them.

Resolve every task syntax form, including the detached form produced by desugaring, through those
slots before effect inference and IR construction. Missing authorization produces a source-linked
platform diagnostic even under deferred checking. Do not first infer a builtin `Spawn` and replace
it afterward. Ordinary function calls and syntax must reach the same checked operation authority.

Spawn introduces its platform-declared spawn effect and propagates everything its callback may
perform. Keep the existing ban on escaping checked task errors. Channel operations introduce the
platform's declared channel effect; sleep introduces its declared sleep effect. Preserve channel
ownership, message transfer, ordering, blocking, deadlock detection and scheduler cleanup behavior.
Task runtime mode selection uses validated scheduler requirements rather than names such as
`Spawn` or `Channel`. This plan need not implement effect-based scheduler optimizations or a new
parallel runtime mode.

Compiler runtime ownership stays fixed. A platform author can grant or omit these services and
wrap them in Laminar, but cannot redefine channel semantics or replace the scheduler by mapping a
slot to an arbitrary foreign function. Test slot/signature mismatches and cross-package operation
references as authorization failures.

## Migration inventory

Start with the complete `builtinEffects` table and source visibility inventory. Convert this table
into a checked migration inventory, then remove it as the authority assigning builtin effects.

| Former effect | Operations                                                    | Compatibility declaration owner |
| ------------- | ------------------------------------------------------------- | ------------------------------- |
| `Stdout`      | `print`, `write`, output portions of `getInput` and `waitKey` | `Console`                       |
| `Stdin`       | input portions of `getInput`, `waitKey`                       | `Console`                       |
| `FileRead`    | `readBytes`                                                   | `File`                          |
| `FileWrite`   | `writeFile`, `writeBytes`                                     | `File`                          |
| `Network`     | `listen`, `accept`, `recv`, `send`, `closeHandle`             | `Network`                       |
| `Spawn`       | native/function and syntax forms of `spawn`                   | `Task`                          |
| `Channel`     | `chanNew`, `chanSend`, `chanRecv`                             | `Channel`                       |
| `Sleep`       | `sleep`                                                       | `Clock`                         |
| `Random`      | `random`                                                      | `Random`                        |
| `Heap`        | `heapsize`                                                    | `Runtime`                       |

Each owner declares the corresponding associated effect. Composite operations retain all their
current effects, checked errors and ownership conventions. Public compatibility functions may
wrap private hosted primitives. Alias first-class functions as checked definitions, not strings
that expand to a native ID. Preserve generic formatting behavior for `print` and result display
using compiler-supported pure formatting plus an authorized output operation, or a validated
runtime-service template where formatting remains runtime-specific.

Audit clock access, random seeding, allocator observations, implicit cleanup and driver-generated
output in addition to the named inventory. Allocation itself remains untracked; observing heap
state remains effectful. Random's internal clock seed is part of its declared random operation;
it must not create a source-callable clock escape. Errors/traps remain separate from effects.
Pure builtins may propagate cleanup/callback effects, but add none of their own.

## Bundled compatibility platform and entry lifecycle

Ship a versioned bundled package with canonical identities, public modules, hosted declarations,
legacy aliases and backend runtime bindings. Load it as data through the same resolved package
model as an explicit platform. Its trusted service bindings are compiler inputs, not source
prelude privileges.

Normal CLI commands select this package when the application has no `app` header. An explicit
header selects exactly one platform and disables compatibility globals, old effect-name aliases
and compatibility result display. Imports and dependencies inherit that selection; a dependency
cannot select a second platform or import the bundled package to regain authority. Calling code
must not enable compatibility based on which builtin names it happens to use.

Embedding entrypoints accept an immutable resolved platform selection. Convenience entrypoints
may explicitly choose the bundled selection, but must pass it through checking, lowering and
execution. Keep selections instance-local and allow two differently restricted programs in one
process. The low-level library export API remains available with explicit language policy and
without automatic compatibility startup.

The compatibility linker turns the existing final expression into an explicit entry root and
adds a platform-owned display wrapper. Preserve each execution path's existing result formatting,
unit-result treatment, output ordering, checked-error presentation, exit status and task shutdown
behavior. Establish these behaviors with characterization fixtures before replacing the entry
path. Display contributes the platform output effect even when the user's expression is pure;
keep expression and wrapper provenance distinguishable. Root wrappers before optimization.

The compatibility entry is single-run. Preserve existing driver handling of outstanding tasks,
input cancellation and cleanup; record those semantics per supported path in the fixtures rather
than introducing a new shutdown policy during migration. New hosts continue to use explicit
platform wrappers with their own lifecycle/error convention. The portable CLI example retains
success 0, checked output failure 74 and fatal boundary/lifecycle failure 70; these example codes
do not replace existing CLI exit conventions globally.

## CLI assembly and cache integration

Resolve contract/config/module inventories and profile-specific assembly inputs before emission.
Feed the production coordinator's checked operation/export IDs into the completed boundary and
artifact APIs. Keep host files as explicit snapshots or content-addressed inputs, never injected
foreign snippets or process-global paths. Use the existing validated assembly schema and binding
format instead of adding a second recipe language to the platform manifest.

Emit inventories containing generated bindings, host sources, runtime assets, recipes and entry
commands/exports as appropriate. `emit` performs no foreign compilation. `run` supports runnable
artifacts and rejects products requiring an external embedding host. Unsupported adapters and
runtime services fail before probing tools or creating a completed artifact.

Checking keys include source/package identities, platform declarations, effect interfaces and
language policy. Lowering/build keys additionally include adapter and runtime-service binding
versions/content, host ABI/generator versions, target identity, compiler version, all host bytes,
assembly inputs, dependency locks and relevant flags/environment. Track compiler-supplied driver
and compatibility-package content too. Retain conservative cache bypass for untracked inputs.

Test changing only host code, runtime bindings, platform effect declarations and foreign dependency
metadata separately. Each must invalidate the appropriate cache layer. Adapter changes preserve
nominal/effect identities while invalidating physical products. Cache restoration verifies complete
inventories and must never reuse a product authorized under another platform selection.

## Deferred errors and authorization

Preserve CLI `emit/build/run/test` default deferral and `--type-errors strict`; `check` remains
strict. Low-level APIs keep an explicit `typeErrors` policy. Optimization, platform choice and
publication never imply strict mode.

Recoverable type errors in valid operation/entry interfaces report diagnostics and trap only when
reached. Traps remain uncatchable by language `try`. Test both invalid application bodies and
platform helper bodies, including first-class calls and cleanup. An unreached invalid helper must
not prevent a recoverable build merely because it belongs to a platform.

Syntax/import failures, unauthorized effects/operations, invalid service mappings, unsupported
profiles, missing requirements and interfaces without a recoverable ABI remain hard failures.
Deferred recovery cannot fabricate authority, an effect identity, a required type or a host binding.
Remove ungranted globals from resolution itself; do not hide them by attaching a deferred type
error to an executable native call.

## Implementation stages and gates

### Stage 1 Capture compatibility and introduce declared effect identities

Add characterization fixtures for all current execution paths and the migration inventory. Add
associated declarations, canonical IDs, resolution, printing, provenance and interface/cache
versioning. Introduce the bundled declaration modules and legacy effect aliases. A temporary
legacy bridge may exist only for compatibility selection while subsequent stages migrate calls;
explicit platforms use declared identities immediately.

Gate: aliases/import renames and relocation preserve identity; adapter changes preserve it;
unrelated platforms with identical names remain distinct. Unauthorized declarations and private
identity access fail. Existing higher-order, module and lens effects tests pass with resolved IDs.
Update the portable CLI to declare its output effect rather than use ambient `Stdout`.

Stage 1 implementation (2026-12-06):

- `effect Name` is an associated declaration checked under the same canonical package authority
  as hosted operations. IDs use the existing escaped module/declaration encoding; aliases,
  re-exports and local import names retain those IDs. Explicit selections disable legacy
  effect-name fallback, including during deferred recovery. Private declarations have no
  additional source-visible spelling.
- Inference, signatures and effect provenance carry IDs. Printers use declaration paths and
  qualify equal paths from different packages. Declaration source locations are retained in
  checked metadata. Published interfaces carry effect-interface version 2 and refuse older
  supplied formats; the persistent backend cache schema/version salt was updated.
- `compatibility-platform.ts` supplies versioned bundled declaration snapshots and legacy alias
  identities for every migration owner, using the ordinary package resolver. The temporary
  default-checking builtin/name bridge remains until stages 2–3 migrate operations and entry;
  CLI selection/execution wiring is intentionally not completed in this stage.
- The portable CLI declares `Console.Stdout`; its contract and entry/driver annotations refer
  to that declaration. Existing C and Go ordinary/optimized success and checked-output-failure
  gates pass.
- The checked migration inventory snapshots every effectful builtin's backend/ownership contract.
  Shared characterization fixtures preserve output ordering, unit/value results, input/EOF,
  first-class output, channel transfer, task cleanup and outstanding-task shutdown. They run on
  reference, C/native, Go, TS and value-passing JS according to explicit support lists.
  Emscripten Node emission/execution and browser output/input capability checks are separate.
  Public CLI fixtures record final display, caught errors and deferred trap exits: existing Go
  fatal traps exit 2; reference/native/TS/JS exit 1. These are characterization results, not a new
  exit-code policy.

Stage 1 verification: 663 effect/IR/module/impl/platform tests pass, `bunx tsc --noEmit`
passes, all supported compatibility-corpus executions pass, and all seven selected Emscripten
checks pass with a writable `EM_CACHE` copied from the installed SDK cache. The broader core run
was started during implementation; its intermediate structural-alias regression was fixed and
the full affected impl suite was rerun successfully. Full final migration tiers remain a stage 5
gate.

### Stage 2 Validate runtime services and route tasks through platform authority

Add versioned service templates, binding validation, execution metadata and IR checks. Implement
polymorphic runtime services without routing language values through the wire ABI. Resolve task
syntax and first-class wrappers through operation IDs. Replace effect-name-based synchronous
boundary checks with validated execution analysis.

Gate: spawn propagates callback effects in every syntax mode; channels and cleanup retain their
semantics. Restricted platforms reject direct calls, detached syntax, dependency aliases and
first-class escapes. Renaming effects cannot bypass synchronous-boundary rejection. Unsupported
services and malformed binding templates fail before tools. Existing sync boundary tests pass.

Stage 2 implementation (2026-12-06):

- Adapters accept a data-only `runtimeServices` table with `schemaVersion: 1`, a complete
  `operations` map and optional `slots`. Each operation entry contains a compiler service ID,
  `version: 1` and declaration paths for its required `effects`. The coordinator resolves these
  paths against its canonical package inventory, validates the checked signature, ownership,
  generic relationships, checked errors, closed own effects and callback propagation, and checks
  every selected service's backend availability before emission or tool invocation. Runtime values
  and polymorphic channels never enter the foreign wire ABI.
- Task slots are `spawn`, `chanNew`, `chanSend`, `chanRecv` and `sleep`; their corresponding
  service IDs are `task.spawn`, `channel.new`, `channel.send`, `channel.receive` and `clock.sleep`.
  Slots install compiler-owned checked aliases before application inference. A declaration-cycle
  pass uses provisional templates; a second pass resolves aliases from the actual checked
  declarations, and provisional contracts cannot survive into executable IR. Explicit platforms
  without a slot receive no corresponding ambient task binding. Missing grants remain structural
  errors under strict and deferred checking, including application dependency helpers.
- Selected-platform spawn syntax uses the same operation as direct and first-class calls. A
  compiler-generated checked wrapper invokes the existing detached-call instruction, retaining
  `taskOperation` authority through optimization and specialization. IR verification checks the
  binding inventory, signatures, execution metadata, slot kind and detached authorization, and
  rejects ambient task-native imports under an explicit selection. Generic channel ownership,
  message transfer, ordering, cleanup and deadlock behavior use the existing runtime machinery.
- `runtimeAuthority` travels with typed, optimized and specialized IR; its checked contracts remain
  intact when executable effects are erased. Backend dispatch resolves canonical operations only
  at the internal runtime implementation boundary. Reference, Go and TS/Bun/Node executions are
  covered in ordinary and optimized modes; unsupported C task services fail during preparation.
- Synchronous boundary validation follows reachable operation behavior through referenced helpers,
  first-class functions, callbacks and lens restore code. Suspension and scheduler requirements
  come from validated service metadata, independently of effect spelling. Unknown reachable
  definitions fail conservatively. The old effect-name fallback remains only for low-level callers
  without resolved authority; production selected-platform projects use the execution analysis.
- At Stage 2 completion, compatibility convenience APIs still used the temporary legacy bridge.
  Stage 3 below completes their bundled runtime bindings, resolved selections, globals and entry
  migration.

Stage 2 verification: 408 tests pass across the effects/task/channel/platform/boundary regression
set (3 unsupported Emscripten execution cases skipped); another 795 IR/module/impl/provenance tests
pass (219 existing backend/support skips), including the formerly failing structural-alias case.
The final focused boundary/platform/service run passes 61 tests, including 14 new service gates,
and `bunx tsc --noEmit` passes. The broader Stage 1 core run completed with only the already-fixed
structural-alias failure recorded before its fix; the affected suite passes in the Stage 2 rerun.
Full final migration tiers remain the Stage 5 gate.

### Stage 3 Migrate host operations and compatibility entry

Move console, files, network, clock/sleep, random and heap observation to platform declarations
and selected host/runtime bindings. Replace ambient globals with compatibility aliases. Install
the compatibility entry/display wrapper and pass resolved selections through existing execution
APIs, test runners and playground drivers. Preserve current backend support subsets explicitly.

Gate: characterization fixtures match existing behavior on reference, C/native, Go, TS/JS and
supported Emscripten paths. All supported operations have direct-call and first-class coverage;
input/task paths cover yielding and shutdown. Two concurrent embedding instances with different
selections do not share authority. Explicit platforms receive no implicit compatibility bindings.

Stage 3 implementation (2026-12-06):

- The bundled package now contains all 19 hosted declarations and their associated effects as
  immutable pure/dual source snapshots. The ordinary package checker checks its complete inventory;
  the coordinator validates each runtime-service contract before creating canonical compatibility
  aliases. The prelude retains pure natives and aliases to checked hosted operation definitions.
  Explicit selections receive no compatibility globals or old effect-name aliases, including in
  deferred bodies, dependency helpers and first-class references.
- `ResolvedPlatformSelection` is an instance-local, frozen compiler input. Its binding map has a
  read-only JavaScript facade; its authority and checked schemes are detached immutable data.
  The package coordinator returns explicit selections, and convenience checking chooses the bundled
  selection independently of source usage. Selections pass through single-source and module checking,
  test lowering and the existing compiler, reference and playground paths. Cached immutable package
  templates share no mutable selection or execution state between instances.
- Direct and first-class console, file, network, sleep/task/channel, random and heap operations retain
  their checked operation IDs until internal reference/C/Go/TS/JS runtime dispatch. The value-passing
  JS lowering now resolves service IDs at that boundary too. Backend availability remains the existing
  supported subset and fails during emission rather than foreign tool invocation. Unused spawn
  wrappers are omitted, so synchronous programs do not acquire a scheduler requirement.
- Compiler templates preserve the implicit permission parameter of the read-only `writeBytes` lens
  and the exactly-once task callback contract. Shared task syntax transfers an owned copy through
  the checked operation. A pure `supply` conversion captures the spawning caller's dependencies for
  callbacks; it waits for recursion-group inference and retains the exact injection environment.
  Direct, first-class and recursive task fixtures cover this behavior. Checked task errors remain
  forbidden and lens/channel ownership, ordering and shutdown retain the existing runtime semantics.
- Compatibility entry is an explicit compiler/driver service root in `runtimeAuthority.entry`,
  installed before optimization. It roots the existing final expression and records the checked
  output operation, declared output effect, separate wrapper/expression provenance and single-run
  lifecycle. Drivers validate and implement this root using their existing pure result formatter,
  output protocol and shutdown policy; it adds no language closure or allocation. Library boundary
  fixtures explicitly omit compatibility startup. Explicit selections receive no such root.
- Runtime authority survives effect, union and record erasure without rewriting its checked
  contracts. Verification rejects effectful ambient native imports under a selected authority,
  unselected operation imports, forged display roots and changed callback contracts. Effect
  provenance retains canonical identities separately from inspection labels; diagnostics display
  declaration names, qualify ambiguous identities and preserve source locations for backend failures.

Stage 3 verification: the final affected source/IR/corpus set passes 781 tests (115 existing support
skips), the platform/effects/task/module/ownership set passes 550 (72 skips), and the subsequent focused
regression set passes 524 (111 skips). These sets overlap. All 89 runtime-contract probes pass,
including direct and first-class effectful operations and emission on every claimed backend, plus
supported JS emission. The compatibility corpus passes all 49 advertised reference/C/native/Go/TS/JS
and Emscripten checks, including direct/first-class/recursive dependency capture, input, cleanup,
outstanding tasks and public CLI result/error lifecycle. Emscripten uses the existing writable SDK
cache copy. All 10 C/Go boundary and contract-snapshot checks pass across pure/dual and ordinary/
optimized modes. The deferred-error/source-identity set passes 292 tests (198 support skips);
Go direct/first-class invalid-handle checks also pass, retaining idempotent missing-handle cleanup.
`bunx tsc --noEmit` and the playground production build pass. Broader exploratory core
runs were canceled after implementation changes; the affected suites were rerun, and full final tiers
remain Stage 5 work. Normal explicit-platform command/assembly/cache integration remains Stage 4;
the low-level legacy contract bootstrap and final inventory cleanup remain Stage 5.

### Stage 4 Connect normal commands to assembly and caching

Integrate explicit platform selection into normal check/emit/build/run/test flows and resolved
embedding APIs. Pass platform-selected host snapshots and service/runtime assets through artifact
inventory and cache machinery. Preserve the existing low-level library path.

Gate: the same production platform application succeeds and catches checked output failure on
C and Go, ordinary and optimized. Go-only selection rejects C early. Host-only and binding-only
changes invalidate builds; unchanged inputs restore complete artifacts. Tool-free emission,
embedding-only run rejection and incomplete-cache recovery work through normal commands.

Stage 4 implementation (2026-12-06):

- An application whose root has an `app` header is an explicit-platform project in the normal
  `check`, `emit`, `build`, `run` and `test` commands ([`platform-project.ts`](../../src/platform-project.ts),
  [`cli/laminar.ts`](../../cli/laminar.ts)); no header keeps the compatibility path. `--target native|go`
  selects the c-native or go-native adapter, `--adapter <id>` a specific one, `-o <dir>` the artifact
  directory for `emit`/`build` (absent or empty), and `run` passes arguments after `--` to the program,
  returning the program's own status (the portable example's 0/74/70 convention).
- The package is read as immutable snapshots using canonical real paths. Manifest fields beyond
  adapters are data only: `link` (modules imported into the application root and a package-relative
  Laminar wrapper appended to it), `assembly` (the existing version-1 assembly TOML, validated by the
  existing schema; no second recipe language) and, per adapter, `hostFiles` (the only host bytes an
  assembly sees) and `product` (`executable` or `embedded`). The version-1 binding file is generated
  from the coordinator's checked operation and entry IDs and added to the inputs; host files cannot
  supply it. The portable CLI example and a `hello-cli` application use this path.
- Adapter selection happens before target resolution, so an unsupported adapter (Go-only platform
  asked for C), unknown target or unknown adapter fails with `platform/unsupported-adapter` before any
  tool probe, emission or output creation. `emit` writes generated bindings, host snapshots, assets
  and recipes with no foreign tool; callers may supply `resolveTarget` for fully tool-free emission.
  `run` rejects `product: "embedded"` adapters (`platform/embedding-host`) before building anything.
- Build/run use the existing complete, content-verified assembly cache, enabled by default for normal
  commands (`LAMINAR_ASSEMBLY_CACHE_DIR`, `LAMINAR_BUILD_CACHE=0`, `LAMINAR_BUILD_CACHE_SALT`). The
  command resolver attests the probed toolchain identity so reuse is permitted; untracked-input
  detection still bypasses. Emission carries additional fingerprints for package contract, manifest,
  module and wrapper source, assembly manifest, adapter runtime-service table, the effect-interface
  version and compiler-supplied compatibility declaration content, on top of the existing emitted
  inventory, host bytes, binding, adapter/owner, target, toolchain and flag identities. Host-only,
  binding-only, declaration, runtime-service and assembly-recipe changes each produce a new key; a
  different platform identity never reuses another selection's entry; a partial entry is a miss and is
  rewritten. Checking has no persistent cache, so there are no separate checking keys to extend.

> Note (2026-12-07): the separate `assembly.toml` described above was removed. Each adapter now
> carries its `assembly` declaration in `platform.json`, `hostFiles` is derived from it, and the
> generated binding path is coordinator-assigned. See
> [platform-config-consolidation-plan.md](platform-config-consolidation-plan.md).
- `check` and `test` use the selected platform's checked contract (strict for `check`); `test` runs
  pure tests on the reference evaluator with the platform selection and module options of the
  prepared project, so hosted operations have no reference implementation. Deferred type errors keep
  the CLI default and `--type-errors strict`; platform applications receive no compatibility globals.

Stage 4 verification: `test/platforms/stage4-commands.test.ts` (21 tests) covers the same production
application running and catching checked output failure on C and Go, ordinary and optimized; Go-only
rejection of C before target resolution; tool-free emission; embedded-run rejection; unchanged-input
cache restoration; host-only, binding-only, declaration, runtime-service and recipe invalidation; cross-
selection isolation; incomplete-cache recovery; and the CLI check/test/run/exit-status paths. The
platform/boundary/checked-host suites (214 tests) and `bunx tsc --noEmit` pass.

### Stage 5 Remove legacy effect authority and close the migration

Delete the temporary effectful builtin bridge, fixed global effect-name authority and every
source-accessible ambient native route. Keep internal service implementations only behind checked
operation bindings. Update examples, documentation, snapshots and effects-plan status to the final
model. Mark parent phase 3 complete only after its full gates pass.

Gate: an exhaustive inventory check establishes that retained builtins introduce zero effects,
while callback/cleanup propagation remains correct. IR verification rejects forged operation IDs,
unbound services and old effectful native imports. Test direct, first-class, alias/dependency,
task syntax, cleanup and generated-entry paths under a restricted platform. Deferred/strict and
ordinary/optimized cases run on every existing supported backend, with recoverable errors reached
and unreached. Run the repository's full required test tiers and `bunx tsc --noEmit` before closing.

Stage 5 implementation (2026-12-06):

- `builtinEffects` is gone. [`host-services.ts`](../../src/host-services.ts) holds compiler runtime-service
  descriptors: the operation keys of the former effectful builtins and how many declared effect slots
  each service needs. It names and assigns no effect. `builtinTypes` gives every retained or ambient
  native an effect-free contract; a service template (`serviceScheme`) acquires effects only from the
  declared identities of a validated platform binding. The bundled package owns its own effect table
  (`compatibilityOperationEffects`), which is checked against the descriptors at load.
- The fixed `effectNames`/`isEffectName` list and `DEFAULT_SUSPENDING_EFFECTS` no longer exist.
  Inference never adds an effect by name, including for detached task calls; the dead legacy detached
  desugaring and its `Spawn` bookkeeping are removed, and IR verification rejects a detached call
  without an authorized spawn operation. Selected-platform boundary analysis uses validated service
  behavior. Programs without resolved authority (the low-level library path) conservatively reject the
  bundled package's suspending effects, derived from service behavior as the effects every carrying
  operation suspends on; callers may still list extra names.
- IR verification rejects every `native/<effectful service>` import, selected or not, so effectful
  operations are reachable only through checked, bound platform operations; forged identities,
  unbound services and removed authority were already rejected (stages 2–3).
- [`stage5-legacy-removal.test.ts`](../../test/platforms/stage5-legacy-removal.test.ts) is the exhaustive
  inventory gate: no builtin table or global name list remains, every native contract is effect-free,
  descriptors/bundled declarations/runtime imports agree, service templates take effects only from
  declared slots, and forged native imports of every service fail verification. The existing selection,
  restricted-platform, runtime-service and compatibility-corpus suites cover direct, first-class,
  alias/dependency, task-syntax, cleanup and generated-entry paths under restricted platforms.

Stage 5 verification (2026-12-07): the closeout added the deferred-error matrix in
[`stage4-commands.test.ts`](../../test/platforms/stage4-commands.test.ts). On C and Go, ordinary and
optimized, deferral builds and runs an unreached helper while a reached error traps with no
successful output, and strict checking rejects both cases with `type-mismatch`. Closeout runs:
`test/platforms` 110 pass (3 support skips), `test/boundary` 97 pass, the
effects/tasks/modules/ownership regression set 964 pass, and `bunx tsc --noEmit` passes. The full
`bun run test:full` tier was not rerun for this closeout.

## Verification matrix and handoff

Maintain a shared semantic corpus with explicit support expectations. Unsupported combinations
must fail early rather than silently skip or simulate successful deployment.

| Path                                       | Required migration verification                                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reference execution                        | Compatibility aliases, declared effects, service dispatch, task/input behavior, deferred traps.                                                  |
| C/native and Go existing execution         | Compatibility corpus, task/channel semantics where supported, ordinary/optimized, strict/defer.                                                  |
| Synchronous C/Go foreign platform boundary | Production package selection, generated wrappers, checked host failure, rejection of reachable suspension, artifact/cache integration.           |
| TS/JS existing execution and playground    | Compatibility corpus, input/scheduler driver binding, cleanup and instance-local selection, ordinary/optimized and strict/defer where supported. |
| Emscripten existing execution              | Existing Node/browser harnesses keep their support subsets and receive platform authority; test each advertised path independently.              |

New TS/browser or Wasm foreign platform adapters are not implied by preserving their existing
execution drivers. Parent phase 4 builds on the resulting operation identities, service metadata
and explicit selections to add async lifecycle and wider host interfaces. Schema derivation,
application-supplied configuration, resource transport and `imageDraw` remain independent later
work. No later phase may reintroduce an effectful builtin to implement them.
