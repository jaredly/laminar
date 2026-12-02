# The TypeScript backend

The TypeScript backend lowers verified generic typed IR (`TypedProgram`) directly to a
standalone ES module. Unlike the C, Go, Zig and Wasm backends it does not use
`ConcreteProgram`, specialization, or representation analysis: it compiles what the
reference evaluator interprets. The output keeps definitions generic and readable, has
**no imports**, and runs under Bun, Node, Deno, browsers, and edge runtimes after `tsc`
emits JavaScript.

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

| Option    | Meaning                                                                          |
| :-------- | :------------------------------------------------------------------------------- |
| `ints`    | `'default'` (checked `number`) or `'exact'` (64-bit `bigint`).                   |
| `debug`   | Emit the debug checks in §10 of the plan. Tests use debug mode.                  |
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

## Generated module

A program module contains, in order:

1. the inlined runtime and numeric dictionaries;
2. nominal type declarations (`type N_Name<…> = …`) and any prelude declarations;
3. one generic TypeScript function per reachable Laminar definition;
4. `disposalCount()` and `main(host?: TsHost)`, which runs the program's entry.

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
`Number.isSafeInteger`; a result outside the range traps with `int-range` rather than
rounding. `/` and `%` raise the checked `DivisionByZero` error. No operation leaves `-0`.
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

`Char` and `Vector` are exported by the inlined runtime, so a consumer can construct
them (a `Char` takes a code point). Nominal type aliases are exported as `N_<Name>`.

### Declarations and a package consumer

`buildTsPackage` in `src/backends/ts/build.ts` proves the package boundary end to end:
it writes the module and an npm `package.json`, runs `tsc` with `declaration: true`,
symlinks the package into a consumer's `node_modules`, strictly type-checks a consumer
against the emitted `.d.ts`, then runs the consumer under Bun and Node. The Phase 8 gate
(`test/ts/phase8.test.ts`) uses it for both integer modes and checks the emitted
declarations and consumer output.

```ts
import { add, keep, LaminarTrap } from 'laminar-ts-sample';

add(2, 3);              // number
keep(2 ** 60);          // throws LaminarTrap('int-range')
```

## Runtime and host

The runtime holds lens constructors (`ref`, `project`, `borrow`, `cell`, `scoped`,
`tupleLens`, `constructorLens`), `Char`, `Vector`, numeric dictionaries, structural
equality, deep copy, display, the ambient dependency context, `LaminarTrap` /
`LaminarThrow`, and the natives. It imports nothing platform-specific.

Host services arrive as `TsHost` (all optional): `stdout`, `stdin`, `key`, `seed`,
`readFileSync`, `writeFileSync`. A missing service traps. `hosts/node.ts` implements
the Node/Bun host with raw byte I/O, synchronous key input that blocks until a byte or
EOF, and files. `hosts/browser.ts` takes synchronous input callbacks and optional
virtual files; asynchronous browser input and scheduling are Phase 9.

## Checks

Release mode emits only real program behaviour: `unmatched-case`, `int-range`,
`slice-integrity`, checked arithmetic, conversion, bounds, `assert`, and `panic`
failures. Debug mode (`debug: true`) additionally checks reads from empty places,
double restoration, affine closure use/disposal, fullness of restored places, and owned
lenses leaked by a function. Traps bypass language cleanup and are never caught by
`try`; only `LaminarThrow` runs unwinding and handlers.

## Limits

- **No tasks or channels yet.** Detached calls and `chanSend`, `chanRecv`, `sleep`,
  and other task/channel/network services fail early with `unsupported-import`.
  Suspending mode, a compiled playground, and the channel corpus are Phase 9. Sockets
  remain out of scope.
- **Direct style is synchronous.** `getInput` and `waitKey` need a synchronous host.
- **JavaScript stack.** Self tail calls become loops, but deep non-self recursion
  still hits the JavaScript stack limit and is reported as `stack-overflow`.
- **Lenses stay internal.** They are not part of a public export signature.
- **Numeric range.** Default `Int` traps outside ±(2^53 − 1); use exact integers for
  64-bit range or wrapping.

## Testing

- `test/ts/phase*.test.ts` are the per-phase gates. They lower the named corpus,
  strictly check generated modules in batches with the pinned `tsc`, and execute every
  module under Bun and Node against the reference evaluator in both integer modes.
- `test/ts/phase6-corpus.test.ts` runs every non-task corpus family; its manifest
  (`phase6-coverage.json`) enumerates claimed names and the explicit Phase 9 deferrals.
- `test/ts/phase8.test.ts` covers exports, the declaration/package consumer, the CLI,
  and selection of the shared `ts` backend.
- `buildTs` retains generated sources, `tsconfig.json`, `commands.json`, and
  `failure.txt` in a `laminar-ts-*` temporary directory on failure.
- CI runs `bun test test/ts` as a required, never-skipped gate.
