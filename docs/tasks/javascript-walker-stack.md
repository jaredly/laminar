# Long walks overflow the stack on JavaScript

Status: open, 2026-12-29. Follows the `for` loops of
[PR 31](https://github.com/jaredly/laminar/pull/31); the walker parts apply once that merges.

## Problem

On `--target js`, a `for` over a type with a user walker takes stack for each element, so a long
list overflows:

```laminar
type Chain = [End, Link(Int, Chain)]
impl Chain {
    fn walkMut(mut ~c: mut ~Chain, mut ~env, ~view, visit) {
        match ~c {
            Chain.End -> ()
            Chain.Link(x, rest) -> {
                visit(~x, ~env, ~view)
                walkMut(~rest, ~env, ~view, visit)
            }
        }
    }
}

fn build(n: Int) {
    let mut chain = Chain.End
    for i in 0..n {
        let mut old = chain
        chain = Chain.Link(1, old)
    }
    let mut out = chain
    out
}

fn main() {
    let mut chain = build(20000)
    for mut ~x in ~chain { x = dup(~x) + 1 }
    Console.print("done")
}
```

Loops over a `Range`, `Vector` or `List` are real loops and are not affected.

The longest list each form got through, measured with Bun 1.4.5 on PR 31 at `12a6511e`. The exact
numbers depend on the engine and the walker.

| Loop               | Longest list | Overflows in         |
| ------------------ | ------------ | -------------------- |
| `for x in c`       | about 11,900 | the runtime's `copy` |
| `for ~x in ~c`     | about 14,400 | the walker           |
| `for mut ~x in ~c` | about 14,400 | the walker           |

`for mut x in c` was not measured.

## Why

Two different things use the stack.

**The walker's recursion.** The `js` target turns no call into a jump, and the recursive call is
not the last thing the walker does:

- A shared walker unpacks the result of the call and packs it again, with a copy of `visit` that it
  held across the call.
- A read walker gives its own `c` back to its caller, not what the call returned.
- A writing walker rebuilds the node from what the call returned
  (`Link(x, rest)`). This is real work after the call, for every element.

C and Go give each loop its own copy of the walker, in which `visit` is a direct call, and the
recursive call becomes a jump. TypeScript already jumps.

**Copying.** `copy` in [`runtime.ts`](../../src/backends/js/runtime.ts) is recursive, and a shared
walker copies the rest of the list at each step. `let other = dup(~chain)` overflows on a chain of
about 15,000 without any walker, so this part is not only about `for`. The copy at each step also
makes a shared walk take quadratic time.

## What was tried

- Making last self calls jumps in the `js` backend helped none of the walks in the loop tests.
- The emitted JavaScript of the shared walker above was edited by hand into a loop that drops the
  held `visit`. The limit moved only from about 11,900 to about 12,900, because `copy` still
  recurses.

## Ideas, not tried

- Give each loop its own copy of the walker on `js`, as C and Go do, so that `visit` is direct.
  Then turn into a jump a call whose results are only passed on. This could cover the shared and
  read walks. It does not cover the writing walk.
- For the writing walk, build the node before the call and fill in its tail afterwards (tail
  recursion modulo a constructor), or run the walker on a stack kept on the heap.
- Make `copy` use its own stack, and avoid copying data that nothing can change.

A walk of a tree may still use stack in proportion to its height. That is expected.

## How to test

In the `js` loop tests, build a list of a user type with a `for` over a range (a recursive builder
would overflow by itself) and, for each of the four headers:

- walk 1,000,000 elements, checking the result;
- compare the same program at a small size with the reference evaluator.

Also `dup` a value of that length. Keep an eye on CI time: the shared walk is quadratic until the
copy at each step is gone.

## Done when

- All four headers walk a 1,000,000-element list of a user type on `js`, including a writing walk.
- `dup` of a value that long works.
- The JavaScript stack limit is gone from the limits of the `for` loops plan.
