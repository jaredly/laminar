# Per-function async coloring in TypeScript

> **Retired 2026-12-22, not implemented.** The table below names built-in effects, which no longer exist:
> platforms declare them now. What suspends comes from validated runtime-service metadata. The one useful
> next step is a [measurement task](../tasks/ts-async-coloring-measurement.md).

Status: deferred. Depends on [effects tracking](effects-tracking-plan.md).

Today the TypeScript backend is either wholly generator-based or wholly direct. Effects could make
a function a generator only if it may suspend.

A target profile lists which effects suspend. Inference never depends on this; only backends do.

| TypeScript host | Suspending effects |
| --- | --- |
| Synchronous (Node, Bun) | `Channel`, `Sleep` |
| Cannot block (browser) | `Channel`, `Sleep`, `Stdin` |

`Network` would join these when TypeScript supports sockets. `Spawn` is not listed, because
spawning only queues a task, but a program that spawns still needs `main` run by the scheduler.

## Open problem: generic functions

TypeScript output is not monomorphized, so `map(f)` is one function for every `f`. The first idea
was to make it a generator whenever the program suspends anywhere, and to color everything else by
its arrow's type. That is wrong: a caller of `map(pureFn)` has no suspending effect, so it would be
direct and receive a generator. Options:

- **Propagate the color** to every caller of an effect-generic function. Safe, but may lose most of
  the gain.
- **Emit direct and generator copies**, chosen at each use.
- **Drain at runtime:** a direct caller runs a returned generator to completion. Unknown callees
  need an `isRun` check.

## Other points

- Color by the arrow's type, not the body, so that closures merged with suspending ones agree. A
  top-level function used as a value can still be direct where a suspending arrow is expected;
  `rt.call` accepts both.
- A generator can call a known direct function without `rt.call` or `yield*`.
- Lens types carry cleanup effects, so a lens finish can be colored like a call.
- A function that only spawns a blocking task includes that task's effects, so it becomes a
  generator. This is safe. Recording task effects separately could fix it.
- The runtime's `suspending` option picks one convention for natives, `inject`, `supply` and lens
  helpers. Each needs to follow the color of the value it handles. This is the bulk of the work.
- A library module could then export non-suspending functions even if other code in it uses tasks
  (today `ts-export` rejects the combination).

## First step

Before designing further, hand-edit one compiled task program so that its hot pure loop is direct,
and measure the gain.

Check the result by running the existing task corpus under Bun and Node against the evaluator,
comparing output order.
