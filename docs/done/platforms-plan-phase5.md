# Plan: platforms phase 5 — application types, derivation and `imageDraw`

Status: done (2026-12-08), with CI validation of `wasm-browser` still pending (see the closure audit). Implements
[phase 5 of the platforms plan](../plans/platforms-plan.md#phase-5-application-types-derivation-and-imagedraw).
Phases 1–4 are complete. The specification work this phase consumes is in the
[schema derivation plan](derive-schema-plan.md) (stages 1–5 complete at the compiler/library
boundary) and the [host bindings plan](host-bindings-and-artifacts-plan.md) (complete). This file
turns the parent's phase-5 paragraph and gate into an implementation sequence.

The parent's architecture is settled; this plan decides the concrete mechanisms the parent left
open: requirement substitution and linking, configuration transport, opaque resource handles and
borrowing, the two browser profiles, and repeated embedded entry. Names and formats below are
decisions for this phase, not claims about the current tree.

## Scope and completion boundary

Deliver one application and one platform contract where:

- the platform requires a named application type `Config` with a `schema` capability and an entry
  `main(config, ~Canvas)`;
- the same `Config` drives native CLI parsing and browser POJO validation;
- every adapter draws into a platform-owned `Canvas` resource under bounded borrowing;
- C/native and Go/native produce executables, `ts-browser` produces a JS form/canvas module, and
  `wasm-browser` produces a Wasm/JS `draw` bundle;
- all adapters agree on configuration validation, pixel output and bounds behavior;
- changing `Config` invalidates every generated parser, form, binding and bundle artifact.

The phase does **not** add: lists/maps/payload unions/recursion in application schemas, generic
foreign callbacks, concurrent or asynchronous re-entry, host-retained borrows, resources in
exported wrapper signatures, prebuilt foreign objects, package distribution, or a real browser DOM
test harness (headless pixel-buffer tests are the gate; DOM mounting is type-checked and
documented).

## What exists now

| Piece | Current state | Phase-5 work |
| --- | --- | --- |
| Platform requirement grammar | `requires { type Config }` and value signatures written with `::`; type requirements only check root-scope presence (`src/platform.ts`, `Requirement` in `src/frontend/ast.ts`) | Add `derives schema`, requirement locations, canonical-type resolution and schema diagnostics. |
| Requirement signatures | Value signatures are checked by appending a declaration to the application root; module names in the contract are rewritten to compiler-only aliases (`preparePlatformProject`). This already matches `main :: (Config, ~Canvas)` against `fn main(config, ~canvas)` when the app imports `./Settings as Config` and `pf.Canvas`. | Preserve this mechanism; add regression tests and ensure type requirements are resolved before any schema-dependent artifact is produced. |
| `derive schema` | Stages 1–5 done. `resolveApplicationSchema(analysis, written, options)` in `src/schema-js.ts` accepts a root declaration or an import alias and returns the canonical identity, capability member and `SchemaArtifact`. `schemaFingerprint`/`schemaEncodingVersion` exist. | Call it from platform checking, expose the artifact to assembly, add a descriptor export and an Input encoder. |
| Boundary wire subset | `src/boundary/transfer.ts` supports unit, bool, U8/U32/Int/U64, Float, String, `Vector(U8)`, and closed records. It rejects lenses, opaque values, linear values, functions, tuples, unions and non-`Vector(U8)` collections. `WireShape`/`WireValuePlan` have the matching kinds. | Add an authorized `resource` wire kind and a borrowed parameter ownership mode. |
| Platform profiles | Compiler-defined `c-native`, `go-native`, `ts-node`, `emscripten-node` (`BoundaryProfile`, `profileForTarget`, manifest validation). `emscripten-node` is implemented but not advertised. | Add `ts-browser` and `wasm-browser`, their assembly sections, recipes, artifact kinds and target checks. |
| Assembly products | `executable` and `embedded`; `runProject` refuses `embedded`. C/Go/TS recipes exist in `src/boundary/emit/index.ts` and `src/boundary/assemble/assemble.ts`. | Emit TS browser modules and Emscripten browser bundles; make embedded browser products buildable but not runnable by `laminar run`. |
| Entry lifecycle | Version-1 convention `oneEntryPerInstance: true`; TypeScript exports are ordinary module functions. | Add `entryPolicy: 'single' \| 'repeatable'`, repeatable for browser products, and a repeated-draw test. |
| Record defaults | [Record field defaults](record-field-defaults-plan.md) are proposed, not implemented. The schema decoder currently reports a missing required field. | Either land the defaults prerequisite (stage 0) or remove defaults from the parent gate. This plan recommends landing the minimal slice. |

## Settled decisions

### 1. Requirement syntax and linking; no new `app` namespace

The contract spells a type requirement with its capability:

```text
platform "local:image-draw"
requires {
    type Config derives schema
    main :: (Config, ~Canvas) ={!Canvas.Draw}> ()
}
exposes [Canvas, Rgb]
```

- `Requirement` gains an optional `derives` list of identifiers and a source location. The
  grammar accepts `type Config derives schema` and a comma-separated list for future
  capabilities. Unknown derivations are a contract diagnostic.
- A type requirement still matches a root-scope name directly. `import ./Settings as Config`
  satisfies it and preserves Settings' canonical identity; no second `Config` type and no export
  map are created.
- **No source-level `app.Config` namespace is introduced in this phase.** The platform's
  `entry.lm` is appended to the application root by the existing linker, so it can name the
  required type and value directly: it passes `Config.schema()` and `main` to the platform's
  generic driver. This preserves the no-platform-to-application-source-import rule and is the
  same linking pattern as `examples/platforms/portable-cli/entry.lm`. A future source-level
  `app` namespace remains optional surface sugar.
- The platform driver is generic over the application type:

  ```text
  runInput :: (Schema(t), (t, ~Canvas) ={!Canvas.Draw}> (), Vector(U8)) ={!Canvas.Draw}> Int
  runArgs  :: (Schema(t), (t, ~Canvas) ={!Canvas.Draw}> (), String)       ={!Canvas.Draw}> Int
  ```

  The link source specializes it with `Config.schema()` and `main`. Requirement signatures are
  still checked by appending a declaration in the application root, which already resolves
  `Config` (the app's binding) and the contract's `Canvas` alias.
- Schema resolution is a pure contract step: it runs after the application is checked and before
  any schema-derived artifact is emitted. It is independent of the selected adapter; tests run
  every adapter against the same contract and assert identical acceptance and diagnostics.
  Adapter-config validation may run earlier (as today) but cannot influence schema eligibility.

### 2. Configuration transport: two host entries, one checked decoder

The host-facing wrappers are ordinary Laminar functions in `entry.lm`:

```text
platformRunArgs  :: (String) ={...}> Int      // NUL-separated argv tokens, native CLI hosts
platformRunInput :: (Vector(U8)) ={...}> Int  // canonical Input encoding, browser hosts
```

- Native C/Go hosts forward `argv[1..]` as a NUL-joined `String`; NUL cannot occur in a
  POSIX/Go argument. The platform's descriptor-driven `Cli` library tokenizes and builds
  `Schema.Input`, then calls `Schema.decode`.
- Browser hosts validate the POJO with the generated `ConfigInput` runtime, encode the canonical
  value with the generated **binary `Input` encoder**, and pass `Vector(U8)` to
  `platformRunInput`. The compiler-supplied `Schema` library gains a matching
  `Schema.decodeBytes(schema, bytes)` that parses the bytes into `Input` and then calls the same
  typed decoder.
- Both entries end at `Schema.decode(schema, input)`. The Laminar decoder remains the only way
  to construct the nominal `Config`; JS validation is an early, agreeing check used for form
  feedback and API errors.
- The binary encoding is canonical and versioned (`schemaTransportVersion`, initially 1):
  tag bytes for Bool/String/Integer/Float/Record/Enum/None/Some; length-prefixed UTF-8 strings;
  integer text preserved exactly; Float as IEEE-754 binary64 bits (so signed zero and precision
  do not depend on text parsing); records as ordered key/value pairs. Limits: 1 MiB total, depth
  64, matching the schema library's recursion limits. Malformed, truncated or over-limit bytes
  are structured `transport-*` validation errors, never traps.
- `ConfigInput` is the generated external name (`resolveApplicationSchema` already accepts a
  public-name option). The generated artifact is extended with a serializable `descriptor`
  (keys, order, enum cases and doc-comment descriptions) and `encodeInput`. The platform's
  TypeScript/JS form builder walks the descriptor; layout policy stays in platform code.
- TypeScript platform exports use host-facing types, not internal runtime classes. In particular,
  a `Vector(U8)` wrapper parameter is emitted as `Uint8Array` and converted to the runtime vector
  inside the generated wrapper. This is part of the platform export ABI; ordinary library exports
  keep their existing Laminar spellings.
- Configuration defaults, if stage 0 lands, are part of both the Laminar decoder and the JS
  runtime, so native and browser paths fill the same missing fields.

### 3. Resource model: declared handle types, borrows only through lenses

A platform-owned resource is declared with `type resource`. It is a linear, opaque nominal type
over a compiler-chosen handle scalar:

```text
// Canvas.lm
type resource Canvas

impl Canvas {
    effect Draw
    type BoundsError = [OutOfBounds({x: Int, y: Int})]

    hosted create   :: (Int, Int) => mut Canvas
    hosted putPixel :: (~Canvas, Int, Int, Rgb) ={BoundsError, !Draw}> ()
    hosted present  :: (~Canvas) ={!Draw}> ()
    hosted release  :: (mut Canvas) => ()
}
```

- `type resource Canvas` is surface sugar for a linear opaque nominal over a handle scalar. The
  compiler owns the representation (a `uint64`-shaped handle, emitted as
  `uint64_t`/`uint64`/`number`); application source cannot name it and a handle enters Laminar
  only through a hosted `create`. `linear` and `opaque` are implied rather than written;
  combining `resource` with other `type` modifiers is a diagnostic. A resource is accepted only
  in a module with platform-package authority, and applying `derive schema` to one is a
  diagnostic. The marker is published on the nominal through `ModuleInterface`
  (`resourceTypes`, keyed by canonical identity), and `impl Canvas`'s hosted operations attach
  to that type.
- The boundary learns authorized resources from the selected platform package
  (`BoundarySpec.authorizedResources`), never from a path convention or adapter symbol.
  `WireShape` gains `{ tag: 'resource'; ownerId; identity }`; the C/Go/TS plan maps it to
  `uint64_t`/`uint64`/`number`. The concrete Laminar representation remains compiler-owned, so
  no app source can name or forge a handle.
- Ownership: an owned (`mut Canvas`) resource parameter/result transfers one handle; a lens
  parameter `~Canvas` is a **borrowed** handle valid only for the synchronous host call.
  `ParameterOwnership` gains `'borrowed'`. Resources are allowed only as top-level
  parameters/results of hosted operations:
  reject them inside records, options, error payloads, exported wrappers, or as a borrowed
  result. The host must not retain a borrow past the call; the generated glue never passes a
  borrowed handle back.
- The implied linearity makes the compiler enforce single consumption: the platform driver must call
  `Canvas.release` on every path. The phase tests a deliberately leaking driver as a compile
  failure. Cleanup on a declared error path is tested with sanitized C.
- The host implementation owns the bytes behind a handle. A dishonest host can retain a handle;
  this is documented as trusted-host behavior, consistent with the parent's "the platform host is
  trusted foreign code."

### 4. Profiles, products and repeated entry

| Profile | Target | Product | Assembly section | Entry policy |
| --- | --- | --- | --- | --- |
| `c-native` | C11/native | executable | C sources/roots | single |
| `go-native` | Go/native | executable | Go module | single |
| `ts-node` | esnext/js/tsc | executable | TS module + Node driver | single |
| `ts-browser` | esnext/js/tsc with a `browser` feature | embedded module | TS module + browser entry + operations | repeatable |
| `wasm-browser` | C11 / `emscripten-browser` / emscripten | embedded bundle | C sources + JS wrapper module | repeatable |

- `profileForTarget` accepts `ts-browser` and `wasm-browser`; the CLI target list, help text and
  `loadPlatformConfig` profile allow-list learn both. `wasm-browser` requires
  `runtime: 'emscripten-browser'`, triple `wasm32-unknown-emscripten`, 32-bit little-endian and
  the emscripten compiler, mirroring the node check in `src/boundary/validate.ts`.
- `ts-browser` shares the physical target with `ts-node`; add the `browser` feature to the
  TargetConfig so `targetKey` and diagnostics distinguish them. This is an environment feature,
  not a competing layout.
- `BoundaryConventions.oneEntryPerInstance` becomes `entryPolicy: 'single' | 'repeatable'`.
  Native/Node products keep `single`; browser products are `repeatable`:
  successful completion resets the instance to `Ready`, a fatal outcome still poisons it, and the
  Wasm module sets `EXIT_RUNTIME=0`. Embedded products remain refused by `laminar run`.
- Resource handles and repeated entry are new foreign-ABI surface. Platform packages that use
  either declare `abiVersion: 2`; version-1 packages keep the existing ABI and conventions.
  `validateBoundary` accepts both, and generators branch on the declared version and profile.
- `ts-browser` is assembled with the pinned TypeScript compiler using a browser tsconfig (DOM
  lib, ES modules). `wasm-browser` is assembled with the pinned Emscripten compiler and ES module
  output. Neither needs a browser to build.
- Browser products use a small, documented canvas-target interface for tests:
  `{ width, height, put(x, y, rgba) }`, with the DOM form adapter wrapping `HTMLCanvasElement`.
  Tests compare raw RGBA buffers; screenshots are not a gate.

### 5. Prerequisite: record field defaults

The parent gate mentions defaults. The [record field defaults](record-field-defaults-plan.md)
plan is the settled mechanism and is currently unimplemented. Phase 5 lands its first slice as
stage 0: defaults on scalar/String/nullary-enum fields of a nominal record, closed-literal
checking, construction fill-in, publication in `schemaShapes`, Laminar decoder behavior and JS
runtime behavior, and fingerprint participation. Application-defined numeric min/max remain out
of scope; "ranges" in the gate are the inherent U8/U32/Int/U64 bounds.

If the owner chooses not to take stage 0, the `imageDraw` Config omits defaults and the parent
phase-5 gate's defaults item must be amended; this plan's later stages otherwise stand.

## Delivery stages

Each stage ends with targeted `bun test` coverage. The repository's full-suite policy applies:
run the named files, not the whole suite.

### Stage 0 — record field defaults (prerequisite)

Scope is the first slice in `record-field-defaults-plan.md`, not the whole plan.

1. Grammar/AST: `name: Type = literal` in a nominal record declaration; reject defaults on
   structural records, aliases, unions and tuples with source-linked diagnostics.
2. Checker: a default is a closed literal of the field's type; fill omitted fields in nominal
   construction; preserve declaration order.
3. Schema publication: `CheckedSchemaShape.record` fields gain an optional canonical default;
   `schemaShapes` and `schemaFingerprint` include it.
4. Decoders: the generated Laminar decoder and the JS runtime treat a missing entry as the
   default when one exists, otherwise `missing`. Canonical output still contains every field.
5. Tests: `test/record-defaults.test.ts` and schema cases in `test/schema-stage*.test.ts`; a
   description-only change stays non-invalidating, a default change invalidates artifacts.

Gate: a nominal record with defaults constructs correctly in source, the Laminar and JS decoders
fill the same fields, and unsupported default shapes fail at the declaration.

### Stage 1 — requirement grammar, canonical types and schema capability

1. Edit `src/frontend/laminar.cst` (`Requirement`) and regenerate `laminar-parser.ts` with
   `bun run laminar-parser`. Add `derives`/`loc` to `Requirement` in `src/frontend/ast.ts`.
2. `src/platform.ts`:
   - `PlatformRequirement` type-kind gains `derives: readonly string[]`.
   - Parse `derives` from the contract; reject unknown derivations and duplicates with
     `platform/unsupported-derivation` at the requirement location.
   - After the checked program exists, call `resolveApplicationSchema` for every
     `derives schema` requirement, passing `checked.interfaces`, `checked.rootBindings` and
     `checked.graph`. This is exactly the input shape stage 5 of the schema plan already
     consumes; add a regression test for `import ./Settings as Config`.
   - Diagnostics: distinguish an unknown name (`platform/missing-type`), an owner without a
     schema capability (`platform/missing-schema`), and an unsupported shape
     (`platform/schema-invalid`, carrying the schema plan's code/path). Missing schemas are not
     recoverable under `--type-errors defer`.
   - Return the resolved schemas (written name, canonical identity, capability member, artifact,
     fingerprint) from `preparePlatformProject`; do not put them in `BoundarySpec`.
3. `src/schema-js.ts`: add the artifact `descriptor` export now (a serializable shape tree); keep
   `resolveApplicationSchema` as the single resolver. Add a `resolveRequiredSchemas` helper that
   maps requirements to artifacts and source locations so the platform coordinator stays thin.
4. Diagnostics location: add `loc` to `Requirement` items so contract errors point into
   `platform.lm`, with a related location on the application type/entry.
5. Tests (`test/platforms/phase5-requirements.test.ts`, in-memory hosts):
   - `type Config` still works;
   - `type Config derives schema` accepts a root type, an import alias, and an owner using
     `derive schema { wire W }` (wire mode publishes a schema for the wire type);
   - missing schema, opaque owner without authorization, a function/linear/recursive field,
     duplicate derivations and unknown derivations;
   - opacity: structural `derive schema` and owner-authorized `wire` conversion both satisfy the
     requirement; an opaque type without authorization is rejected, and the published descriptor
     never exposes its backing representation;
   - the same acceptance/diagnostics under every adapter selection;
   - `main :: (Config, ~Canvas)` matches a lens-parameter `main` and preserves the application
     source position on mismatch.

Gate: contract checking remains toolchain-free; schema eligibility is adapter-independent; all
failures are source-linked in `platform.lm` or the application root.

### Stage 2 — schema transport and generated configuration artifacts

1. `src/frontend/schema-library.ts`: add `Schema.decodeBytes(schema, bytes)` and the internal
   `Input` byte parser. Keep it pure, synchronous and total for bounded input; malformed data is a
   `ValidationError` with a `transport-*` code. Add a documented `schemaTransportVersion`.
2. `src/schema-js.ts`:
   - add `descriptor` (JSON string or exported value), `encodeInput` and a plain-JS `jsModule` to
     `SchemaArtifact`; the encoder validates first, then emits canonical bytes;
   - preserve exact integer text, float bits including signed zero, enum case strings, ordered
     record keys and explicit option tags;
   - enforce the 1 MiB / depth-64 limits identically to the Laminar parser.
3. `src/schema-shapes.ts`: include `schemaTransportVersion` in `schemaFingerprint`; include
   defaults from stage 0.
4. `src/platform-project.ts`:
   - stage generated artifacts as assembly files: `laminar_generated/schema/config.ts` for
     TypeScript profiles, `laminar_generated/schema/config.js` for `wasm-browser`;
   - add a `platform-schema` fingerprint combining canonical identity, `schemaFingerprint`,
     transport version, encoding version and generated artifact hash;
   - pass it through `emitProject`'s `additionalFingerprints` and the assembly cache key.
5. `src/boundary/emit/index.ts`: include schema artifact files in the emitted inventory for the
   profiles that consume them; keep native inventories free of JS artifacts while still keying
   their builds by the schema fingerprint.
6. Tests (`test/platforms/phase5-transport.test.ts`):
   - JS validator → encoder → `Schema.decodeBytes` → typed decode on the reference evaluator, C,
     Go and TypeScript;
   - malformed/truncated/over-limit bytes, depth limits, unknown tags;
   - exact Int/U64 extrema, Float signed zero, Unicode, nested options, enum cases;
   - error code/path parity with the JS validator on accepted and rejected POJOs;
   - a transport-version change invalidates cached artifacts.

Gate: one `Config` produces the same nominal value through both native tokenization and browser
POJO validation; the checked decoder is the only constructor.

### Stage 3 — resource handles and bounded borrowing

1. Grammar/AST: add a `TypeDecl` alternative `type resource Name` to
   `src/frontend/laminar.cst`, and a `resource?: true` flag to the nominal form in `ast.ts`
   (with the backing compiler-assigned rather than written). `resource` stays contextual — it is
   meaningful only after `type`, like `impl`, `derive` and `hosted`, so it need not be reserved.
2. Checker/impls:
   - treat `type resource Name` as a linear opaque nominal over a compiler-chosen handle scalar;
     validate platform-package authority and reject other `type` modifiers, user-written
     backings, and `derive schema` on a resource;
   - publish `resourceTypes` in `ModuleInterface`, preserved through aliases and imports;
   - reject `dup`/storage/escape of a linear resource under the existing linear rules, with
     diagnostics that name the resource's implied linearity.
3. `src/platform.ts`: collect authorized resource identities from the package inventory and the
   checked interfaces; pass them to `BoundarySpec.authorizedResources`; surface them in the
   prepared project for tests/diagnostics.
4. Boundary:
   - `src/boundary/types.ts`: `WireShape` resource kind; `ParameterOwnership` `'borrowed'`;
     resource entries in `BoundarySpec`/`BoundaryConventions`; ABI 2 accept/reject rules.
   - `src/boundary/transfer.ts`: resolve authorized resources; accept `~Resource` parameters as
     borrowed; reject resources in records/options/errors/wrappers and borrowed results; report
     `boundary/resource-*` diagnostics with paths.
   - `src/boundary/validate.ts`: role rules (hosted operations only), ownership model, ABI
     version check.
5. Backends:
   - `src/backend/boundary-plan.ts`: `resource` wire plan, `uint64` handle kind.
   - `src/boundary/emit/c.ts`, `go.ts`: handle typedefs, host parameter/result spelling and
     ownership comments.
   - `src/backends/c/lower.ts`, `src/backends/go/lower.ts`: marshal the opaque value's handle.
     The spike showed concrete IR does **not** erase the nominal: a resource is a one-case
     wrapper around its handle and `~Resource` is the ordinary lens struct. The wire converters
     therefore unwrap both forms explicitly (and reject a mistagged handle).
   - `src/backends/ts/lower.ts`: hosted calls project the internal `{tag, items:[handle]}`
     wrapper and the lens's read value to the bare handle, and wrap a returned handle back into
     the wrapper; the host-facing TS handle is `bigint`. Exports still reject any
     lens/resource in the signature.
6. Tests (`test/boundary/resources.test.ts`, `test/platforms/phase5-resources.test.ts`):
   - create/borrow/present/release across C, Go and TypeScript;
   - a borrow cannot be stored, returned or exported;
   - a leaked linear canvas fails checking; a failing entry path releases once under ASan/UBSan;
   - unauthorized `resource` and resource-in-record diagnostics.

Gate: the same resource operation set runs on C/Go/TS with compiler-validated lifetime, and no
resource can cross an exported wrapper or an application-forged constructor.

Stage 3 implementation (2026-12-07): `type resource Name` parses to a linear opaque nominal
over a compiler-chosen `U64` handle; `authorizeHosted` gates the declaration to the selected
package, `ModuleInterface.resourceTypes` publishes the identities, and `BoundarySpec`
carries them as `authorizedResources`. ABI 2 adds the `resource` wire shape and the `borrowed`
ownership mode; resources resolve only at the top level of a hosted operation, and ABI 1,
exported wrappers, nested positions, and borrowed results are rejected before emission. C/Go
project the one-case wrapper and the borrow lens to `uint64_t`/`uint64`, and TypeScript projects
to/from a `bigint` handle. Checked source cannot actually nest a resource in a record because a
linear field already requires a linear type; the transfer guard remains as defense in depth.

### Stage 4 — `imageDraw` platform and native adapters

1. Add `examples/platforms/image-draw/`:
   - `platform.lm` with the contract above (`type Config derives schema`, `main` over
     `(Config, ~Canvas)`, `exposes [Canvas, Rgb]`);
   - `platform.json` with `modules`, `entries: ["platformRunArgs", "platformRunInput"]`,
     `link: { imports: [...], source: "entry.lm" }` and `c-native`/`go-native` adapters
     (`abiVersion: 2`);
   - `Canvas.lm` (`type resource Canvas`, `Draw` effect, `BoundsError`, hosted
     create/putPixel/present/release), `Rgb.lm` (transparent platform data that also writes
     `derive schema`, so Config may contain it), `Driver.lm`, `Cli.lm` (descriptor-driven token
     parser, adapted from the derive-schema stage-5 fixtures), `entry.lm`;
   - `host/c/main.c` and `host/go/main.go`: argv→NUL bytes, canvas allocation, bounds checks,
     raw RGBA output, release; a documented `LAMINAR_IMAGE_OUTPUT` path or equivalent output
     policy;
   - `Readme.md` documenting contract, flags, output, bounds and cleanup.
2. Add an application fixture (test workspace pattern):
   `app { pf: platform "../pf" }`, `import ./Settings as Config`, `import pf.Canvas`,
   `import pf.Rgb`, a `Settings` with `derive schema` (record, enum, option and defaults from
   stage 0), and `main(config, ~canvas)` that draws deterministically and handles
   `BoundsError`.
3. `entry.lm` uses the required names directly:
   `platformRunArgs(tokens) { Driver.runArgs(Config.schema(), main, tokens) }` and the Input
   variant. No `app.*` namespace and no platform-to-app import.
4. Tests (`test/platforms/phase5-native.test.ts`):
   - valid configs, defaults and nested/enum/option fields produce identical RGBA hashes on C and
     Go, ordinary and optimized;
   - out-of-range scalars, unknown/missing/mistyped fields, duplicate flags and malformed values
     produce the same codes/paths;
   - in-bounds and out-of-bounds `putPixel`, repeated draws in one process where supported, and
     sanitized cleanup on failure;
   - strict/defer behavior: missing schema or unsupported Config shape fails under both, while
     recoverable unrelated errors defer.

Gate: one application and `Config` run as native CLI executables with agreed validation, drawing
and bounds behavior, with no application-specific parsing code.

### Stage 5 — browser profiles and products

1. Profiles/manifest:
   - add `ts-browser` and `wasm-browser` to `BoundaryProfile`, `loadPlatformConfig` and
     `profileForTarget`; extend the CLI target list/help;
   - add `browser` to the TS target features; validate the Emscripten browser target in
     `src/boundary/validate.ts`;
   - add `AssemblyTSBrowserSection` (same fields as `ts-node`, kind `ts-browser`) and
     `AssemblyWasmBrowserSection` (C sources/roots + JS module/entry + assets) to
     `src/boundary/types.ts` and `src/boundary/assemble/manifest.ts`;
   - `prepareProject` derives assembly files for both and defaults the product to `embedded`.
2. Emission:
   - `src/boundary/emit/index.ts`: `ts-browser` lowers with the host module/operations like
     `ts-node` but emits an ES module entry and the schema artifact; `wasm-browser` reuses C
     lowering and C bindings, stages the platform's C host startup and JavaScript wrapper, and
     emits the schema JS artifact and recipe; add `entryPolicy: 'repeatable'`.
   - `src/boundary/assemble/assemble.ts`: compile `ts-browser` with a browser tsconfig; compile
     `wasm-browser` with pinned emcc flags (`MODULARIZE`, `EXPORT_ES6`, `EXIT_RUNTIME=0`,
     exported wrapper functions, memory growth); copy assets; return a multi-file inventory
     (`index.js`, `program.js`, `program.wasm`, schema module).
   - `runArtifact`/`runProject` continue to refuse embedded products.
3. Browser hosts under `examples/platforms/image-draw/`:
   - `host/ts-browser/index.ts`: exports `draw(canvasTarget, configInput)` and `formModel()`;
     validates/encodes with the generated schema module, sets an ambient target canvas for the
     hosted operations, calls `platformRunInput`, and restores the target; `host.ts` implements
     create/putPixel/present/release over a pixel buffer or DOM canvas.
   - `host/wasm-browser/index.js`: imports the Emscripten module factory and schema module;
     writes config bytes to MEMFS (or a heap buffer), sets canvas globals used by `EM_JS`
     operations, calls the C host `main`, and returns the buffer/status. The C host owns startup,
     as it does for `emscripten-node`.
   - The form builder walks the generated descriptor; labels come from doc comments; layout
     policy stays in the platform host.
4. Repeated entry: browser `draw` calls reuse the module/instance. Successful calls reset to
   `Ready`; a declared error does not poison; a fatal outcome does. Test two draws with different
   configs and dimensions, including one failure followed by a success.
5. Toolchain: add a CI job with a pinned Emscripten SDK and a smoke compile. Local tests detect
   `emcc` and skip with a reason; the phase is not complete until CI runs the Wasm corpus. If CI
   cannot build the pinned sysroot, `wasm-browser` is implemented but **not advertised** in the
   example manifest, following the phase-4 `emscripten-node` precedent; the parent gate then fails.
6. Tests (`test/platforms/phase5-browser.test.ts`):
   - `emit` stages both browser products without invoking a browser or toolchain;
   - `build` produces TS modules and, where available, `program.js` + `program.wasm`;
   - headless `draw` with a canvas-target shim produces the same RGBA hashes as native;
   - malformed POJOs, unknown/missing fields, enum/option/tag errors and numeric precision;
   - form control keys/labels/descriptions and descriptor-driven behavior;
   - repeated draws, failure cleanup and embedded-run refusal.

Gate: one application and `Config` produce native CLIs, a TS form/canvas module and a Wasm/JS
`draw` bundle that agree on validation, drawing output and bounds behavior. Pixel buffers are
compared; no screenshots are required.

Stage 5 implementation (2026-12-08): `ts-browser` and `wasm-browser` are boundary profiles
(`profileForTarget`, `--target ts-browser|wasm-browser` for platform `emit`/`build`, manifest
allow-list, target validation). `ts-browser` is the pinned-`tsc` target plus a `browser` feature;
its assembly section matches `ts-node` and builds with a DOM-lib ES-module tsconfig.
`wasm-browser` takes the c-native fields plus a JavaScript host `module`/`entry`; Emscripten emits
an ES module factory (`-sENVIRONMENT=web,node` so the same bundle runs headlessly) and the host
JavaScript and generated schema module are copied into `dist/`. Both products have recipe output
`module` and artifact kind `browser-module` (no execution descriptor, no executable role), and
`product` defaults to `embedded`. `BoundaryConventions.oneEntryPerInstance` became
`entryPolicy: 'single' | 'repeatable'`; browser profiles are `repeatable`, which makes the
generated C `lm_complete` return a successfully finished instance to `Ready`. The fingerprint
keeps the old `oneEntryPerInstance` key and adds `entryPolicy` only when repeatable.
Deviations: a `Vector(U8)` wrapper parameter is still the generated `Vector` class, and the
ts-browser host converts the transport `Uint8Array` itself rather than the wrapper emitting a
`Uint8Array` signature; the Wasm host reaches pixels by copying the presented frame out of the
heap instead of `EM_JS` operations. The Emscripten cache now lives under the symlink-free temporary
directory, which fixes the sysroot build that blocked `emscripten-node` locally on macOS.
CI wiring with a pinned SDK is still open (below).

### Stage 6 — conformance, cache, documentation and closure

1. `test/platforms/image-draw-corpus.ts`: one table of valid configs, invalid inputs with
   expected codes/paths, expected RGBA hashes and bounds cases. Every adapter consumes it.
2. `test/platforms/phase5-conformance.test.ts`: C, Go, TS/browser and (CI) Wasm/browser; ordinary
   and optimized; strict and defer; repeated draws where the product is repeatable.
3. `test/platforms/phase5-cache.test.ts`:
   - a `Config` field addition, description-only change, default change and wire-conversion body
     change invalidate the schema artifact and generated form/parser inputs;
   - host source changes invalidate linked builds even when Laminar output is unchanged;
   - transport/encoding version changes invalidate cached bundles;
   - changing adapters preserves schema acceptance and nominal identities.
4. Documentation:
   - `examples/platforms/image-draw/Readme.md` (products, command lines, config flags, output
     format, canvas lifetime, repeated entry, browser API);
   - update the parent plan's phase-5 status and implementation notes once the gate passes;
   - update `derive-schema-plan.md` stage 5 to record the platform/transport work now delivered;
   - document the resource declaration, transport format and ABI-2 conventions where platform
     authors will look.
5. Closure audit: check every gate bullet in the parent, list any deferred item explicitly (for
   example defaults if stage 0 is not taken, or Wasm if CI cannot validate it). Do not mark the
   phase done by silently narrowing the gate.

Stage 6 implementation (2026-12-08): `test/platforms/image-draw-corpus.ts` is the one table
(valid POJO/argv pairs with PNG and RGBA hashes, invalid inputs with CLI and JSON codes, the bounds
case) and `phase5-native`/`phase5-browser` now consume it. `phase5-conformance.test.ts` runs C and Go
(ordinary and optimized), `ts-browser` and `wasm-browser` against it, plus strict/deferred contract
acceptance on all four adapter selections, repeated draws with a failure and a bounds error on one
browser instance, and browser-versus-native pixel equality. `phase5-cache.test.ts` shows, toolchain
free, that a field addition, description change, default change and wire-conversion body change
change the schema artifact/program and build keys, that a host edit changes the key but not the
Laminar output, and that the transport/encoding versions key the `platform-schema` fingerprint.
Findings: generated Laminar output embeds source locations, so build keys are only comparable within
one workspace root; the published shape fingerprint covers descriptions (a description-only change
does invalidate the form artifact, contrary to the stage 0 note above); under strict checking an
unsupported Config field is reported as `schema-unsupported` at the declaration, and only deferral
reaches `platform/schema-invalid`. Docs: the example Readme gained a conformance and platform-author
section; the derive-schema plan's stage 5 is marked done.

Closure audit against the parent gate: native CLIs, JS form/canvas module and Wasm/JS bundle agree on
validation, pixels and bounds; unsupported fields, opacity, defaults, malformed POJOs, numeric
precision, cleanup and repeated calls have tests; `Config` changes invalidate generated artifacts.
**Open and not silently narrowed:** (1) The `wasm-browser` job in `.github/workflows/backend.yml`
pins Emscripten `6.0.5` and runs the browser and conformance tests, but it has not run yet; the Wasm
corpus has only run locally. The phase is closed on the owner's decision, with that CI run to be
validated later by the owner (adjust the pin if the action cannot provide that SDK; if it cannot
pass, `wasm-browser` should be un-advertised, as `emscripten-node` was in phase 4). (2) Application-defined numeric min/max remain out of
scope, as planned. (3) Browser DOM mounting stays type-checked only.

## Test matrix

| Concern | Native C | Native Go | TS/browser | Wasm/browser | Reference |
| --- | --- | --- | --- | --- | --- |
| Valid config + defaults | yes | yes | yes | yes | evaluator |
| Missing/unknown/mistyped fields | yes | yes | yes | yes | evaluator |
| Scalar ranges, enum cases, options | yes | yes | yes | yes | evaluator |
| Exact Int/U64, Float signed zero | yes | yes | yes | yes | evaluator |
| Malformed POJO / transport bytes | n/a | n/a | JS validator + decoder | JS validator + decoder | decoder |
| Bounds errors + cleanup | yes | yes | yes | yes | evaluator |
| Repeated draws | one-shot | one-shot | yes | yes | n/a |
| Emit without toolchain | yes | yes | yes | yes | n/a |
| Build/run | clang | go | tsc + Bun | emcc + Bun/Node | n/a |

## Risks and open decisions

- **Resource representation in concrete IR.** Stage 3 must spike whether `type resource Canvas`
  lowers to its compiler-owned handle with no extra projection. If not, add a package-authorized
  projection before the boundary lowers; do not expose it to application source.
- **Emscripten availability.** Phase 4 could not build its sysroot locally. Pin the SDK in CI and
  gate `wasm-browser` advertising on conformance evidence. A local skip is acceptable during
  development, not at phase closure.
- **Defaults scope.** Landing the minimal record-defaults slice is recommended; otherwise the
  parent gate must be amended. Application-defined min/max stay out of scope.
- **Browser packaging.** This plan uses tsc-only ES modules and Emscripten ES module output; a
  bundler (Vite is a dev dependency) is packaging sugar, not a compiler requirement. Keep it out
  unless the example needs a single-file page.
- **Resource lifetime across deferred type errors and traps.** The generated wrapper must release
  on every path; test with ASan/UBSan and a failure-then-success browser sequence.
- **Open format details:** the exact binary tag values and length framing can be settled in
  stage 2 as long as they are versioned, canonical and mirrored in both implementations.
