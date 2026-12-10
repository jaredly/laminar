# Plan: host bindings and artifacts

Status: done (2026-12-05); all four implementation gates completed and verified. Extracted from the
[platforms plan](../plans/platforms-plan.md#plan-breakdown-before-implementation) as a bounded prerequisite:
implement synchronous C/Go host bindings and artifact assembly, then hand the completed machinery
to the parent for platform integration. Names and schemas below are proposed implementation
interfaces, not features available today. The contracts below are the selected design for this
project; implementation stages implement and verify them rather than reopening them.

## Goal and completion boundary

Given checked Laminar functions, explicit hosted-operation descriptions and a selected C/native
or Go/native assembly specification, generate both directions of the foreign boundary and build a
fully inventoried product. This project is complete when the same fixture program runs through
both backends, including checked host failure, cleanup, emission, assembly and cache restoration.
It does not wait for platform headers, package imports or a platform-selected application to exist.

The implementation sequence in this document can be completed in order without alternating with
parent phases. The parent subsequently connects its checked platform contracts and adapter
selection to the input API defined here. Its end-to-end platform acceptance gates remain separate.

## Dependencies, inputs and handoff

Effects tracking is the semantic prerequisite: reuse checked effects and ownership/error metadata.
Verify that this information is available before implementing effectful boundary lowering. No
platform grammar, package resolver, requirement matcher or compatibility platform is required to
start or finish this project.

Implement a compiler-internal input API with these inputs:

- A checked program and explicit concrete wrapper definition IDs to export. Wrappers discharge
  dependencies and type parameters through ordinary checked Laminar code.
- A complete operation table: opaque owner/definition IDs, checked signatures, effects, ownership,
  error rows and source locations. Production callers must supply authorized declarations.
- A selected profile and resolved `TargetConfig`, foreign binding maps, ABI version, and explicit
  host input files/dependency metadata supplied by the caller.
- A compiler policy, including deferred type errors, and an output/staging destination for assembly.

Use a narrow internal fixture builder to supply those inputs in tests. It checks fixture programs
through the existing checker, associates test operations with checked signatures, and supplies
stable fixture identities and in-memory host files. It does not parse proposed platform syntax,
pretend to enforce package authority, or expose arbitrary native registration to Laminar source.
The fixture builder and later production path feed the same validator, generators and assembler;
there must be no second fixture-only lowering implementation.

Deliver a validated boundary representation, generated C/Go interfaces and code, declarative
assembly recipes, versioned artifact inventories, complete cache handling and a shared conformance
corpus. Document the input API with one fixture per backend and a mapping from each input to its
future producer in the parent. Platform integration replaces the fixture builder, not the machinery.

The parent owns application/platform headers, package privacy and identities, required-name matching,
application type substitution, hosted authorization and adapter selection. It must establish those
properties before calling this API. This API validates structural consistency, supported signatures
and target compatibility; it cannot confer source-level authority.

Async drivers, TS/JS and Emscripten bindings, reference execution adapters, schema-directed
transport, opaque resources, repeated entry and borrowing remain follow-up work in parent phases
4–6. [Schema derivation](derive-schema-plan.md) remains independent. Remote distribution, prebuilt
foreign objects, arbitrary build scripts and allocator/scheduler replacement are also outside the
completion boundary. Artifact inventories should accommodate later products without claiming those
products are implemented here.

### Compiler API

Use three entrypoints, with no implicit adapter selection:

```typescript
validateBoundary(program: CheckedProgram, spec: BoundarySpec): Validation<ValidatedBoundary>
emitBoundary(boundary: ValidatedBoundary, options: EmitOptions): EmittedBoundary
assembleArtifact(emitted: EmittedBoundary, options: BuildOptions): CompletedArtifact
```

These are new API contracts; use existing compiler types for checked programs, IDs, types, target
configuration and diagnostics rather than duplicate semantic models. `Validation<T>` is a tagged
success-with-value or failure-with-diagnostics result. `BoundarySpec` contains operation/export
IDs, binding maps, selected profile/target, ABI version, assembly inputs and language policy.
`ValidatedBoundary` is constructible only through validation and retains the checked program,
resolved roots, complete operation table, checked wire-type graph and assembly specification.
`EmitOptions` contains optimization options and explicit additional generated-input fingerprints.
`EmittedBoundary` contains generated files, their inventory and a declarative recipe; it contains
no output directory or process handles. `BuildOptions` supplies the destination, toolchain resolver,
input materializer, build environment and cache policy. `CompletedArtifact` has a completed inventory
and artifact root. Expected build/tool failures produce structured diagnostics with retained staging
paths; they do not fabricate completed artifacts.

Validation and emission are synchronous, deterministic and free of filesystem, network or subprocess
access. Callers supply host files as relative paths and bytes, or content-addressed references whose
bytes are available during materialization. Assembly alone performs I/O. Validate that the supplied
target belongs to the selected profile; emission cannot override it.

The fixture builder supplies synthetic module interfaces containing typed operation declarations to
the existing checker. Resolve references to definition IDs and lower those operations to dedicated
host-call IR carrying those IDs. The same nodes handle direct calls and generated first-class stubs.
Reject mismatches between the checked declarations and supplied operation table. Do not create an
unchecked source placeholder that can accidentally execute as an ordinary function body.

## Existing foundations

| Current implementation | Integration needed |
| --- | --- |
| [`compiler-core.ts`](../../src/compiler-core.ts), `HostExport` and `compileLibrary` | Today library exports use the C ABI and reject escaping throws, unresolved dependencies and some linear closure results. Generate checked platform wrappers and explicit roots; do not assume the existing export path supplies a platform ABI. Preserve low-level library compilation independently. |
| [`runtime-imports.ts`](../../src/runtime-imports.ts) and [`native-semantics.ts`](../../src/native-semantics.ts) | Reuse signature, ownership and operation-semantics concepts. Carry checked platform operation identities through IR instead of admitting arbitrary globally named native functions. |
| [`backend/target.ts`](../../src/backend/target.ts) | Resolve compiler-defined profiles to `TargetConfig`; retain `targetKey` as the physical specialization identity. |
| [`build.ts`](../../src/build.ts) | `buildCompiled` currently returns a command, arguments and directory for generated programs. Introduce an inventory for products with multiple files and embedding-only exports. |
| [`build-cache.ts`](../../src/build-cache.ts) | Current inputs cover generated source, target, compiler, flags and environment; Wasm companions and extra inputs can bypass caching. Track complete host inputs and output sets before enabling reuse. |

## Checked boundary model

Create a backend-neutral boundary description from the input API before optimization or backend
lowering. The fixture builder supplies it now; the parent supplies it after contract checking and
requirement substitution later. It contains:

- Opaque owner/definition identities and a signature fingerprint. Fixture identities are stable
  test values; production identities later come from canonical packages and checked definitions.
- Every supplied hosted operation's definition identity, checked signature, effects, ownership
  and checked-error row. Its stable operation ID derives from package/module/definition identity,
  never a foreign symbol, display name or adapter path.
- Every explicitly exported platform wrapper, its concrete checked signature and reachability root.
- The selected profile, resolved target, adapter identity, ABI version and validated binding map.
- An explicit synchronous completion convention and the supported marshalling rules. Reject
  suspending signatures and resource/lens conventions in this version.

The hosted declaration remains the typing authority. Binding metadata selects an implementation;
it cannot rewrite types, erase effects, permit escaping borrows or add undeclared errors. Generated
stubs for first-class hosted function values use the same identity and semantics as direct calls.
Optimization must preserve host I/O, throwing and suspension behavior.

Keep three entry boundaries distinct. The application supplies required names such as `main`.
An ordinary checked Laminar platform wrapper calls those requirements, supplies dependencies and
handles or translates language errors. Foreign C/Go startup calls generated
bindings for that wrapper. Export mappings do not rename application requirements and do not
create a platform-to-application source import cycle.

Root every selected wrapper before optimization. Check the entire adapter operation
set for completeness even if the application reaches only a subset; dead-code elimination may
remove unused implementations afterward. Missing/duplicate operations, unknown wrapper names,
foreign symbol collisions and incompatible ABI versions fail before invoking foreign tools.

## Binding declarations and ABI versions

Use a versioned binding file referenced by each profile's manifest section. Keep two separate maps:
`hosted` maps checked hosted operation IDs to foreign implementations; `exports` maps checked
wrapper identities to foreign names. The internal API accepts resolved identities. Production name
resolution belongs to the parent; fixtures reference their checked definition IDs directly. Both
maps include source locations for diagnostics. Use JSON with these exact version-1 fields:

```json
{
  "schemaVersion": 1,
  "abiVersion": 1,
  "hosted": [{"operation": "fixture:cli/Console.line", "symbol": "host_line"}],
  "exports": [{"definition": "fixture:cli/Driver.run", "symbol": "app_run"}]
}
```

`operation` and `definition` are resolved identity references supplied by the caller; the parent
may resolve author-facing qualified names to these references before validation. Arrays are
required, including when empty. Reject duplicate identities, duplicate foreign names, unknown
identities, unknown fields and unsupported versions. Each hosted operation has exactly one map
entry; each selected wrapper has exactly one export entry. Bindings cannot supply signatures.
For C, symbols must match `[A-Za-z][A-Za-z0-9_]*`, excluding C11 keywords and the reserved `lm_`
prefix. For Go, use ASCII exported identifiers matching `[A-Z][A-Za-z0-9_]*`, excluding generated
API names (`Host`, `Instance`, `New`, `Destroy`, `Outcome`, `Status`, `Fatal`, `EntryArgs`) and the
`Lm` prefix. The example is a C map; its Go counterpart uses `Line` and `Run`.

Generate internal names using `lm_` in C and `Lm` in Go plus full SHA-256 type/definition
fingerprints. Record field names are `f_` followed by lowercase UTF-8 hex in C and `F_` plus that
hex in Go. This encoding is injective, avoids keywords and handles non-ASCII source names.
Emit source-name comments and a field-name map for host authors. Foreign names explicitly selected
in bindings stay readable and are not rewritten silently.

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

## Transferable values, records, ownership and errors

All boundary signatures must be closed and concrete. Wrappers discharge `needs` and type parameters
before export. First-class hosted operations may be used within Laminar, but function values do not
cross the foreign boundary. Use this complete initial transfer subset in both directions:

| Laminar value | C / Go facade and validation |
| --- | --- |
| Unit | No payload; a nested unit field uses a zero-valued byte placeholder in C and `struct{}` in Go. |
| Bool | `uint8_t` accepting only 0 or 1 / `bool`. |
| U8, U32, Int, U64 | `uint8_t`, `uint32_t`, `int64_t`, `uint64_t` / matching Go fixed-width types. Reject conversion overflow; never truncate at the boundary. |
| Float | C `double` / Go `float64`, requiring IEEE binary64. Preserve signed zero, infinities and NaN semantics; no NaN payload-bit preservation promise. Schema codecs may independently require finite values. |
| String | Length-bearing UTF-8 view / Go `string`. Reject malformed UTF-8 in either direction as a fatal boundary failure. Embedded NULs are valid; do not normalize Unicode. |
| `Vector(U8)` | Byte view / `[]byte`; this is the designated byte-sequence shape. Other collection element types are unsupported. |
| Closed record | Generated C/Go struct whose fields recursively use this table. Convert field by field; never cast or memcpy a Laminar aggregate into its foreign representation. |

### Record eligibility and identity

Support empty, nested and non-recursive closed records in arguments, results and checked-error
payloads from the first implementation. Preserve the checked record field sequence in the generated
wire-type graph; use that same sequence for struct generation, conversion and fingerprints on both
backends. Empty C records use a single reserved byte that is initialized to zero and carries no
language data. Reject open rows, recursive shapes, lenses, pointers, function fields, unsupported
collections and unresolved parameters with a field-qualified diagnostic.

A transparent nominal record gets a distinct generated foreign type keyed by canonical nominal
identity plus its shape; aliases preserve the target identity. Structural records share generated
types only when their canonical checked wire shapes, including ordered field names, are identical.
Generated constructors preserve nominal identity internally. Foreign structs are transfer values,
not Laminar object layouts. A platform-private type is exportable only when the caller has authority
to expose its representation; production callers establish that through normal module visibility.

Opaque values never become transferable just because the compiler knows their backing record.
Use an owner-authored checked wrapper to convert an opaque value to a supported public wire record
and validate/reconstruct it on input. The exported wrapper's signature mentions the wire record,
not the opaque type. No new automatic opaque conversion clause is introduced here. This project
requires no `derive schema`, runtime descriptor or configuration validation; schema-directed
construction remains a later producer of ordinary checked wrappers.

### Copies and producer-owned outputs

Inputs are borrowed only for the synchronous call. Before entering Laminar, generated glue copies
foreign strings/bytes recursively into runtime-owned values. Before calling a host operation, it
copies runtime strings/bytes recursively into temporary facade buffers. Hosts may inspect input
views but may not retain, mutate or release them. Go glue copies byte slices, and validates strings,
at each transfer. There is no zero-copy or buffer-retention option.

C views use `const uint8_t *data` and `uint64_t length`. NULL is valid only for zero length. Check
length representability, multiplication/addition overflow and allocation limits before conversion.
Valid pointers and truthful lengths remain obligations of trusted C code; the facade is not a
memory sandbox.

Variable-sized C outputs belong to their producer. Each outcome carries one owner token covering
all nested string/byte fields of its active payload:

```c
typedef struct { const uint8_t *data; uint64_t length; } lm_view;
typedef struct {
    void *context;
    void (*release)(void *context);
} lm_owner;
```

The consumer copies the active payload, then calls `release(context)` exactly once if non-NULL,
including on conversion failure. The callback releases the entire output tree and may not re-enter
the instance. A NULL callback means the producer guarantees the views remain valid through immediate
conversion; static/literal storage is permitted. Input owners are never transferred. Generated
Laminar exports use facade-owned storage and generated release callbacks, so hosts never free runtime
allocations with a foreign allocator. A host receiving an exported outcome must release it once,
after reading/copying it. Outcome copies do not duplicate ownership.

Generated Go values use ordinary Go allocation, with deep copies of nested byte slices on transfer;
there are no foreign release callbacks. A producer must not mutate an output concurrently with its
conversion. Both backends clean up partially converted records in reverse construction order.
Language duplication, lens restoration and unwinding remain compiler-owned.

### Outcomes and failure behavior

Generate a typed outcome for each distinct result/error shape. Status values are fixed:
`Ok = 0`, `DeclaredError = 1`, `Fatal = 2`, `LifecycleError = 3`. C functions return the status
and write an outcome containing a tagged union of value, declared error or failure, plus an owner
token. Go returns a generated `Outcome[T, E]` with a status and typed value/error/failure fields.
Only the active payload is inspected. Generated output storage starts zero-initialized; hosts must
initialize the active payload and owner before returning. Reject invalid status/error discriminators.

A closed checked-error row becomes a generated case discriminator plus typed case payloads. Unit,
scalars, strings, bytes and supported records are all permitted payloads. Case discriminators are
one-based in canonical case-name order; zero is invalid. An empty error row has no legal declared
error outcome. Checked host errors remain ordinary language errors; exported wrapper errors are
reported through the same generated protocol. Arbitrary C strings or Go `error` values cannot
stand in for a declared error case.

Fatal failures include invalid encodings/representations, reported host faults, allocation failure,
Go panics and deferred-type-error traps. Failure data has a fixed ASCII code and an optional UTF-8
message. Codes are `invalid-value`, `host-fault`, `allocation`, `panic`, `deferred-type-error` and
`lifecycle`; a malformed fatal message is replaced with a fixed generated message. Message creation
must have a static fallback when allocation fails. A fatal outcome poisons the instance: only
destruction is subsequently allowed. A lifecycle error rejects the attempted invocation without
executing user code or changing a valid instance's state.

Go glue recovers panics at generated boundaries into fatal outcomes. C hosts report failures through
the outcome protocol and may not unwind or longjmp across generated frames. Compiler-generated C
traps propagate through supported runtime failure paths without bypassing cleanup. Signals, memory
corruption, a foreign `abort` and process termination have no recovery/cleanup guarantee. Cleanup is
required for protocol-reported failures, including partial conversion and checked-error payloads.

## Generated native interfaces

Each instance receives its own host implementation at initialization. No global registration or
ambient current-instance state is permitted. One executable has one selected boundary/ABI in this
version; combining independently generated programs is deferred.

C generates `bindings.h`, `bindings.c` and program code. The header contains an opaque `lm_instance`,
wire structs, operation-specific outcomes, `lm_host`, initialization/destruction functions and
exported wrapper declarations. The host supplies conventional C `main`. The shape is:

```c
/* Outcome/argument names below are readable aliases for fingerprinted generated types. */
typedef struct lm_instance lm_instance;
typedef uint32_t lm_status;
typedef struct {
    void *context;
    lm_status (*host_line)(void *context, lm_view text, lm_line_outcome *out);
} lm_host;
lm_status lm_create(const lm_host *host, lm_instance **out, lm_failure *failure);
lm_status app_run(lm_instance *instance, const lm_entry_args *args, lm_run_outcome *out);
lm_status lm_destroy(lm_instance *instance);
```

All wrapper parameters are fields of a generated argument struct in checked parameter order; an
entry with no parameters omits the args pointer. Record parameters are passed by const pointer in
host-operation callbacks, scalar/view parameters by value. Outputs use generated outcome pointers.
Copy the host function table and context pointer at creation, reject NULL required callbacks and
never mutate the table. The caller retains ownership of the context. `lm_create` returns NULL in
`out` on failure and releases partial initialization; its failure data uses static storage.

Go emits a `bindings` package into the host module's reserved `laminar_generated/bindings`
directory. The generated package includes program/runtime implementation so no import cycle is
needed. Host startup imports it; generated bindings never import the host `main` package.

```go
type Host interface { Line(text string) LmLineOutcome }
func New(host Host) (*Instance, *Fatal)
func (i *Instance) Run() LmRunOutcome
func (i *Instance) Destroy() *Fatal
```

`Line` and `Run` come from the Go binding map. The readable outcome names shown are generated
operation/export aliases of the canonical fingerprinted types, so host code need not spell hashes.
Reserve all generated alias names during binding validation. Parameterized exports take a generated `EntryArgs`
struct, with pointer-free value fields except Go-managed strings/slices. Generate named aliases of
`Outcome[T,E]` for each call; no cgo is used. `New` rejects nil/typed-nil hosts and captures the
implementation for the lifetime of the instance. Go has no producer release hooks.

Record declarations are generated dependency-first. For example `{w: U32, s: String}` yields a C
struct with `uint32_t f_77` and `lm_view f_73`, and a Go struct with `F_77 uint32` and `F_73 string`.
Generated type names use the full wire-type fingerprint. Both preserve field names in metadata
and convert every field; neither exposes internal nominal storage.

## Profile manifests and assembly

Implement compiler-defined `c-native` and `go-native` profiles. A profile fixes the
backend/runtime/toolchain family and resolves to `TargetConfig`. It defines permitted artifact
kinds and build fields. Initially assemble native executables; retain existing low-level library
emission without adding new static/shared-library assembly modes. `output` selects a supported
kind within a profile, never another environment.

### Assembly schema and dependency policy

> **Superseded (2026-12-07).** The separate TOML format was removed. Each adapter now carries an
> `assembly` object in `platform.json`, and the coordinator derives and supplies host files and
> the generated binding path. See
> [platform-config-consolidation-plan.md](platform-config-consolidation-plan.md). The text and
> example below describe the original stage-3 design and are kept for history.

Use TOML with required `schema_version = 1` and profile sections below. The parser accepts just
this assembly data; the parent may include it alongside `[platform]` in its complete manifest.
Only the caller-selected profile is assembled. Each binding file is specific to its profile.

```toml
schema_version = 1

[targets.c-native]
sources = ["host/c/main.c", "host/c/console.c"]
source_roots = ["host/c"]
include_roots = ["host/c/include"]
bindings = "host/c/bindings.json"
assets = [{ source = "data/help.txt", destination = "assets/help.txt" }]
output = "executable"

[targets.go-native]
module = "host/go"
bindings = "host/go/bindings.json"
assets = []
output = "executable"
```

`schema_version`, `sources` (nonempty) and `bindings` are required for C; `module` and `bindings`
are required for Go. C `source_roots` defaults to the unique parent directories of `sources`;
`include_roots` and both profiles' `assets` default to empty arrays. `output` defaults to
`executable`, the only assembled kind. Reject unknown fields, wrong types, duplicate profile keys,
empty paths and fields belonging to a different profile. OS/architecture restrictions belong to
the caller's selected adapter/`TargetConfig`, not extra free-form toolchain fields.

All input paths are relative to the caller's assembly root, with `/` separators. Reject absolute
paths, `..` segments, symlinks, non-regular input files, duplicate normalized paths and case-folding
collisions; portability must not depend on the staging filesystem. Source/include roots designate
directories whose complete file trees are materialized and fingerprinted. Every C source must lie
under a declared source root. Local includes must resolve within source/include roots; toolchain
system headers come from the selected SDK. Reject imports of external local files. Asset
`destination` paths are relative to the artifact root and must start with `assets/`; no outputs
may collide with generated paths. Path validation is shared by disk and in-memory inputs.

C builds use C11, the resolved target/toolchain and structured compiler options already supported
by Laminar (optimization and applicable sanitizer settings). No user shell commands, raw compiler
flags, arbitrary libraries or external include roots are accepted in version 1. Toolchain-provided
system libraries remain part of the compiler's recipe. This makes the initial C dependency model
explicitly source-only.

Go builds require a module-root `go.mod` and `go.sum` (an empty sum file is permitted with no external
dependencies), with `package main` at that root. Reserve `laminar_generated/` for generated code;
reject host input at that path. Require vendoring when external modules are used; verify
`vendor/modules.txt` against the module requirements using the selected Go toolchain before build.
Reject `replace` and `toolchain` directives in this version. Set `GOWORK=off`, `GOTOOLCHAIN=local`,
`GOPROXY=off`, `GOSUMDB=off`, `CGO_ENABLED=0`; use `-mod=vendor` for vendored modules and
`-mod=readonly` otherwise. Missing dependencies fail with an actionable diagnostic. Assembly never
fetches modules or toolchains. Fingerprint the entire module tree, including vendor contents.

The caller supplies all file bytes or materializable content references. Only assembly loads and
stages them. Foreign tools receive argument arrays in a fresh staging directory, with sanitized
include/module environment and no inherited compiler option injection. Retain failed staging
folders with a reported path; remove successful temporary staging after publication. User-provided
artifact destinations must be absent or empty; do not overwrite arbitrary existing content.

Separate pure generation from tool invocation:

1. Accept the checked program, complete operation table and explicitly selected assembly profile.
2. Validate the boundary and generate Laminar code, bindings and a declarative assembly recipe.
3. Stage declared host inputs and invoke only the selected profile's tools.
4. Verify the output inventory and publish the completed artifact description.

`emit` completes generation without invoking foreign tools. `build` assembles the selected product.
`run` consumes only artifacts with a supported execution descriptor and rejects a non-runnable
inventory with a useful diagnostic. Test this guard with a synthetic inventory; no browser backend
is needed. It must not guess a command from a filename.
Tool failures identify the profile, failing stage and retained build directory. A failed assembly
must not publish a partial output as a successful artifact.

### Artifact description

Write `artifact.json` with this version-1 shape (hashes are placeholders and the file list is
abbreviated; real inventories include all generated inputs):

```json
{
  "schemaVersion": 1,
  "state": "built",
  "kind": "native-executable",
  "profile": "c-native",
  "targetKey": "resolved-target-key",
  "ownerId": "fixture:cli",
  "adapterId": "fixture:c-host",
  "abiVersion": 1,
  "abiFingerprint": "sha256:...",
  "files": [
    {"path": "bin/program", "role": "executable", "sha256": "...", "executable": true},
    {"path": "assets/help.txt", "role": "asset", "sha256": "...", "executable": false}
  ],
  "execution": {"command": "bin/program", "args": [], "cwd": "."},
  "exports": ["app_run"],
  "requirements": {
    "toolchain": {"id": "resolved-toolchain", "fingerprint": "sha256:..."},
    "runtime": []
  }
}
```

Required fields are exactly those shown, with `execution` present only for built executable
artifacts. `state` is `emitted` or `built`; `kind` is `native-executable` or `library-source`.
Existing low-level library emission can be represented as `library-source` without platform
selection, using caller-owned low-level owner/adapter identities; do not change its C calling ABI.
No embedding kind is implemented in this version. Reject unknown schema versions/fields and
invalid state/kind/execution combinations. The runner rejects all inventories without execution.

Use lowercase hex SHA-256 hashes of file bytes; fingerprints have the `sha256:` prefix. File roles
are `source`, `binding`, `recipe`, `asset` or `executable`. Keep generated inputs under `generated/`,
declared host source snapshots under `host/`, the assembly recipe at `build/recipe.json`, assets
under `assets/` and the native executable at `bin/program` (`bin/program.exe` for Windows targets).
Publish emitted inventories containing sources, bindings, recipe and assets; built inventories
retain these and add the executable. Include only regular files. `artifact.json` does not list or
hash itself; hash its canonical contents separately in the cache entry. `requirements` records the
selected build toolchain and target runtime requirements without absolute staging paths. Its
`runtime` field is an array of target runtime requirement strings supplied by the target resolver.
The toolchain fingerprint may be null for emitted artifacts when the caller has not resolved a
local installation; built artifacts require a non-null fingerprint. Emission never probes tools.

All output paths, execution command and cwd are relative to the artifact root. Execution command
must name an inventoried executable. Allow `cwd = "."`; other working directories must exist within
the artifact. The runner resolves them against the current artifact root, appends caller runtime
arguments to `execution.args`, and propagates exit status. Assets are accessed relative to this cwd.
Copying the whole directory must preserve usability. The manifest contains no host environment
secrets or machine-specific staging paths.

Construct outputs in a sibling staging directory, verify all hashes/path roles, then rename into
the absent/empty destination. A failed build never publishes `state = "built"`. Emission does not
invoke foreign tools; successful assembly records the actual toolchain fingerprint. Runtime-only
arguments/environment remain runner inputs rather than embedded compilation inputs.

### Fingerprints and cache correctness

Use SHA-256 over canonical UTF-8 JSON: object keys sorted by Unicode scalar order, no whitespace,
no undefined values, and arrays retaining defined order. Represent semantic integer constants as
`{"integer":"<canonical decimal>"}` and all float constants as
`{"float64Bits":"<16 lowercase hex IEEE bits>"}`. Canonicalize NaNs to `7ff8000000000000`; retain
signed zero. Version numbers/counts remain JSON integers. Do not serialize semantic constants
through lossy JSON numbers. Files are ordered by normalized relative path; signatures retain parameter,
checked record-field and canonical error-case order. Serialize semantic identities and wire shapes,
not in-memory object addresses or absolute paths. Include separate manifest, binding, ABI and
generator version numbers, initially 1.

The ABI fingerprint covers owner/definition identities, types (including nominal identity and
ordered record fields), errors, effects, ownership, synchronous calling conventions, binding maps,
target layout and generator version. The lowering key adds checked program content, compiler
version, optimization/mode/type-error policy and additional generated-input fingerprints. The
assembly key adds emitted file content, complete source/include/module trees, assets, recipes,
target/toolchain/SDK fingerprints and effective build options/environment. Dependency locks alone
are insufficient: vendor/module content is hashed too. Leave shared checking-cache policy with
the parent and existing checker.

For C, recursively hash every file in declared source/include roots, even unused headers. Fingerprint
the compiler, linker and selected SDK identity/content via the toolchain resolver. If system header
or implicit tool inputs cannot be accounted for, bypass assembly caching. For Go, hash the whole
materialized module/vendor tree and selected Go distribution identity. Also bypass on any untracked
foreign inputs. These policies deliberately over-invalidate before attempting precise dependency
scanning. Existing Wasm bypasses remain unchanged.

Fingerprint the actual sanitized build environment, including effective target/options variables
and explicit overrides; do not store raw sensitive values in metadata. Reject unsupported include,
module, workspace or compiler-flag injection variables rather than allow untracked overrides.
Runtime-only args/environment do not affect compilation unless explicitly embedded in generated
content. Tests change host source, nested headers, records, dependencies, assets, toolchains and
extra generated-input fingerprints independently.

A cache entry contains the canonical inventory plus every listed file and permission bit. Verify
inventory digest, all file hashes, paths and executable bits on restoration; missing/corrupt entries
are misses. Restore into a fresh staging directory and publish atomically. Never reuse only a
cached executable while silently omitting its assets or generated bindings.

## Synchronous lifecycle

Every instance has one of `Ready`, `Running`, `Finished`, `Failed` or `Destroyed` states. The host
implementation/context is instance-scoped and fixed at creation. Creation either returns `Ready`
or fails after releasing partial state. Host context is borrowed and must outlive the instance;
creation and destruction never release it or call back into it.

An exported entry atomically acquires `Ready -> Running`. On success or an exported declared error,
it transitions to `Finished`; fatal outcomes transition to `Failed`. Only one selected exported
entry may be invoked, once per instance, even when the boundary exposes several alternatives.
Nested entry, concurrent entry, repeated entry, entry after failure and destruction while running
return `LifecycleError` without executing user code or changing the active invocation's state.
Use an atomic guard in C and a mutex/atomic state in Go; do not hold a non-reentrant lock across
host callbacks. Internal hosted operations do not count as new entry.

Destruction is permitted from `Ready`, `Finished` and `Failed` and releases instance-owned runtime
allocations. C destruction frees the instance pointer; using it again, including double destruction,
is a foreign lifetime violation with no safety guarantee. Go `Destroy` marks the object destroyed
and is idempotent. Returned C outcome storage is independent of instance storage and can be released
after destruction. Host code must keep the C instance pointer valid for the duration of every call;
concurrent destruction of an otherwise idle instance is a caller violation, not a supported race.

Reject suspending reachable operations and outstanding tasks for this API; preserve existing task
execution paths outside it. Fresh instances can execute repeatedly to test cleanup. No placeholder
async/resource implementation ships. Versioned later work may add repeated entry, completion tokens,
schema transport and bounded borrowing with separate acceptance gates.

## Diagnostics and deferred errors

Report source-linked boundary diagnostics for unsupported shapes, incomplete maps, invalid symbols,
ABI/profile mismatches and unsupported completion conventions. Distinguish portable
validation failures from missing toolchains, foreign compilation errors and runtime host faults.
Boundary/assembly validation must not invoke foreign tools. The parent connects it to `check`
and validates adapter availability separately.

Preserve the parent's policy on every backend: build/emit/run/test permit recoverable deferred type
errors in ordinary and optimized builds, including published artifacts; `--type-errors strict`
rejects them and `check` remains strict. Generated bindings need a recoverable valid interface.
Missing required names, unavailable schema capabilities or signatures with no executable ABI fail
rather than inventing representations. Reaching deferred invalid code traps, with boundary cleanup
where the runtime supports it, and never becomes an ordinary checked host failure.

## Implementation sequence

### 1. Define and validate the internal boundary API

Status: done (2026-12-05). The shared validator and fixture builder preserve checked
signatures/effects/ownership/errors, enforce the complete hosted declaration table, reject
opaque transfers even with an authorization hint, and preserve checked record field order.
Fixtures check callers against synthetic checked module interfaces before ordinary lowering;
hosted bodies cannot survive into the boundary program. The portable regression corpus is in
`test/boundary/{fixture,bindings,fingerprint,stage1-gate}.test.ts`; the production input obligations
and both profile fixtures are documented in [host-bindings-api.md](../host-bindings-api.md).

Implement the specified transfer subset (including closed records), copied-data rules, outcome
format, version-1 binding schema, synchronous lifecycle and ABI version. Build the checked-program
fixture builder and complete-operation-table validator. Document all inputs and production-caller obligations before backend implementation.

Gate: fixtures reach the same boundary representation planned for production. Unsupported types,
missing operations even when unused, unknown exports, duplicate symbols, incompatible targets/ABI
versions and suspending conventions fail without foreign tools. No platform grammar or package
resolver is used. Effect, ownership and error metadata survive into the validated description.
Nested records are accepted; open/recursive records, unauthorized opaque transfers and unsupported
fields produce field-qualified diagnostics. Aliases preserve canonical identity.

### 2. Generate both synchronous native boundaries

Status: done (2026-12-05). Both generated facades run the shared native fixture, including
exact scalars, copied UTF-8/bytes, nested/empty records, checked errors in both directions,
fatal outcomes and lifecycle guards. Stage-4 conformance additionally verifies stable C view
storage, threaded/nested instance isolation, producer-owner release on malformed errors/fatal data, destruction after traps, and
instance-scoped Go dispatch across concurrent/nested distinct instances and first-class hosts.

Implement explicit entry roots, first-class operation stubs, marshalling and outcome conversion for
C/native and Go/native. Generate reviewable headers/facades and invoke them from ordinary foreign
startup. Exercise checked host errors in both call directions. Handle the current `compileLibrary`
restrictions through the new wrapper path while preserving its existing low-level behavior.

Gate: the same fixture program passes on both real backends, including exact numeric values,
Unicode/embedded NULs, byte sequences, nested/empty records, record-valued checked errors,
malformed UTF-8, invalid Bool/status tags, signed zero/non-finite floats, fatal outcomes and cleanup.
Exported wrappers survive optimization without Laminar callers. Go needs no cgo. No compiler builtin is added for an
individual fixture operation. Conversion failures at each nested record field release previously
constructed fields and producer-owned output exactly once. Entry guards reject re-entry/concurrency;
failed instances permit only destruction. Opaque conversion wrappers preserve owner invariants.

### 3. Assemble and describe complete artifacts

Status: done (2026-12-05). The shared declaration/path/materialization API emits complete version-1
inventories without tools, builds/runs both native fixtures, preserves relocated assets and
rejects incomplete dependencies, unsafe paths, collisions and non-runnable inventories. Failed
tools retain staging and never publish built artifacts; low-level library emission is preserved.

Implement assembly-section validation, declarative C/Go recipes, source staging, tool invocation and
versioned output inventories. Expose separate generation and assembly APIs; adapt existing build
callers deliberately. Keep tool failures distinct from boundary validation failures.

Gate: emitted code, bindings and recipes are useful without a foreign compiler. Both native
fixtures build and run from the inventory. Declared assets survive relocation. Invalid paths,
profile fields, output collisions and missing dependencies fail clearly. Non-runnable inventories
are rejected by the runner. Failed assembly never publishes a completed artifact; existing library
emission remains usable.

### 4. Complete caching, conformance and the parent handoff

Status: done (2026-12-05). Assembly cache entries retain the complete canonical inventory,
its separate digest, all companion bytes and executable bits. Missing/corrupt inventories,
bindings/assets/binaries or permission mismatches are misses; restoration uses fresh sibling
staging and atomic publication. Keys cover canonical checked-program lowering identity,
compiler/policy/optimization/generated inputs, complete host/include/module/vendor trees,
assets, ABI/binding/generator versions, target/toolchain/SDK and sanitized environment/options.
Build reuse requires a resolver attestation that implicit inputs are completely tracked; the
default version-only local resolver deliberately bypasses assembly reuse. Emitted caching needs
no toolchain. Untracked source/tool inputs bypass builds as documented.

The full gate is `bun test test/boundary`: 95 tests, 2 contract snapshots, 0 failures, using
real clang and Go on this host. The matrix covers both profiles, pure/dual ownership,
ordinary/optimized lowering, recoverable deferred traps, strict rejection and repeated fresh
instances. C runs with AddressSanitizer/UndefinedBehaviorSanitizer; distinct-instance Go
conformance also passes race instrumentation. `bunx tsc --noEmit` passes. Full declarations/maps/facades
and emitted/built inventory fixtures are reviewed in
`test/boundary/__snapshots__/contracts.test.ts.snap`; production integration and resolver/cache
obligations are documented in [host-bindings-api.md](../host-bindings-api.md),
[host-bindings-codegen.md](../host-bindings-codegen.md) and
[host-bindings-assembly.md](../host-bindings-assembly.md). No parent platform work remains in
this project's completion boundary.

Track generated and host source, transitive includes, Go dependency locks, assets, binding/ABI
versions, target, compiler, toolchain, flags and relevant environment. Bypass builds with untracked
inputs. Restore complete inventories atomically and document the production integration API.

Gate: changing each build input independently invalidates the affected build. Missing/corrupt
companions cause cache misses; a restored product runs with all assets. Changed generated-input
fingerprints invalidate dependent artifacts. The corpus passes ordinary and optimized builds,
applicable pure/dual ownership modes, recoverable deferred failures and strict rejection on C/Go.
Use C sanitizers where supported and repeated fresh instances to verify cleanup. Review generated
C/Go interfaces and complete declaration/bindings/artifact fixtures against the schemas in this plan;
fixture snapshots document the chosen contracts rather than defer their design.

The project is done when all four gates pass, the input/output contracts are documented and the
fixtures exercise the production machinery. Do not keep it open pending a platform parser,
compatibility migration, browser products or `imageDraw`.

## Parent integration after completion

The parent replaces fixture construction with real checked platform inputs:

1. Resolve package identities and selected platform authority; check hosted declarations and match
   application requirements. Produce concrete checked wrappers without an application import cycle.
2. Select the adapter and pass the resolved operation/export identities, checked program and
   assembly inputs to this project's API. Preserve source locations and language policy.
3. Use the generated interfaces and artifact description for platform emit/build/run. Verify one
   application on both native adapters and reject a native request for a Go-only platform before
   invoking foreign tools.

These are the parent's phases 1–3 integration gates, not remaining implementation stages of this
project. Compatibility selection and removal of ambient effectful builtins belong to the separate
runtime migration work. The parent retains async/wider-backend work in phase 4, schema/resource and
`imageDraw` work in phase 5, and longer-lived/concurrent hosts and distribution in phase 6. Those
extensions can build on this completed versioned API without weakening the parent's acceptance gates.
