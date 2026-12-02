# Plan: type modules and imports

Status: phases 1–5 delivered (2026-12-01). Implements phase 5 of the
[nominal types and type modules design](../nominal-types-and-type-modules.md#type-modules),
after the completed [`impl` blocks plan](impl-blocks-plan.md). Opaque types are phase 6.

## Goal

Split a program into files with explicit imports, a public interface for each type module, and
distinct identities for its nominal types. Keep single-file programs working and keep the front
end usable in a browser. Checking and compilation still operate on a whole program; there is no
separate compilation or package manager in this phase.

```laminar
// collections/Stack.lm
type Stack(a) := List(a)

impl Stack {
    const empty = Stack.([])

    fn push(stack, item) {
        let Stack.(items) = stack
        Stack.([item, ...items])
    }

    fn of(items) { fill(empty, items) }
}

// Private to this file, but callable from Stack.of.
fn fill(stack, items) {
    match items {
        [] -> stack
        [item, ...rest] -> fill(Stack.push(stack, item), rest)
    }
}
```

```laminar
// main.lm
import collections/Stack as S

S.push(S.empty, 1)
```

`S` and `Stack` are spellings of the same type, not new nominal types. The importing file cannot
call `fill`. It **can** construct and match `S`, because this phase's types are transparent.
Hiding the backing representation is the next phase.

## Decisions

### Already specified by the design

| Question                    | Rule                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Module boundary             | One file. A capitalized `Stack.lm` declares a top-level nominal `Stack`. An alias does not satisfy this requirement.            |
| Interface                   | That type and all members of its `impl`, recursively. Every other top-level definition is private. No `pub` keyword.            |
| Programs                    | Lowercase files may hold expressions and cannot be imported. Existing single-file source APIs remain valid.                     |
| Imports                     | Qualified by default; optional `as` and explicit `exposing`, with no wildcard.                                                  |
| Cycles                      | Import cycles are errors. Mutually recursive definitions and types share a file.                                                |
| Foreign types               | An importer cannot add an `impl` to an imported type or an alias of it.                                                         |
| Namespaces                  | Allow `type Math := []`, with no possible values, and members in `impl Math`.                                                   |
| File spelling               | Exact case, including on case-insensitive file systems. Directories organize files; they are not modules.                       |
| Error and dependency labels | Remain structural, as in the current nominal-types design. Imports do not rename tags, fields, throws labels or `#need` labels. |

### Proposed for this plan

These are implementation defaults to settle before their phase begins, not decisions already
accepted by the parent design. They deliberately avoid requiring a package format.

| #   | Question                                                      | Proposal                                                                                                                                                                                                                                                                                                                                    | Phase |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| P1  | What do paths mean?                                           | `./` and `../` are relative to the importing file. Bare paths such as `collections/Stack` are relative to one explicit source root; the CLI defaults it to the entry file's directory. Append `.lm`; do not search extensions or directory entry files.                                                                                     | 2     |
| P2  | What paths are allowed?                                       | Slash-separated paths with lowercase directory identifiers and a capitalized final type identifier; allow leading `./` or `../`. No absolute paths, URLs, quoted paths or backslashes. Normalize before identity lookup. Relative paths may reach siblings outside the source root; this root is a lookup base, not a package boundary.     | 2     |
| P3  | Where may imports occur?                                      | File top level, before non-import items, in programs and type modules. Never inside an `impl`, function, test or `rejects` block.                                                                                                                                                                                                           | 2     |
| P4  | What may be exposed?                                          | Direct members of the module's `impl`: values, constants and nested types or aliases, by their declared names. No case-only imports, dotted lists, per-member aliases or re-export statements. `exposing [Expr]` also permits `Expr.Case` and `Expr.member`.                                                                                | 3     |
| P5  | What collides?                                                | Duplicate module bindings, exposed bindings, or imported names colliding with file declarations or builtins/prelude are errors, even if they denote the same item. Import the same module under distinct aliases if needed. Locals may shadow imported values. Apply the existing member-shadowing rule to exposed names in the file scope. | 3     |
| P6  | What is a public type leak?                                   | Inspect inferred public schemes as well as written signatures, public aliases, and transparent public backing types. Expand aliases in their defining scope. Reject any remaining nominal type not publicly reachable through its declaring module's interface.                                                                             | 4     |
| P7  | Must the importer directly import every type in an interface? | No. A checked interface may carry public types from transitive dependencies. Their identities and metadata remain usable by inference; spelling their names requires a direct import. A private nominal type cannot escape this way.                                                                                                        | 4     |
| P8  | How is mode selected?                                         | Resolve pure/dual mode once from the root pragma or API/CLI option, defaulting to pure as today. Files without a pragma use that policy; a conflicting dependency pragma is an error at the import with a note at the pragma. Resolve integer policy once too; reject conflicting explicit dependency settings.                             | 2     |
| P9  | Which tests run?                                              | `test <file>` runs that file's tests and `rejects` blocks. Add `--dependencies` to include each reached module once, in deterministic dependency order. All reachable production definitions are checked either way.                                                                                                                        | 5     |
| P10 | What can host exports select?                                 | Preserve root-file definitions and members, including private root helpers as today. Module privacy governs Laminar imports, not explicit host export selection. Do not add selection of arbitrary dependency definitions in this phase.                                                                                                    | 5     |

P1 gives the bare-path examples in the design a meaning now. It differs from the older
[module investigation](../module-system-options.md#decisions-to-make), which reserved bare paths
for packages. P8 is a temporary whole-program policy, not a claim that unannotated modules are
independent of their callers. A later package design must specify its own fixed policy.

For P6, a private alias that expands to `List(Int)` is fine; one that expands to a private nominal
`Hidden` is not. A public function may call any private helper: implementation dependencies are
not signature leaks. Since public types remain transparent, their fields and case payloads also
form part of the interface. Later opacity will change that check for hidden backing types.

## Current integration points

These are code-reading observations, not prototype results:

- [`frontend.ts`](../../src/frontend.ts) parses one source string, prepares its items, creates one
  `Checker`, and lowers its elaborations. `checkSource` and `checkTests` accept only a mode option.
  Keep those wrappers and add a program-level path that can supply a module graph.
- [`impls.ts`](../../src/frontend/impls.ts) already flattens `Stack.push` and nested types and
  rewrites references with lexical binding awareness. Its outer `Names` table currently serves
  `rejects`; imported bindings also need target identities, schemes and visibility, so adding
  names to that table alone will not be enough.
- [`check.ts`](../../src/frontend/check.ts) has a `unitId`, definition IDs and private tables for
  types and constructors. Its environment constructor treats supplied values as natives. Add an
  explicit checked-module interface import operation; do not pass imported values as natives.
- [`infer.ts`](../../src/frontend/infer.ts) stores aliases as syntax and nominal backing types as
  resolved types. Resolve alias references in their defining scope before exposing them to another
  file. Distinct nominal names must reach all semantic types and constructor keys.
- [`diagnostics.ts`](../../src/diagnostics.ts) has spans without file identity, and `CompileError`
  holds a single source. [`backendError`](../../src/frontend.ts) maps IR offsets against that one
  string. Both primary and related locations need source identity before multi-file errors work.
- [`compiler-core.ts`](../../src/compiler-core.ts) specializes a checked `TypedProgram` already,
  but source entry points call the single-file checker. `compileLibrary` selects
  `unit/definition/<name>` directly. Route these entry points through a common checked-program
  result and a root export lookup rather than reconstructing IDs.
- [`cli/laminar.ts`](../../cli/laminar.ts) reads one file before dispatching check, test, run and
  emit. All paths, including reference execution and the linear backend, must receive the same
  module-loading options.

## Approach

### Source graph and host boundary

Add a platform-neutral module coordinator, separate from filesystem access. Its host supplies a
synchronous resolver/loader returning a canonical source ID, display path and source text for an
import request and importer. Also carry the root source ID, source-root setting and program policy.
Use an in-memory host in tests and the browser; the CLI supplies a filesystem host. Do not import
Node APIs into the front end. Async fetching and persistent caches can follow later.

The filesystem host checks every requested path component against actual directory entries to
enforce exact case before canonicalizing symlinks. Identity uses the canonical resolved file, so
`./Stack`, `./x/../Stack` where permitted by path normalization, and symlink routes to the same file
do not make new types. Specify path normalization separately from source spelling validation: `.`
and `..` components are permitted navigation, not directory identifiers. A virtual host must obey
the same identity and exact-spelling contract. Never lowercase paths to deduplicate them.

Parse each source once per invocation, collect its imports, and traverse with visiting/visited
states. Report a cycle with its import chain and locations, including self-imports through an
alias path. Check dependencies first. Repeated or diamond imports reuse one checked module.
Keep a source registry for diagnostics and IR origins. No module expressions execute at load time.

Existing calls such as `checkSource(text)` continue to work without a host. If they encounter an
import, report `import-loader-required`, rather than performing implicit disk access. Choose the
exact public API names in phase 1; preserve existing synchronous return types.

### Names, scopes and identity

Keep three concepts separate:

1. A source binding, such as `S`, `Expr` or `push`, visible only in the importing file.
2. A declaration identity, derived from canonical module identity plus its declaration path.
3. A display name, chosen for the current file's diagnostics and printed types.

Use injectively encoded internal names for nominal types, nested types, aliases and definitions;
do not derive identity from an import alias, a basename, or dots joined without escaping. An
initial implementation may retain string keys, but centralize their construction and display.
Keep builtin identities stable. A source spelling such as `S.Bounds` maps to the same declaration
as `Stack.Bounds` in its own file. Separate modules' private `Helper` types and `fill` functions
never collide.

Collect local names and import bindings before rewriting bodies. Extend or share the `impl`
resolver's binder-aware walk, rather than introducing a second inconsistent traversal. Resolve
types, constructors, patterns, annotations and lens callees as well as value expressions.
Parser-invented builtin references keep their existing protection from shadowing. Bare structural
tags retain their current meaning; importing `Stack` does not turn a bare `Stack` expression into
a module value. Qualified names use only the imported interface, not the dependency's local scope.

Do not concatenate raw ASTs and flatten them in one scope. First prepare each file with its own
locals and imported interface; then check it under its module identity. Keep dependency SCCs within
each file. Definitions remain order-independent, and root expressions retain source order.

### Checked module interfaces

Produce an explicit interface after successful checking, containing:

- The root nominal type and public nested types and aliases, keyed by exported paths.
- Public value schemes and their original definition IDs, with constant metadata so an imported
  constant is still rewritten as a fresh zero-argument call.
- Public constructor information and the resolved nominal metadata needed for construction,
  pattern coverage, fields, lenses, copying, equality and dropping.
- Source references for declarations and public names for diagnostics.

Keep implementation elaborations and internal type metadata separately. Private functions must
be linked when a public function uses them, but never become source-visible in an importer.
Importing a scheme must preserve ownership, capture restrictions, bounds, needs, throws and
linearity; a value's plain type alone is not an interface.

Resolve aliases in the defining module, including aliases used in private helpers or backing
types. Rewriting every referenced type to its declaration identity before expansion is preferred
to retaining an importer-dependent syntax environment. Preserve cycle and unchanged-arguments
checks for recursive types. Apply public-leak validation after inference and alias expansion.

A failure publishes no interface. Mark its importers as unavailable to suppress cascaded unknown
member errors while still reporting independent module failures. Diagnostics must retain the
original failing file and import chain.

### Whole-program IR and diagnostics

Merge successfully checked implementation units once per module, with globally distinct IDs.
Deduplicate builtin and constructor IR imports by identity, checking consistency. A module's public
function is a normal program definition, not a native or an unresolved external. Include private
dependencies so whole-program specialization can follow them. Verify the assembled program before
specialization; import order must not alter semantics.

Store source identity alongside origins, or in a program source map that maps each origin to its
file and offset. Primary and related diagnostic marks may name different files. Keep the
single-source formatting API as a compatibility wrapper. Diagnostics should print imported names
as the user knows them, disambiguating equal short names with module paths when needed. Raw
canonical filesystem IDs must not appear as type names or generated host symbols.

The root program supplies the execution entry; imported files supply definitions only. A type
module may itself be checked, tested or compiled as a library root, but cannot hold top-level
expressions. A module with no `impl` is valid and exports just its type.

## Diagnostics

Proposed new codes; reuse an existing code where its meaning already fits. Register final codes
with the diagnostic coverage check. Graph and filesystem failures need in-memory or fixture-based
tests because imports are deliberately unavailable inside `rejects` blocks.

| Code                     | When                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| `import-loader-required` | An import is checked without a module host.                                              |
| `import-path`            | An invalid import path or alias spelling.                                                |
| `import-not-found`       | Resolution cannot find the target; point at the importing item.                          |
| `import-case`            | A component differs in case; show the actual spelling.                                   |
| `import-cycle`           | An import closes a cycle; show the complete cycle.                                       |
| `import-program`         | An import targets a lowercase program file.                                              |
| `import-position`        | An import follows a non-import file item. Nested imports may instead be syntax errors.   |
| `module-type`            | A capitalized file lacks its matching top-level nominal type, or supplies only an alias. |
| `module-expression`      | A type module has a top-level expression or unnamed function.                            |
| `import-conflict`        | An imported binding conflicts with another visible file binding. Point at both.          |
| `unknown-exposure`       | An `exposing` list names no direct exported member.                                      |
| `private-type-leak`      | A public scheme or transparent type representation exposes a private nominal type.       |

Use `unknown-member` for a qualified lookup outside the interface; suggestions must list public
members only. Reuse `impl-without-type` for foreign extension, with an import-specific explanation,
and `mode-mismatch` for conflicting modes. Give integer-policy conflicts a distinct usage code
if no suitable one exists. Missing imports must not cause an `internal` diagnostic.

## Phases

Each phase ends with its targeted Bun tests, `bunx tsc --noEmit` from `ts`, and a scoped commit.
Write behavior tests before implementation. Do not run the full suite by default. Keep existing
single-file tests as regression checks for the areas touched.

### 1. Source identity and checking boundaries

Introduce the source registry, file-aware diagnostic marks and IR origin mapping. Refactor the
single-file analyzer so a coordinator can supply policy, identity and imported interfaces, and
receive elaborations, tests and a checked interface. Centralize definition and nominal identities.
Keep single-file wrappers and IDs compatible where feasible; no import syntax is needed yet.

Tests: two synthetic source units with equal offsets report their own excerpts; related marks
span files; backend errors map to the correct source; internal-name encoding cannot collide;
existing diagnostics and single-file checking still work. Do not publish a new module API that
implicitly reads files.

Delivered in phase 1 (2026-12-01):

- `SourceRegistry` stores immutable host-supplied `{ id, path, text }` source records and rejects
  conflicting contents for one canonical identity. It performs no filesystem access.
- Diagnostic primary and related marks optionally carry `sourceId`. `CompileError.inSources`
  renders each file's marks against its own text; the existing `of`, `format` and `render`
  single-source behavior remains compatible. Backend origin lookup accepts a registry, and
  typed IR origins retain their elaboration's source identity.
- `analyzeUnit(source, { sources, policy, unitId?, interfaces? })` is the explicit synchronous
  coordinator boundary. It returns elaborations, test/rejection checking state, native/constructor
  IR imports, local name/constant metadata and a checked metadata snapshot. Existing
  `checkSource`/`checkTests` signatures and `unit/definition/...` IDs are unchanged.
- `Checker.importInterface` installs checked schemes with original definition IDs rather than
  making them natives. Snapshots exclude imported values/types/constructors and clone checker
  state. These are **internal checking snapshots**, not validated public module interfaces:
  visibility filtering, qualified bindings, constant rewriting and alias closure belong to
  phases 3–4. A caller must link dependency elaborations before verifying/lowering the whole
  program; dependency definitions are not external native imports.
- Definition, constructor and future module/nominal identity construction lives in
  `frontend/identity.ts`. Module IDs encode the canonical source ID; nominal IDs encode source
  and declaration path components injectively and contain no slash (constructor keys use it).
  Applying nominal IDs to binder-aware source resolution is phase 3; this phase introduces
  the encoding boundary without changing single-file nominal spellings.
- Tests were written before implementation. `bun test test/source-units.test.ts
  test/diagnostics.test.ts test/diagnostics-coverage.test.ts test/impl.test.ts` passed (668 tests),
  and `bunx tsc --noEmit` passed. No full-suite run, import grammar, graph or implicit loader
  was introduced. Worktree checks use the existing checkout's ignored `node_modules` symlink.

### 2. Import grammar and source graph

Add `ImportItem` to the AST and file grammar, with `as` and `exposing`; regenerate using
`bun run laminar-parser`. Imports are consumed by the module coordinator before `prepareFile`,
not treated as executable uses. Add the in-memory host, filesystem host and deterministic graph
traversal, and validate file kinds, paths and policy. Interface binding follows in phase 3.

Tests: all three design import forms; apostrophes/identifier rules consistent with existing names;
wrong positions and malformed paths; relative and source-root resolution; missing files; exact
case for every component; program imports; missing/mismatched module types; expressions in
modules; direct and indirect cycles; diamond loading once; symlink aliases sharing identity and
participating in cycle detection; absent loader; conflicting mode and integer pragmas.
Exercise case errors with a fake directory host so the tests do not depend on the host filesystem.

Delivered in phase 2 (2026-12-01):

- Added file-only `ImportItem` syntax for qualified imports, `as`, and `exposing`, including
  combined alias/exposure forms. Paths and names retain apostrophes. Imports are reserved at
  nested positions; they never become expressions or executable uses. Regenerated the parser
  and syntax metadata with `bun run laminar-parser`.
- `loadModuleGraph(rootSource, { host?, sourceRoot?, mode?, ints? })` in `src/modules.ts` is the
  synchronous, platform-neutral graph boundary. It returns `{ root, order, units, sources,
  policy, ints, sourceRoot }`. `order` is deterministic and dependency-first; each `ModuleUnit`
  contains its source, non-import AST `items`, ordered `{ item, target }` import edges, and
  optional canonical filename `typeName`. Requests reuse normalized filenames; canonical source
  IDs deduplicate parsing and detect cycles across aliases. Failures aggregate independent graph
  problems and retain file-aware locations; cycles show their import locations.
- `MemoryModuleHost(files, aliases?)` supplies exact-spelling virtual sources and explicit
  canonical source aliases. `createFilesystemModuleHost(fs?)` in the separate Node-only
  `src/module-filesystem.ts` checks every component against directory entries before realpath,
  then uses the canonical filename for identity. Its injectable filesystem supports portable
  case tests. The front end imports no Node APIs and never loads files implicitly.
- Settled P1/P2/P3/P8 as proposed: relative paths use the importer, bare paths use the source root
  (defaulting to the root source's directory), `.lm` is appended, navigation is normalized, and
  source-root escape is allowed. Validated import ordering, exact spelling, capitalized aliases,
  canonical program/module file kinds, matching top-level nominal declarations, module expression
  restrictions, and whole-program mode/integer policy. Integer conflicts use
  `integer-policy-mismatch`; invalid integer settings reuse `unknown-ints`.
- `analyzeUnit` now optionally accepts graph-provided non-import `items`, avoiding a second parse.
  Plain source checking still reports `import-loader-required` when imports occur. Interface
  binding, visibility, nominal rewriting, checking/linking the graph and CLI wiring remain for
  phases 3–5; this graph intentionally does not check or execute definitions.
- Behavior tests preceded implementation, including extra tests that caught redundant diamond
  host loads and inaccurate pragma-note positions. `bun test test/modules.test.ts
  test/source-units.test.ts test/diagnostics.test.ts test/diagnostics-coverage.test.ts
  test/impl.test.ts` passed (687 tests); `bunx tsc --noEmit` and `git diff --check` passed.
  Added a reviewed absent-loader diagnostic snapshot and registered host/graph diagnostics with
  the coverage check. No full-suite run was performed.

### 3. Module scopes and qualified use

Import checked interfaces under qualified names, aliases and exposed direct members. Resolve all
reference forms and constant metadata. Check dependencies separately, then link implementation
units with their original IDs. Reject foreign `impl` and import collisions.

Tests: qualified/aliased calls, member values and lens calls; constants in both modes, including
their use in another constant; nested type annotations, construction, patterns and lenses;
`exposing` of functions, constants, nominal types and aliases; lexical shadowing; protected
parser-generated builtin references; equal private names across modules; two distinct modules
with the same basename; one module reached by multiple aliases and a diamond retains one type
identity; distinct modules' nominal types do not unify; no transitive unqualified name visibility;
no foreign extension; private helpers linked but inaccessible; dependency failure recovery.

Delivered in phase 3 (2026-12-01):

- `analyzeProgram(rootSource, options)` and `checkProgram(rootSource, options)`, exported from
  `src/modules.ts`, now check the dependency graph synchronously with explicit hosts only.
  `analyzeProgram` returns the graph, per-unit analyses/interfaces, linked elaborations and IR
  imports, plus per-unit `bindings` and `rootBindings` (source value names to original definition
  IDs, type names to identities, and constants). `checkProgram` lowers and verifies the assembled
  whole-program IR and retains the graph's integer policy. CLI/test/compiler entry-point wiring
  remains phase 5; legacy `checkSource` and `checkTests` behavior is unchanged.
- Module interfaces carry source records, public exported paths and constant metadata, checked
  value schemes with their definition IDs, and resolved type/constructor metadata. Source binding
  tables expose only the matching nominal root and its recursive `impl` members. Private helpers
  are linked once with their own identities and remain inaccessible to importers. Resolved type
  metadata is carried independently of source spelling, including metadata used transitively.
  Public leak validation is intentionally deferred to phase 4.
- Extended the existing binder-aware `impl` resolver with imported scopes, then reused that walk
  to assign injective declaration identities before per-file dependency analysis. Types, aliases,
  definitions, annotations, constructors, patterns, member values and lens callees are resolved;
  parser-invented builtin references remain protected. Alias syntax is rewritten in its defining
  scope before being carried between files. Added identity decoding at the centralized identity
  boundary for checking and diagnostic presentation. Equal basenames and private names remain
  distinct, while aliases, canonical routes and diamonds share one checked implementation.
- Qualified imports, aliases and explicit direct-member exposure now work, including exposed
  nested types/aliases and fresh constant calls in both modes. Settled P4/P5 as proposed: imported
  file bindings cannot collide with declarations, other imports, builtins or prelude; local value
  binders may shadow imports. Existing member-shadowing rules apply to exposed file names.
  Imported types and local aliases of them cannot receive an `impl`.
- A failed file publishes no interface; its importers are unavailable, suppressing cascaded
  member errors, while independent graph branches still report failures. Diagnostics retain
  original source locations and root-to-dependency import-chain marks, show imported spellings,
  and restrict suggestions to visible members. IR imports are deduplicated by identity and
  checked for consistency before verified linking.
- Behavior tests preceded implementation. Targeted module scope tests include reference execution
  of private recursion, constants and lens calls, plus distinct identity, canonical-route reuse,
  alias scope, privacy, collisions and failure recovery. `bun test test/module-scopes.test.ts
  test/modules.test.ts test/source-units.test.ts test/diagnostics.test.ts
  test/diagnostics-coverage.test.ts test/impl.test.ts` passed (707 tests); `bunx tsc --noEmit`
  and `git diff --check` passed. No full-suite run was performed. Empty namespaces, public leaks,
  dependency test selection and backend/CLI integration remain in their assigned later phases.

### 4. Public interfaces and empty namespace types

Validate public schemes and transparent representations for private nominal leaks, expanding
aliases in the defining module. Allow the empty nominal backing `[]`, including namespaces with
mutually recursive nested types. Carry all nominal properties through interfaces and verifier
metadata; do not invent a constructor or runtime value for the namespace type.

Tests: private aliases expanding to public types; aliases whose original names are shadowed in
the importer; private nominal leaks through inferred results, bounds/effects where applicable,
aliases, fields and case payloads; public transitive types accepted without a direct import;
unused private types and private helper calls accepted; `Ast.Expr`/`Ast.Stmt` mutual recursion;
impossible namespace construction and empty matches follow the language's uninhabited-type rules;
transparent construction, matching, record access and lenses across files; equality, copying,
dropping and linearity in both modes. Include conflicting structural needs/errors to confirm
imports have not silently namespaced their labels.

Delivered in phase 4 (2026-12-01):

- Settled P6/P7 as proposed. Public inferred/written value schemes, transparent nominal backing
  types, and expanded public aliases reject remaining private nominal identities with
  `private-type-leak`. The diagnostic points to the exported declaration, relates the private
  nominal declaration, and retains dependency import-chain locations. Validation happens before
  publishing any interface, implementation, or metadata; independent branches still report errors.
- Alias expansion reuses the inferencer in the defining identity scope, including prelude types
  and parameter substitution. Private aliases of public representations and erased unused alias
  arguments are accepted. Private helper calls and unused private nominal types remain valid.
  Public types carried through a transitive interface work without a direct source binding.
- Empty nominal backing `[]` now declares no constructors, wrapper, or runtime value. Empty
  namespace modules can export mutually recursive nested types, qualified or exposed. Existing
  uninhabited-type syntax rules remain: empty `match` still reports `empty-case`, as it does for
  structural empty unions; no empty-match elimination feature was added. Removed the obsolete
  `unsupported-backing` diagnostic fixture and updated its former rejection tests.
- Checked analysis and typed programs now carry optional `nominalTypes` metadata (identity,
  parameter count, constructor cases, linear flag), independently of constructor imports.
  `Checker.nominalTypes`, `analyzeUnit(...).nominalTypes`, and analyzed test records supply it;
  `lowerTypedProgram` accepts it as the optional third argument. Single-source checking/tests
  and `checkProgram` preserve it. The verifier checks constructor metadata consistency and
  retains empty nominal domains and linear flags without inventing a callable constructor.
- Added behavior tests for private leaks through inference, annotations, aliases, fields, case
  payloads, needs and throws; alias scope/erasure; transitive types; empty namespace recursion;
  transparent record construction, patterns and lenses; generic bounds, equality, copying and
  dropping in both modes; transitive linear resources in dual mode; structural needs/error
  conflicts; and failed-interface recovery. Tests preceded implementation. `bun test
  test/module-interfaces.test.ts test/module-scopes.test.ts test/nominal-union.test.ts
  test/impl.test.ts test/source-units.test.ts test/modules.test.ts test/diagnostics.test.ts
  test/diagnostics-coverage.test.ts` passed (833 tests, 2 existing allocation-check skips);
  `bunx tsc --noEmit` and `git diff --check` passed. No full-suite run was performed.
- Phase 5 should preserve/merge `nominalTypes` when assembling dependency test programs and
  routing compiler entry points. CLI/compiler integration, test selection, imported `rejects`
  context, backend samples and language/CLI documentation remain phase 5 work.

### 5. CLI, tests, host exports and backends

Thread the module host and root identity through check, run, emit, test, reference execution,
linear compilation and host-library compilation. Add an explicit source-root option and
`test --dependencies`. Tests in a module see its private items; tests in a different file see its
imports only. `rejects` blocks inherit the containing file's imports without changing last-item
group and hiding rules. Add import highlighting and useful syntax diagnostics; the browser can
continue using a single file and reports `import-loader-required` without a virtual file host.

Use multi-file fixtures through a shared in-memory loader in front-end tests. Filesystem CLI tests
also cover path and case behavior. Keep test selection separate from production reachability;
tests in dependencies do not run during ordinary execution. Attribute test names and failures to
their source file, and keep repeated names legal across different modules.

Add execution samples covering a private recursive helper, generic imports, imported constants,
nested records and unions, duplicate basenames, cross-module throws/needs, and a linear resource
passed through a transparent module in dual mode. Run on the typed reference, C with ASan/UBSan
and optimized C, Go, Wasm where its toolchain is available, and the linear/JS path in pure mode.
Use existing backend capabilities; record unavailable toolchains rather than claiming parity.
Verify the merged typed IR for every sample before emission.

Host tests: a root export calls an imported generic member and returns an imported nominal type;
handles retain unique identity; default host symbols are valid and collisions are diagnosed;
root private export selection still works. Select exports through the root binding table instead
of a hardcoded `unit/definition/` prefix.

Update the language and CLI documentation with import resolution, visibility, policies, test
selection and transparent representation rules. Link this plan from the parent design. Record
delivered behavior and any differences here before moving the plan to `done`.

Delivered in phase 5 (2026-12-01):

- All source compiler entry points accept `SourceOptions`: explicit `{ id, path }` source
  identity, a synchronous module host, source root, mode and integer policy. `checkSource`,
  `checkTests`, `compileSource`, `compileLinear`, `compileLibrary`, reference tests and compiled
  tests use the same graph/checking path when supplied a program context. Legacy source calls
  keep their original definition identities, diagnostic formatting and host ABI names. The
  compiler exports graph APIs and `MemoryModuleHost`; filesystem access stays in the Node-only
  host. Verified lowering merges nominal metadata by identity, including empty namespaces.
- CLI check/run/emit/test supply canonical root identity and the filesystem host. Added
  `--source-root <directory>` to every command and `test --dependencies`. Root display paths
  preserve the caller's spelling while identity uses realpath. Positioned graph usage errors
  now retain their codes and source excerpts in full/short output. Relative and bare source-root
  forms of the Stack program both execute; case mismatches are portable errors.
- Settled P9/P10 as proposed. Tests default to the root; dependency selection visits each module
  once, dependency first, including diamonds. Every reachable production definition is checked
  either way. Test programs omit root production expressions, including when a dependency's tests
  are selected. Repeated test names across files are legal. Tests retain their file and registry;
  reference failures raised inside dependency helpers identify that dependency and excerpt.
  Compiled compile-time errors retain source origins; compiled runtime failures identify the
  test file (the existing runner does not return runtime source origins).
- Rejection blocks inherit imported qualified/exposed bindings, constants and the containing
  file's private definitions. Their preparation reuses binder-aware resolution and identities;
  logical last-item groups and later-definition hiding are preserved. Builtin declaration
  failures stay inside the rejection boundary. Imported source spellings are used for expected
  message matching and failure reports rather than encoded canonical identities.
- Host exports select original definitions through root bindings, including private root
  helpers and members; arbitrary dependency definitions are not selectable. Imported generics
  and returned nominal handles work. Module handle names combine readable nominal paths with
  a 64-bit source-identity digest; equal basenames remain distinct, raw canonical paths do not
  enter host symbols, apostrophes produce valid defaults, and symbol collisions are diagnosed.
  A native C host consumes a returned imported handle under ASan/UBSan with zero live allocations.
- Backend-wide import availability errors now carry the first typed source use as their origin.
  This fixes dependency diagnostics that previously had no location. Added import/as/exposing
  highlighting, alias type highlighting and useful incomplete/misplaced import diagnostics.
  The browser build remains platform neutral; its single-file editor still reports
  `import-loader-required` without a virtual host. Language, API and CLI docs describe the
  delivered resolution, visibility, policies, transparency and test selection rules.
- Behavior tests preceded implementation. Shared in-memory fixtures exercise private recursive
  helpers, generics, constants, nested records/unions, equal basenames, structural needs/throws
  and transitive linear resources in dual mode. Every execution sample's merged typed IR is
  verified before emission. All installed toolchains were exercised successfully: typed
  reference, native C with ASan/UBSan, optimized C, Go, and Emscripten/Wasm under Node, for all
  three samples. The compatible pure sample also executes on linear/JS. No toolchain was
  unavailable; Emscripten execution required sandbox escalation for its installed compiler cache.
- Existing backend restrictions were preserved rather than extended: linear/JS rejects dual
  mode and dependency effects (`#need`), and does not support checked-error handling. The
  needs/throws sample explicitly verifies its existing unsupported diagnostic on that path;
  no cross-backend parity is claimed for unsupported operations. There is no multi-file browser
  editor, package format, opacity or separate compilation in this delivery.
- Final targeted regression command covered module integration/backends/graphs/scopes/interfaces,
  source units, compiler, host exports, highlighting, test/rejection runners, mutual recursion,
  impls, diagnostics and diagnostic coverage: **932 passed, 38 opt-in execution tests skipped,
  zero failures** across 16 files. A separate `LAMINAR_EXEC=1 bun test
  test/module-backends.test.ts test/compiler.test.ts test/host-exports.test.ts` passed **39 tests**,
  including the complete multi-file matrix, compiled module tests on native/Go, native host
  execution and the legacy Wasm host test. `bunx tsc --noEmit`, `git diff --check` and
  `bun run web:build` passed. Vite reported its existing output-directory/chunk-size warnings.
  No full-suite run was performed.

## Completion gate — passed

- The `Stack` example above checks and runs as two files, with both relative and source-root
  imports; a private helper cannot be called by the importer.
- A namespace module exports mutually recursive nested types, usable qualified or exposed.
- Multiple routes to one module preserve identity; equal type names in distinct modules remain
  distinct. Import order does not change inferred types, linking or behavior.
- Errors in dependencies, related declarations and backend origins show the right file and source.
- Every supported execution entry point accepts the same multi-file program and policy.
- Existing single-file behavior is preserved, with targeted regressions and type checking passing.

## Risks and out of scope

The largest risks are incomplete reference rewriting, losing ownership/effect metadata at the
interface, alias expansion in the wrong scope, and retaining single-source assumptions in errors
or host export selection. The identity and multi-file tests are gates, not optional cleanup.

Opaque types, private members inside `impl`, method calls, `where` clauses, builtin migration,
package manifests, remote dependencies, re-export syntax, import cycles, separate compilation,
incremental caches and multi-file browser editing are out of scope. Transparent modules provide
name privacy but cannot enforce a linear resource protocol: an importer can still destructure its
representation until opacity is implemented.
