# Direct Wasm in the playground and REPL

Add **Direct Wasm** to Run and Inspect. A user should be able to run the Hello
starter, see `Hello, world!` once, submit `greet("REPL")`, and see the typed
string result without running the document again. Both executions must use
Laminar's binary emitter and the browser's WebAssembly engine. Inspect should
show the corresponding concrete IR and WAT.

## What already works

A Bun probe using the web checker, `compileWasmProgram` and `runWasm` with
`wasmTarget({ runtime: 'wasm-browser' })` produced the following results.
These are compiler smoke checks. Browser worker coverage comes in phase 5.

| Checked input | Entry convention | Observed |
| --- | --- | --- |
| Hello starter | `exitCode: true` | `Hello, world!\n`, status 0 |
| Generic starter | `exitCode: true` | `42, true\n`, status 0 |
| `greet("REPL")` via `checkReplCell` and Hello's `playgroundPromptChecker` | expression | U+001E, JSON string `"Hello, REPL!"`, newline |

The main work is connecting the two entry conventions to the worker, keeping
stdout separate from returned values, and preserving REPL source locations.
The default platform can ship independently of the
[explicit platform plan](wasm-platform-integration-plan.md).

## Decisions

- Keep the two selectors independent. Inspect offers **Direct Wasm** (`wasm`,
  `.wat`) and retains **C · Wasm32** under `c-wasm32`. The latter still emits C
  with `wasm32Emscripten`. The direct target's runtime string `wasm-browser`
  is internal to `wasmTarget`. Do not route through the similarly named CLI
  Emscripten target, a build adapter, or a toolchain.
- Keep Reference as the default. Run selects Reference, Compiled TypeScript,
  or Direct Wasm. Direct Wasm applies to documents, automatic runs and prompt
  expressions. Preserve TypeScript's current explicit document behavior and
  label its reference prompt and automatic runs clearly. Show the actual
  engine on terminal/transcript entries, including after a selection change.
- Reuse the session's driver for Wasm, including document runs. It already
  owns reload, terminal, files, cancellation and the ledger. Keep one fresh
  worker and Wasm instance per execution. Switching engines keeps checked
  source fragments and files. Never retain a Wasm heap or replay effects.
- Start with synchronous default-platform programs and standalone expressions
  supported by the emitter. Reject bundled foreign hosts (including demo I/O)
  and unsupported input, key, scheduler or task operations with actionable
  diagnostics. Never silently execute on another engine or answer input with
  EOF. Keep check, prepare and declaration-only cells independent of execution
  capabilities. A loaded scope does not imply its entry can run.

## 1. Add the direct compiler path and inspection

In `web/backends.ts` split the profile keys and define the direct target once.
Add a small shared web helper accepting an already checked program, its
source string or registry, and an explicit entry kind (status or value).
Call `compileWasmProgram` in `src/compiler-core.ts` with that target, a bounded
`maxMemoryPages`, and `exitCode` only for status entries. Do not reparse editor
text or use the default Node target. Keep the playground's existing source
policy, default platform link and deferred diagnostics. Check for hosted
bindings before lowering and report which platform needs an adapter.

Branch in `web/inspect.ts` before the text-only `compileProgram` path. Expose
the lowered module via an optional inspection callback between `lowerWasm`
and `encodeWasm` in `src/backends/wasm/emit.ts`, threaded through the core.
Use `printWasm` on that same tree for the Code tab and `printConcreteProgram`
for Concrete. Label the WAT as a diagnostic view. Only strings cross the
inspection worker boundary. Keep earlier views available on lowering errors.
Running should neither generate WAT nor depend on a debounced inspection.

**Gate** — Update `test/web-inspect.test.ts` to assert the two distinct ABIs,
C vs WAT output, the Hello entry, raw expressions, missing entries and
preserved checked IR on unsupported features. Validate the emitted bytes.

## 2. Run documents through the session

Replace the document `compiled?` flag with an explicit engine in
`web/repl-protocol.ts`, `repl-driver.ts`, `useProgram.ts` and callers. Restrict
cell engines to reference and Wasm. Keep prepare and reply messages unchanged.
In `App.tsx`, `ReplPanel.tsx`, `useRepl.ts` and `repl-session.ts`, capture the
engine with the source revision when starting a reload. Carry both through a
drop proposal and Continue. Cancel runs nothing. An automatic reload uses the
engine for its queued revision. Changing the selector alone executes nothing.
Keep TypeScript's separate busy guard. Route Wasm through the session's
normal execute path, including scope-only activation when there is no entry.

In `web/repl.worker.ts`, reuse `checkPlaygroundSource` and the existing run
state. After checking, compile a platform document as a status entry and
invoke it synchronously. Stream stdout through `emit`, flush on success or
trap, and pass the status to `playgroundResult`. Zero stays quiet. Preserve
deferred errors alongside the result. Standalone documents use phase 3's
value path and the document formatter. Do not enter the generator advance
loop, fabricate suspensions, or apply TypeScript's `resultProtocol`.

Keep the driver's watchdog, Stop by termination, stale operation checks and
output cap. The reference step counter cannot interrupt synchronous Wasm.
Handle missing WebAssembly, validation failures, traps and exhausted memory
as one terminal failure each. Leave the session usable for the next run.

**Gate** — Exercise Hello, nonzero exit, output before a trap, scope-only
reload, proposal Continue/Cancel and switching modes while a reload is pending.
Keep the new mode hidden until cells work too.

## 3. Separate stdout and expression results

`src/backends/wasm/run.ts` currently appends every fragment to `text` and
forwards it to `stdout`. `parseRun` then splits the combined stream and uses
`JSON.parse`. Forwarding that stream leaks the result into the terminal.
Splitting on U+001E also breaks legitimate program output, and JSON numbers
can round 64-bit integers before `formatReplValue` sees them.

Add an opt-in single-value mode to the emitter and runner. Factor the
existing instantiation, imports and trap handling so status and value runs
can stream without retaining a second unbounded copy of stdout. Keep the
existing CLI/test protocol and dispatch behavior unchanged.

1. In `lower.ts`, bracket the final printer call with explicit result imports
   in this mode, replacing the separator and newline. Program writes before
   the bracket always go to stdout, including control characters. Never emit
   a result after a trap. Reject incompatible dispatch/status options.
2. Inside the bracket, reuse the printer's structural output. Encode numeric
   imports as private tagged objects so the decoder can restore signed and
   unsigned integers as BigInt and floats including negative zero and
   nonfinite values. Reserve tags outside the printer's variant shape.
   Preserve arrays, variant names/items, opaque displays, strings and chars.
   Decode exactly one value. Test callable display against the reference.
3. Bound result bytes separately from stdout and Wasm memory. Check lengths
   before copying large strings. Report a specific oversized-result error
   on overflow, never parse a partial value or commit a fragment. Within
   that bound retain normal REPL display truncation. Keep document JSON
   formatting separate, with explicit handling for exact integer tokens.

**Gate** — Add targeted cases in `test/wasm/runtime.test.ts` for literal
U+001E, no trailing newline, Unicode, nested large integers, special floats,
oversized results, a trap after output and unchanged legacy protocol bytes.

## 4. Execute checked prompt expressions

Factor `startCheckedCell` in `src/repl.ts` into shared preparation and a
reference execution wrapper. Preparation calls `checkReplCell` once, returns
immediate outcomes for errors, no-ops and declarations, or exposes the
checked expression program, sources, and shared finish/fault functions.
Keep `startReplCell` and synchronous callers working. Only the reference
wrapper should construct `startTypedProgram`.

- Pass the active document's `playgroundPromptChecker` and accepted ledger
  as today. Carry the prepared source registry and hosted-platform metadata
  from `web/platform.ts` through the checked result. A joined prompt string
  alone cannot locate errors in linked definitions.
- In the worker, compile only the checked prompt root in value mode, even
  when the document uses a platform. Pass the decoded value to the shared
  finisher with the original semantic type and display limits. Return the
  existing `cell-complete` outcome. Preserve declaration retention only on
  success, including mixed declaration/expression cells.
- Extend fault placement to consume the Wasm diagnostic's file and span
  (`laminar.traps`) as well as existing node origins. Reuse prompt mappings
  for current and prior cells, editor text and imported modules. Preserve
  backend codes for compilation failures. Never guess an editor offset.
  Stop, timeout, unsupported lowering and traps leave the ledger unchanged.

**Gate** — Compare reference and Wasm outcomes in `test/repl.test.ts` and
`test/web-repl-worker.test.ts` for the Hello walkthrough, declarations reused
across engines, typed composite values, truncation, mapped faults, failed
mixed cells and reload drops. Assert the document's stdout never repeats on
a prompt submission. Verify actual Wasm instantiation and no evaluator call.

## 5. Enable and verify in the browser

Expose the mode and document its limits beside the selector. Update
[the REPL plan](web-repl.md) where it describes reference-only prompts.
Run focused checks from the repository root, narrowing by test name during
development.

```sh
bun test ./test/web-inspect.test.ts ./test/wasm/runtime.test.ts
bun test ./test/repl.test.ts ./test/web-repl-worker.test.ts
bun test ./test/web-worker.test.ts ./test/web-demo-io.test.ts
bun run typecheck
bun run web:build
```

Serve the production build and run the opening walkthrough in a real browser.
Check that Inspect can still show C while Run uses Wasm. Stop a nonterminating
cell, then submit another and verify no stale output. Test the watchdog,
large output, a blocked WebAssembly engine and a demo I/O rejection. Switch
back to Reference and verify interactive input and file updates still work.
Record cold worker startup, compile time and bundle size before considering
caching. Keep compilation and execution off the UI thread.

## Follow-up for interactive programs

Coordinate with the explicit platform plan on a browser-safe direct adapter
and validate demo I/O's actual wire types against its supported subset.
Reuse the in-memory file store and completed-write notifications. Input and
timed key waits need a resumable Wasm call or an explicit continuation
strategy. A synchronous import cannot wait for the worker's next message.
Require the existing request-ID, timeout, cancellation and exactly-once
effect tests before advertising interactive support. Restarting from the
beginning on every reply would duplicate output and writes.

## Completion notes

Phases 1-5 are implemented. Unfinished or unverified items:

- **Interactive programs** remain the follow-up above: Direct Wasm rejects input, key waits and
  hosted/demo I/O with an `unsupported-platform` backend error, so every bundled example that uses
  the demo-io platform (including the guess-my-number game) runs only on Reference or Compiled
  TypeScript.
- **Runaway programs** in practice trap on arena exhaustion (`unreachable (Laminar trap 1)`) rather
  than hang, because loop passes and recursion leak storage until entry completion. The trap message
  does not yet say the arena was exhausted. Stop and the 20 s watchdog were verified in a real
  browser by injecting a hanging Wasm import, not with a Laminar program.
- A rejected or failed document run is recorded in the transcript with status "Finished" and the
  message in the terminal; a distinct failed status would read better.
- Not exercised in a browser: very large output (covered by the driver's output-cap tests), file
  updates after returning to Reference, and a source with a platform other than demo-io.
- Compile results are not cached; the browser walkthrough measured cold Run at about 250 ms and a
  prompt at about 200 ms (including worker startup), so caching is not yet justified.
