# Plan: opaque nominal types

Status: complete (2026-12-02); phases 1–5 complete. Implements phase 6 of the
[nominal types and type modules design](../nominal-types-and-type-modules.md#opaque),
after the [type modules plan](type-modules-plan.md). Type modules supply the module identities, interfaces and multi-file tests used here.

## Goal

Let a module expose a nominal type and operations on it while keeping its backing representation
private. The defining file can construct, inspect and borrow through the representation, including
in private helpers and other types' members. Importers can name, pass, return and borrow the whole
value, and call its public members, but cannot construct it or inspect its representation.

For a `linear opaque` type in dual mode, this closes the current escape route of consuming a
linear resource by destructuring it outside its module. Existing ownership rules then require
callers to pass the resource onward or consume it through an operation supplied by its module.
Pure mode retains its existing ownership policy; opacity does not introduce linear enforcement
where the mode does not already provide it.

Proposed multi-file acceptance example; these blocks are illustrative, not executable doc tests:

```text
// Token.lm
type opaque Token := String

impl Token {
    fn make(text) { wrap(text) }
    fn reveal(token) {
        let Token.(text) = token
        text
    }
}

// A private helper outside impl can use the backing representation.
fn wrap(text) { Token.(text) }
```

```text
// main.lm
import ./Token as T

T.reveal(T.make("secret"))    // accepted, returns "secret"
// T.("secret")             // refused: opaque construction
// let T.(text) = T.make("secret") // refused: opaque destructuring
```

An explicit public operation such as `reveal` may intentionally return representation data.
Opacity is a language abstraction boundary, not protection against the module's own API or a
host inspecting process memory.

## Decisions

### Specified or recommended by the parent design

| Question | Rule |
| --- | --- |
| Syntax | `type opaque N := T`, with parameters as usual; combined form `type linear opaque N := T`. `=` remains an alias. |
| Boundary | Adopt the recommended **defining module**, one file, rather than the `impl` block. Nested types have the same file boundary. |
| Representation access | Outside that file, hide construction, owned and borrowed destructuring, constructor lenses, record fields and field lenses. |
| Printed values | Outside the module, normal value output must hide the representation, including entry results and assertion failures. |
| Ownership properties | Keep existing `Copyable` and `Droppable` behavior, including the `linear` restriction. Opacity itself removes neither capability. |
| Equality | Transparent nominal types retain derived equality. Opaque types require an explicit request; its syntax remains to be settled. |
| Display | No new `Display` instance. Redacted diagnostic/result formatting does not make interpolation or `print` accept opaque values. |

### Adopted defaults for this plan

These fill gaps in the design and were adopted by their implementation phases.

| # | Question | Decision | Phase |
| --- | --- | --- | --- |
| P1 | How does a type ask for equality? | A `derive eq` item in its own `impl`. It requests structural equality of the backing type, not a custom comparator. Reject duplicates, unsupported derives and use on transparent types or aliases. | 1, 4 |
| P2 | Does opaque equality require opt-in inside its file too? | Yes. `==`, `!=` and `assertEqual` use one capability contract everywhere. Internal code may instead destructure and compare the backing values. | 4 |
| P3 | Can a whole-value pattern still be used? | Yes: a name, whole-value lens binding, or catch-all preserves the opaque type. `_` is subject to ordinary dropping checks. Forbid patterns that inspect or unwrap it, including structural remainder patterns. | 3 |
| P4 | When is an opaque value redacted? | Always in normal automatic value formatting, even in its defining file, as `<Token>` or `<Ast.Token>`. This avoids caller-dependent formatting in shared generic code. Internal tests can explicitly inspect backing values. | 5 |
| P5 | Can the hidden backing mention private nominal types? | Yes. Public-leak checking stops at an opaque declaration's backing, but still checks public members, aliases and exposed type arguments. | 2 |
| P6 | Is `opaque` a globally reserved word? | No; recognize it in type-declaration modifier position. Accept the documented modifier order only, and reject opaque aliases with a targeted diagnostic. | 1 |

P2 and P4 are deliberately stricter than the minimum outside-module guarantee. They are adopted
implementation defaults, extending the parent design. Custom equality methods, custom display, new copying or
dropping opt-ins, and opacity of individual members are outside this plan.

## Current integration points

These are code-reading observations, not prototype or test results. The module phase will change
some of these APIs; use its delivered equivalents rather than introducing a parallel module system.

- [`ast.ts`](../../src/frontend/ast.ts) represents nominal declarations with a backing type and
  optional `linear` flag. [`laminar.cst`](../../src/frontend/laminar.cst) is the grammar source;
  regenerate `laminar-parser.ts` and `laminar-syntax.ts` with `bun run laminar-parser`.
- [`impls.ts`](../../src/frontend/impls.ts) flattens members and constants before checking.
  Preserve declaration metadata and attach each derive request to its resolved target type before
  discarding the block. A derive item is neither a runtime definition nor an exported member.
- [`infer.ts`](../../src/frontend/infer.ts) reserves nominal headers before resolving backing
  types. `NominalDefinition` currently carries `backing`, `cases` and `wraps`; `constructorFor`,
  `bare`, `recordType` and `nominalRecord` participate in representation access. Guard contextual
  bare forms and record projection as well as explicit qualified syntax.
- [`frontend/pattern-coverage.ts`](../../src/frontend/pattern-coverage.ts) expands nominal backing
  types in `sourceDomain`. An external opaque domain must remain abstract, including in witnesses
  and unreachable-arm diagnostics.
- [`constraints.ts`](../../src/frontend/constraints.ts) derives nominal comparability with a fixed
  point over constructor signatures. Its pure-mode ownership checks also consult the same
  `impossible` flag to detect held functions. Making opaque types non-comparable by setting that
  flag would incorrectly disable copying/dropping of otherwise valid values.
- [`typed-ir.ts`](../../src/typed-ir/typed-ir.ts) exposes constructor signatures through `IRScheme`;
  `constructorsOfType`, `nominalCase` and `wrapperStep` use them for representation operations.
  [`verify-ir.ts`](../../src/typed-ir/verify-ir.ts) and
  [`specialize.ts`](../../src/specialize/specialize.ts) also reconstruct nominal properties from
  imports. Compiler-internal constructor metadata must survive source-level hiding.
- [`eval-typed.ts`](../../src/eval-typed.ts) formats `assertEqual` operands using `describe`, which
  currently receives data without a semantic type; its final result passes through
  [`runtime-values.ts`](../../src/runtime-values.ts)'s `report`.
  [`backends/ts/numeric.ts`](../../src/backends/ts/numeric.ts)'s `scalarDescribe` already accepts a
  shape. [`backends/js/emit.ts`](../../src/backends/js/emit.ts) also reports results through `report`.
  Both assertion and result paths need opacity-aware reporting.

`assertEqual` is implemented in the current tree, although the parent design's opaque section
still calls it planned. Include its actual failure strings and caught `AssertionFailed` payloads
in the printing work.

## Approach

### Separate source visibility from implementation metadata

Use the module phase's stable nominal identity and defining-module identity. Access is allowed
when the type is transparent or its owner equals the current checking module. Compare identities,
never short names, import aliases, declaration nesting, or filesystem spellings.

Keep two views of each opaque nominal type:

- The source-facing interface exposes identity, public name, arity, linearity, public members and
  capability summaries. It does not expose backing types, fields, cases or constructor schemes
  for source lookup.
- The compiler's implementation registry retains the resolved backing, all constructors, ownership
  facts and layout metadata for linking, verification, specialization and execution.

Do not delete opaque constructors from the whole-program IR import table. Do not install the full
implementation definition into the importer's ordinary source resolver merely because layout
needs it. Prefer an explicit abstract nominal interface variant to a fake empty backing union:
an opaque type is not publicly known to be empty or to have any particular cases.

Public-leak validation visits exported schemes, aliases, bounds/effects where they carry types,
and transparent representations as in the module plan. It does not traverse an opaque backing
as public API. Its public parameter arity and the arguments of each exported application remain
visible: `Token(Hidden)` in an exported scheme still leaks a private `Hidden`. A public method
returning a private backing type is likewise a leak; declaring the holder opaque does not exempt
its methods. A transparent wrapper may publicly hold an opaque public type without exposing that
type's private backing.

Export ownership/capability summaries computed in the declaring module so an importer need not
inspect hidden types. Preserve the current conservative treatment of nominal type arguments and
pure/dual mode policy; changing phantom-parameter ownership precision is separate work.

### Guard all representation operations

Centralize the access decision and use it before reading representation metadata or generating
source elaborations. Audit each route, rather than relying solely on qualified name resolution:

| Route | External behavior |
| --- | --- |
| Qualified scalar, tuple, record or union construction | Refuse, including constructor references if supported. |
| Bare record/tag with an already known opaque expected type | Refuse implicit nominal construction; do not fall back to a structural value. |
| Qualified or contextual owned pattern, in a parameter, `let` or `match` | Refuse inspection even if the pattern binds no payload. |
| Borrowed constructor pattern or wrapper lens | Refuse before restoration/replaceability checking. |
| Field read, assignment, field lens or nested field path | Refuse at the first opaque representation step. Replacing or borrowing the whole value remains legal. |
| Record spread/update | Refuse implicit unwrapping, including spread into a structural record. |
| `...rest` on an opaque union | Refuse creation of a structural remainder, even if it would contain every case. |
| Name/catch-all binding of the whole value | Accept with its opaque type and existing ownership restrictions. |
| Public function/constant access | Accept from the checked interface; do not recheck its implementation as caller source. |

A known opaque type must not be treated as an unknown structural record or union. Structural
operations inferred without a nominal context can still fail through ordinary type mismatch, but
must never cause an opaque value to unify with its backing. Bare tags without opaque context keep
their existing structural/prelude meaning.

Coverage treats external opaque values as abstract: catch-alls cover the whole value, and an empty
match cannot be justified by a hidden empty backing. Diagnostics and suggestions must not list
hidden cases, fields or private backing names. Tests in the declaring file retain representation
access; an external test module has only importer privileges. `rejects` blocks inherit that same
file identity, not a fresh module boundary.

### Derive equality without coupling it to ownership

Separate the structural facts used for ownership from the public equality capability. The current
function-containing summary must remain available to pure-mode copying/dropping checks even when
an opaque type has no equality opt-in.

Compute comparability by a monotone fixed point over the nominal graph, seeded with opaque types
without `derive eq` as unavailable. A transparent type, or an opted-in opaque type, is comparable
only when its stored fields are comparable. Propagate parameter requirements through recursive
groups. A hidden opaque child without opt-in blocks its parent's automatic equality too; being in
the same file does not grant a separate equality instance under P2.

Validate an explicit derive at its item location. Function fields, non-comparable hidden children,
and other impossible backings make it an error; generic fields produce parameter obligations at
use sites. Allow mutually recursive derives when the fixed point supports them. Derived equality
does not override ownership: linear values still cannot be duplicated or discarded by equality.

Use the same summaries in inference, typed IR verification and specialization. Missing opaque
metadata must not fall through to today's generic `type.args` comparability fallback. Add verifier
regressions for forged equality calls and bounds; a rejected source operation must not become
accepted merely because constructors remain in the internal program.

### Preserve opacity through value reporting

Carry nominal identity and an opacity marker far enough to recognize an opaque value at every
automatic reporting site. Choose a shared, serializable reporting descriptor derived from semantic
types and nominal metadata, before representation lowering erases that information. For the
reference evaluator, use typed reporting or attach equivalent nominal metadata to values; a bare
case tag is insufficient because unrelated types may share it.

Stop formatting at an opaque node and emit its public marker without descending into payloads.
Recurse normally through enclosing tuples, records, lists, vectors, transparent nominals and
structural error payloads. Preserve identity when a wrapper or single-case union is optimized away,
and preserve nested markers in generic helpers and containers. Disambiguate public names when
necessary without printing canonical filesystem IDs or private backing names.

Apply this to entry-result presentation, assertion failure messages, caught assertion strings,
uncaught error payloads and test-runner output. Redaction must happen before a message becomes a
normal `String`; hiding it only at the final CLI renderer would leave caught assertion messages
as a bypass. Keep raw internal values for execution, comparison and cleanup; never replace a live
value with its marker. Public module operations may explicitly return formatted backing data.

Compiler IR dumps and host ABI reflection are distinct from normal language value output. Document
that opacity does not hide compiler layouts from a host; retain any handle/ABI conventions already
provided by host exports. Inspect each supported backend's reporting paths, including those that
currently emit only a fixed assertion message, and add redaction wherever values are emitted.

## Phases

Each phase ends with targeted tests and type checking. The feature is complete only after the
cross-module and output gates; parsing `opaque` alone provides no abstraction guarantee.

### 1. Syntax and declaration metadata

Add `opaque` to nominal AST declarations and reserved type headers, resolved definitions and the
module phase's nominal registry. Parse parameterized and `linear opaque` forms. Implement P1's
derive item syntax, retain its target and location through `impl` flattening, and defer capability
validation until declarations resolve. Regenerate parser outputs; update syntax diagnostics and
the editor/highlighting integration used by the module phase.

Tests: all documented forms; nested declarations; modifier order; opaque aliases refused;
duplicate/unknown derives and invalid placement; existing identifiers and transparent declarations
unchanged; metadata retained through recursive headers and reordered `impl` blocks.

Phase 1 results (2026-12-01):

- Added contextual `opaque` and `linear opaque` declaration forms, including parameters and
  nested declarations. Opaque aliases report `opaque-alias`; reversed modifiers have a targeted
  syntax explanation. Existing `opaque`/`derive` identifiers remain usable.
- `derive eq` is attached to the resolved nominal declaration by `impl` expansion, carrying its
  item location in `deriveEq`. It produces no runtime definition or public member. Unknown,
  duplicate, misplaced and transparent-type requests report `invalid-derive`; aliases retain the
  existing `impl-alias` diagnostic. Backing comparability validation remains for phase 4.
- `opaque` and `deriveEq` survive recursive reserved headers, resolved definitions, checked
  interfaces, canonical module renaming and the linked nominal registry, including unused empty
  types. Parser and syntax-highlighting outputs were regenerated.
- Validation: `bunx tsc --noEmit` passed. The opaque syntax, module graph, highlighting, linear
  and diagnostic suites passed (227 tests). Existing impl/module/highlighting/linear suites had
  514 passing tests and four pre-existing documentation-example failures: `test/impl.test.ts`
  reads `docs/type-inference.md`, which has moved to `docs/done/type-inference.md`. Excluding
  that documentation-example group, all 469 impl tests passed.

This phase records declarations only; imported abstraction, representation restrictions, equality
capabilities and output redaction are intentionally left to phases 2–5.

### 2. Abstract imported interfaces

Extend module interface construction/import with the abstract nominal view and compiler-only full
definition registry. Export capability facts without exposing representation names. Adapt public
type-leak validation to P5 and ensure aliases resolve in their defining file. Keep constructor and
linearity metadata available in linked IR.

Tests: hidden private backing accepted, the same backing on a transparent export rejected;
private leaks through public methods, aliases and type arguments still rejected; public nested
types/members remain reachable; imported constants may carry opaque data; aliases, `exposing`,
diamond imports and transitive public types preserve identity and opacity. An unused opaque type
must retain flags even when no constructor is referenced.

Phase 2 results (2026-12-01):

- Imported opaque declarations use an explicit `abstract` definition containing arity, opacity,
  linearity, derive metadata and structural capability summaries. Their source interface has no
  backing, cases, wrapping flag or constructor schemes. Private declarations are kept out of the
  ordinary imported type resolver, while a separate compiler-only registry retains every full
  definition and constructor for verification, linking and execution, including private linear
  constructors and unused empty opaque types.
- Public-leak checking stops at opaque backings. Transparent backings, public methods, aliases,
  visible type arguments, needs and thrown payloads retain their existing leak checks. Public
  nested types and members, imported constants, aliases, exposing and transitive/diamond identities
  remain usable.
- Checked aliases retain canonical declaring-scope syntax and resolve private alias dependencies
  only through compiler metadata during alias expansion. This preserves existing effects, row
  behavior and erased private arguments without giving those private types an importer spelling.
  Union declaration ordering follows the same private alias chain. Defining-scope alias validation
  now also receives the active pure/dual policy.
- Inference consumes exported structural capability facts without reading opaque constructors;
  generic obligations and pure-mode function copying restrictions propagate through transparent
  holders. The separate equality opt-in contract remains phase 4 work.
- Validation: `bunx tsc --noEmit` and `git diff --check` passed. The opaque interface/syntax,
  module graph/scope/interface/integration, linear and diagnostic coverage suites passed (101 tests),
  including 14 new opaque interface regressions. Typed IR verification and reference execution are
  exercised by the interface tests; the existing module integration suite also checks emitters,
  CLI execution and host metadata.

Dedicated representation-access diagnostics and the full operation audit remain in phase 3;
equality opt-in and output redaction remain in phases 4–5. This phase establishes the interface
boundary and does not claim the complete opacity guarantee yet.

### 3. Representation access and diagnostics

Introduce the shared module access check and apply the operation audit above. Make external
coverage abstract. Preserve normal same-file inference, recursion, field ownership and lens rules.
Add a proposed `opaque-representation` diagnostic for forbidden construction or inspection, pointing
at the use and public declaration with advice to use an exported operation. Register final codes
with diagnostic coverage; use existing ownership diagnostics for whole-value copying/dropping.

Tests: every row of the operation table, owned and borrowed, with wrappers over scalars, tuples,
records, lists and unions; contextual bare forms; mixed qualified/bare match arms; partial patterns;
nested access through transparent parents; spread/update; structural remainders; hidden-case
suggestions and coverage witnesses. Pair external rejection cases with successful same-file helper
and sibling-`impl` cases. Use multi-file fixtures, since imports are unavailable inside `rejects`.

Phase 3 results (2026-12-01):

- Added a centralized representation-access guard using the canonical source definition view:
  imported opaque identities are abstract, while all code in the declaring file retains full
  nominal definitions. Compiler-only constructor metadata never grants source access. Guards
  cover qualified and contextual construction, owned/borrowed parameter, let and match patterns,
  constructor lenses, fields and nested field paths, assignments, spreads/updates and structural
  union remainders. Whole-value names, catch-alls, loans and replacement retain existing rules.
- Added `opaque-representation` with exported-operation advice and a file-qualified link to the
  public declaration. The declaration's source excerpt is suppressed because the same line can
  contain hidden cases, fields or private backing names. Borrowed record/remainder shape checks
  now run during inference after the opacity guard; their transparent-type diagnostics remain,
  with the borrowed-record fixture now highlighting the complete pattern.
- Audited coverage: abstract imported definitions already produce an unknown domain rather than
  expanding backing constructors. Regression tests prove that even a hidden empty backing cannot
  justify an empty coverage set; whole-value catch-alls cover the abstract domain. Qualified
  misspellings are refused before hidden-case/field suggestions can be produced.
- Added 64 multi-file operation tests over scalar, tuple, record, list and union backings, covering
  contextual bare forms, partial and mixed patterns, exposed names, aliases, nested transparent
  parents and both ownership modes. Same-file private helpers, sibling impls, nested opaque types,
  borrowed field mutation and `rejects` blocks retain representation access. Successful examples
  pass typed IR verification and reference execution.
- Validation: `bunx tsc --noEmit` and `git diff --check` passed. The opaque, module graph/scope/
  interface/integration, nominal data/union, borrowed-pattern, record, linear, pattern-coverage,
  constructor-lens and diagnostic suites passed (592 tests; two existing allocation checks skipped).

Equality capability opt-in and automatic output redaction remain phases 4–5. This phase does not
change equality or claim runtime representation secrecy.

### 4. Equality and ownership contracts

Implement the distinct property summaries and equality fixed point, derive validation and consistent
verifier/specializer consumption. Update `not-comparable` wording so it explains opaque opt-in rather
than claiming that every failure comes from a function. Prefer a separate derive-site diagnostic
for an impossible requested derive; register it with coverage.

Tests: `==`, `!=`, `assertEqual` and inferred generic comparison with/without opt-in, inside and
outside the defining file; comparable generic arguments; functions and hidden opaque children;
recursive and mutually recursive derives; transparent containers holding opaque values; pure-mode
copy/drop with equality disabled; ordinary copying/dropping for non-linear opaque types; linear
copy/drop refusals in dual mode; cleanup after throws and closure captures. Verify detached IR and
specialized programs agree with source capability decisions.

Phase 4 results (2026-12-02):

- Split nominal summaries into structural function/parameter facts and equality availability/
  parameter obligations. Both use monotone fixed points over constructors; the equality pass
  starts opaque declarations without `derive eq` as unavailable, including empty types. Recursive
  and mutually recursive derives propagate their stored generic requirements. Imported abstract
  interfaces export both summaries without exposing their backing names. Same-file code follows
  the same equality contract as importers.
- Validate impossible equality requests at the derive item with `impossible-derive`, covering
  function backings and opaque children without opt-in. Updated `not-comparable` to explain both
  function restrictions and opaque opt-in, with reviewed diagnostic fixtures and coverage.
  Transparent types retain structural equality, and phantom arguments create no equality
  obligation when no field holds them.
- Inference, detached typed-IR verification and specialization consume the same equality summaries
  and nominal flags. Constructor imports identify opaque results and require their registry
  metadata; unknown nominal types cannot fall through to generic argument comparability. The
  verifier rejects forged impossible derives, equality calls/bounds without opt-in, and missing
  opaque metadata, including empty types. Explicit generic specialization roots enforce equality
  obligations too.
- Specialization retains the full compiler-only nominal/constructor graph for programs containing
  opaque declarations, including unused cases and hidden dependencies, so pruning cannot change
  a capability decision. This conservatively retains extra metadata/imports in such programs;
  finer pruning is an optimization outside this phase.
- Added 15 equality/ownership regressions covering `==`, `!=`, caught `assertEqual`, generic
  comparison, imported generic arguments, recursive groups, transparent holders, pure copying
  and function-copy rejection, dual linear copy/drop rejection, throw cleanup and closure
  captures. Accepted imported examples verify and execute before and after specialization.
  Updated syntax fixtures to observe the now-enforced derive contract and interface tests to
  distinguish equality from ownership summaries.
- Validation: `bunx tsc --noEmit` and `git diff --check` passed. Opaque syntax/interface/access/
  equality, module graph/scope/interface/integration, typed IR/throws, specialization, union
  solver, linear and diagnostic suites passed (566 tests across 15 files). The 180 diagnostic
  fixtures also passed during snapshot regeneration; only `not-comparable` changed and the new
  `impossible-derive` fixture was added.

Automatic output redaction, the cross-backend execution gate and final language documentation
remain phase 5 work. No output-redaction guarantee is claimed by this phase.

### 5. Redacted output and execution gate

Implement reporting metadata and normal-output redaction across the reference evaluator and
supported backends. Use a non-sensitive deterministic backing string in fixtures and assert its
absence from automatic output, not just the presence of `<Token>`. Include assertion failures
caught inside the program and returned or printed as strings, nested containers/error payloads,
generic imported helpers, equal case names in different types, optimized wrappers and entry results.
Test same-file redaction under P4 and explicit public reveal operations separately.

Add a dual-mode resource fixture whose module constructs and consumes a `linear opaque` value.
External callers can borrow it whole, transfer it and close it, but cannot evade the protocol by
destructuring, field moves, dropping, copying or closure capture/abandonment. Exercise throws and
cleanup with the existing ownership rules. Use an ordinary deterministic payload rather than
requiring live sockets.

Run targeted front-end/module/ownership tests, `bunx tsc --noEmit` and `bun test`. Extend the module
phase's shared multi-file execution harness: typed reference, C with ASan/UBSan and optimized C,
Go, and the pure-mode linear/JS path; include TypeScript, Wasm and other targets where their current
capabilities support the fixture. Record unavailable toolchains and unsupported output paths
explicitly. Verify typed IR before emission and use the existing backend execution gate rather than
creating a second corpus runner.

Update the language/module/ownership documentation, document accepted defaults and normal output
rules, and record results and differences here before moving the plan to `done`.

Phase 5 results (2026-12-02):

- Added shared, serializable reporting descriptors derived from nominal identity and opacity.
  Reference, TypeScript and linear/JS values retain markers through construction, copying,
  generic calls, constructor lenses and borrowed-pattern reconstruction. Automatic reporting
  stops at the opaque node while execution, comparison and cleanup keep the raw payload.
  C/Go result adapters consult the semantic identity retained in physical layout keys, before
  traversing optimized storage. This also covers zero-payload and direct entry results.
- Markers use public nested names (`<Ast.Token>`); equal public names are numbered deterministically
  (`<Token#1>`, `<Token#2>`) without file IDs. Normal transparent-wrapper reporting also decodes
  canonical names to public spellings; the new transparent-holder fixture exposed an existing
  C/Go result-printer failure that tried to validate a canonical module ID as a target identifier.
- Reference and TypeScript assertion strings redact operands before the message becomes a String,
  including in generic imported helpers. Tests exercise caught/printed strings, test reports,
  same-file formatting, nested tuples/records/lists/vectors, transparent holders, structural
  error payloads, shared case names and explicit reveal operations. Each automatic-output fixture
  checks absence of the deterministic backing string, not only presence of a marker. No Display
  capability was added. C/Go/Wasm retain their existing fixed assertion message; linear/JS still
  refuses assertEqual. Checked errors escaping an ordinary entry are rejected statically;
  structural errors returned/caught by supported execution/test boundaries retain nested markers.
- Added the deterministic dual-mode Resource module and success/rejection fixtures. External callers
  borrow whole, transfer and close it; construction/destructuring, field moves, copy/drop and
  abandonment through a closure or throw remain refused. A captured resource can be consumed by
  invoking its closure. An owned temporary lens closes on checked-error unwind and updates an
  external counter, proving that cleanup ran rather than merely accepting the source.
- Extended the existing shared module corpus to 13 samples. The complete execution gate passed
  78 tests: typed reference; compatible pure linear/JS paths; native C with ASan/UBSan; optimized
  C; Go; Wasm under Node; and one standalone strict TypeScript batch run under both Bun and Node.
  Every typed program is verified before emission. All required toolchains were available.
  Emscripten initially attempted an unwritable installation cache; rerunning with
  EM_CACHE=/tmp/laminar-opaque-emcache (copied from its installed cache) passed without changing
  compiler or backend policy. Linear/JS dependency effects and assertEqual remain explicitly
  tested unsupported paths, not successful executions.
- Updated language, module, ownership, host-output and linear-IR documentation with the adopted
  defaults. Full-suite checks exposed stale test fixtures unrelated to opacity: moved documentation
  paths; a Mandelbrot downsize tied to obsolete dimensions; a packed-zlib entry missing the shared
  checked-error adapter; an allocation-error snapshot; a parser recovery test tied to a grammar-rule
  index; and CLI specialization assertions tied to pre-module generated names. Repaired those
  fixtures. Also fixed the module integration gap where CLI/library lens selectors were not resolved
  through root bindings before canonical identities reached specialization. The TypeScript runtime
  concatenator now strips its local runtime import across formatter line breaks.
- Validation: bunx tsc --noEmit and git diff --check passed. The final focused run passed
  788 tests (12 backend-dependent skips), including opaque output/resource, representation/equality,
  module integration, ownership, typed IR, impl/doc examples, algorithm oracle, captured cleanup,
  parser recovery and lens selection checks. The full serial bun test passed: 8,251 tests,
  677 expected execution-gated skips, zero failures, 248 snapshots and 151,729
  assertions across 204 files (693.73 seconds). The explicit module backend gate above enables
  every applicable path for this feature rather than relying on those full-suite skips.

## Completion gate

- Importers can use public opaque APIs through qualified, aliased and exposed names, while every
  representation operation is refused without leaking backing details in diagnostics.
- All code in the declaring file, including private helpers, nested types' members and tests, can
  use the representation with unchanged ownership/restoration checks.
- Opaque backing types may be private; public signatures, aliases and visible type arguments
  still obey public-leak checks.
- Copying, dropping and linearity retain their existing semantics; equality is opt-in and agrees
  across inference, verification and specialization, including recursive/generic cases.
- Normal results, assertion strings and error/test output redact opaque values recursively on all
  applicable execution paths, even after representation optimization.
- The resource fixture demonstrates that an importer cannot consume a linear opaque resource by
  taking it apart. Existing transparent nominal and single-file behavior passes regression checks.

## Risks and out of scope

The main risks are unchecked implicit representation access, equating a missing public backing
with an empty type, coupling equality rejection to ownership facts, and losing opacity at runtime
type erasure. Public/private interface separation and nested output tests are completion gates.

No method calls, `where` clauses, custom equality/display functions, custom resource destructors,
per-member privacy, package system, separate compilation, ABI redesign or runtime secrecy are
required. This plan depends on type modules rather than implementing an interim `impl`-only
boundary or treating imports as concatenated source.
