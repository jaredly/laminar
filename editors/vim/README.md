# Laminar for Vim

This package adds `.lm` filetype detection (`laminar`) and Tree-sitter highlighting through Vim
text properties. With the shared Laminar language server it also provides live diagnostics,
document symbols, hover, go to definition, completion, signature help, references, document
highlights, optional semantic highlighting, inlay hints, quick-fix code actions, and document
formatting.

## Requirements

- Vim 9.1 is the tested editor (Vim 9.1, patches 1–1752). The LSP client needs Vim 9.0.1629 or
  newer for UTF-16 position conversion, which the server declares and requires.
- Python 3 and a C compiler for the Tree-sitter highlighter.
- The Laminar language server, launched with `--stdio`. Either of these works:
  - **Bundled Node launcher (recommended for use outside a checkout).** From the Laminar `ts/`
    checkout run `bun install && bun run lsp:bundle`. This writes `dist/lsp/laminar-lsp` and the
    bundle it imports, `dist/lsp/laminar-lsp.js`. Copy both files together to a directory on
    `PATH` (for example `~/.local/bin`) or point the configuration below at
    `<checkout>/dist/lsp/laminar-lsp`. The launcher runs under Node and needs no Bun at runtime
    (verified with Node v24.13.1).
  - **Development launcher.** `<checkout>/cli/laminar lsp --stdio` runs the CLI with Bun (Bun
    1.4.2 tested) and needs the checkout's installed dependencies (`bun install`).
  - An installed `laminar` command that supports `laminar lsp --stdio` works the same way.

## Install

From the Laminar `ts/` checkout, install dependencies, generate the parser, and link the package
into Vim's package directory:

```sh
bun install
bun run tree-sitter -- --out editors/vim/support/languages/tree-sitter-laminar
mkdir -p "$HOME/.vim/pack/laminar/start"
ln -s "$PWD/editors/vim" "$HOME/.vim/pack/laminar/start/laminar"
```

If you only need the language server, `bun run lsp:bundle` builds the bundled launcher; install
`dist/lsp/laminar-lsp` and `dist/lsp/laminar-lsp.js` together. The Tree-sitter parser is only
needed for Tree-sitter highlighting.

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

Add the following to `~/.vimrc`. For the bundled launcher, `path` is the installed
`laminar-lsp` (or `<checkout>/dist/lsp/laminar-lsp`) with `args: ['--stdio']`. For the
development launcher, use `<checkout>/cli/laminar` with `args: ['lsp', '--stdio']`:

```vim
" Optional client features. Set before the LSP plugin loads.
let g:lsp_options = {
      \ 'showInlayHints': v:true,
      \ 'semanticHighlight': v:false,
      \ }

let g:lsp_servers = [{
      \ 'name': 'laminar',
      \ 'filetype': ['laminar'],
      \ 'path': expand('~/.local/bin/laminar-lsp'),
      \ 'args': ['--stdio'],
      \ 'rootSearch': ['.git', 'laminar.lock.json'],
      \ }]

autocmd User LspAttached nnoremap <buffer> <silent> gd <cmd>LspGotoDefinition<cr>
autocmd User LspAttached nnoremap <buffer> <silent> K  <cmd>LspHover<cr>
autocmd User LspAttached nnoremap <buffer> <silent> [d <cmd>LspDiag prev<cr>
autocmd User LspAttached nnoremap <buffer> <silent> ]d <cmd>LspDiag next<cr>
autocmd User LspAttached nnoremap <buffer> <silent> <leader>o <cmd>LspOutline<cr>
autocmd User LspAttached nnoremap <buffer> <silent> <leader>ca <cmd>LspCodeAction<cr>
autocmd User LspAttached nnoremap <buffer> <silent> <leader>f <cmd>LspFormat<cr>
autocmd User LspAttached nnoremap <buffer> <silent> <leader>ih <cmd>LspInlayHints toggle<cr>
```

`g:lsp_options` and `g:lsp_servers` are read when the plugin loads during startup. If you load the
client later with `packadd lsp`, define them before `packadd`, or set options in an
`autocmd User LspSetup` handler. In headless scripts that edit buffers without an event loop,
call `listener_flush()` after editing so the client sends `textDocument/didChange`; interactive
editing flushes automatically. Inlay hints are only displayed in normal mode, so a normal-mode
Vim session (or a pseudo-terminal when scripting) is needed to see them.

### Workspace settings

Add `workspaceConfig` to the server entry to configure a multi-module application or inlay hint
groups. It is sent as `workspace/didChangeConfiguration` and also answers the server's
`workspace/configuration` requests:

```vim
      \ 'workspaceConfig': {'laminar': {'sourceRoot': 'a'}},
```

Leave it out for standalone files or automatic application discovery. Supported keys are
`sourceRoot`, `application`, `profile`, `defaultPlatform`, and `inlayHints`. The `inlayHints`
value can be `false` to disable all hints, or an object such as `{'bindings': false}` or
`{'parameters': false}` to toggle the two hint groups. This server-side setting is separate from
the client's `showInlayHints`: the client option decides whether Vim requests and displays hints,
and the workspace setting decides which hints the server returns.
`rootSearch` selects the workspace root directory; `.git` and `laminar.lock.json` match the
server's discovery.

## Features

- Live diagnostics on unsaved edits, including imported modules in the selected application.
- Document symbols through `:LspDocumentSymbol` and `:LspOutline`.
- Hover with checked types and doc comments, including builtin signatures, through `:LspHover`.
- Go to definition through `:LspGotoDefinition`, including cross-module jumps. Builtins have no
  authored source, so definition returns no location for them; hover and completion show their
  documentation instead.
- Scope-aware completion, signature help, references, and document highlights.
- Quick-fix code actions through `:LspCodeAction` (for example `:LspCodeAction 1` to apply the
  first action). These are the compiler's proven structured fixes: a uniquely misspelled unbound
  name and an old builtin spelling moved to its qualified name. `:LspAutoFix` only applies actions
  marked preferred, so those fixes are selected with `:LspCodeAction`. The tested client omits
  `workspace.workspaceEdit.documentChanges`, so the server returns plain `changes` edits for
  actions.
- Document formatting through `:LspFormat`. It formats the whole document with the
  comment-preserving formatter. Range formatting is not supported by the server.
- Inlay hints through `:LspInlayHints enable | disable | toggle` or the `showInlayHints` client
  option. Hints show inferred types for simple `let` bindings and untyped function parameters, and
  parameter names at calls to checked functions. With `showInlayHints` enabled, hints are requested
  when the cursor rests (`CursorHold`, governed by `'updatetime'`); edits mark them for refresh at
  the next `CursorHold`, and toggling or enabling them refreshes after the client's short debounce.
  The server-side `inlayHints` workspace setting can disable either group.
- Optional semantic highlighting through `semanticHighlight` (default off). When enabled, the
  server sends full semantic tokens for resolved declarations, uses, and builtin references; the
  client applies them as `LspSemantic*` text properties with `combine` set, so they overlay the
  existing Tree-sitter `LaminarTS*` text properties rather than replacing them. Use
  `semanticHighlightDelay` (default 1000 ms) to tune refreshes. The server serves full tokens
  only, not deltas or ranges.
- Tree-sitter highlighting stays active while the server is starting or restarting.

## Unsupported features

- Rename is not available: the tested `yegappan/lsp` version omits the
  `workspace.workspaceEdit.documentChanges` capability, and the server requires that capability
  so edits can be applied with document versions. The server therefore does not advertise
  `renameProvider` to Vim.
- Range formatting (`:{range}LspFormat`) and on-type formatting are not supported by the server.
- Workspace symbols, call/type hierarchies, and code actions beyond the structured compiler
  quick fixes are not supported. Unsupported requests receive a clean JSON-RPC `MethodNotFound`
  response; the session remains usable.
- Builtin definition returns no location by design; use hover or completion for builtin
  signatures and documentation.
