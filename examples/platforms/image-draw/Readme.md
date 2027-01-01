# `imageDraw` platform (platforms phase 5, stages 4–6)

One application-supplied `Config` drives command-line parsing, checked validation and
deterministic drawing on C/native and Go/native. The platform's `Cli` and `Driver` walk the
generated schema, so application source contains no parser, no validation and no host ABI
knowledge. The browser adapter (`ts-browser`) draws into a page canvas from the same
application; see [Browser products](#browser-products).

## Contract

```text
platform "local:image-draw"
requires {
    type Config derives schema
    main :: (Config, mut ~Canvas) ={!Canvas.Draw}> ()
}
exposes [Canvas, Rgb]
```

An application supplies `Config` (`import ./Settings as Config`) and `main`. `main` receives the
decoded configuration and a **borrow** of the platform's canvas. It must handle
`Canvas.BoundsError`; the contract's signature deliberately omits it, so an application that lets
it escape fails checking.

`Canvas` is a platform-owned linear resource:

```text
type resource Canvas

impl Canvas {
    effect Draw
    alias BoundsError = [OutOfBounds({x: Int, y: Int})]

    hosted create   :: (Int, Int) => mut Canvas
    hosted putPixel :: (mut ~Canvas, Int, Int, Rgb) ={BoundsError, !Draw}> ()
    hosted present  :: (mut ~Canvas) ={!Draw}> ()
    hosted release  :: (mut Canvas) => ()
}
```

`Rgb` is a transparent record (`r`, `g`, `b`, `a`: `U8`) that also publishes a schema, so a
`Config` may contain colors directly.

The driver (not application code) creates the canvas, calls `main` with a borrow, presents the
result and releases the resource exactly once:

```text
runEntry :: ((t, mut ~Canvas) ={!Canvas.Draw}> (), t) => Int
```

`Cli` tokenizes flags into the portable `Schema.Input` algebra (records are ordered
`Schema.InputField` lists) and calls the same `Schema.decode` / `Schema.decodeBytes` decoder a browser
host uses. It never names an application field.

## Native host entries

`entry.lm` is appended to the application root by the linker and exposes two wrappers:

- `platformRunArgs(tokens: String) -> Int` — `tokens` is `argv[1..]` joined with NUL bytes. A NUL
  cannot occur inside a POSIX or Go argument, so nothing is lost.
- `platformRunInput(bytes: Vector(U8)) -> Int` — the canonical, versioned `Input` byte encoding
  (`schemaTransportVersion` 3), for hosts that validate a POJO first. Stage 4's native hosts use
  the argv entry; the browser hosts use the byte entry.

Both entries end at the checked decoder; the JavaScript validator is only an early, agreeing
check for form feedback. The external schema type is named `ConfigInput`.

## Flags

Every flag is `--key value`; a bare `--key` is a `missing-value` error.

| Shape                  | Spelling                                          | Example                     |
| ---------------------- | ------------------------------------------------- | --------------------------- |
| `U8`/`U32`/`Int`/`U64` | canonical base-10 text                            | `--width 20`                |
| `Bool`                 | `true` or `false`                                 | `--border false`            |
| `String`               | the raw value                                     | `--title demo`              |
| enum                   | a case name                                       | `--mode Stripes`            |
| `Option(t)`            | omit the flag for `None`, otherwise spell `t`     | `--accent 250,10,20,255`    |
| record                 | comma-separated field values in declaration order | `--background 16,32,48,255` |

Missing fields use their declared defaults; a missing required field is a `missing` error.
Duplicate and unknown keys are reported by the decoder (`duplicate:key`, `unknown:key`). Nested
records report field-qualified paths (for example `integer-range:background.b`). The error text
is `code:path` entries joined with `|`.

## Output policy

The platform owns a fixed **32 x 24** canvas of row-major `R,G,B,A` pixels with straight
(non-premultiplied) alpha; zero-initialized pixels are transparent black.

- `LAMINAR_IMAGE_OUTPUT` names a file to write: a **deterministic PNG** (8-bit RGBA, filter-0
  rows, uncompressed "stored" deflate blocks, so neither host needs a compression library). The
  C and Go hosts emit byte-identical files, so conformance compares one SHA-256 hash per
  configuration, never screenshots.
- Without the variable, the image goes to the terminal as base64 (iTerm2 inline protocol).

## Canvas lifetime and exit codes

- The driver creates, presents and releases one canvas on the single synchronous entry path.
- `main` sees only a call-scoped borrow; it cannot store, return or export a canvas handle.
- Both native hosts verify that every created canvas was released (exit 71 if not).

| Exit | Meaning                                      |
| ---- | -------------------------------------------- |
| 0    | configuration accepted, image presented      |
| 2    | configuration rejected; diagnostic on stderr |
| 70   | fatal boundary/lifecycle or host failure     |
| 71   | host detected an unreleased canvas           |

The C host is exercised under AddressSanitizer/UndefinedBehaviorSanitizer in
`test/platforms/phase5-native.test.ts`; a caught `OutOfBounds` still releases once, and a rejected
configuration allocates no canvas.

## Adapters

| Adapter                       | Profile      | Product         | ABI |
| ----------------------------- | ------------ | --------------- | --- |
| `local:image-draw/c-native`   | `c-native`   | executable      | 2   |
| `local:image-draw/go-native`  | `go-native`  | executable      | 2   |
| `local:image-draw/ts-browser` | `ts-browser` | embedded module | 3   |

The native adapters use ABI 2, which carries the resource handles as wire values.
`ts-browser` uses ABI 3: it declares no operations module, and its `host/ts-browser/host.ts` binds
the shared `host/ts-browser/operations.ts` through the generated `createHostOperations`.
`platform.json` declares the complete module inventory, the two entry wrappers, the linker
imports, and all three adapters (their host files are the defaults). The linker-injected `Driver`
import is package-private; only `Canvas` and
`Rgb` are part of the documented application surface.

A complete application fixture (transparent `Settings` with a record, enum, option, scalar/bool
string defaults and an `Option(Rgb)`) lives in
[`test/platforms/phase5-native.test.ts`](../../../test/platforms/phase5-native.test.ts). It draws a
deterministic panel, handles an out-of-range panel by painting a fallback pixel, and is run
against ordinary and optimized C and Go builds with identical pixel hashes.

## Browser products

`laminar build app.lm --target ts-browser -o out/` produces an embedded module a page imports.
It is never run by `laminar run` (the platform product is `embedded`); tests import it headlessly
and compare raw RGBA buffers against the native executables.

| Product      | Entry                           | Contents                                                                          |
| ------------ | ------------------------------- | --------------------------------------------------------------------------------- |
| `ts-browser` | `dist/host/ts-browser/index.js` | the generated program, the host operations and the generated `ConfigInput` module |

It exposes this API:

```ts
formModel(): FormControl                    // controls from the schema descriptor + doc comments
validate(config: unknown)                   // the generated validator: { ok, value | errors }
draw(target: CanvasTarget, config: unknown) // DrawResult
// CanvasTarget = { width, height, put(x, y, [r, g, b, a]) }
```

The module also exports `canvasTargetFor(HTMLCanvasElement)`; DOM mounting is
type-checked but is not part of the test gate.

`draw` validates the plain object with the generated runtime, encodes the canonical
`schemaTransportVersion` 3 bytes and enters `platformRunInput`; the Laminar decoder remains the only
constructor of `Config`. A `DrawResult` is `{ ok: true }`, `{ kind: 'invalid', errors }` (code and
path match the native CLI), `{ kind: 'rejected' }` or `{ kind: 'fatal' }`. A target smaller than
the fixed 32 x 24 frame is a fatal result.

### Repeated entry

Browser products declare `entryPolicy: 'repeatable'`: a completed entry returns the instance to
`Ready` so the same module serves many draws; a declared error never poisons it, and a fatal outcome
still does (the TypeScript host reclaims canvases). Native and Node products keep `single`.

### Toolchains

`ts-browser` builds with the pinned TypeScript compiler (DOM lib, ES modules). The `ts-browser`
form builder (`host/ts-browser/form.ts`, also used by the playground) walks the same descriptor.

## Conformance corpus

[`test/platforms/image-draw-corpus.ts`](../../../test/platforms/image-draw-corpus.ts) is the single
table every adapter consumes: valid configurations (a POJO for browsers, the equivalent command line
for native) with the expected PNG hash and the expected 32 x 24 RGBA hash, invalid inputs with the
expected `code:path`, and the out-of-bounds case. Text and JSON are different front ends over one
decoder, so the codes agree except where a front end owns the failure (`canonical-integer` for text,
`type` for JSON); the table records each side.

- [`phase5-conformance.test.ts`](../../../test/platforms/phase5-conformance.test.ts) runs C and Go
  (ordinary and optimized) and `ts-browser` against it, checks strict/deferred contract acceptance
  for every adapter, repeated draws with a failure and a bounds error on one browser instance, and that browser pixels equal decoded native pixels.
- [`phase5-cache.test.ts`](../../../test/platforms/phase5-cache.test.ts) checks, without a foreign
  toolchain, that a field addition, description change, default change and wire-conversion body
  change regenerate the schema artifact/program and change the build key, that a host source edit
  changes the key while Laminar output does not, and that the transport/encoding versions are part of
  the `platform-schema` fingerprint.

## Platform authors

- **Resources**: declare `type resource Name` in a platform module; hosted operations take
  `mut Name` (owned) or `~Name` (borrowed for the call) only at the top level. Requires ABI 2.
- **Transport**: `platformRunInput` receives the canonical `schemaTransportVersion` 3 byte encoding
  (tags for Bool/String/Integer/Float/Record/Enum/None/Some; 1 MiB and depth-64 limits);
  `Schema.decodeBytes` parses it and calls the same typed decoder.
- **Entry policy**: browser profiles are `repeatable`; native and Node are `single`.

## Browser playground

`host/browser/` holds the playground glue (see the
[platform author guide](../../../docs/platform-author-guide.md#browser-playground-support)), separate
from the built `host/ts-browser` product: `host.ts` (worker-safe: `Canvas.create` handle table,
`putPixel`, one 32x24 RGBA `pixels` event per `present`, `release`, `Driver.report`, and an
`entryCall` that hands the view's canonical bytes to `platformRunInput`), `state.ts` (pixels,
reports, exit status) and `view.tsx` (a form built from the `Config` schema descriptor
carried in the document summary, per-field `code:path` errors from the generated `encodeInput`, the
Run button and the canvas). The operations that `host.ts` binds are the pure `host/ts-browser/operations.ts`, and the form builder is `host/ts-browser/form.ts`; the standalone product compiles both, so the playground and the product share one copy of each. Engines are `reference` and `ts`; a configuration is encoded on the main
thread and rejected values never start a run. The runnable application is
`examples/platforms/image-draw-panel/panel.lm` (an application needs its own package root).
