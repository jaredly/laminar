# Plan: platforms phase 6 — richer domains, platform-author extensibility and distribution

Status: draft (2026-12-08). Implements
[phase 6 of the platforms plan](platforms-plan.md#phase-6-richer-domains-and-distribution).
Phases 1–5 are complete (the phase-5 `wasm-browser` CI job has not run yet; see
[phase 5](platforms-plan-phase5.md)). This file turns the parent's phase-6 paragraph and gate into
an implementation sequence and a set of example platforms that prove the system's flexibility.
Names, formats and file layouts below are proposals for this phase, not claims about the current
tree. Items marked **verify** are assumptions about existing code to be checked before the stage
that depends on them.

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

Not in this phase unless a stage below says so: allocator or scheduler extensions (consider only
with a measured domain use case), browser adapters for new platforms, general foreign-retained
closures, a registry, arbitrary build scripts, and composing several selected platforms in one
application (the parent rejects that design).

## What exists now (verify at start)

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
failure keeps 70). A `Console` module is copied from `portable-cli` for output; **verify** that
reuse works with the existing module and effect-identity rules.

### Hosted operations (about 20, all within the wire subset)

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

- `Db.close` with live statements returns checked `Misuse("statements outstanding: n")` and leaves
  the `Db` open; the driver finalizes through the normal cleanup path. **Verify** whether a
  consuming operation can report failure without losing the handle; if not, `close` always succeeds
  and force-finalizes, with the host reporting the count through a diagnostic channel.
- Use after release, or of a `Stmt` after its `Db` closed, is a host-detected misuse.
- At shutdown any live resource is reported by the host as a leak (stderr and a nonzero exit in a
  test mode).

### Transactions

```text
impl Db {
    fn transaction(~db, body: (~Db) ={e}> a) ={Db.Error, e, !Sql.Write}> a   // propagates e
}
```

`BEGIN`, run `body`, `COMMIT` on success, `ROLLBACK` on any checked error then re-raise; nested
transactions use savepoints named by depth; a failing `ROLLBACK` must not mask the original error.
**Verify** that the effect row `e` can be abstracted over a callback in a platform signature, and
whether traps run the same cleanup as checked errors (if not, the contract states that a trap
abandons the transaction and the host rolls back on close).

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

Each stage names its gate. Stages 1–3 and 5 are intended to leave `src/` untouched; CI compares
against the commit that opened phase 6.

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

### Stage 1 — author walkthrough and extensibility CI check

Build `author-walkthrough` with C, Go and ts-node adapters. Step 1 adds a scalar operation;
step 2 adds an operation with a checked error and a string result; step 3 attempts a payload union
and records, with diagnostics, exactly why it needs compiler work. Add the CI check asserting
steps 1–2 leave `src/` untouched. Start the platform-author guide from this material.

Gate: parent decision-6 gate part one is met, with the second half documented.

### Stage 2 — restricted platform and authority tests

Build `restricted` and a hostile-library fixture that tries ambient authority through aliases,
re-exports, first-class values, dependencies and `needs`/`inject`. Also cover the cross-platform
library cases (#8): callback-based library works under three platforms; a platform-importing
library is rejected under a different platform identity with a source-linked diagnostic.

Gate: every escape attempt is rejected at checking time with a diagnostic naming the boundary
violated; no host toolchain is needed for these tests.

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
under a single lock (sequential). Verify `--target native` is rejected before any tool probing
with the Go-only support list.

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

1. Can a consuming resource operation fail without losing its handle? (Stage 0; shapes `close`.)
2. Read-only versus read-write at the contract level, with restricted effects, for `sqlite`.
3. Whether concurrent entries run on a fresh task or an isolated runtime instance (decision 5).
4. Whether `tea-ui` keeps the model as a host-held handle or a serialized snapshot.
5. Statement caching in `sqlite`: none, or an explicit reuse API (measure with `report`).
6. Lockfile granularity: per application or per platform, and how to represent platform-specific
   library dependencies pinned to a selected platform identity.

## Deferred

- Allocator and scheduler extensions; need a measured domain use case.
- User-defined SQL functions, collations and hooks (foreign-retained closures).
- Browser adapters for `sqlite`, `go-http` or `worker-queue`.
- Typed `Vector(Row)` transport and blob streaming.
- A registry, semantic-version resolution and prebuilt foreign objects.
