# Function record layouts that depend only on the type

Task: [function record layouts](../tasks/function-record-layouts.md).

In C, Go and Wasm, make the record of a function value follow from its type alone, and make no
function value for a direct call that needs none. The generic TS and `linear` backends do not use
these records and do not change.

## Decisions

1. **A function value has one calling convention: lens tuples are always wrapped.** A call through a
   value passes each lens tuple argument as one whole lens, and gets each lens result as one thin
   lens. The caller wraps, and the callee takes the parts out again. Some indirect calls get slower.
   That is accepted.
2. **Results are included, not only arguments.** The result shape of an indirect call is now the join
   of what its members return (`joinedShape` in `infer-representations.ts`), so it depends on the
   whole program too. It becomes `reps.thin(read, write)` of the type's result, also for a result
   that every member returns scattered, whether as a tuple or as a constructor lens. The existing
   `adapt-lens-result` wrapper converts a member's scattered result.
3. **Direct calls still scatter, and the callee alone decides how.** `canonicalLensPolicies` is keyed
   by function instead of by function type: it reads the body of the function called. A function
   that is both called directly and used as a value may then have two variants, one scattered and
   one whole. That costs code size, and no new wrapper kind in the emitters.
4. **`--specialize-lenses` applies to direct calls only.** It no longer adds `invoke` fields. `*`
   means every direct call.
5. **Every function type has exactly one `invoke`**, whether or not the program calls it indirectly.
   It replaces `invoke0`, `invoke1`, and so on. A host's call of a function uses the same one.
6. **A direct call of a known function without captures names no value.** The concrete `invoke`
   has no `callee` then, and says which arguments it moves, which the emitters now read from the
   callee's type (`movesArgument`).

Not changed: hot reload already passes every lens tuple whole, and still does for direct calls too.
A call type with a single native member is still turned into a direct call, which reads the
program's member sets but changes no layout.

## Phases

### 1. Baseline and behaviour tests (simple)

- Add runtime-spec cases that run on the reference evaluator, C, Go and Wasm, all called through a
  parameter:
  - a lens tuple argument, passed both as one place (`~p`) and as `~(a, b)`, and written to;
  - a tuple lens result and a constructor lens result, each with one member and with members that
    return different shapes, read and written;
  - a native with a lens result used as a value (`[]`, `slice`, `fst`), one of them never called;
  - a hosted-boundary call of a function that takes a lens tuple, if a platform can express it.
- Confirm that one `invoke` is enough today: over the examples and the corpus, list every function
  type whose record has more than one entry, and why. Anything other than lens shapes or
  `--specialize-lenses` is a finding to settle before phase 4.
- Record code size, compile time and the function call benchmarks for C, Go and Wasm. Use
  `bench/optimization-costs`, and add a loop that calls a tuple lens function through a value if
  there is none. Write the numbers into this plan.

### 2. No function value for a direct call (complex)

- In `lower-concrete.ts`, emit no `make-callable` for a `global` or capture-less `closure` whose
  result is not in `escapingValues`. Make `callee` optional on the concrete `invoke` and add the
  moved arguments to it.
- Drop `discard` steps that name an omitted value from block cleanups and unwind steps.
- Update `verify-concrete.ts`, `print-concrete.ts`, and the C, Go and Wasm emitters: a call without
  a callee passes a null environment.
- Delete the code that now has nothing to find: the capture-less `skipDefinitions` search in
  `wasm/lower/access.ts`, `skippedTailCallees` in `wasm/lower/functions.ts`, and any like it in
  `arena.ts` and `direct-abi.ts`.
- The verifier rejects a capture-less `make-callable` whose value is only ever a callee.
- Test: the concrete IR of a direct call of a function without captures has no `make-callable`.

Measure again before phase 3 and check whether the formatter still mentions its record.

### 3. One shape for calls through a value (complex)

- In `lens-specialization.ts`, key the policies by `functionIdentityKey`, and make the indirect
  case thin for every argument. Keep `'whole'` for `replaceable`.
- In `infer-representations.ts`, pick the argument policy from the direct callee. Without one, and
  for boundary calls, pass thin lenses and take `reps.thin` as the result shape. Each member
  keeps the variant that its own policy gives, with its own argument and result shapes.
- Make the same change in `verify-representations.ts`, written independently as it is now.
- Check that `adapt-lens-result` handles tuple to thin and constructor to thin in all three
  emitters. Go and C convert in `addResultAdapter`. The Wasm wrapper only forwards the call, so
  check that the two shapes really are laid out alike there.
- Update `test/lens-specialization.test.ts`, `test/infer-representations.test.ts` and the
  lens-staging tests for the new rules.

### 4. One `invoke` for each function type (complex)

- Representation inference records, for every function type that reaches a representation or a
  layout, its signature and its one canonical call: thin lens arguments, thin lens result, and the
  `borrowedArguments` of the type. This includes types that only appear inside layouts or other
  signatures, so collect them until nothing new turns up.
- Invoke every member of every such type at that call, as the `boundary` task does now, so that each
  has a variant. The `boundary` calls then reuse it. Check the variant budget (`maxVariants`) on the
  largest example.
- In `lower-concrete.ts`, a type's group has that one contract instead of the contracts collected
  from call sites. `contractKey` sorting and the search for the slot index go away, and `graphKey`
  no longer lists contracts.
- A direct-only member still has no wrapper: its `invoke` field is null.
- Check types whose ABI was never asked for before: a result that never returns, and a native value
  with a lens result, which `nativeCall` rejects if it has no contract for it.
- Update both verifiers. They check that each type record has exactly one entry, and that it follows
  from the type.
- Test the done-when case: compile the formatter alone and with
  `fn on(f: (Float) => String, n: Float) { f(n) }`, and compare the layouts and the formatter's
  concrete IR, ignoring names that hold `graphKey`.

### 5. Simplify the emitters (simple)

- Replace `entries` on `CallableLayout` with one optional wrapper, and the `field` of `invoke` and
  of published calls with the fixed name `invoke`.
- In `c/`, `go/` and `wasm/`, remove the loops over entries and `checkEntry`'s search by field.
- Update the comment in `callable-structure.ts`, which describes numbered entries.

### 6. Measure and document (simple)

- Repeat the measurements of phase 1 and record them here, with the added variants from decision 3.
- Run the runtime-spec tests on C, Go and Wasm.
- Update [hot reload](../hot-reload.md), [the CLI guide](../cli.md) for `--specialize-lenses`, and
  [the caching task](../tasks/module-level-backend-caching.md): function types and
  `canonicalLensPolicies` are no longer program-wide inputs. `errorTypes` needs no entry there
  either if `typeKey` includes `throws`, as it does now.
- Move this plan to `docs/done/`, and remove the task from `docs/tasks/README.md`.

## Risks

- **More code.** Every member of every function type now needs a wrapper and a whole variant, also
  where nothing calls it indirectly. Phase 2 removes the direct-only functions from the member sets,
  which limits this. Phase 6 measures it.
- **Slower calls through values.** Wrapping a scattered lens uses a temporary and writes it back,
  and converting a result may allocate its restore context.
