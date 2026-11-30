# Owned temporary lenses and deferred restoration

`lens pattern <- initial` creates an owned focus. The initial expression runs
once. When the focus is restored, the cleanup pattern receives the final value,
which can have a different type or shape from the initial value.

```lm
fn shifted(~x) ~{
    lens v <- x + 2
    x := v - 2
}
```

The `@(...)` syntax and the `manual` IR instruction have been removed. Rewrite
an owned temporary using `lens pattern <- initial`. Use ordinary assignment to
fill an already-empty place. Programs that wrapped arbitrary computed lenses
must express the cleanup in the scope that owns the temporary or performs the
original restoration.

## Typed and concrete IR

The `aslens` instruction consumes one owned value into a private backing place.
It retains a deferred block and the lexical slots that block needs protected.
The first cleanup instruction moves the complete replacement out of backing.
The block then binds or matches the final value, runs the cleanup, and disposes
its remaining owned locals. The instruction discards the cleanup result and
ends the backing lifetime. A refutable pattern traps before executing its body
when the final value does not match.

Typed verification checks operand ownership, backing access, cleanup
dependencies, and disposal on detached IR. The representation is a thin lens
over owned storage. Concrete verification checks that lowering preserved the
operation and cleanup contract. The reference evaluator and the C/Wasm and Go
backends implement the same lifecycle.

## Borrowed patterns

A borrowed match is not an `aslens` in typed IR. The checker still checks it as one:
source normalization moves the selected fields into a temporary whose cleanup rebuilds
the owner. Typed lowering recognizes that expansion and emits `case-focus`, which
lends each arm a view of the owner's fields and never empties the owner. See the
[`case-focus` specification](plans/focus-spec.md). In typed and concrete IR, `aslens`
comes only from user-written temporaries.

## Serialized compatibility

The serialized program envelopes still use version 1. Artifacts with the removed
instruction must be rebuilt from source, as must ones that attach a reconstruction
contract to `aslens`. Older readers do not understand `case-focus`. Elaboration snapshots that contain
temporary lenses must also be regenerated to get the revised metadata.
