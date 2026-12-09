# Design note: borrowed lending to repeated entries

Status: design note (2026-12-08), written in stage 0 of
[platforms phase 6](platforms-plan-phase6.md). It turns settled decision 4 into the rules stage 4
(`sqlite-repl`) implements and stage 6 (`tea-ui`) consumes. Evidence is the stage-0 fixture in
`test/platforms/phase6-stage0` (see the plan's "Stage 0 findings").

## What is being lent

A **host-owned** resource (a database connection the host opened, owns and will close) is lent to
one entry call as a **borrow**: a call-scoped `~R` parameter of an exported wrapper, in the same
sense that `~Canvas` is a call-scoped borrow of a hosted operation today. The direction is
reversed (the host passes the handle in, the program passes it on to hosted operations), but
the contract is identical: valid for the synchronous call, never stored, never released by the
program.

```text
// entry.lm (platform code)
platformHandle :: (~Db, String) ={!Sql.Read, !Sql.Write}> String     // all checked errors caught inside
```

The host opens the database with its own code (it is the host's resource table; no Laminar
operation is involved), calls `app_handle(instance, db_handle, request, &out)` repeatedly, and
closes the database itself. **No generated open/close bindings are needed**: the plan's earlier
phrase "generated host-facing `open`/`close` bindings" is dropped, because opening and closing a
connection are host operations by definition. What the compiler must add is only the wrapper
parameter kind.

## Rules

1. **Borrowed only.** An exported wrapper may take a resource only as a `~R` parameter, in ABI 2
   (resources keep their ABI-2 requirement), at the top level of the signature. Owned `mut R`
   wrapper parameters, resources in records or error payloads, and any resource in a wrapper
   *result* stay rejected (`boundary/resource-placement`, `boundary/lens`). The program can neither
   consume the handle (a borrowed lens must be restored) nor return it.
2. **No retention by the program.** The checker already enforces this: a borrow cannot be stored in
   a record or captured by a closure (`borrowed-capture`), cannot be consumed (`unrestored-lens`),
   and cannot be duplicated (`dup-linear`). Stage-0 fixture cases cover each.
3. **No retention by the host past the call.** The program holds the handle only for the call, and
   the host never receives a borrow back (wrapper results cannot carry one), so there is nothing
   for the host to retain except the handle value it already owns. Using that value after it has
   closed the resource is a host-table concern (rule 5).
4. **Entries on one instance are sequential; overlap is rejected.** An instance serves one entry at
   a time. A second entry while one runs (concurrent or re-entrant from a hosted operation) gets
   the existing `LifecycleError` outcome ("entry is not available"). C and Go already do this
   (atomic state, tested); ts-node has no guard today (see the compiler changes below).
5. **Stale and foreign handles are host-detected misuse.** The compiler cannot validate a handle
   the host passes in. Hosts must:
   - tag handles with a generation (stage 0 verified bit 63 plus a 31-bit generation plus an index
     round-trips as `uint64` on C and Go and as a `bigint` above 2^53 on ts-node);
   - include a **resource-type tag** in the handle, so a `Stmt` handle passed where a `Db` is
     expected is a misuse and not an aliasing bug;
   - report misuse as a checked error where the operation has an error channel and a distinct
     host failure (exit 70) where it does not (`log`, `liveStatements`-style reads), as decision 6
     says.
6. **A failing entry does not poison later ones; a fatal one does.** The existing `repeatable`
   semantics apply unchanged: a successful completion resets the instance to `Ready`, a checked
   error escaping as data is a successful completion, a fatal outcome poisons the instance. The
   host-owned database outlives the instance, so after a fatal the host replaces the instance and
   reuses the same handle. A transaction left open by a fatal is the host's to roll back before
   reuse (a trap runs no cleanup; stage 0 observed `ROLLBACK` not being issued after a deferred type
   error or a host fatal).
7. **Wrappers return data, never throw.** ts-node rejects any thrown error in an exported wrapper
   (`ts-export`: "a host cannot catch yet"), while C and Go would transport a declared error. For
   one portable contract, a lent-handle wrapper catches every checked error itself and returns a
   record or string (for example `{ok: Bool, body: String}`), so ts-node needs no change.
8. **Lending is exclusive per resource unless the platform says otherwise.** Two instances may
   hold the same handle concurrently only if the host's table is synchronized (see the concurrency
   note). The `sqlite` host serializes per connection and answers a second concurrent borrow of a
   connection with `Misuse("connection in use")`.

## Compiler changes this note commits stage 4 to

| Change | Where | Notes |
| --- | --- | --- |
| Accept `~R` on a `wrapper`-role parameter for ABI 2 | `src/boundary/transfer.ts` (`allowBorrow` is true only for operations today) | Still top-level, parameters only, never results. |
| Marshal the handle into the borrow lens on entry | C/Go wrapper lowering and `src/backends/ts/lower.ts` (exports currently reject any lens or resource at lines around 373-381) | C/Go: `uint64_t`/`uint64` parameter; ts-node: `bigint`. The internal form is the one-case resource wrapper plus the ordinary lens (phase 5 finding). |
| Make `repeatable` available to native and node products | `conventionsFor` in `src/boundary/types.ts` (entry policy is "declared by the profile, not the platform" today, and only browser profiles are `repeatable`) | Proposal: a platform manifest field `entryPolicy` on an adapter whose product is `embedded` (a host that calls the wrapper itself), validated against the profile. Executable products stay `single`. |
| ts-node re-entry guard | generated TypeScript entry wrapper | Stage 0 observed unbounded recursion when a hosted operation re-entered `platformRun` (it recursed until the host table filled); C and Go return `LifecycleError`. A guard makes all adapters agree. |
| Diagnostics | boundary | New codes only for the wrapper cases; reuse `boundary/lens` for results. |

Anything not in this table (resources in records, owned wrapper parameters, retained borrows) is
not implemented by this phase.

**Implemented in stage 4** (see the plan's [Stage 4 findings](platforms-plan-phase6.md#stage-4-findings)
for what differed): the first four rows, for the C and TypeScript profiles. The manifest field is
`entryPolicy` on an adapter (`single` or `repeatable`), valid for `repeatable` only on an `embedded`
product and not on `go-native`; the Go entry conversion and Go lifecycle are not written, and a Go
adapter gets `boundary/unsupported-lending` or `platform/entry-policy`. No new diagnostic code was
needed for the wrapper cases: a `~R` parameter is accepted, and `mut R` parameters and resource
results keep `boundary/resource-placement`.

## Alternatives considered

- **Pass the handle as a plain `U64` and recover a resource in Laminar.** Rejected: it forges a
  resource, defeating the no-forgery rule the compiler enforces (`phase5-resources` covers the
  forged constructor).
- **Let the program own the connection across entries (instance state).** Rejected: Laminar has no
  mutable global state, and an owned resource cannot be live across a throwing call except in a
  guarded scope; a persistent owned resource would not survive an entry.
- **A host-held serialized snapshot instead of a handle.** This is the answer for *Laminar-owned
  data* such as the `tea-ui` model (below), not for host-owned resources such as a connection.

## Consequence for `tea-ui` (stage 6)

A `Model` is Laminar data, not a host resource, so lending does not apply: the host cannot hold a
handle to something the program owns across entries. Stage 6 therefore uses **serialized
snapshots**: `Schema.encode(schema, model)` produces the portable `Input` tree in Laminar today,
and `Schema.decodeBytes`/`Schema.decode` restore it. The only missing piece is a Laminar-side
`Input` to bytes (or JSON text) writer; the canonical byte format already exists in the generated
JS encoder, and the writer is ordinary platform library code, not compiler work. Stage 6 does not
depend on this note's compiler changes; it may use them for a host-owned DOM or canvas resource.
