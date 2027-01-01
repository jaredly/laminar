# Laminar for VS Code

Open a saved `.lm` file to start the bundled Laminar language server. It supplies syntax and
semantic highlighting, diagnostics, hover, completion, navigation, rename, inlay hints, quick fixes,
and document formatting. CodeLens shows inferred signatures above top-level functions and constants
that have no written signature. Click a signature to insert it into the file as an undoable edit.
VS Code enables semantic highlighting for Laminar by default.

## Build and try it

From the Laminar repository root:

```sh
bun install
cd editors/vscode
bun install
bun run build
code --new-window --extensionDevelopmentPath="$(pwd)" ../../examples/language/method-calls.lm
```

The build bundles both the VS Code client and the shared stdio server. The desktop extension runs
the server with VS Code's Node runtime. Bun is required to build it.

To create and install a VSIX locally, run these commands from `editors/vscode`:

```sh
bunx --bun @vscode/vsce package --no-dependencies -o ../../dist/laminar.vsix
code --install-extension ../../dist/laminar.vsix
```

The VSIX uses the same bundled server. Use **Laminar Language Server** in the Output panel to see
server logs.

## Settings

Use `laminar.sourceRoot`, `laminar.application`, `laminar.profile`, and `laminar.defaultPlatform`
to configure project checking. Set `laminar.inlayHints` to `false` to disable Laminar hints, or use
an object with `bindings` and `parameters` switches to enable them individually. See the
[language server guide](../../docs/language-server.md#settings) for details.

Set `"editor.codeLens": false` under `"[laminar]"` in VS Code settings to hide these signatures.
