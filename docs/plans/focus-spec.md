# `case-focus`: typed IR specification

Status: spec, revised 2026-11-29. Part of the
[focus proposal](direct-field-lenses.md). This fixes what `verify-ir.ts` must check and
what the evaluator and `lower-typed.ts` must do.

## Instruction

```ts
{
  op: 'case-focus';
  origin: string;
  out: IRValue;          // plain, or a lens for a match that returns one
  value: ValueId;        // the owner: a lens (flow R -> W)
  cases: {
    pattern: IRPattern;  // matched against R; binds nothing
    written: IRPattern;  // the same tree at the types the arm leaves behind
    place: string;       // the view
    loan: string;        // the loan on the view, which the body releases
    body: IRBlock;
    setup?: Cleanup[];   // as for `case`
    restored?: Cleanup[];
  }[];
}
```

The field names `value` and `cases` match `case`, so a pass that only traverses the IR
treats the two alike.

`pattern` and `written` contain only `drop`, `literal`, `tuple`, `constructor` and,
before specialization, `variant` and `record` (without `rest`). A `drop` marks a
position the view covers; whether the source named it makes no difference. Constructor
nodes in `written` carry the instance that builds the written type.

## The view

The view of a pattern is what the arm borrows. It mirrors the tuple that the borrowed
expansion's public pattern binds, so arm bodies need no change:

| Pattern node | View |
|---|---|
| `drop` | the value at this position |
| `literal` | unit |
| `constructor` or `variant` with one item | the view of that item |
| `constructor` or `variant` otherwise, `tuple` | the tuple of the item views |
| `record` | the tuple of the field views, in name order |

`view(pattern)` is the view's read type and `view(written)` its write type. Rebuilding
runs the table backwards: given a final view value and the `written` pattern, it
produces the owner value. A literal position produces its literal, and a constructor
node produces its constructor.

A `record` view is a tuple type, as the expansion's public pattern is.

## Typing

For each arm:

1. `pattern.type` equals the owner lens's read type `R`, and the pattern checks against
   it as a `case` pattern does.
2. `written.type` equals the owner lens's write type `W`. `written` checks against it
   as a pattern too, which fixes each node's type.
3. `written` has the same shape as `pattern`: the same node kinds, constructor names,
   record field names and literals.

## Verifier

The focus is a borrowed loan with one new capability:

```ts
{ kind: 'focus'; owner: Cap; read: SemanticType; write: SemanticType }
```

`write` is `view(written)`; `owner` is the consumed owner lens. Entering an arm, on a
cloned state:

1. Check the patterns (above) and that `read(owner)` is `R` with nothing empty.
2. Allocate `place` with type `view(pattern)`.
3. Open `loan`, whose table entry has `place` and `owners`, with the capability above
   and type `flow(view(pattern), view(written))`.

The loan table's `owners` are the places the owner lens targets, so any access to them
during the arm that does not hold the loan fails as `Use while exclusively borrowed`.

Everything after that is existing behavior for a borrowed loan:

- `release` requires the view to be full, with the loan's write type. Applying the
  `focus` capability then applies `W` to `owner`, and the view place is retired.
- A `throw` unwinds through a `release` step.
- In a lens-valued arm the release is in the body block's cleanup, so it is deferred
  with the block's lens until the result is restored, and the arms join as the arms of
  a lens-valued `case` do.
- `targets`, `externalTargets` and the escape check of `focus` are those of `owner`.

Arms join exactly as `case` arms do. The owner value is consumed once, by whichever arm
runs.

## What the verifier no longer checks

For these arms there is no moved owner, private field binding, initial tuple, backing
place, cleanup block or reassignment. So the reconstruction check has nothing to prove,
and neither does `Temporary cleanup dependency protection mismatch`: the hold is the
owner by construction.

## Evaluator

1. Take the owner lens, read it, and select the first arm whose pattern matches; none
   is `unmatched-case`.
2. Make a cell holding the view of the value and bind `place` to it.
3. Set the loan to a lens over the cell whose `finish` rebuilds the owner value from
   the cell and `written`, replaces it through the owner lens, and finishes the owner
   lens.
4. Run the body. The `release` in its cleanup finishes the loan.

## Lowering from elaboration

`lower-typed.ts` recognizes a `case` whose arm patterns carry `reconstructionOwner`.
Instead of moving the owner and matching the value, it acquires the owner and emits
`case-focus`. For each arm, whose body is `let <public> = lens(aslens ...) ; body`:

- `pattern` is the arm's pattern with every binding replaced by `drop`;
- `written` is the same tree typed from the restoring constructor expressions;
- `place` is the public pattern's lens place, and `loan` its borrow;
- `body` is the let's body, followed by the release of the loan;
- the `aslens`, its cleanup block, the private bindings and their drops are not emitted;
- the loan table entry keeps `owners` without the `aslens` backing.

## Obligations

1. The owner is a lens of type `flow(R, W)`, consumed once.
2. Every arm's patterns check against `R` and `W` and have the same shape.
3. The owner's targets are inaccessible while the loan is open.
4. At release the view is full and has type `view(written)`.
5. No view place or loan survives its arm, except inside a lens-valued arm's deferred
   result.
6. Arms agree on result type and on the availability of outer places.
7. A returned lens may refer to the owner only if the owner is, or is reached through,
   a lens parameter.
