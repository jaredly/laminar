# Verify a Laminar type checker in Lean

[checker.lm](checker.lm) implements a type checker for numeric literals, boolean
literals and addition. [Soundness.lean](Soundness.lean) defines the typing rules
independently and proves `infer_sound`. If the extracted checker accepts an
expression with type `ty`, the expression has that type under those rules.

From the repository root, run the Laminar tests, extract the Lean module and
check the proof with the pinned Lean toolchain.

```sh
bash examples/lean-checker/check.sh
```

The script uses `elan` from `PATH`. Set `ELAN` to its full path if needed,
for example `ELAN="$HOME/.elan/bin/elan" bash examples/lean-checker/check.sh`.
It builds in a temporary directory and prints Lean's axiom report for the
theorem.

To inspect the generated module, emit it separately.

```sh
bun run laminar emit examples/lean-checker/checker.lm \
  --target lean --definition infer -o /tmp/GeneratedChecker.lean
```

The target uses strict Laminar checking and extracts the named definition and
its dependencies. The prototype handles first-order, monomorphic functions over
booleans, unit, tuples and closed nominal sums, with immutable local bindings,
pattern matches and direct calls. Lean checks termination of recursive definitions
when the module is compiled. Unsupported IR operations fail during extraction.

The theorem applies to the generated Lean function. The connection to Laminar
execution currently relies on the extractor and differential testing.
See the [research spike](../../docs/spikes/lean-verification.md).
