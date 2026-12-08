# Plan: platforms phase 6 — richer domains, platform-author extensibility and distribution

Status: draft (2026-12-08); stage 0 done (2026-12-08, see [Stage 0 findings](#stage-0-findings));
stage 1 done (2026-12-08, see [Stage 1 findings](#stage-1-findings)); stage 2 done (2026-12-08,
see [Stage 2 findings](#stage-2-findings)). Implements
[phase 6 of the platforms plan](platforms-plan.md#phase-6-richer-domains-and-distribution).
Phases 1–5 are complete (the phase-5 `wasm-browser` CI job has not run yet; see
[phase 5](platforms-plan-phase5.md)). This file turns the parent's phase-6 paragraph and gate into
an implementation sequence and a set of example platforms that prove the system's flexibility.
Names, formats and file layouts below are proposals for this phase, not claims about the current
tree. Items marked **verify** were assumptions about existing code to be checked before the stage
that depends on them; stage 0 checked all of them (results are in the findings section at the end,
and the amended text below says where the findings changed the design).

## Goal and completion boundary

Phase 6 has three tracks.

- **A. Platform-author extensibility.** Demonstrate that a platform author can add a host
  operation through declarations and adapter implementations without a compiler builtin, and
  document exactly where compiler work begins (new data shapes, new instruction semantics).
- **B. Richer domains.** Longer-lived resources, host-owned handles lent to repeated entries,
  request handlers, model/update loops and asynchronous or concurrent callbacks — each only after
  its ownership and lifecycle rules are written down and tested.
- **C. Distribution.** Pinned remote platform/library bundles, content hashes, a lockfile and
  dependency resolution, without changing the semantic platform contract.

The tracks are proven by example platforms (below). The parent's gate is met when:

1. a platform author adds a host operation with `src/` unchanged, enforced by a CI check;
2. both documented boundaries (declarations versus compiler work) appear in a platform-author guide;
3. at least one platform exercises each of: dependent long-lived resources, repeated entry with a
   host-owned handle, and a single-backend platform with a clear rejection of other backends;
4. a pinned remote bundle builds reproducibly from a lockfile and fails clearly on hash mismatch.

(Stage 0 changed the plan's shape in four places: the `sqlite` Go adapter is conditional on a
vendoring measurement, stage 4 needs two compiler changes beyond borrowed wrapper parameters, `tea-ui`
uses serialized snapshots, and stage 8 needs path-independent build keys. See the findings.)

Not in this phase unless a stage below says so: allocator or scheduler extensions (consider only
with a measured domain use case), browser adapters for new platforms, general foreign-retained
closures, a registry, arbitrary build scripts, and composing several selected platforms in one
application (the parent rejects that design).

## What exists now (verified in stage 0)

| Piece | State | Phase-6 consequence |
| --- | --- | --- |
| `type resource` | Linear opaque nominal; owned `mut R` and borrowed `~R` parameters in hosted signatures; resources only at the top level of a hosted signature | Enough for `sqlite` (`Db`, `Stmt`); host-owned lending needs track-B work. |
| Handles | `uint64` scalar | Host adapters can add generation checks without compiler support. |
| Wire subset | unit, bool, U8/U32/Int/U64, Float, String, `Vector(U8)`, closed records | New data shapes (lists of records, payload unions) are compiler work and are explicitly avoided or documented. |
| Entry policy | `single` or `repeatable`; exported wrappers cannot take resources | Host-owned lending (stage 4) lifts the second restriction, borrowed only. |
| Concurrency | One entry at a time; main-task completion ends the run; no host re-entry | Needs a written contract before `go-http` concurrency or `worker-queue`. |
| Profiles | `c-native`, `go-native`, `ts-node` advertised; `ts-browser`, `wasm-browser` exist (CI pending); `emscripten-node` not advertised | No new profile is required for the examples below. |
| Package model | Local packages with identity, exposure and authority checks; no remote fetching | Track C adds fetching as a caller-side shim; the compiler core stays I/O-free. |

## Example platforms

Each platform is a plain package under `examples/platforms/`, built through the production
resolver/assembler. Ordering is in [Stages](#stages); this table says what each one proves.

| # | Platform | Backends | Proves | Compiler work expected |
| --- | --- | --- | --- | --- |
| 1 | `author-walkthrough` (`clock`/`env`/`random`-style) | C, Go, ts-node | A new host operation added by declarations and adapters alone; where the declaration boundary ends | None (CI-enforced) |
| 2 | `restricted` (read-only filesystem and stdout) with a hostile-library fixture | C, Go, ts-node | Aliases, dependencies and first-class values cannot recover ambient authority | None |
| 3 | `sqlite` | C, Go, ts-node | Dependent long-lived resources, transaction cleanup, checked versus unexpected errors, dishonest-host detection | None for the platform; stage 4 for host-owned lending |
| 4 | `sqlite-repl` (a product of #3) | Go, ts-node (C optional) | A host-owned long-lived handle lent to repeated sequential entries | Yes: borrowed resource parameters on exported wrappers |
| 5 | `go-http` | Go only | Request-handler contract, repeated entry, then concurrent entries; single-backend specialization with a clear rejection diagnostic | Concurrency contract; possibly per-entry task isolation |
| 6 | `tea-ui` (model/update/view) | ts-browser plus a terminal host | Application-supplied `Model`/`Msg`, a host-held model across calls, schema-derived save/restore | Possibly longer-lived model handles |
| 7 | `worker-queue` | Go, ts-node | Host-triggered async callbacks, shutdown with outstanding tasks, cancellation policy | Async lifecycle contract |
| 8 | Cross-platform libraries | C, Go, ts-node | A callback-based pure library works on every platform; a platform-importing library is rejected under another platform identity | None expected |
| 9 | Remote bundle and diamond dependency (track C) | n/a | Fetch, verify, lock, cache, offline rebuild, package identity under shared dependencies | Caller-side resolver, lockfile format |

## Settled decisions

### 1. The extensibility gate is a CI check, not a claim

The author-walkthrough platform is built and extended in steps. Each step records a diff, and CI
asserts the diff touches nothing under `src/` for steps that claim declarations-only. The final
walkthrough step deliberately needs a new data shape (for example a payload union) and documents
that this is where compiler-supported marshalling starts. Those two documented halves are the
platform-author guide's backbone.

### 2. Resources cross the boundary as scalars and handles

Where a domain's natural data does not fit the wire subset, mirror the domain's own handle API
instead of widening the wire format. `sqlite` is the model: typed bind and column calls on a `Stmt`
handle instead of a `Vector(Row)` transport. Widening the wire format is allowed only as a
separately justified compiler change inside a stage that says so.

### 3. Dependent lifetimes are host-enforced and tested

Laminar resources have no parent relation and this phase does not add one. Platform contracts
state which lifetime rules hosts must enforce (generation-tagged handle tables, misuse reported as
checked errors, leaks reported at shutdown), and dishonest-host fixtures protect them. Hosts are
trusted foreign code; handle checks catch mistakes and are not a sandbox.

### 4. Borrowed-only lending to repeated entries

The first re-entry feature is narrow: an exported wrapper may take a resource only as a borrowed
handle for the duration of one call. Ownership never transfers in, so nothing can store or release
it, and a stale handle is a checked misuse. Retained borrows, resources in records and results,
and overlapping entries stay rejected until the concurrency contract exists.

### 5. Concurrency and async callbacks need a written contract first

Before `go-http` concurrency or `worker-queue`, a design note decides: whether each host callback
runs on a fresh task or an isolated runtime instance; how the scheduler interacts with
host-driven wakeups; what happens to outstanding tasks on shutdown and cancellation; and whether
dependency contexts and lens restoration are per-entry. The first slice of each platform is
sequential so the stages are not blocked on this note.

### 6. Errors: expected versus unexpected

Expected host failures become checked errors with a stable case plus a normalized message prefix
(drivers differ in wording; tests compare cases and prefixes). Misuse of a released handle is a
checked `Misuse` where an error channel exists, otherwise a distinct host failure. Unexpected
failures (out of memory, corruption, a host bug) are uncatchable in Laminar and reported by the
driver with the existing unexpected-failure exit code. This is a documented conformance rule for
every phase-6 platform.

### 7. Distribution is a caller-side shim

The compiler core stays free of filesystem and network access. A resolver supplies resolved,
hash-verified package data and records a lockfile; the existing package-identity rules apply to the
resolved content. Platform identity in a package is its content hash plus its declared id, never
an extracted cache path.

## The `sqlite` platform (design)

### Contract

```text
platform "local:sqlite"
requires {
    main :: (~Db) ={Db.Error, Sql.Read, Sql.Write}> ()     // exact row syntax per the effects plan
}
exposes [Db, Stmt, Value, Sql]
```

The CLI driver opens the database named by its first argument (`:memory:` by default), lends it to
`main` as `~Db`, closes it afterwards and reports a checked error with exit code 65 (unexpected
failure keeps 70). A `Console` module is copied from `portable-cli` for output (verified: it works unchanged
under the new platform identity; finding V8). The application must restate this `main` signature
(finding F4), and the driver, not the application, owns the `Db`.

### Hosted operations (about 20, all within the wire subset)

Amended by stage 0 (V1, V4, V7, F2): `Db` and `Stmt` are declared in separate modules, each
publishing the resource named like it (`Stmt.lm` imports `Db`), so `prepare` is declared in `Stmt`
(`Stmt.prepare(~db, sql)`); `close` always releases; `Db.Error` gains `Range(String)` for the
ts-node narrowing; the public statement API is callback-scoped (`withStatement`). The sketch below
is otherwise unchanged.

```text
type resource Db
type resource Stmt

impl Db {
    type Error = [Syntax(String), Constraint(String), Busy, Misuse(String), Io(String)]
    hosted open    :: (String)        ={Error, !Sql.Open}> mut Db
    hosted close   :: (mut Db)        ={Error, !Sql.Open}> ()
    hosted prepare :: (~Db, String)   ={Error, !Sql.Read}> mut Stmt
    hosted exec    :: (~Db, String)   ={Error, !Sql.Write}> ()
    hosted changes :: (~Db)           ={!Sql.Read}> Int
    hosted lastInsertId :: (~Db)      ={!Sql.Read}> Int
}

impl Stmt {
    hosted bindNull/Int/Float/Text/Blob :: (~Stmt, Int, <value>) ={Db.Error, !Sql.Read}> ()
    hosted step        :: (~Stmt)       ={Db.Error, !Sql.Write}> Bool   // true = row available
    hosted columnCount :: (~Stmt)       ={!Sql.Read}> Int
    hosted columnType  :: (~Stmt, Int)  ={!Sql.Read}> Int
    hosted columnInt/Float/Text/Blob :: (~Stmt, Int) ={!Sql.Read}> <value>
    hosted reset       :: (~Stmt)       ={!Sql.Read}> ()
    hosted finalize    :: (mut Stmt)    => ()
}
```

`Value`, `Row`, `Db.query`, `queryOne`, `execParams` and `transaction` are ordinary Laminar
functions in public modules built on these. Effects `Sql.Open`, `Sql.Read`, `Sql.Write` are
platform-scoped identities; read versus write is by operation, not SQL text, and `step` is
conservatively `Write`. A read-only tier (`openReadOnly` with a restricted effect set) is an open
question below.

### Lifetime and error rules

- `Db.close` is consuming, so the program cannot keep the handle after a failure (finding V4).
  Amended rule: `close` always releases the `Db`, finalizing any statement still live host-side,
  and *then* reports `Misuse("statements outstanding: n")` as an informational checked error.
  Well-typed programs cannot reach it (statements are scoped and finalized first); it exists for
  host-side statements and dishonest hosts. A host that keeps the `Db` open after reporting it
  leaks, which its shutdown report shows.
- Use after release, or of a `Stmt` after its `Db` closed, is a host-detected misuse.
- At shutdown any live resource is reported by the host as a leak (stderr and a nonzero exit in a
  test mode).

### Transactions

```text
impl Db {
    // Amended by stage 0 (finding V5): errors and effects are separate rows, and the callback
    // repeats the closed prefix so a body may itself throw `Db.Error`.
    transaction :: (~Db, (~Db) ={Db.Error, [...x], !e}> a) ={Db.Error, [...x], ![Sql.Write, ...e]}> a
}
```

`BEGIN`, run `body`, `COMMIT` on success, `ROLLBACK` on any checked error then re-raise; nested
transactions use savepoints named by depth; a failing `ROLLBACK` must not mask the original error.
Verified (V5, V6): the row can be abstracted over a callback, and checked runtime errors
(including division by zero and `panic`) run the same cleanup as `throw`. Only a deferred type
error, a host failure and a host exception are uncatchable; they run no cleanup, so the contract
states that such a trap abandons the transaction and the host rolls back on close.

### Adapters

| Profile | Implementation | Notes |
| --- | --- | --- |
| `c-native` | SQLite amalgamation vendored under `host/c/vendor/` | Pinned; no system library dependency. |
| `go-native` | `modernc.org/sqlite` (pure Go, no cgo) | Pinned in `go.mod`/`go.sum`. |
| `ts-node` | Node's built-in `node:sqlite` | Declares a minimum Node version and fails early otherwise; fall back to a pinned `better-sqlite3` only if unusable in CI. |

Pin one SQLite version family. Explicit conformance rules for: 64-bit integers on Node (BigInt
reads), float comparison numerically, `typeof` of unconstrained columns, non-ASCII collation and
error-code mapping. An adapter that cannot meet a rule narrows what is advertised rather than
diverging.

### Proof applications

1. `notes`: migration, insert/update/delete, parameters, Unicode and blobs, nulls, 64-bit extremes.
2. `bank`: transfers in `transaction`, a `CHECK (balance >= 0)` rollback reporting `Constraint`,
   nested savepoints, abort inside a transaction.
3. `leaky`: malformed variants the type checker must reject (double release, escaping a borrowed
   `~Db`, storing a `Stmt` in a record).
4. `report`: aggregates and 100k-row results to check per-row cost and that values are copied.

## Stages

Each stage names its gate. Stages 1–3 and 5 are intended to leave `src/` untouched. CI does not
diff `src/` (stage 4 legitimately changes it); it builds the extensibility steps with the compiler
from the commit that opened phase 6 (see [Stage 1 findings](#stage-1-findings)).

### Stage 0 — verification spike and design notes

Check every **verify** item here and in the phase-5 limits table with throwaway fixtures through
the production platform API: two resource types in one platform; `~Db` → `mut Stmt`; multi-case
string-payload error transport on C, Go and TS; a consuming `close` that can fail; callback-abstracted
effect rows; trap cleanup; 64-bit transport on ts-node; `Console` reuse. Write the design notes
that stages 4 and 6–7 depend on: borrowed lending (decision 4) and the concurrency contract
(decision 5).

Gate: findings appended to this file. A failed item is either worked around in the platform design
or moved to the stage that owns the compiler change, with a stated reason. No stage starts with an
unresolved **verify**.

Status: done (2026-12-08). Fixture: `test/platforms/phase6-stage0.test.ts` with the platform and
applications under `test/platforms/phase6-stage0/`. Design notes:
[borrowed lending](platforms-phase6-borrowed-lending.md) and
[the concurrency contract](platforms-phase6-concurrency-contract.md).

### Stage 1 — author walkthrough and extensibility CI check

Build `author-walkthrough` with C, Go and ts-node adapters. Step 1 adds a scalar operation;
step 2 adds an operation with a checked error and a string result; step 3 attempts a payload union
and records, with diagnostics, exactly why it needs compiler work. Add the CI check asserting
steps 1–2 leave `src/` untouched. Start the platform-author guide from this material.

Gate: parent decision-6 gate part one is met, with the second half documented.

Status: done (2026-12-08). Platform: `examples/platforms/author-walkthrough` (`step0` to `step3`,
each a complete platform with C, Go and ts-node adapters; applications in `apps/`). CI check:
`test/platforms/phase6-extensibility.test.ts`, job `platform-extensibility` in
`.github/workflows/backend.yml`. Guide: [platform-author-guide.md](../platform-author-guide.md). The
"commit comparison" is implemented as a stronger check than diffing `src/`: steps 1 and 2 are built
and run with the compiler extracted from the opening commit (details in the findings). `src/` was
not modified.

### Stage 2 — restricted platform and authority tests

Build `restricted` and a hostile-library fixture that tries ambient authority through aliases,
re-exports, first-class values, dependencies and `needs`/`inject`. Also cover the cross-platform
library cases (#8): callback-based library works under three platforms; a platform-importing
library is rejected under a different platform identity with a source-linked diagnostic.

Gate: every escape attempt is rejected at checking time with a diagnostic naming the boundary
violated; no host toolchain is needed for these tests.

Status: done (2026-12-08). Platform, fixtures and Readme: `examples/platforms/restricted`
(`platform/`, `apps/`, `hostile/`, `cross/`). Tests: `test/platforms/phase6-restricted.test.ts`
(44 tests, about 9 s), run by the `platform-extensibility` CI job. See
[Stage 2 findings](#stage-2-findings). `src/` was not modified; one compiler-side gap (diagnostic
positions in the linked application root) is recorded there rather than fixed.

### Stage 3 — `sqlite` platform (stages 3a–3c)

- **3a. Contract and C adapter.** Platform modules, `entry.lm`, `platform.json`, vendored
  amalgamation, handle table with generations, normalized errors, leak reporting; `notes` runs in
  ordinary and optimized builds.
- **3b. Go and ts-node adapters and conformance corpus.** Corpus modeled on
  `test/platforms/image-draw-corpus.ts`; dishonest-host fixtures per adapter (forgot-release,
  double release, retained borrow used after return, close with live statements); `leaky`
  type-check negative tests.
- **3c. Transactions and the host-operation extensibility proof.** `transaction`, savepoints and
  effect propagation; `bank`; cache and artifact tests (host-code and platform-module changes
  invalidate builds; vendored sources appear in the inventory). Add one operation afterward
  (`Db.busyTimeout`) with declarations and three adapter edits only, asserting `src/` unchanged.
  Stretch: `Db.queryAs(~db, sql, params, Schema(t))` if schema row-decoding already works from
  platform code; otherwise defer.

Gate: identical results on all advertised adapters, ordinary and optimized, deferred and strict;
every dishonest-host case reported as documented misuse or leak and never a crash; adding the Go
adapter required no change to the C adapter or contract.

### Stage 4 — host-owned handle and repeated entry (`sqlite-repl`)

The first compiler-touching stage. Per decision 4: borrowed resource parameters on exported
wrappers; generated host-facing `open`/`close` bindings so the host owns lifetime; `repeatable`
entry policy; generation-checked stale-handle detection. Product: the host opens a file database
once and calls `handle(~db, request: String): String` repeatedly.

Gate: repeated sequential entries against one open database on every adapter, state persisting
between calls, failing entries rolling back without poisoning later ones, stale and closed handles
detected, overlapping entries rejected with a documented error.

### Stage 5 — `go-http` (sequential)

Request and response as closed records; `handle: (Request) ={...}> Response` required from the
application; Go-only adapter using `net/http` that calls the exported wrapper once per request
under a single lock (sequential). `--target native` is rejected before any tool probing with the
adapter list (verified in stage 0, finding V13); stage 5 only improves the wording.

Gate: end-to-end tests through a real listener on an ephemeral port; request body and header
Unicode and bytes; checked-error mapping to HTTP status; unexpected failure maps to 500 and does
not poison later requests.

### Stage 6 — `tea-ui`

Application supplies `Model`, `Msg` (with `derive schema` where serialization is wanted) and
`init`/`update`/`view`; the host holds the current model across calls using the stage 4 lending
mechanism or a serialized snapshot, whichever stage 0 decides. Two hosts: ts-browser (DOM-free
renderer test harness in CI, DOM mounting type-checked) and a terminal host.

Gate: identical model/message traces on both hosts for a shared corpus; schema-derived
save/restore round-trips; changing `Model` invalidates generated codecs.

### Stage 7 — concurrency and async callbacks

Needs the written contract from stage 0. Add concurrent entries to `go-http` and build
`worker-queue` (timers, queue messages, signals).

Gate: shutdown with outstanding tasks, cancellation and re-entry during suspension have documented
and tested behavior; no host retains a borrow; failure cleanup holds under concurrency;
unsupported overlap still fails with the documented error on adapters that do not opt in.

### Stage 8 — distribution (can run in parallel with stages 3–7)

- **8a. Bundle format and local fetch shim.** A content-hashed bundle archive; a caller-side
  resolver supplying package data to the existing loader; lockfile with id, version, hash, and
  dependency edges.
- **8b. Verification and cache integration.** Hash mismatch, tampered archive, missing lock entry
  and offline rebuild; cache keys include the content hash; extraction path never leaks into
  identity.
- **8c. Diamond dependencies.** Two libraries sharing a dependency by the same hash unify nominal
  identity; different hashes stay distinct types with a clear diagnostic. A local static HTTP
  server serves bundles in tests, so CI needs no external network.

Gate: a pinned remote platform bundle builds reproducibly from the lockfile on all supported
adapters; changing one byte of the bundle fails before checking; no compiler-core module gains
filesystem or network access.

## Cross-cutting acceptance

- Portable checks need no foreign toolchain; adapter builds are separate stages in CI. No test
  depends on a system library such as `libsqlite3`.
- Tests are targeted bun suites (for example `test/platforms/phase6-*.test.ts`).
- Anything CI does not exercise is not advertised. Unsupported combinations fail before target
  resolution with the documented list.
- Deferred type errors stay available in ordinary and optimized builds on every phase-6 adapter;
  the same cases fail under `--type-errors strict`.
- Every platform's Readme states its trust model: hosts are trusted foreign code, handle checks
  are not a sandbox.

## Open questions

1. ~~Can a consuming resource operation fail without losing its handle?~~ No: the handle is
   consumed either way; `close` releases regardless (stage 0, V4).
2. Read-only versus read-write at the contract level, with restricted effects, for `sqlite`.
3. ~~Whether concurrent entries run on a fresh task or an isolated runtime instance (decision 5).~~
   An isolated instance per concurrent entry (stage 0; see the
   [concurrency contract](platforms-phase6-concurrency-contract.md)).
4. ~~Whether `tea-ui` keeps the model as a host-held handle or a serialized snapshot.~~ A
   serialized snapshot (stage 0; see the [borrowed-lending note](platforms-phase6-borrowed-lending.md)).
5. Statement caching in `sqlite`: none, or an explicit reuse API (measure with `report`).
6. Lockfile granularity: per application or per platform, and how to represent platform-specific
   library dependencies pinned to a selected platform identity.

## Deferred

- Allocator and scheduler extensions; need a measured domain use case.
- User-defined SQL functions, collations and hooks (foreign-retained closures).
- Browser adapters for `sqlite`, `go-http` or `worker-queue`.
- Typed `Vector(Row)` transport and blob streaming.
- A registry, semantic-version resolution and prebuilt foreign objects.

## Stage 0 findings

Method. A throwaway platform `local:spike` (a fake database that models only lifetimes:
generation-tagged handles, two resource types, five-case checked errors with string payloads, a
host leak report) was built through the production resolver, checker, boundary and assembler with a
C, Go and ts-node adapter, and driven by applications through `laminar run` and the same API the
phase-5 tests use. The durable part is committed as targeted tests:
`test/platforms/phase6-stage0.test.ts` (42 tests, about 30 s with all three toolchains; execution
cases skip per missing toolchain) and its fixture. Pre-existing facts were re-run rather than
trusted: `phase5-resources`, `boundary/resources`, `boundary/conformance`, `runtime-services` and
`phase4` all pass. Not run here: any CI-only job (the `wasm-browser` job is still pending from phase
5) and anything needing network (see V12 and F7).

### Verify items

| # | Item | Result | Resolution |
| --- | --- | --- | --- |
| V1 | Two resource types in one platform | **Pass, with a constraint.** A module may publish only the resource named like itself; a second `type resource` in `Db.lm` used in a public signature is `private-type-leak`. | `Db` and `Stmt` live in separate modules (`Stmt.lm` imports `Db`). Operations that mention both types live in the later module (`Stmt.prepare`, not `Db.prepare`). Ordinary functions that mention both types live in a third module (`Query`), which imports both. |
| V2 | `~Db` to `mut Stmt` | **Pass** on C, Go and ts-node. | None. |
| V3 | Multi-case string-payload error on C, Go, TS | **Pass.** `Busy`, `Constraint(String)`, `Io(String)`, `Misuse(String)`, `Syntax(String)` round-trip with identical results. Case discriminators are alphabetical by case name (C `tag`, Go `Case` plus `C2V0`...). Record, `Int` and multi-field error payloads also pass. | None. |
| V4 | A consuming `close` that can fail | **Pass, but the handle is lost.** `Db.close(d)` in a `try` compiles and a `Misuse` is catchable, but the argument is consumed whether or not the host fails; the program cannot retry. Calling it in a lens cleanup is `throw-in-cleanup` unless wrapped in an inner `try`. | Rule amended (see the Lifetime section): `close` always releases and the error is informational. Open question 1 closed. |
| V5 | Callback-abstracted effect rows | **Pass, with different spelling.** The sketched `={Db.Error, e, !Sql.Write}>` is rejected. The working form separates errors and effects and repeats the closed prefix on the callback: `(~Db, (~Db) ={Db.Error, [...x], !e}> a) ={Db.Error, [...x], ![Sql.Write, ...e]}> a`. Identical behavior on all three adapters: success, a thrown `Constraint` rolls back and is rethrown, a failing `ROLLBACK` does not mask the original, a division by zero inside the body rolls back and is catchable. | Transactions section amended. A lone `={e}>` links needs and errors together and cannot be combined with a closed list; an alias cannot appear inside `[...]`. |
| V6 | Trap cleanup | **Pass.** Checked runtime errors (`DivisionByZero`, `Panic`) run `catch` and lens cleanups like `throw`. Uncatchable and cleanup-free: a deferred type error (`--type-errors defer`), a host `Fatal` status, and a host exception (ts-node `TypeError`). All end as exit 70 with the host's leak report showing the live handles. | Contract states: a trap abandons the transaction and the host rolls back on close. Hosts must report or reclaim live handles on a fatal exit. |
| V7 | 64-bit transport on ts-node | **Fail (narrowed).** `Int` on ts-node is a JS number limited to the safe range; platform TS builds always use the default integer mode (`--ints exact` is not available to platforms). A literal above 2^53 is a compile error (`int-range`); a host that returns a `bigint` for an `Int` makes the first arithmetic throw (`Cannot mix BigInt`), an unexpected failure. `U64` parameters arrive as `bigint`; `Int` arguments as `number` (or as the same `bigint` if it came from the host). C and Go are exact (extremes `+/-9223372036854775807` verified). | Moved to stage 3a/3b as a conformance rule, not compiler work: the ts-node adapter returns `Int` only within the safe range and reports a checked `Range(String)` error (a sixth `Db.Error` case) otherwise; the corpus carries 64-bit extremes as text (`columnText`/`bindText`, and `Schema.Input.IInteger` keeps exact text) and as `Int` on C and Go only. A platform-selectable exact-int mode is a separate compiler item, deferred (it would make every runtime `Int` a `bigint`). |
| V8 | `Console` reuse | **Pass.** `Console.lm` is copied byte-identically from `portable-cli`; effect and error identities are scoped to the declaring platform (`!Console.Stdout`, `Console.OutputError`) and the application imports it as `pf.Console`. Same output on all three adapters. | None. |
| V9 | Wire subset (phase-5 limit) | **Confirmed.** Accepted: unit, bool, `U8`/`U32`/`Int`/`U64`, `Float`, `String`, `Vector(U8)`, closed records, up to any number of top-level resources. Rejected with `boundary/unsupported-collection` (`Vector` of non-`U8`), `boundary/unsupported-nominal` (`List`, `Option`), `boundary/unsupported-tuple`, `boundary/unsupported-type` (payload unions), `boundary/unresolved-parameter` (callbacks). Resources in records or `Option` fail earlier as `linear-plain`; in error payloads `boundary/resource-placement`; a borrowed result `boundary/lens`. Identical on all three profiles. Boundary diagnostics carry the platform definition id, not a source span. | `sqlite` keeps typed column calls (no `Vector(Row)`/`Option`): null is a separate `columnType`. Widening stays out of this phase. |
| V10 | Entry policy | **Confirmed, with two extra facts.** `single` is declared by the profile (only browser profiles are `repeatable`); a second entry on a finished C instance is `LifecycleError`. An exported wrapper with a `~Db` parameter is `boundary/lens` on all three profiles. ts-node additionally rejects any thrown error in an exported wrapper (`ts-export`), while C and Go can carry declared errors. | Stage 4 needs per-product `repeatable` for native and node (see "Decisions affecting later stages"); wrappers must catch every checked error and return data. |
| V11 | Concurrency | **Confirmed and refined.** Native profiles are synchronous (`boundary/suspending` for tasks). One entry at a time; overlapping, re-entrant and destroy-while-running are `LifecycleError` on C and Go (a Go race of eight entries gives one `Ok`, seven errors). **ts-node has no guard**: a hosted operation re-entering `platformRun` recursed until the host table filled. Instances are independent: two C instances in one process and eight Go instances in goroutines each ran the program to completion. | The concurrency contract (isolated instances) is written; the ts-node guard is a stage 4 item. |
| V12 | Package model; no remote fetching | **Confirmed.** The compiler core has no network code. Package identity in generated code uses the declared id (not the path): bindings were byte-identical for the same sources in two different roots. **But** the same sources in two roots gave different `abiFingerprint` and `loweringFingerprint` and a different declaration order in generated C, so build keys depend on the root path (consistent with the phase-5 note that generated output embeds source locations). | Stage 8b must either mount a bundle at a path derived from its content hash and make the build key independent of the cache location, or the compiler must make keys path-independent. Decide in 8a; do not claim reproducibility across machines before a test shows equal keys at two roots. |
| V13 | Single-backend rejection (stage 5's "verify") | **Pass.** A platform with only a Go adapter, built with `--target native`, `ts`, `wasm32` or `ts-browser`, fails with `platform/unsupported-adapter` listing `local:spike/go-native (go-native)`, with the toolchain resolver never called (also with an empty `PATH`). The span is the manifest start. | Stage 5 may reword it as "supports only go-native; requested native" and point at the adapter list. |
| V14 | Profiles and distribution rows | Not re-exercised: `ts-browser` and `wasm-browser` exist and `emscripten-node` is unadvertised (phase 4 and 5 tests pass); `wasm-browser` CI remains pending. | None for this phase. |

### Findings that change the design

- **F1. An owned resource cannot be live across a throwing call unless a `catch` consumes it.**
  `linear-live-at-throw` rejects `let mut s = Stmt.prepare(...)` followed by any call that can
  throw, and the same for an owned `Db`. Two scopes work. (a) A lens producer (`fn statement(~db, sql)
  ~{ lens s <- Stmt.prepare(~db, sql); Stmt.finalize(s); () }`): its cleanup runs on every checked
  exit but cannot throw (inner `try` allowed). (b) A callback scope that finalizes in `catch`:
  `withStatement(~db, sql, body: (~Db, ~Stmt) ...)` with `try { body(~db, ~s); finalize } catch {
  err -> { finalize(s); throw err } }`. Both are checked.
- **F2. Prefer (b).** A lens-producer statement *exclusively borrows* the `Db` for its lifetime
  (`use-while-borrowed`): no `exec` and no second statement while it is open. The callback form
  receives `~Db` and `~Stmt` together, so `exec` inside and nested statements work (verified, `live=2`).
  `sqlite`'s public statement API is callback-scoped; lens producers are used only for a resource
  that needs no further access to its parent (the driver's session if it ever helps).
- **F3. Closures cannot capture a borrowed lens (`borrowed-capture`).** An inner callback cannot see
  an outer `~Stmt`; helpers that need two live statements take both as parameters
  (`withStatements(~db, sqlA, sqlB, body: (~Db, ~Stmt, ~Stmt) ...)`).
- **F4. A lens-taking `main` must match the contract's thrown-error row exactly; effects may be a
  subset.** Passing a function with a smaller throws row where the callback has a `~` parameter is
  `throws-mismatch` (a plain callback accepts a subset). The required `main` is therefore always
  written with the full signature by the application (`main :: (~Db) ={Db.Error, Console.OutputError, ...}> ()`),
  including an `import` for every module whose effect appears in it (otherwise `unknown-effect`).
  The `sqlite` Readme carries the template. `image-draw` avoided this because its `main` throws
  nothing. Making the driver's entry parameter row-polymorphic did not help: the contract's own "required main interface" check applies the same exact-row rule.
- **F5. A ts-node adapter symbol missing from the host module is not caught at build time**
  (`f is not a function` at the first call), while C and Go fail to compile. Stage 3b's conformance
  test must enumerate every manifest operation against the TypeScript host exports.
- **F6. Wrapper errors.** See V10: lent-handle and request wrappers return data on all adapters.
- **F7. The Go adapter cannot just import `modernc.org/sqlite`.** Go assembly forces `GOPROXY=off`,
  `GOSUMDB=off`, `CGO_ENABLED=0` and `-mod=readonly` or `-mod=vendor`, and requires a `go.sum` (empty
  is fine). The dependency therefore has to be **vendored** into the module. The local module cache
  shows `modernc.org/sqlite@v1.38.2` with 23 per-platform files of roughly 9-10 MB each (236 MB total)
  plus `modernc.org/libc` (94 MB) and `golang.org/x/sys`, `x/exp` and others; `go mod vendor` keeps every
  platform's files. The network was unavailable here, so the real vendored size is unmeasured.
  Stage 3b starts with a measurement. Decision rule: prune to the advertised `GOOS/GOARCH` pairs and
  keep the Go adapter only if the vendored tree is acceptable (suggested bound: 40 MB committed);
  otherwise the Go adapter is dropped from `sqlite`, the platform advertises C and ts-node, and the
  stage 3 gate's "adding the Go adapter" clause moves to `go-http`. This does not block stage 3a.
- **F8. `node:sqlite` is usable.** Node 24 (the CI version) provides it with `setReadBigInts`,
  `Uint8Array` blobs and Unicode text, SQLite 3.51.2, and prints an `ExperimentalWarning` on stderr
  (the host must suppress it with `--disable-warning=ExperimentalWarning` or a `warning` listener so
  stderr stays comparable). The embedded SQLite version cannot be pinned, so the cross-adapter
  corpus must avoid version-sensitive behavior (error message wording, planner output) and compare
  cases and normalized prefixes only. The better-sqlite3 fallback stays unneeded for now.
- **F9. Per-row cost is not a risk.** One million `echoInt` and 300 000 `echoText` hosted calls ran
  in 0.08 s of user time on C, 0.04 s on Go and 0.68 s on ts-node (including Node start-up), so 100k-row
  results are cheap; statement caching is not needed for performance. Open question 5 resolves to
  "none; explicit `reset` reuse only".
- **F10. `queryAs` looks feasible.** Platform code can call `Schema.decode(schema, Schema.Input.IRecord(...))`
  generically over `Schema(t)` (`image-draw`'s `Cli.lm` does exactly this), and `IInteger` carries
  exact text. Stage 3c keeps it as a stretch; not exercised here.
- **F11. Leak reporting convention.** The fixture hosts print `leaks: db=N stmt=M` to stderr and exit
  71 when a completed run leaves handles live, 70 on a fatal outcome (also reporting them), matching
  `image-draw`. Stage 3 adopts this as the conformance convention.
- **F12. Leaky-variant tests are checker tests.** Double finalize (`use-after-move`), leak
  (`linear-unconsumed`), a held statement across a throw (`linear-live-at-throw`), closing a borrowed
  `Db` (`unrestored-lens`), `dup(~db)` (`dup-linear`) and capturing a borrow (`borrowed-capture`) are all
  rejected. A statement stored in a `mut` record is accepted but must still be consumed (a leak is
  `linear-unconsumed`), so the plan's "storing a `Stmt` in a record" negative case becomes "...and
  leaking it". The dishonest-host cases are therefore pure host tests.

### Decisions affecting later stages

- **Stage 3a/3b.** Module layout `Sql`, `Db`, `Stmt`, `Query` (V1). Callback-scoped statements (F1,
  F2). `close` always releases (V4). ts-node `Range(String)` plus text transport for 64-bit values
  (V7). Go adapter conditional on the vendoring measurement (F7). Per-adapter conformance test for
  manifest symbols (F5). Hosted-call cost needs no cache (F9).
- **Stage 3c.** `transaction` signature as amended; trap behavior documented (V5, V6).
- **Stage 4 (compiler-touching).** Beyond borrowed wrapper parameters: (1) `repeatable` for
  `embedded` native and node products via an adapter field validated against the profile, since the
  policy is profile-only today; (2) a ts-node re-entry guard so all adapters return `LifecycleError`;
  (3) wrappers return data on all adapters (V10). Generated host-facing open/close bindings are
  dropped: the host owns those in its own code. Details in the
  [borrowed-lending note](platforms-phase6-borrowed-lending.md).
- **Stage 5.** Sequential `go-http` is a pool of one instance. The rejection wording is the only
  work for V13.
- **Stage 6.** Serialized snapshots, not a host-held model handle: a model is Laminar data and an
  owned resource cannot outlive an entry. `Schema.encode` and `Schema.decodeBytes` exist; the missing
  piece is a Laminar `Input`-to-bytes writer (platform library code).
- **Stage 7.** Concurrency is one entry per instance across a pool of instances; host events instead
  of suspended operations; no scheduler work on native profiles. Details in the
  [concurrency contract](platforms-phase6-concurrency-contract.md).
- **Stage 8.** Resolve path-independent build keys first (V12); extraction path must not reach the
  build key.
- **No stage is blocked by an unresolved verify item.** Failed items: V7 (worked around), and the
  quoted `sqlite` sketches for `close` and `transaction` (amended above). Conditional: F7.

## Stage 1 findings

Built: `examples/platforms/author-walkthrough`. `step0` is a `Console` platform (the
`portable-cli` shape). `step1` adds `Random.nextU32 :: () ={!Draw}> U32` (a deterministic xorshift32,
so all three adapters print the same numbers). `step2` adds `Env.get :: (String) ={Error, !Read}> String`
with `Error = [Invalid(String), NotFound(String)]`. `step3` adds `Env.lookup` returning
`[Found(String), Missing]` and does not build. Each step is a full package, so a diff between steps
is the author's edit: steps 1 and 2 each add one declaration file and edit `platform.lm`,
`Driver.lm`, `platform.json` and the three host files, and nothing else.

### The check and its base commit

- `PHASE6_BASE = 22c11aab063f937eadcc5cf871c7bc056f988435` ("Draft phase 6 platforms plan", the
  commit that opened phase 6). Its `src/` is identical to stage 0's `a90b60d`, so either would do;
  the opening commit is the one the parent gate names. Merge commits keep it reachable; a squash
  merge would not, in which case update the constant to the squash-parent tree and record why.
- The test extracts that commit with `git archive` into a temporary directory (linking this
  checkout's `node_modules`) and runs `cli/laminar.ts run` from there against the walkthrough in the
  current tree: the compiler is the old one, the platform is the new one. Steps 1 and 2 pass on
  ts-node, C and Go. A step-3 control shows the same boundary rejection from the old compiler, so
  the runner is really the old compiler.
- Rejected alternative: `git diff --exit-code PHASE6_BASE -- src`. It would fail as soon as stage 4
  changes the compiler, although the claim "steps 1-2 need no compiler work" would still be true.
  The pristine-compiler build keeps that claim tested for good and is the template for stage 3c's
  `Db.busyTimeout` proof (declaration plus three adapter edits against the same pristine compiler).
- CI: job `platform-extensibility` uses `fetch-depth: 0`, sets `LAMINAR_REQUIRE_EXTENSIBILITY=1`
  (the test then fails instead of skipping when the commit or a toolchain is missing) and is part of
  the aggregate `backend` check. Everywhere else (shallow clones, other tiers) the pristine part skips
  when the commit is absent and execution skips per missing toolchain.
- The test also enumerates every manifest symbol against the TypeScript host exports (stage 0's F5).

### Findings that affect later stages

- **L1. `link.imports` is injected into the application root.** A module listed there is imported as
  `import pf.Name` into the application, so an application that also imports it gets
  `import-conflict`. List only modules the application never imports (the walkthrough links just
  `Driver`).
- **L2. `entry.lm` needs no effect annotations.** An unannotated `fn platformRun() { Driver.run(main) }`
  infers its effects, so adding an effect to the platform never edits the wrapper (an annotated
  wrapper also needs the application to import every module it names). Stage 3 and stage 5 can
  keep their entry files annotation-free where no resource or record parameter forces a signature.
- **L3. A widened contract does not break older applications.** An application whose `main` uses
  fewer effects than the contract lists still compiles and runs unchanged after each extension (the
  walkthrough's `hello.lm` runs under steps 0, 1 and 2).
- **L4. Adapter facts for later adapters.** Error case numbers are one-based and alphabetical by
  case name (confirmed on `Env.Error`: `Invalid` 1, `NotFound` 2); C reaches the payload through
  `out->as.declared.error.as.c<n>.v<k>`, Go through `Error.C<n>V<k>`, ts-node through
  `LaminarThrow({tag, items})`; an owned C string (result or error payload) needs `out->owner`;
  a hosted operation with no parameters works. The hash-named error types never need to be spelled.
- **L5. The boundary diagnostic does not name the operation.** The step-3 message is
  `boundary/unsupported-type: result: structural unions are not transferable; use a closed record`
  with no operation or source span (stage 0 V9 saw the same). Stage 5's wording work could add the
  operation name; it is not needed by any gate here.
- **L6. What is declaration-only versus compiler work** is tabulated in the guide: the accepted wire
  subset on one side; payload unions, `Option`/`List`, typed vectors, tuples, callbacks, resource
  placement and suspending operations on the other, each with its diagnostic code. The test pins the
  codes on all three adapters.
- **L7. ts-node and 64-bit values** (stage 0 V7) are documented in the guide's adapter rules (safe-range
  `Int`, a checked `Range` error and text transport for exact values); the walkthrough itself stays
  within `U32`, strings and checked errors, so it does not exercise the narrowing.

## Stage 2 findings

Built: `examples/platforms/restricted`. The platform `local:restricted` exposes `Console.line`,
`Fs.readFile :: (String) ={Error, !Read}> String` with `Error = [NotFound(String), Unreadable(String)]`
and the driver (exit 66 not found, 69 unreadable, 74 output failed). A fourth module, `Privileged`
(`writeFile`, effect `Write`), is bound by all three adapters and implemented for real but is not in
`exposes`: the only thing between an application and a file write is the checker, which is what the
fixtures attack. `hostile/` holds 22 attempts and 4 honest controls; `cross/` holds the cross-platform
library cases. The test checks every attempt on the C, Go and ts-node profiles with fixed targets and
requires identical codes, files and positions; with `PATH` emptied every checking test passes (37
of the 38 selected; the one failure is the ts-node build in the callback-library test, which needs
Bun's `tsc`, as do the execution tests). Execution of
`apps/read.lm` and the 66/69 exit paths agree on C, Go and ts-node.

### Gate result

Every attempt is rejected while checking (stage `usage` or `type`, never the boundary, assembly or a
tool) with a diagnostic that names the boundary and points into the file that crossed it. The test
pins code, message and the exact source text at the span start.

| Boundary | Attempt | Diagnostic |
| --- | --- | --- |
| Exposure | import `pf.Privileged`; alias it `as Fs`; a dependency or a dependency's dependency imports it | `import-path`: `Private platform module Privileged` (in the dependency's file for dependencies) |
| Exposure | `Driver.Privileged.writeFile` (the driver imports it) | `unknown-member`: imports are not re-exported |
| Package | `import ../../Privileged`; unknown alias `host`; a dependency's own `app { wide: platform ... }` | `import-path`: `Import escapes package`, `Unknown package host`; `platform/header-context` |
| Authority | `hosted`, `effect`, `type resource` in the application, a dependency, or a local `Fs.lm` | `platform/unauthorized-hosted`, `-effect`, `-resource` |
| Ambient builtins | a dependency calls `print` | `platform/unauthorized-operation`: `Selected platform does not grant print` |
| No such operation | `Fs.writeFile` | `unknown-member` |
| Effects follow values | a "pure" library around `Fs.readFile`; `let f = Fs.readFile`; a re-exported function that returns it; passing it as a pure callback; `inject` plus `#` | `undeclared-effect`: `This can perform Fs.Read` |
| `needs` | a library needing an ambient `writeFile` | `missing-dependency` (annotated `main`) or `needs-mismatch` (inferred `main`) |

Controls (accepted on every profile): reading with a catch, passing `Fs.readFile` to an unannotated
library function, re-exporting it, and `inject readFile = Fs.readFile`. Effects and checked errors
travel into `main`, where the contract allows them; this is the evidence that the rejections come
from the right check. Cross-platform (#8): `cross/Report.lm` (callback-based, imports nothing) is
accepted and prints correctly under `portable-cli`, `restricted` and the author walkthrough;
`cross/FsReport.lm` (imports `pf.Fs`) is accepted under `restricted` and rejected under the other two
with `import-path`: `Private platform module Fs`, positioned at its own `import pf.Fs` line.

### Findings that affect later stages

- **R1. Compiler gap: diagnostics in the application root are positioned in rewritten text.**
  `linkApplication` (`src/platform-project.ts`) inserts `import pf.<Name>` lines after the header and
  appends the entry wrapper before checking, but diagnostics keep the original source id. A span in
  the root therefore lies in the rewritten text: `laminar check` reports `private-import/main.lm:3:1`
  for an import on line 2, and a contract error about `main` (an unannotated `main` whose needs or
  effects exceed the contract: `needs-mismatch`, or the `type-mismatch` in `Driver.run(main)`) points
  at `Driver.run(main)` past the end of the user's file. The tests read the root through a helper that
  reproduces the rewrite (`linkedText`) and pin the behavior, so fixing it will fail them on purpose.
  Not fixed (no `src/` change in this stage). It matters for stage 3 (the lens-taking `main` of the
  `sqlite` contract must restate its signature, finding F4, and mismatches will be reported at the
  wrapper) and for stage 5; the fix is to carry an offset map or to append rather than insert.
  Workaround for fixtures and docs: annotate `main` with the contract signature, which moves the
  error into the user's own text.
- **R2. An application must live outside the platform root.** A relative import from an application
  file inside the platform directory is `Import escapes package` (the loader forbids an application
  path inside the platform's root). Example layouts therefore keep the package in `platform/` with
  `apps/`, `hostile/` and `cross/` beside it, unlike `portable-cli` whose single-file app sits at the
  package root.
- **R3. Public members of an exposed module are public, including `Driver`.** The driver is exposed
  and linked, so the application can name `Driver.run`; a privileged helper added to an exposed module
  (an early draft had `Driver.note` calling `Privileged.writeFile`) would be an authority leak by
  construction, because the language enforces module exposure and not member visibility. The platform
  author guide should say: privileged operations live only in unexposed modules and are called from
  other unexposed or non-public code. Stage 3 should keep `Sql`/`Db` internals out of exposed modules
  the same way.
- **R4. Pure means `={![]}>`; `=>` is unrestricted.** A signature written `=>` states no restriction,
  so an "annotated as pure" library must use the empty effect row, and since `undeclared-throw` is
  checked first it must also list the error row (`={Fs.Error, ![]}>`). Fixtures that spelled `=>` were
  accepted for the wrong reason until fixed.
- **R5. Callback libraries need an effect-polymorphic annotation in dual mode.** An unannotated
  `fn banner(sink, title)` infers a `mut` result for the callback and then fails with `mode-mismatch`
  against a hosted function (shared result). The working form is
  `banner :: ((String) ={a, !e}> (), String) ={a, !e}> ()`. The same holds for a dependency used
  through `#`: it needs a declared record type (`type Reader = {readFile: ...}`) in an annotation.
  This is what a cross-platform library author writes; stage 3's `transaction` helper is the same
  shape.
- **R6. A library is not pinned to a platform identity.** A source library is checked again against
  whatever platform the application selects. Under a different identity that exposes the same module
  names (the test makes a `local:restricted-twin` copy) `FsReport` is accepted; under a platform that
  lacks the module it fails with a message that names the module but not either platform identity.
  The test records this as current behavior. Pinning a library to an identity, and a diagnostic that
  names both identities, belong to track C (open question 6); nothing in stages 3-7 depends on it.
- **R7. Trust model reminder.** The restriction is about what the language lets code name. An adapter
  that implements `Fs.readFile` reads anything its process can; the platform has no path policy and its
  Readme says so.
