# Return borrow annotations

Status: complete. Stages 0, 1a, 1b, 2a to 2d and 3 are done (see [Decisions](#decisions)): the
reference evaluator and the TypeScript, C, Go, Wasm and linear (`js`) backends release arguments,
and the SQLite platforms use `~Stmt.prepare` with `borrows []`. Only Lean extraction still refuses a
releasing function. Where an earlier section and Decisions differ, Decisions wins.
Signatures use the spellings from the [read-only lenses plan](readonly-lenses-plan.md), which should
land first: `~T` is a read-only borrow, `mut ~T` a writable borrow and `own ~T` an owned lens.

## Goal

A function returning a lens should state which inputs stay borrowed while that lens is alive.
An input used only to create the lens should become available again when the call returns.
The relationship must appear in displayed type signatures, including inferred signatures and
function values. Callers should never need to inspect the implementation to discover it.

The motivating example is SQLite. Today the usable API is:

```text
let stmt = ~Stmt.scoped(Stmt.prepare(~db, sql))
```

The desired API is:

```text
let first = ~Stmt.prepare(~db, firstSql)
let second = ~Stmt.prepare(~db, secondSql)
Db.exec(~db, otherSql)
```

Each statement owns its cleanup, and preparing it borrows the database only during the call.
The database remains available while the statement is open. This requires changing the current
rule that any borrowed lens parameter makes a returned lens a sublease of the borrowed inputs.

## Mental model

Teach one sentence:

> A returned lens keeps the listed inputs borrowed until it ends.

An empty list means the call has finished borrowing its inputs before returning the lens.
A nonempty list means those inputs stay unavailable under the existing exclusive-borrow rules.
Ending the lens releases those borrows and runs its cleanup as usual.

The list describes a relationship between one function's inputs and its lens result. Its names
refer to parameters. Users do not declare lifetime variables, compare lifetime lengths, write
outlives constraints, or add lifetime arguments to ordinary data types in this work.
Existing scope, move, restoration and cleanup rules continue to determine when a lens ends.

There is a related lifetime question underneath: what must remain borrowed while a value exists?
Keep the surface answer local to the function signature. Do not expand the feature into a general
lifetime language to solve the SQLite case.

## Proposed signature syntax

Use a `borrows [...]` clause after the lens result, following its cleanup-effect suffix:

```text
prepare :: (mut ~Db, String) ={Db.Error, !Sql.Read}> own ~Stmt![] borrows []

focus :: (source: ~Record) ={![]}> ~Field![] borrows [source]

select :: (left: ~T, right: ~T, Bool) ={![]}> ~T![] borrows [left, right]
```

Read the first signature as: preparing can fail with `Db.Error` and perform `Sql.Read`; the
returned lens is owned, its cleanup has no declared effects, and it retains no input borrows.
The second keeps `source` borrowed. The third may depend on either input, so callers must keep
both borrowed. The list is a conservative contract, not a promise to use every named input.

Parameter labels such as `source:` are a proposed addition to function-type syntax, not named
call arguments. They let the clause refer to parameters without introducing separate lifetime
names. A label is scoped to its own function type and denotes a parameter position. Renaming
it does not change the type, and it need not match the implementation's local parameter name.
Nested callback types have their own labels; a clause cannot refer to an outer type's labels.

This spelling is the recommendation to prototype in stage 0. Check parser ambiguities with
records, expanded `A/B` lens types, function-valued lens targets and cleanup effects before
settling it. Compare it against a positional spelling on real displayed signatures. Prefer
parameter names if positional references require readers to count arguments. Do not ship two
equivalent spellings just to avoid making that decision.
Treat `borrows` contextually in result annotations so existing identifiers do not become reserved.

### Ownership and defaults

Keep the existing ownership vocabulary:

| Effective return borrow list | Result spelling | Meaning |
| --- | --- | --- |
| Empty | `own ~T` | The caller owns the lens and its cleanup obligation. |
| Nonempty | `~T` or `mut ~T` | The result remains tied to the listed caller borrows. |

Reject an inconsistent explicit ownership marker. A moved `own ~` parameter is not a retained
caller borrow: the callee has received its ownership obligation. Forwarding that lens must
continue carrying its cleanup and effects.

For the first version, omission preserves today's behavior: a lens result retains all borrowed
lens parameters. With none, the list is empty. Apply this default to unannotated functions,
written signatures and nested function types. An explicit clause opts into a smaller set.
Body analysis checks the clause; precise automatic narrowing of omitted clauses is deferred.
This avoids changing old contracts merely because a body stops using an argument.

Displayed signatures always expand the effective list, including `borrows []`. When the default
retains otherwise unnamed arguments, the printer supplies deterministic parameter labels such
as `arg1`. Those labels bind in the printed function type so the result can be copied back into
source. The list must not disappear behind effect/error abbreviation or a hover-only explanation.

Explicitly listing a superset is allowed: callers observe the stated conservative contract, even
if the implementation could release an input earlier. There is no `borrows *`, public borrow-set
variable or lifetime inequality in the first version.

## Semantics and checking

### Prove the contract at the yield boundary

The checker must distinguish setup from the continuation that survives the lens being yielded.
An input can be used during setup without appearing in the returned lens's borrow list.
It must appear if the returned focus, deferred restoration, cleanup or anything they retain
depends on that input. Calls and forwarded lenses contribute their declared dependencies.
This is live borrow dependence, not ordinary data dependence: copying a plain value from an input
during setup does not by itself retain a borrow. Analyze lens capabilities and restoration
obligations, not merely which inputs contributed to the returned value.

For each return path, compute the required input dependencies and require them to be contained
in the declared list. Include transitive dependencies and the state captured by cleanup; checking
only the final focus or searching the cleanup text for parameter names would be unsound.
A branch returning either of two input lenses requires both in the contract. A local owner cannot
escape unless ownership of that owner and its cleanup is transferred into the result.

Unknown dependencies remain conservative. Recursion groups must settle their dependency summaries
before validating an empty or reduced list; an unresolved self-call is not evidence of independence.
Borrowed-closure capture restrictions remain in force. This feature does not permit a borrowed
parameter to escape in a closure as a way around the return contract.

### Complete each argument at the right time

All borrowed arguments are active during the call, so argument overlap rules still apply.
On successful lens return, restore and release unlisted argument borrows before exposing the
result to the caller. Retain listed arguments until the returned lens ends. On a checked failure
before a result is yielded, restore all borrowed arguments and unwind normally.

Within each completion event, preserve the existing last-first restoration order. Mixed lists
introduce two completion events; prove their ordering on computed and type-changing argument
lenses rather than implementing an empty-list special case only. An unlisted `A/B` input must
already have become `B` when the function returns its lens.

Cleanup effects follow the same split: ending an unretained argument can perform effects during
the call, while ending retained arguments happens with the result. Preserve effects of moved
owned lenses as well. The change must never make effects disappear by releasing a loan earlier.
Fatal host failures keep their existing cleanup-free behavior.

### Carry the contract through function values

Store the resolved relationship on the function type as canonical parameter indices. Source
labels are presentation metadata. The relationship must survive aliases, import/export,
instantiation, callbacks, closures, specialization, method receivers and recursive calls.
An indirect call must behave exactly like a direct call with the same displayed type.

For the first version, require matching effective lists when comparing function types, including
nested callback types. Check each function's body against its own stated upper bound. Do not add
implicit conversions between owned and borrowed lens results or general borrow-set variance.
Incompatible function values get a diagnostic suggesting a wrapper with the intended contract.
Stage 0 must test this restriction against existing higher-order uses; document any necessary
explicit wrappers rather than silently discarding the relationship during unification.

Generalization must preserve unresolved internal constraints, and specialization must substitute
them without confusing the parameter indices of different arrows. Public borrow polymorphism
can be considered separately if concrete callback contracts prove insufficient.

### Distinguish borrowing from foreign resource lifetimes

`borrows []` means the returned Laminar lens retains no input lens. It does not mean that a foreign
resource is independent of the database, thread or host that created it. SQLite still ties a
statement to its connection and checks invalid handles. The main example's database is lent by
the driver, so applications cannot close that connection themselves.

The annotation must be proved for ordinary Laminar implementations; it is not an unchecked
escape hatch. Hosted operations remain trusted at the existing foreign boundary. This work does
not add lens results to the hosted ABI or statically model SQLite's foreign parent relationship.

## SQLite API after the change

Keep the raw acquisition as a hosted operation and make public preparation an ordinary producer:

```text
hosted prepareRaw :: (mut ~Db, String) ={Db.Error, !Sql.Read}> mut Stmt

prepare :: (mut ~Db, String) ={Db.Error, !Sql.Read}> own ~Stmt![] borrows []
fn prepare(mut ~db, sql) ~{
    lens stmt <- prepareRaw(~db, sql)
    finalize(stmt)
}
```

`prepareRaw` borrows the database only while acquiring the owned statement. The yielded lens
holds that statement, and finalization needs only the statement. Public callers use
`let s = ~Stmt.prepare(~db, sql)` and need no separate `scoped` call.

Host symbols are derived from Laminar names (`src/platform/foreign-names.ts`); the sqlite manifest
has no per-operation bindings or overrides. So renaming the operation renames the host functions
(`stmt_prepare_raw` in C, `stmtPrepareRaw` in TypeScript). The wire signature is unchanged. Migrate low-level misuse fixtures to the raw name deliberately. Existing
module-level visibility means the raw member remains accessible; hiding it is separate work.
Keep `Db.withSecond` and transaction error policies unchanged: a cleanup still cannot throw.

## Current implementation points

The change extends existing machinery rather than only the parser:

| Area | Current behavior and required work |
| --- | --- |
| `src/frontend/ast.ts` and frontend grammar | Function types have positional `Type[]` arguments and no return-borrow clause. Add clause locations and optional parameter labels; regenerate the parser through the repository script. |
| `src/frontend/infer/` | `resultOwnership` (`places.ts`) classifies a result from the presence of borrowed parameters; `resultType` (`annotations.ts`) enforces that rule. `call` (`visit/call.ts`) retains all borrowed arguments in result targets/provenance and delays their restoration. Replace those decisions with the effective return contract and validate the producer body. Include recursive ownership seeding. |
| `src/frontend/types.ts` | Carry the relationship in function types, comparison, copying and schemes. Extend `printType` to display the canonical clause. Audit all reconstruction of function types so metadata is preserved. |
| `src/frontend/elaborated.ts` and `src/typed-ir/typed-ir.ts` | Preserve the relationship in checked semantic types and their mapping, equality and serialization. |
| `src/typed-ir/verify-ir.ts` | `verifyCall` currently holds all borrowed-argument restorations in a computed result. Verify the release/retention split independently, and check function bodies against the contract. Forged metadata must fail verification. |
| `src/eval-typed.ts` and backend lowerings | Audit runtime lens contexts, completion and unwind paths. C explicitly constructs contexts for deferred restoration; TypeScript completion paths also finish borrowed arguments. Release unretained inputs at return across every supported execution path, including optimized and tail-call paths. |
| `src/published.ts` | `writable` currently reconstructs result ownership from whether the function has borrowed parameters. Use the return contract instead; suggested signatures must be complete and valid. |
| `src/frontend.ts` | Displayed signatures use `printType` and abbreviate effect/error spans. Keep return borrowing visible in both full and abbreviated forms. |
| Module interfaces and build keys | Preserve canonical indices across module boundaries; fingerprint the contract wherever changing it affects checking or emitted completion behavior. Parameter-label renaming must not change semantic identity. |

## Decisions

Recorded in stage 0. The fixtures are `test/backend/return-borrow-samples.ts`;
`test/return-borrows.test.ts` checks each one with its clause stripped (16 passing) and lists the
feature behavior as `it.todo`.

### Fixtures, permissions and traces

Each output line is one `record` call. "Today" is the same program without labels and clauses.

| Fixture | Signature | Caller permissions | Completion trace or diagnostic | Today |
| --- | --- | --- | --- | --- |
| Independent resource lens | `open :: (db: mut ~Int) => own ~Int borrows []` | `db` is readable and writable while results live; two results coexist | `open 1`, `open 2`, `db 3 a 101 b 102`, `close 102`, `close 101` | `use-while-borrowed` |
| True projection | `second :: (pair: mut ~(Int, Int)) => mut ~Int borrows [pair]` | `pair` is blocked until the result ends, free after | `p (1, 7)`; reading `p` early is `use-while-borrowed` | same |
| Projection claiming independence | `... => own ~Int borrows []` | none | `unlisted-borrow` | accepted as `mut ~Int` |
| Cleanup captures an input | `tracked :: (log: mut ~Int) => mut ~Int borrows [log]` | `log` is blocked while the result lives | `held 5`, `cleanup`, `log 5`; with `borrows []` it is `unlisted-borrow` | same |
| Cleanup inside a tuple of lenses | `both :: (log: mut ~Int, other: mut ~Int) => mut ~(Int, Int) borrows [other]` | none | `unlisted-borrow` for `log` | accepted |
| Two inputs, one retained | `session :: (config: mut ~Int, count: mut ~Int) => mut ~Int borrows [count]` | `config` free, `count` blocked | `config 2 s 1`, `session done`, `count 1` | `use-while-borrowed` |
| Owned-lens transfer | `adopt :: (handle: own ~Int, config: mut ~Int) => own ~Int borrows []` | `h` moves in; `config` free; the result can move to `consume(own ~h)` | `config 1`, `consume 7`, `made closed`, `after 2`; listing `handle` is `invalid-borrows` | `use-while-borrowed` |
| Indirect call | `use :: ((mut ~Int) => own ~Int borrows [], mut ~Int) => ()` | inside `use`, `db` is free while `make(~db)` lives | `open 1`, `db 9 s 101`, `close 101` | `use-while-borrowed` |
| Incompatible callback | parameter `(mut ~Int) => mut ~Int`, given `open` | none | `borrow-contract-mismatch` | accepted |
| Wrapper for a callback | `held :: (mut ~Int) => mut ~Int` with `fn held(mut ~db) ~open(~db)` | retains `db`, though `open` would not | `open 1`, `s 101`, `close 101` | same |
| Type-changing computed input | `retype :: (slot: mut Int/String) => own ~Int borrows []`, called as `retype(~logged("d", ~d))` | `d` is a `String` and free while the result lives | `restore d was 1`, `d was 1 s 1`, `made closed` | `use-while-borrowed` |
| Mixed computed inputs | `mix :: (a: mut ~Int, b: mut ~Int, c: mut ~Int) => mut ~Int borrows [b]` | `a` and `c` free, `b` blocked | `restore c 3`, `restore a 1`, `held 2`, `restore b 2`, `done` | `held 2`, `restore c 3`, `restore b 2`, `restore a 1`, `done` |

Completion order: at a successful yield, unlisted arguments complete last-first; listed ones
complete last-first when the result ends. On a checked throw before the yield, every argument
completes last-first and then the caller unwinds, as today.

### Spelling

- The clause is `borrows [a, b]` or `borrows []`, after the lens result and its `!` suffix and
  before `where`. It needs a space before `[`. It binds to the innermost arrow. `borrows` is
  contextual: `=> borrows` and `~borrows` stay ordinary names.
- Parameter labels are `name: Type` in the argument list of a written function type, before any
  `mut` or `own`: `(handle: own ~Int, config: mut ~Int)`. Positional references (`borrows [1]`)
  are rejected.
- Both forms were prototyped in `laminar.cst` with the real generator (then reverted) and parse
  with `A/B`, `~((Int) => Int)`, `![...]`, dotted names, record fields, nested arrows and `where`.
  Today they are all syntax errors, so no existing program changes meaning.
- `mut ~Int/String` does not parse today; a type-changing lens is written `mut Int/String`.
- The clause is read only in written function types (signatures, aliases, parameter annotations,
  `where` method types), not in the inline result annotation of `fn` (`fn f(x): ~A`), which is one
  unspaced atom. A `fn` expression has a reduced contract only through the `::` signature of its
  definition; every other lambda retains all. The wrapper for a mismatch is a named definition
  with a signature.
- Printed types always show the clause on a lens result. Labels are printed only for listed
  parameters and are always `argN` (1-based position), e.g.
  `(arg1: mut ~a, mut ~b) ={![]}> mut ~a![] borrows [arg1]`. Source labels are not kept in types,
  so renaming them cannot affect equality, fingerprints or output.

Ownership stays explicit: `own` is required exactly when the effective list is empty, so
`=> own ~T` without a clause on a function with borrowed parameters is still
`lens-ownership-mismatch`.

### Representation: the released set

A function type stores `released?: number[]`, not the retained list: the sorted indices of the
borrowed lens parameters (`mut ~` or `~`) that the result does **not** retain. It is absent when
empty.

- Omission and a clause listing everything are the same value, absent. Old programs' types, keys
  and behavior do not change, and no list has to be built while lens modes are still unknown.
- Retained = borrowed lens parameters minus `released`. A lens result is owned exactly when that
  is empty.
- Two function types match only if `released` is equal. It is part of `typeKey`, `ownershipKey`
  and `ownershipFits`. There is no conversion.
- A call of a callee whose type is not yet known retains everything, which fixes that type's
  contract. So a signature's parameter types that carry `released` must be unified before the
  body is checked.

Concrete contracts therefore work with the existing higher-order uses: the lens-returning
callbacks in `test/readonly-lens-functions.test.ts` and `test/shared-lenses.test.ts` omit clauses
on both sides, so both retain all, and no program under `examples/` takes such a callback. The one cost is that an independent producer needs a named
wrapper to be passed where a callback omits the clause. No automatic precise inference and no
variance.

### How a body proves its bound

No fixpoint over recursion groups is needed: a definition's contract is syntactic (its signature,
else "all"), so self and mutual calls use it as an assumption while each body is checked against
it.

Relevant facts about today's checker (`src/frontend/infer/`):

- Values read from a lens parameter are copies, `dup`s or moves (a move must be refilled, and
  moving out of a `~` parameter is refused). Only *places* keep a live dependency: the parameter,
  aliases of it, match bindings and lenses built on those. Closures cannot capture borrowed lenses.
- `View.targets` / `View.provenance` (`context.ts`) are used by `checkLensBody`
  (`visit/lambda.ts`) for `escaping-lens`, following `Root.owners`. They are **not** enough here:
  a computed lens (`aslens` in `infer.ts`) has `targets = [temporary, ...free names of the
  cleanup]` but `provenance = []`, so a tuple or constructor containing one forgets the cleanup;
  and a `let m = ~...` scope inside a lens body defers `m`'s restoration to the result's end
  without listing it in either.

So add `View.holds: Binding[]`, "every binding that ending this lens may touch" (default
`targets`), and `Root.holds` for computed-lens and case-focus roots:

| Lens form | `holds` |
| --- | --- |
| name or field | its binding |
| tuple, constructor | union of the parts' `holds` |
| call | union of `holds` of the retained lens arguments only |
| computed (`lens x <- ...`) | `targets` (temporary and cleanup's free names) |
| `let m = ~a` scope | body's plus `a`'s binding |
| `let m = ~<computed>` scope | body's plus the value view's |
| plain `let` scope | body's |
| `case` | union of the arms' plus the matched lens's |

`checkLensBody` closes `view.holds` over `Root.owners` and `Root.holds`. If it reaches the root of
a lens parameter whose index is in `released`, report `unlisted-borrow` at the clause, with the
use as a related place. `own ~` parameters are never in the list. An unreached parameter is not
touched by the deferred part, so the existing end-of-body restoration checks already hold at the
yield.

### Semantic IR and verifier

- `SemanticType` `fn` gains the same `released?: number[]`. No new instruction: `call` reads it
  from the callee's type, and release is a caller-side action with an unchanged ABI. In C and Go
  the callee also differs: see stage 2c.
- `verifyCall` (`verify-ir.ts`): after building the unwind state (all arguments restored), apply
  the released lens arguments last-first at once, and put only retained ones in the `call`
  capability's `effects` and `guards`. A result with none retained then has no targets, which is
  what `give` already requires of a movable lens.
- Body check, independent of the checker's `holds`: after checking that released parameters are
  full and hold their `write` type, mark their places gone while running `apply` on the result
  capability. Any deferred restoration or cleanup that reaches one fails. Forged `released`
  metadata is therefore rejected.

### Runtime and backends

All paths release the same way: after a successful return, finish unlisted arguments
last-first, then wrap the result so that only listed ones finish with it. A throw is unchanged.
A call with work after it is not a tail call. See stage 2 for each path. A path that has not been
done must refuse a call whose callee has `released` (`unsupported-borrows`), never silently
retain.

## Implementation stages

### Stage 0 Prove the model and settle the spelling (complex) - complete

Done: fixtures, prototype of the grammar, and the decisions above.

### Stage 1a Parse and record the contract (complex) - complete

As built:

- `laminar.cst`: `TypeParam` (laid out as a value) is its own `{label?, type}` result, and every
  function-type rule builds its node with `arrow(params, body, needs, loc)`. `BorrowList` and
  `borrowing` make a temporary `{type: 'borrows'}` type that `arrow` consumes and `mutType` and
  `ownType` push through.
- `ast.ts`: the `fn` type has `labels?` and `borrows?`, as `TypeLabel`s rather than `Id`s so that
  no walker takes them for type names. A `borrows` node left anywhere else is not a parser fault:
  it is a `Type` variant that the checker refuses with `invalid-borrows`, at its own location.
- `annotations.ts`: `releasedParameters` resolves the clause. `unsupported-borrows` is raised there
  for a non-empty released set, after the other checks.
- `Ty` and `SemanticType` `fn` have `released?`. `rebuildFn` (`core/semantic.ts`) makes a function
  type from another and keeps it. `borrow-contract-mismatch` is compared before the positions,
  since the result's ownership differs too. `callType` already copies `released` from a known
  callee.
- `lower-needs.ts` shifts the indices when needs become a first argument, so after
  specialization they count that argument. `swap-key.ts` includes the set.
- `boundary/transfer.ts`, `boundary/fingerprint.ts`, `erase-unions.ts` and the end of
  `verify-ir.ts` need no change: they build new function types, or wire types, which cannot have a
  lens result. `linear-ir/linear-types.ts` does drop the set; stage 2d handles it.
- `borrow-contract-mismatch` is listed as unreachable in `test/diagnostics-coverage.test.ts`; stage
  2a should remove the entry and add a program under `test/diagnostics/codes/`.
- A mismatch message prints the two types with their clauses (stage 1b).

### Stage 1b Display the contract (simple, but touches many expectations) - complete

- `printType` (`src/frontend/types.ts`): for a lens result, append `borrows [...]` after the
  result's `!` suffix and label the listed parameters `argN`. Retained = `flow` parameters whose
  `lensMode` is not `own`, minus `released`. Check the spans used by `printSchemeSpans` and
  `src/frontend.ts` abbreviation.
- `src/published.ts` `writable`: a result is owned when nothing is retained, not when there is no
  borrowed parameter.
- Update expected strings and snapshots (for example `test/dual-lens-syntax.test.ts`,
  `test/replaceable-flag.test.ts`, `test/async.test.ts`; search tests for printed lens results).
  Add a print, reparse, recheck round trip.

Exit condition for stage 1: old programs behave as before and every displayed lens-return
signature shows its list.

### Stage 2a Checker, verifier and reference evaluator (complex) - complete

- `infer/places.ts`: `resultOwnership` and `seedOwnership` take `released` from the stated
  signature (`host.statedResult` needs to expose it). `infer/visit/lambda.ts`: the root
  definition's function type carries it (other lambdas do not), and `checkLensBody` does the
  `holds` check.
- `infer/context.ts`, `infer.ts` (`lensInner`, `aslens`), `visit/let.ts` (`letBody`,
  `sharedAlias`, `computedAlias`), `visit/case.ts`: maintain `holds` as tabled above.
- `visit/call.ts`: `callType` copies `released` from a known callee into `used`. `settleLenses`
  splits borrowed arguments by index; released ones are restored right after the `throwPoint`,
  so their cleanup effects and type changes happen at the call; `lensView` gets targets,
  provenance, `holds` and `restore` from the retained ones only.
- `infer.ts`: unify a signature's parameter types before the body when any nested arrow has
  `released` (see `restateParameter` in `lambda.ts`, whose test is syntactic and misses aliases:
  test the resolved type).
- `verify-ir.ts` as above. `src/typed-ir/lower-typed.ts` should need no new instruction.
- `src/eval-typed.ts` `performCall`: split `borrowed` by `signature.released`; finish released at
  once after a normal return.
- A definition's own function types are still built without `released` (`bindMembers` and
  `seedShape`'s `fn(...)` call in `infer.ts`, `lambda.ts`, `seedOwnership` in `places.ts`).
- Remove the checker's `unsupported-borrows` gate and add one in each lowering that is not done:
  TS, concrete (C, Go, Wasm), linear (`js`, `linear`) and Lean.
- Tests: turn `test/return-borrows.test.ts` into reference tests of `source` against `feature`.
  Add recursion, method call, module import, throw before yield (all restored), a branch over two
  inputs, a `let`-scoped computed lens, and forged-IR rejection.

As built, where it differs from or adds to the list above:

- A dishonest clause is `unlisted-borrow`, reported at the clause and, as a related location,
  where the returned lens uses the parameter. It is checked before the access mismatch.
- The host's `statedResult` became `statedSignature`, the definition's whole stated type.
- `lambda.ts` unifies a signature's parameter types before the body when the resolved type has
  `released` anywhere in it.
- `lower-typed.ts` does need a change: it registers no `restored` cleanup for a released
  parameter. The verifier requires each released parameter to be full, with its write type, at
  the yield, and then refuses every later access to it. So a backend finds no restoration of a
  released parameter in the callee's cleanup.
- Gates are `refuseReleasedArguments` (`place-semantics.ts`), called by `lowerOptimizedTs`,
  `compileOptimizedConcreteProgram` and `lowerLinearProgram` (which covers Lean and `js`). The
  linear gate also refuses a releasing function that nothing calls, because that lowering cannot
  take its body. A stage removes its gate when it is done.
- A function value whose type is not yet known where it is called (an unannotated callback
  parameter) is taken to retain everything, so a releasing function is then refused there
  (`borrow-contract-mismatch` or `use-while-borrowed`). Annotating the parameter fixes it. An
  unsigned wrapper of a releasing function retains its own parameters.

### Stage 2b TypeScript backend (complex) - complete

`src/backends/ts/lower/calls.ts` (`finishArguments`, `guardedLens`, `returnSelfCall`),
`lower/endings.ts`, `lower/places.ts`, `lower/function.ts` (`pending`/`settle`: released finishes
of a self tail call belong to `prepare`, which runs at return). `finishArguments` must split its
list into "now" and "with the result". Run the fixtures on `ts`, debug and not.

As built: only `lower/calls.ts` changed. `finishArguments` gives the finishes of all arguments (for a
throw or a plain result), of the released ones and of the retained ones, each last-first.
`guardedLens` runs the released ones after the `try` and scopes the result with the retained ones;
a self tail call puts the released ones in `prepare`. Who finishes a lens (`lower/endings.ts`) and
whether a self call leaves work (`plan.ts`) already held, and programs without a released argument
emit the same text as before. `test/return-borrows.test.ts` compares the traces with the reference's.

### Stage 2c C, Go and direct Wasm (complex) - complete

`releasedArguments(type)` belongs in `src/typed-ir/place-semantics.ts`. Layouts erase semantic
types, so put `released` on the concrete call instruction: `src/concrete-ir/lower-concrete.ts`,
`concrete-ir.ts`, `verify-concrete.ts`, `print-concrete.ts`. Then:

- C `src/backends/c/lower/calls.ts`: `finishes` needs argument indices; emit released ones after
  the failure edge and give `runtimeLens` and `forwarded.rest` only the retained ones. Check
  `lower/lenses.ts` forwarding and `tail-calls.ts`.
- Go `src/backends/go/lower/calls.ts` (and `adapters.ts`): the same split.
- Wasm `src/backends/wasm/lower/calls.ts`: `finishAll` released adapters at once; `defer` and its
  consumed set cover only retained ones.
- Audit `src/specialize/lens-specialization.ts`, `src/backend/lens-forward.ts` and `handed`
  paths for anything assuming that a lens result keeps all its arguments.

As built:

- `releasedArguments` and `releasingCalls` are in `place-semantics.ts`. Only the concrete `invoke`
  carries `released`, since a native gives no released lens result. The concrete verifier rebuilds
  it from the callee's type, and the concrete printer shows it as `releases`.
- C and Go share `splitCompletions` (`backend/lens-forward.ts`). Wasm splits its adapters in
  `wasm/lower/calls.ts`.
- C and Go needed a callee-side change too. They write incoming lenses back from the returned
  lens's restoration, but the caller of a released parameter has ended it, and may have freed its
  backing, by then. A released parameter is now written back before the lens is returned, and left
  out of the restoration and of the forwarding trials (`writtenBack`). A throw still writes back
  every parameter. Without this, C has a heap use after free. Wasm writes through at once and needs
  no change.
- Lens specialization and `handed` needed no change.
- `test/return-borrows.test.ts` runs every accepted fixture and completion case on C (ASan and
  UBSan, then `-O2`), Go and Wasm, with and without IR optimization. Only Go runs the task case.

### Stage 2d Linear path and optimizer audit (complex) - complete

- `src/linear-ir/`: a lens-returning signature gives `[focus, back]` and `back` returns all
  arguments. Released finals must instead be returned with `[focus, back]`
  (`lowerLinearSignature` in `linear-types.ts`, the callee's lens tail and the call in
  `lower-linear.ts`, `verify-linear*.ts`). Lean may stay refused.
- `src/optimized-ir/provenance.ts` and the passes that read its facts: a call may now restore
  released places at return. Run fixtures optimized, on all backends.

As built:

- The linear shape of a releasing function is `(focus, back, z', ...)`, where `z'` are the released
  parameters' final values and `back` returns only the retained ones (`lowerLinearSignature`). The
  callee reads the released places before it makes `back`, and the caller puts them back right
  after the call, last argument first. A function that may throw wraps the whole in `Ok`, and
  `Raised` still carries every lens parameter. The linear verifiers and backends needed no change.
- Lean extraction keeps `refuseReleasedArguments`: its output for such a function has not been
  checked with Lean.
- The optimizer needed no change. The facts in `provenance.ts` and `focus.ts` still count a
  released argument among what a returned lens or a throw may run, which only over-approximates.
  `borrow.ts`, `last-use.ts` and `handed.ts` exclude a place that is lent anywhere it could be
  written, whenever the lens ends. Programs that read, match and pass on a released place (also
  with dependencies and tasks) agree with the reference on all backends, optimized and not.

Exit condition for stage 2: independent and selectively borrowing producers work through direct
and indirect calls on every path; dishonest annotations and malformed IR cannot release a live
dependency early.

### Stage 3 Migrate SQLite and document the rule (simple) - complete

- In both `examples/platforms/sqlite/platform/Stmt.lm` and `sqlite-repl/platform/Stmt.lm`: rename
  `hosted prepare` to `prepareRaw`, replace `scoped` with the `prepare` producer shown above.
  Rename the host functions in `host/c/sqlite_part.c` (and its `host->stmt_prepare` slot) and
  `host/ts/sqlite_part.ts`.
- Migrate `Query.lm` in both platforms, `sqlite/apps/`, `sqlite/leaky/`, `sqlite-repl/apps/`, both
  Readmes where they show code, and the snippets and binding names in
  `test/platforms/phase6-sqlite*.test.ts` and `web-sqlite.test.ts`. Raw misuse fixtures use
  `prepareRaw`, keeping their expected diagnostics. `phase6-stage0` has its own spike platform.
- Regenerate `web/bundled-platform-files.ts` with `scripts/bundle-playground-platforms.ts`.
- Docs: `docs/language-guide.md`, `docs/language-cheatsheet.md`, `docs/platform-author-guide.md`.
- There is no historical "phase-6 compiler" gate to preserve: the extensibility tests run the
  current compiler on declaration and host edits only.
- Move this plan to `docs/done/`.

Exit condition: the public example uses `~Stmt.prepare` directly, its output is unchanged, and the
signature alone explains why the database remains available.

## Validation

Use small checker and display tests for the type contract, and execution tests for completion
timing. Extend the existing lens, owned-lens, effect, publication and IR-verifier suites where
those behaviors already live. Add focused return-borrow fixtures when needed.

Required cases:

- An empty list allows reuse of a setup-only input while the result lives, including two prepared
  statements on one database. Moving the independent result still transfers cleanup exactly once.
- A projection or cleanup that retains an input is rejected under `borrows []`; the diagnostic
  points to the clause and the dependency. Listing it restores the usual caller restriction.
- A selective list blocks only listed inputs. Transitive forwarding and branch alternatives
  cannot hide required inputs. A bad clause cannot allow a local borrowed owner to escape.
- Computed and type-changing inputs restore before an independent result is used. Logged traces
  prove ordering and exactly-once cleanup on success, acquisition failure, checked body failure
  and failure during later use. Include mixed retained/unretained arguments.
- Cleanup effects occur on the right arrow or result suffix. Old unannotated behavior, restoration
  errors, borrowed capture errors and owned-lens move errors remain covered.
- Function values, callback types, module imports, aliases, method calls and recursion preserve
  the contract. An incompatible callback produces a readable contract mismatch.
- Full and abbreviated displayed signatures always show the list. Copying an inferred/published
  signature back into source preserves checking. Label alpha-renaming is semantically neutral.
- The IR verifier rejects a result depending on an argument claimed to be released. Debug and
  optimized executions agree across available C, Go and TypeScript paths.

Run the affected focused suites first, then the existing SQLite and SQLite REPL suites:

```text
bun test test/platforms/phase6-sqlite.test.ts test/platforms/phase6-sqlite-repl.test.ts
```

Follow the repository's targeted-test policy rather than running the entire suite. The plan
itself requires documentation review; these compiler checks are for implementation stages.

## Deferred work

Precise inference for omitted clauses, public borrow-set polymorphism, function-type variance,
loans hidden in returned records or closures, field-path dependencies, multiple lens results,
shared-borrow semantics and foreign parent-lifetime typing are separate proposals. None is
necessary to express an independently owned statement lens and show that fact in its signature.
