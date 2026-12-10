# Plan: record field defaults

Status: done (2026-12-07); stages 1–4 implemented and verified. This plan is a prerequisite
for phase 3 of the
[`derive schema` plan](derive-schema-plan.md#3-add-metadata-and-common-validation). It is a
general language feature: a program can use field defaults without deriving a schema. The schema
work consumes the same checked defaults rather than defining a second mechanism.

## Goal

A nominal record type may give a field a default value:

```laminar
type Settings := {
    width: U32 = 800,
    height: U32 = 600,
    title: String = "Untitled",
}

let editor = Settings.{width: 1024}     // height and title come from defaults
let preview = Settings.{title: "Preview"}
```

The default is a closed literal value of the field's type. It fills the field when a construction
omits it and is published for schema decoding, so a missing configuration entry produces the same
value as an omitted source field.

## Decisions confirmed

Confirmed by the owner on 2026-12-04:

- The syntax is a field default in a nominal record declaration, `name: Type = literal`.
- Defaults are built into the language, not into the `derive schema` customization block.
- Only nominal types may declare defaults, and only record-shaped nominal types for now.
- Validation bounds (`min`/`max`) are out of scope. Inherent scalar ranges still apply because
  the default is checked as an ordinary value of its field type.
- Applications that need additional validation do it in ordinary code.

## Boundaries

In scope:

- fields of a nominal record type's backing record, including an `opaque` nominal type;
- omitted-field construction through the nominal type;
- checking the default as a closed literal of the field type;
- publication of checked defaults for use in other modules and in generated schemas;
- schema descriptor defaults and decoder behavior.

Not in scope:

- defaults on structural record types, type aliases, unions, tuples, function arguments or
  anonymous record annotations;
- parameterized nominal types, whose defaults would need type substitution;
- linear nominal types, whose values cannot be duplicated or silently constructed by a literal;
- default expressions that call functions, perform effects, read runtime state, use interpolated
  strings, spread records, or refer to ordinary bindings or constants;
- cross-field defaults, computed defaults and defaults that depend on other fields;
- a `Default` trait, a generated `default()` member, or any compiler execution of user code;
- validation policy beyond the field type's own admitted values.

`Option(T)` fields do not gain an implicit `None` default in ordinary construction. A field is
omitted only when it has a declared default. Schema decoding keeps its separate rule that an
omitted `Option` input means absence; an explicit field default overrides that rule.

## Existing foundations

| Current implementation | Change needed |
| --- | --- |
| Record fields parse as `name: Type` (`TypeField`, `src/frontend/ast.ts:575-580`; grammar in `src/frontend/laminar.cst`). | Add an optional `= literal` after the type. Regenerate the parser with `bun run laminar-parser`. |
| `TypeField` is also used by `NeedsItem` (`ast.ts:93-96`). | Parse permissively, then reject defaults outside a nominal record backing with a positioned diagnostic. |
| `TypeEntry` carries `name`, `type` and `loc` (`ast.ts:575-580`). | Add `default?: Linear` (or equivalent expression node) with its own source span. |
| Nominal declarations carry `backing`, `opaque`, `linear` and `args` (`ast.ts:99-124`). | Check defaults only when `backing` is a record, the declaration is nominal, and it is neither generic nor linear. |
| `resolveType` copies fields with `{...f, type}` (`src/frontend/impls.ts:1216-1221`). | Explicitly carry `default` through resolution; otherwise it is silently dropped before checking and derivation. |
| `NominalDefinition` holds the resolved `backing` and `wraps` flag (`src/frontend/infer.ts:314-335`). | Add the checked per-field defaults to the definition so construction and publication can use them. It is deep-cloned by `checkedInterface` (`src/frontend/check.ts:208-223`), so defaults must be plain, clone-safe data. |
| `notLiteral` (`src/frontend/impls.ts:1041-1153`) already defines the literal-data subset used by `const`, and there is no compile-time evaluator (`const` uses become runtime calls at `impls.ts:934-959,1404-1417`). | Extract the traversal into a shared predicate over a `Linear` node and reuse it for defaults, with the stricter no-free-name rule below. Literal-only is also what makes schema derivation possible without build-time user code. |
| A record literal is built in `infer.ts`'s record case (`:4471-4491`); `recordType` (`:3840-3849`) resolves the nominal record it is expected to be; the built record is then checked against the nominal backing through `constructorType` (`:4522-4533`, `:3977-4055`). | Fill omitted defaulted fields into that structural record before the constructor check. Do not change pattern checking (`:3631-3694`), which uses the same resolver. |
| The checker freezes the AST (`src/frontend/elaborated.ts:383-389,472-494`). | Do not append synthetic fields to the literal. Record synthesized defaults on the mutable elaboration (beside `instantiations`, `elaborated.ts:257-262`) or on the constructor scheme, keyed to the record construction. |
| Records lower as name-sorted tuples in the shared typed IR (`src/typed-ir/lower-typed.ts:693-715`); nominal wrapping is `op:'construct'` (`:823-835`); the verifier requires tuple/record arity agreement (`src/typed-ir/verify-ir.ts:1624-1632`). | Insert default values in shared typed-IR lowering before the field sort. This reaches reference, TypeScript, C and Go without a backend-specific path. |
| The legacy `desugarRecords` path rejects a record whose inferred field count differs from the written fields (`src/frontend/desugar-records.ts:29-37`; caller `src/frontend/check.ts:853-861`). | Materialize defaults before that path sees the record, or teach the legacy path the synthesized field count. |
| Record updates/spreads are a separate `update` expression (`infer.ts:5312-5455`) with move and hole rules, erased separately (`src/frontend/erase-records.ts:129-232`). | Do not model defaults as update operations or merge them with spreads; see the spread decision below. |
| Generated schema code builds a `Shape` and emits descriptors/decoders (`src/frontend/schema-derive.ts:49-54`, `:76-92`, `:416-434`, `:561-566`, `:507-527`). | Carry defaults in `Shape` record fields, emit them in both descriptor builders, and use them in the missing-field branch. |
| The schema library's `Field` is `{key, label, schema}` and `Schema.field` takes three arguments (`src/frontend/schema-library.ts:59`, `:101-103`). | Add `default: Option(Input)` alongside the description change from the [doc-comments plan](doc-comments-plan.md), and update every generated call site. |
| Derivation runs during impl expansion, before type checking (`src/frontend/impls.ts:752-779,1264-1300`). | Schema derivation must canonicalize defaults from the declaration AST itself; it cannot consult the later checker's `NominalDefinition`. |
| Module interfaces and build fingerprints describe published types. | Include defaults wherever construction semantics or generated artifacts depend on them. |

## Syntax and AST

The declaration form is:

```laminar
type Name := {
    field: Type,
    fieldWithDefault: Type = literal,
}
```

where the declaration is a nominal record declaration. In Laminar syntax, `type Name = Backing`
is an alias and `type Name := Backing` is a nominal type; defaults are allowed only in the
record backing of the latter (including `type opaque Name := { ... }`). The optional default is
parsed as an ordinary expression after `=`, but is checked against the restricted value grammar
below.

- The default expression's span covers the value, not the `=` or the field name, so diagnostics
  point at the offending part.
- A default is allowed only syntactically inside a record type. The parser does not need to
  distinguish a nominal backing from a structural record annotation; the checker does.
- A field type may itself begin with `=` in a non-replaceable lens type (`Type` in
  `src/frontend/laminar.cst` has an `= Type` alternative). The grammar must require the default's
  `=` only after the complete field type, and tests must cover `a: =Int = 5` and ordinary
  `a: Int = 5`.
- `NeedsItem` uses the same `TypeField` rule, so a default written there parses and is rejected
  as `default-position`.
- Defaults are rejected with `default-position` on a nominal declaration whose backing is not a
  record, on aliases, on unions, on tuples, on function parameter annotations and on anonymous
  structural records.
- A default written on an alias does not grant a default to its target. Construction through an
  alias to a nominal record uses the target's declaration and therefore the target's defaults.
- An empty record construction is not required by this plan. If the language already accepts
  `Name.{}`, a fully defaulted type can be built that way; otherwise constructors list at least
  the fields the expression syntax requires. Do not add new empty-record syntax only for defaults.

## Checking

### Position and type

Check each default in the declaring type's environment, with the field's type as the expected
type. Ordinary type checking applies, including nominal constructors, enum cases, option tags and
record constructors. A mismatch is reported at the default expression, not at the field name. The
diagnostic should name the field and the type so the user can find it.

Defaults are checked once, at the declaration. They are not re-checked at each construction site.

### Closed literal data

A default must be **closed literal data**: a value the compiler can understand without running
code or reading any binding.

Allowed leaves and constructors:

- number, boolean, character and non-interpolated string literals;
- tuple, record, list, vector and tag constructors whose parts are themselves closed literals;
- nullary enum cases and nominal constructors whose parts are themselves closed literals;
- `Option.None` and `Option.Some(value)` where `value` is closed literal data.

Rejected:

- function values, calls, operators and any effectful expression;
- string interpolation;
- record spreads;
- references to ordinary bindings, functions, or other `const` declarations;
- recursive or self-referential defaults.

The existing `constant-literal` predicate already rejects functions, effects and interpolation
for `const`. Extract its traversal and reuse its diagnostics, but do not reuse its allowance for
references to other constants. A default is not a module-level named value; allowing a free name
would make cross-module publication and schema canonicalization depend on separate evaluation.
This restriction can be relaxed later if defaults need to share named values.

A default may construct another nominal record with omitted defaulted fields; ordinary
construction then applies that record's defaults recursively. This is still closed literal data
because every leaf is a literal and every constructor is known statically.

### Checked representation

After checking, normalize each default to a source-location-free literal value tree. It has
leaves for booleans, strings, integers (exact digit text), floats (including signed zero) and
characters, and nodes for tuples, records, lists, vectors, options and constructor applications.
A constructor node records the canonical nominal identity and tag, never a local spelling, so
the value means the same thing in another module.

Use the same tree for construction insertion, module-interface publication, artifact
fingerprints and schema `Input` conversion. Do not keep the original `Linear` AST as the semantic
default, and do not re-parse or re-evaluate it at each use. The tree must be plain data that
`structuredClone` preserves, because published nominal definitions are cloned by the checked
interface. The schema subsystem converts only the supported subset of this tree to its own
`Input` algebra.

The AST is frozen before lowering, so construction does not literally append fields to the
source record. The checker records synthesized default values on the mutable elaboration (or on
the constructor scheme) keyed by the record construction, and shared typed-IR lowering inserts
them into the record's field name map before sorting. This keeps ownership, layout and arity
rules in one place.

Literal values keep their exact source semantics:

- integer defaults retain the written digit text (`number.int` in `src/frontend/ast.ts:273`) and
  are never rounded through a host number before checking the field's 64-bit range;
- float defaults are finite binary64 values and preserve signed zero;
- string defaults are non-interpolated and decode their escapes exactly as ordinary source
  strings do;
- character defaults are allowed in the language but the schema subsystem rejects them when it
  cannot describe them.

### Missing required fields

There is no dedicated `missing-field` language diagnostic today: an omitted field in a closed
record surfaces through record unification as `type-mismatch` (`src/frontend/types.ts:1224-1229`).
Defaults must change only the omitted-field-with-default case. Keep the existing `type-mismatch`
behavior for a missing required field in the first implementation, or add a targeted
`missing-field` diagnostic with the field path and the nominal type; do not make ordinary
required-field errors depend on the default machinery.

### Restrictions on the declaration

- **Nominal only.** Structural records and aliases cannot declare defaults. The same `TypeField`
  shape appears in both places, so this is a checker rule, not a parser rule.
- **Records only.** A nominal union, tuple, scalar wrapper or function-shaped backing cannot
  declare field defaults. The backing record must be closed; a default on a `...rest` field is
  rejected because the field set is not finite.
- **No parameters yet.** A generic nominal type cannot declare defaults. Its default would need
  substitution, aliasing and schema rules that this phase does not define.
- **No linear types yet.** A linear nominal type cannot declare defaults. Constructing a linear
  value from a repeated literal would duplicate the resource without an explicit source
  operation. A default whose field type is linear, or whose literal constructs a linear value
  anywhere in its reachable shape, is rejected as non-literal even when the declaring type is not
  itself marked linear.
- **Opaque allowed.** An opaque nominal record may declare defaults. Only its owner can construct
  it in ordinary code, but its generated schema may use the defaults when the owner authorizes
  schema exposure. The defaults stay in the private implementation metadata until the owner
  publishes a schema.

### Diagnostics

Proposed stable codes:

- `default-position`: a default appears outside a nominal record backing, including in `needs`;
- `default-literal`: the default is not closed literal data;
- `default-type`: the default does not have the field's type (if ordinary mismatch reporting is
  not already adequate);
- `default-generic`: a parameterized nominal type declares a default;
- `default-linear`: a linear nominal type declares a default;
- `schema-default-unsupported`: schema derivation cannot represent a reachable default (reported
  at the `derive schema` item, with the field path).

Each diagnostic carries the field path and a source location. The declaration remains usable
without a schema when only `schema-default-unsupported` applies.

## Construction semantics

When a record expression denotes a nominal type with declared defaults:

- every omitted field that has a default is filled with that default;
- every omitted field without a default remains an error (today `type-mismatch`; see
  [Missing required fields](#missing-required-fields));
- an explicitly provided field always wins, including when its value is an explicit `None`,
  `false` or zero;
- a provided value that fails to type-check is an error; defaults never mask malformed or
  out-of-range values;
- defaults are inserted in declaration order, regardless of the order of written fields;
- defaults are values, not effectful expressions, so insertion has no observable evaluation
  order. The value is created as part of constructing the record, like any other literal;
- a defaulted field is not optional in the record's type. Reading the field always yields a value;
  only construction may omit it.

Nominal construction is recognized in two forms:

- an explicitly qualified record expression such as `Settings.{title: "Preview"}`, which parses
  as a wrapper constructor around a structural record;
- a record literal whose expected type is the nominal type, which `recordType`
  (`src/frontend/infer.ts:3840-3849`) already resolves when the expected type is a nominal record.

A bare record literal with no nominal expected type is a structural record and receives no
defaults. The record checker builds the written structural record first and records the missing
defaults alongside the construction; the completed field set is what it checks against the
nominal backing, so the rest of constructor typing and ownership behavior is unchanged. The
synthesized values are carried through the frozen AST as described above.

If the expression contains a spread, it is an `update` expression, not a plain record, and its
move/hole rules are separate. This plan does not introduce default filling through an open-ended
spread. Stage 2 should reject relying on defaults in an expression that also contains a spread,
with a clear diagnostic. A later stage can define that a spread of the same nominal type supplies
every field it contains and defaults fill only the remaining statically known omissions.

Construction through an alias to a nominal record uses the target's defaults, because the alias
preserves identity and construction semantics. Construction inside the owner's module and outside
it behave the same for a non-opaque nominal type.

Patterns are unchanged. A pattern may omit fields exactly as it does today; defaults describe how
a missing field is filled when constructing a value, not how a value is matched. Destructuring a
value always observes the fields that construction produced.

No `T.default()` member is generated. A type whose fields all have defaults can be constructed
with an empty qualified record expression only if the language already supports one.

## Publication, caching and identity

Defaults affect construction, so they must cross module boundaries for non-opaque nominal types.
The checker should publish the checked default value (or the checked declaration that contains
it) in the type's source-visible interface. A downstream module can then fill omitted fields
without re-running the declaring module or calling an owner function.

- Store the checked canonical default on `NominalDefinition`. Non-opaque definitions are the
  ones published in a module interface (`src/module-check.ts:619-662`), so keep the defaults
  there in the same pass. Imported opaque types publish `AbstractNominalDefinition`
  (`infer.ts:295-313`), which has no field shape and must not expose defaults.
- Opaque nominal types keep their defaults in compiler-only implementation metadata. External
  construction is already unavailable, so there is nothing to publish.
- A default is not part of nominal identity, type equality or the set of values the type admits.
  Changing a default does not make two declarations different types.
- A default is part of construction behavior and generated schema metadata. Changing it must
  invalidate dependents' construction results and generated artifacts. Include the canonical
  default in the module interface revision and in the schema fingerprint.
- Publish a canonical value, not a source expression with locations and names. This keeps
  cross-module construction independent of the declaring module's local names and makes hashes
  deterministic. Serialize only the closed literal subset above.
- Since defaults are closed literals, a downstream module does not need a runtime initializer or
  a cross-module call to use them.

## Schema integration

This section is the part that phase 3 of the [`derive schema` plan](derive-schema-plan.md)
depends on. The language feature is complete before schema derivation, but the two do not run at
the same stage: `deriveSchema` runs during impl expansion, before type checking
(`src/frontend/impls.ts:752-779`). Phase 3 therefore reads defaults from the same declaration
AST and canonicalizes the closed literal syntax directly; it cannot consult the later checker's
`NominalDefinition`. The language checker separately checks the same declaration, and both paths
must use one shared literal grammar and canonicalization, including exact integer text, float
signed zero and nominal identities. In particular, an integer literal written for a `Float` field
must canonicalize to the same `Float` value the checker accepts, and a literal for a `U8`/`U32`/
`Int`/`U64` field must respect that scalar's inherent range even though user-declared bounds are
out of scope.

- `Schema.Field` becomes `{key, description: Option(String), default: Option(Input), schema:
  Descriptor}` (with the description change from the [doc-comments plan](doc-comments-plan.md)),
  and `Schema.field` takes the new argument.
- The descriptor exposes the canonical default in `Input` form. Consumers can display it, but
  the generated decoder remains the authority for using it.
- Both record-descriptor builders emit the default: `descriptorOf` for the owner's record
  (`src/frontend/schema-derive.ts:428-434`) and `decodeRecordValue` for nested structural records
  (`:561-566`). The generated `Schema.field` call sites must be updated together.
- The generated missing-field branch in `decodeField` (`src/frontend/schema-derive.ts:507-527`)
  decodes the default `Input` through the same decoder as an explicit value and inserts the
  result. It does not construct `T` through an unchecked path. A missing field with no default
  keeps the current `missing` error.
- The implicit `Option` absence rule applies only when the field has no explicit default. An
  explicit `Option.None` default is equivalent; an explicit `Option.Some(...)` default makes an
  omitted input produce `Some`.
- Defaults apply only to omission. An explicit `INone`, a malformed value or a value that fails
  scalar/range checking is an error and never falls back to the default.
- Nested fields receive their defaults when their containing record is present and decoded. A
  missing containing record is not synthesized from its children's defaults unless the containing
  field itself has a default. This matches the parent plan's omission rules.
- Encoding does not apply defaults: an encoded value contains every field. Encoding a value with
  defaults is ordinary encoding. There are no user-declared numeric bounds in this phase.
- Defaults participate in the schema fingerprint and artifact invalidation, including when the
  only change is a default value.

### Which defaults schema derivation can represent

The language checker accepts the full closed-literal subset above. Phase 3 schema derivation is
narrower because it must turn a default into the `Input` algebra at compile time without running
owner code:

- supported field shapes: `Bool`, `String`, `U8`, `U32`, `Int`, `U64`, `Float`, nullary nominal
  enums, `Option` of a supported shape, local nominal wrappers, and local nominal records whose
  reachable fields are themselves supported;
- a default of `Option.None` is representable even when the option's inner shape is an imported
  nominal type, because no inner value is needed;
- reject at the `derive schema` item when a reachable default involves an imported nominal shape
  whose input structure is not in the capability summary, a `wire` conversion, a `Char`, a list,
  a vector, a tuple, a map, a payload union, or any other shape the schema does not describe;
- report the field path and the unsupported reason with `schema-default-unsupported`. The
  language default itself remains valid;
- do not silently omit the default from the descriptor or change its meaning per backend.

If a later stage wants defaults for imported nominal fields, the schema capability summary must
publish enough canonical shape information to build the `Input` value. That is a separate
extension; this plan does not make imported defaults work.

## Delivery stages and acceptance gates

### 1. Parse and check declarations

Add the field-default syntax to `TypeField`/`TypeEntry` and regenerate the parser. Carry `default`
through `resolveType` (`src/frontend/impls.ts:1216-1221`). Factor the literal-data predicate out
of `impls.ts`. Check position, type, closed-literal shape, generics and linearity at the nominal
declaration, and store a clone-safe canonical default on `NominalDefinition`.

Gate: `type X := {a: Int = 5}` is accepted; defaults in structural records, aliases, unions,
tuples, `needs`, open records, parameterized types and linear types are rejected with the
proposed codes; functions, effects, interpolation, spreads and free names are rejected as
non-literal; ordinary type mismatches point at the default value; exact integer text and signed
zero survive canonicalization; existing programs without defaults are unchanged. Extend the
record and nominal tests (`test/records.test.ts`, `test/nominal-union.test.ts`,
`test/opaque-representation.test.ts`) and add diagnostic fixtures.

### 2. Apply defaults to construction

Fill omitted fields when a record expression denotes the nominal type, including contextually
typed literals, nested construction and aliases. Record the synthesized values on the mutable
elaboration rather than the frozen AST. Insert them in shared typed-IR lowering before the
record's name sort, and make the legacy `desugarRecords` path agree with the completed field
count. Leave patterns unchanged. Decide the spread rule as above. Exercise the reference backend
and both ownership modes where applicable.

Gate: every omitted defaulted field is filled; required omissions still fail with the existing
diagnostic; explicit values win; invalid explicit values never fall back; nested defaults and
alias construction work; defaults appear once per construction and produce ordinary values; the
typed-IR verifier sees a record whose arity matches its construction; desugar records and every
backend agree; no backend needs a default-specific lowering path.

### 3. Schema descriptors and decoding

With phase 3 of the schema plan, read the declaration AST during `deriveSchema`, carry defaults
through `Shape` record fields, extend `Schema.Field`/`Schema.field`, emit defaults from both
descriptor builders, and use them in the missing-field branch. Add the supported-shape filter and
`schema-default-unsupported`. Do not depend on the later type checker from derivation.

Gate: a descriptor exposes the same canonical default that construction uses; decoding an input
that omits a field yields the default; decoding an explicit bad value fails without fallback; an
explicit `None` is distinct from omission; nested defaults follow the parent plan's rules;
description-only and default-only changes invalidate the right artifacts; the shared fixture
corpus covers scalars, enums, options, nested records, aliases, signed zero and integer extrema.

### 4. Backend parity and publication

Run defaults through reference, C/native, Go and TypeScript paths, including optimized builds
and both ownership modes. Verify cross-module construction and cache invalidation.

Gate: all backends agree on values, omission errors and explicit-value behavior; downstream
modules observe changed defaults after a rebuild; no backend lowers a default differently from a
written literal; opaque defaults remain private except through an authorized schema.

## Changes required in the `derive schema` plan

When this plan lands, revise the parent plan's metadata section and its stage 1 "Settled
customization grammar":

- remove the `default` clause from the `derive schema` block; defaults come from the nominal
  type declaration;
- remove `min`, `max`, `label` and `help` clauses; bounds are out of scope and descriptions come
  from the [doc-comments plan](doc-comments-plan.md);
- leave `wire` as the only customization clause for now;
- add `default: Option(Input)` to the schema `Field` type and use it in the missing-field decode
  branch and the artifact fingerprint;
- restate phase 3 as consuming checked declarations rather than parsing a metadata block.

The stage 1 prototype's hand-written descriptor and field helper need the same `Field` change.
The prototype does not prove language defaults; stages 1 and 2 of this plan do, before phase 3
consumes them.

## Open decisions

Confirm these in stage 1:

1. **Closed literals without name references.** Keep the stricter rule (no other constants) for
   deterministic publication and schema canonicalization? Recommended yes.
2. **Opaque defaults.** Allow defaults in opaque nominal records for owner code and schema, while
   keeping them out of the public source interface? Recommended yes.
3. **Spreads.** Reject expressions that combine a spread with reliance on defaults until spread
   semantics are settled, then define static filling. Recommended start with rejection.
4. **Contextual literals.** If the checker permits a bare `{...}` to become a nominal value, apply
   defaults there too; otherwise restrict construction to `Name.{...}`. Recommended follow the
   checker's existing coercion rule rather than adding a new one.
5. **Implicit `Option` absence in construction.** Keep ordinary construction explicit (an omitted
   `Option` field without a default is an error) and leave the implicit-absence rule to schema
   input only? Recommended yes for this plan; a language-wide implicit `None` would be a separate
   construction rule.
6. **Imported nominal defaults.** Reject at schema derivation for now. Recommended yes; extending
   the capability summary is follow-up work.
7. **Diagnostic codes.** Use the proposed codes or fold them into existing missing/type/mismatch
   codes. Recommended keep `default-*` codes for precise tests and help text.
