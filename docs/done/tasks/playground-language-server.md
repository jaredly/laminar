# Connect the playground editor to the Laminar language server

Follow-up to the [language server plan for Zed and Vim](../language-server-plan.md).
Start the browser spike once the shared server supports diagnostics, hover, completion and
definition. The desktop release can ship independently.

The playground currently uses [CodeJar](../../../web/SourceEditor.tsx) and a long-lived checker
worker. Add a browser worker transport and evaluate Monaco as the editing surface.

## Editor and transport spike

Give the React editor component stable document identities and change callbacks. Preserve cursor
and undo state across renders by reusing document models. Dispose editors, models, clients, and
workers on teardown.

Compare the full client, including its VS Code API compatibility layer, with a thin client.
[Monaco language-client documentation](https://github.com/TypeFox/monaco-languageclient/blob/main/docs/introduction.md)

| Option | Tradeoff |
| --- | --- |
| Monaco plus `monaco-languageclient` | Preferred if the compatibility stack bundles cleanly and meets the page's load budget. Reuses client lifecycle and broad protocol support. Pin the client, editor/API layer, and worker dependencies as a tested set. |
| Monaco plus a thin client built from `vscode-jsonrpc` and Monaco providers | Smaller surface to embed, but we own synchronization, capability mapping, cancellation, diagnostics, completion conversions, edits, hints, and lifecycle. Choose only after measuring the full client's cost and scoping that maintenance work. |

Use the same LSP handlers and language service as the stdio server. Keep CodeJar during the spike.
Replace it once the chosen bridge meets the acceptance criteria.

Demonstrate diagnostics, hover, completion, and go to definition over a worker connection in
Vite development and production builds. Measure compressed JS size, cold startup, warm query
latency, and edit responsiveness. Use those measurements to set the load budget and choose a
client. Check worker and Content Security Policy constraints on the deployed page.

Use stable virtual document URIs and a worker-local document store. The playground already has
multi-file documents and bundled platforms supplied through its module host. Integrate with the
long-lived [checker worker](../../../web/checker.worker.ts) so LSP diagnostics, inspection views and
Run can reuse analysis for the same snapshot. Keep program execution in its dedicated workers.
Pass the compiler's `pure` option for playground flows that need it.

## Acceptance

- Shared fixtures produce matching diagnostics, hover, completion and definition results over the
  worker and stdio transports when given the same sources and compiler options.
- `bun run web:build` succeeds. The production playground runs on a static host, and the browser
  bundle contains no Node or Bun runtime dependencies.
- Switching examples and files, reloading the worker, and mounting and unmounting the editor
  preserve the expected document lifecycle. Check cursor and undo behavior, keyboard shortcuts,
  and focus isolation between editor and program input.
- Run, Stop, program input and output work through the integrated editor.

## Plan

See [the implementation plan](../../plans/playground-lsp-editor.md).
