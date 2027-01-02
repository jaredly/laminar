# Language feature × backend matrix

Status as of **2027-01-01**, after [`for` loops](done/for-loops-plan.md),
[map and set iteration](done/map-set-iteration.md),
[game-2d on direct Wasm in the web editor](done/game-2d-wasm-playground.md) and
[string builders](done/string-builder-and-bytes.md). This is a
hand-maintained overview for comparing the backends at a glance. The detailed and authoritative
sources remain:

- [`docs/architecture.md`](architecture.md) — pipeline stages and which IR each backend consumes
- [`docs/linear-ir.md`](linear-ir.md) — the value-passing backend's supported subset
- [`docs/ts-backend.md`](ts-backend.md) — generic TypeScript backend, integer modes, limits
- [`docs/done/c-backend.md`](done/c-backend.md), [`docs/done/go-codegen-plan.md`](done/go-codegen-plan.md) — concrete-IR native backends
- [`docs/wasm-backend.md`](wasm-backend.md) — direct Wasm lowering, arena, profiles, limits
- [`docs/platform-author-guide.md`](platform-author-guide.md) — host boundary per profile
- [`docs/hot-reload.md`](hot-reload.md#backend-support) — hot-reload and REPL support
- [`src/runtime-imports.ts`](../src/runtime-imports.ts) — per-native backend list and runtime capabilities

## Backends

| Column | CLI target(s) | Pipeline | Profiles |
| --- | --- | --- | --- |
| **Reference** | `reference` (`run`, `test`) | Typed IR, interpreted by `src/eval-typed.ts`; behavioral oracle | Playground reference interpreter; `foreign` hooks for platform operations |
| **Linear / JS** | `linear` (`emit`), `js` (`emit`, `run`) | Typed IR → verified linear IR → printed IR or JavaScript runtime; no concrete layouts or target config | Value-passing only |
| **TypeScript** | `ts` (`check`, `emit`, `build`, `run`), `ts-browser` (`emit`, `build`, `dev` for platforms) | Optimized typed IR → standalone TypeScript module; keeps definitions generic | `ts-node`, `ts-browser`; playground TypeScript |
| **C** | `native` (alias `c`), `android` | Concrete IR → C11, compiled by `clang` (desktop) or NDK clang + Gradle packaging (Android) | `c-native`, `c-android` |
| **Go** | `go` | Concrete IR → Go | `go-native` |
| **Direct Wasm** | `wasm` (`check`, `emit`, `build`, `run`), `wasm-direct-browser` (`emit`, `build` for platforms; playground Direct Wasm) | Concrete IR → Wasm binary emitted in TypeScript; no external assembler | `wasm-node` (standalone/runner), `wasm-direct-node`, `wasm-direct-browser` |

## Language features

Legend: **Yes** = implemented and exercised by backend tests or the shared corpus;
**No** = rejected or unimplemented; **Partial** = works with a stated restriction. Footnotes
explain the non-obvious cells.

### Core language

| Feature | Reference | Linear / JS | TypeScript | C | Go | Direct Wasm |
| --- | --- | --- | --- | --- | --- | --- |
| Scalars & operators (`Int`, `Float`, `U8`, `U32`, `U64`, `Bool`, `Char`, `String`; arithmetic, bit ops, conversions) | Yes | Yes | Yes¹ | Yes | Yes | Yes² |
| String interpolation³¹ & builtin members (`String.*` but UTF-8 conversion, `Vector.*` including resizing, scalar type members²⁸) | Yes | Yes | Yes | Yes | Yes | Yes |
| `StringBuilder`, `String.toUtf8` & `String.fromUtf8` | Yes | No | Yes | Yes | Yes | Yes |
| Tuples, records, structural unions | Yes | Yes | Yes | Yes | Yes | Yes |
| Nominal records & sums (`type T = ...`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Opaque types (`type opaque T = ...`) | Yes | Yes | Yes | Yes | Yes | Yes³ |
| Generics & specialization | Yes | Yes | Yes | Yes | Yes | Yes |
| Lists & vectors | Yes | Yes | Yes | Yes | Yes | Yes |
| Maps, sets & `Hashable` keys | Yes | No | Yes | Yes | Yes | Yes |
| Ordering (`compare`, `Ordering`, `derive ord`)³⁰ | Yes | Unverified | Yes | Yes | Yes | Yes |
| Pattern matching & destructuring | Yes | Yes | Yes | Yes | Yes | Yes |
| Recursion & mutual recursion | Yes | Yes | Yes | Yes | Yes | Yes |
| `for` over a `Range`, `Vector`, `List` or slice | Yes²⁵ | Yes | Yes | Yes | Yes | Yes |
| `for` over a `Map` (values) or `Set` (keys), by slot walk | Yes²⁹ | No²⁹ | Yes²⁹ | Yes²⁹ | Yes²⁹ | Yes²⁹ |
| Keyed `for k, x` over a vector, slice or list (index) | Yes | Yes | Yes | Yes | Yes | Yes |
| Keyed `for k, x` over a `Map` (key) | Yes | No²⁹ | Yes | Yes | Yes | Yes |
| `for` over a type with a walker, and in a generic function | Yes | Partial²⁷ | Yes | Yes²⁶ | Yes | Yes |
| Keyed walkers (`walkKeyedShared`, `walkKeyedOwned`, `walkKeyed`, `walkKeyedMut`) | Yes | Partial²⁹ | Yes | Yes²⁶ | Yes | Yes |
| `impl` blocks, constants, receiver calls | Yes | Yes | Yes | Yes | Yes | Yes |
| Compiler-supplied `Rng` module | Yes | Yes | Yes | Yes | Yes | Yes |
| Source modules & imports | Yes | Yes³ | Yes | Yes | Yes | Yes³ |
| Schema derivation (`derive schema`) | Yes | No⁴ | Yes | Yes | Yes | Yes³ |

### Ownership, lenses, and control

| Feature | Reference | Linear / JS | TypeScript | C | Go | Direct Wasm |
| --- | --- | --- | --- | --- | --- | --- |
| Pure syntax (`--pure`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Shared and `mut` bindings | Yes | Yes⁵ | Yes | Yes | Yes | Yes |
| Linear resources (`type linear T`) | Yes | Yes | Yes | Yes | Yes | Yes⁶ |
| Function ownership kinds (`once` / `linear` function types) | Yes | Yes | Yes | Yes | Yes | Yes⁷ |
| Dependency injection (`inject`, `#name`, needs rows) | Yes | No⁸ | Yes | Yes | Yes | Yes⁹ |
| Borrowed lens parameters & projections (`~x`, field/index/computed lenses) | Yes | Yes | Yes | Yes | Yes | Yes |
| Type-changing slots and lens shapes | Yes | Yes | Yes | Yes | Yes | Yes |
| Read-only lens parameters (`~x`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Owned lens parameters (`own ~x`) | Yes | Partial¹⁰ | Yes | Yes | Yes | Yes |
| Returned lenses, lens-valued matches/scopes, manual restoration (`lens`, `aslens`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Checked errors (`throw`, `try`/`catch`, throws rows) | Yes | Yes | Yes | Yes | Yes | Yes |
| Domain failures as checked errors (`panic`, `assert`, arithmetic/conversion/bounds checks) | Yes | Yes | Yes | Yes | Yes | Yes |
| Channels, sleep (`chanNew`, `chanSend`, `chanRecv`, `sleep`) | Yes | No¹¹ | Yes¹² | No¹³ | Yes¹⁴ | No¹⁵ |
| Tasks (`async`, `Task`) | Yes | No¹¹ | Yes¹² | No¹³ | Yes¹⁴ | No¹⁵ |
| Task groups (`Task.all`, `Task.race`) and lists of tasks | Yes | No¹¹ | Yes¹² | No¹³ | Yes¹⁴ | No¹⁵ |

### Platforms, tooling, and interfaces

| Feature | Reference | Linear / JS | TypeScript | C | Go | Direct Wasm |
| --- | --- | --- | --- | --- | --- | --- |
| Explicit platforms & hosted operations (`app { pf: platform ... }`) | Partial¹⁶ | No¹⁷ | Yes | Yes | Yes | Yes¹⁸ |
| Hosted operations declared `!Async` (may wait beside other tasks) | Partial¹⁶ | No¹⁷ | Yes¹² | No¹³ | Yes¹⁴ | No¹⁵ |
| Hot reload & live REPL | Yes | No | Partial¹⁹ | Partial²⁴ | Partial²⁴ | No |
| Compiled test execution (`laminar test --target ...`) | Yes | No | No²⁰ | Yes | Yes | No²⁰ |
| Public library/host exports | No | No | Yes²¹ | Yes²¹ | No²² | No²³ |

### Footnotes

1. Default TypeScript `Int` is a checked `number`. Outside ±(2⁵³ − 1) it stops with a `LaminarTrap`
   (`int-range`) instead of wrapping. This is a current limitation; see
   [Runtime failures](language-guide.md#runtime-failures). Use `--ints exact` or
   `// laminar: ints default|exact` for 64-bit `bigint`. `U64` is always `bigint`. The two modes
   apply to the whole program.
2. Direct Wasm uses a bounded arena (`maxMemoryPages`, default 16 MiB) reclaimed at entry end;
   a deep or allocation-heavy run can exhaust it. There is no GC and no tail-call arena reclaim
   (see [Wasm limits](wasm-backend.md#allocation-and-limits)).
3. The opaque/module conformance suites run on reference, linear/JS (samples without shared reads), C, Go
   and TypeScript. Direct Wasm compiles module and opaque fixtures but is not in that
   multi-module suite. Schema conformance tests cover
   reference, TypeScript, C and Go, and Wasm compiles a simple `derive schema` program, but
   broader codec coverage on Wasm is not asserted by those suites.
4. No schema suite covers the linear backend, and schema code generally reads shared values,
   which it rejects.
5. The value-passing/linear backend copies a shared value wherever it is read. Read-only lenses,
   linear resources, owned lenses and `once`/`linear` functions lower. The shared linear corpus
   runs 821 of 822 samples; the other uses `heapsize`.
6. Internal `type linear` resources work on direct Wasm. Resources at a host-boundary signature
   are not supported on the direct Wasm profiles (need ABI 2; `boundary/wasm-wire-resource`);
   see the boundary table below.
7. Checked on direct Wasm with single programs on 2027-01-01, not by a dedicated suite: a capturing
   `once` closure, a top-level function passed to `once`, a `linear` callback and a `linear` function
   in a union field all ran.
8. The linear backend reports `unsupported-linear` for dependencies.
9. Dependency-injection samples are tested on reference, TypeScript, C and Go; a direct Wasm
   compile-and-run probe of `inject`/`#name` succeeded.
10. The linear backend lowers owned lenses in a program without shared reads (see note 5).
11. Not part of the value-passing subset: the linear backend rejects tasks and channels.
12. TypeScript runs tasks and channels in suspending scheduler mode; forcing direct style
    (`{ suspending: false }`) rejects them. Available on both `ts-node` and `ts-browser`. A hosted
    operation declared `!Async` may return a promise, which parks its task while others run.
13. C has no task or channel runtime: `async` reports `unsupported-async`, and channel natives have
    no C implementation (`unsupported-import`).
14. A task is a goroutine, so tasks run in parallel, and the Go adapter must set `"scheduler": true`
    for a program that waits. `Task.all` and `Task.race` take lists of tasks as any lens on a list does.
    A hosted operation declared `!Async` takes a `context.Context` first, which is done when its task is
    cancelled. `demo-net`'s Go adapter opts into the boundary scheduler capability.
15. Direct Wasm has no scheduler/task implementation: `async` reports `unsupported-async`, and
    channel natives are unsupported imports.
16. The reference evaluator runs platform operations through `foreign` hooks in the playground
    (and compiler tests); it is not a CLI platform adapter. The CLI compiles explicit platform
    applications through a real adapter.
17. `linear`/`js` can emit the bundled default platform's console program, but explicit
    platform packages/adapters are rejected for `--target js`/`linear`; tasks, dependencies and
    host-file/network operations are outside the linear subset.
18. Through the direct profiles `wasm-direct-node` (authored Node host) and
    `wasm-direct-browser` (embedded page product, and the playground's `game-2d` backend).
    Standalone `wasm` has no platform adapter unless the application's manifest selects one.
19. The playground's TypeScript backend and the CLI (`run --hot-reload` or `--repl` with `--target ts`)
    swap definitions and run REPL cells, for the platforms with a Node host. `laminar dev` swaps a `ts-browser` program in a
    page when the page can keep its values, and reloads otherwise (see
    [browser pages](hot-reload.md#browser-pages-laminar-dev)). Direct Wasm is not
    hot-reloadable.
20. CLI `laminar test --target` accepts `reference`, `native` and `go` only. TypeScript and
    Wasm have Bun test suites (`test/ts/`, `test/wasm/`) and compiled-test helpers, but the CLI
    test command is not routed to them.
21. C exposes `--export ... --header ...` (`compileLibrary` with the C ABI; errors, needs,
    lenses and closures have restrictions). TypeScript exposes a library module through the
    programmatic `compileTs({ exports })` option; the CLI does not route `--export` there.
22. Go rejects host exports with `unsupported-export` (the host-export ABI is C-only). Platform
    adapter entries are a separate mechanism and do work on Go.
23. Standalone Wasm has no public library exports. Explicit platforms expose entry wrappers
    through the generated loader (`wasm-direct-node`/`wasm-direct-browser`).
24. CLI `run --hot-reload --target native` or `--target go` swaps whole-program versions into the
    running process, with no REPL. Under ABI 3 an edit that changes a layout that the host has asks for a restart. See [hot reload](hot-reload.md#compiled-programs).
25. A loop over one of these is a real loop on every compiled target, and uses no stack for each pass. The
    reference evaluator takes about 30 µs for a pass.
26. A walker that ends by calling itself does so by a jump on TypeScript, C, Go and direct Wasm. On C a few
    walkers still use stack for each element: one whose last call lends a local of its own, one that keeps
    `visit` in a value, and some in the same recursion group as the loop. Direct Wasm frees nothing between
    the elements of such a walk, so a long one can exhaust the arena.
27. JavaScript uses stack for each element of such a type. Some walks overflow at about 8,000 elements.
28. Each target's own math library computes `Float.sin` and `Float.cos`, so their last digits can
    differ. Every other member gives the same result on every backend, `Float.sqrt` included. See
    [builtin modules](builtin-modules.md).
29. Table loops (over a `Map` or `Set`, and keyed loops over one) walk the table's slots in ascending
    order, which is not insertion order, on the reference evaluator, C, Go, TypeScript (both the Node and
    the browser builds, and the JavaScript flavour of `lowerTs`) and direct Wasm. Linear/JS has no `Map` or
    `Set`, so it refuses them with a diagnostic, as it refuses any program that uses one (its keyed loop over
    a vector works). Lean refuses table loops too. See [`for` loops](language-guide.md#keys-maps-and-sets).
30. `test/ordering.test.ts` passes on the reference target, `ts` (the integer extremes with exact
    integers), C (built without the sanitizer; the sanitized build has not run), Go and direct Wasm.
    It does not run on Linear/JS. On direct Wasm a comparison allocates, about 80 bytes per element
    of two `List(Int)`, and nothing is freed during a run. Allocation is not measured on the other
    backends. See the [ordering plan](done/ordering-and-comparators.md).
31. Float display (string interpolation and assertion messages) is ECMAScript `Number::toString` text on every
    target. C, Go and direct Wasm compile one Laminar definition; the reference evaluator and generic TypeScript use
    JavaScript `String`. Both are checked against the same vectors, including NaN, infinities, `-0`, subnormals and
    random bit patterns.

## Host boundary and platform profiles

Platform declarations and adapters are orthogonal to the language features above. The host
boundary accepts a typed wire subset; the full per-profile table is in
[`docs/platform-author-guide.md`](platform-author-guide.md#the-first-boundary-what-declarations-and-adapters-can-do).

| Boundary capability | C (`c-native`, `c-android`) | Go (`go-native`) | TS (`ts-node`, `ts-browser`) | Wasm direct (`wasm-direct-node`, `wasm-direct-browser`) | Reference |
| --- | --- | --- | --- | --- | --- |
| Scalars, `String`, `Vector(U8)`, records, closed unions, nominal sums/records, recursive types, checked-error payloads | Yes | Yes | Yes | Yes | Playground hooks |
| `List(t)` / `Vector(t)` crossing as sequences | Yes | Yes | Yes | Yes (list length uses arena, not stack) | Playground hooks |
| `Option(t)` at a hosted signature | Yes (a nominal sum) | Yes (a nominal sum) | Yes (a nominal sum) | Yes (a nominal sum) | — |
| Host-boundary resources | Yes (ABI 2; handles under ABI 3) | Yes (ABI 2; handles under ABI 3, which an entry can borrow too) | Yes (ABI 2; handles under ABI 3) | No (ABI 2; `boundary/wasm-wire-resource`) | — |
| ABI 3, values by reference ([guide](platform-author-guide.md#passing-values-by-reference-on-c-and-go-abi-3)) | Yes | Yes | Yes (`ts-node`, `ts-browser`) | No | — |
| Lending data to `mut ~T` | Only with ABI 3 (`boundary/lens`) | Only with ABI 3 | Only with ABI 3 | No | — |
| Tuples, opaque types | Only with ABI 3 (`boundary/unsupported-tuple`) | Only with ABI 3 | Only with ABI 3 | No | — |
| Functions, reusable and `once`, both ways and in data | Only with ABI 3 (`boundary/function-field`) | Only with ABI 3 | Only with ABI 3 | No | — |
| Read-only `~T` of data, owned lenses, lens results, `linear` or throwing functions | No | No | No | No | — |
| Scheduler / runtime services at the boundary | Rejected (`boundary/no-scheduler`) | Yes (adapter `"scheduler": true`, e.g. `demo-net`), under ABI 3 [by its own rules](host-invariants.md#tasks-on-go); an `!Async` operation takes a context | Yes (suspending mode); an `!Async` operation may give a promise, and an `!Async` entry does | Rejected (`boundary/no-scheduler`) | — |
| Shipped platform adapters (examples) | `portable-cli`, `demo-io`, `restricted`, `sqlite`/`sqlite-repl`, `text-game`, `image-draw`, `game-2d` (ABI 3; `c-android` for `game-2d`) | `portable-cli`, `demo-io`, `demo-net`, `async-cli`, `go-http`, `go-chat`, `worker-queue`, `restricted`, `text-game`, `image-draw` | `ts-node` for `portable-cli`, `demo-io`, `async-cli`, `restricted`, `tea-ui`, `retained-values`, `worker-queue`, `text-game`, `sqlite`/`sqlite-repl`/`sqlite-core`; `ts-browser` for `tea-ui`, `declarative-ui`, `image-draw`, `retained-values` | `wasm-direct-node` for `portable-cli`, `demo-io`, `stepper`; `wasm-direct-browser` for `stepper`, `game-2d` | Playground hooks for `demo-io` and bundled platforms (including `game-2d`) |

### Runtime host notes

These describe the host services each backend/runtime provides directly, beside any hosted
operations a platform declares. A platform can implement arbitrary operations (files,
random, network) in its own host language on any profile that language supports; the shipped
example adapters are the reference, not the limit of the compiler.

- **Reference evaluator** — host options supply `stdout`, `stdin`, `key`, `seed`,
  `readFileSync` and `writeFileSync`; tasks, channels and `sleep` run on its deterministic
  scheduler. Explicit platform operations work through `foreign` hooks (used by the playground
  and compiler tests), not through a CLI adapter.
- **Linear / JS** — the JavaScript runtime host supplies `stdout`, and the bundled default
  platform's `print`/`write` are in the linear native subset. Host-input/file hooks exist in
  the JS runtime but are outside the linear IR's native set; there are no explicit platform
  adapters, tasks, or network operations.
- **TypeScript** — `TsHost` supplies `stdout`, `stdin`, `key`, `seed`, `readFileSync` and
  `writeFileSync`; the Node host implements all of them. In the browser, the host answers
  `input`/`key` requests through `startProgram` and uses in-memory files. Tasks and channels
  use the cooperative scheduler in suspending mode. `async-cli` fetches over HTTP. No shipped TypeScript platform adapter
  implements sockets (`Network.*` is rejected with `unsupported-import`).
- **C (`c-native`, `c-android`)** — runtime capabilities are stdout, stdin/key and files. There is
  no task, channel, or socket runtime; `demo-net` therefore ships only a Go adapter. `c-android`
  uses the same C emitter and boundary ABI 3, compiles each ABI as a shared `libmain.so` loaded by
  SDL's `SDLActivity`, and packages a debug APK or signed release AAB through a generated Gradle
  project (`--target android`; app metadata in `android.json` beside the app).
- **Go (`go-native`)** — runtime capabilities are stdout, stdin/key, files, task/channel
  services and network operations (used by `demo-net`'s Go host).
- **Direct Wasm (standalone `wasm-node`)** — imports provide stdout, `read_line` (stdin is
  enabled only when the target includes the `stdin` feature), and an internal seeded xorshift32
  generator. There are no file, task, channel, or socket imports. The explicit-platform
  products (`wasm-direct-node`, `wasm-direct-browser`) get I/O only through authored hosted
  operations; `wasm-direct-browser` provides no native stdout/stdin/file capability, and neither
  has a scheduler. In the playground, `game-2d` runs through `wasm-direct-browser`, whose host calls
  the by-value frame entries once per frame so the application's `State` crosses as data. On this
  backend a function value in `State` produces a boundary diagnostic; the Reference interpreter
  and TypeScript playground engines still run it.
