# Is per-function async coloring worth it in TypeScript?

The TypeScript backend emits a program either entirely as generators or entirely as direct code. A task
program therefore pays for generators even in pure loops. The retired
[coloring plan](../done/effects-ts-coloring-plan.md) would have mixed the two.

**Do only the measurement:** compile a task program such as `examples/platforms/async-demo`, hand-edit the
output so its hot pure loop is direct, and compare times under Bun and Node.

If the gain is small, close this. If it is large, write a new plan. It should use runtime-service metadata
to decide what suspends, and must solve generic functions such as `map(f)`, where one emitted function
serves both suspending and direct callers.
