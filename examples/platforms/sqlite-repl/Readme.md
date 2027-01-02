# `sqlite-repl`: a host-owned database lent to repeated entries

Platforms phase 6, stage 4 ([plan](../../../docs/done/platforms-plan-phase6.md),
[borrowed lending](../../../docs/done/platforms-phase6-borrowed-lending.md)). The platform
`local:sqlite-repl` is a product of the [`sqlite`](../sqlite/Readme.md) platform in which the
**embedding host** owns the database: it opens a file once, calls the program's `handle` once per
request with the connection lent as a borrowed handle, and closes it itself. The program can use
the connection for the duration of one call and can neither keep, duplicate, release nor open one.

| Directory   | Contents                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/` | The request contract, `Log`, `Driver`, the embedding hosts, and the public database modules selected from [`sqlite-core`](../sqlite-core/Readme.md) |
| `apps/`     | `repl.lm`, a small SQL request handler, and `trap.lm`, the same plus a deliberate trap                                                              |

Tests: `test/platforms/phase6-sqlite-repl.test.ts` (CI job `platform-extensibility`). As in `sqlite`,
hosts are trusted foreign code: handle checks catch mistakes and are not a sandbox.

## What is new compared with `sqlite`

This is the first phase-6 stage that changes the compiler. The platform itself is declarations
and adapters; three compiler capabilities make the product possible (details in the plan's
[Stage 4 findings](../../../docs/done/platforms-plan-phase6.md#stage-4-findings)):

- **A borrowed resource parameter on an exported wrapper.** `platformHandle(mut ~db, request)` takes the
  host's handle as `mut ~Db`. Owned (`mut Db`) parameters, resources in records and any resource result
  stay rejected (`boundary/resource-placement`).
- **`entryPolicy` on an adapter.** `"product": "embedded"` plus `"entryPolicy": "repeatable"`: after
  an entry that ends normally the instance is ready again. An embedded product or a C or
  Go executable may declare it; any other executable's startup makes one entry (`platform/entry-policy`).
- **A ts-node re-entry guard.** An exported wrapper entered while another entry is running throws
  `LifecycleError("entry is not available")`, as C returns `LM_STATUS_LIFECYCLE_ERROR` with the same
  message.

Not advertised: Go (as in `sqlite`; the Go entry conversion for a borrowed handle is not written, so it
is rejected with `boundary/unsupported-lending`), Windows, browsers.

## Contract

```text
platform "local:sqlite-repl"
uses { sql: "../../sqlite-core/platform" [Sql, Db, Stmt, Value, Query] }
requires {
    handle :: (mut ~Db, String) ={Db.Error, !Sql.Read, !Sql.Write, !Log.Write}> String
}
exposes [sql.Sql, sql.Db, sql.Stmt, sql.Value, sql.Query, Log, Driver]
```

An application writes `handle` with that exact signature (a function taking a borrowed resource
must restate the contract's thrown-error row; annotate it so a mismatch is reported in your own
text). The complete database API is linked. The contract omits `!Sql.Open`, so the application cannot
use operations that require it, including `Db.open`.

Every request runs in `Db.transaction` inside the driver (`Driver.respond`): a request that returns
commits, and a checked `Db.Error` rolls the whole request back and comes back as a reply. The
wrapper therefore never throws (ts-node rejects a thrown error in an exported wrapper, so one
portable contract returns data):

| `code` | meaning                                                                        | `body`                       |
| ------ | ------------------------------------------------------------------------------ | ---------------------------- |
| 0      | ok                                                                             | the string `handle` returned |
| 1 .. 6 | the `Db.Failure` case: `Syntax`, `Constraint`, `Busy`, `Misuse`, `Io`, `Range` | the engine's message         |

## The embedding host and its protocol

Both hosts (`platform/host/c/main.c`, `platform/host/ts/driver.ts`) are line-oriented repls with
the same protocol, so one script runs on both. Usage: `program [database-file]` (`:memory:` when
absent), requests on stdin, replies on stdout, diagnostics on stderr. The ts-node host reads
standard input whole before the first request; the C host reads line by line. In a request, `\n`
and `\\` are escapes for a newline and a backslash, and replies are escaped the same way.

Each driver opens the database, lends it for each request, performs entry cleanup after each
request that ran, and closes the database at shutdown. The driver prints all protocol output and
leak reports. The ts-node driver imports the lifecycle helpers through
`./laminar_generated/operations/sql.js`.
The C driver calls its local SQLite implementation and binds the full database API under the
`sql_` symbols.

| Input line                | Reply line(s)                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| a request                 | `ok <body>`, or `error <Case> <message>` for a checked error, or `fatal`                                                             |
| `!close`                  | `closed <n>` (statements live when it closes: always 0, see below), or `refused stale database handle` / `refused connection in use` |
| `!open`                   | `opened` (a new handle for the same file)                                                                                            |
| `!stale <request>`        | the request entered with the most recently closed handle and **without** the host's own check, as a buggy host would                 |
| `!wrongkind <request>`    | the request entered with a statement-kind forgery of the database handle                                                             |
| `!hook none\|same\|other` | `hook <mode>`; while a request calls `Log.line`, the host starts a nested entry (see below)                                          |
| `!live`                   | `live db=<n> stmt=<m>`                                                                                                               |
| `!quit`                   | ends the session (so does end of input)                                                                                              |

The program's own reserved requests (in `repl.lm`) begin with `!`: `!ping`, `!changes`, `!log`.
Any other text is SQL: if its first statement returns columns the reply is the rows (`|` between
values, `\n` between rows), otherwise every statement runs and the reply is `ok <changes>`.

A statement that a request leaves live is finalized when that request ends, so no statement is live
between requests and `!close` always reports `closed 0`. The leak is still counted: at the end
`leaks: db=0 stmt=N` goes to stderr and the exit status is 71, even if `!close` ran first. A statement
left by a request that trapped is also finalized when the request ends, and it is reported as
`reclaimed: N statement(s)` on stderr without counting toward the exit status. At the end the host
closes what it opened.

## Lifetime rules (what the gate pins)

- **Sequential entries on one instance.** After a request that ends normally (including one whose
  checked error came back as data) the instance serves the next. State written by one request is
  there for the next; the file outlives the process.
- **A failing request leaves no trace and does not poison later ones.** The driver's transaction
  rolls back to where the request began.
- **Stale and closed handles are detected.** Handles are `uint64`: a tag bit, a resource-kind bit
  (database or statement), a 30-bit generation and a table index. A closed handle, a handle of a
  reused slot, and a statement handle used as a database are all `Misuse("stale database handle")`
  from the first hosted operation (the driver's savepoint), as data in the reply. The host also
  checks before lending (`refused stale database handle`); `!stale` and `!wrongkind` bypass that
  check to show the program-side detection.
- **Overlapping entries are rejected with documented errors.**
    - The instance refuses an entry while one runs (the tests start a nested entry from `Log.line`; the
      C check is atomic, so a second thread would get the same answer, which is not tested here):
      C returns `LM_STATUS_LIFECYCLE_ERROR`, ts-node throws `LifecycleError`; the message is `entry is
      not available` on both (`nested lifecycle entry is not available` in the repl's output, with
      `!hook other`, which lends a second database so the instance check is reached).
    - The host refuses to lend a connection an entry already holds: `connection in use`
      (`nested refused connection in use` with `!hook same`). The outer request then completes
      normally and the next one runs. The lend flag is per connection, not per instance.
- **An unexpected failure is the host's to clean up.** A trap (here a deferred type error in
  `trap.lm`) or a host failure runs no Laminar cleanup. The host prints `fatal`, destroys the poisoned
  C instance and creates a new one, finalizes the statements the entry left live and rolls back the
  open transaction, then continues with the same database handle. On ts-node the module is not
  poisoned (a thrown error leaves it usable), so the host only does the clean-up; treat that as
  the one adapter difference.
- Every `Log.line` is on stderr as `log: <text>`.

## Differences from `sqlite`

Both platforms use [`sqlite-core`](../sqlite-core/Readme.md) for the database modules and ts-node
operations. The REPL supplies its own `Log` and `Driver`, with a repeatable embedded entry and an
application contract that omits `!Sql.Open`. The C adapters retain local implementations and use
the same vendored SQLite amalgamation.
