# Plan: checked exceptions

Status: implemented, with the decisions at the end as recommended. [As built](#as-built) lists
where it differs from the text below, which is kept as the plan was written. The current rules are
in [type inference](../type-inference.md#errors). It builds on
[structural unions](polymorphic-unions-plan.md) and on how
[dependency injection](dependency-injection-plan.md) puts a row on function types. There is no
`resume`.

## What we are building

```
type HttpError = [NotFound(Number), Unauthorized(String)]

someFn :: (Number) ={HttpError}> Number
fn someFn(input) {
    if input < 12 then throw NotFound(23) else ()
    15
}

try {
    someFn(5)
} catch {
    NotFound(value) -> 10
    Unauthorized(value) -> 14
}
```

- Every function type says what it **throws**: a union row, usually inferred.
- `throw e` takes a structural union value.
- `catch` arms are patterns on what the body throws. What no arm matches keeps going up.
- Wherever a throw can leave a scope, the checker proves that the scope can be cleaned up.
- A throw is an ordinary second return. There is no stack unwinder.

## Where we start

Checked by running unless marked "read".

- `type HttpError = [NotFound(Number), Unauthorized(String)]` already checks.
- `={HttpError}>` is `invalid-needs`: the braces take only record aliases, fields and a row
  variable.
- `if` needs both `then` and `else`. `if c { ... }` with no `then` does not parse, with or without
  an `else`. The example above uses today's form; see decision 8.
- `throw`, `try` and `catch` are ordinary names today, so reserving them is a breaking change.
- In the last commit a catch-all does not narrow. Narrowing (phase 6 of the unions plan) was being
  built in the working tree while this was written, and this plan needs it. (read) There,
  `...rest -> body` binds the narrowed union and a plain name keeps the full type. I have not run
  its tests.
- `fn f(~x) { x := inc(x) }` checks. `x` is empty while `inc` runs.
- (read) The language has no early return, and cleanup only happens where a block ends.

## Semantics

### Throwing

`throw e` evaluates `e`, which must be a structural union, and leaves. It has any type, so it fits
in any branch. `throw NotFound(23)` needs no declaration, and `throw rest` rethrows what a catch-all bound.

A declared (nominal) union cannot be thrown (`throw-not-union`). Its cases cannot merge into a row.
To throw one, wrap it: `throw Db(e)`. So errors are listed with the alias form,
`type HttpError = [...]`. The declared form in the dev log's sketch would not work.

As in any structural row, a label has one payload type within a row. Two different `NotFound`
payloads cannot escape the same function unless one is caught first.

Built-in failures (`unmatched-case`, a bad index, a failed host call) are still fatal. They are not
exceptions and `catch` does not see them.

### Calls

Calling a function adds what it throws to what the surrounding code throws. Creating a closure adds
nothing. This is how needs work, with one difference: **throwing less is always allowed.** A caller
with a larger set may call a function with a smaller one, whether or not the callee's row is closed.

### `try` and `catch`

`try { body } catch { arms }` is an expression. The body and every arm have one type. The arms are
patterns on a union of everything the body can throw.

- `Label(pats)` handles that label. If its argument patterns can fail, as in `NotFound(23)`, the
  label is not fully handled.
- A name or `_` handles everything left. As in `match`, `...rest` binds the **narrowed** union, the
  labels not already fully handled, and a plain name binds the full one. So rethrow with
  `...rest -> throw rest`. Rethrowing a plain name would claim that handled cases still escape.
- With no catch-all, whatever is left is thrown on to the surrounding code. Nothing is written for
  this.
- A throw inside an arm goes to the surrounding code, not back to this `catch`.
- An arm for a label the body cannot throw is an error (`unreachable-catch`). Without it, a
  misspelled structural label would silently never match.

There is no `finally`. An owned lens already runs its cleanup on every path (below).

### The top of the program

A top-level item must throw nothing. Otherwise `uncaught-error` names each label and points at the
`throw` or call it came from. In this version, host exports that can throw are rejected, and so are
spawned tasks (`throw-in-task`). Native functions never throw, and a callback passed to one must
throw nothing.

## Cleanup safety

A **throw point** is a `throw`, or a call whose throws are not known to be empty. A throw point
leaves every scope between itself and its handler. The handler is the nearest `try` that could
catch it, or the function's caller. A partial catch passes the remainder on from its own position,
so that is a second throw point, checked the same way.

A complete `try` does not skip these checks. It keeps the throw inside the function, but the scopes
inside its body are still left early.

### Rules

1. **Lenses that end are ended.** Every lens scope being left runs its cleanup, innermost first, as
   at a normal exit. This covers `lens x <- ...`, borrowed matches, computed lenses, owned lenses
   held or captured, and lens arguments already set up for a call that is still evaluating its
   other arguments. Each must **hold a value** of the type it would have at its normal end.
   Otherwise: `unrestored-lens-on-throw`.
2. **Nothing linear is lost.** No live linear value may belong to a scope being left
   (`linear-live-at-throw`). This includes temporaries: in `(Conn(1), mightThrow())` the connection
   is already built. A value already moved into the callee is the callee's business.
3. **Other owned values are dropped.**
4. **A function that throws leaves its borrowed lens parameters as if it had returned.** Each holds
   a value of its write type. So a caller's storage has one type whether the call returned or threw.
   A function that returns a lens and borrows one that changes type cannot throw.
5. **A cleanup cannot throw** (`throw-in-cleanup`). It may use a `try` that handles everything.
   This keeps a second error from starting while the first is on its way out, and it matches
   `dependency-in-cleanup`.

There is no rollback. Writes made through a lens before the throw stay.

### What the handler sees

Places that outlive the `try` are treated like places that outlive a `match`. Each throw point
contributes its state, those states join, and the `catch` arms start from the result. The arms then
join with the success path. This reuses the rules in `caseBody`:

```
let mut x = load()
try { x := transform(x) } catch { Bad(_) -> x := fallback() }     // allowed: the arm refills x

let mut c = Conn(1)
try {
    mightThrow()
    finish(c)
} catch { _ -> finish(c) }          // allowed: both paths finish it
```

With `catch { _ -> () }` instead, this is rejected: one path loses `c`.

### What this rejects

```
fn update(~x) { x := parse(x) }          // x is empty while parse runs

fn update(~x) {                          // allowed: x is full whenever a throw can happen
    let next = parse(dup(~x))
    x := next
}

let c = Conn(1)
let request = read(~c)                   // rejected: nobody would close c if read threw
finish(c)

lens c <- connection(listener)           // allowed: connection's cleanup closes it on both paths
let request = read(~c)
```

So an owned lens is how a resource survives errors. It does the job of `defer`.

The first rejection will be the common one. In-place updates move a value out and put the result
back, and that is exactly the window a throw cannot cross. The diagnostic should name the empty
place, the call, and what the call can throw.

### Generic functions

A function that calls an unknown callback cannot know whether the call throws.

```
fn mapInPlace(~x, f) { x := f(x) }       // must require that f throws nothing

fn after(value, f) {                     // f may throw only if value can be dropped
    f()
    value
}
```

The checks run after the whole item is solved, as `findAbandoned` does.

- **A hole (rule 1):** the row at that throw point must be empty. The checker closes it, so
  `mapInPlace` prints as `(~a, (a) ={e, []}> a) ={e}> ()`: both may need anything, and neither
  throws. If the row already has labels, that is the error.
- **A live value whose type is concrete and linear (rule 2):** the same.
- **A live value of generic type:** if the row can still be non-empty, the value's type gets the
  ordinary `Droppable` bound. This is applied after the two cases above, so a row they close adds no
  bound.

So each generic function makes one choice. For `after`:

```
// inferred: f may throw, so `a` must be droppable
(() ={e}> (), a) ={e}> a   where Droppable(a)

// written: `a` may be linear, so f may not throw
after :: (() ={e, []}> (), a) ={e}> a
```

Errors pass through by default. The other choice takes a signature with `={e, []}>` on the
callback. When a linear value meets the bound, the diagnostic should say so.

One definition cannot serve both uses. `map` holds the rest of its list while calling `f`, and the
result of `f` while mapping the rest, so by default both element types must be droppable. Mapping
over linear values needs a second function whose callback cannot throw.

This can break code. An unannotated generic function that accepts linear values today may gain the
bound and start rejecting them. A signature restores it only if it need not pass errors through. I
have not measured how much existing code this affects. Phase 3 should count it before going on.

A bound that applies only when `e` is non-empty would let one definition serve both. It has no
syntax (`where` clauses print but do not parse), and it grows as callbacks combine. It can be added
later without breaking programs that check.

An exactly-once promise (`callsOnce`) must hold on throw paths too. This follows from rule 2.

## Type system design

**Representation.** `fn` gets `throws?: Ty`, a union row (a record row of kind `union`, labels
mapped to argument tuples). Absent means it throws nothing. It is separate from `needs` because
needs rows allow duplicate names, while throws rows have unique labels and use lacks constraints.
It reuses `unifyRecords`.

**Propagation is inclusion, not equality.** Each `try` body and each function body has its own
current row. A call or a `throw` records "`r` is included in the current row `a`":

- Labels already known in `r` are added to `a` at once.
- If `r` has an unsolved tail, it is settled later: before a `try`'s arms are checked for rows
  aimed at that body, and at the end of the item for the rest. If nothing else mentions the tail,
  close it. Otherwise make it the tail of `a`.

**A `try` body.** After the body, settle its inclusions into its row `T`. Close any part of `T`
that nothing outside can add to, so that `unreachable-catch` is accurate. Check the arms against
`union(T)`. Unlike a structural match, a catch never closes the row. The remainder after the fully
handled labels is included in the surrounding row.

**One limit.** Row equality cannot say "`f`'s errors, minus `A`, plus whatever else I throw" when
`f` might throw one of those other labels. Unique labels make this:

```
fn f(g) { try { g() } catch { A -> throw B } }     // g may not throw B
```

Two `try` blocks around two different callbacks likewise force both remainders into one row, so
neither callback may throw what the other's `catch` handles. Lifting this needs presence variables
or a deferred row-containment constraint. I would not start there.

**Definitions close their own rows,** as `closeOwnNeeds` does: a tail mentioned nowhere else
becomes empty. So `someFn` infers `[NotFound(Number)]` without the signature. Used as a value
where more is expected, it is widened by the same mechanism as needs, with the same restriction to
functions without lens parameters. Those keep an open row and get one instance per use.

**Recursion.** A recursive call is monomorphic, so `try { self() } catch { A -> 0 }` inside `self`
can make `A` look as if it escapes. A declared closed list fixes it, using the same `limit` path as
needs. The diagnostic should say so.

### Signatures

| Written | Needs | Throws |
| --- | --- | --- |
| `(a) => b` | inferred | inferred |
| `(a) ={}> b` | nothing | nothing |
| `(a) ={HttpError}> b` | nothing | the cases of the alias |
| `(a) ={Http, HttpError}> b` | the record alias | the union alias |
| `(a) ={[Timeout, ...r]}> b` | nothing | exactly that union row |
| `(a) ={[]}> b` | nothing | nothing |
| `(a) ={e}> b` | the row of `e` | the row of `e` |
| `(a) ={e, []}> b` | the row of `e` | nothing |
| `(a) ={e, HttpError}> b` | the row of `e` | only the cases of the alias |
| `(a) ={e, [...x]}> b` | the row of `e` | the row `x` |

- An item in the braces is told apart by its kind: a record is a dependency, a union is thrown. This
  is the dev log's "record type = DI, union type = error".
- Several unions merge. They may not share a label, and at most one may be open.
- **If the braces contain any union, the unions are the whole throws row,** and a variable there
  covers only needs. `[]`, the empty union, says that nothing is thrown. This is decided for each
  arrow separately.
- **Without a union, a lone variable `e` stands for both rows.** `((a) ={e}> b) ={e}> b` then means
  "whatever the callback needs and throws", and existing signatures accept throwing callbacks
  unchanged. Inside, `e` is two variables, one per kind.
- So a signature can be generic in needs alone. This callback may need anything, which the caller
  passes on, but may not throw:

  ```
  (~a, (a) ={e, []}> a) ={e}> ()
  ```

  The outer `={e}>` is unpinned, but nothing else mentions the throws half of its `e`. On the
  function's own arrow, such a half adds nothing to what is thrown.
- To add errors to a callback's, name its throws row:
  `(() ={e, [...x]}> a) ={e, HttpError, [...x]}> a`. Here `x` may not include a case of `HttpError`
  (see [the one limit](#type-system-design)).
- On a top-level definition, a closed list limits the body. The published type is the whole list,
  so callers handle all of `HttpError` even if the body only throws `NotFound`. That is why the
  example's `Unauthorized` arm is reachable.
- In union declarations and dependency entries, `=>` means throws nothing. Errors there are written.
- Printed types must parse back to the same type. The printer writes the lone `={e}>` only where
  reading it back links both rows as they are linked now. Otherwise it writes the throws row out,
  as in `={e, []}>`. A type that neither needs nor throws anything, or whose rows are mentioned
  nowhere else, still prints with `=>`.
- `[]` already checks as a type. Inside the braces it is new.

## IR and backends

### Generic IR

Add `throw` (a value, with no result) and `try` (a body, a slot for the error, and a handler block).
The handler is a `case` on the error. With no catch-all, it gets an implicit `...rest` arm that
throws `rest`.

Every `throw` and every call that may throw carries an explicit **unwind list**: the existing
`Cleanup` steps (`release`, `end`, `drop-place`) for each scope left, in order, plus the loans and
temporaries of a half-evaluated call. Writing it in the IR has three benefits:

- The IR verifier checks it independently: on every path, each loan is released once and each owned
  lens ends or moves once.
- The reference evaluator and the backends run the same list instead of each working it out.
- A comparison between them catches lowering errors.

The verifier's flow analysis has to learn this second edge out of calls. That is a large part of
the work.

### Specialization

Rows are concrete after specialization. A function with an empty throws row compiles **exactly as
it does today**: no flag, no check. One that can throw gets an error layout in its ABI, which is
the erased union of its labels.

- Propagating into a larger row converts the error. The two erased unions number their tags
  differently, so this is the same rebuild that narrowing does. It is skipped when the rows match.
- A function value that throws less than expected needs an adapter, like `widen` for needs. It
  includes a function that throws nothing passed where a throwing one is expected.
- A function gets one instance per distinct throws layout, which counts against the limit of 256
  instances.

I considered rewriting a throwing function into one that returns a `[Ok(a), Err(e)]` union in an IR
pass, like `lower-needs.ts`. Backends would barely change. But a function that returns a lens cannot
put it in a union value, and the wrapping would stop Go's tail-call loops. So the ABI should say it:
`ConcreteABI` gets `error?: layout`.

### Go

Multiple returns, using a flag and not a nil pointer, so nothing is allocated:

```go
func someFn(env unsafe.Pointer, input float64) (float64, E1, bool)

v, err, failed := someFn(nil, 5)
if failed {
    // the unwind list: restores, ends, write-backs
    return zero, convert(err), true
}
```

Inside a `try`, the error branch assigns the error and jumps to the handler. The write-back of
split lens parameters (`go/writeback.ts`) must run on this path too. A self tail call that passes
its error on unchanged can still become a loop. `go/tail-calls.ts` has to recognize it.

### C

| Option | Cost without a throw | Problem |
| --- | --- | --- |
| **return a tagged struct** | one branch per call that may throw | larger results go through memory |
| error out-parameter | a load and a branch | an extra argument, and the flag is in memory |
| global "pending error" | a load and a branch | needs thread-local storage once C has tasks |
| `setjmp` / `longjmp` | a `setjmp` per `try`, and per frame with cleanup | most frames here own counted data; locals need `volatile`; wasm needs extra support |
| C++ or compiler unwind tables | none | not plain C, and not portable to wasm |

I recommend the tagged struct:

```c
typedef struct { bool failed; union { double ok; E1 error; } as; } R1;

R1 r = someFn(NULL, 5);
if (__builtin_expect(r.failed, 0)) {
    /* the unwind list: restores, releases, drops */
    goto handler;   /* or return the converted error */
}
double v = r.as.ok;
```

- It has the same shape as Go, so the two backends share the logic that decides what runs on the
  error path.
- Functions that cannot throw pay nothing, and clang can usually remove the wrapping where it
  inlines.
- On AArch64 and x86-64 I expect a small result to come back in registers. I have not measured it.
- Wasm comes with it, with no exception-handling proposal.

The error path must free what rule 3 drops: every live counted value in the scopes being left,
including temporaries. A mistake there is a leak that no output shows, so these tests need
AddressSanitizer and the live-allocation check.

If measurements show a cost, try the out-parameter before anything involving `setjmp`.

### Others

The Zig backend and the legacy decomposition reject throwing programs (`unsupported-throws`). The
reference evaluator runs the typed IR and its unwind lists.

## Phases

Each phase ends with its targeted tests passing (`bun test <files>`, not the whole suite) and
`bunx tsc --noEmit`.

0. **Narrowing** (phase 6 of the unions plan), if it has not landed. A `...rest` arm and a partial
   catch both need it.
1. **Rows in the solver and signatures.** `throws` on function types, unification, inclusion,
   schemes, printing, closing a definition's own row, and the brace forms. Every traversal listed
   in the unions plan must visit `throws`. Existing printed types stay the same.
2. **Syntax and typing.** `throw`, `try`, `catch`, propagation, catch typing and `uncaught-error`.
   Until phase 3, every throw point with anything live or open to clean up is rejected, so the
   checker is never unsound in between.
3. **Cleanup safety.** Record throw points with their state, analyze them after solving, join them
   into handlers, and add the `Droppable` bounds. Count the existing tests and examples that gain a
   bound. This is the riskiest checker work and can be tested without any backend.
4. **IR.** The two operations, unwind lists, the verifier, and the reference evaluator.
5. **Go.**
6. **C and wasm,** with AddressSanitizer and the live-allocation check. Then measure the cost on a
   call-heavy program that throws, against the same program without throws.
7. **Finish.** Widening adapters, entries and union row parameters, `spawn` and host export errors,
   diagnostics, a seeded random test comparing all three on throws through nested lenses (like
   `owned-lens-random.test.ts`), an example and the docs.

## Acceptance tests

- The example at the top, with and without the signature. Without it, the `Unauthorized` arm is
  `unreachable-catch`.
- A partial catch: the rest reaches an outer `catch`, with payloads intact, through two layers whose
  rows have different tag numbers.
- Rethrow through a catch-all, and a throw from inside an arm.
- `NotFound(23) -> ...` does not remove `NotFound`.
- Uncaught at the top level, in a spawned task and in a host export.
- Each of rules 1 to 5, accepted and rejected, including the half-evaluated call and the linear
  temporary.
- A throw through nested lens scopes runs cleanups innermost first, printing in the same order on
  the reference evaluator, C and Go.
- A throw through a borrowed match rebuilds the owner. One made while a part is moved out is
  rejected.
- An owned lens captured by a closure that throws ends exactly once.
- A write through a lens before a throw is visible in the `catch`.
- One generic higher-order function used with a pure and a throwing callback, with no overhead in
  the pure instance's output.
- `mapInPlace` rejects a throwing callback.
- Inferred `after` accepts a throwing callback and rejects a linear value, naming the signature to
  write. With `={e, []}>` on the callback, it accepts the linear value and rejects the throwing
  callback.
- Recursion with a `try`, with and without a signature.
- Needs and throws together, including `={e}>`.
- A callback typed `={e, []}>` may use any dependency, and a throwing one is rejected.
- With `={e}>` on the callback instead, a body that is safe against throws accepts a throwing one.
  The same change to the signature of `mapInPlace` is an error, because its body is not safe.
- Printed types for linked, pinned and separately named rows parse back to the same type.
- No leaks and no ASan reports on any error path in C.

## Decisions

My recommendation comes first in each.

1. **Calls are not marked.** A call that can throw looks like any other, as in your example. The
   alternative is a Swift-style `try f()` on each call. It would make the rejections under cleanup
   safety easier to predict, at the cost of noise.
2. **Only structural unions can be thrown.**
3. **Unwinding runs lens cleanups.** The alternative is to reject any throw while a lens with a
   cleanup is open. That is simpler, but it leaves no way to hold a resource across a call that can
   throw without catching.
4. **A lone `={e}>` covers needs and throws together, and any union in the braces pins the
   throws.** The alternative is that `e` only ever covers needs. Then every higher-order signature
   must name both rows to accept throwing callbacks.
5. **An unreachable catch arm is an error.**
6. **A generic value live across a callback must be droppable, so that errors pass through.** A
   signature with `={e, []}>` chooses linear values instead. Assuming by default that the callback
   cannot throw would keep existing code working, but then an unannotated `map` would reject a
   throwing callback. A conditional bound would allow both, at the cost described under
   [generic functions](#generic-functions).
7. **Cleanups cannot throw.**
8. **Else-less `if` is a separate small change.** Your example's `if c { throw ... }` needs a new
   `if` form: braces without `then`, with an optional `else` that defaults to `()`. It helps `throw`
   a lot but does not depend on it.

## As built

- **Narrowing** had landed before this work started.
- **Phase order.** Inclusion for calls went into phase 1, since signatures such as `={e}>`
  stopped checking without it. Phase 2 did not reject every throw point with something open until
  phase 3. Instead no program that throws could be compiled or run until phase 4.
- **Resource example.** The way to hold a resource across a call that may throw is
  `let c = ~connection(listener)`. `lens c <- ...` above is the form that defines a lens, inside
  its producer.
- **Types a throw can change.** Where a throw would leave a lens at a type other than the one
  expected, and nothing yet says what the callee throws, the callee is required to throw nothing.
  Unifying the two types would have stopped returned lenses from changing type. This applies to
  owned lenses a closure captured too.
- **The count that phase 3 asked for.** No example gained a `Droppable` bound. One test's type
  did (`mapName`, which holds a record while it calls), one test's callback had to stop throwing
  (the swap through a lens), and the jobs `server-workers.lm` sends to its tasks may not throw.
- **Definitions with lens parameters** close their own throws row, like any other. So one cannot
  be passed where a function that throws is expected. Wrap it in a closure, whose row is open.
  The plan had them keep an open row, which would have added a type parameter to each.
- **A union whose function takes its errors as a parameter** (`() ={[...x]}> T`) compiles. The
  argument for `x` on each constructor use is erased to the nominal union, which is what the layout
  needs when it fills `x` in. Listed errors together with a parameter are rejected by the checker
  (`open-throws-in-union`).
- **The typed IR** gives every throw point its unwind list in a pass after lowering
  ([`ir-unwind.ts`](../../src/ir-unwind.ts)), which also removes code after a throw. Later passes
  that add places add their drops to the lists.
- **Converting errors** is done by a generated function in each backend, not in the IR.
- **Rejections.** Zig refuses programs that throw (`unsupported-throws`). The legacy
  decomposition was not changed, and has no diagnostic of its own for them.
- **Hints.** The recursion hint covers `throws-lacks` in the definition itself, and
  `uncaught-error`, `undeclared-throw` and `throws-mismatch` in whatever uses it. The inferred type
  is unchanged: it can still list an error nothing throws. Where a body required a callback to throw
  nothing, `throws-mismatch` at a call of that definition repeats why. A local function value does
  not carry the reason.
- **Else-less `if`** (decision 8) was added afterwards: `if c { ... }`, with an optional `else`
  on the line of the `}`. The `then` form still needs its `else`.
- **Cost.** Measured on one program on arm64: a binary tree of about 300 million small calls, in
  which every call may throw and none does, against the same program without the throw. Best of
  five runs, optimized builds:

  | | direct calls | calls through a function value |
  | --- | --- | --- |
  | C | 14% slower | 2% slower |
  | Go | 8% slower | 5% slower |

  Each function does almost nothing, so this is near the worst case. I did not measure a path that
  does throw, wasm, or x86-64, and I did not try the out-parameter alternative.
- **An older bug**, since fixed, turned up: in dual mode, a recursive function whose body returns
  an owned value under a signature with a plain result failed IR verification, with or without
  errors. The verifier checked the definition's use of itself against the published signature.
- **Tests** are `test/throws*.test.ts`. `test/throws-random.test.ts` compares seeded programs
  across the backends. It found errors that the written samples had missed, in unwinding around
  moved lenses and closures, in the checker and in both backends.

## Not in this plan

`resume`, `finally`, rollback, throwing cleanups, errors from built-ins and native functions,
errors crossing tasks or host boundaries, stack traces, and the row-containment extension that
would lift the one limit above.
