# Make the web REPL an extension of the playground

Replace the Console and REPL tabs with one session panel. The prompt sees the definitions and imports of the last accepted document revision plus its own declarations. Valid edits reload automatically; changes that would remove prompt definitions ask first. See the [original task notes](../tasks/repl-better.md).

Implement this in five mergeable phases, in order. Prove the compiler boundary before changing the UI, then ship a manual editor-to-prompt path before adding reload confirmation and automatic execution.

## Phase 1 — Prove document scope and entry isolation

**Deliverable:** A headless compiler API that checks a prompt cell against a playground document and can produce a runnable prompt entry. No web behavior changes.

- In [`web/platform.ts`](../../web/platform.ts), factor playground preparation so document execution and prompt checking use the same module resolver, mode, integer policy, platform link code, and hosted operation bindings. The document owns those settings. Use the existing browser-supported imports only; don't introduce filesystem or network module loading.
- Build a prompt entry from the checked document root scope, not by appending an expression to the application script. Keep non-exported definitions and imported aliases visible under their original names (`greet()`, not `Scratch.greet()`), and leave the document unchanged. Prove the approach with both explicit and implicit `main`: in each case the prompt expression returns its own inferred value, with no call to the document entry. Editor code never sees prompt declarations.
- Split classification/checking from evaluation in [`src/repl.ts`](../../src/repl.ts). Keep the standalone cell API and limits, and preserve diagnostic origins for the editor, imported modules, and cells. Add check-only support for retained fragments, including cell imports resolved through the same browser host. Keep source as the ledger; don't migrate evaluator state or replay earlier cell expressions.

**Exit check:** In `bun test ./test/repl.test.ts` and `bun test ./test/web-demo-io.test.ts`, verify standalone behavior, document names and aliases, a supported cell import, the inherited source policy, and entry isolation on plain, default-platform, and bundled `demo-io` sources. Use an observable editor entry (for example, one that writes output) to prove neither checking nor running a prompt expression calls it.

## Phase 2 — Share a cancellable reference worker and terminal driver

**Deliverable:** Reference document execution uses the same worker driver the prompt will use. Keep the existing panel layout for now; use the existing reference Console to exercise the driver before merging the UI.

- Use [`web/useProgram.ts`](../../web/useProgram.ts) and [`web/demo-io-host.ts`](../../web/demo-io-host.ts) as the behavior baseline. Extend [`web/repl-protocol.ts`](../../web/repl-protocol.ts) and [`web/repl.worker.ts`](../../web/repl.worker.ts) with separate document-run and cell-run requests and output, suspension, and completion messages. Tag replies with an operation ID; tag each pending `getInput` or `waitKey` with its own request ID and accept only one matching response. Keep the compute watchdog active while executing, not while waiting for user input.
- Keep one authoritative playground file store visible in the Files panel. Define its synchronization at the worker boundary so completed writes survive Stop and a stale worker can't overwrite newer files. Preserve streamed output, clear-screen handling, and output bounds. Stop must terminate off-thread work and clear any pending input or key timer.
- Move the reference Console to the new driver. Leave the compiled document runner unchanged in this phase.

**Exit check:** In `bun test ./test/web-repl-worker.test.ts` and `bun test ./test/web-demo-io.test.ts`, cover stdout, file visibility across runs, line input, key timeout (`""`), Stop while suspended, and ignored duplicate or late replies. Run Snake from the existing Console and check that its screen updates during a key wait and that Stop releases the Console.

## Phase 3 — Ship the unified panel with explicit Run

**Deliverable:** Run loads the editor into the prompt without a separate Console tab. No automatic reload yet. If an update would invalidate any prompt fragment, reject the update with an explanation and keep the old scope; Phase 4 adds selective removal.

- Give [`web/repl-session.ts`](../../web/repl-session.ts) an active document revision and one execution slot shared by document runs and cells. A Run snapshots the editor, checks it strictly on its own and then checks the current ledger on top. If both pass, activate the snapshot and run the document entry once, if present. A declarations-only document just changes scope. Runtime failure doesn't roll back a checked scope. A failed check leaves the last good document and ledger usable; indicate when the editor and prompt are out of sync.
- In [`web/App.tsx`](../../web/App.tsx) and [`web/ReplPanel.tsx`](../../web/ReplPanel.tsx), replace both tabs with one labeled transcript, active terminal, prompt, and Stop action. Populate the sticky scope header from the active checked definitions and imports (prelude, document, and prompt), not transcript rows. Reset clears the prompt ledger and history, not the active document. Keep Compiled TypeScript as an explicit document-run option in the same panel; prompt evaluation uses the reference worker. Compiled prompt execution, changes to the compiled adapter's synchronous hosted I/O, and Wasm are out of scope.
- Disable the prompt draft and submit controls while a program runs. `getInput` gets its own input field. On `waitKey`, focus the terminal and send supported character keys directly (`Enter` as newline); leave modifier shortcuts alone. Release input ownership and restore the prompt on completion, error, Stop, or reset.

**Exit check:** Run `bun run typecheck` and `bun run web:build`. In the browser, explicitly Run [`examples/snake.lm`](../../examples/snake.lm), stop or finish that run, then call `game()` in the prompt. Verify that `w/a/s/d` steer, `q` quits, Stop works during a key wait, and none of these keys alter the prompt draft. Check that a bad editor revision doesn't break the old prompt and that Compiled TypeScript is still available for document runs.

## Phase 4 — Add transactional reload with Continue / Cancel

**Deliverable:** Explicit Run can activate a new document while dropping only incompatible prompt fragments, and only after confirmation. Keep automatic reload disabled until this transaction works.

- Replace the all-or-nothing ledger check with check-only replay. After the candidate document itself passes, recheck each retained fragment in submission order against the candidate and earlier survivors. Record the cell, names, and diagnostic for each rejection; continue without it so unavailable dependencies are caught without dropping independent later cells. Use a retained cell fragment as the unit of removal, including all names in a failing multi-declaration cell. Keep signatures and recursive groups together. Refresh inferred types from the new check instead of comparing signature strings. Timeouts and internal errors abort the whole proposal, not just a fragment.
- Represent the result as a proposal tagged with the candidate editor revision and the ledger version used for checking. If there are no drops, apply it directly. Otherwise show a keyboard-accessible popover above the REPL, with reasons grouped by cell and **Continue** / **Cancel**. Continue atomically activates the document and survivors, updates the scope header, marks removed declarations in history, and starts the document entry. Cancel leaves the old scope, draft, and transcript untouched and doesn't undo the editor edit. Neither preparation nor the popover runs candidate code.
- Reject stale proposals: a newer edit invalidates the old one; a ledger change requires rechecking; Stop or reset invalidates pending replies. Verify the versions again at confirmation, not just when opening the popover.

**Exit check:** In `bun test ./test/repl.test.ts` and `bun test ./test/web-repl-worker.test.ts`, exercise the fixture below, a dependent and an independent later cell, whole-cell removal, stale proposals, and Cancel preserving the draft. Assert the candidate entry runs once after Continue, never on Cancel, and that no old prompt expressions rerun.

### Reload fixture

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

The popover lists only `veryBig` and `june`. Cancel leaves all four available with the old document. Continue keeps `bigtwo` (now returning a record) and `mouseName` (which accepts the new `Mouse`). Also test a same-type edit: the next prompt call should observe the new behavior without a warning.

## Phase 5 — Enable debounced auto-reload

**Deliverable:** The editor and prompt stay in sync without Run, using the same transaction as explicit Run. Automatic execution uses the reference worker.

- Debounce editor revisions and feed only the latest snapshot into preparation. An invalid editor revision leaves the last good document available. While a document or prompt program runs, keep only the newest pending revision and prepare it after completion or Stop; never interrupt active input because of an edit. Explicit Run bypasses the debounce and can rerun the active document. Don't re-prompt for the same cancelled revision until another edit or an explicit Run.
- Run the document entry only after successful activation. An automatic run that waits for keys should indicate how to focus the terminal without taking focus from someone typing in the editor. Use the same terminal input ownership and Stop behavior as explicit Run.

**Exit check:** Add fake-timer cases in `bun test ./test/web-repl-worker.test.ts` for rapid edits, invalid source, an edit during `waitKey`, and cancelled revisions. Run `bun run typecheck` and `bun run web:build`. In the browser, verify that a compatible edit loads without clicking Run, that an incompatible edit can be accepted or cancelled by keyboard, and that background runs don't steal focus from the source editor.
