# Platforms built from other platforms: the Laminar side

> Status: done, 2026-12-24. Step 2 of the [compound platforms spike](../spikes/compound-platforms.md#suggested-order).
> Step 1, [splitting the `sqlite` host](sqlite-part-split-plan.md), is done. Step 3, reusing a dependency's
> host files, is next.

## Goal

A local platform can use modules from other platforms and re-export them:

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

The application still selects one platform and imports `pf.Db` and `pf.Http`. It cannot tell that the
platform is a composite.

Modules never name a platform. A module in the composite writes `import sql.Db`, and `sql` gets its meaning
from the `uses` block of the package the file belongs to. `uses` only makes a package's exposed modules
importable, and lists which ones; it does not select that package as a platform. Only an application's `app`
header does that.

The composite's modules can also wrap a dependency's type and expose the wrapper instead:

```laminar
import sql.Db

type linear opaque Store := {db: Db}
```

The application then receives `mut ~Store` and cannot reach the `Db` inside. The host is unaffected, because
a `Store` never crosses the boundary.

**After this plan** a composite checks, and also builds and runs if its own host files implement every
`hosted` function in the modules it lists. **Not in this plan:** reusing a dependency's host files. That is step 3 of the spike, and
until then those files are copied, as `sqlite-repl` does.

## What was tried

I prototyped this in a scratch checkout: a composite of two small packages, each with its own `Log` module
and an error case named `NotFound`, one of them with a resource. It loaded modules as they were
reached, without the explicit lists of decision 9. About 40 changed lines, mostly in
`src/platform/module-options.ts`.

| Question | Result |
| --- | --- |
| Do two owners check, build and run together? | Yes on ts-node, with `LAMINAR_VERIFY_IR=1`. On C I only emitted the bindings. |
| Do two `Log` modules stay distinct? | Yes. Each call reached its own host function. |
| Can the application reach a dependency's alias? | No: `Unknown package fs`. |
| Can one error case hold all of a part's errors, across the host boundary? | Yes, on ts-node and C, thrown by the host, then caught and rethrown in Laminar. |

Separately, a `Store` like the one above, added to a copy of `sqlite`, ran on ts-node and C with no host changes.
The application could not import `Db` or read `s.db`. Wrapping across two packages is untested.

The prototype did not cover renaming in `exposes`, runtime services, diamonds, nested composites or the playground.

## Decisions

**From the spike, now settled**

- **Dependencies are whole platforms.** There is no separate "part" package kind, so `sqlite` still runs alone.
- **A reusable part puts all its errors under one case named after itself.** No language change.

**New here**

1. **The error payload is a plain union, not a named sum:**

   ```laminar
   type Failure = [Syntax(String), Constraint(String), Busy, Misuse(String), Io(String), Range(String)]
   type Error = [Db(Failure)]
   ```

   Then `throw Db(Busy)` and `Db(Constraint(m)) -> ...` work as written. With a named sum (`:=`), throwing
   needs `Db(Db.Failure.Busy)`. The spike suggested the named sum; this replaces that.
2. **Only parts wrap their errors; a shell does not have to.** A program has one shell, so its flat cases can
   only clash with part names. `go-http` keeps `throw NotFound("...")`, the most common line in a handler.
3. **Identity stays with the declaring package.** `Db` is `package/local%3Asqlite/Db.lm` in every platform that
   uses it. Two routes to one package give one `Db` type.
4. **One package per id.** The same id at two different directories is `platform/duplicate-package`.
   A cycle is `platform/package-cycle`.
5. **A composite can import only modules that a dependency exposes** and that it has listed (decision 9). That includes what the
   dependency itself re-exports. The dependency's `requires`, `link`, `entries` and `adapters` are ignored.
6. **Aliases are private to the contract's package.** `sql.Db` works in the composite's own modules, not in the
   application or in other packages. Conversely, the application's alias (`pf`) stops working inside
   platform modules, where it resolves today by accident.
7. **Exposed names are unique.** `exposes [http.Log, sql.Log]` is an error; `sql.Log as SqlLog` renames.
   `import pf.SqlLog` then binds `SqlLog`.
8. **Contract signatures see the composite's own modules and its exposed names.** A signature that mentions a
   dependency's type must therefore expose that type's module.
9. **`uses` lists every module it brings in, and nothing arrives implicitly.** The composite's adapters must
   implement exactly the `hosted` functions of its own modules and the listed ones, whether or not anything
   calls them.
   - Importing or exposing an unlisted module is an error. So is listing a module that imports an unlisted one:
     listing `Query` without `Stmt` is `platform/unlisted-module`, naming both. The compiler never adds it.
   - Listing `Db` does not bring in `sqlite`'s `Console` or `Diag`, so they need no implementation.
   - The unit is a module. `Db` brings `Db.open` and `Db.close` even if the contract withholds `!Sql.Open`.
   - If a listed module imports a private one, that one must be listed too. Listing makes the obligation
     visible; the private module still cannot be imported or re-exported.
   - The selected platform's lists cover the whole build. For a nested composite, a module needed from a deeper
     package is listed by adding a `uses` entry for that package. Decision 3 makes both routes one package.
10. **Adapter tables name a dependency's operation by package id:** `"local:sqlite/Db.exec": "host_db_exec"`.
    The composite's own stay `"Log.line"`. Ids are unique in a build and work at any depth; aliases would not
    for nested dependencies. Step 3 will fill these entries in from the dependency.
    *Superseded: there are no tables, and symbols are derived from the `uses` alias (`sql_db_exec`); see
    [names in composites](platform-config-conventions-plan.md#after-the-plan-names-in-composites).*
11. **Paths live in `platform.lm`, not `platform.json`.** `exposes` and `requires` already refer to the
    aliases there. An entry is `alias: "path"`, without the word `platform` that an `app` header has, because
    `uses` does not select a platform.
12. **Bundles cannot contain a composite yet.** A platform bundle must be self-contained, so opening one whose
    contract has `uses` is `distribution/composite-platform`. Library pins need no change until that is lifted.

## Phases

Phases 1–4 are in order. Phase 5 is independent. Phase 6 is last.

### Phase 1: syntax (simple) — done

- In `laminar.cst`, add a `uses` header (one or more `alias: "path" [Module, ...]` entries, one-line and
  multi-line, like `requires`) and contract exposures: `Name`, `alias.Name`, `alias.Name as Other`. Leave the `Exposures`
  rule that imports use alone. Run `bun run laminar-parser` and check in both generated files.
- Extend `HeaderItem` and `isHeader` in `src/frontend/ast.ts`, and the header cases in
  `src/frontend/impls.ts`, `src/frontend/pure.ts` and `src/repl.ts`.
- `resolvePlatformContract` accepts the new nodes but rejects `uses` with a "not supported yet" error, which
  phase 2 removes. Existing contracts must behave the same.
- Tests: parsing and errors for each form, duplicate aliases, a missing, empty or duplicated module list, an alias that is
  not a lowercase name, and the label and tree-sitter golden tests under `parser-generator/`.

As built:

- The nodes are `uses-header` (`entries: {alias, path, modules, loc}[]`) and `exposes-header`
  (`items: {alias?, name, as?, loc}[]`, which replaces `names`).
- A missing module list, `a.b.Name` and `Name as Other` are syntax errors. `resolvePlatformContract` reports
  the rest where it is written: an empty `uses {}` (`platform/uses-entry`), `platform/uses-alias`,
  `platform/duplicate-alias`, an empty or repeated module list (`platform/uses-modules`) and
  `platform/module-name`.
- Phase 2 removes two errors, `platform/unsupported-uses` and `platform/unsupported-exposure`. Until it does, an
  alias in `exposes` that no `uses` entry declares gets the second one, and names that clash across
  aliases are not compared.

### Phase 2: package graph and module resolution (complex) — done

- Add `src/platform/packages.ts`. Starting from the selected package, it resolves `uses` recursively into
  packages with an id, root, manifest, contract, alias table and an exposed-name table that points at the
  declaring package and module. It takes a `loadPackage(root)` callback returning `platform.lm` and
  `platform.json`, so the core stays free of filesystem access. Prepared input without the callback works as
  long as the contract has no `uses`.
- Check here: ids and cycles (decision 4), paths starting with `./` or `../`, manifest and contract ids that
  match, aliases and exposed names that exist, and no package root inside another. Report each error at the
  `uses` or `exposes` entry that caused it. Compare canonical paths, as `prepareProject` does.
- Rewrite the resolver in `src/platform/module-options.ts` around "which package owns this source":
  - application importer: the application alias, through the selected package's exposed names;
  - package importer: its own modules by plain import, or `alias.Name` through its own `uses`;
  - every load stays inside the declaring package's root, before and after symlinks are resolved, and gets
    that package's source id. `authorizeHosted` is true for sources a platform package owns.
- `platformGraph` loads the composite's own inventory plus every listed module. It gives contract signatures
  the names in decision 8. After loading, it reports any dependency module that was reached but not listed, at
  the `uses` entry, with the module that imports it. Its current contract-side lookups go through `${alias}.${name}`; give them a
  direct route, because decision 6 removes that alias inside packages.
- An import through a renamed exposure binds the exposed name when it has no `as` of its own.
- Tests, with in-memory packages where possible: each error above, unlisted modules (imported, exposed, and
  needed by a listed one), private modules, renaming, a diamond, a
  nested composite, two same-named modules, `uses` through a symlink, and an application or library that tries
  a dependency's alias. All existing platform tests selected by the change must pass unmodified, apart from
  any that pin the accidental alias in decision 6.

As built:

- `packages.ts` also reads the contract headers. `resolvePackages` returns every package, each with its alias
  table and exposed names. `resolvePlatformContract` keeps what concerns the application.
- An entry may list any name its platform exposes, including one re-exported from a deeper package, or a private
  module of its own. Decision 5 needs this, since importing `mid.FsLog` means listing it. That one listing
  also covers the module for the whole build. A deeper module that no used platform exposes still needs its own entry.
- Unlisted modules are collected while the graph loads, through a new `validateGraph` graph option, so one check
  reports them all, along with other loading errors. Each error is at the alias of the entry that should list the
  module, or of the entry that led to it, and points at the `import`. If a nested contract's own list is
  incomplete, the error is in that contract. An unlisted module in `exposes` is reported at the exposure.
- A dependency's module that is missing from its package's `modules` can never be listed. The error says so.
- `resolveImport` now returns the source and the name to bind, which is how a renamed exposure binds.
- Two directories where one contains the other are `platform/nested-package`. Other new codes are
  `unknown-alias`, `unknown-module`, `private-module` and `package-loader-required` (a caller without
  `loadPackage`, which is the playground until phase 4).
- `laminar check` calls a new `checkProject`, and the editor uses the same disk loader, `packageLoader`. For
  a composite, `check` covers sources and requirements but not the adapter's operation and entry tables, its
  assembly or its runtime services from dependencies. `build`, `run`, `emit` and `test` stop with
  `platform/unsupported-composite` in `preparePlatformProject`. Phase 3 removes that error and the special case
  in `checkProject`.
- No existing test relied on the accidental alias of decision 6.

### Phase 3: several owners in one build (complex) — done

- `hostedOperations` takes each operation's `ownerId` from its declaring source, and names it as in
  decision 10. `deriveBindings` covers the operations of the composite's own and listed modules, and its error lists the
  missing and unknown names. Today it lists neither, which is hard to act on in a composite.
- `authorizedResources` covers resources from every own and listed module, not only the selected
  package's inventory. A resource's wire owner in `src/boundary/transfer.ts` comes from its identity, which
  replaces `TransferPolicy.resourceOwnerId`.
- `RuntimeAuthority` keeps `ownerId` (the selected platform) and gains the set of owners. A service binding's
  owner is its declaring package. `validateServiceBinding`, `verifyRuntimeAuthority` and
  `freezePlatformSelection` accept any owner in the set and still refuse others. Only the selected adapter's
  `runtimeServices` table applies, so two providers for one slot cannot arise. It uses decision 10's names.
- `prepareProject` supplies `loadPackage` from disk. Every package's contract, manifest and modules go into the
  `platform-package` fingerprint, so editing a dependency invalidates cached builds.
- Generated files are written only into the selected package, never into a dependency.
- Tests: build and run a composite of two small fixture packages on ts-node and C, covering a resource from a
  dependency, both `Log` modules, an error from each part, `lm_destroy`, and one runtime service declared by a
  dependency. One package also has a hosted module that the composite neither lists nor implements; listing it
  without an implementation must fail. Editing any dependency file must change the build key. A foreign owner must still be refused.

As built:

- Every owner comes from the identity of the declaration itself, through one helper (`declaringPackage` in
  `src/frontend/identity.ts`). There is no separate path for composites. The boundary validator also refuses an
  operation whose `ownerId` is not its declaring package, and an operation or resource of an unlisted module
  never reaches it.
- `qualifiedName` in `src/platform/packages.ts` spells the names of decision 10 for the `operations` table, the
  `runtimeServices` table and every message. A binding error reads
  ``Selected adapter must implement every hosted operation exactly once; missing `local:fs/File.open`; unknown `fs.Log.line` ``;
  the one for entries has the same form.
- `RuntimeAuthority.dependencies` holds the other packages and is absent when there are none, as is
  `dependencies` in the `platform-package` fingerprint. So nothing changes for a platform that uses no other:
  its generated files, bindings and build keys are as before. A dependency counts with its contract, its parsed
  manifest and its whole module inventory, listed or not. Its host files and link source are never used and do
  not count.
- `platform/unsupported-composite` and `checkProject` are gone. `check` calls `prepareProject` again, so a
  composite's tables, runtime services and assembly inputs are checked as any platform's are.
- How a host file refers to a dependency's types. No name depends on which package declares a type, except in
  the last case, so equal names in two packages do not collide:
  - C: by the symbol the adapter gives the operation. `host_fs_open` has `lm_fs_open_outcome`, and an argument
    of `host_fs_line` that needs a type has `lm_fs_line_arg0`. An error type has no name of its own; a host
    writes `typedef __typeof__(((lm_fs_open_outcome *)0)->as.declared.error) fs_error;`.
  - Go: the same by symbol, `LmFsOpenOutcome` and `LmFsLineArg0`.
  - TypeScript, ABI 1 and 2: by symbol, `LmFsLineArg0`.
  - TypeScript, ABI 3, which exports nominal types under their own names: `Entry` stays `Entry` while one
    package declares it. When several do, each is named after its package, `Entry_local_fs` and
    `Entry_local_net`. (Equal names within one package still get a fingerprint, as before.)
- Go builds and runs the same composite as C and ts-node. Direct Wasm runs composites, but it carries no
  resources on any platform and refuses one with `boundary/resource-abi`.

### Phase 4: real packages, playground and bundles (simple) — done

- Add a test fixture that composes the real `go-http` and `sqlite` platforms with the contract above and a
  driver that opens the database for each request. Give it a stub adapter and only check it: the two share no
  backend until step 4 of the spike. Include an application that must be rejected for calling `Db.open`.
- Add a two-package wrapping test that runs on ts-node and C: a composite whose `Store` wraps a dependency's
  resource, opens and closes it itself, and translates its errors into `Store.Error`. The application must be
  rejected for importing the hidden resource, reading the wrapper's field, or opening a store when the contract
  leaves out the open effect.
- Give the browser's `web/bundled-platforms.ts` a `loadPackage` over its bundled files, and test a composite
  there.
- Refuse composite bundles (decision 12) in `cli/distribution/install.ts`.
- When two packages have a same-named effect, diagnostics print
  `package/local%3Ab/Log.lm:Log.Write`. Print the package id and the name
  instead, for example `local:b/Log.Write`, and leave unambiguous names as they are.

As built:

- The real `go-http` and `sqlite` platforms are used by relative path from `test/platforms/web-sqlite/`. Its
  `Driver` opens `:memory:` for each request, lends the database to the application's `handle`, closes it on
  every exit and maps `Http.Error` and `Db.Error` to responses. The stub adapter lists the 25 hosted operations of
  its listed modules. The `ok` application checks. The `open` application fails with `undeclared-effect`.
  `test/platforms/web-sqlite.test.ts` has 2 tests.
- `test/platforms/composite-wrap/files.ts` holds `kv`, which exposes `Db`, and `store`, which lists `Db` and exposes
  `Store` and `Log`. `Store` is `type linear opaque Store := {db: Db}`. Its `Driver` opens it and closes it on every
  exit. It runs on ts-node and C with the same output and status (3). The application is rejected with
  `import-path` (`pf.Db`), `opaque-representation` (`store.db`) and `undeclared-effect` (an application that opens a
  store). `test/platforms/composite-wrap.test.ts` has 5 tests.
  - The plan's `mut Store.({db: db}) -> db` did not compile as a parameter or lens: it gave `shared-into-mut` and
    `linear-unconsumed`. `close` takes `mut Store.({db: db})`. `put` and `get` take `mut ~store` and use `~store.db`.
  - Hosted values are `Int`s and `String` arguments. A string result would need an owned host buffer, which this
    fixture avoids.
  - The store's `open` effect is `Store.Open`, and only `Driver` holds it. The application's `main` does not, so the
    contract leaves it out.
- The playground's `prepareBundledPlatform` passes a `loadPackage` over the bundled files. A test registers the
  test-only packages `kv` and `store`; the visible examples are unchanged. The test is in `test/web-platforms.test.ts`.
- `refuseCompositeBundle` in `cli/distribution/install.ts` refuses a `platform.lm` with a `uses` header with
  `distribution/composite-platform`. `openBundle` calls it for platform bundles. The `dist pack` command calls it
  before writing, for any directory. `test/platforms/composite-bundle.test.ts` has 4 tests.
- `displayEffect` qualifies a platform package's effect as `<package id>/<path>`, as in `local:net/Log.Write`. Other
  sources keep the source id. `test/platforms/composite-build.test.ts` checks the diagnostic for two `Log.Write`
  effects, and the `effect-identities` assertion now expects the new form.
- Pre-existing failures at the starting commit, unchanged: the three `the dotted grammar` tests in
  `test/impl.test.ts` and the `infer/` import-layer test in `test/infer-layout.test.ts`.

### Phase 5: move `sqlite` to one error case (complex) — done

- Change `Db.Error` as in decision 1 in `sqlite` and `sqlite-repl`, keeping their shared modules and part files
  byte-identical. Update both C and ts-node parts, both drivers, all apps and the tests that match on cases.
  Program output, exit statuses and reported messages must not change.
- **The `busyTimeout` proof needs a newer base.** It builds an extended `sqlite` with the compiler from the
  commit that opened platforms phase 6, to show that adding an operation needs no compiler work. That compiler
  cannot carry a union inside an error (tried: `boundary/unsupported-type`). Move `PHASE6_BASE` to the last
  commit before this phase and rename it. The proof keeps its meaning: the extension works with a compiler
  that predates it. Update the historical claim in the platform author guide and the `sqlite` Readme.
- Leave `go-http` (decision 2) and `restricted` (not used as a part) alone.
- Run both sqlite suites in full on C and ts-node.

What changed:

- On ts-node a case without a payload has no `items` when it is inside an error's payload, so the host
  throws `{ tag: 'Db', items: [{ tag: 'Busy' }] }`. With `items: []` the boundary reports `invalid-value`.
- `describe` in `busy`, `bank`, `statements` and the test programs matches `Db(failure)` and passes it to
  a second function. **A compiler bug makes this necessary:** in a function over an open union, a nested
  pattern such as `Db(Busy)` next to a `_` arm makes the TypeScript emitter print code that `tsc` rejects
  (`Object is of type 'unknown'`). C, `catch` arms and closed unions are unaffected. Not fixed here.
- The compiler for the `busyTimeout` proof is `934695bd`, a commit on main. It has to be recent enough to read
  braced `if` and `alias`, which landed on main during this work; the snippets in this plan use the older
  spelling (`type X :=` and `type X =`). `sqlite-repl`'s test keeps the commit that opened phase 6.
- The ts-node part keeps statements that compile to nothing until their database closes. Node 24.14 crashes
  in `close()` when one was garbage collected first. This was already possible; the change in allocation
  made the `errors` program hit it every time.

### Phase 6: documentation (simple) — done

- Platform author guide: a "Building a platform from others" section covering `uses` and its module lists, `exposes`, visibility,
  wrapping a dependency's type (a wrapper around a resource must be `linear`, and any public `unwrap` is callable
  by the application), operation names, the error convention, giving withholdable operations their own effect (as `!Sql.Open` does),
  and that host files are still copied. Update the "Restricting a platform" and
  "Distributing" sections to match.
- Language guide: the `uses` header, if it documents the other contract headers. Architecture guide:
  package graph and owners.
- Update the spike and the roadmap, then move this plan to `docs/done/`.

## Known limits

- **`main` must declare the platform's whole error row.** An application whose `main` throws only `Db.Error`
  is rejected if the contract also lists others. This already happens on `sqlite` today, but composites have
  longer rows. Annotating `main` with the contract signature works.
- **Parts still cannot state how many entries they tolerate**, so nothing stops a concurrent shell from using a
  single-entry part. That belongs with the host work in step 3.
