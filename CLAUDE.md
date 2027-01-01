# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Start here

Laminar is a flow-typed language: `~` borrows a value or location, and `=` and `:=` update a location (`:=` returns the old value). This repo contains its Bun/TypeScript compiler, reference evaluator, CLI, and browser playground. See the [language guide](docs/language-guide.md) for syntax and [CONTRIBUTING.md](CONTRIBUTING.md) for backend test lanes and formatting scope.

**Lenses are not data.** A lens is access to a place plus a duty to finish with it. Do not write code, or propose a language feature, that stores lenses in tuples, records or lists. Build one larger lens from the smaller ones: `~(a, b)`, `~Some(a)`, `~[a, ...rest]`. Read [How to think about lenses](docs/language-guide.md#how-to-think-about-lenses) before designing anything that holds resources, tasks or borrows.

```sh
bun install                                 # CI uses Bun 1.4.5
bun run typecheck                           # tsc --noEmit, then tsc -p tsconfig.generated.json; separate from Bun tests
bun run format:check                        # CI formatting check; bun run format fixes it
bun run web:build                           # build the playground into dist/web
bun run laminar dev examples/platforms/tea-ui/apps/counter/main.lm   # browser page with hot reload on 127.0.0.1
bun run laminar check examples/language/method-calls.lm
bun run laminar run examples/language/method-calls.lm --target reference
bun run laminar run examples/pure/1-plain-fns.lm --pure --target reference          # cells: shows each value
bun test ./test/changed.test.ts -t 'top-level contributor'  # one Bun test by name
```

**Run targeted tests, not the full suite.** Start with `bun test ./test/<file>.test.ts`, optionally adding `-t '<name regex>'`. Do not run bare `bun test`, `bun run test`, `test:serial`, or `test:full` unless explicitly asked. For a change spanning several files, preview `bun run test:changed --dry-run` before running anything: it can select `test:full` or most regression files. In that case pick named tests or a filtered backend tier instead. `bun run laminar test <file.lm> --filter '<text>'` runs tests *inside a Laminar program*, not Bun tests.

## Compiler map

- `cli/laminar.ts` is the public CLI. `src/compiler-core.ts` exposes browser-safe compiler APIs; `src/compiler.ts` adds build/standalone TS helpers. The core checks and emits from explicit inputs and hosts; keep filesystem and toolchain work in adapters such as `src/module-filesystem.ts` and `src/build.ts`. The Vite playground (`web/`) uses the same core from a worker.
- `src/frontend/laminar.cst` defines the syntax; `src/frontend/` checks, infers and elaborates it. `src/modules.ts` and `src/module-check.ts` manage module graphs and lowering of checked modules. After editing `laminar.cst`, run `bun run laminar-parser` and check in both generated TS files. Changes to `parser-generator/` that affect generation may also require `bun run self`.
- The bundled libraries (`src/bundled-libraries.ts`) are not checked at run time: their checked form is the generated `src/frontend/bundled-snapshot.ts`. After changing a library source, or anything that changes what the checker or the item codec produces for them, run `bun run bundled-members` and check in the result; `test/bundled-snapshot.test.ts` fails while it is stale.
- `src/typed-ir/` lowers checked code, and `src/eval-typed.ts` executes it as the behavioral reference. `src/optimized-ir/` prepares target-neutral IR. `src/specialize/` and `src/representations/` resolve callables and representations as part of lowering to `src/concrete-ir/` for C, Go, and direct Wasm. The generic TS emitter instead lowers from optimized IR; `linear`/`js` is a separate value-passing path. `src/backend/` is shared target machinery; `src/backends/` holds the emitters. `wasm` is direct binary emission.
- An app with a platform selects an explicit host contract. `src/platform-project.ts` coordinates checking and assembly; `src/boundary/` validates bindings and derives marshalling plans for the adapters. Use the [platform author guide](docs/platform-author-guide.md) and `examples/platforms/` before adding compiler cases for hosted operations.
- `check` and the programmatic APIs are strict by default. CLI `run`, `build`, `emit`, and `test` can report type errors yet succeed if the invalid code is never reached; pass `--type-errors strict` to reject them. Bun tests set `LAMINAR_VERIFY_IR=1`; set it before launching the CLI to debug an IR invariant.

The [architecture guide](docs/architecture.md) links phase contracts and describes corpus ownership. Many root-level `src/` evaluators are historical; start at the compiler entry points above when changing current semantics.

## Development cycle

How to write a plan:
- plans go in docs/plans/[slug].md. DONT PUT IT IN A SCRATCHPAD.
- plans should contain concrete implementation phases, marked by difficulty (see below)
- call out any design decisions made
- in a choice between a clean design and backwards compatability, choose the clean design
- performance is important, but not so much that it should lead to a convoluted design
- if the plan is based on a task in docs/tasks/, add a link at the bottom of the task pointing to the plan

Difficulty estimates for different phases:
- mark each phase as "simple" or "complex", based on the amount of complexity involved. An easy phase can be executed by a less-powerful (and far less expensive) model. This isn't strictly about "the amount of time it will take"; there can be simple but lengthy phases, or complex but short phases.
- If you can break one complex phase into multiple simpler phases, that's great. Don't go so far that you're basically implementing the phase yourself though.

How to implement a plan:
- use a new worktree based off of local main unless otherwise specified
- use a clean, no-context subagent to implement and commit each phase
- for phases marked 'simple', use the `haiku` model. for unmarked phases, and phases marked 'complex', use the default subagent model.
  - sometimes a simple model gets stuck. If a simple model takes more than 2 hours to complete a stage, abort that agent, and start a new agent with the default model to complete the stage.
- when a phase is complete, mark it complete in the plan document.
- once complete, move the plan to docs/done/
