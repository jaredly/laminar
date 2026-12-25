# Plan: platform config by convention

Status: complete. All six phases are complete.

`platform.json` makes a platform author write down names and paths that Laminar could decide. The
worst case is the symbol tables: every adapter maps every hosted operation and entry to an arbitrary
foreign name. This plan derives those names from the Laminar names, then removes or defaults the
other fields that carry no information.

## The problem

The repo's 22 manifests hold 55 adapters, and those adapters hold 362 hand-written symbol bindings.

- **The tables only restate a convention.** Nearly every entry is `host_snake_case` in C,
  `PascalCase` in Go or `camelCase` in TypeScript.
- **The exceptions are hand-made disambiguation.** Dropping the module name invites collisions, so
  authors patch around them: `Diag.error` is `diagError`, `Timer.cancel` is `cancelTimer`,
  `Env.get` is `envGet`, and `sqlite` prefixes its C names but not its TypeScript ones.
- **You cannot guess the name.** Reading `Console.print` in a `.lm` file does not tell you what to
  search for in a host, because authors add the module name or not as they please.
- **Adding an operation means editing the manifest** once per adapter, for no added information.
- **Custom names buy nothing.** A binding cannot point straight at an existing library function:
  the function must use Laminar's generated calling convention (in C, a context argument and an
  outcome pointer), so the author always writes a wrapper and is free to name it.

Other fields are also always the same:

| Field | Across all 22 manifests |
| --- | --- |
| `root` | always `"."`; anything else fails `contract-identity` |
| adapter `id` | always `<platform id>/<profile>` |
| several adapters for one profile | never; `ambiguous-adapter` exists only for this |
| `link.source` | always `entry.lm` |
| `exposes`, `requirements` | accepted, then overwritten by `platform.lm` |
| unknown fields | silently ignored outside `assembly` |
| `assembly` paths | `host/c/main.c`, `host/go`, `host/ts` + `driver.ts` + `host.ts`, and so on, with few exceptions |

## Target shape

`demo-io` goes from 105 lines to this:

```json
{
    "schemaVersion": 2,
    "id": "local:demo-io",
    "modules": ["Console", "File", "Random", "Driver"],
    "entries": ["platformRun"],
    "linkImports": ["Driver"],
    "adapters": {
        "c-native": {},
        "go-native": {},
        "ts-node": {},
        "wasm-direct-node": {}
    }
}
```

An adapter says only what is unusual about it. `game-2d` has a real choice to state:

```json
"adapters": {
    "c-native": {
        "abiVersion": 2,
        "entryPolicy": "repeatable",
        "assembly": { "pkgConfig": ["sdl2"] }
    }
}
```

## Design decisions

### 1. The name is the module plus the operation, in each language's own casing

| Laminar | C (`snake_case`) | Go (`PascalCase`) | TypeScript, direct Wasm (`camelCase`) |
| --- | --- | --- | --- |
| `Console.print` (hosted) | `console_print` | `ConsolePrint` | `consolePrint` |
| `Stmt.columnText` (hosted) | `stmt_column_text` | `StmtColumnText` | `stmtColumnText` |
| `Random.nextU32` (hosted) | `random_next_u32` | `RandomNextU32` | `randomNextU32` |
| `platformRun` (entry) | `platform_run` | `PlatformRun` | `platformRun` |

- The rule splits the qualified name into words at `.`, `_` and case changes, then joins them. A run
  of capitals is one word, so `Http.readHTTPBody` is `http_read_http_body`, `HttpReadHTTPBody` and
  `httpReadHTTPBody`. Go and TypeScript keep the capitals inside later words.
- The module is always included, so two modules can share an operation name (`Db.close`,
  `File.close`) without the author disambiguating.
- There is no `host_` or `app_` prefix in C. Hosted operations are fields of the `lm_host` table, not
  global symbols, and the module name already gives context.
- Different Laminar names can still convert to one foreign name: `Db.fooBar` and `DbFoo.bar`, or
  `A.fooBar` and `A.foo_bar`. That is an error naming both declarations, never a silent rename. The
  check covers entries too. None of the bindings in the 22 current manifests clash or hit a
  reserved name under this rule.
- Rejected: `Console_print` in every language. It is easier to search for, but goes against each
  language's naming style.
- Rejected: the bare operation name (`print`). When two modules share a name, adding an operation
  breaks an existing one.
- Unchanged: ABI 3 hosts that use `createHostOperations`, and playground hosts, already key
  operations by the Laminar name (`'Console.print'`).
- Generated type names follow from the symbol through the existing code: `lm_console_print_outcome`
  in C, `LmConsolePrintOutcome` in Go and TypeScript.

### 2. No override

Remove `operations` and `exports` outright rather than keep them as optional overrides. No existing
platform needs one, and the calling-convention point above means a wrapper is always required. An
unusable name (a C keyword, a generated name, a `'` in an identifier) is an error on the Laminar
declaration, and the fix is to rename it there.

If a real need appears, the smallest addition is a sparse per-adapter
`"names": { "Console.print": "my_print" }`. Adding it later breaks nothing.

The lower-level binding file (`src/boundary/bindings.ts`) still takes explicit symbols. It is the
compiler's internal input, generated by the coordinator, and no platform author writes it.

### 3. Adapters are keyed by profile

A target already selects a profile, so the profile identifies the adapter. The adapter id becomes
derived (`<platform id>/<profile>`) and stays in artifact metadata. The `--adapter` flag and the
`ambiguous-adapter` error have nothing left to do and are removed.

### 4. File paths get defaults, and can still be overridden

Unlike function names, build inputs do vary (`sqlite` has a second C source and an include root).
Each omitted `assembly` field gets a default:

| Profile | `module` | `entry` | `operations` | `sources` |
| --- | --- | --- | --- | --- |
| `c-native` | | | | `["host/c/main.c"]` |
| `go-native` | `host/go` | | | |
| `ts-node` | `host/ts` | `driver.ts` | `host.ts` | |
| `ts-browser` | `host/ts-browser` | `index.ts` | `host.ts` | |
| `wasm-direct-node`, `wasm-direct-browser` | `host/wasm` | `driver.mjs` | `host.mjs` | |

- Defaults apply per field, so `sqlite` writes only `sources` and `includeRoots`.
- `operations` is defaulted only when the platform has foreign operations and the ABI is 1 or 2.
  ABI 3 has no static operations module.
- The coordinator fills in defaults. `validateAssemblyDeclaration` keeps receiving a complete
  declaration, so the boundary layer does not learn about platform layout.
- `abiVersion` defaults to 1. `product` keeps its current default (`embedded` for browser profiles,
  `executable` otherwise).

### 5. Smaller fields

- `root` is removed: it is the manifest's directory.
- `link` becomes `linkImports` (default `[]`). A platform with `entries` must have an `entry.lm`; one
  without entries (the benchmark platform) needs none.
- `exposes` and `requirements` are rejected in JSON. `platform.lm` owns them.
- Unknown fields are errors at every level.

### 6. Clean break

`schemaVersion` becomes 2. Version 1 fails with one message that names this format and links to the
author guide. There is no dual-format support after the last phase, and published platform bundles
must be rebuilt.

### Not changing

- **`runtimeServices`**: it binds operations to compiler services, which is a real choice. Its
  `slots` table deserves its own look.
- **`modules`**: discovering modules from the directory would need directory listing in the
  browser's in-memory host.
- **`abiVersion`, `entryPolicy`, `scheduler`, `product`**: these change behavior.

## Phases

Each phase leaves the repo working. Phases 1 to 3 change names and phases 4 and 5 change the file
format, so the plan can stop after phase 3 and still deliver the main request.

### Phase 1: derive names when the tables are absent (complex) — complete

As built, this differs from the bullets below in three ways:

- `playgroundHosted` reads the symbols the coordinator already resolved (`project.spec.bindings`)
  instead of calling `foreignName` again, so the two cannot disagree.
- JavaScript reserved words are now reserved symbols for TypeScript and direct Wasm, as C keywords
  are for C. An entry named `delete` could not be exported under its own name.
- A TypeScript contextual word such as `get` or `from` still passes as an entry name, but the
  emitter exports it as `_kw_get`. Hosted operations are not affected.

- Add `src/platform/foreign-names.ts` with `foreignName(laminarName, profile)`, the only
  implementation of the rule.
- In `deriveBindings` (`src/platform/bindings.ts`), derive symbols when an adapter omits
  `operations` or `exports`. Keep the explicit tables working until phase 3.
- Check derived names with the existing `symbolProblem` rules, and check for clashes within an
  adapter. Report `platform/foreign-name` at the
  `hosted` declaration (`HostedOperation.loc`) or at the manifest for an entry. Add `main` to the
  names reserved for C, since the host defines it.
- Use the same function in `playgroundHosted` (`web/platform.ts`), which reads `adapter.operations`
  directly. If it is missed, compiled playground programs silently lose their host functions.
- The default platform picks a fresh entry name when the application already uses
  `laminarDefaultRun`, but its host files need a fixed symbol. Extend the coordinator-only
  `bundledDefault` input with the public entry name (`platformRun`), separate from the linked
  definition name. This is not a manifest feature.
- **Report missing operations in ABI 1/2 TypeScript.** Today a missing function fails only when it is
  called, with `f is not a function`. Generate a check in `src/backends/ts/lower.ts` that names
  every missing function (``the host does not export `consolePrint` for `Console.print` ``). Run it at the first entry
  call, not at import: host modules import `program.js` back, so their exports may not be
  initialized yet. ABI 3 and direct Wasm already check, and C and Go fail to compile.

Tests: the naming rule for each profile (digits, runs of capitals, underscores), nested `impl` names,
clashing and reserved names with their locations, a
missing ts-node operation, and a default-platform application that defines `laminarDefaultRun`.

### Phase 2: rename the hosts (simple, long) — complete

For each package, delete `operations` and `exports` and rename its host code in the same commit:

- the packages under `examples/platforms/`, plus `test/platforms/phase6-stage0/pf`;
- the default platform (`src/default-platform.ts`, `src/default-platform-hosts.ts`);
- manifests and hosts built inside tests, chiefly `test/platforms/test-host.ts`,
  `test/wasm/platform.test.ts`, `test/web-*.test.ts` and `test/boundary/*`;
- `bench/tea-ui-arms.ts`, which edits `adapter.exports`.

C and Go hosts also use generated names that follow the symbol (`lm_print_outcome` becomes
`lm_console_print_outcome`), including union aliases and `LM_..._TAG_...` constants. Take the new
spellings from the generated bindings. Run `bun run web:platforms` afterwards.

### Phase 3: remove the tables (simple) — complete

As built: the loader rejects an adapter's `operations` or `exports` table with a message that
states the naming rule. The assembly check that requires `assembly.operations` (ABI 1 and 2
TypeScript) keeps its message and now reports the code `assembly-operations`, since it is not a
table. Phase 5 removes it. `suffixOf` is gone, so generated names use the whole symbol
(`lm_host_line_outcome`).

- Drop `operations` and `exports` from `PlatformAdapter` and the loader, and reject them with a
  message that states the naming rule.
- Remove `suffixOf` (`src/boundary/emit/wire-plan.ts`), which strips `host_` and `app_`: no platform
  name has those prefixes now. Update boundary fixtures that relied on it (`host_line` now gives
  `lm_host_line_outcome`).
- Rewrite the two tests that are about symbol tables:
  - `phase6-extensibility.test.ts` should assert that adding an operation to an existing module does
    not touch `platform.json`, which is a stronger guarantee than today's.
  - `stage4-commands.test.ts` changes a symbol to prove the cache key changes. Rename the hosted
    operation instead.

### Phase 4: version 2 of the format (complex) — complete

As built:

- `LocalPlatform` has a flat `linkImports` and no `schemaVersion` or `link`. Its `root` is derived
  from the manifest's path.
- `preparePlatformProject` requires a `profile`, since the profile selects the adapter.
- Strictness covers the `runtimeServices` table too, which keeps its own `schemaVersion` of 1 and
  the code `platform/runtime-services`.
- Manifests already omit `"abiVersion": 1`. They still state `product` and every `assembly` field;
  phase 5 removes those that equal a default.
- `scripts/bundle-playground-platforms.ts` no longer parses manifests: it already bundles every
  `.lm` file of a package, `entry.lm` included.
- `openingSpelling` writes version 1 for the old compiler from the loaded platform. The loader does
  not fill in `assembly`, so phase 5 must apply its defaults there as well.


- Rewrite `loadPlatformConfig` around the new shape with strict fields. Replace the single "Invalid
  local platform contract" message with one that names the bad field.
- Normalize into the existing `LocalPlatform`: keep `adapters` as an array there, with derived `id`
  and `profile`, so the web and coordinator code barely changes.
- Remove `--adapter` from the CLI, `adapterId` from the request types, and `ambiguous-adapter`. Keep
  the `unsupported-adapter` message that lists supported profiles.
- Always read `entry.lm` when there are entries, in `src/platform-project.ts`,
  `web/bundled-platforms.ts` and `scripts/bundle-playground-platforms.ts`, which parses the manifest
  itself.
- Convert every `platform.json` with a throwaway script, then update manifests built in tests and
  the default platform. Run `bun run web:platforms`.

### Phase 5: default the assembly (simple) — complete

As built:

- The defaults are `defaultAssemblyDeclaration` in `src/platform-project.ts`, a pure function of
  the profile, ABI, whether the platform has hosted operations and the stated declaration.
  `defaultProduct` gives the product default, and `attachAssembly` uses both. The loader still
  leaves `assembly` and `product` unset.
- A defaulted path that is not in the package fails with `assembly/missing-default`, for example
  `host/ts/driver.ts not found; set "entry" in the ts-node adapter's "assembly"`. A stated path
  keeps the existing errors.
- `deriveBindings` no longer has the `assembly-operations` check, and its test is gone.
- Every manifest omits each field that equals its default. Each rewritten adapter was checked
  against the declaration, product and ABI that the old manifest stated. `stepper`'s `index.mjs`
  is `driver.mjs`. `tea-ui` and `retained-values` use `host/ts`.
- The benchmark platform still needs no host files: its build goes through
  `preparePlatformProject`, which never assembles.
- The tests that read `product` or `assembly` from raw JSON now read resolved values through
  `test/platforms/resolved-manifest.ts`. `opening-spelling.ts` writes the defaults for version 1.
- New tests: `test/platforms/assembly-defaults.test.ts`.
- The Readmes under `examples/platforms/` still name `host/ts-node` and `index.mjs`. Phase 6 updates them.


- Add the defaults from decision 4 in the coordinator (`attachAssembly` in
  `src/platform-project.ts`), and remove the "must declare its assembly `operations` module" check
  from `deriveBindings`.
- Remove fields that equal their defaults from every manifest. Rename `stepper`'s `index.mjs` to
  `driver.mjs`, and `host/ts-node` to `host/ts` in `tea-ui` and `retained-values`, unless something
  outside the package imports those paths.
- Check that a missing default file gives an error naming the path and the field that overrides it.

### Phase 6: documentation (simple) — complete

- `docs/platform-author-guide.md`: state the naming rule near the top; update the steps for adding
  an operation, the code samples, the alias table, the ts-node warning and the final checklist.
- `docs/host-bindings-assembly.md`, `docs/host-bindings-api.md`, `docs/host-bindings-codegen.md`,
  `docs/wasm-backend.md` and the example Readmes: update symbols, manifests and `--adapter`.

### After the plan: names in composites

[Platform composition](platform-composition-plan.md) landed on main while this plan was in progress, with
adapter tables that named a dependency's operation by its package id. The merge removed those tables too:

- The selected platform's own operation is named from `Module.operation`, as above. A dependency's operation is
  named from `<alias>.<listed module>.<operation>`, the spelling the composite's own modules use, through the same
  `foreignName`. With `uses { sql: "../sqlite/platform" [Db] }`, `sql.Db.exec` is `sql_db_exec` in C,
  `SqlDbExec` in Go and `sqlDbExec` in TypeScript and direct Wasm.
- The alias is the one in the selected platform's contract. If several entries list one module, the first in
  contract order names it.
- A clash or a reserved name is still `platform/foreign-name`. For a dependency's operation it points at the
  alias, which is what the composite's author can change.
- The missing and unknown operation errors (`platform/operation-bindings`, `platform/entry-bindings`) are gone, since
  there is no table to be wrong. `local:sqlite/Db.exec` stays the name in messages and the key in `runtimeServices`.
- `laminar dev` and the language server have no adapter setting either: a profile selects the adapter.

## Verification

Use named tests, not the full suite:

- each phase: `bun run typecheck`, `bun run format:check` and the tests for the files it touches;
- phase 2: the test file for each renamed platform, on every adapter whose toolchain is installed.
  Report any adapter that was skipped, because C and Go mistakes only show up when compiled;
- phases 2, 4 and 5: `test/web-platforms.test.ts`, `test/web-repl-worker.test.ts` and
  `bun run web:build`.

Done when no `platform.json` contains a foreign symbol, adding a hosted operation to an existing
module needs no manifest edit, and `foreignName` is the only place that spells a derived name.

## Overlap with other plans

[Module-local generated files](../plans/platform-module-local-generated.md) edits the same host files, for
import paths rather than names. The two are independent, but should not run in parallel. If this
plan lands first, that one can assume the default host directories.
