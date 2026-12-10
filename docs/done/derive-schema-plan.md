# Plan: `derive schema`

Status: stages 1–5 complete at the compiler/library boundary (2026-12-05); the platform
adapter and `imageDraw` gates remain with the [platforms plan](../plans/platforms-plan.md). Extracted from the
[platforms plan](../plans/platforms-plan.md#type-directed-configuration-derivation), before its phase 5.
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
| Nullary nominal unions | Enumerations with stable source case names, in declaration order. |
| Nominal unions with payloads | Payload unions: cases carry positional values of any supported type and are ordered by case name (code-point order). A union whose cases are all nullary stays an enumeration. Added by platform-unions task 01. |
| `List(T)` | Ordered collections of any supported `T`, including lists of lists and lists of records. Added by platform-unions task 01. |
| `Option(T)` | Explicit absence/presence, composed with any supported `T`, including nested options. |
| Transparent nominal wrappers | Preserve nominal identity while describing and converting their supported backing shape. Nested nominal types must grant schema capability too. |
| Authorized opaque types | Explicit structural exposure or an owner-defined public conversion, as below. |

Lists and payload unions were deferred in the first cut and are now supported (platform-unions
task 01, [`platform-unions-01-derive-schema-lists-and-unions.md`](../plans/platform-unions-01-derive-schema-lists-and-unions.md)).
Defaults for list and union fields are not supported (`schema-default-unsupported`). Still deferred:
maps, tuples, `Vector(t)`, structural (non-nominal) unions, `Char`, recursive application types (task 04) and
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

Descriptors expose scalar kinds, record field names and order, enum case names, list element
descriptors, union case names and payload descriptors, option
children, public nominal descriptions and validated metadata. Use stable field/case keys rather than
backend tags or layout offsets. The type parameter remains in the typed capability, not in a
runtime cast from a descriptor. Traversal requires no heterogeneous field accessor or existential
builder: consumers build an `Input` tree and pass it to the typed decoder.

Generate a specialized decoder/encoder in the owner's checking environment. It performs normal
nominal construction, including nested private helpers, and returns exactly `T`. A parser cannot
substitute an isomorphic record or a nominal type with the same spelling. Publish callable
capabilities without publishing private constructors. No unchecked dynamic-to-`T` primitive is
available to application or platform code.

Decoding validates shape and invokes authorized conversions.
It returns structured errors with field/case paths and stable codes, plus expected shape text;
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
  | List(List(Input))
  | Case(String, List(Input))
```

`Integer` carries canonical base-10 text, preserving exact values before checking a particular
scalar's bounds: optional `-`, no leading `+`, no leading zeros except `0`, and no negative zero.
`Float` carries a finite binary64 value and preserves signed zero. The public data constructors
may receive invalid text or non-finite floats; schema decoding must reject these as validation
errors. Generated encoders emit only canonical valid values.

`Record` is an ordered list of key/value pairs, not a map. This preserves duplicate keys for
rejection and gives encoders deterministic declaration order. `Enum` carries the source case
name. `None` and `Some` are explicit nodes so `None`, `Some(None)` and `Some(Some(value))` remain
distinct. An omitted record entry is different from an entry whose value is `None`. `List` carries
the elements in order. `Case` carries a union case name and its positional payload values; a nullary
case of a union with payloads is `Case(name, [])`, never `Enum`, so an enumeration and a union stay
distinct kinds even for a case without values. (In the Laminar library the constructors are `IList`
and `ICase`.) The canonical binary encoding numbers the nodes 1 through 10 (tags 9 and 10 are `List`
and `Case`; see the platform author guide, "The snapshot and transport byte format").

Nominal wrappers add no layout or constructor node: they use their authorized backing schema
or public wire conversion. A bare Input tree does not carry a nominal identity; the `Schema(T)`
argument supplies that authority. Input supports recursive library storage even though recursive
application schemas and tuples are still deferred. Its internal pair types do not imply schema
derivation support for tuples.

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
Defaults are configuration policy so codecs can select documented policies for missing fields,
unknown fields and application of configuration constraints; they are specified by the separate
record field defaults plan. The strict configuration behavior in this plan remains the default;
additional policies need an explicit checked decode/encode option or validation layer, not
duplicated unchecked constructors. No policy may bypass nominal identity or an opaque owner's
conversion. Prove this separation in stage 1 before freezing the public signatures.

The compiler supplies only the bounded, type-specific bridge between Input and T, plus the
descriptor. JSON parsing, writing and schema-directed mapping can live in userland without a
general macro system. General-purpose codecs will need the later recursion and generic derivation
extensions; the subset (now including lists and payload unions) already supports finite
configuration data and message types.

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

Descriptions come from documentation comments attached to the type, record fields and enum
cases, per the [doc comments plan](doc-comments-plan.md). They are metadata only: they never
rename external keys, never affect decode/encode acceptance, and validation is unchanged when
only a description changes. Field and case order is declaration order.

Defaults are specified by the separate [record field defaults plan](record-field-defaults-plan.md),
not by this feature. Numeric bounds are out of scope: applications that need more validation do
it in ordinary code.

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
| List(T) | A plain array of `TInput` (own data elements, no holes or extra own keys). Element `i` reports the path `[..., "i"]`. |
| Payload union | `{tag: "Case", items: [a, b]}` with `items` absent for a case without values; cases are ordered by name. An unknown tag is `union-tag` (expected `A|B|C`), a wrong number of items is `case-arity` (expected `N values`), and item `i` reports the path `[..., "i"]`. |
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
Native and JS validation must agree on admitted semantic values and error codes/paths.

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
constraints, external encoding version and generator version. Build keys also track
codec/conversion code and dependencies. A description-only change still invalidates generated
help/forms. Do not include backend layouts or absolute source paths in portable schema identities.

Follow existing deferred-error policy. An invalid derive reports source diagnostics and exports
no usable schema capability. A caller may defer unrelated recoverable type errors under the
existing rules, but a platform requiring an unavailable schema cannot fabricate a constructor or
host interface. Strict checking rejects these errors directly; optimization/publication must not
silently select a stricter global policy.

## Stage 1 decisions and evidence

Stage 1 is a userland prototype in [`test/schema-stage1/`](../../test/schema-stage1), exercised by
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
  `enum-case`, `option-tag`, `integer-range`, `non-finite`, `unsupported` and, since lists and payload
  unions, `union-tag` and `case-arity`. Consumer
  tokenization may add codes before Input is built (`bool-token` and `missing-value` in the
  CLI prototype); those are not schema-core codes.
- Descriptor nodes are `BoolKind`, `StringKind`, `IntegerKind`, `FloatKind`, `RecordKind`,
  `EnumKind`, `OptionKind`, `NominalKind`, `ListKind` and `UnionKind`. A union's cases carry a
  `key`, an optional `description` and a `payload` list of descriptors, sorted by key. A record's fields and an enum's cases carry a
  source `key` and an optional `description: Option(String)`. A nominal carries its type's
  description separately from its source name. Field and case order is declaration order.
  Descriptions never rename keys.
- Input nodes are `IBool`, `IString`, `IInteger`, `IFloat`, `IRecord`, `IEnum`, `INone` and
  `ISome`. `IRecord` is an ordered key/value list; the other spellings are semantic and may move
  into the prelude when derivation is implemented.

### Settled customization grammar

There is no metadata block. Descriptions come from documentation comments attached to the type,
record fields and enum cases, per the
[doc comments plan](doc-comments-plan.md#syntax-and-association). Descriptions are never keys,
never affect acceptance correctness and never rename external keys. Field and case order is
declaration order.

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
nested options with an explicit `tag` encoding; and JSON mapping that does not bypass decoding.

Still deferred to later stages: the Int range check, full decimal float parsing and formatting,
every backend, and both ownership modes. The JSON parser is a bounded stage 1 grammar with a
documented escape set; production limits, complete Unicode formatting and policy selection
belong to the staged JSON work. Stage 3 additionally rejects non-finite Float values in schema
decoding, sorts unknown-field errors by key, and range-checks the unsigned integer scalars;
`integer-range` and `non-finite` are new schema-core codes.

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
  reaching an ownership error in the library. Pure ownership remains deferred: the capability
  stores callables and the generated decoder reuses ordered input, which needs the explicit
  sharing rules of dual mode. Stage 4 does not claim pure-mode parity.
- **Stage 3 additions.** The unsigned integer scalars are range-checked against their maximum
  when their text is decoded, non-finite Float values are rejected in schema decoding, and
  unknown-field errors are sorted by key. Stage 2 rejects non-canonical integer text and
  non-canonical enum cases. Full decimal float parsing and formatting remain deferred; the Int
  range check landed in stage 4.

### Stage 4 decisions and evidence

Status: done (2026-12-05); see [`test/schema-stage4.test.ts`](../../test/schema-stage4.test.ts).

- **External artifacts.** [`schema-js.ts`](../../src/schema-js.ts) generates a TypeScript
  declaration and a self-contained runtime validator from the same checked shape the codec
  uses. The checked shapes are published as `ModuleInterface.schemaShapes`, keyed by canonical
  identity, with nominal references already resolved so nested private types can be inlined
  without exposing constructor access. `generateSchemaArtifact(interfaces, identity, options)`
  returns `{typeName, declaration, runtime, decode, encode, module}`. The default external name
  is `<Type>Input`; stage 5 passes `ConfigInput` explicitly.
- **Canonical external encodings.** `U8`/`U32` are finite integral `number`s checked against
  their bounds; `Int`/`U64` are canonical base-10 strings; `Float` is a finite `number` and
  preserves signed zero; options are `{tag: "None"}` or `{tag: "Some", value}`; a missing
  option field is allowed on input and canonical output includes every field. Records may be
  ordinary or null-prototype objects; class instances, arrays, symbol keys, accessors, cycles
  and extra properties are rejected. Own property descriptors are inspected without invoking
  getters, and `__proto__` is written as an own data property so decoding never mutates a
  prototype. Reflective failures become a `shape` error at the boundary.
- **Validation codes and order.** The validator uses the same stable codes as the Laminar
  library (`shape`, `type`, `missing`, `unknown`, `canonical-integer`, `enum-case`,
  `option-tag`, `integer-range`, `non-finite`) plus the same declaration-order field errors and
  key-sorted unknown-field errors. Duplicate keys cannot occur in a JavaScript object, so
  `duplicate` is only produced by the `Input` algebra.
- **Integer policy.** `derive schema` does not require exact integers. With default integers the
  schema's admitted `Int` domain is the range a JavaScript number represents exactly,
  ±(2^53−1), on every backend, so native, Go and TypeScript agree; values outside it are an
  `integer-range` error rather than a rounded or trapped value. `// laminar: ints exact` (or
  `ints: 'exact'`) gives the full 64-bit domain, and the generated JavaScript artifact takes
  the same choice. The compiler-supplied `Schema` library is emitted for the program's integer
  policy, so no program is rejected merely for choosing default integers. The library prints
  negative `Int` values by remainder rather than negation, so `Int`'s minimum has no overflow
  special case.
- **Backend parity.** The stage-4 tests run one checked program on the reference evaluator, C
  at `-O0` under ASan/UBSan and at `-O2`, Go and TypeScript. They compare canonical records,
  exact `Int`/`U64` text, `Float` signed zero, Unicode strings, nested options, unknown and
  missing field errors, and repeat a failing decode forty times so the sanitized C build checks
  released intermediates. The stage also fixed `Schema.field`/`Schema.enumCase` to construct
  their nominal records as `Field.{...}`/`Case.{...}`; the bare structural literal left an
  aggregate of shared values owned, which concrete-IR verification rejects.
- **Still deferred.** Pure ownership, Wasm/browser glue and a host ABI that transfers a
  canonical external value into the compiled constructor remain with the host-bindings and
  platforms plans. The generated validator deliberately stops at the canonical external value;
  the checked Laminar decoder remains the only way to construct the nominal type.

### Stage 5 decisions and evidence

Status: compiler/library boundary done (2026-12-05); see
[`test/schema-stage5.test.ts`](../../test/schema-stage5.test.ts). The platform requirement
syntax, adapter selection, host artifact assembly and the parent `imageDraw` products are not
part of this repository yet; they remain with the platforms plan's phases 1–5. This stage
implements the part those phases consume.

- **Application type resolution.** `resolveApplicationSchema(analysis, written, options)` in
  [`schema-js.ts`](../../src/schema-js.ts) resolves a root-level requirement name. It accepts a
  type declared in the root and a module import or alias (`import ./Settings as Config`), maps
  the alias to the imported module's top-level nominal type by canonical identity, and reports
  an unknown name separately from an owner that published no schema. No second `Config` type is
  manufactured and no export map is required.
- **Generated host wrapper.** The same call produces the `ConfigInput` declaration and
  runtime validator for the resolved identity, using `generateSchemaArtifact`'s public name
  option. The wrapper contains no application-specific parsing or UI; it validates the canonical
  external encoding and stops there, so only the checked decoder constructs the nominal value.
- **One Config, generic consumers.** The stage-5 fixtures under
  [`test/schema-stage5/`](../../test/schema-stage5) are ordinary Laminar modules. `Cli.lm`
  tokenizes `--flag value`, walks the descriptor (including nominal, enum and option nodes) and
  builds `Input`; `Form.lm` produces control descriptions from the same descriptor; `Text.lm`
  supplies string helpers. A root that writes `import Settings as Config` uses the identical
  `Config.schema()` for a native-style CLI, the browser form model and the `ConfigInput`
  validator. The CLI and form path runs on the reference evaluator, sanitized and optimized C,
  Go and TypeScript. The form labels come from documentation comments; neither consumer names a
  Settings field.
- **Artifact invalidation.** `schemaFingerprint(identity, shapes)` in
  [`schema-shapes.ts`](../../src/schema-shapes.ts) follows nominal references, covers ordered
  structure, keys, enum cases and descriptions, and deliberately excludes source paths: the same
  public shape at another module path has the same fingerprint. `schemaEncodingVersion` covers
  the external encoding/generator contract. Tests show a field addition and a description-only
  change both change the fingerprint. Build keys must still include codec and owner-conversion
  bodies separately; the external C/Go build cache in `build-cache.ts` does not own schema
  artifacts.
- **Remaining platform work.** A platform still has to declare a type requirement, match it
  against this capability, select adapters without changing schema eligibility, assemble its
  host products from the artifact/fingerprint, and run the parent plan's `imageDraw` products.
  Those gates belong to the platforms and host-bindings plans; they are not claimed here.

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

Status: done (2026-12-05); stage 2/4 description work (type, record field and enum case
descriptions) landed earlier; this stage adds the U8/U32/U64 range checks, non-finite Float
rejection in schema decoding, sorted unknown-field errors by key, and the stage-3 fixture tests
([`test/schema-stage3.test.ts`](../../test/schema-stage3.test.ts)).

Descriptions come from attached documentation comments. Complete the exact integer and decimal float parsing contract. Publish one backend-independent fixture corpus of
valid inputs, canonical outputs and expected validation codes/paths.

Gate: nested omissions, unknown/duplicate keys, invalid enum cases, owner conversion failures
and encode/decode domain rules pass the same corpus. Invalid descriptions are rejected at
their declaration, not while rendering a form. The Int range check landed in stage 4; full
decimal float parsing and formatting remain deferred.

### 4. Generate JS and prove backend parity

Status: done (2026-12-05); see [Stage 4 decisions and evidence](#stage-4-decisions-and-evidence).
Pure ownership remains deferred, as recorded there.

Generate external TypeScript shapes and runtime validation. Run checked schema operations on
reference, C/native, Go and TypeScript paths, plus C/Emscripten browser glue when host bindings are
available. Test ordinary and optimized builds, pure and dual ownership modes where applicable.

Gate: exact Int/U64 extrema, overflow, floats including signed zero, Unicode, nested options,
accessors/prototype-sensitive keys and malformed JS objects follow the documented contract.
Compare canonical data and error codes/paths across backends. Expected failures release temporary
values, and repeated decoding neither leaks nor retains stale configuration.

### 5. Integrate application-supplied types

Status: done (2026-12-08). The compiler/library boundary landed 2026-12-05 (see
[Stage 5 decisions and evidence](#stage-5-decisions-and-evidence)); the platform requirement
(`type Config derives schema`), the binary `Input` transport, generated descriptor/encoder
artifacts and the `imageDraw` products were delivered by
[platforms phase 5](platforms-plan-phase5.md) stages 1–6, with the cross-adapter corpus in
`test/platforms/image-draw-corpus.ts`.

Connect `type Config derives schema` to platform requirement matching and generated host wrappers.
Use a Settings module imported as Config for both native CLI parsing and browser form/POJO input.
Exercise cache changes for fields, conversion bodies and encoding versions.

Gate: one Config drives both native CLIs and both browser products in the parent `imageDraw`
example, without application-specific parser/UI code. All products agree on validation. Schema
tests do not substitute for that project's drawing, resource borrowing or lifecycle gates.

## Follow-up scope

Only extend the subset after the finite configuration interface and cross-backend corpus work.
Lists need input limits and collection controls; recursion needs explicit reference/depth rules;
payload unions need stable tagged encodings; generic derives need conditional capability summaries.
Schema migration/version compatibility and JSON Schema export are independent additions. None is
required to ship the initial `derive schema` capability or the parent's configuration example.
