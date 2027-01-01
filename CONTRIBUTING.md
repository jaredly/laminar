# Contributing to Laminar

Start with the [architecture guide](docs/architecture.md) for how the compiler is put together, and the
[documentation index](docs/Readme.md) for everything else.

## Setup

Run commands from the repository root. Use `bun install` to install the TypeScript toolchain (see [CI](.github/workflows/backend.yml) for versions). `bun run web` starts the Vite playground; `bun run web:build` builds it. The compiler CLI runs directly with Bun: `bun run laminar check <file.lm>` or `bun run laminar run <file.lm> --target reference`. To build an example executable instead, use `bun run laminar build examples/language/method-calls.lm --target native -o /tmp/laminar-methods` (requires clang).
The checked-in generated compiler examples are pure compiler fixtures that select the minimal
test platform; for example, `bash examples.sh` regenerates their emitted artifacts, and
`bun run laminar run examples/pure/1-plain-fns.lm --pure --target reference` runs their top-level
expressions as cells. The minimal test platform lives at
`examples/platforms/test-platform`.

## Pick a test slice

| Change | Start with |
| --- | --- |
| One Bun test | `bun test ./test/changed.test.ts -t 'top-level contributor'` (name is a regex) |
| Parser grammar | `bun run laminar-parser`, then `bun test ./parser-generator/reconciliation.test.ts ./test/parser-recovery.test.ts` |
| Checking or type diagnostics | The nearest feature test; add `bun test ./test/diagnostics.test.ts ./test/diagnostics-coverage.test.ts` when changing diagnostic codes or messages |
| Native or Go execution | `bun run test:native ./test/c/control-flow.test.ts` or `bun run test:go ./test/go/tail-calls.test.ts` (use the lane to enable compiled execution; plain Bun tests often exercise only reference or emission) |
| Direct Wasm or generic TS | `bun test ./test/wasm/` or choose a file under `test/ts/` |
| A Laminar `test` declaration | `bun run laminar test examples/language/method-calls.lm --filter 'receiver chain'` |

`test/backend/` holds shared corpus inputs and execution helpers; `test/corpus/` contains the batch tests. If changing shared language semantics, use the reference test first, then a relevant backend lane to check that the outputs agree. Native execution needs clang and Go needs `go` and `gofmt`. Some tests skip missing optional toolchains; a skip isn't execution coverage.

For diffs that span subsystems, use `bun run test:changed --dry-run` (add `--base <revision>` to include branch commits) to inspect the selected commands. The wrapper escalates config, grammar, new non-test source, and other unknown inputs to `test:full`; it can also select nearly the whole regression suite. In either case, choose explicit test files rather than running the plan. Leave full validation to CI or an explicitly requested broad run. The [test tier reference](docs/architecture.md#tests) covers compiled execution, seed filters, and build caching.

## Documentation

CI skips a change that touches only Markdown, so check docs yourself:

```sh
bun test ./test/docs-links.test.ts
bun test ./test/impl.test.ts -t 'examples in the documentation'
```

The first finds dead links and anchors. The second runs the examples of selected sections only, so run a new example with
`bun run laminar check` before adding it. When a plan moves to `docs/done/`, update the links to it.

## Formatting

- `bun x --no-install oxfmt path/to/changed.ts` formats just the edited files. `bun run format` formats all TypeScript, JavaScript, CSS, and HTML in scope. `bun run format:check` is the non-writing CI check. `bun run typecheck` runs `tsc --noEmit` and then `tsc -p tsconfig.generated.json --noEmit` for the generated examples; there is no separate lint script.
- For native examples, adapters, and benchmarks, `bun run format:native` runs `clang-format` (or Xcode's formatter on macOS) and `gofmt`. `bun run format:native:check` checks without writing. For a single file, use `clang-format -i path/to/file.c` or `gofmt -w path/to/file.go`.
- Bulk formatting excludes checked-in compiler-emitted examples (`*.lm.ts`, `*.lm.c`, `*.lm.go/` in `examples/emitted/`) and vendored native sources. Change generated examples at their source rather than formatting the emitted text. Regenerate the checked-in Laminar parser with `bun run laminar-parser`, which already formats its output.
- The playground can format an individual `.lm` program. Don't batch-format Laminar fixtures: some contain intentionally invalid syntax or are paired with exact diagnostic spans, snapshots, or output fixtures.
