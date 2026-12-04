# Effects tracking

Status: proposed. The surface syntax is decided ([Syntax](#syntax)). Open questions are under [Decisions to make](#decisions-to-make).

## Goal

Every function type says which side effects a call may perform, inferred from what it calls. This
is tracking only, like checked errors ([exceptions plan](../done/exceptions-plan.md)): there are
no handlers, no resumption and no user-defined operations.

- An effect is a name with no arguments, such as `Stdout`.
- Only builtins introduce effects. Everything else inherits them from what it calls.
- Nothing removes an effect. `try`/`catch` does not, and neither does `inject`.
- Effects do not change evaluation. A program behaves the same with or without them.
- Constants have no effects.
- The playground shows where each effect comes from.
- Backends may use effects to choose cheaper calling conventions.

## What exists today

| Fact | Consequence for this plan |
| --- | --- |
| Function types carry `needs` and `throws` (`src/frontend/types.ts`) | `effects` is a third property in the same places |
| `throws` is a union row with unique labels and lacks constraints (`src/throws.ts`) | Reusing it would import a limit that effects do not need |
| Builtin errors are one table, `checkedErrors` in `src/runtime-imports.ts` | Builtin effects can be a sibling table |
| `NativeSemantics` has hand-written `suspends` and `hostIo` flags (`src/native-semantics.ts`) | They overlap with effects and must be kept consistent |
| A `const` must be literal data (`constant-literal`, `src/frontend/impls.ts`) | Constants are already effect-free; the rule matters once that restriction is relaxed |
| The TypeScript backend is either wholly generator-based or wholly direct (`src/backends/ts/lower.ts`) | Per-function coloring is the main performance opportunity |
| `rt.call` accepts both generators and plain results (`src/backends/ts/runtime.ts`) | A suspending caller can already call a direct function |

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

Errors can justify that limit because `catch` removes cases. Effects are never removed, so plain
set union is enough, and it has no failure case during inference.

Rules:

- Each arrow has one effect variable. A variable holds a set of names, a set of included
  variables, and optionally an upper bound from an annotation.
- A call adds the callee's effect variable to the enclosing body's.
- Creating a closure performs nothing. Its body's effects go on its own arrow.
- Unifying two arrows merges their effect variables. This over-approximates: a pure closure and a
  printing closure put in one list both read as printing. It never rejects an unannotated program.
- An upper bound that is exceeded is the only error (`undeclared-effect`).
- Using a top-level definition as a value instantiates an arrow that can still grow, so a pure
  function fits where an effectful one is expected. Closed arrows in two annotated positions need
  the same treatment `widen` gives `throws`.
- Recursion groups are solved together at the end of the group. Sets only grow and there are
  finitely many names, so a fixed point exists. None of `Later` or `settleGroupThrows` is needed.
- Generalization keeps, for each arrow in the scheme, its names and the scheme variables it
  includes. Intermediate variables are eliminated.

Put this in a new `src/effects.ts` beside `src/throws.ts`.

### Other constructs

- **Dependencies.** An entry's function type carries effects like any arrow. A function using
  `#log` includes the effects of `log` through the dependency row, as it does for throws.
- **Lens cleanups.** Unlike errors and dependencies, effects are allowed. They count toward the
  function that creates the lens. A function that only receives and ends the lens does not list
  them; see the coloring caveat below.
- **Tests** may perform any effect. So may the file's final entry expression.
- **Modules.** Effects are part of exported schemes, so they must appear in interface
  serialization, type keys (`typed-ir.ts`) and build cache hashes.

## Syntax

Effects are marked with `!` inside the existing `={...}>` braces.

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

### Type declarations

A declared type has no body to infer from.

- A structural alias is expanded where it is used, so each use in a signature infers its own.
- A nominal type or union case holding a function has nowhere to put an inferred set, so **a `!`
  term is required there** (`![]`, an effect variable, or concrete effects). Omitting it is an
  error (`missing-effects`) whose help names `![]`. This applies to every arrow in the declared
  type, including nested ones. It breaks existing declarations that hold functions, which must be
  updated in stage 2.

Dependency entries inside such declarations follow the same rule.

### Printing and parsing

- Print an empty closed effect set as `![]`. Omitting it would read back as "inferred". Expect
  churn in snapshots and diagnostics.
- Diagnostics print rigid variables as `!a` (`printType`). Choose another mark first.
- `!` means `dup` in terms. Type grammar is separate, but the lexing of `!Name`, `![...]` and
  `!e` inside braces has not been tried.
- Builtin signatures always state their effects, including the empty set.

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

Generalize `src/throw-provenance.ts` to take a case name of either kind. Effect sites are simpler:
only `call` (including `spawn`), with no `throw` or `rethrow`. A route ends at a builtin, an
import, a cycle, a declaration, or a callback.

**Callbacks need a new leaf, and errors need it too.** Today, for

```
fn apply(f) { f() }
fn boom() { throw Boom }
fn h() { apply(boom) }
```

the route for `Boom` in `h` goes to `apply` and ends as `declared`, which the panel words as
"declares it in its signature but never throws it". That is wrong, and for effects (printing
callbacks, `spawn`) it would be common. When a case reaches a call through the callee's variable,
record which argument or dependency supplied it, so the route can say "`h` passes `boom` to
`apply`" and continue into `boom`. For an inline closure, continue to the sites in its body.
Fix this first, on errors alone.

In `src/frontend.ts` and `web/App.tsx`:

- Add `effects` and `effectsSpan` to `TopLevelItem`, and abbreviate to `[N Effects]`, clickable
  like `[N Exceptions]`.
- Replace `abbreviateThrows`' search for the last bracket in the braces (`lastBracket`). With a
  second bracketed list it would pick the wrong one. Have the printer return the spans.
- Let each abbreviation expand independently, sharing one route-list component.
- Add the effect graph to `Inspection`, including the empty fallbacks in `useInspection.ts`.

As now, items and provenance are only produced for single-file programs.

## Using effects for async compilation

A target profile lists which effects suspend. Inference never depends on this; only backends do.

| TypeScript host | Suspending effects |
| --- | --- |
| Synchronous (Node, Bun) | `Channel`, `Sleep` |
| Cannot block (browser) | `Channel`, `Sleep`, `Stdin` |

`Network` would join these when TypeScript supports sockets. `Spawn` is not listed, because
spawning only queues a task, but a program that spawns still needs `main` run by the scheduler.

### TypeScript

A function is a generator only if its arrow's effects include a suspending one.

- **Color by the arrow's type, not the body.** Where inference merged a pure closure with a
  suspending one, both are generators, so every value at a given type agrees.
- A generator may call a direct function through `rt.call` as it does now. Static knowledge also
  lets it call a known direct function without `rt.call` or `yield*`.
- A direct function can only call arrows with no suspending effect, so it never receives a
  generator. Debug mode should assert this.
- **Generic effect variables.** TypeScript output is not monomorphized, so `map(f)` is one
  function for every `f`. First version: if an arrow has an effect variable and the program
  suspends anywhere, it is a generator. Later: emit direct and generator copies where measurements
  justify it.
- **Lens finishes.** A cleanup with a suspending effect can be run by a function that does not
  list it. First version: such a program falls back to whole-program suspending mode.
- **Spawners are over-colored.** A function that only spawns a blocking task includes that task's
  effects, so it becomes a generator. This is safe. Recording task effects separately could fix it
  later.
- The runtime's `suspending` option currently picks one convention for natives, `inject`,
  `supply` and lens helpers. Each needs to follow the color of the value it handles. This is the
  bulk of the backend work.
- A useful side effect: a library module could export non-suspending functions even if other
  code in it uses tasks (today `ts-export` rejects the combination).

Measure the gain on a task program with a hot pure loop before doing the finer refinements.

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
   dependencies, `spawn` in both modes, builtins used as values, and annotation limits.
3. **IR and modules.** `elaborated.ts`, `typed-ir.ts`, `verify-ir.ts` (an effects counterpart of
   `throwsWithin`), specialization, module interfaces and cache keys. Specialization must not
   create instances that differ only in effects, to stay clear of the instance limit. No change to
   generated code.
4. **Constants.** The checker rule.
5. **Provenance and playground.** Effect graph, `TopLevelItem`, panel.
6. **TypeScript coloring.** Target profile and per-function color, checked by running the existing
   task corpus under Bun and Node against the evaluator, comparing output order.

Stages 4 and 5 are independent of 6. Computed constants, two-copy generics and C mode inference
(which depends on green threads) are follow-ups.

## Decisions to make

| Question | Recommendation |
| --- | --- |
| Print `![]` on effect-free arrows? | Yes, so printed types read back with the same meaning |
| Sets or rows? | Sets with inclusion |
| Are the effect names the right granularity? | Start with the table above. `Network` could split into waiting and non-waiting parts later |
| Is `Heap` worth an effect? | Yes, so computed constants cannot observe the allocator |
| May lens cleanups perform effects? | Yes, with the TypeScript fallback |

## Out of scope

Handlers, user-declared effects or operations, effects with arguments, optimizations based on
purity (reordering, deduplication), and effect-based sandboxing of imports.
