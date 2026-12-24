# Plan: `laminar dev`, a browser dev server with hot reload

```sh
laminar dev examples/platforms/tea-ui/apps/counter/main.lm
#   http://127.0.0.1:5180/
#   edit view   -> the page repaints and the count stays
#   edit Model  -> the page reloads and the count is restored from a snapshot
#   type error  -> an overlay; the running program is untouched
```

The command compiles an application for `ts-browser`, serves the result as native ES modules, watches
the sources, and tells the page about each new build over a WebSocket.

This is separate from the hot reload that exists ([docs/hot-reload.md](../hot-reload.md)). That one
drives a running program through a `HotSession`, in the CLI or a playground worker. Here the browser
page is an ordinary product: a real DOM host calls the program's exports.

## What exists, and what is missing

`laminar build --target ts-browser` already emits browser ES modules: the generated program plus the
platform's own host TypeScript, compiled by `tsc`. Missing are a page to open, a server, a watcher that
sees imported modules, and a way to replace code under a live host.

## The main decision: swap whole builds behind the exports

The existing TypeScript hot mode routes every call through a definition table, because code may be
suspended halfway through a function when a swap arrives. A browser product has no such frames. Its
exports are synchronous, and the WebSocket message that starts a swap is a separate task, so between
entries nothing of the program is on the stack. **All live state is values the host holds** (in tea-ui,
a `Model` and the `Msg`s in the view).

So each build is a *generation*: a complete copy of the program. The module the host imports is a small
stable *facade* whose exports forward to the newest generation. A swap imports the next generation and
moves one pointer. Internal calls stay direct, there is no definition table and no hot emission mode,
and the browser runs the code `build` emits apart from how it gets its runtime (below).

A closure the host still holds from an older generation keeps running that generation's code. That is
sound, and it goes away when the program next produces a new value.

### Prototype

I tried this in-process with tea-ui's counter before writing the plan. Generation 1 ran to
`count: 2`; generation 2 changed `view`, changed `Double`, and added a new top-level function. Given
generation 1's model and message objects it returned `COUNT: 6`, and generation 3 accepted
generation 2's model in turn. No emitter change was needed for that experiment, only a shared runtime.

### When a swap is allowed

A swap is safe when every value the host can hold means the same thing to the new code. Each generation
therefore carries a **swap key**. The page swaps when the keys are equal and reloads otherwise. The key
hashes:

- the boundary's `abiFingerprint` (exports, hosted operations, transparent types);
- the full declared layout of every nominal type reachable from an export or operation signature,
  **including opaque types** and types inside function types and error payloads;
- whether the program was emitted in suspending mode, which changes how a held closure is called;
- the text of the generated files a host imports (`bindings`, `schema/*`, `host-adapter`, `errors`);
- everything that is not Laminar code (host files, page, manifest). A swap does not replace these, so a
  page that is behind an edit of them must reload, even if it missed the message that said so.

Private helpers can change signature, appear or disappear freely. This is more permissive than the
playground's TypeScript engine, where any changed or removed definition asks for a restart.

Neither existing fingerprint can be the key alone; I tested both:

- A definition's scheme fingerprint names a nominal type without its fields, so adding a field to
  `Model` changes no definition's fingerprint.
- `abiFingerprint` sees that field, but records only the name of an opaque type. Adding a field to an
  opaque `State` in `retained-values` leaves it unchanged.

## Other design decisions

- **Our own server, not a Vite plugin.** `Bun.serve` provides HTTP and WebSockets, and the CLI already
  runs on Bun, so this adds no dependency. Host modules in a product cannot import npm packages, so
  Vite's dependency handling would buy nothing yet. The compile session does not know about HTTP, so a
  Vite plugin could wrap it later.
- **Unbundled modules, types stripped by `Bun.Transpiler`.** URLs mirror the product's `dist/` tree, so
  the relative imports authors write today work. `tsc` runs beside the loop to check host code and never
  delays a reload.
- **One shared runtime.** Today each `program.ts` inlines the runtime. Generations must share both the
  module (`Vector` and `LaminarThrow` are compared by class) and the `createRuntime()` instance (it
  records ownership of closures in a `WeakMap`).
- **Strict type errors.** `run` and `build` defer type errors; `dev` does not. A bad edit shows the
  overlay and leaves the last good generation running, which is more useful than swapping in code that
  traps.
- **Only Laminar code is swapped.** Editing host TypeScript, the page or `platform.json` reloads the page.
- **ABI 3 gets swaps, everything else reloads.** Only ABI 3 has a `createProgram` instance to put a
  facade on. `laminar:default` runs to completion, so rerunning it is the right behaviour anyway.
- **Hosts opt in through an exported `hot`.** The generated program module exports `hot`, which is
  `undefined` in a product. It is an ordinary typed export rather than `import.meta.hot`, so hosts
  type-check without ambient declarations and a build has no dev-only branch in the compiler.
- **Local only.** The server binds `127.0.0.1` and rejects requests whose `Host`, and sockets whose
  `Origin`, is not its own (otherwise any website could read the source through the socket). It serves
  from an in-memory table of known paths, never by mapping a URL to disk.

## Shape

```
 sources --> watcher --> DevSession.rebuild() --> Build { generation, swapKey, files } | diagnostics
                                                       |
                         DevServer: HTTP table --------+---- WebSocket
                                                       |
 page:  index.html -> host/*.js -> program.js (facade) -> gen/<n>.js
                      /@laminar/client.js ----^         -> runtime.js (shared)
```

| URL | Content |
| --- | --- |
| `/` | redirect to the page, so its relative imports resolve |
| `/<host module>/*.js` | the platform's host TypeScript, stripped |
| `/laminar_generated/program.js` | the facade: `createProgram`, `hot`, and the runtime's re-exports |
| `/laminar_generated/{bindings,errors,host-adapter,schema/*}.js` | generated, stripped |
| `/laminar_generated/dev-session.js` | the page's session, naming the generation it starts with |
| `/@laminar/gen/<n>.js` | generation `n`; the last eight are kept |
| `/@laminar/client.js` | socket, swap or reload, overlay; injected into the page |

Server messages. Nothing is sent by the page beyond opening the socket.

```ts
type DevMessage =
    // No swap key: a program that only reloads.
    | { kind: 'hello' | 'update'; server: string; generation: number; swapKey?: string }
    | { kind: 'reload'; reason: string }
    | { kind: 'error'; diagnostics: string };
```

The facade knows the generation and server id it was served with, so `hello` also covers an edit made
while the page was loading, a dropped connection, and a restarted server (a different id reloads). A
page may skip generations, because each is complete.

What a host sees:

```ts
export const hot: LmHot | undefined;
interface LmHot {
    /** Called after a swap. Returns a function that unsubscribes. */
    onSwap(listener: () => void): () => void;
    /** Called just before a reload; the text is `restored` on the next page. */
    preserve(save: () => string | undefined): void;
    readonly restored: string | undefined;
}
```

A host that ignores `hot` still gets new code on its next call into the program. If a listener or a
generation's import throws, the client reloads.

## Expected latency

Measured on the tea-ui counter in a cloud container (Bun 1.4.5), warm, in one process:

| Step | Time |
| --- | ---: |
| check, reusing the item cache | 160 to 190 ms |
| lower and print the program, strip types | 315 to 340 ms |
| `emitProject` today, for comparison | 660 to 780 ms |
| `tsc` over the host and generated tree | about 200 ms |

`emitProject` also computes the build-cache fingerprint of the whole program, which `dev` does not need;
the session calls the source emitter directly. Target: **under 600 ms from save to swap** on that
machine. Printing is the largest part and is whole-program (`src/emit-cache.ts` explains why). Making it
incremental is out of scope.

## Phases

After phase 3 the command is useful as a live-reload server. Phases 4 to 6 add state-preserving swaps.

### 1. A page in the browser product (simple) — done

- Add an optional `page` to the `ts-browser` assembly declaration (`src/boundary/assemble/manifest.ts`):
  an HTML file inside `module`. Reject it on every other profile.
- Stage it, and have `build` copy it into `dist/` beside the compiled entry and record it in the
  artifact, so `build` output can be opened from any static server.
- Give `laminar:default` a small page that shows its output, in `src/default-platform-hosts.ts`.
- Document the field in the platform author guide.
- Tests: manifest validation, the staged path, the page in the artifact inventory.

### 2. The compile session (complex) — done

`src/dev/session.ts`: no HTTP and no browser. `rebuild()` returns the files to serve, or rendered
diagnostics, and keeps the last good build.

- Reuse `prepareProject` and one `CompileSession` across rebuilds, with `typeErrors: 'strict'`. Go
  through the CLI's existing lockfile path so locked packages work.
- Record every file a build read: the entry, imported modules (wrap the `ModuleHost`), platform modules,
  contract, manifest, link source, host tree and page. Record *failed* imports too, so creating the
  missing file triggers a rebuild. A failed build must not shrink the watched set.
- Watch parent directories rather than files, since editors save by renaming. Debounce, then compare
  contents before rebuilding. Coalesce edits made during a build into one more build.
- Never treat `laminar_generated/` as an input, or the in-source mirror would retrigger the watcher.
- Classify each result: Laminar only, or anything else (host, page, manifest).
- Tests against a temporary copy of tea-ui: editing the entry, a dependency and a platform module; a
  broken edit then a fix; a missing import then its creation; an atomic rename; a burst of edits.

### 3. Server, client and command (simple) — done

- `src/dev/server.ts`: the URL table over `Bun.serve`, the socket, and the `Host`/`Origin` checks.
- `src/dev/client.ts`: connect, reconnect, reload, and show diagnostics as text (never as HTML).
- `laminar dev <file> [--port <n>] [--adapter <id>] [--page <file>]`. `--page` replaces the platform's
  page and is served at the same URL. With neither, fail and say how to supply one. If the default port is
  taken use the next; if an explicit one is, fail.
- Add `examples/platforms/tea-ui/platform/host/ts-browser/index.html`, which calls `mount`.
- In this phase every successful rebuild sends `reload`.
- Tests: the served module graph, a cross-origin socket refused, an unknown path refused, and one
  Chromium test (`test/browser/chromium.ts`): open the counter, click, edit, see the new text.

### 4. The swap key (complex) — done

- `src/dev/swap-key.ts`: a pure function of a `ValidatedBoundary` and its generated files, as defined
  above. Walk nominal types through the program's constructor imports (`nominalCase` in
  `src/typed-ir/typed-ir.ts`), and handle recursion.
- An unknown or unhandled type shape must throw rather than be left out of the key.
- Tests, each as "same key" or "different key":
  - same: a changed body, a changed private signature, a new or removed helper, a reordered file, a
    changed nominal type that no signature reaches;
  - different: a field added to `Model`, to a type nested in `Model`, to an opaque type, to a type
    reached only through a function type, to an error payload; a changed export or hosted operation;
    a program that starts using tasks.

### 5. Generations and the facade (complex) — done

- Emitter: a reference-interface option that makes `createProgram` accept a runtime instead of creating
  one, and imports the runtime module instead of inlining it. Extend `reference` in
  `src/backends/ts/lower/module.ts`; the text of ordinary builds must not change for this.
- Emit `hot` as `undefined` in ordinary ABI 3 programs, declare `LmHot` in the generated bindings, bump
  the generator version and update the golden snapshots.
- The dev facade, printed as typed TypeScript so host code checks against it: `createProgram` creates
  the shared runtime, instantiates the current generation, and returns an object whose exports forward
  to the current one. Hosts may keep several instances or create one per call (image-draw does), so
  track live ones weakly and instantiate the new generation for each on a swap. Do all of them before
  switching any, so a failure leaves the page consistent until it reloads.
- Client: on `update`, compare keys, then import and swap or reload. Drop a generation that finishes
  importing after a newer one.
- Tests without a browser: the prototype above; two instances; a held closure from an old generation;
  hosted operations still bound; an old `Vector` and an old `LaminarThrow` recognised by new code; a
  generation that fails to instantiate.

### 6. tea-ui repaints on a swap (simple) — done

- Add an entry `platformView(model): Step`, which renders the model it is given. Without it the host
  could only show a new `view` after the next message.
- `mount` calls it from `hot?.onSwap` and repaints. Keep the ts-node adapter's entries in step, and
  update the corpus and the Readme (which now says no browser is claimed).
- Chromium test: click to 2, edit `view`, see the new text with the count still 2, and no page load.

### 7. State across a reload (simple) — done

- `preserve` and `restored`, held in `sessionStorage` under the application's path and read once. A
  `save` that throws is logged and the reload goes ahead.
- tea-ui saves with `platformSave` and starts with `platformLoad`, falling back to `platformStart` on
  status 1. Derived schemas already give a new field its default, so adding `extra: Int = 5` to `Model`
  keeps the count.
- Chromium tests: a defaulted field keeps the state; a retyped field starts fresh without an error.

### 8. Host type checking and editor support (simple) — done

- After a build in which host files or generated declarations changed, run the pinned `tsc` with
  `noEmit` and `isolatedModules` (types are stripped one file at a time) over the host, facade and
  bindings. Show errors in the terminal and the overlay without blocking the page. Drop results for a
  superseded build.
- Mirror generated files into the platform's `laminar_generated/`, as `build` does, but with the facade
  as `program.ts`, so editors resolve the imports without a second emission.

### 9. Documentation and CI (simple) — done

- `docs/hot-reload.md` has a section on `laminar dev` and new rows in its support table.
  `docs/platform-author-guide.md` has "Hot swap under `laminar dev`" (`hot`, with tea-ui's `mount`),
  and its `page` paragraph links to it. The usage text, `Readme.md`, one line of `CLAUDE.md`, a
  `src/dev/` entry in `docs/architecture.md` and the backend feature matrix name the command.
- CI: `test/dev/browser.test.ts` runs in the `direct-wasm-browser` job with `LAMINAR_REQUIRE_BROWSER=1`.
  The regression lane (`test:reference`) runs the rest of `test/dev/` and leaves the browser file out:
  `test/run-tier.ts` ignores it for a run with no path or filter, since Bun's ignore also drops a file
  that is named. The tea-ui comment in `backend.yml` now says that `mount` runs in Chromium.
- Timings: `bun run bench:dev-server` (`scripts/measure-dev-server.ts`). It copies tea-ui to a temporary
  directory, starts the server for `counter`, `form` and `todo`, and opens each in headless Chromium. Each
  application gets seven `view` edits, and the first is dropped, so six swaps per application. A save is
  timed from the write to the first paint of the new text, in the page. The build time is the `in N ms` the
  server logs. Run on a 4-core cloud container with nothing else running; Bun 1.4.5, Chromium from
  `/opt/pw-browsers`.

| Run | Application | Save to swap, median (max) | Build, median (max) |
| --- | --- | ---: | ---: |
| 1 | counter | 472 ms (497) | 405 ms (430) |
| 1 | form | 647 ms (863) | 574 ms (793) |
| 1 | todo | 572 ms (630) | 498 ms (555) |
| 1 | all 18 swaps | **572 ms (863)** | 498 ms (793) |
| 2 | counter | 489 ms (546) | 428 ms (478) |
| 2 | form | 715 ms (830) | 644 ms (748) |
| 2 | todo | 622 ms (747) | 545 ms (669) |
| 2 | all 18 swaps | **622 ms (830)** | 545 ms (748) |

The target of under 600 ms is **missed**. Run 1 has 7 of 18 swaps at or over 600 ms, and run 2 has 9
of 18. The build is most of the time: its median is 498 and 545 ms, and the rest of the save-to-swap
median is about 75 ms, which covers the watcher's 40 ms debounce, the swap and the paint. Nothing was
tuned for these numbers.

## Out of scope

- Hot swapping host TypeScript or CSS, npm imports in hosts, bundling and minification.
- Source maps. Traps keep their Laminar positions; browser stack traces show generated code.
- `wasm-direct-browser`. The session and server should suit it later as a reload-only target.
- A REPL against the page. The server could compile a cell and send it as another module.

## Related bug

The missing-fields problem above also affects both existing hot engines. With `type P := {a: Int}`
changed to `{a: String, b: Int}` while a call holding a `P` was live, `checkSwap` reported no
disagreement in either engine, and the reference engine then failed with `Projection into missing tuple
storage`. The layout walk from phase 4 is the natural fix, but this plan does not depend on it.
