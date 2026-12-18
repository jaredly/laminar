# Unify browser host adapters

The browser platform glue (a platform package's `host/browser/host.ts`) currently requires a platform
to write **two** implementations of each hosted operation: a set of reference-evaluator hooks
(`ForeignOperation`s) and a record of compiled-TypeScript host operations. The two implementations
duplicate the logic, but live in different dialects. The goal is that going forward, adding browser
host support to a new platform means writing only one implementation.

## Current state

- The host contract exposes two parallel surfaces: `BrowserPlatformRun` carries
  `foreign?: ReadonlyMap<string, ForeignOperation>` and `hostOperations?: Record<string, (...args: any[]) => unknown>`
  (src/browser-platform.ts:49-53). The platform author guide documents the division:
  `foreign` is the reference evaluator's hooks; `hostOperations` is the compiled TypeScript backend's
  operations; the two engines pass different argument shapes — a `WordValue` or a lens on the
  reference evaluator, a plain number or object in the compiled runtime — so normalize both
  (docs/platform-author-guide.md:1305-1312).
- Each existing platform duplicates per operation. demo-io: `demoIoForeign`
  (examples/platforms/demo-io/host/browser/host.ts:82) and `demoIoHostOperations`
  (:174), both wired in `browserHost.createHost` (:265-266). text-game: `textGameForeign`
  (examples/platforms/text-game/host/browser/host.ts:114) and `textGameHostOperations`
  (:146). image-draw: `imageDrawForeign` (:144) and `imageDrawHostOperations` (:195).
- The dialects differ in four ways:
  - **Argument shapes.** Foreign hooks take `Argument[]` (values may be lenses, `WordValue`s,
    bigints); host operations take plain JS (strings, numbers, `Vector`, `Uint8Array`).
  - **Result marshalling.** Foreign results are reference values (e.g. `File.readBytes` returns a
    vector of U8 `WordValue`s; `Random.below` returns a `BigInt`); host operations return plain JS
    (a `Vector<number>`, a number).
  - **Error protocol.** Foreign hooks return errors as `Raised` values (via `ioError`/
    `foreignError`/`construct`); host operations throw `LaminarThrow`.
  - **Generator requirement.** Every foreign hook must return a `Generator`, per the
    `ForeignOperation` type (src/eval-typed.ts:148-150), so even synchronous operations need a
    generator shell; the `getInput`/`waitKey` host operations are themselves generators.
- The engines are selected per run: the REPL worker dispatches `engine === 'ts'` to `startTs`
  (`compileTsJavaScript(..., hostOperations: hosted?.hostOperations)`,
  web/repl.worker.ts:323, :362), while the reference path uses
  `startTypedProgram(..., { foreign: state.host?.foreign })` (web/repl.worker.ts:336-340).

## Work

- Catalog every hosted operation across the existing platforms and the exact per-operation
  conversions between the dialects: argument unwrap, result wrap, error unwrap, and generator
  delegation for `getInput`/`waitKey`.

- The goal is that a new platform writes one implementation. Which format should be the source of
  truth? The options:
  - Option A: the current `ForeignOperation` format (`demoIoForeign`-style).
  - Option B: the current host-operations record (`demoIoHostOperations`-style).
  - Option C: a third thing that is easier adapted in both directions.

Also on the table: if there are any small changes we can make to either the reference evaluator or the typescript compiler to make what they expect be closer to the other, that's also worth exploring.
