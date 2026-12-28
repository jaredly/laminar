# Lean backend from Linear IR

**Status** — Complete.

## Outcome

Make `laminar emit <file> --target lean --definition <name>` emit Lean from the same
value-passing lowering that feeds the JavaScript backend. Users select definitions
from their own Laminar programs and write Lean specifications and proofs about
what those definitions compute. Any program within the supported subset is a
candidate. Keep the existing shared-input type checker and its soundness proof
working. Add example programs that use a direct mutable borrow, a returned lens,
and a checked error that crosses a lens call, then prove a property of each program
against its generated Lean definitions.

The [research spike](../spikes/lean-verification.md) established the checked-IR route
and the [checker example](../../examples/lean-checker/README.md) verifies its output
with Lean 4.19.0. The [Linear IR contract](../linear-ir.md) already specifies value
passing, put-back functions, and the `Ok` and `Raised` calling convention. The gaps
for Lean are typed binders and signatures, source locations, and the ordinary shared
reads used by the checker. Linear lowering also currently processes every definition
and is reached through the optimization pipeline. See the
[compiler entry points](../../src/compiler-core.ts) and the
[linear lowering](../../src/linear-ir/lower-linear.ts).

## Design decisions

- **Share value-passing lowering.** Extend Linear IR and keep one translation of
  lenses and unwind. Populate value types as lowering creates them, including the
  types of generated callbacks and outcome payloads. Source signatures cannot
  describe those generated values. Lean and JavaScript consume the same operations.
- **Root extraction at a definition.** Resolve the selected name in the checked
  module graph and lower its transitive value dependencies, including references
  through function values and resolved instances. Retain referenced constructor
  and type declarations. Preserve checked identities across modules and use stable
  Lean names for symbols used in proofs. Branch from checked IR before optional
  optimization for Lean. Where lowering needs normalization, share that
  prerequisite explicitly and preserve recursion on constructor fields.
- **Keep restoration explicit.** A direct borrow passes its focus by value and
  returns the final value alongside the ordinary result. An escaping lens returns
  its focus and a put-back function. The callback takes the write type, which can
  differ from the read type. A checked error returns the final lens values supplied
  by the existing lowering so the caller can restore them before running the
  remaining cleanup and dispatching to a handler. Emit the branch match and its
  callback calls in order. An ordinary short-circuiting bind would skip the failure
  continuation. See [Linear IR errors](../linear-ir.md#errors).
- **Verify the lowered contract.** Record stable constructor identities and
  distinguish synthetic outcomes from source constructors named `Ok` or `Raised`.
  The IR verifier checks value types and ownership obligations. Lean checks
  elaboration, exhaustiveness, termination, and user proofs.
- **Keep the first subset small.** Start with the current pure subset, direct
  borrows, one returned lens over a pair, and closed checked errors. General lens
  joins, effectful cleanup, open error rows, host dependencies, concurrency, and
  general recursion can follow independently. Keep JavaScript's current coverage.

## Phases

### 1. Establish the baseline (simple, complete)

- Run the [Lean backend tests](../../test/lean-backend.test.ts), the
  [checker proof script](../../examples/lean-checker/check.sh), and the
  [linear lens regressions](../../test/linear-lens-reads.test.ts).
- Reproduce the shared-input checker rejection in the current linear path and
  confirm that the owned variant lowers. Select minimal existing fixtures for a
  direct borrow, a returned lens, and a checked error across a lens call. Record
  the success and failure payloads printed by Linear IR for those examples.

**Exit check.** The existing Lean route proves `infer_sound`. The baseline includes
the failing shared read and the existing calling conventions for the lens fixtures.

**Baseline at `76849ce3`.** Bun 1.4.2 passed all 35 tests in
`lean-backend.test.ts` and `linear-lens-reads.test.ts`. The proof script passed
both reference tests, regenerated the module, and reported with Lean 4.19.0 that
`infer_sound` does not depend on any axioms. The run used the installed
toolchain cache via `ELAN_HOME=/private/tmp/laminar-lean-elan`.

With `LAMINAR_VERIFY_IR=1`, the normal CLI command
`bun run laminar emit examples/lean-checker/checker.lm --target linear --type-errors strict`
exited 1 with `unsupported-linear` and “The linear backend does not support
shared reads yet” on `left` at `checker.lm:6:12`. The exact owned-input variant
from the [research spike](../spikes/lean-verification.md#a-small-type-checker)
passed both reference tests and emitted verified Linear IR with both recursive
calls on the fields of `Add`. The unchanged checker also emitted successfully
with `--pure`. Use normal CLI mode to reproduce the shared-read rejection.

| Existing fixture | Observed Linear IR and evaluation |
| --- | --- |
| [A lens argument](../../test/linear-lowering.test.ts) | `inc(x)` returns `((), x1)` after computing `x1 = x + 1`. The caller binds `(r, m1) = inc(m)` and returns `(r, m1)`, giving `((), 6)` for input `5`. |
| [A function that returns a lens](../../test/linear-lowering.test.ts) | `first(p)` splits the pair and returns `(x, \v -> (v, y))`. The caller binds `(t, !back) = first(m)`, calls `inc(t)`, then applies `back(t1)` to the updated focus, giving `(4, 5)` from `(3, 5)`. |
| [A computed lens passed to a call that throws](../../test/backend/linear-throws-samples.ts) | `bump` prints `let r = try{+x1} check(n)` after the first increment and `Ok((), x2)` after the second. The caller matches `Ok(r, t1)` and `Raised(e, t1)`, calling `back(t1)` in each arm before continuing or handling the error. For `run(1)` and `run(9)` the restored pairs are `(3, 2)` and `(2, 2)`. Reference and JavaScript agree and print `caught` once. |

The named fixture snapshot tests passed for both direct and returned lenses, for
the throwing caller, and for its shared `bump` definition.

### 2. Lower ordinary shared reads (complex)

- Lower checked immutable reads and their copy operations through the existing
  value-passing path. Keep copying explicit where the consumption rules require it.
  Preserve when a snapshot is taken relative to updates. Check that JavaScript's
  in-place operations cannot mutate a value visible through an immutable alias.
- Add a reference-versus-linear case that distinguishes a snapshot taken before
  an update from a read taken after it. Reconcile changes to the
  [linear corpus rejection snapshot](../../test/linear-corpus.test.ts) and run
  that entire test file when updating its ratchet.

**Exit check.** The unmodified shared-input checker lowers to Linear IR. The
JavaScript value-passing target agrees with reference execution on the new
shared-read cases.

**Complete.** The unchanged checker emits Linear IR in strict ordinary mode.
Shared reads and explicit copies use `dup` at the read site. JavaScript copies mutable
data recursively, and the reference differential exercises a nested vector update
with optimization enabled and disabled. The corpus now runs 812 of 813 samples and
all 70 record, wrapper, and union samples.

### 3. Carry types and origins through Linear IR (complex, complete)

- Add lowered signatures for globals, native calls, functions, and lambdas.
  Carry types for local binders and constructor declarations, including the
  generated tuples, callback parameters and results, and both payloads of a
  throwing call. Retain source identities and origins for emitted statements
  and diagnostics, including call and cleanup sites synthesized by lowering.
- Extend the [linear verifier](../../src/linear-ir/verify-linear.ts) to check
  arguments and results, constructor arities and field types, pattern bindings,
  match joins, and the typed outcome branches. Retain consumption checks for
  JavaScript. Track put-back obligations through the tuples and outcomes of the
  initial subset. Reject shapes whose obligations the verifier cannot track
  on the Lean path.
- Exercise that boundary with malformed IR that swaps a callback's read and
  write types, drops a put-back on one arm, or returns mismatched state in the
  failure payload.

**Exit check.** The selected fixtures have complete, verified lowered types. The
JavaScript emitter still runs the existing fixtures, and the verifier catches
the malformed examples before emission.

Lowering carries checked constructor and definition identities, origins, lowered
signatures, and explicit outcome payload types. Typed verification tracks put-backs
through tuples and outcomes. The [typed Linear IR tests](../../test/linear-types.test.ts)
cover a write type different from the read type, restoration after a checked error,
and rejection of incorrect callback arguments, dropped obligations, and incorrect
failure state. JavaScript retains its existing consumption verification.

### 4. Switch the pure Lean target to typed Linear IR (complex, complete)

- Add a named-root lowering entry in [compiler core](../../src/compiler-core.ts).
  Compute reachability before lowering unsupported bodies. Verify the result
  and translate supported Linear IR expressions in the
  [Lean emitter](../../src/backends/lean/emit.ts). Preserve the current generated
  names used by the handwritten proof.
- Keep matches and subterm bindings visible to Lean's termination checker.
  Reject reachable traps, refutable let patterns, and unsupported natives
  with source locations. Retire the direct Typed IR emitter after its existing
  proof and strict-error checks pass through the new route.

**Exit check.** The regular CLI emits from typed Linear IR. The unchanged
handwritten proof builds after regenerating the module and Lean reports no
axioms. An unsupported unreachable helper leaves extraction successful. An
unsupported reachable operation reports its Laminar span before output is written.

The CLI now lowers only the selected definition and its dependencies, then
verifies their typed Linear IR before emission. The emitter preserves source
names and matches on recursive constructor fields directly. It represents
borrowed state with products, put-backs with Lean functions, and closed error
rows and outcomes with inductives.

The backend tests cover imported function values, unreachable definitions,
refutable let patterns, reachable traps and unsupported natives. Lean 4.19.0
built the unchanged checker proof and reported no axioms for `infer_sound`.
The CLI also reported the source span for an unsupported native without
creating the requested output file.

### 5. Prove properties of example programs using lenses and errors (complex)

- Emit the direct-borrow calling convention. Write an example environment update
  in Laminar and prove that a subsequent lookup finds the inserted binding.
- Emit a pure callback for a returned lens. Write an example Laminar function
  that selects one field of a pair and prove that using the returned lens to
  replace the selected field preserves the other.
- Emit closed checked errors as a Lean sum, using the actual success and
  failure payloads from Linear IR. Test a callee that updates a borrowed value
  and then throws. Prove an application property, such as a scanner's recovery
  handler receiving exactly the unconsumed tokens after a failed scan.
  Include an error-path regression with two outstanding put-backs. Use observable
  state or check the order of the explicit calls in verified Linear IR. Compare
  successful and failing outcomes with Laminar reference execution and the
  JavaScript value-passing target.

**Exit check.** The generated modules and handwritten proofs build with the
pinned Lean toolchain. The error regression detects a dropped failure payload
or skipped restoration. The ordering test distinguishes the specified unwind
from reversed callback calls.

**Complete.** The environment, pair lens, and scanner proofs build with Lean
4.19.0 and report no axioms. The scanner advances past an unexpected token
before raising and proves that recovery receives the remaining stream. Both
execution backends check the Laminar examples. The error-order regression checks
that verified Linear IR calls the second owner's put-back first and passes each
callback the corresponding state from the failure payload.

### 6. Make the checks reproducible (simple, complete)

- Update the Linear IR contract and Lean example instructions. Extend the
  proof script to regenerate the examples, check them with the pinned Lean
  toolchain, and report the axioms of each public theorem. Include the checker
  and the success and failure cases from the lens fixtures in the reproducible
  differential checks.
- Keep toolchain installation in the explicit proof workflow. Run the relevant
  Bun test files and `bun run typecheck`. Preview
  `bun run test:changed --dry-run` before using the change-aware runner and
  use targeted files if it selects the full suite.

**Exit check.** One documented command regenerates the examples and checks the
proofs. Those proofs cover the emitted functions. The connection to Laminar
execution relies on the shared lowering and emitter, with differential tests
providing evidence for the initial subset. A general preservation proof remains
a separate project.

The [proof workflow](../../examples/lean-checker/README.md) runs the checker,
environment, pair lens, and scanner tests on both Laminar execution backends and
checks the order of the scanner's put-backs. It regenerates all four modules.
Lean 4.19.0 accepted the proofs and reported no axioms for the five public
theorems. Type checking passed. The change-aware preview selected the full
suite, so validation used targeted Lean and Linear IR test files.
