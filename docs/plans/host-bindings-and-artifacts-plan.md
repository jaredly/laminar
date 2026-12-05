# Plan: host bindings and artifacts

Status: proposed (2026-12-05). Extracted from the
[platforms plan](platforms-plan.md#plan-breakdown-before-implementation). This plan keeps both
directions of the host boundary together: hosted implementations called by Laminar and generated
Laminar wrappers called by foreign hosts. The first slice supports the parent's phase 1; assembly,
async drivers and resource borrowing extend it in phases 3–5. Names and schemas below are proposed
implementation interfaces, not features available today.

## Goal and boundaries

Compile one checked platform contract into backend-specific bindings and assemble its host inputs
into an explicitly described product. Switching adapters preserves Laminar types, effects,
ownership, checked errors and observable behavior, while permitting different calling conventions,
startup code and output packaging.

Effects tracking is a prerequisite for platform integration. The parent plan owns application and
platform headers, package resolution/privacy, required-name matching, application type substitution,
hosted authorization and adapter selection. This plan consumes their checked results. The later
platform effects/runtime migration plan owns removal of ambient effectful builtins and compatibility
platform policy; the bindings must support that migration without adding another primitive authority.

[Schema derivation](derive-schema-plan.md) owns descriptors, checked construction and canonical
external encodings. This plan transports those validated values, generates host-facing entry glue
and manages memory and resource lifetimes. The later `imageDraw` integration owns drawing semantics,
CLI parsing, forms and presentation. Remote package distribution, arbitrary build scripts,
replaceable allocators/schedulers, general foreign reflection and unrestricted pointer APIs are
outside this plan.

## Existing foundations

| Current implementation | Integration needed |
| --- | --- |
| [`compiler-core.ts`](../../src/compiler-core.ts), `HostExport` and `compileLibrary` | Today library exports use the C ABI and reject escaping throws, unresolved dependencies and some linear closure results. Generate checked platform wrappers and explicit roots; do not assume the existing export path supplies a platform ABI. Preserve low-level library compilation independently. |
| [`runtime-imports.ts`](../../src/runtime-imports.ts) and [`native-semantics.ts`](../../src/native-semantics.ts) | Reuse signature, ownership and operation-semantics concepts. Carry checked platform operation identities through IR instead of admitting arbitrary globally named native functions. |
| [`backend/target.ts`](../../src/backend/target.ts) | Resolve compiler-defined profiles to `TargetConfig`; retain `targetKey` as the physical specialization identity. |
| [`backends/ts/lower.ts`](../../src/backends/ts/lower.ts) | Library mode currently rejects tasks and JavaScript emission. Implement a driver/export protocol before advertising async JS embedding. |
| [`backends/ts/runtime.ts`](../../src/backends/ts/runtime.ts) and [`useCompiledProgram.ts`](../../web/useCompiledProgram.ts) | Existing suspension and playground driving provide a prototype, not a complete host completion/lifecycle contract. |
| [`build.ts`](../../src/build.ts) | `buildCompiled` currently returns a command, arguments and directory for generated programs. Introduce an inventory for products with multiple files and embedding-only exports. |
| [`build-cache.ts`](../../src/build-cache.ts) | Current inputs cover generated source, target, compiler, flags and environment; Wasm companions and extra inputs can bypass caching. Track complete host inputs and output sets before enabling reuse. |

## Checked boundary model

Create a backend-neutral boundary description after contract checking and requirement substitution,
before optimization or backend lowering. It contains:

- The canonical platform/package identity and contract fingerprint.
- Every authorized hosted operation's definition identity, checked signature, effects, ownership
  and checked-error row. Its stable operation ID derives from package/module/definition identity,
  never a foreign symbol, display name or adapter path.
- Every explicitly exported platform wrapper, its concrete checked signature and reachability root.
- The selected profile, resolved target, adapter identity, ABI version and validated binding map.
- Per-operation completion metadata and compiler-supported marshalling/resource conventions.

The hosted declaration remains the typing authority. Binding metadata selects an implementation;
it cannot rewrite types, erase effects, permit escaping borrows or add undeclared errors. Generated
stubs for first-class hosted function values use the same identity and semantics as direct calls.
Optimization must preserve host I/O, throwing and suspension behavior.

Keep three entry boundaries distinct. The application supplies required names such as `main`.
An ordinary checked Laminar platform wrapper calls those requirements, supplies dependencies and
handles or translates language errors. Foreign C/Go startup or a JS entry module calls generated
bindings for that wrapper. Export mappings do not rename application requirements and do not
create a platform-to-application source import cycle.

Root every selected wrapper and callback before optimization. Check the entire adapter operation
set for completeness even if the application reaches only a subset; dead-code elimination may
remove unused implementations afterward. Missing/duplicate operations, unknown wrapper names,
foreign symbol collisions and incompatible ABI versions fail before invoking foreign tools.

## Binding declarations and ABI versions

Use a versioned binding file referenced by each profile's manifest section. Keep two separate maps:
`hosted` maps checked hosted operation IDs to foreign implementations; `exports` maps checked
platform wrapper identities to foreign names. Resolve author-facing qualified names through the
checked platform environment, then store canonical identities in the resolved representation.
Both maps include source locations for diagnostics. Exact serialized field spellings are settled
in stage 1 alongside generated C and Go fixtures.

Reject unknown fields and unsupported signature shapes rather than generating permissive casts.
Validate symbol syntax and reserved/generated-name collisions per backend. Generate foreign
declarations from the checked signature; foreign source must compile against those declarations.
Portable validation verifies maps and supported conventions without a C/Go toolchain. Compiling
and linking the host is a separate validation stage and cannot prove that trusted foreign code
honors ownership or semantic promises.

Version the manifest schema, boundary ABI and generated binding format explicitly. Check supported
versions before lowering. A profile's ABI fingerprint includes canonical contract signatures,
conversions, ownership/error/completion conventions, generator version and relevant target layout.
It must change when any generated calling convention changes. Do not equate platform version,
`targetKey` and host ABI version. Prebuilt objects require matching ABI, target and toolchain
compatibility metadata; defer them until source assembly is demonstrated.

## Transferable values, ownership and errors

Start with closed, concrete signatures over unit, Bool, U8, U32, Int/U64, Float, String and byte
sequences. Use Laminar scalar widths: Int/U64 are 64-bit and Float is binary64. Specify conversions
and failure behavior in one shared fixture corpus, including overflow, signed zero, Unicode,
embedded NULs and empty bytes. Unsupported records, functions, generics, pointers and lenses receive
declaration diagnostics in the first slice. Selected entry wrappers must discharge `needs` and
close type parameters before crossing the boundary.

Copy strings and bytes first. The generated facade owns conversion temporaries, their cleanup and
transfer to/from runtime values. Foreign hosts never release a Laminar allocation with a foreign
allocator. C buffers carry explicit lengths; generated release functions reclaim facade-owned
results. Borrowed input views are valid only for the duration of the synchronous call. Validate
UTF-8 at byte-oriented boundaries; never rely on NUL termination or platform text encodings.
Go/JS facades convert native strings and buffers without exposing compiler value layouts. Freeze
the exact malformed-text policy in stage 1 and test both directions.

Generate an explicit success/declared-error/fatal outcome protocol. Declared host failures become
the signature's ordinary checked errors, with generated payload conversions. A wrapper can catch
application errors and choose a narrower foreign-facing result. Unexpected host exceptions,
panics, ABI violations and deferred-type-error traps remain distinct fatal outcomes; they cannot
be caught as a declared language error. C must not unwind across foreign frames; Go/JS adapters
contain foreign failures at their generated boundary. Document fatal reporting and instance
usability rather than promising recovery after arbitrary host memory corruption.

Ensure converted inputs/results and error payloads are released exactly once on every supported
path. Keep duplication, lens restoration and language unwinding compiler-owned. No general
foreign-retained closure or lens ABI is introduced. A suspending call cannot retain a temporary
borrow: it needs owned data or a separately supported pinning convention.

## Per-backend generation

| Adapter family | Generated interface and host responsibility |
| --- | --- |
| C/native | Header and implementation stubs with fixed-width scalars, length-bearing buffers, outcomes and release functions. Host source supplies C `main`, includes the generated header and calls exported wrappers. Internal runtime structs stay private. |
| Go/native | Generated Go facade/types and checked operation hooks in a documented package layout. Host supplies Go `main`. Use Go calls and allocation; ordinary Go hosts require no cgo. |
| TypeScript/Node or browser | Generated module imports, runtime conversion checks, declarations and explicit instance/driver exports. Preserve exact 64-bit values internally; public schema data follows the schema encoding contract. A JS type annotation alone never validates input. |
| C/Emscripten Node or browser | Generate C bindings plus JS glue, memory copying and exported-symbol configuration. Inventory the Wasm and companion modules/assets together. A browser wrapper accepts supported JS values and handles; raw Wasm exports do not accept arbitrary objects. |
| Reference | Explicit evaluator bindings keyed by the same operation IDs. Mark simulations as simulations and require real-adapter conformance separately. No arbitrary foreign host execution is implied. |

Native C support does not establish Emscripten support; Emscripten Node does not establish browser
support. Profiles declare each environment independently. The backend owns representation and
scheduler mechanics; the platform owns public behavior, startup and presentation policy.

## Profile manifests and assembly

Use compiler-defined profiles, initially `c-native` and `go-native`, followed by explicit TS and
Wasm environments. A profile fixes the backend/runtime/toolchain family and resolves to
`TargetConfig`. It defines permitted artifact kinds and build fields. `output` chooses a kind
within that profile, never another execution environment. Omit it when only one kind exists.

Follow the parent's manifest structure: `[platform]` references the semantic contract;
`[targets.c-native]` provides C `sources` and a binding file; `[targets.go-native]` provides a
Go `module` root and bindings; JS/TS profiles provide an entry module; Wasm profiles supply C
inputs and JS glue. Native executables use foreign conventional startup. Browser modules expose
their documented embedding API. There is no ambiguous `entry = Driver.run` field.

Begin with declarative source recipes. Track headers and transitive source inputs, pinned Go
module metadata, explicit JS dependencies, assets and build-affecting options. Validate profile
fields, allowed kinds, paths and dependency declarations before assembly. Consume canonical
package roots from the package resolver, including in-memory projects; loading files/network stays
outside compiler core. Reject escaping inputs and output-path collisions. Do not add arbitrary
shell-command hooks. Foreign tools receive structured argument arrays and run in a controlled
staging directory.

Separate pure generation from tool invocation:

1. Check contract and resolve the adapter using caller-supplied package data.
2. Validate the boundary and generate Laminar code, bindings and a declarative assembly recipe.
3. Stage declared host inputs and invoke only the selected profile's tools.
4. Verify the output inventory and publish the completed artifact description.

`emit` completes generation without invoking foreign tools. `build` assembles the selected product.
`run` consumes only artifacts with a supported execution descriptor and rejects embedding-only
browser/library products with a useful diagnostic. It must not guess a command from a filename.
Tool failures identify the profile, failing stage and retained build directory. A failed assembly
must not publish a partial output as a successful artifact.

### Artifact description

Replace the single-executable assumption with a versioned description containing:

- Profile, artifact kind, target, platform/adapter identities and ABI fingerprint.
- An inventory of generated/host files and required assets, with relative paths, roles and hashes.
- Either an execution descriptor (command, arguments and working directory), an embedding
  descriptor (entry module, exports and initialization/completion contract), or library metadata.
- Foreign dependency/toolchain requirements and the distinction between emitted source and a
  completed build.

Output references must resolve within the artifact root; runtime executables such as Node are
declared external requirements. Copying a completed browser bundle or restoring a cache entry must
retain every required companion file. Preserve the low-level library export path without forcing
application-platform selection; adapt legacy build callers deliberately to the new inventory.

### Cache correctness

Keep checking and assembly caches separate. Shared checking depends on the source graph, canonical
package identities, platform contract and language policy. Lowering and builds additionally depend
on adapter/binding content, ABI/generator versions, `targetKey`, compiler version, host source and
transitive includes, dependency locks, assets, toolchain identity, flags and relevant environment.
Schema shape, metadata, generated codecs and owner conversion bodies also invalidate dependent
products even when the foreign host template is unchanged.

Content-hash declared inputs rather than trusting version strings or modification times. If a
foreign tool can read inputs that are not tracked, conservatively bypass the cache. Keep existing
Wasm/extra-input bypasses until complete tracking and multi-file restoration are tested. A cache
entry restores and verifies the entire inventory atomically; absent or corrupt companions cause a
miss. Runtime-only arguments do not invalidate compilation unless explicitly embedded in output.

## Completion, lifecycle and resources

The first CLI instance initializes once, invokes one synchronous entry, releases converted values
and shuts down. Reject nested host re-entry and concurrent callbacks explicitly. Foreign startup
owns exit/reporting policy; it does not replace language task or ownership semantics.

Before async operations ship, specify an instance-scoped completion protocol. Each pending operation
has a token, owned inputs and exactly one terminal success/failure. Reject duplicate, stale,
cross-instance and post-shutdown completions. A driver resumes the existing backend scheduler;
it does not expose a second scheduler model. A sync versus suspending implementation may vary by
profile without changing the checked language signature or effects. Preserve the current TS
suspension strategy; [async coloring](effects-ts-coloring-plan.md) is a later optimization.

Define shutdown with outstanding tasks, cleanup ordering and terminal result delivery. Cancellation
must either have a checked protocol or be explicitly unsupported; abandoning a promise must not
silently abandon owned runtime values. Keep re-entry/concurrent callbacks rejected until separate
ownership and scheduling contracts are demonstrated.

Add opaque resources only with explicit creation, use, release and instance ownership rules. Use
validated handles with stale-use detection rather than publishing raw addresses. Platform/runtime
glue must prevent use after release, cross-instance use and duplicate release. Opacity alone is
insufficient, and trusted foreign code still has obligations the compiler cannot enforce.

For `imageDraw`, a checked wrapper establishes an owned Canvas, lends `~Canvas` only during the
synchronous application call, then presents/releases it on success or cleans up on failure. The
host cannot retain that borrow or resume it later. Generated aggregate configuration conversions
consume the schema plan's validated representations, never unchecked POJOs or raw Wasm aggregates.
Repeated sequential drawing gets a fresh bounded borrow and explicit per-call state. Async drawing,
foreign-retained closures and concurrent entry remain later extensions.

## Diagnostics and deferred errors

Report source-linked boundary diagnostics for unsupported shapes, incomplete maps, invalid symbols,
ABI/profile mismatches and unavailable resources/completion conventions. Distinguish portable
validation failures from missing toolchains, foreign compilation errors and runtime host faults.
Pure `check` must not invoke foreign tools; target-aware checks validate declared adapter support.

Preserve the parent's policy on every backend: build/emit/run/test permit recoverable deferred type
errors in ordinary and optimized builds, including published artifacts; `--type-errors strict`
rejects them and `check` remains strict. Generated bindings need a recoverable valid interface.
Missing required names, unavailable schema capabilities or signatures with no executable ABI fail
rather than inventing representations. Reaching deferred invalid code traps, with boundary cleanup
where the runtime supports it, and never becomes an ordinary checked host failure.

## Delivery stages and acceptance gates

### 1. Prove a synchronous C/Go boundary (parent phase 1)

Freeze the initial transferable subset, copied-data rules, outcome format, binding-file schema and
ABI version. Implement one local CLI contract with output and one checked host failure, generated
entry roots and two hosts. Record exact generated C/Go interfaces as reviewable fixtures. Use the
completed effect metadata from the first prototype.

Gate: identical application source and nominal interfaces run on C/native and Go, including direct
and first-class hosted calls, declared failure and cleanup. Host-only wrappers survive optimization.
Unsupported signatures fail before tool invocation. A Go-only variant rejects native selection
early. The prototype explicitly handles current `compileLibrary` restrictions.

### 2. Validate resolved bindings and assemble products (parent phases 2–3)

Connect checked package/contract identities and adapter selection from the core platform work.
Implement profile validation, declarative source recipes, artifact inventories and complete cache
inputs. Connect the compatibility platform once its policy is defined by the migration work.

Gate: in-memory contract/binding checks need no foreign tools. Missing operations fail even when
unused. Duplicate exports, invalid paths, wrong profiles and ABI mismatches have useful diagnostics.
Host source/header, lockfile and ABI changes invalidate builds. Restoring an artifact preserves its
inventory; missing companions miss the cache. `emit` invokes no foreign compiler, and `run` rejects
embedding-only products. Existing low-level library exports remain usable.

### 3. Add drivers and wider environments (parent phase 4)

Implement instance-scoped completion/shutdown and TS library/JS support, then Emscripten Node and
browser profiles separately. Add explicit reference bindings or labeled simulations as useful.

Gate: each advertised adapter passes the shared scalar/string/byte/error corpus on real hosts.
Async tests cover yielding, completion failure, duplicate/stale completion, outstanding-task shutdown
and input ownership. Re-entry is rejected. Browser artifacts contain all JS/Wasm/assets and initialize
through their documented API. Do not claim deployment conformance from evaluator tests alone.

### 4. Add schema transport and bounded resources (parent phase 5)

Integrate application type substitution and owner-authorized schemas. Generate aggregate transport
and JS-facing conversion glue. Implement checked Canvas borrowing and sequential entry; hand the
products to the separate `imageDraw` integration project.

Gate: one Config and application produce C/Go native CLIs, a Wasm/JS drawing bundle and a TS browser
form/canvas module. Compare canonical validation outcomes and deterministic pixel buffers. Exercise
malformed objects, integer precision, changed dimensions/configuration, host failures, stale handles
and repeated cleanup. Config/schema/conversion changes invalidate every dependent product.

### 5. Extend only against demonstrated lifecycle needs (parent phase 6)

Specify longer-lived resources, callbacks and concurrency before enabling them. Validate a Go-only
HTTP host without requiring every backend to support it. Add prebuilt inputs/distribution through
their own compatibility and dependency work.

Gate: adding an operation with already supported data shapes needs declarations and host
implementations, with no new compiler builtin. New transferable shapes or runtime instruction
semantics remain explicit compiler work.

Across stages, run boundary conformance in ordinary and optimized builds and applicable pure/dual
ownership modes. Test recoverable deferred failures and strict rejection on every advertised backend.
Use C sanitizers and repeated instance/resource tests where supported to verify cleanup. Broader
platform acceptance gates remain in the parent plan; this extraction does not weaken them.
