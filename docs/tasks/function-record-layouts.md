# Make function record layouts depend only on the type

Status: open. Useful by itself, and removes an obstacle to
[reusing inferred and lowered modules](module-level-backend-caching.md).

## Problem

In C, Go and Wasm a function value is a record: an environment, a dispose pointer, and an `invoke`
code pointer for indirect calls. All values of one function type share a layout, because code like
this accepts any of them:

```laminar
fn on(f: (Float) => String, n: Float) { f(n) }
```

`invoke0` is in the layout only if something in the program calls that type indirectly. So adding `on`
changes the layout of every `(Float) => String`, including in modules that have nothing to do with it.

This reaches even code that only makes direct calls. Lowering turns a call of a known function into
`make-callable` and then a direct call, and the unneeded function value has the record's layout. The Float
formatter's `display` calls its helper `displayOther`, a `(Float) => String`, so its concrete IR changes
when a program adds `on`. The call itself stays direct. Whether the emitted code changes too has not been
checked.

## Proposal

1. **Make no function value for a direct call.** When the callee is known and its value is used for
   nothing else, lower the call without `make-callable`. The formatter then does not mention the record at
   all, and later stages have less to process. A callee with captures still needs its environment.
2. **Always include `invoke0`.** The layout of a type without lens arguments then depends only on the
   type.

Do 1 first and measure. It may be all that the formatter needs; 2 is for modules that store, pass or
receive functions.

## Is one `invoke` enough?

From reading the code, yes for an ordinary build. Confirm it over the examples before starting 2.

- **Lent arguments** follow from the type (`borrowedArguments`). The exceptions in `IRFunction.handed` apply
  only to calls whose callee is known, so never to an indirect call.
- **Lenses to tuples** can be passed whole or as a pointer for each part. `canonicalLensPolicies` picks
  one form for each function type, so one `invoke` is enough, but it picks by reading the body of every
  function of that type. The form therefore still depends on the whole program.
- **`--specialize-lenses`** can add variants. It may keep adding `invoke` fields.

## Decision needed: tuple lenses

- Leave them as they are. Types with such arguments keep a program-wide dependency, which a module cache
  has to record.
- Always pass them whole. Hot reload does this already (`replaceable`), so that editing a body does not
  change how a function is called. Calls that pass tuple lenses may get slower; measure before choosing it.

## Costs to check

- One more pointer in each function value, only for types that are never called indirectly today.
- Code size and compile time: filling in `invoke0` may keep adapter functions that are dropped now. Step 1
  limits this, since the function values of direct calls are gone.

Neither step makes concrete code reusable alone: code names still contain `graphKey`, a hash of the whole
program. The caching task covers that.

## Done when

- A direct call of a known function without captures makes no function value in the concrete IR.
- Adding an indirect call of a type without lens arguments changes no layout in unrelated code. Test this
  with the formatter and the `on` program above.
- The concrete IR verifier checks the new rules, and the runtime-spec tests pass on C, Go and Wasm.
- Code size, compile time and the function call benchmarks are compared before and after.

## Plan

Tuple lenses are decided: calls through a function value always pass them whole. See the
[implementation plan](../plans/function-record-layouts.md).
