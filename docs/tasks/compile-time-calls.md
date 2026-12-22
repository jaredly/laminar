Opt-in compile-time evaluation of function calls. The main use case is precompiling things like
regexes: parse and build once at compile time, not on every run.

```laminar
comptime fn compile(pattern: String) -> Regex { ... }

fn isDate(s) { matches(compile("\\d{4}-\\d\\d-\\d\\d"), s) }  // `compile` runs at compile time
```

Depends on [caching computed constants](cache-computed-consts.md). Builds on
[computed constants](computed-consts.md).

- Only annotated functions are evaluated, and only at calls whose arguments are all statically known:
  literals, constants, and results of other such calls. Other calls to the same function are ordinary
  calls at runtime.
- The syntax is open. `comptime fn` is a placeholder. `#name` already means a need, so avoid `#inline`,
  and "inline" suggests something else anyway.
- An annotated function has the same restrictions as a constant initializer: no effects and no
  needs. Check this at the definition.
- Reuse the constant evaluator, value encoding and builders. Arguments and results must be storable as
  data, so closures, lenses, linear values and host resources are out. A regex has to be represented
  as data (an AST or state table), not as a closure.
- Cache results by the arguments plus everything the function transitively depends on. Editing the
  function or a helper must update every folded call, including under hot reload.

Open questions:

- What happens when a static call fails to evaluate (throws, traps, exceeds its budget, or returns
  something unstorable)? Proposed: compile error, since the annotation asked for it. A bad regex
  then fails the build. An error that the caller catches should probably leave the call for runtime.
- Is the result shared or rebuilt? To be worth it for regexes, the value should be built once per
  loaded program and shared, like a constant. That fits dual mode. Pure mode has no shared values:
  either rebuild a fresh value at each execution (no evaluation, but still allocation), or let
  `comptime` be dual-mode only, like `const`.
- Do folded results need a size limit beyond the constant budgets?

Note that in dual mode `const re = compile("...")` already does this today. This task adds the inline
form, and lets a library ask for it without every caller declaring a constant.

Not in scope: folding unannotated calls, folding operators on literals, and partially evaluating
functions with unknown arguments.
