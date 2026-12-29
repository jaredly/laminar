# Default `ts` integers trap outside the safe range

Status: open, needs a design decision. Left over from the
[checked runtime errors plan](../done/checked-runtime-errors-plan.md).

## Problem

The default TypeScript target keeps `Int` within ±(2^53 − 1) and stops with a `LaminarTrap`
otherwise. This program checks with an empty throws row and still fails:

```laminar
fn sq(x: Int) { x * x }
sq(sq(1000000))
```

No `catch` sees the failure, and the reference target wraps instead.

## Options

- Make exact integers (64-bit wrapping `bigint`) the default, with `number` integers opt-in. Costs
  speed on the default target.
- Raise a checked error on overflow. Every arithmetic operation on `Int` would then declare it, and
  targets would still disagree on the range.
- Keep the profile limit and document it as an exception (the current state).
