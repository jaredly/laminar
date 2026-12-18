# Plan: Web REPL

Status: implemented. The reference path lives in `src/repl.ts`, `web/repl.worker.ts` and
`web/ReplPanel.tsx`; Direct Wasm runs documents, automatic reloads and prompt cells (see
[web-direct-wasm](../done/web-direct-wasm.md)). Persistent runtime state across cells and live hot
reload are now implemented: the reference and compiled TypeScript engines keep one running program
and evaluate cells against its live tables and platform host (see
[hot reload and the live REPL](../hot-reload.md)). Interactive input and key waits are
reference-only. This supersedes the earlier statement that persistent bindings or mutation across
cells were deferred.

## User experience

Add a **REPL** tab beside the playground's existing program console. It starts with an empty
session, independent of the source editor, example picker, and code-generation target. Switching
tabs preserves the session; editing or running the source editor does not add definitions to it.
Provide a multiline prompt, **Submit** (Ctrl/Cmd+Enter), **Stop**, and **Reset session**. Plain Enter
inserts a newline. Keep submitted cells in a transcript, let users recall them into the prompt,
and distinguish inferred types, values, and diagnostics. No automatic execution on paste or type.

A cell contains zero or more declarations followed by at most one expression. A declaration-only
cell reports what it added; an expression cell shows its value and inferred type (including unit).
For example, these are three separate submissions:

```laminar
fn inc(n) { n + 1 }
const base = 40
```

```laminar
inc(base)
```

```laminar
fn twiceMore(n) { inc(inc(n)) }
twiceMore(base)
```

The second cell displays `41 : Int`; the third displays `42 : Int` and makes `twiceMore` available
in later cells. Evaluating either expression again requires submitting it again.

### Session rules for v1

- Retain named functions, their adjacent signatures, ordinary type declarations, and literal
  `const` definitions. A signature and its body must be in the same cell; mutually dependent
  declarations can be submitted together. Use the existing checker for duplicate names and
  dependency rules. No redefinition or shadowing across cells; reset to start over.
- Start with the standard `pure` mode and default integer configuration. Reject per-cell mode and
  integer pragmas rather than letting their position in the session silently change their meaning.
  Give explicit messages for unsupported items: imports, platform headers, hosted declarations,
  platform resource and associated effect declarations, `impl`, `derive`, `test`, and `rejects`.
- Retain declarations, **not runtime values or locations**. Laminar's `const` is literal data, not
  a name for an arbitrary evaluation. `let` and `:=` keep their normal local semantics; there is
  no persistent top-level `let`, mutable store, or automatically bound last result in v1. Never
  serialize a displayed value and reparse it as a binding.
- Check strictly before running anything. A mixed cell commits its declarations only after its
  expression finishes successfully. Parse/type errors, traps, timeouts, and Stop leave previously
  accepted declarations intact. Reset clears the session, draft, and transcript. Sessions live in
  memory and do not survive reloads.
- Stay platformless. The current frontend no longer recognizes `print`, `getInput`, `waitKey`, or
  `random` as ambient calls. Do not add them back for the REPL. A future browser platform can supply
  console operations explicitly; if it does, terminal output already emitted is not rolled back
  when a cell fails, and answers to a suspended program must be distinct from REPL submissions.

## Implementation

### 1. Build a browser-safe cell runner

Add a small `src/repl.ts` coordinator, separate from React and worker transport. Its input is a
snapshot of accepted declaration fragments plus one cell, each with a stable cell ID. Its output is
an outcome (value with type, declarations, diagnostics, or no-op) and, on success, the fragment to
retain. Do not make incremental checker state or an evaluator heap part of the API.

1. Parse the new cell independently with [`parseSource`](../../src/parse.ts). Consume its tagged
   AST items and source spans, not a line regex or a delimiter counter. Reject syntax diagnostics,
   invalid items, or a report stopped by limits; `complete` alone is not a validity check. Classify
   allowed declarations and the optional final expression. Blank/comment-only cells are no-ops.
   Leave incomplete text in the prompt with its diagnostic so the user can keep editing.
2. Join the accepted declaration fragments and the new cell on fresh line boundaries and keep a
   source map from joined offsets to cell IDs and local offsets. Use
   [`checkSourceWithItems`](../../src/frontend.ts) in strict single-source mode for checking and
   entry-type summaries. Remap diagnostic primary and related spans independently; a duplicate
   definition, for example, should be able to point back at the first cell. For a mixed cell,
   retain only the source before the final expression, preserving declaration trivia and signature
   adjacency; use parsed spans to find the boundary. Cover multiline declarations and comments at
   that boundary so removing the expression cannot leave an orphan comment attached to a later cell.
3. For declaration-only cells, skip execution. With an expression, run the verified program via
   [`startTypedProgram`](../../src/eval-typed.ts) with a finite step budget. The evaluator creates
   its definition table afresh and runs all unnamed expression units, not just the last. The
   single-expression rule and declaration-only prefix ensure that the only executable expression
   root is the new one. Check this invariant in tests; do not append the transcript to the program.
   This also means there is nothing to replay after a worker restart.
4. Match the checked entry's location to get its inferred type. Present values with a bounded
   formatter on the worker side rather than sending raw evaluator objects or using plain
   `JSON.stringify`: wide `Int` values can be `bigint`, and function values contain evaluator
   internals. Show a placeholder for callables, format floats and wide integers without losing
   information, and bound depth, collection items, and text length. Use existing diagnostic and
   reporting helpers where they fit. For runtime faults, map a structured location back to the cell
   if available; otherwise show the fault on the active cell without inventing a location.

### 2. Add a dedicated worker and REPL panel

- Introduce `web/repl.worker.ts` and a client hook (e.g. `web/useRepl.ts`). Leave
  [`compiler.worker.ts`](../../web/compiler.worker.ts) for inspection and
  [`useProgram`](../../web/useProgram.ts) for the existing Run button. Move **both checking and
  evaluation** for cells off the main thread. Neither the existing reference runner's step guard
  nor a posted `cancel` message can preempt a synchronous computation on its own.
- Keep the accepted declaration ledger in the client; the worker takes a snapshot per submission.
  Allow one in-flight cell and tag requests and replies with a session generation and submission ID.
  Commit the returned fragment only when a matching success arrives. Stop or a wall-clock timeout
  (covering compilation and evaluation) terminates the worker and invalidates the request; the next
  submission starts a fresh worker with the same accepted ledger. Reset also clears the ledger. A
  worker crash or stale reply must not commit anything, and unmount must dispose of the worker.
- Bound per-cell and total retained source size, transcript size, and result display. Report which
  limit was hit; do not silently evict declarations. The step budget gives a deterministic
  evaluator failure, and the watchdog covers work outside the budget. Neither is a hard browser
  memory quota. Treat cell text, diagnostics, and values as text in the UI, not HTML.
- Wire the tab and transcript into [`web/App.tsx`](../../web/App.tsx). Route keyboard shortcuts and
  Stop to the active panel so a REPL submit cannot run the source editor. Keep keyboard focus in the
  prompt after completion and expose running, stopped, and error states to assistive technology.

### 3. Verify and ship the reference path

- **Core tests** (`test/repl.test.ts`): incremental function/type/constant definitions, multiple
  declarations per cell, explicit signatures and recursive functions, declaration-only no-run,
  expression values and inferred types, mixed-cell success and rollback, duplicate name span
  mapping, malformed and unsupported input, multiline/comment boundaries, no old expression roots
  in a new program, and formatting of wide integers, callables, unit, and large results. Test fuel
  exhaustion with a bounded recursive program; deliberately include a declaration in that failing
  cell to test transaction semantics.
- **Worker/client tests** (`test/web-repl-worker.test.ts`): use the browser bundle smoke-test pattern
  in [`test/web-worker.test.ts`](../../test/web-worker.test.ts). Verify matching responses, stale
  replies after Stop/Reset, worker failure, and reuse of accepted definitions after cancellation.
  In a real browser, verify that an expensive cell leaves the UI responsive, Stop works, the next
  cell sees old but not interrupted declarations, and tab switching does not run editor source.
- Preview `bun run test:changed --dry-run`, then run only targeted tests, e.g.
  `bun test ./test/repl.test.ts ./test/web-repl-worker.test.ts ./test/web-worker.test.ts`, plus
  `bun run typecheck` and `bun run web:build`. Add a short playground help example explaining
  `const` vs local `let`, how to submit multiline input, and when to use Reset.

## Follow-up: compiled cells, then richer session state

Use the same declaration snapshot, strict checks, entry selection, and commit rules for every
backend. Start with **fresh compilation of each submitted expression**, not hot-linking a growing
runtime. No backend selector is needed in v1. If added, a backend change affects only future
submissions and never replays old cells; unsupported programs produce a backend diagnostic, not a
silent fallback to reference.

1. **TypeScript first.** [`compileTsJavaScript`](../../src/backends/ts/javascript.ts) already emits
   type-free JS from checked IR, and [`useCompiledProgram`](../../web/useCompiledProgram.ts) shows
   the invocation path. Pilot an opt-in worker adapter on the same checked cell. Its `new Function`
   loader requires an execution policy that allows dynamic JS; a worker alone is not a security
   boundary. Do not relax the playground's page policy just to enable this option. Measure
   check/lower/emit/run latency separately: compiling small cells may cost more than interpreting.
2. **Direct Wasm (implemented; see [web-direct-wasm](../done/web-direct-wasm.md)).** [`compileWasmSource`](../../src/compiler-core.ts) and
   [`runWasm`](../../src/backends/wasm/run.ts) are browser-safe. Prototype the direct binary path
   in the worker, not the Emscripten `wasm32`/`wasm-browser` paths. The compiler's current source
   entry point rechecks the source; extract a checked-IR entry only if the prototype justifies it.
   Set an explicit memory limit and use worker termination for non-returning calls. Check browser
   policy, entry/result protocol, trap reporting, and unsupported operations; the existing runner
   does not supply interactive input/key suspension.
3. **Gate both on parity.** Compare values, types, diagnostics, and failure/Stop behavior on a
   focused cell corpus (including exact integers, compound values, and unsupported shapes). The
   reference semantics are the baseline; document any limits instead of quietly changing the
   session contract. Cache only if profiling shows a real need. Persistent runtime `let` bindings,
   mutation across cells, and live hot reload are implemented by the hot-reload runtime (see
   [hot reload and the live REPL](../hot-reload.md)); cells run against the live program and its
   host rather than a fresh worker.
