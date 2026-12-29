# Plan: reuse a platform's host files (compound platforms, step 3)

Status: superseded by [operations module reuse](../done/platform-host-reuse-plan.md). Step 3 of the [compound platforms spike](../spikes/compound-platforms.md#suggested-order),
after [platform composition](../done/platform-composition-plan.md).

## Goal

A composite can already take modules from another platform, but its host code has to implement their operations
again, which today means copying files. After this plan, a platform can offer the host files behind some of its
modules as a **part**, and a composite's TypeScript adapter can use that part instead of a copy.

The first user is `sqlite-repl`. It becomes a composite of `sqlite`, and its copies of `Sql`, `Db`, `Stmt`, `Value`,
`Query` and `sqlite_part.ts` are deleted.

Not in this plan:

- **C and Go parts** (step 5). `sqlite-repl`'s C adapter keeps its copied files until then.
- **An HTTP server on ts-node, and running `web-sqlite`** (step 4).

## What it looks like

`sqlite`'s ts-node adapter gains a `part`. Its own build does not change.

```json
"ts-node": {
    "abiVersion": 2,
    "part": { "modules": ["Db", "Stmt"], "module": "host/ts/part", "entry": "index.ts" }
}
```

- `modules`: the modules whose hosted operations the part implements. The part exports them under the names that
  `sqlite`'s own host uses (`dbOpen`, `stmtColumnText`), which are derived from the modules, so no symbol is listed.
- `module`: the directory of the part's files. It holds no shell code: no driver, no `Console`.
- `entry`: the file in it that exports the operations, and whatever the shell calls, such as `entryEnd` and `destroy`.

A composite's adapter names the parts it uses, by the alias in its `uses` header:

```json
"ts-node": {
    "abiVersion": 2,
    "parts": ["sql"]
}
```

Its host code imports the part from a generated file:

```ts
import { destroy, entryEnd, lend, openDatabase, unlend } from '../../laminar_generated/parts/sql.js';
```

## How it works

Everything goes under `laminar_generated/`, which is already reserved for the compiler, so a part cannot collide
with the composite's own files:

```text
laminar_generated/
    program.ts  bindings.ts  errors.ts          as today
    operations.ts                               re-exports each operation, from host.ts or from a part
    parts/sql.ts                                re-exports the part's entry, for the composite's host
    parts/sql/host/ts/part/*.ts                 the part's files, at their path inside `sqlite`
    parts/sql/laminar_generated/*.ts            re-exports of the real files, under the part's own names
```

The last line is what lets files be used unchanged. A part file imports `../../../laminar_generated/program.js`, and
at its new place that finds the re-export. The compiler gives a part's operations symbols of their own in the
composite, from the `uses` alias as for any dependency (`dbExec` becomes `sqlDbExec`, so a generated type is
`LmSqlDbExecArg0`), and the re-export restores the names the part was written with (`LmDbExecArg0`).

So two parts can both export `logLine`. The spike expected host symbols to be globally unique; on TypeScript they
need not be. C has no such renaming, so step 5 still has to deal with that.

## What was tried

By hand, in a scratch copy, with today's compiler:

- **`sqlite-repl` as a composite of `sqlite`**, with one copy of `sqlite_part.ts` staged behind re-exports. It
  built, and its output, stderr and exit status were identical to the present platform's on 19 requests, including
  stale handles, a wrong handle kind, nested entries and a database closed by the host.
- **Two parts with the same names** (`line`, `open`, `entry`, `close` and the type `LmLineArg0`), using the
  `composite` test fixture. It printed the expected output, with neither part's file knowing about the other.
- **`Db.open` in the composite repl.** The repl's `Db` has no `open` today; `sqlite`'s has. An application that
  calls it is rejected in strict mode. In the CLI's default mode, where type errors do not stop a build, the request
  fails before any of its body runs.

Not tried: `ts-browser`, a part offered by a platform that is itself a composite, and writing generated files into
the source tree.

## Decisions

1. **Parts are explicit on both sides.** A platform offers one with `part`; a composite uses one with `parts`. Listing
   a module in `uses` never brings host code with it. Without `parts`, everything works as it does today.
2. **`parts` lists `uses` aliases.** A platform has one adapter for each profile, so a composite's ts-node adapter
   uses the part of the dependency's ts-node adapter, and the alias says all there is to say. The host file imports the
   part by the alias, and the alias is already in the names of the operations.
3. **A part is taken whole.** The composite's `uses` entry must list every module the part implements, and the error
   names the missing ones (`platform/part-modules`). Taking half of `sqlite`'s host code is not useful, and it would
   leave the part's files importing types that were not generated.
4. **An operation has one implementation.** The part implements every operation of its modules, and the generated
   `operations.ts` takes them from there. An export of the composite's host with the same name (`sqlDbExec`) is an
   error, not an override. A composite that wants its own version leaves out the part.
5. **A part covers its own package's modules only.** A composite may offer a part, but that part does not include the
   parts it uses. The selected platform names each one, with a `uses` entry for its package. This matches how
   module lists work.
6. **Same profile and same ABI version.** Part files depend on the ABI's value shapes, so a mismatch is an error.
   ABI 1 and 2 only: an ABI 3 host passes its operations to `createProgram`, which needs a different way to join
   them, and no reusable part is written for it. `parts` on ABI 3, C, Go or Wasm is `platform/part-unsupported`.
7. **No standard lifecycle yet.** The composite's driver is written by hand and calls the part's functions by name.
   The guide recommends `entryEnd(failed)` and `destroy()`, but the compiler checks nothing. Step 4 brings the first
   shell that must drive parts without knowing them, and that is when the interface can be designed against a real use.
8. **No concurrency limit in the manifest yet.** The composition plan left this to step 3. A ts-node entry is a
   synchronous call, so two can never overlap, and a nested one is already refused. It matters for C threads and Go,
   so it moves to step 5.
9. **Runtime services stay with the composite.** A part's host files must implement all operations of its modules. If
   one is bound through `runtimeServices` instead, declaring the part is an error.
10. **A part's files count in the build key**, and are read under the same rules as other host files: regular files
    only, no symlinks, nothing outside the part's directory. Generated copies are written only into the composite.
11. **`sqlite-repl` gets `Db.open`, `Db.close` and `Db.withSecond`,** withheld by the missing `!Sql.Open`. Today the
    operations do not exist there. The guarantee for applications is the same (see "What was tried"), but it now
    rests on the contract. The C adapter must implement the two operations as well, so it copies
    `sqlite_open.c` and `sqlite_open.h` until step 5.

The [module-local generated files](../done/platform-module-local-generated.md) plan is not a prerequisite, contrary to the spike. If
it lands, the re-exports move with the files they stand for.

## Phases

Phases 1 to 4 are in order. Phase 5 is last.

### Phase 1: `part` and `parts` in the manifest (complex)

- Parse and validate both fields in `src/platform/manifest.ts`. A `part` is checked whenever its own platform is
  selected, so its author sees a mistake without writing a composite: its modules belong to the package, each
  has at least one hosted operation, and none of those is a runtime service.
- Resolve `parts` against `packages.selected.uses` in `src/platform/bindings.ts`, and record which
  operations each part implements. Their names in the composite are already derived there from the alias, and the
  existing check for clashing names covers them.
- Carry the result to the backend as data: for each part its alias, package root, directory, entry, and a list of
  (part symbol, composite symbol).
- The core stays free of filesystem access, and the playground can check a composite with parts, since checking
  needs only manifests.
- Until phase 2, building one fails with a clear "not supported yet" error.
- Tests: each error in the decisions, with the names it reports; two parts with equal symbols; a clash between
  `sqlDbExec` of the composite's own host and a part's.

### Phase 2: stage and join parts on TypeScript (complex)

- `src/backends/ts/boundary.ts` emits `operations.ts`, `parts/<alias>.ts` and the re-exports when there are parts, and
  the program imports `operations.ts`. Use `export { dbExec as sqlDbExec } from ...`, never a `const`, because
  program and host files import each other. Without parts, the output must be byte-identical to today's.
- The re-exports of `bindings.ts` rename every type that is named after an operation. `boundary-plan.ts` has the
  names. A composite with no generated `bindings.ts` gets no re-export for it either.
- `prepareProject` reads each part's files from its package and adds them to the assembly inputs, so they are hashed
  and staged like other host files.
- `src/platform-generated.ts` mirrors the part's files as well, so that an editor resolves the host's import of
  `parts/sql.js`. Exclude `laminar_generated` when reading a part's directory.
- A TypeScript error in a part's file must show which package it came from.
- Tests: the `composite` fixture with `fs` and `net` as parts, both exporting `logLine`, on ts-node with the same
  expected output as the hand-written host; the same build for `ts-browser`; a type and an error thrown from each part;
  editing a part file changes the build key, and editing a file outside the part does not; a part file that is a
  symlink is refused; nothing is written into the dependency; a composite that offers a part and is itself used.

### Phase 3: `sqlite` offers a part (simple)

- Move `sqlite_part.ts` and `sqlite_open.ts` into `host/ts/part/`, with an `index.ts` that exports both, and add `part` to
  the manifest. Fix their relative imports. `host.ts` re-exports `./part/index.js`.
- Do the same move in `sqlite-repl` for now, so the test that compares the two copies still applies.
- No behaviour changes. Both `sqlite` suites must pass, including the proof that adding `Db.busyTimeout` touches three files.

### Phase 4: `sqlite-repl` becomes a composite (complex)

- Contract: `uses { sql: "../../sqlite/platform" [Sql, Db, Stmt, Value, Query] }`, and the same names in `exposes`, so
  applications do not change. Delete the five modules and the ts-node copy of the part.
- The ts-node adapter uses the part. The C adapter's functions for `sqlite`'s operations take the alias (`sql_db_exec`), and it
  gains `sql_db_open` and `sql_db_close`.
- Update the tests that describe the old layout: the workspace helper must copy `sqlite` too; "binds no operation that
  opens or closes a database" becomes "an application cannot reach one", in strict and default mode; the
  byte-for-byte test keeps the C files and drops what no longer exists.
- Remove the test that the compiler which opened phase 6 cannot build `sqlite-repl`. It already fails on main, because
  that compiler cannot read `alias`, and it could not read `uses` either.
- Every scripted session must give the same output and exit status as before on both backends. Do not edit the
  expected transcripts.
- Refresh the playground files (`bun run web:platforms`) and check that the platform still checks there.

### Phase 5: documentation (simple)

- Platform author guide: offering a part and using one, in "Building a platform from others", replacing the
  statement that host files are always copied. Say what belongs in a part and what belongs in a shell, recommend
  `entryEnd` and `destroy`, and list what is not supported yet.
- Both `sqlite` Readmes, the spike (step 3 done, the table of what is copied, the points this plan settles) and the roadmap.
- Move this plan to `docs/done/`.

## Known limits

- **C and Go still copy.** The vendored SQLite (about 9.8 MB) therefore stays in both platforms until step 5.
- **A part's state is module-level on ts-node**, so one process has one instance of each part.
- **Using a part means trusting its code**, exactly as copying it did.
