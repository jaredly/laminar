I think we need to get serious about async.
Currently there's like some half-implemented async stuff that differs by backend; generators for javascript, green threads for go, nothing yet for c.

I want us to be conceptually similar to our exception handling (see docs/done/tasks/try-syntax.md) where the default experience is 'imperative style', and there's special syntax for dealing with the value.
I think we want a builtin effect for `!Async`.

I also want to have a solid story for generators.

So anyway, when you have a function `foo` that's async (is inferred with the builtin effect `!Async`), calling it `foo()` suspends computation and waits for the result.
*but* you can do `async foo()` which gives you a `Task<T, Err>`.
In this way, it's the dual of javascript, where the default is Promise, and to suspend you need the special syntax `await`.


Thinking about generators... here's what it might look like: `Generator<MessageType, InputType, ResultType, ErrorType>`

So you can do like `generator.next(())` (assuming InputType is ()) which has type `(InputType) ={!Async, Ended, ErrorType}> MessageType` (Ended means the generator has no more values for you).
And `Generator.value(generator)` consumes the generator and gives you the owned ResultType (or throws ErrorType). If the generator is waiting on a yield, the yield (and any subsequent) throws `EndOfInput`. If that error is not caught, the EndOfInput bubbles up here.
ayyy I love that linearity allows us to just rule out 'trying to get the result multiple times'

Annnd to produce a generator you can call like
`generator(fn (yield) {
    yield(1)
    yield(2)
    true
})` and the `yield` function would have effect !Async, and the function `generator` has type `(((MessageType) ={!Async, EndOfInput}> InputType) ={ErrorType}> owned ResultType) => Generator<MessageType, InputType, ResultType, ErrorType>`

and then something like
```
impl Generator {
    next :: (mut ~Generator<m, i, r, e>, i) ={!Async, Ended, e}> m
    hosted fn next(gen, value)

    value :: (mut Generator<m, i, r, e>) ={!Async, e}> r
    hosted fn value(gen)
}
```

I'm thinking Generator would probably be linear?

I'm not sure about whether InputType or MessageType would be mut or shared. Maybe we'd just have two kinds? Like `Generator` and `OwnedGenerator` or something. Because we don't have mut/shared polymorphism, and I'm pretty sure I don't want that complexity.

Plan: [`docs/done/async-plan.md`](../async-plan.md). Generators follow in [their own task](../../tasks/generators.md).
