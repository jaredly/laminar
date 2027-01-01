# Host bindings code generation

Status: implemented and verified for
[host bindings and artifacts](done/host-bindings-and-artifacts-plan.md). This document
describes the generated C, Go and (for unions) TypeScript interfaces, generated names, the outcome/lifecycle protocol,
copy/release ownership, and the declarative recipe consumed by assembly. No
manifest parsing, file staging, toolchain invocation or caching happens in `emitBoundary`.
Assembly and complete caching are documented in [host-bindings-assembly.md](host-bindings-assembly.md).

See [host-bindings-api.md](host-bindings-api.md) for the stage-1 validated boundary model.

## Entry point

```typescript
import { emitBoundary } from '../src/boundary/index.ts';

emitBoundary(boundary: ValidatedBoundary, options?: EmitOptions): EmittedBoundary
```

`emitBoundary` is synchronous, deterministic and performs no filesystem, network or subprocess
access. It:

1. optimizes the checked program (`prepareProgram`) and roots every selected wrapper **before**
   optimization, using `ValidatedWrapper.unitId` and `compileOptimizedConcreteProgram`;
2. marks hosted operations as `ConcreteWrapper kind: 'host'` (not as `native/…`), so the C/Go
   lowerers generate host-call glue rather than a runtime builtin;
3. generates the program implementation, foreign bindings and a declarative assembly recipe;
4. inventories every file by normalized path, role and lowercase SHA-256.

Wrappers selected by `validateBoundary` are roots even when no Laminar code calls them. The
fixture program's root module evaluates `()`, so the exported wrappers in the corpus are never
called from Laminar; they still survive optimization and appear in the generated program.

### `EmitOptions`

| Field                    | Meaning                                                                 |
| ------------------------ | ----------------------------------------------------------------------- |
| `optimization`           | Existing `OptimizationOptions` applied before concrete lowering.        |
| `additionalFingerprints` | Explicit `{ id, fingerprint }` generated inputs recorded in the recipe. |

### `EmittedBoundary`

```typescript
type EmittedFileRole = 'source' | 'binding' | 'recipe' | 'asset';
type EmittedFile = { path; role; bytes: Uint8Array; text: string; sha256: string };
type EmittedBoundary = {
    profile;
    targetKey;
    abiVersion;
    generatorVersion;
    abiFingerprint;
    files: readonly EmittedFile[];
    inventory: readonly { path; role; sha256; bytes: number }[];
    recipe: AssemblyRecipe;
};
```

`files` includes the recipe file; `inventory` is the same set without bodies. The recipe is a
typed object. Stage 3 serializes it and parses it back; stage 2 never writes files.

### Generated paths and roles

Paths are relative to the staged host module, except for the recipe at the artifact root.

C:

| Path                            | Role      |
| ------------------------------- | --------- |
| `laminar_generated/bindings.h`          | `binding` |
| `laminar_generated/bindings_internal.h` | `binding` |
| `laminar_generated/bindings.c`          | `binding` |
| `laminar_generated/program.c`           | `source`  |
| `laminar_generated/bindings.json`       | `binding` |
| `build/recipe.json`             | `recipe`  |

Go (the host module's reserved directory):

| Path                                       | Role      |
| ------------------------------------------ | --------- |
| `laminar_generated/bindings/bindings.go`   | `binding` |
| `laminar_generated/bindings/program.go`    | `source`  |
| `laminar_generated/bindings/bindings.json` | `binding` |
| `build/recipe.json`                        | `recipe`  |

`bindings.json` is the canonical resolved version-1 binding map: `hosted` entries are
`{operation, symbol}`, `exports` entries are `{definition, symbol}`. It contains no signatures.

## Generated C interface

`bindings.h` is the host-facing header. `laminar_generated/program.c` implements the Laminar program and
the exported wrappers; `laminar_generated/bindings.c` implements creation, destruction and the lifecycle
guard. `bindings_internal.h` is shared by them and is not part of the host API.

```c
typedef struct lm_instance lm_instance;
typedef uint32_t lm_status;
#define LM_STATUS_OK 0u
#define LM_STATUS_DECLARED_ERROR 1u
#define LM_STATUS_FATAL 2u
#define LM_STATUS_LIFECYCLE_ERROR 3u

typedef struct { const uint8_t *data; uint64_t length; } lm_view;
typedef struct { void *context; void (*release)(void *context); } lm_owner;
typedef struct { const char *code; const char *message; } lm_failure;

/* One type per operation/export signature; readable aliases are derived from the binding symbol. */
typedef struct lm_host_line_outcome {
    lm_status status;
    union {
        struct { /* wire result */ } ok;
        struct { /* lm_e_<hash> */ } declared; /* only when the error row is nonempty */
        lm_failure failure;
    } as;
    lm_owner owner;
} lm_host_line_outcome;

typedef struct {
    void *context;
    lm_status (*host_line)(void *context, lm_view text, lm_host_line_outcome *out);
} lm_host;

lm_status lm_create(const lm_host *host, lm_instance **out, lm_failure *failure);
lm_status lm_destroy(lm_instance *instance);
lm_status app_run(lm_instance *instance, const lm_app_run_args *args, lm_app_run_outcome *out);
```

- Wire records are dependency-first structs. Their fields are `f_` followed by the lowercase
  UTF-8 hex of the source field name (for example `u32` becomes `f_753332`) and each field has a
  `/* u32 */` source-name comment. Empty records use a single reserved zero byte.
- Wire values: Unit is a `uint8_t` placeholder, Bool a `uint8_t` accepting only 0/1, U8/U32/Int/
  U64 are `uint8_t`/`uint32_t`/`int64_t`/`uint64_t`, Float is `double`, String and `Vector(U8)`
  are `lm_view`, and records are the generated structs. No numeric conversion truncates.
- Error rows are `lm_e_<error hash>` with a one-based `tag` and a union of per-case payload
  structs (`as.c1.v0`, …). Zero is not a valid case.
- Host callback records are const pointers; scalars and views are passed by value; unit
  parameters carry no payload and are omitted. The outcome pointer comes last.
- Exported wrappers put every parameter in a generated argument struct in checked order and
  omit the argument pointer when the wrapper takes no parameters.
- `lm_create` copies the host table and context, rejects a NULL missing callback, returns NULL
  in `out` on failure and uses static `lm_failure` data. The table is never mutated and the
  caller retains ownership of the context.
- `lm_destroy` is allowed from Ready, Finished and Failed. Destruction while Running returns
  `LM_STATUS_LIFECYCLE_ERROR`. C destruction frees the instance; using it again is a foreign
  lifetime violation.

### Lifecycle and entry guard

Under the `single` entry policy each instance has `Ready -> Running -> Finished | Failed` and may
run one selected exported entry exactly once. Under `repeatable`, an entry that returns or ends in
a declared error leaves the instance `Ready` for another. `lm_enter` (`enter` on Go) uses an atomic
compare-and-exchange; no lock is held across host callbacks. Nested, concurrent or post-failure
entry, and a second `single` entry, returns `LifecycleError` without executing user code. Fatal outcomes poison the instance (`Failed`).

C generated glue uses a `jmp_buf` stored in the instance so protocol failures detected deep in
conversion or host glue (invalid values, invalid statuses, traps, allocation failures) become
fatal outcomes instead of continuing with a bogus value. Cleanup on a longjmp path is
best-effort: the runtime does not unwind. Input conversion failures are detected before any
Laminar allocation and have no such residue.

## Generated Go interface

Everything is one package, `bindings`, under `laminar_generated/bindings`; `program.go` holds the
Laminar implementation so no import cycle is needed. There is no cgo.

```go
type Host interface { HostLine(text string) LmHostLineOutcome }
func New(host Host) (*Instance, *Fatal)
func (i *Instance) AppRun(args LmAppRunArgs) LmAppRunOutcome
func (i *Instance) Destroy() *Fatal
```

- Wire records are `Lm_<type hash>` structs with `F_` plus lowercase UTF-8 hex fields and
  source-name comments. Unit is `struct{}`, scalars use fixed-width Go types, String is `string`,
  `Vector(U8)` is `[]byte`.
- Each operation/export gets a readable `Lm<Name>Outcome` alias of
  `Outcome[T, E]`:

    ```go
    type Status uint32
    const (StatusOk Status = 0; StatusDeclaredError = 1; StatusFatal = 2; StatusLifecycleError = 3)
    type Fatal struct { Code, Message string }
    type Outcome[T any, E any] struct {
        Status Status
        Value T
        Error E
        Failure *Fatal
    }
    ```

    Unit results and empty error rows use `struct{}`. Error rows are `LmE_<hash>` structs with an
    exported `Case` discriminator and per-case payload fields (`C1V0`, …).

- Parameterized exports take a generated `Lm<Name>Args` struct whose fields are `A0`, `A1`, …
  The fields are values; strings and slices remain Go-managed.
- `New` rejects nil and typed-nil hosts and captures the implementation for the instance's
  lifetime. `Destroy` is idempotent; destroying a running instance returns a lifecycle `Fatal`.
- Entry state uses an atomic compare-and-swap. Panics in generated glue or host code are
  recovered at the exported method boundary into fatal outcomes (`panic`, or the reported fatal
  code/message when one was raised deliberately).
- Byte slices are deep-copied and strings are UTF-8 validated at each transfer. There are no
  producer release hooks in Go.

## Structural unions

A closed, nonempty structural union (`[Found(String), Missing]`) is a wire shape of its own, shared by
every profile. The wire graph numbers its cases from **one** in code point order of their names (the
rule error rows use), orders dependencies first (a union's payloads, and any record or union a record or
payload contains, are declared before their user) and includes the case names, discriminators and
ordered payload types in the canonical wire fingerprint, so source order never changes an identity and a
renamed case does. Wire unions are named `lm_u_<sha256>` (C), `LmU_<sha256>` (Go) and `LmU_<sha256>`
(TypeScript); checked-error rows keep `lm_e_`/`LmE_` and their own, independent numbering.

- **C** (`c-native`, `c-android`). A
  tagged struct, `uint32_t tag` plus `union { struct { ... } c<n>; ... } as` where `c<n>` is the case's
  number and fields are `v0`, `v1`, ... A nullary case is `struct { uint8_t reserved; }` (strict C11
  forbids an empty struct). `bindings.h` declares, per union: an enum of `LM_U_<FP>_TAG_<Case>` constants; per
  case a `static inline` constructor `lm_u_<fp>_<Case>(v0, ...)` that zeroes the whole value first, a
  predicate `lm_u_<fp>__is_<Case>(const T *)` and an accessor `lm_u_<fp>__get_<Case>(const T *, out0, ...)`
  that returns `false` (writing nothing) on a mismatch or `NULL` value and tolerates `NULL` out pointers;
  and per signature readable aliases (`lm_<symbol>_arg<n>`, `lm_<symbol>_result`, with `#define`s for the
  constructors, helpers and tag constants). A union parameter of a host callback is passed by `const`
  pointer. The generated conversion code checks the incoming tag before it reads the selected member and
  recursively validates and copies only the active payload; the internal (concrete) tag numbering never
  leaks, because each case is located by name.
- **Go.** A struct with `Case uint32` and typed per-case fields `C<n>V<k>`. Per union: `LmU_<fp>__Tag_<Case>`
  constants, constructors `LmU_<fp>_<Case>(v0, ...)`, `LmU_<fp>__Is_<Case>(value)` and
  `LmU_<fp>__Get_<Case>(value)` returning the payload values and a `bool` (zero values on a mismatch), plus
  aliases per signature (`Lm<Symbol>Arg<n>`, `Lm<Symbol>Result`, `..._<Case>`, `...__Get_<Case>`). Inactive
  fields are ignored on input and zero on output; strings and slices are copied at each transfer.
- **TypeScript** (`ts-node`, `ts-browser`). `laminar_generated/bindings.ts` publishes, per union, a
  discriminated type (`{ readonly tag: "Found"; readonly items: readonly [string] } | { readonly tag:
  "Missing" }`), a constructor object of the same name (`LmU_<fp>.Found(v0)`, `.Missing()`), a predicate
  object `LmU_<fp>__is`, the case names `LmU_<fp>__tags` and per-signature aliases
  (`Lm<Symbol>Arg<n>`, `Lm<Symbol>Result`). The program module imports only types from it, so the
  operations module can import the constructors without a cycle. Hosted calls and exported roots are wrapped
  by adapters that convert between `{tag, items}` and the program's internal representation by case name,
  validating the case name, the payload container, the exact arity and each payload (data properties only;
  accessors and missing or sparse tuple slots are rejected) and copying mutable byte payloads. A union is ordinary
  data and never a `LaminarThrow`. The bindings module is part of the generated inventory and build inputs.

Constructors only assemble values: they never allocate, copy a borrowed buffer or create an owner, so
payload lifetime is exactly the existing rule (inputs are borrowed for the call and deep-copied; an
outcome's owner covers every view in its active payload, including those of a union nested anywhere in it
and those inside a declared-error payload). An invalid tag (zero or out of range), a case name the union
lacks and a malformed active payload are the fatal `invalid-value`, and a host-produced owner is
released exactly once on success and on failure. Unions add no ABI change: ABI versions 1 and 2 keep their
layouts for everything else, and the generator version (part of every cache key) advanced because generated
APIs changed. The author-facing description, with the host spellings in context, is in the
[platform author guide](platform-author-guide.md#the-second-boundary-unions-and-where-compiler-work-begins).

## Copies and ownership

Inputs are borrowed only for the synchronous call. Generated glue copies foreign strings/bytes
recursively into runtime-owned values before entering Laminar. Before a host operation it copies
runtime strings/bytes into temporary facade storage (a C arena) and releases that storage after
the callback.

Variable-sized C outputs are producer-owned. Every outcome has one `lm_owner` covering all
nested string/byte views of its active payload. The consumer copies the active payload and then
calls `release(context)` exactly once if non-NULL, including on conversion failure. Generated
Laminar exports use a facade-owned arena with a generated release callback, so hosts never free
runtime allocations with a foreign allocator. Host-declared-error outputs use the host's owner
token the same way.

Every C input helper releases the fields it has already built, in reverse construction order,
before returning a conversion failure; the next enclosing helper does not release them again.

Strings are UTF-8 validated in both directions; embedded NULs are valid and Unicode is not
normalized. Floats preserve signed zero, infinities and NaN semantics (no NaN payload guarantee).
Bool accepts only 0/1 in C.

## Naming and metadata

- Generated internal C names use `lm_`; Go names use `Lm`. Record, union and error wire types use the
  full lowercase SHA-256 of the canonical wire shape, so identical structural records and unions share a
  type and distinct nominal records do not.
- Record fields are `f_`/`F_` plus the lowercase UTF-8 hex of the source name. This is injective,
  avoids keywords and handles non-ASCII names. Source-name comments make the mapping reviewable.
- Foreign symbols explicitly selected in the binding file stay readable; the generator only adds
  a `lm_`/`Lm` prefix for internal aliases and de-duplicates those aliases deterministically.
- `laminar_trap` becomes a fatal `deferred-type-error` outcome while a boundary call is active,
  in C and Go.

## What stage 3 must know

- `EmittedBoundary.files` is the complete generated input set; `build/recipe.json` is also in
  `files`. Stage 3 stages these relative paths verbatim, then stages host sources and assets
  derived from the validated assembly declaration.
- The recipe carries `profile`, `targetKey`, ABI/generator versions and fingerprint, `output`,
  `bindings`, `assets`, generated file hashes and `additionalFingerprints`. `profile` is the
  discriminant of the recipe union (there is no separate `kind`): C adds `sources`, `sourceRoots`
  and `includeRoots`; Go adds `module`; the TypeScript and direct Wasm profiles add `module`,
  `entry` and optional `operations` (direct Wasm also records `bridgeVersion`).
- Without an assembly declaration, C sources/roots contain generated inputs and the Go module is
  `"."`. With a declaration, emission includes the selected host source/module declarations.
- Generated `.c`/`.go` files must be compiled together with their bindings; C needs the
  `laminar_generated/` include root, and Go needs the generated package inside its module.
- Stage 3 must not re-emit or rewrite generated names; their fingerprints are part of the ABI.

## Runtime isolation and cleanup

Go builds an instance-owned graph of closures at creation. Direct calls, recursive functions and
first-class hosted stubs capture the same host implementation; concurrent distinct instances and
nested calls to a different instance remain isolated. The atomic per-instance entry guard rejects
re-entry and concurrent entry on the same instance. Destruction releases the host/program graph.

C uses thread-local dispatch, saving/restoring the previous instance around nested distinct-instance
calls. Runtime allocations are linked to the owning instance; ordinary releases unlink them and
destruction reclaims any remaining allocations, including ones abandoned by a fatal `longjmp`.
Facade arenas use stable non-moving blocks, so nested views survive later allocations. Producer
owners are released once even on malformed status/error payloads. Fatal strings are validated and
copied before their host owner is released; the returned failure owner can be released after
instance destruction. Foreign hosts must release every non-null returned owner, including fatal
outcomes, exactly once.

The conformance gate runs both backends in pure/dual and ordinary/optimized configurations. C uses
AddressSanitizer and UndefinedBehaviorSanitizer where supported; the Go instance-isolation fixture
also runs with the race detector when a native instrumentation toolchain is present. Version-1
contract snapshots include both complete public facades, binding maps, assembly declarations and
artifact descriptions.
