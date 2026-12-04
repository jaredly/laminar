# Plan: receiver method calls

Status: complete (2026-12-03). Implements phase 8 of the
[nominal types and type modules design](../nominal-types-and-type-modules.md#method-calls),
after the delivered [`impl` blocks plan](../done/impl-blocks-plan.md),
[type modules plan](../done/type-modules-plan.md), [opaque types plan](../done/opaque-types-plan.md)
and [builtin type modules plan](../done/builtins-as-type-modules-plan.md). Examples below are
design examples; executable coverage lives in `test/method-calls.test.ts`, the shared module
backend fixtures and the CLI/browser integration suite.

## Goal

Let a call on a statically known nominal receiver use the type's existing member:

```text
type Counter := Int
impl Counter {
    fn make(n) { Counter.(n) }
    fn add(Counter.(n), amount) { Counter.(n + amount) }
    fn value(Counter.(n)) { n }
}

(Counter.make(4).add(3).add(2).value(), "abc".charList())
```

The method forms mean exactly:

```text
(Counter.value(Counter.add(Counter.add(Counter.make(4), 3), 2)), String.charList("abc"))
```

Method calls are checked source shorthand, not a new calling convention. After resolution they
must reach the same generic scheme, definition ID, typed IR and backend code as the qualified
call. A receiver is evaluated once, as the first argument. Structural record function fields,
ownership, dependency injection, checked errors, lens results and backend support keep their
current rules.

The result should make ordinary pipelines readable without committing Laminar to automatic
borrowing, runtime method tables, inferred `where` clauses or operator overloading.

## Decisions

### Carried from the parent design

- `r.m(a)` means `T.m(r, a)` when `r` has statically known nominal type `T`. Every such call can
  also be written with the qualified member.
- A structural record receiver keeps today's function-field behavior. An unresolved receiver also
  keeps today's field inference; no method resolution is deferred until the end of a definition.
- A plain first parameter reads or consumes the receiver according to the existing signature and
  ownership policy. A first parameter written as a lens is not callable with dot syntax: write
  `T.m(~r, a)`. Qualification never adds an implicit borrow.
- A method may return a lens. Existing leading `~` syntax continues to apply to the call's result;
  `~r.m()` does not mean borrowing `r` as the receiver.
- Generic code without a known nominal receiver does not acquire an inferred method constraint.
  Explicit `where` clauses are phase 9, not part of this plan.
- Within one file, a possible `.m(` call conservatively contributes edges to every local member
  named `m` when the mutual-recursion graph is built. This is necessary because types are not
  known when that graph is constructed.

### Implementation defaults

Phase 1 made these rules concrete in parsing and diagnostic tests before the execution work.

1. **The receiver is the first argument only.** There is no receiver-first rearrangement of the
   remaining arguments and no special receiver ownership mode. Constants, non-function members,
   zero-argument functions and functions with a lens first parameter are not method-call targets.
2. **Nominal identity selects the owner.** A local, imported, nested, builtin or prelude nominal
   type uses its canonical identity, not its source alias or a short printed name. Type arguments
   do not participate in member selection; normal scheme instantiation and unification handle
   them independently at each call.
3. **Only visible members participate.** Imported calls use the public members installed by the
   module interface. Opacity hides representation access, not public methods. Private top-level
   helpers do not become methods. Builtin members resolve to their existing native definitions.
4. **Methods take precedence only on a known nominal receiver.** A nominal record's method wins
   over direct `r.m(a)` field-call syntax; `(r.m)(a)` remains the explicit way to call a function
   field. Reject an `impl` function whose name collides with any backing record field, with the
   field and method locations in the diagnostic. Do this even if the field is not a function.
5. **No bound-method value is introduced.** `let f = r.m` remains ordinary field access and does
   not capture `r`. First-class method values continue to use `let f = T.m`.
6. **Value receivers and chains are supported.** `make().m()` and `a.f().g()` evaluate each
   receiver once. This does not relax the existing rule that structural field access needs a
   place. A temporary whose type is unknown or structural gets a targeted method/field diagnostic
   rather than speculative inference or a second evaluation.
7. **Resolution ends at an ordinary direct call.** Do not add a method-table value, dynamic
   dictionary, wrapper definition or backend dispatch opcode. A native member keeps its
   `native/<name>` identity and exact contract.
8. **Operators remain intrinsic.** Declaring `plus` or `is_eq` changes neither arithmetic nor
   equality. This phase adds no user-defined operators or general method syntax for aliases,
   structural records, type variables or lens expressions.

## Current integration points

These are code-reading observations for the proposed implementation; they are not implementation
or execution results.

- [`laminar.cst`](../../src/frontend/laminar.cst) already parses the common `x.m(a)` shape as an
  `apply` whose callee is a `field`. General `Linear(...)` application also handles the qualified
  form and may preserve parentheses as a one-item `tuple`. Verify that distinction before adding
  syntax; do not regenerate the parser unless the grammar or its actions actually change.
- [`ast.ts`](../../src/frontend/ast.ts) represents `apply` and `field` separately. A small amount
  of method-candidate metadata can preserve source spelling and conservative dependencies without
  introducing a new runtime expression. Every AST walker, resolver, capture pass and elaboration
  path must handle any added metadata deliberately.
- [`impls.ts`](../../src/frontend/impls.ts) removes `impl` blocks before checking, resolving member
  references to full names. It owns `Names`, `Expansion`, lexical scopes and the existing member
  diagnostics. Extend this path with method candidates; do not build a second, syntax-only member
  resolver in the parser.
- [`dependencies.ts`](../../src/frontend/dependencies.ts) calls `captureUses`, forms the
  strongly-connected function groups, and is shared by file checking and `rejects`. Current field
  calls contribute their receiver but no member edge. Candidate names must survive module identity
  rewriting and participate in both paths.
- [`check.ts`](../../src/frontend/check.ts) holds visible schemes, native/declaration definition
  IDs, nominal metadata and imported implementation metadata. Imported interfaces contain public
  values, while opaque backing declarations remain compiler-only. Method lookup should reuse the
  exact visible binding selected by `${ownerIdentity}.${member}` and its definition ID.
- [`builtin-modules.ts`](../../src/frontend/builtin-modules.ts) supplies compiler-provided members
  under those same qualified keys. Their owner/member inventory, policy-aware schemes and native
  identities make builtin receivers a lookup case, not another native registry.
- [`infer.ts`](../../src/frontend/infer.ts)'s `call` sets up lens arguments, infers a callee,
  tracks recursive targets, checks ordinary arguments, needs and throws, and handles lens results.
  Its `fieldPlace`/`fieldSteps` path consumes a place and refines unknown receivers into records.
  Method resolution must join `call` after selecting a real member, not bypass or approximate
  these operations. Shared factoring is preferable to a second call implementation.
- [`module-check.ts`](../../src/module-check.ts) maps aliases and local declarations to canonical
  identities and installs only public imported values. Use the same mapping for method candidates
  and selected targets, including nested types and transitive imports.
- [`test/backend/module-fixtures.ts`](../../test/backend/module-fixtures.ts) and
  [`test/module-backends.test.ts`](../../test/module-backends.test.ts) already exercise reference,
  pure linear/JS, sanitized and optimized C, Go, Wasm, and TypeScript on Bun and Node in both
  integer modes. Extend this shared harness rather than creating a method-only backend harness.

## Approach

### Preserve candidates without committing to a field or a method

Represent the direct `receiver.name(args)` shape as a method candidate while retaining its original
field callee, source locations and receiver. Record same-file candidate member names as dependency
metadata, not as actual free-variable uses. Parenthesized `(receiver.name)(args)` must remain a
plain field call. Qualified `T.m(a)`, indexing, assignment and record field reads are unchanged.

When module scopes rewrite names, map the candidates through the same value scope as explicit
member references. The dependency graph resolves local candidates to function indices; imported
candidates need no local edge because imported implementations are already checked. Conservative
same-name edges may enlarge a group, but must never capture lexical locals, add runtime imports or
change the definitions exported by a file.

Test a same-file recursive `Tree`/`Forest` pair with mutually calling `size` methods, a structural
record whose function field has the same name, and a `rejects` block whose final failure depends
on the conservative method group.

### Resolve once, then use the ordinary call pipeline

Add an inference-time resolver that returns a real visible member binding for a known nominal
owner. Reuse normal instantiation; do not infer a target by matching only a type string or by
stripping module identities. Before checking a method, require a function with at least one
argument and a plain first parameter. Produce an `unknown-member` suggestion for a missing name,
and a targeted eligibility diagnostic that shows the qualified form for zero-argument or
lens-receiver members.

For a variable or field-path receiver, inspect the place's current type without consuming it. A
known nominal type selects a method; a structural or unresolved type takes the existing field
path. This preserves today's field inference and ownership for `fn f(r) { r.run() }`.

For a temporary or chained receiver, infer it exactly once in first-argument position. Since old
structural field access already rejects a temporary, no field-evaluation rollback is needed. A
known nominal result selects the member; otherwise report that no nominal receiver is known. Do
not run a second speculative inference over the receiver or rewind ownership and borrow state.

After target selection, synthesize the resolved global callee with the original member location
and prepend the receiver to the arguments. Feed that through the same `call` core as a qualified
call, including recursive target lookup, argument hints, lens setup/restoration order, `callsOnce`,
needs, throws, result modes and lens-return handling. Preserve source locations for receiver and
argument diagnostics. The checked/elaborated result must contain the selected definition or native
ID, not an unresolved candidate.

### Validate name collisions without hiding representation boundaries

Once a nominal declaration and its members are known, compare local record backing fields with
function member names and reject collisions at declaration. This uses the defining file's
implementation metadata, including for an opaque type. Do not expose backing fields to importers
or permit a receiver call to bypass an opaque constructor/pattern restriction.

Method lookup itself uses only source-visible members. Transparent and opaque receivers therefore
share the same call path, while a private helper with the same short name remains irrelevant.

### Keep downstream program representations unchanged

Require typed-IR tests to show that `x.m(a)` and `T.m(x, a)` have equivalent selected targets and
instantiations. Verify that no additional forwarding function, synthetic file export or dynamic
callable member is introduced. Native members keep existing backend capability checks and runtime
contracts; user members use existing specialization and direct-call lowering.

Run equivalent qualified and method programs in pure and dual modes. The execution corpus should
include ownership transfer, checked throws, dependency injection and lens results so the new
syntax cannot accidentally skip a portion of `call` that a scalar-only happy path misses.

## Phases

### 1. Candidate preservation, member lookup and dependency edges

Confirm the proposed defaults, especially parenthesized field calls, field/method collisions and
value receivers. Add candidate metadata through parsing, `impl` expansion, module rewriting,
capture/dependency analysis and `rejects`. Build lookup from visible bindings and canonical
nominal identities, with receiver-eligibility and suggestion diagnostics.

Reject record-field/function-member collisions. Add no method execution yet unless the resulting
direct call can already use the ordinary checker without special ownership behavior.

Validation: parser snapshots for direct, parenthesized, chained and `~` forms; same-name recursive
dependency groups; lexical shadowing; unknown/missing/static/lens-receiver members; canonical
lookup for local, nested, imported and builtin owners. Verify candidates never become runtime free
variables or exports and import loaders are not invoked merely to register candidates.

### 2. Single-file inference, ownership and recursive calls

Resolve known nominal receivers and lower them to ordinary direct calls. Preserve structural and
unknown receiver field behavior, and support temporary/chained nominal receivers without duplicate
evaluation. Reuse the common call implementation for generic instantiation, ownership, effects,
throws, callback contracts and lens results.

Validation in both policies: transparent scalar/union/record types, nested generics and independent
instantiations; method chains; `mut` transfer and shared reads; pure-mode consumption; checked
throws and lens restoration; dependency needs; same-file self and mutual recursion; lens-returning
methods. Cover unknown and rigid receivers, structural function fields, explicit `(r.m)(a)`,
field/method collision errors, zero-argument members, lens-first members and typo suggestions.
Verify the receiver is evaluated once and the receiver's source position appears in errors.

### 3. Modules, opacity and builtin/prelude receivers

Exercise method calls through import aliases, direct exposures, nested types, transitive and
diamond dependencies. Include public methods on opaque types, whole-value `linear opaque` transfer,
and private same-named helpers that must not be selected. Builtin and prelude receivers use the
same implicit interfaces without a loader; at minimum cover `String.charList` and a non-lens Float
conversion/rounding member where parsing is unambiguous.

Keep `Vector.size(~v)` and other lens-first natives qualified. Confirm that method spellings of
native members preserve native IDs, checked errors, generic bounds and backend claims, and that
no source corpus uses a conversion with the wrong owner merely to make a method example work.

Validation: single-file and browser-safe APIs need no loader; imported opaque representation rules
remain enforced; module interfaces expose no additional method metadata by default; existing
qualified calls still work; all `rejects` paths see the same visibility and diagnostics.

#### Phase 3 results

Delivered in commit `2ee3586` (`Deliver receiver method call phase 3`), already included in
`deferred-type-errors`. Imported opaque types use their abstract nominal identity for receiver
selection, with members resolved through the existing visible bindings. No additional method
metadata is exported by module interfaces.

The method-call suite covers aliases, exposures, nested and generic types, canonical identity
through transitive and diamond dependencies, public opaque methods, linear opaque transfer,
private helper visibility, `rejects`, and builtin String/Char/Float calls. Native definitions,
checked conversion errors and backend claims are preserved; lens-first natives stay qualified.
A transitive type's members require a direct import to be visible to the caller.

Revalidated on 2026-12-03 from `deferred-type-errors`:

```sh
bun test test/method-calls.test.ts
# 56 pass, 0 fail
bun test test/impl.test.ts test/opaque-interfaces.test.ts \
  test/opaque-representation.test.ts test/builtin-member-resolution.test.ts \
  test/module-scopes.test.ts test/module-interfaces.test.ts
# 611 pass, 0 fail
```

The cross-backend execution, CLI/browser and reference-documentation gates were left for phase 4,
whose results follow below.

### 4. Execution and documentation gate

Extend shared module fixtures with direct and chained methods, independent generic instantiations,
recursive same-name methods, ownership/error/lens-result cases, imported opaque calls and native
members. Verify typed IR selected targets before evaluation. Use method and qualified forms of one
program to compare results and confirm that no dynamic dispatch wrapper appears.

Run the new method suite with existing `impl`, parser, scope/interface, opaque, builtin, testing
and checked-resource suites. Run targeted reference, pure linear/JS, sanitized and optimized C,
Go, supported Wasm and TypeScript execution through the shared module gate, including both integer
modes and both supported TypeScript runtimes. Exercise CLI check/test/run/emit and browser catalog
examples with method calls. Record unavailable toolchains and existing target restrictions rather
than expanding backend support.

Validation commands should name the targeted files, for example:

```sh
bun test test/method-calls.test.ts test/impl.test.ts test/opaque-interfaces.test.ts \
  test/opaque-representation.test.ts test/builtin-member-resolution.test.ts \
  test/module-scopes.test.ts test/module-interfaces.test.ts test/module-backends.test.ts
bunx --no-install tsc --noEmit
EM_CACHE=/tmp/laminar-phase4-emcache LAMINAR_EXEC=1 bun test \
  test/method-calls.test.ts test/module-backends.test.ts test/checked-vectors.test.ts
bun run web:build
```

Update the type-inference and compiler references with receiver resolution, field precedence,
ownership and diagnostics. Mark parent phase 8 built, record implementation choices and actual
validation here, and move this plan to `docs/done/` only after the execution and documentation
gates pass. Do not require a repository-wide unfiltered test run as a substitute for these targeted
feature and execution gates.

## Phase 4 results (2026-12-03)

Extended the shared module fixtures with method chains, imported opaque generic members with
independent instantiations, callback arguments, receiver evaluation counted through a lens,
same-name Tree/Forest recursion, dependency needs, checked-error lens restoration, lens results,
linear opaque transfers and builtin String/Float receivers. Both pure and dual policies run;
lens-first operations stay qualified. Method and qualified variants compare selected typed-IR
instances (including type arguments and function types) and unit IDs before executing through the
same harness. No forwarding definition or dispatch representation was introduced.

The shared module gate now runs default and exact integer modes on reference, pure linear/JS,
sanitized C, optimized C, Go and Wasm, as well as the existing TypeScript batch on Bun and Node.
The pure linear backend retains its existing dependency-injection restriction, asserted by the
fixture; dual mode remains outside that backend's support.

Added `examples/method-calls.lm` and CLI/browser integration coverage. CLI check/test/run/emit
exercises aliases, exposures, public opaque methods, rejection visibility and builtin receivers.
This found and fixed the TypeScript CLI path dropping the filesystem module host: it now shares
`programOptions` with the other targets and passes the integer policy into checking. Reference,
JS and TypeScript CLI execution agree; all available target emitters pass. The browser catalog
checks and emits the example without a loader. Updated the inference/compiler references and
marked parent phase 8 built.

Validation from this worktree:

```sh
bun test test/method-calls.test.ts test/impl.test.ts test/opaque-interfaces.test.ts \
  test/opaque-representation.test.ts test/builtin-member-resolution.test.ts \
  test/builtin-modules.test.ts test/module-scopes.test.ts test/module-interfaces.test.ts \
  test/parser-recovery.test.ts test/syntax-sugar.test.ts test/testing.test.ts \
  test/checked-resources.test.ts test/web-examples.test.ts test/web-inspect.test.ts \
  test/method-calls-integration.test.ts
# 777 pass, 2 compiled resource checks skipped here (run below), 0 fail

TMPDIR=/private/tmp EM_CACHE=/private/tmp/laminar-phase4-emcache LAMINAR_EXEC=1 bun test \
  test/method-calls.test.ts test/method-calls-integration.test.ts \
  test/module-backends.test.ts test/checked-vectors.test.ts test/checked-resources.test.ts
# 382 pass, 0 fail, no skips; includes strict generated TS checking and both TS runtimes

bun test test/deferred-type-errors-defaults.test.ts
# 13 pass, 4 optional compiled checks skipped, 0 fail
bun cli/laminar.ts test examples/method-calls.lm --type-errors strict
# 3 pass, 0 fail
bun cli/laminar.ts check examples/method-calls.lm
bunx --no-install tsc --noEmit
bun run web:build
# all pass; web build retains its existing chunk-size advisory
```

The initial Emscripten run failed while building system libraries through macOS symlinked temp
paths. A standalone probe warmed the writable cache from `/private/tmp`; the canonical `TMPDIR`
above then passed the complete gate, including every Wasm fixture. No requested toolchain was
unavailable and no backend support was expanded. No unfiltered repository-wide suite was run.

## Completion gate

- A known nominal `r.m(a)` resolves through canonical type identity to the visible `T.m`, inserts
  the receiver exactly once, and emits the same direct target as `T.m(r, a)`.
- Structural/unknown receiver field calls, explicit parenthesized field calls and qualified member
  calls retain their behavior. No bound-method capture or automatic borrowing is introduced.
- Same-file dependencies are conservative and recursion-safe; imports, opacity, nested generics,
  native members and `rejects` use the same visibility and native/declaration identity rules.
- Needs, checked errors, ownership, `callsOnce`, lens arguments/results and cleanup match the
  equivalent qualified call in both policies.
- Typed IR and every supported backend use existing direct calls, with no invented native IDs,
  method dictionaries or wrapper functions.
- Targeted compiler and execution gates, CLI/browser checks and documentation are complete.

## Risks and out of scope

The main risks are consuming a receiver while deciding between field and method behavior,
resolving an alias to a short-name member of the wrong module, missing a conservative recursive
edge, dropping mode/effect metadata when constructing the replacement call, and losing the syntax
distinction between `r.m(a)` and `(r.m)(a)`. A secondary risk is testing only owned scalar results,
which would not exercise fixed/owned lens restoration or throw cleanup.

No end-of-definition method inference, inferred constraints, explicit `where` syntax, lens receiver
sugar such as `.~m`, bound method references, private-member system, operator overloading, dynamic
trait dispatch, automatic dereferencing, new collection algorithms or new native operations are
required. Tightening conservative dependency groups with trusted signatures is a later optimization,
not a correctness requirement for phase 8.
