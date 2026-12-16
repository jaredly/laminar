# Unify browser host adapters

Task: `docs/tasks/unify-browser-host-adapters.md`. Goal: a new platform's `host/browser/host.ts`
writes **one** implementation of each hosted operation, not a `foreign` hook plus a `hostOperations`
function.

## Recommendation

Option C. A platform writes one record of hosted operations in plain JS (today's `hostOperations`
dialect). A shared adapter derives the reference evaluator's `foreign` map from it.

- Not A: the `Argument`/lens/`WordValue` dialect leaks evaluator internals into every platform.
- Not B as-is: the reference side also needs result wrapping and error conversion, which B doesn't describe.

## Design decisions

- `BrowserPlatformRun` gets `operations: Record<string, HostedOperation>` and loses `foreign` and
  `hostOperations`. Clean break (per CLAUDE.md, clean design over compatibility): four hosts to
  port, no shim.
- A `HostedOperation` is a plain function or a generator function. It throws `LaminarThrow` for
  checked errors, as compiled code does today.
- `src/browser-host-adapter.ts` builds `foreign` from `operations` plus `hostedDefinitions`, and
  exposes `hostOperations` keyed by adapter symbol.
- Value conversion is driven by each operation's declared signature (Int vs Float vs U8 vs Vector),
  not by guessing from JS types.
- Small engine changes in scope: `ForeignOperation` may return a plain result, and a thrown
  `LaminarThrow` becomes `Raised` (phases 3 and 4).

## Phases

### Phase 1 — Catalog hosted operations (simple)
Table every op in demo-io, text-game, image-draw, portable-cli: argument unwrap, result wrap, error
protocol, generator use. Put the table in an appendix to this plan.

### Phase 2 — Signature and value-mapping spike (complex)
Can the worker get per-operation signatures (boundary plans in `src/boundary/`, via
`web/platform.ts` `playgroundHosted`)? If not, thread them through `ReplHosted`. Decide the plain
value mapping for Int, Float, Word, Char, Vector, records and resource handles. Record the decision
in this plan.

### Phase 3 — Foreign hooks may be synchronous (simple)
`ForeignOperation` (`src/eval-typed.ts:148`) may return a plain result or a Generator; the call
site at `src/eval-typed.ts:926` wraps non-generators. Removes the generator shell.

### Phase 4 — Foreign hooks may throw (simple)
Catch `LaminarThrow` from a foreign hook in `src/eval-typed.ts` and convert it to `Raised`, so one
error protocol serves both engines.

### Phase 5 — The adapter (complex)
`src/browser-host-adapter.ts`: argument unwrap, result wrap, and generator delegation for
`getInput`/`waitKey`/`wait`. Unit-test against hand-written values for every type in the mapping.
Change `BrowserPlatformRun` in `src/browser-platform.ts`.

### Phase 6 — Port portable-cli and text-game (simple)
Run `bun test ./test/web-platforms.test.ts` and the text-game tests.

### Phase 7 — Port demo-io and image-draw (complex)
Files, Random, input/key and resource handles. Run `bun test ./test/platforms/demo-io.test.ts` and
`./test/platforms/image-draw-browser.test.ts`.

### Phase 8 — Update callers and docs (simple)
`web/repl.worker.ts:336-365`, `web/hot.worker.ts:388-397`, `docs/platform-author-guide.md:1305`,
and the `BrowserPlatformRun` doc comment.

### Phase 9 — Reference-vs-ts parity test (simple)
Each platform op runs on both engines with identical output, including error paths.

## Risks

- The compiled TS runtime uses `number` for Int in some places and `bigint` in others (image-draw
  accepts both). The mapping must pick one canonical form.
- Handles and resources cross the boundary as bare bigints in the browser; the adapter must
  preserve that.
- The wasm engine is outside this work; confirm `engines` gating is unchanged.

## Open question

Should the adapter also serve Node-side test hosts (`test/platforms/legacy-host.ts`)? This plan
assumes not.
