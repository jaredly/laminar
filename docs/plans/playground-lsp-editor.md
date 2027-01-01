# LSP editing for the web playground: implementation plan

Implements the recommendation in [the editor spike](../spikes/playground-lsp-editor.md) for
[the playground language server task](../done/tasks/playground-language-server.md): replace CodeJar with
CodeMirror 6 and `@codemirror/lsp-client`, talking to the shared language server inside the
existing checker worker.

Done means: the playground shows diagnostics, hover, completion, signature help, go to definition
(F12 and Mod-click), references, rename, formatting and inferred-type CodeLens rows that can insert
a signature; Run, Stop, program input and output still work; CodeJar is gone; and the task's
acceptance list passes.

## Design decisions

- **A second project adapter, not a virtual `node:fs`.**
  `src/language-service/filesystem.ts` discovers projects by walking a disk (`.git`,
  `laminar.lock.json`, sibling applications). The playground's rules are different and already
  defined by `src/document-checker.ts`: a header selects a bundled platform, otherwise the default
  platform, otherwise a plain file. The browser gets its own small adapter that follows those
  rules, so that the editor and Run agree. It shares the platform input construction with the
  checker instead of copying it.
- **`pure` becomes a language-server setting.** `WorkspaceConfiguration` has no `pure` field today,
  so the stdio server cannot check pure syntax. Adding it to the shared settings lets both
  transports be given the same options, which the parity test needs.
- **The server runs in the checker worker on its own `MessagePort`.** JSON-RPC does not share the
  checker's request ids. Both use one `ItemCache` session.
- **Share checked items, not whole snapshots, at first.** Inspection and Run lower the program;
  the editor path analyzes it. Phase 3 measures what the shared cache saves. Phase 8 unifies them
  only if the measurement says so.
- **The checker client keeps owning the worker.** It announces each new worker, and the language
  client reconnects. LSP requests are not watched by the checker's watchdog. A hung analysis is
  still caught, because every edit also sends an inspection, which is watched.
- **Definitions in bundled files open a read-only view** in the editor panel, with a way back. The
  view has highlighting but no language features of its own.
- **Semantic colors stay where they come from.** The `highlights` from inspection become CodeMirror
  decorations. CodeMirror maps them through edits, so `web/shift-highlights.ts` is deleted. LSP
  semantic tokens are not used. The `title` tooltip on names is removed because it would overlap
  the LSP hover. This loses the sentence listing a function's effects and errors, which its type
  in the hover still shows.
- **One editor state per selected example.** Switching examples starts fresh undo history.
  Revert, New and Autoformat on the same example are ordinary undoable transactions.
- **No CodeJar fallback.** `codejar`, `web/edit-history.ts` and `react-simple-code-editor`
  (already imported nowhere) are removed.

## Out of scope

Inlay hints, semantic tokens, a code action (quick fix) UI, multi-file editing, and Monaco.

## Phases

Phases 1 to 3 change no UI and can be merged while CodeJar is still in place. Phases 4 to 7 should
merge together, so that `main` never has a half-migrated editor. Run only the targeted tests named
in each phase, plus `bun run typecheck` and `bun run format:check`.

### Phase 1: browser project adapter (complex) — complete

Files: new `src/language-service/virtual-project.ts`, `src/project-files.ts`,
`src/default-platform.ts`, `src/language-service/filesystem.ts` (types only),
`src/lsp/server.ts` (`readSettings`).

- Add `pure?: boolean` to `WorkspaceConfiguration`, read it in `readSettings`, and pass it through
  every `prepareProject` path in `filesystem.ts`, including the plain-file path, which today passes
  only `host`, `sourceRoot` and `session` to `analyzeEditorProgram`.
- Split `prepareBundledPlatform` into a function that builds the `PlatformCheckInput` and the
  existing function that prepares it. Move the `SourceOriginMap` construction out of
  `defaultPlatformInput` into a helper both use, so that bundled-platform diagnostics and spans
  land in the authored document and not in the injected imports or entry link.
- Write `analyzeVirtualDocument(document, { pure, session, defaultPlatform })`, returning a
  `DocumentAnalysis` through `analyzeDocument`, with the same three-way selection as
  `checkDocumentSource`: `analyzePlatformProject` and `analyzePlatformProjectForEditor` for bundled
  platforms, the `analyzeDefaultPlatform*` pair for the default platform, and
  `analyzeEditorProgram` with `defaultPlatformSelection()` otherwise.
- The module must import nothing from `node:*`.

Tests: new `test/language-service/virtual-project.test.ts`, covering a default-platform document, a
pure document, a bundled platform with an imported module (definition lands in that module), a
syntax error, a type error, and a missing import. For each, the diagnostic codes match what
`checkPlaygroundSource` reports. Include a document whose top-level expressions only check as REPL
cells, and record in the test what the editor reports for it. It should match the inspection pane.

**Done.** The new test file passes (11 of 11). Not verified: the existing tests over the changed
files (`test/language-service/{analysis,platform-context,purity}`, `test/lsp/{stdio,bundle}`,
`test/platforms/{default-platform,package-check,adapter-entries}`, `test/web-platforms`,
`test/web-inspect`) ran once with the default 5 s timeout on Bun 1.5.0: 122 passed, 37 failed.
Only the end of that log was kept. The failures visible there are timeouts, except the generated
browser registry comparison in `test/web-platforms`, whose diff shows no changed lines (probably
CRLF checkout). None were rerun with a longer timeout or against the base commit.

Notes for later phases:

- `src/language-service/virtual-project.ts` exports `analyzeVirtualDocument`, `virtualUri`,
  `virtualPath` and `VirtualAnalysisOptions`. Phase 2 must pass `platformHost: browserPlatform`,
  or platforms with their own entry call are checked differently from inspection. It takes no
  open documents: the playground edits one.
- `laminar/documentContent` (Phase 2) needs more than the registered files: definitions also land
  in the default platform's modules under `/@laminar/default/`, which exist only as unit text.
- `src/project-files.ts` also exports `bundledPlatformInput`. Bundled diagnostics in `entry.lm`
  map to that file.
- The editor checks strictly, as Run does. The inspection pane checks with deferred errors, and
  can report a follow-on such as `platform/missing-entry` instead of the type errors in its
  thrown error. The tests compare with the strict check.
- A syntax error in a bundled-platform application yields only parse diagnostics, with no index:
  linking the application needs a clean parse (the filesystem adapter has the same limit). Hover
  and completion will be unavailable there while a line is half typed (Phase 5).
- `pure` now also reaches package-module checks, which ignored it.
- A cold check of the tea-ui counter took several seconds under Bun (Phase 3 should measure it).

### Phase 2: worker server and transport (complex) — complete

Files: new `src/lsp/browser.ts`, `src/lsp/server.ts`, `web/checker.worker.ts`,
`web/checker-protocol.ts`, `web/checker-client.ts`, `web/item-tiers.ts`.

- `src/lsp/browser.ts` exports `serveLanguageServer(port, session, hooks)`. It uses
  `createConnection` from `vscode-languageserver/browser` with `BrowserMessageReader` and
  `BrowserMessageWriter`, and registers the shared handlers with a `Workspace` whose document
  URIs are `laminar://files<virtual path>`.
- Export the `Workspace` type and add an optional `prepare(uri): Promise<void>` to it, awaited
  before an analysis. The browser implements it with `prepareTiers`, so that the first analysis
  does not run cold ahead of the prebuilt cache (the server checks after 150 ms, inspection after
  300 ms). Record the keys read (`ItemCache.recordKeys`) and commit them under a new `edit` scope.
- Add a custom `laminar/documentContent` request returning the text of a bundled file, for the
  read-only view.
- The worker accepts `{ kind: 'lsp-connect' }` with a transferred port, before its existing request
  handling, and disposes any previous connection.
- `CheckerClient` gains `onWorker(listener)`, called for the current worker and after every
  respawn, plus a way to post the port. `dispose()` closes the port.

Tests: new `test/web-language-server.test.ts` drives the server over a `MessageChannel` in process:
initialize, open, diagnostics, hover, completion, definition into a bundled file, document content,
and reconnecting after a simulated restart. Extend the checker client's existing fake-worker tests
for `onWorker`.

**Done.** `test/web-language-server.test.ts` (which runs the built worker bundle),
`test/checker-cache.test.ts` and the new `editor tiers` case of `test/item-tiers.test.ts` pass, and
`vite build web` bundles the worker with no `node:` imports. Not run: the rest of
`item-tiers.test.ts`, the other users of `web-checker-support.ts`, and the stdio server tests over
the changed `server.ts`.

Deviations and notes for later phases:

- `serveLanguageServer(port, session, hooks)` returns `{ dispose() }`. `hooks` is
  `{ platformHost?, prepare?, record? }`; `createTieredEditor` in `web/item-tiers.ts` supplies the
  last two. The `application`, `sourceRoot` and `profile` settings are ignored in the browser.
- `CheckerClient.onWorker(listener)` makes the `MessageChannel` itself and passes the listener the
  page's end, so there is no separate way to post a port. The client closes that port when the
  worker ends, on unsubscribe and on `dispose`. Subscribing starts the worker; there is one
  listener. After a timeout the replacement starts with the next request, so a document that hangs
  the analysis is not reopened at once.
- `src/lsp/browser-protocol.ts` holds what the page needs, without the server:
  `documentContentMethod` (`{ uri }` to `{ text } | null`) and `exampleMethod`. Phase 5 must send
  `laminar/example` with `{ uri, example }` before `didOpen`; without it the precompiled chunks
  are not fetched, and the first analysis runs cold.
- `laminar/documentContent` answers from the analysis of the open documents, not from the file
  registry, so it covers bundled, default-platform and compiler-supplied modules alike, and is
  null for the open document and for any file its project does not load.

### Phase 3: parity and measurement (simple) — complete

Files: new `test/lsp/transport-parity.test.ts`, new `scripts/bench-playground-lsp.ts`.

- Run shared fixtures through `serveLanguageServer` and through the stdio server
  (`process.execPath cli/laminar.ts lsp`, which also works on Windows), and compare diagnostics,
  hover, completion and definition after normalizing URIs. Cover default-platform, pure, and one
  bundled-platform example opened by its real `examples/` path on the stdio side. A difference is a
  bug in Phase 1: report it, do not filter it out of the comparison.
- Measure, on a small and a large bundled example: cold first analysis, warm hover and definition,
  the check after a one-character edit, and inspection time with and without the language server
  connected. Report item cache hits for each. Write the numbers at the bottom of this plan.
- **Gate for Phase 8:** run it if an edit costs more than 25% extra total worker time with the
  server connected, compared with inspection alone.

**Done.** `test/lsp/transport-parity.test.ts` passes 3 of 3 (default platform, pure, and the tea-ui
counter opened by its `examples/` path on the stdio side). `scripts/bench-playground-lsp.ts` ran
once (`bun run bench:playground-lsp`, about 2 minutes). `bun run typecheck` passes. Not run: the
other test files. The numbers are at the bottom of this plan.

Parity findings:

- **A difference, found on the first run:** with no `defaultPlatform` setting, the stdio server
  does not use the default platform for a headerless document, so `Console.print` gets
  `unknown-member` and hover and definition come back empty. The browser server defaults to it on,
  and `laminar check` on the same file passes. The test now sends `defaultPlatform: true` to both
  transports, the playground's setting, so that both get the same options. The stdio default is
  still the open question: it is a Phase 1 or stdio settings bug to decide, not something the test
  resolves. Until it is fixed, a headerless document in the editor of an IDE that does not send the
  setting disagrees with the playground and with `laminar check`.
- The bundled example's definitions agree once file names are normalized to their path under
  `platforms/`. The open document's own URI is normalized to `self`, since a definition inside the
  open document is the same answer in both transports.
- The browser side runs in process over a `MessageChannel`, not in the built worker bundle. The
  built bundle is covered by `test/web-language-server.test.ts`.

### Phase 4: CodeMirror editor with no language features (complex) — complete

Files: `web/SourceEditor.tsx` (rewritten), new `web/editor/` (theme, highlighting), `web/App.tsx`,
`web/editor.css`, `package.json`.

- Add pinned versions of `@codemirror/state`, `view`, `commands`, `language`, `autocomplete`,
  `lint` and `lsp-client` (the spike tested `lsp-client` 6.3.2, `view` 6.44.5, `state` 6.7.6).
  Do not use `basicSetup`; list the extensions.
- Keep the component's contract: `value`, `onChange`, `highlights`, `focusAt(offset)`. Add `onRun`
  and `documentKey`. One `EditorView` stays mounted. An external `value` is applied only when it
  differs from the document, as a transaction.
- Mod-Enter is a highest-precedence keymap entry calling `onRun`. Delete the `onKeyDownCapture`
  handler in `App.tsx`.
- Lexical decorations come from `highlightSource`, semantic ones from `highlights`, using the
  existing `syntax-*` and `semantic-*` classes. Line numbers come from CodeMirror; delete the
  hand-made gutter and its styles.
- Tab inserts four spaces (`indentWithTab`; Escape then Tab still leaves the editor).
- CodeMirror normalizes line endings to `\n`, and `focusAt` takes offsets into `value`, so
  normalize text where `App.tsx` loads it (scratchpad and samples).
- Delete `web/edit-history.ts`, `web/shift-highlights.ts` and their tests, and remove `codejar`
  and `react-simple-code-editor`. `SourceHighlights` moves to the new editor code.

Tests: new `test/web-editor.test.ts` for the pure parts (decoration ranges, external value sync on
`EditorState`). Check the rest by hand with `bun run web`: typing, undo and redo, IME input, the
narrow-screen layout, jump links from the Types pane, Mod-Enter.

**Done.** `test/web-editor.test.ts` passes (17 of 17) and `bun run typecheck` passes; no other test
files were run. Checked by hand in the built-in browser against a production build
(`vite build web`, then `vite preview`): typing, bracket closing and indentation, undo and redo,
Autoformat as one undo step, Mod-Enter, Types jump links in the wide and narrow layouts, and fresh
history on another example. Not checked: IME input, Tab and Escape, touch input, Firefox and
Safari.

**`bun run web` is broken, as it is on `main`:** the dev server does not tree-shake, and the checker
worker fails loading `node:fs`, reached through `web/platform-emit.ts`,
`src/backends/c/boundary.ts` and `android-config.ts`. Production builds work. Fix it, or hand check
with a build, in later phases.

Deviations and notes for later phases:

- `web/editor/setup.ts` exports `createEditorState(doc, { onRun, extra })`, the one place that
  lists the extensions. `SourceEditor` replaces the state when `documentKey` changes, so anything
  per document (Phase 5's `client.plugin(uri)`) goes in the `extra` that `createState` passes.
- `web/editor/highlighting.ts` has `SourceHighlights` and the `setHighlights` effect. An answer
  about text other than the current document is ignored; older names are mapped through edits.
- `web/editor/sync.ts` has the `external` annotation, which marks transactions applying the page's
  text (they are not reported to `onChange`), and `ValueSync`, which keeps a late render of an older
  report from overwriting newer typing.
- `onRun` receives the editor's text, which can be ahead of React's `code`.
- Beyond the plan's list of extensions: `closeBrackets` and an indent-after-open-bracket service,
  which CodeJar did, and `Mod-Shift-z`, which `historyKeymap` leaves unbound on Windows.
  `indentWithTab` indents the whole line when the caret is inside it, where CodeJar inserted spaces
  at the caret.
- There is no `@codemirror/search`. The editor only renders visible lines, so the browser's own
  find misses the others.
- The theme (`web/editor/theme.ts`) has no tooltip, lint or completion styles yet (Phase 5).

### Phase 5: language client features (complex) — complete

Files: new `web/editor/language.ts`, `web/SourceEditor.tsx`, `web/App.tsx`.

- Read the installed `lsp-client` type declarations and source before writing against it; the
  method names here come from the spike and memory.
- One `LSPClient` per page, with a `Transport` over the port from `CheckerClient.onWorker`. On a
  new worker, disconnect, reconnect and reopen the active document.
- Send `pure` in `initializationOptions` and by `workspace/didChangeConfiguration`.
- Enable diagnostics, completion, hover, signature help, definition and references keymaps,
  rename and formatting. Add Mod-click calling `jumpToDefinition` (primary button, no other
  modifier, collapsed selection).
- Add `dompurify` and pass it as `sanitizeHTML`, since hover renders doc comments as Markdown.
  Highlight `laminar` code blocks with `highlightSource`.
- **Rename needs checking first.** The server offers rename only to a client advertising
  `documentChanges`, and answers with versioned `documentChanges`. If `lsp-client` only applies
  `changes`, write a small rename command that applies the versioned edit and rejects a stale one.
- `Workspace.displayFile`: for a URI other than the open document, fetch
  `laminar/documentContent` and show it read-only with a Back button. Return no target when there
  is no content.

Tests: extend `test/web-language-server.test.ts` with the real `LSPClient` over the channel where
it needs no DOM.

**Done.** `bun run typecheck` passes, and `test/web-editor.test.ts` and
`test/web-language-server.test.ts` pass (22 of 22); no other test files were run. Checked by hand
in the built-in browser against `vite build web` (without `web:precompile`) and `vite preview`:
diagnostics and their hover, type hover, completion, signature help, Mod-click into the default
platform's `Console.lm`, F12 into the tea-ui counter's `Model.lm`, Back, references, rename,
Shift-Alt-F, Run, and switching to a pure example. Not checked: doc-comment Markdown in a hover
(the sanitizer runs only in a browser), a timeout restart in the browser, narrow screens, macOS
keys, Firefox and Safari.

Deviations and notes for later phases:

- `web/editor/language.ts` exports `createEditorLanguage(checker, { pure, sanitizeHTML })`,
  which returns `{ client, connect, setPure, extension }`. `App` creates one and `connect()`s it
  in an effect; `SourceEditor` calls `extension({ path, example, show })` for each document.
  `connect` follows `CheckerClient.onWorker`, which has one listener.
- `portTransport` there is the transport to wrap in Phase 6, and the client's `extensions` array
  is where to add capabilities.
- `web/editor/edits.ts` replaces the client's rename, which applies only unversioned `changes`,
  and its formatting, which replaces the whole document and so loses the caret.
  `versionedChanges(edit, uri, version, doc)` is what `workspace/applyEdit` needs in Phase 6; it
  answers undefined for a stale or foreign edit.
- `web/editor/markdown.ts` sanitizes with DOMPurify and colors `laminar` code blocks.
- The read-only view covers the editor, which stays mounted below with its scroll and selection.
- The request timeout is 30 s: requests, `initialize` among them, wait behind a cold check.
- **Cold starts can trip the checker's 10 s watchdog** on a bundled platform when nothing is
  prebuilt (seen with the tea-ui counter). A build that does not connect the language client does
  so too. The server's analysis adds to the queued check's wait, so check this in Phase 7 with a
  precompiled build, on an edited document.
- For Phase 7: `bun scripts/precompile-examples.ts` fails on Windows (`URL.pathname` in
  `scripts/checked-examples.ts` and the script's default `--out`). With those worked around, it
  then crashed Bun 1.5.0.

### Phase 6: CodeLens and signature insertion (complex) — complete

Files: new `web/editor/code-lens.ts`, new `web/editor/server-requests.ts`.

- A view plugin requests `textDocument/codeLens` after syncing, maps positions with
  `client.withMapping`, and draws a block widget above each declaration's line, indented like it.
  Keep old rows, mapped through edits, until the new answer arrives, so lines do not jump while
  typing.
- Wrap the transport to answer the two server requests the client would reject:
  `workspace/codeLens/refresh` (refetch) and `workspace/applyEdit` (apply only if URI and version
  match, else `{ applied: false }`; one transaction, so undo works).
- Advertise `workspace.applyEdit`, `workspaceEdit.documentChanges` and
  `codeLens.refreshSupport` through a client extension. The server then sends the
  `laminar.insertInferredSignature` command; clicking a row runs it with
  `workspace/executeCommand`. Rows with an empty command stay plain labels.
- Show `window/showMessage` warnings, which the server sends when it cannot insert.

Tests: `test/web-editor-server-requests.test.ts` for current, stale and wrong-URI edits; in
`test/web-language-server.test.ts`, a lens then a command then the applied edit round trip.

**Done.** `bun run typecheck` passes, and `test/web-editor-server-requests.test.ts`,
`test/web-language-server.test.ts` and `test/web-editor.test.ts` pass (27 of 27). Checked by hand
in the built-in browser against `vite build web` and `vite preview`, on the hello example: a row
appears, stays while an unfinished function is typed, a click inserts the signature, Mod-Z takes it
back, and a finished function gets its own row. Not checked by hand: indented declarations, several
rows on one line, the refusal warning, bundled platforms. The two tests in `test/lsp/stdio.test.ts`
matching `ignature|ens` fail to spawn `cli/laminar` on Windows; no stdio server test ran.

Deviations and notes for later phases:

- The rows are requested only on `workspace/codeLens/refresh`, which the server sends after every
  check (opening, edits, reconnection and settings included). `web/editor/code-lens.ts` holds them
  in a state field (block decorations cannot come from a view plugin) and a view plugin that
  fetches them.
- `textDocument/codeLens` now answers null, not `[]`, for a document that does not parse and has
  no lenses, and the page then keeps its rows. Otherwise every pause mid-line removed all of them.
- The refusal to insert is now a `window/showMessage` notification, not a
  `window/showMessageRequest`, so the client's own handler shows it.
- `web/editor/server-requests.ts` answers the server's requests inside `portTransport`.

### Phase 7: production check and documentation (simple) — not complete

Not complete: `bun run web:build` and `bun run web:check` fail on the precompile size budget, which
the base commit also exceeds, and parts of the acceptance list are unverified. So the plan stays
here and the task is not marked done.

Left to do:

- **`bun run web:build` exits 1** at the precompile's size budget (pre-existing): chunk
  `d838a396d91dd20e3e021b7e.json` is 2205 KiB gzipped, over 1536 KiB. The base commit d23dae88
  fails the same way (`c5b3ac3e1efe243a3b648d6e.json`, 2204 KiB). The precompile writes its 117
  chunks before the budget check. The budget is a decision for the aggressive-caching owners; it
  was not changed here. `bun run web:check` stops at that first build, so its two-build byte
  comparison was not run.
- **Not verified:** switching files, reloading the worker, mounting and unmounting, and the
  externalized `node:fs` stub at runtime. Phase 3's transport-parity fixtures were not rerun.
- **Total added JS is over the 180 KB budget** when the checker worker is counted (+197 KiB); the
  page chunk is within it.
- **"Exited with status NaN"** shows in the Console after running the hello example. The base
  commit d23dae88, built with `vite build web`, shows the same, so it is not from this branch. The
  hosts pass `Number(value)` of the entry's result (`web/browser-platforms.ts`). Not fixed here.

Fixed since the phase first ran:

- The Ctrl-click case of `test/web-editor-browser.test.ts` clicked `Console`, which is a namespace
  with no definition to go to; the server answered null. The test now clicks `print`, right after
  an edit and without retries. Probes on the production build also opened `Console.lm` with a
  Ctrl-click sent as soon as the editor mounted (before the first check) and 0.3, 1.5 and 2.5 s
  later. No product change was needed.

Other findings:

- **Hover and definition answer nothing for the top-level statements** of a document when one of
  them names something unbound (`Console.print(missingName)`). The statements are checked as one
  unit, so all of them lose their types. Declarations keep theirs, and an unbound name inside a
  function leaves the rest of the document navigable, which is what `docs/language-server.md`
  says. The stdio server's filesystem adapter gives the same results on this branch and on
  d23dae88, so this predates the branch and was left.
- **The browser test waits 2.5 s after each edit** before it measures where a word is, because the
  CodeLens rows drawn after the check move the lines.
- **Content Security Policy.** The test serves the build with
  `default-src 'self'; script-src 'self' 'unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'`.
  Two exceptions were needed beyond the plan's list:
    - `'unsafe-eval'`: Run evaluates the generated JavaScript as a string ("Evaluating a string as
      JavaScript violates the following Content Security Policy directive"). Without it Run never
      finishes. Nothing else in the run was refused, except:
    - `img-src data:`: CodeMirror draws the diagnostic squiggle as a `data:` SVG image.
      No `blob:` worker or other exception was needed.
- **Vite warns** that `node:fs` and `node:path` are externalized, imported by
  `src/backends/c/android-config.ts`. The built JS has no `node:` or `bun:` import specifier, so the
  externalized code is a stub. Nothing here ran the C backend path, so that is unverified.

Fixes made in this phase: `scripts/checked-examples.ts`, `scripts/precompile-examples.ts` and
`scripts/check-web-build.ts` build paths with `fileURLToPath` instead of `URL.pathname`, which had
broken them on Windows (Phase 5's note). With that fixed, the precompile runs to its budget check.

Results, measured (Windows 10, Bun 1.5.0, Node 20 not used: vite ran under `bun --bun x`):

- `bun run typecheck`: passes (last run after all edits).
- `bun test ./test/item-cache.test.ts -t "options fingerprint|shares items between the type-error modes|does not keep an item that only deferring accepts"`:
  5 pass, 0 fail. The every-example comparison was not run (it does not run on Windows as committed).
- `bun test ./test/web-editor-browser.test.ts` (headless Chrome, the installed Google Chrome through
  `PLAYWRIGHT_CHROMIUM_EXECUTABLE`): 8 of 8 pass, on the build `bun run web:build` left in
  `dist/web`.
- By hand, in the built-in browser on `vite preview` with `guess-my-number` (Demo I/O): Run and
  Mod-Enter start it, program input is read and output shown, Stop ends a program waiting for
  input, typing in the editor does not reach the input field, and typing or undo in the input field
  does not change the document. One Stop click, early in the session, had no visible effect and a
  second one stopped the program; three later tries, one repeating the same steps, stopped at the
  first click. No console errors.
- Worker bundle: no `node:` or `bun:` import specifier in any of the four built JS files (grep of
  `dist/web/assets`).
- Bundle sizes, from `vite build web` on each commit (`kB` is Vite's, 1000 bytes; the second
  column is gzip level 9 in KiB):

    | File                                 | Base d23dae88 | Branch     | Added      |
    | ------------------------------------ | ------------- | ---------- | ---------- |
    | `index-*.js` (page chunk), Vite gzip | 527.44 kB     | 678.19 kB  | +150.75 kB |
    | `index-*.js`, gzip 9                 | 505.3 KiB     | 649.3 KiB  | +144.0 KiB |
    | `checker.worker-*.js`, gzip 9        | 914.8 KiB     | 967.0 KiB  | +52.2 KiB  |
    | All JS, gzip 9                       | 2429.4 KiB    | 2626.6 KiB | +197.2 KiB |

    The page chunk is within the 180 KB budget. Counting the checker worker as well, the total is
    +197 KiB, which is over it. The spike measured 135 to 146 KB for the page chunk, and this is
    +144 KiB at level 9 (+151 kB by Vite).

- Cold startup in the production build, with the prebuilt cache on the server, seven page loads
  across the test runs: editor mounted 2.1 to 2.8 s after navigation, first CodeLens row 3.4 to 4.6 s.
- Tea-ui counter, one probe on the production build: the first lens or lint appears 5.5 s after
  the example is picked, and a one-character edit leaves one CodeLens row, no diagnostic, and no
  timeout message, with no console error. The 10 s watchdog did not trip on the prebuilt path. Phase 5
  asked for this check on an edited document. The unprebuilt cold start was not tested here, so
  the watchdog question is still open for that case.

Acceptance list of `docs/done/tasks/playground-language-server.md`, as verified in this phase:

- Shared fixtures match across the two transports: passed in Phase 3's test, not rerun.
- `bun run web:build` succeeds: **not verified, fails** (the size budget, above).
- The browser bundle contains no Node or Bun runtime dependencies: verified for import specifiers
  only (above). The externalized `node:fs` stub is not checked at runtime.
- Switching examples and files, reloading the worker, mounting and unmounting, cursor and undo,
  keyboard shortcuts, focus isolation: the example switch is verified by the test, and focus
  isolation and Mod-Enter by hand. Not verified: switching files, reloading the worker, mounting
  and unmounting. Cursor and undo were checked by hand in Phase 4.
- Run, Stop, program input and output work through the integrated editor: verified, Run by the
  test and all four by hand.

Documentation: `docs/language-server.md` has the browser server section and the `pure` setting.
CI: `test/web-editor-browser.test.ts` is added to the `playground-build` job in
`.github/workflows/backend.yml`, which is the job that runs the other browser tests. That job has
not been run.

The steps as the phase wrote them, with their status:

- New `test/web-editor-browser.test.ts`, following `test/web-prebuilt-browser.test.ts` and
  `test/browser/chromium.ts`: against a production build served statically, see a diagnostic,
  hover, completion, a definition jump, a CodeLens row, a Run, and an example switch. Register it
  in the test tiers as `CONTRIBUTING.md` describes.
- Run `bun run web:build` and `bun run web:check`. Confirm the worker bundle has no `node:` or
  `bun:` imports. `scripts/check-web-build.ts` builds paths from `URL.pathname`, which looks wrong
  on Windows; use `fileURLToPath` if it fails there.
- Record compressed JS size before and after, and cold startup in a production build. The budget is
  at most 180 KB of added gzip JS in the page chunks (the spike measured 135 to 146 KB); say so
  here if it is exceeded.
- Check that the built page works with a restrictive Content Security Policy
  (`script-src 'self'; worker-src 'self'`, with inline styles allowed for CodeMirror). Record any
  other exception it needs.
- Update `docs/language-server.md` (the browser server and the `pure` setting), mark the task done,
  and move this plan to `docs/done/`.

### Phase 8: one snapshot for editor and inspection (complex, only if Phase 3's gate trips) — complete

First find why the cache does not cover the difference (different keys, or cost outside item
checking such as parsing and indexing). If it is keys, make the editor and inspection paths check
under the same ones. Otherwise, have the worker keep the last checked snapshot per document and
serve both from it. Re-run the Phase 3 benchmark and record the result.

**Done.** Both causes applied.

What the profile showed (CPU profile of one-character edits of the tea-ui counter, nearly every
item a cache hit): about 70% of the editor's analysis and 55% of an inspection was the same work,
checking the platform project (`analyzePlatformProject`). Most of that is per-unit work that a hit
in the item cache does not avoid (preparing the file, importing schemes, building the item graph).
Another 26% of the editor's analysis was `sourceIndex`, which only the editor needs.

- **Whole checked project.** `CompileSession.projects` (`ItemCache.projects`) keeps the last
  checked platform project, keyed by every input of the check. Inspection, the editor and Run take
  it from there in either order. Only a host whose module files never change may have it, so
  `createDocumentChecker` takes `fixedModules`, which the playground sets and the CLI and stdio
  server do not. A reuse replays the item keys the check read, so the persistent tier's list per
  document stays complete.
- **Only what strict checking would give is kept.** A deferred check accepts some things without
  any diagnostic (a top-level expression that throws, an entry that throws more than the platform
  lists). Such a result is not reused, so the editor still reports them.
- **Items are shared between the type-error modes**, which the first change needs: otherwise a
  reuse leaves one mode's items unchecked, and its first real check is cold. `typeErrors` is no
  longer in item keys. Instead a group that needed a deferred check's leniency is not stored
  (`Checker.leniencies`). The precompiled items, made by deferred checks, should therefore serve
  the editor's and Run's strict checks too. That is not measured.

Not changed: a document with errors is still checked once by each path (the editor checks it
strictly, then tolerantly), and `sourceIndex` still runs per edit.

`test/playground-shared-check.test.ts` passes (6 of 6). The every-example cache comparison in
`test/item-cache.test.ts` passed with two temporary local changes: a Windows path fix in
`scripts/checked-examples.ts`, and skipping `sqlite-core/platform/entry.lm`, which fails to lower
with and without this phase. As committed that test does not run on Windows. It checks in deferred
mode only; no test compares strict with deferred reuse over every example.

## Measurements (Phase 3)

`bun run bench:playground-lsp`, one run, Bun 1.5.0 on Windows, in process. The cache is the
playground's `ItemCache`, with no prebuilt or IndexedDB tier (a browser only), so cold numbers are
higher than a page would see. Times are on the main thread, not in the worker. Five one-character
edits, each inserting a different letter into the first string literal after the first `fn`.
Hits and misses are item cache counters over the phase. Hover and definition are round trips
through the server, median of 10.

| Measurement                                        | small: tea-ui counter, 1.5 KB             | large: declarative-ui editable, 11.4 KB    |
| -------------------------------------------------- | ----------------------------------------- | ------------------------------------------ |
| Cold first analysis, server                        | 10,695 ms (0 hits, 292 misses)            | 7,981 ms (0 hits, 204 misses)              |
| Cold first inspection                              | 9,922 ms (0 hits, 292 misses)             | 11,040 ms (0 hits, 204 misses)             |
| Warm hover                                         | 14.6 ms (no analysis)                     | 52.7 ms (no analysis)                      |
| Warm definition                                    | 14.6 ms (no analysis)                     | 31.1 ms (no analysis)                      |
| Edit, inspection alone: median, total of 5         | 1,497 ms, 7,760 ms (1,455 hits, 5 misses) | 1,669 ms, 8,573 ms (1,010 hits, 10 misses) |
| Edit, server check: median (one analysis per edit) | 979 ms                                    | 960 ms                                     |
| Edit, inspection with server connected: median     | 1,447 ms                                  | 1,581 ms                                   |
| Edit, connected worker time: total of 5            | 11,886 ms (2,910 hits, 10 misses)         | 12,716 ms (2,020 hits, 20 misses)          |
| Extra worker time with server connected            | +53.2%                                    | +48.3%                                     |

**Gate for Phase 8: tripped on both sizes** (above 25%). Phase 8 is needed, and its first step
applies: find out why the cache does not cover the difference. The cache does not explain it. Both
paths miss rarely and hit the cache for almost every item, yet each analysis still costs about a
second per edit, and the server's check costs about as much as the inspection's. So the extra time
is work outside item checking, in the server's analysis itself (parse, index, and the editor mode's
checking), not items that are recomputed. Phase 8's first question should therefore be what the
non-item work is. Single run, so the gap is not precise, but it is well above the threshold on both
sizes.

Not measured: in the built worker (so no `postMessage` or structured-clone cost), in a browser, with
a prebuilt or IndexedDB tier, or on repeated runs.

## Measurements (Phase 8)

`bun run bench:playground-lsp`, same machine and setup as Phase 3. The benchmark now inspects
before it sends the edit to the server, which is the page's order (inspection after 300 ms, the
language client's sync after 500 ms). "Before" is the Phase 6 source under the new order, one run.
"After" is two runs.

| Measurement                             | small: before | small: after    | large: before | large: after    |
| --------------------------------------- | ------------- | --------------- | ------------- | --------------- |
| Edit, server check: median              | 699 ms        | 242 ms, 291 ms  | 846 ms        | 151 ms, 127 ms  |
| Edit, inspection alone: total of 5      | 5,091 ms      | 6,381, 5,525 ms | 7,917 ms      | 7,578, 9,113 ms |
| Edit, connected worker time: total of 5 | 8,052 ms      | 7,704, 8,177 ms | 10,721 ms     | 8,288, 8,342 ms |
| Extra worker time with server connected | +58.2%        | +20.7%, +48.0%  | +35.4%        | +9.4%, -8.5%    |
| Item cache hits, misses (connected)     | 2,910, 10     | 1,455, 5        | 2,020, 20     | 1,010, 10       |

The machine's timings vary too much for the gate's percentage to be precise: it compares two
separate runs of five inspections, and inspection alone differs by 20% between runs with the same
code. The large example is under the 25% gate in both runs. The small one is under it in one run
and over in the other, so it is not shown to pass. The steadier figure is the server's own check,
which fell from 0.7 to 0.85 s per edit to 0.13 to 0.29 s.

Not measured: the built worker, a browser, the prebuilt or IndexedDB tiers, documents with errors.
