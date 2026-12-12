# Stage 4 results: bind runtime state once per generated program

Status: complete, 2026-12-12. Implements "4. Bind runtime state once per generated program" of
[platform-retained-value-bindings.md](platform-retained-value-bindings.md). On `ts-node` and `ts-browser`
an ABI 3 program module is now a factory: `createProgram(hostOperations)` allocates one runtime, one set of
definition closures, one entry guard, one `values` and the hosted-call shims per call, and binds that
instance's operations. Importing the module runs nothing. ABI 1 and 2 are unchanged.
Tests: `test/ts/retained-values-factory.test.ts` (17), `test/boundary/retained-values-conformance.test.ts` (22),
and the stage 2 and 3 suites migrated to the factory (`test/ts/retained-values.test.ts`,
`test/ts/retained-values-calls.test.ts`). The non-UI example is `examples/platforms/retained-values`.

```sh
bun test ./test/ts/retained-values-factory.test.ts
bun test ./test/boundary/retained-values-conformance.test.ts      # builds the example with the production assembler
bun test ./test/ts/retained-values.test.ts ./test/ts/retained-values-calls.test.ts ./test/boundary/retained-values.test.ts
bun run laminar build examples/platforms/retained-values/apps/ledger/main.lm --target ts --optimize -o /tmp/keeper
node /tmp/keeper/dist/host/ts-node/driver.js --inputs 3,0,4
```

## What changed

| Area | Change |
| --- | --- |
| `src/backends/ts/lower.ts` | With the `reference` option the module has no module-level runtime: `createProgram(hostOperations: LmPublic.LmHostOperations): LmPublic.LmProgram` holds `const rt`, the definitions, `let entryActive`, the wrapper functions (no longer exported), the hoisted hosted-call shims and `const values`, and returns `{ ...exports, values, setHost, disposalCount }`. `LifecycleError` stays a module-level class (hosts test `instanceof`). No static host import is emitted. `createProgram` and `hostOperations` are reserved names. |
| Hosted operations | Read once at creation into `__lm_ops` (`operation.bind(hostOperations)`, so `this` is kept; a non-function throws `TypeError: createProgram: the hosted operation <symbol> is not a function`). A call's shim (error guard, resource handle shapes) is a factory-level `const __lm_host_<n>`, built once, not at each use. An operation without a shim is a property read of `__lm_ops`. The object is a snapshot: replacing a property afterwards has no effect. |
| `src/backends/ts/reference.ts` | `referenceValuesSource` returns `{module, values}`: the shape table and interpreter stay module-level (pure, one copy), the `values` object expression is evaluated inside the factory, so `borrow`, `finish` and `move` close over that instance's runtime. |
| `src/boundary/emit/index.ts` | An ABI 3 TS boundary needs no operations module and never imports one (`hostOperations` still maps operation to symbol); ABI 1 and 2 keep the "must declare an operations module" error and the static import. |
| `src/platform.ts` | `operation-bindings` ("must declare its assembly operations module") applies to ABI 1 and 2 only. |
| `src/boundary/emit/ts.ts`, `src/boundary/types.ts`, `src/backend/boundary-reference.ts` | `LmProgram extends LmProgramExports` (adds `values`, `setHost`, `disposalCount`), the header and `LmValues` text describe instances, `LmProgram` is a reserved name, `REFERENCE_HELPER_API_VERSION` is 3 (fingerprints of ABI 3 products change once; nothing else does). |
| `examples/platforms/retained-values` | The non-UI example (below). |

## The generated module

```ts
import type * as LmPublic from "./bindings.js";
/* types */
export class LifecycleError extends Error { ... }
export function createProgram(hostOperations: LmPublic.LmHostOperations): LmPublic.LmProgram {
    const rt = createRuntime({debug:false});
    const __lm_ops: Record<string, any> = {};
    for (const symbol of ["hostNote"]) { /* read once, check, bind */ }
    const __lm_host_0: any = ((f: any) => ...)(__lm_ops["..."]);   // once per instance
    let entryActive: boolean = false;
    /* definitions, then the wrappers, closing over rt and entryActive */
    const values: LmPublic.LmValues = { vector, borrow, finish, move, copy..., host: {...} };
    return { "platformStart": platformStart, ..., values, setHost: ..., disposalCount: ... };
}
/* module-level, pure: wire helpers, the layout shape table, the toHost/fromHost interpreter */
```

The runtime source (`createRuntime`, `Vector`, `LaminarThrow`, `LaminarTrap` and the other classes) is still
module-level and exported as before; only `createRuntime(...)` is now called per instance.

## How a host uses it

```ts
import { createProgram } from '../../laminar_generated/program.js';
import type { LmHostOperations } from '../../laminar_generated/bindings.js';   // a type, never the program

const program = createProgram(operations);        // operations: LmHostOperations
let state = program.platformStart().state;
state = program.platformStep(state, 3).state;     // the same object comes back when the app returns it
```

- **No cycle.** Operations import the contract as a type only; the program imports nothing of the host. An
  operation that needs the instance's helpers (`values.vector`) reads them lazily, from the instance, at call time
  (`let program; const operations = {...}; program = createProgram(operations);`).
- **Instances are independent** and need no cache busting: two `createProgram` calls on one imported module have
  their own runtime, guard, `values` and operations. One instance may be called from inside another's operation;
  re-entry into the *same* instance is the existing `LifecycleError`, released afterwards.
- **A place stays with its instance.** `values.borrow` makes a runtime lens; use it only with that instance's
  exports and end it with that instance's `values.finish`. Plain data (records, unions, lists, vectors) is not tied
  to an instance: either program takes the very object (tested). Closures, resources and lenses are tied.
- **No strong handle table.** Nothing is registered anywhere; the factory holds the runtime, the bound operations and
  the guard, and is garbage collected with the instance.

## The example: `examples/platforms/retained-values` (platform `local:keeper`)

No UI, no schema. The application's `State` is a record holding a list. `platformStep(state, input)` advances it and
calls the hosted `Host.note(Reading)` with a compound argument. The ts-node driver builds two instances from one
module, interleaves them, reads only `step.summary` and `step.acked`, hands `step.state` straight back, and its
operations read the callback's `Reading` fields in place. The ts-browser module exports `run(scale, inputs)` doing
the same in process. Both adapters select ABI 3 and declare no operations module; the host files typecheck against
the generated contract in the assembler's `tsc` run (a wrong operation fails the build, tested).

## Exit criteria

| Criterion | Evidence |
| --- | --- |
| Importing program or types runs no application entry | factory test "exports the factory and runtime classes, never a wrapper..." and "runs no operation ... when a program is created" (call counter stays 0); the built example module exposes only `createProgram` |
| `createProgram(hostOperations)`, runtime/closures/guard/`values` per instance | emitted source: one `createRuntime(` and one `let entryActive` inside the factory, none before it; `values` inside the factory (conformance, both profiles) |
| Closures built once per factory, not per entry | a `Proxy` over the operations sees each read exactly once at creation and none over 200 entries; the shims are `const __lm_host_<n>` (conformance) |
| No strong handle table | no `FinalizationRegistry`, `WeakRef`, or table in the emitted program (conformance); nothing is registered |
| Authored host entry constructs the program and supplies operations; type-only contract import | the example's `driver.ts`, `index.ts`, `host.ts`; asserted by source in the conformance test; built by the production assembler for ts-node and ts-browser |
| ABI 1/2 exports and static host imports unchanged | conformance: author-walkthrough (ABI 1, ts-node) still emits `import * as __laminar_host`, `export function platformRun` and `setHost`; tea-ui counter (ts-browser) unchanged; the existing boundary/platform suites pass |
| Two instances, independent host implementations, no cache busting | factory test (interleaved, own logs) and the example's driver (`acked` 30/0/40... versus 300/0/400...) |
| Non-UI example: compound value kept across repeated entries, one field read, hosted callback | example driver and tests: 1000 entries over a 5000-element bag return the same object; `kept` is true for the zero-input entries; callback `texts`/`tags` read |

## Decisions and deviations

- **ABI 3 has no static module.** The stage said ABI 1/2 keep module exports; the reference interface exports the
  factory only. The stage 2 and 3 tests were migrated (they build a program with `createProgram(hostModuleNamespace)`
  and give the operations their `values` through a lazily set link), not rewritten.
- **`values` per instance, not also a pure module export.** `values.vector` and the materializers do not need the
  runtime, but one rule ("`values` is `program.values`") is simpler than two, and `Vector` is the same class either
  way. A host that must build a vector before it has a program uses the lazy pattern above.
- **Operations are a snapshot taken at `createProgram`.** Not a live view of the object. This is what lets a
  shim be built once; it also fails a missing operation at creation instead of at the first call.
- **`setHost` and `disposalCount` moved onto the instance** (they were module exports for ABI 1/2 and 3); `setHost` is
  typed loosely (`{ readonly [service: string]: unknown }`) because the runtime's `TsHost` is program-module text.
- **Operations manifest field.** `assembly.operations` is optional for ABI 3 (`platform/operation-bindings` no longer
  applies); if a manifest names one the file is still staged and typechecked, never imported by the program.
- **Helper API version 3.** ABI 3 fingerprints and build keys change once more; ABI 1/2 do not.

## Open for later stages

- Stage 5 (tea-ui) switches both adapters to ABI 3 and the shared `host/*/view.ts` loop to `createProgram`; those
  hosts import `program` as a namespace today (`import * as program`), and `Loop` takes a `Program`. The tea-ui
  `Program` shape can be `ReturnType<typeof createProgram>`. tea-ui has no hosted operation, so it passes `{}`.
- `docs/host-bindings-api.md` and the author guide do not describe the factory yet (stage 6).
- The factory does not make a cross-instance place safe; that is the documented contract, not a check.
- A hosted operation's checked-error shim still allocates a closure per call (stage 3, unchanged); the shim itself is
  built once.
