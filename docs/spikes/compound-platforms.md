# Compound platforms: a web server that uses SQLite

> **Design spike, 2026-12-24.** Thinking plus a throwaway prototype, not a plan. I hand-built the
> composite described here outside the repo and ran it; results marked "tried" come from that.
> Syntax for new features is a sketch.

## Short answer

Your idea works: write a local composite platform that pulls in other platforms and re-exports their
modules. The app still selects exactly one platform, so this fits the
[platforms plan](../done/platforms-plan.md), which rejected several simultaneously selected platforms
in favor of "one platform composing libraries/host components internally".

One refinement matters most. A platform today is two things in one package:

- **Parts**: modules, effects, resources, and the host code behind each hosted operation. Any number
  of these can be combined.
- **A shell**: `requires`, the entry wrapper, the driver, and the host's `main`. It owns startup,
  concurrency and shutdown. A program has exactly one.

`sqlite` is mostly parts with a small shell. `go-http` is mostly shell with a small part (`Log`).
So a composite re-exports **parts from many** platforms and takes a **shell from at most one**.
It cannot merge two shells, and its contract and driver are always its own code.

Re-exporting the Laminar modules is the easy half. The harder half is host code. Its operations are now
in files that the shells do not own, but a package still cannot name another package's host sources, so
reuse means copying them.

## Why this is worth doing

The repo already has a composite built by copying. `sqlite-repl` is `sqlite`'s parts under a different
shell. The [split plan](../done/sqlite-part-split-plan.md) moved the operations out of `main.c` into
files that both packages carry, and a test keeps those copies identical. Current state:

| | `sqlite` and `sqlite-repl` |
| --- | --- |
| `Stmt.lm`, `Query.lm`, `Value.lm`, `Sql.lm` | identical |
| `Db.lm` | the same apart from `open`, `close`, `withSecond` and comments |
| Vendored SQLite (about 9.5 MB) | identical |
| `host/c/sqlite_part.c`, `sqlite_part.h`, `sqlite_part_internal.h`, `host/ts/sqlite_part.ts` | identical, about 650 lines each; these hold the SQLite operations and the lifecycle |
| `host/c/main.c` | the shell only: 83 lines in `sqlite`, 247 in `sqlite-repl`. Before the split, `sqlite-repl`'s 876-line `main.c` held 642 lines of SQLite operations |

`Console.lm` is byte-identical in `portable-cli`, `async-cli`, `restricted` and `sqlite`.

## What the prototype showed

I combined `sqlite-repl`'s modules and C operations with `go-http`'s `Http` and `Log`, then wrote a new
contract, driver, manifest and a 76-line toy C HTTP host. With **no compiler changes** it checked, built
and served requests:

```text
/init 200   /hit "hits: 1"   /hit "hits: 2"   /hit-then-fail 404 (rolled back)
/hit "hits: 3"   /dup 409 "UNIQUE constraint failed: hit.n"
```

So the checker, effects, resources and boundary already support the *result* of composition. What is
missing is a way to express it without copying. Building it also turned up these problems:

### 1. Your exact pair shares no backend

`go-http` has only a Go adapter. `sqlite` has C and ts-node, and its Go adapter was
[deliberately not built](../done/platforms-plan-phase6.md#the-go-adapter-was-not-built). A composite can
only support the intersection of its parts' profiles, which here is empty. No composition feature fixes
that; someone must write an adapter.

The cheapest is probably an **HTTP shell for ts-node**: `node:http` accepts requests, each handler runs
synchronously, and `node:sqlite` is synchronous too. Two constraints: the existing SQLite adapter needs
Node 24, and a ts-node adapter that is entered repeatedly must be an `embedded` product, which
`laminar run` refuses. Allowing repeatable ts-node executables, as C already does, would fix the latter.

### 2. The shell should not know about the parts

I tried two ways to get the database to the handler.

| | Host lends the database | Driver opens the database |
| --- | --- | --- |
| Entry wrapper | `(mut ~Db, mut Request)` | `(mut Request)`, the same as `go-http` alone |
| HTTP host code | must open, lend and recover SQLite handles | knows nothing about SQLite, apart from filling in the operation table |
| Go | rejected (`boundary/unsupported-lending`) | no lending needed |
| Cost | one long-lived connection | an open and close per request, unless the part pools them |

**The driver should open it.** Composition then happens in checked Laminar code instead of three host
languages. In both versions the application sees the same `handle :: (mut ~Db, mut Http.Request) ...`.

### 3. Parts need to hear about entries ending

The driver-opens version has a real failure. A trap runs no Laminar cleanup, so when a request trapped
mid-transaction its connection stayed open and locked. The trapping request returned 500, and the
request after it got `409 database is locked`.

Before the split, each host's `main` handled this by knowing its own resources (`recover` in
`sqlite-repl`). A shell that knows nothing about its parts cannot. So each part's host code needs a small
lifecycle, which the shell drives blindly. The sketch:

- `create`: allocate the part's state.
- `entry_end(ok | failed)`: reclaim whatever the entry left behind.
- `destroy`: release everything and report leaks.

This is also where a connection pool would live. It is the one genuinely new host-side contract here.

**As built.** The [split plan](../done/sqlite-part-split-plan.md) implemented this for `sqlite` and
`sqlite-repl`. The part has `create`, `bind`, `lend` and `unlend`, `open` and `close` for databases the
host owns, `count`, `entry_end(failed)` and `destroy`. It differs from the sketch in these ways:

- The part keeps the message of the host failure that ended an entry, and `entry_end` clears it, so the
  shell reads it first. Only the C part does this. The ts-node part keeps no message, and its shell prints
  the thrown error.
- `entry_end` does not reclaim everything. Databases the host opened stay open. After a failed entry the
  part only rolls back their transaction and clears their lent flag. The sketch's "whatever the entry left
  behind" needed this distinction, because the repl's database belongs to the host.
- The shell reports, and the part only counts. `entry_end` returns how much it reclaimed. The shell decides
  what a leak means and sets the exit status, and `destroy` only releases. The sketch had `destroy` report
  leaks.
- The shell calls `entry_end` only for an entry that ran. An entry refused as "entry is not available", or
  a request refused as "connection in use", never started. The sketch did not say this.
- The part needed no code change to fit the second shell. Only comments were edited in `sqlite` before the
  copy. But both shells were known in advance, so this shows the boundary holds for two known shells. It
  does not show that a third would fit.
- The one intended behavior change: `sqlite-repl` now finalizes a statement that a request left live when
  that request ends, not when the database closes. A well-typed program cannot leave one live, so only a
  dishonest host can see the difference.

### 4. Drivers nest only if written for it

`go-http`'s `Driver.respond` accepts handlers whose only effect is `!Log.Write`, so a handler that touches
SQL cannot be passed to it. A reusable helper must be effect-polymorphic:

```laminar
httpRespond :: ((mut Http.Request) ={Http.Error, !e}> Http.Response, mut Http.Request) ={!e}> Http.Response
```

With that change, `httpRespond(fn (mut r) { withDb(path, fn (mut ~db) { ... }) }, request)` type-checks.
Nesting in the other direction does not: a closure cannot borrow an outer `~db`
(`borrowed-capture`). This is another reason to open the database inside the HTTP wrapper instead of
passing it in from outside. The guide should tell authors to ship helpers like these alongside `Driver`.

### 5. Checked error names collide

Checked errors are a flat set of case names. Listing two error types that share a name is rejected
(`duplicate-case`), even when the payloads match. `Http.Error` and `Db.Error` happen not to overlap, but
`NotFound` is in `go-http`'s `Http.Error`, `restricted`'s `Fs.Error` and the walkthrough's `Env.Error`.
An "HTTP server with files" composite would fail immediately. The options:

- **Convention (start here):** a reusable part throws one case named after itself, carrying a nominal sum:
  `={[Db(DbFailure)], [Fs(FsFailure)]}>`. I checked that two such parts combine even when both sums
  contain `NotFound`. Patterns get longer (`Db(DbFailure.Busy)`). *Changed in step 2:* the failures are a plain
  union instead, because `throw Db(Busy)` then needs no prefix, and it crosses the ts-node and C boundaries. See
  decision 1 of the [step 2 plan](../done/platform-composition-plan.md).
- **Language change:** qualify error cases by their declaring type. Nicer to use, but a much larger change
  that affects every `catch`.

A related annoyance: after `catch` lists some cases, `err -> throw err` still counts the listed ones as
possible. The composite driver therefore had to rethrow all six `Http` errors by hand. Narrowing `err` to
the remaining cases would help composites and ordinary code alike.

## Proposed design

### The composite's contract

```text
platform "local:web-sqlite"
uses {
    http: "../go-http/platform" [Http, Log]
    sql: "../sqlite/platform" [Sql, Db, Stmt, Query, Value]
}
requires {
    handle :: (mut ~Db, mut Http.Request) ={Http.Error, Db.Error, !Sql.Read, !Sql.Write, !Log.Write}> Http.Response
}
exposes [http.Http, http.Log, sql.Sql, sql.Db, sql.Stmt, sql.Query, sql.Value, Driver]
```

- `uses` lists the modules it brings in, and the composite's host must implement their hosted functions. A
  missing one is an error, never added silently. `uses` does not select that package as a platform, so its entries
  do not repeat the word `platform`.
- Applications see `pf.Db` and `pf.Http`, and cannot tell that the platform is a composite.
- `exposes [http.Log, sql.Log as SqlLog]` resolves module name clashes.
- The composite's own modules import `sql.Db`. A dependency's modules still resolve inside their own
  package and cannot see the composite or its siblings.
- A dependency's `requires`, `link`, `entries`, `adapters` and host files do not carry over. The composite may
  use only the modules the dependency exposes, and only those it lists in `uses`. A private module is never
  reachable this way.

**"Part of a platform" works at two levels.** Whole modules are hidden by leaving them out of `exposes`.
Individual operations are hidden by effects: the contract above omits `!Sql.Open`, so an application
calling `Db.open` is rejected today (tried). `sqlite-repl` therefore did not need its own `Db.lm` to hide
`open`. This only works if an operation worth withholding has its own effect, which is good guidance for
part authors.

### The driver

This is the composite's real content: nesting order and error policy. In outline:

```text
fn respond(handler, mut request) {
    Http.respond(fn (mut r) {                    // from http: errors become statuses
        withHttpErrors(fn () {                   // local: Constraint -> Conflict, Busy -> Conflict, ...
            Db.with(path, fn (mut ~db) {         // from sqlite: open, lend, close
                Db.transaction(~db, fn (mut ~d) { handler(~d, dup(r)) })
            })
        })
    }, request)
}
```

It should be written by hand. Whether a constraint violation is a 409, or whether every request is a
transaction, is a decision and not something to generate.

### The host side

Each adapter gets a `part` section listing the host files that implement its operations, separate from the
`assembly` that contains `main`. The same package then works alone or as a dependency.

```jsonc
// sqlite/platform.json, in the c-native adapter
"part": { "sources": ["host/c/ops.c", "host/c/sqlite_amalgamation.c"], "includeRoots": ["host/c/vendor"],
          "lifecycle": "sqlite_part" },
"assembly": { "sources": ["host/c/main.c"] }

// web-sqlite/platform.json
"adapters": [{ "profile": "c-native", "parts": ["http", "sql"], "assembly": { "sources": ["host/c/main.c"] } }]
```

The compiler merges the operation tables, stages each part under its own directory
(`parts/sql/...`), and generates the code that joins them. The composite's `main` should be a few lines
that call a server library exported by the HTTP part. What joining means per backend:

| Backend | Joining | Main obstacle |
| --- | --- | --- |
| TypeScript | generate an operations module that re-exports each part's | hosts import `../../laminar_generated/program.js` by relative path |
| C | generate the `lm_host` table | it has a single `context` pointer for all operations; each part needs its own |
| Go | generate a struct embedding each part's host | `go-http` is `package main`, bindings are imported by module path, and dependencies in several `go.mod` files must merge |

The proposed [module-local generated files](../plans/platform-module-local-generated.md) plan helps with part of the Go
problem. TypeScript does not need it: generated re-exports let a part's files keep their imports (tried, see the
[step 3 plan](../plans/platform-parts-plan.md)).

### Rules to settle

- **Identity belongs to the declaring package.** Keep `package/local:sqlite/Db.lm` as the source id even
  inside a composite. Two `Log.lm` files then stay distinct, and a part reached by two routes is one part
  with one `Db` type. The loader, `authorizedResources` and runtime-service validation used to assume a
  single owner id. They now take a set of owners (step 2 of the plan, phase 3).
- **One version of each part per build.** Two versions would mean two copies of SQLite's C symbols. Make it
  an error.
- **Host symbols are globally unique.** Generated type names come from the symbol (`host_line` gives
  `lm_line_outcome`), so the compiler cannot rename one without breaking the host source. (On TypeScript it can, through
  generated re-exports, so this rule is for C and Go.) Report a clash
  and have parts prefix their symbols: `sqlite`'s `host_line` is too generic, `host_db_exec` is fine.
- **One provider per runtime service.** If two parts supply a task scheduler, that is an error.
- **Concurrency is the shell's choice, but parts must state their limit.** `go-http -concurrency 8` is
  unsafe with a part that expects one entry at a time. The
  [concurrency contract](../done/platforms-phase6-concurrency-contract.md) already has the words
  (*exclusive*, *synchronized*); a composite needs them in the manifest so the mismatch can be reported.
- **Distribution.** Platform bundles still have no dependencies: a composite is refused by `dist pack` and when
  a bundle is opened (`distribution/composite-platform`). A library can pin one platform id. Both need to accept
  parts, or a library written for `sqlite` cannot run under `web-sqlite`.

## Alternatives

| Option | Verdict |
| --- | --- |
| Keep copying | Works today with no compiler change. Fixes do not propagate; `sqlite-repl` shows the cost. |
| Let the app select several platforms | No. Someone still has to choose the shell, nesting order and error policy, and the app has nowhere to put that. |
| Let libraries declare hosted operations | Tempting, since `sqlite` is nearly a library. But dependencies could then add authority, which the current model forbids. |
| Abstract capabilities ("any SQL provider") | A separate, bigger feature. It would build on parts, not replace them. |

A shorthand could come later, with the app naming one shell and some parts and getting a default driver.
It is only worth considering once several composites turn out to have the same driver.

## Suggested order

1. **Done: split one platform by hand** ([plan](../done/sqlite-part-split-plan.md)). `sqlite`'s
   operations are out of `main` in both hosts, the lifecycle is `create`/`entry_end`/`destroy` (see
   "As built" above), and `sqlite-repl` runs the same part files. This tested the parts/shell split before
   any syntax exists.
2. **Done: Laminar-side composition** ([plan](../done/platform-composition-plan.md)). `uses`, qualified
   `exposes`, per-package identity and multiple owners. Useful for checking on its own.
3. **Host-side composition, ts-node first** (complex, [plan](../plans/platform-parts-plan.md)). `part`, staging and the
   generated operations module. `sqlite-repl` becomes the first composite that uses it.
4. **HTTP shell for ts-node, then `web-sqlite`** (simple). The first point where your example runs for real.
5. **C** (complex): per-part contexts. **Go** (complex): module merging. Do these when a composite needs them.

Step 1 is worth doing even if the rest never happens: it turns two diverging host forks into identical
files that a test keeps in step. It cannot remove the second copy, because a package may not read files
outside its own root. Step 2 let a composite use a dependency's modules but not its host files, so that takes
step 3.

## Decisions

- **Settled: dependencies are whole platforms**, with an optional `part` section, so `sqlite` stays runnable
  alone.
- **Settled: each part puts its errors under one case** instead of qualifying error names in the language.
- **Open: is ts-node the right first backend for `web-sqlite`?** If you want Go in production, the
  missing SQLite Go adapter is a bigger job than composition.

## Prototype limits

The HTTP host handled one connection at a time and ignored bodies and headers. I did not measure the cost
of opening a database per request, build any composite on Go or ts-node, or implement any syntax
proposed above.
