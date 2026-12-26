# Tree-sitter editor grammar workflow

The Zed extension gets its Laminar grammar and queries from two places. The grammar and its queries
come from `src/frontend/laminar.cst` and `src/frontend/laminar-editor.ts` in this repo, through
`bun run tree-sitter`. Zed reads the grammar from the `tree-sitter-laminar` repository, at a commit
pinned in `zed-gleam/extension.toml`. That file pins the publishable repository URL
(`https://github.com/laminar-lang/tree-sitter-laminar`) and commit; development against a local
grammar checkout temporarily overrides the URL to a `file://` path as described below. This
document is the procedure for changing that. The design is in
[the tree-sitter generation plan](plans/tree-sitter-generation-plan.md).

> **Warning: do not push to either repository.** The `origin` remote of both local repositories
> points to an upstream Gleam project (`gleam-lang/tree-sitter-gleam` and `gleam-lang/zed-gleam`).
> Pushing there would send Laminar changes to someone else's project. Commit locally only. The
> generator never commits or pushes. Before anyone pushes, `origin` has to be replaced with a
> repository that you own, and that choice belongs to the user.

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

## Which files are generated

| Path | Owner | Notes |
| --- | --- | --- |
| `grammar.js`, `src/scanner.c`, `src/ops.h`, `queries/*.scm` in `tree-sitter-laminar` | generator | Do not edit. `tree-sitter generate` also writes `src/parser.c`, `src/grammar.json`, `src/node-types.json` and `src/tree_sitter/`. |
| `languages/laminar/*.scm` in `zed-gleam` | generator (`--zed-out`) | Same text as the grammar's `queries/`, for the first eight query files. |
| `test/corpus/*.txt` in `tree-sitter-laminar` | hand-written or recorded | Recorded from the golden trees by `tree-sitter test --update`. Review the diff. |
| `package.json` in `tree-sitter-laminar` | user | Left alone if it lacks the generator's `generatedBy` key. See below. |
| `tree-sitter.json`, `languages/laminar/config.toml`, `languages/laminar/tasks.json`, `extension.toml` | user | Hand-written. |

## Making a change

1. Edit the grammar (`src/frontend/laminar.cst`), its labels, or the editor metadata
   (`src/frontend/laminar-editor.ts`).
2. Regenerate both targets, with absolute paths:

   ```sh
   bun run tree-sitter -- \
     --out /path/to/zed/tree-sitter-laminar \
     --zed-out /path/to/zed/zed-gleam/languages/laminar
   ```

   This writes the generator's files, runs `tree-sitter generate` in the grammar repository (with the
   pinned CLI in this repo's `node_modules`, so that repository needs no `node_modules`), and writes
   the query files. It stops with an error and writes nothing if a query path no longer matches a
   field, or if tree-sitter reports a conflict that the metadata does not declare (see below).
3. Check the grammar repository:

   ```sh
   cd /path/to/zed/tree-sitter-laminar
   /path/to/this/repo/node_modules/.bin/tree-sitter test
   ```

   If the grammar changed the trees on purpose, look at the golden trees in this repo first:

   ```sh
   bun parser-generator/editor/tree-sitter/golden.ts --update   # in this repo
   ```

   Read the diff. Then, in the grammar repository, `tree-sitter test --update` rewrites the corpus
   expectations, and the diff of `test/corpus` has to be read in the same way.
4. Commit in `tree-sitter-laminar` (locally). Note the new hash.
5. Set `commit = "<hash>"` under `[grammars.laminar]` in `zed-gleam/extension.toml`, and commit.
   Keep `repository = "https://github.com/laminar-lang/tree-sitter-laminar"` in the committed file.
   To test the local grammar checkout before it is published, temporarily set `repository` to
   `file:///absolute/path/to/tree-sitter-laminar` in your working tree, reinstall the dev
   extension, and restore the published URL before committing or publishing.
6. Reinstall the dev extension in Zed: open the Extensions page, remove the Laminar dev extension if
   it is installed, then install the `zed-gleam` directory as a dev extension again. Zed builds the
   grammar from the pinned commit. The exact menu labels may differ between Zed versions.
7. Check that the output is current. This needs no writes:

   ```sh
   bun run tree-sitter -- --out /path/to/zed/tree-sitter-laminar \
     --zed-out /path/to/zed/zed-gleam/languages/laminar --check
   ```

   It exits 1 and names each stale file. It also runs `tree-sitter generate` on fresh output in a
   scratch directory, so a new conflict fails the check too.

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
name is `$ZED_CUSTOM_name`. `languages/laminar/tasks.json` runs the file with
`laminar test "$ZED_FILE"`, and a single test with `laminar test "$ZED_FILE" --filter "$ZED_CUSTOM_name"`.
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
