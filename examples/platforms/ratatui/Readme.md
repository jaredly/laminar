# ratatui

The `local:ratatui` platform builds terminal apps with [ratatui](https://ratatui.rs), a Rust library. It is
also a worked example of using a Rust crate from Laminar without a Rust backend. The background is in the
[Rust backend note](../../../docs/spikes/rust-backend.md).

An application is a state machine. `view` returns a tree of widgets, so apps never call the library directly:

```lm
type State
tickMs :: U32                                 // milliseconds between Tick events; 0 for none
init :: () ={![]}> State
update :: (State, Event) ={![]}> State
view :: (State) ={![]}> Widget
done :: (State) ={![]}> Bool
```

`apps/counter.lm` is the smallest app. `apps/dashboard.lm` uses every widget.

## Run it

You need Cargo, clang and pkg-config. Build the Rust library first, and again after changing it:

```sh
export PKG_CONFIG_PATH="$(bun examples/platforms/ratatui/build-host.ts)"
bun run laminar run examples/platforms/ratatui/apps/dashboard.lm --target native
```

Ctrl-C exits with status 130. SIGTERM and SIGHUP end the app normally. Every exit restores the terminal.

## What is covered

- **Widgets:** `Text`, `Items`, `Gauge`, `Sparkline`, `Table`, `Block`, and `Row` and `Column` layouts.
- **Styles:** foreground and background colors, bold and reversed.
- **Events:** keys by their browser `KeyboardEvent.key` names, `Tick`, and `Resize`. Ctrl and Alt chords, mouse
  and paste are ignored.

## How it fits together

| File | Role |
| --- | --- |
| `platform/entry.lm` | The event loop, in Laminar |
| `platform/host/c/main.c` | Walks the widget tree from the generated bindings and calls the Rust library |
| `platform/host/rust/include/laminar_ratatui.h` | The C ABI between the two |
| `platform/host/rust/src/` | A static library that owns ratatui and the terminal |
| `build-host.ts` | Runs Cargo and writes the `.pc` file that the assembler looks up |

The shim sends the tree in postorder: leaves push a widget, containers pop their children. Rust copies every
argument, so no pointer outlives a call. Panics are caught at the boundary and reported as errors.

To add a widget, change `Widget.lm`, `main.c`, the header, `lib.rs` and `widgets.rs`. The C compiler checks the
case names, but not the `as.cN` numbers, which follow alphabetical case order.

## Headless mode

Set `LAMINAR_TUI_HEADLESS=80x24` to read events from stdin and print each frame as text, then its styled
runs. Events are `key ArrowUp`, `tick` and `resize 40 10`, one per line. Run the built program directly,
because `laminar run` does not forward piped input. `test/platforms/ratatui.test.ts` uses this mode.

## Known problem

Memory grows with every event, because the C backend never frees the arguments of a hosted call. The
dashboard loses about 35 KB per event at 60x20, or roughly 500 MB an hour at four ticks a second.
