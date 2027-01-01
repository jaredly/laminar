# Language server

Laminar has a shared stdio language server used by the Zed extension and Vim. It is backed by the
TypeScript compiler frontend and reports syntax and type diagnostics, document symbols, hover types
with documentation, go to definition, completion, signature help, references, document highlights,
document-local rename, semantic tokens, inlay hints, quick fixes, and document formatting against
the analyzed application.

## Launch contract

Start the server with:

```sh
laminar-lsp --stdio
```

For a development checkout, `cli/laminar lsp --stdio` (or `cli/laminar lsp`) is equivalent. The
server reserves stdout for framed JSON-RPC and writes logs and unexpected analysis failures to
stderr. It has no build, execution, or code-generation side effects on edits.

### Bundled Node server

`bun run lsp:bundle` builds the release artifact from a checkout: it bundles `src/lsp/node.ts`
for Node into `dist/lsp/laminar-lsp.js` and writes an executable Node launcher
`dist/lsp/laminar-lsp` (shebang `#!/usr/bin/env node`) that imports and runs the bundle. The
launcher and bundle must stay together in one directory. The bundle uses only Node builtins and
the bundled compiler code; it uses no Bun APIs at runtime, and the build rejects a bundle that
references one. `bun scripts/build-lsp.ts --out-dir <directory>` builds into another directory
(used by tests). `dist/` is not checked in.

Fresh-machine installation of the bundled server:

1. On a machine with Bun and the checkout, run `bun install && bun run lsp:bundle`.
2. Copy `dist/lsp/laminar-lsp` and `dist/lsp/laminar-lsp.js` together to a directory on `PATH`
   (for example `~/.local/bin`) and make sure the launcher is executable; or configure each editor
   with the absolute path to the launcher.
3. Run `laminar-lsp --stdio`, or select the launcher path in Zed or Vim as described below.

The bundled launcher was verified with Node v24.13.1 (the supported runtime tested here); it
needs Node at runtime and no Bun. Building and repository development use Bun (1.4.2 tested). The
development `cli/laminar` launcher is a POSIX shell script that runs `cli/laminar.ts` with `bun`;
it requires Bun and the checkout's installed dependencies. Automatic binary download/installation
is not implemented; configure the launcher path explicitly or install `laminar-lsp` on `PATH`.

### Browser server (playground)

The web playground serves the same handlers in its checker worker (`web/checker.worker.ts`), over a
`MessageChannel` port that the page gets from `CheckerClient.onWorker`. `src/lsp/browser.ts` exports
`serveLanguageServer(port, session, hooks)`, which uses the browser message reader and writer. The
documents are the playground's own files, with URIs under `laminar://files`; there is no disk, so
`src/lsp/browser-protocol.ts` defines what the page needs on top of LSP:

- `laminar/documentContent` (`{ uri }` to `{ text } | null`) returns a bundled module that the open
  document's project loads, for the read-only view a definition opens. It is `null` for the open
  document and for a file the project does not load.
- `laminar/example` (`{ uri, example }`) is sent before `textDocument/didOpen`. It names the picker
  example the document started as, so its precompiled items are read before the first analysis.

The browser server ignores the `application`, `sourceRoot` and `profile` settings. Checking runs
with the same session as Run and inspection, so the three share checked items. The page is served
under a Content Security Policy that needs `'unsafe-eval'` in `script-src`, because Run evaluates
the generated JavaScript; the test in `test/web-editor-browser.test.ts` sends that policy.

## Supported versions and clients

- **Node:** v24.13.1 verified for the bundled launcher (the bundle targets Node ESM).
- **Bun:** 1.4.2 tested for development, building, and the `cli/laminar` launcher.
- **Zed:** The [dev extension](../editors/zed/README.md) uses `zed_extension_api` 0.7.0 and
  targets `wasm32-wasip2`.
- **Vim:** Vim 9.1, patches 1–1752, with
  [yegappan/lsp](https://github.com/yegappan/lsp) commit
  `f3651dfd73f870e20b3b95d960f8771d0d78b575` (2026-12-22). The client needs Vim 9.0.1629 or newer
  for UTF-16 position conversion, which the server requires. `vim-lsp` shifts positions on lines
  with astral characters, so use the tested client.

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
  Builtins use shared metadata for their signatures and short descriptions.
- Definition resolves written names to their declaration's identifier range, including forward
  references, cross-module members, type annotations, and nominal constructor uses. Builtins have
  no authored source, so definition returns no location for them; hover and completion provide
  their signatures and documentation instead. No virtual builtin document is invented.
- Semantic tokens overlay resolved declaration and use kinds and modifiers on tolerant lexical
  highlighting, so tokens also work in syntax-damaged buffers. Builtin occurrences are marked as
  default-library functions or constructors. Variables carry `mutable` for `mut` storage and
  `lens` for a borrow, plus `owned` for an owned lens. Functions carry `effectful` when calling
  them performs an effect and `throwing` when they can throw; both are judged at each use, from
  the type the name has there. Multiline comments and strings are split into
  single-line tokens, and the full result is delta-encoded in UTF-16. Only full responses are
  advertised; range tokens and deltas are not supported.
- Inlay hints offer checked inferred types for simple `let` bindings and untyped function
  parameters, and parameter names at calls to checked functions with two or more named parameters.
  Annotations already written on a parameter, pattern or shorthand bindings, arguments that repeat
  the parameter's spelling, incomplete calls, and failed or unchecked regions are skipped.
- CodeLens shows inferred signatures for checked top-level functions and constants without a written
  signature. In clients that support versioned workspace edits, clicking the label inserts a
  signature that the server has checked against the current program.
- Quick fixes come from structured, proven compiler fixes: a uniquely one-edit-away misspelled
  unbound name and an old builtin spelling moved to its qualified name. Each action carries its
  diagnostic code and matching diagnostic, and avoids emitting edits for a stale document version.
  Explanatory help text is never turned into an executable fix. When the client supports versioned
  edits, the workspace edit uses `documentChanges` with the open document's current version;
  otherwise it uses plain `changes`.
- Document formatting runs the comment-preserving formatter over the whole document and returns a
  single full-document edit when the text changes. Unchanged documents and sources the formatter
  refuses produce no edits; range formatting is not supported.
- Independent definitions retain checked types and navigation during syntax and type errors.
  Recovered signatures are identified separately from their implementation.
- Completion offers scope-aware names and qualified members, including lens-receiver members
  called with a dot on a place (`items.size()`). An unfinished expression can offer local names
  and fields from a checked receiver, an immutable written record, or its annotation.
- Signature help tracks the active argument through nested calls, tuples, strings, and comments.
- References and document highlights use resolved identities within the current document.
- Rename updates a checked local value or private top-level function or constant, including its
  paired signature. The server checks for conflicting declarations and captured references and
  supplies edits for the open document version when the client supports versioned edits.

## Project contexts and discovery

The server resolves each document through the same context rules as `laminar check`, so a file is
analyzed as part of the project that owns it rather than as an isolated source file:

1. An explicit `application` setting wins over automatic discovery.
2. A document with an `app` header is an application root.
3. A document inside the nearest enclosing platform package (a directory containing both
   `platform.json` and `platform.lm`) is checked under package authority:
   - `platform.lm` validates the contract and manifest and reports package diagnostics, without
     inventing an executable program.
   - A package module (listed in `platform.json`, or any other `.lm` in the package checked as a
     candidate) is checked as that module with its package's module visibility and authority for
     hosted declarations, effects and resources, including compiler libraries implied by the
     contract (such as `Schema` for a `derives schema` requirement).
   - `entry.lm` is checked through a selecting application with the open entry text overlaid on
     the linked application root. Diagnostics are reported only in `entry.lm`, and diagnostics and
     query results (hover, definition, references, rename, completion, semantic tokens and inlay
     hints) use offsets in the opened entry file. If no application selects the package, the server
     reports a `platform/no-application` usage diagnostic.
4. A free module loaded by nearby applications, then by applications indexed in the workspace, is
   analyzed through its owning applications and the results are merged and deduplicated.
5. Otherwise the document uses the standalone/default-platform behavior, including the
   `defaultPlatform` setting.

Open buffers override disk for application headers, contracts, manifests, entries and imports.
Discovery stays within the workspace root unless `sourceRoot` or `application` selects a path
outside it. The workspace application index is built lazily from `.lm` headers, skips hidden and
generated directories, and is cached; watched-file changes and open/change/close events invalidate
the affected entries. Application-root and platform-package files resolve without scanning the
workspace.

## Protocol and unsupported requests

The server speaks Content-Length-framed JSON-RPC 2.0 over stdio. Supported requests:

- `initialize`, `shutdown`; notifications `initialized`, `exit`, `$/cancelRequest`.
- `textDocument/didOpen`, `didChange` (full sync), `didSave`, `didClose`;
  `workspace/didChangeConfiguration`, `workspace/didChangeWorkspaceFolders`,
  `workspace/didChangeWatchedFiles`; the server sends `workspace/configuration` to clients that
  advertise it.
- `textDocument/documentSymbol`, `textDocument/hover`, `textDocument/definition`,
  `textDocument/completion`, `textDocument/signatureHelp`, `textDocument/references`,
  `textDocument/documentHighlight`.
- `textDocument/semanticTokens/full`, `textDocument/inlayHint`, `textDocument/codeAction`,
  `textDocument/codeLens`, `textDocument/formatting`.
- `workspace/executeCommand` supports `laminar.insertInferredSignature` when the client advertises
  `workspace.applyEdit` and `workspace.workspaceEdit.documentChanges`.
- `textDocument/prepareRename` and `textDocument/rename` only when the client advertises
  `workspace.workspaceEdit.documentChanges` (the server then advertises `renameProvider`).

Requests without a handler fail cleanly with JSON-RPC `MethodNotFound` (`-32601`), and the session
remains healthy for later requests and shutdown. This is covered by a spawned-server test using
`textDocument/rangeFormatting`. Other unsupported requests include `textDocument/onTypeFormatting`,
`textDocument/semanticTokens/range`, `textDocument/semanticTokens/full/delta`,
`textDocument/declaration`, `textDocument/typeDefinition`, `textDocument/implementation`,
`textDocument/codeAction/resolve`, `textDocument/completionItem/resolve`, and `workspace/symbol`.
`textDocument/prepareRename` and `rename` answer `null` when the client does not support versioned
document edits.

## Settings

Settings are optional. They can be supplied as initialization options or as workspace configuration;
workspace settings override initialization options. Clients that support `workspace/configuration`
are queried once after initialization and again when `workspace/didChangeConfiguration` arrives
with null settings. Settings may be supplied directly or under a `laminar` key.

- `sourceRoot`: directory that slash-path imports resolve against, relative to the workspace root.
- `application`: explicit application root file path, relative to the workspace root. Overrides
  automatic discovery for any file, the same way `laminar check --application <file>` does: it pins
  a shared helper module to one owning application and selects the application used to check an
  entry fragment. An application that does not select the entry's platform is refused with
  `platform/no-application`.
- `profile`: select the platform adapter to use, by its profile, when checking a platform application
  or package module. Without it the server uses the C adapter, or the platform's first one if it has
  none for C.
- `defaultPlatform`: check a headerless document against the bundled default platform.
- `pure`: check documents under the pure-syntax rules, as `laminar check --pure` does. The stdio
  server and the browser server read it the same way; the playground sends it for its Pure mode.
- `inlayHints`: configure hints. `false` disables all inlay hints; defaults are on. An object can
  toggle the two groups independently with `{ "bindings": false }` or `{ "parameters": false }`.
  Changes take effect for subsequent requests.

The workspace root comes from the client's workspace folder containing the document. If no folder
is provided, the filesystem adapter discovers an ancestor `.git` or `laminar.lock.json` directory.

## Client support matrix

| Feature | Zed extension | Vim (`yegappan/lsp`) |
| --- | --- | --- |
| Diagnostics | Yes | Yes (`:LspDiag`; client does not request related information) |
| Document symbols | Yes (Tree-sitter outline and LSP symbols) | Yes (`:LspDocumentSymbol`, `:LspOutline`) |
| Hover, definition | Yes | Yes (`:LspHover`, `:LspGotoDefinition`) |
| Completion, signature help, references, highlights | Yes | Yes (client commands) |
| Rename | Yes if Zed advertises versioned document edits (the server advertises rename only then) | Not available: client omits `workspaceEdit.documentChanges`, so the server does not advertise rename |
| Semantic tokens | Yes | Optional: `semanticHighlight` (default off), overlays Tree-sitter text properties |
| Inlay hints | Yes; respects server `inlayHints` setting | Optional: `showInlayHints` / `:LspInlayHints`; also respects server setting |
| Quick-fix code actions | Yes | Yes (`:LspCodeAction`; unversioned `changes` edits) |
| Document formatting | Yes | Yes (`:LspFormat` whole document) |
| Range/on-type formatting, workspace symbols | Not supported by server | Not supported by server |

## Zed

[Install the Laminar dev extension](../editors/zed/README.md) to register `.lm` files and launch
the shared server. Zed uses the configured `lsp.laminar.binary.path` first, then looks for
`laminar-lsp` and `laminar` on `PATH`. The extension passes `settings` for
`workspace/configuration` and `initialization_options` on startup.

## Vim

The Vim package in [`editors/vim`](../editors/vim/README.md) provides filetype detection and syntax
highlighting, and its [README](../editors/vim/README.md) has the tested Vim 9.1 +
[yegappan/lsp](https://github.com/yegappan/lsp) configuration. It launches the bundled
`laminar-lsp --stdio` (or `cli/laminar lsp --stdio`) and passes `workspaceConfig` to the server.
Formatting (`:LspFormat`), quick fixes (`:LspCodeAction`), inlay hints (`showInlayHints` /
`:LspInlayHints`), and optional semantic highlighting (`semanticHighlight`, default off) are
documented there, along with the features this client does not support.

## Performance

Measured on 2026-12-26 with `bun run bench:lsp` (`scripts/measure-lsp.ts`) against the bundled
Node launcher built by `bun run lsp:bundle`. Machine: Apple M5 Pro, 48 GiB RAM, macOS 26.6.2
(Darwin 25.6.0), arm64; runtime: Node v24.13.1 for the server launcher, Bun 1.4.2 for the script.
The recorded run took 13.2 s.

Methodology:

- Protocol timings run through the real stdio server. Diagnostics latency is from sending
  `didOpen`/`didChange` to receiving the matching published diagnostics; "post-debounce" subtracts
  the server's 150 ms debounce timer (`max(0, total - 150 ms)`).
- Warm hover/definition are 30 requests each after diagnostics are published, at a resolved
  occurrence (valid inputs) or an identifier in the damaged buffer (malformed input); p95 is the
  nearest-rank 95th percentile. Each request travels over stdio and includes the server's two
  event-loop yields.
- Inputs: small = `examples/language/records.lm` copied to an isolated directory (12 lines, 145 bytes);
  large = `examples/language/flow.lm` (568 lines, 12,440 bytes); generated = 400 definitions (1,598 lines,
  18,446 bytes); malformed = 300 damaged blocks (901 lines, 23,260 bytes). Hover/definition at the
  generated file's `f398` call, `flow.lm`'s `inc(~x)` call, and `records.lm`'s `main()` call.
- Blocking is the synchronous wall time of a fresh full `analyzeFileDocument` call on each input
  with a fresh `ItemCache`, two runs after a small JIT warm-up; the server runs this work
  synchronously on its event loop.
- Cancellation uses a fresh server per input: an uncached hover (which would trigger full analysis
  if not cancelled first) and `$/cancelRequest` is sent 2 ms (small), 5 ms (large), 5 ms
  (generated), or 3 ms (malformed) after the hover request. This includes first-analysis JIT
  because the server is fresh.
- Memory: in-process 30 edits of the generated file change one definition's body each time, use a
  fresh snapshot (as close/reopen does), share one `ItemCache` session, and force GC before
  measuring `heapUsed` (`Bun.gc(true)`). RSS through stdio is the server process's RSS (`ps`) after
  the first analysis and after 6 edit/close/reopen cycles, without forcing Node GC.

Recorded run:

| Measurement | small | large (`flow.lm`) | generated (400 defs) | malformed |
| --- | --- | --- | --- | --- |
| Full analysis, `didOpen` total / post-debounce | 163.1 / 13.1 ms | 422.5 / 272.5 ms | 664.2 / 514.2 ms | 170.5 / 20.5 ms |
| Edit diagnostics, `didChange` total / post-debounce | 162.8 / 12.8 ms | 232.5 / 82.5 ms | 240.0 / 90.0 ms | 168.5 / 18.5 ms |
| Warm hover median / p95 | 4.9 / 5.8 ms | 4.9 / 11.3 ms | 4.8 / 4.9 ms | 4.7 / 5.1 ms (no result) |
| Warm definition median / p95 | 4.9 / 5.3 ms | 4.9 / 5.8 ms | 4.8 / 5.2 ms | 4.9 / 5.0 ms (no result) |
| In-process full blocking (max of 2 runs) | 13.7 ms | 319.9 ms | 466.1 ms | 11.5 ms |
| Cancellation: cancel → response | 2.8 ms | 281.4 ms | 523.1 ms | 41.1 ms |

Other results from the recorded run:

- Cold start (spawn → `initialize` response): 126.2 ms. First analysis after cold start on a
  warm-up document: 194.9 ms total / 44.9 ms post-debounce (includes JIT).
- Warm hover/definition worst p95 across valid inputs: 11.3 ms hover, 5.8 ms definition.
- Malformed buffer: diagnostics total 170.5 ms / 20.5 ms post-debounce; warm hover and definition
  returned no result (30/30 null) as expected for a syntax-damaged buffer, in about 5 ms.
- Retained memory (in-process, 30 edits, after forced GC): heap 52.2 MB → 61.9 MB, retained
  +9.6 MB; the shared `ItemCache` grew 400 → 430 entries (430 misses, 0 evictions). Process RSS
  rose 370.0 MB → 483.1 MB without returning pages (+113.2 MB); the heap delta is the retained
  measure.
- Retained RSS through the real stdio server (6 edit/close/reopen cycles): 264.4 MB → 339.9 MB,
  +75.5 MB without forced Node GC.

Comparison with the plan's proposed goals and notable observations:

- **Warm hover/definition under 50 ms p95:** met comfortably; the worst p95 was 11.3 ms and the
  median was about 5 ms. The ~5 ms floor for an already-analyzed request comes from stdio
  round-trip plus the two event-loop yields the server performs to observe cancellation and edits.
- **Diagnostics under 250 ms after debounce for typical examples:** met for the small example
  (13 ms after debounce), the malformed buffer (20 ms), and incremental edits of `flow.lm` (83 ms)
  and the generated file (90 ms). A full cold-cache analysis of `flow.lm` was 273 ms in this run
  (177–273 ms across repeated runs) and the 400-definition generated file was 514 ms (304–514 ms
  across runs), so full first-open analysis of larger inputs is at or above the proposed goal;
  repeated edits benefit substantially from the item cache.
- **Cold start and variability:** cold start was 74–195 ms across repeated runs (126 ms recorded);
  full-analysis times vary with JIT and machine load, which is why ranges are noted above.
- **Blocking and cancellation:** full analysis is synchronous, so the event loop is blocked for
  the analysis time (worst measured 466 ms for the generated file) and a cancel arriving during
  it waits until the check finishes (measured 281 ms for `flow.lm`, 523 ms for the generated file;
  small and malformed checks finish or cancel in a few to tens of milliseconds). The plan expects
  cooperative checker budgets/yield points or a worker only if measurements require it; these
  numbers identify the long checks where that would matter.
- **Surprising application-discovery cost:** opening a document without an `app` header searches
  ancestor directories for a sibling application that loads it, analyzing candidate `.lm` files.
  In `examples/` with eleven application files, opening the small `examples/language/records.lm` directly
  took about 700 ms for every fresh analysis versus about 4–20 ms for the same file copied to an
  isolated directory (the small input above). This was an observed measurement, not changed in
  phase 4; a real editor opening standalone examples beside many app files will pay that scan
  cost on each cold check.
- **Memory:** retained heap growth is small and tracks cached checked groups (one new group per
  distinct edited definition; 30 edits added 30 entries). The item cache is bounded by its
  default 4000-definition budget, so long sessions eventually evict; RSS growth is larger than
  live heap because neither runtime returns freed pages to the OS promptly. Closing a document
  clears its published diagnostics and analysis snapshots but, by design, leaves its checked
  groups in the process-wide item cache.

## Current limits

Cross-file definition is available for files loaded into the analyzed application. References,
highlights, and rename stay within the current document. Rename requires a client that advertises
versioned document edits. Exported and platform entry symbols, types, constructors, record fields,
structural tags, and shorthand pattern bindings are outside the rename scope. Incomplete bodies
offer conservative lexical completion without inferred types.

Virtual builtin documents remain follow-up work: go to definition on a builtin deliberately returns
no location rather than inventing an authored source position. Range and on-type formatting,
workspace symbols, and code actions beyond the structured compiler fixes above remain follow-up
work. Synchronous checking can block the event loop for large files, delaying cancellation and
queries until the check completes. Automatic server download/installation is not implemented, and
publishing the Zed grammar/extension commits to Laminar-owned repositories remains a manual owner
step for fresh-machine Zed installation.
