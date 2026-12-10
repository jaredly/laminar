# Plan: defer type errors to runtime traps

Status: delivery stages 1-5 are implemented. Deferral is the default for the executable
commands. The completion contract below is met only with the limits recorded under stages 3-5.
The design text is based on the compiler as it was before stage 1, 2026-12-03. See
[Implementation status](#implementation-status) for what differs from it.

## Goal and observable behavior

Compiling or running a program should report its type errors and still produce
executable code. An error becomes a fatal `trap()` when execution reaches the
invalid code. An unused broken function, an uncalled closure, or an untaken
branch must not prevent unrelated code from running.

Keep type errors visible as errors in diagnostics and editor tooling. Successful
emission does not mean the program passed type checking. `laminar check` and
`rejects` blocks remain strict, so CI and negative tests can still enforce a
clean program. Default `run`, `build`, and `emit` to deferral; provide
`--type-errors strict|defer` for those commands and a matching compiler option.
Do not make this depend on optimization removing unreachable definitions.

Illustrative cases (pseudocode):

| Program behavior | Required outcome |
| --- | --- |
| Define a broken function; run a different function | Emit, report the error, run successfully |
| Call a broken function with a valid declared signature | Evaluate valid arguments normally, then trap on entering its invalid body |
| Take a function value whose body is broken | Construct/pass the function normally; trap when its invalid body runs |
| Choose the valid arm of a function containing an invalid arm | Run successfully |
| Reach an invalid expression | Trap at that expression's recovery boundary |
| Use a bad type declaration only in unrelated dead code | Emit the valid executable portion; retain the declaration diagnostic |
| Put invalid code inside source `try`/`catch` | The type-error trap remains fatal |

This is compiler recovery, not permission to execute ill-typed instructions.
No unresolved error type, fabricated runtime value, or guessed storage layout
may pass into specialization or target code generation.

## What exists today

- [`frontend.ts`](../../src/frontend.ts), `analyze`, collects errors across
  dependency-ordered checking units. `Failed` in
  [`frontend/recovery.ts`](../../src/frontend/recovery.ts) suppresses dependent
  items. Any collected problem ultimately throws `CompileError`, discarding the
  otherwise successful analysis.
- [`Checker.recoverSignature`](../../src/frontend/check.ts) already publishes a
  valid declared signature after a body fails. It explicitly manufactures no
  executable implementation. This is a useful starting point for typed stubs,
  but simply removing the final `CompileError` would leave missing definitions.
  Recursive groups are checked and published atomically.
- [`compiler-core.ts`](../../src/compiler-core.ts) has both single-source and
  module-host compilation paths. [`module-check.ts`](../../src/module-check.ts)
  constructs interfaces and lowers the combined program; it assumes exported
  definitions exist in the checked interface. Both paths need recovery support.
- [`typed-ir.ts`](../../src/typed-ir/typed-ir.ts) has `throw`, an output value
  that is never produced, and divergent blocks, but no dedicated `trap`
  instruction. [`ir-unwind.ts`](../../src/ir-unwind.ts) handles pruning and
  checked-exception cleanup. Its divergence logic currently recognizes throws
  and compound instructions.
- Existing fatal mechanisms include C `abort()`, Go `panic`, and TypeScript's
  `LaminarTrap`. The
  [checked runtime errors work](../plans/checked-runtime-errors-plan.md) made source
  `panic` a checked `Panic(String)` exception. It cannot implement this feature:
  it changes throws rows and can be caught.

## Recovery design

### 1. Separate diagnostics from executable analysis

Introduce an analysis result containing successful elaborations, recovered
definitions/regions, interfaces, and the complete diagnostic list. Give each
recovery a stable identity and its original diagnostic/source marks. Preserve
source ordering and the existing presentation limit, but never use that limit
to decide which invalid regions receive traps.

Keep strict checking as a wrapper that rejects a result containing errors.
Compilation requests a recoverable result and returns diagnostics alongside its
artifact; it must not catch arbitrary exceptions and treat them as type errors.
Apply the same distinction to `analyzeUnit`, program analysis, and lowering.
The module coordinator must retain valid exports even if another export fails.

Classify failures by whether executable recovery is defined, not merely by
`stage === 'type'`: `internalDiagnostic` currently also uses that stage.
Parser failures, import loading/graph failures, invalid command options,
compiler bugs, invalid IR, and unsupported backend features stay blocking.
Ordinary type/name/ownership/constraint errors receive recovery. Ambiguous
declarations and invalid type definitions poison their dependents rather than
creating arbitrary interfaces. Document this boundary in the CLI help.

### 2. Recover definitions with valid signatures first

Extend signature recovery to return enough checked metadata to build a real
definition with its original identity, quantified variables, bounds, needs,
throws row, argument modes, and result flow. Its function body consists of a
type-error trap. Construct this through a dedicated recovery builder, not by
editing source to call `panic` or pretending a failed elaboration is complete.

The top-level entry for a function must still construct a function value. Put
the trap in its callable body, not in the entry that materializes the function.
Avoid evaluating refutable parameter patterns in a whole-body recovery stub:
accept arguments with the declared ABI and trap before inspecting them.
Constants must trap at their normal evaluation point, preserving current
constant timing and sharing semantics.

For recursive groups, independently validate declared interfaces, check bodies
transactionally against those interfaces, then publish valid bodies and stubs
together. A failed inference attempt must not leave solver substitutions,
ownership state, constraints, captures, or imports in a successful sibling.
Groups whose interfaces cannot be established use the poison mechanism below.

### 3. Track missing interfaces explicitly

An unannotated failed function or malformed type declaration may have no sound
scheme. Keep a frontend-only poisoned binding/type with the originating
diagnostics and dependency identity. Do not invent a universal polymorphic
function or assign every error the unit type: that would let invalid callers
acquire bogus ABIs and ownership contracts.

Resolve uses of poisoned names to recovery regions. Recover the enclosing
expression when its surrounding context supplies a valid result flow; otherwise
grow the region until its boundary has a valid interface. If a whole inferred
definition cannot be salvaged, poison that definition and continue to its users.
Preserve independently valid declarations, exports, tests, and the program
entry. This replaces `Failed.usedBy`'s silent omission with explicit propagation
and executable recovery. Keep the original cause instead of emitting a cascade
of misleading unknown-name errors.

If a type has no valid representation, no value of that type may reach runtime.
A valid use site is replaced before layout is required. A foreign export still
requires a valid declared ABI; requesting an export whose signature itself is
invalid remains a blocking export error, while exporting a valid signature with
a broken body produces a trapping stub.

### 4. Recover inside bodies to preserve valid execution paths

Whole-function stubs are an initial milestone, not completion: they would trap
even when execution selects the valid branch of a partially broken function.
Add transactional inference/elaboration recovery at expression and branch
boundaries. Roll back the failed region, retain its diagnostic, and insert an
explicit recovery node with a contextual result flow and no normal successor.
Do not add a generally unifiable error type to `SemanticType`.

Treat a trapping branch as divergent: it contributes no normal ownership state,
result unification, or lens restoration requirements to a join. Continue to
check normal branches fully. If a join or scope-exit ownership check itself
fails, widen the recovery region to the affected branch/scope; do not publish
inconsistent transitions or cleanup metadata. Apply the same rules to nested
closures and lens setup/restore bodies.

Define the evaluation boundary precisely. Replacing an invalid expression
skips evaluation inside that region, including its operands; valid preceding
statements still run. A valid call to a recovered function evaluates its
arguments before entering the stub. Recovery must never hoist a trap into a
different arm or into closure creation. Record region spans so diagnostics can
explain any widened boundary. Test these rules explicitly.

## A shared fatal trap operation

Add `trap` to typed IR with an origin, diagnostic identity, and a nominal output
flow for compatibility with the existing output/result model. The output is
never materialized. Require it to terminate its block; generalize divergence
handling and verify that no normal result or cleanup is needed after it.
Use the contextual flow or valid function result, never allocate a value of an
unresolved type. Propagate the operation through optimized, specialized,
concrete, and linear IR, including printers and verifiers.

Trap semantics:

- Fatal and outside checked exception rows; source handlers cannot catch it.
- No Laminar unwind, destructor, or lens restoration runs after it, matching
  fatal-trap behavior. This permits recovery even for invalid ownership code.
- Observable and effectful: never delete a reachable trap because its output is
  unused, speculate it, or move it across effects. Removing an unreachable arm
  or unused function remains valid. Inlining preserves its origin.
- A divergent body terminates the relevant execution, including task execution;
  scheduler adapters must not convert it into a checked error or successful task.
- Preserve the original error code, message, file, and span for runtime reports.
  Share static diagnostic metadata where practical; preserve existing stdout
  before reporting the trap on stderr/the existing structured result channel.

Update shared walkers, use counting, effect classification, dead-code pruning,
unwind insertion, verification, representation inference, and specialization
so a trap's fictional output does not create a layout demand. Audit every
exhaustive instruction switch; support in emitters alone is insufficient.
In particular, a trap in a `try` body never transfers control to its handler.

## Backend impact

The target-specific changes should be small, but they are not zero. There is
no existing typed trap operation to reuse end to end.

| Execution path | Expected change |
| --- | --- |
| Reference evaluator (`eval-typed.ts`) | Execute trap as a fatal diagnostic, bypassing `Raised` and language unwind; attach its source origin |
| C/native and C/Wasm (`backends/c/lower.ts`) | One instruction case invoking a non-returning helper that reports the diagnostic and terminates; no result assignment or error ABI |
| Go (`backends/go/lower.ts`) | One instruction case using a distinguished fatal panic/helper; ensure task/host wrappers preserve fatal behavior |
| Generic TS (`backends/ts/lower.ts`, `runtime.ts`) | Emit the existing fatal trap mechanism with the new diagnostic payload; retain the `LaminarThrow` distinction |
| Linear/JS (`linear-ir`, `backends/js`) | Carry the terminal instruction through linear verification and emission; use a fatal JS exception understood by the runner |

No new value representation, calling convention, or checked-exception ABI is
needed. C/Go may need a small diagnostic helper; TS/JS runners may need payload
plumbing. The substantial work is frontend recovery and the shared IR passes.
If implementation starts requiring dynamic values or backend-specific error
types, revisit the recovery boundary rather than expanding backend semantics.

## Delivery sequence and gates

1. **Fatal IR support.** Build hand-authored verified trap programs and support
   every active execution path. Verify dead results, divergent joins, no source
   catch/cleanup, source reporting, and optimized/unoptimized parity.
2. **Analysis and signed stubs.** Separate diagnostics from fatal analysis
   failures; implement declared-signature recovery in both single-file and
   module paths. Gate on unused/called broken functions, first-class values,
   constants, generics, lens arguments/results, and recursive groups.
3. **Missing-interface recovery.** Replace dependent-item omission with poison
   propagation and boundary recovery. Cover inferred definitions, failed types,
   module exports, independent tests, and multiple errors beyond the reporting
   limit. Verify no poison or unresolved recovery type survives into typed IR.
4. **Expression recovery.** Implement transactional branch/expression/closure
   recovery and ownership joins. Gate on a valid path through a partially
   broken function, correct prefix effects, invalid cleanup code, and no
   speculation or accidental evaluation of invalid operands.
5. **User-facing defaults.** Wire compile options and diagnostic results through
   CLI/build APIs, reference execution, test runners, and playground consumers.
   Switch executable commands to deferral only after the earlier gates pass.
   Keep strict checks and `rejects`; ordinary tests may run with deferral so an
   unrelated broken definition does not block them. Reached traps fail a test.
   Update language documentation and the runtime-error plan to describe this
   explicit exception to its earlier removal-of-source-traps goal.

Use targeted regressions during each stage, then `bun run test:full` before
integration. Add cross-backend cases for the behavior table, fatal errors from
tasks, native optimization levels, and both integer modes where applicable.
Preserve existing strict diagnostic/rejection snapshots rather than converting
negative tests into successful executions. Test that parser/import failures and
compiler invariant failures still block emission.

Completion means all recoverable type errors retain diagnostics, all emitted
IR verifies, every valid execution path stays runnable, and every reached
invalid region traps consistently across active backends. The signed-stub
milestone alone does not meet that contract.

## Implementation status

### Stage 1: done

Commit `eda1af2`. Tests: `test/fatal-trap.test.ts`. Two follow-ups landed with
stage 2: the TypeScript test runner (`backends/ts/build.ts`) reports a
`diagnostic` only for a trap with a source location, so intrinsic traps keep
their `{ trap: code }` shape; and linear lowering now ends a function body at a
trap (it used to append the `Ok` wrapping of a throwing function after it).

### Stage 2: done

Tests: `test/deferred-type-errors.test.ts`. Compiled backends run there only
when selected: `LAMINAR_BACKENDS=reference,linear,native,go,ts`.

How it works:

- `typeErrors: 'strict' | 'defer'` is on `ModuleGraphOptions` (so also
  `SourceOptions` and `CompileOptions`). Strict is the default everywhere.
  `checkSourceWithItems`, `checkTests`, `analyzeProgram`, `compileSource`,
  `compileLibrary` and `compileLinearWithDiagnostics` accept it and return the
  retained `diagnostics` (all of them, not limited to the number displayed;
  `checkSource` and `checkTests` results do not carry them).
- `frontend.ts` `analyze` checks each function group exactly as strict mode
  does. Only if that throws a `TypeDiagnostic`, every member has a signature,
  and mode is `defer`, does it call `Checker.recoverGroup`. A valid program
  therefore elaborates identically in both modes. Anything else that fails sets
  `blocking`, and a `CompileError` with every diagnostic is thrown.
- A recovered definition is an `AnalysisDefinition` of kind `recovery`
  (`frontend/elaborated.ts`), lowered by `lowerRecoveredUnit` in
  `typed-ir/lower-typed.ts`: the entry makes a closure whose body is one trap,
  parameters are dropped unread, and a global binding records the source name.
- `Inferencer.recoverySignature` builds the scheme from the declaration alone,
  matching what a checked body would publish where the body adds nothing: omitted
  needs and throws closed, listed needs left open to callers holding more, and
  the bounds that writing the signature requires.
- In a mutual group each member is rechecked alone, on a forked checker, against
  its siblings' declared interfaces. It is kept only if its resulting contract
  equals its declared one; otherwise it is a stub. If every member passes alone
  but the group did not, all are stubs, so no error disappears.
- Module diagnostics carried by traps are rewritten to the same display names as
  reported diagnostics.

Deviations and limits (all conservative):

- A single failed function is not rechecked: it is a stub as a whole.
- A valid member of a failed recursive group is also stubbed (and traps, with
  the group's diagnostic) when its body infers more than its signature says,
  such as a `Droppable` bound, a thrown case under a bare `=>`, or `callsOnce`.
  Stage 4 could widen the published interface instead, rechecking its users.
- A stub's contract has nothing only a body could infer (bounds, `callsOnce`,
  throws under a bare `=>`). A caller that relied on one of those gets its own
  error, which is recovered only if that caller also has a signature.
- A trap is reported against `<source>.lm` from `checkSourceWithItems` without a
  module host; the compile and module paths give the real path. Stage 5 should
  pass the path through.
- No CLI, build API default, test runner or playground change (stage 5).
- `compileTs` takes an already checked program, so its caller gets diagnostics
  from `checkSourceWithItems`.

Stage 3 closed the cases that stage 2 still blocked. Stage 4 replaced most of the
whole-item recovery described under stages 2 and 3; where they differ, stage 4 is
current.

### Stage 3: done

Tests: `test/deferred-type-errors.test.ts` (run with
`LAMINAR_BACKENDS=reference,linear,native,go,ts` for compiled execution).

How it works:

- The recovery region is a whole item. Nothing smaller is recovered yet.
- `Failed` (`frontend/recovery.ts`) maps each poisoned value or type name to the
  diagnostic it started with. Poisoned names are published nowhere, so no
  interface is invented and nothing in the typed IR can refer to them.
- An item that uses a poisoned name is not checked, exactly as before, so defer
  mode adds no cascading diagnostics. What changed is what happens to it:
  - a function with a valid signature becomes a stub (`kind: 'recovery'`)
    carrying the originating diagnostic;
  - a function without one is poisoned and omitted, and its users follow;
  - a top-level expression or `test` becomes a `TrappedExpression`
    (`kind: 'trapped'`), a unit-typed block holding one trap, in its place.
- The same applies to items that fail on their own. A type error never sets
  `blocking`; only a non-`TypeDiagnostic` failure does (`reportProblem`).
- `impl` and constant expansion errors poison what they lose. A top-level
  expression or test that expansion drops is reported on `ImplError.dropped` and
  trapped. Built-in name collisions in a module, which strict mode throws from the
  scope transform, are collected the same way in defer mode.
- A function name defined twice poisons the name. Later definitions are reported
  and never checked; the first is checked only for its diagnostics. Types that
  hold a poisoned type are poisoned too (defer mode only).
- Modules: `ModuleInterface.poisoned` maps public paths to causes. Importers bind
  those names to the poisoned identity and pass the causes to `analyzeUnit`, so
  poison crosses any number of files. A trap reports the file its cause is in
  (`trapPath`).
- `private-type-leak` withdraws the leaking export, and then any export that
  would expose a withdrawn type. The definitions still run in their own file.
- A refused import (`import-conflict`, `unknown-exposure`) poisons the names in
  doubt. A built-in name keeps its meaning.
- `compileLibrary` fails with `unknown-export` for a name with no valid
  signature.

Deviations and limits:

- Design section 3 asks to recover the enclosing expression where its context
  gives a result flow. All regions are the whole item until stage 4. So an
  unsigned function with one bad branch is poisoned, prefix effects inside a
  failing item do not run, and merely taking a poisoned function as a value traps
  that whole item.
- Items that depend on poison are not checked, so their own errors are not
  reported until the cause is fixed (strict mode does the same).
- A mutual group that is skipped for poison, or has any member without a
  signature, keeps no checked member: signed ones are stubs, the rest poisoned.
- A dot call (`value.method()`) is not a use that propagates poison, since the
  receiver is not known before checking. A call of a poisoned method is checked,
  gets its own diagnostic, and recovers with that as the cause.
- A member refused for ambiguity (`member-shadows`, `member-field-collision`)
  leaves the other meaning of the plain or dotted name in place, so code that
  type checks against that meaning runs it. A `duplicate-impl` keeps the first
  `impl`'s members.
- `rejects` blocks do not know which names the file has poisoned. In a file with
  type errors, a block that refers to one can report an unexpected code.
- `checkSourceWithItems` describes no item for a poisoned definition or a trapped
  expression.

### Stage 4: done

Tests: the `expressions` cases and `expression recovery` block of
`test/deferred-type-errors.test.ts`.

How it works: recovery is a retry, not a rollback.

- A failed check publishes nothing. In defer mode, `salvage` (`frontend.ts`)
  checks the same function group, top-level expression or test again with a set
  of AST nodes (`ExpressionRecovery.regions`, keyed by the builder's node ids)
  replaced by divergent holes. No solver, ownership, capture or import state
  survives a failed attempt. No error type was added to `SemanticType`.
- The inferencer attaches to each `TypeDiagnostic` the chain of enclosing nodes
  it could replace (`Inferencer.regionsFor`; failures found after inference set
  `siteId`, see `check.ts`). `salvage` takes the innermost one and widens on the
  next failure. A failure inside code already trapped keeps the first cause; one
  elsewhere is reported as another mistake. A retry holds a signed lambda's
  leaves to its declared result (`expectTails`) so the wrong arm is the one
  blamed.
- Uses of poisoned values are found by the checker (`PoisonedUse`) and trap only
  the expression that uses them, keeping the original cause. Poisoned types still
  remove the whole item (`Failed.typeUsedBy`): nothing of that type has a layout.
- `Elaboration.traps` carries node and diagnostic; `lower-typed.ts` emits `trap`
  there and pruning removes what follows. `trapped` branch arms take no part in
  type, ownership or drop-requirement joins. A trapped `try` body still adds the
  cases its handlers name, so the handlers check. A trapped lambda or lens body
  owes no lens restoration.
- The verifiers (`verify-ir.ts`, `verify-linear.ts`), `lower-linear.ts`
  (`endAtTraps`), `specialize.ts` and `infer-representations.ts` accept entries,
  matches and cleanup that diverge.
- An unsigned definition is accepted with traps only if every type variable of
  its result also occurs in its parameters (`sound` in `frontend.ts`). Otherwise
  callers could take the result for anything, so it is poisoned (signed members
  of a group fall back to stage 2 stubs).

Gates: covered by tests for the valid path through a partially broken function,
prefix effects, invalid operands not evaluated, branches, ownership joins,
nested closures, `try`, lens setup and restore, mutual recursion, and uses of
poison. Match arms on a nominal union, and a deferred error reached inside a task,
are covered by tests added with stage 5.

Deviations and limits:

- Design section 4 asks to record region spans so a diagnostic can explain a
  widened boundary. Only the trapped node and its cause are recorded; nothing
  tells the user that a region was widened.
- An unsigned function whose result only invalid code would give (for example
  `fn f() { print("x")  missing }`) is still poisoned, so its prefix does not
  run. An unsigned parameter may also lose constraints that only trapped code
  imposed.
- Lens-position expressions (lens-returning bodies, lens captures) are not
  regions; the region widens to the enclosing value expression or to a stub. A
  failed branch-state or ownership join widens to the whole branch. A closure
  whose own parameters or captures are wrong traps where it is created.
- If `salvage` gives up, only the unit's first error is reported, and the older
  whole-item recovery applies, including stage 2's rule for valid members of a
  failed group. Errors inside code that is already trapped are not reported.
- A function that mentions poison, cannot be salvaged and has its own error
  reports it only if checking reaches it before a use of poison. An error that
  the solver finds late (such as an operator overload) can still go unreported
  until the cause is fixed.
- Dot calls still do not propagate poison, and `rejects` blocks still do not know
  poisoned names (both from stage 3).
- A crash or invalid IR from a recovered result is blocking; there is no fallback
  to a whole-item stub.

### Stage 5: done

Tests: `test/deferred-type-errors-defaults.test.ts`, with the task, nominal union,
optimization level and integer mode cases in `test/deferred-type-errors.test.ts`.

How it works:

- `check` is strict. `run`, `build`, `emit` and `test` take `--type-errors strict|defer`
  and default to `defer`; the CLI help states what still blocks. Deferred diagnostics go to
  stderr and do not change the exit status of a successful command.
- The library APIs (`checkSource`, `checkTests`, `compileSource`, `compileLinear`,
  `compileLibrary`, `runTests`, `runCompiledTests`) stay strict unless given
  `typeErrors: 'defer'`. `onTypeErrors` (on `ModuleGraphOptions`) hands any of them the
  retained diagnostics as a `CompileError`, which applies the display limit.
- `laminar run` reports a reached trap the same way for every target: `laminar trap [code]:
  message`, then `file:start-end`.
- Both test runners fail a test that reaches a trap with the original code, message and
  location of the cause. The compiled runner reads these from the trap report.
- `checkSourceWithItems` takes `trapFile`, which the CLI's TypeScript path uses so reports
  name the real file without changing generated names.
- The playground (both runners and the compiler views) defers and shows the diagnostics as
  errors beside the output. `test/web-inspect.test.ts`'s no-output case now uses a syntax
  error, since a type error now produces output.
- Language documentation: `docs/done/compiler.md`, "Type errors". The runtime errors plan
  records this as an exception to removing source traps.

Cross-backend coverage: every behavior case runs on the reference evaluator and, when
selected, the linear, native (sanitized `-O0` and `-O2`), Go and TypeScript (default and
exact integers) backends. The task case does not run on C, which has no tasks, or the linear
backend, which does not support dual mode.

Integration gate: `bun run test:full` passed with stage 5 (type check; reference tier
8923 pass, 890 skip; native and Go tier 9405 pass, 119 skip; no failures; algorithm
validation). Afterwards only the new CLI tests' timeouts changed.

### Remaining limits

In addition to those recorded under stages 3 and 4 (and stage 2's rule for valid members of
a failed recursive group, where stage 4's recovery gives up):

- Native and Go executables run only the last top-level expression, so a trap in an earlier
  one is observed only on the reference and linear paths (existing `compileProgram`
  behaviour). The CLI help does not say so; the language documentation does.
- A trap report gives source offsets, not line and column. A reached trap in Go also prints
  the panic's stack and exits with status 2.
- `compileTs` takes a checked program; its diagnostics come from checking.
- The TypeScript CLI target still has no module host, as before.
- `laminar test` exits 0 when every test passes, even with deferred errors. Use `check` in CI.
- The compiled test runner recognizes deferred traps by the text of their report, so a
  program that writes the same text to stderr and fails would be misread.
- Wasm trap execution was tried by hand through the CLI, not by an automated test. The
  playground changes were type checked and bundled but not exercised in a browser.
