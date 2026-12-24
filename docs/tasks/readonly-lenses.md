I think we need an `immutable lens` type.

Current types of variables in laminar (mode:dual) are:
- mut v : an owned, mutable (via lenses) variable.
  - can be lent out via lens
  - can change type via lens update
  - can only be 'consumed' once (used by-reference outside of a lens)
- v : a shared, readonly, garbage-collected (refcounting) variable.
  - cannot be lensed
  - cannot be mutated
  - can be used by-reference any number of times
- ~v : a mutable lens
  - can be sub-lensed
  - can change type
  - can be mutated
- mut ~v : an *owned* mutable lens
  - same as a mutable lens, but can also be passed into a closure
  - cleanup/destructors happen at the end of the current scope
There's also linear types (cannot be dup'd), and a distinction between 'once', 'linear', and 'normal' (repeat callable) first-class functions.

I'm thinking it would be good to have the concept of an 'immutable lens', and in fact I might want that to be the default.
- current `mut ~v` would be called `my ~v` (owned lens). owned lenses are always mut, to keep things simple.
- current `~v` becomes `mut ~v`
- new `~v` becomes 'immutable lens'

Here's why you might want an immutable lens: to be able to declare in the function's signature that you're not going to
mutate the provided lens value. For example, this game loop:
```
fn step(state: mut ~State) ...
fn draw(state: ~State) ...

fn loop() {
  let mut state = init()
  while (true) {
    step(~state) // mutable lens
    draw(~state) // immutable lens
  }
}
```
Draw should never mutate state, but it would be handy to be able to pass state in by reference, instead of having to
`dup` it.

If draw took a shared v (`fn draw(state: State) ...`) then passing
`state` into it would consume it, or require you to `dup`.

Another difference w/ a shared value, is that a shared value can be 'hung onto', e.g. passed into a closure.
With an immutable lens, you are not allowed to do so (which already follows from the laws of lenses).

Plan: [readonly-lenses-plan.md](../done/readonly-lenses-plan.md)


Follow-up: [read-only lenses in hosted operations](../plans/hosted-readonly-lenses-plan.md)
