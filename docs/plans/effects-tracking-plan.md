# Effects tracking

Status: stages 1–7 ([Stages](#stages)) are implemented. Not done: what is under
[Using effects in backends](#using-effects-in-backends), including the native metadata, and
computed constants. Effect names should be settled before a library is published; see
[Decisions to make](#decisions-to-make).

[What exists today](#what-exists-today) describes the compiler before this work.

Sequencing: this work precedes [platforms](platforms-plan.md). Tracking effects on today's builtins
was an intermediate state; the platform migration has since removed it (no effectful builtins remain). The platforms work moves every effect-introducing operation to a
platform; after that, only platforms introduce effects and no effectful builtins remain. The
inference and propagation rules developed here continue to apply.

## Goal

Every function type says which side effects a call may perform, inferred from what it calls, and
every lens type says which effects ending it may perform. The purpose is a contract: a published
library states what each export can do. This is tracking only, like checked errors
([exceptions plan](../done/exceptions-plan.md)): there are no handlers, no resumption and no user-defined operations.

- An effect is a name with no arguments, such as `Stdout`.
- In this phase, only builtins introduce effects. After the platforms work, only authorized platform
  operations introduce effects. Everything else inherits them from what it calls.
- Nothing removes an effect. `try`/`catch` does not, and neither does `inject`.
- Effects do not change evaluation. A program behaves the same with or without them.
- Constants have no effects.
- A function marked `![]` performs nothing observable during a call, including by ending lenses.
- A published library states every effect of every export ([Published libraries](#published-libraries)).
- The playground shows where each effect comes from.
- Backends may later use effects to choose cheaper calling conventions.

## What exists today

| Fact | Consequence for this plan |
| --- | --- |
| Function types carry `needs` and `throws` (`src/frontend/types.ts`) | `effects` is a third property in the same places |
| `throws` is a union row with unique labels and lacks constraints (`src/throws.ts`) | Reusing it would import a limit that effects do not need |
| Builtin errors are one table, `checkedErrors` in `src/runtime-imports.ts` | Builtin effects can be a sibling table |
| `NativeSemantics` has hand-written `suspends` and `hostIo` flags (`src/native-semantics.ts`) | They overlap with effects and must be kept consistent |
| A `const` must be literal data (`constant-literal`, `src/frontend/impls.ts`) | Constants are already effect-free; the rule matters once that restriction is relaxed |
| A lens in a type is a `flow` position (`src/frontend/types.ts`) | Cleanup effects are one more property there, beside `owned` |
| A lens cleanup cannot throw or use a dependency | Effects are the first thing a lens type has to carry about its cleanup |
| There is no step that publishes a library | The full-specification rule needs one, or a checker option |

## Builtin effects

| Effect | Builtins |
| --- | --- |
| `Stdout` | `print`, `write`, `getInput`, `waitKey` |
| `Stdin` | `getInput`, `waitKey` |
| `FileRead` | `readBytes` |
| `FileWrite` | `writeFile`, `writeBytes` |
| `Network` | `listen`, `accept`, `recv`, `send`, `closeHandle` |
| `Spawn` | `spawn` |
| `Channel` | `chanNew`, `chanSend`, `chanRecv` |
| `Sleep` | `sleep` |
| `Random` | `random` (shared generator state, possibly seeded from the clock) |
| `Heap` | `heapsize` (observes allocator state) |

Everything else has none. In particular:

- **Mutation** of locals and through lenses is not an effect. Ownership already tracks it, and it
  is not observable outside the values passed in.
- **Errors and traps** are not effects. `panic` and `assert` stay in `throws`.
- **Allocation and nontermination** are not tracked.

`spawn` performs `Spawn` and also everything its task may perform, so a function cannot hide I/O
by spawning it. Its type is `(() ={!e}> ()) ={!Spawn, !e}> ()`. Both forms need this: the native call, and the `detached` call that
`desugar-plain.ts` rewrites it to. The existing rule that a task cannot throw is unchanged.

## Inference

### Representation: sets with inclusion, not rows

`fn` types gain an effect set: some effect names plus some effect variables. Inference collects
lower bounds, `names ∪ variables ⊆ ε`, instead of unifying rows.

The alternative is to reuse the `throws` machinery with a new row kind. It is less new code, but
rows with unique labels have a known limit ("the one limit" in the exceptions plan): in
`[Stdout, ...e]`, `e` may not contain `Stdout`. Then this would restrict `f` to callbacks that do
not print:

```
fn logged(f) { print("calling")
    f() }
```

Rows that allow repeated labels, as `needs` rows do, would avoid the limit. They still relate rows
by equality, so passing a pure function where an effectful one is expected needs open rows or
widening.

Errors can justify that limit because `catch` removes cases. Effects are never removed, so plain
set union is enough, and it has no failure case during inference.

Rules:

- Each arrow and each lens type has one effect variable. A variable holds a set of names, a set
  of included variables, and optionally an upper bound from an annotation.
- A call adds the callee's effect variable to the enclosing body's.
- Ending a lens adds the lens's effect variable to the enclosing body's.
- Creating a closure performs nothing. Its body's effects go on its own arrow.
- Unifying two arrows merges their effect variables. This over-approximates: a pure closure and a
  printing closure put in one list both read as printing. It never rejects an unannotated program,
  but an annotation can then fail far from the cause: the pure closure no longer fits an `![]`
  parameter. The diagnostic should say where the two were merged.
- An upper bound that is exceeded is the only error (`undeclared-effect`).
- Using a top-level definition as a value instantiates an arrow that can still grow, so a pure
  function fits where an effectful one is expected. Closed arrows in two annotated positions need
  the same treatment `widen` gives `throws`.
- Recursion groups are solved together at the end of the group. Sets only grow and there are
  finitely many names, so a fixed point exists. None of `Later` or `settleGroupThrows` is needed.
- Generalization keeps, for each effect variable in the scheme, its names, the scheme variables it
  includes **and its upper bound**. Intermediate variables are eliminated, and their bounds move to
  the variables they include. Without this, an `![]` function that calls a parameter would accept a
  printing function from another definition or module.

Put this in a new `src/effects.ts` beside `src/throws.ts`.

### Other constructs

- **Dependencies.** An entry's function type carries effects like any arrow. A function using
  `#log` includes the effects of `log` through the dependency row, as it does for throws.
- **Lenses.** See [Lens cleanups](#lens-cleanups).
- **Tests** may perform any effect. So may the file's final entry expression.
- **Modules.** Effects are part of exported schemes, so they appear in interfaces. Type keys
  (`typed-ir.ts`) leave them out, since types that differ only in effects are one type to
  specialization and code generation, and the build cache needed no change.

## Lens cleanups

A lens type carries the effects of ending it. Whoever ends the lens performs them, so a function
handed an owned lens lists what its cleanup does.

- Creating a lens performs its setup. The cleanup's effects go on the lens type, not on the
  creating function.
- Ending a lens adds the type's effects to the body that ends it, at scope exit and when a throw
  leaves the scope.
- Reborrowing (`~x` passed to a borrowing parameter) ends nothing and adds nothing.
- Passing a lens to a `mut ~` parameter moves the obligation: the callee adds the effects when it
  ends the lens.
- A producer that returns a lens it was given includes that lens's effects in its result's,
  beside those of its own cleanup.
- Where two lens values unify, such as in the arms of a branch, their effect variables merge.

So these positions carry effects: `mut ~` parameters and lens results, including those inside
function types. A borrowing `~` parameter does not, since its callee cannot end it. A closure that
captures an owned lens and ends it counts the effects in its own body.

Cleanups still cannot throw or use dependencies.

## Syntax

On function types, effects are marked with `!` inside the existing `={...}>` braces. Lens types
have a [suffix](#lens-types).

| Written | Meaning |
| --- | --- |
| `!Stdout` | one effect |
| `![Stdout, FileRead]` | the same as `!Stdout, !FileRead` |
| `!Io` | an alias, declared `type Io = [Stdout, Stdin]` |
| `!e` or `![...e]` | an effect variable |
| `![Stdout, ...e]` | the same as `!Stdout, !e` |
| `![]` | effect-free |
| no `!` term | effects are inferred |

- **Only `![]` means effect-free.** Leaving effects out never restricts them.
- If there is any `!` term, all of them together are the whole effect set, and the body is limited
  to it. On a top-level definition that set is also what callers see, as for errors.
- Several terms and several variables may be mixed. `![]` beside another `!` term is an error.
- `!e` is separate from a needs or throws variable also called `e`.

```
(Id) ={db: Db, HttpError, !Stdout, !FileRead}> User
(Id) ={db: Db, HttpError, ![Stdout, FileRead]}> User
(a) ={![]}> b
((a) ={!e}> b) ={!Stdout, !e}> b
```

With dependencies and errors forwarded from a callback as well:

```
(Id, (User) ={e, [...x], !f}> b) ={e, db: Db, [NotFound(Id), ...x], !Stdout, !f}> b
```

### Lens types

A lens type's cleanup effects are written after it, marked with `!`.

The forms are the same as those after `={`.

| Written | Meaning |
| --- | --- |
| `~File!FileWrite` | one effect |
| `File/Int!FileWrite` | the same, on the expanded form |
| `~File![FileWrite, FileClose]` | several effects |
| `~File![]` | a cleanup with no effects |
| `~File!e` or `~File![...e]` | an effect variable |
| `~File![FileWrite, ...e]` | names and a variable |
| `~File` | inferred |

`FileClose` is only illustrative; it is not a builtin effect.

The suffix covers the whole lens, so it follows the right side of a `/`. The lexer already splits
`!` from what is around it in each spelling above. The grammar rules are not written: spaced and
applied types lex flat, so `~File(a)!X`, `=File!X`, `/=` and dotted names need checking.

### Inferred effects

An omitted effect set is a fresh variable that the body and the uses may fill. Contract checking
must treat it as open, not as a rigid or empty set.

| Written | Needs | Throws | Effects |
| --- | --- | --- | --- |
| `=>` in a signature or parameter | inferred | inferred | inferred |
| `={}>` | none | none | inferred |
| `={HttpError}>` | none | `HttpError` | inferred |
| `={e}>` | `e` | `e` | inferred |
| `={![]}>` | none | none | none |

A lone `e` therefore does not need to cover effects. A callback's effects are inferred, and
calling it adds them to the caller, so `((a) ={e}> b) ={e}> b` accepts effectful callbacks and
forwards their effects. Existing annotations keep working: this adds no breaking change to them.

In a dependency entry written in a signature, omitted effects are inferred too.

A signature that limits a callback differs from one that forwards its effects:

| Written | Meaning |
| --- | --- |
| `((a) => b) ={!Stdout}> b` | the callback may do at most `Stdout` |
| `((a) ={!e}> b) ={!Stdout, !e}> b` | any callback; the function itself adds `Stdout` |

The first is easy to write when the second was meant, so `undeclared-effect` on a parameter's
effects should suggest an effect variable.

### Type declarations

A declared type has no body to infer from.

- A structural alias is expanded where it is used, so each use in a signature infers its own.
- A nominal type or union case holding a function has nowhere to put an inferred set, so **a `!`
  term is required there** (`![]` or concrete effects). Omitting it is an error
  (`missing-effects`) whose help names `![]`. A `:=` type has no effect parameters, so an effect
  variable there is refused (`open-effects`). This applies to every arrow in the declared
  type, including nested ones. It breaks existing declarations that hold functions, which must be
  updated in stage 2.

Dependency entries and lens types inside such declarations follow the same rule.

### Printing and parsing

- Print an empty closed effect set as `![]`. Omitting it would read back as "inferred". Expect
  churn in snapshots and diagnostics.
- Diagnostics print rigid variables as `!a` (`printType`). Choose another mark first.
- `!` means `dup` in terms. Type grammar is separate, but the lexing of `!Name`, `![...]` and
  `!e` inside braces has not been tried.
- Builtin signatures always state their effects, including the empty set.

## Published libraries

Publishing requires every export to be fully specified, with nothing inferred. Otherwise a change
to a body could silently change what the library promises.

- Applies to every exported item, including `impl` members and exported types, and to every part
  of each signature: parameter and result types, needs, errors and effects.
- Applies at every depth: callbacks, dependency entries, `mut ~` parameters and lens results.
- `=>` and a missing `!` term are therefore not allowed in an export. `={HttpError}>` states no
  effects; it needs `![]` or a list.
- A structural alias that leaves effects out counts as inferred where an export uses it.
- Private definitions, and modules checked for ordinary builds, may still infer.
- The error is `inferred-export`, and its help prints the inferred signature to paste in.

There is no publish step today. Until there is one, this is a checker option:
`laminar check <file> --published`, which checks every type module the file reaches. `where`
constraints cannot be written yet, so they are still inferred, and the offered signature leaves
them out.

## Constants and comptime

`const` items require an empty effect set. Today the literal-data check already guarantees it, so
add the rule to the checker (`effect-in-constant`, beside `requireNoThrows`) and test it at that
level. Do not rely on the syntactic check once it is relaxed.

Relaxing `constant-literal` to allow computed constants is separate work. No effects is necessary
but not sufficient; evaluation would also need:

- no dependencies and no uncaught errors;
- a step and memory limit, since termination is not tracked;
- a result that can be written back as data, with no closures, channels or lenses;
- the same numeric behaviour at compile time as on the target.

Note also that each use of a constant currently makes its value again, so a computed constant
would need to be evaluated once and materialized per use.

## Provenance and the playground

Generalize `src/throw-provenance.ts` to take a case name of either kind. Effects have no `throw`
or `rethrow` sites, only `call` (including `spawn`) and the two kinds listed at the end of this
section. A route ends at a builtin, an
import, a cycle, a declaration, a callback, a lens parameter, a merge, or a value that is not
followed.

**Callbacks.** For

```
fn apply(f) { f() }
fn boom() { throw Boom }
fn h() { apply(boom) }
```

the route says "`h` passes `boom` to `apply`" and continues into `boom`. For an inline closure, it
continues to the sites in its body. A case that reaches a definition only through how its
callbacks are combined ends at `callback`, and one that a signature lists with nothing behind it
at `declared`.

Effects are only known once a group is solved, so bodies record what they did over effect
variables (`src/effect-sightings.ts`), and the graph is worked out for the inspector alone.

In `src/frontend.ts` and `web/App.tsx`:

- Add `effects` and `effectsSpan` to `TopLevelItem`, and abbreviate to `[N Effects]`, clickable
  like `[N Exceptions]`.
- The printer returns the spans of the two lists (`printSchemeSpans`). Effect variables are not
  abbreviated.
- Let each abbreviation expand independently, sharing one route-list component.
- Ending a lens is a second kind of effect site, beside a call. Its route continues into the
  cleanup of the producer, or ends at the parameter or import the lens came from.
- An effect that arrived by merging two types has no call behind it. Record where the merge was.
- Add the effect graph to `Inspection`, including the empty fallbacks in `useInspection.ts`.

As now, items and provenance are only produced for single-file programs.

## Using effects in backends

Per-function TypeScript coloring is deferred to
[its own note](effects-ts-coloring-plan.md). It does not affect the type design.

### C

The [green threads plan](c-green-threads-plan.md) uses stackful tasks, so C functions do not need
coloring. Effects instead **infer the runtime mode**, which then no longer has to be specified:

| Mode | Reference counting | Chosen by |
| --- | --- | --- |
| Sequential | Ordinary | Inferred: no `Spawn` or `Channel` |
| Cooperative | Ordinary | Inferred: `Spawn` or `Channel` is present |
| Parallel, later | Atomic | The user opts in |

- The inputs are the entry's effects, or for a library the effects of all its exports.
- Tasks alone do not need atomic counters. Parallel stays opt-in because it is a performance
  choice that effects cannot make. Opting in changes nothing for a program with no `Spawn`.
- `Channel` without `Spawn` can only deadlock, but needs the cooperative runtime to report it.
- `Sleep` alone stays sequential, so that runtime needs a plain blocking sleep.
- Resolve the mode after checking and before it enters `TargetConfig.features`, so target identity
  and specialization keys see the result.
- This replaces the green threads plan's `--concurrency=off|cooperative|parallel` selection
  (default `off`) with an opt-in for parallelism.

Scanning for task builtins, as the TypeScript backend does today, could give the same answer, so
green threads need not wait for effects. Later, effects might also help omit scheduler
checkpoints.

### Native metadata

Derive `suspends` and `hostIo` in `native-semantics.ts` from the effect table where they agree,
and add a test for the relationship. They are not identical today (`spawn` and `chanNew` are
marked `suspends`; `listen` and `recv` are not), so check each reader before replacing a flag.

## Stages

Each stage leaves `bun run test` and `bunx tsc --noEmit` passing.

1. **Callback provenance for errors.** The fix above, with `apply(boom)` and closure tests.
2. **Syntax and types.** Builtin effect table, `effects` on `fn`, `src/effects.ts`, parser
   (`laminar.cst`, then regenerate), annotations, printing, diagnostics and help text,
   highlighting, the `missing-effects` rule and updating existing declarations. Tests: both list spellings, omitted versus
   `![]`, printed types reading back, inference through direct calls, callbacks, recursion groups,
   dependencies, `spawn` in both modes, builtins used as values, annotation limits, and limits on
   parameters surviving generalization and module boundaries.
3. **Lens effects.** Syntax, `effects` on `flow` positions, and adding them where lenses end.
   Tests: a moved lens, a returned lens, a throw through a lens scope, merged branches, and an
   `![]` function refusing a lens with a printing cleanup.
4. **IR and modules.** `elaborated.ts`, `typed-ir.ts`, `verify-ir.ts` (an effects counterpart of
   `throwsWithin`), specialization, module interfaces and cache keys. Specialization must not
   create instances that differ only in effects, to stay clear of the instance limit. No change to
   generated code.
5. **Published libraries.** The full-specification check.
6. **Constants.** The checker rule.
7. **Provenance and playground.** Effect graph, `TopLevelItem`, panel.

Stages 5 to 7 are independent of each other. Stages 2 and 3 should ship together, since `![]`
does not mean what it says until lenses carry effects. Computed constants, TypeScript coloring and
C mode inference (which depends on green threads) are follow-ups.

## Decisions to make

| Question | Recommendation |
| --- | --- |
| Print `![]` on effect-free arrows? | Yes, so printed types read back with the same meaning |
| Sets or rows? | Sets with inclusion |
| Are the effect names the right granularity? | Settle before any library is published: the names are part of its contract, and splitting one breaks signatures that list it |
| Is `Heap` worth an effect? | Yes, so computed constants cannot observe the allocator |

## Out of scope

Handlers, user-declared effects or operations, effects with arguments, optimizations based on
purity (reordering, deduplication), and effect-based sandboxing of imports.
