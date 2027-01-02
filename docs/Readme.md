# Laminar documentation

## Using Laminar

- [Language guide](language-guide.md): the language from the beginning, with checked examples.
- [Language cheatsheet](language-cheatsheet.md): the same rules in compact form, written for LLMs.
- [Command-line reference](cli.md): commands, targets and options.
- [Builtin modules](builtin-modules.md): members of `String`, `List`, `Map` and the other builtin types, and the `Json`, `Schema` and `Rng` modules.
- [Hot reload and the live REPL](hot-reload.md): editing a running program, and `laminar dev` for browser pages.
- [Language server](language-server.md): setup for Zed and Vim, and the settings. VS Code has [its own page](../editors/vscode/README.md).
- [State library](state-library.md): undo, redo and history, from `lib/state/`.
- [Examples](../examples/README.md): programs and platforms to start from.

## Choosing a target

- [Backend feature matrix](backend-feature-matrix.md): what each backend and host profile supports.
- [TypeScript backend](ts-backend.md): generated modules, integer modes and packages.
- [Wasm backend](wasm-backend.md): profiles, memory limits and the runner APIs.

## Writing a platform

A platform connects Laminar programs to a host: its operations, effects and entry points.

- [Platform author guide](platform-author-guide.md): start here.
- [What a native host must keep true](host-invariants.md): the ownership rules for C and Go hosts that work on the program's own values.
- Reference: [host bindings API](host-bindings-api.md), [generated bindings](host-bindings-codegen.md), and [assembly and caching](host-bindings-assembly.md).

## Working on the compiler

- [Contributing](../CONTRIBUTING.md): setup, choosing tests, and formatting.
- [Architecture](architecture.md): the pipeline, the phase contracts and the test tiers.
- [Linear IR](linear-ir.md) and its [`try` print](linear-try.md), and [optimized IR](optimized-ir.md): intermediate representations.
- [Tree-sitter workflow](tree-sitter-workflow.md): generating the editor grammar.
- [Nominal types and type modules](nominal-types-and-type-modules.md): a design exploration, kept for its reasoning. The language guide has the current rules.
- [Roadmap](roadmap.md): planned work.

`plans/` and `tasks/` hold proposed work, and `spikes/` holds investigations. `done/` holds completed
plans and design notes. They record what was true when they were written, so their commands and syntax
may be out of date.
