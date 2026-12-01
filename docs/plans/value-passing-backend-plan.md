# Plan: a value-passing backend

Status: done (proposed 2026-11-30, finished 2026-12-01). All six phases have landed; the
contract is in [linear-ir.md](../linear-ir.md). What the corpus still rejects is what this
plan leaves out: dual mode, and host natives that are not implemented (`getInput`,
`waitKey`, `random`, `writeFile`, `heapsize`). Dependencies and tasks are left out too. Phase 3 added an optional `rest` to the `record`
expression, which the types below did not have: a generic function updates records whose
other fields it does not know. It also took in the native `charList`. One other change from
the plan: rejecting every `try` would have put every failing native out of reach, because
the checker requires errors to be caught. So until phase 6 a `try` that ended an entry, or
the cleanup of a temporary lens, was lowered as its body, and a failure there aborted the
run. Phase 6 removed that.

Phase 4 settled the first risk below. Typed IR guards what a computed or joined lens
focuses, so its `back` can be made at once. The exception is storage that only a loan left
open in one arm of a lens-valued `case` will write: it can legally be used before the lens
is. Waiting to make that `back` would take a second `match`, so such a use is rejected as
`unsupported-linear`. It may instead be a gap in the typed verifier. Where a `match` gives a
function's lens result, each arm ends the function with its own `back`, as in `pick` below,
rather than joining.

Phase 5 found that owned lenses exist only in dual mode: `mut ~` needs it, and a pure-mode
closure captures no lens. Phase 5 lowers `give`, `end`, owned parameters and lens captures
all the same, but `compileLinear` still rejects dual mode, so only tests that hand the
lowering dual-mode typed IR without shared reads reach them. Verifier rule 7 was enough as
it stood. `linear` is now a default backend of `corpus.test.ts`, which it adds about 7
seconds to; the other tests that run on selected backends have it only when asked.

Phase 6 differs from the plan in these ways.

- **Not quite only the generic program.** A row variable can stand for what a function
  throws, and an instance can make it empty, so the type alone does not say how a generic
  definition's function values are called. A definition is lowered again for each set of
  rows that its instances make empty (`throws-rows.ts`). Only the programs that mix the two
  get two copies.
- **No jump.** The linear IR cannot leave a `match` early. So a `match` with a throw inside
  gives `Ok` or `Raised` and is matched again, with the unwinding of what lies outside it
  done once, after it.
- **Put-backs are places.** A `back` that came from elsewhere was held in a lowering
  closure, where a join could not see it. A path that throws before a loan is given away, in
  a `match` whose other paths give it away, has to carry the loan's `back` out. Random
  programs found this as IR that the verifier rejected. Every such `back` is now kept in a
  place.
- **Verifier rule 7** counts an `Ok` as it does a tuple, since a function that may throw
  returns its lens result as `Ok(focus, back)`.

Two faults in typed IR turned up, which this plan did not fix; they have been fixed since.
The checker accepted these programs and the typed IR verifier then rejected them, for every
backend: a temporary lens whose cleanup has a `try`, where the verifier replays the cleanup
(`Duplicate temporary identity`); and a `try` while a borrowed match has its owner, where
lowering dropped the owner on the way to the `catch` (`Use while exclusively borrowed`).
[`typed-ir-throws.test.ts`](../../test/typed-ir-throws.test.ts) holds both down.

## Goal

Bring back what `src/value-passing/` did: lower pure Laminar to a small IR with no mutation,
places, loans or lenses, so that a lens is visibly a value plus a function that puts it back.

The new backend:

- lowers pure-mode programs to a **linear IR**;
- prints that IR, so it can be read;
- verifies, from the IR alone, that no value is used twice and that nothing is silently lost;
- translates it to JavaScript, runs it, and compares the result with the reference evaluator.

It is for understanding and for checking the compiler. Speed is not a goal.

Not covered: dual mode (shared values break the single-use rule; reject it with
`unsupported-linear`), a parser for the printed IR, and a typed linear IR.

## Where it sits

```
source -> checker -> typed IR -> lower-linear -> linear IR -> emit JS -> run
                        |                           |
                   eval-typed  <--- compare --->  verify-linear
```

**Decision: lower from typed IR, not from the AST.** The old `decompose.ts` walked the
untyped syntax tree, which kept its output close to the source. Doing that again would mean
re-deriving name resolution, evaluation order, branch joins, cleanup order, and every feature
added since. Typed IR already states all of these, and it is verified:

- `drop-place` cleanups say where a value is discarded, including on one side of a join;
- `borrow` and `release` say exactly where a lens opens and where it is put back;
- the sample corpus already runs on it, which gives a differential test for free.

The cost is that typed IR has many temporaries and nested scopes. The lowering and printer
must remove that noise (see [Readability](#readability)), or the main purpose is lost.

It runs on the generic program, before specialization. JavaScript needs no layouts, and
type-changing lenses need no work at all in value passing: a put-back function simply accepts
a value of another type. Unlike the C and Go backends, it never sees concrete IR.

`src/value-passing/` stays as it is. It is reference material only; the new code does not
import it.

## The linear IR

A first-order-looking functional language in A-normal form. A program is a set of top-level
functions and one entry block per unit.

```ts
type Var = { id: string; hint: string; must?: true };
type Block = { statements: Statement[]; result: Var };
type Statement =
    | { op: 'let'; pattern: Pattern; value: Expr } // traps if the pattern does not match
    | { op: 'drop'; value: Var };
type Expr =
    | { op: 'constant'; value: Literal }
    | { op: 'use'; value: Var } // a variable as it is, for a pattern to take apart
    | { op: 'string'; head: string; parts: { value: Var; tail: string }[] }
    | { op: 'tuple'; items: Var[] }
    | { op: 'record'; fields: { name: string; value: Var }[]; rest?: Var } // `rest` plus these
    | { op: 'construct'; name: string; items: Var[] }
    | { op: 'global'; name: string } // a definition or a native; use as often as needed
    | { op: 'lambda'; params: Var[]; body: Block } // moves its free variables in
    | { op: 'call'; callee: Var; args: Var[] } // consumes the callee and the arguments
    | { op: 'match'; value: Var; arms: { pattern: Pattern; body: Block }[] };
type Pattern =
    | { kind: 'bind'; var: Var }
    | { kind: 'literal'; value: Literal }
    | { kind: 'tuple'; items: Pattern[] }
    | { kind: 'record'; fields: { name: string; pattern: Pattern }[]; rest?: Pattern }
    | { kind: 'construct'; name: string; items: Pattern[] };
```

There is no assignment, borrow, scope, cleanup or lens form. `dup` is an ordinary native and
is the only way to copy.

### How lenses are encoded

A lens from `A` to `B` is a pair: the current focus (an `A`), and a way to give back a `B`
that returns the new values of whatever the lens borrowed from.

| Source form | Linear IR |
| --- | --- |
| borrowed lens parameter `~x` | takes the value; returns its final value next to the result |
| several lens parameters | returns `(result, x', y', ...)`, in parameter order |
| function returning a lens | returns `(focus, back)`; `back(new)` returns the lens parameters' final values, or `()` if it has none |
| owned lens `mut ~x` | passes the `(focus, back)` pair itself; the holder calls `back` |
| `x := v` | the old `x` is the result (unit if empty); `v` is the new `x` |
| `let y = ~x` | no code: `y` names `x`'s current variable |
| temporary lens `lens p <- e` | focus is `e`; `back` is a lambda holding the deferred cleanup |
| borrowed match | match the owner's value; `back` rebuilds it with the constructor |
| closure capture | the lambda moves the variable in |

One convention applies to every function value, so indirect calls need no special case.

Two examples, as the printer should show them. `@` marks a global and `!` a must-use
variable. First, `inc(~fst(~m))` followed by reading `m`:

```
fn @inc(x0) =
    let x1 = @+(x0, 1)
    ((), x1)

entry =
    let m0 = (1, 5)
    let (t0, !back0) = @fst(m0)
    let (r0, t1) = @inc(t0)
    drop r0
    let m1 = back0(t1)
    m1
```

Second, a function returning one of two lenses,
`fn pick(side, ~(a, b)) ~(match side { true -> a ; false -> b })`:

```
fn @pick(side0, p0) =
    let (a0, b0) = p0
    match side0 {
        true -> (a0, \v0 -> (v0, b0))
        false -> (b0, \v1 -> (a0, v1))
    }
```

The second shows the point of the exercise: the branch not taken is not lost. Each `back`
holds it and puts the pair together again.

## Lowering

This is the core of the work. The lowering keeps, for each typed-IR place, a **tree** of what
it currently holds:

```ts
type Held =
    | { kind: 'whole'; var: Var }
    | { kind: 'empty' }
    | { kind: 'parts'; shape: Shape; items: Held[] }; // shape: tuple, record or constructor
```

Moving `r.a` out emits `let {a, b} = r` and turns `r` into `parts` with `a` empty. Using `r`
whole again emits the matching construction. This replaces all mutation with new bindings.

Each typed-IR temporary of lens type becomes a lowering-time description, not yet code:

- `direct(slot)`: a place and path;
- `bundle(items)` and `tagged(name, items)`: tuple and constructor lenses;
- `computed(focus, back)`: from a call, `aslens`, or a joined branch.

**A `direct` lens takes nothing when it is made.** For `x := x + 1`, typed IR does
`acquire x`, then `move x`, then `swap`. So `acquire` only records the slot. The value is read
when the lens is used: at `swap`, `borrow`, `call`, `give`, `closure`, or a lens result.

`back` also stays a lowering-time function while the lens is used within one function body,
and is expanded in place at `release`. It becomes a `lambda` only when the lens leaves that
body or joins another: a lens result, a lens-valued `case`, or an owned lens that moves. This
keeps straight-line code free of closures.

| Typed IR | Lowering |
| --- | --- |
| `move` | split the tree as needed, return that variable, mark it empty |
| `acquire`, `lens-tuple`, `lens-construct`, `lens-variant` | build a description; no code |
| `swap` | take the old focus, put the new one |
| `borrow` of a direct lens | the alias place refers to the owner's slot; no code |
| `borrow` of a computed lens | bind the focus place; remember `back` under the loan |
| `release` | apply `back` to the focus; bind the owners' new values |
| `restored` | reassemble the lens parameter; it becomes a returned value |
| `drop-place`, `bind` with `drop` | `drop` every variable still held there |
| `call` | take each lens argument's focus, call, destructure, put each final value back |
| `scope`, lens result | compose: the new `back` runs the old one, then the scope's cleanup |
| `case` | lower each arm from a copy of the trees, then join (below) |
| `case-focus` | match the focus; `back` rebuilds it from the arm's `written` pattern |
| `aslens` | `back` binds the final value, runs the cleanup block, returns the places it held |
| `closure` | build a `lambda` over the moved captures |

**Joins.** After lowering the arms, find every outer place that any arm rebound. Each arm
returns those variables after its result, and the `match` binds them once. A place that is
empty in the joined state is dropped in the arms that still hold it.

**Joined lenses.** Arms of a lens-valued `case` may borrow different owners. Every arm's
`back` returns the same list: the union of all arms' owners. Owners an arm did not borrow are
held in its `back` and returned unchanged. The typed verifier already protects that union
while the lens is open, so holding them is safe.

## Verification

`verify-linear.ts` sees only the linear IR: no typed IR, no lowering state, and no types.
The IR is checked as **strictly linear**, with discards written out:

1. Every variable is bound once, and used only in scope, after its binding.
2. Every variable is consumed exactly once on every path, by a use or by `drop`.
3. All arms of a `match` consume the same outer variables. Their patterns bind their own.
4. A `lambda` consumes its free variables where it is built. Its body is checked on its own.
5. `global` is not a variable and may be used any number of times.
6. A `must` variable cannot be dropped.
7. A `lambda` that captures a `must` variable must itself be bound to a `must` variable or be
   the result of its block, directly or in a tuple.

The source language is affine, and so is this IR in effect: `drop` is allowed on any ordinary
variable. Writing it out means that a value the lowering forgets is an error rather than
passing as an affine discard.

`must` covers what that still misses. A `back` may run effects (the cleanup of a temporary
lens can print), so dropping one changes behaviour. Pure affine checking would accept it.

**Limit.** `must` is a mark that the lowering places, so the verifier cannot find a missing
mark. Without types it cannot follow a `back` through a returned tuple into its caller. If
this proves too weak, the next step is a linear type system for this IR; do not start there.

The verifier also checks that arms of one `match` agree on result arity where it is visible,
and that direct calls to known globals have the right argument count.

Failures raise `BackendDiagnostic` with code `invalid-linear-ir`, naming the function and
variable. It runs after every lowering, before printing or emitting. The CLI also prints the
IR when verification fails, since a rejected program is the one worth reading.

## JavaScript

The translation should be dull enough to trust by eye: `let` becomes `const`, `lambda` an
arrow function, `match` a chain of `if`s ending in a trap, and tuples become arrays. `drop`
emits nothing.

`runtime.ts` implements the natives in the same calling convention. `fst` and `[]` return
`[focus, back]`. Because the program is linear, vector updates **mutate in place**. If the IR
were not really linear, aliasing would change results and the comparison tests would catch
it, so this tests the IR a second way.

Values must match the reference evaluator's: `Int` as wrapping `bigint`, `Float` as
`number`, distinct `Char` and unsigned words, and the same rules for showing values in
interpolation. Reuse `frontend/display.ts` and `scalars.ts`; do not copy them. Where
`eval-typed.ts` has the logic inside its closure, move it to a shared module only if the move
is mechanical.

Deep recursion will use the JavaScript stack. Accept that, and list any samples it excludes.

## Readability

This is a requirement, tested by snapshots.

- Name variables after source bindings (`x0`, `x1`), using binding records. Use `t` for
  temporaries and `back` for put-back functions. Number them per function.
- Do not emit a binding for a typed-IR temporary that only renames a variable.
- Do not bind and then drop a unit that is known to be unit, such as the old value in
  `x := x + 1`. The first example keeps `drop r0` because it comes from a call.
- The printer may inline a constant or global used once, and the values that make up a
  block's result, as in the second example. It must not reorder effects.
- Infix operators print as calls.

## Layout and commands

```
src/linear-ir/linear-ir.ts       types
src/linear-ir/lower-linear.ts    typed IR -> linear IR
src/linear-ir/verify-linear.ts   linearity checks
src/linear-ir/print-linear.ts    text form
src/backends/js/emit.ts          linear IR -> JavaScript
src/backends/js/runtime.ts       natives
docs/linear-ir.md                the contract, written as phases land
```

```
laminar emit <file> --target linear      print the verified linear IR
laminar emit <file> --target js          print the JavaScript
laminar run  <file> --target js          run it
```

These branch off in the CLI before `TargetConfig`, as `--target reference` does, because
there is no ABI or layout to describe.

## Phases

Each phase ends with `bunx tsc --noEmit` and the targeted tests passing. Every lowered
program is verified. Anything not yet supported raises `unsupported-linear` naming the
construct. It never falls back to another evaluator.

1. **IR, printer, verifier.** No lowering. Tests build IR by hand: accepted programs, and one
   rejection for each verifier rule.
2. **A thin path end to end.** Constants, tuples, constructors, `move`, `bind`, direct
   lenses, `swap`, borrowed lens parameters, direct calls and recursion, owned `case` with
   joins, scalar natives; JavaScript emission, the CLI, and `linear` as a corpus backend.
3. **Records and partial moves.** Record values and patterns, field moves and refills,
   wrapper steps, strings.
4. **Computed lenses.** Lens results, computed loans, lens-valued scopes and `case`,
   constructor lenses, `case-focus`, `aslens`, `fst`, and vector natives. This is the part
   that explains lenses, so give it the most snapshot examples.
5. **Closures.** Captures, indirect calls, owned lenses (`give` and lens captures).
6. **Exceptions.** A call that may throw returns `Ok` or `Raised`. Both carry the lens
   parameters' final values, and `unwind` steps are lowered on the `Raised` side. Until then,
   reject `throw` and `try`; a native failure such as division by zero aborts the run.

Left out until wanted: dependencies (`needs`) and tasks and channels. `lower-needs.ts` works
on specialized programs, so dependencies need either specialization first or their own
lowering. Waiting natives would force the emitted JavaScript into generators.

## Testing

- **Differential.** Add `linear` to `test/backend/backends.ts`: lower, verify, emit, run, and
  compare result and output with the sample's expectation. It needs no toolchain.
- **Coverage ratchet.** Snapshot the list of samples rejected as `unsupported-linear`, with
  the reason, so each phase visibly shrinks it. Any other failure fails the test.
- **Snapshots.** Printed IR for a few dozen small programs, starting with current-syntax
  versions of the cases in `value-passing/decompose.test.ts`. These are the documentation, so
  review changes to them by reading them.
- **Mutation.** Take IR lowered from real samples; duplicate a use, delete a `drop`, delete a
  call to `back`, drop a `must` variable, and unbalance two arms. Each must be rejected.

Do not make `linear` a default corpus backend until phase 5, and run targeted tests only.

## Risks

- **Direct lenses read late.** The late read is right for `x := x + 1`. Before phase 4,
  confirm what typed IR lets happen between making a computed or joined lens and using it,
  especially reads of a place that a branch lens targets. Where such a read is legal, making
  the `back` lambda must wait until the lens is first used. Write those programs as tests
  first.
- **Two accounts of lens owners.** Joined lenses need each lens's owner list, which the typed
  verifier derives for itself. Derive it again in the lowering rather than exporting verifier
  internals; disagreements then show up as verification failures or wrong results.
- **Readability.** If phase 2 output is much noisier than the examples above, fix it before
  phase 4, when closures make noise far harder to remove.
- **Moving target.** Typed IR changes often. Match on instruction and cleanup kinds
  exhaustively, so a new one is a type error here.
