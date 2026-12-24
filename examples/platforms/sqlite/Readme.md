# `sqlite`: a database platform with dependent, long-lived resources

Platforms phase 6, stage 3 ([plan](../../../docs/done/platforms-plan-phase6.md)). The platform
`local:sqlite` gives an application a SQLite connection (`Db`) and prepared statements (`Stmt`) as
linear resources, typed bind and column calls, and ordinary Laminar code on top of them
(`Query`, `Value`, `Db.transaction`). It is the phase's model of a platform whose natural data does
not fit the wire subset: rows and column values cross the boundary one typed call at a time, not as
a `Vector(Row)`.

| Directory | Contents |
| --- | --- |
| `platform/` | The package: `Sql`, `Db`, `Stmt`, `Value`, `Query`, `Console` (public), `Diag` (bound, not exposed), `Driver`, and both adapters, each split into a part and a shell (below) |
| `apps/` | The proof applications and conformance corpus programs (`notes`, `bank`, ...) |
| `leaky/` | Malformed programs the checker must reject, and two accepted controls |
| `tools/` | `vendor-sqlite.ts`, which derives the vendored SQLite sources from the pinned original |

Tests: `test/platforms/phase6-sqlite.test.ts` and the corpus `test/platforms/sqlite-corpus.ts`
(`bun test test/platforms/phase6-sqlite.test.ts`; CI job `platform-extensibility`).

## Adapters, and what is not advertised

| Profile | Implementation | Notes |
| --- | --- | --- |
| `c-native` | SQLite 3.53.3 amalgamation vendored under `platform/host/c/vendor/` | No system library: nothing links `libsqlite3`. Compile-time options live in `host/c/sqlite_amalgamation.c`. See `vendor/Readme.md` for provenance. |
| `ts-node` | Node's built-in `node:sqlite` | Needs Node 24 or newer (checked at start-up). The module is experimental; its warning is suppressed so stderr matches the C adapter. The SQLite version is whatever Node embeds (3.51.2 in 24.13). |

There is **no Go adapter**. The plan made it conditional on vendoring `modernc.org/sqlite`, whose
per-platform generated sources are hundreds of megabytes in the module cache; it could not be
vendored, built or tested in the environment this stage ran in, so it is not advertised and
`--target go` fails with `platform/unsupported-adapter` listing the two adapters above. Nothing
else is advertised that CI does not run: no Windows, no browser, no URI database names
(`file:...`), no loadable extensions, no read-only open mode.

## Host layout: part and shell

Each adapter is split in two. The part holds the SQLite operations and the lifecycle; the shell holds
startup, the console, the leak report and the exit status.

| Files | Role |
| --- | --- |
| `host/c/sqlite_part.c`, `sqlite_part.h`, `sqlite_part_internal.h`; `host/ts/sqlite_part.ts` | The part: the operations of `Db` and `Stmt` except `open` and `close`, lending, and the lifecycle (`entry_end`, `destroy`). Byte-identical with `sqlite-repl`. |
| `host/c/sqlite_open.c`, `sqlite_open.h`; `host/ts/sqlite_open.ts` | `Db.open` and `Db.close`. Only this platform includes them. |
| `host/c/main.c`; `host/ts/host.ts`, `driver.ts` | The shell: `Console`, `Diag`, the run, the `leaks:` line and the exit status. |

The shell creates the part, binds it, runs the program once, calls `entry_end` (which reclaims what
the run left open and returns the counts), prints `fatal:` and then `leaks:` on stderr, and destroys the
part. The part is shared with `sqlite-repl` as a copy, and a test keeps the two byte-identical.

## Contract

```text
platform "local:sqlite"
requires {
    main :: (mut ~Db) ={Db.Error, Console.OutputError, !Sql.Read, !Sql.Write, !Sql.Open, !Console.Stdout}> ()
}
exposes [Sql, Db, Stmt, Value, Query, Console, Driver]
```

The driver opens the database named by the first command-line argument (`:memory:` when there is
none), lends it to `main` as the borrowed `mut ~Db`, closes it afterwards and reports an escaped
`Db.Error` on stderr with exit status 65. An unexpected failure is 70, a failed `Console.line` is 74,
and a run that otherwise succeeded but left a database or statement open is 71 with a
`leaks: db=N stmt=M` line on stderr.

**The application must restate this `main` signature** (stage-0 finding F4: a function that takes a
borrowed resource must match the contract's thrown-error row exactly), with an `import` for every
module whose effect it names, and it must annotate it (stage-2 finding R1: a contract mismatch on an
unannotated `main` is reported inside the linked wrapper). The template:

```laminar
app { pf: platform "../platform" }
import pf.Console
import pf.Db
import pf.Sql

main :: (mut ~Db) ={Db.Error, Console.OutputError, !Sql.Read, !Sql.Write, !Sql.Open, !Console.Stdout}> ()
fn main(mut ~db) {
    Console.line("hello")
}
```

Modules: `Db` declares the resource, `Db.Error`, `Db.Failure`, `exec`, `changes`, `lastInsertId`, `inTransaction`,
`liveStatements`, `withSecond` and `transaction`; `Stmt` declares the resource, the typed `bind*` and
`column*` calls, `step`, `reset`, `finalize` and the ownership-taking lens producer `scoped`; `Query`
(`query`, `execute`, `row`, `bindAll`) and `Value` (`Null`, `Integer`, `Real`, `Text`, `Blob`) are
ordinary Laminar. A module may publish only the resource named like itself (stage-0 finding V1), so
anything that mentions both resources lives in `Stmt` or `Query`.

## Lifetime and error rules

- Statements are scoped with `let s = ~Stmt.scoped(Stmt.prepare(~db, sql))`. `scoped` takes
  ownership of the prepared statement and uses `lens s <- stmt` with `finalize(s)` as its cleanup.
  Scope exit and checked errors end the lens and finalize the statement automatically. Prepare
  before entering the producer: it takes no database borrow, so the database stays usable and any
  number of statement lenses can coexist without callback helpers. For example:

  ```text
  {
      let first = ~Stmt.scoped(Stmt.prepare(~db, "SELECT 1"))
      let second = ~Stmt.scoped(Stmt.prepare(~db, "SELECT 2"))
      Stmt.step(~first)
      Stmt.step(~second)
  } // both statements are finalized, including if the second prepare or either step throws
  ```

  The host still ties each statement to its database; the statement lens does not retain a parent
  borrow. Keep statements inside their connection's lifetime. `Db.withSecond` retains its callback
  API because closing a connection can report a checked error; lens cleanups cannot throw.
- `Db.close` always releases. A statement still live host-side when the database closes is
  finalized first and then reported as `Misuse("statements outstanding: n")`.
- A handle used after release or after its owner closed is a host-detected misuse: a checked
  `Misuse("stale ... handle")` where the operation has an error channel, otherwise an unexpected
  failure (70). Handles are `uint64`: a tag bit, a resource-kind bit, a 30-bit generation and a table
  index, so a reused slot never answers to an old handle.
- A deferred type error, a host failure and a host exception are not checked errors. They run no
  Laminar cleanup; the host reclaims what it found open (closing the program's connection rolls back
  its open transaction), reports it (`leaks: ...`), and the run ends with 70.
- Checked errors: `Db.Error` has one case, `Db(Failure)`, so an application catches
  `Db(Busy)` or `Db(Constraint(m))` and the names cannot clash with another library's errors.
  `Db.Failure` is `Syntax` (anything the engine rejects while preparing, including missing tables
  and columns), `Constraint` (the engine's message), `Busy`, `Misuse`, `Io`, or `Range`
  (below). Tests compare the case and the stable start of the message.

The statement state machine and the strict column reads are the same on both adapters (see
`Stmt.lm` and the head of `host/c/sqlite_part.c`).

## Transactions

`Db.transaction(~db, fn (mut ~d) { ... })` runs the body between `SAVEPOINT lm_tx` and `RELEASE lm_tx`
(a COMMIT when outermost). A checked error, including a runtime-checked one such as a division by
zero, rolls back to the savepoint and is rethrown, and a failing rollback never masks the original
error. Nested calls nest as savepoints, so an inner failure the caller catches undoes only the inner
work. The signature carries the callback's errors and effects through:

```text
transaction :: (mut ~Db, (mut ~Db) ={Error, [...x], !e}> a) ={Error, [...x], ![Sql.Write, ...e]}> a
```

## 64-bit integers

`Int` on C is exact. On ts-node it is a JavaScript number, so a stored integer outside
+/-(2^53 - 1) cannot be returned as `Int`: `columnInt` and `lastInsertId` report a checked
`Range(String)` whose message carries the exact digits, and the C adapter never raises it. Exact
values cross every adapter as text: `columnText` on an integer column returns its decimal digits and
`bindText` into an integer-affinity column (or `CAST(? AS INTEGER)`) stores the value exactly. The
corpus runs the same programs on both adapters; `int-range.lm` is the one application whose output
differs by adapter, by design.

## Known differences and limits

- **Different engines.** The adapters embed different SQLite versions and the build options differ
  in details (`SQLITE_DQS=0`, foreign keys on and no URIs are matched explicitly). Behavior
  outside the corpus is the engine's.
- **Invalid UTF-8 text.** The C adapter reports a checked `Range` for a text column that is not valid
  UTF-8; `node:sqlite` hands the ts-node adapter a decoded string with replacement characters, which
  it cannot tell apart. Not advertised: databases that store invalid UTF-8 as `TEXT`.
- **Parameter counting on ts-node.** `node:sqlite` exposes neither the parameter count nor the names,
  so the adapter scans the SQL text. The corpus pins the scan to the C adapter's real answer on every
  shape in `apps/params.lm`; Tcl-style `$name(index)` and `$a::b` parameters are not modelled.
- **Text after the first statement** given to `prepare` is ignored on both adapters; `exec` runs
  every statement.
- **Trust model.** Hosts are trusted foreign code. Handle checks catch mistakes and are not a
  sandbox. An application can open further databases with `Db.withSecond`, and the exposed `Driver`
  is callable by an application (stage-2 finding R3), so nothing privileged lives on it: the one
  privileged operation, writing to stderr, is in the unexposed `Diag`.
- Not covered: statement caching (none; `reset` reuse is explicit), user-defined SQL functions and
  collations, blob streaming, a read-only tier, `ATTACH` policy.

## A product with a host-owned database

[`../sqlite-repl`](../sqlite-repl/Readme.md) (stage 4) is the same SQL layer with the database owned by
the embedding host, lent to a repeatedly entered `handle` as a borrowed handle. It shares the SQL modules,
the SQLite part (`host/c/sqlite_part.*`, `host/ts/sqlite_part.ts`) and the vendored sources with this
platform byte for byte. Its shells differ: it has no `sqlite_open` files and its own `main.c` and driver.

## Extending it

`Db.busyTimeout` is the proof that an operation can be added to this platform by declarations and
adapter edits alone: one `hosted` line in `Db.lm`, one manifest entry per adapter, a function in each
adapter's part (`host/c/sqlite_part.c`, `host/ts/sqlite_part.ts`), and no change to the contract, the
driver, the shell, the entry wrapper or the compiler. The test applies exactly those edits to a copy of
the platform, checks the diff shape, and builds and runs the result with a compiler from a commit that
predates the change (`d03808b0`). Until `Db.Error` became `[Db(Failure)]`, that was the compiler of the
commit that opened phase 6, which cannot carry a union in an error. See
[Stage 3 findings](../../../docs/done/platforms-plan-phase6.md#stage-3-findings).
Because the part is shared, `sqlite-repl` needs the same edited copy to stay byte-identical; it does not
bind the new operation.
