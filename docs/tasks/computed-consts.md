Currently, toplevel `const` values can only be literals.
I want to open up the door to 'computed constants'. These constants should be computed at compile-time. As a first pass, we can say they compute with the reference evaluator.

This also means that I want to change the way toplevel consts are represented. I think they're currently just zero-arg functions. But that prevents the compiler backends from doing useful things like constant folding if they want to.

Note that:
- constants are shared and immutable, with permanently rooted storage that is never garbage-collected while the program is loaded; a read does not create an owned copy, and assigning a constant vector to a local does not make it mutable
- a computed constant cannot call any functions that have !Effects (the constants are evaluated in a platform-less context).
- if an error escapes a computed constant during evaluation, it aborts at compile-time
- in strict mode, it's a type error if an error can escape a computed constant; calls whose errors are handled inside the initializer are allowed
- top-level `const` is a dual-mode feature. Pure mode has no shared values, so it does not support top-level constants at all: `const` at file scope or in an `impl` is the checker error `pure-constant` there, with help to write a zero-argument `fn` or use dual mode. There are no special cases (no dup-required rule, no copy on read, no literal-only exception). The mode is program-wide, so a `const` in an imported module is rejected in a pure program too, at its declaration. Platform apps that supply constant value requirements (`fps :: U32` with `const fps = 8`) are dual.

Plan: [Compile-time computed constants](../plans/computed-consts.md).
