# Return borrow annotations

Status: draft. This proposes language and compiler work; the syntax below is not implemented.
Signatures use the spellings from the [read-only lenses plan](../done/readonly-lenses-plan.md), which should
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

Rename the manifest operation binding to `Stmt.prepareRaw`, retaining the existing host symbols
and wire signature. Migrate low-level misuse fixtures to the raw name deliberately. Existing
module-level visibility means the raw member remains accessible; hiding it is separate work.
Keep `Db.withSecond` and transaction error policies unchanged: a cleanup still cannot throw.

## Current implementation points

The change extends existing machinery rather than only the parser:

| Area | Current behavior and required work |
| --- | --- |
| `src/frontend/ast.ts` and frontend grammar | Function types have positional `Type[]` arguments and no return-borrow clause. Add clause locations and optional parameter labels; regenerate the parser through the repository script. |
| `src/frontend/infer.ts` | `resultOwnership` classifies a result from the presence of borrowed parameters; `resultType` enforces that rule. `call` retains all borrowed arguments in result targets/provenance and delays their restoration. Replace those decisions with the effective return contract and validate the producer body. Include recursive ownership seeding. |
| `src/frontend/types.ts` | Carry the relationship in function types, comparison, copying and schemes. Extend `printType` to display the canonical clause. Audit all reconstruction of function types so metadata is preserved. |
| `src/frontend/elaborated.ts` and `src/typed-ir/typed-ir.ts` | Preserve the relationship in checked semantic types and their mapping, equality and serialization. |
| `src/typed-ir/verify-ir.ts` | `verifyCall` currently holds all borrowed-argument restorations in a computed result. Verify the release/retention split independently, and check function bodies against the contract. Forged metadata must fail verification. |
| `src/eval-typed.ts` and backend lowerings | Audit runtime lens contexts, completion and unwind paths. C explicitly constructs contexts for deferred restoration; TypeScript completion paths also finish borrowed arguments. Release unretained inputs at return across every supported execution path, including optimized and tail-call paths. |
| `src/published.ts` | `writable` currently reconstructs result ownership from whether the function has borrowed parameters. Use the return contract instead; suggested signatures must be complete and valid. |
| `src/frontend.ts` | Displayed signatures use `printType` and abbreviate effect/error spans. Keep return borrowing visible in both full and abbreviated forms. |
| Module interfaces and build keys | Preserve canonical indices across module boundaries; fingerprint the contract wherever changing it affects checking or emitted completion behavior. Parameter-label renaming must not change semantic identity. |

## Implementation stages

### Stage 0 Prove the model and settle the spelling

Write small acceptance/rejection fixtures before changing the SQLite API. Cover an independent
resource lens, a true projection, a cleanup that captures an input, two inputs with one retained,
an owned-lens transfer, an indirect call and a type-changing computed input.
Trace when each input restores and when each cleanup runs. Decide how the body proves its
declared dependency bound and how semantic IR represents the split. Confirm that concrete
higher-order contracts and the compatibility default are workable. Settle named labels and the
`borrows` clause with copyable displayed examples. Record decisions here before implementation.

Exit condition: each fixture has an agreed signature, caller permissions and completion trace.

### Stage 1 Represent and display the contract

Implement grammar, AST, canonical function-type metadata, module transport and signature printing.
Normalize omitted clauses to the existing all-inputs behavior. Preserve metadata through all type
transformations and published-signature suggestions. Add parser/printer round trips, nested-arrow
label scoping and semantic equality tests. Reject reduced clauses as not yet supported until the
checker and execution paths enforce them; parsing an annotation must not grant new permissions.

Exit condition: old programs retain their behavior, and every displayed lens-return signature
shows its effective borrow list without introducing spurious type differences from label names.

### Stage 2 Check reduced contracts and enforce completion

Implement body dependency validation, call-site target/provenance selection, ownership decisions,
and restoration timing. Update checked semantic IR, its independent verifier, the reference
evaluator and native/TypeScript lowerings together. Keep the feature unavailable on any execution
path that has not implemented the same contract. Audit cleanup effects, checked unwinding,
temporary arguments, debug checks, optimized calls, tail calls and transferred owned lenses.

Exit condition: independent and selectively borrowing producers work through direct and indirect
calls; dishonest annotations and malformed IR cannot release a live dependency early.

### Stage 3 Migrate SQLite and document the rule

Replace raw acquisition with `prepareRaw`, make `prepare` the independent producer, update manifest
keys, and migrate SQLite and SQLite REPL examples and shared modules. Adapt low-level fixtures
without weakening their misuse assertions. Update the author guide and add the new rule beside
the existing lens ownership documentation, clearly superseding the old all-inputs restriction.

The old phase-6 compiler cannot parse this new annotation. Preserve the declaration/adaptor
extensibility proof using a compatible fixture or explicitly version its compiler baseline;
do not simply remove the historical gate or claim the old compiler supports the new syntax.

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
