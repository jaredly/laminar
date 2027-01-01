# game-2d: text drawing and FPS debug overlay

Original request: [`docs/done/tasks/gmae-2d-thoughts.md`](tasks/gmae-2d-thoughts.md).

## Design decisions
- Text is a hosted `Draw.text` op with an embedded 8x8 bitmap font in the C host; `Draw.textWidth` is a pure helper in `Draw.lm` using the same documented metrics.
- Scope: single-line basic ASCII/Latin-1, no wrapping, kerning, or antialiasing; size is an integer pixel scale. "A couple of fonts" = one table, plus an optional second variant later if wanted.
- The debug overlay is host-side, enabled by an env var, drawn after `app_step` and before present; it never appears in `--headless` logs.
- Pacing changes are not bundled with the overlay: measure first, then fix.

## Phase 1: `Draw.text` op and embedded font (complex) — COMPLETE
- Embed a public-domain 8x8 glyph table in `platform/host/c/main.c`; render text in SDL with alpha blend, scale, and the standard skip rule (non-finite coord, non-positive size, empty string).
- Add `hosted text :: (Float, Float, Float, String, Color) ={!Draw}> ()` and pure `textWidth(text, size): Float` to `platform/Draw.lm`.
- Extend headless log with `text x y size #rrggbb "str"` (normalized, skip-rule aware).
- Update `apps/pong.lm` or a small demo to show a score using text; update Readme Draw semantics.
- Tests in `test/platforms/game-2d.test.ts`: headless draw-log entries, skip cases, `textWidth` behavior.

## Phase 2: FPS debug overlay (simple) — COMPLETE
- Read env `LAMINAR_GAME2D_DEBUG` at host startup (e.g. `1`); off by default.
- Record present timestamps and `app_step` duration over a rolling ~1s window.
- Render top-left using the Phase 1 glyph renderer: avg fps, worst/tail frame time, target period, step time.
- Verify `laminar run` forwards the environment to the executable; document in Readme and add a display-gated smoke test.

## Phase 3: Pacing fix (simple, optional after measurement) — COMPLETE
- Replace per-iteration `SDL_Delay(ceil(wait_ms))` with deadline accumulation (`next_deadline += period`, sleep the remaining integer ms) and a clamp to avoid a catch-up spiral.
- Re-measure with the overlay before and after.

## Verification
- `bun test ./test/platforms/game-2d.test.ts`
- `bun run laminar check examples/platforms/game-2d/apps/pong.lm`
- Manual: run pong with the env var set and confirm fps approaches the target.
