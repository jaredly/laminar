# The TypeScript backend

The TypeScript backend lowers verified generic typed IR (`TypedProgram`) directly to a
standalone ES module. Unlike the C, Go, Zig and Wasm backends it does not use
`ConcreteProgram`, specialization, or representation analysis: it compiles what the
reference evaluator interprets. The output keeps definitions generic and readable, has
one import (the runtime's throw vocabulary, a sibling `errors.ts` copied from
`src/runtime/errors.ts` and written wherever the module is: `buildTs`, `buildTsPackage`,
`compileTs().supportFiles`, the CLI's `emit -o`/`build`/`run`, and the boundary's
`laminar_generated/errors.ts`), and runs under Bun, Node, Deno, browsers, and edge runtimes
after `tsc` emits JavaScript.

The backend contract forbids evaluating Laminar code instead of running generated code.
The runtime in `src/backends/ts/runtime.ts` is hand-written and independent of
`eval-typed.ts`; the differential gate compares the two.

## Quick start

```ts
import { checkSource, compileTs } from './src/compiler.ts';

const program = checkSource('{let x = 41\n x + 1}');
const { code } = compileTs(program);
// `code` is a complete module exporting `main(host?)`.
```

`compileTs(program, options)` accepts:

| Option    | Meaning                                                                         |
| :-------- | :------------------------------------------------------------------------------ |
| `ints`    | `'default'` (checked `number`) or `'exact'` (64-bit `bigint`).                  |
| `debug`   | Emit the debug checks in §10 of the plan. Tests use debug mode.                 |
| `exports` | Emit a **library module** exporting named definitions instead of only `main()`. |

The file header pragma `// laminar: ints exact` (or `default`) is preserved as
`TypedProgram.ints`. Passing a conflicting `ints` option is an `ints-mismatch`
diagnostic.

### Command line

```bash
laminar emit program.lm --target ts -o program.ts
laminar emit program.lm --target ts --ints exact
laminar run  program.lm --target ts
laminar run  program.lm --target ts --ints exact
```

`--target ts` bypasses `detectTarget`. `run` compiles the program, writes a temporary
module plus a runner, executes it with the current runtime (`bun` or `node`), and prints
the result protocol. `--ints` is accepted only with `--target ts`. `laminar test
--target ts` is not routed yet (Phase 9).

With type errors deferred (the default; see [type errors](done/compiler.md#type-errors)),
reaching invalid code throws `LaminarTrap` with `code`, `message` and `source`.
`compileTs` takes an already checked program, so pass `typeErrors` to the check.

## Generated module

A program module contains, in order:

1. the inlined runtime and numeric dictionaries;
2. nominal type declarations (`type N_Name<…> = …`) and any prelude declarations;
3. one generic TypeScript function per reachable Laminar definition;
4. `disposalCount()`, `main(host?: TsHost)`, which runs the program's entry, and
   `startProgram(host?)`, a generator that yields host requests for an embedding host.

A library module (with `exports`) contains the same first three parts, followed by one
`export function` per requested definition. It has no `main`/`disposalCount`, and
`export type N_…` aliases are exported too. Definitions the exports reach remain internal.

Generated code uses **erasable syntax only** — no enums, namespaces, or parameter
properties — so Node runs the `.ts` directly and `tsc` can emit both `.js` and `.d.ts`.
The strict compiler settings are `target: ES2022`, `module`/`moduleResolution:
NodeNext`, `strict`, `erasableSyntaxOnly`, `isolatedModules`, and `noImplicitReturns`
(see `tsCompilerOptions` in `src/backends/ts/build.ts`).

### Result protocol

`resultProtocol(value)` (exported by every generated module) is the host-facing shape
used by tests and `laminar run --target ts`:

- records become arrays of field values in name order;
- tagged values (nominal types, lists) become `{ tag, items }`;
- vectors become arrays;
- `Char` becomes a one-character string;
- an exact `Int` becomes `{ bigint: "…" }`. `laminar run --target ts` prints an exact
  `Int` that fits in a `number` as a number, as the reference does.

## Integer modes

Whole-program selection is the supported scope. There is no per-definition mixing
(see `ts-per-definition-integers-plan.md`).

### Default: a checked `number`

`Int` is a `number` that must stay within ±(2^53 − 1). Arithmetic checks results with
`Number.isSafeInteger`; a result outside the range stops the program with the `int-range` trap rather
than rounding. This is a current limitation, not the intended behavior (see
[Runtime failures](language-guide.md#runtime-failures)). `/` and `%` raise the checked
`DivisionByZero` error, unless the divisor is a literal other than zero. No operation leaves `-0`.
A literal or pattern outside the range is a compile error naming exact integers.

### Exact: a wrapping `bigint`

`Int` is a `bigint`; `+`, `-`, `*`, `/`, `%` and negation wrap through
`BigInt.asIntN(64, …)`. `U64` is always `bigint` in both modes.

### Dictionaries

A generic definition that performs arithmetic or bit operations on a type variable
takes an extra `Num<T>` parameter. Known operand types emit the operation inline with no
dictionary. A bound alone does not add one. First-class references snapshot the
dictionaries they were built with.

## Public exports and packages

Export named top-level definitions with ordinary generic signatures:

```ts
const { code } = compileTs(checkSource(librarySource), {
    exports: [
        { name: 'id' },
        { name: 'add', typeArguments: [{ tag: 'con', name: 'Int', args: [] }] },
    ],
});
```

The whole-program integer mode decides the public representation: default `Int` exports
as `number`, exact `Int` as `bigint`.

- **Generics.** A generic definition with no numeric dictionary is exported generically
  (`export function id<T0>(a0: T0): T0`). A generic definition that needs a numeric
  dictionary must name the type arguments it is instantiated at; otherwise compilation
  fails with a `ts-export` diagnostic.
- **Incoming `Int`.** A default-mode `Int` parameter is checked with `checkedInt`
  (`Number.isSafeInteger`, normalizing `-0`) and traps `int-range` if unsafe. An
  exact-mode `Int` parameter is wrapped with `BigInt.asIntN(64, …)`.
- **Rejected at the boundary.** Exports that can throw, need dependencies, have a lens
  parameter or result (including inside a returned function), or return a linear closure
  that a host could drop. Letting a TypeScript caller pass its own `Lens<R, W>` would
  require a backend contract revision.
- **Names.** The public name must not collide with another export, `main`,
  `disposalCount`, or a name the inlined runtime exports (`Char`, `Vector`, `LaminarTrap`,
  `createRuntime`, `resultProtocol`, the numeric dictionaries, and so on).

A top-level `const` is built the first time it is read, once for the loaded module, and kept deeply
frozen: every read in the program is that one object, which nothing can change through any alias. An
exported constant gives its host an independent copy of the value.

`Char` and `Vector` are exported by the inlined runtime, so a consumer can construct
them (a `Char` takes a code point). Nominal type aliases are exported as `N_<Name>`.
Library modules cannot use type-free JavaScript emission. An export that performs
`!Async` runs its own scheduler and gives a promise.

## Tasks and suspending mode

A program that uses `async`, `chanNew`, `chanSend`, `chanRecv`, `sleep`, or a hosted operation declared `!Async`
compiles in **suspending mode** automatically; pass `{ suspending: true }` to select it
for a host that cannot block synchronously (a browser). Every Laminar function and lens
`finish` becomes a generator, and calls delegate through `rt.call`. The runtime holds a
cooperative scheduler that matches the reference evaluator's order: a task runs until it
blocks, ready tasks run in arrival order, channels are unbuffered, and `sleep` advances
simulated time only when nothing is ready. When every task is blocked, the module traps
`deadlock`; the program still ends when the main task returns.

A task is a `SchedulerTask`: its generator, its dependency context, which the scheduler saves and
restores when it switches, and whether it is cancelled. Cancelling throws the reserved case into the
generator (`Generator.throw`) at the wait it is in, or at its next one, so it unwinds through the same
`catch` blocks as a checked error. A cleanup that may wait runs between `rt.mask(1)` and `rt.mask(-1)`,
and is told nothing. See the [async plan](done/async-plan.md).

A hosted operation declared `!Async` goes through `rt.waits`, which gives it an `AbortSignal` and, if it gives a promise,
parks the task until that is settled. An exported entry (`rt.runAsync`) runs in real time: when nothing is ready it waits
for the first sleep to end or operation to be done, and while tasks keep each other busy it still gives the host a turn every 10
milliseconds. `main`, `startProgram`, and an export that does not perform `!Async` keep simulated time, and trap `host-promise`
if they are given a promise. Self tail
calls keep the iterative continuation, so a tail-recursive task does not grow the JavaScript stack.
Network services (`listen` and friends) and sockets remain unsupported.

### Embedding hosts

Besides `main(host?)`, a generated program exports `startProgram(host?)`, a generator
that yields `{ op: 'input' }` and `{ op: 'key', milliseconds }` requests. An embedding
host drives it with `.next(reply)` exactly as it drives the evaluator, so browser input
does not need a synchronous stdin. The web playground uses this to run compiled output.

`compileTsJavaScript(program)` (in `src/backends/ts/javascript.ts`) emits the same
program without type syntax and evaluates it against the runtime module. The embedding
host supplies the runtime's exports as free variables, so no TypeScript transpiler is
needed in a browser. It is what the playground's **Compiled TypeScript** run mode uses.

### Declarations and a package consumer

`buildTsPackage` in `src/backends/ts/build.ts` proves the package boundary end to end:
it writes the module and an npm `package.json`, runs `tsc` with `declaration: true`,
symlinks the package into a consumer's `node_modules`, strictly type-checks a consumer
against the emitted `.d.ts`, then runs the consumer under Bun and Node. The Phase 8 gate
(`test/ts/phase8.test.ts`) uses it for both integer modes and checks the emitted
declarations and consumer output.

```ts
import { add, keep, LaminarTrap } from 'laminar-ts-sample';

add(2, 3); // number
keep(2 ** 60); // throws LaminarTrap('int-range')
```

## Runtime and host

The runtime holds lens constructors (`slot`, `element`, `part`, `ref`, `cell`, `lent`, `scoped`,
`tupleLens`, `constructorLens`), `Char`, `Vector`, numeric dictionaries, structural
equality, deep copy, display, the ambient dependency context, `LaminarTrap` /
`LaminarThrow`, and the natives. It imports nothing platform-specific. A shared read of a plain
binding or dependency (`#x`) creates an alias. An owned read, such as an explicit `dup`/`!` or
the implicit copy of a plain value into `mut` storage, uses a private copier for the value's type.
The copier shares immutable scalars, allocates fresh writable containers, and uses `rt.copy`
for parts whose runtime shape remains unknown, including closures.

A lens on a part of a value is a pointer: `slot` holds the object and the key, `element` the vector
and the index, and a write changes the object in place. Lending a lens on passes the same pointer.
A local variable is not in an object, so a lens on a whole local is a `ref`, a pair of closures over
the JavaScript variable. A lens made of lenses (`~(a, b)`) has no object either, so `part` picks the
lens to use. Only a computed lens, a slice, and an aggregate that has one, have something to run when
they end, and lowering (`lower/endings.ts`) decides which lenses those are.

A match through a lens keeps the matched object in a `const`, and each name in the pattern is a slot of it:
in `[item, ...rest]`, `item` is `cell.items[0]` and `rest` is `cell.items[1]`. Nothing is copied out or put
back, so a tail call in the arm is a jump. `rt.target` gives the object. For a lens made of lenses it gives a
stand-in whose items read and write those lenses. Only an arm that leaves another type than it matched works
on copied parts, and writes one new value when it ends.

Host services arrive as `TsHost` (all optional): `stdout`, `stdin`, `key`, `seed`,
`readFileSync`, `writeFileSync`. A missing service traps. `hosts/node.ts` implements
the Node/Bun host with raw byte I/O, synchronous key input that blocks until a byte or
EOF, and files. `hosts/browser.ts` takes synchronous input callbacks and optional
virtual files. A browser that cannot block synchronously drives `startProgram` instead;
it answers `input` and `key` requests as the evaluator's host does.

## Checks

Release mode emits only real program behaviour: `unmatched-case`, `int-range`,
`slice-integrity`, and the checked domain failures (arithmetic, conversion, bounds, `assert`, and
`panic`), which raise checked errors. Debug mode (`debug: true`) additionally checks reads from
empty places, double restoration, affine closure use/disposal, fullness of restored places, and
owned lenses leaked by a function. Traps bypass language cleanup and are never caught by
`try`; only `LaminarThrow` runs unwinding and handlers.

## Limits

- **Network operations are platform operations.** `async-cli` has `Http.fetch`, but no TypeScript platform adapter
  implements sockets (only `demo-net`'s Go adapter does), so `Network.listen` and friends fail early with
  `unsupported-import` in every mode. Channel and task services are supported in suspending
  mode; forcing direct style (`{ suspending: false }`) rejects them.
- **Direct style requires synchronous hosted operations.** A platform's hosted operations are
  ordinary imports from its host module, and `demo-io`'s ts-node adapter blocks on stdin for
  `Console.getInput` and `Console.waitKey`. Use suspending mode for a host that cannot block:
  generated code yields `input` and `key` requests instead, as the playground does.
- **JavaScript stack.** Self tail calls become loops, but deep non-self recursion
  still hits the JavaScript stack limit and is reported as `stack-overflow`.
- **Lenses stay internal.** They are not part of a public export signature.
- **Numeric range.** Default `Int` stops with the `int-range` trap outside ±(2^53 − 1). This is a
  current limitation, not intended behavior, and it applies even when the throws row is empty. Use
  exact integers for 64-bit range or wrapping.

## Testing

- `test/ts/phase*.test.ts` are the per-phase gates. They lower the named corpus,
  strictly check generated modules in batches with the pinned `tsc`, and execute every
  module under Bun and Node against the reference evaluator in both integer modes.
- `test/ts/phase6-corpus.test.ts` runs every corpus family; its manifest
  (`phase6-coverage.json`) enumerates claimed names with no remaining deferrals.
- `test/ts/phase8.test.ts` covers exports, the declaration/package consumer, the CLI,
  and selection of the shared `ts` backend.
- `test/ts/phase9.test.ts` covers all task samples in both integer modes and runtimes,
  deep tail recursion in a task, the channel-wrapper case, deadlock traps, the
  `startProgram` host protocol, and the type-free JavaScript embedding.
- `buildTs` retains generated sources, `tsconfig.json`, `commands.json`, and
  `failure.txt` in a `laminar-ts-*` temporary directory on failure.
- CI runs `bun test test/ts` as a required, never-skipped gate.
