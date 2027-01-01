# Laminar for Zed

This dev extension recognizes `.lm` files, uses Laminar's generated Tree-sitter parser and
queries, and launches the shared stdio language server.

## Install locally

Install Bun, Git, and Rust via rustup. Zed builds the extension for `wasm32-wasip2` and uses
WASI SDK to compile the grammar. See [Developing Extensions](https://zed.dev/docs/extensions/developing-extensions).

Run from the Laminar repository root:

```sh
bun install
bun editors/zed/prepare.ts
```

Open Zed's Extensions page, choose **Install Dev Extension**, and select the printed
`dist/zed/extension` directory. The script generates the grammar and queries together and pins
the manifest to a Git revision in `dist/zed/tree-sitter-laminar`. Keep both directories in place.
Rerun the script and reinstall the dev extension after editing the grammar, queries, or extension.

## Start the language server

Zed first uses `lsp.laminar.binary.path` and its configured arguments (default `--stdio`).
It then looks on `PATH` for `laminar-lsp` and `laminar`, in that order. For a checkout on Windows,
set the absolute paths to Bun and the Laminar CLI in Zed's settings:

```json
{
    "lsp": {
        "laminar": {
            "binary": {
                "path": "C:/path/to/bun.exe",
                "arguments": ["C:/path/to/laminar/cli/laminar.ts", "lsp", "--stdio"]
            }
        }
    }
}
```

The same configuration works on macOS and Linux with the corresponding paths. On those systems
you can also use the executable `cli/laminar` with arguments `["lsp", "--stdio"]`, or
the [bundled launcher](../../docs/language-server.md#bundled-node-server) with `--stdio`.
Set `settings` or `initialization_options` under `lsp.laminar` for
[server options](../../docs/language-server.md#settings).

Open a Laminar file such as `examples/language/records.lm` to check syntax highlighting and hover over a
function to check the server. The extension also provides file and inline test tasks when the
`laminar` CLI is on the task shell's `PATH`. Inline tests use the CLI's substring filter.
