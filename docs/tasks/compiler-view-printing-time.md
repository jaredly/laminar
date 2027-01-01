# The playground's compiler views are slow to build

The checker builds every text view of a document (typed, optimized, concrete and generated code)
on each inspection, whether or not its tab is open.

## Measured

`examples/platforms/game-2d/apps/asteroids.lm`, Bun 1.5.0 on a busy i7-4790, from `bun --cpu-prof`
and direct timing. Treat as rough.

| View | Size | Time to build |
| --- | --- | --- |
| Typed IR | 1.2 MB | 0.15s |
| Optimized IR | 3.8 MB | 0.2 to 0.3s (was 2.2s, fixed) |
| Concrete IR (Wasm) | 0.5 MB | 0.1 to 0.3s |
| WAT | 1.1 MB | small; not timed on its own |
| TypeScript, formatting with Prettier | 190 KB | 0.65s |

Not measured: sending these strings to the page and showing them in the editor, in a browser.

## To do

- Measure the time from switching tab or backend to the text being visible, in the browser. Do
  this first: building the strings is now under about 1s, so the rest may matter more.
- Build only the open tab's view, and build the others when they are opened.
- Format TypeScript only when that tab is shown, or have the emitter produce readable output so
  Prettier is not needed.
- If a printer is still slow, profile it. The optimized IR printer was searching the block list for
  every value it printed, and the other printers have not been checked for the same mistake.

## Related

Phase 5 of [the Run speed plan](../plans/playground-run-speed.md) includes building views only for
the open tab.
