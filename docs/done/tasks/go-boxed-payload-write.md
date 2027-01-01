# Go: writing a field of a boxed case drops the box's declaration

Status: done, 2026-12-25. Compiler bug on Go only. Found during the
[composed lens spike](../../spikes/composing-owned-lenses.md), but not caused by it: main has it too.

Fixed by keeping the place expression on each Go leaf beside its address, so `through` returns
it with its references intact; shared samples cover the original, built-in list and
head-and-tail forms on every backend.

## Problem

This valid program does not build on Go. It runs on the reference evaluator, C, TypeScript and Wasm.

```laminar
type Nums = [End, Num(Int, Nums)]
fn cut(mut ~ns) {
    match ~ns {
        Nums.End -> ()
        Nums.Num(_, rest) -> {
            rest := Nums.End
            ()
        }
    }
}
{
    let mut v = Nums.Num(1, Nums.End)
    cut(~v)
}
```

```
./main.go:89:5: undefined: v8
```

The generated arm writes through a pointer that is never declared:

```go
case Nums_Num:
    v10 := Nums{tag: Nums_End, v0: Unit{}}
    (*v8).item1 = v10       // missing: v8 := v4.v1
```

It takes a lens parameter, and a match arm that only writes fields of a **boxed** (recursive) case with
**several** fields:

| Variant | Go |
| --- | --- |
| Assign the tail, to `End` or to another `Num` | fails |
| Assign the head and the tail | fails |
| The same on a built-in list, `[_, ...rest] -> { rest := [] }` | fails |
| A case that is not recursive, `Yes(Int, String)` | works |
| A recursive case with one field, `S(Nat)` | works |
| The match written inline on a local, with no function | works |

## Cause

1. `openPayload` in `src/backends/go/lower/focus.ts` declares the box as a local marked `pure`, so it may be
   removed if nothing reads it.
2. The write is spelled by `through` in `src/backends/go/lower/projections.ts`. To turn the address
   `&(*v8).item1` into `(*v8).item1` it converts the expression to a string and cuts off the `&`:

   ```ts
   const text = String(leaf.address);
   return text.startsWith('&') ? text.slice(1) : low.code.go`*${leaf.address!}`;
   ```

   The result is plain text, which no longer records that it reads `v8`.
3. `Locals.simplify` in `src/backend/imperative/locals.ts` therefore counts no reads of `v8` and removes it.

## Fix

Make `through` return an expression that keeps its references. Always returning
``low.code.go`*${leaf.address!}` `` fixed every failing variant above in a trial, but prints
`*&(*v8).item1`. To keep the output readable, let the leaf carry its place as an expression beside its
address, or build the address as a node whose operand can be taken back out.

Marking the box as not `pure` also makes the program build, but it hides the lost reference, and any other
local used in such an address could still be removed.

## Done when

- The program above, its built-in list form and the head-and-tail form run on Go and match the reference.
  Each should read the value back afterwards, so that the write is checked and not only the build.
- They are shared backend samples, so every backend runs them.
- No other Go lowering cuts up the text of an expression that can name a local.
