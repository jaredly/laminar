# Invalid focus projection on host-provided nominal records

**Status:** fixed

Specialization now retains the constructor metadata of nominal wrappers referenced by surviving IR,
including wrappers nested in their payloads. The verifier still checks the same projection paths.
The game-2d regressions cover direct access, equivalent destructuring, and borrowed field mutation.

## Problem

Before the fix, reading a field directly from a nominal record that arrived from a platform boundary
failed to compile with `error [invalid-ir]: Invalid focus projection`. For example, an application
using the `local:game-2d` platform could not write `input.dt` or `input.quit`; it had to destructure
the record (`let { dt, quit } = input`) or pass it to a helper that destructured it.

This is a compiler bug, not a language limitation. The checked program is valid, and the same field
access works in other contexts. The error only appears when specialization prunes the constructor
information that the IR verifier needs to interpret the nominal-record field projection.

## Reproducer

Using the `game-2d` example platform (`examples/platforms/game-2d`), save this as an app next to
`apps/empty.lm`:

```laminar
// laminar: dual
app { pf: platform "../platform" }
type State := {ticks: Int}
width :: U32
const width = 64
height :: U32
const height = 64
title :: String
const title = "focus repro"
fps :: U32
const fps = 60
init :: () ={![]}> State
fn init(): State { State.{ticks: 0} }
step :: (~State, Input) ={![]}> ()
fn step(~state: ~State, input: Input) {
    if input.quit then { () } else { () }
    state.ticks := dup(~state.ticks) + 1
    ()
}
draw :: (State) ={!Draw.Draw}> ()
fn draw(state: State) { Draw.clear(Draw.black()) }
done :: (State) ={![]}> Bool
fn done(state: State): Bool { state.ticks >= 3 }
```

From the repository root:

```sh
bun run laminar build examples/platforms/game-2d/apps/focusrepro.lm --target c -o /tmp/focusrepro
```

Before the fix: compilation failed with `error [invalid-ir]: Invalid focus projection`.

With the fix: the app builds and runs, with `input.quit` equivalent to the destructured
`let { quit } = input; if quit ...` version.

Any target that went through specialization and record erasure was affected; the failure was
target-neutral and occurred before the C backend. The game-2d example previously worked around it
by destructuring `Input`.

## Root cause

The failing focus path is `["*", "quit"]` (or `["*", "dt"]`) on the nominal type `Input`:

1. Direct field access on a nominal record lowers to a `move` from a `SlotRef` whose path begins with
   the implicit wrapper unwrap step `UNWRAP` (`*`), followed by the field name. `State`-style field
   accesses work because the constructor scheme for `State` survives specialization: the app
   constructs `State.{...}` in `init`, so an IR `construct`/`constructor` pattern references its
   constructor definition and specialization marks it used.
2. `Input` is supplied by the host at the platform boundary and is never constructed or explicitly
   pattern-matched in this app. Specialization's import filter in `specializeOptimizedProgram`
   (`src/specialize/specialize.ts`, around lines 380–400) keeps constructor schemes only for
   `retainsOpaque`, `usedImports` entries referenced by IR instances, or types found in `others`
   patterns (`unwrappedTypes`, around line 178). A direct field projection has no instruction
   referencing the constructor scheme, so `constructor/.../Input/@.../Input` is dropped from
   `lowered.imports`.
3. `eraseRecordForms` calls `verifyTypedProgram(program, ...)` unconditionally
   (`src/lowering/erase-records.ts:50`) because its position-collection traversal requires
   verification even when `LAMINAR_VERIFY_IR` is off. In `verify-ir.ts:819`, `focus` computes the
   field type with `placeComponent` from `src/typed-ir/place-semantics.ts`. For `type.tag === 'con'`,
   `placeShape` calls `wrapperStep` (`src/typed-ir/typed-ir.ts:446`), which calls
   `constructorsOfType(imports, type.name)` and `nominalCase` to resolve the wrapper's single case.
   With the constructor scheme pruned, `wrapperStep` returns `undefined`, so the verifier reports
   `Invalid focus projection`.

This explains why destructuring avoids the error: lowering a record pattern on a nominal type wraps
it in a constructor pattern carrying the constructor `instance`, which makes specialization keep the
constructor scheme.

## Fix

Keep the constructor schemes that surviving IR needs to interpret nominal-record projection paths and
wrapper steps. In `specializeOptimizedProgram`, extend the import-retention filter beyond
`unwrappedTypes`'s `others` scan so constructor schemes are kept for nominal wrapper types whose
unwrap step is present in a surviving `SlotRef` path (or for all nominal wrapper types referenced by
surviving units and their slot paths). Do not weaken the verifier: its requirement for constructor
metadata is correct, and skipping it would hide genuinely invalid projections.

Check the same retention issue for the post-specialization stages that need wrapper metadata
(`lowerNeeds`, union erasure, record erasure, representation/layout lowering), and verify with
`LAMINAR_VERIFY_IR=1` so a missing import fails at the earliest point.

## Done when

- The reproducer above compiles and produces the same headless/window behavior as its destructured
  equivalent.
- Direct field access, destructuring, and lens mutation over host-provided nominal records all work.
- A regression test covers a platform app that only field-projects a host-provided nominal record
  (no local construction or destructuring), and a focused specialization/record-erasure test asserts
  the specialized program retains the needed constructor scheme.
- Tests pass for the relevant targets (including C for game-2d and the target-neutral compiler
  tests); update or remove the game-2d destructuring workaround comments where appropriate.
