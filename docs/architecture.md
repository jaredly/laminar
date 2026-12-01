# Compiler architecture

The public command-line entry point is `cli/laminar.ts`; `src/compiler.ts` exposes checking and compilation and re-exports toolchain building from `src/build.ts`. `src/frontend.ts` provides a browser-safe checking entry point, and `src/node-host.ts` supplies Node-specific services for the reference evaluator.

The main path through the compiler is:

1. `src/frontend/`: syntax tree, generated Laminar parser, checking, inference and elaboration. The parser uses the grammar runtime in `parser-generator/grammar-lexer.ts`.
2. `src/typed-ir/`: lowering to typed IR and verification of its invariants. `src/eval-typed.ts` is the reference evaluator.
3. `src/specialize/`: specialization of the program and its lens and callable behavior.
4. `src/representations/`: representation inference and its verifier.
5. `src/concrete-ir/`: concrete layouts, lowering, verification and printing.
6. `src/backend/`: target descriptions and shared backend machinery; `src/backends/c/` and `go/` contain target-specific code.

`docs/typed-ir.md`, `docs/representations.md`, `docs/concrete-ir.md`, and `docs/backend-contract.md` describe the phase contracts. Some older experiments and evaluators remain at the root of `src/`; they are useful for comparison but are not the compiler pipeline above.

## Parser generation

The shared lexer, grammar runtime, generator, and its tests live in `parser-generator/`. Laminar source uses the default lexer configuration, which recognizes character literals. The generator uses `grammarConfig` when reading grammar files so their embedded JavaScript can contain single-quoted strings.

The Laminar grammar is `src/frontend/laminar.cst`; regenerate its checked-in parser with `bun run laminar-parser`. `bun run self` regenerates the generator's self parser, and `bun run irp` regenerates the legacy IR parser. Run all three after changes to generator behavior and commit any resulting parser changes.

## Tests

| Command | Coverage |
| --- | --- |
| `bun run test:core` | Frontend, parser generator, IR, reference, and backend unit regressions. Keeps the corpus rejection snapshot and omits the corpus execution/emission batches, C reachability scan, and extended tier. |
| `bun run test:reference` | Every regression file, including the reference corpus, C and Go emission, C reachability, and extended reference tests. |
| `bun run test:execution` | Discovers the full suite with native C and Go execution enabled, including shared corpus programs, targeted backend checks, host exports, command-line builds, and compiled random seeds. Use `bun run test:native` or `bun run test:go` for one lane. |
| `bun run test:extended` | Reference execution of the random owned-lens, task, and throw seeds, and the algorithm reference fixtures. |
| `bun run test:algorithms` | Algorithm differential checks, native interoperability and malformed-input checks, and C sanitizer benchmarks. Prints the output directory for the run. |
| `bun run test:full` | TypeScript checking, full reference and emission coverage, both execution backends, and all algorithm gates. |

`bun run test` runs the default reference/emission regression suite with four
isolated file workers. `bun run test:serial` runs Bun in one process for
diagnosis. Both accept Bun flags and respect `LAMINAR_BACKENDS` or the legacy
`LAMINAR_EXEC=1` opt-in. The named tiers select their backends explicitly and
accept Bun test flags and filters, except `test:algorithms` and `test:full`.
For example, `bun run test:native ./test/corpus` runs the native corpus with
sanitized `-O0` and plain `-O2` builds.

Regression tests use clang for native target detection, Go for the CLI emission
tests, and Python 3 for the algorithm reference fixtures. The named execution
tiers require clang for native and Go with gofmt for Go. Native also runs the
Wasm cases when Emscripten is installed, which requires Node for execution. The native lane
runs four isolated file workers and the Go lane runs two. Each worker runs one
compiled case at a time, with Go builds limited to one build action at a time
and two Go runtime schedulers per process. The algorithm gates require clang,
Go, and Python 3.

Shared samples and backend helpers live in `test/backend/`. The corpus file
workers live in `test/corpus/`, and `test/corpus.test.ts` checks negative
classifications and backend restrictions. Reproduce a random failure with its
half-open seed interval, for example
`LAMINAR_LENS_SEEDS=29-30 bun run test:go owned-lens-random`. The throw
generator uses `LAMINAR_THROW_SEEDS` with the same interval syntax.

CI runs the regression, native, Go, and algorithm jobs independently and
requires all of them to pass. The regression job reuses compatible per-file
timings to schedule work and publishes fresh timings on each run.
