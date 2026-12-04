# Plan: `derive schema`

Status: stages 1–2 complete (2026-12-04); stages 3–5 proposed. Extracted from the
[platforms plan](platforms-plan.md#type-directed-configuration-derivation), before its phase 5.
The owner-authorized `derive schema` capability is settled there; the API names, metadata syntax
and encoding choices below are implementation recommendations, not existing language features.

## Goal and boundaries

Let a type owner authorize a portable description of a data type together with checked
construction and conversion operations. Ordinary Laminar code can traverse that description,
collect values and construct the exact nominal type. A CLI parser, configuration form and JS
decoder must share the same validation contract without knowing the application's fields ahead
of time.

This is a standalone language/library feature. Deriving or using a schema needs no platform,
hosted operation, foreign toolchain or effect. The platform integration subsequently binds an
application-supplied type and checks that its owner granted the capability. Schema work can start
independently; integration follows the platforms/effects sequencing in the parent plan.

Keep CLI flag syntax, argument tokenization, form layout, DOM operations and image output in
platform/library code. Keep foreign calling conventions and resource lifetimes in the host
bindings work. This plan supplies descriptors and checked codecs to those systems; it does not
define a new host ABI, general reflection, arbitrary compile-time execution or canvas borrowing.

## Existing foundations

| Current implementation | Change needed |
| --- | --- |
| [`frontend/impls.ts`](../../src/frontend/impls.ts) recognizes `derive`, but accepts only `eq` on opaque nominal types | Track independent derive capabilities; `schema` must not inherit `eq`'s opaque-only restriction or duplicate bookkeeping. Preserve existing equality behavior. |
| [`frontend/infer.ts`](../../src/frontend/infer.ts) represents nominal definitions, abstract imported opaque definitions and `deriveEq` | Add checked schema availability and generated operation identities without exposing opaque backing types. |
| [`module-check.ts`](../../src/module-check.ts) separates source-visible interfaces from compiler-only implementation metadata | Publish only the authorized schema interface; private constructors remain compiler implementation details. Preserve capability identity through imported aliases. |
| [`scalars.ts`](../../src/scalars.ts) defines `Int`/`U64` as 64-bit, `Float` as binary64, plus `U8`, `U32`, `Bool`, `String` and `Char` | Reuse scalar bounds/semantics; do not infer widths from a backend's storage choices. |
| Existing nominal constructors and shared typed IR | Generate ordinary checked helpers and lower them through existing ownership/error machinery rather than implement independent constructors in each backend. |

The parent platform requirement syntax and its `app.Config` namespace are proposals, not APIs
that this implementation can already call.

## Declaration and authorization

Extend the existing derive item in the defining type's own `impl`:

```laminar
type Settings := {width: U32, height: U32, title: String, preview: Bool}

impl Settings {
    derive schema
}
```

Require an explicit declaration for the public capability of each user-defined nominal type.
Structural records and supported builtin shapes derive internally by composition. An alias
preserves the target's capability and identity; it cannot grant permission to an opaque target.
The owner of an enclosing type cannot authorize inspection of someone else's opaque field.

The platforms work checks `type Config derives schema` against this capability after resolving
the application's root binding, including `import ./Settings as Config`. It must use Settings'
canonical identity, not manufacture a second Config type or ask the application to export a
name map. Platform code is checked against the abstract schema capability; generated wrappers
specialize it after requirement substitution, without a platform-to-application source import.

Report duplicate `schema` requests separately from duplicate `eq` requests. Both may appear in
one `impl`. Reject deriving on aliases, foreign types and types outside the defining scope under
the existing `impl` rules. Reserve generated member names and report collisions at the source
declaration rather than silently replacing user code.

## Initial supported data

Use a deliberately finite configuration subset, checked before adapter selection:

| Shape | First-version contract |
| --- | --- |
| `Bool`, `String` | Exact booleans and strings; no implicit truthiness or string coercion. |
| `U8`, `U32`, `Int`, `U64` | Exact integers with their declared signedness and bounds. |
| `Float` | Finite binary64 values; reject NaN and infinities. Preserve signed zero. |
| Closed records | Named fields, nested records and empty records; declaration order for traversal. Reject unknown input fields. |
| Nullary nominal unions | Enumerations with stable source case names. No payload unions initially. |
| `Option(T)` | Explicit absence/presence, composed with any supported `T`, including nested options. |
| Transparent nominal wrappers | Preserve nominal identity while describing and converting their supported backing shape. Nested nominal types must grant schema capability too. |
| Authorized opaque types | Explicit structural exposure or an owner-defined public conversion, as below. |

Defer lists, maps, tuples, arbitrary payload unions, `Char`, recursive application types and
parameterized user-defined schema declarations. The builtin `Option` composition does not require
shipping a general user-extensible derivation constraint system. Later generic support must define
conditional capabilities and specialization explicitly rather than depend on proposed `where`
clauses. These limits concern application schemas, not the implementation's descriptor collections.

Reject functions, tasks, channels, handles, lenses, linear values, unresolved type variables and
open rows anywhere in the reachable shape. Inspect through aliases and wrappers, detect cycles,
and report a path such as `Settings.renderer.callback`, with related declaration locations.
Distinguish unsupported structure from missing owner permission. Do not silently omit unsupported
fields, select a smaller schema for one backend or defer discovery to host code generation.

## Schema traversal and typed construction

Provide an opaque typed capability `Schema(T)` and a public, read-only descriptor algebra. These
are signature sketches, not call syntax: `Schema(T)` names the type of a value and appears only
in a type position, so each operation receives that value. In source, a schema is obtained from
the owner and passed explicitly:

```laminar
let settingsSchema: Schema(Settings) = Settings.schema()
let description: Descriptor = Schema.describe(settingsSchema)
```

```text
Settings.schema()                                 -> Schema(Settings)
Schema.describe(schema: Schema(T))                -> Descriptor
Schema.decode(schema: Schema(T), input: Input)    -> Result(T, ValidationErrors)
Schema.encode(schema: Schema(T), value: T)        -> Result(Input, ValidationErrors)
```

Settle the exact spelling in the first implementation stage. `Settings.schema()` uses the
existing type-qualified member form (`U8.fromInteger`, `Vector.size`): the type name is a
namespace, never a value. Either publish the operations as qualified members as written, or
define them as members of the capability so calls read `settingsSchema.describe()`,
`settingsSchema.decode(input)` and `settingsSchema.encode(value)`; both spellings select the same
binding. `decode` and `encode` are selected by the capability's type parameter rather than by a
fixed native function: semantic specialization lowers each call to the owner's generated helper,
so the capability value proves authorization without needing a runtime dispatch table. A
type-erased collection of differently typed schemas would need one, and this plan excludes it.

`Input` is the owned, portable data algebra specified below. It is distinct from arbitrary JS
objects, Laminar type representations and raw JSON. No caller can forge a `Schema(T)` by
constructing a descriptor.

Descriptors expose scalar kinds/bounds, record field names and order, enum case names, option
children, public nominal labels and validated metadata. Use stable field/case keys rather than
backend tags or layout offsets. The type parameter remains in the typed capability, not in a
runtime cast from a descriptor. Traversal requires no heterogeneous field accessor or existential
builder: consumers build an `Input` tree and pass it to the typed decoder.

Generate a specialized decoder/encoder in the owner's checking environment. It performs normal
nominal construction, including nested private helpers, and returns exactly `T`. A parser cannot
substitute an isomorphic record or a nominal type with the same spelling. Publish callable
capabilities without publishing private constructors. No unchecked dynamic-to-`T` primitive is
available to application or platform code.

Decoding validates shape, inserts defaults, validates ranges and invokes authorized conversions.
It returns structured errors with field/case paths and stable codes, plus expected shape/bounds;
libraries supply presentation text. Collect independent field errors in declaration order and
sort unknown-field errors by key. Do not include opaque backing values in diagnostics. Failure
must release intermediate values through ordinary ownership rules; no partially built `T` escapes.

Encoding validates metadata constraints too: transparent values can be constructed directly with
out-of-range fields, outside schema decoding. An encode/decode round trip succeeds for values
inside the schema's admitted domain. Deriving a schema does not refine the language's ordinary
type or promise that every existing value satisfies configuration metadata.

Keep these operations pure, synchronous, dependency-free and total for supported finite inputs.
Malformed configuration returns validation errors rather than trapping. Resource exhaustion and
compiler bugs retain the language's ordinary trap behavior. Source/host input size limits belong
to callers, with a documented common depth/size limit for generated browser decoders.

### Portable data algebra

Use the following concrete semantic shape for `Input`; this is illustrative algebra notation,
not final Laminar declaration syntax:

```text
Input =
    Bool(Bool)
  | String(String)
  | Integer(String)
  | Float(Float)
  | Record(List((String, Input)))
  | Enum(String)
  | None
  | Some(Input)
```

`Integer` carries canonical base-10 text, preserving exact values before checking a particular
scalar's bounds: optional `-`, no leading `+`, no leading zeros except `0`, and no negative zero.
`Float` carries a finite binary64 value and preserves signed zero. The public data constructors
may receive invalid text or non-finite floats; schema decoding must reject these as validation
errors. Generated encoders emit only canonical valid values.

`Record` is an ordered list of key/value pairs, not a map. This preserves duplicate keys for
rejection and gives encoders deterministic declaration order. `Enum` carries the source case
name. `None` and `Some` are explicit nodes so `None`, `Some(None)` and `Some(Some(value))` remain
distinct. An omitted record entry is different from an entry whose value is `None`.

Nominal wrappers add no layout or constructor node: they use their authorized backing schema
or public wire conversion. A bare Input tree does not carry a nominal identity; the `Schema(T)`
argument supplies that authority. Input supports recursive library storage even though recursive
application schemas, lists and tuples are initially deferred. Its internal list/pair types do
not imply schema derivation support for those application types.

### Userland JSON codecs

JSON serialization/deserialization is a primary consumer of this interface. Keep its syntax tree
separate from Input:

```text
Json =
    Null
  | Bool(Bool)
  | Number(JsonNumber)
  | String(String)
  | Array(List(Json))
  | Object(List((String, Json)))

JsonNumber = validated JSON numeric token text
```

The parser preserves number tokens rather than converting everything to binary64 first. Object
entries preserve duplicates. The JSON library owns grammar, escaping, Unicode handling, number
token validation, parsing/writing limits and formatting. Its full JSON tree can represent arrays
even before schema derivation supports application lists.

Ordinary library code traverses a descriptor to map between Json and Input:

```text
serialize(schema, value):
    Schema.encode(schema, value) -> Input -> Json -> JSON text

deserialize(schema, text):
    JSON text -> Json -> Input -> Schema.decode(schema, input)
```

These arrows propagate parse, mapping and validation errors; construction never bypasses the
typed decoder. Mapping is schema-directed: JSON strings can represent either schema strings or
enum cases, while options need a documented null/tag convention. A tagged encoding can preserve
nested options; using null for every absent option cannot. Likewise, a JSON codec chooses whether
64-bit integers are exact JSON number tokens or decimal strings for JS interoperability. It must
never round an integer through a JS number to make that choice. The JS POJO encoding specified
below is one consumer's contract, not a mandatory encoding for every JSON library.

Keep type structure and owner authorization separate from configuration policy in the API.
Expose defaults/ranges as metadata so codecs can select documented policies for missing fields,
unknown fields and application of configuration constraints. The strict configuration behavior
in this plan remains the default; additional policies need an explicit checked decode/encode
option or validation layer, not duplicated unchecked constructors. No policy may bypass scalar
bounds, nominal identity or an opaque owner's conversion. Prove this separation in stage 1
before freezing the public signatures.

The compiler supplies only the bounded, type-specific bridge between Input and T, plus the
descriptor. JSON parsing, writing and schema-directed mapping can live in userland without a
general macro system. General-purpose codecs will need the later list, payload-union, recursion
and generic derivation extensions; the initial subset already supports finite configuration data.

## Opaque types and owner conversions

For an opaque type, a plain `derive schema` is explicit authorization to expose a structural
schema and construct values from it. Document that this reveals its data shape and admits all
values allowed by that schema, even though normal source destructuring remains forbidden.
Do not infer this permission from `derive eq`, compiler-private backing metadata or a containing
type's derive. Internal private nominal names need not become public descriptor names.

For invariant-bearing opaque types, support an alternative owner-defined conversion through a
separately schema-capable public wire type. Its checked contract is:

```text
decodeWire: Wire -> Result(Opaque, ValidationErrors)
encodeWire: Opaque -> Result(Wire, ValidationErrors)
```

The owner selects this mode in the derive declaration; exact clause syntax is a stage 1 decision.
Structural and conversion modes are mutually exclusive. Check both function signatures, purity,
dependencies and wire-schema availability. The published descriptor describes Wire, never the
opaque backing. A failed owner validation is a normal path-qualified schema error. Conversion
functions run at runtime, not as arbitrary compiler plugins; no compiler execution of user code
is needed to produce a descriptor.

Require documented round-trip behavior for accepted values and test it in the owner's module;
the compiler can check signatures and effects, not prove inverse functions or termination. Opaque
diagnostic redaction remains in force. Include conversion implementation changes in artifact
invalidation even if the public wire descriptor is unchanged.

## Metadata, defaults and validation

Add a bounded declarative customization block attached to `derive schema`. Prefer a dedicated
checked form over an arbitrary function returning a schema: the compiler and host generators
need deterministic metadata before executing the application. Do not overload an unrelated
ordinary member named `schema` as an implicit hook. Finalize grammar alongside conversion clauses.

Initially support type/field labels and help text, field defaults, inclusive numeric minimum and
maximum, and enum case labels. Metadata addresses real field/case paths, including nested paths;
reject missing or duplicate paths and incompatible annotations. Labels never rename external
keys. CLI short flags, widgets and layout remain library choices. Field order remains declaration
order, independent of annotation order.

Defaults are finite literal data in the field's schema input representation. Validate their
shape, numeric bounds and range constraints at checking time using the same validation rules.
Defaults requiring an arbitrary owner conversion are deferred initially: the compiler must not
run conversion code at build time. Reject a default for such a subtree with a targeted diagnostic.
Store checked canonical defaults, not unevaluated source expressions or foreign values.

Use these shared rules across every consumer:

- An omitted required field fails unless it has a default. An omitted `Option` field defaults to
  absence, unless an explicit default overrides that rule.
- Defaults apply only to omission. Explicit absence, malformed values and out-of-range values
  do not trigger fallback. Never clamp, truncate, wrap or substitute a default after failure.
- Nested fields receive their defaults once their containing record is present. A missing
  required containing record is not synthesized from its children's defaults.
- Bounds must fit the scalar, be finite where applicable and satisfy minimum <= maximum.
  A default must satisfy the resulting constraint. Display labels/help never affect validation.

This is validation metadata, not arbitrary cross-field predicates. Owners can use the explicit
conversion mechanism when a public wire type needs additional invariant checks.

## JavaScript conversion

Generate TypeScript declarations and runtime decoders/encoders from the same checked schema.
Call the public JS shape `SettingsInput` (or platform-bound `ConfigInput`) to distinguish it from
the compiler's internal nominal value. A TypeScript annotation is never sufficient validation.

Recommended canonical external encodings:

| Schema node | JS input/output |
| --- | --- |
| Bool/String | Boolean/string primitives. |
| U8/U32 | Finite integral `number`, checked against bounds. |
| Int/U64 | Canonical base-10 strings for all values, not a number/string union; reject leading `+`, leading zeros except `0`, and negative zero. U64 rejects negatives. |
| Float | Finite `number`, preserving signed zero. |
| Record | Plain object with own data properties named by field keys. Missing/default rules apply to input; canonical output contains every field. |
| Enumeration | Case-name string. |
| Option(T) | `{tag: "None"}` or `{tag: "Some", value: TInput}`. This preserves nested options and explicit absence. An optional record field may also be omitted on input. |
| Nominal wrapper / opaque conversion | Its authorized schema shape, without internal constructor tags or backing layouts. |

Do not accept bigint, numeric strings for floats, `undefined` as an explicit field value, boxed
primitives or arbitrary coercions. Reject extra properties, including in tagged options. Inspect
own data property descriptors without invoking accessors; accept ordinary and null-prototype
records, reject class instances, symbols, cycles and accessors. Catch reflective failures at the
JS boundary. This is validation for cooperating callers, not a sandbox for hostile JS proxies.
Keys such as `__proto__` must remain data and must never mutate a decoder's prototype.

The 64-bit string choice avoids losing precision before validation. Native tokenizers and browser
forms likewise retain integer text until the shared exact parser has checked it. Float text
parsing needs one documented decimal grammar and correctly rounded binary64 behavior across
adapters; do not inherit Go/C/JS permissive parsing differences. Keep any whitespace or CLI boolean
shorthands in tokenization, before canonical input validation.

For TS/browser code, the decoder constructs values through the generated checked operations. For
Wasm/browser, JS validation produces the supported wire data and generated host bindings transfer
it to the same checked constructor. The host bindings plan owns memory, copying, errors and ABI
versions; never pass an unchecked POJO or expose a raw Wasm aggregate as this public API.
Native and JS validation must agree on admitted semantic values, defaults and error codes/paths.

## Compiler integration and caching

1. Extend derive AST/grammar and impl expansion with per-capability requests and source locations.
   Regenerate parser/editor metadata when syntax changes; preserve `derive eq` diagnostics.
2. After resolving owner types, build a backend-neutral checked schema graph keyed by canonical
   type identity. Validate support, authorization, cycles and metadata. Store source paths for
   diagnostics separately from serialized public descriptors.
3. Publish schema capability summaries and generated operation schemes through checked interfaces.
   Imported opaque types retain abstract source types. Keep backing data and constructor access
   in compiler-only implementation metadata. Do not use display names as capability identities.
4. Generate specialized ordinary helpers before shared IR lowering, with explicit references to
   nested codecs and conversion functions. Verify their types and ownership normally. Root schema
   exports and host-requested codecs before optimization; unused capabilities may still be removed.
5. Add platform requirement substitution against the same capability API, then connect host
   artifact generators. Adapter selection cannot alter schema eligibility or validation rules.

Use one semantic schema representation for Laminar descriptors, generated codecs, JS declarations
and host artifact metadata. A schema fingerprint includes canonical identities, ordered structure,
constraints, defaults, external encoding version and generator version. Build keys also track
codec/conversion code and dependencies. A label/help-only change still invalidates generated
help/forms. Do not include backend layouts or absolute source paths in portable schema identities.

Follow existing deferred-error policy. An invalid derive reports source diagnostics and exports
no usable schema capability. A caller may defer unrelated recoverable type errors under the
existing rules, but a platform requiring an unavailable schema cannot fabricate a constructor or
host interface. Strict checking rejects these errors directly; optimization/publication must not
silently select a stricter global policy.

## Stage 1 decisions and evidence

Stage 1 is a userland prototype in [`test/schema-stage1/`](../../test/schema-stage1/), exercised by
[`test/schema-stage1.test.ts`](../../test/schema-stage1.test.ts). It is ordinary Laminar source:
the compiler has no schema-specific behaviour. `Settings.lm` is an opaque type with a hand-written
`schema()` member standing in for the generated one; `Schema.lm` supplies the capability and
algebras; `Cli.lm` and `Form.lm` consume the descriptor without naming application fields; and
`Json.lm` is the separate JSON codec prototype. The tests run in dual mode because stage 1 proves
the interface, not every ownership mode.

### Settled public spellings

- The owner member is `T.schema()`, returning `Schema(T)`. The type name stays a namespace, never
  a value.
- Operations are qualified members: `Schema.describe(schema)`, `Schema.decode(schema, input)` and
  `Schema.encode(schema, value)`. The capability's storage members are compiler-private in the
  final implementation; the prototype keeps them inside the `Schema` type module and exposes
  `describe`, `decode` and the descriptor helpers, plus a `make` constructor that an owner module
  uses in place of compiler-generated construction.
- `Schema(T)` is nominal. Passing a `Descriptor`, a `Schema(U)` for another nominal `U`, or a user
  record is a type error. Only the owner can supply the `T`-producing and `T`-consuming closures.
- Results are `Schema.Result(T, E)` with `Ok` and `Err`. A failure is
  `Schema.ValidationError {path: List(String), code: String, expected: String}`; independent
  failures are collected in declaration order. `expected` is a shape description for presentation
  layers, never a rendered user message.
- Stable core codes are `shape`, `type`, `missing`, `duplicate`, `unknown`, `canonical-integer`,
  `enum-case`, `option-tag` and `unsupported`. Consumer tokenization may add codes before Input is
  built (`bool-token` and `missing-value` in the CLI prototype); those are not schema-core codes.
- Descriptor nodes are `BoolKind`, `StringKind`, `IntegerKind`, `FloatKind`, `RecordKind`,
  `EnumKind`, `OptionKind` and `NominalKind`. A record's fields and an enum's cases carry a source
  `key` and a display `label`; integer bounds are `Option(String)` canonical text. Field and case
  order is declaration order. Labels never rename keys.
- Input nodes are `IBool`, `IString`, `IInteger`, `IFloat`, `IRecord`, `IEnum`, `INone` and
  `ISome`. `IRecord` is an ordered key/value list; the other spellings are semantic and may move
  into the prelude when derivation is implemented.

### Settled customization grammar

A `derive schema` item may carry one bounded block. Each clause is one annotation of one path;
repeating a path with the same annotation is an error, and field clauses never change declaration
order:

```laminar
impl Settings {
    derive schema {
        label "Settings"
        help "Configure the image."
        field "title" label "Title"
        field "title" help "The window title."
        field "title" default "Untitled"
        field "width" min 1
        field "width" max 3840
        case "mode.compact" label "Compact"
    }
}
```

Paths are quoted source field/case keys with dots for nesting. `min`/`max` are canonical numeric
literals checked against the scalar and `min <= max`. A default is a finite literal in the
field's Input shape (booleans, strings, numbers, enum case names, `none` and `some(<literal>)`),
checked with the same bounds at declaration time and stored canonically. Metadata only validates:
labels and help never affect acceptance, and no clause is an arbitrary predicate. The compiler
rejects missing paths, duplicate paths, incompatible annotations and defaults under an owner
conversion.

### Settled opaque conversion clause

Structural exposure remains plain `derive schema` on an opaque type. The alternative is one
`wire` clause naming a schema-capable public type:

```laminar
impl Token {
    derive schema { wire PublicWire }
    fn decodeWire(wire: PublicWire): Schema.Result(Token, List(Schema.ValidationError)) { ... }
    fn encodeWire(token: Token): Schema.Result(PublicWire, List(Schema.ValidationError)) { ... }
}
```

`wire` and structural clauses are mutually exclusive. Both functions must exist with these
signatures, be effect-free, and be checked in the owner's module; `PublicWire` must be a nominal
type that itself derives a schema. The published descriptor describes `PublicWire`, never the
opaque backing. Conversion bodies run at runtime, not at build time, so defaults below a
conversion are rejected. Changes to either function body invalidate generated artifacts even when
the wire descriptor is unchanged.

### Generated names and collisions

`derive schema` reserves the member name `schema` on the target type. The compiler reports a
duplicate `schema` request separately from a duplicate `eq` request, permits both in one `impl`,
and reports a user member named `schema` at the declaration instead of replacing it. The
compiler-generated decode/encode helpers are not source-visible members; they lower as ordinary
checked functions through the shared IR.

### What the prototype proves, and what it defers

The tests cover: a descriptor-driven CLI and form model that never name `Settings` fields; typed
construction of the opaque nominal type only through `Schema(Settings)`; rejection of a
descriptor or another nominal schema in that position; missing/unknown/duplicate/mistyped input;
exact 64-bit integer tokens preserved as text; duplicate JSON keys preserved by the syntax tree;
nested options with an explicit `tag` encoding; and JSON mapping that does not synthesize defaults
or bypass decoding.

Still deferred to later stages: compiler derivation and module publication, Int/U64/Float
checking and bounds, defaults/ranges implementation, sorted unknown-key errors, full decimal
float parsing and formatting, every backend, and both ownership modes. The JSON parser is a
bounded stage 1 grammar with a documented escape set; production limits, complete Unicode
formatting and policy selection belong to the staged JSON work.

### Stage 2 decisions and evidence

Status: done (2026-12-04); see [`test/schema-stage2.test.ts`](../../test/schema-stage2.test.ts).

- **Grammar.** `derive schema` and `derive schema { wire W }` parse as before, with the wire
  target kept in `DeriveItem.clauses`. Metadata clauses are stage 3.
- **The capability library.** `Schema` is an ordinary Laminar type module supplied by the
  compiler ([`frontend/schema-library.ts`](../../src/frontend/schema-library.ts)). It is added
  to the module graph only when a file writes `derive schema`, and every module of that program
  imports it implicitly. Programs that never mention schemas keep their existing graph. The
  library is trusted and is not subject to `published` export-signature checks.
- **Generated members are source.** [`frontend/schema-derive.ts`](../../src/frontend/schema-derive.ts)
  builds a descriptor and typed decode/encode closures as ordinary Laminar source; impl
  expansion parses it back into the enclosing `impl`. The generated `schema` member also states
  its signature (`() ={![]}> Schema(T)`), so published libraries need not infer it. Decode and
  encode are closures inside `schema`, not source-visible members, and are checked and lowered
  through the shared pipeline like any hand-written function.
- **Nominal composition.** A nested nominal field composes the nested owner's public
  `Schema(U)` capability. Within a file that is `U.schema()`; across a module boundary the
  generated call is a placeholder replaced by the canonical identity of the dependency's
  `schema` member, which the checker's environment is keyed by. Private constructors never
  cross the boundary.
- **Capability publication.** `ModuleInterface.schemaMembers` maps each exported type identity
  to its `schema` member identity (following exported aliases). An imported opaque definition
  carries `capabilities.schema`. Module aliases (`import ./Settings as Config`) preserve the
  canonical identity, and same-file aliases are followed to their target; neither grants access
  to an opaque target that has no schema.
- **Diagnostics.** `schema-unsupported`, `schema-missing-permission` (distinguishing "not
  requested" from "requested but failed"), `schema-cycle`, `schema-wire`,
  `schema-member-collision`, and the host-only `schema-mode`. Tree records and options carry
  root-relative paths, and nested schema errors are prefixed with the field path. Duplicate
  `eq` and `schema` requests are reported independently.
- **Mode.** Derivation requires dual mode; a pure program reports `schema-mode` rather than
  reaching an ownership error in the library. Pure ownership is stage 4.
- **Deferred to stage 3.** Exact integer and float bounds/parsing, finite-float rejection,
  defaults/labels/ranges, sorted unknown keys, and full decimal formatting. Stage 2 rejects
  non-canonical integer text and non-canonical enum cases but does not yet range-check values.

## Delivery stages and acceptance gates

### 1. Prove the public interface

Status: done (2026-12-04); see [Stage 1 decisions and evidence](#stage-1-decisions-and-evidence).
The prototype and its tests are the evidence for the gate below.

Specify the descriptor/Input algebra, generated member names, result/error types, customization
grammar and opaque conversion clauses. Build a small record/boolean/string prototype with a
typed decoder and descriptor traversal. Write a CLI parsing consumer and a form-model consumer
against that same interface; the latter can produce control descriptions without a DOM host.

Add a userland JSON codec prototype using the separate Json and Input algebras. Specify its
option/integer mappings and show how its policy selection differs from configuration defaults.

Gate: no consumer names Settings fields in its own source; all construct the same nominal
Settings through the typed capability. Passing a descriptor or another nominal schema cannot
forge a Settings value. JSON round trips cover exact integer tokens, duplicate keys and nested
options without compiler JSON special cases or macros. This proof precedes freezing the API.

### 2. Implement derivation and module boundaries

Status: done (2026-12-04); see [Stage 2 decisions and evidence](#stage-2-decisions-and-evidence).

Add the supported scalar/record/enum/option subset, nominal composition, rejection paths and
exported capability summaries. Implement structural opaque opt-in and explicit wire conversion.
Generate checked helpers through shared IR and exercise reference evaluation first.

Gate: aliases preserve identity, missing nested permission fails, importing opaque schemas exposes
only authorized data, `eq` and `schema` coexist, and rejected recursive/linear/functional shapes
produce useful source-linked diagnostics. The feature works without selecting a platform.

### 3. Add metadata and common validation

Implement labels/help, checked paths, defaults, ranges and structured errors. Complete the exact
integer and decimal float parsing contract. Publish one backend-independent fixture corpus of
valid inputs, canonical outputs and expected validation codes/paths.

Gate: defaults, nested omissions, unknown/duplicate keys, numeric boundaries, invalid enum cases,
owner conversion failures and encode/decode domain rules pass the same corpus. Invalid metadata
is rejected at its declaration, not while rendering a form.

### 4. Generate JS and prove backend parity

Generate external TypeScript shapes and runtime validation. Run checked schema operations on
reference, C/native, Go and TypeScript paths, plus C/Emscripten browser glue when host bindings are
available. Test ordinary and optimized builds, pure and dual ownership modes where applicable.

Gate: exact Int/U64 extrema, overflow, floats including signed zero, Unicode, nested options,
accessors/prototype-sensitive keys and malformed JS objects follow the documented contract.
Compare canonical data and error codes/paths across backends. Expected failures release temporary
values, and repeated decoding neither leaks nor retains stale configuration.

### 5. Integrate application-supplied types

Connect `type Config derives schema` to platform requirement matching and generated host wrappers.
Use a Settings module imported as Config for both native CLI parsing and browser form/POJO input.
Exercise cache changes for fields, defaults, help text, conversion bodies and encoding versions.

Gate: one Config drives both native CLIs and both browser products in the parent `imageDraw`
example, without application-specific parser/UI code. All products agree on validation. Schema
tests do not substitute for that project's drawing, resource borrowing or lifecycle gates.

## Follow-up scope

Only extend the subset after the finite configuration interface and cross-backend corpus work.
Lists need input limits and collection controls; recursion needs explicit reference/depth rules;
payload unions need stable tagged encodings; generic derives need conditional capability summaries.
Schema migration/version compatibility and JSON Schema export are independent additions. None is
required to ship the initial `derive schema` capability or the parent's configuration example.
