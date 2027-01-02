# Platform author guide

This guide shows how to connect Laminar programs to host code in C, Go, TypeScript or WebAssembly. Read
the sections up to [the second boundary](#the-second-boundary-unions-and-where-compiler-work-begins)
first: they cover what you can add with declarations and adapters alone. The later sections are
independent, so pick the ones that match your platform:

- **Composing:** [restricting a platform](#restricting-a-platform),
  [building one from others](#building-a-platform-from-others), and
  [distributing one](#distributing-a-platform-or-library).
- **Resources:** [vendored foreign code](#resources-and-vendored-foreign-code), and
  [lending a host's resource](#lending-a-host-owned-resource-to-repeated-entries).
- **Servers:** [a request handler](#a-single-backend-request-handler), and
  [concurrent entries and callbacks](#concurrent-entries-and-host-triggered-callbacks).
- **Holding a program's values in the host:**
  [application types and a model](#application-supplied-types-and-a-host-held-model), and ABI 3 on
  [TypeScript](#passing-values-by-reference-on-typescript-abi-3) and on
  [C and Go](#passing-values-by-reference-on-c-and-go-abi-3).
- **Games and browsers:** [a text game](#a-text-game-platform-frames-keys-and-a-host-clock),
  [2D games](#a-2d-game-platform-c-first),
  [Android](#android-c-hosts-and-packaging-c-android), and
  [the playground](#browser-playground-support).

To add one operation to a platform you already have, use
[the checklist](#adding-the-next-operation-checklist). "Stage" and "phase" numbers in the text refer to
the [plan](done/platforms-plan-phase6.md) this work followed. The runnable material is
[`examples/platforms/author-walkthrough`](../examples/platforms/author-walkthrough/Readme.md), which
`test/platforms/phase6-extensibility.test.ts` checks in CI.

Background: [the platforms plan](done/platforms-plan.md) (design),
[host bindings API](host-bindings-api.md) and [assembly](host-bindings-assembly.md) (the
boundary the generated code implements), and the
[`portable-cli`](../examples/platforms/portable-cli/Readme.md) example for the normal commands.

## What a platform is

A platform is a package of ordinary Laminar modules plus a manifest and host code.

| File | Role |
| --- | --- |
| `platform.lm` | The contract: the platform id, the names an application must supply (`requires`) and the modules it may import (`exposes`). |
| Public modules (`Console.lm`, `Random.lm`, ...) | Types, effects, checked errors and **hosted operations**: bodyless `hosted name :: signature` declarations inside an `impl`. |
| `Driver.lm` | Platform code that calls the application's `main` and maps outcomes (checked errors, success) to an exit status. The platform never imports the application. |
| `entry.lm` | Present when the platform or one of its adapters has entries. It is appended to the application root and holds the wrappers that pass `main` to the driver. Only the wrappers cross the host ABI. |
| `platform.json` | The configuration: the module inventory, the entries, the linked imports and one adapter per profile. See [the configuration](#the-configuration-platformjson). |
| `host/<adapter>/...` | The adapters: foreign code implementing every hosted operation and owning process startup. |

An application selects a platform with `app { pf: platform "../path" }` and imports its public
modules as `pf.Name`. Checking needs no foreign toolchain; only building an adapter does.

### Checking package files directly

`laminar check <file>` discovers the project context that owns the file, so platform package files
can be checked directly without an application or a build:

- `platform.lm` validates the contract and manifest: identity, module inventory, `exposes`, `uses`,
  entries, duplicate bindings and adapter metadata that need no application. Package diagnostics
  point at `platform.lm`.
- A package module such as `Draw.lm`, `Driver.lm` or `Cli.lm` is checked as a module of its package,
  with normal package visibility and package authority for hosted declarations, effects and
  resources. A contract requirement that derives schema supplies the `Schema` library to package
  modules, just as it does for an application. Any other `.lm` inside the package is checked as a
  module candidate, so an inventory mismatch is reported as a package diagnostic rather than
  unauthorized hosted declarations. `--target` selects the adapter profile for package checking.
- `entry.lm` is a fragment that refers to names an application supplies. `check` links it through
  a representative application that selects its package (the first by sorted path), then reports
  only diagnostics located in `entry.lm`, with line and offset in `entry.lm`. If no application
  selects the package, check reports `platform/no-application`; pass `--application <app.lm>` to
  choose a selecting application explicitly (or to pick one consumer for a shared helper library).
- A free module outside a platform package is checked through every application whose module graph
  loads it, with diagnostics deduplicated; `--application <app.lm>` pins it to one consumer.
  A file with no owning application or package falls back to standalone/default-platform checking.

`check` is source-only: it selects adapters and validates source and boundary rules, including
profile-dependent ones, but it does not read or require adapter host files or derive assembly.
`emit`, `build`, `run` and compiled `test` still validate host files and toolchains. In the
language server, the same contexts apply, with the `application` setting as the corresponding
override; see [the language server guide](language-server.md#project-contexts-and-discovery).

## Names come from the Laminar name

A host never gets a name from `platform.json`. Every hosted operation and every entry has one
foreign name per adapter, given by the module and the operation (or the entry), in that language's
own casing:

| Laminar | C (`snake_case`) | Go (`PascalCase`) | TypeScript and direct Wasm (`camelCase`) |
| --- | --- | --- | --- |
| `Console.print` (hosted) | `console_print` | `ConsolePrint` | `consolePrint` |
| `Stmt.columnText` (hosted) | `stmt_column_text` | `StmtColumnText` | `stmtColumnText` |
| `Random.nextU32` (hosted) | `random_next_u32` | `RandomNextU32` | `randomNextU32` |
| `platformRun` (entry) | `platform_run` | `PlatformRun` | `platformRun` |

- The name is split into words at `.`, `_` and case changes, and the words are joined. A run of
  capitals is one word, so `Http.readHTTPBody` is `http_read_http_body` in C, `HttpReadHTTPBody` in
  Go and `httpReadHTTPBody` in TypeScript.
- The module is always part of the name, so `Db.close` and `File.close` do not collide.
- In a platform built from others, the `uses` alias comes first for a dependency's operation: `sql.Db.exec` is
  `sql_db_exec` in C. See [the names in a composite](#what-a-host-calls-a-dependencys-operation).
- C names these fields of the `lm_host` table (`.console_print = print`; the function assigned to
  it can be named anything). Go names them as methods on the host value (`ConsolePrint`), and
  TypeScript exports them from the operations module (`consolePrint`).
- Two declarations that give the same foreign name are an error (`platform/foreign-name`), and it
  names both. `Db.fooBar` and `DbFoo.bar` both become `db_foo_bar` in C and `dbFooBar` in
  TypeScript. A name is also refused when it is a C keyword, `main` or starts with `lm_` in C; starts with `Lm` or is one of the generated names
  (`Host`, `Instance`, `New`, `Destroy`, `Outcome`, `Status`, `Fatal`, `EntryArgs`) in Go; or is a
  JavaScript keyword in TypeScript. Rename the declaration to fix it. There is no per-operation
  override.
- The generated types follow the same name: `lm_console_print_outcome` in C,
  `LmConsolePrintOutcome` in Go and TypeScript.

The rule is `foreignName` in `src/platform/foreign-names.ts`, the only place that spells a derived
name. The browser playground's hosts key their operations by the Laminar qualified name instead
(`'Console.print'`), so they do not use it.

## The configuration: `platform.json`

Version 2 is the only format. The loader rejects anything else with `platform/config`, which names
this guide. Unknown fields are errors at every level, and so are duplicate keys.

Top level:

| Field | Required | Default | Meaning |
| --- | --- | --- | --- |
| `schemaVersion` | yes | | Must be `2`. |
| `id` | yes | | The platform id. It must match the `platform.lm` contract (`contract-identity`). |
| `modules` | yes | | The module names the package provides (`Console`, `Driver`, ...). Each one is a `<Name>.lm` file in the package root. |
| `entries` | yes | | The entry wrappers, as Laminar names (`["platformRun"]`). `[]` is allowed for a platform with no entry. Each adapter exports these unless it declares its own `entries`. A non-empty list needs `entry.lm`. |
| `linkImports` | no | `[]` | Modules from `modules` that the linker imports into the application root (`import pf.Driver`). An application then must not import them itself. |
| `usesStdio` | no | `false` | The platform reads or draws on the terminal itself, so `laminar run --repl` puts its prompt [in another terminal](hot-reload.md#a-repl-in-its-own-terminal). |
| `adapters` | yes | | An object keyed by profile: `c-native`, `c-android`, `go-native`, `ts-node`, `ts-browser`, `wasm-direct-node` or `wasm-direct-browser`. |

State `linkImports` for every module the linked wrapper calls, usually the driver. The
`platform.lm` contract owns `exposes` and `requirements`; `platform.json` cannot set them.

Each adapter:

| Field | Default | State it when |
| --- | --- | --- |
| `abiVersion` | `1` | The adapter needs ABI 2 (resources as wire values) or ABI 3 (runtime values passed by reference, built for `ts-node`, `ts-browser`, `c-native`, `c-android` and `go-native`; see [what stays out](#availability-and-what-stays-out)). |
| `product` | `executable`; `embedded` for `ts-browser` and `wasm-direct-browser` | A host embeds the program. `laminar run` refuses an `embedded` product; use `build`. |
| `entryPolicy` | `single` | The host enters more than once per instance: `"repeatable"`. See [lending a host-owned resource](#lending-a-host-owned-resource-to-repeated-entries). |
| `entries` | the platform's `entries` | This profile exports a different set of entry wrappers. Replaces the top-level list for this profile only. A non-empty list needs `entry.lm`, and every name must be declared there or in the application root. |
| `scheduler` | `false` | A Go adapter runs programs that perform `!Async`, so its host must be safe to call from several tasks at once. See [Operations that wait](#operations-that-wait-async). |
| `runtimeServices` | none | Some operations are compiler runtime services (sleep, channels) instead of host calls. See `demo-net` and `async-cli`. |
| `reuseOperations` | none | A ts-node copy ABI adapter reuses the operations modules of named `uses` aliases. See [Reusing operations](#reusing-operations). |
| `assembly` | per profile, below | The host files are not at the default paths, or the build needs more than the defaults (`pkgConfig` on `c-native`, `androidLibraries` on `c-android`, `includeRoots`, `maxMemoryPages`, or a browser `page`). |

An adapter that needs no setting is written as an empty object: `"ts-node": {}`. An `abiVersion`
that the profile does not have fails with `platform/abi-version`, so `abiVersion: 3` on
`wasm-direct-node` is refused.

### Assembly defaults

Each omitted `assembly` field takes its default, field by field. A stated field keeps its value.

| Profile | `module` | `entry` | `operations` | `sources` |
| --- | --- | --- | --- | --- |
| `c-native` | | | | `["host/c/main.c"]` |
| `c-android` | | | | `["host/android/main.c"]` |
| `go-native` | `host/go` | | | |
| `ts-node` | `host/ts` | `driver.ts` | `host.ts` | |
| `ts-browser` | `host/ts-browser` | `index.ts` | `host.ts` | |
| `wasm-direct-node`, `wasm-direct-browser` | `host/wasm` | `driver.mjs` | `host.mjs` | |

- `operations` is defaulted only when the platform has hosted operations and the ABI is 1 or 2.
  ABI 3 builds its program from the host, so it has no operations module.
- A defaulted file that is missing fails with `assembly/missing-default`. The message names the
  path and the field that overrides it, for example `host/ts/driver.ts not found; set "entry" in the
  ts-node adapter's "assembly"`.
- The fields with no default are listed in [the assembly declaration](host-bindings-assembly.md#adapter-assembly-declaration).

A minimal platform therefore looks like this:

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

`game-2d` states what is unusual about its native adapters:

```json
"adapters": {
    "c-native": {
        "abiVersion": 3,
        "entryPolicy": "repeatable",
        "assembly": { "pkgConfig": ["sdl2"] }
    },
    "c-android": {
        "abiVersion": 3,
        "entryPolicy": "repeatable",
        "assembly": { "androidLibraries": ["sdl2"] }
    }
}
```

### Converting a version 1 manifest

Version 1 had a `link` object, `root`, `exposes` and `requirements`, and an `adapters` array with an
`id` on each adapter, plus `operations`/`exports` tables. To convert: set `"schemaVersion": 2`; move
`link.imports` to `linkImports`; delete `root`, every adapter `id`, `link.source`, `exposes`,
`requirements`, `operations`, `exports`, `output` and `hostFiles`; turn the `adapters` array into an
object keyed by `profile`; and delete the fields that equal their defaults. Host symbols are not
converted: the host renames its functions to the derived names.

## The first boundary: what declarations and adapters can do

Adding a host operation is two edits and no compiler change: declare it, then implement it once per
adapter. The walkthrough does exactly this twice (see [the extensibility gate](#the-extensibility-gate)).

1. **Declare it.** Add a `hosted` operation to a public module (a new one if you like) and give it
   an effect if it touches the outside world: `effect Draw` inside `impl Random`, used as
   `={!Draw}>`. Effects are identified by the platform id plus their path, so they cannot collide
   with another platform's effects. Expected failures are a closed error union in the signature
   (`={Error, !Read}>`); callers catch them like any other checked error.
2. **Register the module** if it is new: add it to `modules` in `platform.json`. Adding an operation to
   a module that already exists needs no manifest edit.
3. **Implement it** once per adapter, in that adapter's language, under the name in
   [the naming table](#names-come-from-the-laminar-name).

Then widen what the application may use: add the effects and checked errors to the `requires`
signature in `platform.lm` and to the driver's parameter type, and catch new checked errors in the
driver. The linking wrapper `entry.lm` needs no edit, because effects are inferred there.
Applications that predate the extension keep compiling (a `main` may use a subset of the contract's
effects).

### What the step diffs look like

| Step | Adds | New file | Edited |
| --- | --- | --- | --- |
| 1 | `Random.nextU32 :: () ={!Draw}> U32` | `Random.lm` | `platform.lm`, `Driver.lm`, `platform.json`, three host files |
| 2 | `Env.get :: (String) ={Error, !Read}> String` with `Error = [Invalid(String), NotFound(String)]` | `Env.lm` | the same seven |
| 3 | `Env.lookup :: (String) ={!Read}> [Found(String), Missing]` and `Env.describe :: ([Found(String), Missing]) ={!Read}> String` | none | `Env.lm`, three host files (needed compiler support for unions first) |

The test asserts this shape: no removed files, one new declaration file, no edit to `entry.lm`, and
a manifest change that adds exactly one module and leaves the adapters as they are.

### The wire subset (what an operation may mention)

This is what ABI 1 and 2 accept. ABI 3 also takes tuples, opaque types, functions and `mut ~T`; see it on
[TypeScript](#passing-values-by-reference-on-typescript-abi-3) and on
[C and Go](#passing-values-by-reference-on-c-and-go-abi-3). At a hosted signature the boundary accepts:

- unit, `Bool`, `U8`, `U32`, `Int`, `U64`, `Float`, `String`;
- `Vector(U8)` as bytes;
- `List(t)` and `Vector(t)` of any of the above, as an ordinary sequence (a C array view, a Go slice, a
  JavaScript array; see [Lists and vectors](#lists-and-vectors-at-the-boundary));
- closed records of the above, nested to any depth;
- closed, nonempty **structural unions** whose cases carry positional payloads of the above (several
  values, records, other unions), as a parameter or a result, in a record or in a checked-error payload
  (see [the second boundary](#the-second-boundary-unions-and-where-compiler-work-begins));
- **declared nominal sums** (`type Msg = [Add(String), Done]`, `type Node(m) = [Text(String), Column(List(Node(m)))]`)
  and **recursive types**, a type that contains itself through a union case or a list
  (see [Recursive types and nominal sums](#recursive-types-and-nominal-sums-at-the-boundary));
- **`Option(t)`**, the prelude's nominal sum `[Some(t), None]`, on every profile and ABI
  (see [Option at the boundary](#option-at-the-boundary));
- checked-error rows: closed unions whose cases carry any of the above (including several fields);
- resources, only at the top level of a hosted signature (phase 5; the `sqlite` platform builds on
  this in stage 3).

Everything here is a declaration edit. See the adapter conventions below for how each backend
spells it.

The direct Wasm profile (`wasm-direct-node`) is narrower: it accepts unit, `Bool`, `U8`, `U32`,
`Int`, `U64`, `Float`, `String`, `Vector(U8)` bytes, closed and nominal records, closed unions and
nominal sums (including recursive ones, to the 1000-level depth cap), `Vector(t)` vectors,
`List(t)` lists and checked-error payloads, even when nothing calls the declaration. A resource is
`boundary/wasm-wire-resource` (ABI 2); any other compound shape is `boundary/wasm-wire-unsupported`.
A `List(t)` crosses as the same wire list as a `Vector(t)` (an `Array`; `List(U8)` is a `number[]`);
the guest converts its nil/cons chain with loops, so a list's length costs arena memory but no
stack. A recursive type costs stack per level of nesting (one frame in the guest, one in the
loader), which is why the depth cap exists and was measured against the engines' stacks.

Per profile, at a hosted signature under ABI 1 and 2 (the first column covers `c-native`, `c-android`, `go-native` and `ts-node`; the
two direct Wasm profiles take the same JavaScript values):

| Type at a hosted signature | C / Go / `ts-node` | `wasm-direct-node` (JavaScript value) | `wasm-direct-browser` (JavaScript value) |
| --- | --- | --- | --- |
| unit, `Bool`, `U8`, `U32`, `Float` | yes | yes (`null`, `boolean`, `number`) | yes (same) |
| `Int`, `U64` | yes | yes (`bigint`) | yes (same) |
| `String` | yes | yes | yes (same) |
| `Vector(U8)` | yes | yes (`Uint8Array`) | yes (same) |
| `Vector(t)` | yes | yes (`Array`) | yes (same) |
| `List(t)` | yes | yes (`Array`; `List(U8)` is a `number[]`) | yes (same) |
| closed record (structural) | yes | yes (plain object) | yes (same) |
| nominal record or non-recursive nominal sum (`type T = ...`) | yes | yes (a record is a plain object, a sum `{ tag, items }`) | yes (same) |
| closed union, checked-error payloads | yes | yes (`{ tag, items }`, `items` omitted when nullary) | yes (same) |
| recursive type (depth cap 1000) | yes | yes (the same objects and `{ tag, items }` unions) | yes (same; the cap is measured on V8 only) |
| `Option(t)`, a nominal sum (`{ tag, items }` on TypeScript; see [Option at the boundary](#option-at-the-boundary)) | yes | yes (same sum) | yes (same) |
| resource | yes | no, ABI 2 | no, ABI 2 |

The direct profiles' defaults differ in one place: `wasm-direct-browser` is always `embedded` and
`repeatable`, while `wasm-direct-node` needs `"product": "embedded"` and `"entryPolicy": "repeatable"`
for a host that calls it more than once. See
[embedded and repeatable products](wasm-backend.md#embedded-and-repeatable-products).

On the direct Wasm profile an entry with a non-empty checked-error row returns
`{ status: 'ok', value }` or `{ status: 'declared-error', error: { tag, items? } }`; an entry
whose error row is empty returns its value as is. The arena is bounded by the adapter assembly
option `maxMemoryPages` (default 256 pages, 16 MiB; the frame cap is 64 MiB); see the
[direct Wasm backend](wasm-backend.md#explicit-platforms-wasm-direct-node).

### Adapter conventions

| | C (`c-native`, `c-android`) | Go (`go-native`) | TypeScript (`ts-node`) |
| --- | --- | --- | --- |
| Operation | `lm_status console_print(void *context, <args>, lm_console_print_outcome *out)`, assigned to the `console_print` field of the `lm_host` table | method `ConsolePrint` on the host value passed to `bindings.New` | `export function consolePrint(...)` in the operations module (`host/ts/host.ts` by default) |
| Success | set `out->status = LM_STATUS_OK` and `out->as.ok.value` | `Outcome{Status: StatusOk, Value: v}` | return the value (`null` for unit) |
| Checked error | `LM_STATUS_DECLARED_ERROR`, `out->as.declared.error.tag = n`, payload in `as.c<n>.v<k>` | `StatusDeclaredError`, `Error.Case = n`, payload in `Error.C<n>V<k>` | `throw new LaminarThrow({ tag: 'Case', items: [...] })` |
| Union value in or out | generated constructors and `__is_`/`__get_` helpers; a union parameter arrives as a `const` pointer | generated `LmU_..._Found(v)` functions and `__Get_`/`__Is_` helpers; a union is a plain struct value | `{ tag: 'Found', items: [v] }` built with the generated constructors; switch on `tag` |
| Unexpected failure | return `LM_STATUS_FATAL` with `as.failure` | `StatusFatal` | throw any other exception |
| String in | a call-borrowed `lm_view`: copy it if you keep it | a Go `string` | a JS `string` |
| String out | a `lm_view` plus `out->owner = {pointer, release}`; the generated code releases it | a Go `string` | a JS `string` |

The table describes ABI 1 and 2. For C and Go under ABI 3, see
[Passing values by reference on C and Go](#passing-values-by-reference-on-c-and-go-abi-3). An ABI 3 adapter on `ts-node`
or `ts-browser` implements an object typed `LmHostOperations` and receives and returns the program's own runtime
values instead; see [Passing values by reference on TypeScript](#passing-values-by-reference-on-typescript-abi-3).

Under ABI 1 and 2, case numbers are one-based and ordered **alphabetically by case name** (in `Env.Error`,
`Invalid` is 1 and `NotFound` is 2), not by declaration order. The generated header or bindings
file names the exact types; do not rely on their hash-like identifiers, reach them through the
outcome (`out->as.declared.error`, `outcome.Error`). A string payload is owned like a string
result: a C error payload that is not static needs an `owner` too.

Rules every adapter must follow:

- **Expected versus unexpected failures.** A failure a program may handle is a checked error with a
  stable case and a normalized message. Drivers differ in wording, so tests compare cases and
  prefixes, not host text. A host bug, corruption or exhaustion is a fatal status (or, on ts-node, an
  exception, which the TypeScript driver maps to 70): it ends the run as an unexpected failure with
  exit status 70, runs no Laminar cleanup and cannot be caught.
- **Foreign data that does not fit the wire type** needs a documented rule, as `Env.get` does for an
  environment value that is not valid UTF-8 (an `Invalid` error on C and Go; Node decodes the
  environment before the host sees it, so it cannot report this).
- **64-bit integers on ts-node.** `Int` is a JavaScript number limited to the safe range there, and
  platform TypeScript builds always use that default integer mode. An `Int` literal above 2^53 is a
  compile error (`int-range`), and a host that returns a `bigint` for an `Int` makes the first
  arithmetic fail unexpectedly. C and Go are exact. A cross-adapter platform therefore returns `Int`
  only within the safe range on ts-node, reports a checked `Range` error otherwise, and transports
  exact 64-bit values as text or `U64` (which arrives as a `bigint`). A platform whose adapters
  cannot agree advertises less instead of diverging.
- **A missing ts-node operation is named at the first entry call.** C and Go fail to compile when an
  adapter lacks an operation. An ABI 1/2 TypeScript program checks its host before the
  first entry and reports every missing function, for example ``the host does not export `consolePrint`
  for `Console.print` ``. The check runs at the entry, not at import, because the host module imports
  the program back. The extensibility test also checks each operation against the TypeScript host's
  exports.
- **Trust model.** Hosts are trusted foreign code. Handle checks catch mistakes and are not a
  sandbox.

#### Native libraries on C

A `c-native` adapter declares system libraries as pkg-config module names in its `assembly` table:
`"pkgConfig": ["sdl2"]`. The list must be non-empty with unique names matching `[A-Za-z0-9._+-]+`;
the field is rejected on other profiles (`assembly/profile-fields`). Emission never invokes
pkg-config. At build, the assembler requires `pkg-config` on `PATH` (`assembly/tool-missing`),
resolves each module's version, cflags and libs (`assembly/library-missing` when a module is
absent), and adds `-isystem` include flags before the sources and linker flags after them. Our
`-Werror -pedantic` flags are unchanged, so third-party headers included from pkg-config include
directories do not fail the build. Module names and resolved versions join the toolchain
fingerprint, so upgrading a library invalidates cached builds. `PKG_CONFIG_PATH` is passed through
to pkg-config and included in the environment fingerprint.

#### Android C hosts and packaging (`c-android`)

`c-android` is the second C profile (CLI target `android`). It reuses the C emitter, C reference
bindings and boundary ABI 3, and replaces `pkgConfig` with `"androidLibraries"` in its `assembly`
table. The list must be non-empty with unique names from the prepared libraries; only `sdl2` is
prepared in this cut. `pkgConfig` on `c-android` and `androidLibraries` on any other profile are
rejected with `assembly/profile-fields`. The `c-android` declaration takes the same C host fields
(`sources`, `sourceRoots`, `includeRoots`, `bindings` and `assets`), with `sources` defaulting to
`["host/android/main.c"]`. A platform's `c-native` and `c-android` adapters can share host C files
through `sourceRoots` (as game-2d shares `host/common/`).

**Target runtime.** An Android target is C11, little-endian and 64-bit, with `runtime: 'android'`
and one of the triples `aarch64-linux-android` or `x86_64-linux-android` (`ANDROID_TARGET_TRIPLES`
in `src/backend/target.ts`). `targetConfig` enforces that pairing, and `contractCheckTarget` supplies
the toolchain-free `aarch64-linux-android` check target (`compiler: 'clang'`, version
`check-only`) so checks and previews need no Android toolchain. A real build probes NDK clang for
the exact compiler identity. Multi-ABI packages emit and compile each ABI separately: each ABI has
its own target key and ABI fingerprint, its generated C lives under
`<module>/laminar_generated/<abi>/`, and its `libmain.so` has a separate compile cache entry.

**Toolchain and prepared SDL2.** The pinned baseline is Android SDK platform 35
(`compileSdk`/`targetSdk` default 35, `minSdk` default 24), build-tools 35.0.0, NDK r27c
(`27.2.12479018`, for 16 KB page-size support), JDK 17, Gradle 8.11.1, Android Gradle Plugin
8.7.3 and SDL2 2.30.10. Resolution reads `ANDROID_SDK_ROOT`/`ANDROID_HOME`,
`ANDROID_NDK_HOME`/`ANDROID_NDK_ROOT` (or `ANDROID_NDK_CLANG`),
`ANDROID_GRADLE`/`GRADLE` (or `gradle` on `PATH`), `ANDROID_JAVA`/`ANDROID_JAVA_HOME`/`JAVA_HOME`
(or `java` on `PATH`), `ANDROID_ADB` (or SDK `platform-tools/adb`, or `adb` on `PATH`) and
`ANDROID_SDL2_ROOT` (default `$LAMINAR_CACHE/android-sdl2` or `~/.cache/laminar/android-sdl2`).
Missing tools are `assembly/tool-missing`; a missing or incomplete prepared SDL2 root is
`assembly/library-missing` and names `bun run android:prepare-sdl2`. That explicit preparation
command downloads the pinned SDL2 release (or accepts `--archive`), builds per-ABI `libSDL2.so` with
the NDK, and records the headers, `SDLActivity` Java sources and `version.txt`; ordinary builds
never fetch anything and work offline afterward. SDK, NDK, Gradle/AGP, Java, adb, SDL2 and template
versions and fingerprints all join the toolchain/build fingerprint.

**Staging and packaging.** NDK clang compiles the generated C, host sources and shared core into
`android/app/src/main/jniLibs/<abi>/libmain.so` (`--target=<triple><minSdk>`, `-std=c11`, the
usual warnings/optimization, `-fPIC -shared`, `-lSDL2 -llog -lm`, `-Wl,--no-undefined`,
`-Wl,-z,max-page-size=16384`), with the prepared `libSDL2.so` and SDL Java sources copied into the
same staged Gradle project. Gradle owns only Java/dex/resource packaging and does not compile C;
the template lives in `src/backends/c/android-template/`. Generated C is rooted at
`<module>/laminar_generated/<abi>/` for multi-ABI packages (or `laminar_generated/` for a single
ABI).

**Application metadata and outputs.** Optional metadata beside the app is `android.json`, or
`<app-name>.android.json` when several applications share a directory, with fields `applicationId`,
`label`, `versionName`, `versionCode`, `minSdk`, `compileSdk`, `targetSdk`, `abis`, `orientation`,
`icon` and `artifact`. Defaults derive from the app filename (`dev.laminar.<app>`, label = stem,
version `1.0`/1, SDK 24/35/35, `abis: ["arm64-v8a"]`, `orientation: "sensorLandscape"`,
`artifact: "apk"`); `artifact: "aab"` requires an explicit `applicationId`, unknown fields are
errors, `abis` accepts `arm64-v8a` and `x86_64`, and `icon` is a validated relative `.png`/`.xml`
file. The canonical metadata is recorded in the `c-android` recipe (`abiTarget`, `abiTargets`,
`templateVersion`, `appName`, `app`, `androidLibraries`) and joins the package fingerprint, so a
metadata-only change repackages without recompiling C. The driver produces artifact kind
`android-apk` (Gradle `assembleDebug`, Gradle's debug keystore) or `android-aab` (`bundleRelease`
with release signing) at `<artifact-root>/<app>.apk` or `<app>.aab`, with an `android` package
description (application id, label, versions, SDKs, orientation, ABI list and per-ABI target
keys/fingerprints, template/SDL2 version) and no execution descriptor. Release signing comes from
`ANDROID_KEYSTORE` (or `ANDROID_KEYSTORE_PATH`), `ANDROID_KEYSTORE_PASSWORD` (or
`ANDROID_KEYSTORE_PASS`), `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` (or `ANDROID_KEY_PASS`),
or the matching `laminar.android.*` / `android.injected.signing.*` Gradle properties; a missing key
is `assembly/release-signing`, and keystores are never staged or committed. `laminar run --target
android` builds a debug APK, installs it with `adb install -r` and launches
`<applicationId>/dev.laminar.android.MainActivity` (use `--serial` to pick one of several
devices); it rejects AAB projects. See the
[Android template README](../src/backends/c/android-template/README.md) for the full baseline table,
environment variables and manual checks.

The direct Wasm profile (`wasm-direct-node`, selected by `--target wasm` on an explicit
platform) uses authored ESM instead of a compiled language. An operation is an
`export function f(...)` returning `{ status: 'ok', value }` or
`{ status: 'declared-error', error: { tag: 'Case', items?: [...] } }`; any other exception is a
host fault. Unit is `null`, `Int`/`U64` are `bigint`, `Vector(U8)` is a `Uint8Array`, records are
plain objects, unions are `{ tag, items }`, and adding an operation is a declaration plus a host
edit, with no compiler change.

For a page, `wasm-direct-browser` (`--target wasm-direct-browser`) builds the same adapter as an
embedded module; its operations module must be browser-safe (no `process`, `require`, `Buffer` or
`node:` imports) because a page imports it directly. The product is `embedded` and `repeatable`, so a
page makes many calls to one instance; after a trap that instance is failed for good and the page
should create another. `read_line` yields an empty line, and the page, not the loader, fetches the
bytes. See the [browser product](wasm-backend.md#browser-product-wasm-direct-browser), including its
host rules, and [embedded products](wasm-backend.md#embedded-and-repeatable-products) for the
lifecycle and the per-entry memory budget.

#### Direct Wasm adapter layout

```text
host/wasm/
  driver.mjs    # entry: reads laminar_generated/, owns exit status
  host.mjs      # operations: one export per hosted operation, named as the rule says (`consoleLine`)
  laminar_generated/
    program.wasm  # emitted binary
    loader.mjs    # generated createProgram(bytes, operations)
```

```js
// host/wasm/host.mjs
export function consoleLine(text) {
    process.stdout.write(`${text}\n`);
    return { status: 'ok', value: null };
}

// host/wasm/driver.mjs
import { readFileSync } from 'node:fs';
import { createProgram } from './laminar_generated/loader.mjs';
import * as operations from './host.mjs';

const program = createProgram(
    readFileSync(new URL('./laminar_generated/program.wasm', import.meta.url)),
    operations,
);
try {
    process.exitCode = Number(program.platformRun());
} catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 70;
}
```

The defaults already name this directory and these two files, so the adapter is `"wasm-direct-node": {}`.
A stated `assembly` overrides a field, for example `"assembly": { "entry": "run.mjs" }`.

An optional `"maxMemoryPages"` (integer in `[1, 32767]`, default 256 = 16 MiB) in the `assembly` table
bounds the execution arena; it changes the emitted module and so the artifact identity.

`emit` and `build` do not import the host or need C, Go or `tsc`; `run` needs Node only
to execute it. A missing operation fails when `createProgram` is called, before any
entry, including symbols the program never uses. See the
[direct Wasm backend](wasm-backend.md#explicit-platforms-wasm-direct-node) for the value
mapping, the `ok`/`declared-error` protocol and the lifecycle/fatal exit policy.

### Operations that wait (`!Async`)

An operation declared `!Async`, like `Http.fetch :: (String) ={Error, !Fetch, !Async}> String` in
[`async-cli`](../examples/platforms/async-cli/Http.lm), lets other tasks run while it waits. An operation that is not
declared so must not give a promise. The contract must list `!Async` too. A program that performs it needs a
scheduler: TypeScript has one, Go has one if the adapter says `"scheduler": true`, and C and Wasm refuse the program with
`boundary/no-scheduler`.

| | TypeScript | Go |
| --- | --- | --- |
| The operation | may return a promise | may block |
| Is told that its task is cancelled by | an `AbortSignal`, its last argument | a `context.Context`, its first argument |
| Says that it was interrupted with | a throw of `signal.reason`, or any error named `AbortError` | `StatusCancelled` |
| The entry | returns a promise, so the driver writes `await platformRun()` | is an ordinary call |

- **The task waits for the operation to end**, also after it was cancelled. A host that ignores the signal makes the
  scope that holds the task wait. If the operation gives a result or a checked error after all, the task goes on with
  that, and is stopped at its next wait.
- **Say it only if it is true.** Reporting an interruption when the task was not cancelled is an unexpected failure (exit
  status 70).
- **An operation that takes ownership of a linear value**, such as `close :: (mut Conn) ={!Async}> ()`, is never
  interrupted, because the value would be lost. It is performed even if its task is cancelled, and its signal or context
  only ends with the program. Neither is an operation interrupted that a cleanup calls.
- **A host in Go is called by several tasks at once**, so protect what they share. In TypeScript only one task runs at a time.
- When the entry ends, so do the operations that detached tasks are still in. On Go they end with the process instead,
  or with the instance under ABI 3, so under `"entryPolicy": "repeatable"` a detached task goes on between entries and
  may call the host then.
- The browser playground and `run --hot-reload` run TypeScript in simulated time, and stop with `host-promise` if an
  operation gives a promise.
- **On Go, a cancelled task starts no `!Async` operation.** The wrapper checks the context first. An operation already
  under way is told through its context, as described above.
- **An entry whose type says `!Async` gives a promise on TypeScript**, whether or not the program waits, and so does a
  library export of that type. A second entry is refused until the first promise settles, so a driver serializes its calls.
- **Waiting services are contract operations.** `sleep` and channels reach a program as `runtimeServices`, and they wait,
  so their contract operations are declared `!Async` too. `async-cli` declares `hosted pause :: (Int) ={!Pause, !Async}> mut ()`
  in `Clock`, and its channel operations the same way. There is no `task.spawn` service: a program starts tasks itself (`~async f()`
  and `Task.detach`), so a platform declares only the operations that wait.

### Generated files in the source tree

When `laminar emit`, `build` or `run` succeeds in emission, it mirrors the generated files
beside the selected host so imports resolve in an editor. The artifact and the source tree both
place these files in a `laminar_generated/` directory inside the host module.

- TypeScript hosts import `./laminar_generated/program.js` and direct Wasm hosts import
  `./laminar_generated/loader.mjs`. The adapter's `assembly.module` selects the host directory.
- C hosts include `"./laminar_generated/bindings.h"` from the host root. The root is the common
  parent directory of the declared C sources, or the package root when there are no sources.
- Go hosts import `<go-module-path>/laminar_generated/bindings` using the module path in `go.mod`.

Builds and distribution archives exclude `laminar_generated/` from their host inputs. Each module
has its own mirror. When applications or profiles share a module, its mirror reflects the most
recent emission. Add `laminar_generated/` to `.gitignore` to keep these derived files out of
version control. Locked and installed packages remain read-only.

Run `bun run platforms:generate` from the repository root to populate the mirrors for the example
platforms. The command checks and emits the example applications for their declared adapters
without probing foreign toolchains.

### Linking details that surprised the walkthrough

- `linkImports` names are injected into the **application root** as `import pf.Name`. An
  application that also writes `import pf.Name` fails with `import-conflict`, so list only modules
  the application does not import itself (the walkthrough links just `Driver`).
- `entry.lm` is appended to the application root, so any name it mentions must resolve there.
  Leave the wrapper's signature off and its effects are inferred, so extending the contract never
  edits it.
- An application's plain `main` may use fewer effects and throw fewer checked errors than the
  contract lists, so list every effect and error the driver must handle in `requires`. A `main`
  that takes a borrowed resource must restate the thrown-error row exactly (stage-0 finding F4;
  not exercised by the walkthrough).
- When `requires` names a zero-argument `main` returning `()`, an application can omit the
  definition and write at least one expression at the top level of its root file. Those
  expressions become the body of a synthesized entry: they run in order and every value is
  discarded; the entry returns `()`. Imported modules are unchanged. The same dependency, effect,
  and checked-error rules apply as for a written `main`; the driver and entry wrapper need no
  changes. A `main` that takes arguments or returns something other than `()` must be written
  explicitly; trying to supply it with top-level expressions instead is
  `platform/entry-needs-main`.
- If the contract requires a `main` function and the application defines it explicitly, top-level
  expressions in the root have nowhere to run. Move them into `main` or remove them:
  `platform/unreachable-top-level-expression` is a hard error even with `--type-errors defer`.
- A value requirement (a bare `name :: Type` in `requires`, as `fps :: U32` is below) is supplied by
  an application's top-level `const`, and pure syntax has no constants (`pure-syntax`). Applications
  of a platform with value requirements therefore use ordinary Laminar, not `--pure`.

## The second boundary: unions, and where compiler work begins

Some changes are not declarations. Step 3 of the walkthrough was one of them:

```text
hosted lookup :: (String) ={!Read}> [Found(String), Missing]
```

It is ordinary, well-typed Laminar, so `laminar check` always accepted it. Until platform unions the
boundary rejected it on every adapter with
`boundary/unsupported-type: result: structural unions are not transferable; use a closed record`,
because a union with data had no wire layout, and nothing an adapter author wrote could implement it.
The fix was compiler work: a wire layout, validation and ABI fingerprints in `src/boundary/`
(`transfer.ts`, `fingerprint.ts`), generated C and Go declarations and converters
(`src/backends/{c,go}/boundary*.ts` and `src/backends/{c,go}/lower.ts`), and TypeScript glue
(`src/backends/ts/boundary*.ts` and `src/backends/ts/lower.ts`), with conformance
tests on every profile. The walkthrough now builds step 3 on all three adapters, and the test keeps
the old rejection as a historical assertion about the opening compiler.

That is the shape of the boundary between the two kinds of change: an author declared the
operation, and then had to wait for the compiler. Once unions are supported, step 3 is an ordinary
declaration-only extension again (the same three edits as steps 1 and 2): `Env.lookup` builds a union in
each host, and `Env.describe` takes one and inspects it, so the walkthrough shows construction and
inspection on C, Go and ts-node. The browser profile is not a walkthrough adapter; it
runs the same union corpus in `test/boundary/union-conformance.test.ts` (see below).

### What a union is at the boundary

A closed structural union (`[Found(String), Missing]`) is accepted when it is nonempty and every
payload is itself transferable. Payloads are **positional** (`Pair(String, Int)` carries two values),
a union may sit in a record, in a payload of another union and in a checked-error payload, and an
all-nullary union (`[Red, Green, Blue]`) is a union too. Open rows, empty unions, resources
in a payload and everything outside the wire subset keep their diagnostics
(`boundary/open-union`, `boundary/empty-union`, ...). Declared nominal sums and recursive types reuse
this wire shape and are described [below](#recursive-types-and-nominal-sums-at-the-boundary). `Option(t)` is one
of them: see [Option at the boundary](#option-at-the-boundary). Callbacks and open unions stay out.

- **Ordering.** Case names are sorted by Unicode code point and numbered from **one**, whatever the source
  order, using the same rule as checked-error rows. Zero is never a valid case. Case names, arities and
  payload order and types are part of the wire identity (the ABI fingerprint); source order is not.
  The number is a public discriminator for C and Go. A union's numbers are independent of an error
  row's: in `Env.Error`, `Invalid` is 1 and `NotFound` is 2, while in `[Found(String), Missing]`
  `Found` is 1 and `Missing` is 2. A union value is ordinary data, never an error, and travels in the
  success (or, inside an error case's payload, the declared-error) channel unchanged.
- **JavaScript representation.** ts-node and ts-browser use the same discriminated object that
  `LaminarThrow` carries: `{ tag: 'Found', items: ['héllo ✓'] }` and `{ tag: 'Missing' }`. `tag` is the
  case name, `items` is the positional payload tuple, and a nullary case has **no** `items` property
  (an `items` on one is invalid). TypeScript hosts switch on `tag`, which narrows `items` to the case's
  tuple type. No numbering shows up in TypeScript.
- **Constructors and inspection.** Hosts do not hand-build tagged structs. Each adapter generates one
  constructor per case, a predicate per case (`is`) and an accessor per case (`get`) that reports whether the
  case is active and writes the payload only then. Constructors only assemble a value: they do not allocate,
  copy a borrowed buffer or create an owner, and they zero every inactive field.

| | C | Go | TypeScript |
| --- | --- | --- | --- |
| Type | `lm_u_<fingerprint>` (`uint32_t tag` and `as.c<n>.v<k>`) | `LmU_<fingerprint>` (`Case uint32` and `C<n>V<k>` fields) | `LmU_<fingerprint>`, a discriminated union type |
| Constructor | `lm_u_<fp>_Found(v0)`, `lm_u_<fp>_Missing()` | `LmU_<fp>_Found(v0)`, `LmU_<fp>_Missing()` | `LmU_<fp>.Found(v0)`, `LmU_<fp>.Missing()` |
| Test a case | `lm_u_<fp>__is_Found(&value)` | `LmU_<fp>__Is_Found(value)` | `LmU_<fp>__is.Found(value)` or `value.tag === 'Found'` |
| Read a payload | `lm_u_<fp>__get_Found(&value, &out0)` returns `bool` (writes nothing on a mismatch) | `LmU_<fp>__Get_Found(value)` returns the payload and a `bool` (zero values on a mismatch) | `value.items[0]` after narrowing on `tag` |
| Tag constants | `LM_U_<FP>_TAG_Found`, `LM_U_<FP>_TAG_Missing` | `LmU_<fp>__Tag_Found` | `LmU_<fp>__tags` (the case names) |
| Readable aliases | per signature, from the foreign name: `lm_env_lookup_result`, `lm_env_lookup_result_Found`, `lm_env_lookup_result__get_Found`; parameters are `lm_env_describe_arg0`, `lm_env_describe_arg1` | `LmEnvLookupResult`, `LmEnvLookupResult_Found`, `LmEnvLookupResult__Get_Found`, `LmEnvLookupResult__Tag_Found`; parameters are `Lm<Symbol>Arg0` | `LmEnvLookupResult` (a type and a constructor object), `LmEnvLookupResult__is`, `LmEnvLookupResult__tags`; parameters are `Lm<Symbol>Arg0` |

The `<fp>` identifiers are the union's content hash: do not copy them. Use the signature aliases
(they are built from the operation's foreign name, `env_lookup` in C, `EnvLookup` in Go and
`envLookup` in TypeScript, with `Lm` before the Pascal-cased name in Go and TypeScript), or read the exact spellings from
`laminar_generated/bindings.h`, `laminar_generated/bindings/bindings.go` or `laminar_generated/bindings.ts`,
which also name every case in a comment. A case name that is not a plain ASCII letter or digit string is
encoded in identifiers (every other character, `_` included, becomes `_` plus six lowercase hex digits of
its code point); the original spelling stays in the comments and, in TypeScript, as the property name.
Hosted operations get these helpers in `lm_host` signatures: a union parameter is `const lm_<op>_arg0 *`
in C and a plain value in Go and TypeScript; a union result is `out->as.ok.value` in C, `Value` in Go
and the return value in TypeScript.

```c
/* C: build a result and inspect an argument. */
out->as.ok.value = lm_env_lookup_result_Found(view);          /* or lm_env_lookup_result_Missing() */
lm_view text;
if (lm_env_describe_arg0__get_Found(value, &text)) { /* Found: text is borrowed */ }
else if (lm_env_describe_arg0__is_Missing(value)) { /* Missing */ }
```

```go
// Go
return bindings.LmEnvLookupOutcome{Status: bindings.StatusOk, Value: bindings.LmEnvLookupResult_Found(text)}
if text, ok := bindings.LmEnvDescribeArg0__Get_Found(value); ok { /* Found */ }
```

```ts
// TypeScript
return LmEnvLookupResult.Found(text); // { tag: 'Found', items: [text] }
switch (value.tag) { case 'Found': return value.items[0]; case 'Missing': return 'none'; }
```

- **Ownership.** The rules are the existing ones, applied to payloads. Anything a host passes to the
  program (a `String` or bytes inside a union) is borrowed for the call and deep-copied; whatever a host
  produces stays host-owned until the generated code has copied it and releases the outcome's `owner`
  (C), so a result string inside `Found` follows the same lifetime as a plain string result. A
  union a host receives is inspected in place: its payloads are borrowed for the lifetime of the
  inspected value and, for an exported wrapper's result, of its outcome owner (release the owner last).
  Go and TypeScript copy at every transfer (a Go `[]byte` or a `Uint8Array` in a union never aliases
  the other side). Bytes inside a union are found by the same layout discovery as top-level bytes.
- **Invalid values.** The boundary validates every union it receives, before the program or host uses it,
  and a bad one is the existing fatal `invalid-value` (a `LaminarTrap` with code `invalid-value` in
  TypeScript, before the program or the host runs for a bad wrapper argument). Invalid means: a zero or
  out-of-range C/Go tag, a TypeScript case name that is not one of the union's, a missing, extra or
  mistyped payload (an `items` array of the wrong length, `items` on a nullary case, a payload that is
  not valid UTF-8, a `NULL` view with a non-zero length), at any depth, including inside a record or a
  checked-error payload. Storage for an inactive case is never inspected on input and is zero on output.
  Host-output owners are released exactly once on both success and failure; a validation failure poisons
  the instance like any fatal outcome. A host exception, a Go panic and a reported host fault keep their
  own classification and are not `invalid-value`.
- **Limits.** A TypeScript exported wrapper that can throw a checked error is still rejected (`ts-export`,
  "a host cannot catch yet"); a hosted operation may raise one (including a union in the payload, as
  `Rejected(Found("x"))`), and the program catches it. Unions add no new effect and no new instruction
  semantics, and the ABI stays version 1 and 2: this is an additive, data-only transfer feature (the
  generator version changed, so cached builds of unions-free programs are rebuilt once).

Conformance is `test/boundary/union-conformance.test.ts`: one Laminar module and one transcript, run by
a real host on each of the four profiles (`c-native`, `go-native`, `ts-node` and `ts-browser`, whose
built module is imported in-process), covering
`Found("héllo ✓")` and `Missing()`, union parameters and results in both directions, a nested union, a
multi-payload case, byte payloads copied across the call, and a union carried in a checked-error payload
beside a real declared error. A profile whose toolchain is missing is skipped with a warning and an
`UNAVAILABLE` test title and is never counted as parity; `LAMINAR_REQUIRE_UNION_CONFORMANCE=1` makes a
missing toolchain a failure. The per-profile suites (`unions`, `c-unions`, `go-unions`, `ts-unions`)
exercise malformed values and lifecycle.

### Lists and vectors at the boundary

`List(t)` and `Vector(t)` (for `t` other than `U8`, which stays bytes) cross as one wire shape, a
finite ordered sequence of `t`; which Laminar container sits behind it is a per-signature fact and is not
part of the ABI identity, so `List(Int)` and `Vector(Int)` share a fingerprint. Elements may be any
transferable type, including records, unions and lists. `List(U8)` is a list of numbers; `Vector(U8)`
is bytes.

- **C and Go.** C passes a generated `lm_l_<fingerprint>` view (`data` and `length`; `data` may be `NULL`
  only when `length` is zero) and Go a plain slice (nil and empty are both the empty list). Inputs are
  borrowed for the call and copied; outputs are producer-owned and released with the existing outcome.
- **TypeScript.** A parameter is `readonly T[]` and a result is `T[]`, where `T` is the public element
  type (`Uint8Array` for bytes, discriminated objects for unions). The program converts to and from its
  internal cons chains and vectors in generated adapters, iteratively (a long list never recurses) and by
  copy, so neither side aliases the other's array. Lists add no constructors, predicates or generated
  namespace of their own; a program with lists but no union emits no `bindings.ts`. Input must be an
  actual `Array` (a typed array is rejected), dense, with no accessors; each element is validated at a
  path such as `parameter 0[3].name`, and a bad value is the fatal `invalid-value`. A value that contains
  a list or a union crosses in public form throughout; a plain `Vector(U8)` on its own keeps the profile's
  existing representation.
- **Cost and limits.** Every crossing copies the whole sequence, O(n) per call. The TypeScript adapter adds
  no length limit, but compiled TypeScript deep-copies a list each time it is passed between Laminar
  functions and can overflow the stack for a single list of roughly 8000 elements or more (a documented
  limit of the compiled TypeScript backend, not of the boundary). There is no aliasing or no-copy fast
  path; that is the measurement-driven work of tasks 05 and 06.

Conformance is `test/boundary/list-conformance.test.ts`: one module and one transcript run by a real host
on each of the five profiles (`c-native`, `go-native`, `ts-node`, `ts-browser` and `wasm-direct-node`),
covering a hosted operation that takes a string and returns a list of records
(`List({id: Int, name: String})`, reached through an exported wrapper),
an exported step that takes and returns a list of records (empty, three rows and 20000 rows, with the
input and the producer's storage clobbered after the call), `Vector(Float)` in and a union that carries
a list out (`[Found(List(String)), Missing]`), a list of unions, a list of lists, a list of byte vectors
beside a `List(U8)`, and a list in a checked-error payload next to a real declared error. As for unions,
a missing toolchain is reported as `UNAVAILABLE` and never counted as parity, and
`LAMINAR_REQUIRE_LIST_CONFORMANCE=1` makes it a failure. The per-profile suites (`lists`, `list-plan`,
`c-lists`, `go-lists`, `ts-lists`) exercise malformed values, aliasing and cleanup.

### Readable names for nested types

A record, union or checked-error row that has a source name is declared under it in C, Go and
TypeScript, so a nested type reads the way the Laminar program spells it. The name is built from its
qualified source name: `Json.Member` is `JsonMember`, and a `Value` declared in module `Db` is `DbValue`
when that name is free (see the collision rule below). In C the declarations are `lm_t_JsonMember`
(record), `lm_u_JsonMember` (union, with its `lm_u_JsonMember_<Case>` constructors) and `lm_e_JsonMember`
(error row). In Go they are `JsonMember`. In TypeScript, a union is `JsonMember` with a constructor
object and `JsonMember__is` and `JsonMember__tags` companions, and a record is a plain exported type.

The generated names follow these rules, the same in all three backends:

- **Collisions.** A name that is already taken (a language keyword, a name the generated code or its
  runtime uses, an ECMAScript global in TypeScript such as `Map` or `Error`, or another type's name)
  is not used as it is. The type takes its module-qualified name, `<Name><Module>` (for example
  `ValueDb` for `Db.Value`), and if that is also taken, `<Name><Module>2`, `<Name><Module>3`, and so on.
  An error row whose name a record or union already holds takes `<Name>Row`.
- **Canonical names and aliases.** Several source names can describe one shape (two modules each
  declare `Value` with the same fields). One declaration owns the type and its helpers: a nominal
  declaration if there is one, otherwise the lexicographically first qualified name. The other source
  names are plain type aliases of it (`export type Other = Canonical;` in TypeScript, `type Other =
  Canonical` in Go, `typedef Canonical Other;` in C). An alias has no constructors, predicates or tags of
  its own; use the canonical name for those.
- **Anonymous shapes.** A union with no source name, such as a structural union at a signature, keeps
  the per-signature alias (`lm_<op>_arg0`, `Lm<Op>Arg0`, or the TypeScript equivalent) and the fingerprint
  name underneath it. Recursive types without a name keep their fingerprint names too.
- **The ABI is unchanged.** Names never enter a wire fingerprint, a field layout or a cache key for the
  ABI. Renaming a source type (or adding one that collides) changes only the generated spelling, so a
  host built against the old names must be recompiled, but the bytes crossing the boundary do not change.
  Generated names are not stable identifiers across renames: copy them from the generated files, not
  from a fingerprint.

Read the exact spellings from `laminar_generated/bindings.h`, `laminar_generated/bindings/bindings.go` or
`laminar_generated/bindings.ts`. Do not copy a `<fingerprint>` from them; read the name the header declares.

### Recursive types and nominal sums at the boundary

A declared nominal sum (`type Msg = [Add(String), Done, Remove(Int)]`) crosses exactly as the structural
union with the same cases: the same tags, the same constructors and `__is_`/`__get_` helpers, the same
`{tag, items}` form in TypeScript, with cases ordered by name. A nominal sum and a structural union with the
same cases are different types (different fingerprints), as nominal and structural records already are. A
sum whose cases are all nullary is still a union on the wire. A nominal *record* keeps its transparent
single-record form.

A type that reaches itself crosses too, **if the cycle can end**: it must pass through a union case that
does not recurse or through a list (whose empty value ends it). `type Tree = [Leaf(Int), Branch(List(Tree))]`,
`type Chain = [End, Link(Int, Chain)]`, a mutually recursive pair, a recursive record with a list of itself
(`type Dir = {name: String, kids: List(Dir)}`) and a generic such as `Node(Msg)` (the tea-ui view) are all
accepted, as parameter, result, record field, union payload, list element or checked-error payload. A cycle
with no way out (`type T = {next: T}`) has no finite value and stays `boundary/recursive-type`
("no case without recursion"). Pathological *distinct* nesting of declarations is `boundary/type-too-deep`.

| | C | Go | TypeScript |
| --- | --- | --- | --- |
| Direct recursion (`Chain`'s `next`) | a `const lm_u_<fp> *` field; never `NULL` in a present value | a `*LmU_<fp>` field; `nil` is a validation failure | an ordinary nested object |
| Recursion through a list (`Tree`'s `Branch`) | the list's `data` array of the element struct, no extra pointer | a slice of the element | a nested array |
| Forward declaration | `typedef struct lm_u_<fp> lm_u_<fp>;` before any definition, for every type on a cycle | none needed | the public type is a named recursive alias (`type Tree = {tag: 'Leaf', ...} \| {tag: 'Branch', items: [readonly Tree[]]}`) |
| Constructors and helpers | the same as any union; a recursive argument is passed by pointer | the same; a recursive argument is passed by pointer | object literals, narrowing on `tag` |

- **A host value is a finite tree.** The boundary deep-copies what it reads and never keeps a reference to a
  host value. A shared substructure (a DAG) is accepted and expanded into independent copies, so a value with
  heavy sharing costs time exponential in its depth; a cyclic host value (a C or Go pointer loop, a JavaScript
  object that contains itself) cannot be detected cheaply and is stopped only by the depth cap below, then
  refused like any other invalid value.
- **Depth cap.** Every adapter converts nesting by recursion, so one shared constant bounds it:
  `LM_WIRE_MAX_DEPTH = 1000` *levels of nesting*, counted identically on all profiles and in both directions. The
  outermost recursive value is level 1 and every step into a recursive reference adds one, so a `Chain` of `n`
  links is `n + 1` levels, and 1000 levels are accepted and 1001 are not (list length and breadth do not count;
  lists are converted iteratively). Exceeding it is an ordinary validation failure at a path: the fatal
  `invalid-value` in C and Go, an error with that `code` in TypeScript. It applies to what a host passes in, to
  what a hosted operation returns, to a checked-error payload and to a result the program itself grew past
  the cap. The direct Wasm profiles keep the cap
  and fit it on V8's default stack: in Node 24 and Chromium the worst
shape holds at least 1500 levels in the JavaScript loader and 3375 in the guest. SpiderMonkey and
JavaScriptCore in a browser are not measured, so the cap is not advertised for them (see
[the stage 3 results](done/wasm-platform-stage3-plan.md#results-and-follow-ups)).
- **Copy cost.** For ABI 1 and 2 the policy is `deep-copy-at-boundary`: inputs are borrowed and copied, outputs are
  copied into producer-owned storage (the outcome arena in C, fresh slices and pointees in Go, new objects in
  TypeScript), so each crossing is O(size of the value). For the structural tea-ui that was O(model + view) per
  step (the [stage 6 measurements](done/platform-retained-value-bindings-stage6.md) put it at about a quarter of a
  step at 1000 items). On the TypeScript profiles the reference interface (ABI 3) removes the copy entirely; see
  [Passing values by reference on TypeScript](#passing-values-by-reference-on-typescript-abi-3). C and Go have it
  too, by [other rules](host-invariants.md), and Wasm keeps the copy.
- **Ownership in C.** The host owns the storage of an input for the call only. An output tree is allocated from the
  outcome's arena, so the outcome's `owner.release` frees the whole tree and the host frees
  nothing else; a hosted operation's result is read, copied into the program and then released.
- **Generator version.** Native and generated-code layouts for these types are generator version 4; version 4 moves
  every ABI fingerprint and cache key, so cached builds are rebuilt once. Nothing about a boundary without these
  types changes except that fingerprint.

Conformance is `test/boundary/recursive-conformance.test.ts`: one module and one transcript run by a real
host on each of the five profiles (`c-native`, `go-native`, `ts-node`, `ts-browser` and `wasm-direct-node`;
the optimizer off and on, C under the sanitizers), covering `Tree` through a
list with the host's storage freed and the producer released before the result is read, a leaf, the empty
branch and 20000 children, `Chain`, mutual recursion, a nominal sum with and without payloads, the generic
`Node(Msg)` as parameter and result, the depth cap (999 links accepted, 1000 and 100000 refused; a program that
grows a value past the cap; nested trees at, over and far over it), a cyclic host value, and a recursive
value in a checked-error payload next to a real declared error (valid, at the cap and over it). As for unions
and lists, a missing toolchain is reported as `UNAVAILABLE` and never counted as parity, and
`LAMINAR_REQUIRE_RECURSIVE_CONFORMANCE=1` makes it a failure. The per-profile suites (`nominal-sums`,
`recursive-types`, `recursive-plan`, `ts-recursive`, `c-recursive`, `go-recursive`) exercise malformed values,
aliasing, cleanup and the stack limits.

What still needs compiler work:

| An operation that mentions | Diagnostic | Needs compiler work for |
| --- | --- | --- |
| a closed, nonempty payload union (parameter, result, in a record or an error payload) | accepted | none: supported |
| an open union, a union with no cases | `boundary/open-union`, `boundary/empty-union` | not planned: list every case |
| a recursive type whose cycle can end (through a union case or a list), and a declared nominal sum | accepted | none: supported (depth cap 1000 levels; see above) |
| a recursive type whose cycle cannot end (`type T = {next: T}`) | `boundary/recursive-type` | not planned: it has no finite value; add a union case or a list |
| a type nested more than 64 declarations deep without repeating | `boundary/type-too-deep` | not planned |
| `List(t)` or `Vector(t)` of anything transferable | accepted | none: supported |
| `Option(t)` | accepted | none: supported, as a nominal sum on every profile ([Option at the boundary](#option-at-the-boundary)) |
| a tuple | `boundary/unsupported-tuple` | tuple layout (a closed record already works) |
| a callback parameter | `boundary/unresolved-parameter` | host-retained closures and re-entry |
| a resource in a record, `Option` or error payload | `linear-plain` or `boundary/resource-placement` | resource placement rules |
| a task, a channel, `sleep` or an `!Async` operation that the entry performs, on C or Wasm, or on a Go adapter without `"scheduler": true` | `boundary/no-scheduler` | a scheduler in the C or Wasm runtime; on Go, set the field |

Two kinds of change always sit on the compiler side:

- **New data shapes.** Anything outside the wire subset above.
- **New instruction semantics.** New entry
  policies (stage 4 added `repeatable` for embedded products and borrowed handles on wrappers; see
  below), host re-entry, new allocator or scheduler behavior, and new profiles. A platform
  declaration cannot change what a call means, only which calls exist. A new profile or backend means
  implementing a `BoundaryTarget` in `src/backends/<target>/boundary.ts` and an `AssemblyDriver` in
  `src/backends/<target>/assembly.ts`, then registering both in `src/boundary-targets.ts`
  (`defaultBoundaryTargets` and `defaultAssemblyDrivers`); the neutral `emitBoundary` driver, the
  boundary emitters and the assembler hold no per-profile switches. (The profile rules in
  `src/boundary/validate.ts` still live in `src/boundary/`.)

### Option at the boundary

`Option(t)` is the prelude's declared nominal sum `type Option(a) := [Some(a), None]`. It crosses on every profile and under
every ABI through the nominal-sum path above, with no special layout, plan node or converter. So `Option(Option(String))`
keeps `Some(None)` distinct from `None`, and an option can hold a record, a list, a union or a recursive type.

- **Tags.** Cases are sorted by code point, so `None` is tag **1** and `Some` is tag **2** on the copying boundaries
  (ABI 1 and 2), as for any nominal sum. Under ABI 3 the tags are the program's own constants, published with the
  layout. Do not write the numbers in either case; TypeScript has no numbers at all.
- **Public forms, ABI 1 and 2.** Each form is the generated union for the signature, so the names carry the
  fingerprint `<fp>`. No `Option`-named declaration is generated.

| | C | Go | TypeScript |
| --- | --- | --- | --- |
| Type | `lm_u_<fp>` (`uint32_t tag`, `as.c<n>.v<k>`) | `LmU_<fp>` (`Case uint32`, `C<n>V<k>` fields) | `LmU_<fp>`: `{ readonly tag: "None" } \| { readonly tag: "Some"; readonly items: readonly [T] }` |
| Build a value | `lm_u_<fp>_Some(v0)`, `lm_u_<fp>_None()` | `LmU_<fp>_Some(v0)`, `LmU_<fp>_None()` | `{ tag: 'Some', items: [v] }`, `{ tag: 'None' }` |
| Test a case | `lm_u_<fp>__is_Some(&value)` | `LmU_<fp>__Is_Some(value)` | `value.tag === 'Some'` |
| Read the payload | `lm_u_<fp>__get_Some(&value, &out0)` returns `bool` | `LmU_<fp>__Get_Some(value)` returns the payload and a `bool` | `value.items[0]` after narrowing on `tag` |
| Tag constants | `LM_U_<FP>_TAG_Some`, `LM_U_<FP>_TAG_None` | `LmU_<fp>__Tag_Some` | the case names |

Each signature also gets readable aliases (`lm_<op>_arg0`, `Lm<Symbol>Arg0`), as in the table in
[Readable aliases](#what-a-union-is-at-the-boundary). Under ABI 3 the nominal keeps its own name instead, so the
layout is `lm_Option_String` in C (`lm_Option_String_make_Some`) and `Option_String` in Go
(`Option_String_make_Some`).
- **Validation.** `Option` is checked like any sum, so a bad payload is reported at its own path:
  `Option((Int) => Int)` gets `boundary/function-field` at `case "Some", payload 0`, and `Option((Int, String))` gets
  `boundary/unsupported-tuple` there. `test/boundary/options.test.ts` pins these.
- **Not the `derive schema` option form.** `derive schema` writes an option as `{ tag: "None" }` or
  `{ tag: "Some", value }`, with a named field and its own byte format (see
  [What `derive schema` carries](#what-derive-schema-carries)). The boundary form is `{ tag: "Some", items: [v] }`, a
  positional payload in the union layout. They are separate contracts; convert between them in host code.
- **Why not `T | null`.** A nullable form would not be injective: `Option(Option(String))` would send both `Some(None)`
  and `None` to `null`, and each payload type would need its own nullable C and Go layout. The tagged form is used
  everywhere.
- **Depth.** An option adds a level only where it sits on a cycle. Wrapping a recursive value in an option adds none:
  with `type Tree = [Leaf(Int), Branch(List(Tree))]`, `Some(t)` accepts exactly the trees a bare `Tree` accepts, and
  `ts-options.test.ts` pins that at the cap. A recursive chain linked through an option does add levels: in
  `type Chain = [End, Link(Int, Option(Chain))]` each link is two levels (the link and its option) and `End` is one,
  so `n` links are `2n + 1` levels. `go-options.test.ts` pins 499 links accepted and 500 refused at
  `LM_WIRE_MAX_DEPTH = 1000`.
- **Limit: the plain-value TypeScript host adapter.** Under ABI 3 on TypeScript, the generated `host-adapter.ts` (see
  [the browser playground section](#browser-playground-support)) has no plain form for an operation
  whose signature mentions a declared sum anywhere, `Option` included. `createHostOperations` throws a `TypeError` only
  if the host implements that operation. Such an operation must take the program's own values, as `createProgram`
  does, and the rest of the adapter is unaffected.

### Staying inside the subset

When a natural shape is outside the subset, prefer the domain's own handle API over widening the
wire format:

- A value that may be absent is `Option(t)` ([Option at the boundary](#option-at-the-boundary)) or a closed union
  (`[Found(String), Missing]`, the walkthrough's `Env.lookup`), and every profile supports both. Use a closed union when
  the absent case should have a name of its own. A closed record with a presence flag (`{found: Bool, value: String}`) or
  two operations (`has` and `get`) also works.
- A list is a `List(t)` or `Vector(t)` and crosses as an ordinary sequence (see
  [Lists and vectors](#lists-and-vectors-at-the-boundary)). Keep a resource handle with typed accessors
  where *retention* is the point and copying the whole sequence on every call would be wasteful
  (`sqlite` binds and reads columns through a statement handle instead of returning every row).
- A nominal sum type (as opposed to a closed structural union) is a union of its cases, literally: it crosses with
  the same tags and helpers (see
  [Recursive types and nominal sums](#recursive-types-and-nominal-sums-at-the-boundary)). A tree is a recursive
  sum with a list child, not a string or a handle API.

Widening the wire format remains possible, as a separately justified compiler change.

## Restricting a platform

Authority in Laminar is what code can name. A platform restricts its applications by not exposing
operations (see [`examples/platforms/restricted`](../examples/platforms/restricted/Readme.md),
tested by `test/platforms/phase6-restricted.test.ts`):

- **Expose only what you grant.** `exposes` lists the modules an application and its dependencies may
  import as `pf.Name`. A module you keep out of `exposes` may still be bound by every adapter and used
  by your driver; `import pf.Private` fails with `Private platform module`, as do aliases, imports by
  path and dependencies (at any depth). In a composite, `exposes` also decides which of a dependency's
  modules applications see and under which names; see [Building a platform from others](#building-a-platform-from-others).
- **Do not put privileged members on an exposed module.** Exposure is per module, not per member, and
  the driver is exposed (the linking wrapper calls it), so a helper on `Driver` is callable by every
  application.
- **Dependencies cannot mint authority.** `hosted`, `effect` and `type resource` outside the platform
  package are `platform/unauthorized-*`, and a dependency cannot select another platform.
- **Effects follow values.** An operation passed as a callback, re-exported, aliased or provided with
  `inject` keeps its effect and checked errors, so a function whose signature promises none
  (`={Fs.Error, ![]}>`, not `=>`) cannot use it. Libraries that should work on every platform take
  callbacks and write them effect-polymorphically (`((String) ={a, !e}> (), ...) ={a, !e}> ()`).
- **A library that imports a platform module is tied to platforms that expose it.** It is checked again
  against the selected platform and rejected, at its own import, when the module is not exposed; it is
  not pinned to one platform identity.
- This restricts the language, not the host: adapters are trusted foreign code with no sandbox.

Known gap: diagnostics in the application root are positioned in the text the linker rewrites (it
injects the `linkImports` lines) (stage 2 finding R1), so line numbers can be off by the number of linked imports
and a contract error about `main` can point into the appended wrapper. Annotating `main` with the
contract signature keeps such errors in your own text.

## Building a platform from others

A platform can build on other platforms. [`test/platforms/web-sqlite`](../test/platforms/web-sqlite/platform.lm)
is the running example: it takes HTTP from `go-http` and the database from `sqlite`, and exposes their modules
as its own.

```laminar
platform "local:web-sqlite"
uses {
    http: "../../../examples/platforms/go-http/platform" [Http, Log]
    sql: "../../../examples/platforms/sqlite/platform" [Sql, Db, Stmt, Query, Value]
}
requires {
    handle :: (mut ~Db, mut Http.Request) ={Http.Error, Db.Error, !Sql.Read, !Sql.Write, !Log.Write}> Http.Response
}
exposes [http.Http, http.Log, sql.Sql, sql.Db, sql.Stmt, sql.Query, sql.Value, Driver]
```

An application selects `web-sqlite` like any other platform and imports `pf.Db` and `pf.Http`. It cannot tell
that the platform is built from others.

### The `uses` header

Each entry gives a package an alias, a path and the modules to take from it.

- **Every module the build needs must be listed**, private ones included. The compiler never adds one. If a
  listed module imports one that is not listed, the check stops with `platform/unlisted-module`, and the
  message names both. Leaving `Stmt` out of the `sql` list, while `Query` (which imports it) stays listed, gives:

  ```text
  usage error [platform/unlisted-module]: `local:sqlite-core/Query` imports `local:sqlite-core/Stmt`, which `uses` does not list; add `Stmt` to `sql`
  ```

- **The selected platform's lists cover the whole build.** A module from a package two levels down is listed in
  the entry of a platform that exposes it. If none does, that package needs a `uses` entry of its own.
- **Paths are relative to `platform.lm`.** An entry does not say `platform`, as an `app` header does: `uses`
  does not select a platform, only an application does.

Inside the composite, a module imports a dependency by its alias and never names a platform. The `store`
package in [`test/platforms/composite-wrap`](../test/platforms/composite-wrap/files.ts) lists `Db` from `kv`
(`uses { kv: "../kv" [Db] }`), and its `Store.lm` starts with `import kv.Db`. An alias belongs to the package
that declares it: an application that writes `import sql.Db` is refused with `import-path` (`Unknown package sql`).

### What applications can see

- `exposes` names what applications may import: a module of the composite itself, or `alias.Name` for a module
  from a `uses` entry. A module that is not exposed stays private. `import pf.Console`, a `sqlite` module that
  `web-sqlite` does not expose, is refused with `import-path`.
- `alias.Name as Other` exposes the module under `Other`. The contract's signatures use the new name as well.
  With `sql.Db as Database`, the application writes `import pf.Database`, and `pf.Db` stops working.
- Exposed names must be unique. `sql.Db as Log` beside `http.Log` is `platform/duplicate-binding`.
- An application never sees a dependency's alias. The composite declares its own `requires`, `linkImports`, `entries` and adapters.

### What a host calls a dependency's operation

The composite's host names its own operations as any host does. An operation of a listed module has the `uses` alias in
front, so its name is the one the composite's own modules spell: `kv.Db.open`. The
[usual rule](#names-come-from-the-laminar-name) turns that into a name for each language. For the
[`store` fixture](../test/platforms/composite-wrap/files.ts) (`uses { kv: "../kv" [Db] }`):

| Operation | C | Go | TypeScript and direct Wasm |
| --- | --- | --- | --- |
| `Log.line`, `store`'s own | `log_line` | `LogLine` | `logLine` |
| `kv.Db.open` | `kv_db_open` | `KvDbOpen` | `kvDbOpen` |
| `kv.Db.get` | `kv_db_get` | `KvDbGet` | `kvDbGet` |

- **The alias and the listed name count, and nothing else does.** A new name in `exposes` changes nothing for the
  host. If a package lists a module that its own dependency exposes under a new name, the new name is the listed one:
  with `mid: "../mid" [FsLog]`, the operation is `mid_fs_log_line`.
- **If several entries list one module, the first entry names it.** Reordering such entries, or renaming an
  alias, renames functions in the host.
- **The host must implement every hosted operation** of the composite's own modules and of the modules it lists,
  whether or not an application calls them. Listing a private module brings its hosted operations too.
  The adapter can implement the bindings directly or supply them through [operations reuse](#reusing-operations).
- **A clash is fixed at the alias.** An own module `Fs` with a nested `Log.line` and a dependency's `fs.Log.line` are both
  `fs_log_line` in C. The error (`platform/foreign-name`) points at the alias in `platform.lm` and asks you to rename
  it, because the composite's author cannot rename the dependency's operation. An alias that makes a reserved name,
  such as `lm` in C, is reported the same way.

Two places keep the package id, which no alias changes: messages from the compiler (`local:kv/Db.open`) and the
`runtimeServices` table, where a dependency's operation is a key such as `"local:fs/Term.show"`.

### Host files

The composite implements its own hosted operations. By default it also supplies the bindings for
listed modules from dependencies, using the alias-derived symbols above.

The generated types follow the same name. In C, the outcome of
`kv`'s `open` is `lm_kv_db_open_outcome`. An error type has no name of its own, so the fixture writes:

```c
typedef __typeof__(((lm_kv_db_open_outcome *)0)->as.declared.error) kv_error;
```

Go's name for it is `bindings.LmKvDbOpenOutcome`, as `go-http`'s host uses `bindings.LmLogLineOutcome` for its own
`Log.line`. TypeScript on ABI 1 and 2 does the same: the first argument of `fs.Log.line` is `LmFsLogLineArg0`. On ABI 3 a nominal type keeps its own name, such as
`Entry`. If several packages declare an `Entry`, each is named after its package: `Entry_local_fs` and `Entry_local_net`.
For the other forms, see the [table of generated names](#what-a-union-is-at-the-boundary).

### Reusing operations

Keep a provider's hosted API focused on one domain. A provider uses its ordinary ts-node adapter and
exports its hosted functions from `assembly.operations` (`host/ts/host.ts` by default). Put startup,
program entry calls and product-specific output in the host entry. The operations module can also
export helpers that a driver calls to manage its resources.

A composite opts in on its ts-node adapter. For example, `sqlite-repl` lists
`sql: "../../sqlite-core/platform" [Sql, Db, Stmt, Value, Query]` in `uses` and sets:

```json
"ts-node": {
    "abiVersion": 2,
    "product": "embedded",
    "entryPolicy": "repeatable",
    "reuseOperations": ["sql"]
}
```

The provider and composite must use the same copy ABI (1 or 2). The provider must have no `uses`
dependencies or `runtimeServices` on its matching adapter. Each provider module with hosted operations
must be public in the provider and listed under the opted-in alias. List any other modules required by
the usual module dependency rules. Use `exposes` to choose the composite's public API.

The compiler routes provider exports to their composite names, such as `dbExec` to `sqlDbExec`.
Each binding has one implementation. The composite's own operations module cannot also export
`sqlDbExec`. Each provider's regular exports are available to the composite host through
`laminar_generated/operations/<alias>.js` inside the composite's TypeScript assembly module:

```ts
import {
    destroy,
    entryEnd,
    lend,
    openDatabase,
    unlend,
} from './laminar_generated/operations/sql.js';
```

Provider code can keep its imports of generated ABI types and runtime helpers. The compiler
forwards these to the composite's runtime and restores the provider's names for generated operation
types. Keep provider entry imports in the standalone driver.

The composite owns its contract, wrapper and host entry. Its driver opens the database, lends and
unlends it around each `platformHandle` invocation, calls `entryEnd` after each started request,
and calls `destroy` at shutdown. The contract limits the application's authority. SQLite REPL
binds the full database API and omits `!Sql.Open` from the application contract.

### Wrapping a dependency's type

A composite can hide a dependency's resource behind its own type. `store` does this with the `Db` of `kv`:

```laminar
import kv.Db

type linear opaque Store = {db: Db}
```

- **A wrapper around a resource must be `linear`.** Without it, the check reports `linear-field` and asks for
  `type linear Store`.
- **`opaque` hides the representation.** An application that reads `store.db` is refused with
  `opaque-representation`, and it cannot import `Db` unless the composite exposes it.
- **Every function in the wrapper's `impl` is callable by applications.** The fixture's application calls `put`
  and `get`. A function that returns the inner resource hands it to every application that can call it, so do not
  write one.
- **To withhold an operation, give it its own effect.** `store` declares `effect Open` and `open :: (String) ={Error, !Open}> mut Store`,
  and its contract does not give that effect to `main`. The driver can open a store, but an application that tries is
  refused with `undeclared-effect`. `sqlite` does the same with `!Sql.Open`, which `web-sqlite` leaves out.
- **One error case per library.** `sqlite` puts all of its failures under one case named after itself:

  ```laminar
  impl Db {
      alias Failure = [Syntax(String), Constraint(String), Busy, Misuse(String), Io(String), Range(String)]
      alias Error = [Db(Failure)]
      // ...
  }
  ```

  An application then writes `throw Db(Busy)` and `Db(Constraint(m)) -> ...`, and cases from two libraries cannot
  clash. A wrapper translates the dependency's errors into its own, as `store` does: `Kv(Missing) -> throw Missing(key)`.

Direct Wasm carries no resources. A platform with one is refused on that target with `boundary/resource-abi`.

**Known limit:** `main` must declare the platform's whole error row. An application whose `main` throws only
`Db.Error` is rejected when the contract lists other errors too. Annotating `main` with the contract's signature
avoids this.

A composite cannot be packed or opened as a bundle yet; see [Distributing a platform or library](#distributing-a-platform-or-library).

## Resources and vendored foreign code

[`examples/platforms/sqlite`](../examples/platforms/sqlite/Readme.md) (stage 3, tested by
`test/platforms/phase6-sqlite.test.ts`) is the worked example of a platform whose operations hand out
long-lived, dependent resources: a database connection and the statements prepared on it. What it
taught about writing one:

- **Mirror the domain's handle API, not its data.** Rows and values do not fit the wire subset, so the
  platform declares typed `bind*` and `column*` calls on a `Stmt` handle and builds `Value`, `Query`
  and `Db.transaction` as ordinary Laminar on top. Anything that needs the wire format widened
  waits for compiler work.
- **One resource per module, a third module for code that mentions two.** A module may publish only
  the resource named like itself, so `Db` and `Stmt` are separate modules and an operation taking both
  (`Stmt.prepare(~db, sql)`) is declared in the later one.
- **Scope resources with returned lenses that name their borrows.** The raw operation acquires the
  statement and borrows the database only while it runs: `hosted prepareRaw :: (mut ~Db, String) ={Db.Error, !Sql.Read}> mut Stmt`.
  A producer wraps it: `prepare :: (mut ~Db, String) ={Db.Error, !Sql.Read}> own ~Stmt![] borrows []`,
  whose body is `lens stmt <- prepareRaw(~db, sql)` with `finalize(stmt)` as its cleanup. Callers write
  `let s = ~Stmt.prepare(~db, sql)`. The `borrows []` clause says the lens keeps no input borrowed, so
  the database stays usable and multiple statement lenses compose directly. A returned lens keeps the
  listed inputs borrowed until it ends; see [returned lenses and borrows](language-guide.md#returned-lenses-and-borrows).
  Scope exit and checked errors finalize the statement automatically. There is no need for callback
  helpers for one, two or more statements. This does not enforce the
  parent lifetime statically; keep statements inside the connection's lifetime, and the host detects
  misuse if the parent is closed first. A cleanup cannot throw; operations such as `Db.close` that
  report checked errors still need an explicit error policy.
- **A consuming operation that can fail still consumes.** `Db.close` always releases the handle and
  then reports a problem (`Misuse("statements outstanding: n")`), because the program has no handle
  to retry with.
- **Generation-tagged handles.** A `uint64` handle carries a tag bit, a resource-kind bit, a generation
  and a table index; the adapter checks all four. A stale handle is a checked `Misuse` where the
  operation has an error channel and an unexpected failure otherwise. The host reclaims what an entry
  left open when the entry ends and reports it (`leaks: db=N stmt=M` on stderr, exit 71 for a run that
  otherwise succeeded).
- **Test the host with a dishonest platform.** A well-typed program cannot double-release, so the
  sqlite tests copy the platform and make it lie: an extra operation that spells a consuming call as a
  borrow, or an adapter that forgets to release. Each case must come out as documented misuse or a
  reported leak, never a crash.
- **A contract that lends a resource restates its signature.** An application's `main :: (mut ~Db) ...`
  must repeat the contract's thrown-error row exactly (stage-0 finding F4) and, so that a mismatch is
  reported in the application's own text, be annotated (finding R1).
- **Vendored C sources go through the assembler's include scanner.** The C assembly accepts only
  literal `#include <x>` / `#include "x"` lines, with no trailing comment, whose quoted headers
  resolve inside the declared roots, and it scans every file under a root. A real-world amalgamation
  breaks all three (inactive Windows and Tcl branches, a macro include). The sqlite platform derives
  its vendored copy with a small, pinned, mechanical rewrite (`tools/vendor-sqlite.ts`) and records
  both hashes. The build also applies `-std=c11 -Wall -Wextra -Werror -pedantic` to every source and
  accepts no raw flags, so third-party code is compiled from a one-file wrapper that sets its
  `#define`s first and silences diagnostics for that file only.
- **Pin what each adapter runs on and compare only what both guarantee.** The adapters embed
  different SQLite versions, so the corpus compares checked-error cases and the stable start of
  engine messages, never planner output or later wording. Where an adapter cannot match a rule it
  narrows what is advertised: ts-node cannot hand back a 64-bit `Int`, so `columnInt` reports a
  checked `Range` and exact values travel as text.
- **Keep operations and lifecycle helpers together.** The SQLite host exports entry cleanup,
  disposal and host-side database management alongside the hosted operations. The driver owns
  when to call those helpers and how to report leaks and failures. The ts-node composites both use
  [`sqlite-core`](../examples/platforms/sqlite-core/Readme.md). Each C adapter supplies a hand-written
  binding table with the composite's alias-derived names.
  - `entry_end(failed)` reclaims every live statement and every database the *program* opened (closing
    rolls back an open transaction). Databases the *host* opened stay open. After a failed entry, a trap
    or host failure that ran no Laminar cleanup, the part also rolls back their open transaction and
    clears their lent flag, so the host can lend them again.
  - It returns what it reclaimed and the shell decides whether that is a leak: messages and the exit
    status stay in the shell.
  - Call it only for an entry that ran. An entry refused as "entry is not available" never started, and
    calling `entry_end` for it would reclaim the statements of the entry still running.
  - Read the fatal message before `entry_end`. The C part keeps the message of the host failure that
    ended the entry, and `entry_end` clears it. The ts-node part keeps none, so its shell prints the
    thrown error.

## Lending a host-owned resource to repeated entries

[`examples/platforms/sqlite-repl`](../examples/platforms/sqlite-repl/Readme.md) (stage 4, tested by
`test/platforms/phase6-sqlite-repl.test.ts`) is the worked example of an **embedded** product: the
host that embeds the generated program owns a resource (a database connection) and calls the program
repeatedly, lending the resource to each call. Unlike the sections above, this needed compiler work, and
the guide's boundary line now reads: declarations and adapters can add operations; the *shape of an
entry* (what a host may pass in, how often it may enter) is the compiler's.

- **Set the entry policy on the adapter.** The wrapper (`entries`) is exported per adapter as usual. The
  adapter declares `"product": "embedded"` (so `laminar run` refuses it; use `build`) and
  `"entryPolicy": "repeatable"`: after an entry ends normally, the instance is ready for another.
  `single` stays the default. A `c-native`, `c-android` or `go-native` executable can also be repeatable: its linked host owns
  `main` and decides when to enter. Other repeatable executables are rejected with `platform/entry-policy`. A fatal outcome still poisons a native instance.
- **The wrapper takes a borrowed handle, not a resource.** `fn platformHandle(mut ~db, request) { ... }`
  accepts a `~R` parameter at the top level and nothing else resource-shaped: `mut R` parameters, resources
  in records or error payloads and resource results stay `boundary/resource-placement`. The host passes
  the `uint64` handle (`bigint` on ts-node); the program sees an ordinary lens over a cell that exists
  only for the call, so it cannot store, duplicate or release it. On Go this needs ABI 3
  (`boundary/unsupported-lending` otherwise). ABI 3 can lend data in the same way, not only resources.
- **Return data, never throw.** ts-node rejects any thrown error in an exported wrapper, so the wrapper
  catches every checked error and returns a record (here `{code, body}`); one signature then works on
  every adapter. Do the catching and any per-request transaction in an unexposed or `Driver` function
  the wrapper calls.
- **Leave open and close to the host.** The platform declares no `open` or `close`; the host calls its own
  functions on its own handle table. Nothing the program can name can create, keep or end the resource.
- **The host enforces the handle rules.** Handles carry a tag bit, a resource-kind bit, a generation and
  an index, so a closed handle, a reused slot and a handle of another kind all fail the lookup. Report
  them as a checked `Misuse` where an error channel exists (the driver's first operation always has
  one). Mark the resource lent for the duration of an entry and refuse a second lend (`connection in use`).
- **One entry at a time per instance, and a documented error otherwise.** C returns the lifecycle status
  (`LM_STATUS_LIFECYCLE_ERROR`, "entry is not available") and ts-node throws `LifecycleError` with the same
  message when an entry starts while another runs, for instance from a hosted operation that calls back
  into the program. Hosts that want more concurrency use more instances (the
  [concurrency contract](done/platforms-phase6-concurrency-contract.md)).
- **An unexpected failure is not cleaned up by the program.** A trap or a host failure runs no Laminar
  cleanup: the host destroys a poisoned native instance, has the part's `entry_end(failed)` finalize
  what the entry left and roll back the open transaction on the lent connection (see the part and shell
  bullet under "Resources"), and continues with a fresh instance and the same handle.
  Checked errors, including a failing request's rollback, are ordinary data and poison nothing.

The compiler work this took (`src/boundary/transfer.ts`, the C and TypeScript lowerings, the manifest
loader) is listed in the plan's Stage 4 findings; the phase-6 opening compiler rejects the platform with
`boundary/lens`, which the test pins.

## CLI target selection and dependency preparation

| `--target` | Boundary profile | Default host directory |
| --- | --- | --- |
| `native` | `c-native` | `host/c` |
| `android` | `c-android` | `host/android` |
| `go` | `go-native` | `host/go` |
| `ts` | `ts-node` | `host/ts` |
| `ts-browser` | `ts-browser` | `host/ts-browser` |
| `wasm` | `wasm-direct-node` | `host/wasm` |
| `wasm-direct-browser` | `wasm-direct-browser` | `host/wasm` |

- For an explicit platform application, leaving out `--target` uses the platform's adapter when
  `platform.json` declares exactly one. On a multi-adapter platform, `check` checks every declared
  profile and prefixes each failure with `profile <profile>:`, `test` defaults to the in-process
  reference evaluator (preferring the `ts-node` adapter when declared, else the first adapter), and
  `run`, `build` and `emit` require `--target`, naming the declared targets when it is missing.
- `check` accepts any file owned by an application or platform package and does not require adapter
  host files; the host checks of `assembly/missing-default` belong to `emit`, `build`, `run` and
  compiled `test`. Use `--application <app.lm>` to pin a shared module or choose the application
  that checks an entry fragment.
- An explicit platform's `test` command runs test blocks on the reference evaluator with the
  platform's contract and modules selected; a named `--target` selects the adapter profile that is
  checked, and a pure test block needs no target toolchain. Hosted operations reached by a test
  fail naming the missing operation unless the host supplies fakes; the CLI does not assemble a
  compiled platform test binary.
- `laminar deps <app.lm> [--target go]` prepares a Go platform's third-party modules (network
  allowed) by downloading the required modules and running `go mod vendor`. Assembly remains offline and
  fingerprint-driven, and its `assembly/go-vendor-required` diagnostic names the exact preparation
  command for the application.
- `--target android` needs a platform application with a `c-android` adapter. `emit` writes the
  C/recipe artifact; `build -o <dir>` compiles with NDK clang and packages a debug APK (`<app>.apk`)
  or, when the app's Android metadata sets `"artifact": "aab"`, a signed release AAB (`<app>.aab`).
  `run` builds an installable debug APK, runs `adb install -r` and launches `MainActivity`; use
  `--serial <serial>` when several devices are attached, and note that `run` rejects AAB projects.
  Missing Android tools or the prepared SDL2 root are diagnostics naming the environment variable
  or `bun run android:prepare-sdl2`; see [Android C hosts and packaging](#android-c-hosts-and-packaging-c-android).

## A single-backend request handler

[`examples/platforms/go-http`](../examples/platforms/go-http/Readme.md) (stage 5, tested by
`test/platforms/phase6-go-http.test.ts`) is a platform with one adapter, Go, whose application supplies
`handle` and whose host serves HTTP. It needed no compiler work beyond a clearer diagnostic.

- **Advertise one backend and let the rest fail early.** List one adapter in `platform.json`; any other
  `--target` fails with `platform/unsupported-adapter` when the adapter is selected, before a toolchain is
  probed, naming the platform's support list.
- **Request and response are closed records.** A list of header records is not transferable, so headers are a
  string of `name: value` lines and the body is `Vector(U8)`. Put the conventions in the platform's modules
  (`Http` has body encoding and decoding and header lookup in ordinary Laminar) and let the host refuse what it cannot
  represent before the program runs (a header that is not UTF-8 is a 400) or after (a bad status is a 500).
- **The driver turns checked errors into data.** `Driver.respond` catches the contract's error union and returns a
  response, so the wrapper never throws and one signature works for any adapter that might join later.
- **A `single` instance serves one entry, so make one per request.** Create, enter and destroy an instance per request
  (in a slot, see the next section); nothing carries over, so an unexpected failure (a trap, a host panic) is a
  `500` and the next request is unaffected. It costs about 0.05 ms. Stage 7 made the number of slots the host
  option `-concurrency` (default 1).
- **A `mut` record is read with `dup(~r.field)`** and `%` binds more loosely than `+` (stage 5 findings H3, H4).
- **Test through the real thing.** Start the built executable on port 0, read the address from its first stdout line
  and speak raw HTTP over a socket so the bytes are exact; patch a copy of the host to prove timing and failure
  claims (an overlap probe, a panicking operation).

## Concurrent entries and host-triggered callbacks

Stage 7 ([`go-http`](../examples/platforms/go-http/Readme.md) `-concurrency`,
[`worker-queue`](../examples/platforms/worker-queue/Readme.md); tested by
`test/platforms/phase6-concurrency.test.ts`) needed no compiler work. The rules come from the
[concurrency contract](done/platforms-phase6-concurrency-contract.md); what an author does with them:

- **Concurrency is a host choice, not a manifest field.** A Go host that wants overlap keeps one instance per
  in-flight entry and bounds the number (a semaphore: `go-http -concurrency N`, `worker-queue -workers N`);
  capacity 1 is the sequential host. An adapter that does not do this (ts-node: one thread, one module) refuses
  the option with a usage error and answers an overlapping entry with `LifecycleError`. List this in the platform's
  support table; the compiler does not enforce it.
- **Declare a concurrency mode for every resource the host shares between instances.** *Synchronized* (one
  mutex; `Stats.incr` is atomic, `Log.line` writes whole lines) or *exclusive* (a second user is refused).
  Everything else the host holds belongs to one entry and dies with it.
- **A wakeup is an event.** Timers, queue messages and signals are the host calling an exported wrapper with data
  (`Queue.Message`, `Timer.Tick`); `Queue.publish` and `Timer.after` only add events for later. Keep the clock
  injectable (a virtual clock moved by a command) so tests never wait for time.
- **Write the shutdown policy down and test it.** Stop starting entries, let the ones in flight finish, report
  what was dropped, and abandon (and report, nonzero exit) an entry that does not return within a grace period:
  entries cannot be interrupted. Offer cooperative cancellation as a hosted poll (`Worker.cancelled`).
- **Test overlap with a barrier, not a sleep.** A hook that completes only when N entries are inside the program
  at once proves overlap; a hook that holds entries until a command releases them proves shutdown and re-entry
  claims. A diagnostic command that acts the moment it is read (`!stop`, `!poke`) reaches a host that is busy.
- **Failure is per entry.** A trap ends one entry; destroy its instance, dead-letter or answer its event, count
  instances created and destroyed and report any left at shutdown.

## Application-supplied types and a host-held model

[`examples/platforms/tea-ui`](../examples/platforms/tea-ui/Readme.md) (stage 6, tested by
`test/platforms/phase6-tea-ui.test.ts`) is a model/update/view platform with no hosted operation. The application supplies `Model` and `Msg` as `type X derives schema` requirements plus
`init`, `update` and `view`; the platform's Laminar code does everything else.

- **Hold Laminar data as a value, not a handle.** An owned resource cannot outlive an entry, and a model is
  data. `Model` (a nominal record), `Msg` (a nominal sum) and the view `Node(Msg)` (a recursive generic sum) cross
  the boundary as ordinary values. Both adapters select the reference interface (ABI 3, see
  [below](#passing-values-by-reference-on-typescript-abi-3)): what crosses is the program's own runtime value, so
  the host keeps the `Model` an entry returned and passes that very object to the next, a button in the view holds
  the actual `Msg` it sends, and `Node` is read in place (`{tag: 'Column', items: [cells]}`, a `Column`'s children
  a chain of `cons` cells). `platformStep(model, msg)` returns `{status, model, view, message}`; any number of
  models can be in flight. `Int` is a JS number and `U64` a bigint. No entry validates, copies or converts a value
  (a trusted host is not checked; a message from JSON is converted once with `values.host.Msg.fromHost`, which does
  validate), so status 0 is ok and 3 a rejected message (the model it was given comes back with its view). A step
  therefore costs what `update` and `view` cost, whatever the model's size. Under the structural ABI 1 each crossing
  copied and validated the value (`deep-copy-at-boundary`), which at 1000 items was about a quarter of a step;
  [the measurements](done/platform-retained-value-bindings-stage6.md) compare the two.
- **Persistence is a separate, off-the-hot-path entry pair.** `platformSave(model)` returns the canonical snapshot
  bytes of the model's derived schema (`status` 4 when it cannot be encoded, for example an infinite `Float`) and
  `platformLoad(bytes)` returns a `Step` for a saved model (`status` 1 with the schema errors for bad bytes, because
  they are untrusted file contents, not a typed value). `Model.schema()` in `entry.lm` hands the driver a
  `Schema(model)`; `Schema.encodeBytes(schema, value)` writes the canonical bytes and `Schema.decodeBytes(schema,
  bytes)` reads them, and the tea-ui `Snapshot.lm` module is a small persistence façade over those two calls. The
  generated TypeScript codec writes the same bytes, and the tests assert the two agree on every frame, including
  frames that hold lists and payload unions (the `todo` app and `test/snapshot-writer-lists.test.ts`). The Laminar
  writer checks the byte, depth, entry and list limits and sizes the output before allocating one vector, so stack
  depth is the nesting of the value, not its length. The host's own snapshot reader (`decodeSnapshot` in
  `host/*/view.ts`, which turns bytes into the generated JSON form for the dev trace) is a third reader of the
  format and must learn any new tag.
- **A tree is a tree.** `Node(Msg)` is a recursive union, and recursive types cross. There is no JSON string and no
  hex: the hosts render the nested tree in place. A value passed as is has no depth cap, so a view nested 2500 levels
  renders (the host's recursion is the limit); only the explicit materializers (`toHost`, `fromHost`) cap at 1000
  nominal levels.
- **What `derive schema` carries decides what a `Msg` and a `Model` look like.** Lists and payload unions are
  carried (`apps/todo`: a `List(Item)` model and a `Msg` with `Add(String)`, `Rename(Int, String)`, ...; and
  `apps/form`: a sixteen-case `Msg`, the cases that carry nothing next to the ones that carry a `String` or an
  `Int`). Recursion is carried too: a `Msg` that contains itself, directly or through a list, derives a schema
  (a cycle needs a union case, a list or an option that ends it, or it is `schema-cycle`). See the next section for the
  exact rules.
- **Integer division is a checked failure even by a constant**, and exported wrappers on the TypeScript profiles
  must not throw. The platform's own divisions (the snapshot writer's byte arithmetic) all sit inside the writer's
  one `try`, so no wrapper needs a catch-all and there is no internal-error status; building proves it, because a
  wrapper with an error row is rejected. An application cannot hide behind that: `update`'s row is closed
  (`={Ui.Error, ![]}>`), so its own division is `undeclared-throw`.
- **Two host loops, one command language.** The browser host (`ts-browser`, DOM-free renderer; mounting is only
  type-checked) and the terminal host (`ts-node`, standard input) take the same JSON commands and return the same
  frame, so one corpus compares them. Shared host code is copied (assembly does not follow symlinks) and a test pins
  the copies identical.
- **A view of a held model, without `update`.** `platformView(model)` renders a model the host already
  holds and returns status 0 with the same model. The tea-ui browser host calls it after a code swap under `laminar
  dev` (docs/done/browser-dev-server.md, phase 6), so a changed `view` shows without a message.

### What `derive schema` carries

| Laminar type | Schema shape | External JavaScript form |
| --- | --- | --- |
| `Bool`, `String`, `Float` | scalar | `boolean`, `string`, finite `number` |
| `U8`, `U32` | scalar | `number` |
| `Int`, `U64` | scalar | canonical decimal text |
| `Option(T)` | option | `{tag: "None"}` or `{tag: "Some", value}` (not the boundary form; see [Option at the boundary](#option-at-the-boundary)) |
| closed record | record, fields in declaration order | plain object |
| nominal union, every case without values | enum, cases in declaration order | the case name |
| nominal union, at least one case with values | union, cases **sorted by name** | `{tag: "Rect", items: [a, b]}`; `items` absent for a case without values |
| `List(T)` | list | plain array `T[]` |

- **Enum versus union.** A union whose cases all carry nothing stays an enum, with the declaration order and the
  fingerprint it always had. As soon as one case carries a value the type is a union and its cases are sorted by
  name (code-point order, the same comparison the error rows use), whatever the source order. Adding a payload to
  an enum therefore changes its shape kind, reorders its cases and changes the schema fingerprint; that is a
  breaking change for saved data and rebuilds cached artifacts. Reordering the cases of a union in the source
  changes nothing.
- **Payloads are positional.** A case's values have no names: `Rename(Int, String)` is `items: [id, title]`.
  Each value is any supported type, so a case can carry a list, an option, a record or another union.
- **Errors.** The two decoders (the Laminar one and the generated JavaScript validator) agree on codes and paths.
  `union-tag` (expected `A|B|C`) is an unknown or missing `tag`; `case-arity` (expected `N values`) is the wrong
  number of values, including `items` on a case that has none; the value at position `i` of a case, and the
  element at index `i` of a list, report the path `[..., "i"]` with the ordinary codes of their own type; an
  `items` or list that is not an array is `shape`. Every error in a list or a case is collected, not only the first.
- **Defaults.** A `List` or union field cannot have a default (`schema-default-unsupported`); a record that
  holds one must be given the field. Option, scalar, enum and record defaults are as before.
- **Recursion.** A type that reaches itself, through a field, a payload, a list or an option, is accepted when
  something on the cycle ends it: a union case that does not recurse, a list (its empty value) or an option (`None`).
  `type Tree = [Leaf(Int), Branch(List(Tree))]`, `type Chain = [End, Link(Int, Chain)]` and a mutually recursive
  pair all derive; `type T = {next: T}` and `type T = [Node(T)]` have no finite value and are `schema-cycle`
  ("refers to itself with no union case, list or option that ends the recursion", with the cycle). The generated
  `Descriptor` is finite: the first occurrence of each type on a path is expanded and a type met again below it is
  `Schema.Descriptor.RefKind(name)`, a reference to the nearest enclosing `NominalKind` of that name, so a
  descriptor-directed consumer (a form, a command line) must handle it (an exhaustive `match` on `Descriptor` needs
  a `RefKind` arm). In the generated TypeScript artifact the expansion a back-edge names carries `rec`, the back-edge
  is a `{kind: "nominal", identity, name}` node, and the declaration names it (`export type TreeInput = ... readonly
  TreeInput[] ...`). The nesting limit of the byte format applies (below): a recursive value deeper than 64 levels
  of `Schema.Input` cannot be saved or restored (`transport-depth`): `Schema.encodeBytes` returns a structured
  `transport-depth` error with expected text `nested at most 64 deep` (the tea-ui `Snapshot` façade formats it as
  `transport-depth:`), the generated `encodeInput` refuses it, and `Schema.decodeBytes` reports it alike. A recursive type that uses a `wire` conversion is `schema-cycle`. A structural union, an open union, a union with no cases and a case that carries an effect
  reference stay `schema-unsupported`; so do `Vector(t)`, tuples and maps.
- **Size.** The generated code is linear in the data, and a read of a plain value aliases it instead of copying.
  A list's length therefore does not consume stack or make a loop quadratic; the writer walks a list with self
  tail calls, so its stack depth is the value's nesting depth. A hosted model is bounded by the transport format
  (1 MiB, nesting depth 64) and by any non-tail recursion in the code that builds or walks it. Keep a hosted
  model small; collections that need to be large are a job for a platform operation, not for a snapshot.

### JSON and the typed codec

For text transports such as WebSockets, the compiler-supplied `Json` module supplies a strict
pure parser/printer, and `Schema.encodeJson(schema, value)` / `Schema.decodeJson(schema, text)`
map between JSON and `Schema.Input` before running the same typed encoder/decoder (never bypassing
it). The external JSON conventions match the JavaScript form above: records are objects in
declaration order, options are `{tag: "None"}` or `{tag: "Some", value: ...}` (so nested options
stay distinct), enums are case-name strings, lists are arrays, and payload unions are
`{tag: "Case", items: [payload...]}`. Union keys are accepted in any order and `items` may be
omitted for a nullary case; payloads remain positional. Record fields named `tag` or `items` are
ordinary fields because the descriptor chooses record versus union. Integer tokens remain exact
lexemes through the range check, Float tokens use a checked decimal-to-binary64 conversion
(overflow is `non-finite`; signed zero is preserved), and duplicate/unknown/missing keys are
rejected with the ordinary validation codes and paths. Errors are `Schema.JsonError`: a JSON
parse/limit/write failure (`JsonFailure`) is kept distinct from schema validation
(`ValidationFailure`). A JSON document is limited to 1 MiB and 64 nested arrays/objects. Platforms
should transport text and leave framing, UTF-8 validation and message size limits at the host
edge; [go-chat](../examples/platforms/go-chat/Readme.md) is the reference example.

A host may also return a result set as column names once plus rows in order (go-chat's
`Db.queryNamed`). The same descriptor-directed mapping in
[`Rows.lm`](../examples/platforms/go-chat/apps/Rows.lm) matches SQL aliases to a derived record's
fields in any column order, maps SQL NULL to `None` for optional fields and to a validation
failure for required ones, and reports the zero-based row index together with the schema field
path when decoding fails.

### The snapshot and transport byte format

The canonical `Schema.Input` encoding (`schemaTransportVersion` 3; the bytes are those of version 2) is the one
format that `Schema.encodeBytes` and `Schema.decodeBytes`, the generated `encodeInput`, and the tea-ui `Snapshot.lm`
façade share. In memory a record is an ordered `List(Schema.InputField)`, where
`Schema.InputField = {key: String, value: Schema.Input}`, so entry order and duplicate keys survive the codec (the
wire layout is unchanged). Every integer is little-endian; a "text" is a u32 byte length and then UTF-8; a Float is
a finite IEEE-754 binary64 including signed zero.

| Tag | Meaning | Payload |
| --- | --- | --- |
| 1 | Bool | one byte, 0 or 1 |
| 2 | String | text |
| 3 | Integer | text, canonical decimal |
| 4 | Float | 8 bytes, IEEE-754 binary64 (never non-finite) |
| 5 | Record | u32 entry count, then (key text, value) pairs in schema order |
| 6 | Enum | the case name as text |
| 7 | None | none |
| 8 | Some | one value |
| 9 | List | u32 element count, then the values |
| 10 | Case | the case name as text, u32 payload count, then the payload values |

The version is not in the byte stream: it only feeds the schema fingerprint. Version 2 added tags 9 and 10
and nothing else, so every version-1 snapshot still decodes; the bump makes generated artifacts and bundle caches
rebuild. `Schema.decodeBytes` and `Schema.encodeBytes` enforce bounded input (1 MiB, nesting depth 64, and 1,048,576 record
entries, list elements or case payload values; a list's length does not count towards depth), with the writer
checking the limits before allocating its output vector; the generated `encodeInput` enforces the same byte and
depth bounds. Failures are structured errors, not traps: `transport-truncated`, `transport-trailing`,
`transport-tag` (expected "1 through 10"), `transport-depth`, `transport-malformed` and `transport-too-large`.

## Passing values by reference on TypeScript (ABI 3)

Plan: [platform values by reference](done/platform-retained-value-bindings.md); results and measurements in the
[stage 6 note](done/platform-retained-value-bindings-stage6.md). Runnable examples:
[`tea-ui`](../examples/platforms/tea-ui/Readme.md) (a UI loop) and
[`retained-values`](../examples/platforms/retained-values/Readme.md) (no UI, no schema, a hosted callback).

ABI 1 and 2 convert every compound value at every crossing. On the two TypeScript profiles an adapter can instead
select **ABI 3**, which passes the program's actual runtime values, unchanged, in both directions:

```json
"adapters": {
    "ts-browser": { "abiVersion": 3 }
}
```

Its `product` defaults to `embedded` on a browser profile, so the adapter states only the ABI.

Only the version changes; the platform's Laminar declarations (`entry.lm`, the driver, the hosted signatures) are
the same ones an ABI 1 adapter uses. Every supported compound type in the interface follows the one rule, nested
models, messages, views and error payloads included. There is no per-type opt-in, no `Handle<T>`, no `Retained(t)`
type, no language syntax and no session primitive.

### What the host gets

- **The real value.** A record is the program's nominal box `{tag, items: [fields]}`, a union case `{tag, items}`
  (`items` empty without values), `Option` the same, a tuple a JS array, a `List` a chain of `{tag: 'cons', items:
  [head, tail]}` / `{tag: 'nil'}` cells, a `Vector` the runtime's `Vector` (read `items`; it is not a copy), `Int` a
  JS number (a safe integer; a bigint under `// laminar: ints exact`), `U64` a bigint, `String` a JS string with no
  UTF-8 round trip. Passing one is the identity: an entry that returns what it was given returns the same object
  (optimized builds; the unoptimized program keeps the copies the source's `dup`s ask for).
- **Generated declarations** (`laminar_generated/bindings.ts`, which imports nothing, so a host, the program and the
  types can never form an initialization cycle). Every type is `readonly` and described by its actual layout, so a
  host reads and narrows it directly and `tsc` checks the access: `step.status`, `model.items[0].nextId`,
  `if (node.tag === 'Column') ... node.items[0]`. Distinct nominals stay distinct types even when their layout is
  the same. A declared opaque type is only `LmOpaque<"Name">`: it is carried and passed back, never inspected, and no
  field, constructor or `values.host` entry is published for it. An opaque type may contain functions: the host
  carries it without looking inside, and functions put into it and taken back out work.
- **Optional helpers**, never required: `Name.of` / `Name.fields` for a record, `Name.Case(...)` constructors and
  `Name__is.Case` guards for a union, `LmList.nil/cons/isNil/isCons/iterate/toArray/fromArray` (a list is never turned
  into an array unless you ask), and `values.vector`. A name is the type's source name; two instantiations of one
  generic nominal (`Option(Int)`, `Option(String)`) or equal names in two modules get `<Name>_<fingerprint prefix>`
  spellings, deterministic but not pretty.
- **Explicit materialization**, on request only: `values.host.<Type>.toHost(value)` copies a value into plain host
  data (nominal records as their fields, nullary cases without `items`, lists and vectors as arrays, bytes as
  `Uint8Array`) and `fromHost(plain)` builds the program's value back, validating structure and scalar kinds with an
  `invalid-value` trap that carries a path. Both walk the whole value (O(size)), cap nesting at 1000 nominal values
  (which also stops a cyclic host object) and are neither persistence nor schema validation. For bytes,
  `values.copyToUint8Array` and `copyFromUint8Array` copy. No call and no field read invokes any of them. Use one
  only when the host genuinely wants a different shape (a JSON command, a trace, an external file); direct reading
  does not need it.

### Layout coupling

Because the declarations describe the real runtime layout, **the layout is part of the generated host interface**.
A change to the program, or to the compiler's representation, can change what the host must read: regenerate and
re-typecheck the program and the host together (the assembler does this for a platform build). Nothing promises that
two independently built artifacts agree on layout, or that equal values have one canonical identity. The helpers
above insulate a host from the details where that matters, and `toHost`/`fromHost` give a layout-independent shape,
but direct inspection of transparent values is supported, not an escape hatch. Generated declarations name a nominal
type's identity in its `tag` string, and that string currently contains the source path of the declaring module (a
URL-encoded absolute path), so the same program built in two checkouts generates different bindings text; hosts
should read `Model.fields`, a constructor or a guard rather than spell the tag, as tea-ui does. A path-independent
tag in the declarations is a follow-up.

### The trusted-host contract

The compiler generates the right operations and preserves Laminar's behavior; it does not police foreign code.
Nothing below is checked at run time, and casts bypass the declarations just as other foreign code bypasses an FFI
contract:

- A shared (plain) value is a readonly view. Keep it, reuse it, hand it back as often as needed, never mutate it.
- Obey the signature's modes. The host never infers ownership from the TypeScript shape.
- Cleanup the language requires (a resource release, a scoped lens's finish) is the host's job to trigger; garbage
  collection does not run it. Nothing here uses `FinalizationRegistry`.
- There is no handle table, no `retain`/`release`, no generation counter and no shutdown scan. A JS reference is a GC
  root: drop it when you are done. Old messages and views stay valid for as long as they are referenced; nothing
  invalidates them when a new frame arrives.
- A fatal host exception, a trap and an undeclared failure keep today's behavior: no snapshot, rollback or new
  poisoning. The entry guard still resets and the next entry runs.
- The entry overlap guard is kept: a hosted operation that calls back into an entry of the same instance gets a
  `LifecycleError`. A direct call to a function value skips that guard; see Functions below.

### One program, built once: `createProgram`

The program module exports the factory, `LifecycleError`, the runtime classes and `hot`, which is `undefined` in a build
(`LmHot` in the bindings says what a dev server puts there). Importing it runs nothing.

```ts
import { createProgram } from './laminar_generated/program.js';
import type { LmHostOperations } from './laminar_generated/bindings.js'; // a type, never the program

// `Host.note :: (Reading) ={!Observe}> Int`: the argument is the program's own Reading, read in place.
const operations: LmHostOperations = { note: (reading) => reading.items[0].seq * 10 };
const program = createProgram(operations);
let state = program.platformStart().state;       // the actual State value, never looked into
const step = program.platformStep(state, 3);     // read one field of the result directly
console.log(step.summary, step.acked);
state = step.state;                              // handed back unchanged on the next entry
```

`createProgram(hostOperations)` allocates one runtime, one set of definition closures, one entry guard and one
`values` for that instance, and reads each hosted operation once (a snapshot of the object, bound with `this`; a
missing operation fails at creation, not at the first call). Two instances of one imported module are independent:
each has its own operations and guard, and no module-cache busting is needed. Plain data is not tied to an instance,
so either program takes the very object; closures, resources and borrowed places are bound to their runtime and must
stay with the instance that made them; a function made by the instance follows the same rule and the host may
keep it for as long as the instance lives. An ABI 3 adapter has no operations module (the default applies to ABI 1 and 2 only; a file that is
named is still staged and typechecked, never imported by the program); `LmHostOperations` types the object the
authored host entry supplies. If an operation needs the instance's `values` (for example to build a vector), it reads
them lazily from the instance at call time, so there is still no program/host import cycle.

### Hot swap under `laminar dev`

[`laminar dev`](hot-reload.md#browser-pages-laminar-dev) builds each change of an ABI 3 program as a complete
*generation* and points the page at the newest one. The generated program module exports `hot`, which is
`undefined` in a product. A host that does nothing keeps working, and a host that wants swaps writes
`hot?.`. The type is `LmHot`, which the generated `bindings.ts` declares:

```ts
export interface LmHot {
    onSwap(listener: () => void): () => void;
    preserve(save: () => string | undefined): void;
    readonly restored: string | undefined;
}
```

tea-ui's browser host uses all three in `mount` (`host/ts-browser/dom.ts`):

```ts
app.startFrom(hot?.restored);
paint();
// Only the mounted app's model is kept; after the returned function runs, nothing is.
hot?.preserve(() => (live ? app.savedText() : undefined));
// A repaint replaces every element, so every action on the screen is the new view's own.
const unsubscribe = hot?.onSwap(() => {
    app.refresh();
    paint();
});
```

- **A swap** keeps the host's values, which mean the same to the new build because the swap keys are equal.
  The host repaints from them in `onSwap`. Each call into the program runs the newest build, so a host that
  ignores `hot` still gets new code on its next call. A closure the program returned from an older build
  keeps that build's code until the program returns a new one.
- **A reload** happens when a listener throws, or when a build fails to load or start. Before any reload that
  the dev client makes, `preserve`'s `save` runs, and its text is `restored` on the next page. A `save` that
  throws is reported, and the reload goes ahead without it.
- **ABI 1 and 2** programs have no generations, so every build reloads the page.
- **What is served.** `laminar dev` serves the host's TypeScript modules (types removed), the page, the assets
  the assembly declares, and the generated modules. Another file that a host imports, such as JSON or CSS, is
  not served. Declare it as an `assets` entry, or put its content in a module.
- **The host module mirror.** Each build writes `laminar_generated/` under the browser host module
  so that `tsc` and editors resolve the host's imports. `laminar dev` writes the page facade to
  `program.ts`. `laminar build` writes the generated program there.

### Ownership and borrows

Ownership comes from the checked signature, in both directions (a host calling an entry, and a program calling a
hosted operation), and the generated declarations repeat the mode on each parameter.

| Signature | Host behavior |
| --- | --- |
| `(Pt) => Pt` shared | Pass and keep freely; the same object may come back |
| `(mut Bag) => Int` owned argument | The callee takes the very object and may mutate it. **Ownership transfers: do not use `bag` again** unless the call returns it. ABI 1/2 copied on entry; ABI 3 does not |
| `=> mut Bag` owned result | The host is its sole owner |
| `(mut ~Pt) => ()` borrowed argument | Lend a place, then end it. See below |
| `(mut ~Canvas)` borrowed resource | The bare `bigint` handle, call-scoped, exactly as under ABI 2 |
| a function type, as a parameter, result or nested in data | An ordinary typed JavaScript function; see Functions below |
| `own ~x` owned lens, `=> ~T` lens result, a read-only `~T` argument, open generics, dependency rows | Still rejected with a `boundary/*` code that names the alternative |
| a `linear`, throwing or open-effect-row function, or a function with a dependency row | Still rejected with `boundary/function-linear`, `boundary/function-throws`, `boundary/function-effects` or `boundary/unsupported-needs`; see Functions below |

A borrowed non-resource argument (`mut ~T`, `T` with equal read and write types and a replaceable place) is a
call-scoped place of storage. The host lends one with `values.borrow(value)`, which holds the very value (no copy),
and ends it with `values.finish(place)`, which returns the restored owner: the lent value, or the whole replacement
the callee wrote. The program writes straight into the lent object, so that object changes during the call. The owner
can still be a different value, when the callee replaces the whole value. So use the result of `finish`, not the
object you lent. A place can be lent again for any number of calls.

```laminar
nudge :: (mut ~Pt) => ()
fn nudge(mut ~p) { p.x = p.x + 10
 () }
```

```ts
const place = program.values.borrow(point);   // lend `point` as a `mut ~Pt`
program.nudge(place);                          // the callee reads and updates the place
const moved = program.values.finish(place);    // the restored owner; use this, not `point`
// values.move(place) instead takes the value out and leaves the place empty (do not finish it afterwards)
```

Because the program writes into the object, a host may lend a value, or pass it as an owned `mut` argument, only
when the host owns it and has not shared it. The declarations cannot enforce this, so the host must follow these rules:

- Lend only what the host built, or got as an owned `mut` result. A shared result, such as a plain `Pt` returned
  by an entry, is still the program's value, even when the host holds it. The program may hold parts of it
  elsewhere, for example in a view.
- A host that keeps an old value, for undo or to compare with a new one, must copy it first. After a lend and
  `finish`, the lent object holds the new value.
- Debug builds freeze shared values before the host gets them: a shared result, and a shared argument that the
  program hands to a hosted operation. A write to one throws a `TypeError` at once. Ordinary builds freeze
  nothing, so the same write changes the program's value without any error. A lent place is not frozen, since
  it can be storage the program still owns.

A hosted operation that takes `mut ~T` receives the program's lens as `LmBorrow<T>` and uses `peek()` and `replace(v)`.
It must not keep the place past the call or finish it: the program ends it, as for any call, so a scoped lens's
cleanup (a producer's closing action) runs after the host returns, on success and on a checked or fatal failure.
Call `finish` for a borrow on success and on failure alike, so the lender is restored. Checked errors keep today's
protocol: the host throws `new LaminarThrow({tag, items})` from a hosted operation and the payload reaches the
program's `catch` by reference. A hosted operation that declares checked cases and throws a case it did not declare
is an `invalid-value` trap (ABI 1 and 2 fall through to a plain `TypeError`). An exported wrapper that can throw is
`boundary/wrapper-throws`: program-level failures travel as ordinary result data (tea-ui's `Step.status`).

### Functions

A function crosses ABI 3 as itself: no handle, wrapper, token or registry. Its declared type is an ordinary
TypeScript function type over the runtime types above, and passing one costs nothing. Functions cross in both
directions and in any position: parameters, results, records, unions, lists, tuples, vectors and nested inside
other function types. A function the host supplies is trusted to match its Laminar type, as a hosted operation
is, and the host may keep a function for as long as the program instance lives. A view type holding its handlers
looks like this:

```laminar
type View(s) = [Text(String), Column(List(View(s))), Button(String, (mut ~s) ={![]}> ())]
```

```ts
const place = program.values.borrow(model);
handler(place);                              // the function held by the Button
model = program.values.finish(place);
```

Generated spellings: unit positions print as `null`; a `mut ~T` parameter prints as `LmBorrow<T>` (the
call-scoped borrow above); and a `once` function prints as `LmOnce<F>`, an alias of `F` that documents the
rule that it may be called at most once or dropped. Reusable and `once` functions cross; a debug build traps a
second call to a `once` closure. `linear` functions stay rejected with `boundary/function-linear`. `LmOnce<F>`
is emitted only when a boundary uses a `once` function, and boundaries without functions generate byte-identical
declarations. A declared opaque type may contain functions: the host carries it without looking inside, and
functions put into it and taken back out work.

As everywhere on ABI 3, nothing is checked at run time; the generated types and these rules state the contract:

- **Direct calls skip the entry guard.** Call a function either from inside a hosted operation or when no entry
  is running, and never start an entry from inside a function call. The guard still rejects a hosted operation
  that calls back into an entry of the same instance.
- **Functions in programs that wait cross when their own effects do not include `!Async`.** Such a function
  is called directly by the host; the call runs it to completion and traps with `LaminarTrap` code
  `unexpected-suspend` if it yields. A function type that names `!Async` is rejected with
  `boundary/async-function`. A JavaScript function supplied by the host is called through the call bridge and
  works the same: Laminar calls it with `yield*` through the runtime, which accepts a plain return.
- **Functions that can throw checked errors are rejected** with `boundary/function-throws`; return the failure
  as data.
- **Effect rows must be closed and visible.** A function parameter must state its effects (`={![]}>` for
  none); an open row (`={}>`) is rejected with `boundary/function-effects`. A returned function may leave
  effects to inference. A hosted operation receiving a function must declare that function's effects among its
  own, or it is rejected with `boundary/hidden-effects`. Dependency rows (`boundary/unsupported-needs`) and
  unresolved type variables (`boundary/unresolved-parameter`) are rejected as elsewhere at the boundary.
- **Only ABI 3 changes.** ABI 1 and 2 still reject a function type with `boundary/function-field` on
  every profile.

### Independent of schemas

Reference passing does not need a derived schema, a codec or a storage declaration. The `retained-values` example's
`State` is an ordinary record holding a list and its emitted product has no schema module at all
(`test/boundary/retained-values-closure.test.ts`). `tea-ui` derives schemas because it also offers save and load; that
is a feature of the example, not of the interface. Persistence stays explicit: `platformSave` returns a byte
`Vector`, which `values.copyToUint8Array` copies out for a file, and `platformLoad` takes bytes built with
`values.copyFromUint8Array`. The snapshot byte format and malformed-file behavior are unchanged.

### Availability and what stays out

ABI 3 is built in full for `ts-node` and `ts-browser`. `c-native`, `c-android` and `go-native` have it
[by their own rules](#passing-values-by-reference-on-c-and-go-abi-3);
[the plan](done/c-go-abi3-plan.md#what-is-not-done) lists what is missing. The direct Wasm profiles do not have it: selecting it fails with `abi-version`, naming the profile.
Also unchanged and still rejected: `Char`, owned lenses and escaping lens results (the
[return-borrow plan](done/return-borrow-annotations-plan.md) adds `borrows` clauses to the language but no
boundary support), `linear` functions and
functions that can throw checked errors or leave an open effect row (see [Functions](#functions) above),
unresolved generics and dependency rows, and a function whose effects include `!Async`
(`boundary/async-function`). Under ABI 1 and 2, `Option(t)` crosses on every profile as a nominal sum (see
[Option at the boundary](#option-at-the-boundary)).

### Migrating an ABI 1/2 TypeScript adapter

| | ABI 1 / 2 | ABI 3 |
| --- | --- | --- |
| Program module | static exports (`platformStep`, `setHost`, `disposalCount`) and a static import of the manifest's operations module | `createProgram(hostOperations)`; `setHost` and `disposalCount` are on the instance; no operations module |
| Host operations | functions exported by the operations module | an object typed `LmHostOperations`, imported as a type |
| Values | public structural objects (a nominal record unboxed, list and vector as arrays, tagged unions) built and validated at each crossing | the program's own values; build new ones with constructors (`Msg.Add('milk')`), `Name.of`, `LmList.fromArray`, `values.vector` or `fromHost` |
| Reading a list | an array | `LmList.iterate` / direct `cons` cells, or `toHost` |
| Copies and validation | deep copy and validation at each crossing; an owned argument was defensively copied | none: identity pass-through, owned arguments transfer; only `toHost`/`fromHost` validate |
| A bad argument | an `invalid-value` trap with a path before the program runs | not checked (trusted host) |
| Depth cap | 1000 levels at every crossing | none while passing; 1000 for `toHost`/`fromHost` |
| Tuples, opaque nominals, `Vector(t)` | tuples and opaque rejected; one `list` wire shape | tuples (JS arrays), opaque (carried) and `Vector(t)` (distinct from `List(t)`) accepted |
| Borrows | `~Resource` only | `~Resource` and call-scoped `~T` places |
| Fingerprints | generator version 7 | the same generator version plus `representation`, `ownedArguments` and the layout and helper API versions |

Steps: set `abiVersion: 3`; replace `import * as program` with `createProgram`; type the operations object as
`LmHostOperations` and drop the manifest's operations module; replace the code that read plain objects with direct
reads or helpers (or `toHost`); replace hand-built messages with constructors or `fromHost`; audit every owned
argument for use after the call. The tea-ui hosts (`platform/host/*/view.ts`, `vdom.ts`, `dom.ts`) are a worked
migration, and `git show 1eee99e:examples/platforms/tea-ui` is the same platform on ABI 1.

### What it costs

Measured on tea-ui's todo application (optimized, no tracing, same workloads, three arms; the full tables, spreads,
raw data and reproduction commands are in the [stage 6 note](done/platform-retained-value-bindings-stage6.md)): an
entry that only passes a model or a view takes about 5 ns whatever its size (the structural ABI took 87 us for a
1000-item model and 439 us for its view); the shipped step is 1.5 to 2 times faster; a full frame (step plus rendering)
is about 2 times faster, partly because the structural renderer also built JSON text for every message. A renderer
still pays for the nodes it visits, and explicit materialization of everything each frame costs about what the
structural ABI did. Persistence is unchanged and dominates a step by two orders of magnitude at 1000 items.

## Passing values by reference on C and Go (ABI 3)

`"abiVersion": 3` gives a C or Go host the same thing that it gives a TypeScript host: the program's own values,
unchanged, in both directions. The layouts of the structs are published in the generated `bindings.h`
or `bindings.go`, so the host reads and builds them directly. Nothing is converted, and nothing is checked. What
the host has to keep true instead, such as the reference counts on C, is in
**[What a native host must keep true](host-invariants.md)**. Read it before you write a host: a broken rule
usually corrupts memory without an error. [`game-2d`](#a-2d-game-platform-c-first) is a complete platform on C.

| | ABI 1 and 2 | ABI 3 |
| --- | --- | --- |
| Values | Copied and checked at each crossing | The program's own structs, by value |
| `mut ~T` on data | `boundary/lens` | A pointer to the host's variable, written in place |
| Functions, tuples, opaque types | Rejected | Cross, also inside data |
| `Option(t)` | Crosses as a nominal sum | Crosses, also inside data |
| Arguments of an entry on C | One struct, by pointer | Each by value, then the outcome |
| Outcome of an operation on C | Has a `status` and maybe an `owner` | Has neither: what the operation returns is its status |
| Memory on C | Release the outcome's `owner` | `T_share`, `T_dup` and `T_drop`, between `lm_begin` and `lm_end` or in an operation |
| Tags of a union | One-based, in the order of their names | The generated constants, such as `LM_Ui_View_State_Button`. Do not write the numbers |
| `"scheduler": true` on Go | Yes. A panic in a task ends the process | Yes. A panic in a task ends [the instance](host-invariants.md#tasks-on-go), and so do the tasks |
| `--hot-reload` | Yes | Yes. An edit that changes a layout that the host has [asks for a restart](hot-reload.md#hosts-that-hold-the-programs-values) |

### An example with functions

A platform whose application gives a view with a function in each button. The host shows the view, and presses
the last button by calling its function on the state that the host keeps. `platform.lm`:

```laminar
platform "local:clicker"
requires {
    type State
    init :: () ={![]}> mut State
    view :: (~State) ={!Ui.Read}> Ui.View(State)
}
exposes [Ui]
```

`Ui.lm`, with one operation that gives the program a function of the host's:

```laminar
type Ui = []
impl Ui {
    effect Read
    type View(s) = [Text(String), Button(String, (mut ~s) ={![]}> ()), Column(List(View(s)))]
    // A function of the host's, which adds the bonus.
    hosted bonus :: (Int) ={!Read}> (Int) ={![]}> Int
}
```

`entry.lm`:

```laminar
platformStart :: () ={![]}> mut State
fn platformStart() { init() }
// Lent, not given: what the view keeps of the state is then a copy.
platformView :: (mut ~State) ={!Ui.Read}> Ui.View(State)
fn platformView(mut ~state) { view(~state) }

()
```

`platform.json`:

```json
{
    "schemaVersion": 2,
    "id": "local:clicker",
    "modules": ["Ui"],
    "entries": ["platformStart", "platformView"],
    "linkImports": ["Ui"],
    "adapters": {
        "c-native": { "abiVersion": 3, "entryPolicy": "repeatable" },
        "go-native": { "abiVersion": 3, "entryPolicy": "repeatable" }
    }
}
```

An application, `apps/score.lm`:

```laminar
app { pf: platform "../platform" }

type State = {score: Int, log: List(String)}

init :: () ={![]}> mut State
fn init() { dup(State.{score: 0, log: []}) }

view :: (~State) ={!Ui.Read}> Ui.View(State)
fn view(~state) {
    let add = Ui.bonus(5)
    let seen = dup(~state.score)
    Column([
        Text("score ${seen}"),
        Button("add", fn (mut ~s) {
            s.score = dup(add(dup(~s.score)))
            s.log = ["was ${seen}", ...s.log]
            ()
        }),
    ])
}
```

**Lend the state to `view`, as here.** If the entry took a plain `State`, the view and its functions could hold
parts of the state itself, and then the host must not lend the state to a handler, which would write those parts too. With
`~State` the application has to `dup` what it keeps, so the state stays alone. The entry says `mut ~State`,
because an entry cannot take a read-only lens yet.

The C host, `host/c/main.c`:

```c
#include "./laminar_generated/bindings.h"
#include <stdio.h>
#include <stdlib.h>

static void must(lm_status status, const lm_failure *failure) {
    if (status == LM_STATUS_OK) return;
    fprintf(stderr, "%s: %s\n", failure->code, failure->message);
    exit(70);
}

/* A function of the host's: a call of it, and what it needs. */
static lm_status add(void *context, int64_t score, lm_Fn_Int_to_Int_outcome *out) {
    out->as.ok.value = score + *(int64_t *)context;
    return LM_STATUS_OK;
}

/* The operation `Ui.bonus`, which gives the program that function. */
static lm_status ui_bonus(void *context, int64_t by, lm_ui_bonus_outcome *out) {
    (void)context;
    int64_t *own = malloc(sizeof *own);
    if (own == NULL) {
        out->as.failure = (lm_failure){"allocation", "out of memory"};
        return LM_STATUS_FATAL;
    }
    *own = by;
    out->as.ok.value = lm_Fn_Int_to_Int_make(add, own, free);
    return LM_STATUS_OK;
}

/* Prints the view, and gives its last button, which the view still holds. */
static const lm_Fn_ref_State_to_Unit *show(const lm_Ui_View_State *view) {
    const lm_Fn_ref_State_to_Unit *found = NULL;
    lm_String text;
    switch (view->tag) {
    case LM_Ui_View_State_Text:
        text = view->as.Text;
        printf("%.*s\n", (int)lm_String_length(text), lm_String_bytes(text));
        break;
    case LM_Ui_View_State_Button:
        text = view->as.Button.item0;
        printf("[%.*s]\n", (int)lm_String_length(text), lm_String_bytes(text));
        found = &view->as.Button.item1;
        break;
    case LM_Ui_View_State_Column:
        for (lm_List_Ui_View_State rest = *view->as.Column; rest.tag == LM_List_Ui_View_State_cons;
             rest = rest.as.cons->item1) {
            const lm_Fn_ref_State_to_Unit *inner = show(&rest.as.cons->item0);
            if (inner != NULL) found = inner;
        }
        break;
    }
    return found;
}

int main(void) {
    lm_host host = {.ui_bonus = ui_bonus};
    lm_instance *instance;
    lm_failure failure;
    must(lm_create(&host, &instance, &failure), &failure);

    lm_platform_start_outcome started;
    must(platform_start(instance, &started), &started.as.failure);
    lm_State state = started.as.ok.value; /* `mut State`: alone, so it can be lent */

    for (int frame = 0; frame < 3; frame++) {
        lm_platform_view_outcome viewed;
        must(platform_view(instance, &state, &viewed), &viewed.as.failure);
        lm_Ui_View_State view = viewed.as.ok.value;

        const lm_Fn_ref_State_to_Unit *press = show(&view);
        if (press != NULL) {
            lm_Fn_ref_State_to_Unit_outcome pressed; /* the handler writes `state` where it is */
            must(lm_Fn_ref_State_to_Unit_call(instance, *press, &state, &pressed), &pressed.as.failure);
        }

        if (lm_begin(instance) != LM_STATUS_OK) abort(); /* only while an entry runs, or after a fault */
        lm_Ui_View_State_drop(view); /* and the functions in it */
        (void)lm_end(instance);
    }
    printf("ends with %lld\n", (long long)*lm_State_at_score(&state));
    return lm_destroy(instance) == LM_STATUS_OK ? 0 : 70; /* frees `state` too */
}
```

The Go host, `host/go/main.go`, in a module named `clicker`:

```go
package main

import (
	"fmt"
	"os"

	"clicker/laminar_generated/bindings"
)

type host struct{ instance *bindings.Instance }

// UiBonus is the operation `Ui.bonus`, which gives the program a function of the host's.
func (h *host) UiBonus(by int64) bindings.LmUiBonusOutcome {
	return bindings.LmUiBonusOutcome{Value: bindings.Fn_Int_to_Int_make(h.instance,
		func(score int64) bindings.Fn_Int_to_Int_outcome {
			return bindings.Fn_Int_to_Int_outcome{Value: score + by}
		})}
}

func must(failure *bindings.Fatal) {
	if failure != nil {
		fmt.Fprintf(os.Stderr, "%s: %s\n", failure.Code, failure.Message)
		os.Exit(70)
	}
}

// show prints the view, and gives its last button.
func show(view *bindings.Ui_View_State) (press *bindings.Fn_ref_State_to_Unit) {
	switch view.Tag {
	case bindings.Ui_View_State_Text:
		fmt.Println(view.Text)
	case bindings.Ui_View_State_Button:
		fmt.Printf("[%s]\n", view.Button.Item0)
		press = &view.Button.Item1
	case bindings.Ui_View_State_Column:
		for rest := *view.Column; rest.Tag == bindings.List_Ui_View_State_cons; rest = rest.Cons.Item1 {
			if inner := show(&rest.Cons.Item0); inner != nil {
				press = inner
			}
		}
	}
	return press
}

func main() {
	h := &host{}
	instance, failure := bindings.New(h)
	must(failure)
	h.instance = instance

	started := instance.PlatformStart()
	must(started.Failure)
	state := started.Value // `mut State`: alone, so it can be lent

	for frame := 0; frame < 3; frame++ {
		viewed := instance.PlatformView(&state)
		must(viewed.Failure)
		if press := show(&viewed.Value); press != nil {
			// The handler writes `state` where it is.
			must(bindings.Fn_ref_State_to_Unit_call(instance, *press, &state).Failure)
		}
	}
	fmt.Println("ends with", *bindings.State_at_score(&state))
	must(instance.Destroy())
}
```

Both print `score 0`, `score 5` and `score 10`, each with an `[add]` below it, and then `ends with 15`.

- **Names** come from the types: `(mut ~State) ={![]}> ()` is `lm_Fn_ref_State_to_Unit` on C and
  `bindings.Fn_ref_State_to_Unit` on Go. The host can write `State` because the contract makes every application
  declare a type of that name. A type that the contract does not name, such as one inside `State`, is the application's
  own business: reach it with `__typeof__` on C, as `game-2d` does with its state.
- **The function stays in the view.** A call of an ordinary function leaves the host its hold, so dropping the view ends
  it. To keep a function for longer, `T_share` it before the drop and `T_drop` it later. A `once` function is used up by its call.
- **When a call is allowed:** between entries, in a hosted operation, and in a function of the host's that the
  program called. An entry can be called only between entries. With a scheduler on Go, a function can be called at any time.
- **A fault in a handler** comes back from the call as `LM_STATUS_FATAL` or `StatusFatal`, and the instance has failed. After
  that only destroy it, and do not read the state that was lent.
- **Tasks** call a Go host at the same time if the adapter says `"scheduler": true`. A value that crosses without `mut`
  is then shared for good, because a task may keep it: read it, and write a `T_dup` of it. See [the rules](host-invariants.md#tasks-on-go).
- **Effects** are checked as on TypeScript: a function type states its effects, and `linear` functions, and those that
  throw or name `!Async`, are [rejected](#functions).

## Distributing a platform or library

Stage 8 ([`cli/distribution`](../cli/distribution), [`cli/dist.ts`](../cli/dist.ts), tested by
`test/platforms/phase6-distribution.test.ts`) adds pinned remote packages without changing the semantic
platform contract. It is **caller-side tooling**: the compiler core still never opens a file or a socket
(the test walks the import closure of the core and fails on any filesystem, network or process import). The
only `src/` change is an optional `moduleHost` field on `prepareProject`'s request, so a caller can hand the
existing loader a module host it built.

### The pieces

| File | Written by | Role |
| --- | --- | --- |
| `laminar-package.json` at the bundle root | the package author | `schemaVersion`, `id`, exact `version`, `kind` (`platform` or `library`), optional `platform` (a library pins the platform id it was written for), `dependencies` (alias to `{id, version}`; libraries only) |
| `<name>.lmb` | `dist.ts pack <dir> -o <file>` | the bundle: a canonical archive of the directory |
| `laminar.json` beside the application | the application author | the platform and the direct dependencies as `id`/`version`, and `sources` (`id@version` to an http(s) URL or a path relative to the file) |
| `laminar.lock.json` | `dist.ts lock` | for every package: id, version, kind, **hash**, source, platform pin and the **hash each alias resolves to**; the application's own aliases and the platform's hash |
| `laminar_modules/` | `dist.ts install` | `platform/` (fixed path, so the application header never changes) and `store/<sha256>/` for libraries |

The archive is `laminar-bundle 1`, then `file <size> <path>` entries followed by the raw bytes, sorted by the
UTF-8 bytes of the path, then `end`. No timestamps, modes or owners are recorded, so a directory packs to one
byte string and the SHA-256 of those bytes (`sha256:` plus 64 hex digits) is the package's identity. The reader
refuses anything that is not the exact encoding of its own contents (unsorted or duplicate entries, a size with
a leading zero, trailing bytes), unsafe paths (absolute, `..`, backslash, colon, control characters),
case-colliding paths, a name that is both a file and a directory, and archives over the entry and size limits.

```text
bun cli/dist.ts pack <directory> -o <bundle.lmb>     # prints the hash
bun cli/dist.ts lock    [project] [--cache-dir D]    # laminar.json  -> laminar.lock.json
bun cli/dist.ts install [project] [--cache-dir D] [--offline]
bun cli/dist.ts verify  [project]                    # installed trees still match the lock
bun cli/laminar.ts check|run|build|test app.lm       # mounts the lock when laminar.lock.json sits beside app.lm
```

`project` is the application's directory. The application selects the platform with the fixed header
`app { pf: platform "./laminar_modules/platform" }` and imports a library as `import deps/<alias>/<Module>`,
where `<alias>` is an alias the importing package declares: the application's aliases come from the lockfile,
a library's from its own manifest. Nothing else reaches an installed package (not by path, not through another
package's directory), and a platform bundle must be self-contained. A composite (a contract with a `uses` header) is refused when it is
packed and when a bundle is opened, with `distribution/composite-platform`.

### What is checked, in this order

1. Bytes arrive from the blob cache (`--cache-dir`, default `~/.cache/laminar/bundles`, entries named by hash
   and re-hashed when read) or from the lock's `source`.
2. The **hash of the raw bytes** is compared with the lockfile. A mismatch (`distribution/hash-mismatch`)
   stops there: nothing is parsed, cached, extracted or checked, wherever the changed byte is, and a valid
   archive of different content is refused as well.
3. The archive is unpacked strictly (`distribution/bad-archive`).
4. The package manifest must agree with the lock entry: id, version, kind, the dependency edges and the platform
   pin (`distribution/lock-stale`, `manifest-mismatch`); a platform bundle's `platform.json` must declare the
   manifest's id (`id-mismatch`).
5. A fresh directory replaces the old one, and anything under `laminar_modules` the lock no longer lists is
   removed. Before every build the commands re-hash each installed directory (`installed-tampered`), so an edited
   tree is an error instead of a different build.

A lock that does not describe a closed, acyclic graph, or a missing lockfile, is refused (`bad-lockfile`,
`dependency-cycle`, `missing-lock`). `--offline` never touches the network and names a package missing from the
cache (`offline-miss`), so a machine with only the lockfile and a copy of the cache rebuilds the same artifact.

### Identity and build keys

- **Platform sources** keep `package/<platform id>/<path>` as their source id, as before: the declared id, not
  the extraction path.
- **Library sources** get `bundle/<package id>@sha256:<hash>/<path in the bundle>`. The same hash is the same
  source id, so a nominal type declared in a shared dependency is one type however many libraries reached it; a
  different hash is a different id, hence a different type.
- **Application sources** get `app:<path below the application directory>`. This is the part that was
  path-dependent (plan stage 0, V12): a source id embeds the file's real path, and the id is part of every
  definition identity, so the same sources in two directories produced different ABI and lowering fingerprints
  and a different declaration order in generated C. The caller sets the id (`lockedRequest`); a project without
  a lockfile keeps the old ids, and its keys still depend on where the checkout is (tested, so that the day this
  becomes the default the test says so).
- `withDistribution` adds one `distribution` fingerprint (id, version and hash of the platform and every
  library) to the build-key inputs, in addition to the content-based `platform-package` and `platform-schema`
  fingerprints. Two project directories, two cache locations and two machines give identical ABI and lowering
  fingerprints, identical emitted files and an assembly-cache hit.

### Diamonds and platform pins

Two libraries that need the same package at the same version share one hash, one set of source ids and one
type. If they need different versions the lock keeps both. A checker error that follows (a value from one used
as the other reads as "expected `Token`, found `Token`") is annotated by `explainDiagnostics` with the package,
each hash and version, and which package requires it; the lock also exposes `splits`. Fix it by aligning the
versions in `laminar.json`.

A library may set `"platform": "<platform id>"` in its manifest. Locking or installing under a different
platform fails with `distribution/platform-mismatch`, naming both identities, which closes the gap recorded in
stage 2 (R6: a source library is otherwise re-checked against whatever platform is selected).

### Trust and limits

A hash pins bytes, not trustworthiness: a platform bundle carries host sources (C, Go, TypeScript) that are
compiled and run, so locking one is trusting its adapters as much as before (decision 3's trust model is
unchanged). There is no registry, version-range resolution, signature or transparency log, no per-platform
lockfile, and no `https` certificate policy beyond what the runtime's `fetch` does; a redirect is harmless
because the hash decides. Host sources shared between packages still have to be copied into each bundle.

## The extensibility gate

The claim "a platform author adds a host operation with declarations and host edits only" is tested by
`test/platforms/phase6-extensibility.test.ts`, run in CI by the `platform-extensibility` job.

1. **Shape.** Each step is a complete platform package (`step0` to `step3`), so the diff between
   steps is what an author edited. The test asserts steps 1 and 2 edit only declarations, the
   manifest and the three host files, and that every adapter changed.
2. **Parity.** Each step builds and agrees on C, Go and ts-node, including the new operation, a
   checked error, a Unicode string and exit statuses. Step 3 (a payload union) is accepted and runs
   on all three adapters: each host builds `Found("héllo ✓")` and `Missing()` with the generated constructors and
   inspects the same two values.

The same method gates the extensibility proof for `sqlite` (a new operation after the platform
exists): `Db.busyTimeout` is one `hosted` line in `Db.lm` and one function in each of the two
adapters (C and ts-node). The manifest does not change, and the test asserts exactly those three
files change before building and running the result.

## Blocking input, files and random numbers: `demo-io`

`examples/platforms/demo-io` is a teaching platform for programs that read stdin, write files and draw
random numbers (it replaces the ambient `getInput`, `waitKey`, `print`, `write`, `readBytes`,
`writeFile`, `writeBytes` and `random`). It is a complete example of three things authors ask about:

- **Blocking input is an ordinary hosted operation.** It need not be `!Async` unless other
  tasks should run meanwhile. `Console.getInput` and `Console.waitKey` are plain `hosted` declarations whose adapters block
  (`getchar`, a Go `bufio.Reader`, `fs.readSync`). The cost is that a blocked read stalls the whole
  process, which is fine for a console demo and wrong for anything with tasks. Its `waitKey` therefore
  ignores its timeout on every adapter.
- **One error case name per function.** `Console.Error` and `File.Error` both want an `IoError`, but a
  function's error list may not contain the same case twice (`duplicate-case`). `File` reuses
  `Console.Error` for I/O failures and declares only its own `InvalidByte`; the driver lists each error
  type once.
- **`Vector(U8)` and `Vector(Int)` cross differently on ts-node.** A plain `Vector(U8)` (`readBytes`,
  `writeBytes`) is the generated runtime's `Vector<number>` (import it from `./laminar_generated/program.js`
  and read `.items`), while `Vector(Int)` (`writeFile`) is an ordinary `number[]` (see
  [Lists and vectors](#lists-and-vectors-at-the-boundary)). A host that returns a `Uint8Array` for
  `readBytes` fails inside the first operation that touches it.

In ordinary Laminar a hosted result is a shared value: `let mut bytes = dup(File.readBytes(path))`
before borrowing it with `~`, and pass `dup(~bytes)` to `File.writeBytes`.

`test/platforms/demo-io.test.ts` is the conformance test: scripted stdin through `getInput` twice and
`waitKey` once, a file round trip, a seeded `Random.below` sequence checked against a reference
xorshift32, and the three checked errors' exit codes, on C, Go and ts-node.

## A text-game platform: frames, keys and a host clock

[`examples/platforms/text-game`](../examples/platforms/text-game/Readme.md) (`local:text-game`) runs a
state machine on a host-owned clock. It is the counterpoint to `demo-io`: instead of blocking
operations the application calls in sequence, the platform owns a loop and the host owns the timer.
The application supplies the contract and nothing else:

```lm
platform "local:text-game"
requires {
    type State
    fps :: U32
    init :: () ={Random.Error, !Random.Draw}> State
    step :: (State) ={Random.Error, !Random.Draw}> State
    onKey :: (State, String) ={Random.Error, !Random.Draw}> State
    display :: (State) ={Random.Error, !Random.Draw}> String
    done :: (State) ={Random.Error, !Random.Draw}> Bool
}
exposes [Random]
```

`Screen.show` and `Input.wait` are private hosted modules (the manifest's `linkImports` supplies
them to the linked entry; the application never imports them). `Random.lm` is public: an
application writes `import pf.Random` and calls `Random.below(n)`, the same hosted operation as in
`demo-io`, with its own xorshift32 stream seeded from `LAMINAR_SEED` or the clock. The contract
allows every application function to draw from it (`!Random.Draw`) and carry its checked
`InvalidRandomBound` error; an app whose function uses fewer effects or throws fewer errors than
`requires` lists (including one that never draws) stays compatible. `entry.lm` catches the
remaining error with a wildcard arm — not every app imports `Random` — and returns exit status
`64`, so an out-of-range bound ends the run instead of escaping the entry. Two design points are
worth stealing:

- **`done` exists because every contract function returns `State`.** Without it a game has no way to
  end: the loop checks `done` after each rendered frame, so the final frame is the done state, then
  the entry returns `0`. A platform whose application functions do not all return the state may not
  need it.
- **`fps` is a value requirement, re-read every frame.** The loop reads the application's `fps` on
  every iteration, which is what makes a same-type hot edit take effect on the next frame. The
  application (like any with a constant) must annotate it (`fps :: U32` above
  `const fps = 8`): unannotated, the literal
  infers `Int`, and the check fails at the entry's `Input.wait(fps)` call with a `must be U32, but
  it is Int` diagnostic. The host takes the frame *rate*, not a duration, and computes the period
  itself (`fps == 0` means "until a key"; otherwise `max(1, round(1000 / fps))` ms), because
  integer division is a checked failure in Laminar and keeping the formula in host code keeps the
  driver pure.

### Native backends

The package also ships two compiled executable adapters beside `ts-node`: **Go** (`go-native`,
`host/go`, `--target go`) and **C** (`c-native`, `host/c`, `--target native`). Both are ABI 1
executables implementing the same three synchronous hosted operations — `Screen.show`/`Input.wait`/`Random.below` on
Go and `screen_show`/`input_wait`/`random_below` on C — with `platformRun` exported as `PlatformRun`/`platform_run`.
The frame loop remains in the linked `entry.lm`; the hosts own only stdout writes, the timed key
reader, and xorshift32. The seed rule is shared across adapters: an absent `LAMINAR_SEED` uses the
clock in milliseconds truncated to `uint32` (zero becomes `2463534242`); a present value accepts
only trimmed ASCII decimal digits modulo 2^32 (empty, invalid, or zero becomes `2463534242`).
Host stdout/read failures are fatal host errors (exit `70`) on every adapter; the only checked
errors are `Closed` and `InvalidRandomBound`. Hot reload stays reference/`ts-node` only, since a
compiled executable cannot swap the linked loop.

### The `frame` suspension

The application never sees the clock. `Input.wait(fps)` becomes a platform suspension
`{op: 'platform', kind: 'frame', payload: {milliseconds}}`; whoever owns the timer answers with a
`List(String)` — the key names received in that window, in arrival order. The CLI hot host answers
from the timed reader (`src/hot/cli.ts`); the playground view answers from its deadline timer and
key buffer (`examples/platforms/text-game/host/browser/view.tsx`). The reference engine's reply is
the runtime's tagged list (`list([...])` from `src/runtime-values.ts`); a compiled ts-node host returns an ordinary
`string[]`.

### The loop lives in the linked entry

`entry.lm` is appended to the application root when the platform has entries, and the loop is its body:
`waitForKeys` catches `Closed` (keeping the recursive `play` call in tail position), `press`
delivers each key through `onKey`, then `step` runs unless `fps == 0`, `display` is shown, and
`done` decides whether to continue. Because the loop is part of the application's own scope, every
iteration resolves `fps`, `step`, `onKey`, `display` and `done` **by name** through the live
definition table, so a same-type edit reaches a running game on its next frame while the suspended
frame keeps its locals. Passing those values as arguments to a separate `Driver.run` module would
capture them once: a resumed frame kept reading the old `display`/`fps`, and the hot edit never
reached the game (verified with the in-process hot session). That is why the package has no
`Driver.lm` and `exposes []`.

### The timed reader

On the CLI, `Input.wait` is served by a synchronous reader (`src/hot/timed-input.ts`): a
non-blocking fd (`/dev/tty` when stdin is a TTY, `/dev/stdin` for a pipe), polled and paced with
`Atomics.wait` in short slices until the deadline — or until the first key when `fps == 0`. Bytes
are decoded into the same browser key names the playground delivers (`KeyboardEvent.key` for named
keys, the character otherwise; an incomplete escape sequence is held across reads). For a TTY the
reader saves `stty -g` and sets `-icanon -echo -isig`, restoring the saved state on normal exit and
idempotently thereafter. `isig` cannot stay on: Node runs JavaScript signal handlers only when the
stack yields, and this loop never does, so Ctrl-C would be swallowed. The read loop therefore
handles the `0x03` byte synchronously (restore, then exit 130), and a small restorer child applies
the saved `stty` state after an external SIGTERM or `kill -INT`. End of input (a zero-byte read on
a pipe) raises the contract's `Closed`; the driver catches it and returns `0`. The reader is
POSIX-only; Windows is out of scope.

The Go and C hosts carry independent implementations of that same timed reader and decoder
against its behavioral specification (`src/hot/timed-input.ts`): nonblocking `/dev/tty` or
`/dev/stdin`, clearing only `ICANON|ECHO|ISIG` in the saved termios state and restoring it on
every exit path, the same CSI tables/control-byte drops/pending buffer/25 ms ESC grace, EOF as
`Closed`, Ctrl-C byte exit `130`, and external SIGINT/SIGTERM/SIGHUP restoring the terminal
before default termination. The C host returns its `List(String)` result in one outcome-owned
allocation; Go returns a plain `[]string`.

One runtime nuance: Node, which runs the compiled `ts-node` artifact, honours `O_NONBLOCK` on a
reopened pipe, so a piped `--target ts` run still advances frames on the clock. Bun's in-process
hot CLI does not always, so a piped `--hot-reload` run is event-driven, one frame per key. The
interactive game uses `/dev/tty`, where the flag applies in both runtimes, so this only affects
scripted pipes.

### Scripted play

`laminar run` forwards piped stdin to the application (a TTY run inherits the terminal), so from
the repository root:

```sh
printf 'xyz' | bun run laminar run examples/platforms/text-game/apps/smoke.lm --target ts
printf 'aawwwwdsswwddss' | bun run laminar run examples/platforms/text-game/apps/sobokan.lm --target ts
```

The same commands work with `--target go` and `--target native` (POSIX-only). A pipe is read to
EOF and delivered as one key batch for event-driven (`fps = 0`) apps: `press` applies every key
before one frame, so piped runs show the initial and final frames rather than one per move. Arrow
keys can be piped as ANSI escapes (`printf '\033[A'`). Tests and scripts that need captured
control can call `prepareProject` -> `buildArtifact` -> `runArtifact` with `stdin` and
`environment`; the package Readme documents the return and throw shapes.

### The duplication rule

Assembly compiles only the adapter directory, so the reader cannot be imported from `src/`: the
canonical module lives at `src/hot/timed-input.ts` and the adapter carries a byte-identical copy at
`examples/platforms/text-game/host/ts/timed-input.ts`. A test pins the two files identical, the way
the tea-ui hosts already do for shared host code — change one, change both, or the test fails.
The Go and C readers live in their own adapter directories and are not byte-compared; their parity
is pinned by the shared decode vectors and cross-adapter conformance tests.

Tests: `test/platforms/text-game.test.ts` is the conformance test (the contract checks the smoke and
snake apps, the three contract-error reports, the decoding table, piped runs that end through
`Closed`, a frame-pacing bound, and the two reader copies); `test/platforms/text-game-native.test.ts`
runs the same corpus on Go and C (toolchain-gated) plus cross-adapter byte equality, seed-rule
vectors, terminal cases and the C sanitized check; `test/platforms/text-game-browser.test.ts`
covers the browser host factories and scripted play; `test/hot-cli.test.ts` covers the CLI hot
session, including that a `display` or `fps` edit keeps the game's `State`.

## A 2D game platform (C first)

[`examples/platforms/game-2d`](../examples/platforms/game-2d/Readme.md) (`local:game-2d`) is a
small game platform: one fixed window, hosted shape draw calls, per-frame mouse, keyboard and
touch input, and a host-owned frame loop whose state is mutated in place through a lens. Its
native C adapters are `c-native` (desktop SDL2, declared through `pkgConfig`) and `c-android`
(Android SDL2, declared through `androidLibraries`), which share the same host core in
`host/common/` and the same ABI 3 boundary; the contract is library-neutral, so Go and browser
adapters can follow without changing applications. The plan is
[2D game platform](done/2d-game-platform.md) and [Android shell for game-2d on the C
backend](done/game-2d-android-c.md).

```lm
platform "local:game-2d"
requires {
    type State
    width :: U32
    height :: U32
    title :: String
    fps :: U32
    touch :: Input.TouchMode
    init :: () ={![]}> State
    step :: (mut ~State, Input) ={![]}> ()
    draw :: (~State) ={!Draw.Draw}> ()
    done :: (~State) ={![]}> Bool
}
exposes [Draw, Input, Driver]
```

`touch` is a required value requirement and one of three modes:

- `Input.TouchMode.Off` ignores touches (`apps/empty.lm`).
- `Input.TouchMode.Keys(List(String))` has the browser host draw one accessible `<button>` per
  listed key below the canvas. The list names only the keys the touch UI should show, not every
  key the game understands. A button press feeds the ordinary key lists, so the app's `step` does
  not change; physical and virtual keys are separate sources whose held keys are unioned, so
  releasing one never releases the other. The bar appears on coarse-pointer devices or after the
  first touch/pen contact, wraps on narrow screens, gives each button an accessible name and at
  least a 44 CSS-pixel target, captures its pointer, and releases on pointer up, cancel, lost
  capture, blur, a new operation or unmount. Two fingers on one button are tracked separately
  (`apps/pong.lm` uses `Input.TouchMode.Keys(["ArrowUp", "ArrowDown"])`).
- `Input.TouchMode.Native` sends raw touch contacts to the app and suppresses browser gestures
  and compatibility mouse events on the `touch-action: none` canvas. Only touch and pen pointers
  enter this path; the mouse keeps its existing fields. Each pointer is captured on down so a
  drag continues outside the canvas with logical-pixel coordinates, which may therefore be
  outside `0..width` or `0..height`. Pointer up releases that contact; pointer cancel, lost
  pointer capture, window blur, visibility loss and operation reset release every active contact
  so the next frame still reports the release in `touchesReleased` (`apps/asteroids.lm` uses this
  for a left-side steering drag and **THRUST** / **FIRE** regions).

- **Repeatable entries, host-owned loop.** The platform exports three wrappers:
  `platformConfig(): Driver.Config`, `platformStart(): (State, Bool)` and
  `platformStep(mut ~State, Input): Bool`, where the `Bool` is `done`. The
  adapter declares `"product": "executable"` with `"entryPolicy": "repeatable"`. The linked SDL2
  host supplies `main`, so `laminar run` can launch it from a temporary build directory. Frame 0
  calls `platformStart`; each later frame calls `platformStep` with the state and the new Input. The loop stops after rendering the frame in which
  `done` is true or `Input.quit` is set (exit 0; a fatal program status exits 70; a host init
  failure exits 1). This shape also works for browsers, where the
  page cannot block its main thread.
- **The state is the host's variable.** The adapter selects ABI 3, so the host keeps the program's own
  `State` struct and lends it to each `platformStep`, which writes it where it is. Nothing is copied, however
  large the state is. The host never names the application's type: it declares the variable with `__typeof__`.
  It builds each frame's `Input` with the generated constructors, between `lm_begin` and `lm_end`, and drops it
  after the call. Hot reload swaps edits that leave the fields of `State` as they are, and asks for a restart otherwise. See [what a native host must keep true](host-invariants.md).
- **`step` mutates through a lens; `draw` and `done` look through a read-only one.** `step :: (mut ~State, Input)` takes
  a borrowed lens and returns `()`, so an application changes fields in place (`state.leftY = ...`) without rebuilding the record each frame. `draw` and
  `done` take `~State`, so they read scalars as `state.field` and match on the rest in place.
  The driver lends the host's `~state` to all three and copies nothing. Applications use ordinary Laminar
  and annotate value requirements (`width :: U32` above `const width = 800`); an unannotated
  integer literal infers `Int`. Because the module and effect share a name, the contract spells the
  Draw effect `!Draw.Draw`.
- **Drawing is hosted draw calls, not a scene value.** `Draw` declares `type Color = {r, g, b, a}`,
  `effect Draw` and five hosted operations: `clear(Color)`, `rect(x, y, width, height, filled,
  color)`, `circle(x, y, radius, filled, color)`, `line(x1, y1, x2, y2, thickness, color)` and
  `triangle(x1, y1, x2, y2, x3, y3, filled, color)` (plus pure helpers `rgb`, `rgba` and named
  colors). Each call invokes the host immediately into the current frame's target, so call order
  is draw order. The host clears to opaque black before the entry and presents after it returns;
  there is no `present` op, canvas handle or per-frame scene value. The `Draw` effect confines
  calls to `draw`; `step` and `done` stay pure. Every adapter applies the same semantic rule:
  coordinates are logical pixels, origin top-left, +x right, +y down, fixed logical size; a
  non-finite coordinate or non-positive width, height, radius or thickness draws nothing; alpha
  blends over what is already on the target. This keeps headless logs and later cross-adapter
  transcripts comparable as draw calls rather than pixels. The C host renders rects with SDL
  draw/fill APIs, circles as a triangle fan or ring (segment count from radius), lines as geometry
  quads and triangles as geometry or three outline lines.
- **Input is one nominal record per frame.** Fields are `dt`, `time`, `width`, `height`, `mouseX`,
  `mouseY`, `mouseDown`, `mousePressed`, `mouseReleased`, `keysDown`, `keysPressed`,
  `keysReleased`, `touchesDown`, `touchesPressed`, `touchesReleased`, `wheel` and `quit`. Held
  state is `*Down`; `*Pressed`/`*Released` are the events received since the previous frame in
  arrival order (auto-repeat is a separate press). Key names follow browser `KeyboardEvent.key`
  spellings (named keys and the typed character, including `" "`); mouse buttons are `"left"`,
  `"right"` and `"middle"`. Focus loss clears held keys, buttons and touches. `Input` exposes list
  predicates `held`, `pressed`, `released`, `mouseHeld`, `buttonPressed` and `buttonReleased` (the
  mouse event helpers avoid the `mousePressed` and `mouseReleased` field names). Touch contacts
  are `Input.Touch = {id: Int, x: Float, y: Float}`: `id` is the host's pointer id and stays the
  same for one contact, while `x`/`y` are logical canvas pixels like the mouse coordinates and
  may lie outside `0..width` / `0..height` during a captured drag. `touchesDown` holds active
  contacts at their current positions; `touchesPressed` and `touchesReleased` hold the contacts
  whose press or release arrived since the previous frame. A released touch carries its last
  position, and a tap that starts and ends between two frames appears in both `touchesPressed`
  and `touchesReleased` while absent from `touchesDown`. The order of `touchesDown` is
  unspecified; find contacts by id with `Input.findTouch(touches, id)`,
  `Input.touchDown(input, id)`, `Input.touchPressed(input, id)` or
  `Input.touchReleased(input, id)`, which return `Option(Touch)`. Hosts without touch supply
  empty lists. An application reads a field as `input.dt`, or takes several with
  `let {dt, mouseY} = input`. `dt` is measured and 0 on frame 0; headless mode pins `dt = 1/fps` and `time = frame/fps`.
- **Declared native libraries ride on `pkgConfig` or `androidLibraries`.** The desktop `c-native`
  adapter includes `"pkgConfig": ["sdl2"]`; the assembler resolves module versions, cflags and libs
  through `pkg-config` at build time (emission never invokes it), converts `-I` include directories
  to `-isystem`, and folds module names and resolved versions into the toolchain fingerprint. The
  Android `c-android` adapter instead includes `"androidLibraries": ["sdl2"]`, which requires the
  prepared SDL2 Android root and links `libSDL2.so` per ABI through NDK clang and the Gradle
  template. Module/library names are validated, and each field is rejected on the other profile
  with `assembly/profile-fields`. See [Native libraries on C](#native-libraries-on-c) and
  [Android C hosts and packaging](#android-c-hosts-and-packaging-c-android).
- **Headless scripted mode is a host flag, not another adapter.** `--headless --script <file>`
  skips SDL entirely. Hosted draw operations append normalized entries to a per-frame log
  (`clear #rrggbb`, `rect x y w h filled #rrggbb`, `circle ...`, `line ...`, `triangle ...`; a
  skipped call logs `skip <op> ...`; three-decimal numbers, `1`/`0` filled, lowercase RGB with
  alpha omitted), and the host prints one line per presented frame: `frame <n> done=<0|1> |
  <entries>` with entries joined by `"; "`. The script has one whitespace-separated token line per
  frame after frame 0 (a blank line means no events): `keydown:<name>`, `keyup:<name>`,
  `mousedown:<button>`, `mouseup:<button>`, `mouse:<x>,<y>`, `wheel:<delta>`,
  `touchdown:<id>,<x>,<y>`, `touchmove:<id>,<x>,<y>`, `touchup:<id>`, `touchcancel:<id>`,
  `quit`. The same
  input-transition functions and draw helpers serve window and scripted modes, so both exercise
  the same hosted-operation path.
- **Android is a second shell over the same core.** `host/android/main.c` compiles as
  `libmain.so` exporting `SDL_main` for SDL's `SDLActivity`, uses a fullscreen nearest-scaled
  letterboxed viewport around the app's fixed logical size, and feeds SDL finger/key/mouse events
  into the shared input core. Touch modes behave as above (Native/Keys/Off); Android Back maps to
  the `Escape`/quit path, pause clears held input and resume resets the frame clock, and process
  death is a cold start from `init` (no state persistence). App identity and packaging come from
  optional `android.json`/`<app>.android.json` metadata; `build --target android` produces an
  `android-apk` by default or an `android-aab` release bundle. See
  [Android C hosts and packaging](#android-c-hosts-and-packaging-c-android) and the
  [game-2d Android section](../examples/platforms/game-2d/Readme.md#android).

Tests: [`test/platforms/game-2d.test.ts`](../test/platforms/game-2d.test.ts) covers contract
diagnostics (missing `done`, wrongly typed `draw` or `step`, unannotated `width`, missing `title`),
input delivery and held/pressed/released state, pong state mutations persisting through the `step`
lens across frames (keys and mouse), draw-call order and the skip rule (including non-finite
values), `done` and scripted `quit` exiting 0 on the rendered frame, a fatal trap application
exiting 70, and a window-mode smoke when a display exists. The build/run cases skip with a visible
`UNAVAILABLE` report when clang, pkg-config or SDL2 is missing; the contract diagnostics always
run. `test/platforms/game-2d-input.test.ts` and `test/platforms/game-2d-pointer.test.ts` are the
pure virtual-key and touch-pointer tests, and `test/platforms/game-2d-browser.test.ts` checks the
touch-emulated browser view and layout. `apps/pong.lm` is the virtual-key example (arrow keys or
a/d/w/s for the left paddle, the mouse for the right, first to 5) and uses
`Input.TouchMode.Keys(["ArrowUp", "ArrowDown"])`; `apps/asteroids.lm` uses `Input.TouchMode.Native`.
The Android side is covered by `test/platforms/c-android-profile.test.ts`,
`test/platforms/c-android-slice.test.ts` and `test/platforms/c-android-package.test.ts`:
toolchain-free profile/config/recipe and fake-tool staging cases always run, while real
APK/AAB/aapt2/apkanalyzer/bundletool/release-signing cases skip visibly with `UNAVAILABLE` when the
Android SDK, NDK, Gradle, Java, adb or prepared SDL2 is missing.

## Browser playground support

A platform package can also run inside the web playground. Its glue lives in the package at
`host/browser/`, next to the adapters in `host/<adapter>/`:

| File | Thread | Role |
| --- | --- | --- |
| `host/browser/host.ts` | worker | `browserHost: { engines?, createHost, entryCall? }` — the hosted operations of a run |
| `host/browser/state.ts` | worker | the React-free reducer, its state and event types (omit the file when the shared console reducer fits) |
| `host/browser/view.tsx` | main | `browserView: { label, ...reducer, View }` — the platform pane; may import shared UI from `web/` |

`host/browser` and `host/ts-browser` are different things. `host/browser` is imported directly by
the playground's in-process runners and has no generated imports. `host/ts-browser` is an
**assembly product**: the toolchain builds it from a generated program
(`import './laminar_generated/...'`). Nothing in `host/browser` may import React or touch the
DOM — the worker imports it — so `host.ts` and `state.ts` import only `src/` (`src/browser-platform.ts`
holds the contract: `BrowserPlatformContext`, `BrowserPlatformRun`, `BrowserPlatformHost`,
`BrowserPlatformReducer`, `hostedDefinitions`); only `view.tsx` is main-thread code.

The `ts-browser` host has one operations file, shared with the playground. `host/ts-browser/operations.ts`
holds the hosted operations as plain JavaScript values (image-draw's `canvases()` and
`imageDrawOperations(store, emit)`). It imports nothing, so it compiles inside the product's module tree
and bundles into the worker; `host/browser/host.ts` imports it by relative path, and no second copy exists.
The product binds that file through the generated `laminar_generated/host-adapter.ts`, which exports
`createHostOperations(operations)`: it wraps each plain-value operation for the program's own runtime values
(the `LmHostOperations` object; see [Passing values by reference](#passing-values-by-reference-on-typescript-abi-3)).
`host/ts-browser/host.ts` wraps the shared operations with `createHostOperations` and adds only the product's
sinks (the ambient canvas target, diagnostics and the balance check), and `index.ts` calls
`createProgram(hostOperations)` once per entry. The adapter is `abiVersion: 3` and has no
`assembly.operations` field: the program never imports an operations module, so the adapter's `module` and
`entry` are the only required assembly fields. `host/ts-browser/form.ts`, the form builder, is shared the same way:
`index.ts` (`formModel`) and the playground view import it.

A `ts-browser` assembly may also declare `"page"`, an `.html` file inside `module`, for example
`"assembly": { "module": "host/ts-browser", "entry": "index.ts", "page": "index.html" }`. `tsc` does not
emit HTML, so the build copies the staged page to `dist/<module>/<page>`, beside the compiled entry, and
records it in the artifact. The product then opens from any static server. `page` is rejected with
`assembly/unknown-field` on every other profile. A declared page that is not in `module` fails with
`assembly/ts-missing-module`, and a name without an `.html` extension fails with `assembly/page-extension`.
`laminar:default` declares a page that shows the program's output. `laminar dev` serves the same page, at the same
path, and swaps code under it; see [hot swap under `laminar dev`](#hot-swap-under-laminar-dev).

Because `module` is the only directory the assembly compiles and stages, every file a `ts-browser` host shares
with the playground must sit inside that directory, as `operations.ts` and `form.ts` do. A file outside it is
unreachable from the product.

`createHost(context)` receives a `BrowserPlatformContext` (`stdout`, `emit`, `suspend`,
`operations`, `snapshot`, `args`) and returns a `BrowserPlatformRun` whose `operations` is the single
record of hosted operations, keyed by each operation's Laminar qualified name (`Canvas.create`). Each
takes and returns plain JavaScript values (`Int` is a `number`, a record an object, a resource handle a
`bigint`) and throws a `LaminarThrow` of a declared case for a checked error. The worker does not call
these directly: `src/browser-host-adapter.ts` (`createBrowserHostAdapter(operations, { hosted, program })`)
binds the record once per run to the checked signatures and produces both engines' bindings: the
reference evaluator's `foreign` hooks and the compiled TypeScript backend's `hostOperations`, under the
adapter's symbols. A platform therefore writes each operation once and never sees either engine's
argument shape (a `WordValue` or a lens on the reference evaluator, a bare number in the compiled
runtime);
- `emit(event)` posts a structured-cloneable event that the reducer folds into pane state;
- `suspend(kind, payload)` pauses the run with a platform suspension the view answers with
  `send(token, value)` (demo-io's `input`/`key`, text-game's `frame`);
- `finishDocument(value, hasPlatform)` publishes the entry's exit status when the document finishes.

A platform that omits `state.ts` gets the shared `consolePlatformReducer` from
`src/browser-platform.ts`: stdout plus an `{ kind: 'exit', status }` event, with terminal input
semantics.

A host whose only adapter is `ts-browser` needs an `entryCall(args): string` returning a **Laminar
call expression** (image-draw returns `platformRunInput([:bytes:])`); it replaces the default
`${entries[0]}()` linked by `src/project-files.ts`. Editor checks and proposals call it with
`undefined`, so the call must then be valid and harmless (an empty configuration). A platform whose
document check needs its input encoded on the main thread gets its `derives schema` descriptors and
generated encoders in the document summary (`PlatformSchema = { name, descriptor, runtime }`): the
view evaluates `runtime` once and calls `encodeInput(pojo)` to validate a form value and produce
the canonical bytes it passes to `start(bytes)`, which become `context.args` and the `entryCall`
argument.

The playground's registries (`web/browser-platforms.generated.ts`,
`web/browser-platform-views.generated.tsx`) are **generated** by `bun run web:platforms`, which
scans every `examples/platforms/**/host/browser/host.ts`, reads the package's `platform.json` and
writes the two modules. The manifest is the only source of a platform id: no id is written by hand
in `web/`. To add a host, create `host/browser/host.ts` (plus `state.ts` and/or `view.tsx`) and run
`bun run web:platforms`; never hand-edit the generated files. `registerBrowserPlatform` remains for
tests.

One package-layout constraint: an application must have a package root separate from the platform's,
and app-local modules must live beside the app, outside the platform package (that is why the
runnable image-draw application is `examples/platforms/image-draw-panel/`, not
`image-draw/apps/`). The CLI's terminal host is separate from all of this and keeps its own
support list (design decision 11 of
[`docs/done/browser-platform-general.md`](done/browser-platform-general.md)).

## Hot reload of compiled programs

`run --hot-reload --target native` and `--target go` reload an edited program in the running
process (see [hot reload](hot-reload.md#compiled-programs)). A host needs no change for this: the
binary's control thread or goroutine publishes the new code, so a blocking host call keeps working.
Changing the host's own files, or a hosted operation's scheme, is not a swap. The CLI asks for a
restart, and without a terminal it keeps the running program. The same goes under ABI 3 for an edit that changes
[a layout that the host was compiled with](hot-reload.md#hosts-that-hold-the-programs-values).

## Adding the next operation (checklist)

1. Declare the operation and, if it touches the outside, an effect.
2. Add its module to `modules` in `platform.json` if the module is new. Otherwise touch nothing in the manifest.
3. Implement it in C, Go and ts-node under its derived name (`console_print`, `ConsolePrint`,
   `consolePrint`); read the generated bindings for the exact types.
4. Widen `requires` and the driver for new effects and checked errors.
5. Add an application and an expectation to the cross-adapter corpus; run the extensibility test.
6. If a signature is rejected by the boundary, restate it inside the wire subset or treat it as
   compiler work and plan that stage separately.
