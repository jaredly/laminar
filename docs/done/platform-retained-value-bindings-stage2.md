# Stage 2 results: runtime value declarations and optional helpers

Status: complete, 2026-12-12. Implements "2. Emit runtime value declarations and optional helpers"
of [platform-retained-value-bindings.md](platform-retained-value-bindings.md). `emitBoundary` now
emits an ABI 3 boundary on `ts-node` and `ts-browser`: a declarations module for the program's
actual runtime layouts, wrappers that pass values through unchanged, and runtime-bound helpers.
Tests: `test/ts/retained-values.test.ts` (46 tests, executed and typechecked with `tsc`).

```sh
bun test ./test/ts/retained-values.test.ts
bun test ./test/boundary/retained-values.test.ts      # stages 0 to 2 planning (updated for emission)
```

## What changed

| Area | Change |
| --- | --- |
| `src/backend/boundary-reference.ts` (new) | One place for the reference interface's spelling: declaration naming (`referenceNames`), type printing for the `runtime` and `host` spellings (`referenceType`), and the compact layout shapes the materializers walk (`referenceShape`, `referenceShapeTable`). The bindings module, the wrapper annotations and the runtime helpers all take their spelling from it, so they cannot drift apart. |
| `src/boundary/emit/ts.ts` | `generateTsReferenceBindings(plan, exact)`: `laminar_generated/bindings.ts` for ABI 3 (below). |
| `src/backends/ts/reference.ts` (new) | `referenceValuesSource` (the program's `values`, the layout shape table and the `toHost`/`fromHost` interpreter) and `referenceExportTypes`. No new runtime operation was needed in `runtime.ts`. |
| `src/backends/ts/lower.ts` | New `reference` option. Wrappers take and return the program's runtime value with no adapter, annotated with the public declarations (`import type * as LmPublic`), bridged by an erased `as unknown as` cast. `values` is reserved as a public name. |
| `src/boundary/emit/index.ts` | The "not implemented yet" refusal is gone for ABI 3 on the TS profiles. ABI 3 always emits `bindings.ts` (no `tsPlan`, no wire adapters). |

## The generated bindings module

`laminar_generated/bindings.ts` imports nothing, so a host, the program and the declarations can
never form an initialization cycle. It holds:

- A header stating the trusted-host contract, layout coupling, and that **owned arguments transfer**
  (ABI 1/2 copied on entry; ABI 3 does not). Every owned parameter in `LmProgramExports` and
  `LmHostOperations` repeats it as `@param aN owned: ownership TRANSFERS to the callee ...`.
- `LM_REFERENCE_LAYOUT_VERSION`, `LM_REFERENCE_HELPER_API_VERSION`.
- Support types: `LmOpaque<Name>` (a phantom brand), `LmVector<T>` (the runtime `Vector`, with a phantom
  brand so a plain `{items}` is not accepted), `LmList<T>` (the `cons`/`nil` chain) and a pure `LmList`
  helper object (`nil`, `cons`, `isNil`, `isCons`, `iterate`, `toArray`, `fromArray`).
- Per declared nominal, by readable name:
  - record: `Name` (the box `{tag, items: [fields]}`; `tag` is the nominal identity, never reshaped),
    `NameFields`, `NameHost`, and a pure `Name` object (`tag`, `of`, `fields`). `of`/`fields` do not copy.
  - sum (including `Option`): `Name` (`{tag, items}` cases, `items` empty when nullary), `NameHost`,
    constructors `Name.Case(...)`, guards `Name__is`, and `Name__tags`. Tags are the case names.
  - opaque: only `export type Name = LmOpaque<"Name">`. No fields, cases, constructors, guards or host shape.
- `LmProgramExports` and `LmHostOperations`: the typed signatures with semantic modes in the doc comments
  (shared, owned, borrowed; owned result; hosted checked-error cases).
- `LmValues`: the contract of the runtime-bound helpers.

Declared types are `readonly` throughout (shared values are views; owned or mutable access follows the
checked signature, which stage 3 turns into borrow/move helpers).

## Runtime-bound helpers (`values`)

Exported by the program module (`export const values: LmPublic.LmValues`), built once at module
level (the runtime lives there until stage 4 moves it into the factory). Nothing runs at call entry
and no wrapper mentions a materializer.

- `vector(items)` adopts the array (no copy). `copyFromUint8Array`/`copyToUint8Array` copy (O(n)).
- `host.<Name>.toHost` / `fromHost` for every non-opaque nominal. `toHost` copies into plain host
  shapes (nominal records unboxed, nullary cases without `items`, lists and vectors as arrays, bytes as
  `Uint8Array`, tuples as arrays, scalars, resources and opaque values unchanged). `fromHost` builds the
  program's own value and validates structure and scalar kinds with the ABI 1/2 helpers (`WIRE_HELPERS`
  is reused; `wire.ts` conversions themselves are not, because the reference plan has shapes the wire
  plan never had). Both are driven by a shape table, so a recursive type is described once and nothing
  is walked at setup. List conversion is iterative. Nesting is capped at 1000 nominal values on the
  longest path (the structural ABI's cap), which also bounds a cyclic host object; deeper fails with an
  `invalid-value` trap. This is neither persistence nor schema validation.

## Decisions

- **Scalars under `ints: 'exact'`.** The reference interface does not normalize between integer modes:
  `Int` crosses in the program's own representation, `number` (a safe integer) by default and `bigint`
  under `// laminar: ints exact`. `U64` is always `bigint`; `U8`, `U32`, `Float` are `number`. The bindings
  header states which applies, `fromHost` validates the matching kind, and a host passing a `number` where
  a `bigint` is declared is outside the contract (the wrapper's `checkedInt`/`BigInt.asIntN` entry
  normalization of a top-level `Int` argument is unchanged).
- **Naming of instantiations.** `nominalBaseName` takes the last dotted segment of the identity. A unique
  base is used as is; if several declarations share it (`Option(Int)`, `Option(String)`; same name in two
  modules), **each** gets `<Base>_<first 8 hex of its fingerprint>`, lengthened on a further collision.
  A name that would hit a reserved export or another declaration's derived spelling
  (`NameFields`, `NameHost`, `Name__is`, `Name__tags`) is disambiguated the same way. Names depend on the
  declaration set only, never on signature order. They are deterministic but not pretty for generic
  instantiations; the plan does not carry type arguments for a named use.
- **Declarations and the wrapper types share one source.** The wrapper annotations are printed by the same
  function as the bindings, and the tests typecheck a host that assigns `program.countOf` to
  `LmProgramExports['countOf']`, so a drift fails `tsc`. The wrapper's own call into the program uses an
  erased cast because internal and public spellings differ (the internal `Vector` class and the opaque
  brand), so drift between the *runtime layout* and the declarations is caught by the executed tests
  (direct reads of every kind of value) rather than by the cast.
- **Optimizer off keeps the program's own copies.** With `optimize: false` the program copies a shared value
  it reads into a call (`rt.copy(rt.read(...))`), so `echo(m)` returns an equal but fresh value. That copy is
  the program's semantics, not the boundary; identity is asserted for optimized builds and equality for
  both. Stage 3 owns auditing which program copies remain.

## Exit criteria

| Criterion | Evidence |
| --- | --- |
| O(1) pass-through | Optimized `echo(model) === model`, `stepOf(m, g).model === m`, view/message identity, host-seen identity through a hosted operation, a Proxy spy that records no read below the box; wrapper bodies contain no `__lm_`, `rt.copy` or `.map(`. |
| Direct field projection | Tests read `items[0].count`, tuple items, `Vector.items`, `cons` cells, `Option` payloads and a view's `Column` children directly on the program's objects, and a `tsc` host reads and narrows the same through the declarations. |
| Narrowing and legal reads typecheck | `ts-node` and `ts-browser` typecheck a host that narrows `Node`, walks `LmList`, reads `Step`, builds `Msg`/`Node`, and implements `LmHostOperations`; 8 ill-typed reads and constructions are rejected. |
| Constructor/helper roundtrips | `Model.of`/`fields`, union constructors and guards, `LmList` (50k elements), `values.vector`, byte copies (which do not alias), and a host-built model run through the program. |
| Explicit conversion | `toHost`/`fromHost` for a model, a recursive view and an `Option`; validation traps with paths; cyclic and over-deep inputs; a 30k-element list. |
| Opaque visibility | Declaration is only `LmOpaque<"Token">`; no fields, constructors, `...Fields`/`...Host` and no `values.host.Token`; a `tsc` negative test rejects reading it as a string or its fields. |
| No wrapper allocation, accessor or hidden copy | As above; wrappers have no helper call and materializers are reachable only through `values`. |

## Not done here (stages 3, 4, 5)

- **Hosted calls and ownership.** Hosted arguments and results already cross unchanged (the existing
  adapter path is simply absent), checked-error payloads pass by reference through `LaminarThrow`, and
  the test pins that an owned argument reaches the host as the caller's own object. There is no audit of
  program-internal copies, no borrow/move/finish helpers for owned storage, and call-scoped aggregate
  lenses are still `boundary/lens`. An undeclared host error tag still falls through (stage 0 table).
- **Program factory.** `values` and the runtime are module-level; `createProgram(hostOperations)`, per-instance
  entry guard and runtime, and type-only `LmHostOperations` wiring are stage 4. A platform that selects
  ABI 3 now gets the static host-module assembly (the same as ABI 1/2), not the factory.
- **Platform assembly.** `platform-project.ts` and tea-ui are untouched.
- **Roots that are not named.** `toHost`/`fromHost` exist per declared nominal. A structural root (a bare
  `List`, tuple or record in a signature) uses `LmList`, `values.vector` and direct reads instead.
- **Docs.** `docs/host-bindings-api.md` and the author guide still describe ABI 1/2 only (stage 6).
