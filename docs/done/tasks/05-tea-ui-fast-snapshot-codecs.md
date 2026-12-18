# 05 — Make the snapshot roundtrip fast (native codecs) and measure it

Part of the platform-unions set; see [`README.md`](../../tasks/README.md). This needs no boundary change and can
run in parallel with 01–04.

## Goal

Cut the constant factor of tea-ui's per-step snapshot cost, and measure where the time goes before
the larger changes are chosen.

## Current cost

Every `platformStep` (`Driver.lm`, `Snapshot.lm`, `Render.lm`) does the following:

1. Decodes the model bytes through `Schema.decodeBytes`.
2. Decodes the message bytes.
3. Runs `update`.
4. Encodes the new model to `Schema.Input`, then to bytes. `Snapshot.lm` builds these as a list of
   byte values and copies them into a vector.
5. Renders the whole view to a JSON string, with each message encoded to hex.
6. The host parses the JSON (`parseView`) and rebuilds `Vector(Array.from(bytes))`.

The cost is O(model + view) per message, in interpreted Laminar code. A rejected message decodes the
snapshot a second time.

## Scope

- **Spike first:** a benchmark of step latency against model size (for example 1,000 list items in
  the form app), timing each phase: decode, update, encode, render, host parse. This decides whether
  03/04 (real values) or 06 (retained handles) is the right next step.
- Make `Schema.decodeBytes`, `Schema.encode` and `Snapshot.encodeInput` intrinsics on the TS backend.
  The generated TypeScript codecs already write the same bytes, and the tests assert they agree.
- Skip the re-encode when `update` returns the identical model.
- Avoid the second decode on rejection.

## Out of scope

Anything that is still O(model) per step by design; that is what 04 and 06 address.

## Open questions

- Are intrinsics acceptable for the schema runtime, or should the generated codec be linked in?
- Not yet profiled. Hex encoding and JSON rendering are suspected to be a main cost, but the
  snapshot round-trip may dominate.

## Measurement so far

`bench/tea-ui-step.ts` (platform unions 04, gate before stage 6) records the step time before and after the move to native
values: per toggle, 2.7, 23 and 83 ms at 10, 100 and 400 tasks with snapshot bytes and a JSON view, and 0.03, 0.12 and
0.27 ms with native values (see the plan log). It does not time the phases separately, and with the snapshot off the hot
path the intrinsics below no longer matter for the step.

## Done when

- A recorded baseline and an after-measurement for the same workload, in the repository.
- tea-ui tests pass unchanged (snapshots are byte-identical).

## Depends on

Nothing.
