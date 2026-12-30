# Plan: reuse a platform’s operations module

Status: implemented. Replaces step 3 in the [compound platforms spike](../spikes/compound-platforms.md#suggested-order)
and supersedes the [platform parts proposal](../plans/platform-parts-plan.md).

## Goal

Let a composite use the entire operations module of a single-purpose platform. The
[composition plan](platform-composition-plan.md) already lets a composite select another
platform’s Laminar modules. Today the composite still has to supply their host implementations.
Use the adapter’s existing `assembly.operations` module as the unit of host reuse.

SQLite is the first provider. Its reusable platform owns the database API and the code behind it.
The current `sqlite` CLI and `sqlite-repl` each own their entry wrapper, startup, output, and shutdown.
Both use the same database host code on ts-node.

## Example

The database-only platform exposes `Sql`, `Db`, `Stmt`, `Value`, and `Query`. Its ordinary ts-node
adapter exports the hosted operations and helpers such as `loadSqlite`, `openDatabase`, `lend`,
`unlend`, `entryEnd`, and `destroy` through its existing operations module. Its standalone entry
can be a small headless runner.

The REPL selects the database modules and keeps its own `Log` and `Driver`:

```laminar
uses { sql: "../../sqlite-core/platform" [Sql, Db, Stmt, Value, Query] }
```

Its ts-node adapter opts in by the same alias:

```json
"ts-node": {
    "abiVersion": 2,
    "product": "embedded",
    "entryPolicy": "repeatable",
    "reuseOperations": ["sql"]
}
```

The REPL host can import the ordinary exports through a generated module:

```ts
import { destroy, entryEnd, lend, openDatabase, unlend } from './laminar_generated/operations/sql.js';
```

The REPL still opens the connection, lends it for each request, invokes `platformHandle`, and calls
`entryEnd` and `destroy` at the appropriate points. Its existing application contract leaves out
`!Sql.Open`. Linking `Db.open` and `Db.close` supplies their host implementations. The contract
still controls which effects the application can perform.

## Decisions

1. **The consumer opts in.** `reuseOperations` names `uses` aliases on the selected adapter. An
   alias resolves to the dependency’s adapter for the same profile and ABI version. The provider
   uses its ordinary `assembly.operations` setting, including the existing default. A consumer that
   supplies its own implementation leaves the alias out of `reuseOperations`.
2. **Reuse covers the provider’s full hosted API.** The `uses` entry must cover every hosted operation
   in the provider’s own package, including operations in private modules when checking eligibility.
   If any operation is missing or private, report which one prevents reuse. The existing rules for
   listing module dependencies still apply, and `exposes` still determines the composite’s public
   module names. The first version accepts providers with no `uses` dependencies and no
   `runtimeServices`. A composite’s local operations can use its own host or runtime services.
3. **The composite owns execution.** It supplies its contract, link, entry wrapper, and host entry.
   The provider’s operations module and its helpers must work with the copy ABI and without the
   provider’s entry or generated entry-specific exports. The composite calls any lifecycle helpers
   explicitly. For SQLite, that includes cleanup after a failed entry and disposal at shutdown.
4. **Each hosted operation has one implementation.** The compiler routes a reused operation to the
   dependency’s export, using the same aliased name it already derives for composition. For example,
   `dbExec` supplies `sqlDbExec`. If the composite’s host also exports `sqlDbExec`, report a duplicate.
   Two providers can both export `logLine`, because their composite names have different aliases.
5. **Start with ts-node on copy ABIs 1 and 2.** The provider and consumer must use the same ABI.
   ABI 3 supplies operations to `createProgram`, and C and Go have different host assembly models.
   Those backends and `ts-browser` can be considered when a consumer needs them.

## Implementation phases

### Phase 1. Resolve whole-adapter reuse (complete)

- Parse `reuseOperations` in `src/platform/manifest.ts`. Resolve each alias against the selected
  platform’s `uses` entries and derive the operation mapping in `src/platform/bindings.ts`.
  Validate the full hosted API from the provider’s own package inventory, including private hosted
  declarations. Looking only at the composite’s resolved operations would miss omitted modules.
- Pass the provider’s resolved assembly paths and operation names to the TypeScript backend. Keep
  the compiler core and playground checks independent of filesystem reads by passing package data
  through the existing loader. Validate actual TypeScript exports during assembly.
- Test an unknown or duplicate alias, missing modules, a private hosted operation, a provider with
  `uses` or runtime services, and unsupported profiles or mismatched ABIs.

### Phase 2. Assemble the TypeScript operations (complete)

- Use the existing TypeScript assembly module as the source root. Stage its source files, excluding
  the provider’s declared entry and compiler-generated files, under an alias-specific directory in
  `laminar_generated/`. Preserve package-relative paths and apply the existing host file rules.
  Keep the staged files in the build key and the generated copies in the composite only.
- Generate a module for the composite program to import. Use direct ESM re-exports to route local
  operations and rename provider exports. Also generate `operations/<alias>.ts` so the composite
  host can import the provider’s helpers. Diagnose missing and duplicate operation exports with the
  owner and alias in the message.
- Where provider sources import generated ABI helpers or types, emit forwarding modules at the
  paths they already expect. Re-export the composite’s shared runtime values and restore provider
  type names such as `LmDbExecArg0` from `LmSqlDbExecArg0`. Reuse the same runtime values across
  all providers so exceptions keep their identity. An import of a provider-specific entry export
  should fail the build. Use the same generated layout for editor imports.
- Test two providers with the same export names, a provider operation with generated types, a
  provider-thrown checked error, an accidental import of the provider’s entry, and a build-key
  change after editing provider code. Verify that the provider’s own entry never runs in the
  composite and that builds without `reuseOperations` produce the same output as before.

### Phase 3. Put SQLite behind a database-only platform (complete)

- Add `examples/platforms/sqlite-core/platform` as the single owner of the five database modules and
  their ts-node implementations. Give it a minimal standalone entry with a database-only contract
  and add a smoke test. Keep the existing `sqlite` path, ID, and application contract as the CLI
  platform. Its own modules handle console output and diagnostics, including reporting database
  failures from its driver. Keep the REPL’s `Log`, request protocol, and exit policy with the REPL.
- Both existing platforms select the core modules, re-export them under their existing public names,
  and reuse the entire ts-node operations module. Retain their hand-written C host implementations
  under the composite bindings. Supply `Db.open` and `Db.close` on the REPL’s C adapter so the full
  module binds, with `!Sql.Open` still withheld from REPL applications.
- Run the existing SQLite CLI and REPL tests on ts-node and C. Keep the expected transcripts and
  exit codes. Exercise stale and wrong-kind handles, failed entry cleanup, and the REPL’s refusal
  of application `Db.open` in strict checking and before the request body runs in default mode.

### Phase 4. Document the authoring pattern (complete)

- Show `reuseOperations` in the platform author guide. Explain how to keep a provider’s hosted API
  focused and how a composite writes its own driver around it. Refresh the SQLite READMEs and the
  playground platform inventory. Link the spike and roadmap to this plan when it is accepted.
