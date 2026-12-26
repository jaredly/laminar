# Laminar for Vim

This package adds `.lm` filetype detection (`laminar`) and Tree-sitter highlighting through Vim
text properties. With the shared Laminar language server it also provides live diagnostics,
document symbols, hover, go to definition, completion, signature help, and references.

## Requirements

- Vim 9.1 is the tested editor (Vim 9.1, patches 1–1752). The LSP client needs Vim 9.0.1629 or
  newer for UTF-16 position conversion, which the server declares and requires.
- Python 3 and a C compiler for the Tree-sitter highlighter.
- The Laminar language server. From a development checkout, `cli/laminar` runs the CLI with Bun:
  `<checkout>/cli/laminar lsp --stdio`. An installed `laminar` command that supports
  `laminar lsp --stdio` works the same way.

## Install

From the Laminar `ts/` checkout, install dependencies, generate the parser, and link the package
into Vim's package directory:

```sh
bun install
bun run tree-sitter -- --out editors/vim/support/languages/tree-sitter-laminar
mkdir -p "$HOME/.vim/pack/laminar/start"
ln -s "$PWD/editors/vim" "$HOME/.vim/pack/laminar/start/laminar"
```

Install the [yegappan/lsp](https://github.com/yegappan/lsp) client. This configuration was tested
with commit `f3651dfd73f870e20b3b95d960f8771d0d78b575` (2026-12-22):

```sh
git clone https://github.com/yegappan/lsp "$HOME/.vim/pack/laminar/start/lsp"
vim -u NONE -c "helptags $HOME/.vim/pack/laminar/start/lsp/doc" -c q
```

`vim-lsp` was also evaluated, but it converts positions by Unicode code point rather than UTF-16
code unit, so positions shift on lines with astral characters such as emoji. Use the tested
`yegappan/lsp` configuration above.

## Configuration

Add the following to `~/.vimrc`. Set `path` to the absolute path of `cli/laminar` in your checkout,
or to the installed `laminar` command:

```vim
let g:lsp_servers = [{
      \ 'name': 'laminar',
      \ 'filetype': ['laminar'],
      \ 'path': expand('/path/to/laminar-ts/cli/laminar'),
      \ 'args': ['lsp', '--stdio'],
      \ 'rootSearch': ['.git', 'laminar.lock.json'],
      \ }]

autocmd User LspAttached nnoremap <buffer> <silent> gd <cmd>LspGotoDefinition<cr>
autocmd User LspAttached nnoremap <buffer> <silent> K  <cmd>LspHover<cr>
autocmd User LspAttached nnoremap <buffer> <silent> [d <cmd>LspDiag prev<cr>
autocmd User LspAttached nnoremap <buffer> <silent> ]d <cmd>LspDiag next<cr>
autocmd User LspAttached nnoremap <buffer> <silent> <leader>o <cmd>LspOutline<cr>
```

The client auto-loads from `pack/laminar/start/lsp` during startup and reads `g:lsp_servers` from
`~/.vimrc`. If you install it under `opt` and load it with `packadd lsp`, define `g:lsp_servers`
before `packadd`. In headless Vim scripts that edit buffers without an event loop, call
`listener_flush()` after editing so the client sends `textDocument/didChange`; interactive editing
flushes automatically.

### Workspace settings

Add `workspaceConfig` to the server entry to configure a multi-module application. It is sent as
`workspace/didChangeConfiguration` and also answers the server's `workspace/configuration`
requests:

```vim
      \ 'workspaceConfig': {'laminar': {'sourceRoot': 'a'}},
```

Leave it out for standalone files or automatic application discovery. Supported keys are
`sourceRoot`, `application`, `profile`, and `defaultPlatform`. `rootSearch` selects the workspace
root directory; `.git` and `laminar.lock.json` match the server's discovery.

## Features

- Live diagnostics on unsaved edits, including imported modules in the selected application.
- Document symbols through `:LspDocumentSymbol` and `:LspOutline`.
- Hover with checked types and doc comments through `:LspHover`.
- Go to definition through `:LspGotoDefinition`, including cross-module jumps.
- Scope-aware completion, signature help, references, and document highlights.
- Tree-sitter highlighting stays active while the server is starting or restarting.

The tested `yegappan/lsp` version omits the `workspace.workspaceEdit.documentChanges` capability.
The server requires that capability for rename so the client can apply document-versioned edits.
Semantic tokens, formatting, and code actions remain follow-up work.
