# Plan: platforms phase 6 — richer domains, platform-author extensibility and distribution

Status: draft (2026-12-08); stage 0 done (2026-12-08, see [Stage 0 findings](#stage-0-findings));
stage 1 done (2026-12-08, see [Stage 1 findings](#stage-1-findings)); stage 2 done (2026-12-08,
see [Stage 2 findings](#stage-2-findings)); stage 3 done with the Go adapter not built (2026-12-08,
see [Stage 3 findings](#stage-3-findings)); stage 4 done on C and ts-node (2026-12-08, see
[Stage 4 findings](#stage-4-findings)); stage 5 done (2026-12-08, see
[Stage 5 findings](#stage-5-findings)); stage 6 done (2026-12-08, see
[Stage 6 findings](#stage-6-findings)); stage 7 done on Go and ts-node (2026-12-08, see
[Stage 7 findings](#stage-7-findings)); stage 8 done (2026-12-08, see [Stage 8 findings](#stage-8-findings));
the closing [Phase 6 status](#phase-6-status) lists which parent gates are met, narrowed or open. Implements
[phase 6 of the platforms plan](platforms-plan.md#phase-6-richer-domains-and-distribution).
Phases 1–5 are complete (the phase-5 `wasm-browser` CI job has not run yet; see
[phase 5](../done/platforms-plan-phase5.md)). This file turns the parent's phase-6 paragraph and gate into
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
| Entry policy | `single` or `repeatable`; exported wrappers cannot take resources | Stage 4 lifted both limits: an embedded adapter may declare `repeatable` and a wrapper may take a borrowed `~R` (C and ts-node). |
| Concurrency | One entry at a time; main-task completion ends the run; no host re-entry | Contract written in stage 0; stage 7 built on it (an opt-in host option, one instance per entry; see [Stage 7 findings](#stage-7-findings)). |
| Profiles | `c-native`, `go-native`, `ts-node` advertised; `ts-browser`, `wasm-browser` exist (CI pending); `emscripten-node` not advertised | No new profile is required for the examples below. |
| Package model | Local packages with identity, exposure and authority checks; no remote fetching | Track C adds fetching as a caller-side shim; the compiler core stays I/O-free. |

## Example platforms

Each platform is a plain package under `examples/platforms/`, built through the production
resolver/assembler. Ordering is in [Stages](#stages); this table says what each one proves.

| # | Platform | Backends | Proves | Compiler work expected |
| --- | --- | --- | --- | --- |
| 1 | `author-walkthrough` (`clock`/`env`/`random`-style) | C, Go, ts-node | A new host operation added by declarations and adapters alone; where the declaration boundary ends | None (CI-enforced) |
| 2 | `restricted` (read-only filesystem and stdout) with a hostile-library fixture | C, Go, ts-node | Aliases, dependencies and first-class values cannot recover ambient authority | None |
| 3 | `sqlite` | C, ts-node (Go not advertised; see [Stage 3 findings](#stage-3-findings)) | Dependent long-lived resources, transaction cleanup, checked versus unexpected errors, dishonest-host detection | None for the platform; stage 4 for host-owned lending |
| 4 | `sqlite-repl` (a product of #3) | C, ts-node (Go not advertised; see [Stage 4 findings](#stage-4-findings)) | A host-owned long-lived handle lent to repeated sequential entries | Yes: borrowed resource parameters on exported wrappers, an adapter-declared `repeatable` policy, a ts-node re-entry guard |
| 5 | `go-http` | Go only | Request-handler contract, sequential entries (a fresh instance per request under one lock), concurrent entries in stage 7 (`-concurrency N`, host option); single-backend specialization with a clear rejection diagnostic | Only the rejection wording (stage 5); none for concurrency (stage 7) |
| 6 | `tea-ui` (model/update/view) | ts-browser plus a terminal host (ts-node) | Application-supplied `Model`/`Msg`, a host-held model across calls (serialized snapshots), schema-derived save/restore | None (stage 6 changed no `src/`) |
| 7 | `worker-queue` | Go, ts-node | Host-triggered async callbacks, shutdown with outstanding tasks, cancellation policy | None: the contract of stage 0 was enough (stage 7 changed no `src/`) |
| 8 | Cross-platform libraries | C, Go, ts-node | A callback-based pure library works on every platform; a platform-importing library is rejected under another platform identity | None expected |
| 9 | Remote bundle and diamond dependency (track C) | C, Go, ts-node (an `author-walkthrough` platform bundle) | Fetch, verify, lock, cache, offline rebuild, package identity under shared dependencies | Caller-side resolver and lockfile (`cli/distribution`); one optional `src/` field (stage 8) |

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
| `go-native` | `modernc.org/sqlite` (pure Go, no cgo) | **Not built and not advertised** (stage 3: the vendoring measurement and the other reasons are in the findings). |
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

Status: done except the Go adapter (2026-12-08). Platform, apps, leaky variants and Readme:
`examples/platforms/sqlite` (`platform/`, `apps/`, `leaky/`, `tools/`); tests:
`test/platforms/phase6-sqlite.test.ts` with the corpus `test/platforms/sqlite-corpus.ts`, run by a
step of the `platform-extensibility` CI job (`LAMINAR_REQUIRE_SQLITE=1`). The advertised adapters are
C (a vendored SQLite 3.53.3 amalgamation) and ts-node (`node:sqlite`); `--target go` is rejected with
`platform/unsupported-adapter`. The last gate clause ("adding the Go adapter required no change to the
C adapter or contract") is therefore not met or testable here and moves to the first stage that adds a
Go adapter (`go-http`, or a later `sqlite` Go adapter). `Db.busyTimeout` was added by declarations and
two adapters' edits, built with the pristine phase-6 compiler; `src/` was not modified. The stretch
item `queryAs` was not attempted. Details, measurements and the gaps found are in the
[Stage 3 findings](#stage-3-findings).

### Stage 4 — host-owned handle and repeated entry (`sqlite-repl`)

The first compiler-touching stage. Per decision 4: borrowed resource parameters on exported
wrappers; generated host-facing `open`/`close` bindings so the host owns lifetime; `repeatable`
entry policy; generation-checked stale-handle detection. Product: the host opens a file database
once and calls `handle(~db, request: String): String` repeatedly.

Adapters: C and ts-node (stage 3 did not build the Go adapter; the Go clause of the gate below
applies only if one is added first).

Gate: repeated sequential entries against one open database on every adapter, state persisting
between calls, failing entries rolling back without poisoning later ones, stale and closed handles
detected, overlapping entries rejected with a documented error.

Status: done on C and ts-node (2026-12-08). Platform, applications and Readme:
`examples/platforms/sqlite-repl` (`platform/`, `apps/`); test: `test/platforms/phase6-sqlite-repl.test.ts`
(about 35 s, a step of the `platform-extensibility` CI job with `LAMINAR_REQUIRE_SQLITE=1`). This is the
first stage that changed `src/` (eight files, listed in the [Stage 4 findings](#stage-4-findings)). The
Go clause is not applicable (no Go adapter) and the compiler does not support a Go lender yet; Go gets a
diagnostic instead.

### Stage 5 — `go-http` (sequential)

Request and response as closed records; `handle: (Request) ={...}> Response` required from the
application; Go-only adapter using `net/http` that calls the exported wrapper once per request
under a single lock (sequential). `--target native` is rejected before any tool probing with the
adapter list (verified in stage 0, finding V13); stage 5 only improves the wording.

Gate: end-to-end tests through a real listener on an ephemeral port; request body and header
Unicode and bytes; checked-error mapping to HTTP status; unexpected failure maps to 500 and does
not poison later requests.

Status: done (2026-12-08). Platform, applications and Readme: `examples/platforms/go-http`
(`platform/`, `apps/`); test: `test/platforms/phase6-go-http.test.ts` (54 tests, about 50 s with Go; a
step of the `platform-extensibility` CI job with `LAMINAR_REQUIRE_GO_HTTP=1`). `src/` changed in one place,
the wording of `platform/unsupported-adapter` (`src/platform.ts`); the platform builds with the compiler
from the opening commit. See the [Stage 5 findings](#stage-5-findings).

### Stage 6 — `tea-ui`

Application supplies `Model`, `Msg` (with `derive schema` where serialization is wanted) and
`init`/`update`/`view`; the host holds the current model across calls using the stage 4 lending
mechanism or a serialized snapshot, whichever stage 0 decides. Two hosts: ts-browser (DOM-free
renderer test harness in CI, DOM mounting type-checked) and a terminal host.

Gate: identical model/message traces on both hosts for a shared corpus; schema-derived
save/restore round-trips; changing `Model` invalidates generated codecs.

Status: done (2026-12-08). Platform, applications and Readme: `examples/platforms/tea-ui` (`platform/`,
`apps/counter`, `apps/form`, `apps/fatal`); test: `test/platforms/phase6-tea-ui.test.ts` with the corpus
`test/platforms/tea-ui-corpus.ts` (44 tests, about 4 minutes; a step of the `platform-extensibility` CI job, no
foreign toolchain). Serialized snapshots, as stage 0 decided. `src/` was not modified. Nothing runs in a browser: the
DOM mounting is compiled and never executed. See the [Stage 6 findings](#stage-6-findings).

### Stage 7 — concurrency and async callbacks

Needs the written contract from stage 0. Add concurrent entries to `go-http` and build
`worker-queue` (timers, queue messages, signals).

Gate: shutdown with outstanding tasks, cancellation and re-entry during suspension have documented
and tested behavior; no host retains a borrow; failure cleanup holds under concurrency;
unsupported overlap still fails with the documented error on adapters that do not opt in.

Status: done on Go and ts-node (2026-12-08), with the limits listed in the
[Stage 7 findings](#stage-7-findings). `go-http` gained `-concurrency N` (default 1; a semaphore replaced the lock;
platform and manifest unchanged). `worker-queue` is `examples/platforms/worker-queue` (`platform/`, `apps/jobs`,
`apps/trap`, Readme): a Go adapter (one instance per event, `-workers N`) and a ts-node adapter (embedded,
`repeatable`, one thread, no concurrency), one line protocol, a virtual clock. Test:
`test/platforms/phase6-concurrency.test.ts` with the corpus `test/platforms/worker-queue-corpus.ts` (a step of the
`platform-extensibility` CI job with `LAMINAR_REQUIRE_CONCURRENCY=1`, which has Go). `src/` was not modified.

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

Status: done (2026-12-08). Tooling: `cli/distribution/` (archive, manifests and lockfile, fetch and blob cache, install,
resolver) and the `cli/dist.ts` command; `cli/laminar.ts` mounts a lock found beside the application. Fixtures:
`test/platforms/phase6-distribution/` (libraries and applications); test: `test/platforms/phase6-distribution.test.ts` (45
tests, about 7 s warm; a step of the `platform-extensibility` CI job with `LAMINAR_REQUIRE_DISTRIBUTION=1`). `src/` changed
in one place, an optional `moduleHost` field on the project request (`src/platform-project.ts`); the path-independent keys
the stage needed are made caller-side, not by changing the compiler. See the [Stage 8 findings](#stage-8-findings).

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
5. ~~Statement caching in `sqlite`: none, or an explicit reuse API (measure with `report`).~~ None:
   explicit `reset` reuse only (stage 0, F9; the stage 3 `report` scan of 100 000 rows takes about a
   second on both adapters including process start-up).
6. ~~Lockfile granularity: per application or per platform, and how to represent platform-specific
   library dependencies pinned to a selected platform identity.~~ Per application (one platform per lock);
   a library pins a platform id in its manifest and a mismatch is refused (stage 8, S6).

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

**Statement API correction:** F2/F3 below record the original callback-based design. The SQLite
examples now use `let s = ~Stmt.scoped(Stmt.prepare(~db, sql))`: the lens producer takes an owned
statement, not a database borrow, and finalizes it in its cleanup body. This avoids the lifetime-long
parent borrow of F2 and the callback captures of F3, so `withStatement`/`withStatements` are unnecessary.
`Db.withSecond` still preserves checked close errors explicitly; lens cleanups cannot throw.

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

## Stage 3 findings

Built: `examples/platforms/sqlite` (see its [Readme](../../examples/platforms/sqlite/Readme.md)). The
platform `local:sqlite` has the modules `Sql`, `Db`, `Stmt`, `Value`, `Query`, `Console` (copied
unchanged from `portable-cli`), `Diag` (bound, not exposed) and `Driver`, 26 hosted operations, a C
adapter on a vendored SQLite 3.53.3 amalgamation and a ts-node adapter on `node:sqlite`. Fourteen
applications (`notes`, `bank`, `errors`, `types`, `params`, `query`, `statements`, `report`,
`int-range`, `busy`, `escape`, `bank-abort`, `bank-verify`, `hello`) and fifteen files under `leaky/`
(thirteen rejected variants and two controls). `test/platforms/phase6-sqlite.test.ts` (130 tests, 129
run without `LAMINAR_SQLITE_ORIGINAL`, all passing here in about 6.5 minutes on macOS/arm64 with both
toolchains and the pristine compiler; the corpus alone is about 3.5 minutes) and the corpus
`test/platforms/sqlite-corpus.ts` (modeled on `image-draw-corpus.ts`). `src/` was not modified, and no
stage-3 test depends on a system `libsqlite3`.

### Gate result

| Gate item | Result |
| --- | --- |
| Identical results on all advertised adapters, ordinary and optimized, strict and deferred | **Met** for C and ts-node. Every corpus program runs in two build modes (`ordinary+strict`, `optimized+deferred`), and `notes` and `bank` in all four, on both adapters, against one expected table. The single intentional difference is `int-range` (G11). |
| `notes` in ordinary and optimized builds (3a) | Met. |
| Dishonest-host cases reported as documented misuse or leak, never a crash | **Met**, eight cases on each adapter: a host that forgets to release a statement (reported at close as `Misuse("statements outstanding: 1")`, exit 65); one that forgets to close the database (`leaks: db=1 stmt=0`, exit 71, reclaimed); a statement released twice (exit 70, `stale statement handle`, leak report); a statement used after its release (checked `Misuse`); `close` with a live statement (finalized, counted, reported); a borrow used after its owner closed (checked `Misuse` where an error channel exists, a failure otherwise); a database closed behind the driver (the driver reports `Misuse: stale database handle`, 65); a deferred type error inside a statement scope (trap, `leaks: db=1 stmt=1`, 70). |
| `leaky` negative tests (3b) | Met: 13 variants rejected with the pinned code on both adapters, 2 controls accepted (the plan's "store a `Stmt` in a record" case is "and leak it", per stage-0 F12). |
| `transaction`, savepoints, effect propagation, `bank` (3c) | Met on both adapters: commit, `CHECK` rollback as `Constraint`, nested savepoints with a caught inner failure, an outer failure undoing an inner success, division by zero rolling back, and abort inside a transaction (G10). The `Db.transaction` body is the stage-0 shape (V5), whose failing-`ROLLBACK` case is not repeated in the corpus. |
| Cache and artifact tests (3c) | Met: the C host code, the amalgamation wrapper, the vendored `sqlite3.c` and `sqlite3.h`, an unused file under the include root, the ts-node host and driver, a platform module, the driver and the entry wrapper each change the assembly fingerprint (inside one workspace root, per V12); the vendored files appear in the artifact inventory with the pinned hashes; an emitted artifact restores from the cache and misses after a host change. Build reuse itself stays bypassed by the default resolver (phase-5 policy), so no build-cache claim is made. |
| `Db.busyTimeout` with declarations and adapter edits only, `src/` unchanged (3c) | **Met**, with two adapters instead of three: the test asserts exactly `Db.lm`, `platform.json`, `host/c/main.c` and `host/ts/host.ts` change (one manifest entry per adapter, nothing else), builds and runs the extended platform with the current compiler and with the compiler extracted from the opening commit `22c11aa` on both adapters, and checks the wait is observable (a second connection holds the lock; the timed run is more than 300 ms slower). |
| Adding the Go adapter needed no change to the C adapter or contract | **Not met, not attempted** (next section). |

### The Go adapter was not built

Stage 0 (F7) made it conditional on a vendoring measurement. Measured here from the local module
cache (`modernc.org/sqlite@v1.38.2`, SQLite 3.50.3, with `modernc.org/libc@v1.66.3`, `memory` and
`mathutil`), counting only non-test Go sources of the packages the build needs and pruning the
per-platform generated files to the advertised `GOOS/GOARCH` pairs:

| Pairs kept | sqlite | libc | total |
| --- | --- | --- | --- |
| all (as `go mod vendor` leaves it) | 156.5 MB | 77.9 MB | about 235 MB |
| linux/amd64, linux/arm64, darwin/arm64, darwin/amd64 | 36.4 MB | 23.6 MB | about 61 MB |
| linux/amd64, darwin/arm64 | 18.3 MB | 14.6 MB | about 33 MB |

By the stage-0 decision rule (40 MB committed) a four-pair tree is rejected and a two-pair tree would
have been admitted. It was still not built, for reasons that are not about the measurement:

- the module zips cannot be fetched here (the module proxy lists versions, but the zip host is
  blocked), so the tree could only come from a developer's module cache and CI could not reproduce or
  re-derive it, unlike the C amalgamation (G1, G2);
- `database/sql` cannot step a statement, bind by index or read columns by index, so the adapter would
  be a port of `host/c/main.c` onto the transpiled C API in `modernc.org/sqlite/lib` (manual memory,
  a `libc.TLS`), plus Go versions of the dishonest-host patches;
- it adds a third engine version (3.50.3 beside 3.53.3 and Node's 3.51.2) to a corpus that compares
  engine messages, and CI would exercise only linux/amd64 of a tree committed for two platforms.

So the platform advertises C and ts-node, and `--target go` is rejected before any toolchain probe
with `platform/unsupported-adapter` listing both (tested). Consequences: the stage-3 gate clause about
adding a Go adapter moves to whichever stage first adds one (`go-http` has only Go; a later `sqlite` Go
adapter is a decision for the repository owner given the roughly 33 MB), and **stage 4's `sqlite-repl`
runs on C and ts-node**. Nothing else in stages 4 to 7 depended on the sqlite Go adapter.

### Findings that change the design or later stages

- **G1. Compiler gap (not fixed): the include scanner refuses real-world C.** The C assembler scans
  every file under a source or include root and accepts only literal `#include <x>` / `#include "x"`
  lines, with no trailing comment, whose quoted headers resolve inside the roots. The SQLite
  amalgamation breaks all three in branches this platform never compiles (`/* amalgamator: keep */`
  after system includes, a `SQLITE_CUSTOM_INCLUDE` macro include, quoted includes of `windows.h`,
  `tclsqlite.h`, ...), 19 diagnostics in all. Worked around, not fixed (no `src/` change): the vendored
  copy is derived by `tools/vendor-sqlite.ts`, a pinned, mechanical, three-rule rewrite (drop trailing
  comments, turn the unshipped quoted includes into `<...>`, turn the macro include into an `#error`),
  and the test pins both hashes and re-derives the files from the original when
  `LAMINAR_SQLITE_ORIGINAL` points at it (done here against a fresh registry download). A fix belongs
  in `src/boundary/assemble/` (tolerate trailing comments, skip inactive branches, or accept
  third-party roots as opaque).
- **G2. Provenance of the vendored amalgamation, honestly.** sqlite.org was unreachable, so the files
  come from `better-sqlite3@13.0.1` (registry shasum `7e537f7e...`), whose `deps/sqlite3` is an
  amalgamation built by `make sqlite3.c` plus one cosmetic patch of that project (`1208.patch`, two
  constants). Two independent copies (a local cache and a fresh download) match byte for byte; the
  files were not compared with sqlite.org's published checksums. `host/c/vendor/Readme.md` says so and
  asks for replacement with the official zip when the network allows.
- **G3. The strict C policy applies to third-party code.** `-std=c11 -Wall -Wextra -Werror -pedantic`
  and no raw flags: the amalgamation compiled clean on clang/macOS as it is, and `-O2` takes about 5 s,
  so there is no build-time problem. Compile-time options (`SQLITE_THREADSAFE=0`, no extension loading,
  DQS off, ...) live in a one-file wrapper that includes the amalgamation after its `#define`s, with
  diagnostics silenced for that file only. **Not verified:** the wrapper's GCC pragmas, and any Linux
  build at all (this stage ran on macOS/arm64 with Apple clang); the first CI run is the real check of
  the C adapter on glibc.
- **G4. A host failure reaches `main` without its message.** On C the run outcome carries only the code
  `host-fault`; the host keeps the message of the last failure and prints it as the `fatal:` line (the
  ts-node driver prints its exception message), so both adapters say which handle check failed. A
  runtime-side fix would forward `lm_failure.message` (no gate needs it).
- **G5. `node:sqlite` facts for the adapter.** No parameter count or names; positional arguments bind
  only the nameless parameters (so `?NNN` and named parameters need an object); a JS number always
  binds as a double (integers must be `BigInt`); `iterate()` starts over after the last row; a
  whitespace-only statement prepares as an already-finalized object; `columns()` and `isTransaction`
  exist in Node 24; the experimental warning is suppressed by wrapping `process.emitWarning` while the
  module loads. The adapter therefore scans SQL text for parameters (the corpus pins its answer to the
  C adapter's real count on 17 shapes) and drives a statement through one lazily created iterator. It
  fails at start-up unless Node is 24 or newer.
- **G6. Two C API traps the corpus caught.** `sqlite3_bind_text64` with a NULL pointer binds SQL NULL,
  and an empty Laminar string arrives as a view whose pointer may be NULL (an empty text bound back
  came out as NULL on C only); and `sqlite3_column_text` on an integer changes what a later
  `columnType` reports, so the adapter formats the digits itself.
- **G7. Language limits met while writing the platform.** A nominal `Value` needs qualified
  constructors in patterns (`Value.Integer(n)`); `~Vector(U8)` is `boundary/lens` as a hosted
  parameter and a plain `Vector(U8)` is a `mode-mismatch`, so `bindBlob` takes `mut Vector(U8)` and
  `columnBlob` returns `mut Vector(U8)`; a closure that captures a `mut` value cannot be shared, so a
  body builds its own vector; `Vector.array` can throw `InvalidArrayLength` and `ResourceLimit`; an
  inner callback cannot use an outer `~Stmt` (F3), hence `withStatements` and `Db.withSecond`; an
  application cannot `import pf.Driver` (the link injects it, L1); and a closed `match` over an error
  union must name every case, so corpus helpers end with `_`.
- **G8. Driver and exposure.** `Driver.run` is public (R3). An application can already open further
  databases with `Db.open` (the contract grants `!Sql.Open`), so nothing is lost by that; the one
  privileged operation (stderr) and its helper live in the unexposed `Diag`, and the test pins
  `import pf.Diag` as `import-path`, a hosted declaration as `platform/unauthorized-hosted`, and
  `Driver.Diag` / `Driver.failed` as `unknown-member`.
- **G9. A worktree can have no usable `node_modules`.** The pristine-compiler tests symlink the
  checkout's `node_modules`; in a git worktree whose packages are installed in a parent checkout that
  link is empty (`Cannot find package 'oxfmt'`). The stage-3 test walks up to the first
  `node_modules` that contains `oxfmt`. The stage-1 test has the same latent problem (a fresh CI
  checkout is unaffected).
- **G10. Trap behavior confirmed on both adapters** (V6): a deferred type error inside
  `Db.transaction` ends the run at 70 without cleanup, the host reports `leaks: db=1 stmt=0`, and
  closing the connection rolls the transaction back, shown on a file database by running `bank-verify`
  after `bank-abort` twice.
- **G11. The 64-bit rule is the one place the adapters differ on purpose.** `int-range` reads the same
  values: C returns every `Int` exactly, ts-node returns a checked `Range` carrying the digits for
  anything beyond +/-(2^53 - 1), and everything else in the corpus carries wide values as text, where
  both agree.

### Deviations from the stage-0 design, and what was not done

- Operations: 26, not about 20. Added `parameterCount`, `columnName`, `inTransaction` and `Diag.error`;
  read calls that can fail on a wrong storage class, a missing row or (ts-node) a wide integer carry
  `Db.Error` (the sketch had none), because the strict read rules are the cross-adapter contract.
  `Db.transaction` uses one savepoint name (`lm_tx`), not a depth-named one: savepoints nest as a
  stack, so equal names are correct and need no depth counter. Added `Stmt.withStatements` and
  `Db.withSecond` (forced by F3). There is no `report` module: the aggregate and 100 000-row scan are
  the `report` application.
- Not attempted: `Db.queryAs` (stretch; F10 stays "looks feasible"), a read-only open mode (open
  question 2 stays open), statement caching, user-defined functions, a test of the output-failure exit
  status 74 (mapped in the driver; no test makes stdout fail), Windows.
- Not verified here: any Linux build or run; GCC; Node versions other than 24.13.1 (the engine version
  Node embeds in CI may differ from the 3.51.2 the corpus ran against; the corpus avoids
  version-sensitive wording, but the first CI run is the check). The new CI step has not run (the
  workflow edit is untested), and the file takes several minutes there, so it may want its own job.
- Unadvertised, by the rule that CI must exercise it: Go, Windows, browsers, `file:` URI names,
  loadable extensions, text columns holding invalid UTF-8 (the C adapter reports `Range`; Node
  decodes silently), and `$name(index)` parameter tokens on ts-node.

### Notes for later stages

- **Stage 4 (`sqlite-repl`).** Adapters: C and ts-node. The driver, `entry.lm` (`platformRun(target)`
  passes the database name; stage 4's wrapper would take a borrowed `~Db` instead) and the per-adapter
  `platformRun` exports are what stage 4 changes; the handle scheme, the leak report and the dishonest
  declaration technique (`release`, `shut`) are what it should reuse for stale-handle detection. The
  ts-node adapter has no re-entry guard (V11); the stage-4 guard belongs in `driver.ts`.
- **Stage 5.** The two-adapter platform shows the shape of a single-backend rejection (`--target go`
  fails with the adapter list, tested); `go-http` is the first stage that can deliver the Go "no
  contract change" clause.
- **Test cost.** One `bun test` file of several minutes with both toolchains is the largest platform
  suite; later stages should add adapters to the same corpus table rather than new builds per case.

## Stage 4 findings

Built: `examples/platforms/sqlite-repl` (see its [Readme](../../examples/platforms/sqlite-repl/Readme.md)).
The platform `local:sqlite-repl` is `sqlite` with the database owned by the embedding host: modules `Sql`,
`Db`, `Stmt`, `Value`, `Query` (shared byte for byte with `sqlite`, except `Db`, which has no `open`, `close`
or `withSecond`), `Log` (one hosted `line`, effect `Write`) and `Driver`; 23 hosted operations; the contract
requires `handle :: (~Db, String) ={Db.Error, !Sql.Read, !Sql.Write, !Log.Write}> String`. Both adapters are
`embedded` products with `entryPolicy: repeatable`. The embedding hosts are line-oriented repls with one
protocol (C: `host/c/main.c`; ts-node: `host/ts/driver.ts`), driven by stdin scripts. Applications: `repl`
(an SQL request handler) and `trap` (the same plus a deliberate deferred type error).

### Compiler changes (`src/`)

| File | Change |
| --- | --- |
| `src/boundary/transfer.ts` | A wrapper parameter may be a call-scoped borrow of an authorized resource (`~R`, not an owned lens); owned resources, resources in records and any resource result keep `boundary/resource-placement` |
| `src/boundary/emit/plan.ts` | Wrapper roots declare a `lens` (thin) entry argument for a borrowed parameter instead of `data` |
| `src/backends/c/lower.ts` | The entry converts a handle into the lens: a one-case resource cell from `allocate_context`, a lens over it, released right after the call returns |
| `src/backends/ts/lower.ts` | An exported wrapper may take a `~R`: public parameter `bigint`, passed to the program as `rt.cell({tag: <resource>, items: [handle]})`; new option `entryGuard` (see below) |
| `src/boundary/emit/index.ts` | Sets `entryGuard` for every platform ts product (`ts-node` and `ts-browser`) |
| `src/boundary/types.ts`, `src/boundary/validate.ts` | `BoundarySpec.entryPolicy`; `conventionsFor(profile, policy)` (the adapter's policy, else the profile's); `boundary/unsupported-lending` for a Go wrapper with a borrowed parameter |
| `src/platform.ts` | Adapter field `entryPolicy` (`single` or `repeatable`), shape-checked on load and validated against the product and profile: `platform/entry-policy` for `repeatable` on an executable product or on `go-native` |

Everything else (the Go lifecycle, Go entry conversion, the C runtime, the TypeScript runtime source) is
unchanged. The ts-node guard class `LifecycleError` is emitted next to the wrappers, not added to the
runtime source, so no existing generated-code golden changes. The abi fingerprint of an embedded adapter
differs from the same adapter declared `single` (tested), so cached builds cannot mix policies. One
existing test changed: the stage-0 case "a borrowed resource in an exported wrapper is `boundary/lens`" is
now "accepted on C and ts-node, `boundary/unsupported-lending` on Go", with the owned-parameter and
resource-result cases kept rejected.

### Gate result

| Gate item | Result |
| --- | --- |
| Repeated sequential entries on one open database, every adapter | **Met** on C and ts-node, in `ordinary+strict` and `optimized+deferred`: scripts of a dozen requests each, and a 1000-write run (1100 requests) from one instance and one connection. A 400 000-request run of `!ping` on C took under a second. |
| State persisting between calls | **Met**: writes of one entry are read by later ones; a file database outlives the process and a second run sees the committed rows. |
| Failing entries roll back without poisoning later ones | **Met** for checked errors (`Constraint`, `Syntax`, a multi-statement request whose second statement fails): the whole request is undone (the driver wraps it in `Db.transaction`) and the next request, on the same instance, succeeds and sees the rolled-back state. For an *unexpected* failure (a deferred type error) the instance is poisoned as designed; the host replaces it (C) and rolls the open transaction back, then continues (`trap` app: the row inserted by the trapping request is gone, and a second trap behaves the same). |
| Stale and closed handles detected | **Met**: a closed handle, a reopened slot (new generation) and a statement-kind forgery are each `Misuse("stale database handle")` as data in the reply, whichever side meets them first (the host refuses to lend a stale handle; `!stale` and `!wrongkind` bypass the host's check to show the program-side one). |
| Overlapping entries rejected with a documented error | **Met**: a nested entry from a hosted operation on the same instance is `LifecycleError` ("entry is not available") on both adapters; on the same connection the host answers `connection in use`. The outer request completes and later ones run. |
| The opening compiler rejects the platform (the stage is compiler work) | **Pinned**: the compiler extracted from `22c11aa` fails with `boundary/lens` on both adapters (the wrapper with `~Db`), so "`src/` unchanged" is not what this stage claims. |

### Findings that affect later stages

- **E1. Wrappers return data, and the driver is the place to catch.** `Driver.respond` takes the
  application's `handle`, runs it in `Db.transaction` and maps `Db.Error` to a `{code, body}` record. The
  record is an ordinary closed record at the wire (`f_<hex>` fields in C; a plain object in ts-node), so
  the wrapper's signature carries no error row on either adapter. `go-http` (stage 5) will want the same
  shape for its checked-error to HTTP-status mapping.
- **E2. The entry wrapper is annotation-free even with a lent handle.** `fn platformHandle(~db, request)
  { Driver.respond(handle, ~db, request) }` is inferred, so finding L2 holds for borrowed parameters too;
  the contract is written on `handle` (which the application must annotate: F4, R1).
- **E3. `panic` is a checked error, so an unexpected failure needs a deferred type error.** A program
  that calls `panic` must list `Panic` in its error row (`undeclared-throw`), so it cannot be made into a
  fatal through `handle`'s contract; `trap.lm` uses a deferred type error (a build with `--type-errors
  defer`). A stale handle does not produce a fatal either: the driver's first operation (the savepoint) has
  an error channel, so the misuse arrives as a checked `Misuse`; a hosted operation without one, such as
  `Db.changes`, reports a stale handle as a host failure only when a program reaches it first.
- **E4. ts-node instances are not poisoned.** `entryPolicy` is a native-lifecycle notion; the generated
  module has one entry flag, released in a `finally`, so a thrown error leaves the module reusable. The
  host treats a thrown error as fatal (reclaims, rolls back, continues). A fresh instance would need a new
  process or a module reload and is not done. The native adapters differ on purpose: after a fatal the C
  host destroys the instance and creates one.
- **E5. The ts-node guard covers ts-browser too.** `entryGuard` is set for every ts platform product, so a
  hosted operation re-entering any exported wrapper gets `LifecycleError` in both profiles. No browser
  test covers the guard (the phase-5 browser suites still pass); stage 6 should add one.
- **E6. The C entry allocates one cell per entry and frees it.** The lens needs storage for the
  one-case resource value; it is an `allocate_context` block released after the call. If the entry ends in
  a fatal (a `longjmp`) the cell is reclaimed when the instance is destroyed (the instance tracks its
  allocations). An ASan build (`--sanitize`) of the repl ran the protocol script clean; the sandbox could
  not measure resident memory, so "no growth per entry" rests on the code (alloc, release) and not a
  measurement.
- **E7. Assembly does not follow symlinks.** `host/c/vendor` as a symlink to the `sqlite` copy fails with
  `symlinks are not supported`, so the 9.7 MB amalgamation is in the tree twice (git stores one blob). The
  test pins that the shared files are identical. A package that shares sources with another needs a
  copy, or a manifest feature (a shared root) that does not exist.
- **E8. A package cannot hold two products.** Adapters are selected by profile, so one `platform.json`
  cannot offer an executable and an embedded `c-native` product (`--adapter` would work, but `--target
  native` would become ambiguous and break every existing application). A product of a platform is a
  second package. This is the shape stages 5 and 7 should expect for variants of one platform.
- **E9. The embedded C product is still a built executable.** The assembler has no library output for native
  profiles: an embedded product ships its own `main` (the repl) in the adapter's sources. `product:
  "embedded"` only stops `laminar run`; tests build the artifact and run it with a script on stdin
  (`runArtifact(..., {stdin})`). A real embedder links the generated sources into its own program.
- **E10. The stage-1 test had finding G9's latent problem.** In a git worktree whose packages are
  installed in a parent checkout, `phase6-extensibility.test.ts` linked an empty `node_modules` into the
  pristine tree and ten pristine-compiler cases failed with `Cannot find package 'oxfmt'`. It now walks up
  to the first `node_modules` that has the dependency, as the stage-3 test does (the only change to the
  extensibility test; the pristine-compiler claims and the `PHASE6_BASE` commit are unchanged, and the
  stage-3 `busyTimeout` comparison still builds with the opening commit's compiler).
- **E11. Not tested or not done.** Concurrent entries from several threads on C (the instance state is
  atomic and the host's lend flag is not; the repl is single-threaded), a Go lender and a Go `repeatable`
  lifecycle (both rejected with a diagnostic), `ts-browser` lending, a Linux build, Node other than 24.13,
  resident memory per entry, and a program that leaks a statement across entries (the checker rejects
  every leak it can write; a host-side close finalizes and reports any that a dishonest declaration
  leaves, exit 71, as in stage 3 but not exercised here).

### Notes for later stages

- **Stage 5 (`go-http`).** The Go adapter needs the lifecycle and the entry conversion first if it wants
  the lent-handle form (`repeatable` and `boundary/unsupported-lending` are both rejected for Go today).
  `go-http` as specified (request and response records, no resource) needs neither: a pool of one
  instance and a fresh instance per request would serve with `single`. Decide there; the fingerprint
  already separates the policies.
- **Stage 6 (`tea-ui`).** Serialized snapshots, as decided; the borrowed handle is available for a host-owned
  DOM or canvas resource, and ts-browser already had `repeatable`.
- **Stage 7 (concurrency).** The lend flag and the instance check are the two rejection points; concurrent
  hosts use one instance per entry and a synchronized or exclusive connection (`connection in use`).
  Re-entry on ts-node is now `LifecycleError` for every platform product.

## Stage 5 findings

Built: `examples/platforms/go-http` (see its [Readme](../../examples/platforms/go-http/Readme.md)). The
platform `local:go-http` has modules `Http`, `Log` (one hosted `line`, effect `Write`) and `Driver`, one
adapter (`go-native`, an `executable` product, default `single` policy) and the contract
`handle :: (mut Http.Request) ={Http.Error, !Log.Write}> Http.Response`. `Request` is
`{method, path, query, headers, body: Vector(U8)}`, `Response` is `{status, headers, body}`; the driver maps
`Http.Error` (`BadRequest`, `Conflict`, `Forbidden`, `Internal`, `MethodNotAllowed`, `NotFound`) to 400, 409,
403, 500, 405, 404 and returns data, so the wrapper never throws (E1). Applications: `server` (a corpus
handler) and `trap` (a deliberate deferred type error).

### Compiler changes (`src/`)

One: `selectPlatformAdapter` in `src/platform.ts` now words the no-adapter case as `Platform local:go-http
has no adapter for profile c-native; supported: local:go-http/go-native (go-native)` (code
`platform/unsupported-adapter` unchanged; the ambiguous case keeps its old text). Two existing tests that
matched the old sentence were widened to also accept `has no adapter for` (`phase4`, `stage4-commands`).
Not changed: the Go lifecycle, the Go entry conversion, anything else. The compiler from the opening commit
(`22c11aa`) builds `server.lm` for Go unchanged (checked once by hand from a `git archive` tree, not in CI), so
the platform needs no compiler work beyond the wording.

### Gate result

| Gate item | Result |
| --- | --- |
| End-to-end through a real listener on an ephemeral port | **Met**: the host binds `127.0.0.1:0` and prints `listening http://127.0.0.1:<port>`; tests read the port from it and speak raw HTTP over `net` sockets, so the bytes on the wire are the bytes the test wrote. The corpus runs in `ordinary+strict` and `optimized+deferred` builds against one set of expectations. |
| Request body and header Unicode and bytes | **Met**: all 256 byte values and a 512 KiB body echo byte for byte; a body that is not UTF-8 is carried untouched and `Http.decode` rejects overlong, surrogate, truncated and above-U+10FFFF forms (400); a Unicode path (`%C3%AB`, `%F0%9F%98%80`), the raw query, and Unicode request and response header values round-trip; a header value or path that is not valid UTF-8 is a 400 before the program runs (stderr unchanged). |
| Checked-error mapping to HTTP status | **Met**: six cases plus unknown routes, each with its message as a `text/plain` body; later requests unaffected. |
| Unexpected failure is 500 and does not poison later requests | **Met** for two causes: a trap (deferred type error; nine interleaved requests, then 40 concurrent) and a host panic in a hosted operation (patched copy of the host; three rounds). The reply is `internal error` with no cause; stderr has `fatal: deferred-type-error: ...` or `fatal: panic: host or runtime panic`. A response the host cannot represent (status 42, a header line without a colon) is also a 500 and logged. |
| `--target native` rejected before any tool probing, with the Go-only list | **Met** for `native`, `wasm32` and `ts`: the toolchain resolver is never called and the message is pinned exactly. |
| Stage 3's open clause: adding a Go adapter needed no change to the C adapter or contract | Not applicable: `go-http` is Go-only and no existing platform gained a Go adapter. It stays open for a future `sqlite` Go adapter. |

Also tested: one entry at a time (a patched `Log.line` holds 50 ms and reports overlap: none with the lock for
12 concurrent requests, reported when the lock is removed, so the lock is what serializes); graceful shutdown
(`SIGTERM` during a 600 ms request: the request completes, exit 0, the listener is closed); `-max-body` (413 at
limit + 1, 200 at the limit); usage errors (exit 64); HEAD, 201/204/418 and repeated `set-cookie`.

### Findings that affect later stages

- **H1. A fresh instance per request: no Go `repeatable` policy and no `src/` change.** A Go instance is
  finished after one entry (`single`); the host creates, enters and destroys one per request under the lock.
  This is also the stage-7 shape (one instance per in-flight request), and it is why a trap cannot poison
  anything. Measured: about 0.05 ms per request over keep-alive on loopback (optimized build, macOS/arm64), so no
  pool is needed. Go still has no lender and no `repeatable` lifecycle (stage 4 E11); a Go product that must hold
  a host-owned resource across requests keeps it in the host and passes data, as here.
- **H2. Concurrency is a lock removal away, not a free change.** Without the lock each request already runs
  on its own instance and every entry stays valid (the unlocked probe build served 12 concurrent requests); what
  stage 7 owns is the contract for shared host state (`Log.line` writes under its own lock), shutdown with
  several requests in flight (already `Shutdown`-based here) and the documented overlap error for adapters that do
  not opt in. A Go instance still answers `LifecycleError` to an overlapping entry on one instance.
- **H3. A `mut` request is read with `dup(~request.field)`.** The wire gives the wrapper a `mut` record (it holds a
  `Vector(U8)`), so the contract says `(mut Http.Request)`. A plain field read or `match request.path` consumes the
  record; `let path = dup(~request.path)` keeps it, and `~request.body` is the borrow. A handler written with a
  shared `(Http.Request)` parameter is accepted too. The `Http` helpers take `~Vector(U8)`.
- **H4. Operator precedence bit the UTF-8 code.** `%` binds more loosely than `+` (`128 + code % 64` is
  `(128 + code) % 64`); `/` and `*` bind tighter. The helpers parenthesize every remainder. A platform author
  writing byte-level code in Laminar should expect it; the Unicode round trip caught it.
- **H5. An unannotated effect row is unrestricted.** `handle :: (...) ={Http.Error}> ...` without a `!` part
  accepts `Log.line`; use `={Http.Error, ![]}>` for "no effects" (stage 2 R4 again).
- **H6. `laminar run` buffers output until the process exits**, so a server is built (`laminar build`) and started
  directly. The tests do the same through `buildArtifact` and the artifact's `execution.command`.
- **H7. Go's recovery hides a host panic's text.** The generated bindings recover a panic in a hosted operation as
  `Fatal{Code: "panic", Message: "host or runtime panic"}`; the original value is not available to the host log.
  Acceptable here (the client learns nothing either way); a platform that wants the cause must log inside the
  operation before it can panic.
- **H8. Record fields in Go are named by the hex of the field name** (`F_626f6479` is `body`) and the record types
  by a hash, but the generated comments and the argument struct (`LmHandleArgs.A0`) let a host fill and read a
  record without spelling a type name, so a change of shape is a compile error in the host, not a silent change.
- **H9. Not done or not verified.** TLS, streaming bodies (bodies are read whole and capped by `-max-body`),
  trailers, HTTP/2, Windows, Linux (this stage ran on macOS/arm64 with Go 1.26.3; CI is the first Linux run), and
  the pristine-compiler claim in CI (checked once by hand). The pre-existing failure of `stage4-commands`
  "unknown targets and adapters fail before probing" (it matches an older `--target` error sentence in
  `src/platform-project.ts`) is unrelated and was left alone.

### Notes for later stages

- **Stage 6 (`tea-ui`).** Nothing from stage 5 is needed. A Go terminal host can reuse the one-instance-per-entry
  shape and the data-in, data-out wrapper.
- **Stage 7.** Build on `go-http`: drop the lock, keep one instance per request, give shared host state its own
  concurrency mode and test shutdown with several requests in flight. Add a cancellation poll only with a measured
  need (concurrency contract, decision 4).

## Stage 6 findings

Built: `examples/platforms/tea-ui` (see its [Readme](../../examples/platforms/tea-ui/Readme.md)). The platform
`local:tea-ui` has modules `Node` (the view vocabulary), `Ui` (`Ui.Error = [Rejected(String)]`), `Snapshot` (a writer for
the canonical `Schema.Input` bytes), `Render` (a view tree as JSON) and `Driver`; **no hosted operation**; two adapters,
`ts-browser` and `ts-node`, both embedded and repeatable. The contract requires `type Model derives schema`,
`type Msg derives schema`, `init`, `update` (row `={Ui.Error, ![]}>`) and `view :: (Model) ={![]}> Node(Msg)`. Three
wrappers (`platformStart`, `platformRestore`, `platformStep`) take and return snapshot bytes and a closed record
`{status, model, view, message}`. Applications: `counter`, `form` (every shape the snapshot carries; a message is a record
of a kind and payload slots) and `fatal` (a deliberate type error in `update`, built with `--type-errors defer`).

### Compiler changes (`src/`)

None. The derived-schema requirement (`type Model derives schema`), generic use of `Model.schema()` from platform code
and the `Schema.decodeBytes`/`Schema.encode` API from phase 5 were enough, as were stage 4's `repeatable` and ts guard.
Checked once by hand (not in CI): the compiler from the opening commit `22c11aa` builds the form application for both
profiles from a copy with the two stage-4 dependencies removed (the manifest's `entryPolicy` and the hosts' import of
`LifecycleError`), and the terminal host's 228-command trace is byte-identical to the current compiler's.

### Gate result

| Gate item | Result |
| --- | --- |
| Identical model/message traces on both hosts for a shared corpus | **Met.** Three scripts (counter 19 commands, form 228, fatal 7) run on the terminal host (ts-node as a child process over standard input) and the browser host (ts-browser imported in process): the frames, which hold the snapshot bytes, the decoded model, the program's own view JSON, the status and the message, are equal, in ordinary+strict and optimized+deferred builds. The form trace is also checked step by step against an independent TypeScript oracle of its `update` (`Float` bits through the subnormal range to zero, a `U64` that passes 2^53 and wraps, Unicode and control characters, options, nested records, ranges and rejections). |
| Schema-derived save/restore round-trips | **Met.** Every one of the 220 successful snapshots of the form trace restores to the same snapshot, model and view; the Laminar `Snapshot` writer and the generated TypeScript `encodeInput` write identical bytes for every frame, and the program reads what the generated encoder writes (`restoreModel`); a state file carries a model between two terminal processes; six malformed snapshots and another application's snapshot are structured status-1 errors that leave the host's snapshot alone. |
| Changing `Model` invalidates generated codecs | **Met.** Seven variants of `counter`'s `Model` (field with and without a default added, renamed, removed, retyped; default changed; description changed) each change the generated `schema/model.ts`, the `Model` shape fingerprint, the `platform-schema` fingerprint and the build key (ts-browser; ts-node for one), and leave `Msg`'s codec and shape alone; a `Msg` change moves only `Msg`'s; a `view`-only change moves neither codec and does move the build key; a host-source edit changes the key but not the Laminar output. Behavior under each change is also run: a new field with a default migrates an old snapshot, a changed default applies only to a model that omits the field, and the other four changes refuse the old snapshot with the schema's own codes. |
| DOM-free renderer in CI, DOM mounting type-checked | **Met as stated.** `vdom.ts` (virtual tree, HTML, action lookup) is what the tests drive; `dom.ts` is compiled with the DOM library in the ts-browser build and a type error appended to it fails the build (tested); it is never executed. |

### Findings that affect later stages or the language

- **T1. Application-supplied types in a platform contract already work.** `requires {{ type Model derives schema }}` plus
  `Model.schema()` in `entry.lm` hands platform code a typed `Schema(model)`; the driver is generic over it
  (`Driver.step(modelSchema, msgSchema, update, view, ...)`). This is the phase-5 `Config` mechanism used twice, with
  functions over both types in the contract (`update :: (Model, Msg) ...`, `view :: (Model) ={{![]}}> Node(Msg)`).
  An application must annotate `init`, `update` and `view` with the contract's signatures: an inferred structural
  parameter does not match the nominal `Model`.
- **T2. `derive schema` is the limit on what a TEA program can say.** No lists, no unions with payloads, no
  recursion (the derive plan's documented subset): a `Msg` is a fieldless enum or a record of a kind and payload slots,
  a `Model` cannot hold a collection, and `schema-unsupported` is the diagnostic for both (tested for a list field and a
  payload union). Widening it (lists, payload unions) is compiler work in the schema derivation and its generated codecs;
  not attempted. A platform that wants collections today has the application encode them into a `String` field.
- **T3. The snapshot writer is ordinary Laminar code.** `Snapshot.lm` (about 200 lines) writes the canonical bytes of
  a `Schema.Input`, which closes the gap stage 0 named. `Float` has no bit cast: the writer takes the value apart
  arithmetically (scaling by a power of two, `Float.floor` for the significand) and round-trips every finite value
  bit for bit, **except negative zero**, which it writes as positive zero (the sign of zero is unreadable: `1.0 / -0.0`
  is a checked division by zero). A non-finite `Float` is refused by the writer (status 4 "cannot save"): `Schema.encode`
  accepts infinity, and the first draft looped forever normalizing it.
- **T4. `Float.floor` returns `Int`, and every `/` and `%` is a checked `DivisionByZero`,** including float division and a
  constant divisor; there is no exponent literal (`1.0e100` parses as a field access). Exported wrappers on the TypeScript
  profiles cannot carry an error row (V10), so each entry point in `Driver.lm` wraps its body in a catch-all (status 5);
  the contract's closed `update` row makes the application deal with its own divisions (`undeclared-throw`, tested).
- **T5. A record update consumes the record.** `Model.{{...model, f = v}}` is the update form (`=`, not `:`), and a value that
  reads `model` has to be bound with `let` first; reading `model.x` inside the update expression is `plain-lens`.
  `NegativeShift` is a checked error on `bitShiftLeft` even for a constant count.
- **T6. A view is a string at the wire, with messages inside.** A recursive union is not transferable, so `view` returns an
  ordinary `Node(Msg)` and the driver renders it to JSON; each button or checkbox carries the canonical bytes of its
  message in hex, which the host feeds to the next `platformStep`. This keeps `Msg` typed (a click cannot produce a
  value the application did not put in the view) without a callback crossing the boundary.
- **T7. Rejection and failure semantics.** `Ui.Rejected` is a checked error the driver turns into status 3 with the
  snapshot it was given (and its view re-rendered). An unexpected failure (a deferred type error in `update`) is an
  exception to the host; the TypeScript module is reusable afterwards (stage 4 E4), the host keeps its snapshot, and
  the `fatal` corpus checks that later entries run normally on both hosts.
- **T8. Shared host code is copied, and pinned.** Both hosts need one parser and snapshot reader (`view.ts`); assembly
  does not follow symlinks (stage 4 E7) and a manifest has no shared root, so the file exists twice and a test asserts
  the copies are identical. A manifest-level shared source root would remove it.
- **T9. `operations` is optional for a platform without hosted operations:** the adapters' `operations` tables are `{{}}`
  and the assembly block need not name an operations file. The browser build compiles with the DOM library; `dom.ts`
  exists only in that adapter.
- **T10. Build cost.** A ts build takes about 5.5 s, so the trace table builds each (application, profile, mode) once
  and the codec-invalidation matrix emits without building; the file takes about 4 minutes.

### Deferred, not done, not verified

- Anything in a real browser: the DOM mounting is type-checked only (event handling, focus and accessibility
  included). A browser or `jsdom` job would be the next step and is not claimed.
- Stage 4's entry guard on ts-browser (E5 asked for a browser test): the platform has no hosted operation, so no program
  can re-enter an entry and the guard cannot be exercised here.
- `Cmd`, subscriptions, text input widgets (a `Msg` with a free-text slot works, `Rename` in `form`, but `Node` has no
  input widget and a callback from a widget is not serializable), lists in a model (T2), undo beyond keeping old
  snapshots, and native, Go and Wasm hosts (rejected with the adapter list).
- Linux, Node versions other than the local one, and a snapshot larger than a few kilobytes (the writer's stack depth
  follows the longest string or record). The CI step is the first Linux run.

### Notes for later stages

- **Stage 7.** Nothing from stage 6 is needed. The snapshot-in, data-out wrapper is the shape a worker-queue host would
  also want: state as bytes owned by the host, an instance per entry.
- **Stage 8.** The two copies of `view.ts` are the kind of duplicated input a shared-root feature would remove; the
  generated schema modules (`schema/model.ts`, `schema/msg.ts`) are keyed by the `platform-schema` fingerprint, which a
  bundle's build key must keep including.

## Stage 7 findings

Built: `go-http` gained concurrent entries, and `examples/platforms/worker-queue` (see its
[Readme](../../examples/platforms/worker-queue/Readme.md)) is a new platform. Test:
`test/platforms/phase6-concurrency.test.ts` (68 tests, about 40 s with warm build caches; a step of the
`platform-extensibility` CI job with `LAMINAR_REQUIRE_CONCURRENCY=1`) and the corpus
`test/platforms/worker-queue-corpus.ts`. The stage-5 test (now 53 tests) lost its "the probe sees overlap when the lock
is removed" case (a timing probe; the barrier test replaces it) and was otherwise only retitled and given a probe patch
that matches the new host.

**`go-http`.** The single `sync.Mutex` is a semaphore of `-concurrency N` slots (default 1, so the default is the
stage-5 server). Opt-in is a host option, not a manifest field: the compiler has no notion of it and none was added.
Shared host state is stderr (`Log.line`, *synchronized*: one lock per line) and two atomic instance counters;
shutdown now prints `instances created=N destroyed=M live=K`, takes `-grace`, and exits **71** with
`shutdown: K entry abandoned` if an entry does not return in time. **`worker-queue`.** Modules `Worker` (the
checked error `[Closed, Invalid(String), Reject(String), Retry(String)]`, `cancelled`, `shutdown`, `pause`), `Log`,
`Queue` (`Message`, `publish`), `Timer` (`Tick`, `after`, `cancel`), `Stats` (`incr`, `get`: a counter shared by
every entry, synchronized) and `Driver`; three required handlers (`onMessage`, `onTimer`, `onSignal`), three wrappers
returning a closed `Reply {status, note}`; nine hosted operations. Adapters: `go-native` (executable, a fresh instance
per event, `-workers N`) and `ts-node` (embedded, `repeatable`, one thread). Both hosts speak one line protocol
(`push`, `advance`, `signal`, `drain`, `status`, `shutdown`); the clock is virtual, moved only by `advance`;
`-clock real -auto` drives the same clock from wall time.

### Compiler changes (`src/`)

None. The stage-0 contract (one entry per instance, events instead of suspended operations) needed no new runtime
mechanism: the Go lifecycle's compare-and-swap already answers an overlapping entry, the stage-4 ts-node guard
already answers a nested one, and `repeatable` embedded ts-node products already exist. (Not checked against the
opening commit's compiler, unlike stages 5 and 6: `worker-queue` uses stage 4's `entryPolicy` on ts-node, so it could not build there.)

### Gate result

| Gate item | Result |
| --- | --- |
| Shutdown with outstanding tasks: documented and tested | **Met on Go and ts-node, with different power.** Go (`worker-queue`, `-workers 3`): three entries held by a latch, `!stop`, then release: the three finish, the two undelivered messages are reported (`pending message ...`), nothing else starts, exit 0; an entry that never returns is reported (`abandoned m1 wait`, `leaks: abandoned=1`, one live instance) and the exit is 71. `go-http`: `SIGTERM` closes the listener (a connection is refused while four entries are still inside), all four complete, exit 0, `live=0`; a hung entry gives exit 71. ts-node: shutdown is observed between entries (a handler may request it); undelivered events are reported; an entry cannot be abandoned because a handler that never returns blocks the whole process. The policy (drop and report, not persist) is in the Readme. |
| Cancellation | **Met as the contract states it: cooperative, never preemptive.** `Worker.cancelled`/`Worker.pause`: on Go a polling handler returns after an external `!stop`; on ts-node only a stop the handler requested itself is visible (one thread), and `pause` answers at once. `go-http` has no poll (no measured need). |
| Re-entry during suspension | **Met on Go and ts-node.** A nested entry and a `Destroy` on a running instance are `LifecycleError` (status 3, `lifecycle`): from inside the entry (Go in both platforms, and the ts-node wrapper) and, on Go, from another goroutine while the entry is suspended in a host operation. The entry that was touched completes, and an entry on another instance runs meanwhile (`worker-queue`, two workers). Entering another instance from a hosted operation stays unspecified, as the contract says, and is not tested. |
| No host retains a borrow | **Holds by construction, not by exercising a lent handle under concurrency.** Neither platform declares a resource and Go has no lender (stage 4 E11), so there is nothing to lend or retain: a test pins that the platform sources contain no resource, borrow or `mut` parameter and that the generated Go bindings have no handle type. The stage-4 lend flag of the `sqlite-repl` C and ts-node hosts is still non-atomic and concurrent lending from several threads was not built or tested (E11's open item remains open). |
| Failure cleanup under concurrency | **Met.** `go-http` with `-concurrency 4`: 40 requests, every fourth a host panic: 500 `internal error`, the rest 200, `created=40 destroyed=40 live=0`; with the shipped trap application and `-concurrency 8`: 60 requests, 20 traps, `created=61 destroyed=61 live=0`. `worker-queue` with 6 workers: 30 traps (messages and signals) among 70 events end only their own entries (`dead ... fatal`), 40 ack, `created=70 live=0`. On ts-node (sequential) three traps (a message, a timer, a signal) leave later events running. |
| Unsupported overlap fails with the documented error on adapters that do not opt in | **Met, with a caveat on "fail".** `go-http` and `worker-queue` on Go do not overlap unless the host is started with `-concurrency N` or `-workers N`; at the default capacity a second request *waits* (that is the sequential slice, not an error), and overlap on one *instance* is `LifecycleError` whatever N is. `worker-queue` on ts-node refuses `-workers n > 1` with a usage error (exit 64) naming `LifecycleError` and answers a nested entry with it. Nothing in the manifest or the compiler declares this: it is host behavior listed in each platform's support table, and the adapters of earlier stages (`sqlite-repl` C and ts-node) are unchanged. |

### Findings that affect later work

- **J1. Overlap is proved with a barrier, never a sleep.** A test hook inside the host (a patched `Log.line` for
  `go-http`, a latch for `worker-queue`) that completes only when N entries are inside the program at once proves that
  they overlap; a hook that holds entries until a command releases them (`!hold`/`!release`, a byte on standard input
  for `go-http`) proves the shutdown and re-entry claims. The remaining timing is deadline-only: every wait is for a line
  of output or a refused connection and fails with the transcript after 60 s. The only sleeps are inside the program under
  test (`Worker.pause` waits at most 20 ms per poll; a 30 ms hold in the cap probe, which can only make that assertion
  pass vacuously, never fail it falsely).
- **J2. Out-of-band commands act when read.** `!stop`, `!release`, `!status`, `!poke` run in the reader's goroutine while an
  entry is running; ordered commands (`push`, `drain`, `shutdown`) run in order. A script piped whole must not use the
  former. The ts-node host has one thread, so it has the ordered form only.
- **J3. A host that stops listening must end the process.** The first ts-node host left a paused standard input open: a
  `shutdown` command with the writer's end still open never exited (the real-clock test hung for 208 s before the test
  helper got a deadline on exit). The host now destroys standard input in its shutdown path, and every wait in the test has
  a deadline.
- **J4. A Go unit-case checked error has no payload field.** `Worker.Closed` is `Case = 1` with no `C1V0`; payload cases are
  `C2V0`, `C3V0`, `C4V0`. A hosted operation may use an error type declared in another module (`Queue.publish` throws
  `Worker.Error`) as long as that module is imported.
- **J5. Records of strings and integers need no `mut`.** Unlike go-http's request (it holds a `Vector(U8)`), the three event
  records and the reply are plain at the wire.
- **J6. Effect rows repeat.** The contract names its row three times and the driver restates it per wrapper because a
  handler's effects must be listed (findings F4 and V5). An effect-polymorphic driver (`![...e]`) was not tried and would
  shorten both.
- **J7. Node reserves `SIGUSR1`.** The signal events are `SIGHUP` and `SIGUSR2` on both adapters; `SIGINT` and `SIGTERM` are
  shutdown. Real signals are tested once per adapter and assert the order of events, not time.
- **J8. Ordering is deterministic only at one worker.** With `-workers 1` the transcript (done lines, log lines, published ids)
  is a function of the script and is compared line for line across adapters. With N workers the tests compare sorted lines
  (ids of events published by handlers are racy, so such topics are not used there) and the synchronized counter's results as
  a set (each value of 1..200 exactly once).
- **J9. The corpus is the cross-adapter check.** Seven scripts (echo, count, chain, timers set and cancelled, bounded retry,
  reject, invalid host calls and signals; timer order and replacement; shutdown requested by a handler; an operation refused
  after shutdown; cooperative cancellation; a nested entry; three traps) give identical normalized transcripts on Go and
  ts-node, ordinary+strict and optimized+deferred. The only differences by design are the `instances:` line and the Go-only
  `destroy=lifecycle` part of the nested-entry line.

### Deferred, not done, not verified

- **A pool of instances on ts-node** (a process or module reload per concurrent entry; stage 4 E4), a `c-native` adapter for
  either platform (a C instance has the atomic state; nothing was built), and any browser host.
- **Concurrent lending**: a borrowed handle lent to entries on several threads (stage 4 E11) and a lend flag that is atomic.
- **Persistence**: undelivered messages, timers and signals are dropped at shutdown and reported, never persisted or replayed.
- **Interrupting a handler**: impossible by design; an entry that does not return is abandoned and the process exits 71.
  `Worker.pause` uses real time and is not injectable.
- **Linux, Windows and other Go or Node versions**: everything ran on macOS/arm64 with Go 1.26.3 and Node 24.13; CI is the
  first Linux run, and nothing was run on Windows (the signals do not exist there). The cold-cache duration of the new CI step
  was not measured.
- **Throughput and fairness**: nothing measures events per second, queue fairness under load, or a bounded queue.

## Stage 8 findings

Built: `cli/distribution/` (caller-side tooling; nothing under `src/` imports it) and the `cli/dist.ts` command, documented in the
[platform author guide](../platform-author-guide.md#distributing-a-platform-or-library). Pieces: a canonical **bundle archive**
(`laminar-bundle 1`, entries sorted by path, no metadata; the SHA-256 of the bytes is the package identity); a package manifest
(`laminar-package.json`: id, exact version, kind `platform` or `library`, optional platform pin, dependency edges); a project file
(`laminar.json`: the platform, direct dependencies and `id@version` sources as http(s) URLs or relative paths) and the generated
**lockfile** (`laminar.lock.json`: per package id, version, kind, hash, source, platform pin and the hash each alias resolves to);
a **fetch shim** (global `fetch` with a streamed size cap and a timeout, or a local file) and a content-addressed **blob cache**
that re-hashes on read; `lock`, `install` (online or `--offline`), `verify` and `pack` commands; and a **resolver** that gives the
existing loader a `ModuleHost` serving `import deps/<alias>/<Module>` from the importing package's locked edges, with
path-independent source ids. `laminar check|run|build|test` mount the lock when `laminar.lock.json` sits beside the application.
Fixtures: `test/platforms/phase6-distribution/` (a shared library in two versions, `A` and `B` that use it, a library pinned to
`local:restricted`, three applications). The pinned remote platform bundle is `author-walkthrough` step 2 plus a manifest (C, Go
and ts-node adapters); `restricted` is the platform a library can pin. Measured on macOS/arm64 with Go 1.26.3, Node 24.13.1 and
Apple clang 21, the 45 tests take about 7 s warm.

### Compiler changes (`src/`)

One, in `src/platform-project.ts`: the project request takes an optional `moduleHost` (default: the filesystem host, so every
existing caller is unchanged). The compiler core gained no filesystem or network access: the test walks the import closure of
`compiler-core.ts`, `frontend.ts`, `modules.ts`, `platform.ts`, `sources.ts`, `module-path.ts`, `stable-hash.ts` and
`boundary/validate.ts` (about 90 to 170 modules) and fails on any `fs`, `http(s)`, `net`, `child_process`, `os`, `path` and similar
import; asserts that none of the node-side drivers is reachable from it; that no file under `src/` imports `cli/` or the
distribution tooling or contains a network call at all; and that in the tooling only `fetch.ts` does. (Emission and assembly were
never I/O-free and are outside that set: `boundary/emit/index.ts` reaches `backends/ts/build.ts`.) `cli/laminar.ts` changed to
mount a lock and to take the test-command source id from the prepared project. Re-run for this change: `phase4`,
`stage4-commands` (one failure, the pre-existing "unknown targets and adapters fail before probing" of stage 5 H9) and
`phase6-restricted`; the long suites that call `prepareProject` (`sqlite`, `sqlite-repl`, `go-http`, `tea-ui`, `concurrency`)
were not re-run for an addition that is a default-preserving optional field.

### Gate result

| Gate item | Result |
| --- | --- |
| 8a. Content-hashed bundle archive, caller-side resolver supplying package data to the existing loader, lockfile with id, version, hash and dependency edges | **Met.** The archive is deterministic (file order does not matter, no metadata) and the reader accepts only the exact canonical encoding (14 refusal cases pinned). The resolver supplies a `ModuleHost` and source ids to the unchanged loader; the lock holds id, version, kind, hash, source, pin and per-alias hashes, serialized canonically (the same inputs in two directories give identical lockfile bytes). |
| 8b. Hash mismatch, tampered archive, missing lock entry, offline rebuild | **Met.** One changed byte anywhere in a served bundle (header, manifest, a source byte, the end marker) is `distribution/hash-mismatch` and nothing is parsed, cached or extracted; a valid archive of other content is refused identically; a changed byte through the `dist.ts install` command exits 2 and writes nothing. A tampered cache entry is an error naming the entry. A lock entry that is missing, a missing lockfile, an edited installed tree (every build re-hashes the installed directories), an unlocked `deps/` import, a stale edge and a manifest that disagrees with what asked for it each fail with their own code. An offline install from a copy of the cache fetches nothing (the server is stopped), and without the cache fails with `offline-miss`. |
| 8b. Cache keys include the content hash; extraction path never leaks into identity | **Met for locked projects** (S1). A `distribution` fingerprint (id, version and hash of the platform and every library) joins the build-key inputs. Two project directories, two cache locations and two machines give identical ABI and lowering fingerprints, identical emitted files and an assembly-cache hit (`miss` then `hit`), and no generated file contains any location. |
| 8c. Same hash unifies nominal identity; different hashes stay distinct with a clear diagnostic | **Met.** Through `A` and `B` the same-hash `Shared.Token` is one source id and one type, and the program runs (`value 8`). With `B` on `shared@1.1.0` the same call is a `type-mismatch`, and `explainDiagnostics` adds the package, both hashes and versions and who requires each. Without the note the checker alone says only that two same-named types differ. |
| Local static HTTP server, no external network | **Met.** `node:http` on `127.0.0.1:0` inside the test. |
| Gate: a pinned remote platform bundle builds reproducibly from the lockfile on all supported adapters | **Met on C, Go and ts-node** on this machine: lock and install over HTTP in one directory, then a second directory with only the lockfile and a copy of the cache, offline. Both build and run (`hello from a locked platform`), with equal assembly fingerprints, equal staged inventories and equal lowering keys. Go and ts-node executables are byte-identical; **a C executable is not** (S8). |
| Gate: changing one byte fails before checking | **Met** (above), including through the CLI. |
| Gate: no compiler-core module gains filesystem or network access | **Met and tested** (import-closure test above). |

### Findings

- **S1. The path leak was the application's source id, so path independence is caller-side and opt-in.** Stage 0 (V12) saw
  different ABI and lowering keys for the same sources in two roots. Dumping the checked program showed every occurrence of the
  root in the application's own ids (`module/<encoded path>@main/...`, hundreds of occurrences in a hello program, plus `sourceId`); the platform's modules were
  never the problem because their ids come from the declared id (`package/<id>/...`). Giving the application root and its
  local modules a root-relative id (`app:main.lm`) made the ABI key, the lowering key and the emitted files equal across roots on
  all three profiles. That is done by the caller (`sourceId` plus a module host), not by default, because a different id changes
  nothing else and the existing tests and CLI keep the old ids; so **a project without a lockfile keeps the V12 behavior** and a
  test pins it (named id: keys differ; root-relative id: equal). The stage 0 alternative (mount a bundle at a path derived from its
  hash) was not needed: bundles are mounted under the project and their paths never become identity.
- **S2. The loader had no notion of a library package.** Libraries were only local relative imports. The new import form
  `import deps/<alias>/<Module>` is resolved entirely in the caller's `ModuleHost` (no loader change): the platform's
  `resolveImport` calls the host for every non-platform path and checks only that the lexical and canonical paths lie inside the
  application directory, so installed packages must live under the application's directory (`laminar_modules/`), and the lock and
  the application file sit together. The host maps the alias through the importer's edges (the application's from the lock, a
  library's from its manifest), serves only files inside the target package, and refuses a library's imports of another package,
  the platform or the application (`deps/shared/../../platform/Console` is `Import escapes package`).
- **S3. Package identity is declared id plus content hash, assembled from two places.** Library source ids are
  `bundle/<id>@<hash>/<path>`. The platform keeps `package/<platform id>/<path>` (unchanged, so nothing about platform identity
  moved) and its hash enters the build key through the `distribution` fingerprint beside the content-based `platform-package` and
  `platform-schema` ones (the stage 6 note: a bundle's key keeps the schema fingerprint; it does).
- **S4. Directory names cannot be imports.** A store directory is named by its hash, which may start with a digit, and import
  paths need lowercase directory names, so `laminar_modules` content is unreachable by path anyway. The host's refusal is a
  second layer (and the only one for `laminar_modules/platform`, which the platform loader already blocks for non-owned files).
- **S5. One platform per project, at a fixed path.** The platform extracts to `laminar_modules/platform`, so the application
  header is constant text (`platform "./laminar_modules/platform"`) and the same on every machine; libraries extract to
  `laminar_modules/store/<hash>`. `install` replaces a directory with a fresh extraction (never merges) and removes any store
  entry the lock does not list.
- **S6. Platform pinning for libraries (stage 2, R6) is a manifest field, checked at lock and install.** A library's `"platform"`
  names the platform id it was written for; a lock whose platform differs fails with `distribution/platform-mismatch` naming both
  identities and the library. The pin is a manifest declaration, not something the checker verifies (a library is still checked
  against whatever platform is selected), and an unpinned library behaves as before. Open question 6 closes: per application,
  with the pin carried in the lock entry.
- **S7. The lockfile is per application and deliberately small.** One platform, root aliases, and a package list with a hash
  edge per alias; versions are exact (no ranges), cycles and missing entries are errors, and equal inputs serialize to equal
  bytes. A package's manifest must match its lock entry on id, version, kind, edge set and pin (`lock-stale`).
- **S8. A C executable is not byte-reproducible.** Building the same project twice into two directories with the cache off gives
  two different `bin/program` hashes on macOS/arm64 with Apple clang (the strings do not contain the temporary directory; the cause
  was not isolated: a linker or object-metadata property). Go and ts-node executables were identical across two machines in the
  test. Reproducibility is therefore claimed for keys, staged sources, recipes and behavior on every adapter and byte-identical
  output only for Go and ts-node. Not checked on Linux.
- **S9. Mixed process and server tests need an asynchronous spawn.** A `spawnSync` of the command while the in-process bundle
  server is up starves the server and every request times out (the first CLI test took 30 s to fail); the command tests use
  `spawn` and await the exit.
- **S10. The `distribution` fingerprint covers every locked package, used or not.** An unused library in the lock changes the key.
  That is conservative on purpose (the key stays a function of the lock); a finer key would need the checker to report which
  packages a build used.

### Deferred, not done, not verified

- A real remote host, a registry, version ranges or a solver, signatures or a transparency log, authentication, and `https`
  policy beyond the runtime's `fetch` (the tests use plain `http` on loopback). `file:` and relative paths are supported as sources.
- Making root-relative application ids the default. That is the real fix for V12 outside locked projects; it touches every
  `sourceId` caller and was not attempted.
- A command that edits `laminar.json`, updates one package or prunes the cache; the hash-named cache grows without bound.
- Windows (paths, symlink policy and case folding are checked but nothing ran there), Linux (the first CI run is the real
  check of the C and Go builds and the C reproducibility note), and bundles of host sources shared between packages (stage 4 E7:
  assembly does not follow symlinks, so a shared source is copied into each bundle).
- Library bundles carrying foreign code (a library with host sources) and a library that needs a specific platform *version*; the
  pin is by id only.
- The new CI step has not run (the workflow edit is untested).

## Phase 6 status

Written at the close of stage 8 from the stage findings; "met" means a test in this repository passes locally on macOS/arm64
(Go 1.26.3, Node 24.13.1, Bun 1.4.2, Apple clang 21), not that CI has run.

| Parent gate | Status | What narrows or leaves it open |
| --- | --- | --- |
| 1. A host operation is added with `src/` unchanged, enforced by a CI check | **Met** | Stage 1 builds `author-walkthrough` steps 1 and 2 (C, Go, ts-node) with the compiler extracted from the opening commit; stage 3 does the same for `Db.busyTimeout`, on C and ts-node only (the sqlite Go adapter was not built). The job runs only with full git history. |
| 2. Both boundaries (declarations versus compiler work) are in a platform-author guide | **Met** | The guide has the wire subset and the table of diagnostics for what needs compiler work, and a section per stage. |
| 3. A platform exercises each of dependent long-lived resources, repeated entry with a host-owned handle, and a single-backend platform with a clear rejection | **Met, narrowed** | `sqlite` (dependent `Db`/`Stmt`) and `sqlite-repl` (borrowed host-owned `Db`) run on **C and ts-node only**; `--target go` is rejected (`platform/unsupported-adapter` and `boundary/unsupported-lending`). `go-http` and the sqlite rejection give the single-backend case. Stage 3's clause "adding the Go adapter needed no change to the C adapter or contract" is untested. |
| 4. A pinned remote bundle builds reproducibly from a lockfile and fails clearly on hash mismatch | **Met, narrowed** | Local loopback HTTP only, no registry, signatures or version ranges; reproducible on C, Go and ts-node by keys, staged inventory and behavior, byte-identical executables only for Go and ts-node; path-independent keys only for projects with a lockfile (S1). |

Track results: **A (extensibility)** met by stages 1 and 3. **B (richer domains)** built for resources, lending, request handlers,
snapshots and host-triggered callbacks, with the limits below. **C (distribution)** met as above.

Open or deferred, from the stage findings:

- **Nothing in CI has run.** The `platform-extensibility` job's phase-6 steps (stages 1 to 8) and phase 5's `wasm-browser` job have
  never executed; every phase-6 result is from one macOS/arm64 machine. No Linux or glibc build (the SQLite wrapper's GCC pragmas,
  stage 3 G3, and the C reproducibility note, S8), no Windows, no other Go or Node version, cold-cache CI durations unmeasured
  (the `sqlite` and `tea-ui` files take minutes).
- **Go.** No `sqlite` Go adapter (the vendoring measurement and its reasons are in stage 3), no Go lender or `repeatable` lifecycle
  (stage 4 E11), no C adapter for `go-http` or `worker-queue`.
- **Concurrency.** Concurrent lending of one host-owned handle across threads is unbuilt and untested (the C lend flag is not
  atomic); a ts-node instance pool does not exist; persistence of undelivered events and interrupting a handler are out of scope;
  throughput and fairness are unmeasured.
- **Browsers.** `tea-ui`'s DOM mounting is type-checked and never executed; the stage 4 re-entry guard has no ts-browser test.
- **Compiler gaps recorded, not fixed:** application-root diagnostics are positioned in rewritten text (stage 2 R1); the C include
  scanner refuses real-world sources (G1, worked around by a pinned rewrite of the vendored amalgamation, whose provenance is a
  registry copy and not sqlite.org's, G2); a C host failure reaches `main` without its message (G4); `derive schema` carries no
  lists, payload unions or recursion (T2); the wire subset is unchanged (payload unions, `Option`, `List`, typed vectors,
  callbacks stay compiler work); path-independent keys outside locked projects (S1); `Float` negative zero in `tea-ui` snapshots
  (T3); two copies of shared host sources (E7, T8).
- **Not claimed:** allocator or scheduler extensions, general foreign-retained closures, a registry, arbitrary build scripts,
  composing several selected platforms in one application, `sqlite` read-only mode (open question 2) and `Db.queryAs`.
