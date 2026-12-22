Currently, toplevel `const` values can only be literals.
I want to open up the door to 'computed constants'. These constants should be computed at compile-time. As a first pass, we can say they compute with the reference evaluator.

This also means that I want to change the way toplevel consts are represented. I think they're currently just zero-arg functions. But that prevents the compiler backends from doing useful things like constant folding if they want to.

Note that:
- constants are shared and immutable, with permanently rooted storage that is never garbage-collected while the program is loaded; a read does not create an owned copy, and assigning a constant vector to a local does not make it mutable
- a computed constant cannot call any functions that have !Effects (the constants are evaluated in a platform-less context).
- if an error escapes a computed constant during evaluation, it aborts at compile-time
- in strict mode, it's a type error if an error can escape a computed constant; calls whose errors are handled inside the initializer are allowed

Plan: [Compile-time computed constants](../plans/computed-consts.md).
