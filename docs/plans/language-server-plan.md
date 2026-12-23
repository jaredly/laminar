# Plan: Laminar language server for Zed and the web editor

Status: proposed. Written 2026-12-01; foundations and scope revised 2026-12-22 for graph-first
checking, modules, platforms and the playground's checker worker. No language server exists yet.

## Recommendation

Build a TypeScript language service on top of the existing frontend, expose it through LSP, and run the same server handlers in two environments:

- A local stdio process for Zed, launched by the existing Laminar extension.
- A Web Worker for the playground, connected to an embedded Monaco editor through an LSP client.

Start with diagnostics, document symbols, hover, and go to definition. Add scope-aware completion, signature help, references, rename, semantic tokens, and inlay hints as the compiler exposes the required information. Formatting and code actions need their own source-editing support. Keep these in the roadmap rather than advertising empty implementations.

Recommend Monaco provisionally: it supplies the editing UI we want, but embedding Monaco alone does not connect an LSP server. Prove the client bridge, worker bundling, and dependency cost before replacing CodeJar. Zed should become useful independently of that decision.

## Current foundations and gaps

The implementation lives in `ts/`; paths below are relative to that repository unless explicitly marked as siblings.

| Existing code | What to reuse or change |
| --- | --- |
| [`src/parse.ts`](../../src/parse.ts) | `parseSource` returns valid/invalid top-level items, diagnostics, recovery markers, and a completeness flag. Reuse its bounded recovery for arbitrary editor buffers. |
| [`src/diagnostics.ts`](../../src/diagnostics.ts) | Structured codes, primary/related spans, and help text already exist. Add an LSP presentation adapter instead of parsing rendered compiler errors. |
| [`src/module-check.ts`](../../src/module-check.ts) | `analyzeProgram` is the one checking path. It takes a module graph and returns a `CheckedProgram` with diagnostics, interfaces and per-unit analyses, without lowering. This is the entry point for editor analysis. A single file is a one-unit graph. |
| [`src/module-graph.ts`](../../src/module-graph.ts) | `loadModuleGraph` reads modules through a `ModuleHost`, and `MemoryModuleHost` already exists. Open editor buffers become a host layered over disk. |
| [`src/frontend/unit-check.ts`](../../src/frontend/unit-check.ts), [`recovery.ts`](../../src/frontend/recovery.ts) | Checks one unit, reports several type errors and marks failed definitions so others still check. Confirm how syntax-damaged items are treated before relying on it for partial results. |
| [`src/cache-types.ts`](../../src/cache-types.ts) | A `CompileSession` already reuses checked items between checks. Keep one per workspace instead of designing a new cache. |
| [`src/frontend/doc-comments.ts`](../../src/frontend/doc-comments.ts) | Attaches doc comments to declarations. Use it for hover text. |
| [`src/frontend/check.ts`](../../src/frontend/check.ts), [`infer.ts`](../../src/frontend/infer.ts), and [`elaborated.ts`](../../src/frontend/elaborated.ts) | Schemes, definition/binding IDs, inference state, and elaboration provide useful raw material. There is no complete public editor index of source occurrences, scopes, and types. Add source-level observations at the points where the compiler resolves and checks names. |
| [`src/frontend/ast.ts`](../../src/frontend/ast.ts) | Many nodes have a start `loc`, but exact end offsets and identifier selection ranges are not uniformly available. Navigation and edits need exact ranges and source provenance through desugaring. |
| [`src/highlight.ts`](../../src/highlight.ts) | `highlightSource` works without a valid AST or checker. Preserve this fallback while semantic analysis is unavailable. Its grammatical roles are not proof of symbol identity. |
| [`web/SourceEditor.tsx`](../../web/SourceEditor.tsx) | The CodeJar editor is already its own component, so the editor can be swapped here. |
| [`web/checker.worker.ts`](../../web/checker.worker.ts) | One long-lived worker checks documents, separately from the workers that run programs. The browser server should extend or replace it, so a document is not checked twice. |
| Sibling [`zed/zed-gleam`](../../../zed/zed-gleam/extension.toml) | A Laminar extension scaffold already associates `.lm` files and launches `laminar lsp`. It contains a release downloader and completion label code inherited from an older setup. Audit these against the new executable and Laminar syntax. |
| Sibling [`zed/tree-sitter-laminar`](../../../zed/tree-sitter-laminar/grammar.js) | Keep Tree-sitter for Zed's syntax features. Compare it with the current compiler grammar and examples; the LSP is not a replacement for maintaining that grammar. |

The [parser recovery plan](../done/parser-recovery-plan.md) is the starting contract for damaged syntax. Respect invalid-item boundaries, especially between a signature and its implementation.

A document may belong to an application with a platform. The server must resolve the `app` header, the platform package and imports the way the CLI does, through `src/platform-project.ts`, or every platform file will show false errors.

## Architecture and boundaries

```text
Zed -> stdio JSON-RPC ------------------+
                                       |
Web editor -> LSP client -> Web Worker -+-> LSP handlers
                                              |
                                      document snapshots
                                              |
                                      language service
                                              |
                           parser + source index + checker
```

Use Microsoft's `vscode-languageserver` libraries for protocol handling, with their Node and browser entry points, and `vscode-languageserver-textdocument` for document synchronization. Keep runtime-specific imports at the entry points. The [upstream packages](https://github.com/microsoft/vscode-languageserver-node) provide the protocol, JSON-RPC, server, and text-document building blocks. Select and pin compatible stable package versions during implementation.

Suggested layout:

```text
src/language-service/
  documents.ts       # immutable URI/version/source snapshots and line index
  analyze.ts         # tolerant analysis orchestration
  source-index.ts    # source nodes, scopes, declarations, and occurrences
  queries.ts         # hover, completion, navigation, hints, etc.
src/lsp/
  server.ts          # shared handlers and capability negotiation
  diagnostics.ts     # compiler diagnostics -> LSP diagnostics
  node.ts            # stdio entry; runtime and filesystem access
  browser.ts         # worker entry; message transport
cli/lsp.ts           # development launcher, if needed by CLI layout
web/editor/          # React wrapper, client lifecycle, worker setup
test/language-service/
test/lsp/
```

These are proposed files. Keep protocol types out of compiler inference, and keep Monaco, React, filesystem, Bun, and Node APIs out of the shared service. Hosts supply configuration and document access. Read files as UTF-8 at the local boundary; the service works on JavaScript strings and source offsets.

### Analysis result

Build editor analysis on `analyzeProgram`, which already separates checking from lowering:

- Compilation keeps its strict gate and lowers only a program that passed.
- Editor analysis stops at the `CheckedProgram` and adds an index of source occurrences. Syntax-invalid items never become executable definitions.

Each immutable result belongs to a URI, document version, and configuration revision. It contains:

- The parse report and exact source ranges, including declaration selection ranges.
- Source scopes and declarations with identities distinct from display names.
- Resolved occurrences linked to declarations, including value, type, and constructor namespaces.
- Expression/binding types, call sites, and signature information where checking succeeded.
- A completeness/status record identifying failed or skipped regions and units.

Use original source node identities and provenance for editor ranges. Desugared temporaries and normalized pattern bindings must not appear as user symbols. Existing elaboration IDs can help connect facts, but audit their provenance rather than assuming every lowered node maps to a written identifier. Preserve enough token information to distinguish fields, qualified constructors, operators, and identifiers; an ASCII word regex is not sufficient for edit ranges.

Record types after applying the relevant solver substitutions, then freeze or serialize them before the mutable checker is discarded. Share the compiler's type-printing rules; stabilize type-variable names for readable hover text. A binding's type can change at different source occurrences in this flow language, so hover needs occurrence-specific facts as well as a declaration scheme. Include ownership/lens modes, dependencies, and thrown-error rows where known.

### Incomplete programs

For the first diagnostics milestone, syntax errors may suppress type checking for that file, matching today's compiler. Syntax diagnostics, highlighting, and sound syntax-derived outline entries must still work.

Next, check intact dependency units conservatively. Reuse the item graph and failed-definition recovery rather than checking a filtered list of valid items as though damaged text never existed. Never attach a declaration across an invalid region. A failing recursive group publishes none of its implementations; a recovered declared signature is explicitly marked as signature-only. Independent valid definitions can still provide useful types and navigation.

Within an invalid function, initially provide lexical completion candidates and syntax-derived declarations only when their scope is certain. Do not report guessed types as checked. Later, add editor-only completion context extraction for unfinished calls, `value.`, and partial names, with an explicit trust boundary. General AST holes and speculative type inference are separate extensions, not prerequisites for the first server.

### Documents, scheduling, and protocol behavior

- Support initialization, shutdown/exit, open/change/close, configuration updates, and cancellation. Advertise only implemented capabilities and respect client support for snippets, markdown, related information, edits, hints, and semantic tokens.
- Begin with full-document synchronization and full reanalysis, then add incremental text synchronization using tested document utilities. Incremental parsing and persistent inference caches are later optimizations driven by measurement.
- Open buffers are authoritative over disk. A save must not overwrite newer in-memory text. Close clears published diagnostics and releases the document's analysis state.
- Use canonical URIs without treating all URIs as filesystem paths. Support `file:` locally and a stable virtual URI such as `inmemory://laminar/playground/main.lm` in the browser.
- Maintain a line-start index. Use zero-based LSP positions with UTF-16 character units, matching JS string offsets; explicitly negotiate/declare the supported encoding. Test CRLF, astral characters, tabs, empty files, and EOF. The compiler's human-facing one-based `locate` output is not the protocol conversion API.
- Debounce background checking, initially around 100–200 ms, and coalesce edits. Every result and delayed publication must still match the current document version and configuration revision. Never apply old offsets to new text.
- Cancellation messages alone cannot interrupt a synchronous checker occupying the event loop. Bound parser work immediately; add cooperative checker budgets/yield points or isolate analysis in a replaceable worker when measurements require it. A browser worker restart must rebuild from the latest documents and configuration.
- Keep stdout exclusively for framed JSON-RPC in the local process; send logs to stderr. Worker messages carry protocol traffic, without stdio framing. Unexpected compiler failures become bounded internal diagnostics/logs and do not kill the session.
- Start with push diagnostics, including document versions. Preserve compiler codes, primary spans, related locations, and help text. Map diagnostics without spans to an explicit document-level fallback range; do not silently discard them or invent a precise source location.

Use the [LSP specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/) as the baseline for synchronization, positions, lifecycle, and capability contracts; newer optional features should remain capability-gated.

## Feature roadmap

| Feature | Implementation approach and acceptance condition |
| --- | --- |
| Diagnostics | Reuse structured syntax/type diagnostics. Two independent mistakes are both reported, editing one updates the result, and fixing the file clears it. No build or execution occurs on edits. |
| Document symbols and folding | Use exact declaration/body ranges and syntax structure. Show functions, types, and tests where available; never include desugared implementation details. Zed's Tree-sitter outline may remain its primary outline UI. |
| Hover | Show the resolved declaration scheme or occurrence type and attached documentation. Builtins have stable metadata and helpful signatures. Unknown or failed regions return no invented type. |
| Definition/type definition | Resolve to exact written names, including forward references, recursion, parameters, pattern bindings, aliases, and declared constructors. Builtins need a deliberate virtual-source/documentation policy. |
| Completion | Offer visible bindings, file definitions, builtins, types/constructors in type contexts, and fields proven by the receiver type. Use correct replacement ranges, shadowing, and prefix filtering. Show modes and signatures; add snippets only when supported. Respect ownership availability where source-point facts exist. |
| Signature help | Map source calls to instantiated signatures and the active argument. Nested calls, tuples, strings, and comments must not confuse argument counting; cover unfinished calls through the completion-context layer. |
| References/document highlights | Query resolved identities, distinguishing shadowed names and declaration occurrences. Start within one document and state that scope honestly. |
| Rename | Implement `prepareRename`, identifier validation, capture/conflict checks, and versioned edits. Rename the associated signature and implementation together. Reject unresolved/ambiguous cases and builtins. Structural record fields and structural union labels require separate semantics and are initially excluded. |
| Semantic tokens | Overlay resolved declaration/use kinds and modifiers on tolerant highlighting. Split multiline spans and produce ordered, nonoverlapping tokens; start with full responses and add deltas only if useful. |
| Inlay hints | Offer inferred binding types and selected parameter hints, with settings to limit noise. Hide redundant annotations and unstable facts from failed regions. |
| Code actions | Add explicit structured fixes carrying edits and diagnostic codes. Start with proven, local corrections such as a uniquely resolved misspelled name. Help strings are explanations, not automatically executable fixes. Revalidate against the document version. |
| Formatting | Add a source formatter that preserves comments, strings, significant separators, and semantics. Require idempotence and parse/meaning preservation tests before enabling document formatting; range/on-type formatting follows later. AST pretty-printing that loses comments is insufficient. |
| Workspace symbols and cross-file operations | Index each file independently first. Add cross-file definition/completion/rename only when compiler module resolution supplies the meaning; never merge all `.lm` files into one global scope. |

Documentation comments need a small shared attachment rule: associate adjacent doc comments with written declarations and builtin metadata, independent of editor. Richer call/type hierarchies, code lenses for tests, and custom ownership visualizations can follow stable core features. Debugging requires a separate debugger protocol/runtime effort; an LSP does not supply it.

## Zed integration

Extend the sibling `zed/zed-gleam` extension rather than starting another extension. Zed registers language servers in `extension.toml` and launches them through `language_server_command`; Tree-sitter supplies syntax-level editing features. Verify both against the [current Zed extension documentation](https://zed.dev/docs/extensions/languages).

1. Define and test a real launch contract. Prefer `laminar-lsp --stdio` as the standalone distribution command; either update the extension or deliberately support `laminar lsp --stdio` through the compiler CLI. The existing `laminar lsp` invocation is a scaffold, not evidence that the current CLI implements it.
2. Ship a compiled JS server bundle with a small Node launcher for the first release; use Bun for repository development/tests. Verify the bundle under the supported Node runtime. If runtime installation is troublesome, evaluate Bun standalone binaries with protocol smoke tests per target before choosing them for release.
3. Resolve an explicit user-configured command first, then an installed server. Add automatic installation only after a real package/release exists. Do not rely on the scaffold's assumed GitHub asset names or substitute a compiler binary with no LSP support.
4. Update the manifest to the supported Zed schema (`languages` and grammar `rev` in current documentation), audit the pinned extension API, and replace the absolute local grammar URL with a publishable pinned revision for distribution. Keep local grammar loading available for development.
5. Audit grammar/query coverage for today's functions, patterns, nominal/structural types, lenses, ownership modes, dependencies, and throws/catch syntax. Keep syntax highlighting, indentation, brackets, and outline useful before the server finishes checking.
6. Remove or adapt inherited completion-label assumptions. Plain LSP labels/details are sufficient initially. Verify semantic-token and inlay-hint behavior with the supported Zed version/settings; provide setup instructions where opt-in is needed.
7. Install as a dev extension and exercise opening, editing, navigation, completion, rename, project restart, and server failure/restart. Record exact setup commands and settings in a short integration guide when implemented.

## Web editor and Monaco decision

Keep the existing Run/Stop, program input, key handling, examples, output, and mode behavior while replacing only the editing surface. Introduce a controlled editor component with stable document identity and change callbacks. Dispose editors, models, clients, and workers on teardown; preserve cursor/undo state across React renders and avoid recreating the model on each keystroke.

Run a small integration spike before committing to dependencies. The [Monaco language-client documentation](https://github.com/TypeFox/monaco-languageclient/blob/main/docs/introduction.md) describes both worker and WebSocket connections and explains that Monaco needs an LSP bridge. Its bridge also brings a VS Code API compatibility layer, so account for that dependency stack.

Compare two concrete options:

| Option | Tradeoff |
| --- | --- |
| Monaco plus `monaco-languageclient` | Preferred if the compatibility stack bundles cleanly and meets the page's load budget. Reuses client lifecycle and broad protocol support. Pin the client, editor/API layer, and worker dependencies as a tested set. |
| Monaco plus a thin client built from `vscode-jsonrpc` and Monaco providers | Smaller surface to embed, but we own synchronization, capability mapping, cancellation, diagnostics, completion conversions, edits, hints, and lifecycle. Choose only after measuring the full client's cost and scoping that maintenance work. |

Both options must talk to the same LSP handlers; do not create a second browser-only implementation of inference or completion. Keeping CodeJar temporarily is acceptable while the bridge is being evaluated, but matching IDE UI features there would require additional custom work.

The spike must demonstrate diagnostics, hover, completion, and go to definition over a worker connection in both Vite development and production builds. Measure compressed JS size, cold startup, warm query latency, and edit responsiveness. Set an explicit load-budget decision from those measurements rather than guessing a package version or bundle size now. Check the deployed page's worker/CSP constraints and repeated mount/unmount behavior.

Use a worker-local virtual document store; no backend service is required. The playground already has multi-file documents and bundled platforms, supplied through the module host. A remote WebSocket server is a future option for filesystem-dependent workloads, with session isolation and resource limits, rather than a requirement for launch.

Running programs already happens in separate workers. Keep it that way.

[Simpler pure mode](../done/simpler-pure-mode-plan.md) removes the mode pragma and the per-file mode. Do not build mode settings into the server. If pure files need support, pass the compiler's `pure` option for them.

## Delivery sequence and exit criteria

### 1. Establish source and analysis contracts (complex)

- Add document snapshots/line mapping and precise source ranges/provenance.
- Drive `analyzeProgram` from an editor module host with open buffers over disk, resolving platforms as the CLI does.
- Add initial declaration/occurrence observations and snapshot-owned type rendering.
- Validate successful and erroneous source against existing compiler diagnostics, including a multi-module platform application.

Exit: a service API can analyze a file without execution, report syntax/type errors, and answer basic declaration/type queries with exact source ranges. A malformed file cannot pass strict compilation through this API.

### 2. Deliver the first useful Zed server (complex)

- Implement stdio lifecycle, synchronization, push diagnostics, symbols, hover, and definition.
- Add the development launcher and update the existing extension to start it reliably.
- Support unsaved edits, cancellation/version checks, close cleanup, and configuration changes.

Exit: editing a real `.lm` example in Zed gives updating errors, readable types, and correct jumps, including shadowing and forward references. Restarting the server recovers open documents without losing editor text.

### 3. Complete source indexing and tolerant queries (complex)

- Finish scope/occurrence coverage for patterns, closures, type names, constructors, signatures, and recursion groups.
- Add conservative checking of intact units around syntax damage and context extraction for unfinished expressions.
- Add completion, signature help, references, highlights, and safe rename, in that order.

Exit: completion works while typing a partial name/call/field access; rename changes only the intended binding and refuses captures. An error in one function does not erase trustworthy facts for unrelated definitions.

### 4. Prove and integrate the browser client (complex)

- Implement the worker entry point and run the Monaco dependency/transport spike.
- Record the client choice and measurements, then replace the CodeJar surface if the gate passes.
- Verify shared feature fixtures through stdio and worker transports, and preserve playground execution/input behavior.

Exit: Zed and the web editor agree on diagnostics, types, completions, and navigation for the same source. A static production build works without a language-server backend. The spike can run earlier alongside server development, but migration depends on its results.

### 5. Add polish and distribute (simple)

- Add semantic tokens, configurable hints, documentation, and selected structured code actions.
- Implement formatting as a dedicated workstream with comment-preservation and semantic checks.
- Measure and improve scheduling/memory, package the server, finish portable Zed grammar/server installation, and document supported versions/features.

Exit: a fresh machine can install the documented server/extension and use it; all advertised features have client coverage, and unsupported requests fail cleanly. Formatting capability is enabled only after its separate acceptance criteria pass.

## Validation and performance

Use existing Bun tests for pure service behavior and protocol fixtures for integration. Add targeted tests as each feature lands:

- Position round trips and edit application over Unicode, CRLF, EOF, multiline spans, and multiple sequential changes in one notification.
- Diagnostic parity on valid syntax; conservative partial results on malformed prefixes, missing delimiters, interrupted signatures, and dependency-group failures. Reuse parser mutation fixtures where practical.
- Identity/range tests for nested shadowing, closures, borrowed patterns, type annotations, constructors, forward calls, mutual recursion, signature/implementation pairs, and flow-sensitive types before/after mutation or moves.
- Rename collision/capture rejection, exclusion of strings/comments/unrelated fields, nonoverlapping edits, and stale-version refusal.
- Protocol initialization/capabilities, document lifecycle, stale result suppression, cancellation, shutdown, and separation of logs from stdout. Exercise the actual spawned executable, not just handler calls.
- Run shared requests through the browser worker and stdio server. Confirm production bundling imports no Node/Bun APIs into the browser service.
- Browser checks for model disposal, reconnect/restart, example switching, keyboard shortcuts, focus/input isolation, and undo/redo. Manual Zed smoke checks supplement protocol tests.
- When compiler internals change, run targeted frontend tests and `bun run typecheck`. When the editor/worker changes, also run `bun run web:build` and the browser integration checks. Record unrelated baseline failures explicitly.

Benchmark representative small examples, a large real file, a generated file with hundreds of definitions, and adversarial malformed buffers. Initial goals on a documented development machine: warm hover/definition queries under 50 ms p95 and diagnostics under 250 ms after debounce for typical examples. These are proposed targets, not current measurements. Track cold start, full analysis time, maximum blocked interval, cancellation delay, and retained memory after repeated edits/closes. Introduce caching by dependency unit only once correctness and invalidation rules are covered; include source, policy/configuration, and dependency revisions in cache validity.

## Decisions and scope limits

- **First release:** diagnostics across an application's modules, navigation within one file, stdio for Zed, worker transport for the playground, and the feature capabilities actually completed.
- **Chosen direction:** one shared compiler-backed language service; reuse the parser recovery/highlighting work and existing Zed scaffold.
- **Decision gates:** full Monaco language client versus a thin provider bridge; release runtime/package after launch testing; fine-grained analysis caching after benchmarks.
- **Separate projects:** cross-file semantic rename, general parser holes, a comment-preserving production formatter (the playground has a basic one in `web/format-source.ts`), and debugger support. These may extend the service later without blocking useful Zed support now.

The main implementation risk is losing source identity through transformations or retaining mutable inference state. Make exact ranges, provenance, and snapshot ownership the first milestone so every later IDE feature rests on the same reliable facts.
