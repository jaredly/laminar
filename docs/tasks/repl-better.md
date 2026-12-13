# Make the web REPL an extension of the playground

Replace the Console and REPL tabs with one session panel. The document is ordinary Laminar source; the prompt sees the definitions and imports of the last accepted document revision, plus the declarations entered at the prompt. Valid editor changes reload automatically after a debounce. Nothing disappears from the prompt's scope without confirmation.

## 1. Give the prompt the document's scope

- In [`web/platform.ts`](../../web/platform.ts), share the playground's source and platform preparation between document runs and REPL checks: the same mode and integer policy, module host, imports, platform link code, and hosted operation bindings. The editor owns these settings; a cell cannot select a different platform or override the document's pragmas. Support cell imports through the same browser resolver and retain successful imports in the ledger. Don't add filesystem or network module loading.
- Check the prompt as a continuation of the document's checked root scope. Use document names directly (`greet()`), including non-exported definitions and imported aliases. Don't wrap the source in `impl Scratch` or invent a `Scratch` namespace: neither should be needed for the prompt, and the document must retain its normal top-level and platform semantics. Editor code never depends on prompt definitions. Use ordinary compiler name-resolution rules for conflicts.
- Start by proving the entry split in the compiler: use the checked document scope for definitions and imports, but give a prompt expression its own entry that returns the expression's inferred value. Don't append a prompt expression to the document's application script: it could end up inside implicit `main`, conflict with explicit `main`, or run the generated platform entry instead. Keep the platform contract and bindings intact without executing its document entry. Cover both explicit and implicit `main` before wiring up the UI.
- Split checking from execution in [`src/repl.ts`](../../src/repl.ts). Keep the standalone cell API and its limits; add the document context as a separate path. Keep origin information for editor, module and cell diagnostics. Check-only requests must not start the evaluator; executing a cell must not rerun the editor entry or earlier prompt expressions. Keep the existing source-ledger model rather than promising a persistent evaluator heap or migrating live values.

## 2. Prepare reloads before committing them

`ReplSession` in [`web/repl-session.ts`](../../web/repl-session.ts) should own the active document revision, the ordered ledger, and at most one pending reload proposal. The editor buffer is separate from the active revision. Use strict checking for both the candidate document and retained declarations; deferred traps are not a compatibility check.

1. On a debounced edit (or an explicit Run), snapshot the source. Check the document on its own first. A parse, import, platform, or type error reports against the editor and leaves the last good session usable. A timeout or internal error aborts preparation rather than counting as a dropped declaration.
2. In submission order, recheck each retained declaration fragment against the candidate document and the earlier surviving fragments. Keep it if it still checks; otherwise record its cell, names and diagnostic and continue without it. This catches dependents that no longer check without losing independent later cells. Use one retained cell fragment as the first release's unit of removal: if one item fails in a multi-declaration cell, list all the items that would be dropped from that cell. Preserve signatures and mutually recursive groups together. Recompute types from the new check rather than comparing old and new signature strings.
3. With no drops, activate the candidate and surviving ledger together. Otherwise show a keyboard-accessible popover above the REPL listing all affected names, grouped by cell, with reasons and **Continue** / **Cancel**. Until Continue, nothing in the active scope changes and no candidate code executes. Continue commits the prepared revision and survivors together. Cancel keeps the previous scope, prompt draft and transcript; it does not undo editor edits. Indicate when the prompt is using an older revision, and don't re-prompt for the same cancelled edit until an explicit Run or a new edit.
4. Tie worker replies and confirmation to both the editor revision and ledger version. An edit invalidates an older proposal; a successful prompt submission during preparation requires a fresh check. Serialize execution: don't interrupt a running program on a debounce; queue only the newest candidate and apply it once the current operation finishes or is stopped. Old replies must not change scope or publish output after Stop, replacement or reset.
5. Run the newly accepted document entry once, if there is one, and stream its output in the session. A declarations-only document just updates scope. Run (including the editor shortcut) requests immediate preparation or reruns the already active revision. A runtime failure is reported as a run failure, not as a reason to roll back an already checked scope. An explicit REPL reset clears the prompt ledger and history, not the accepted document.

### Reload acceptance example

Start with this document:

```lm
fn bigger(n: Int) { n + 2 }
type Mouse := {name: String}
```

Submit each of these as its own cell:

```lm
fn bigtwo(n: Int) { bigger(n + 5) }
fn mouseName(m: Mouse) { m.name }
fn veryBig(n: Int) { bigger(bigger(n)) }
const june = Mouse.{name: "June"}
```

Then edit the document to:

```lm
fn bigger(n: Int) { {value: n + 2, amount: 2} }
type Mouse := {name: String, age: Int}
```

The popover lists only `veryBig` and `june`. Cancel leaves all four available with the old document. Continue keeps `bigtwo` (now inferred to return a record) and `mouseName` (which accepts the new `Mouse`); calls use the new definitions. Add cases for a later cell depending on `june`, an independent later cell, and a same-type editor change whose new behavior is observable without a warning.

## 3. Share the terminal and platform host

- Route reference document runs and prompt evaluation through the same worker-side execution driver. Start with the suspension behavior in [`web/useProgram.ts`](../../web/useProgram.ts) and the host operations in [`web/demo-io-host.ts`](../../web/demo-io-host.ts). Expand the REPL protocol beyond a terminal reply: stream output, report line/key requests, and accept one reply per request. Carry the operation and request IDs through output, timers and input replies. Keep one playground file store across document and prompt runs and expose it through the existing Files panel; worker cancellation must not restore a stale copy. Preserve terminal clear-screen and output bounds.
- In [`web/App.tsx`](../../web/App.tsx) and [`web/ReplPanel.tsx`](../../web/ReplPanel.tsx), present a single transcript with labeled document runs and cells, one active output surface, one Stop action and a sticky, collapsible scope header. Populate the header from the active checked scope (prelude, editor definitions/imports and prompt declarations/imports), not by scraping transcript rows. Keep historical results after reload, but mark dropped entries and stop listing them as available.
- Disable the REPL draft/submit controls during execution; `getInput` gets a separate program-input field. On `waitKey`, route terminal key events directly to the active program (`Enter` as newline, supported bytes only, modifiers preserved for shortcuts); a timeout answers with `""`, not a submitted cell. For an explicit run or a prompt call, focus the terminal while it owns keys. For a background auto-run, don't steal focus from a user typing in the editor; show how to focus the terminal. Clear outstanding requests and timers and restore the prompt on completion, failure, Stop or reset. Keep compute limits, but don't count time spent awaiting user input against the evaluation watchdog.
- Keep Compiled TypeScript available for explicit document runs in the same panel. Automatic runs and prompt evaluation use the reference worker first; compiled prompt evaluation, changing the compiled adapter's synchronous hosted I/O, and Wasm evaluation are follow-ups, not prerequisites for sharing browser platform contracts.

## Verification

- `bun test ./test/repl.test.ts`: keep standalone behavior; add document names, imports, strict checks, entry isolation, the reload example, cascading drops and multi-declaration cell grouping. Assert preparation does not execute code or replay old output or writes.
- `bun test ./test/web-repl-worker.test.ts`: cover atomic Continue/Cancel, draft preservation, stale revisions and ledger replies, Stop while suspended, late key/line replies and timeouts, and recovery without losing the active revision.
- `bun test ./test/web-demo-io.test.ts`: exercise plain, default-platform and bundled `demo-io` documents and cells, shared files, stdout, and line/key requests. Check that the document entry runs once on activation and never as a side effect of a prompt evaluation.
- Run `bun run typecheck` and `bun run web:build`. In the browser load [`examples/snake.lm`](../../examples/snake.lm), then run `game()` at the prompt after stopping or finishing the document run. Verify that `w/a/s/d` steer and `q` quits without typing in the draft, Stop works during a key wait, and the prompt and accepted declarations are usable again. Also edit a simple definition and exercise both popover buttons by keyboard.
