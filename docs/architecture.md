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

Run `bun test` for the default suite and `bunx tsc --noEmit` for type checking. Shared backend sample programs and the reference/native/Go harness are in `test/backend/`; target-specific tests live in `test/c/` and `test/go/`. The default corpus uses the reference evaluator and the value-passing `linear` backend ([linear-ir.md](linear-ir.md)). `LAMINAR_EXEC=1 bun test test/corpus.test.ts` also exercises available native C and Go toolchains. `LAMINAR_BACKENDS` can select individual corpus backends; CI treats missing selected toolchains as failures.
