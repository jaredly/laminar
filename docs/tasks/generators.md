# Generators

Status: open, 2026-12-25. **Depends on** the [async plan](../done/async-plan.md), at least phases 1 to 5: it settles
how a suspended body is cancelled and unwound on each backend. Split from [async syntax](../done/tasks/async-syntax.md),
which has the original sketch.

## Goal

Write a producer as straight-line code, and let a consumer pull from it:

```laminar
let gen = ~generator(fn (yield) {
    yield(1)
    yield(2)
    true
})
```

The handle carries the message, input, result and error types. Getting the result consumes it, so it cannot
be asked for twice.

## Settled by the async work

- **A generator is an owned lens**, like a task, not a bare linear value. A bare one could not be live across a
  call that throws. Leaving scope ends it.
- **Ending one early is cancellation.** A body waiting in `yield` unwinds by the same reserved throw, and its
  cleanups run. The sketch had `yield` throw a catchable `EndOfInput`; see question 3.
- **Groups compose** as `~(a, b)`, and an owned pair cannot be split.

## To decide

1. **Is `yield` async?** Recommend no. It gives control to the consumer, not the scheduler. If it were `!Async`,
   looping over a pure generator would make the caller async and need a scheduler. But the body can then
   unwind at `yield`, so `yield` still needs the reserved throw. Check that it can be separated from `!Async`.
2. **The body's effects.** They happen during `next`, so the type needs an effect parameter that the sketch lacks. An
   async body makes `next` async. Can a nominal type take an effect parameter today?
3. **Finishing early with a result.** With `EndOfInput`, a body can catch it and still return a result. Is that
   wanted, given that leaving scope unwinds anyway? If so, separate "finish" (catchable) from "leave scope" (not).
4. **The first input.** The first `next(input)` arrives before any `yield` is waiting. JavaScript drops it, which
   is unsound for linear inputs. Recommend passing it to the body as an argument.
5. **Where errors come out.** An owned error can be delivered once. Recommend that `next` reports only `Ended`, and
   the final result call throws the body's error.
6. **Can `yield` escape?** As a function value it can be stored, or called after the generator ends or from inside
   another one. Lending it as a lens prevents that, but then a closure cannot capture it, so
   `forEach(xs, fn (x) { yield(x) })` fails. Find out how common that is before choosing.
7. **Ownership of messages.** Recommend owned only, as for channels, and no separate `OwnedGenerator`. Check what
   happens to a linear message whose `yield` unwinds.
8. **Do we need inputs at all?** Most uses are plain iterators. Consider `Generator(m, r, e)` first, and add inputs later.
9. **A loop form.** Is there syntax for consuming one, or only recursion over `next`?

## Backends

- **Reference and TypeScript:** already run code as JavaScript generators when suspending. A program with only
  generators should not need the scheduler or async entries.
- **Go:** compare `iter.Pull` with a goroutine and two channels. Measure before choosing.
- **C and Wasm:** C needs the separate stacks from [green threads](../plans/c-green-threads-plan.md), but not its
  scheduler. Wasm has nothing yet.

## First step

Mock one on the evaluator with a task and two channels, once async has landed. Write a tree walk, a tokenizer and
a paged fetch with it. Those should answer 1, 6 and 8, which shape everything else. Then write a plan.
