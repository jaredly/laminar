# Host bindings API: stage 1

Status: implemented for stage 1 of
[host bindings and artifacts](plans/host-bindings-and-artifacts-plan.md) only. This document
describes the internal input API, its validation rules and the fixture builder. Stage 1 chooses
the types later stages build on; it does not emit or assemble anything.

Stage 2 generation now consumes this representation: see
[host-bindings-codegen.md](host-bindings-codegen.md) for `emitBoundary`, the generated C/Go
interfaces, the outcome/lifecycle protocol and the declarative recipe. Assembly (stage 3),
manifest parsing, tool invocation and caching still do not exist.

## Entry point

```typescript
import { validateBoundary } from '../src/boundary/index.ts';

validateBoundary(program: CheckedProgram, spec: BoundarySpec): Validation<ValidatedBoundary>
```

`CheckedProgram` is the existing lowered representation (`TypedProgram`, exactly what
`lowerCheckedProgram` returns). `Validation<T>` is either `{ ok: true, value }` or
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
| `abiVersion`            | Boundary ABI version. Version 1 is the only supported value.                                                                                                                                                               |
| `assembly`              | Assembly inputs: `{ root, profile, manifest?, files?, assets? }`. Stage 3 now parses/validates `manifest` during validation (paths only, no I/O); see [host-bindings-assembly.md](host-bindings-assembly.md).              |
| `languagePolicy`        | Carries `typeErrors: 'strict' \| 'defer'`. Generated bindings need a recoverable valid interface; the policy is recorded, not re-checked here.                                                                             |
| `sources`               | Optional `SourceRegistry` used to render source-linked diagnostics.                                                                                                                                                        |
| `authorizedOpaqueTypes` | Nominal identities the caller may expose. Opaque types are rejected otherwise.                                                                                                                                             |
| `suspendingEffects`     | Effect names treated as suspending. Defaults to the effects of the tracked suspending builtins: `Channel`, `Sleep`, `Spawn`, `Stdin`.                                                                                      |
| `generatorVersion`      | Generated binding format version; defaults to 1.                                                                                                                                                                           |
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
- the assembly input placeholder and language policy;
- the canonical ABI fingerprint.

Every selected wrapper is rooted before optimization; this stage records the root and its checked
signature. Dead-code elimination and code generation belong to stage 2.

## Transfer subset

Both directions use exactly this subset:

| Laminar value                                | Rule                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------ |
| Unit                                         | Empty tuple.                                                             |
| `Bool`                                       | Accepted as a scalar.                                                    |
| `U8`, `U32`, `Int`, `U64`, `Float`, `String` | Accepted as scalars.                                                     |
| `Vector(U8)`                                 | The designated byte sequence. Other `Vector` element types are rejected. |
| Closed record                                | Empty, nested, non-recursive records with transferable fields.           |
| Checked-error payloads                       | A closed error row whose cases are tuples of transferable payloads.      |

Rejected with field-qualified diagnostics: open records, recursive nominal shapes, `Char`,
non-empty tuples, structural unions, function fields, `List`/`Option`/`Chan` and other
collections, lens/borrow positions, `capture`d function values, linear/opaque resources without
authorization, residual `needs`, unresolved type parameters and suspending operations/effects.

Records are canonicalized by field name, matching the checker's ordered field sequence.
Structural records share a wire type only when their ordered field names and shapes are
identical. A transparent nominal record gets a distinct wire identity keyed by its canonical
nominal identity plus shape; aliases resolve to the target nominal identity. Opaque values are
never transferable by default.

### Outcomes and lifecycle constants

The validated model encodes the version-1 protocol even though no code is generated:

- statuses `Ok = 0`, `DeclaredError = 1`, `Fatal = 2`, `LifecycleError = 3`;
- fatal codes `invalid-value`, `host-fault`, `allocation`, `panic`, `deferred-type-error`,
  `lifecycle`;
- lifecycle states `Ready`, `Running`, `Finished`, `Failed`, `Destroyed`;
- error-case discriminators are one-based in canonical case-name order; zero is invalid;
- inputs are borrowed only for the synchronous call, outputs are producer-owned, transfers are
  deep copies, a fatal outcome poisons the instance, a lifecycle error executes no user code,
  and one entry may run once per instance.

These are exported as `OUTCOME_STATUS`, `FATAL_CODES`, `LIFECYCLE_STATES`,
`ERROR_CASE_DISCRIMINATOR_BASE` and `BOUNDARY_CONVENTIONS`.

## Binding files (version 1)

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
names therefore reserves every generated alias. Record fields will use `f_`/`F_` plus lowercase
UTF-8 hex in later stages.

`parseBindingFile(text, source?)` exposes the parser; `validateBindingFile(file, expected)`
checks it against the selected operations/wrappers and backend; `resolveBindings(input,
expected)` accepts text, a raw value or a parsed file.

## ABI fingerprint

`abiFingerprint` hashes canonical UTF-8 JSON with SHA-256 (`sha256:` prefix) and covers:

- owner/definition identities and the complete operation/wrapper tables;
- wire types, including nominal identity and ordered record fields;
- checked errors (names, one-based discriminators, payload wire types);
- effects, ownership and synchronous conventions;
- the binding maps (sorted by identity, so entry order does not matter);
- target layout (`TargetConfig` plus `targetKey`) and generator version 1.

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
5. removes every hosted-operation body from the lowered program and adds the operation's IR
   scheme to `program.imports`. The validated program therefore has **no executable host stub**;
   call sites keep the stable operation identity in `Instance.definition` (a `global`
   instruction), exactly what production will supply;
6. returns `{ program, operations, exports, spec, sources, validate() }`.

Fixture operation declarations are ordinary checked Laminar functions. Their bodies are checked
for typing and then dropped; they are never lowered, generated or executed. This is a deliberate
stage-1 choice: it reuses the checker as the signature authority instead of adding a second
lowering path. Production callers will build the same `HostedOperationInput` table from checked
platform contracts.

`fixture.validate()` is a convenience for `validateBoundary(fixture.program, fixture.spec)`.

## Mapping inputs to their future producers

| Input                    | Stage-1 producer                                                  | Future parent producer                                              |
| ------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------- |
| `program`                | `buildBoundaryFixture` via `analyzeProgram`/`lowerCheckedProgram` | Checked application plus generated checked platform wrappers        |
| `operations[].id`        | Checked definition identity of the fixture declaration            | Canonical package/module/definition identity                        |
| `operations[].ownerId`   | Fixture-supplied stable test value                                | Package/platform owner identity                                     |
| `operations[].signature` | Checker-produced concrete function type                           | Authorized checked platform contract after requirement substitution |
| `exports[].definition`   | Resolved checked definition                                       | Explicitly selected concrete wrapper definition                     |
| `bindings`               | Parsed test JSON/text                                             | Caller-resolved identity maps from the profile manifest             |
| `profile`, `target`      | Test constants (`c-native`, `go-native`)                          | Selected adapter/profile and resolved `TargetConfig`                |
| `abiVersion`             | 1                                                                 | Selected host ABI version                                           |
| `assembly`               | Unused placeholder                                                | Assembly manifest and host input files                              |
| `languagePolicy`         | Fixture/convenience setting                                       | Parent's `--type-errors` policy                                     |
| `authorizedOpaqueTypes`  | Explicit test authority                                           | Normal module visibility/package authority                          |
| `sources`                | Fixture module sources                                            | Parent's source registry                                            |

Production callers must establish platform authority, package privacy, application requirements
and adapter availability before calling this API. `validateBoundary` checks structural
consistency, signature support and target compatibility; it cannot confer source-level authority.

## Example: C input

Laminar modules:

```laminar
// /app/Console.lm
type Console := {}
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

The C fixture validates without any C compiler; stage 2 will generate `bindings.h/c` and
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

The Go fixture validates without `go` installed; stage 2 will emit the `bindings` package.

## Stage-1 deviations and handoff notes

- No synthetic `ModuleGraphOptions` interface injection was needed. Fixture operations are
  checked declarations whose bodies are removed before lowering; production supplies the same
  `HostedOperationInput` shape directly. Stage 2 must treat operation identities as host calls
  and must never emit a local body for them.
- The `Checker.valueImports()` `native/` filter is unchanged. The fixture adds operation IR
  schemes explicitly to `program.imports`; no arbitrary native becomes visible to Laminar source.
- Operation signatures are supplied in the table and validated; the validator does not re-check
  them against a `program` declaration. Production callers are responsible for passing checked
  declarations (the fixture builder verifies its own).
- Assembly inputs are typed. Stage 3 parses and path-validates the manifest in
  `validateBoundary`, then emits a declarative recipe and assembles inventories; caching remains
  stage 4. See [host-bindings-assembly.md](host-bindings-assembly.md).
- The ABI fingerprint excludes the type-error policy and assembly inputs; the plan assigns those
  to the lowering and assembly keys.
