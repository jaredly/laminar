# Read-only lenses in hosted operations

Status: proposed. Follow-up to the [read-only lenses plan](../done/readonly-lenses-plan.md), which left
hosted operations out.

## Goal

A platform can declare a hosted operation that reads program storage without taking or copying it:

```laminar
type Sprites := {}
impl Sprites {
    type Sprite := {x: Float, y: Float, name: String}
    hosted draw :: (~Vector(Sprite)) ={!Draw}> ()
}

let mut sprites = load()
Sprites.draw(~sprites)      // no dup, and the signature says the host won't change it
sprites[0].x := 4.0         // still ours
```

This should work on every host profile (`c-native`, `go-native`, `wasm-direct-*`, `ts-node`, `ts-browser`),
every ABI version, and the playground's reference engine.

## Today

- `~T` is rejected with `boundary/lens`. `referenceBorrow` (`src/boundary/transfer.ts`) requires a replaceable
  lens, and a read-only lens is never replaceable.
- `mut ~T` works only on ABI 3 (TypeScript), where the host gets an `LmBorrow<T>`. On C, Go and Wasm the
  only option for data is to pass `T`, so a caller with `mut` storage must `dup` or give it up.
- A read-only resource borrow (`~Canvas`) already crosses as a bare handle. That does not change.

A throwaway patch that only relaxed the validator showed that **the validator can't be changed on its own**:

| Profile | Result with only the validator relaxed |
| --- | --- |
| TS, ABI 3 | Runs correctly for records, shared sources, unions, repeated views and function values, but the host is typed `LmBorrow<T>`, with a `replace` it must not call |
| TS, ABI 1 | Emits without error, but hands the host the internal `Lens` object instead of the value |
| C | `~Int` and `~String` emit without error, but the `~Int` program does not compile (`~String` was not compiled); records, lists and unions throw during emission |
| Go | Same emission results as C (the output was not compiled) |
| Wasm | Every case throws during emission (`wire i64 does not match concrete layout record`) |

## Design decisions

1. **The host receives a value, not a lens.** The generated host signature for `~T` has the same type as for
   `T`: a `const` view or scalar in C, a Go value, a decoded value from Wasm, and `T` in TypeScript. A host
   has nothing to write back, so a place object would add only a `peek()`. On ABI 3 this replaces the
   `LmBorrow<T>` the prototype produced; `LmBorrow` stays for `mut ~T`.
   *Alternative:* an `LmView<T>` with `peek()`. Rejected: an extra type and call for no extra safety, since
   ABI 3 already trusts hosts not to mutate shared values.
2. **All ABI versions accept it.** ABI 1 and 2 already borrow inputs for the call and copy them, which is what
   `~T` means. `mut ~T` stays ABI 3 only because it needs write-back.
3. **Add a `'view'` ownership mode** to `ParameterOwnership` and `WireOwnership`, separate from `'borrowed'`.
   Emitters and comments then need not guess whether a borrow is writable. `~Resource` stays `'borrowed'`:
   the host sees the same handle either way.
4. **`T` follows the existing by-value rules.** No new wire shapes. A type rejected as `T` is rejected as `~T`
   with the same code (tuples on ABI 1/2, `Option` where unsupported, `Char`, functions, nested resources).
5. **A view lasts for the call.** On ABI 3 it is the program's live object, so a host that wants to keep it must
   copy it; the program may later mutate its vectors in place. This differs from a shared `T`, which may be kept,
   and the generated comment must say so. ABI 1/2 keep their current input lifetime.
6. **Backends read through the lens while marshalling; the compiler does not insert a `dup`.** A `dup` in lowering
   would be less code, but would copy owned vectors before the wire copy and end zero-copy passing on ABI 3.
7. **Fingerprints change only for platforms that use the feature.** `canonicalOwnership` already hashes the mode,
   so `'view'` is covered. No currently valid boundary changes, so neither the generator version nor
   the ABI version is bumped.
8. **Exported wrappers are out of scope** and keep rejecting `~T` data parameters. There the host lends a value to
   the program, which needs temporary cells and cleanup in each backend. Hosts can pass `T` meanwhile.

`own ~T`, lens results, lenses nested in data, and suspending operations also stay unsupported.

## Implementation notes

- **Two lens layouts reach C and Go.** A *thin* lens has a `read` pointer. A union lens can instead be *scattered*:
  a tag plus one pointer per payload field, with no whole value in memory. `f(~Ev.A(n))` is scattered, and
  `f(~e)` on a stored union is thin. Both can occur for one operation in one program, giving two host
  wrappers with different ABIs. The resource converter handles only the thin layout.
- **One wrapper per operation is assumed in two places.** `src/backend/boundary-compile.ts` and
  `src/backends/wasm/boundary.ts` use `concrete.wrappers.find(...)` by definition.
- **`noteBytes` gets the wrong layout.** It receives `abi.arguments[n]`, which for `~Vector(U8)` is the lens, so it
  must be given the layout the lens reads.
- **Use the validated ownership, not the instance's `lensMode`.** A `~T` operation can be passed where a
  `mut ~T` function is expected, and `typeKey` ignores lens mode. The TS shim is built from the instance type,
  so it could otherwise treat a view as writable.

## Phases

Admission is controlled by one predicate, `viewBorrow(flow, role, profile)`. Each backend phase adds its profile, so
no commit accepts a signature it would miscompile. Phase 1 goes first; 2, 3 and 4 are independent.

### 1. Validation and ownership model (simple)

- Add `'view'` to `ParameterOwnership` (`src/boundary/types.ts`) and `WireOwnership`
  (`src/backend/boundary-plan.ts`).
- In `src/boundary/transfer.ts`, add `viewBorrow`: true for a `lensMode: 'read'` data parameter of a hosted
  operation on an enabled profile. Use it in `checkSignature` (resolve `flow.read` as a by-value parameter with
  resources disallowed) and in `flowOwnership`. Check the authorized-resource case first.
- Start with no profiles enabled, and allow tests to pass an override.
- Fix `lensMessage`: writable borrows are spelled `mut ~T`, not `~T`. For a wrapper with `~T`, suggest `T`. For
  `mut ~T` on ABI 1/2, suggest `~T` or `T`.
- Tests in `test/boundary/retained-values.test.ts` and `fingerprint.test.ts`: `~T` gives `'view'`; `~Canvas` stays
  `'borrowed'`; wrappers, `own ~T` and lens results are still rejected; `T`, `~T` and `mut ~T` have different
  fingerprints; existing snapshots are unchanged.

### 2. TypeScript and the playground (complex)

- `src/backends/ts/lower.ts`: where the hosted shim is built, read a `'view'` argument with `rt.read(aN)`, then apply
  `toPublic` if the ABI 1/2 wire type needs it. Carry the modes on the host plan, for both ABI families.
- `src/backend/boundary-reference.ts` and `boundary-bindings.ts`: type a view as `T`; add its mode comment
  ("valid only during the call; copy it to keep it; never mutate it"); change `~T` to `mut ~T` in the
  `LmBorrow` comments.
- `src/browser-host-plan.ts`: accept a read-only place of a non-resource type and plan it as its value; keep
  rejecting `mut ~T` and `own ~T`. The interpreter's `focus` already peeks lenses for the reference engine.
  This also enables the generated `host-adapter.ts`.
- Enable `ts-node` and `ts-browser`.
- Tests: execution in `test/ts/retained-values-calls.test.ts` (ABI 3: the host gets the very object, with no copy) and
  a `test/boundary/` TS test for ABI 1; adapter cases in `test/browser-host-adapter.test.ts` and
  `test/browser-host-parity.test.ts`.

### 3. C and Go (complex)

- In each `boundary-marshal.ts`, add a view step before `wireHelper(..., 'out')` for a `'view'` parameter:
  - thin: check `read` for null and convert `*read` with the existing by-value helper;
  - scattered: switch on the tag and convert each payload through its pointer into the wire union.
- Share the per-case union conversion with the existing helper instead of duplicating it. Leave the resource path
  alone.
- Do not release or write back anything: the caller still owns the storage and finishes the lens.
- `boundary-compile.ts`: visit every host wrapper for an operation, and give `noteBytes` the layout the lens reads
  (for a scattered lens, the union's data layout).
- Label view parameters in the generated host declarations, as resource handles are now.
- Enable `c-native` and `go-native`.
- Tests: compile and run both. Build C with the ASan/UBSan flags from `test/boundary/resources.test.ts`.

### 4. Direct Wasm (simple)

- `src/backends/wasm/boundary.ts`: plan a view parameter from the layout the lens reads. Every Wasm lens is read
  through `lens_get`, so scattered and thin lenses should share one plan; assert that all of an operation's wrappers
  agree on it.
- `lowerHostWrapper` in `src/backends/wasm/lower.ts`: replace a view argument with `lens_get(arg)` once, before the
  frame is sized and written.
- Enable `wasm-direct-node` and `wasm-direct-browser`. The loader and frame format do not change.

### 5. Shared conformance, then remove the profile gate (simple)

Add `test/boundary/view-conformance.test.ts`, modeled on `list-conformance.test.ts`, and run one program on every
profile, with these hosted parameters:

- scalar, `String`, `Vector(U8)`, `Vector(Int)`, `List(t)`, nominal record, recursive nominal, union;
- a union passed both stored and assembled (`~e` and `~Ev.A(n)`) in one program;
- sources: `mut` storage, a shared `let`, a constant, a field (`~p.x`), a vector element, a forwarded `~` parameter;
- two views of one shared value in a single call;
- the operation used as a function value, including where `(mut ~T) => R` is expected;
- view, mutate, view again: the host sees the new value and the program's storage is intact;
- a checked error thrown by the host, then further use of the storage.

Once it passes everywhere, remove the profile condition and the test override.

### 6. Documentation (simple)

- `docs/platform-author-guide.md`: the ownership table and following text, the "still rejected" lists, the ABI 1/2 vs 3
  "Borrows" row, and when to choose `T`, `~T` or `mut ~T`.
- `docs/language-guide.md`: remove the "hosted operation cannot take a `~A`" limit.
- `docs/host-bindings-api.md`, `docs/host-bindings-codegen.md`, and `docs/backend-feature-matrix.md` (new row).
- Move this plan to `docs/done/`.

## Risks

- **Scattered unions** are the likeliest source of bugs. If the conversion gets messy in phase 3, the fallback is to
  make representation inference normalize hosted view arguments to thin lenses, at the cost of materializing
  the union first.
- **ABI 3 hosts can keep a view by mistake** and later see it change. Nothing detects this, as with other rules
  in the trusted-host contract, so the generated comment and guide must be explicit.
