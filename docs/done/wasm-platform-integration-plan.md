# Plan: explicit platforms on the direct Wasm backend

Status: Stage 1 (the direct Node vertical slice) is implemented as of 2026-12-13; stage 2
(compound data) is done as of 2026-12-14; stage 3 (embedded, browser and nominal/recursive shapes) is
done as of 2026-12-14. Follow-up to the [direct Wasm codegen plan](wasm-codegen-plan.md).

## Goal and first release

Run an ordinary `app { pf: platform "…" }` through the direct Wasm emitter, with
its existing checked platform contract and a package-supplied JavaScript host.
Adding a supported operation should then be a declaration, manifest and host
edit, not compiler work. Nothing runs through the reference evaluator, the
TypeScript codegen backend, or Emscripten.

Start with **`--target wasm` → `wasm-direct-node`** for explicit platforms. Keep
`wasmTarget()` (`abi: 'wasm'`, runtime `wasm-node`) as the underlying target.
Standalone `--target wasm` retains its raw `.wasm` and result protocol;
`--target wasm32` and `--target wasm-browser` remain Emscripten. A later
`--target wasm-direct-browser` / `wasm-direct-browser` profile can reuse the
same interface and the browser-safe runtime identity. Do not repurpose the
existing `wasm-browser` profile or let either backend silently fall back.

Ship a synchronous executable first. The host driver creates one instance,
invokes a declared wrapper once, and owns I/O, arguments, and process exit.
Use boundary **ABI 1** (data only) with an explicit profile capability check.
The first slice accepts `()`, `Bool`, `U8`, `U32`, `Int`, `U64`, `Float`,
`String`, and nullary checked-error cases for hosted operations. It supports
parameterized entries and typed results (including unit), but not an entry
that itself exports a checked error until stage 2. A checked error entirely
inside the program is not restricted by this wire subset. Reject unsupported
signatures, versions, products and policies at boundary validation, including
unused operation declarations; don't wait for a call to hit the lowerer.

The first end-to-end gate is a `portable-cli` adapter: the existing
`Console.line(String)` and `platformRun() -> Int` declarations stay the same.
Success prints the existing Unicode line and exits 0. The deterministic
`--fail-output` host result becomes `OutputFailed` in Laminar, is caught by
`Driver.run`, and exits 74 with no stdout. Use an app with the ordinary platform
header and test through `cli/laminar.ts`, not the example's prototype runner.
Add a small separate fixture for parameterized entries and exact integers.

## Reuse the platform pipeline

- **Select and validate.** Add the profile to `src/platform.ts`,
  `src/platform-project.ts`, `cli/laminar.ts` and the boundary profile, target
  and assembly checks in `src/boundary/`. Resolve it directly with `wasmTarget()`;
  adapter selection still precedes tool probing. Reuse package authority,
  linking, the complete binding inventory and the checked signatures. Add a
  profile-specific diagnostic with the operation/entry symbol and signature
  path for unsupported wire shapes. Reject `scheduler`, suspending signatures
  and reachable task/channel services. `laminar test` keeps its current
  reference-test semantics; it is not the platform Wasm execution gate.
- **Plan and lower.** Factor the common part of `compileBoundary` in
  `src/boundary/emit/plan.ts`: optimized wrapper roots, authorized hosted
  operation IDs, `WireValuePlan`/error plans and their concrete ABI layouts.
  Do not make Wasm depend on C or Go names or layouts. Keep stable operation
  IDs through specialization. In `src/backends/wasm/lower.ts`, lower `host`
  wrappers through the same ABI and function table as other wrappers, so a
  hosted operation called indirectly behaves like a direct call. Add entry
  thunks for the manifest's roots instead of emitting standalone `main`.
  Reuse the concrete call/error/cleanup machinery; never interpret IR in JS.
- **Emit and assemble.** Extend `src/boundary/emit/` and
  `src/boundary/assemble/` with a binary-aware inventory and direct Wasm
  recipe. Emit the `.wasm` bytes, a generated ESM loader, typed declarations,
  binding map and recipe. Reuse the host module / `entry` / `operations`
  manifest pattern, initially with authored `.mjs` files so no host compilation
  is required. Stage modules and assets under the existing path and collision
  rules. Hash the exact `.wasm` bytes (the current text emitter hashes UTF-8);
  include boundary ABI, target key, private bridge version, generated files,
  compiler options and host/asset snapshots in cache identity. Keep existing
  schema artifact staging available without making schemas the wire format.
- **Run.** `emit` stages the inventory without running host code. `build`
  produces an artifact directory with an inventoried Node launcher and
  execution descriptor, using the existing JS launcher pattern. `run` uses
  the normal artifact runner, forwarding args, stdout/stderr and exit status.
  Node is needed to execute the host, not to link or compile the artifact.
  The loader checks that all declared operation symbols have callable
  implementations before entry, including unused ones; neither `check` nor
  `emit` imports a host module to do this. Keep filesystem and process work
  in the project, assembly and driver layers.

## Host boundary: typed values, not boxed Wasm addresses

Expose a generated JS factory over the binary, with one method per declared
entry and a typed operation object supplied by the host. The public interface is
synchronous after instantiation. Do not expose `WebAssembly.Instance`, memory,
allocator, boxed values, table indices or the current global constructor tags
to adapter authors. The JS host is trusted foreign code; this is a calling
contract, not a sandbox. For example, the `portable-cli` driver would use an
interface along these lines (the loader also accepts a precompiled module):

```js
const program = createProgram(bytes, {
    line(text) {
        if (failOutput) return { status: 'declared-error', error: { tag: 'OutputFailed' } };
        process.stdout.write(`${text}\n`);
        return { status: 'ok', value: null };
    },
});
const outcome = program.platformRun(); // successful Int is 0n or 74n
```

- **Public data.** Unit is `null`, `Bool` is `boolean`, `U8`/`U32` and `Float`
  are `number`, strings are JS strings, and both `Int` and `U64` are `bigint`.
  Check width and signedness before conversion; do not accept rounded JS
  numbers for 64-bit values. Preserve the Float special values and signed zero
  across the call, without the standalone printing protocol. Use canonical
  case names and positional payloads for errors and (later) unions. Borrow
  inputs only for the synchronous call and copy data in both directions.
- **Private bridge, versioned independently of ABI 1.** Use a bounded binary
  frame in linear memory between the generated loader and Wasm thunks. Use
  little-endian fixed-width scalars, length-prefixed UTF-8, and signature-
  directed fields/cases rather than arbitrary tagged JS or JSON. Use the
  boundary's one-based canonical discriminators on the wire and map them to
  the concrete layout's tags by name; their numbers need not agree. Use the
  same per-signature plan for both codecs. For the scalar spike, pin a small
  core call convention: entry thunks read an argument frame by offset/length
  and publish an outcome frame; hosted wrappers call an internal import with
  an operation ID and argument frame, then decode its response. The loader
  can use a private allocation helper while servicing an import, as the
  standalone runner already does for formatting; it cannot call another
  program entry. Validate bundle/bridge compatibility before entry. Keep
  engine plumbing imports separate from declared platform operations. No
  schema snapshot transport, WASI, Component Model or C ABI dependency.
- **Defensive conversion.** Check frame bounds, length arithmetic and UTF-8
  validity before reading or allocating. Reject invalid host values (including
  unpaired JS surrogates) rather than silently repairing them. Reacquire
  `DataView`/typed-array views after any Wasm call that can grow memory. Copy
  outputs completely before handing them to host code or resetting the arena;
  keep no borrowed view across calls. Bound encoded sizes and document how
  the frame limit and `maxMemoryPages` interact; an invalid value and a valid
  conversion that exhausts the arena are different failures.
- **Outcomes.** Use generated `ok` / `declared-error` variants for operation
  results. Declared errors become the Wasm backend's normal checked error
  reference and follow its structured unwind, including restoration. Public
  entry calls distinguish success, declared error (stage 2), fatal and
  lifecycle outcomes using the shared boundary statuses. Malformed outcomes
  or payloads are `invalid-value`, thrown host exceptions are `host-fault`,
  and promises/thenables returned as results are invalid, not suspensions.
  A trap, including a deferred type error, preserves its diagnostic and
  poisons the instance without attempting Laminar cleanup; the executable
  driver maps unexpected failure to exit 70, not to a checked error.

## Instance and arena lifetime

Treat the first release as **single-entry**, even though standalone `main`
can run more than once. A generated public guard enters `Running` before any
argument conversion or guest execution. Calls while running or after
completion/failure return a lifecycle error without executing, resetting
memory or changing the active entry's state. If the host turns that refusal
into an exception, the outer call fails normally as a host fault. Separate
instances have independent operation tables, memory, error and trap state.
Do not run guest code at instantiation before the loader has bound the
private exports.

Clear the per-entry error/trap state and initialize the arena **before** the
loader allocates the argument frame. On normal completion (including any
declared error), the thunk serializes the outcome before running logical
cleanup; the loader copies the frame to host-owned data before rewinding the
arena. The frame and any borrowed guest storage must not escape this
sequence. On fatal failure drop the instance rather than trying to unwind or
reuse it. For a later repeatable product, return to `Ready` after either normal
outcome, with no live guest references between calls. Linear memory can retain
its high-water size. Repeatability does not reclaim storage during an entry;
hosts that want overlapping calls use separate instances.

## Stages and exit gates

1. **Direct Node vertical slice.** Land profile validation, byte inventory,
   host/entry thunks, the scalar/string bridge and the `portable-cli` adapter.
   Add `test/platforms/wasm-direct.test.ts` for `check`, `emit`, `build`, `run`,
   normal/declared/fatal outcomes, args and ABI rejection. Test pure boundary
   lowering and the generated loader under Bun and Node 24 in a focused
   `test/wasm/platform.test.ts` suite; include an indirect hosted call, checked
   error cleanup, strict/deferred diagnostics, exact `Int`/`U64` endpoints,
   Unicode (including leading BOM and embedded NUL), Float edge values, memory
   growth/exhaustion and re-entry refusal. Exercise optimize off/on. Test an
   unused missing symbol, artifact reproducibility, cache hits, and a changed
   host source invalidating assembly. Prove builds need neither `emcc` nor
   `tsc`, and pin standalone and existing Emscripten target routing separately.
2. **Useful compound data** (done; see the [stage 2 plan](../done/wasm-platform-compound-data-plan.md)). Add `Vector(U8)` and closed records, then closed
   payload unions, checked-error payloads in both directions (including checked
   errors from public entries), and non-byte vectors. Add the Node adapter to
   `demo-io`, whose file API needs both byte vectors and `Vector(Int)`; reuse
   its scripted blocking stdin, file round-trip, seeded random and checked-error
   transcript. These are explicit platform operations, not new ambient imports.
   Extend boundary conformance
   for malformed nested values and mutation/aliasing in both directions; add
   the new profile only to the suites it actually passes.
3. **Embedded and browser** (done; see the [stage 3 plan](../done/wasm-platform-stage3-plan.md), with
   the browser product in [the backend reference](../wasm-backend.md#browser-product-wasm-direct-browser)).
   Add explicit `embedded`/`repeatable` support and
   the distinct direct browser profile. Accept bytes (or a compiled module)
   in the browser-safe loader; keep file loading, URL fetching and UI in host
   code. `build`/`emit` stage an importable module; `run` still rejects embedded
   products. Gate on a real browser calling a small `init`/`step` fixture, on
   independent instances, and on many calls with a small arena (including a
   checked error followed by success and permanent refusal after a trap).
   Add lists/vectors, then nominal/recursive wire shapes as separate conformance
   steps. Reuse each position's list/vector distinction and the shared depth
   contract; convert long sequences iteratively and prove the accepted depth
   fits on each supported engine before advertising parity. `tea-ui` is a
   follow-up once its recursive view and every required wire shape are covered.

Put the new direct Wasm gates in the existing Bun/Node-only CI lane. For
implementation changes, preview `bun run test:changed --dry-run`, then run the
individual Wasm/platform files and relevant boundary conformance files rather
than the full suite. Once the first slice lands, document the profile, sample
commands and supported types in the [backend reference](../wasm-backend.md)
and [platform author guide](../platform-author-guide.md).

## Not part of this integration

No resource handles or lending (ABI 2), retained/by-reference values, arbitrary
library export API, host callbacks, tasks/channels, allocator rewrite, or Wasm
GC. In particular, the [TypeScript retained-value plan](../done/platform-retained-value-bindings.md)
is a separate calling convention: an arena address cannot stand in for a
value kept between entries. Measure copies, peak pages and runtime on the
compound and repeated-entry fixtures before pursuing a different representation.
