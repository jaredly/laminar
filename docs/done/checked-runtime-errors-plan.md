# Plan: replace runtime traps with checked exceptions

Status: implemented, including the [completion phases](#completion-phases). One exception to the end
claim is still open: [default `ts` integers](../tasks/ts-int-range-trap.md). See [implementation log](checked-runtime-errors-log.md). Written 2026-11-30 after inspecting the runtime import registry,
typed evaluator, C/Go lowering (and the since-removed Zig backend), exception rules, and test runners. The phase gates below govern the migration; incomplete work is tracked explicitly.

## Goal

Every source-reachable runtime failure must either be represented in the existing
checked exception row or prevented by checking. Successful execution keeps its
current semantics. Failure runs the same ownership checks and lens cleanups as
an explicit `throw`, and can be caught with ordinary `try`/`catch`.

Remove traps as a language behavior, without introducing a second trap effect.
An empty throws row must eventually mean that an operation has no unhandled
language error, including errors in primitives. Dependent predicates may later
prove a check unnecessary; they are not required to make failures catchable.

This deliberately changes the decision in the implemented
[exceptions plan](exceptions-plan.md) that natives never throw and
built-in failures remain fatal. The current ownership and cleanup rules in
[type inference](type-inference.md#errors) still apply. In particular, this
does not permit throwing through an empty lens, losing a linear value, or
throwing from a cleanup.

“All traps” needs an explicit accounting of implementation failures too. A
compiler invariant violation, a killed process, and host-wide memory exhaustion
cannot honestly be promised recoverable through a source `catch`. Track these
separately below; do not quietly leave a source domain error in that category.

## Exception: deferred type errors

The [deferred type errors plan](deferred-type-errors-plan.md), implemented since this was
written, adds one deliberate source-reachable trap. Under `--type-errors defer` (the default
for `run`, `build`, `emit` and `test`), reaching code that failed to check is a fatal `trap`.
It is not part of any throws row, `try` cannot catch it, and no cleanup runs after it. It does
not reintroduce traps for programs that check: under strict checking none is emitted.

This is compiler recovery, not a runtime failure of the language, so it does not need a ledger
entry or a checked replacement. The goal above, phase 8 and the "no source domain failure is
emitted as a trap" gate exclude it: phase 8 must keep the `trap` IR instruction, its helpers
in every backend, the `laminar trap [code]` report and the test runners' parsing of it.

## Starting points

- [runtime-imports.ts](../../src/runtime-imports.ts) supplies native signatures,
  calling conventions, backend availability, and semantic descriptions. Current
  signatures omit the failures described in those descriptions.
- [builtins.ts](../../src/frontend/builtins.ts) generalizes those signatures and
  adds numeric, comparison, and copy bounds. This is the source typing path to
  extend, rather than adding an independent checker-only list of errors.
- [eval-typed.ts](../../src/eval-typed.ts) already propagates language errors as
  `Raised` values and uses invoke unwind actions. Immediate natives return only
  `Argument`; waiting natives also need an error-capable path. Native failures
  currently escape as `BackendDiagnostic` or host exceptions instead.
- [C lowering](../../src/backends/c/lower.ts) and
  [Go lowering](../../src/backends/go/lower.ts) have language exception calling
  conventions, but their native entry wrappers currently return only the success
  result. Direct native/intrinsic paths and generated helpers also bypass errors.
  [C numeric helpers](../../src/backends/c/numbers.ts) abort for domain errors.
- [checkTest](../../src/frontend/check.ts) checks tests as top-level expressions,
  which currently cannot throw. Both test runners rely on fatal assertions.
- [signatureOnly](../../src/frontend/recovery.ts) fabricates a `panic` body to
  check a failed definition's signature. Making `panic` throw would contaminate
  recovery unless this is replaced first.

## Failure inventory and proposed contracts

These label names and payloads are proposed public API. Use structural unions,
with one stable payload shape per label across all operations and backends.
Aliases may name useful groups; do not introduce a nominal universal exception
or add every possible error to every native.

| Operation/path | Current failure | Proposed handling |
| --- | --- | --- |
| Int and U8/U32/U64 `/`, `%` | Zero divisor | `DivisionByZero` |
| `bitShiftLeft`, `bitShiftRight` | Negative count | `NegativeShift(Int)` |
| `round`, `floor`, `ceil`, `trunc` | Rounded value outside Int, NaN, infinity | `IntConversion(Float)` carrying the original input |
| `charFromCode` | Outside Unicode scalar values, including surrogates | `InvalidCharCode(Int)` |
| `array` | Negative length | `InvalidArrayLength(Int)`; capacity/allocation limits are separate |
| `random` | Bound outside `[1, 2^32)` | `InvalidRandomBound(Int)` |
| `[]` | Index outside the vector | `IndexOutOfBounds({index: Int, length: Int})` |
| `swapElements` | Either index outside the vector | Same `IndexOutOfBounds`; check both before any mutation, report the first invalid argument |
| `slice` construction | Invalid `[start, end)` | `InvalidSlice({start: Int, end: Int, length: Int})` |
| Slice restoration | View replaced or resized | Prevent statically through a restricted view API; see below |
| `panic` | Always terminates | Always throws `Panic(String)`, retaining its polymorphic success type |
| `assert` | False condition | `AssertionFailed(String)` |
| `assertEqual` | Structural inequality | `AssertionFailed(String)` with rendered actual/expected values |
| `writeFile` | Int byte outside `[0, 255]` | `InvalidByte({index: Int, value: Int})`, before opening/truncating the file |
| `readBytes`, `writeFile`, `writeBytes` | Open/read/write/close failure; current C path restrictions | `IoError({operation: String, resource: String, message: String})` |
| `print`, `write`, `getInput`, `waitKey` | Host service throws/fails, or compiled I/O reports failure | Same `IoError`; distinguish normal EOF and key timeout from failure |
| Go `listen` | Invalid port or bind failure | `InvalidPort(Int)` or `IoError` |
| Go `accept` | Wrong/stale listener handle or accept failure | `InvalidHandle({operation: String, handle: Int})` or `IoError` |
| Ordinary match fallthrough; refutable binding/parameter | `unmatched-case`, or unchecked pattern applicability | Reject statically using the exhaustiveness plan |
| Constructor/scattered lens restoration | Tag/shape mismatch | Audit reachability; reject invalid source changes statically, retain only proven invariant diagnostics |
| Allocation, capacity overflow, implementation size limits | C `abort`, host allocation failure, implicit Go/JS runtime failure | Explicit resource workstream below |
| Channel operations / scheduler | Invalid handle, deadlock | Audit handle provenance; deadlock is a run outcome, not a throw in an arbitrarily selected task |
| Step limit, timeout, missing backend implementation, invalid IR, leak counters | Evaluator/build/runtime diagnostic | Keep as explicit tool/implementation diagnostics, outside language throws |

The numeric inventory includes unsigned words and negative shifts, which the
older dependent-types audit did not list. Preserve wrapping integer arithmetic,
minimum Int divided by -1, total truncating word conversions, rotations with
negative counts, and IEEE Float division/remainder. None gains a domain failure
just to make implementation uniform.

Go `recv`, `send`, and `closeHandle` currently suppress some host errors rather
than trapping. Record that separately and migrate to explicit `IoError` contracts
in the host phase so failure is not newly hidden. Preserve documented normal EOF
and idempotent close. Public integer network handles can be forged in source;
their validation failures are language errors, not compiler invariants.

## Design decisions

### One checked failure path, including native function values

Give native signatures real throws rows in the registry. Add a typed error
contract usable by the runtime adapters and verifier, derived from the same
signature; do not make backend message strings the typing authority.

An immediate reference native returns `Argument | Raised`; a waiting native can
produce the same through its generator. Decode anticipated host failures at the
host boundary into declared error values. Host input currently resumes generators
with strings, so update the request/response protocol to carry failure as well.
Do not catch arbitrary compiler exceptions and recast them as `IoError`.

C and Go native wrappers use the existing ABI's success/error convention, including
the error discriminator. Build errors through the concrete layout/tag mapping
after union erasure, rather than assuming structural labels are backend tags.
Apply this to direct invokes, native values, indirect calls, captured natives,
normalization wrappers, and lens-returning natives. The failure branch returns no
lens; it restores borrowed arguments before caller unwinding, exactly once.

Verify that an invoke's error type includes its native's errors and that required
unwind actions are present at each IR stage. Specialization, union erasure,
representation inference, and concrete verification must preserve the contract.

### Arithmetic effects must be decided before specialization

`/` and `%` are polymorphic over numeric types. Initially declare
`DivisionByZero` conservatively on those operators, including Float instances.
This avoids a new type-dependent effect mechanism and remains sound, though
Float-only callers must handle an error the operation never raises. Document and
test this cost explicitly. A follow-up may give scalar-specific signatures or
solve conditional numeric effects before source checking finishes.

Do not remove the source throws requirement only after specializing a generic
function to Float: callers have already been checked by then. Preserve actual
Float runtime behavior, and the rule that an unused potentially failing operation
cannot be dropped, folded into an unchecked host operation, or moved across effects.

### Cleanup must become total

A checked exception on `Vector.slice(...)` only describes obtaining its lens. It cannot
represent a later failure while ending that lens, and cleanups cannot throw.
Do not simply change `vectorUnsliced` into a throwing helper.

Introduce a distinct borrowed, fixed-extent view capability for `slice`. It permits
element access, mutation, swapping, and nested slicing, but cannot be replaced by
an unrelated vector or resized. Adapt `size`, indexing, and `writeBytes` to accept
the appropriate vector/view capability. Keep the view identity and extent across
borrowing, function arguments/results, and closures; prevent erasing the
restriction by passing it to an ordinary mutable Vector parameter. No dependent
predicate solver is needed for this restriction.

This is an intentional API change and a prerequisite for removing restoration
traps. Specify the view typing and calling convention before implementation. If
that proves too large for the first migration, retain and explicitly track this
trap temporarily; do not declare the migration complete. Validate constructor
lens tag preservation with the same standard: static prevention must cover all
source-reachable writes before a guard is classified as an invariant check.

### Boundaries handle errors explicitly

- Ordinary top-level expressions still must throw nothing. Users handle native
  failures with `try` or propagate them from definitions. Do not silently add a
  catch-all to user programs.
- Check each `test` body as a throwing function returning `()`. Generate a runner
  boundary that catches its escaping error, runs cleanup, and reports failure.
  An assertion caught inside a test behaves like any other caught exception.
- Preserve `throw-in-task` and nonthrowing host exports. A task handles failures
  internally; an export uses an explicit adapter. Async task error delivery and
  foreign error ABIs are separate features.
- Replace signature recovery's synthetic `panic` with a checker-only mechanism
  for validating/publishing a signature without a source body. It must not invent
  executable code, a public nonthrowing bottom primitive, or a new escape hatch.
- Test diagnostics retain call-site origins and useful assertion values. Error
  display is reporting metadata, not an extra error label or hidden throws row.

### Resources and execution failures need a separate completion gate

First distinguish invalid input, representational capacity limits, and genuine
allocation exhaustion. Checked lengths/sizes use `ResourceLimit(String)` when a
backend cannot represent an otherwise valid request, before allocating/mutating.
Check arithmetic overflow in byte counts and capacity growth too.

*Superseded by the phase 7 decision below; kept as history.* For an eventual recoverable allocation contract, start with an explicit managed
allocation budget and preallocated emergency error representation. Account for
arrays, vector growth, string building/interpolation, lists, deep copies, boxes,
and closure environments, including implicit allocations. Reserve cleanup/error
reporting capacity so raising an error does not require the allocation that failed.
This may require changes to operations that are not currently native calls.

Do not claim that wrapping C `malloc` alone makes allocation failures checked:
Go's process-wide OOM and host JS allocation failures are not generally recoverable
through the language ABI. Until a bounded allocation model is implemented on a
backend, document host exhaustion as an external execution failure and keep the
stronger allocation guarantee incomplete. In particular, do not introduce errors
into destructors or lens restoration while unwinding another error.

Keep scheduler deadlock, execution budgets, and process termination as structured
run outcomes. Resuming a blocked task with `Deadlock` would require specified
delivery and ownership semantics and could fail to clean up another task. That is
a concurrency design project, not a safe mechanical trap conversion.

Internal guards may remain as compiler/runtime bug diagnostics while the migration
is in progress. Removing those guards requires verifier soundness evidence; changing
them to catchable user errors would mask bugs. The end claim is no language trap
path for checked source, not immunity to a corrupt runtime or killed host.

## Implementation phases

### 1. Establish the ledger and public contracts

Audit every explicit and implicit failure site: `BackendDiagnostic`, `abort`,
`os.Exit`, emitted Go panics, native host exceptions, unchecked indexing and
division, allocation helpers, and scheduler failures. Include all currently
implemented targets; TS and direct Wasm must inherit the new contract.
Use the table above as the starting ledger, with file/symbol, trigger, backend,
classification, replacement, regression test, and migration status per site.

Finalize label/payload names, conservative Float division typing, the view API,
and resource boundary. Reproduce representative current behavior and count affected
examples, tests, cleanups, callbacks, and exports before changing signatures.

**Done when:** every discovered trap has a disposition, and proposed error values
can be expressed with existing structural unions and concrete layouts.

### 2. Prepare boundaries and native exception plumbing

Replace signature recovery and make test bodies/error reporting exception-aware.
Add support for throwing imports through the full pipeline and reference/C/Go
native entry paths. Prove it with a small dedicated test import or fixture before
changing common operators. Update host suspension responses to carry errors.

**Done when:** a throwing native works directly and as a value, errors survive
wrappers, and borrowed/owned arguments are completed exactly once on failure.
Recovery still reports the original independent errors without cascades.

### 3. Convert explicit failures and scalar domain checks

Migrate `panic`, assertions, division/remainder, shifts, Unicode construction,
rounding conversions, and random bounds. Prefer ordinary source-level throws for
assertion wrappers if the existing builtin-loading mechanism can support them;
otherwise implement the same contract in native adapters.

Update registry signatures and implementations together, including optimizers in
`src/backend/imperative/locals.ts` and numeric/infix lowering paths. Add assertions
that no optimization invents an unchecked arithmetic path.

**Done when:** each error is catchable and inferred, cannot escape a closed empty
row, and still occurs when the success result is discarded. Float success behavior
and all previously total scalar operations remain unchanged.

### 4. Convert vector failures and close cleanup holes

Migrate negative array lengths, indexing, swaps, and slice construction. Implement
the restricted slice view contract, including generic/higher-order use. Validate
before mutation. Audit native ownership of consumed initializers and arguments:
failure must dispose droppable data, restore borrowed lenses, and reject linear
inputs that cannot safely be consumed on the failing path.

**Done when:** handlers can use the original restored vector after a failed focus
acquisition or swap, invalid view replacement/resizing is rejected statically, and
an error inside a live view runs total restoration exactly once.

### 5. Convert host and handle failures

Normalize expected filesystem, terminal, and network failures at their adapters;
validate bytes, ports, handles, and backend limits before host side effects where
possible. Check short reads/writes and close failures where the API owns the file.
Use stable labels/payload structure; do not promise identical OS message text.

Missing capabilities known at build/setup time remain configuration diagnostics.
Runtime service failures become declared `IoError`. Update suppressed network
errors explicitly, including partial-write handling. Keep idempotent close and
normal EOF/timeout semantics. I/O is not transactional: prior writes may remain
when a later operation fails.

**Done when:** no expected host failure bypasses the exception ABI, and resource
lenses can perform fallible work with an explicit, nonthrowing cleanup policy.

### 6. Eliminate pattern failures and verify invariants

Implement [pattern-matching exhaustiveness](pattern-matching-exhaustiveness.md):
whole-pattern coverage, irrefutable bindings/parameters, partial catch residuals,
and independent IR verification. Reject source-reachable invalid lens tag changes.
Do not add an implicit `MatchFailed` throw to every match or binding as a substitute
for the existing exhaustiveness proposal.

**Done when:** accepted source cannot reach unmatched-case or invalid restoration
guards; partial catches continue propagating only their uncovered errors. Forged
IR that violates coverage, error rows, or restoration contracts is rejected.

### 7. Complete resource accounting and migrate users

**Decision (2026-11-30, supersedes the managed-budget text here and in the
resources section above):** implicit allocations are not checked language errors,
and there is no managed allocation budget or emergency error reserve. Host
exhaustion stops the program with a message naming the operation. Representation
limits still raise `ResourceLimit` before allocating. See the
[decision record](checked-runtime-errors-remaining-handoff.md#decision-implicit-allocation-failure-aborts-with-a-message)
and the [backend contract](backend-contract.md#resource-limits-and-memory-exhaustion).

Implement checked capacity/size limits. Migrate examples, benchmarks, library code, web/CLI callers,
tests, task bodies, and host exports to handle or propagate the new errors.

Expect formerly valid in-place updates such as `x := f(x)` to fail when `f` now
throws. Use a safe borrowed read/copy, compute, then replace where appropriate;
otherwise restructure ownership. Do not weaken cleanup rules or add blanket
catches that discard failures just to restore the test baseline.

**Done when:** the supported corpus checks under the new signatures, and resource
claims state precisely which host failures remain external.

### 8. Remove the legacy trap contract

Replace `trapLine`/`TrapCode`, trap stderr parsing, reference reruns used to infer
compiled failure details, and source-level `runTrap` expectations with checked
error tests and structured test-runner reports. Keep separate tests for deliberate
invalid-IR/compiler diagnostics and external run failures.

Update the current backend contract, compiler/runtime docs, type inference docs,
and the dependent-types, TS, Wasm, and thread plans. Supersede the proposed
separate trap effect in `dependent-types.md` with ordinary checked errors and
future proof-based elimination; leave completed historical plans marked as history.

The end claim is that no source-reachable domain or representation failure traps;
host memory exhaustion is an external execution failure with a diagnostic
message.

**Done when:** the ledger has no unexplained source failure, every supported
backend passes the checked-error corpus, and no source domain failure is emitted
as `abort`, process exit, or host panic. Remaining implementation guards and
external execution failures have explicit owners and contracts. Delete obsolete
trap helpers after their last production caller is gone.

## Verification

Use the existing throws, typed execution, runtime import, numeric, vector/view,
ownership, test-runner, and backend suites. Add focused regression coverage for:

- Every inventory trigger caught by its label, plus success and boundary values.
  Include each word width, zero divisors, negative/large shifts, Unicode surrogate
  edges, Float NaN/infinity/range/rounding boundaries, and invalid random bounds.
- Inferred propagation, declared error limits, partial catch/rethrow, native
  values and indirect calls, generic callbacks, recursion, and closed empty rows.
- Cleanup ordering, prior argument evaluation, failed lens acquisition, errors
  inside nested slices, drop counts, live linear values, and empty-place rejection.
- Test assertion failure, user-caught assertions, arbitrary escaping test errors,
  retained source locations/values, test isolation, and checker signature recovery.
- Deterministic injected host failures, missing/denied paths, invalid byte vectors,
  stale/wrong-kind network handles, port conflicts, partial writes, EOF, and timeout.
- A forced allocation failure reporting the out-of-memory message and status, and
  overflow-sized requests rejected before allocation with container state preserved.
- Forged IR omitting an error/unwind edge, native error ABI mismatches, incomplete
  matches, and attempts to erase view restrictions across calls or wrappers.
- Optimized and unoptimized execution with discarded results and observable
  effects on both sides of the failure. No failed operation may be optimized away.

Run `bun test` for the ordinary baseline. Run the shared execution corpus with
`LAMINAR_BACKENDS=reference,native,go`, and execution-gated suites with
`LAMINAR_EXEC=1` where toolchains are installed. Include C sanitizer and optimized
builds and direct Wasm.
Report unavailable toolchains as unverified; printer snapshots alone do not prove
catchability, cleanup, or backend agreement.

Completion is demonstrated by caught typed errors and continued execution after
the handler, not merely a nonzero exit or a matching failure message.

## Completion phases

Written 2026-12-29. Main is green in CI, so the corpus migration of phase 7 is done: the failing
lists in the log are history. These are the gaps left.

### A. Compiled assertion values (complex) — done

C, Go and direct Wasm raise `assertEqual failed` alone. They must raise the same
`AssertionFailed` payload as the reference evaluator, byte for byte, for every type `assertEqual`
accepts: records with field names, tuples, lists, vectors, variants (also recursive and nominal),
chars, words, Floats (`1.0`, `-0.0`, `NaN`), quoted strings and opaque markers. The payload is a
source-observable value, so the runner cannot render it after the fact.

**Decision:** the specializer derives a serializable *display shape* from each `assertEqual`
instance's operand type, before record erasure removes field names, and carries it to the
backends beside the layout. Each backend generates render helpers from (layout, shape), as it
generates equality helpers from layouts. The shape is reporting metadata: it never changes a
layout, a type key of a value, or comparison, but natives that differ only in shape must not be
merged. A renderer written once in IR was rejected: it would need string, loop and float
formatting operations built by hand, several of which can throw. Code is generated only for
programs that call `assertEqual`.

**Done when:** the nine `assert-equal` entries of `pinnedVectorDifferences` are deleted, vectors
cover records and recursive types, and `test/testing-execution.test.ts` compares whole messages.

**Done** (see the [log](checked-runtime-errors-log.md#phase-a--compiled-assertion-values)). The
generic TypeScript target is not specialized, so it still writes an integral Float without its
point (`1`, not `1.0`) when `assertEqual` is inside a function generic in that type. One vector
pins this (`tsPinnedDifferences`); closing it needs run-time type descriptions passed to generic
functions, as numeric dictionaries are.

### B. Compiled assertion and error locations (complex) — done

The reference test report points at the `throw` or native call that raised; a compiled report
points at the test. **Decision:** test builds only (the runner-boundary dispatch) record an origin
ID where an error is first raised (a `throw`, or a failing native at its invoke), never on
propagation, and the runner maps it to a location with the typed program it already holds. Other
builds emit nothing extra.

**Done when:** `test/testing-execution.test.ts` compares failure locations between the reference,
native and Go, including a rethrow, an error from a called function, and a native used as a value.

**Done** (see the [log](checked-runtime-errors-log.md#phase-b--compiled-error-locations)). No ID
table was needed: the program holds the origin itself and prints it on stderr. In Go, where tasks
run in parallel and share the record, a failing test with a task that raises at the same moment can
be reported at the task's location.

### C. Guards and dead helpers (complex) — done

**Done** (see the [log](checked-runtime-errors-log.md#phase-c--guards-and-dead-helpers)). The
[ledger](checked-runtime-errors-ledger.md) lists four open exceptions to the end claim.

Classify every remaining `abort()`, Go `panic` and Wasm trap in the backends as unreachable
invariant guard, checked path or external execution failure. Delete raw host helper paths that no
caller reaches. Bring every ledger row to a disposition, including the `pending` ones.

**Done when:** no ledger row is `pending`, and each guard class states why checked source cannot
reach it.

### D. Documentation (simple) — done

**Done** (see the [log](checked-runtime-errors-log.md#phase-d--documentation)).

Replace the old trap contract in the language guide and cheatsheet, backend contract and feature
matrix, optimized and linear IR notes, TS and Wasm backend docs, and any open plan that still
proposes a trap effect. Deferred type errors and the `trap` IR instruction stay. State the end
claim, with its host-memory exception.

**Done when:** no current doc describes a domain failure as fatal or uncatchable.

### E. Final verification — done

**Done** (see the [log](checked-runtime-errors-log.md#phase-e--final-verification)).

Run the backend tiers, record exact counts in the log, check CI on the pushed branch, and move the
plan, log, ledger and handoff to `docs/done/`, fixing links.
