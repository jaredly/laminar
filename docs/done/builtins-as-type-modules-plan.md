# Plan: builtins as type modules

Status: delivered (2026-12-02), including the phase-4 execution/documentation gate. Implements phase 7 of the
[nominal types and type modules design](../nominal-types-and-type-modules.md#builtins-and-operators),
after the delivered [type modules plan](../done/type-modules-plan.md). The parent orders this
after [opaque types](../plans/opaque-types-plan.md), but this work needs module scopes and identities,
not opacity or method dispatch. Examples below describe the delivered interface; the test suites
record executable validation.

## Goal

Give builtin types the same qualified member interface as user types. A call such as
`Vector.size(~items)` resolves to the existing vector-size native, with its existing signature,
ownership, throws and backend support. Builtin types keep their current identities and
representations. `List` and `Option` remain the existing prelude nominal types.

This is the first standard-library organization step. It moves operations that have a clear
builtin type owner out of the global value namespace. It does not require receiver calls,
operator overloading, a package loader, or reimplementing native operations in Laminar.

Acceptance example:

```text
try {
    let items = Vector.array(3, 7)
    let count = Vector.size(~items)
    let letters = String.charList("abc")
    let number = Float.fromInt(dup(~count))
    (count, letters, Float.floor(number))
} catch { _ -> (0, [], 0) }
```

Vector literals, list literals, indexing, arithmetic and comparisons keep their present syntax.
In particular, `Vector.size` still takes a lens; qualification does not introduce implicit borrowing.

## Decisions

### Specified by the parent design

- Builtin types, including `List`, `Vector`, `String`, `Int` and `Float`, have type-module
  interfaces; natives become members, with `size` becoming `Vector.size`.
- This includes a source migration. Existing global builtin calls need not stay valid forever.
- Operators remain builtin. Arithmetic and equality keep their current type, ownership and
  effect rules; declaring `plus` or `is_eq` does not affect them.
- Only the owner supplies a type's members. User code cannot implement a builtin or prelude type,
  an alias of one, or an imported type.

### Accepted defaults

P1–P7 were approved on 2026-12-02. They fill gaps in the parent design.

| # | Question | Proposal |
| --- | --- | --- |
| P1 | Must every file import builtin modules? | No. Existing builtin/prelude type names also make their members available in every file, including single-file and browser APIs with no loader. |
| P2 | Are these physical `.lm` modules? | Start with compiler-provided interfaces backed by a declarative member registry. Do not invent source declarations for primitive representations or run synthetic files through the filesystem loader. |
| P3 | Can they be imported or exposed? | No new builtin import paths in this phase. Existing source imports retain their meaning and collision rules. An import alias may not replace `Vector`, `List`, or another reserved type name. Explicit builtin imports/exposing can follow with a standard-library path policy. |
| P4 | What happens to old global names? | Permit them temporarily while implementing and migrating; remove the moved global bindings before completion. Keep an old-name-to-member table for diagnostic help, not a permanent compatibility mode. |
| P5 | Does qualification change argument order or effects? | No. Preserve the exact native scheme, including lens positions, generic bounds and checked errors. No receiver-first rearrangement in preparation for methods. |
| P6 | How much standard library is included? | Move the type-owned natives listed below. Retain general-purpose globals and host services explicitly. Add no new collection algorithms merely to populate `List` or `Option`. |
| P7 | How do members lower? | A source member resolves directly to the existing `native/<name>` ID. Source spelling and runtime identity are separate; do not add forwarding functions for a rename. |

P1–P3 deliberately make builtin type modules implicit interfaces, rather than claiming they already
have the full source-file import lifecycle. A future packaged standard library can add imports
without changing primitive type identity. Do not give user files a privileged way to extend a
builtin through `impl`.

## Agreed API and migration inventory

Keep existing operation names unless qualification makes a conversion's destination ambiguous.
The following naming table is fixed by phase 1:

| Current source name | Qualified source name | Existing native name |
| --- | --- | --- |
| `array` | `Vector.array` | `array` |
| `size` | `Vector.size` | `size` |
| `swapElements` | `Vector.swapElements` | `swapElements` |
| `slice` | `Vector.slice` | `slice` |
| `charList` | `String.charList` | `charList` |
| `charCode` | `Char.code` | `charCode` |
| `charFromCode` | `Char.fromCode` | `charFromCode` |
| `toFloat` | `Float.fromInt` | `toFloat` |
| `round`, `floor`, `ceil`, `trunc` | `Float.round`, `Float.floor`, `Float.ceil`, `Float.trunc` | unchanged |
| `toInt` | `Int.fromInteger` | `toInt` |
| `toU8`, `toU32`, `toU64` | `U8.fromInteger`, `U32.fromInteger`, `U64.fromInteger` | unchanged |
| `not` | `Bool.not` | `not` |

`fromInteger` retains the existing generic `Integer` bound and truncation/sign-extension semantics;
it is not a newly checked conversion. The `Float` rounding members still return `Int` and throw
`IntConversion` where the native does. These conversion names are phase-1 API choices, not requirements of the parent design.

The inventory classifies every other registry entry explicitly:

- Operators and parser primitives (`~-`, `[]`, `[::]`, `[:push:]` included) stay intrinsic.
  Source indexing and vector construction keep resolving to their protected native identities.
- `dup`, `fst`, `panic`, `assert`, `assertEqual` and `heapsize` remain global. They have no single
  builtin type owner; assertions retain their existing equality/copying requirements.
- The generic word functions (`bitAnd`, `bitOr`, `bitXor`, `bitNot`, shifts and rotations) remain
  global for now. Assigning them to one concrete word type would narrow their API; duplicating
  them across all word types requires a separate decision about specialization of their schemes.
- I/O, files, threading, channels, networking, `waitKey` and `random` remain global host/runtime
  services. Choosing `Io`, `File`, `Thread`, `Random` or other namespace modules is later work.
- `List` and `Option` receive member-capable interfaces with their existing constructor behavior.
  Neither currently has a type-owned native in this inventory. Keep list syntax and contextual
  `Some`/`None` defaults; do not manufacture duplicate nominal declarations or constructors.
- Other builtin types may have empty member interfaces until operations are assigned to them.

A registry coverage check must require each runtime entry to be moved, retained global, or
syntax-only. It should fail on an unclassified new native, without demanding a member for every
type. Record the final inventory here if naming or scope changes during implementation.

## Initial integration points

These were code-reading observations before implementation; delivered behavior is recorded below:

- [`runtime-imports.ts`](../../src/runtime-imports.ts) owns native signatures, argument/result
  conventions, backend claims, capabilities and checked error rows. Its `name` also participates
  in runtime lookup. Keep those IDs and contracts stable.
- [`frontend/builtins.ts`](../../src/frontend/builtins.ts) derives schemes from that registry and
  attaches numeric, equality and copying bounds. `preludeTypes` and `preludeConstructors` build
  `List` and `Option`. Reuse these authorities rather than duplicating signatures in a module table.
- [`frontend/type-names.ts`](../../src/frontend/type-names.ts) reserves builtin type names and
  arities separately from prelude names. Members must attach to those existing types.
- [`frontend/check.ts`](../../src/frontend/check.ts)'s `Checker` currently assigns every initial
  environment key the ID `native/${name}`. Installing `Vector.size` as an environment key without
  changing this assumption would invent the nonexistent native `native/Vector.size`.
- [`frontend/impls.ts`](../../src/frontend/impls.ts) resolves qualified names with lexical scope
  and rejects foreign `impl` targets. Seed builtin member visibility through the existing resolver;
  do not treat `Vector` as a runtime record or bypass binder-aware rewriting.
- [`module-check.ts`](../../src/module-check.ts) builds file scopes and rejects import/declaration
  conflicts using `builtinTypes`, `isBuiltinTypeName` and `isPreludeTypeName`. Source reservations
  must follow the new visible bindings, while module identity rewriting leaves natives untouched.
- [`test/module-backends.test.ts`](../../test/module-backends.test.ts) and
  [`test/backend/module-fixtures.ts`](../../test/backend/module-fixtures.ts) supply multi-file
  execution gates. Extend them alongside existing builtin/runtime tests instead of adding a
  second backend harness.

## Approach

### Separate public bindings from native contracts

Introduce a shared builtin interface description containing the owner type, member name and
native target, alongside the explicit retained-global/intrinsic classification. Derive public
schemes from the existing registry, after all current bounds and checked error rows are attached.
Resolve a member to its target scheme and definition ID together.

Keep a native-contract lookup available to IR verification, specialization and backends even when
a native loses its unqualified source binding. Audit consumers of `builtinTypes`: a source-name
table must not silently become the runtime-contract table too. Preserve any custom-environment
checker API deliberately; do not infer a native target by stripping dots from arbitrary names.

Make builtin member scopes available through the common file preparation/checking path, including
`checkSource`, module analysis, tests and `rejects`. Both direct and first-class references such as
`let measure = Vector.size` must retain the same target and polymorphic scheme. Do not add native
functions to a file's mutually recursive definition group or local export interface.

### Preserve scopes and diagnostics

Continue rejecting duplicate builtin/prelude type declarations and user `impl` blocks for them.
A user type's member called `size` remains legal. After migration, a top-level user function or
explicit source import exposed as `size` becomes legal too: it no longer conflicts with a global
builtin. Locals still follow normal lexical shadowing.

Unknown members such as `Vector.szie` should use qualified-member diagnostics and suggestions.
A removed global `size` with no actual binding should suggest `Vector.size`; if the user defines
`size`, resolve it normally. Do not rewrite arbitrary matching identifier text. Retained globals
keep their existing collision rules. Errors must point to the user's source, without a fake
builtin file location or internal native path.

### Migrate source without changing runtime semantics

Inventory all affected source uses, including examples, tests, executable documentation, web
samples, benchmark programs and editor fixtures. Use binding-aware edits or inspect each change:
`size` can be a local binding, field, tag payload name or a user member. Do not rename runtime
implementation strings, native IDs, expected IR native names, or registry error keys.

Protect parser-generated references independently of the removal of global source names. A user
function must not capture generated indexing, vector-building or operator calls. Existing native
backend support and target capability rejection remain authoritative under qualification.

## Phases

### 1. Settle the interface and inventory — delivered

Confirm P1–P7 and the member naming table. Add the declarative mapping and exhaustive native
classification, with checks for duplicate public members, nonexistent targets and unknown owners.
Keep builtin type arities and prelude nominal identities unchanged. Document which globals remain.

Validation: registry coverage and scheme equivalence, including checked errors, generic bounds,
lens conventions and pure/dual policy differences. Check that no new native implementation or
backend-support claim is introduced by a public alias.

### 2. Resolve builtin members to existing natives — delivered

Separate source binding installation from native contract lookup and ID assignment. Install the
builtin member interfaces in single-file and module-aware preparation, preserving lexical scope,
foreign-`impl` restrictions and native identities through linking. Temporary old global aliases
may remain during this phase to keep migration reviewable.

Validation: direct calls and first-class member values; independent generic instantiations;
qualified lens callees and lens results; use inside members, tests and `rejects`; imported module
bodies using builtins; transitive/diamond imports; unchanged builtin type identity in signatures.
Refuse unknown members, builtin extension, type-name collisions and conflicting import aliases.
Check that a loader is unnecessary and never invoked just to use a builtin member.

### 3. Migrate and remove moved globals — delivered

Update the source corpus and documentation using the agreed table. Remove moved names from the
source prelude and conflict checks, while retaining their native contracts and migration hints.
Update tests that intentionally assert old-name reservations or diagnostics. Do not retain a
second permanent spelling or introduce a compatibility flag.

Validation: removed unbound names fail with useful replacements; same-named user definitions,
locals, record fields and imported values resolve correctly; retained globals still work.
Pair each moved operation with a migrated success example, including throws and restoration after
failed vector operations. Confirm generated indexing/literal/operator calls survive shadowing.

### 4. Execution and documentation gate — delivered

Extend shared fixtures with qualified vector operations, scalar conversions, Unicode conversion,
first-class generic natives and multi-file clients. Verify typed IR still names `native/size`,
`native/array`, etc., with no invented native IDs or extra wrapper definitions. Exercise pure and
dual ownership paths, copying bounds on `Vector.array`, fixed slice lenses, and checked-error
handling. Include existing linear-element vector cases so qualification cannot accidentally copy
or discard their contents.

Run targeted builtin, scope, module and runtime tests, `bunx tsc --noEmit`, and `bun test`. Run the
existing execution gate with `LAMINAR_EXEC=1` for reference, sanitized and optimized C, Go and
supported Wasm fixtures; cover pure linear/JS and the TypeScript target where supported. Record
missing toolchains and existing target restrictions rather than treating qualification as new
backend support. Confirm CLI check/test/run/emit and browser samples use the same interface.

Update the builtin reference, type inference/module rules, compiler documentation as needed, and
the parent design's phase status. Record the final API, migration scope and actual checks here
before moving this plan to `done`.

## Completion gate

- Every moved native has one qualified public binding with the original scheme and native ID;
  removed global spellings are rejected unless supplied by a real user binding.
- Every runtime import has an explicit source-visibility classification.
- Single-file, multi-file, browser and test paths share builtin member visibility and diagnostics.
- Primitive/prelude identities, constructor defaults, operators, ownership, errors and backend
  capability policy retain their existing semantics.
- The repository source corpus and documented examples use the new API, and the relevant execution
  gates pass with unavailable targets recorded.

## Risks and out of scope

The main risks are confusing source names with native IDs, dropping mode-specific bounds while
rebuilding schemes, accidentally reserving removed globals, and missing parser-generated native
references. Scheme-equivalence checks and scope/execution fixtures are the gates for those risks.

No receiver method calls, `where` clauses, user-defined operators, new collection algorithms,
package paths, explicit builtin imports, host-service namespace redesign, primitive wrappers,
representation changes or expansion of backend support are required. If opaque types land first,
consume their delivered interface metadata without making primitive representations ordinary
user-declared opaque nominal types.

## Phase 1 results (2026-12-02)

P1–P7 and the 17-member naming table above are accepted.
[`frontend/builtin-modules.ts`](../../src/frontend/builtin-modules.ts) now contains the explicit
member/global/intrinsic inventory and validates complete native coverage, unique classifications
and public member names, known owners and existing native targets.

`builtinMemberBindings` derives each scheme from `builtinTypes` under the requested mode policy
and pairs it with its existing `native/<name>` ID. It introduces no runtime contracts, backend
claims, primitive declarations or prelude constructors. File preparation and the checker still
use the original global environment; qualified source calls begin in phase 2.

[`test/builtin-modules.test.ts`](../../test/builtin-modules.test.ts) checks the agreed public API,
coverage when adding a native, malformed inventories, exact scheme equivalence in pure and dual
modes (including checked errors and lens structure), copying/integer bounds, native IDs and
existing backend contract lookup. The retained global families are documented in the inventory
section above, with every individual native enumerated in the code registry.

Validation passed:

- `bun test test/builtin-modules.test.ts test/module-scopes.test.ts test/module-interfaces.test.ts`: 41 passed, 0 failed.
- `bunx --no-install tsc --noEmit`.
- Formatting for both new TypeScript files and whitespace/link checks for this plan.

No backend execution gate was run for this metadata-only phase; source installation and execution
fixtures remain in phases 2 and 4.


## Phase 2 results (2026-12-02)

`builtinSourceBindings` now installs the agreed qualified members alongside temporary legacy
aliases, with schemes and native targets carried together. `builtinTypes` remains the native
contract authority used by IR defaults and runtime checks; module collision checks now consult
the source bindings instead. Default `Checker`, `checkFile` and `checkTypedFile` paths use the
same source prelude. Explicit custom checker environments retain their original interpretation:
each supplied name names its own native, with no inferred qualification or automatic aliases.

The existing binder-aware member resolver already resolves builtin-qualified references in
single-file preparation, user members, tests, `rejects` blocks and module bodies. No synthetic
source modules, extra declarations, recursive-group entries or local exports are added. Checker
IR imports are deduplicated by native identity, and legacy decomposition also preserves the
native spelling. `Bool.not` needed a parser suffix rule because `not` remains a reserved operator;
the generated parser and syntax tables were regenerated from `laminar.cst`.

[`test/builtin-member-resolution.test.ts`](../../test/builtin-member-resolution.test.ts) verifies
all 17 member references resolve directly to their existing native IDs without wrapper functions.
It covers both modes, calls and first-class values, independent generic instantiations, qualified
lens callees and results, local/member scopes, tests and `rejects`, imported bodies, transitive and
diamond imports, builtin/prelude signature identities, unchanged constructor defaults, unknown
member suggestions, forbidden extensions and type/import-name collisions. It also checks the
single-file APIs need no loader and a supplied loader is never called for builtin references.

Validation:

- `bun test test/builtin-member-resolution.test.ts test/builtin-modules.test.ts test/module test/runtime-imports.test.ts test/typed-ir.test.ts test/testing.test.ts test/checked-vectors.test.ts`: 359 passed, 15 skipped, 0 failed (11 files).
- The same command with `test/impl.test.ts` and `test/parser` added: 846 passed, 15 skipped,
  5 failed (13 files). All five failures were reproduced on a clean archive of phase-1 HEAD
  `f527b73`: four documentation-example tests require missing `docs/type-inference.md`, and
  the parser-recovery compiler-bug propagation test uses an existing stale grammar-rule index.
- `bunx --no-install tsc --noEmit`.
- `bun run laminar-parser`, TypeScript formatting, and `git diff --check`.

No source-corpus migration, legacy-name removal, backend-support changes or compiled execution
gate was included. The 15 execution-gated module tests remain skipped without `LAMINAR_EXEC=1`;
phases 3 and 4 retain that work.


## Phase 3 results (2026-12-02)

The source prelude now exposes the 17 agreed qualified members without their old global
bindings. Native contracts remain in `builtinTypes`, and the explicit custom-environment API
is unchanged. The inventory also derives an old-name replacement table used only when lookup
fails; real user declarations, locals and exposed imports using those names resolve normally.
Retained globals keep their collision rules. `not` remains an operator keyword; its generated
reference now resolves to `Bool.not`, preserving its existing native identity and diagnostics.

Migrated the repository's Laminar examples, benchmark programs and generated source strings,
frontend/backend test fixtures, first-class native references, documentation source examples,
and diagnostic/source snapshot portions. Historical expected IR and runtime implementation keys
retain native spellings. The web catalog imports the migrated repository examples directly.
The historical untyped fixture harness now runs the shared source resolver before translating
qualified builtin IDs to its existing runtime keys.

Read-before-write assignment normalization now obtains reader spellings from the checker's
actual native definition IDs, rather than assuming a global `size`. This preserves qualified
`Vector.size` reads while allowing a local or imported user `size` without builtin privileges.
The new `test/builtin-migration.test.ts` checks all removed bindings and useful replacement
hints, same-named definitions/locals/fields, every moved operation's qualified success case in
pure and dual modes, protected generated syntax and native reader behavior under shadowing.
Migrated scalar/vector error tests preserve checked throws and restoration after failed operations.

Validation passed:

- Targeted builtin migration/resolution/inventory, module, checked scalar/vector/resource,
  runtime-import, word/numeric, indexed-assignment, diagnostics and inference tests:
  489 passed, 39 skipped, 0 failed across 17 files. The final two additional shadowing cases
  also passed in the standalone migration suite (24 passed, 0 failed).
- Historical pointers/source snapshots, converted-function execution, callable joins,
  linear mutation and stateful closures: 336 passed, 39 skipped, 0 failed across 5 files.
- Migrated first-class `round`/`charList` reference and linear corpus probes: 6 passed, 0 failed.
- Diagnostic goldens regenerated and checked: 177 passed, 0 failed.
- `bunx --no-install tsc --noEmit`, formatting of changed TypeScript files and `git diff --check`.

A broad `bun test` attempt was stopped at the existing Mandelbrot fixture: it replaces
width 150/height 120, but the unchanged example declares 2050/2020, so the intended tiny image
is not selected. A subsequent broad run excluded only that test and was stopped after reaching the TypeScript
backend phase-4 suite; it was an exploratory check, not a completed gate. In addition to the previously
recorded missing-document and parser-recovery failures, clean phase-2 archive checks reproduce
an uncaught-error packed-zlib test, the stale captured-cleanup C snapshot, six unsupported
`getInput` linear-corpus cases and their stale summary snapshot, and the lens-specialization
CLI test failure. These unrelated failures are not changed here. The broad run also exposed
migration regressions in indexed assignments, first-class native fixtures and the historical
source harness; those were fixed and their targeted suites passed as recorded above.

At phase-3 delivery, phase 4 remained open: that phase did not claim the complete compiled execution/toolchain gate,
final reference/design documentation gate, or plan archival.


## Phase 4 results (2026-12-02)

The final API is the 17-member table above. All moved globals are removed, with lookup-only
migration hints; retained globals, intrinsic syntax, native IDs and primitive/prelude identities
are unchanged. The migration covers examples, benchmarks, executable documentation, web catalog
sources, editor/diagnostic fixtures, frontend/backend tests and historical source harnesses.

Extended the existing shared module fixtures with diamond-import clients exercising every
member in both policies, first-class generic array/size/slice references, Unicode, integer and
float conversions, fixed slice mutation, and restoration after a failing vector swap. Reference
and pure linear/JS runs use the same fixtures as sanitized C, optimized C, Go and Wasm. A strict
TypeScript batch runs both integer modes on Bun and Node (24 runs, one `tsc` invocation).
The existing member-resolution tests verify all 17 native IDs without wrapper functions, and
the module gate verifies typed IR before evaluation and compiled execution. New explicit
linear-element checks preserve `Vector.array`/`dup` copying bounds and rejection of discard.

A shared linear-element vector fixture verifies reference and TypeScript restoration without
copying or losing its imported nominal elements. Returning that vector currently hits an
existing C/Go output-adapter bug: `Invalid C identifier` / `Invalid Go identifier` for the encoded
`@%2Fapp%2FTicket%2Elm@Ticket` tag. The fixture asserts that precise restriction for C, Go and
Wasm instead of claiming compiled support. It was reproduced from a clean archive of phase-3
HEAD `25d1a1e` using the same source. The other five fixtures execute on each compiled target.
The preexisting pure linear dependency restriction remains asserted by its fixture.

CLI check/test/run/emit smoke coverage checks the same source interface, including migration
diagnostics in `rejects`, reference and JS execution, and available compiled target emission.
The browser catalog/inspection tests and production web build pass. Added the
[builtin reference](../builtin-modules.md), documented source bindings versus native contracts
and module reservations in the inference/compiler references, and marked parent phase 7 built.

All toolchains were available: Apple clang 21.0.0, Go 1.26.3, Emscripten 6.0.5, Bun 1.4.2 and
Node 24.13.1. The first Wasm attempt could not write Emscripten's installed cache under the
sandbox; copying its existing cache to `/tmp/laminar-phase4-emcache` and setting `EM_CACHE`
allowed the gate to execute successfully. No toolchain downloads or support changes were needed.

Validation results:

- Targeted builtin inventory/resolution/migration, module scope/interface/backend, runtime,
  testing, scalar/vector and web-catalog tests: **268 passed, 28 skipped, 0 failed** (11 files).
  The 28 skips are execution-gated module cases, run separately below.
- Final CLI/linear-bound suite: **28 passed, 0 failed**.
- `EM_CACHE=/tmp/laminar-phase4-emcache LAMINAR_EXEC=1 bun test
  test/module-backends.test.ts test/container-operations.test.ts test/checked-vectors.test.ts
  test/checked-scalars.test.ts`: **155 passed, 0 failed** (4 files). Native execution includes
  ASan/UBSan and `-O2`; Wasm executes all supported module fixtures. The imported nominal-output
  restriction accounts for four expected compile rejections, not execution claims.
- Final module and migration/CLI rerun with `LAMINAR_EXEC=1`: **65 passed, 0 failed**;
  all available CLI emission targets and both TypeScript integer modes/runtimes are covered.
- Full-suite exception: per the standing targeted-tests-only instruction, no final repository-wide
  `bun test` was run and no full-suite result is claimed. The targeted and execution-gated suites
  above constitute the completed validation gate; the same 183 execution tests also passed in one
  combined final run.
- `bunx --no-install tsc --noEmit`, TypeScript formatting, `git diff --check`, and
  `bun run web:build` passed (Vite reports its existing large-chunk warning). The new reference
  example and plan acceptance example both evaluate to `(3, ['a', 'b', 'c'], 3)`.

The initial serial `bun test` attempt reached the already documented Mandelbrot stall. Its
fixture still searched for dimensions 150/120 while the example declared 2050/2020. The test
now rewrites numeric dimension declarations and asserts that the tiny 10-by-8 fixture was
selected; its isolated BMP test passes. A subsequent exclusion run was stopped and remains
exploratory only; the passing targeted and execution-gated results above are the final validation.
No failure is treated as new builtin backend support or silently excluded from those gates.
