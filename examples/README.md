# Examples

Each `.lm` file starts with a comment that says what it shows.

| Folder | Contents |
|---|---|
| [`language/`](language/) | Short programs, one language feature or a few each. Start with [`flow.lm`](language/flow.lm) for a tour of lenses. |
| [`pure/`](pure/) | Programs for pure mode (`--pure`). |
| [`programs/`](programs/) | Complete programs on the `demo-io` platform: games and a Mandelbrot renderer. |
| [`servers/`](servers/) | One web server written four ways, on the `demo-net` platform. |
| [`state/`](state/) | A todo list built on the undo library in [`lib/state/`](../lib/state/), with Lean proofs. |
| [`platforms/`](platforms/) | Platform packages and the applications that run on them. See the [platform author guide](../docs/platform-author-guide.md). |
| [`lean-checker/`](lean-checker/) | Laminar modules emitted to Lean and proved there. |
| [`emitted/`](emitted/) | Checked-in compiler output (TypeScript, C and Go) for programs in `language/` and `pure/`. Do not edit it; `bash examples.sh` regenerates it. |

Run one from the repository root:

```sh
bun run laminar run examples/language/method-calls.lm --target reference
```

`bun scripts/check-examples.ts` checks every `.lm` file here. Files that are meant to fail are
listed in [`test/support/example-check-expectations.ts`](../test/support/example-check-expectations.ts).
