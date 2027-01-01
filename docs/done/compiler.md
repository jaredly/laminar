# Laminar compiler: usage, support and restrictions

> **Historical.** For current commands, targets and options, see the
> [command-line reference](../cli.md). Some of what this page describes has been removed, including the
> `wasm32` (Emscripten) target, `--no-default-platform` and `--mode`.

This is the user-facing summary of the compiler as of phase 7 of the
[C code generation plan](c-codegen-plan.md). The design notes live in
[the C backend](c-backend.md), [typed IR](typed-ir.md) and
[ABI-keyed callable representations](done/abi-callable-representations.md).

## Running the compiler

```
bun cli/laminar.ts check <file>
bun cli/laminar.ts emit  <file> --target native -o <artifact-directory>
bun cli/laminar.ts build <file> --target native -o <artifact-directory>
bun cli/laminar.ts emit  <file> --export <name,...> --header <path> [-o <path>]
bun cli/laminar.ts run   <file> [--target native|wasm32|wasm|go|reference|js|ts] [--optimize]
bun cli/laminar.ts emit  <file> --no-default-platform --concrete
bun cli/laminar.ts test  <file> [--dependencies] [--filter <text>] [--target reference|native|go]
# All commands accept --source-root <directory> and --mode pure|dual.
# emit, run, test (and build) accept --type-errors strict|defer; the default is defer.
```

`bun run laminar` is the same command. A file without an application or platform-definition
header normally selects `laminar:default` (except for type modules, published checks, and
library exports). Its top-level expressions form the body of `main`, which returns `()`.
Use `Console.print(String)` or `Console.write(String)` for output. A written `app` header selects
its own platform. Assembled products need an output directory; direct Wasm and JavaScript file
outputs do not. See the [language guide](../language-guide.md#platforms-and-host-operations)
for the target matrix and examples.

Use `--no-default-platform` to compile a headerless file in standalone mode. Standalone `run`
displays its result as JSON. Standalone options such as `--runtime`, `--sanitize`, or `--time`
remain available on their supported targets. The option does not disable an authored platform.
`--target reference` runs the typed-IR evaluator, the semantic reference every backend is
tested against. Errors identify their file, line, column, stage and code.

The programmatic API is `src/compiler.ts`: `checkSource`, `compileSource`,
`buildCompiled` and `compileLibrary`.

One run reports the errors of each independent top-level item, up to 20. An item that uses
something that failed to check is left out, unless a signature says enough about what it uses.
Each error is shown with the source it is about. `--error-format short` prints only the
`file:line:column: stage error [code]: message` line, for tools. Color is used when stderr is a
terminal and `NO_COLOR` is unset.

## Type errors

`run`, `build`, `emit` and `test` report type errors on stderr and still produce a program.
Type, name, ownership and constraint errors become a fatal `trap` where execution reaches the
invalid code: an unused broken definition, an uncalled closure or an untaken branch does not
stop the rest from running. Success therefore does not mean that a program type checks. Use
`laminar check`, which is always strict, or `--type-errors strict` to require that it does.

- A trap cannot be caught by `try`, adds nothing to a throws row, and runs no cleanup or lens
  restoration. It prints `laminar trap [code]: message` and `file:start-end` (source offsets of
  the original error) on stderr, after the output already written. The generic TypeScript and
  JavaScript modules throw an error carrying the same fields.
- A function with a valid declared signature and a bad body stays callable; its arguments are
  evaluated before it traps. Invalid expressions inside a body are replaced where possible, so
  valid paths and earlier statements still run. Some errors widen to the enclosing branch or
  definition, and a definition with no usable interface traps wherever it is used.
- A test that reaches a trap fails, with the original error and its location. Other tests run.
  `rejects` blocks are always checked strictly.
- Syntax errors, import and module graph errors, invalid options, compiler bugs, invalid IR,
  unsupported backend features and a host export without a valid signature still fail.
- At most 20 diagnostics are shown; every invalid region traps regardless.
- Standalone native and Go programs run only the last top-level expression. Platform apps run
  all top-level expressions in order as the body of `main`, on every supported backend.

The programmatic APIs are strict by default. Pass `typeErrors: 'defer'` to recover, and
`onTypeErrors` to receive the retained diagnostics as a `CompileError`; `compileSource`,
`compileLibrary`, `compileLinearWithDiagnostics` and `checkSourceWithItems` also return them
as `diagnostics`. The playground defers and shows the errors beside what compiled.

## Multi-file programs

Every command loads the entry with a filesystem host. `--source-root <directory>` selects the
base for bare imports; its default is the entry directory. `./` and `../` imports use the
importing file's directory. Standalone and bundled default applications can import ordinary
libraries outside that root; custom platforms enforce their package boundaries. `.lm` is appended. Components must
match case exactly; canonical files are checked and linked once, including through symlinks.
See [language rules](type-inference.md#type-modules-and-imports) for syntax, visibility and
transparent representations. Mode and integer policy apply to the whole graph; conflicting
explicit dependency pragmas fail at the import with a note at the dependency's pragma.

`test <file>` runs that file's tests and rejection blocks. `--dependencies` includes each reached
module once in dependency-first traversal order. Tests with equal names in different files are
legal; reports identify the file. `--filter` selects by test name. All reachable production
definitions are checked with either selection. Ordinary execution never runs dependency tests.
Reference failures retain the source of the raised error, including errors inside imported
helpers. Compiled execution failures are attributed to the test's file; compilation diagnostics
retain dependency origins where available.

Source APIs remain synchronous and perform no implicit disk access. `checkSource`, `checkTests`,
`compileSource`, `compileLinear`, `compileLibrary`, `runTests` and `runCompiledTests` accept the
same explicit source/loading context:

```ts
import { checkSource, MemoryModuleHost } from '../src/compiler-core.ts';
const program = checkSource('import Stack\nStack.push(Stack.empty, 1)', {
    source: { id: '/app/main.lm', path: '/app/main.lm' },
    sourceRoot: '/app',
    host: new MemoryModuleHost({
        '/app/Stack.lm': 'type Stack(a) := List(a)\nimpl Stack { const empty = Stack.([])\nfn push(s, x) { let Stack.(xs) = s\nStack.([x, ...xs]) } }',
    }),
});
```

The platform-neutral `src/modules.ts` also exports `analyzeProgram`, `checkProgram` and
`checkProgramTests`, taking a root `{ id, path, text }` plus loading options. A custom host
returns canonical source IDs, display paths and text, enforcing exact requested spelling.
The Node-only `createFilesystemModuleHost` lives in `src/module-filesystem.ts`. Browser callers
can use `MemoryModuleHost`; the single-file browser editor still reports
`import-loader-required` for imports. Omitting loading options preserves legacy single-source
identities and host ABI spellings.

Host libraries select definitions and members declared in the root file, including its private
helpers. Such an export may call imported generics and return imported nominal handles. Explicit
host export selection does not bypass dependency privacy. Module handle names use readable
nominal paths and an identity digest to distinguish equal basenames, without exposing canonical
filesystem paths. Export symbols remain valid C identifiers and collisions are diagnosed.

Reference, C, Go, Wasm and linear/JS entry points share module loading. Existing backend limits
remain: linear/JS is pure-only and still rejects dependency effects (`#need`) and checked error
handling. The multi-file execution samples exercise those effects on reference, C, Go and Wasm;
the compatible pure sample also runs on linear/JS.

## Targets and their assumptions

| Target | Emits | Built with | Runtime profile |
| --- | --- | --- | --- |
| `native` (default) | C11 | the installed `clang` | `native` |
| `wasm32` | C11 | `emcc` (Emscripten) | `emscripten-node` |
| `go` | Go | `go` | `go` |

A target is described from the toolchain that builds it (`src/backend/host.ts`):
the native triple, pointer width and byte order come from clang, never from the
machine running the compiler. Emitted C is strict C11 (`-Wall -Wextra -Werror
-pedantic` clean) and assumes `int64_t` for `Int`, IEEE-754 `double` for `Float`,
`uint32_t` for `Char`, `_Bool` for `Bool`, and a hosted C library. It links only the C standard library and `libm`
(`-lm`, for `floor`, `copysign`, `isnan` and friends). There is no separate
runtime library: allocation (`malloc`/`free`, counted so leaks trap), traps
(`abort`), strings and host I/O are emitted into each program as needed. Go output
needs only the standard library. A browser Emscripten profile exists as a
compile-time target with stdout but no stdin; it is not executed.

## Builtin member resolution

[Type-owned builtins](../builtin-modules.md) use qualified source names such as
`Vector.size`, `Float.fromInt` and `Char.code`. CLI check/test/run/emit, module loading and
browser-safe `checkSource`/`compileLinear` share that interface without synthetic imports.
First-class members and direct calls resolve to the existing native IDs (`native/size`, etc.),
so specialization, checked errors, ownership and capability checks retain their native contracts.
The old global source names are removed; runtime import names remain stable.

## Receiver method calls

A known nominal receiver may call a visible member as `r.m(a)`, equivalent to `T.m(r, a)`.
Temporary values and chains work, evaluating each receiver once. Imported opaque types and
builtin receivers use the same direct-call lowering: `"abc".charList()` selects `native/charList`,
and a Float's `.round()` preserves `Float.round`'s checked `IntConversion` error. Use the
conversion's actual owner; an Int does not acquire `Float.fromInt` as a method.

The receiver follows the existing parameter ownership policy; lens-first members remain
qualified (`Vector.size(~v)`). Methods may return lenses. Structural or unresolved place
receivers keep function-field behavior, and `(r.m)(a)` explicitly calls a field. Bare `r.m`
does not capture a receiver. Missing and ineligible members report `unknown-member` and
`method-not-callable`; non-nominal temporaries report `method-receiver`. A record field/function
member collision reports `member-field-collision` at declaration.

CLI commands and browser-safe APIs share these rules. Methods introduce no runtime dispatch,
wrappers, capabilities or backend restrictions beyond the equivalent qualified call. See
[receiver inference](type-inference.md#receiver-method-calls) and the
[executable example](../../examples/method-calls.lm).

## Supported language

Everything the checker accepts compiles and matches the reference, except the
backend restrictions listed below. That includes:

- `Int`, `Float`, `Char`, `Bool`, `String`, [unsigned words](#unsigned-words), unit and tuples, with ordinary and type-changing
  updates (`x := ...`), persistent aliases, computed aliases, scattered tuple
  lenses, and `aslens` restoration patterns.
- Top-level definitions, generic definitions (specialized per use), recursion,
  first-class affine closures, typed indirect calls, and branch joins of callables
  and lenses.
- User unions and the builtin `List` and `Option`: construction, matching,
  borrowed matching and constructor patterns.
- Vectors: `[:a, b:]` literals, `Vector.array(n, init)`, `Vector.size(~v)` and index lenses
  (`v[i] := x`, `dup(~v[i])`, `f(~v[i])`, `v[i][j]`). An index is an `Int` and must be
  in range, and `Vector.array` needs a non-negative length; otherwise the program traps. A vector owns a heap element buffer (C: pointer, length and capacity,
  allocated through the counted allocator; Go: a slice). `dup` copies every buffer
  it reaches.
- Strings: literals, interpolation of `String`, `Char`, `Int`, `Float` (ECMAScript
  formatting, so `2.0` shows as `2`) and `Bool` parts, and literal patterns.
- Every registered runtime import (`src/runtime-imports.ts`): arithmetic and
  comparisons, the conversions `Float.fromInt`, `Float.round`, `Float.floor`, `Float.ceil`, `Float.trunc`,
  `Char.code` and `Char.fromCode`, `heapsize`, `fst`, `dup`, `String.charList`, `print`,
  `getInput`, `Vector.array`, `Vector.size`, `Vector.swapElements`, `Vector.slice`, `readBytes` and `writeBytes`, plus the vector syntax imports `[]`, `[::]` and
  `[:push:]`.

## Assigning from the vector being assigned to

An index lens borrows its vector, so an assigned value cannot normally use the same vector.
It can when it only reads it, through `dup(~place)` or `Vector.size(~place)`:

```lm
buf[i] := dup(~buf[j])
v[Vector.size(~v) - 1] := dup(~v[0]) + dup(~v[1])
```

Such an assignment means the same as reading first:

```lm
{ let index = i
  let value = dup(~buf[j])
  buf[index] := value }
```

The destination's indexes run first, left to right and once each, then the value. Only then
is the destination focused, so an out-of-range destination traps after the value has run,
and a value that traps leaves the vector as it was. `i` and `j` may be equal. No element is
held while the value runs. An assignment whose value does not read the destination's vector
is unchanged: its destination is checked before its value runs.

Any other use of the destination's root in the value, such as passing `~buf` to a function,
borrowing a part of it with another lens or assigning to it, is still `alias-conflict`, and
needs a `let` of its own. The same holds for a program that binds `dup` or `size` itself.

## Self tail calls

Neither compiled target relies on the target compiler or its stack for a function that ends
by calling itself: C and Go both lower such a call to a loop. Every argument of the next
call is evaluated before any parameter changes. This holds at any optimization level, so a
recursive function can stand in for a loop of any length.

The call may sit inside any nesting of `if` and `match`, including one that a `let` body ends with,
and may throw. The call must be the last thing the function does, which is judged on the lowered function,
with all of its cleanup in place. It stays an ordinary call, using stack on each step, when:

- its result is used, as in `n + sum(n - 1)`;
- **something is dropped after it**, such as a string or buffer that the function still
  owns and does not pass on, or a temporary that the call lends to a shared parameter (see
  below). Pass the value on, replace it before the call, or end its scope first. Go has no
  drops, so such a function may loop there and not in C. A value that holds nothing on the heap,
  such as a record of numbers, is never dropped. Without `--optimize`, passing on a shared
  parameter that does hold something is also a temporary, which is dropped after the call;
- a lens must be ended after it, as when it is given `~Vector.slice(...)`, `~v[i]` or another lens
  that has something to restore. A lens parameter that is passed on whole has nothing to restore,
  even if the function wrote through it: what it wrote is stored before the call. A lens on a
  part of what it is of, such as `~state.count`, may still be copied there and back in C;
- in C, it is given a lens on a local, which points into the frame that a loop would
  reuse. Go's local outlives its pass, so there the call loops;
- its error is caught, or changed on the way out, rather than passed straight on;
- it is a closure that captured something, or it calls itself through a function value.

A shared parameter is lent: the caller keeps its own value, and drops any temporary it passed for the
parameter after the call. A function that keeps such a parameter, by returning or storing it on every path
that returns, or by taking it apart to rebuild the same type, is instead handed a reference, which the
callee drops. So a self call is a loop when it passes a fresh value to a parameter the function keeps, as
`build(n - 1, [n, ...acc])` does, and when it only lends what it was lent. It is not a loop when it lends a
temporary to a parameter the function does not keep, as `temp(n - 1, [n])` does, because the caller drops
the temporary after the call. Only optimized builds hand parameters over. A `--hot-reload` build lends
every parameter, so the first example is not a loop there.

In C, dropping a boxed value also loops over the last field of its own type, so a list of any length is
freed in one frame. A tree's other branches are dropped by nested calls.

Only calls of a function to itself are looped, not mutual recursion. The reference evaluator
has no stack limit of this kind, but stops at a step limit.

## Moving elements without copying

Copying stays explicit: `dup` is the only operation here that copies a buffer. Two others
move owned values, including values that could not be copied.

- **Replace:** an assignment is an expression whose value is what it replaced, which the
  caller then owns. `let mut old = v[i] := new` moves `new` in and the element out, and works
  on any place. It needs no import; where a function is wanted, it is one line:

  ```lm
  fn replace(~place, mut value) { place := value }
  ```

  There is no way to move an element out and leave nothing: a vector's elements are always
  full, so moving one out takes something to put in, such as an empty vector or a spare
  case of a union.

- **Swap:** `Vector.swapElements(i, j, ~v)` exchanges two elements of one vector, or of a view.
  It traps unless both indexes are in range, and equal indexes change nothing. It cannot be
  written as a function of two element lenses, which would borrow `v` twice. Two separate
  places need no import: with `fn replace` above, hold one while the other moves into it.

  ```lm
  fn exchange(~a, ~b) {
      let mut held = replace(~a, [::])   // any value of the type
      a := replace(~b, held)
      ()
  }
  ```

## Unsigned words

`U8`, `U32` and `U64` are unsigned integers of 8, 32 and 64 bits. There are no implicit
conversions between them, `Int` or `Float`. They are `Numeric` and `Ordered`.

| Operation | Behaviour |
| --- | --- |
| `+ - *`, `-x` | wrap modulo 2 to the width |
| `/`, `%` | unsigned; trap on a zero divisor |
| `< > <= >=`, `== !=` | unsigned comparison |
| `bitAnd(a, b)`, `bitOr(a, b)`, `bitXor(a, b)`, `bitNot(a)` | within the width |
| `bitShiftLeft(a, n)`, `bitShiftRight(a, n)` | `n` is an `Int`; `bitShiftRight` fills with zeros; `n >= width` gives 0; `n < 0` traps |
| `bitRotateLeft(a, n)`, `bitRotateRight(a, n)` | `n` is an `Int`, taken modulo the width; a negative `n` rotates the other way |
| `U8.fromInteger(x)`, `U32.fromInteger(x)`, `U64.fromInteger(x)`, `Int.fromInteger(x)` | `x` is an `Int` or a word; the result equals it modulo 2 to the result's width |

Conversions never trap. Widening a word zero-extends it, widening an `Int` into a `U64`
keeps its bits, so `U64.fromInteger(-1)` is the largest `U64`, and `Int.fromInteger` of that is `-1`. To turn a
word into a `Float`, go through `Int`: `Float.fromInt(Int.fromInteger(x))`, which reads a `U64` of 2^63 or
more as negative. There is no conversion from a `Float` to a word except through `Int`.

A number literal without a point can be a word, as it can be an `Int` or a `Float`. It must
be in the type's range, so `-1` is not a `U32`; write `U32.fromInteger(-1)` or `0xffffffff`.
Literals keep their digits exactly through checking and compilation, over the whole `U64`
range. Hexadecimal literals (`0xff`) are integer literals of any integer type. As for
`Int`, a literal that nothing decides is an `Int`, so `fn low(x) { bitAnd(x, 0xff) }` needs
a signature such as `(U32) => U32`. A definition with no literals stays generic:
`fn mix(a, b) { bitXor(a, b) }` works at each word type.

A `Vector(U8)` is packed, one byte per element, in C (`uint8_t *`) and Go (`[]uint8`).
Host exports pass words as `uint8_t`, `uint32_t` and `uint64_t`.

## Byte buffers and views

A `Vector(U8)` is a packed byte buffer. Binary files are read and written without any
decoding:

| Import | Behaviour |
| --- | --- |
| `readBytes(path)` | the bytes of the file, as a new `Vector(U8)`; traps if it cannot be read |
| `writeBytes(path, ~bytes)` | replaces the file; only reads `bytes`, which may be a view |
| `Vector.slice(start, end, ~v)` | a lens on elements `[start, end)` of `v`, for any element type |

`writeFile` still takes a `Vector(Int)` of byte values.

A view is a `Vector` over its owner's storage, so everything that reads or writes a
vector's elements works on one: `Vector.size(~s)`, `s[i]`, a function taking `~s`, and another
`Vector.slice`. Nothing is copied; `dup(~s)` is the explicit copy.

- **Bounds:** `0 <= start <= end <= Vector.size(~v)`, else it traps. An empty view is allowed,
  including at the end and of an empty vector.
- **Lifetime:** a view is a lens, so the ordinary lens rules apply. It cannot be stored,
  captured by a closure, moved out, or returned unless its owner is a `~` parameter.
- **Invalidation:** the owner is exclusively borrowed while a view lives, so it cannot be
  replaced by a longer vector, or read or written another way. This also means that two
  views of one vector cannot be live together, even if they do not overlap: to move bytes
  between two parts of a buffer, view one range that holds both.
- **Mutation:** elements may be read and written. The view itself may not be replaced:
  `s := Vector.array(n, x)`, where `s` is a view, type-checks like any vector assignment, since
  the type does not say that `s` is a view, and traps at run time, whatever `n` is.

Each view allocates a small header in C. Its elements are never copied.

Wider loads and stores are ordinary functions over bytes, as in `test/byte-buffers.test.ts`:

```lm
load32LE :: (Int, ~Vector(U8)) => U32
fn load32LE(at, ~b) {
    let b0 = U32.fromInteger(dup(~b[at]))
    let b1 = bitShiftLeft(U32.fromInteger(dup(~b[at + 1])), 8)
    let b2 = bitShiftLeft(U32.fromInteger(dup(~b[at + 2])), 16)
    let b3 = bitShiftLeft(U32.fromInteger(dup(~b[at + 3])), 24)
    bitOr(bitOr(b0, b1), bitOr(b2, b3))
}
```

## Backend restrictions

Programs the checker accepts but a backend rejects, each with a tested
diagnostic (`test/corpus.test.ts`, *backend restrictions*):

- Interpolating a part that is not a scalar (tuples, lists, variants). The evaluator uses JavaScript `String(...)` text for these.
- An entry whose result is a function, or contains one: the test entry adapter
  only prints data.
- `getInput` on a runtime without stdin (browser Emscripten).
- Host exports: lens parameters and results, generic exports without type
  arguments, and any non-C target.

Programs the checker rejects are not backend restrictions; the corpus keeps them
apart (*negative checker results*).

## Lens support and defensive diagnostics

Borrowed constructor patterns, persistent aliases of computed lenses, and matching
on borrowed lenses are supported. For example, each of these programs checks and
emits C:

```lm
{let xs = [1, 2]
 let [head, ...tail] = ~xs
 dup(~head)}
```

```lm
{let pair = (1, 2)
 let a = ~fst(~pair)
 a := 3
 dup(~a)}
```

```lm
{let xs = [1, 2]
 match ~xs {
   [] -> 0
   [head, ...tail] -> dup(~head)
 }}
```

Borrowed-pattern normalization expands constructor aliases and borrowed matches
before inference; computed aliases have their own checking path. The inferencer
retains defensive diagnostics named `unsupported-lens-pattern`,
`unsupported-alias` and `unsupported-lens-case`, but their presence does not
establish a source-language restriction. No source example is currently confirmed
to reach these guards through the normal compiler pipeline. They should not be
listed as parser-only features; a reproducible example reaching one would identify
a checker gap to investigate separately from C backend restrictions.

## Host exports

`emit --export` and `compileLibrary` produce a C library and header. `Int`
(`int64_t`), `Float` (`double`), `Char` (`uint32_t`, which the host must keep a
Unicode scalar value), `U8`, `U32`, `U64` and `Bool` pass by value, strings as length-delimited buffers, and other values as
opaque owned handles with explicit disposal. See
[the C backend](c-backend.md#phase-7-host-exports) for the ABI.

An export may name a [member](type-inference.md#impl-blocks), as in `Point.add`. Its default
symbol is `laminar_Point_add`: each dot becomes `_`, here and in the handle names of nested types.
Two things that this gives one symbol are refused. An exported
[constant](type-inference.md#constants) is a function of no arguments that returns a new value at
each call.

## Inspecting artifacts

- `emit` writes the generated C or Go to stdout or `-o`. Symbol names are
  deterministic for a program and target.
- Go output retains source function, parameter and local names. Specializations
  get descriptive suffixes (`step_thin`, `step_scattered`, `id_int`); shadowed
  bindings and storage versions get numeric suffixes. Go keywords and generated
  helper names are disambiguated. Unnamed compiler temporaries keep generated names.
  Locals are declared at their materialization points; cells shared by branches or
  restoration closures are declared in their nearest common scope.
  Immutable copies and simple pure temporaries are simplified; folded constants
  wrap for `Int` and keep double precision for `Float`. Calls and mutable loads retain
  their evaluation order.
- `emit --concrete` prints the verified concrete IR the backends consume: layouts,
  call ABIs, callable records and code.
- For Wasm, `emit --target wasm32 -o program.c` gives the C that `emcc` builds;
  build it yourself with `emcc -std=c11 program.c -o program.js -sENVIRONMENT=node`
  to inspect the `.js`/`.wasm` pair, or let `run --target wasm32` build it.
- `run` builds in a temporary `laminar-build-*` directory and removes it
  afterwards. A failed build keeps it and names it in the error.
- Test runs keep `laminar-c-*` and `laminar-go-*` directories for failed builds,
  traps and mismatches, with the source, exact command arguments
  (`build.json`, `c-runtime.json`) and observed tool versions.

## Testing

- `bun run test` runs all regression tests with four isolated Bun file workers.
  The corpus runs on the typed-IR reference and the
  value-passing `linear` backend ([linear-ir.md](linear-ir.md)), and every case's C and Go emission is
  checked. Pass a file or Bun flag after the script name to narrow or configure
  the run, for example `bun run test test/linear-ir.test.ts`.
- `bun run test:serial` runs the same suite in one process for diagnosis. A direct
  `bun test` invocation uses Bun's own defaults.
- `bun run test:execution ./test/corpus` builds and runs the corpus natively
  (sanitized `-O0` and plain `-O2`) and on Go.
- `bun run test:execution ./test/host-exports.test.ts ./test/compiler.test.ts`
  runs command-line builds and native host programs, plus Wasm host programs
  when Emscripten is available.
- `bun run test:full` includes TypeScript, regression, compiled execution, and
  algorithm validation. [Test tiers](architecture.md#tests)

The backend workflow uploads per-file regression durations as the
`backend-regression-timings-<attempt>` artifact. Compatible timings from a previous
successful regression run help Bun schedule the same set of files.

### Opaque value output and hosts

Normal results, assertion strings and test output redact opaque values recursively, including
through imports and generic helpers. The reference and TypeScript evaluators include redacted
operands in assertion failures. C, Go and Wasm retain their fixed assertion failure message;
linear/JS currently does not support `assertEqual`. Compiler IR/code output and host ABI
reflection are implementation interfaces and can expose layouts. The existing owned-handle
ABI and explicit disposal functions are unchanged. Module execution tests cover reference,
pure linear/JS, C with ASan/UBSan, optimized C, Go, Wasm under Node, and TypeScript under Bun
and Node. See [opaque language rules](type-inference.md#opaque-types).
