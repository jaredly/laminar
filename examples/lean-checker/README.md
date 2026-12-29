# Verify Laminar programs in Lean

Each example pairs a Laminar program with a Lean specification and proofs about
the extracted functions.

| Laminar source | Lean proof | Property |
| --- | --- | --- |
| [checker.lm](checker.lm) | [Soundness.lean](Soundness.lean) | If the checker accepts an expression with type `ty`, it has that type under the independently defined typing rules. |
| [environment.lm](environment.lm) | [Environment.lean](Environment.lean) | Looking up a key after inserting it through a direct mutable borrow finds the inserted value. |
| [pair-lens.lm](pair-lens.lm) | [PairLens.lean](PairLens.lean) | Replacing the first element through a returned lens preserves the second element. |
| [scanner.lm](scanner.lm) | [Scanner.lean](Scanner.lean) | Scanning a delimiter or recovering from an unexpected token both leave the tail and preserve the other element of the pair. |
| [loops.lm](loops.lm) | [ListLoop.lean](ListLoop.lean) | A `for` over a list finds a true element exactly when the list has one. |
| [loops.lm](loops.lm) | [TreeWalk.lean](TreeWalk.lean) | The same of a `for` over a tree, whose walker recurses on its parts. |
| [loops.lm](loops.lm) | [StackWalk.lean](StackWalk.lean) | What a `for` over a stack of trees finds if it finishes. Its walker does not recurse on a part, so its result is an `Option`, and that it finishes is not shown. |
| [Item.lm](../state/Item.lm) | [ItemLaws.lean](../state/ItemLaws.lean) | Refused edits preserve the item. Successful edits preserve nonempty titles and return inverses that restore valid items. |
| [Seq.lm](../../lib/state/Seq.lm) | [SeqLaws.lean](../state/SeqLaws.lean) | On sequences with unique string IDs and valid todo items, applying an accepted edit's inverse restores the original rows and returns the original edit. |

The three proofs about `loops.lm`, and the Lean emitted for loops, were written where Lean was not
installed. They have not been checked yet, and may need changes.

Run the workflow from the repository root.

```sh
bash examples/lean-checker/check.sh
```

The script compares the Laminar tests on the reference and JavaScript value-passing
backends, including the scanner's success and recovery cases. It regenerates the
Lean modules in a temporary directory, checks the proofs with the toolchain pinned
in [lean-toolchain](lean-toolchain), and prints Lean's axiom report for each public
theorem. It uses `elan` from `PATH` and installs the pinned toolchain
if needed. To use a different `elan` executable, set `ELAN` to its absolute path.

To inspect an extracted module for your own program, select a checked definition
by name. For example, extract the type checker and its dependencies with this command.

```sh
bun run laminar emit examples/lean-checker/checker.lm \
  --target lean --definition infer -o /tmp/GeneratedChecker.lean
```

The target checks Laminar strictly, then translates the selected definition and its
dependencies from [typed Linear IR](../../docs/linear-ir.md#lean). Lean checks
exhaustiveness and termination when it compiles the module. Reachable operations
outside the supported subset produce diagnostics at their Laminar source locations.

The theorems apply to the generated Lean functions. The connection to Laminar
execution relies on the shared lowering and Lean emitter, with differential tests
comparing the examples on Laminar's reference and JavaScript backends. See the
[research spike](../../docs/spikes/lean-verification.md).
