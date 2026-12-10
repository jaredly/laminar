# No builtin effects: move `getInput`, `waitKey` and friends into a platform

## Request

It looks like `getInput` and `waitKey` are still hanging around, even after we added the whole
`Platforms` setup. I'd like to remove them from the core runtime, and move them into a platform for
examples that need it. Examples that don't use a platform, that do use these functions (and any
other effectful functions like readFile or whatever we have) should be migrated to use a platform.
Maybe call the platform `demo-io` or something.

## Where things stand

The [platform effects migration](../done/platform-effects-and-runtime-migration-plan.md) already made
every effectful builtin *originate* in a platform declaration, but it kept existing programs working
through a **bundled compatibility platform** (`laminar:compatibility:v1`). That is what is still
"hanging around":

| Piece | Where | Role today |
| --- | --- | --- |
| Ambient globals | `src/frontend/builtin-modules.ts` (the `'global'` list: `getInput`, `print`, `write`, `writeFile`, `readBytes`, `writeBytes`, `spawn`, `sleep`, `chan*`, `listen`/`accept`/`recv`/`send`/`closeHandle`, `waitKey`, `random`) | Source-visible names for programs with no `app { pf: ... }` |
| Bundled declarations | `src/compatibility-platform.ts`, `src/compatibility-sources.ts`, `src/compatibility-entry.ts` | Declares `Console`, `File`, `Network`, `Task`, `Channel`, `Clock`, `Random`, `Runtime` and their effects |
| Service descriptors | `src/host-services.ts` (`hostServiceEffectSlots`) | Effect slots per operation; keys backend runtime implementations |
| Runtime imports and contracts | `src/runtime-imports.ts` (`getInput` ~L388, `waitKey` ~L557, checked errors ~L581) | Types, semantics, per-backend support |
| Reference evaluator | `src/eval-typed.ts` (`getInput`/`waitKey` suspension ~L753-790; `stdout`/`readLine`/`readKey`/`writeFileSync`/`readFileSync` host options) and `src/node-host.ts` | Host I/O for `bun cli/laminar.ts run` |
| Native semantics | `src/native-semantics.ts` (`hostIo: true` entries) | Suspension/throw classification |
| Backends | `src/backends/{ts,go,c}/…`, `src/optimized-ir/expand.ts`, `src/typed-ir/lower-typed.ts` | Compatibility-aware lowering |
| CLI | `cli/laminar.ts` (`compatibilityDisplayBinding`; explicit platforms go through `runPlatformCommand`) | Two code paths: compatibility vs explicit platform |
| Web | `web/useProgram.ts` | Playground host for `getInput`/`waitKey` |
| Tests | `test/compatibility-*`, `test/platforms/compatibility-*`, `test/platforms/stage5-legacy-removal.test.ts`, `test/guessmynumber*`, `test/eval-pause.test.ts`, `test/native-errors.test.ts`, `test/checked-host.test.ts`, `test/runtime-imports.test.ts`, `test/module-integration.test.ts`, `test/corpus.test.ts`, `test/ts/phase{5,6,9}*`, `test/backend/*`, `test/c/names.test.ts`, `test/go/dead-values.test.ts` | Many exercise ambient `print`/`getInput` as fixtures |

Example programs that have no `app { ... }` header and use effectful builtins:

| Example | Uses |
| --- | --- |
| `errors.lm`, `flow.lm` | `print` |
| `guess-my-number.lm`, `tic-tac-toe.lm`, `tic-tac-toe-pure.lm` | `print`, `getInput` |
| `mandelbrot.lm`, `mandelbrot-pure.lm` | `print`, `writeFile` |
| `snake.lm` | `print`, `write`, `random`, `waitKey` |
| `server.lm`, `server-bounded.lm`, `server-pool.lm`, `server-workers.lm` | `print`, `sleep`, `spawn`, channels, sockets |
| the other eight examples | none: unaffected |

(`flow.lm` declares its own `writeFile` for a toy linear-types demo; that one is a local definition,
not the builtin. Check that the name still resolves after removal.)

Existing platforms under `examples/platforms/`: `portable-cli` (stdout line only, C/Go/TS),
`async-cli` (Console + Task + Channel + Clock, TS), `hello-cli`, `go-http`, `worker-queue`, and
others. None offers line input, key input, files or random numbers.

## Decisions to confirm before starting

These are the judgment calls in this plan. Defaults are chosen so the work can proceed without
waiting, but the first two change the shape of the result.

1. **Scope: only the two named functions, or the whole compatibility platform?** The request says
   "and any other effectful functions". **Default: the whole thing**, staged so each step lands
   green: first add `demo-io` and migrate examples (Stages 1-3), then delete the ambient globals one
   family at a time (Stage 4), then delete the compatibility platform and its dual code path
   (Stage 5). Stopping after Stage 4 for the I/O families still satisfies the literal request.
2. **Is `print` an effect we remove?** It is by far the most used, and tests print from tiny
   fixtures. **Default: yes, remove it**, and let tests that need output either use a test
   platform (see Stage 4) or the reference evaluator's host capture. If that proves too noisy,
   fall back to leaving `print` last and treating it as its own follow-up.
3. **Servers.** The four `server*.lm` examples need sockets, tasks, channels and sleep, which no
   existing platform provides together. **Default: leave them for a separate `demo-net` platform
   (or `go-http`), and do not block the I/O removal on them.** Until then they are the only
   remaining users of the compatibility platform, so Stage 5 waits on them. Alternative: move them
   onto the existing `async-cli` plus a small network module.
4. **Backends.** Which backends must `demo-io` support? **Default: reference evaluator and TS first
   (what the examples and web playground use), then C and Go for the operations the compatibility
   path supports today.** `docs/wasm-backend.md` already says the wasm backend only has stdout, so
   it is out of scope and stays that way.

## Design: the `demo-io` platform

Location: `examples/platforms/demo-io/`, following the `portable-cli` / `async-cli` layout
(`platform.lm`, `platform.json`, `Driver.lm`, `entry.lm`, public modules, `host/<adapter>/`).
Documented as a demo/teaching platform: interactive, blocking, not for production.

Modules, mirroring the compatibility names so the example diffs stay small:

| Module | Operations | Effects | Checked errors |
| --- | --- | --- | --- |
| `Console` | `print :: (String)`, `write :: (String)`, `getInput :: (String) -> String`, `waitKey :: (String) -> String` | `Stdout`, `Stdin` | `IoError` |
| `File` | `readBytes`, `writeFile`, `writeBytes` | `FileRead`, `FileWrite` | `IoError`, `InvalidByte` |
| `Random` | `below :: (Int) -> Int` | `Draw` | `InvalidRandomBound` |

Notes:

- Keep the **exact signatures and semantics** from `src/runtime-imports.ts` (the `getInput` prompt is
  written to stdout then a line is read without its newline; `waitKey` returns one byte as a string,
  or `""` at timeout or end of input; `random` is xorshift32 seeded from `LAMINAR_SEED`). Copy the
  semantics strings; do not redesign them in this task.
- `getInput` and `waitKey` currently **suspend** (`native-semantics.ts`: `suspends: true`). Check how
  `async-cli`'s TS adapter declares suspending hosted operations and follow that convention; this is
  the main technical risk, because blocking-style hosted ops in C/Go are the established path and
  suspension in TS is the newer one.
- The driver maps `IoError` to a message and a nonzero exit status, as `portable-cli`'s driver does.
- `sleep`/`Clock` stays out of `demo-io`: only `server*.lm` use it.

## Plan

### Stage 0: inventory test (before changing anything)

Add a test that enumerates, from `builtinSourceInventory` and `compatibilityOperationEffects`, the
effectful ambient globals and the examples that reference them, and asserts the table in "Where
things stand". It fails loudly if a later stage forgets a user. Delete it in Stage 5.

### Stage 1: build `demo-io`

1. Create the platform with `Console`, `File`, `Random` as above, `platform.json` bindings per
   adapter, and `Driver.lm`/`entry.lm` (copy from `portable-cli`, widen `requires`).
2. Reference evaluator/TS adapter first, reusing the existing `readLine`/`readKey`/`readFileSync`
   implementations from `src/node-host.ts` rather than rewriting them. Then Go and C adapters for
   operations the compatibility path supports on those backends today (check `backends` in
   `runtime-imports.ts` per operation; do not claim a backend the old path lacked).
3. Add a conformance test next to `test/platforms/phase6-extensibility.test.ts` style tests: a
   scripted-stdin program that calls `getInput` twice and `waitKey` once, a file round-trip, and a
   seeded `Random.below` sequence, on every backend the platform declares.
4. Add a short section to `docs/platform-author-guide.md` and a `Readme.md` for the platform.

Exit: `demo-io` builds and the conformance test passes on its declared backends, with no change
to any existing example.

### Stage 2: migrate the examples

For each example in the table, add `app { pf: platform "platforms/demo-io" }` (check the path
convention `hello-cli` uses), `import pf.Console` (and `File`/`Random`), and replace calls with
`Console.print(...)`, `Console.getInput(...)`, `File.writeFile(...)`, `Random.below(...)`. Declare
the effects/errors on `main` as the platform's `requires` demands.

Order: `guess-my-number` (smallest: `print` + `getInput`; also pairs with `test/guessmynumber.*`),
`tic-tac-toe`, `tic-tac-toe-pure`, `mandelbrot`, `mandelbrot-pure`, `snake` (needs `waitKey` and
`random`), then `errors` and `flow` (just `print`).

Things to watch:

- `examples.sh` regenerates `.ts`/`.c`/`.go` siblings with `emit`; confirm `emit` works for platform
  applications and regenerate the committed outputs, or stop committing them for migrated examples.
- `test/examples.test.ts` calls `checkSource` on example text with no platform; it needs to go
  through the platform-aware path for migrated examples. Do not run the whole test suite; run
  `bun test test/examples.test.ts` and the specific `test/platforms/*` files touched.
- `errors.lm` catches `IoError` from `print` inside `try`; the checked-error type now comes from
  `Console`, so the `catch` arm patterns change spelling.
- `flow.lm`'s own `writeFile` must not collide with `File.writeFile` after the import.

Exit: every migrated example checks and, where it ran before, runs to the same output.

### Stage 3: migrate `web/useProgram.ts` and docs

Point the playground host at the platform's operations (or at the evaluator host options the
platform adapter uses). Update `docs/language-cheatsheet.md` (the "Compatibility globals include
`print`, `getInput`, `sleep`, `random`" line), `docs/ts-backend.md` (direct-style `getInput`/`waitKey`
note), `docs/wasm-backend.md` (host services paragraph) and `docs/builtin-modules.md`.

### Stage 4: remove the ambient globals, one family at a time

Each family is its own commit, with the matching tests migrated in the same commit:

1. `getInput`, `waitKey` (the literal request). Remove from `builtin-modules.ts`'s global list, from
   `compatibilityOperationEffects`/`compatibility-sources.ts`, `host-services.ts`, `runtime-imports.ts`
   checked errors and `tsImports`, and the `native-semantics.ts` entries. **Do not remove the backend
   runtime implementations**: `demo-io`'s adapters bind to them (see below).
2. `readBytes`, `writeFile`, `writeBytes`.
3. `random`.
4. `print`, `write` (see decision 2).
5. `spawn`, `sleep`, channels and network, only once `server*.lm` have a home (decision 3).

For each removal, a source that still calls the removed name must fail with a clear "unbound name"
error that suggests the platform module; add one negative test per family so the removal is locked in.

Tests currently using ambient names as fixtures (`test/corpus.test.ts`, `test/native-errors.test.ts`,
`test/checked-host.test.ts`, `test/runtime-imports.test.ts`, `test/eval-pause.test.ts`,
`test/ts/phase*.test.ts`, `test/backend/*`) should move onto a **test platform** (a minimal in-repo
package exposing the same operations, with host functions supplied by the test) rather than onto
`demo-io`, so that core tests do not depend on an example platform. Prefer reusing
`test/platforms/compatibility-corpus.ts` machinery where it fits.

Deleting the `getInput`/`waitKey` runtime *source-level* bindings is not the same as deleting their
backend runtime support: the compiler's backend runtime still has to implement "read a line" for the
platform adapter to bind to. The aim is that nothing in **source-visible name resolution** or the
**effect table** knows about them, not that the TS/Go/C helper code disappears.

### Stage 5: delete the compatibility platform

Once no program resolves names through it:

- Remove `src/compatibility-platform.ts`, `-sources.ts`, `-entry.ts`, `bundledPlatformSelection`,
  the `kind: 'compatibility' | 'explicit'` split in `ResolvedPlatformSelection`, and the
  `compatibilityDisplayBinding` path in `cli/laminar.ts` (final-expression display needs a decision:
  either a platform-provided display hook or drop it for platformless programs).
- Decide what a program with no `app { pf }` header means afterwards. Default: it is a pure
  library/script that can be checked and evaluated, but `main` may not have effects, and `run`
  prints its result via the reference evaluator host. Document this in the language guide.
- Delete `test/platforms/compatibility-*`, the Stage 0 inventory test, and update
  `test/platforms/stage5-legacy-removal.test.ts` so it asserts the stronger invariant (no ambient
  effectful global, no compatibility platform id anywhere in `src/`).
- Update `docs/done/platform-effects-and-runtime-migration-plan.md` status and
  `docs/tasks/README.md` if it indexes this task.

## Verification

- Targeted bun tests only, never the full suite: the files named in each stage plus
  `bun test test/platforms/phase6-extensibility.test.ts` for the platform author guide's CI check.
- For each migrated example, run it through the CLI before and after and diff the output
  (`guess-my-number` and `tic-tac-toe` with scripted stdin, `mandelbrot` by comparing the written
  `.bmp`, `snake` with a scripted key sequence and `LAMINAR_SEED`).
- `rg -n "getInput|waitKey"` over `src/` after Stage 4.1 should only hit backend runtime helpers and
  the platform adapter bindings, never `builtin-modules.ts`, `compatibility-*`, or `host-services.ts`.

## Risks

- **Suspension in hosted operations.** `getInput`/`waitKey` suspend in the evaluator and TS direct
  style. If hosted operations cannot suspend on a backend, `demo-io` is limited to backends where
  blocking is acceptable; record this rather than papering over it.
- **Test fallout.** The compatibility path is the implicit default for a large share of tests.
  Landing Stage 4 per family keeps each diff reviewable; resist batching.
- **Generated artifacts.** Committed `examples/*.lm.{ts,c,go}` will churn. Regenerate in the same
  commit as the example change.
- **Ordering with in-flight work.** The `platform-unions-04` worktree and the `wasm-backend` merge
  touch `src/runtime-imports.ts`, `builtin-modules.ts` and backend lowering; rebase before Stage 4.

## Out of scope

- New language features, new effects, or redesigning the effect names.
- A production-quality stdin/file platform (`demo-io` is explicitly a demo).
- Wasm support for input, files or sockets.
