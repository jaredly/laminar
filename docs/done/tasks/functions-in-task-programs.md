# Let functions cross in TypeScript programs that use tasks

Status: open. From the [declarative UI note](../../spikes/declarative-ui.md#signatures-the-boundary-rejects). Left open by
decision 6 of [functions across the TypeScript boundary](../ts-boundary-functions-plan.md).

## Problem

If a program uses a task or channel anywhere, every function type at its boundary is rejected with
`boundary/async-function`. The TypeScript backend compiles such a program entirely to generators, so calling one of its
functions returns an unstarted generator. `usesTasks` (`src/execution-behavior.ts`) looks at every unit, reachable or
not, because the backend makes the same choice from the same test.

For a UI platform this means one timer in the application stops every button from working.

## Goal

A program that uses tasks can pass the host functions that do not suspend, and the host can call them. Functions that
do suspend may stay rejected.

## A likely approach

A task operation carries an effect where the platform declares one, as in `Clock.pause :: (Int) ={!Pause}> mut ()`. So
a handler typed `={![]}>` should never suspend, even in a program that uses tasks. It is still *compiled* as a
generator, but running it should finish in one step.

1. **Admit** a function type whose closed effect row has no suspending effect. First check that a platform cannot
   declare a suspending service without an effect. If it can, reject that declaration or treat it as suspending here.
2. **Call** it by running the generator to completion, and trap if it ever yields.
3. **Keep** `boundary/async-function` for functions that can really suspend, and name the effect in the message.

The open question is where step 2 lives:

- **`values.call(f, ...args)`**, only in programs that use tasks. Simple and honest, but host code then depends on
  whether the application uses tasks, which a platform author cannot know. A platform would have to use it always.
- **Make the closure directly callable** when it is created with a non-suspending type. The host's code stays the
  same. Laminar code calls the same closure with `yield*`, so the closure needs two ways in, or the call sites need to
  know which kind they have.
- **Compile non-suspending functions as plain functions.** The best result, and it would remove the generator cost
  from pure code too. It is the largest change, and generic functions such as `map(f)` make it hard. See
  [measuring async coloring](../../tasks/ts-async-coloring-measurement.md).

I would try the second, and only move to the third if that measurement justifies it.

Functions the host passes *in* also need checking: Laminar would call an ordinary JavaScript function with `yield*`.

## Also decide

- **Calls while the scheduler is running.** An event can arrive while a task is parked. A handler that never suspends
  could run between steps, but it might write a model that a parked task has borrowed. The simple rule is that a
  handler may run only when no entry is active, as now.
- **Handlers that start tasks**, such as a click that starts a request. Leave these out. The UI design has the view
  declare its requests instead.

## Done when

- A platform with a task service and a view holding `={![]}>` handlers builds and runs on `ts-node` and
  `ts-browser`, ordinary and optimized, with the same host code as a program without tasks.
- A function whose effects include a suspending one is rejected, and the message says which effect.
- Programs without tasks generate the same output as before.
