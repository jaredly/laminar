Currently, toplevel `const` values can only be literals.
I want to open up the door to 'computed constants'. These constants should be computed at compile-time. As a first pass, we can say they compute with the reference evaluator.

This also means that I want to change the way toplevel consts are represented. I think they're currently just zero-arg functions. But that prevents the compiler backends from doing useful things like constant folding if they want to.

Note that:
- a computed constant cannot call any functions that have !Effects (the constants are evaluated in a platform-less context).
- if a computed constant throws, it aborts at compile-time
- in --strict mode, it's a type error for a constant to call a function that can throw an error

Plan: [Compile-time computed constants](../plans/computed-consts.md).
