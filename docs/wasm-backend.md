# Direct WebAssembly backend

The direct backend compiles verified concrete IR to a WebAssembly binary in TypeScript.
It needs no C compiler, Emscripten, assembler, WASI, or reference evaluator. The compiler
and in-process runner can be bundled for a browser. `wasm32` and `wasm-browser` remain the
existing Emscripten targets; `wasm` selects this backend.

```sh
bun cli/laminar.ts run example.lm --target wasm
bun cli/laminar.ts emit example.lm --target wasm -o example.wasm
bun cli/laminar.ts build example.lm --target wasm -o example.wasm
bun cli/laminar.ts emit example.lm --target wasm --concrete
bun run test:wasm
```

`emit` and `build` both write the binary directly. Standalone programs can print to stdout.
Synchronous stdin, files, tasks/channels, foreign platform operations, and public library
exports are not implemented. These fail with backend diagnostics. Explicit platform
applications still use their existing adapters. There is no direct Wasm platform adapter.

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

For an already verified `ConcreteProgram`, use `emitWasm(program)` or
`lowerWasm(program)` followed by `encodeWasm(module)`. The concrete program must have the
direct Wasm target, rather than an Emscripten target. `printWasm(module)` produces folded
WAT from the same instruction tree.

`runWasm` validates and instantiates the bytes, invokes `main`, and returns the parsed
results, separate program output, exact protocol text, and instance. Large `Int`/`U64`
values retain every digit in `text`; `results` has the same `JSON.parse` number precision
as the existing compiled runners. Float NaN, infinities, and negative zero use the shared
tagged JSON protocol. Constructor, opaque, list, record, string, and vector output follows
the existing backend protocol.

Random numbers use the language's xorshift32 algorithm. Pass `{seed: 7}` to `runWasm` for
an explicit seed; zero selects 2463534242, which is also the standalone default. The CLI
honors `LAMINAR_SEED`. No host clock is read during compilation.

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

Recursion uses the engine's call stack. There is no tail-call proposal or tail-recursion
elimination yet. Long-running allocation-heavy programs can exhaust the arena even when
an individually freeing backend would fit in memory. Flattening, reusable allocation,
proper public exports, and a Wasm GC profile remain future work.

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
