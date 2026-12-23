# Provisional plan: Per-definition integers for the TypeScript backend

Status (2026-12-01): **Deferred pending demonstrated need.** This proposal was
split out of Phase 7 of the [TypeScript backend plan](../done/ts-codegen-plan.md).
It is optional follow-up work, not a prerequisite for that plan's remaining
phases or for shipping the backend. Phase numbers in the main plan are retained
for continuity; Phase 8 is next.

## When to revisit

Whole-program integer selection already works through `compileTs` options and
the `// laminar: ints exact` (or `default`) file pragma. Keep using that until a
real program needs default and exact `Int` representations within the same
compilation. For example, revisit if profiling shows an unacceptable cost from
whole-program exact mode and a measured benefit from keeping only selected
definitions exact, or if a concrete integration requires mixed representations.
Record the motivating program and why whole-program selection is insufficient
before committing to implementation. There is no scheduled implementation date;
the syntax and adapter design below remain provisional.

## Proposed design

**Per definition or module (former Phase 7).** A top-level definition, including its
nested functions, can be marked exact. Laminar has no modules yet
(`docs/module-system-options.md`), so module opt-in means marking every
definition in a file until it does. The syntax is undecided. The mark must
reach typed IR (for example, `IRUnit.ints`); targets with 64-bit `Int` ignore
it.

The work here is the **boundary**: a call or definition reference between exact
and default code has one `Int` representation on each side. The compiler
inserts adapters chosen from the static type:

| Crossing type                                            | Adapter                                                                                                 |
| :------------------------------------------------------- | :------------------------------------------------------------------------------------------------------ |
| `Int`                                                    | `BigInt(n)` one way; the other way traps with `int-range` if the value doesn't fit                      |
| tuple or record                                          | rebuild, adapting each part                                                                             |
| lens                                                     | a lens that converts on `peek` and `replace`                                                            |
| function                                                 | a wrapper that adapts arguments and results, including lens arguments                                   |
| type parameter                                           | none: parametric code never inspects the value, and its numeric dictionary comes from the instantiation |
| vector, nominal type, union, or channel containing `Int` | rejected at first with an `int-boundary` diagnostic                                                     |
| `Int` in dependencies or thrown errors                   | rejected at first                                                                                       |

The rejected cases would need a deep copy, which is wrong for a mutable or
borrowed value, or a wrapper of their own. Relax them only when a real program
needs it. Adapting a function or lens must preserve its affine use and
`finish`.

A value too large for a default `Int` can't cross into default code as an
`Int`, so every function that handles it must be exact.

If these boundaries prove too restrictive, the alternative is a distinct 64-bit
signed type (`I64`). The checker would then track the difference through
containers and generics with explicit conversions, but it is a language change
for every target.

## Implementation, if needed

1. Confirm the motivating use case and reassess these boundaries against it.
2. Choose per-definition syntax and carry its integer mode into typed IR.
   Nested functions inherit the enclosing definition's mode; define how marks
   interact with the whole-program option and file pragma.
3. Lower each definition in its selected mode and adapt calls and first-class
   definition references in both directions, including numeric dictionaries.
4. Diagnose unsupported boundaries before emission. Preserve affine use,
   cleanup ordering, and lens `finish` behavior through wrappers.
5. Add the validation below and document the supported boundaries.

If activated, use a new clean-context subagent for this work and make a separate
commit after completing its gate, following the main plan's phase workflow.

## Completion gate, if activated

- Every supported adapter works in both directions: scalar `Int`, tuple,
  record, lens, and function (including lens arguments and results).
- Parametric values and numeric dictionaries retain the correct arithmetic
  semantics across calls and first-class references.
- Every rejected boundary has a diagnostic test, including `Int` in vectors,
  nominal types, unions, channels, dependencies, and thrown errors.
- Exact-to-default conversion traps with `int-range` outside the safe range;
  safe limits cross correctly.
- Function and lens adapters preserve affine use and restoration on normal and
  throwing paths.
- A mixed-mode program strictly type-checks and matches the evaluator under
  both Bun and Node. Existing whole-program default and exact gates still pass.
