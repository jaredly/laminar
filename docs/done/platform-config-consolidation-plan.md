# Plan: one platform configuration file (remove assembly TOML)

Status: implemented (2026-12-07).

A platform package currently splits its configuration across `platform.json` and `assembly.toml`.
This plan merges the build recipe into `platform.json`, removes the TOML format and its parser, and
fixes the duplication and indirection that the split caused. It follows
[platforms-plan.md](../plans/platforms-plan.md) phase 2 and the stage 4 notes in
[platform-effects-and-runtime-migration-plan.md](platform-effects-and-runtime-migration-plan.md);
the assembly schema itself comes from [host-bindings-and-artifacts-plan.md](host-bindings-and-artifacts-plan.md)
stage 3 and is documented in [../host-bindings-assembly.md](../host-bindings-assembly.md).

## Why the split exists, and why it should go

`assembly.toml` is the version-1 assembly manifest from the standalone host-bindings work. It
predates the platform concept: `validateAssemblyManifest` takes TOML text, and the boundary tests
feed it TOML. `platform.json` was added later and gained an `assembly` field pointing at the TOML,
because the stage 4 decision was "no second recipe language". The docs describe the TOML as
something that "may be extracted from a larger parent manifest", but that never happened.

The only production consumer is `src/platform-project.ts`; the only other reader is
`examples/platforms/portable-cli/prototype.ts` for the same example. There is no second platform, no
standalone author of assembly TOML, and the repo has no other `.toml` input. The separate format
only costs us:

1. **Two formats for one package.** JSON for the platform, TOML for its build, with a 338-line
   hand-written TOML reader (`src/boundary/assemble/toml.ts`) kept alive only for this.
2. **Duplicated file lists.** `adapters[].hostFiles` in the JSON and `sources` / `module` in the TOML
   name the same host files. Nothing checks that they agree.
3. **A bindings path that is not a file.** `bindings = "host/c/bindings.json"` is required by the
   schema, but the file does not exist: `prepareProject` generates it from the checked operation and
   entry IDs, rejects host files that try to supply it, and injects it. The author must name a
   path they can never create.
4. **Per-adapter data in three places.** The profile name appears as `targets.c-native` (TOML) and
   `profile` (JSON); `product` (JSON) and `output` (TOML) both describe the artifact kind, and
   `output` has exactly one legal value.
5. **A second source of truth for identity.** `platform.json` selects an adapter by profile, then
   a different file keyed by the same profile string supplies its build. Fingerprinting also needs
   a separate `assembly: manifest.text` entry.
6. **Stale framing in docs and comments** (`types.ts` mentions parsing TOML; the assembly doc
   describes the manifest as embeddable).

## Target shape

Each adapter owns its assembly declaration. There is no top-level `assembly` field, no
`schema_version`, no `targets.<profile>` table, no `hostFiles`, no `bindings`, no `output`.

```json
{
  "id": "local:portable-cli",
  "root": ".",
  "modules": ["Console", "Driver"],
  "entries": ["platformRun"],
  "link": { "imports": ["Driver"], "source": "entry.lm" },
  "adapters": [
    {
      "id": "local:portable-cli/c-native",
      "profile": "c-native",
      "abiVersion": 1,
      "operations": { "Console.line": "host_line" },
      "exports": { "platformRun": "app_run" },
      "product": "executable",
      "assembly": { "sources": ["host/c/main.c"] }
    },
    {
      "id": "local:portable-cli/go-native",
      "profile": "go-native",
      "abiVersion": 1,
      "operations": { "Console.line": "Line" },
      "exports": { "platformRun": "Run" },
      "product": "executable",
      "assembly": { "module": "host/go" }
    }
  ]
}
```

Field decisions:

- **`assembly` object fields** keep the existing semantics, in camelCase to match the rest of the
  JSON (`abiVersion`): C takes `sources` (required, non-empty), `sourceRoots`, `includeRoots`,
  `assets`; Go takes `module` (required) and `assets`. `assets` stays
  `[{ "source", "destination" }]`. The profile is the adapter's `profile`, so the
  "field belongs to the other profile" check becomes a check against the adapter's own profile.
- **`hostFiles` is removed.** The set of host bytes an assembly sees is derived from the
  assembly declaration: listed C sources, the complete trees under source/include roots, the Go
  module tree, and assets. These are the files the existing path policy already says are
  materialized and fingerprinted; the package loader reads them as immutable snapshots through
  that same policy (no symlinks, no non-regular files, no escapes from the package root). One list,
  nothing to disagree.
- **`bindings` is removed from the authored config.** The coordinator assigns the generated
  binding file a fixed path per profile and adds it to the inputs. The authored declaration cannot
  name it, so the "host files cannot supply the generated bindings" check reduces to the generic
  collision check on reserved generated paths. (Go already reserves `laminar_generated/`; reuse
  that reservation for both profiles so the path is outside any author-controlled tree.)
- **`output` is removed.** `product` (`executable` | `embedded`) is the one artifact-kind field.
  The assembler's internal output kind stays `executable`, the only assembled kind in version 1.
- **Versioning.** Add one top-level `"schemaVersion": 1` to `platform.json` rather than to the
  assembly section, and reject unknown versions in `loadPlatformConfig`.

## Implementation

Do this as one change; the pieces do not stand alone.

### 1. Validate assembly from data, not TOML text

- `src/boundary/types.ts`: replace `AssemblyInput.manifest?: { path, text }` with
  `declaration?: unknown` (the adapter's `assembly` value, unvalidated) plus the existing `root`,
  `profile` and `files`. Update the comments that mention parsing TOML.
- `src/boundary/assemble/manifest.ts`: rewrite `sections`, `cSection`, `goSection` and
  `validateAssemblyManifest` (rename to `validateAssemblyDeclaration`) to take an `unknown` value.
  Replace `TomlTable` / `TomlValue` with a small `JsonObject` / `JsonValue` type. Keep every
  existing diagnostic code and message except the TOML-specific ones
  (`assembly/invalid-manifest`, `assembly/unsupported-schema`, `assembly/missing-profile`, the
  top-level `targets` checks), which become unnecessary. Keep unknown-field, wrong-type,
  missing-field, path-policy, source-outside-root and profile-field diagnostics.
- Keep `defaultAssemblySection` for the no-declaration path; the validated section's shape
  (`ValidatedAssemblySection`) does not change, so emission, recipes and fingerprints downstream
  are untouched apart from the removed `bindings`/`output` fields noted below.
- `src/boundary/validate.ts:312`: call the renamed validator on `spec.assembly.declaration`.
- Make `bindings` on the validated section coordinator-supplied. For standalone
  `BoundarySpec` users (the fixture tests), accept it as an optional internal field on the
  section; for platform projects the coordinator sets it. Verify how much of emission/recipe code
  assumes it is always present before choosing between "optional field" and "separate input".

### 2. Wire platform projects to the new shape

- `src/platform.ts`: extend `PlatformAdapter` with `assembly: unknown`-typed-as-object (shape checked
  in step 1 once the profile is known), drop `hostFiles` and the top-level `assembly` string from
  `LocalPlatform` and `loadPlatformConfig`, add the `schemaVersion` check. Reject the removed
  fields (`hostFiles`, top-level `assembly`, adapter `output`) with a specific diagnostic so old
  packages get a clear migration message rather than a silent ignore.
- `src/platform-project.ts` (around lines 193–227): delete the `assembly.toml` read and the
  missing-manifest failure. Validate the selected adapter's `assembly`, derive the file list from
  the validated section, read those files through the shared path policy, append the generated
  bindings file at its fixed path, and set `prepared.spec.assembly`.
- Fingerprints: remove the `assembly: manifest.text` entry. Include the **canonical JSON** of the
  parsed config in `platform-package` rather than raw `config.text`, so formatting-only edits to
  `platform.json` do not invalidate the cache but any recipe change does. (The host file bytes are
  already fingerprinted by assembly itself.)
- JSON has no duplicate-key rejection and `JSON.parse` silently takes the last one. The TOML
  parser rejected duplicate keys. Decide whether to add a small duplicate-key check in
  `loadPlatformConfig` or accept the loss; recommended: add it, since a duplicated `sources` key
  silently changing the build is the kind of error this config should refuse.

### 3. Convert the example and its consumers

- `examples/platforms/portable-cli/platform.json`: move to the target shape above. Delete
  `assembly.toml`.
- `examples/platforms/portable-cli/prototype.ts` (line ~150): stop reading `assembly.toml`; read
  the adapter's `assembly` from `platform.json` (or share the platform loader) and use the derived
  file list instead of its hard-coded `paths` array.
- `examples/platforms/portable-cli/Readme.md` (lines ~40 and ~100) and
  `examples/platforms/hello-cli`: update the descriptions of `platform.json`.

### 4. Remove TOML handling

- Delete `src/boundary/assemble/toml.ts`.
- `src/boundary/index.ts`: drop the `parseToml`, `TomlParseResult`, `TomlTable`, `TomlValue`
  exports (lines ~120, ~173–175) and export the renamed validator.
- Grep for any remaining `toml`/`TOML` in `src/`, `docs/` and `test/` (`bunfig.toml` is
  unrelated and stays).

### 5. Tests

- `test/boundary/assemble.test.ts` (~29 references): replace `C_MANIFEST` / `GO_MANIFEST` strings
  and `{ path: 'assembly.toml', text }` with declaration objects. Delete tests that exist only for
  TOML syntax or schema-version/`targets` handling; convert the rest (unknown field, wrong type,
  profile-field, path policy, source outside root, asset destinations) to object inputs.
- `test/boundary/cache.test.ts`, `payloadless-errors.test.ts`, `contracts.test.ts` and its
  snapshot (`__snapshots__/contracts.test.ts.snap`, which embeds TOML): update inputs and regenerate
  the snapshot, reviewing the diff to confirm only the manifest representation changed.
- `test/platforms/stage4-commands.test.ts` (~line 268): it currently appends `# recipe note` to
  `assembly.toml` to prove recipe edits invalidate the cache. Change it to edit the adapter's
  `assembly` in `platform.json` (e.g. add a source or asset) and assert the cache key changes, and
  add a case that a whitespace-only `platform.json` edit does not.
- New cases: a package that still has `hostFiles`, a top-level `assembly` string or an adapter
  `output` fails with the migration diagnostic; an assembly declaring a file outside the package
  root or a symlink fails the path policy; duplicate keys are rejected (if added); a declaration
  whose fields belong to the other profile fails.
- Run targeted tests only (`test/boundary/`, `test/platforms/`); the full suite is slow.

### 6. Docs

- [../host-bindings-assembly.md](../host-bindings-assembly.md): replace "Assembly manifest (TOML,
  version 1)" with the adapter `assembly` object, remove the "extracted from a larger parent
  manifest" language and the TOML parsing section, and describe derived host files and the
  coordinator-generated bindings path.
- [../host-bindings-api.md](../host-bindings-api.md) (the `assembly` row of the fixture/production
  table): "Explicit TOML and declared file bytes" becomes the declaration object.
- [platform-effects-and-runtime-migration-plan.md](platform-effects-and-runtime-migration-plan.md)
  stage 4 notes and [platforms-plan.md](../plans/platforms-plan.md): add a note that the assembly lives in
  `platform.json`, superseding the "existing version-1 assembly TOML" description. Do not rewrite
  history in those plans.
- `docs/host-bindings-codegen.md` and the host-bindings plan: fix any TOML mentions found by the
  grep in step 4.

## Acceptance criteria

- `platform.json` is the only configuration file in `examples/platforms/portable-cli`; the repo
  contains no assembly TOML input and no TOML parser.
- `check`, `run`, `emit` and `build` for `hello-cli` behave as before for both `--target native`
  and `--target go`, including the 0/74/70 exit-status convention and the assembly cache.
- Host file names appear once in the example's configuration. Editing the assembly declaration
  changes the set of files read, with no second list to update.
- An author cannot name or supply the generated bindings file.
- Editing the recipe invalidates the build cache; reformatting `platform.json` does not.
- Packages using the removed fields fail with a diagnostic that says what to change.
- Existing assembly validation diagnostics (unknown field, wrong type, path policy, source outside
  root, profile-mismatched field) are preserved for the new input.

## Risks and open questions

- **Derived file enumeration.** The doc says source/include roots are complete trees; confirm the
  Go module root and C `sources` behave the same way in `inputs.ts` before dropping `hostFiles`.
  If the materializer needs an explicit file list, the loader must walk the declared trees under
  the same path policy before calling it.
- **Bindings path ownership.** Confirm that no recipe, fingerprint or snapshot depends on the
  authored binding path before making it coordinator-assigned. The artifact inventory may expose
  the old paths (`host/c/bindings.json`); if those are part of a documented layout, keep the same
  paths as the fixed defaults rather than inventing new ones.
- **Contract snapshots churn.** The boundary contract snapshots embed the TOML, so the diff will be
  large but mechanical.
- **Inline vs. sibling file for large recipes.** Per-adapter `assembly` objects stay small today
  (one or two fields). If a platform later needs many sources or assets, revisit a
  per-adapter `assemblyFile` pointing at JSON, not a return to a second format.
- **Branch hygiene.** The working tree has uncommitted changes in `src/boundary/`, docs and
  tests from the effects work. Implement this on top of those, or after they land, to avoid
  conflicts in `src/boundary/types.ts` and `validate.ts`.
