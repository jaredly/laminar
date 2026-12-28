# Plan for the Laminar language server in Zed and Vim

The language server is proposed. The first release targets Zed and Vim with a shared local stdio
server backed by the TypeScript compiler frontend. Update the existing Zed extension to launch
the server and document a Vim LSP client configuration that uses the same command. Browser integration
is tracked in the [playground editor follow-up](../tasks/playground-language-server.md).

## Recommendation

Start with diagnostics, document symbols, hover, and go to definition in both editors. Add
scope-aware completion, signature help, references, rename, semantic tokens, and inlay hints as
the compiler exposes the required information. Formatting and code actions need their own
source-editing support. Advertise capabilities as they become usable.

## Current foundations and gaps

The implementation lives in `ts/`; paths below are relative to that repository unless explicitly marked as siblings.

| Existing code | What to reuse or change |
| --- | --- |
| [`src/parse.ts`](../../src/parse.ts) | `parseSource` returns valid/invalid top-level items, diagnostics, recovery markers, and a completeness flag. Reuse its bounded recovery for arbitrary editor buffers. |
| [`src/diagnostics.ts`](../../src/diagnostics.ts) | Structured codes, primary/related spans, and help text already exist. Add an LSP presentation adapter instead of parsing rendered compiler errors. |
| [`src/module-check.ts`](../../src/module-check.ts) | `analyzeProgram` is the one checking path. It takes a root `SourceUnit` and split options, loads the module graph, and returns a `CheckedProgram` with diagnostics, interfaces and per-unit analyses before lowering. |
| [`src/module-graph.ts`](../../src/module-graph.ts) | `loadModuleGraph` reads modules through a `ModuleHost`, and `MemoryModuleHost` already exists. Open editor buffers become a host layered over disk. |
| [`src/frontend/unit-check.ts`](../../src/frontend/unit-check.ts), [`recovery.ts`](../../src/frontend/recovery.ts) | Checks one unit, reports several type errors and marks failed definitions so others still check. Confirm how syntax-damaged items are treated before relying on it for partial results. |
| [`src/cache-types.ts`](../../src/cache-types.ts) | A `CompileSession` already reuses checked items between checks. Keep one per workspace instead of designing a new cache. |
| [`src/frontend/doc-comments.ts`](../../src/frontend/doc-comments.ts) | The graph already stores a documentation index on each module unit. Use it for hover text and completion documentation. |
| [`src/frontend/check.ts`](../../src/frontend/check.ts), [`infer.ts`](../../src/frontend/infer.ts), and [`elaborated.ts`](../../src/frontend/elaborated.ts) | Schemes, definition/binding IDs, inference state, and elaboration provide useful raw material. There is no complete public editor index of source occurrences, scopes, and types. Add source-level observations at the points where the compiler resolves and checks names. |
| [`src/frontend/ast.ts`](../../src/frontend/ast.ts) | Many nodes have a start `loc`, but exact end offsets and identifier selection ranges are not uniformly available. Navigation and edits need exact ranges and source provenance through desugaring. |
| [`src/highlight.ts`](../../src/highlight.ts) | `highlightSource` works without a valid AST or checker. Preserve this fallback while semantic analysis is unavailable. Its grammatical roles are not proof of symbol identity. |
| [`editors/vim`](../../editors/vim) | The Vim package detects `.lm` as filetype `laminar` and displays Tree-sitter captures with Vim text properties. Reuse that filetype for LSP registration and keep the existing [Vim grammar setup](../tree-sitter-workflow.md#vim). |
| Sibling `zed/zed-gleam` | A Laminar extension scaffold already associates `.lm` files and launches `laminar lsp`. It contains a release downloader and completion label code inherited from an older setup. Audit these against the new executable and Laminar syntax. |
| Sibling `zed/tree-sitter-laminar` | Keep Tree-sitter for Zed's syntax features and use the [editor grammar workflow](../tree-sitter-workflow.md) to check and regenerate the grammar and queries. |

The [parser recovery plan](../done/parser-recovery-plan.md) is the starting contract for damaged syntax. Respect invalid-item boundaries, especially between a signature and its implementation.

A document may belong to an application with a platform. Reuse the CLI's resolution of the
application root, `app` header, platform package and imports. Extract the resolution and check-only
work needed from [`src/platform-project.ts`](../../src/platform-project.ts) and its preparation
path. Keep toolchain probing, lowering, assembly and generated-file writes outside editor analysis.

## Architecture and boundaries

```text
Zed extension ──┐
                ├─> stdio JSON-RPC ─> LSP handlers
Vim LSP client ─┘                          |
                                    document snapshots
                                           |
                                    language service
                                           |
                               parser + source index + checker
```

Use Microsoft's `vscode-languageserver` libraries for stdio protocol handling and `vscode-languageserver-textdocument` for document synchronization. Keep runtime-specific imports at the entry points. The [upstream packages](https://github.com/microsoft/vscode-languageserver-node) provide the protocol, JSON-RPC, server, and text-document building blocks. Select and pin compatible stable package versions during implementation.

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
cli/lsp.ts           # development launcher, if needed by CLI layout
test/language-service/
test/lsp/
```

These are proposed files. Keep protocol types out of compiler inference. Hosts supply
configuration and document access so the shared service can work on JavaScript strings and
source offsets. Read files as UTF-8 at the local boundary.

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
- Open buffers are authoritative over disk. Keep newer in-memory text on save. Close clears
  published diagnostics for the buffer and releases its analysis state. Edits to an imported open
  buffer invalidate dependent results. Recheck those dependents against disk when the import closes.
- Use canonical URIs without treating all URIs as filesystem paths. The stdio adapter handles `file:` URIs, and the service works with URI identities.
- Maintain a line-start index. Use zero-based LSP positions with UTF-16 character units, matching JS string offsets; explicitly negotiate/declare the supported encoding. Test CRLF, astral characters, tabs, empty files, and EOF. The compiler's human-facing one-based `locate` output is not the protocol conversion API.
- Debounce background checking, initially around 100–200 ms, and coalesce edits. Publish results
  only while the document version, dependency snapshots, and configuration revision still match.
- Cancellation messages alone cannot interrupt a synchronous checker occupying the event loop. Bound parser work immediately; add cooperative checker budgets/yield points or isolate analysis in a replaceable worker when measurements require it. On restart, rebuild analysis from the buffers and configuration resent by the client.
- Keep stdout exclusively for framed JSON-RPC in the local process; send logs to stderr. Unexpected compiler failures become bounded internal diagnostics/logs and do not kill the session.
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

Read declaration descriptions from the existing documentation index. Supply builtin descriptions through shared metadata. Richer call/type hierarchies, code lenses for tests, and custom ownership visualizations can follow stable core features. Debugging requires a separate debugger protocol/runtime effort; an LSP does not supply it.

## Zed integration

Extend the sibling `zed/zed-gleam` extension rather than starting another extension. Zed registers language servers in `extension.toml` and launches them through `language_server_command`; Tree-sitter supplies syntax-level editing features. Verify both against the [current Zed extension documentation](https://zed.dev/docs/extensions/languages).

1. Define and test a real launch contract. Prefer `laminar-lsp --stdio` as the standalone distribution command; either update the extension or deliberately support `laminar lsp --stdio` through the compiler CLI. The existing `laminar lsp` invocation is a scaffold, not evidence that the current CLI implements it.
2. Ship a compiled JS server bundle with a small Node launcher for the first release; use Bun for repository development/tests. Verify the bundle under the supported Node runtime. If runtime installation is troublesome, evaluate Bun standalone binaries with protocol smoke tests per target before choosing them for release.
3. Resolve an explicit user-configured command first, then an installed server. Add automatic installation only after a real package/release exists. Do not rely on the scaffold's assumed GitHub asset names or substitute a compiler binary with no LSP support.
4. Verify the manifest keys against the supported Zed version, audit the pinned extension API, and replace the absolute local grammar URL with a publishable pinned revision for distribution. Keep local grammar loading available for development.
5. Audit grammar/query coverage for today's functions, patterns, nominal/structural types, lenses, ownership modes, dependencies, and throws/catch syntax. Keep syntax highlighting, indentation, brackets, and outline useful before the server finishes checking.
6. Remove or adapt inherited completion-label assumptions. Plain LSP labels/details are sufficient initially. Verify semantic-token and inlay-hint behavior with the supported Zed version/settings; provide setup instructions where opt-in is needed.
7. Install as a dev extension and exercise opening, editing, navigation, completion, rename, project restart, and server failure/restart. Record exact setup commands and settings in a short integration guide when implemented.

## Vim integration

Build on the existing [Vim package](../../editors/vim). Tree-sitter supplies syntax highlighting
before the LSP client attaches and during server restarts. The shared language server supplies
diagnostics and compiler-backed queries.

1. Choose one maintained LSP client that runs in Vim and record the supported Vim and client
   versions. Document how to register the server for the package's `laminar` filetype, identify
   the workspace root, and launch the same stdio command as Zed.
2. Verify diagnostics, document symbols, hover, and definition on unsaved buffers with the Vim
   package enabled. Exercise a standalone file and a multi-module platform application started
   from a nested directory.
3. Verify completion and safe rename as they land. Check that restarting the server resyncs
   open buffers and that closing a buffer clears its diagnostics. Check that diagnostic updates
   coexist with the Tree-sitter text properties.
4. When adding semantic tokens, verify how they layer with the existing Vim highlighting before
   enabling them in the documented setup. Include a buffer with non-ASCII text to exercise Vim's
   byte columns and the client's conversion from LSP positions.

## Delivery sequence and exit criteria

### 1. Establish source and analysis contracts (complex, complete)

- Add document snapshots/line mapping and precise source ranges/provenance.
- Drive `analyzeProgram` with an editor module host that overlays open buffers on disk. Set up
  application and workspace root resolution and reuse the CLI's platform resolution for check-only
  analysis.
- Add initial declaration/occurrence observations and snapshot-owned type rendering.
- Validate successful and erroneous source against existing compiler diagnostics, including a multi-module platform application.

**Exit criteria.** The service reports syntax and type errors and answers basic declaration and type
queries with exact source ranges. Strict compilation still rejects malformed input.

The language service owns versioned document snapshots, UTF-16 positions, diagnostic locations and
rendered types. It provides a syntax outline for functions, signatures, constants, types and tests.
Successful checks supply local binding and value occurrence identities, including qualified module
members and flow-sensitive types. Invalid projects retain syntax outlines. Phase 3 extends these contracts to partial checking, type and constructor occurrences, and lexical
scope queries.

The filesystem adapter checks local and bundled platform applications through the compiler's shared
platform selection and check path. It checks open imports against their unsaved contents and maps
locations around injected linker text. Workspace configuration can select the application, import
root, adapter and profile. Automatic discovery looks for an ancestor application that loads the
document.


### 2. Deliver the first useful server for Zed and Vim (complex, complete)

- Implement stdio lifecycle, synchronization, push diagnostics, symbols, hover, and definition.
- Add the development launcher, wire it into the existing Zed extension, and document a working Vim client configuration.
- Support unsaved edits, cancellation/version checks, close cleanup, and configuration changes.

**Exit criteria.** Editing a real `.lm` example in either editor gives live diagnostics, document
symbols, readable hover types, and correct jumps, including shadowing and forward references.
Restarting the server recovers open documents with their unsaved text.

The stdio server implements full-document sync with UTF-16 positions, debounced versioned push
diagnostics with related information, document symbols, hover with checked types and doc comments,
and definition across modules. It supports cancellation and input-revision checks, clears closed
documents, overlays open imports on disk, and accepts initialization, pushed, and pulled
configuration through `workspace/configuration`. Unexpected analysis failures publish a bounded
internal diagnostic and log to stderr. `cli/laminar` is the development launcher (Bun-shell
executable); `laminar lsp --stdio` is the shared command. The Zed extension prefers a configured
binary, then `laminar-lsp`, then `laminar`, forwards LSP settings and initialization options, and
no longer downloads the scaffold's assumed release assets. `editors/vim/README.md` records the
tested Vim 9.1 + `yegappan/lsp` configuration; `docs/language-server.md` is the shared integration
guide. Tests spawn the real executable for lifecycle, diagnostics, symbols, hover, definition,
unsaved imports, configuration changes, cancellation, close cleanup, and restart. The Vim client
was exercised headlessly against the server; the Zed extension builds and its argument selection is
unit-tested, while the interactive Zed editor exercise remains for distribution verification.

### 3. Complete source indexing and tolerant queries (complex, complete)

- Finish scope/occurrence coverage for patterns, closures, type names, constructors, signatures, and recursion groups.
- Add conservative checking of intact units around syntax damage and context extraction for unfinished expressions.
- Add completion, signature help, references, highlights, and safe rename, in that order.

**Exit criteria.** Completion works while typing a partial name, call, or field access. Rename
changes only the intended binding and refuses captures. An error in one function does not erase
trustworthy facts for unrelated definitions.

The editor check retains independent units and successful dependency groups. Damaged items
interrupt signature attachment, and declarations from failed groups retain an explicit syntax
or signature-only status. The source index covers written local patterns and closure captures,
value declarations and signatures, type annotations, and nominal constructors. Syntax-only
context extraction supports partial names, calls, and fields without inferring from repaired text.

The stdio server exposes completion, signature help, document references and highlights, and
versioned rename where the client supports document changes. Rename covers checked local values
and private top-level functions and constants, including paired signatures. Cross-file rename,
type and constructor rename, field and structural label edits, and rename of shorthand patterns
remain outside this milestone. The real launcher has service and protocol tests for malformed
buffers, cross-module checking, source identity, capture rejection, and versioned edits.

### 4. Add polish and distribute (complex, complete)

- Add semantic tokens, configurable hints, documentation, and selected structured code actions.
- Reuse the playground's [comment-preserving formatter](../../web/format-source.ts) and expose
  it through LSP `textDocument/formatting`. Verify that editor formatting preserves comments
  and source meaning and is idempotent. Ship this integration independently of desktop
  packaging and distribution.
- Measure scheduling and memory, package the server, finish portable Zed grammar/server installation, and document supported Zed and Vim versions and features.

**Exit criteria.** A fresh machine can install and use the server in Zed and Vim from the documented
setup. Verify the features supported by each client and confirm unsupported requests fail cleanly.

The server serves semantic tokens, configurable inlay hints (binding and parameter groups), shared
builtin signatures/descriptions with unresolved builtin definition, structured quick fixes for
unique misspellings and moved builtin names, and comment-preserving document formatting; builtin
virtual documents remain deliberate non-goals. `bun run lsp:bundle` builds a Node ESM bundle of
`src/lsp/node.ts` and an executable `laminar-lsp` launcher in `dist/lsp`, verified under Node
v24.13.1 by a spawned protocol smoke test; `cli/laminar` remains the Bun development launcher.
`bun run bench:lsp` measures cold start, full and edit analysis, warm hover/definition p95,
blocking, cancellation and retained memory on representative inputs; measured results (2026-12-26:
warm queries ~5 ms median, small/edit diagnostics under 100 ms post-debounce, large cold full
analysis 272 ms and 400-definition generated 514 ms, worst blocked interval 466 ms, retained heap
+9.6 MB over 30 edits) are recorded in `docs/language-server.md` with methodology, goal
comparison, and the observed application-discovery scan cost. A spawned-server test confirms
unsupported requests return JSON-RPC `MethodNotFound` (`-32601`) while the session stays healthy.
`docs/language-server.md` and `editors/vim/README.md` document launch, features, settings, tested
Vim 9.1 (patches 1–1752) + `yegappan/lsp` commit `f3651df`, client feature matrix, unsupported
features, and limits; the Vim smoke test exercised formatting, `:LspCodeAction` quick fixes,
inlay hints, and semantic highlighting over existing Tree-sitter text properties. The sibling
`zed-gleam` README now lists current features/settings (including `inlayHints`), launch precedence,
and the bundled launcher, and `extension.toml` pins the publishable grammar URL
`https://github.com/laminar-lang/tree-sitter-laminar` at commit `8d989257…`; local grammar
development uses a temporary `file://` override. `cargo test` and the wasm32-wasip2 build pass.
Fresh-machine Zed distribution still requires a manual owner step: the sibling `tree-sitter-laminar`
and `zed-gleam` repositories retain upstream Gleam `origin` remotes, so their local commits have
not been published to Laminar-owned repositories, and interactive verification in the locally
installed Zed 1.33.0 remains manual.

## Validation and performance

Use existing Bun tests for pure service behavior and protocol fixtures for integration. Add targeted tests as each feature lands:

- Position round trips and edit application over Unicode, CRLF, EOF, multiline spans, and multiple sequential changes in one notification.
- Diagnostic parity on valid syntax; conservative partial results on malformed prefixes, missing delimiters, interrupted signatures, and dependency-group failures. Reuse parser mutation fixtures where practical.
- Identity/range tests for nested shadowing, closures, borrowed patterns, type annotations, constructors, forward calls, mutual recursion, signature/implementation pairs, and flow-sensitive types before/after mutation or moves.
- Rename collision/capture rejection, exclusion of strings/comments/unrelated fields, nonoverlapping edits, and stale-version refusal.
- Protocol initialization/capabilities, document lifecycle, stale result suppression, cancellation, shutdown, and separation of logs from stdout. Exercise the actual spawned executable, not just handler calls.
- Change an imported file in an unsaved buffer and verify the resulting diagnostic updates in
  its dependents. Close the import and check that analysis uses its on-disk contents again.
- Smoke-test both clients with the same standalone and multi-module platform fixtures. Check
  startup, filetype detection, workspace roots, unsaved edits, navigation and restart.
- When compiler internals change, run targeted frontend tests and `bun run typecheck`. Record
  unrelated baseline failures explicitly.

Benchmark representative small examples, a large real file, a generated file with hundreds of definitions, and adversarial malformed buffers. Initial goals on a documented development machine: warm hover/definition queries under 50 ms p95 and diagnostics under 250 ms after debounce for typical examples. These are proposed targets, not current measurements. Track cold start, full analysis time, maximum blocked interval, cancellation delay, and retained memory after repeated edits/closes. Introduce caching by dependency unit only once correctness and invalidation rules are covered; include source, policy/configuration, and dependency revisions in cache validity.

## Decisions and scope limits

- **First release** covers diagnostics across an application's modules, navigation within one file, and a shared stdio launch command for Zed and Vim.
- **Service** is shared across clients and reuses compiler parser recovery, highlighting and the existing Zed scaffold.
- **Decisions during implementation** include the supported Vim client, the release runtime and package after launch testing, and fine-grained caching after benchmarks.
- **Follow-ups** include the [playground editor](../tasks/playground-language-server.md), cross-file semantic rename, general parser holes, a comment-preserving production formatter, and debugger support.

The main implementation risk is losing source identity through transformations or retaining mutable inference state. Make exact ranges, provenance, and snapshot ownership the first milestone so every later IDE feature rests on the same reliable facts.
