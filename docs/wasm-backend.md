# Direct WebAssembly backend

The direct backend compiles concrete IR to a WebAssembly binary in TypeScript.
It needs no C compiler, assembler, WASI, or reference evaluator. The compiler
and in-process runner can be bundled for a browser. `wasm` selects this backend.

```sh
bun cli/laminar.ts run examples/language/method-calls.lm --target wasm
bun cli/laminar.ts emit examples/language/method-calls.lm --target wasm -o example.wasm
bun cli/laminar.ts build examples/language/method-calls.lm --target wasm -o example.wasm
bun cli/laminar.ts emit examples/language/method-calls.lm --target wasm --concrete
bun cli/laminar.ts run examples/pure/1-plain-fns.lm --pure --target wasm --platform examples/platforms/test-platform
bun run test:wasm
```

`emit` and `build` both write the binary directly. The bundled `laminar:default` platform
(inferred for headerless apps) supports `Console.print` and `Console.write` here. It returns an
`i32` exit status and does not write a result-protocol line. Standalone mode retains the result
protocol. Synchronous stdin, files, tasks/channels, and public library exports are not
implemented. Explicit platforms can select the `wasm-direct-node` profile (an authored Node host) or
the embedded `wasm-direct-browser` profile (a page), described below. Hosted operations, program
arguments and exit policy belong to the authored host.

## Explicit platforms: `wasm-direct-node`

An application with `app { pf: platform "../path" }` keeps its checked platform contract and can
run on the direct backend through a manifest adapter. `--target wasm` selects the adapter whose
`"profile"` is `"wasm-direct-node"` (this is separate from standalone `--target wasm`, which
still emits a raw module and prints the result protocol).

```json
"wasm-direct-node": {}
```

That is the whole adapter: its `assembly` defaults to `module` `host/wasm`, `entry` `driver.mjs` and
`operations` `host.mjs`, and its product is `executable`. A stated `assembly` field overrides its
default. The `assembly` fields are paths **inside** the module directory (`assembly.module` is
package-relative). Both files are authored ESM `.mjs`: nothing compiles the host, so adding an
operation is a declaration and a host edit, with no manifest change. `emit` stages the complete
inventory without running the host; `build` adds only an executable bit and shebang; neither
needs C, Go or `tsc`. `run` needs Node, but only to execute the authored host.

The operations module exports one function per hosted operation, named by the derived name
(`consoleLine` for `Console.line`). The entry reads the generated loader and `program.wasm` from
`laminar_generated/` and owns startup and the exit status, exactly like the C/Go/TypeScript drivers:

```js
// host/wasm/host.mjs
export function consoleLine(text) {
    if (process.argv.includes('--fail-output'))
        return { status: 'declared-error', error: { tag: 'OutputFailed' } };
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
    process.exitCode = 70; // fatal, host fault, invalid value or lifecycle refusal
}
```

`createProgram(source, operations, options?)` accepts the `.wasm` bytes, an `ArrayBuffer` or a
compiled `WebAssembly.Module`. It returns one synchronous method per exported entry and one
`bridgeVersion` property; it never exposes the instance, memory, allocator, table indices or
boxed values. Before instantiating an entry it checks that every hosted operation,
including unused ones, is an own callable property of `operations`. A successful entry returns
its decoded value; a failure throws `Error & {status}`.

Public data mapping:

| Laminar | JavaScript |
| --- | --- |
| unit | `null` |
| `Bool` | `boolean` |
| `U8`, `U32`, `Float` | `number` |
| `Int`, `U64` | `bigint` (a `number` is rejected, never rounded) |
| `String` | `string` (unpaired surrogates are rejected) |
| `Vector(U8)` | `Uint8Array` (a fresh copy, never a view of linear memory) |
| `Vector(t)` for any other `t` | `Array` |
| record (including the empty record) | plain object keyed by field name |
| union or checked error | `{ tag, items }`; `items` is omitted for a nullary case, holds one value per positional payload otherwise |

A hosted implementation returns `{ status: 'ok', value }` or
`{ status: 'declared-error', error: { tag: '<CanonicalCase>', items? } }`, with `items` holding the
case payloads when it has any. The tag is the Laminar case name; the loader maps it to the boundary's one-based discriminator, so the numbers need not
agree. A malformed result, an undeclared tag, a thenable or an invalid value is `invalid-value`.
A thrown host exception is `host-fault` (with the original as `cause`); a guest trap is `fatal`;
calling an entry again after completion or failure is `lifecycle`. The platform driver decides
what each failure means. The `portable-cli` driver catches a hosted `OutputFailed` inside
Laminar and returns 74, and maps every thrown loader error to 70, matching the C/Go/TS hosts.

The private bridge is versioned independently of boundary ABI 1 (currently bridge version 4).
The module imports `laminar_host.host_call(operationId, argsPointer, argsLength)`, and exports
`memory`, `allocate`, `reset`, `scratch_reset`, `scratch_allocate`, the scratch globals
`scratch_base`, `scratch_capacity`, `scratch_cursor` and `scratch_high_water`, `bridge_version`
and one `entry_<n>` thunk per manifest root. The loader supplies the instance's `laminar`
formatting/printing plumbing and the private host import; a bridge-version mismatch or missing
export fails before any entry runs. Frames are bounded, little-endian, length-prefixed UTF-8;
malformed or out-of-bounds frames trap with code 7 and poison the instance.

Wire frames are not program values and do not live in the value arena. They use a reusable
**bridge scratch region** at the top of linear memory: the heap grows upward from the arena
start, the scratch region sits at the top, and growing either moves its pages above the other.
Guest argument frames, entry input/output frames, and host response frames are allocated there
with `scratch_allocate` after `scratch_reset`; values decoded from a frame still allocate in the
ordinary arena. The scratch cursor is reset at each crossing once the bytes are consumed (success,
a caught declared error, and a normal return), without touching the arena, so thousands of host
calls or a large output frame do not accumulate in the value heap. `scratch_high_water` tracks
the largest single frame, not the sum of crossings. The 64 MiB per-frame cap
(`MAX_BRIDGE_FRAME_BYTES`) and malformed-frame bounds checks are unchanged.

The wire subset is `()`, `Bool`, `U8`, `U32`, `Int`, `U64`, `Float`, `String`,
`Vector(U8)` bytes, closed records, closed unions, `Vector(t)` vectors, `List(t)` lists and
checked-error payloads, in parameters, results and declared error rows. A `List(t)` has the
wire encoding of a `Vector(t)` (a `u32` count, then the elements) and the public shape of an
`Array`; the guest builds and walks its nil/cons chain with loops, so its length is not stack
depth. Resources are rejected at boundary validation by name (`boundary/wasm-wire-resource`, with
`boundary/wasm-wire-unsupported` for anything else), including declarations the program never
calls, rather than failing later during lowering; they belong to ABI 2.
A nominal record (`type T = {...}`) is a one-case union box in the guest but crosses exactly like
a structural record (a plain object keyed by field name, no discriminator); a nominal sum
(`type T = [A, B(Int)]`) crosses as the ordinary `{ tag, items }` union. The declaration, not
the layout, decides the shape: a one-case *sum* stays `{ tag, items }`.

Recursive nominals (bridge version 3). A recursive nominal record or sum (`type Tree = [Leaf(Int),
Branch(List(Tree))]`, mutual recursion, the generic `Node(m)` view) is a named definition in the
private bridge: every position of it is a back-reference to the definition, so wire types stay
finite and the guest and loader codecs recurse by name. The wire bytes are those of the
definition's body (a back-reference adds nothing), and the public values are the usual objects and
`{ tag, items }` unions. Depth is counted exactly as on the C, Go and TypeScript profiles
(`LM_WIRE_MAX_DEPTH`): each recursive nominal value is one level, the outermost is level 1, 1000
levels are accepted and the 1001st is refused (a `Chain` of 999 links is 1000 levels); list length
and breadth are not depth. The loader refuses a deeper host value as `invalid-value`, and the
guest refuses a deeper frame (or a deeper value it built itself) with trap 9, which the loader
also reports as `invalid-value`, so both directions agree. A value that contains itself is caught
by the same cap. The level is an argument of every guest helper and of every loader function, so
nothing needs unwinding after a failure.

The cap must fit the engine's call stack, not just pass in one runtime. Measured on V8 (Node 24
and Chromium 158, default 984 KiB stack, the worst shape, a union holding a list), the guest holds
at least 3375 levels and the loader's JavaScript codec at least 1500, so 1000 levels fit with
1.5x headroom or more; a Chain (a union alone) has 2.2x on the loader and 3.4x in the guest. The
loader's codec costs one JavaScript frame per union, record or list and the guest one Wasm frame,
which is why the loader is written as one small function per shape reached through a table, not
one large function per operation (that version had only 1.25x). The numbers and the probe that
measures them are in `test/boundary/recursive-conformance.test.ts` and
`test/wasm/recursion-probe.ts`. JavaScriptCore (Bun) also runs the full contract in the test
suite; SpiderMonkey has not been measured, so only V8 engines are advertised. The cap can be
lowered for the direct profiles alone (`DIRECT_WIRE_MAX_DEPTH`, carried in the boundary as
`maxDepth`) if an engine ever needs it; it is not lowered today.

Entry outcomes: an entry whose error row is empty returns its value directly. An entry with a
non-empty error row (a checked error that can leave the program) returns
`{ status: 'ok', value } | { status: 'declared-error', error: { tag, items? } }`; a declared error
finishes the instance normally. Any other failure is thrown (`fatal`, `invalid-value`,
`host-fault` or `lifecycle`). The generated `loader.d.ts` types each entry accordingly.

### Embedded and repeatable products

An adapter declares `"product": "embedded"` and `"entryPolicy": "repeatable"` to be called many
times by a host that owns the process or page. `run` refuses an embedded product; `emit` and
`build` stage the importable directory. The browser profile defaults to `repeatable`; the Node
profile needs both fields. A `repeatable` declaration on an executable product is rejected
(`platform/entry-policy`). The policy is compiled into the loader (`src/backends/wasm/loader.ts`):

- A successful entry or a declared error returns the instance to `ready`.
- A trap, host fault or invalid value leaves it `failed` for good. Later calls throw a lifecycle
  error that names the state, and a fresh instance is unaffected. A trap runs no Laminar cleanup, so
  the guest is not trusted after one.
- A call made while an entry is running (from a hosted operation that re-enters the program) is a
  lifecycle error and does not execute.
- Each entry clears the `error` global, the trap code and the bridge cursor before decoding, and
  resets the scratch cursor at each crossing, so nothing from a completed entry reaches the next
  one. The loader rewinds the arena before each entry and resets the scratch cursor without
  disturbing live values.
- Two instances share nothing. Linear memory keeps its high-water size (including scratch
  capacity), so `maxMemoryPages` is a budget for one entry, not for the lifetime of the instance.
  A page cannot shrink linear memory; drop the instance to release it.

The stepper fixture (`examples/platforms/stepper/platform`) carries both adapters: `init`/`step`
with a checked error, a trap case and a small arena, for embedding in Node and in a page.

Limits. There are two separate 64 MiB numbers, and they bound different things:

- `MAX_BRIDGE_FRAME_BYTES` (64 MiB) caps **one encoded bridge frame** (an argument, response, or
  outcome payload). The guest traps with code 8 and the loader reports `invalid-value` for a
  larger payload, and a vector's claimed element count is checked against the remaining frame
  bytes. It does not bound the program's live values, nor many frames in one entry.
- `maxMemoryPages` caps the **whole linear memory** of the instance (heap/static data, value
  arena, and the scratch region share those pages). It is 64 KiB pages in `[1, 32767]`, default
  256 = 16 MiB (`DEFAULT_MAX_MEMORY_PAGES`), and linear memory grows on demand up to that bound.
  Exhausting it is a guest trap (Laminar trap 1, `fatal`), distinct from `invalid-value`. Linear
  memory never shrinks, so this is a highest-water budget for one entry (including value
  allocation and the largest scratch frame), not the final live data. A `Vector(U8)` is stored as
  packed bytes: about 3 arena bytes per payload byte through an entry and about 5 through a hosted
  call (measured), plus fixed framing, so the default 16 MiB arena holds several MiB of byte
  payload; raise the bound for larger payloads. A `List(Int)` element costs about 520 arena bytes
  with the optimizer off and about 265 with it on (measured on a 200 000-element list).

The bound applies to each entry, as described under embedded products. The option is set per
adapter in the manifest and is part of the lowering identity (`loweringFingerprint`, the recipe,
and therefore the artifact build cache), so changing it does not reuse stale binaries:

```json
"wasm-direct-node": { "assembly": { "maxMemoryPages": 1024 } }
```

At the compiler level the same bound is `WasmOptions.maxMemoryPages`.

Budget guidance: size the page limit for the largest entry high-water, not the final live data.
Program values are normally reclaimed only at entry completion (except proven discard regions),
and the scratch region's capacity remains reserved at the top of linear memory, so both compete
for the same page cap. A frame below the 64 MiB frame cap can still exhaust a small page limit,
and decoding a large response allocates ordinary arena values before the scratch bytes are
released. The game-2d Asteroids adapter sets 1024 pages (64 MiB): classic mode peaks at 4 pages
(0.25 MiB), stress at 2,000 asteroids at 120 pages (7.4 MiB high-water), and its advertised
16,000-asteroid maximum at 800 pages (50 MiB high-water). The earlier 32,000-asteroid maximum
needed 1,573 pages (99 MiB), so it was lowered to 16,000 rather than keeping a mode that traps at
the page limit.

```sh
bun cli/laminar.ts check examples/platforms/hello-cli/main.lm --target wasm
bun cli/laminar.ts emit examples/platforms/hello-cli/main.lm --target wasm -o /tmp/hello-emit
bun cli/laminar.ts build examples/platforms/hello-cli/main.lm --target wasm -o /tmp/hello-build
bun cli/laminar.ts run examples/platforms/hello-cli/main.lm --target wasm
bun cli/laminar.ts run examples/platforms/hello-cli/main.lm --target wasm -- --fail-output   # exit 74
```

`examples/platforms/portable-cli` supplies this adapter in `host/wasm`; its C, Go and TypeScript
adapters are unchanged.

### Browser product: `wasm-direct-browser`

`--target wasm-direct-browser` (`emit` and `build` only) selects an adapter whose `"profile"` is
`"wasm-direct-browser"`. It is the same ABI-1 bridge, codec and generated loader as
`wasm-direct-node`, built as an **embedded module a page imports**: the product is always
`embedded` (so `run` refuses it and the default entry policy is `repeatable`), the artifact kind is
`browser-module`, and no host file is made runnable. The adapter declares `assembly` like the Node
profile (`module`, `entry`, optional `operations` and `maxMemoryPages`); the staged directory is the
importable result. The default platform has no browser host, so an explicit platform is required.

It has its own target runtime, `wasm-direct-browser`, which keys the build cache apart from
`wasm-node` and the standalone `--target wasm`. That runtime provides no `stdin`, `stdout` or
file capability: a program that reaches the native console is refused at compile time instead of
being silently discarded, and the loader's `read_line` yields an empty line.

The generated `loader.mjs` imports nothing and touches no Node feature. Besides
`createProgram(source, operations)` it exports `instantiate(source, operations?)` (also the default
export), where `source` is the `program.wasm` bytes, an `ArrayBuffer` or a compiled
`WebAssembly.Module`. The loader never fetches: the page decides how bytes arrive (for example
`WebAssembly.compileStreaming`) and every call makes an independent instance. Host `.mjs` modules
for a browser product follow the same rules as for Node but must be browser-safe: no `process`,
`require`, `Buffer` or `node:` imports.

Browser host rules and limits:

- The page owns I/O. Bytes arrive by `fetch` or `compileStreaming` in the page, and the loader reads
  no file and makes no request. Input has no source: `read_line` yields an empty line, so a page
  that needs input supplies it through an operation.
- Operations run synchronously on the page's thread. A slow operation blocks rendering, and there
  is no suspension or async host operation in this profile.
- `maxMemoryPages` is per entry (see embedded products). A page that keeps an instance keeps its
  high-water memory until the instance is dropped.
- Engines: Chromium (V8) is the advertised browser engine. `test/platforms/wasm-direct-browser.test.ts`
  runs it in headless Chromium, and the depth cap is measured there with the Node figures. The
  cap has not been measured on SpiderMonkey (Firefox) or on Safari's JavaScriptCore, so neither is
  advertised. JavaScriptCore runs the same contract under Bun in the test suite; that is not a
  browser claim.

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
[original plan](done/wasm-codegen-plan.md). Its initial representation favors stable
addresses and a small, auditable implementation over allocation efficiency:

| Value | Linear-memory representation |
| --- | --- |
| `Int`, `U64`, `Float` | eight-byte scalar box (typed Wasm locals inside bodies) |
| `Bool`, `U8`, `U32`, `Char` | low four bytes of an eight-byte scalar box |
| unit | reserved address 8 |
| record or tuple | fixed scalar fields stored inline at natural alignment; reference fields are four-byte pointers; body rounded to eight bytes |
| union, including recursive variants | global constructor tag and payload reference |
| string | UTF-8 byte address and byte length |
| vector | element buffer address and element count; planned element layouts store elements inline (see below) |
| closure | environment reference, disposer table index, and entry table indices |
| lens | six-word descriptor fallback for generic or escaping places: kind, target, index/count, restoration entry, context, done flag |

Every allocation is aligned to eight bytes and has an eight-byte header before its body.
The header identifies union payload projections and the current value's logical disposer,
so a type-changing write also changes later projections and cleanup. Address zero is reserved.
`layout.ts` is the single source of physical field offsets, record sizes, alignments, and field
access kinds (typed inline scalar loads/stores or four-byte reference loads/stores). Fixed scalar
fields (`U8` one byte, `Bool`/`U32`/`Char` four bytes, `Int`/`U64`/`Float` eight bytes) are stored
inline in the record body at natural alignment; reference fields stay four-byte pointers, so
recursive types need no inline layout recursion. Inline scalar writes update that record's
storage and never mutate a shared scalar box, preserving value semantics while avoiding a box per
field read or write. Nominal records remain a one-case union box whose payload points at the
record body. Layout identity comes from the layout origin, not byte size, so equal-size layouts
cannot be confused. This is an internal ABI, not the clang wasm32 C ABI; a C `sizeof` oracle would
measure a different representation.

### Private inline vector storage

`src/backends/wasm/lower/storage.ts` selects one storage plan per element layout for the whole
program, keyed by the layout's origin rather than its byte size: an `Int` pair and two `U64`
fields are distinct 16-byte plans. A planned vector keeps its header `[data, count]` and standard
boxed ABI, but its element buffer stores plain values inline instead of four-byte element
references:

| Element layout | Stride | Fields (alignment / typed access) |
| --- | ---: | --- |
| `Int`, `U64`, `Float` | 8 | one 8-byte field |
| `Bool`, `U32`, `Char` | 4 | one 4-byte field |
| `U8` | 1 | byte load/store (`i32.load8_u` / `i32.store8`), distinct from generic `i32` arithmetic |
| record of fixed scalars (for example an `Int` pair, or four `Int` fields) | natural aligned sum (16 and 32 above) | each field at its aligned offset |

Eligibility requires a fixed scalar or a record whose fields are all fixed scalars (a nominal
record's one-case union body is flattened inline while keeping the element's nominal layout
identity); recursive data, closures, strings, vectors, unions and records containing owning
handles keep the generic layout. A plan is chosen only when every index into a vector of that
element layout lowers directly: element-lens reads, scalar field reads and writes, tuple writes,
`dup`, swaps, direct calls that borrow an element or scalar field address, and small field
readers such as AVL's `key`, `left`, `right` and guarded `height` are inlined or passed directly
at their call sites. Any mixed or unknown use — an element lens passed to an arbitrary function,
returned, captured or used in a deferred restoration callback — declines the plan for that
element layout and leaves the program on the generic boxed layout.

All producers and consumers agree on the plan: `Vector.array`, `[:...:]` pushes, fixed-length
initialization, indexing, `Vector.swapElements`, `Vector.slice`, cloning, equality, printing,
disposal and the private wire codecs read and write the planned stride and fields. Capacity is
checked against the collection byte budget before multiplying by stride, so `wasm32` address
overflow cannot wrap; arena exhaustion remains a separate trap. Cloning a planned vector
allocates independent destination storage and copies its plain-value bytes with `memory.copy`;
slices share the inline buffer, preserving alias writes. Values are materialized as standard
boxed records or scalar boxes at an escaping edge (for example a boxed call argument or an
entry result) and standalone records keep the boxed representation. The wire byte format, host
loader and bridge version are unchanged: the public ABI does not see internal element storage.

### Private direct calling convention

Known direct calls between concrete functions bind to a private `_direct` variant of the same
concrete body (`src/backends/wasm/lower/direct-abi.ts` and `lower/direct-call.ts`). The existing
boxed function remains the adapter for host entries, exported entries, closures, indirect table
calls, and values or places that escape. A direct variant passes raw scalar values and results as
Wasm values; owned or read-only borrowed records and vectors cross as pointers; mutable record or
vector borrows and whole-place storage writes cross as the address of their storage; a mutable
scalar place crosses as a storage address plus a runtime storage-kind word (typed inline field or
stable local cell versus a four-byte word holding a boxed scalar). Strings, callables, unions,
options, and unknown aggregates stay boxed. Addressed scalar locals get one stable cell per
invocation, not one per read, write or loop iteration, while unaddressed scalar locals stay Wasm
locals and recursive callees reuse the caller's cell. Direct recursive and mutually recursive
calls bind the direct variants, and self tail calls keep their loop form. Both variants use the
same body, cleanup, restoration, error propagation, unwind edges, and concrete-IR verification;
variants with no remaining caller are pruned.

Inside a function body, scalar computation stays in typed Wasm locals until an operation needs
an address. A known scalar native with owned scalar operands runs as a raw Wasm operation
(shared with its boxed wrapper), reading boxed operands without allocating; checked failures
raise the same error and take the same unwind and handler branch as the wrapper. A bound place
that is only scalar-read and dropped without disposal, with no address taken, move, write,
escape or deferred restoration, becomes a typed local instead of a cell and lens. In code with a
`for` loop it may also be moved out of and written whole. Case and try
joins use a typed local only when every incoming path has the same scalar layout and no path
needs an address. A self tail call unboxes eligible scalar parameters once before its loop and
updates separate typed loop locals from staged next operands, boxing the result at the function
boundary. Deferred restoration environments snapshot only the raw scalars their cleanup names.
The boxed ABI, table and indirect-call signatures are unchanged.

Short-lived accesses are resolved directly when the Wasm-local analysis proves their complete
lifetime. A checked `[]` followed by an immediate scalar read or static tuple projection loads
the reference from the existing vector buffer without constructing an element or projection
descriptor; it keeps the original i64 unsigned bounds comparison (including negative indices)
and the same `IndexOutOfBounds` payload. A scalar element assignment replaces the slot
reference rather than mutating a possibly shared scalar box, and `Vector.swapElements` checks
both indices before exchanging two scalar references; equal indices leave the vector unchanged.
`Vector.size` reads the length directly and boxes only when the result reaches a boxed edge.
Small readers that project one scalar from a known lens are inlined at direct call sites with
their argument layout and completion order preserved; with a planned vector, readers that index
at a scalar argument and return one scalar field also inline, keeping their bounds check,
`IndexOutOfBounds` payload and adapter cleanup. Temporary transparent borrows whose
finish is a no-op are elided, while computed lenses, deferred restoration, changing layouts,
aggregate reconstruction, opaque owners, indirect calls and escaping uses retain the generic
lens path. Explicit cleanup and restoration still run exactly once.

The boxed ABI every concrete function also keeps takes an environment reference followed by
boxed arguments and returns one boxed reference; known direct calls use the private variant
above instead. Indirect calls use a `funcref` table; slot zero is null. Core Wasm signatures
distinguish arity, while verified concrete IR retains the full layout contract. Functions and runtime helpers have a binary name section. V8 validation errors
include function names; other engines may report indices.

After lowering, unreachable functions are pruned: the roots are exported functions (including
`main`, the boundary `entry_<n>` thunks, `reset` and `allocate`), the start function and table
slots named by reachable tagged constants (closures, disposer headers, restoration callbacks and
`drop_value` slots). Table entries are compacted in their original relative order while the
encoder still reserves null slot zero, and tagged slot constants are rewritten. Emission stays
deterministic, and loader-facing exports and the versioned bridge are preserved. Printers, clone
helpers, equality, display and disposers are keyed by required physical shape and operation, so
equivalent layouts share one helper and no-op disposers share one tiny function.

Cold failure cleanup sequences are shared only when their handler kind, ordered live pointers
and cleanup operations agree. The shared helper saves, clears and restores the pending `error`
payload; it never branches or traps, so the caller keeps its checked handler branch or uncaught
trap distinct. A helper is emitted only when its body, function overhead and all call sites
(including argument pushes) are estimated smaller than the inline spans. Failure edges with no
cleanup reduce to `br_if` or a trap. Traps, diagnostics and function names stay in the binary;
custom-section bytes are measured separately from code bytes.

Generic slots and projections that escape or outlive direct analysis are runtime lens
descriptors. A borrow of a projection of anything but a single cell is made of the address it
names (`lens_place`), so a walk down a structure does not build a chain of projections. Dropping data that can hold no closure or lens does nothing. Type-changing writes replace value
references. Tuple lenses compose component lenses; projection and constructor lenses
forward reads and writes. Returned lenses carry generated restoration continuations and
their captured environments. Finishing a descriptor runs once. Lexical cleanup, owned
lens cleanup, and checked-error unwind remain explicit generated Wasm operations.

Checked errors use an internal error reference and structured branches to the nearest
handler or function exit. Their constructor tags and payloads survive forwarding across
calls and narrowed error rows. They are distinct from fatal engine/compiler traps. Deferred compiler diagnostics retain
their code, message, and source in a `laminar.traps` custom section.

## Allocation and limits

The execution owns one bounded arena plus (in boundary mode) the reusable bridge scratch region
at the top of linear memory. Values, mutable slots, environments, lens descriptors, and
restoration contexts all live in the arena; bridge frame bytes do not. Inline record fields,
typed Wasm locals, direct private calls, and planned inline vector storage avoid most temporary
boxes and lens descriptors, but generic boxed values and escaping places still allocate.
Stable arena addresses remove the need for a separate shadow stack. There is no individual free
list or reference counter in this profile. Ownership cleanup still runs for restoration
semantics; unless a proven discard region applies (below), physical storage is reclaimed together
after printing and disposing the entry result.

### Arena checkpoints for proven discard calls

Two provable region forms are reused during a run: a pass of a `for` loop, described below, and this one. When a direct call's result is immediately
destructured by a `scope` that returns only a scalar or unit, and the call is preceded only by
read-only `acquire`/`make-callable` setup, lowering can reclaim the storage allocated for that
call once its extraction cleanup has run. The analysis in `src/backends/wasm/lower/arena.ts`
computes fixed-point call-effect summaries and admits the region only when all of these hold:

- the callee is a direct concrete code with no captures, no unknown effects, no writes through
  its parameters or captured state, and no parameter/external alias in its return value;
- parameters and the return value are plain scalars, or records/planned inline vectors of
  plain scalars, and the scope only reads fresh values or pre-existing scalars;
- every place bound inside the scope is new, logical cleanup (field drops, disposers, lens
  finishes) completes inside the region in the existing order, and the only values that survive
  outside are raw scalars (or eligible scalar places), extracted into Wasm locals before rewind;
- no pointer allocated in the region can be reached from an older heap object, mutable input,
  lens, closure, captured environment, global error or pending cleanup, and the region does not
  cross `try`, `aslens`, deferred restoration or an unproven branch.

Lowering saves the arena cursor before setup, emits the normal call and extraction cleanup, reads
each surviving scalar into a raw local, and rewinds the cursor only on the normal path while the
`error` global is clear. An error edge branches around the rewind, so a caught error payload
allocated inside the call survives. Tail jumps and unproven branches never rewind. Peak cursor is
reduced even though linear-memory capacity does not shrink; `main`'s reset, the loader's
per-entry rewind, permanent constant storage (`base`) and `maxMemoryPages` are unaffected.
A pass of a `for` loop is rewound at its end on the same terms: nothing older than the pass is
written with a pointer, no `try`, `throw`, deferred restoration or call of unknown effect is in it,
and all that leaves it is the raw `Bool` that says whether to go on. A code with a loop keeps each
eligible scalar place in a typed local even where it writes it, so a counter or a sum is no such
write. A pass of a user walker is a self tail call, and is not rewound.

The text of an interpolation is built inside the module (`lower/interpolate.ts`): the lengths of its
parts are added, one string is allocated, and each part is written to its place, with the digits of a
whole number written there directly. A Float comes from the compiled `laminar:float-display`, and a
Char or a quoted String from the host, each as a string of its own. Once the text is made, all that
was allocated since the first of them is garbage, whatever the program does, so `keep_string` moves
the text down to where that began and rewinds the cursor to its end. Only the text is left in the
arena.

`WasmOptions.poisonReclaimed` is a test-only build option that fills the reclaimed range with
`0xA5` before rewinding, exposing stale reads and checking that reused slots receive fresh
headers and completion state.

`main` resets the arena before and after a successful run, so the same instance can be
invoked repeatedly; boundary entries reset the arena and scratch cursor per entry. Linear memory
retains its high-water size, including any scratch capacity reserved at the top. By default
linear memory is bounded by 256 pages (16 MiB); configure `maxMemoryPages` during
emission/compilation (it is part of the lowering identity). Allocation and scratch growth check
overflow, the page limit, scratch reservation, and `memory.grow` failure before accessing a new
region. Exhaustion is a fatal trap, separate from the per-frame `MAX_BRIDGE_FRAME_BYTES` cap and
checked collection resource errors. A trapped execution should be abandoned. The runner creates a
fresh instance for each run.

A top-level `const` (see [computed constants](done/computed-consts.md)) is built once, when the
module is instantiated: a `start` function (`constants_start`) runs the builder of each constant that
the program reaches and keeps the pointer in a global of its own, and a read of the constant is that
pointer. The arena then starts past these values, not at the end of static data: `main` and `reset`
rewind to the `base` global, which the start function sets, so nothing a run allocates, resets or
disposes can reach a constant. The builders' own scratch (a vector that grows by a copy for each
element) stays in the arena too, since nothing is freed, so a constant costs more than its own size
once, and not at all again.

A function that ends by calling itself is lowered to a loop, as it is on C and Go: the body
runs inside a loop, and each self call in tail position reassigns the parameters and jumps
back, so the frame is reused rather than grown. A jump never comes back, so a
self call stays a call, using stack on each step, when something observable is due after it: a
lens to end that has a restoration to run, including one passed as an argument, or an enclosing
`try` that may have to catch the call's error. A pending drop does not prevent the loop, since
dropping a value is not observable and frees no storage. Calls from a closure that captured
something and calls through a function value also stay calls. The analysis is in
`src/backends/wasm/lower/tail-calls.ts`.
Other recursion still uses the engine's call stack. A looped pass reuses the frame and can
reclaim storage at a proven discard region, but passes whose allocations escape the region,
carry unproven effects or return aggregates still accumulate, so a very deep loop can exhaust
the arena; raising `maxMemoryPages` lifts that ceiling. Long-running allocation-heavy programs
whose surviving work is not a proven discard call can still exhaust the arena even when an
individually freeing backend would fit in memory. Flattening, broader reusable allocation,
proper public exports, and a Wasm GC profile remain future work.

## Key limitations and future work

### Language and runtime coverage

The backend supports the tested synchronous language subset, including
specialized generics, closures and indirect calls, recursive nominal data, type-changing
slots, owned and returned lenses, manual restoration, and checked errors.  The principal remaining language/runtime gap is concurrency:

- **Tasks and channels:** `async`, sleep, and channel creation/send/receive
  have no implementation. There is no scheduler or suspension/resumption protocol.
- **Host services:** the bundled platform provides only stdout. Effectful host operations
  (`getInput`, files, network/handles) are platform operations. Explicit platforms can add them
  through `wasm-direct-node` (the wire subset is listed under that profile; `demo-io` has a
  direct adapter); `demo-net` still has only a Go adapter. Random numbers are implemented, with the seed policy
  described above. Unsupported imports fail during compilation; they do not fall back to another
  backend or the reference evaluator.

The acceptance corpus exercises these synchronous features; it is not a claim that every
program accepted by the frontend has been tested on Wasm. In particular, the stdin/file
fixtures check rejection rather than execution.

### Execution and interoperability limits

- **Memory use grows during an entry, except at proven discard regions.** Physical storage is
  normally reclaimed only at entry completion, even when logical ownership cleanup has already
  run; the checkpoints above are the exceptions. Inline record fields, typed locals, direct
  calls, and planned inline vectors remove most per-access boxes and descriptors, but remaining
  generic boxed scalars, escaping lens descriptors, aggregate references, restoration
  environments, and values decoded from bridge responses still allocate and add indirection.
  Wire frames themselves use the separate scratch region. A long computation without a proven
  region can reach the default 16 MiB page limit with little live source data. Increasing
  `maxMemoryPages` raises the budget, not the reclamation rate, and must also cover the largest
  scratch frame (whose separate per-frame cap is `MAX_BRIDGE_FRAME_BYTES`). A fatal trap does not
  provide checked-error recovery or unwinding.
- **Recursion is partly stack-bounded.** A self tail call becomes a loop, but other source
  recursion uses engine calls and can overflow the engine stack. Some generated copy,
  equality, and disposal helpers also recurse through data.
- **The ABI is internal.** `wasm-direct-node` exposes parameterized platform entries through
  the generated loader, but there are no library exports, foreign callbacks, retained handles
  yet. The `wasm-direct-browser` product exposes the same entries to a page. A function-valued result is printed as `"<function>"`, not
  returned as a callable host handle. The boxed layout is not compatible with C
  layouts, and `call_indirect` checks core signatures by arity rather than distinguishing every
  Laminar layout. Layout compatibility relies on concrete-IR verification. The encoder caps
  signatures at 1,000 parameters/results; the hidden environment consumes one parameter,
  leaving at most 999 source arguments.
- **The binary needs its host adapter.** It is not a self-contained WASI executable.
  UTF-8 output, printing a result, the text of a Char or of a quoted String, string equality, and
  Float remainder use `laminar` imports, and so do `Float.sin` and `Float.cos` in a program that
  calls them.
  Parsed JSON results can lose precision for large integers, although the protocol text
  retains their digits.
- **Browser support.** The direct browser product (`wasm-direct-browser`) is
  gated in headless Chromium, but there is no playground UI, and no Wasm GC profile.

### Future work

1. **Broaden conformance and measurement.** Extend language/error edge-case coverage,
   exercise real browser hosts, and measure allocation volume, peak memory, code size,
   and execution time against the other backends.
2. **Reduce allocation and reclaim storage during execution.** Unbox values that need no
   address, consider flattened aggregate ABIs, reduce temporary lens objects, and capture
   only the state restoration continuations actually need. The discard-call checkpoint is the
   first region form; broader escape/region analysis (aggregate results, deferred cleanup,
   unknown effects) and reusable allocation with leak/double-free checks, or a separate Wasm GC
   profile, remain. Preserve ownership and restoration ordering independently of the physical
   reclamation strategy.
3. **Make deep recursion practical.** Self tail calls are already lowered to loops and proven
   discard regions bound their temporary storage; what remains is reclaiming loop passes outside
   the proven region (item 2), so a very deep arbitrary loop does not exhaust the arena, and
   engine compatibility tests for the loop shape.
4. **Broaden the public host boundary.** Stage 2 adds byte vectors, records, unions and error
   payloads (then non-byte vectors and checked errors from public entries), followed by owned
   handles and callbacks. Stage 3 added lists, nominal and recursive shapes and the direct browser
   profile. Version the host import contract;
   a WASI profile would be a separate target/runtime choice.
5. **Add services and concurrency deliberately.** Extend declared host capabilities for
   stdin/files/network, then provide the scheduler and channel/task operations needed for
   suspending programs while preserving lens restoration and checked-error propagation.

The historical [codegen plan](done/wasm-codegen-plan.md) contains alternatives for
flattening, allocation, and Wasm GC. These are design directions, not implemented features
or a commitment to its original phase ordering.

## Host boundary and validation

The `laminar` import module supplies scalar/UTF-8 printing, the text of Chars and quoted Strings,
the text of a failed assertion, string equality, Float remainder, and trap reporting, and `sin` and `cos` to a module that uses them. Formatting helpers allocate their UTF-8 results through
the instance's allocator; they perform no Laminar evaluation. In standalone mode the instance
exports `main`, `memory`, `heap`, `rng`, and the internal `allocate` helper. These are runner
plumbing, not a stable foreign-library ABI.

In the `wasm-direct-node` platform mode the generated loader, not the standalone runner, owns
that plumbing and adds the private `laminar_host.host_call` import. The instance exports
`entry_<n>` thunks plus `memory`, `allocate`, `reset`, `scratch_reset`, `scratch_allocate`, the
scratch globals and `bridge_version` instead of `main`; each thunk reads an argument frame from
the scratch region and publishes an outcome frame there. The loader validates the bridge version
and required exports before any entry runs, and it supplies no output sink, because the authored
host owns I/O through hosted operations. The `.wasm` is still not a self-contained WASI
executable.

The required `test/wasm` gate checks the shared execution corpus against both the reference
interpreter and directly generated modules on Bun, then runs the same binaries under Node
24. It includes dedicated encoder/table fixtures, integer boundaries, checked-error
payloads, manual restoration and escaping lenses, memory growth/exhaustion, repeated
instance calls, failure artifacts, record defaults, and CLI binary emission. Unsupported
stdin/file fixtures assert diagnostics rather than skipping. The CI job installs only Bun and Node.
