# Host bindings code generation: stage 2

Status: implemented for stage 2 of
[host bindings and artifacts](plans/host-bindings-and-artifacts-plan.md). This document
describes the generated C and Go interfaces, generated names, the outcome/lifecycle protocol,
copy/release ownership, and what stage 3 assembles. It does not describe stage 3 itself: no
manifest parsing, file staging, toolchain invocation or caching happens in `emitBoundary`.
Stage 3 is documented in [host-bindings-assembly.md](host-bindings-assembly.md).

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
typed object, not TOML. Stage 3 serializes it and parses it back; stage 2 never writes files.

### Generated paths and roles

C:

| Path                            | Role      |
| ------------------------------- | --------- |
| `generated/bindings.h`          | `binding` |
| `generated/bindings_internal.h` | `binding` |
| `generated/bindings.c`          | `binding` |
| `generated/program.c`           | `source`  |
| `generated/bindings.json`       | `binding` |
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

`bindings.h` is the host-facing header. `generated/program.c` implements the Laminar program and
the exported wrappers; `generated/bindings.c` implements creation, destruction and the lifecycle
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
typedef struct lm_line_outcome {
    lm_status status;
    union {
        struct { /* wire result */ } ok;
        struct { /* lm_e_<hash> */ } declared; /* only when the error row is nonempty */
        lm_failure failure;
    } as;
    lm_owner owner;
} lm_line_outcome;

typedef struct {
    void *context;
    lm_status (*host_line)(void *context, lm_view text, lm_line_outcome *out);
} lm_host;

lm_status lm_create(const lm_host *host, lm_instance **out, lm_failure *failure);
lm_status lm_destroy(lm_instance *instance);
lm_status app_run(lm_instance *instance, const lm_run_args *args, lm_run_outcome *out);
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

Each instance has `Ready -> Running -> Finished | Failed` and may run one selected exported
entry exactly once. `lm_enter` uses an atomic compare-and-exchange; no lock is held across host
callbacks. Nested, concurrent, repeated or post-failure entry returns `LifecycleError` without
executing user code. Fatal outcomes poison the instance (`Failed`).

C generated glue uses a `jmp_buf` stored in the instance so protocol failures detected deep in
conversion or host glue (invalid values, invalid statuses, traps, allocation failures) become
fatal outcomes instead of continuing with a bogus value. Cleanup on a longjmp path is
best-effort: the runtime does not unwind. Input conversion failures are detected before any
Laminar allocation and have no such residue.

## Generated Go interface

Everything is one package, `bindings`, under `laminar_generated/bindings`; `program.go` holds the
Laminar implementation so no import cycle is needed. There is no cgo.

```go
type Host interface { Line(text string) LmLineOutcome }
func New(host Host) (*Instance, *Fatal)
func (i *Instance) Run(args LmRunArgs) LmRunOutcome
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

- Generated internal C names use `lm_`; Go names use `Lm`. Record/error wire types use the full
  lowercase SHA-256 of the canonical wire shape, so identical structural records share a type and
  distinct nominal records do not.
- Record fields are `f_`/`F_` plus the lowercase UTF-8 hex of the source name. This is injective,
  avoids keywords and handles non-ASCII names. Source-name comments make the mapping reviewable.
- Foreign symbols explicitly selected in the binding file stay readable; the generator only adds
  a `lm_`/`Lm` prefix for internal aliases and de-duplicates those aliases deterministically.
- `laminar_trap` becomes a fatal `deferred-type-error` outcome while a boundary call is active,
  in C and Go.

## What stage 3 must know

- `EmittedBoundary.files` is the complete generated input set; `build/recipe.json` is also in
  `files`. Stage 3 stages these relative paths verbatim, then stages caller host sources and
  assets from the parsed manifest.
- The recipe carries `profile`, `targetKey`, ABI/generator versions and fingerprint, `output`,
  `bindings`, `assets`, generated file hashes and `additionalFingerprints`. C adds `sources`,
  `sourceRoots` and `includeRoots`; Go adds `module`.
- Stage 2 has no parsed manifest, so C `sources` currently contains only `generated/program.c`
  and roots `generated`; Go `module` is `"."`. Stage 3 replaces those placeholders with the
  caller's declared host sources/module while keeping the generated entries.
- Generated `.c`/`.go` files must be compiled together with their bindings; C needs the
  `generated/` include root, and Go needs the generated package inside its module.
- Stage 3 must not re-emit or rewrite generated names; their fingerprints are part of the ABI.

## Deviations from the plan

- **Current instance transport.** The existing compiler core does not thread an instance
  context through generated function bodies. C uses a `_Thread_local` current-instance pointer
  and Go uses a package-level current instance, both set only for the duration of a synchronous
  exported call. The host implementation and context are still per-instance and captured at
  creation; there is no global registration API. C supports concurrent distinct instances on
  distinct threads. Go does not support concurrent calls on _distinct_ instances in this stage;
  concurrent entry on the same instance is rejected by the atomic guard as required.
- **C trap cleanup.** Turning a C trap into a fatal outcome necessarily jumps over generated
  cleanup. The plan allows this where the runtime supports it; C reports the fatal outcome but
  does not promise to release every runtime allocation made before the trap.
- **Host failure strings.** Fatal codes/messages supplied by a C host are used directly (and
  immediately) in the fatal outcome; only generated failures use static storage.
- **Helper linkage.** Generated conversion helpers are emitted with external linkage and are not
  dead-code eliminated, so an unused helper never trips `-Wunused-function` under `-Werror`.
  Stage 4 may remove them when it formalizes reachability/caching.
- **No artifact/cache/assembly work.** There is no `artifact.json`, TOML parsing, staging,
  toolchain probe, tool invocation or caching in this stage.
