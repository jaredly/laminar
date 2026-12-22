# Plan: Go and C adapters for the text-game platform

Status: implemented (2026-12-21)

## Goal

Add compiled **Go** (`go-native`) and **C** (`c-native`) executable adapters to
`examples/platforms/text-game`, so `local:text-game` applications (including `apps/snake-game.lm`)
run with `--target go` and `--target native` beside the existing reference and `ts-node` engines.

The contract (`platform.lm`, `entry.lm`, `Screen.lm`, `Input.lm`, `Random.lm`) does not change in
shape: it has only three synchronous hosted operations — `Screen.show(String)`,
`Input.wait(U32) -> List(String)`, `Random.below(Int) -> Int` — none suspending, and all boundary
types (unit, booleans, integers, strings, lists of strings, closed error unions with an `Int`
payload) are already supported on C and Go. No compiler or boundary work is expected; if a build
exposes a real codegen gap in the linked entry or the `List(String)` result, stop and treat it as a
separate compiler phase.

Out of scope: hot reload on native executables (the loop stays in the linked `entry.lm`; hot swap
remains reference/`ts-node` only), the browser playground (unchanged), Windows (the timed terminal
reader is POSIX-only, as it already is for `ts-node`), and new platform features.

## Acceptance

1. `bun run laminar run examples/platforms/text-game/apps/snake-game.lm --target go` and
   `--target native` play interactively in a terminal at 8 fps; steering, `q` (exit 0), and the
   final frame match the `ts-node` build.
2. Piped runs of `apps/smoke.lm` and seeded `apps/snake-game.lm` (`LAMINAR_SEED=1`) produce the
   same exit status, stderr, and stdout bytes on `ts-node`, `go-native`, and `c-native`.
3. `LAMINAR_SEED` draws, invalid-bound exit status `64`, `Closed` at EOF (exit `0`), frame pacing,
   key decoding (including arrow sequences, unknown/control bytes, lone-ESC grace, split escape
   reads), and Ctrl-C byte exit `130` agree across all three adapters.
4. Targeted tests pass:
   `bun test ./test/platforms/text-game.test.ts`,
   `bun test ./test/platforms/text-game-native.test.ts`,
   and `bun test ./test/hot-cli.test.ts` when the seed helper changes CLI input; `bun run typecheck`
   and `bun run format:check` pass.
5. A real-terminal checklist for both native builds is recorded in the platform `Readme.md`
   (terminal restored after normal exit, `q`, Ctrl-C, and external SIGINT/SIGTERM/SIGHUP).

## Design decisions

1. **Two static executable adapters, ABI 1.** Add `local:text-game/go-native` (profile `go-native`,
   module `host/go`) and `local:text-game/c-native` (profile `c-native`, `host/c/main.c`), both
   `product: "executable"`, `abiVersion: 1`, exporting `platformRun` (`Run` / `app_run`). Operation
   symbols are distinct from libc names: Go `Show`/`Wait`/`Below`, C `host_show`/`host_wait`/
   `host_below`. The manifest's `link` (`entry.lm`) and inventory are shared unchanged.
2. **The frame loop stays in Laminar; the host owns only timing and bytes.** `entry.lm` already
   reads `fps`, delivers keys through `onKey`, calls `step`, `display`, `done`, and maps
   `Closed`/`Random.Error` to statuses. Each native host implements only `show` (write ANSI clear +
   frame to stdout and flush), `wait` (the POSIX timed key reader), and `below` (xorshift32).
3. **The timed reader is specified once and reimplemented per adapter.** `src/hot/timed-input.ts`
   is the behavioral specification: open `/dev/tty` when stdin is a TTY, else `/dev/stdin`, with
   `O_NONBLOCK`; on a TTY change only `ICANON|ECHO|ISIG` (mirroring `stty -icanon -echo -isig`,
   preserving every other attribute) and restore the saved attributes on normal exit, fatal exit,
   and signals; read and decode in the same short poll slices, with the same CSI letter/tilde
   tables, the same unknown-sequence/control-byte drops, the same `pending` buffer and 25 ms
   lone-ESC grace, and the same Ctrl-C byte (`0x03`) → restore + exit `130`. Assembly stages only
   an adapter directory, so Go and C cannot import TS; they carry independent readers and are kept
   in agreement by conformance tests against the shared decode vectors (the existing byte-identical
   copy rule for `host/ts/timed-input.ts` remains for the TS adapter only).
4. **Frame period is computed in the host** from the `fps` rate: `fps == 0` waits until at least
   one key; otherwise `max(1, round(1000 / fps))` ms, implemented overflow-safely as
   `max(1, floor((2000 + fps) / (2 * fps)))` in 64-bit arithmetic. The wait window is not shortened
   by a key arrival; EOF after a collected batch still finishes the window for `fps > 0`, and EOF
   with no keys raises `Closed`.
5. **Host I/O failures are fatal, not undeclared checked errors.** `Screen.show` has no checked
   error row and `Input.wait` declares only `Closed`; a stdout write/flush failure or a non-EOF read
   failure is an unexpected host failure ending in exit `70` on every adapter. The current
   `ts-node` hosts throw a `LaminarThrow` tagged `IoError`, which the entry's wildcard catch can
   accidentally turn into `64`; normalize those hosts to throw a plain host error instead of
   adding new contract error cases (which would also collide on the `duplicate-case` rule across
   `Screen`/`Input`). Declared errors remain exactly `Closed` (tag 1 on `wait`) and
   `InvalidRandomBound(Int)` (tag 1 on `below`, bound check `1 <= n < 2^32`).
6. **One documented `LAMINAR_SEED` rule across adapters.** An absent `LAMINAR_SEED` uses the
   clock in milliseconds truncated to `uint32` (zero becomes `2463534242`). A present value is
   trimmed of ASCII whitespace and accepted only when it is a nonempty run of ASCII decimal
   digits, accumulated modulo 2^32; an empty, invalid, or zero value uses `2463534242`. xorshift32
   uses the existing `(13, 17, 5)` shifts and returns `state % bound` as an exact `Int`. The
   current TS adapters use `Number(seed) >>> 0`, so align them (including the hot CLI seed parse)
   with a shared helper and test parity on valid and invalid forms.
7. **C owns its returned list in one allocation.** `Input.wait` returns a generated wire list of
   `lm_view` strings. The C host allocates the element array and key bytes as one owner block and
   releases it through the outcome owner; empty keys use a zero-length view with no owner. Every
   `lm_view` argument is call-borrowed. Go returns a plain `[]string`; its generated conversion
   owns the result.
8. **Stdlib-only Go, POSIX C.** The Go assembly driver runs with `GOPROXY=off` and `CGO_ENABLED=0`,
   so the Go host uses only the standard library: raw nonblocking reads and per-OS termios ioctls
   in build-tagged files (`term_linux.go`, `term_darwin.go`), no `golang.org/x/term` dependency. C
   uses `<termios.h>`, `<poll.h>`, `<signal.h>` and defines `_POSIX_C_SOURCE 200809L`.
9. **Native builds are ordinary compiled artifacts.** Conformance tests build once per adapter (and
   optimization mode) and reuse the binary; missing C/Go toolchains skip with the existing
   `backendAvailable` convention, and the C host also gets a sanitized build check.

## Host behavior specification

- **`Screen.show(text)`**: write exactly `\x1b[H\x1b[2J` followed by the frame bytes (no added
  newline), flushing stdout. Handle short writes/EINTR. Success is unit; write/flush failure is
  fatal (`70`).
- **`Input.wait(fps)`**: return the keys decoded in arrival order for the frame window as browser
  key names (`KeyboardEvent.key` spellings for named keys, the character for printable ASCII):
  printable `0x20..0x7e` is itself; CR (`0x0d`) `Enter`; tab `Tab`; DEL/BS `Backspace`; lone ESC
  `Escape`; CSI `A/B/C/D/H/F` → arrows/Home/End; CSI `1/3/4/5/6~` → Home/Delete/End/PageUp/PageDown;
  other CSI sequences dropped whole; other control bytes dropped; incomplete sequences held across
  reads with the 25 ms ESC grace. EOF with no keys raises `Closed` (case 1); read/open errors are
  fatal.
- **`Random.below(bound)`**: validate `Int` bound in `[1, 2^32)`; initialize the stream on the
  first draw per the seed rule above (clock seed may differ between adapters; fixed seeds may not);
  return the next xorshift32 value mod `bound`.
- **Driver**: mirror `examples/platforms/portable-cli`/`demo-io`: create the instance with the host
  table, call the exported entry, release the outcome owner, destroy the instance, close/restore
  the terminal, and return the entry's status (`0`/`64` as returned; non-OK/fatal/trap/panic →
  `70`). Restore the terminal on every exit path, including fatal errors and signals; an external
  SIGINT/SIGTERM/SIGHUP restores the saved termios state and then terminates with the default
  signal disposition. Ctrl-C read as byte `0x03` restores and exits `130`.

## Phases

### Phase 1 — Normalize the shared host semantics and seed rule (simple) — complete (2026-12-21)

- Add a small pure seed helper (`parseSeedText` + initial-state rule) shared by TS hosts/CLI, and
  a byte-identical copy in `examples/platforms/text-game/host/ts/` pinned by the existing
  duplication test style (assembly cannot import from `src/`). Update
  `examples/platforms/text-game/host/ts/host.ts` to use it, `src/hot/cli-runner.ts` and
  `examples/platforms/text-game/host/browser/host.ts` where they parse/pass seeds, and the comment
  in `Random.lm`/`Readme.md` to state the decimal-digit rule.
- In `host/ts/host.ts`, change `show` write failures and `wait` read/open failures from
  `LaminarThrow({tag:'IoError', ...})` to plain host errors (fatal `70`); keep `Closed` and
  `InvalidRandomBound` as declared throws. Update comments in the driver/host and the guide to state
  the fatal I/O policy.
- Regenerate checked-in playground platform data with `bun run web:platforms` if `Random.lm` or the
  manifest changes.
- Extend `test/platforms/text-game.test.ts` with seed-rule end-to-end cases
  (`"7"`, `" 7 "`, `"0"`, `"0x10"`, `"abc"`, `""`, `"4294967297"` ≡ `"1"`), and any needed
  `test/hot-cli.test.ts` seed update.
- Checkpoint: `bun test ./test/platforms/text-game.test.ts` passes.

### Phase 2 — Go adapter (complex) — complete (2026-12-21)

- `examples/platforms/text-game/platform.json`: add `local:text-game/go-native` (`profile:
  "go-native"`, `abiVersion: 1`, operations `Screen.show`→`Show`, `Input.wait`→`Wait`,
  `Random.below`→`Below`, export `platformRun`→`Run`, `product: "executable"`, assembly module
  `host/go`). Run `bun run web:platforms` after the manifest edit.
- Add `host/go/go.mod` (`module textgame`, `go 1.24`, no requires) and host files:
  - `keys.go`: the decode table and streaming decoder matching `src/hot/timed-input.ts` exactly
    (returning decoded keys and pending bytes).
  - `input.go`: timed reader (`open` `/dev/tty`/`/dev/stdin` nonblocking, raw-mode setup/restore,
    nonblocking drain reads, short sleep slices bounded by deadline and ESC grace, Ctrl-C handling,
    signal restore, EOF → `Closed`, errors → fatal).
  - `term_linux.go`, `term_darwin.go`: termios get/set via `syscall` ioctls, clearing only
    `ICANON|ECHO|ISIG` and restoring idempotently.
  - `main.go`: host value (`Show`, `Wait`, `Below` methods with generated outcome types), seed
    parsing and xorshift32, `Run()` entry wrapper and `main()` (create instance, invoke, release,
    destroy, terminal cleanup, return status or `70`).
- Build/checkpoint: `bun run laminar check examples/platforms/text-game/apps/smoke.lm --target go`
  and `bun run laminar check examples/platforms/text-game/apps/snake-game.lm --target go` pass;
  `bun run laminar run examples/platforms/text-game/apps/smoke.lm --target go` with piped keys and
  an interactive snake run work. Add Go cases to the native conformance test (Phase 4 can complete
  the shared suite; at minimum smoke/snake piped, EOF/`Closed`, seeded draws, invalid bound `64`,
  pacing, Ctrl-C).
- Guard with `backendAvailable('go')`; skip cleanly when Go is absent.

### Phase 3 — C adapter (complex) — complete (2026-12-21)

- `platform.json`: add `local:text-game/c-native` (`profile: "c-native"`, `abiVersion: 1`,
  operations `Screen.show`→`host_show`, `Input.wait`→`host_wait`, `Random.below`→`host_below`,
  export `platformRun`→`app_run`, `product: "executable"`, assembly `sources: ["host/c/main.c"]`).
  Regenerate `web:platforms`.
- Implement `host/c/main.c` against the generated `bindings.h` (included from the generated build
  staging), with `#define _POSIX_C_SOURCE 200809L` before includes:
  - key decoder/streaming state with the same tables and pending/grace behavior;
  - timed reader: `open` nonblocking, `isatty`-selected path, `tcgetattr` save and clear only
    `ICANON|ECHO|ISIG`, `poll`/byte drain in slices against a monotonic deadline, `tcsetattr`
    restore on close/normal/fatal/signal paths, Ctrl-C byte → restore + `_exit(130)`;
  - `host_show`: full-buffer write loop + `fflush`; failure → `LM_STATUS_FATAL`;
  - `host_wait`: build the generated list of string views in one owned block with a release
    callback on the outcome; `Closed` tag 1 on EOF; read failure fatal;
  - `host_below`: exact 64-bit bound validation, seed parsing modulo 2^32 from `getenv`, clock
    milliseconds via `clock_gettime(CLOCK_REALTIME)`, xorshift32, `InvalidRandomBound` tag 1 with
    the bound payload;
  - `main`: host table, `lm_create`, `app_run`, release owner, `lm_destroy`, terminal cleanup,
    status/`70` exit policy.
- Checkpoint: `bun run laminar check examples/platforms/text-game/apps/smoke.lm --target native`
  passes; build/run smoke and snake with piped keys; verify the C host under
  `clang -fsanitize=address,undefined -fno-sanitize-recover=all` (following the
  `phase5-native.test.ts` sanitized pattern) on smoke/snake and a bounded multi-frame run to check
  list ownership/leaks. Guard with `backendAvailable('native')` and skip on Windows.

### Phase 4 — Cross-adapter conformance tests, docs, and closeout (simple) — complete (2026-12-21)

- Add `test/platforms/text-game-native.test.ts` (parameterized over `native` and `go`, toolchain-
  gated, building each adapter/app once per optimization mode where practical, using the existing
  package-copy temp fixture pattern):
  - toolchain-free manifest/contract checks: adapter entries and mappings, `emitProject` succeeds
    for both profiles, smoke/snake contract checks under `native`/`go` profiles;
  - piped conformance with exact stdout/stderr/status matching the existing TS expectations:
    smoke three keys, EOF `Closed`, snake `wsaaaaawww` at `LAMINAR_SEED=1`, arrow sequence, `q`,
    seeded draw app `LAMINAR_SEED=7` → `583`, seed edge vectors, invalid bound exit `64`;
  - frame pacing (`fps = 20`, two frames ≥ 80 ms) and `fps = 0` event-driven behavior;
  - key-probe fixture app (`onKey` records key/count, `fps = 0`) driven with the full decode
    vectors (named keys, control keys, unknown CSI, dropped control bytes, lone ESC settling after
    the grace, an escape sequence split across pipe writes with a short delay, Ctrl-C `0x03` exit
    `130`), compared against `decodeKeys`/TS runs;
  - cross-adapter byte equality where outputs are deterministic (TS vs Go vs C), and a bounded
    multi-frame snake/fixture run for stack/leak confidence;
  - C sanitized cleanup case as in the native platform suites.
- Update `examples/platforms/text-game/Readme.md`: backends list (reference, compiled TS, Go, C),
  commands `--target go` and `--target native`, POSIX-only/Windows note, hot-reload remains
  reference/TS only, layout rows `host/go/` and `host/c/`, tests list, and the manual terminal
  checklist (steer, `q` exit `0`, Ctrl-C exit `130`, external SIGINT/SIGTERM/SIGHUP restore,
  terminal clean afterwards).
- Update `docs/platform-author-guide.md`'s text-game section (backends, native hosts, seed rule,
  fatal I/O policy, independent readers pinned by tests); keep the `ts-node` duplication rule.
  Run `bun run web:platforms` if any bundled platform input changed.
- Run targeted verification:
  `bun test ./test/platforms/text-game.test.ts`,
  `bun test ./test/platforms/text-game-native.test.ts`,
  `bun test ./test/platforms/text-game-browser.test.ts` (ensure no regressions),
  and `bun run typecheck`, `bun run format:check`. Do manual interactive checks for both
  `--target go` and `--target native` snake play.
- Mark this plan implemented and move it to `docs/done/` once all phases are complete.
