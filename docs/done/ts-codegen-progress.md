# TypeScript backend progress and clean-context handoff

Updated 2026-12-02. **Phases 0–6, 8 and 9 implemented; resume at Phase 10.**
Checkpoints on `codex/ts-codegen`: `6194b77` (Phases 0–3), `668bd74` (Phase 4),
`d1b38ae` (Phase 5), `e594e03` (Phase 6, committed by the user). Phase 8 was
implemented in `.claude/worktrees/ts-phase8` on branch `worktree-ts-phase8`,
rebased onto local `main` (`37a64a8`); Phase 9 continued in the same worktree.
The full repository regression has passed. Phase 7 was deferred on 2026-12-01 to the
[provisional per-definition integers plan](../plans/ts-per-definition-integers-plan.md),
pending demonstrated need. It is not a prerequisite for the remaining phases.
Use a new clean-context subagent for each phase and commit each completed phase
separately before starting the next.
Earlier per-phase status and rejection statements are historical; the Phase 9
section is current.

## Phase 0 implementation

- `src/backends/ts/runtime.ts`: platform-neutral, hand-written runtime with no
  imports or evaluator dependency. Defines `EMPTY`, separate `LaminarTrap` and
  `LaminarThrow`, `Lens<R, W>`, `Tagged`, and `createRuntime({ debug })`.
  Runtime helpers cover cells, references, fresh-parent immutable projections,
  tuple/constructor lenses, scoped restoration, moves, swaps, borrowed cleanup
  ordering, owned-lens tracking, affine use/disposal, and the result protocol.
- `src/backends/ts/syntax.ts`: a small structured target tree and printer for
  literals, locals, arrays/objects, accesses, calls, generic arguments, arrows,
  assignments, binary expressions, blocks, branches, returns and generic
  functions. Identifier encoding escapes keywords and punctuation injectively;
  `Names` assigns stable names from binding IDs and readable hints.
- `src/backends/ts/emit.ts`: `emitTs(module, runtimeSource)` assembles an ES
  module with an inline runtime. This is an emitter skeleton accepting a target
  tree, **not** a `TypedProgram` compiler. No corpus samples are claimed.
- `src/backends/ts/build.ts`: `buildTs(samples)` writes standalone modules,
  execution runners, package metadata and a strict tsconfig to one temporary
  directory. Runs the pinned oxfmt, then **one tsc invocation for the full batch
  including runners**, then imports/calls each module through both Bun and Node.
  Captures stdout separately from the U+001E result marker. Tool failures retain
  generated source, tsconfig, `commands.json` and `failure.txt`. Successful builds
  remain available until the caller invokes `cleanup()`; assertions therefore
  preserve artifacts on comparison failures too. Build errors use stable
  `BackendDiagnostic` codes. Missing tools fail; the gate never silently skips.
- `test/ts/fixture.ts`: hand-written target trees for a debug/release fixture and
  five deliberate debug violations. The positive fixture covers references,
  sibling projections through a nested tuple/record, a number-to-string lens,
  nested scoped cleanup, capture-copy semantics, tagged values, tuple lenses,
  constructor lenses and unit lenses.
- `test/ts/phase0.test.ts`: generated-code execution gate and focused tests of
  ordering, sentinel handling, affine invocation/disposal combinations, owned
  transfer, shared projected restoration, release checks and result encoding.

## Settled implementation details

- The runtime is inlined, so generated modules have **zero imports**, and Node
  executes the actual `.ts` directly using erasable syntax. No evaluator is
  invoked by the gate, emitter, runner or runtime.
- Runtime state is per `createRuntime` instance rather than a mutable global
  debug flag. Release is the default; fixture tests explicitly enable debug.
- Debug codes: `empty-place`, `restoration-twice`, `affine-twice`,
  `restored-empty`, `owned-lens-leak`. Every code is exercised by a separately
  emitted module under both runtimes. Traps do not trigger outer cleanup.
- `ref.finish()` does nothing. A `scoped` lens owns restoration state; its
  projections share that state. Wrapping a borrowed reference must **not**
  transfer the caller's continuation: future lowering should make a fresh `ref`
  over the held lens's read/write methods, matching the evaluator's `reference`.
- A projection re-reads its parent before each write and rebuilds along its
  path, so sibling writes do not target stale aggregates. Static wrapper
  resolution remains the lowerer's job; runtime paths accept property names
  and numeric indices, including explicit `items` steps for tagged objects.
- Aggregate fields finish in source order, as in `eval-typed.ts`; borrowed
  arguments to a call finish in reverse order via `finishBorrowed`.
- `EMPTY` is distinct from unit (`null`). Moves install it in **both** modes:
  swap must turn a moved RHS's old storage into unit even in release mode.
  Debug checks additionally reject recursive empty reads/restoration.
- An empty tuple lens has `Lens<null, null>`, not `Lens<readonly [], readonly []>`.
  Tagged zero-field constructors still have an empty `items` tuple.
- `Lens<R, W>` describes its current read and replacement endpoints. A
  type-changing write changes backing storage; future lowering must change its
  static view accordingly rather than keep reading the old `R` facade. Runtime
  unknown storage and projections contain the expected casts.
- The TypeScript 7 dependency exposes `bin/tsc` via its package root, not a public
  `typescript/lib/tsc.js` subpath. The runner resolves the installed package JSON
  and invokes its bin script under Node. No network or global compiler is used.

## Validation

Executed with Bun **1.4.2**, Node **v24.13.1**, pinned TypeScript **7.0.2**, and
oxfmt **0.73.0**:

- `bun test test/ts`: **11 passed, 0 failed**, 62 assertions.
- The gate formats and strictly checks 7 generated modules plus their runners
  in **one tsc batch**, then executes **14 runs** (each module under both Bun
  and Node). Both positive fixtures agree with the explicit expected result;
  each negative fixture reports its intended debug trap.
- A separate deliberately invalid TypeScript module proves build failures
  report and retain artifacts. This negative test necessarily has its own tsc
  invocation; it is not part of the positive fixture batch.
- `node node_modules/typescript/bin/tsc --noEmit`: passed for the repository.
- `node node_modules/oxfmt/bin/oxfmt src/backends/ts test/ts`: passed.
- `git diff --check`: passed.

The worktree initially had no dependencies. `node_modules` is a local ignored
symlink to `/Users/jared/clone/exploration/laminar/ts/node_modules`; no lockfile or
package changes were needed. Worktree writes required an approved sandbox
escalation because this task's default writable root is the source checkout.

## Phase 1 implementation and handoff

- `compileTs(program, {ints: 'default' | 'exact', debug})` calls `lowerTs`, whose first operation is `verifyTypedProgram`. It emits reachable generic definitions directly, with no `ConcreteProgram`, specialization or evaluator fallback. Generated modules have zero imports. Compiler assembly reads the independent runtime source; it does not execute Laminar code.
- `lower.ts` handles typed scalar values, strings, tuples and object records, immutable record updates/removals/spreads, record rest patterns, definitions and generic references. `types.ts` owns semantic type rendering; `scalars.ts` owns literals and native emission; `numeric.ts` holds independent scalar runtime semantics.
- Known scalar arithmetic emits inline expressions with the appropriate range/wrapping checks. Numeric/word/integer operations on variables use demand-propagated `Num<T>` dictionaries; a bound alone adds no dictionary. References snapshot dictionaries at construction. Generic ordering handles Char by code point. U8/U32 multiply through bigint to avoid imprecise intermediate products; U64 is always bigint.
- Default Int checks ±(2^53−1), rejects oversized literals/patterns, and normalizes negative zero. Exact Int wraps signed 64-bit arithmetic. `// laminar: ints exact` or `default` in the leading pragma header persists in `TypedProgram.ints`, including checked tests. Explicit conflicting compile options fail. CLI integer/TS routing remains Phase 8.
- Self tail calls become labelled loops, including tail scopes/cases and type-changing recursive instantiations. Parameter values and dictionaries update simultaneously; crossed cleanup is preserved. Minimal noncapturing callables, boolean/literal cases, structural variants and `try` are prerequisites for the current checked-error entry adapter. Native checked failures throw `LaminarThrow` with typed union payloads. Range failures remain uncaught `LaminarTrap('int-range')`. Invocation unwind catches only the invocation; normal cleanup cannot be caught and rerun.
- Runtime Char preserves its identity through restoration/result encoding. Interpolation follows scalar/tuple source display; known-type assertion failures preserve Float/record/Char diagnostics. A generic Float assertion message can still lack `.0`, the documented unavoidable representation difference. Debug fullness checks are iterative, so aggregate depth does not consume JS stack. Non-tail stack overflow is a distinct runner `{runtimeFailure: 'stack-overflow'}` outcome.

### Claims and deferred gate cases

The full Phase 1 named-family wording reaches features assigned to later phases. With parent approval, the core phase claims explicit feature-appropriate subsets; **it does not claim the literal full family gate**. `test/ts/phase1-coverage.ts` enumerates every claimed and every deferred name with its current missing prerequisite. Tests require complete manifest coverage, so newly added samples cannot disappear silently.

- `stringSamples`: 21 claimed, 15 deferred. Deferred features: captures (Phase 4), swap/aliases (Phase 2), nominal/list/borrowed data (Phase 3), and charList/list natives (Phase 3 or 5).
- `conversionSamples`: 11 claimed, 7 deferred. Deferred features: needs/injection (Phase 6), vectors/indexing (Phase 5), and captured reusable closures (Phase 4, with vector fixtures completed in Phase 5).
- `backendCorpus`: 16 claimed, 24 deferred. Deferred features: lens parameters/results/swaps (Phase 2), nominal/recursive/list data and focus cases (Phase 3), captured closures (Phase 4), vectors (Phase 5), and full thrown/dependency/capture cleanup (Phase 6).
- Phase 6 must close **all 46 deferred names**, alongside its full non-task corpus gate. Phase 2 has not started; general lens lowering, owned cleanup, `case-focus`, nominal declarations, captures, vectors, host I/O, DI, tasks, exports and CLI integration are not claimed.
- An unsupported feature fails compilation; there is no interpreter fallback. The small Phase 1 acquire/borrow/dup plumbing exists only because pure scalar recursion reads through dup lenses. Lens parameters remain explicitly rejected. Cases with setup/restored cleanup remain rejected pending Phase 3.

### Validation and measurements

`test/ts/phase1.test.ts` executes the explicit named claims and dedicated numeric/word cases in **both Int modes**, strictly checking the generated batch once and running every module under Bun and Node. Cases cover one generic at all numeric types, dictionary propagation and first-class references, generic word operations, comparisons/Char, rounding/conversions, checked errors, both safe limits, range traps, negative zero, exact 64-bit wrapping, immutable/open records, 100,000 tail calls, increasing-type recursion and simultaneous dictionary-swap recursion. Changing-specialization fixtures mutate verified generic IR following the existing specialization-test pattern: the source checker intentionally rejects polymorphic recursive source inference. The fixtures are independently verified and compared with the evaluator.

`bun test/ts/measure.ts` reproduces `docs/done/ts-codegen-measurements.json`: runtime bytes, 96 named-sample rows with emitted cast count/bytes/compile time, and both runtimes' default/exact timings. Casts are counted at emission, excluding runtime casts and source-string text. The benchmark runs 200,000 tail-loop iterations, 3 warmups and median of 7, comparing a statically typed add with one generic add. It measures total loop/call/storage cost, not an isolated dictionary instruction. Measurements are observations, not timing assertions.

The final run measured Node 11.85/13.01 ms (default static/dictionary) and 14.03/15.26 ms (exact); Bun 13.93/16.32 and 16.56/19.03 ms. The inlined runtime is 19,633 bytes. Consult the JSON for the current measured run and exact source/runtime sizes. Counts across the 96 named rows: 0–10 casts per module, 168 total, primarily unknown place reads and type-changing tail parameters. All places currently use erased storage; future lowering can preserve static local types where possible to reduce casts.

Final validation: `bun test test/ts` **14 passed, 0 failed, 710 assertions** (including all 11 Phase 0 tests); repository `tsc --noEmit`, oxfmt and `git diff --check` passed. The measurement script strictly checks and executes its 4 benchmark modules under both runtimes. A separate strictly checked 100,000-call non-tail recursion module reports `runtimeFailure: stack-overflow` under both Bun and Node. Parent also verified existing compiler integration: 7 passed with 3 pre-existing optional backend skips. No broad suite repeat was needed after these focused checks. No commit, source-checkout edit, dependency/lockfile change, or Phase 2 implementation was performed.

## Phase 2 implementation and handoff

Phase 2 lowers borrowed places and parameters, computed aliases, type-changing
swaps, tuple lenses, loans, and lens results directly from verified generic IR.
References over held lenses use fresh ref facades: acquiring a subplace does
not inherit the caller's restoration. Calls defer borrowed argument cleanup
through a scoped lens result and otherwise finish arguments last first.
Block cleanup is likewise deferred for lens results. Native fst returns a
reference projection; its call owns borrowed-argument restoration. Empty unit
focuses are materialized at calls, recursively through tuple/record shapes.
The internal $replaceable marker renders as unknown. Debug mode checks restored
places and borrowed argument fullness. Self tail calls, including borrowed-lens parameters and results, run as loops.
An iterative continuation stack retains borrowed-argument and block cleanup,
drains last call first at a terminal plain result, or defers draining until
restoration of a terminal lens result. Only LaminarThrow drains raised-call
continuations; traps bypass them. Per-iteration place cells preserve deferred
references, and runtime reborrow paths flatten so deep loops do not accumulate
a recursive JavaScript reference chain. Non-tail calls retain the documented
stack limit. Erased drop-place case setup is a minimal prerequisite; other case
setup/restoration remains Phase 3.

The Phase 2 gate claims 45 named cases: 21/22 computedAliases, 12/18
lensResultSamples, 10 lens/swap corpus cases and 2 string swap/alias cases.
All 16 aggregateResultSamples require captured closures and remain Phase 4.
The other deferred Phase 2 names are one captured alias, two captured lens
results, and four aslens cleanup results (Phase 4). The explicit manifest is
test/ts/phase2-coverage.ts. Its test checks complete name coverage and requires
each deferred source still to reject, so later features must update the claims.
These are core claims, not a claim that the literal full named-family gate
passed. All named-family gaps must close by Phase 6.

Twelve Phase 1 deferred names are now promoted into its claimed manifest,
leaving 60 named claims and 34 deferred names. The mutual-recursion throw/lens
case now reaches vector push and remains deferred to Phases 5/6. Earlier Phase 1
counts and measurement JSON describe the historical Phase 1 run, not the expanded
claims after Phase 2.

Validation: the Phase 2 gate strictly checks 114 generated modules in one batch
and executes each under Bun and Node (228 executions), comparing the evaluator
in both integer modes. It includes three focused unit/materialization/consumed
RHS cases plus deep borrowed-tail scalar/lens and checked-throw cases in both
debug and release modes. Deep generated runs use 100,000 scalar-return and
20,000 lens-return iterations under both integer modes and runtimes; the
evaluator checks identical source at 100 iterations with the same fixed result,
because its nested reborrow chain made the deep oracle unbounded. A separate
two-module trap batch checks pending continuations do not intercept int-range. The full test/ts suite passed
16 tests, zero failures, 1322 assertions; repository tsc, oxfmt and diff checks
passed. No evaluator fallback, concrete IR path, commits, dependencies, source
checkout edits, Phase 3 pattern lowering or Phase 4 capture lowering were added.

## Phase 3 implementation and handoff

Phase 3 emits nominal declarations as generic discriminated unions, structural
open-row unions, constructor values/lenses, constructor and `...rest` patterns,
and borrowed focus cases. Recursive and mutually recursive data remain ordinary
tagged values; generated code has no evaluator imports or specialization path.
`patterns.ts` owns tests, bindings and focus view/rebuild expressions. Runtime
`charList` constructs the same tagged list representation from Unicode code points.

Focus cases borrow a separate view cell without emptying the owner. Finishing
the arm loan rebuilds the `written` pattern, writes its owner and then finishes
that owner. Case body cleanup follows ordinary block rules; **after the body
produces its result**, `setup` runs immediately. `restored` runs immediately for
plain results and after finishing a lens result. Tail continuations distinguish
immediate setup from deferred restoration, preserving this order through scopes,
constructor cases and focus cases without JavaScript recursion. Traps bypass
those continuations; only LaminarThrow runs raised-call cleanup. The existing
Phase 2 deep borrowed-loop and trap tests still pass.

Wrapper paths resolve statically through `wrapperStep`, including `%open` views,
and emit ordinary `items`/index projections. Verified UNWRAP steps stay explicit
through type-changing storage. Borrowed aliases retain their read type for path
resolution. Records use computed property literals and null-prototype update
storage, preserving `__proto__`, `constructor`, `items` and `tag` as own fields.
Unconstrained expression/local type variables render as unknown; quantified
function/type variables remain generic. Open union rows map their record payloads
back to tuples, including unit payloads as empty constructor item tuples.

### Claims and deferred gates

`test/ts/phase3-coverage.ts` enumerates **122 claimed and 106 deferred names**
across 15 families; the test requires every family name to appear exactly once
and every deferred source still to reject compilation.

| Family                 | Claimed | Deferred |
| :--------------------- | ------: | -------: |
| nominalSamples         |      26 |        2 |
| unionSamples           |      24 |        1 |
| nominalUnionSamples    |       8 |        1 |
| wrapperSamples         |       7 |        0 |
| recordFieldSamples     |      13 |       12 |
| nominalRestSamples     |       4 |        0 |
| linearWrapperSamples   |       0 |        2 |
| borrowedPatternSamples |       5 |        0 |
| borrowedNominalSamples |      12 |        3 |
| lensBranchSamples      |      12 |        0 |
| callableJoinSamples    |       0 |       23 |
| nativeJoinSamples      |      11 |        8 |
| storageJoinSamples     |       0 |       24 |
| lensStorageJoinSamples |       0 |       16 |
| aggregateJoinSamples   |       0 |       14 |

The remaining prerequisites are captured closures/aslens/owned lenses (Phase 4),
vectors/host output (Phase 5), explicit throw/unwind (Phase 6), and one channel
wrapper (Phase 9). These are core feature claims, **not the literal full named
family gate**. The non-task deferred names must close by Phase 6; the channel
fixture belongs to the suspending-mode gate.

Eighteen previously deferred Phase 1 names now pass: six nominal/borrowed string
cases, five charList cases, and seven nominal/recursive corpus cases. Phase 1
now claims 78 names, with 16 deferred. Phase 2 promotes the same 18 overlapping
names and now claims 63 names, with 32 deferred. The earlier measurements and
counts remain historical Phase 1/2 observations; the measurement JSON was not
re-measured for Phase 3.

### Validation

- The named Phase 3 gate strictly checks **244 generated modules in one tsc
  batch**, then executes **488 Bun/Node runs**, comparing the evaluator for both
  Int modes. This includes all newly claimed branch/join and restoration cases.
- A dedicated gate strictly checks **16 modules in one additional batch**, then
  executes **32 runs** in both Int modes and debug/release. It covers 20,000
  constructor-focus self-tail iterations with scalar and lens results, deferred
  branch-alias writes visible in the original owner, and special record names.
  Deep generated runs compare the same source with 30 iterations in the evaluator,
  with the identical fixed result; they do not claim a deep evaluator run.
- `bun test test/ts`: **18 passed, zero failures, 2723 assertions**, including the
  expanded Phase 1/2 named gates, strict generated checks, both runtimes and the
  prior tail/trap regressions. Repository `tsc --noEmit`, oxfmt and diff checks
  passed. No dependencies, commits, source-checkout edits or Phase 4 work.

Remaining limits: non-self recursion retains JavaScript stack limits; captures,
aslens/owned-lens lowering, vectors, DI, explicit throw, host I/O, task mode and
exports remain their later phases. Unknown storage/open-row focus casts remain
counted by the emitter. Runtime source and benchmark sizes have increased since
the historical Phase 1 measurement.

## Phase 4 implementation and handoff

Phase 4 compiles capturing and first-class functions, owned parameters/captures,
`aslens`, `give`, owned cleanup and affine use/disposal directly from verified
TypedProgram. Closure factories bind capture values as fresh parameters at
construction, rather than closing over mutable source places. Plain captures
become fresh invocation places; owned lens captures enter the invocation's held
set. Numeric dictionaries are snapshotted too, so a later self-tail iteration
cannot change an escaped closure's arithmetic implementation.

The runtime keeps ordinary TypeScript callable signatures and tracks closure
state in a WeakMap. `dup` deeply copies capture environments and recreates affine
state; invoking or disposing a copy does not consume its siblings. Dropped
patterns, discarded values, storage cleanup and unused cleanup results dispose
nested closures, including those inside records/tuples/tagged values. Debug
checks reject repeated invocation/disposal and ownership leaks. The generated
`disposalCount()` is a test interface; named gates compare it with the evaluator's
`onDisposeClosure` count.

`aslens` creates scoped backing storage and compiles its deferred cleanup in the
same lexical frame. Giving a lexical loan or held lens transfers restoration
without running it. Each invocation/iteration tracks its owned parameters and
captures separately; `end` removes the holder before finishing. Return checks
run after ordinary cleanup, or after restoring a returned lens. Self-tail calls
retain the existing iterative continuation stack and per-iteration cells.
Borrowed cleanup is determined by the **callee parameter contract**, rather than
the argument value's ownership marker; this avoids double finishing a temporary
passed to an owned parameter. Checked-native unwind uses the same cleanup helpers,
including owned `end` and affine temporary disposal. Traps bypass these handlers
and never run language cleanup. Explicit language `throw` remains Phase 6.

A small Phase 5 prerequisite is included to exercise the actual cleanup-output
corpus: `main(host?: TsHost)` accepts an injected `stdout`, and `print` writes
its string plus a newline. The runtime remains platform-neutral. A throwing
stdout callback becomes the checked `IoError` record; runtime traps propagate.
The build runner buffers stdout chunks verbatim, including partial output before
a trap, and separates them from the result marker. No vector, byte/file I/O,
stdin, other host service or scheduler is implemented here.

### Claims and remaining gaps

`test/ts/phase4-coverage.ts` requires complete named-family enumeration:

| Family                 | Claimed | Deferred |
| :--------------------- | ------: | -------: |
| callableResultSamples  |      19 |        0 |
| callableStorageSamples |      12 |        0 |
| callableFocusSamples   |     130 |        0 |
| sharedClosureSamples   |       5 |        1 |
| capturedCleanupSamples |       9 |        0 |
| ownedLensSamples       |      26 |        1 |
| aslensSamples          |      20 |        0 |
| deferredStorageSamples |     126 |        0 |

Both deferred Phase 4 names require vectors: `a vector capture shared by three
calls` and `a lens over a vector is changed by its holder and freed by its
producer`. They remain Phase 5. Thus 347 names are claimed and 2 explicitly
deferred; the literal whole-family wording is not claimed.

Prior manifests now claim Phase 1 **83/94** names (11 deferred), Phase 2
**91/95** (4 deferred), and Phase 3 **214/228** (14 deferred). In particular,
all 22 computed aliases, all 18 lens results, all 16 aggregate results, all
callable/native/storage/lens-storage/aggregate joins, and the owned linear-wrapper
sample now pass. Remaining prior gaps require vectors (Phase 5), explicit
throw or dependencies (Phase 6), or the channel wrapper (Phase 9). Source checker/
typed-IR lowering still rejects moving owned lenses inside a lens-valued branch;
this existing frontend limitation is not a TS backend claim. Deep owned-lens
return recursion through such a source branch is therefore not claimed. Existing
Phase 2 borrowed-lens-result recursion and Phase 3 focus-result recursion remain
tested. Non-self recursion retains JavaScript's stack limit.

### Validation

- Phase 4 named gate: **694 modules in one strict tsc batch**, **1,388 Bun/Node
  executions**, both Int modes in debug mode. Results, exact stdout and affine
  disposal counts match the evaluator. The two deferred vector samples still
  reject compilation.
- Focused Phase 4 gate: **25 modules in one strict tsc batch**, **50 executions**.
  Both Int/debug modes cover 30,000 owned scalar-tail and 20,000 owned nominal/
  pattern-tail iterations, capture snapshots and owned checked-native unwind.
  Deep generated runs compare a 30-iteration evaluator oracle with identical
  fixed results and cleanup output. Default-Int traps skip pending owned cleanup
  in debug/release; four affine misuse combinations and owned leaks trap in
  emitted fixtures. Injected stdout failure matches checked evaluator behavior
  in both Int modes.
- Expanded Phase 3 gate: **428 named modules**, **856 executions**, plus its
  existing 16-module/32-execution deep focus batch; **2 tests, 1,775 assertions**
  passed. The final Phase 0–2 rerun after shared unwind changes passed
  **16 tests, 1,828 assertions**. Across all five phase test files this is
  **20 tests, zero failures, 6,441 assertions** (run in focused batches).
- Repository `tsc --noEmit`, oxfmt and `git diff --check` pass. No evaluator
  fallback, ConcreteProgram path, new dependencies, source-checkout edits,
  commit or Phase 5 implementation beyond injected print was added.

## Phase 5 implementation and handoff

Phase 5 lowers vector literals, push, array, size, indexed lenses, swaps and
slices directly into the independent TS runtime. `Vector<T>` owns mutable array
storage: indexed writes and push retain storage identity; `dup` recursively
copies buffers, and `array` copies its initial value per element. Element lenses
check bounds on acquisition and reread their current parent on every access,
matching the evaluator rather than retaining a stale buffer snapshot. Slices
copy their selected range into a view and restore it on finish; replacing or
resizing that view traps with `slice-integrity` in debug and release.

Debug fullness caches incomplete element indexes, so reading a full vector does
not scan its whole buffer on each indexed write. Same-identity writes refresh
containing lenses; this preserves empty-place detection through nested vectors
as well as tuple/record elements. Regression fixtures cover both an emptied
nested vector and its subsequent restoration. Runtime display, assertion
messages, structural equality, result encoding and affine disposal understand
vectors independently of tuples. The promoted record-spread corpus also revealed
a prior debug-only lowering gap: verified spreads can consume partially moved
records when they refill/remove those fields. Only spread moves allow this; the
completed record receives a debug fullness check.

`TsHost` now supports synchronous stdout, line input, byte-oriented key input,
seeded random and byte-file reads/writes. Missing services trap; callback failures
become the evaluator's checked `IoError` union with operation/resource details.
Domain failures (bounds, lengths, random bounds and invalid bytes) retain checked
union payloads in both Int modes. Installing a host resets random state.
`hosts/node.ts` implements raw byte input/output and files for Node/Bun;
`hosts/browser.ts` accepts synchronous input callbacks and optional virtual files,
copying bytes at its boundary. Node key input blocks until a byte/EOF and does
not implement a timeout; browser scheduling and asynchronous input remain Phase 9.
Core runtime imports no platform-specific modules. The test build runner now
captures exact stdout chunks and virtual file bytes alongside the result protocol.
Its virtual files use a null-prototype dictionary with own-property checks and
JSON-parsed initialization, preserving filenames such as `__proto__`,
`constructor` and `toString` without treating inherited names as existing files.

### Claims and remaining gaps

The Phase 5 manifest fully claims **29 vector samples, 3 vector failures and
23 runtime-import samples**. Both deferred Phase 4 names now pass: `a vector
capture shared by three calls` and `a lens over a vector is changed by its holder
and freed by its producer`. Phase 4 claims **349/349** names. Earlier manifests
claim Phase 1 **87/94**, Phase 2 **91/95**, and Phase 3 **225/228**. Their remaining
7/4/3 deferrals require explicit throw/DI or the channel wrapper, with current
rejection reasons preserved. No Phase 6 lowering is included.

### Vector scaling measurement

`bun test ./test/ts/measure-vectors.ts` compiles 12 generated indexed-write loops
in one strict batch and executes 24 Bun/Node combinations, validating final
values. Each measures a median of seven runs after three warmups for 10k, 20k
and 40k writes in both Int modes and debug/release. Raw observations are in
`ts-codegen-vector-measurements.json`. Timings are observations rather than test
thresholds; growing the buffer does not introduce a whole-buffer copy or scan
per write. Non-self recursion still retains JavaScript stack limits.

### Validation

- Phase 5: **4 tests, zero failures, 683 assertions**. The vector/native batch
  strictly checks **284 modules** and executes **568 Bun/Node runs**, covering all
  named gates plus equality/display diagnostics, byte round-trips, slices and
  checked failures in both Int/debug modes. Integrity fixtures add **16 modules /
  32 runs**; throwing-host fixtures add **28 modules / 56 runs**. Separate adapter
  tests execute the real Node host under both runtimes and check browser file-copy
  isolation. In total the generated Phase 5 checks cover **328 modules / 656 runs**.
- Expanded Phase 3: **450 named modules / 900 runs**, plus its existing 16-module /
  32-run deep-focus batch: **2 tests, 1,852 assertions**, passed after the record
  spread fix.
- Phase 4: **698 named modules / 1,396 runs**, plus its existing focused gate:
  **2 tests, 2,852 assertions**, passed. Phase 0–2 and Phase 5 together passed
  **20 tests, 2,543 assertions**. Across Phase 0–5 this is **24 tests, zero final
  failures, 7,247 assertions** in focused batches; Phase 5 was rerun after the
  record-spread fix.
- Indexed-write measurement validated all **24 results**; each generated module
  passed the strict checker. Measured 40k-write medians range from roughly
  **66–188 ms** across the runtime/Int/debug combinations, versus **17–49 ms**
  for 10k writes. These noisy observations support linear scaling and are not
  performance thresholds.
- Repository `tsc --noEmit`, oxfmt and `git diff --check` pass. No evaluator
  fallback, ConcreteProgram path, dependencies, commit, or Phase 6 implementation
  was added.

## Phase 6 implementation and handoff

Explicit `throw` now runs its verified unwind steps before raising `LaminarThrow`.
The existing invocation-only catch, partial catches/rethrows, borrowed focus
restoration, owned-lens ending and affine temporary disposal apply to explicit
language errors as well as native checked failures. A trap bypasses language
cleanup and handlers. A generated instrumentation witness raises from the actual
normal scoped cleanup to prove that the invocation catch does not finish it
again; checked errors cannot be declared by verified source cleanup itself. A
second instrumentation fixture turns a checked native failure into a genuine
`LaminarTrap`, confirming that pending cleanup and checked handlers are bypassed
in both integer/debug modes. Ordinary native arithmetic, bounds, assert and panic
failures keep their checked union payloads, matching the evaluator.

Dependency lowering implements `need`, `inject`, `supply` and erased `widen`.
The runtime copies dependency reads, snapshots the ambient map for supplied
functions, and restores ambient context in `finally`, including on traps and
host failures. Only normal completion or `LaminarThrow` disposes an injected
entry. Supplied affine wrappers share their underlying consumed state, while
copies rebuild independent captures and preserve the saved context. Generated
fixtures exercise all four call/dispose misuse combinations and context restoration
through both error classes. An escaping supplied closure snapshots vector entries;
mutating a copied dependency leaves its saved value intact, and disposal counts
match the evaluator.

Tail-position injection adds context/disposal continuations to the existing
iterative self-tail stack. A declaration's `finally` restores only ambient state;
it never runs language cleanup. Dedicated 30,000-iteration injection and checked
throw/borrowed-continuation witnesses run in both Int and debug modes against a
30-iteration evaluator oracle with the same fixed result, stdout and disposal
count. The current source grammar rejects injection in lens-valued blocks. An
independently verified generic-IR fixture covers that contract with a 20,000-step
injected lens-returning tail loop, both Int/debug modes, a 30-step evaluator
oracle, and an empty ambient context after final restoration. Existing deep
borrowed, nominal focus and owned-tail lens tests remain required. Recursion through a `try` handler
or another non-tail expression retains the documented JavaScript stack limit.

### Coverage and scope

`test/backend/di-samples.ts` now shares the unchanged execution fixtures with
`test/di.test.ts` and the TS gate. `phase6-coverage.json` inventories all 44
sample-array/single-sample exports, including every backend execution family,
full backend corpus, ABI migration fixture and entry-first mutual recursion.
It claims **1,665 named entries**; repeated source texts are executed once as
**935 distinct programs**. Its only 18 deferrals are all 15 task samples, two
DI channel/spawn samples and the channel-wrapper sample. Enumeration tests fail
on any new, missing or stale name. Unsupported task/channel/network services are
preflighted before type rendering and produce stable `unsupported-import`.

Earlier manifests now fully claim Phase 1 **94/94** and Phase 2 **95/95**;
Phase 3 claims **227/228**, deferring only the channel wrapper to Phase 9.
No earlier non-task deferral remains. No numeric-range exclusion is needed:
every claimed named corpus source passes in both default and exact Int modes.
Existing Phase 1 exact-only numeric and default `int-range` fixtures remain
explicit and separate.

`phase6-lm-coverage.json` additionally inventories the legacy `.lm` corpora:
all **63 checker-accepted bodies** run generated code; **19 rejected bodies**
and **17 rejected definitions** retain their exact frontend diagnostic codes.
These frontend rejections are recorded rather than presented as backend claims.
The differential harness compares the result protocol (including checked errors),
exact stdout, all virtual file bytes and affine disposal counts. Strict tsc runs
once per batch of at most 200 modules and retains artifacts on failure. Every
claimed generated module executes under both Bun and Node, in both Int modes.

### Validation

- Phase 6 named/corpus/legacy gates together with `test/di.test.ts` and
  `test/throws-execution.test.ts`: **212 passed, 108 existing optional native
  skips, zero failures**, 30 snapshots and 4,719 assertions. The subsequently
  added verified-IR injected lens-tail fixture separately passed with 10
  assertions and is included in the full regression.
- New generated Phase 6 gates cover **2,161 modules / 4,322 Bun/Node runs** in
  **16 strict tsc batches**: the 935-source corpus contributes 1,870 modules /
  3,740 runs in ten batches; 63 legacy bodies contribute 126 modules / 252 runs;
  named throw/DI and focused witnesses contribute 165 modules / 330 runs in five
  batches. Both Int modes run for every claimed language program; targeted
  continuation/trap witnesses also cover debug and release.
- Repository `tsc --noEmit`, oxfmt `--check` on the changed TS/manifest files,
  and `git diff --check` pass.
- Complete `bun test` regression: **5,217 passed, 569 existing optional skips,
  zero failures**, 61 snapshots and 45,759 assertions across 151 files in
  **629.34 seconds**. This includes all earlier phase gates and the complete
  final Phase 6 corpus rerun. No TS claimed gate was skipped.

The user committed Phase 6 as `e594e03` after the implementing agent reached its
usage limit. The regression process completed successfully; its final totals
were checked during this documentation handoff. No evaluator fallback,
ConcreteProgram path, dependencies, source-checkout edit or Phase 7
implementation was added. Stage 1 task/channel services remain
Phase 9; sockets remain out of scope under the plan's §9 contract.

## Phase 8 implementation and handoff

Phase 8 makes the generated module usable outside this repository.
`compileTs(program, { exports })` now emits a **library module**: it reaches only the
exported definitions and what they call, emits no `main`, exports nominal type aliases,
and wraps each definition in an ordinary TypeScript function. A generic definition with
no numeric dictionary stays generic (`export function id<T0>(a0: T0): T0`); a generic
definition that needs one must be instantiated with `typeArguments`, in the
definition's quantified order. The whole-program integer mode decides the public
representation. Each exported `Int` parameter is normalized at the boundary: default
mode calls `checkedInt` and traps `int-range` outside ±(2^53 − 1); exact mode wraps with
`BigInt.asIntN(64, …)`. The boundary rejects definitions that can throw, need
dependencies, expose a lens (including inside a returned function), or return a linear
closure; it also rejects unknown or duplicate exports, wrong type-argument counts, and
public names taken by `main`, `disposalCount`, or the inlined runtime.

`buildTsPackage` writes an npm package, emits `.js` and `.d.ts` with the pinned `tsc`,
symlinks the package into a consumer's `node_modules`, strictly type-checks the consumer
against the emitted declaration, and runs it under Bun and Node. The CLI accepts
`--target ts` for `emit` and `run` and `--ints default|exact`; `--target ts` bypasses
`detectTarget`, executes the generated module with the Node/Bun host, and prints the
result protocol (safe exact `Int`s as numbers). `test/backend/backends.ts` gains a
selectable `ts` backend that canonicalizes results, compares output and virtual files,
and supports trap expectations. `.github/workflows/backend.yml` gains a required
`typescript` job that runs `bun test test/ts`; no TS test skips for a missing toolchain.
`docs/ts-backend.md` is the public reference.

Phase 9 remains the only open corpus work: the 18 task/channel deferrals and the channel
wrapper are unchanged. Sockets remain out of scope.

### Validation

- `test/ts/phase8.test.ts`: **19 passed, zero failures, 32 assertions**. It covers the
  declaration/package consumer in default and exact modes under Bun and Node, the export
  rejection cases, CLI emit/run and `--ints` routing, and three shared-corpus executions.
- The package consumer imports through `package.json`/`.d.ts`, sees `number` versus
  `bigint` signatures, traps `int-range` on an unsafe default `Int`, and wraps an
  exact `Int` modulo 2^64.
- Full `test/ts` regression: **106 passed, zero failures, 12,014 assertions** across 10
  files in 385.19 seconds, including every earlier phase gate, the complete synchronous
  corpus, the legacy `.lm` batteries and the new Phase 8 tests.
- Repository `tsc --noEmit`, `oxfmt`, and `git diff --check` pass.
- Implementation was rebased from the initial `origin/main` base onto local `main`
  (`37a64a8`) to include the type-module, opaque-type, and reporting changes; conflicts
  in the refactored CI workflow, CLI, and shared backend helper were resolved.

## Phase 9 implementation and handoff

Suspending mode is selected automatically when a reachable instruction spawns a task or
calls `chanNew`, `chanSend`, `chanRecv`, or `sleep`; `compileTs(program, { suspending:
true })` forces it for a host that cannot block. In this mode every generated Laminar
function and lens `finish` is a generator, calls delegate through `rt.call`, and the
runtime provides `Channel`, `Run`/`Request`, `spawnTask`, `runProgram`, and
`scheduleProgram`. The scheduler copies the evaluator's cooperative order: ready tasks
run in arrival order, channels are unbuffered, sleeps advance simulated time only when
nothing is ready, tasks due together wake in sleep order, spawned tasks copy the ambient
dependency context (and the scheduler saves/restores it per task), and a fully blocked
program traps `deadlock` while the main task's return ends the program. Self tail calls
keep the iterative continuation inside generators, including deferred lens finishing.

`startProgram(host?)` is emitted for every program and yields the same `input`/`key`
host requests as the evaluator, so an embedding host can drive compiled output without
a synchronous stdin. `compileTsJavaScript` emits the same module without type syntax and
evaluates it against the runtime module; the web playground's **Compiled TypeScript**
run mode uses it, so the browser needs no TypeScript transpiler. Direct style remains
available with `{ suspending: false }` and still rejects task/channel services; sockets
remain unsupported.

The 18 task/channel inventory deferrals are retired: all 15 `taskSamples`, the two DI
channel/spawn samples and the Phase 3 channel-wrapper sample are claimed.
`phase6-coverage.json` and `phase3-coverage.ts` carry no deferred entries.

### Validation

- Full `bun test test/ts`: **112 passed, zero failures**, 12,240 assertions across 11
  files (434.21 seconds), including every earlier phase gate and the complete corpus,
  which now claims the task and channel-wrapper samples.
- `test/ts/phase9.test.ts`: **6 passed**; it runs all 15 task samples under Bun and Node
  in both integer and debug/release modes, a 30,000-step tail-recursive task against a
  30-step oracle, the channel wrapper, three deadlock programs, the `startProgram` host
  protocol, and the type-free JavaScript embedding.
- All 968 distinct sample sources parse as type-free JavaScript; the web production
  build succeeds with the compiled run mode.
- `test/di.test.ts`, `test/tasks.test.ts` and `test/runtime-imports.test.ts` pass; the
  two DI channel/spawn samples are no longer deferred. Repository `tsc --noEmit`,
  `oxfmt`, and `git diff --check` pass.
