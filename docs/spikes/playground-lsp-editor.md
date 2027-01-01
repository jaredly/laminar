# LSP editing for the web playground

Status: research note and recommendation (not an implementation plan)
Follow-up: [Connect the playground editor to the Laminar language server](../done/tasks/playground-language-server.md)
Date: 2026-12-30
Base: `main` at `96b7b92f`

## Summary

**Replace CodeJar with CodeMirror 6 and use the official `@codemirror/lsp-client`; do not try to
build the requested features into the current contenteditable editor, and do not take on Monaco for
this page.**

The language-server side is already ahead of the editor. The shared server in
[`src/lsp/server.ts`](../../src/lsp/server.ts) already implements diagnostics, hover with Markdown
documentation, definition, completion, signature help, references, highlights, rename, semantic
tokens, inlay hints, code actions, formatting, and CodeLens. Its CodeLens response is exactly the
requested inferred-type line above top-level definitions, with an optional command that inserts the
inferred signature. See the [language server guide](../language-server.md).

The missing piece is the browser client and its editing surface. CodeJar is a small
contenteditable highlighter with no model for decorations, widgets, tooltips, or keyboard commands.
Adding hover, command-click navigation, and in-place CodeLens rows to it would mean building a
small editor toolkit around DOM replacement and manual line geometry. CodeMirror supplies those
primitives already, and its first-party LSP client supplies most of the protocol work.

This is **not** a choice between an LSP package and writing an LSP client. CodeMirror gives us a
usable official client for roughly 70–80 KB compressed, plus small focused extensions for the few
features the client does not cover yet (CodeLens, inlay hints, semantic tokens, and versioned
server-initiated edits). Monaco would give broader out-of-the-box protocol coverage, but its editor
bundle alone is roughly five to eight times larger than the whole CodeMirror + LSP client bundle,
before adding `monaco-languageclient` and the VS Code API compatibility stack.

## What the playground has now

- [`web/SourceEditor.tsx`](../../web/SourceEditor.tsx) wraps CodeJar 5 in a contenteditable div,
  turns every edit into a fresh DOM tree of syntax spans, and implements its own undo/redo history.
  It already has a `focusAt(offset)` handle used by compiler-pane jump links, custom keyboard
  handling, composition guards, and a fixed-line-height gutter.
- [`web/checker.worker.ts`](../../web/checker.worker.ts) is one long-lived worker with a
  `CompileSession`/item cache and browser platform hosts. The page talks to it through a custom
  request/reply protocol with a latest-request queue and a watchdog that restarts the worker.
- The compiler is already browser-safe through `compiler-core.ts`; the stdio server entry is
  [`src/lsp/node.ts`](../../src/lsp/node.ts), and the shared protocol handlers are in
  `registerLanguageServer(connection, workspace)`.
- The playground has no CSP today, but static hosting may add one later. The build check in
  `scripts/check-web-build.ts` already enforces deterministic web output.

The browser work that is independent of editor choice is substantial: a host-neutral language
workspace over the playground's virtual/bundled files, a worker transport, and sharing the checked
snapshot with inspection and Run. That work is described below. It is not a reason to keep CodeJar.

## Options

| Option | What we get | What we own | Verdict |
| --- | --- | --- | --- |
| Bolt features onto CodeJar | Existing theme, keybindings, undo, and tiny bundle | Pointer-to-offset hit testing, positioned Markdown popovers, CodeLens rows that reserve vertical space in contenteditable, accessibility/focus handling, and a new bespoke implementation for every later LSP feature | Reject. Plausible for three isolated read-only tricks, but fragile and a dead end as soon as completion, diagnostics, inlay hints, or quick fixes are wanted. |
| CodeMirror 6 + `@codemirror/lsp-client` | Real editor model, virtualized rendering, IME/touch/accessibility support, decorations and block widgets, tooltips, lint/autocomplete integration, and a maintained first-party LSP client | Browser workspace/transport, CodeLens and a few decoration-based requests, a small `workspace/applyEdit` bridge, theming and migration | **Recommend.** Best fit for this page's size, UI, and feature set. |
| Monaco + `monaco-languageclient` | Desktop VS Code-like editor and broad client/protocol coverage through `vscode-languageclient`, including CodeLens and workspace edits | Large worker/service setup, CSP work, heavier startup, and a dependency matrix that moves with Monaco/Codingame releases | Reject for this playground. Appropriate only if the product goal becomes a VS Code-compatible IDE surface rather than a compiler playground. |
| Monaco + a thin custom client | Monaco editor APIs with only the features we implement | Everything the thin client has to own: synchronization, capabilities, cancellation, Markdown, diagnostics, edits, hints, and lifecycle, on top of Monaco's bundle | Reject. More maintenance than the CodeMirror route with a much larger editor. |

### Measured bundle cost

Isolated browser bundles were built with esbuild 0.28.2 (minified ESM, target ES2022, gzip level
9). They contain only the editor/client entry, not React, the compiler, or the checker worker, so
the numbers compare editor choices rather than the whole page.

| Bundle | Minified JS | Gzip JS | Separate gzip CSS |
| --- | ---: | ---: | ---: |
| CodeMirror `basicSetup`, no LSP | 201.4 KB | 65.1 KB | none (styles in JS) |
| CodeMirror lean editor + LSP client | 419.6 KB | 135.3 KB | none |
| CodeMirror `basicSetup` + LSP client | 452.3 KB | 145.7 KB | none |
| Monaco `editor.api` only, no LSP client | 2,744.3 KB | 707.8 KB | 14.0 KB |
| Monaco `editor.main` entry, no LSP client | 4,550.1 KB | 1,183.7 KB | 27.3 KB |

Versions tested: `@codemirror/lsp-client` 6.3.2, `codemirror` 6.0.2, `@codemirror/view` 6.44.5,
`@codemirror/state` 6.7.6, `monaco-editor` 0.58.0. The LSP-enabled CodeMirror entries include
`serverCompletion`, `hoverTooltips`, `signatureHelp`, `languageServerExtensions`, and the
definition keymap. The Monaco entries do **not** include `monaco-languageclient`, its workers, or a
Laminar language definition. `monaco-languageclient` 11.1.0 additionally depends on
`@codingame/monaco-vscode-api` 41 and a large set of VS Code service/language-pack packages, so the
table is a lower bound on either Monaco route.

The practical comparison is therefore about 135–146 KB gzip for CodeMirror including LSP support,
versus at least 0.7–1.2 MB gzip for Monaco's editor before the client. For a page whose main job is
already to start compiler/checker workers, an extra megabyte of editor JS and worker machinery is a
poor trade for protocol coverage we can add in a few small CodeMirror extensions.

## How the requested features map to CodeMirror

`@codemirror/lsp-client` 6.3.2 is a first-party CodeMirror package, first published in July 2025
and still active (6.3.2 released in December 2026). It accepts a tiny `Transport` interface
(`send`, `subscribe`, `unsubscribe`) and handles initialization, document synchronization,
cancellation, and mapping positions across edits.

| Feature | Official client | Remaining work |
| --- | --- | --- |
| Diagnostics | `serverDiagnostics()` through `@codemirror/lint` | Style the diagnostic UI; verify versioned push diagnostics and cleanup on close. |
| Hover with rich docs | `hoverTooltips()` renders Markdown (and can highlight code blocks) | Supply a sanitizer and Laminar code highlighting; style the tooltip. The client explicitly warns that Markdown may contain raw HTML, so configure `sanitizeHTML` rather than rendering user doc comments unsanitized. |
| Completion, signature help | Built in | Pin the tested package set; style and test snippet/text-edit handling against the server. |
| Go to definition / F12 | Built in; cross-file jumps go through a custom `Workspace.displayFile` | Add a `Mod-click` handler that invokes `jumpToDefinition`, plus a policy/UI for targets in bundled read-only files. |
| References, rename, formatting | Built in | Enable/document keybindings; respect the server's versioned-edit capability. |
| CodeLens (inferred top-level types) | **Not included** | Small CodeMirror plugin: request `textDocument/codeLens`, map positions with `withMapping`, render a block widget above each declaration line, and refresh after the checked version changes. Block widgets reserve their own layout height, so no manual line-height math or contenteditable trickery is needed. |
| Click CodeLens to insert signature | **Not included** | The server only emits the command when the client advertises `workspace.applyEdit` and versioned `documentChanges`. For an initial read-only lens this is not needed. For click-to-insert, add a transport/protocol shim for the server-initiated `workspace/applyEdit` request (the current client answers unknown server requests with `MethodNotFound`) and apply the versioned edit locally. |
| Inlay hints, semantic tokens | **Not included** | Decoration-based plugins using the same request/mapping pattern. Keep the existing lexical/semantic highlighting until these land if needed. |
| Code actions (quick fixes) | **Not included** | Add through the lint/action UI when wanted; not a prerequisite for the requested features. |

Two details matter for the CodeLens plugin:

1. The server returns a zero-width range at the declaration offset and a `command.title` containing
   the inferred signature. Rendering the title as a non-interactive label is enough for the initial
   "show inferred type above the definition" experience.
2. Making the title clickable needs the `workspace/applyEdit` bridge above. The shim should apply an
   edit only when the document URI and version match, return `{ applied: false }` on a stale edit,
   and let CodeMirror transactions handle undo and cursor preservation. The server already
   revalidates the insertion before asking for the edit.

Cmd-click is also a small custom binding rather than a package feature: listen for a primary-button
click with the platform command modifier, resolve the clicked position to a document offset, and
run the client's `jumpToDefinition` command when the selection is collapsed and no other modifier
is active. F12 remains the keyboard equivalent.

## The real work is the browser language host

Choosing CodeMirror does not replace any of the task's browser/server integration.

- **Shared handlers, browser connection.** `registerLanguageServer` is already transport-shaped.
  The browser entry should create a worker-side connection from `vscode-languageserver/browser`
  (the package has a browser field, so the shared handlers should bundle without Node built-ins) and
  connect it over a `MessagePort`. Verify with the production build that no Node or Bun runtime
  imports leak into the worker.
- **One worker, one analysis session.** Use a dedicated `MessagePort` for LSP messages on the
  existing long-lived checker worker rather than mixing JSON-RPC with the checker's custom request
  IDs. Both sides should share the worker-local document/snapshot store, `CompileSession`/item
  cache, and browser platform hosts. The LSP workspace adapter needs a host-neutral version of the
  bundled-platform preparation used by `analyzeFileDocument`, backed by the playground's bundled
  file registry instead of `node:fs`. If inspection and LSP still compute the same snapshot twice
  in the first cut, instrument the item/check cache to confirm that the expensive check is shared,
  then unify the snapshot ownership.
- **Lifecycle.** Editor document models, LSP clients, ports, and the worker need one owner.
  Switching examples, closing a file, restarting a timed-out worker, and unmounting React must
  close or rebuild the right state. Do not let the checker watchdog terminate a healthy worker
  because an LSP query is slow; LSP requests have their own client timeout and cancellation path.
- **URI and file policy.** Use stable virtual URIs (for example `laminar://playground/...`), open
  the active buffer, and expose bundled platform files through the workspace host. Keep all
  documents versioned. For cross-file definition, either provide a read-only viewer for bundled
  targets or intentionally return no target for files the page cannot show; do not pretend a target
  was opened.
- **Pure and platform checking.** Pass the playground's `pure` option and platform selection into
  the language workspace so diagnostics/hover/definition agree with the checker and Run for the same
  source. The current stdio server already has the shared checking paths; the browser adapter must
  supply the same inputs and options.

These items are necessary for any editor, and they are the main schedule risk. They also make the
task's acceptance test concrete: run the same fixtures through the worker and stdio transports and
compare diagnostics, hover, completion, and definition before judging editor polish.

## Recommended sequence

1. **Build the browser language workspace and worker transport first.** Reuse
   `registerLanguageServer` and the checker's session/cache. Prove diagnostics, hover, completion,
   and definition over a worker in dev and production builds, including a bundled platform example.
2. **Replace CodeJar with CodeMirror 6 and the official LSP client.** Keep the existing
   `SourceEditor` contract (`value`, `onChange`, `focusAt`, Run shortcut) as the boundary. Keep one
   `EditorView` mounted across renders, synchronize external value changes only when the text
   actually differs, and retain the current theme palette and error/diagnostic styling. Wire
   diagnostics, hover, completion, signature help, F12/`Mod-click` definition, rename, and
   formatting.
3. **Add CodeMirror-native missing pieces.** Start with read-only CodeLens labels above top-level
   definitions, then add the `workspace/applyEdit` bridge for click-to-insert signatures. Add inlay
   hints and semantic tokens as decoration plugins if the existing highlighting is not enough.
4. **Measure and set the load budget.** Record compressed JS, cold worker/client startup, first
   analysis, warm hover/definition latency, edit responsiveness, and the effect of the shared item
   cache. Check both Vite dev and production builds for workers, CSP compatibility, and stale
   document lifecycle behavior.

The recommendation is therefore to **adopt CodeMirror 6 with `@codemirror/lsp-client`**, keep the
compiler and LSP handlers shared, and write only the small browser-specific bridge and missing UI
extensions. Do not keep extending CodeJar for LSP, and do not pay for Monaco unless desktop VS Code
parity becomes a product requirement.
