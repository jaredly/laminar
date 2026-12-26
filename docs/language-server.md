# Language server

Laminar has a shared stdio language server used by the Zed extension and Vim. It is backed by the
TypeScript compiler frontend and reports syntax and type diagnostics, document symbols, hover types
with documentation, go to definition, completion, signature help, references, document highlights,
and document-local rename against the analyzed application.

## Launch contract

Start the server with:

```sh
laminar lsp --stdio
```

`laminar lsp` without `--stdio` is equivalent. The server reserves stdout for framed JSON-RPC and
writes logs and unexpected analysis failures to stderr.

For a development checkout, `cli/laminar` is a POSIX shell launcher that runs `cli/laminar.ts`
with `bun`. It requires Bun and the checkout's installed dependencies. A bundled Node distribution
and automatic binary installation are follow-ups; configure the launcher path explicitly for now.
The server has no build, execution, or code-generation side effects on edits.

## Behavior

- Full-document text synchronization with UTF-16 positions, including CRLF and astral characters.
- Debounced checking (150 ms) that coalesces edits and publishes versioned diagnostics.
- Open buffers are authoritative over disk. Edits to an open import recheck dependents; closing a
  buffer clears its diagnostics and rechecks dependents against disk.
- Cancellation and input revisions are checked around every query; stale requests receive the
  standard LSP cancellation or content-modified errors.
- Diagnostics preserve compiler codes, primary spans, related information when the client supports
  it, and help text. A diagnostic without a span uses the document start; omitted diagnostics are
  reported as an information diagnostic.
- Document symbols cover functions, signatures, constants, types, tests, and implementation members
  from valid syntax, including syntax-damaged files.
- Hover shows the occurrence's checked type or declaration scheme and doc comments when available.
- Definition resolves written names to their declaration's identifier range, including forward
  references, cross-module members, type annotations, and nominal constructor uses.
- Independent definitions retain checked types and navigation during syntax and type errors.
  Recovered signatures are identified separately from their implementation.
- Completion offers scope-aware names and qualified members. An unfinished expression can offer
  local names and fields from a checked receiver, an immutable written record, or its annotation.
- Signature help tracks the active argument through nested calls, tuples, strings, and comments.
- References and document highlights use resolved identities within the current document.
- Rename updates a checked local value or private top-level function or constant, including its
  paired signature. The server checks for conflicting declarations and captured references and
  supplies edits for the open document version when the client supports versioned edits.

## Settings

Settings are optional. They can be supplied as initialization options or as workspace configuration;
workspace settings override initialization options. Clients that support `workspace/configuration`
are queried once after initialization and again when `workspace/didChangeConfiguration` arrives
with null settings.

- `sourceRoot`: directory that slash-path imports resolve against, relative to the workspace root.
- `application`: explicit application root file path, relative to the workspace root. Overrides
  automatic application discovery.
- `profile`: select the platform adapter to use, by its profile, when checking a platform application.
  Without it the server uses the C adapter, or the platform's first one if it has none for C.
- `defaultPlatform`: check a headerless document against the bundled default platform.

The workspace root comes from the client's workspace folder containing the document. If no folder
is provided, the filesystem adapter discovers an ancestor `.git` or `laminar.lock.json` directory.

## Zed

The extension in the sibling `zed/zed-gleam` repository registers `laminar` for `.lm` files and
launches the language server. Its command resolution order is:

1. `lsp.laminar.binary.path` from Zed settings (with `lsp.laminar.binary.arguments` if given),
2. `laminar-lsp` on `PATH` (launched with `--stdio`),
3. `laminar` on `PATH` (launched with `lsp --stdio`).

It does not download an unreleased binary. Without a configured or installed command, Zed reports
the extension's setup error. Install the sibling `zed-gleam` checkout as a dev extension from Zed's
Extensions page. Reinstall the dev extension if you already have a build from before the language
server changes. Point `binary.path` at the compiler checkout's launcher.

```json
{
  "languages": { "Laminar": { "language_servers": ["laminar"] } },
  "lsp": {
    "laminar": {
      "binary": {
        "path": "/path/to/laminar-ts/cli/laminar",
        "arguments": ["lsp", "--stdio"]
      }
    }
  }
}
```

Add `settings` under `lsp.laminar` to override workspace defaults. Use `initialization_options` for
values supplied at startup.
Restart the language server from Zed's command palette after changing these settings. The
extension forwards `settings` for `workspace/configuration` and `initialization_options` on
startup. The grammar and queries are the generated ones from the tree-sitter workflow; see
[tree-sitter-workflow.md](tree-sitter-workflow.md).

## Vim

The Vim package in [`editors/vim`](../editors/vim/README.md) provides filetype detection and syntax
highlighting, and its [README](../editors/vim/README.md) has the tested Vim 9.1 +
[yegappan/lsp](https://github.com/yegappan/lsp) configuration. It launches `cli/laminar lsp --stdio`
and passes `workspaceConfig` to the server.

## Current limits

Cross-file definition is available for files loaded into the analyzed application. References,
highlights, and rename stay within the current document. Rename requires a client that advertises
versioned document edits. Exported and platform entry symbols, types, constructors, record fields,
structural tags, and shorthand pattern bindings are outside the rename scope. Incomplete bodies
offer conservative lexical completion without inferred types.

Semantic tokens, inlay hints, code actions, formatting, and virtual builtin documents remain
follow-up work.
