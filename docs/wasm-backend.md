# Direct WebAssembly backend

The direct backend compiles concrete IR to a WebAssembly binary in TypeScript.
It needs no C compiler, Emscripten, assembler, WASI, or reference evaluator. The compiler
and in-process runner can be bundled for a browser. `wasm32` and `wasm-browser` remain the
existing Emscripten targets; `wasm` selects this backend.

```sh
bun cli/laminar.ts run examples/method-calls.lm --target wasm
bun cli/laminar.ts emit examples/method-calls.lm --target wasm -o example.wasm
bun cli/laminar.ts build examples/method-calls.lm --target wasm -o example.wasm
bun cli/laminar.ts emit examples/method-calls.lm --target wasm --concrete
bun cli/laminar.ts run examples/1-plain-fns.lm --target wasm --no-default-platform
bun run test:wasm
```

`emit` and `build` both write the binary directly. The bundled `laminar:default` platform
(inferred for headerless apps) supports `Console.print` and `Console.write` here. It returns an
`i32` exit status and does not write a result-protocol line. Standalone mode retains the result
protocol. Synchronous stdin, files, tasks/channels, foreign platform operations, and public
library exports are not implemented. Custom platforms use their own adapters; there is no
custom direct Wasm adapter.

## Compiler and runner APIs

```ts
import { compileWasmSource } from './src/compiler-core.ts';
import { runWasm } from './src/backends/wasm/run.ts';

const compiled = compileWasmSource('1 + 2');
const { results, output, text, instance } = runWasm(compiled.bytes);
// results: [3]; output: ''; text contains the result-protocol line.
```

`compileWasmSource` accepts the existing source/module, optimization, lens specialization,
and deferred-diagnostic options. Its default target is `wasmTarget()` from
`src/backend/target.ts`. `wasmTarget({runtime: 'wasm-browser'})` supplies the browser
identity. The encoder version, runtime, and required `bulk-memory` feature participate in
the target key. `compileSource` continues to return textual C/Go output; use
`compileWasmSource` for binary output.

For a compiler-produced `ConcreteProgram` targeting direct Wasm, use `emitWasm(program)`
or `lowerWasm(program)` followed by `encodeWasm(module)`. `printWasm(module)` produces
folded WAT from the same instruction tree.

Set `LAMINAR_VERIFY_IR=1` before starting the compiler to enable internal IR checks,
including concrete IR verification at Wasm lowering. Bun tests enable this through
their preload. Callers supplying detached or modified IR should call
`verifyConcreteProgram(program)` from `src/concrete-ir/verify-concrete.ts` explicitly.
Target checks, memory limit checks and the engine's binary validation remain active
regardless of the setting.

`runWasm` validates and instantiates the bytes, invokes `main`, and returns the parsed
results, separate program output, exact protocol text, and instance. Large `Int`/`U64`
values retain every digit in `text`; `results` has the same `JSON.parse` number precision
as the existing compiled runners. Float NaN, infinities, and negative zero use the shared
tagged JSON protocol. Constructor, opaque, list, record, string, and vector output follows
the existing backend protocol.

The runner can seed the underlying xorshift32 engine via `{seed: 7}`; neither standalone
source nor the bundled platform exposes a random operation.

The Node helper `buildAndRunWasm(programOrBytes, {expected, output, seed})` adds result
comparison and failure artifacts. Failures retain `build.json` and `module.wasm` when
available, plus `module.wat` when lowering produced an instruction tree. Stages distinguish
encoding, engine validation, runtime failure, and result mismatch. Successful runs create
no temporary directory.

## Physical representation

This implementation deliberately replaces the flattening and C-layout proposals in the
[original plan](plans/wasm-codegen-plan.md). Its initial representation favors stable
addresses and a small, auditable implementation over allocation efficiency:

| Value | Linear-memory representation |
| --- | --- |
| `Int`, `U64`, `Float` | eight-byte scalar |
| `Bool`, `U8`, `U32`, `Char` | low four bytes of an eight-byte slot |
| unit | reserved address 8 |
| record or tuple | one wasm32 value reference per field |
| union, including recursive variants | global constructor tag and payload reference |
| string | UTF-8 byte address and byte length |
| vector | element-reference buffer address and element count |
| closure | environment reference, disposer table index, and entry table indices |
| lens | six-word descriptor: kind, target, index/count, restoration entry, context, done flag |

Every allocation is aligned to eight bytes and has an eight-byte header before its body.
The header identifies union payload projections and the current value's logical disposer,
so a type-changing write also changes later projections and cleanup. Address zero is reserved. `layout.ts` defines
record sizes and offsets; those fields are references, so recursive types need no inline
layout recursion and the model does not depend on the build host. This is an internal ABI,
not the clang wasm32 C ABI; an Emscripten `sizeof` oracle would measure a different
representation.

Every concrete function takes an environment reference followed by boxed arguments and
returns one boxed reference. Indirect calls use a `funcref` table; slot zero is null. Core
Wasm signatures distinguish arity, while verified concrete IR retains the full layout
contract. Functions and runtime helpers have a binary name section. V8 validation errors
include function names; other engines may report indices.

Slots and projections are runtime lens descriptors. Type-changing writes replace value
references. Tuple lenses compose component lenses; projection and constructor lenses
forward reads and writes. Returned lenses carry generated restoration continuations and
their captured environments. Finishing a descriptor runs once. Lexical cleanup, owned
lens cleanup, and checked-error unwind remain explicit generated Wasm operations.

Checked errors use an internal error reference and structured branches to the nearest
handler or function exit. Their constructor tags and payloads survive forwarding across
calls and narrowed error rows. They are distinct from fatal engine/compiler traps. Deferred compiler diagnostics retain
their code, message, and source in a `laminar.traps` custom section.

## Allocation and limits

The execution owns one bounded arena. Values, mutable slots, environments, lens descriptors,
and restoration contexts all live there. Native Wasm locals hold references and temporary
numeric operands. Stable arena addresses remove the need for a separate shadow stack.
There is no individual free list or reference counter in this profile. Ownership cleanup
still runs for restoration semantics; physical storage is reclaimed together after printing
and disposing the entry result.

`main` resets the arena before and after a successful run, so the same instance can be
invoked repeatedly. Linear memory retains its high-water size. By default the arena is
bounded by 256 pages (16 MiB); configure `maxMemoryPages` during emission/compilation.
Allocation checks overflow, the page limit, and `memory.grow` failure before accessing a
new region. Exhaustion is a fatal trap, separate from checked collection resource errors.
A trapped execution should be abandoned. The runner creates a fresh instance for each run.

A function that ends by calling itself is lowered to a loop, as it is on C and Go: the body
runs inside a loop, and each self call in tail position reassigns the parameters and jumps
back, so the frame is reused rather than grown. The call must be the last thing the function
does, with nothing dropped or ended after it, and it must not be a closure that captured
something or a call through a function value; those stay calls, using stack on each step.
Other recursion still uses the engine's call stack. A looped pass reuses the frame but does
not reclaim the storage an earlier pass allocated, so a very deep loop can still exhaust the
arena; raising `maxMemoryPages` lifts that ceiling. Long-running allocation-heavy programs can
exhaust the arena even when an individually freeing backend would fit in memory. Flattening,
reusable allocation, proper public exports, and a Wasm GC profile remain future work.

## Key limitations and future work

### Language and runtime coverage

The backend supports the tested synchronous pure and dual language subset, including
specialized generics, closures and indirect calls, recursive nominal data, type-changing
slots, owned and returned lenses, manual restoration, and checked errors. Dual mode itself
is not excluded. The principal remaining language/runtime gap is concurrency:

- **Tasks and channels:** spawn/detached calls, sleep, and channel creation/send/receive
  have no implementation. There is no scheduler or suspension/resumption protocol.
- **Host services:** only stdout is provided. Effectful host operations (`getInput`,
  `waitKey`, files, network/handles) are platform operations, and there is no direct Wasm
  platform adapter: `demo-io` provides C, Go and TypeScript/Node adapters and `demo-net`
  provides a Go adapter, but neither has a Wasm adapter. Those operations are unsupported
  here. Random numbers are implemented, with the seed policy described above. Unsupported
  imports fail during compilation; they do not fall back to another backend or the reference
  evaluator.

The acceptance corpus exercises these synchronous features; it is not a claim that every
program accepted by the frontend has been tested on Wasm. In particular, the stdin/file
fixtures check rejection rather than execution.

### Execution and interoperability limits

- **Memory use grows during an entry.** Physical storage is reclaimed only at entry
  completion, even when logical ownership cleanup has already run. Boxed scalars,
  aggregate references, lens descriptors, and restoration environments add allocation
  and indirection overhead. A long computation can reach the default 16 MiB arena limit
  with little live source data. Increasing `maxMemoryPages` raises the budget, not the
  reclamation rate. A fatal trap does not provide checked-error recovery or unwinding.
- **Recursion is partly stack-bounded.** A self tail call becomes a loop, but other source
  recursion uses engine calls and can overflow the engine stack. Some generated copy,
  equality, and disposal helpers also recurse through data.
- **The ABI is internal.** There are no parameterized public entries, library exports,
  foreign callbacks, or direct platform adapters. A function-valued result is printed as
  `"<function>"`, not returned as a callable host handle. The boxed layout is not compatible
  with C/Emscripten layouts, and `call_indirect` checks core signatures by arity rather
  than distinguishing every Laminar layout. Layout compatibility relies on concrete-IR
  verification. The encoder caps signatures at 1,000 parameters/results; the hidden
  environment consumes one parameter, leaving at most 999 source arguments.
- **The binary needs its host adapter.** It is not a self-contained WASI executable.
  Formatting, UTF-8 output, string equality, and Float remainder use `laminar` imports.
  Parsed JSON results can lose precision for large integers, although the protocol text
  retains their digits.
- **Browser support is a compilation/runner API.** Selecting `wasm-browser` in
  `wasmTarget` does not create a browser application or platform adapter. The current gate
  runs the same binaries on Bun and Node; it does not run a real-browser integration
  suite. There is no playground UI or Wasm GC profile.

### Future work

1. **Broaden conformance and measurement.** Extend language/error edge-case coverage,
   exercise real browser hosts, and measure allocation volume, peak memory, code size,
   and execution time against the other backends.
2. **Reduce allocation and reclaim storage during execution.** Unbox values that need no
   address, consider flattened aggregate ABIs, reduce temporary lens objects, and capture
   only the state restoration continuations actually need. Add reusable allocation with
   leak/double-free checks, or design a separate Wasm GC profile. Preserve ownership and
   restoration ordering independently of the physical reclamation strategy.
3. **Make deep recursion practical.** Self tail calls are already lowered to loops; what
   remains is reclaiming the storage a looped pass allocates during execution (item 2), so a
   very deep loop does not exhaust the arena, and engine compatibility tests for the loop
   shape.
4. **Define a public host boundary.** Add parameter/result marshalling, owned handles,
   callbacks, lifetime and re-entry rules, and direct platform adapters. Version the host
   import contract; a WASI profile would be a separate target/runtime choice.
5. **Add services and concurrency deliberately.** Extend declared host capabilities for
   stdin/files/network, then provide the scheduler and channel/task operations needed for
   suspending programs while preserving lens restoration and checked-error propagation.

The historical [codegen plan](plans/wasm-codegen-plan.md) contains alternatives for
flattening, allocation, and Wasm GC. These are design directions, not implemented features
or a commitment to its original phase ordering.

## Host boundary and validation

The `laminar` import module supplies scalar/UTF-8 printing and formatting, string equality,
Float remainder, and trap reporting. Formatting helpers allocate their UTF-8 results through
the instance's allocator; they perform no Laminar evaluation. The instance exports `main`,
`memory`, `heap`, `rng`, and the internal `allocate` helper. These are runner plumbing,
not a stable foreign-library ABI.

The required `test/wasm` gate checks the shared execution corpus against both the reference
interpreter and directly generated modules on Bun, then runs the same binaries under Node
24. It includes dedicated encoder/table fixtures, integer boundaries, checked-error
payloads, manual restoration and escaping lenses, memory growth/exhaustion, repeated
instance calls, failure artifacts, record defaults, and CLI binary emission. Unsupported
stdin/file fixtures assert diagnostics rather than skipping. The CI job installs only Bun
and Node, independently of Emscripten.
