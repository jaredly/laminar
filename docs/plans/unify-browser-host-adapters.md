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

### Phase 1 — Catalog hosted operations (simple) (done)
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

## Appendix A — Hosted operation catalog (Phase 1)

Sources: `examples/platforms/{demo-io,text-game,image-draw,portable-cli}/host/browser/host.ts`,
the Laminar declarations in each package's `.lm` files, and the `ts-node` / `ts-browser` adapter
symbols in each `platform.json`. `F` is the `foreign` hook; `H` is the `hostOperations` entry.

How the two forms are bound (for context on the table):

- `foreign` is keyed by the canonical definition id (`hostedDefinitions`, `src/browser-platform.ts:112`),
  looked up as `definitions.get(name)!`, so an operation missing from the program yields an `undefined` key.
- `hostOperations` is keyed by the adapter symbol. `playgroundHosted` (`web/platform.ts:41-44`)
  maps each definition name to `project.adapter.operations[name]`. The symbol is the `ts-node`
  (or `ts-browser`) entry in `platform.json`, not the Laminar name.
- The reference evaluator's `ForeignOperation` must be a generator (`src/eval-typed.ts:148`), so every
  `F` hook is a `function*`, even when it never yields.

### demo-io (8 operations)

| Operation (Laminar sig) | Symbol (H) | Argument unwrap | Result wrap | Error protocol | Generator use |
|---|---|---|---|---|---|
| `Console.print` `(String) ={Error, !Stdout}> ()` | `print` | F: `String(args[0])`; no lens unwrap needed (value arg). H: plain string. | F: `null`. H: `null`. | F: `stdout` throw caught, returned as `ioError` → `IoError{message, operation:'print', resource:'stdout'}` (Raised). H: **no catch**; a stdout throw escapes as a raw JS `Error`, not `IoError`. | F: `function*` shell, no yield. H: plain function. |
| `Console.write` `(String) ={Error, !Stdout}> ()` | `write` | Same as `print`. | Same as `print`. | Same mismatch as `print` (F catches to `IoError` 'write'; H does not). | Same as `print`. |
| `Console.getInput` `(String) ={Error, ![Stdin, Stdout]}> String` | `getInput` | F: `String(args[0])`. H: plain string. | Both return the reply string. | F: stdout throw → `IoError` 'getInput'/'stdout'; non-string reply → `IoError(replyError(reply),'getInput','stdin')` as Raised. H: stdout unguarded; non-string reply → `throw LaminarThrow(IoError)`. | **Yes, both.** F: `yield suspend?.('input',{prompt}) ?? {op:'input'}`. H: `*getInput` generator, same yield. |
| `Console.waitKey` `(Int) ={Error, ![Stdin, Stdout]}> String` | `waitKey` | F: `Number(args[0] as bigint)`. H: `Number(timeout)`. | Reply string. | F: non-string reply → `IoError` 'waitKey'/'stdin' as Raised. H: `throw LaminarThrow(IoError)`. | **Yes, both.** F: `yield suspend?.('key',{milliseconds}) ?? {op:'key',milliseconds}`. H: `*waitKey`, same. |
| `File.readBytes` `(String) ={Console.Error, !Read}> Vector(U8)` | `readBytes` | F: `String(args[0])`. H: `String` path. | F: `{kind:'vector', items: WordValue{type:'U8'}[]}`. H: `new Vector(Array.from(bytes))` (plain numbers). | F: missing file → `ioError('No such file…','readBytes',path)` as Raised. H: `throw LaminarThrow(IoError)` with the same fields. | F: `function*` shell, no yield. H: plain. |
| `File.writeFile` `(String, Vector(Int)) ={Console.Error, Error, !Write}> ()` | `writeFile` | F: `items(data(args[1]))`, a lens-aware unwrap, then bigint elements. H: accepts `Vector<number>` or `readonly number[]` and reads `.items` when given a `Vector`. | `null` both. | F: any element outside 0..255 → `foreignError('InvalidByte',{index: BigInt, value: bigint})` (Raised). H: `Number.isInteger` and range check → `throw LaminarThrow(InvalidByte,{index, value})` with `number` fields. Field types differ (bigint vs number). | F: no yield. H: plain. |
| `File.writeBytes` `(String, Vector(U8)) ={Console.Error, !Write}> ()` | `writeBytes` | F: `items(data(args[1]))`, then `Number((WordValue).value)`. H: `Uint8Array.from(bytes.items, Number)`. | `null` both. | **No validation on either side**. The `U8` type is trusted. | F: no yield. H: plain. |
| `Random.below` `(Int) ={Error, !Draw}> Int` | `below` | F: `args[0] as bigint`. H: plain `number`. | F: `BigInt(below(...))`. H: plain `number`. | F: out-of-range → **returned** `Raised` `InvalidRandomBound` via `construct`. H: `throw LaminarThrow(InvalidRandomBound, [bound])`. The F check is `typeof bigint`; the H check is `Number.isInteger`. | F: no yield. H: plain. |

Shared: both sides use the same `randomSource` xorshift32 and the same `FileStore` (`files.read`/`files.write`).
`write` also emits a `file` event (in `browserHost.createHost`), so a file write is observable.

### text-game (2 operations)

| Operation (Laminar sig) | Symbol (H) | Argument unwrap | Result wrap | Error protocol | Generator use |
|---|---|---|---|---|---|
| `Screen.show` `(String) ={!Output}> ()` | `show` | F: `String(args[0])`. H: `String(text)`. | `null` both. | F: `show` throw caught → `IoError` 'show'/'output' as Raised. H: **no catch**; a throw escapes as a raw JS `Error`. The declaration has no `Error` set, so F's `IoError` is itself undeclared. | F: `function*` shell, no yield. H: plain. |
| `Input.wait` `(U32) ={Error, !Read}> List(String)` (declared `Error = [Closed]`) | `wait` | F: `fpsArgument` = `(args[0] as WordValue).value`, then `frameMilliseconds`. No lens path. H: `Number(fps)`, then `frameMilliseconds`. | F: `list(keys)`, the reference list. H: `runtimeKeyList(keys)`, the tagged `{tag:'nil'|'cons', items}` list. | Bad reply → F: `IoError` 'wait'/'input' as Raised. H: `throw LaminarThrow(IoError)`. **Neither side raises the declared `Closed`**, and `IoError` is not in the declared set. | **Yes, both.** F: yields a hand-built `{op:'platform', kind:'frame', payload:{milliseconds}}`. H: `*wait` yields `suspend('frame',{milliseconds})`, which builds the same shape (`web/repl.worker.ts:105`). |

### image-draw (5 operations)

Handles are `U32`. The reference side returns a `WordValue`. The compiled side is a bare `bigint`.
`Rgb` arrives as `{items:[record]}`. On the reference side the record is an array named by `fieldNames`;
on the compiled side it is a plain `{r,g,b,a}` object. `rgbOf` accepts both.

| Operation (Laminar sig) | Symbol (H) | Argument unwrap | Result wrap | Error protocol | Generator use |
|---|---|---|---|---|---|
| `Canvas.create` `(Int, Int) => mut Canvas` | `create` | F: `integerOf` (lens → focus; number, bigint, or Word). H: `numberValue` (number, bigint, or Word). | F: `WordValue{type:'U32', value: handle}`. H: plain `bigint` handle. | Bad dimensions → `fatal` (plain `Error`) on both sides. Not checked. | F: `function*` shell, no yield. H: plain. |
| `Canvas.putPixel` `(~Canvas, Int, Int, Rgb) ={BoundsError, !Draw}> ()` | `putPixel` | F: `handleOf(args[0])` (lens focus; bigint, number, or Word), `integerOf` for x and y, `rgbOf(focus(args[3]))`. H: `handleOf(handle)`, `numberValue` for x and y, `rgbOf(rgb)`. | `null` both. | Out of bounds → F: `foreignError('OutOfBounds',{x: BigInt, y: BigInt})` (Raised). H: `throw LaminarThrow(OutOfBounds,[{x,y}])` with `number` fields. Unknown handle → `fatal` on both. | F: `function*` shell, no yield. H: plain. |
| `Canvas.present` `(~Canvas) ={!Draw}> ()` | `present` | F: `handleOf(args[0])`, which unwraps the lens. H: `handleOf(handle)`. | `null`, and `emit({kind:'pixels', width, height, rgba})` on both. | Unknown handle → `fatal`. | F: `function*` shell, no yield. H: plain. |
| `Canvas.release` `(mut Canvas) => ()` | `release` | F: `handleOf(args[0])`. H: `handleOf(handle)`. | `null`; increments `store.released` on both. | Unknown handle → `fatal` on both. | F: `function*` shell, no yield. H: plain. |
| `Driver.report` `(String) => ()` | `report` | F: `String(args[0])`. H: `String(text)`. | `null` and `emit({kind:'report', text})` on both. | None. | F: `function*` shell. H: plain. |

Note: `image-draw` has no generator delegation, and its checked error (`OutOfBounds`) is the only one
it raises. Everything else is a plain `Error` through `fatal`.

### portable-cli (1 operation)

| Operation (Laminar sig) | Symbol (H) | Argument unwrap | Result wrap | Error protocol | Generator use |
|---|---|---|---|---|---|
| `Console.line` `(String) ={OutputError, !Stdout}> ()` (declared `OutputError = [OutputFailed]`) | `line` | F: `String(args[0])`. H: plain `text`. | `null` both. | F: registered **only if** `definitions.get('Console.line')` exists. A stdout throw → `foreignError('OutputFailed', {})` (Raised). H: **no catch**; a stdout throw escapes as a raw JS `Error`, not `OutputFailed`. | F: `function*` shell, no yield. H: plain. |

### Cross-cutting findings

1. **Argument unwrap.** The reference side must unwrap lenses (`data`/`focus`) and read WordValues
   (`.value`) for U8, U32 and handles. The compiled side gets plain values, but image-draw and demo-io
   `writeFile` also accept Word/Vector shapes. Three helpers, `data`, `focus` and `fpsArgument`, do this
   per file and duplicate logic.
2. **Result wrap.** Every result differs by engine: `WordValue` (F) vs bigint/number (H) for
   handles and `Int`; `{kind:'vector'}` vs `Vector` for bytes; reference list vs tagged runtime list
   (`text-game`). This is what Phase 2's value mapping must settle.
3. **Error protocol.** Checked errors are `Raised` on F and `LaminarThrow` on H, with bigint vs number
   field values. Unchecked failures are plain `Error`. Four operations (`Console.print`, `Console.write`,
   `Screen.show`, `Console.line`) convert stdout/output throws to a typed error on F, but let them escape
   as raw `Error` on H.
4. **Generator use.** F needs a `function*` shell on all 16 operations, even the synchronous ones. Only
   `Console.getInput`, `Console.waitKey` and `Input.wait` yield, and H uses a generator for exactly those three.
   The yielded request shape is the same on both sides, via `suspend` or a hand-built
   `{op:'platform', kind, payload}`.
5. **Declared-vs-raised mismatches to resolve in Phase 2 or Phase 5:** `Input.wait` raises `IoError`
   on both sides, but its declared error set is `[Closed]`, and `Closed` is never raised. `Screen.show`
   raises `IoError` on F, but its declaration has no error set. `Console.line` raises the declared
   `OutputFailed` on F only; H never raises it.
