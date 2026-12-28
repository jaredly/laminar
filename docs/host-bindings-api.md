# Host bindings API

Status: complete for synchronous C/native and Go/native host bindings and artifact assembly.
The parent supplies checked platform inputs to the same production validator, generator and
assembler used by the fixtures. See [host-bindings-codegen.md](host-bindings-codegen.md) for
foreign interfaces and [host-bindings-assembly.md](host-bindings-assembly.md) for assembly,
complete artifact caching and runner integration.

The sections below describe the **data and resource interface (ABI 1 and 2)**, which every profile
implements and which copies values at the boundary. The two TypeScript profiles (`ts-node`,
`ts-browser`) also have the **reference interface (ABI 3)**, which passes the program's runtime values
unchanged, and so do C and Go, by [their own rules](host-invariants.md). The TypeScript one is described in [ABI 3: the TypeScript reference interface](#abi-3-the-typescript-reference-interface).
Where a statement below says values are copied, it is about ABI 1 and 2.

## Entry point

```typescript
import { validateBoundary } from '../src/boundary/index.ts';

validateBoundary(program: CheckedProgram, spec: BoundarySpec): Validation<ValidatedBoundary>
```

`CheckedProgram` extends the existing lowered `TypedProgram` with
`hostedDeclarations: readonly IRScheme[]`, the complete checker-produced hosted declaration
table. This includes unused declarations and is independent of adapter bindings. Validation
compares every supplied operation signature, including effects, ownership and checked errors,
against this table, rejects missing/unknown operations and executable hosted bodies, and refuses
programs whose effects have already been erased. `Validation<T>` is either `{ ok: true, value }` or
`{ ok: false, diagnostics }`, where each diagnostic uses the compiler's `Diagnostic` shape with a
stable `code`, a source span when one is known, and an optional structured `path` for nested
positions.

Validation is synchronous, deterministic and free of filesystem, network and subprocess access.
It never invokes a C or Go toolchain, parses platform grammar, resolves packages or reads a file.

### `BoundarySpec`

| Field                   | Meaning                                                                                                                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `operations`            | The complete operation table, including operations the application never calls. Each entry has a stable `id`, an opaque `ownerId`, the checked concrete `signature: SemanticType`, and optional source `loc`/`convention`. |
| `exports`               | Explicit wrapper definition identities (`definition`) resolved by the caller.                                                                                                                                              |
| `bindings`              | Version-1 binding input: parsed file, raw value or text. Omitted means both maps are empty.                                                                                                                                |
| `profile`               | `c-native` or `go-native`.                                                                                                                                                                                                 |
| `target`                | Resolved `TargetConfig`. Validation checks it belongs to the profile; callers cannot override it during emission.                                                                                                          |
| `abiVersion`            | Boundary ABI version: 1 (data), 2 (adds resource handles), or 3 (runtime values by reference, see [ABI 3](#abi-3-the-typescript-reference-interface); emitted for TypeScript, C and Go, and `boundary/unsupported-abi` on direct Wasm). |
| `assembly`              | Assembly inputs: `{ root, profile, declaration?, bindings?, files?, assets? }`. The validator structurally validates `declaration` during validation (paths only, no I/O); `bindings` is the coordinator-assigned generated file; see [host-bindings-assembly.md](host-bindings-assembly.md). |
| `languagePolicy`        | Carries `typeErrors: 'strict' \| 'defer'`. Generated bindings need a recoverable valid interface; the policy is recorded, not re-checked here.                                                                             |
| `sources`               | Optional `SourceRegistry` used to render source-linked diagnostics.                                                                                                                                                        |
| `authorizedOpaqueTypes` | Deprecated compatibility input; never permits an opaque transfer. Use checked conversion wrappers.                                                                                                                                             |
| `scheduler`             | Set by a `go-native` adapter whose programs may perform `!Async`; the host still calls the entry synchronously. The TypeScript profiles always may, and the others never (`boundary/no-scheduler`). Refused with ABI 3 (`boundary/reference-scheduler`). |
| `generatorVersion`      | Generated binding format version; defaults to the current version (7). Other versions are rejected.                                                                                                                                                                           |
| `adapterId`, `ownerId`  | Opaque identities carried to later artifact stages.                                                                                                                                                                        |

### `ValidatedBoundary`

The branded type is constructible only by `validateBoundary` (the barrel does not export the
sealing helper). It retains:

- the checked program and the resolved wrapper roots (`roots`);
- the complete operation table with checked signatures;
- the checked wire-type graph (`wireTypes`), with ordered record fields and stable nominal
  identity;
- the resolved binding map, selected profile, resolved target, `targetKey`, ABI and generator
  versions;
- effects, ownership and checked-error metadata, both per entry and in lookup maps;
- the assembly input declarations and language policy;
- the canonical ABI fingerprint.

Every selected wrapper is rooted before optimization. Emission preserves its checked signature
and generates both direct hosted calls and first-class hosted stubs from the same operation IDs.

## Transfer subset

For ABI 1 and 2, both directions use exactly this subset (ABI 3 differs: see below):

| Laminar value                                | Rule                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------ |
| Unit                                         | Empty tuple.                                                             |
| `Bool`                                       | Accepted as a scalar.                                                    |
| `U8`, `U32`, `Int`, `U64`, `Float`, `String` | Accepted as scalars.                                                     |
| `Vector(U8)`                                 | The designated byte sequence. Other `Vector` element types are rejected. |
| Closed record                                | Empty, nested, non-recursive records with transferable fields.           |
| Structural union                             | Closed, nonempty, non-recursive; each case a tuple of transferable payloads (positional). Cases are numbered from one in code point order of their names. |
| Checked-error payloads                       | A closed error row whose cases are tuples of transferable payloads.      |

Rejected with field-qualified diagnostics: open records, recursive nominal shapes, `Char`,
non-empty tuples, open or empty unions, function fields, `List`/`Option`/`Chan` and other
collections, lens/borrow positions, `capture`d function values, linear resources and opaque
values, residual `needs`, unresolved type parameters and functions that perform
`!Async`.

Records retain the checker's field sequence exactly, including when callers supply an
explicitly ordered checked structural record.
Structural records share a wire type only when their ordered field names and shapes are
identical. A transparent nominal record gets a distinct wire identity keyed by its canonical
nominal identity plus shape; aliases resolve to the target nominal identity. Opaque values are
never transferable; owner-authored checked wrappers convert them to public wire records.

### Outcomes and lifecycle constants

(Outcome statuses, fatal codes and lifecycle states are shared by every ABI. The ownership and copy statements are for ABI 1 and 2.)

The validated model encodes the version-1 protocol before code generation:

- statuses `Ok = 0`, `DeclaredError = 1`, `Fatal = 2`, `LifecycleError = 3`; Go also has `Cancelled = 4`, which only an
  `!Async` operation may give;
- fatal codes `invalid-value`, `host-fault`, `allocation`, `panic`, `deferred-type-error`,
  `lifecycle`;
- lifecycle states `Ready`, `Running`, `Finished`, `Failed`, `Destroyed`;
- error-case discriminators are one-based in canonical case-name order; zero is invalid;
- inputs are borrowed only for the call, outputs are producer-owned, transfers are
  deep copies, a fatal outcome poisons the instance, a lifecycle error executes no user code,
  and an instance serves one entry under `single` or one at a time, any number of times, under `repeatable`.

These are exported as `OUTCOME_STATUS`, `FATAL_CODES`, `LIFECYCLE_STATES`,
`ERROR_CASE_DISCRIMINATOR_BASE` and `BOUNDARY_CONVENTIONS`.

## ABI 3: the TypeScript reference interface

Plan: [platform values by reference](done/platform-retained-value-bindings.md); measurements in the
[stage 6 note](done/platform-retained-value-bindings-stage6.md); the platform author's view in the
[platform author guide](platform-author-guide.md#passing-values-by-reference-on-typescript-abi-3).

Validation accepts `abiVersion: 3` on every profile but the direct Wasm ones (`abiAvailableOnProfile`), where the
validator reports `boundary/unsupported-abi` and platform adapter selection reports `abi-version`. On `c-native` and
`go-native` a boundary validates by the same rules, except that an exported wrapper may throw. Both emit entries,
hosted operations, data lenses and functions. Hot reload fails at emission with `unsupported-boundary-abi`, and a
scheduler on Go is `boundary/reference-scheduler`. See the [plan](done/c-go-abi3-plan.md) and
[what a native host must keep true](host-invariants.md). The rest of this section is about TypeScript.

| Stage | API | What it does |
| --- | --- | --- |
| Validate | `validateBoundary(program, { abiVersion: 3, profile: 'ts-node' \| 'ts-browser', ... })` | The same validator with a reference transfer policy: non-empty tuples, `Vector(t)` as its own node, declared opaque nominals, `Option`, and call-scoped `mut ~T` borrows are admitted; `Char`, owned lenses, read-only `~T` parameters, lens results, `linear` or throwing functions, unresolved generics and dependency rows are still refused, and a wrapper that can throw is `boundary/wrapper-throws` |
| Plan | `planReferenceBoundary(validated)` | A position-independent `ReferenceBoundaryPlan`: declarations (record, union, opaque; sorted, with their runtime tags and `recursive` flag), and per signature the semantic mode of every parameter and result (`shared`, `owned`, `borrowed`) |
| Emit | `emitBoundary(validated, ...)` | `laminar_generated/bindings.ts` (declarations, constructors, guards, `LmList`, `LmProgram`, `LmHostOperations`, `LmValues`) and a program module whose only entry is `createProgram(hostOperations)`. The module also exports `hot`, declared as `LmHot` in the bindings: always `undefined` in a build. There is no wire plan, no wire adapter and no `setHost` module export |

Conventions (`REFERENCE_CONVENTIONS`): `inputs` and `outputs` are `runtime-reference`, `copies` is `none`,
`representation` is `runtime-reference` and `ownedArguments` is `transfer` (ABI 1 and 2: `wire-copy` and
`defensive-copy`). They mean the same on every profile. `conventionsFor` adds the `reference.layoutVersion` /
`reference.helperApiVersion` pair of the profile's language (`TS_REFERENCE_VERSIONS`, `C_REFERENCE_VERSIONS`,
`GO_REFERENCE_VERSIONS`), and all of it is part of the fingerprint. The generated declarations describe the real runtime layout, so a layout change is a layout version
change and host code is regenerated and typechecked with the program. Snapshot formats and schema fingerprints are
unaffected by the call representation.

The shared contract of every ABI 3 value is the trusted-host contract in the generated `bindings.ts` header: shared
values are readonly views, owned arguments transfer, borrowed places are call-scoped, and nothing is enforced at run
time. There is no handle table, `retain`/`release` or finalizer. The explicit conversions (`values.host.<Type>.toHost`
and `fromHost`, `copyToUint8Array`, `copyFromUint8Array`) are the only operations that copy or validate, and only when
called.

## Binding files (version 1)

A platform package does not write this file: its loader derives each symbol from the Laminar name
(see [the author guide](platform-author-guide.md#names-come-from-the-laminar-name)). The file is the
compiler's input, so it takes the symbols its caller chose. Generated names use the whole symbol, so
`host_line` gives `lm_host_line_outcome`.

The exact shape is:

```json
{
    "schemaVersion": 1,
    "abiVersion": 1,
    "hosted": [{ "operation": "fixture:cli/Console.line", "symbol": "host_line" }],
    "exports": [{ "definition": "fixture:cli/Driver.run", "symbol": "app_run" }]
}
```

`hosted` and `exports` are required arrays even when empty. Unknown fields are rejected,
including attempted signatures; bindings cannot supply or rewrite a signature. Each operation in
the complete table needs exactly one `hosted` entry, and each selected wrapper exactly one
`exports` entry, whether or not the application uses it. Duplicate identities, duplicate foreign
symbols, unknown identities, unsupported schema/ABI versions and malformed JSON are rejected with
offsets into the binding file.

Foreign symbol rules:

- **C:** `[A-Za-z][A-Za-z0-9_]*`, excluding C11 keywords and the `lm_` prefix.
- **Go:** ASCII exported `[A-Z][A-Za-z0-9_]*`, excluding `Host`, `Instance`, `New`, `Destroy`,
  `Outcome`, `Status`, `Fatal`, `EntryArgs` and the `Lm` prefix.

Generated internal names use `lm_`/`Lm` plus full SHA-256 fingerprints; generated readable
aliases always start with those prefixes. Reserving the prefixes and the exact generated API
names therefore reserves every generated alias. Record fields use `f_`/`F_` plus lowercase
UTF-8 hex in generated facades.

`parseBindingFile(text, source?)` exposes the parser; `validateBindingFile(file, expected)`
checks it against the selected operations/wrappers and backend; `resolveBindings(input,
expected)` accepts text, a raw value or a parsed file.

## ABI fingerprint

`abiFingerprint` hashes canonical UTF-8 JSON with SHA-256 (`sha256:` prefix) and covers:

- owner/definition identities and the complete operation/wrapper tables;
- wire types, including nominal identity and ordered record fields;
- checked errors (names, one-based discriminators, payload wire types);
- effects (`Async` among them, which says how a call completes) and ownership;
- the binding maps (sorted by identity, so entry order does not matter);
- target layout (`TargetConfig` plus `targetKey`) and the generator version (currently 7);
- the ABI-specific conventions: `inputs`, `outputs`, `copies`, `representation` and `ownedArguments`, and for ABI 3 the
  `reference` layout and helper API versions, so changing how values cross or what the generated helpers
  promise changes the fingerprint and every build key derived from it.

Canonical JSON sorts object keys by Unicode scalar value, emits no whitespace, omits `undefined`
object members and preserves array order. Semantic integers and floats must not pass through JSON
numbers: use `encodeInteger` → `{"integer":"..."}` and `encodeFloat` →
`{"float64Bits":"..."}`. NaNs canonicalize to `7ff8000000000000`; signed zero is preserved. The
manifest/binding schema version, ABI version, generator version and `targetKey` remain separate
identities.

## Fixture builder

```typescript
const fixture = buildBoundaryFixture({
    root: '/app/main.lm',
    modules: { '/app/main.lm': '...', '/app/Console.lm': '...' },
    operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'fixture:cli' }],
    exports: [{ name: 'main' }],
    profile: 'c-native',
    target: cNativeTarget,
    bindings: { kind: 'parsed', file: { ... } },
});
```

The builder:

1. loads fixture modules through `MemoryModuleHost` and checks them with the existing
   `analyzeProgram`;
2. resolves each operation's source spelling and export name to checked definition identities;
3. fails loudly (`FixtureError`) if a supplied operation ID disagrees with the checked
   declaration, if a name is missing, or if an operation is also selected as an export;
4. takes each operation's checked signature (effects, ownership and error row included) into the
   operation table;
5. supplies synthetic checked module interfaces to a second `analyzeProgram` pass for callers,
   then removes every hosted-operation body before lowering and adds the operation's IR
   scheme to `program.imports` and the complete `program.hostedDeclarations` table. The validated
   program therefore has **no executable host stub**;
   call sites keep the stable operation identity in `Instance.definition` (a `global`
   instruction), exactly what production will supply;
6. returns `{ program, operations, exports, spec, sources, validate() }`.

Fixture modules use ordinary checked Laminar functions to produce their checked interfaces.
The builder then checks callers against those synthetic interfaces through the compiler-only
`GraphOptions.moduleInterfaces` hook. Hosted bodies are checked for typing when producing
interfaces, then dropped before lowering; no unchecked placeholder can execute as a function.
Production supplies the same checked declaration schemes and `HostedOperationInput` table from
its authorized platform contracts. The hook introduces no source syntax or ambient registration.

`fixture.validate()` is a convenience for `validateBoundary(fixture.program, fixture.spec)`.

## Mapping inputs to their future producers

| Input                    | Stage-1 producer                                                  | Future parent producer                                              |
| ------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------- |
| `program`                | `buildBoundaryFixture` via `analyzeProgram`/`lowerCheckedProgram` | Checked application plus generated checked platform wrappers        |
| `program.hostedDeclarations` | Complete checked fixture operation schemes | Complete authorized checked platform declaration schemes |
| `operations[].id`        | Checked definition identity of the fixture declaration            | Canonical package/module/definition identity                        |
| `operations[].ownerId`   | Fixture-supplied stable test value                                | Package/platform owner identity                                     |
| `operations[].signature` | Checker-produced concrete function type                           | Authorized checked platform contract after requirement substitution |
| `exports[].definition`   | Resolved checked definition                                       | Explicitly selected concrete wrapper definition                     |
| `bindings`               | Parsed test JSON/text                                             | Caller-resolved identity maps from the profile manifest             |
| `profile`, `target`      | Test constants (`c-native`, `go-native`)                          | Selected adapter/profile and resolved `TargetConfig`                |
| `abiVersion`             | 1                                                                 | Selected host ABI version                                           |
| `assembly`               | Assembly declaration object and declared file bytes                                                 | Adapter assembly declaration and host input files                              |
| `languagePolicy`         | Fixture/convenience setting                                       | Parent's ownership mode and `--type-errors` policy                                     |
| Opaque representations | Checked conversion wrappers over public wire records | Owner-authored checked conversion wrappers |
| `sources`                | Fixture module sources                                            | Parent's source registry                                            |

Production callers must establish platform authority, package privacy, application requirements
and adapter availability before calling this API. `validateBoundary` checks structural
consistency, signature support and target compatibility; it cannot confer source-level authority.

## Example: C input

Laminar modules:

```laminar
// /app/Console.lm
type Console = {}
impl Console {
    line :: (String) ={!Stdout}> ()
    fn line(text) { () }
}
```

```laminar
// /app/main.lm
import Console
fn main() {
    Console.line("hi")
}
()
```

Input level:

```typescript
const fixture = buildBoundaryFixture({
    root: '/app/main.lm',
    modules,
    operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'fixture:cli' }],
    exports: [{ name: 'main' }],
    profile: 'c-native',
    target: cNativeTarget, // x86_64, C11, native, clang
});
fixture.spec.bindings = {
    kind: 'parsed',
    file: {
        schemaVersion: 1,
        abiVersion: 1,
        hosted: [{ operation: fixture.operations[0].id, symbol: 'host_line' }],
        exports: [{ definition: fixture.exports[0].definition, symbol: 'app_run' }],
    },
};
const result = fixture.validate(); // { ok: true, value: ValidatedBoundary }
```

The C fixture validates without any C compiler; `emitBoundary` generates `bindings.h/c` and
`lm_*` internals from this representation.

## Example: Go input

The same Laminar modules are used; only the profile, target and symbols change:

```typescript
const fixture = buildBoundaryFixture({
    root: '/app/main.lm',
    modules,
    operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'fixture:cli' }],
    exports: [{ name: 'main' }],
    profile: 'go-native',
    target: goNativeTarget, // Go ABI/runtime/compiler
});
fixture.spec.bindings = {
    kind: 'parsed',
    file: {
        schemaVersion: 1,
        abiVersion: 1,
        hosted: [{ operation: fixture.operations[0].id, symbol: 'HostLine' }],
        exports: [{ definition: fixture.exports[0].definition, symbol: 'AppRun' }],
    },
};
const result = fixture.validate(); // same validated model, different ABI fingerprint
```

The Go fixture validates without `go` installed; `emitBoundary` emits the `bindings` package.

## Stage-1 handoff notes

- Synthetic checked module interfaces are injected through the compiler-only
  `GraphOptions.moduleInterfaces` hook; it does not admit native names to source.
- Operation signatures are checked against `program.hostedDeclarations` at the public validator,
  so later production callers cannot bypass consistency checks by skipping the fixture builder.
- Production must establish declaration authority and opaque representation visibility. This
  validator checks structural consistency and never grants package authority.
- Assembly inputs are typed. Stage 3 path-validates the adapter assembly declaration in
  `validateBoundary`, then emits a declarative recipe and assembles inventories with complete
  verified cache restoration. See [host-bindings-assembly.md](host-bindings-assembly.md).
- The ABI fingerprint excludes the type-error policy and assembly inputs; the plan assigns those
  to the lowering and assembly keys.

## Production integration handoff

```typescript
import { defaultAssemblyDrivers } from '../src/boundary-targets.ts';

const checked = validateBoundary(program, spec);
if (!checked.ok) return checked; // render source-linked diagnostics
const emitted = emitBoundary(checked.value, {
    optimization: { optimize: true },
    compilerFingerprint: compilerBuildIdentity,
    additionalFingerprints: generatedInputFingerprints,
});
const built = assembleArtifact(
    emitted,
    {
        destination,
        inputs: memoryInputMaterializer({ files: hostFiles }),
        resolver: selectedToolchainResolver,
        cache: { mode: 'enabled', directory: assemblyCacheDirectory },
    },
    defaultAssemblyDrivers,
);
if (!built.ok) return built; // report retained stagingPath for failed tools
return runArtifact(built.value, { args: runtimeArgs, environment: runtimeEnvironment });
```

Use the same pipeline for either profile; profile selection is explicit in `spec`, the
resolver receives the already validated `TargetConfig`, and the selected `AssemblyDriver`'s
`toolchain` hook supplies the default `localToolchainResolver`'s probe. Assembly requires an explicit
`AssemblyDrivers` registry: pass `defaultAssemblyDrivers` from `src/boundary-targets.ts` or a
caller-supplied registry built with `createAssemblyDrivers`. For emit-only commands call
`writeEmittedArtifact(emitted, options, drivers)` instead of assembly. Runtime args/environment are never
assembly inputs. A production compiler build identity belongs in `compilerFingerprint`; the
internal default is the versioned boundary compiler identity used by local fixtures.

`EmittedBoundary.loweringFingerprint` and the recipe cover checked program content, the ABI,
compiler identity, optimization, ownership/type-error policy and extra generated inputs. Checked
IR constants use canonical decimal integers and binary64 bit strings. Assembly hashes the emitted
recipe too, so a policy/compiler/generated-input change invalidates the assembled artifact even
when its executable source happens to remain identical.

Reviewable version-1 manifests, maps, full C/Go facades and emitted/built artifact descriptions are
snapshotted in `test/boundary/__snapshots__/contracts.test.ts.snap`. Native gate fixtures in
`rich.ts`, `rich-c-host.ts` and `rich-go-host.ts` cover ordinary foreign startup and the complete
transfer subset. `conformance.test.ts` adds deferred traps, strict checking and instance isolation;
`cache.test.ts` exercises invalidation, corruption, complete restoration and runnable products.

The parent still owns platform/package authorization, requirement matching, wrapper construction
and adapter selection. It replaces fixture construction, then runs its platform/application gates;
no platform syntax, compatibility migration or async driver is required by this completed API.
