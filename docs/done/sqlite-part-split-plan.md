# Split the `sqlite` host into a reusable part and a shell

Status: done, 2026-12-24. This was step 1 of the
[compound platforms spike](../spikes/compound-platforms.md#suggested-order).

## Goal

Separate the code that implements SQLite's hosted operations (the **part**) from the code that owns
startup, entries and exit status (the **shell**), in both the C and ts-node adapters. Then make
`sqlite-repl` use the same part, unmodified.

This tests the parts/shell boundary on two different shells before any composition syntax exists. No
compiler file changes, and neither platform's Laminar contract changes.

**What it does not do:** remove the second copy from disk. A platform package may not read files outside
its root and the assembler rejects symlinks, so `sqlite-repl` still carries its own copy of the shared
files, including the vendored SQLite. What goes away is the *divergence*: today the two hosts are edited
forks; afterwards they are byte-identical files that a test keeps identical. Removing the copies needs the
spike's later steps.

## Resulting layout

```text
sqlite/platform/host/c/                      sqlite-repl/platform/host/c/
  sqlite_part.h   sqlite_part.c      ==        sqlite_part.h   sqlite_part.c
  sqlite_part_internal.h             ==        sqlite_part_internal.h
  sqlite_open.h   sqlite_open.c                (absent)
  main.c          Console, Diag, main          main.c   Log, the repl, main

sqlite/platform/host/ts/                     sqlite-repl/platform/host/ts/
  sqlite_part.ts                     ==        sqlite_part.ts
  sqlite_open.ts  (open, close)                (absent)
  host.ts         re-exports + line, diagError host.ts     re-exports + logLine
  driver.ts                                    driver.ts
```

## Design decisions

1. **The part has the 22 operations both platforms bind** (`Db` and `Stmt`, without `open` and `close`).
   `Db.open` and `Db.close` go in a separate file that only `sqlite` includes. `sqlite-repl` deliberately
   binds neither, and its tests pin that. The C file could not be shared otherwise: `host_db_open` uses
   `lm_db_open_outcome`, a type generated only when the platform declares the operation.
2. **`Db.lm` stays forked.** The spike notes that effects could hide `Db.open` instead, but changing that
   weakens a tested guarantee for no benefit at this step.
3. **The part binds its own operations.** `sqlite_part_bind(part, &host)` fills its fields of the
   `lm_host` table, so a shell no longer lists 22 names. Adding an operation then touches one C file, the
   same number as today.
4. **The part owns `lm_host.context`.** The table has a single `context` pointer. The shells' own operations
   (`Console`, `Diag`, `Log`) ignore it, so this is enough here. Per-part contexts are compiler work and stay
   in the spike.
5. **Use the repl's handle format everywhere:** 30-bit generation plus a resource-kind bit. `sqlite` uses 31
   bits and no kind bit. The repl's version detects strictly more misuse.
6. **Each database records who opened it,** host or program. That is what lets `entry_end` treat them
   differently.
7. **No sync script.** A test already checks that the shared `.lm` and vendored files are byte-identical;
   extend its list. Copying the file is the fix when it fails.

### The lifecycle

C names shown; TypeScript has the same functions without the prefix, using module-level state as now (one
module is one instance).

```c
sqlite_part *sqlite_part_create(void);
void sqlite_part_bind(sqlite_part *part, lm_host *host);

/* For hosts that own the database. */
uint64_t sqlite_part_open(sqlite_part *part, const char *path);   /* 0 on failure, reported on stderr */
long sqlite_part_close(sqlite_part *part, uint64_t db);
int  sqlite_part_lend(sqlite_part *part, uint64_t db);
void sqlite_part_unlend(sqlite_part *part, uint64_t db);

typedef struct { size_t dbs, stmts; } sqlite_part_live;
sqlite_part_live sqlite_part_count(const sqlite_part *part);
sqlite_part_live sqlite_part_entry_end(sqlite_part *part, int failed);  /* what it reclaimed */
void sqlite_part_destroy(sqlite_part *part);
```

`entry_end` rules:

| | Entry succeeded | Entry failed unexpectedly |
| --- | --- | --- |
| Live statements | finalize and count | finalize and count |
| Databases the program opened | close and count | close and count (SQLite rolls back) |
| Databases the host opened | leave as they are | roll back an open transaction, clear `lent` |

- The part only reclaims and counts. **The shell decides** what a leak means: messages and exit status stay
  in `main`.
- Call it once for each entry that actually **ran**. An entry refused with `LifecycleError` never started;
  calling `entry_end` for it would reclaim the running entry's statements. Such an entry only needs
  `unlend`.
- One part serves one entry at a time. A concurrent host would create one per instance.

**One intended behavior change.** `sqlite-repl` currently leaves a statement leaked by a *successful* request
live until the database closes. It will now be finalized when that request ends. The shell adds up the counts,
so the final `leaks: db=0 stmt=N` report and exit status 71 stay the same, but `!live` and `!close` will no
longer show it. Well-typed programs cannot reach this. All other output must stay byte-for-byte the same.

## Phases

### Phase 1: same handle format in both platforms (simple) — done

- Port the kind bit, `GEN_MASK` and the kind checks from `sqlite-repl`'s `main.c` and `host.ts` to
  `sqlite`'s. Update the header comments.
- Move no files. Afterwards the remaining differences between each pair of hosts should be only open/close,
  lending, console/log and startup. Diff them to confirm.

### Phase 2: split `sqlite`'s C host (complex) — done

- Create `sqlite_part.h`, `sqlite_part.c` and `sqlite_open.c`; leave `Console`, `Diag` and `main` in
  `main.c`. Implement the lifecycle above. Add the new sources to `platform.json`.
- `sqlite_part.c` and `sqlite_open.c` are separate translation units. The outcome helpers they share
  (`OK`, `MISUSE`, `SQL_FAIL`, ...) need one home; use an internal header, `sqlite_part_internal.h`, and
  copy it alongside the part. Fatal-message text (`last_fatal`) needs an accessor for the shell.
- `main` becomes: create, bind, run, `entry_end`, report, destroy. Keep the current order of stderr lines
  (`fatal:` before `leaks:`).
- Update `phase6-sqlite.test.ts`. Its dishonest hosts, build-invalidation cases and `Db.busyTimeout` proof
  edit `main.c` by exact text. Point them at the new files **without weakening any case**. The
  `busyTimeout` proof must still show that exactly four files change, and must still build with the
  phase-6 opening compiler.
- **Add a test for the failure the spike found.** Copy the platform, make the C adapter `repeatable`, and
  patch `main` to enter twice against one database file. The first entry traps inside a transaction on a
  database the *program* opened; the second must write successfully instead of getting `Busy`. Confirm the
  test fails with the `entry_end` call removed.

What changed from the design above:

- `sqlite_open.c` has a header, `sqlite_open.h`, with one function: `sqlite_open_bind(host)`, called after
  `sqlite_part_bind`. Declaring it in `sqlite_part.h` would have promised `sqlite-repl` a function it does
  not have. The files to copy in phase 4 are `sqlite_part.h`, `sqlite_part_internal.h` and `sqlite_part.c`.
- The fatal message belongs to the part, not to a static variable, so two parts cannot mix theirs up. The
  shell reads it with `sqlite_part_fatal_message(part)`, and **`entry_end` clears it**: print it first. To
  reach the part, the `FATAL` and `SQL_FAIL` macros take `ctx`.
- `lend` returns 0, `SQLITE_PART_STALE` or `SQLITE_PART_IN_USE`; `close` returns the same two codes, or the
  number of statements it finalized.
- The statement bit of a handle is public (`SQLITE_PART_STMT_BIT`), because the repl's `!wrongkind` command
  forges a handle with it.

### Phase 3: split `sqlite`'s ts-node host (simple) — done

- Create `sqlite_part.ts` and `sqlite_open.ts` with the same division and lifecycle. `host.ts` stays the
  manifest's `operations` module and re-exports both.
- Update the matching test edits, and the check that every manifest symbol is exported: it reads
  `host.ts` as text and will not see `export * from`.

What changed from the design above:

- `sqlite_part.ts` is written to be copied unchanged into `sqlite-repl` (phase 4). Its exports are the 22
  shared operations, `loadSqlite`, the host-side `openDatabase`, `closeDatabase`, `lend` and `unlend` (with
  the repl's return values), and `connect`, `misuse`, `count`, `entryEnd` and `destroy`. `connect` and
  `misuse` exist so that `sqlite_open.ts` can build `Db.open` and `Db.close` from the part; `host.ts`
  re-exports them as well, and no manifest entry names them.
- The ts-node `state` object is gone. `driver.ts` takes its leak counts from `entryEnd(fatal)` and then
  calls `destroy()`.
- `Db.close` now reports `Misuse` "connection in use" for a database an entry holds, as the C adapter
  already does. The ts-node adapter used to close it. No test pins that case, and no test in the sqlite
  shards reaches it. It can only arise from a dishonest host, which the sqlite-repl binds and this
  platform does not. The change is confined to that case.
- A `db.close()` that fails inside the ts-node adapter's hosted `Db.close` used to be reported as a checked
  error. It is now ignored, as the C adapter always did: the handle is released either way.
- `sqlite_part.ts` declares only the `process` members it uses.

### Phase 4: move `sqlite-repl` onto the part (complex) — done

- Copy the part files from `sqlite` unchanged. Delete the repl's own operations, lending and `recover`;
  `main.c` and `driver.ts` keep the repl, `Log` and the reporting.
- Replace `recover` with `entry_end(failed)`, and call `entry_end(ok)` after successful entries, adding up
  the counts. Watch the nested-entry hook, which is where the "only entries that ran" rule matters.
- Add the part files to the byte-identity test. Keep the test that no open or close operation is bound.
- If the part needs any edit to fit the repl, change it in `sqlite` first and copy it over. Record what
  was needed: that is the evidence this experiment exists to produce.

What changed from the design above:

- **The part needed no code change to fit the second shell.** Only comments were edited in `sqlite` before
  copying: `sqlite_part.ts`'s header named one shell's modules and entry, its `lend` comment misstated the
  result, and `sqlite_part_internal.h` took `sqlite_open.c` for granted. Phases 2 and 3 had already shaped the
  interface with the repl in mind (the return codes of `lend` and `close`, `SQLITE_PART_STMT_BIT`), so this
  shows that the boundary holds for two known shells, not that it was guessed right without looking.
- The leak report now comes only from the counts of `entry_end(ok)`. No statement can be live once every entry
  has ended, so the shell no longer adds up what closing the databases finalized; `destroy` closes them.
- Consequences of the intended behavior change, all for a dishonest host only: a leaked statement is reported
  at exit even when `!close` ran first (the old host printed `closed 1` and exited 0), and a later failed
  request no longer counts it in `reclaimed:`.
- `entry_end(failed)` covers every database the host opened, where `recover` covered the one that was lent. The
  results are the same because one entry runs at a time. In ts-node, a `ROLLBACK` that itself fails is now
  ignored, as in C; it used to end the host with status 70.
- `sqlite-repl`'s Readme still says that the close finalizes a leaked statement; phase 5 updates it.
- Apart from that, output is unchanged: the hosts from before and after this phase gave identical stdout,
  stderr and exit status on both adapters for two scripts covering traps, stale and forged handles, nested
  entries and closing.

### Phase 5: documentation (simple) — done

- Platform author guide, "Resources and vendored foreign code": describe the part/shell split and the
  `entry_end` rules, and recommend it for new platforms.
- Update both example Readmes, which name `main.c` as the home of the adapter contract, and the sharing
  paragraph in `sqlite-repl`'s.
- Record in the spike what changed in the proposed lifecycle, and tick the roadmap entry.

## Verification

Run after every phase:

- `bun test ./test/platforms/phase6-sqlite.test.ts` and `phase6-sqlite-repl.test.ts` with
  `LAMINAR_REQUIRE_SQLITE=1`, on **Node 24 or newer**. On older Node the ts-node cases skip silently, which
  would hide phase 3 entirely.
- `bun run format` and `bun run format:native`, then `bun run typecheck`.
- After a `platform.json` change, `bun run web:platforms` (the playground bundles both manifests), then
  `bun test ./test/web-platforms.test.ts`.
- `git diff --stat -- src` is empty.

The sqlite file is slow in one run. Split it with `-t` and run the groups in parallel, each with its own
`TMPDIR`. Timings on 4 cores, C only: contract and leaks 75 s, dishonest hosts and `busyTimeout` 41 s, build
invalidation 168 s, conformance corpus 414 s. Split the corpus further by case name.

## Evidence so far

- **Baseline (2026-12-24, C adapter):** both test files pass at the current commit. The ts-node cases were
  skipped because this machine has Node 22, so establish that baseline first.
- **The C split builds.** I moved the 22 operations out of a scratch copy of the repl's host into a separate
  `sqlite_part.c` with a bind function. It compiled under the assembler's `-Wall -Wextra -Werror -pedantic`
  and served the spike's web + SQLite test, including rollback. That version kept the old `recover`;
  `entry_end`, `sqlite_open.c` and the TypeScript split are untested.
