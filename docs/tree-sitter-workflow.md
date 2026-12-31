# Tree-sitter editor grammar workflow

Laminar's editor grammar and queries come from `src/frontend/laminar.cst` and
`src/frontend/laminar-editor.ts` through `bun run tree-sitter`. The
[generator design](plans/tree-sitter-generation-plan.md) records the original implementation.

## Zed

The dev extension lives in [editors/zed](../editors/zed/README.md). From the repository root,
after installing dependencies, run:

```sh
bun editors/zed/prepare.ts
```

The script runs the generator, stages the extension with the generated queries, and pins the
manifest to the generated grammar's local Git revision. Install `dist/zed/extension` from Zed's
Extensions page. Rerun the command and reinstall after editing the grammar or editor metadata.

## Vim

The Vim package lives in `editors/vim`. It uses Vim text properties to display captures from the
generated Tree-sitter highlight query. It needs Vim with text properties, jobs and timers, plus
`python3` and a C compiler on your path.

From the Laminar checkout, install the pinned CLI, generate the parser and link the package into
Vim's package directory:

```sh
bun install
bun run tree-sitter -- --out editors/vim/support/languages/tree-sitter-laminar
mkdir -p "$HOME/.vim/pack/laminar/start"
ln -s "$PWD/editors/vim" "$HOME/.vim/pack/laminar/start/laminar"
```

Open an `.lm` file in Vim. After changing the Laminar grammar or highlight query, rerun the
generation command above. The parser, generated queries and compiled cache are ignored by Git.

For diagnostics, document symbols, hover and go to definition through the shared language server,
see [editors/vim/README.md](../editors/vim/README.md) and the
[language server guide](language-server.md).

## Checking generated output

`--out` generates `grammar.js`, `src/scanner.c`, `src/ops.h`, and `queries/*.scm`. It also
runs `tree-sitter generate` to write the C parser, supporting headers, grammar JSON and node types.
`--zed-out` writes the same queries directly into the Zed language directory. Edit the grammar or
editor metadata to change these files. The language config and tasks in `editors/zed/languages/laminar`
are maintained by hand.

Check the local Zed build from the repository root:

```sh
bun run tree-sitter -- --out dist/zed/tree-sitter-laminar --zed-out dist/zed/extension/languages/laminar --check
```

The check names stale files and runs `tree-sitter generate` on fresh output in a scratch directory.
When intentional changes alter parse trees, update and review the golden trees in this repo with
`bun parser-generator/editor/tree-sitter/golden.ts --update`.

## A new conflict

Generation fails with the rules named, for example:

```text
Undeclared conflict between `Lens__colon_tight` and `Linear__all`.
Nothing was declared for you. Either change the grammar, or add [...] to the conflicts in
src/frontend/laminar-editor.ts.
```

Decide between two options. Changing the grammar is preferred: the declaration list is a record of
ambiguities that were accepted. To accept one, add the sets to `conflicts` in
`src/frontend/laminar-editor.ts`. `bun run tree-sitter -- --print-conflicts` prints the complete list
the grammar needs and names declarations that are no longer needed. It changes no file. Paste its
output into the metadata after reading it. Nothing is added automatically.

## Labels, nodes and queries

- A `@label` before an alternative in `laminar.cst` makes that alternative a named node. Its bindings
  become fields. Unlabelled alternatives add no node.
- `bun run tree-sitter -- --print-nodes` lists the nodes, their fields and what each field can hold.
- Queries are written against those names. A capture path in the metadata that is not a field of a
  labelled node fails generation, with the path named. Renaming a label therefore breaks the build
  until the metadata is updated, which is intended.
- The generated queries are `highlights`, `brackets`, `indents`, `locals`, `outline`, `tags` and
  `runnables`. `injections.scm` is empty.

## Runnables and tasks

`runnables.scm` marks each `test "name"` block with `@run` (where Zed shows the button) and captures
its name as `@name`. Zed exposes a non-`run` capture to tasks as `ZED_CUSTOM_<capture>`, so the test
name is `$ZED_CUSTOM_name`. `editors/zed/languages/laminar/tasks.json` passes the file path and optional test name as arguments to
`laminar test`.
`--filter` matches any test whose name contains the text.

## Compatibility

- The parser is ABI 15, which the pinned CLI (`tree-sitter-cli` 0.27.3, exact in `package.json`)
  generates and which the grammar repository already used. Zed builds the grammar with WASI clang,
  not the tree-sitter CLI, so the scanner may use only the C library functions that tree-sitter's wasm
  runtime provides. The test `the scanner imports only C library functions that the tree-sitter wasm
  runtime provides` in `scanner.test.ts` checks this.
- If you change `scanner.c` or the grammar's external tokens, run
  `bun test ./parser-generator/editor/tree-sitter/scanner.test.ts`.

## Test-only checks in this repo

```sh
bun test ./parser-generator/editor/tree-sitter/make.test.ts          # the command and its checks
bun test ./parser-generator/editor/tree-sitter/other-queries.test.ts # queries
bun test ./parser-generator/editor/tree-sitter/scanner.test.ts       # scanner
bun parser-generator/editor/tree-sitter/measure.ts perf              # sizes and times (slow)
```

Do not run the full suite for this work.
