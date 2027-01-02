# Laminar LLM Cheatsheet

Generation reference for the current checked language. Details: [Language Guide](language-guide.md).
Do not invent syntax or APIs from Rust, JS, Python, or old Laminar snapshots.

## Validate

```sh
bun run laminar check main.lm
bun run laminar run main.lm --target reference --type-errors strict
bun run laminar test main.lm --type-errors strict
```

`run/build/emit/test` default to deferred type errors: successful execution is NOT proof of
valid typing. `check` is always strict. Backend/host support varies. In defer, a top-level
expression and a platform `main` may throw beyond their declared rows; the error escapes, is
reported, and aborts the run (not a trap), and no `try` catches it.

## Syntax

- `.lm`; `// comment`, `/* comment */`; newline-separated block items.
- Block result = final expression; no `return`, `while`, `break`, `continue`, or JS arrow lambdas.
  `for` is a loop over a source, below.
- A binary expression may break after a trailing operator (`a ||` newline `b`) or before an
  unambiguous leading operator (`a` newline `|| b`); blank lines/comments do not end it. A
  line-leading `-` or `not` is a new statement; a trailing `-` continues.
- `let pattern = expression`; assignment `place = expression`; swap `place := expression`.
- Unit `()`; empty record `{}`; tuple `(a, b)`; grouping `(a)`.
- `fn f(x, ~y) { body }`; anonymous `fn (x) { body }`; calls `f(x, ~y)`.
- `f(a, b)` = two args; `f((a, b))` = one tuple arg.
- `f :: (A, B) => C` before definition; inline `fn f(x: A): B { ... }`.
- Type args: `List(Int)`, NOT `List<Int>`. Lowercase type variables: `a`, `b`.
- Top-level functions/constant schemes instantiate per use. Local stored values/functions are
  monomorphic. A local function that captures only shared values can be called repeatedly.
- Recursive groups are monomorphic internally. Source `where` clauses
  state methods only: `f :: (a) => b where [a.get : (a) => b]`. The receiver is `a`,
  `mut a`, `~a` or `mut ~a`; `x.get()` lends `x` to a lens receiver.
  In a clause for `walkShared`, `walkOwned`, `walk` or `walkMut`, `mut ~env, ~view` after the
  receiver are picked by each call. Only `for` has its clause inferred.
- Destructuring: `match v { mut Tag(x) -> ... }` keeps payloads owned; ordinary arms share.

## Ownership: shared and owned

- `let x = ...`, `fn f(x)` = shared, immutable, reusable. Cannot assign `x`; a read-only lens `~x`
  views it.
- `let mut x = ...`, `fn f(mut x)` = owned, assignable. A read consumes it, EXCEPT a scalar (`Int`,
  `Float`, `Bool`, `Char`, `U8`, `U32`, `U64`, number-bounded type variable), which is copied: `n + n`
  is fine; `(v, v)` on a `mut` vector (or String, record, tuple, nominal) is `use-after-move`.
- Preserve an owned value with `dup(~x)` or shorthand `!x`; also `!r.field`, `!v[i]`, `!v[i].x`. Example:
  `let mut v = [:6:]` then `let w = dup(~v)`.
- Consumed storage is empty until reassigned; `n := 7` replenishes it (its type may change).
- Fresh values are owned and can be used directly. `let a = n` moves an owned `n` into a shared
  `a`, which then cannot be assigned.
- Copies of shared values: `dup(sharedValue)` or `dup(~sharedValue)` → owned.
- NEVER `dup(ownedValue)` unless it is a scalar (`dup-of-owned`); use `dup(~ownedValue)`.
- A scalar read copies through any lens (read-only included), and a closure captures a copy of it.
- A shared aggregate cannot initialize `mut` storage, fill an owned slot, or go to a `mut`
  parameter (`shared-into-mut`); copy it first. `let mut ys = dup(xs)` edits a copy of shared `xs`.
- Writing to a shared value is `plain-lens`; to a constant, `constant-place`.
- Written function types: `(A) => B` shared positions; `(mut A) => mut B` owned positions. Inline:
  `fn f(x: A): mut B { ... }` promises an owned result; `: B` leaves its ownership to inference.
- `type linear T = Backing`: owned, exactly-once consumption; no copy/drop; `let mut`, `mut`
  parameters. Containing nominal types must be linear too. `alias` takes no `linear`/`opaque`.
- `once (...) => ...`: owned callback callable once or droppable. `linear (...) => ...`: must
  call once. A closure that captures a `mut` value is single-use.

After a branch, anything consumed on ANY path is unavailable until replenished. Closures capture
at creation; never borrow an outer binding from inside a closure. Borrowed views cannot escape
into tasks.

## Lenses and swap semantics

- Lens spellings: `~A`/`~x` read-only borrow; `mut ~A` writable borrow of `mut` storage;
  `own ~A` owned lens (callee ends it; always writable). The call site always writes `~`.
- `fn inc(mut ~x) { x = x + 1 }`; call `inc(~n)` with `let mut n`.
- A read-only lens cannot write or move: `fn f(~v) { v }` is `readonly-lens-write` for a non-scalar;
  use `dup(~v)`.
- Writable weakens to read-only; read-only never goes to a `mut ~` or `own ~` parameter.
- Two lenses of one `mut` place in a call conflict even if both are read-only; shared views do not.
- A lens is ACCESS TO A PLACE, not a value: NEVER put lenses in data (`[~a]` is a parse error) or design
  a feature that would. Build ONE LARGER LENS: `~(a, b)`, `~Some(a)`, `~[a, ...rest]`; ending it ends every
  part. To refer to part of other data, store an index/key. See
  [How to think about lenses](language-guide.md#how-to-think-about-lenses).
- Closures may capture an owned lens (it moves in; the closure must be called), never a borrowed one.
- `A/B` lens: starts with `A`, must finish with `B`. `~A` = `A/A`.
- `place = expression` drops the old value (not linear) and is a statement: its own line, or a whole
  function body, branch or arm, giving `()`. Not a value: `f(x = 1)` and `a = b = 1` are errors.
- `:=` returns old contents STILL PRESENT at swap time. If RHS moved them out, returns `()`.
  Scalars are copied by the RHS, so `let mut x = 1` then `let old = x := x + 1` gives 1. For a plain
  update write `x = x + 1`, which is `()`. After reading a generic place, using what `:=` returns is
  `generic-old-value`.
- Returning lens: `fn first(mut ~(a, b)) { ~a }`. Call as `~first(~pair)` or `first(~pair) := value`.
- `let view = ~place` exclusively borrows owner UNTIL BLOCK EXIT. Use an inner block, end it,
  then read owner. Every borrowed focus must be full on return/scope exit/checked throw.
- `let (a, b) = ~pair`, `let {x, y} = ~r`, `match ~xs { ... }`: borrowed views into contents.
- Borrowed match preserves selected constructor and payload types; no union `...rest` arm.
- No overlapping lens args in one call; different indices of ONE vector count as overlapping.
- Fixed lens `=A` or `A/=B`: inspect/update parts, cannot replace whole assembled value.
  Structural constructor lenses and vector slices are fixed.
- Raw returned lenses must come from lens parameters, not ordinary local storage.
- Computed lens: `fn shifted(mut ~x) ~{ lens final <- x + 2` then newline `x := final - 2 }`.
  `<-` sets up once; remaining body cleans up later using FINAL contents; cleanup cannot throw.
- `own ~x` takes OWNERSHIP of an owned lens; a borrowed lens/reborrow cannot move into `own ~x`.
- A returned lens keeps the listed inputs borrowed until it ends: `=> mut ~T borrows [pair]`. `borrows []`
  keeps none, so the result is `own ~T`. Omitting the clause keeps every borrowed lens parameter, as before.
  Write labels as `pair: mut ~(Int, Int)`. See [returned lenses and borrows](language-guide.md#returned-lenses-and-borrows).

## Data and control

| Need | Syntax / rule |
| --- | --- |
| Scalars | `Int`, `Float`, `U8`, `U32`, `U64`, `Bool`, `Char`, `String` |
| Literals | `1`, `0xff`, `1.0`, `true`, `'a'`, `"text ${expr}"`; no negative patterns |
| Numeric context | Integer literals default `Int`; use `2.0` / signature for Float. No implicit numeric conversions |
| List | `List(a)`, `[]`, `[a, b]`, `[head, ...tail]`; destructure recursively |
| Vector | `Vector(a)`, `[::]`, `[:a, b:]`; NOT a list |
| Vector read | ONLY `dup(~v[i])`, `!v[i]`, or borrow `~v[i]`; bare value `v[i]` fails |
| Vector write | `v[i] := value`; same element type, always restore; needs owned `let mut` vector |
| Map and set | `Map(k, v)` and `Set(k)`; use `Map.empty()`, `Set.empty()` or `fromList` with a `Hashable` key |
| String builder | `StringBuilder`; `let mut out = StringBuilder.empty()`; use it to build text in a loop |
| Bytes | `Vector(U8)`; no separate type |
| Field of an element | `!v[i].x`, `~v[i].x`, `v[i].x = e`, `s.items[i].pos.x = e`; `e` runs before the element is borrowed; bare `v[i].x` fails |
| Record | `{x: value, y: value}`; `r.x`, `~r.x`; type `{x: Int, ...r}` for open row |
| Record pattern | `{x, y: renamed}`, `{x, ...rest}`; borrowed patterns cannot bind rest |
| Add field | `{...r, x: value}` requires x absent |
| Update field | `{...r, x = value}` requires x present, same type |
| Remove field | `{...r, -x}` |
| Change field type | `{...r, -x = value}` |
| Structural case | `Ok(value)`, `Empty`; type `[Ok(a), Empty, ...r]` |
| Alias | `alias Name(a) = T`; no new identity, no recursion; no `linear`/`opaque` |
| Nominal | `type Name(a) = T`; closed backing, recursive data allowed; `:=` is never a type declaration |
| Scalar wrapper | `UserId.(7)`; pattern `UserId.(n)` |
| Nominal record | `Point.{x: 1, y: 2}`; pattern `Point.{x, y}` |
| Nominal union | `Color.Red`, `Tree.Node(left, right)`; patterns same forms |
| Opaque | `type opaque T = ...`; representation private to file; `derive eq` in own impl for equality |
| Conditional | `if c { a } else { b }`; `else if` chains; `else`/`else if` same-line after `}` or next line; NO `then` |
| No else | `if c { ... }` requires unit/nonreturning branch |
| Loop | `for x in xs {}`, `for mut x in xs {}`, `for ~x in ~xs {}`, `for mut ~x in ~xs {}`; keyed `for k, x in xs {}` (index or map key); type `()` |
| Range | `start..end`: `Int`s up to, not including, `end`; type `Range`; `0..n - 1` = `0..(n - 1)`; `0.. -1` needs the space |
| Match | `match v { A(x) -> expr; B -> expr }`; newline arms also supported |
| Several patterns, one arm | `A(x) \| B(_, x) -> body`, in `match` and `catch`; tried left to right |
| Catch-all | `_ -> body` drops; `other -> other` retains whole type |
| Union remainder | FINAL `...rest -> body` removes fully covered earlier cases; structural remainder |

All patterns of an `A(x) | B(x)` arm bind the SAME names at the SAME types (`or-pattern-names`,
`type-mismatch`); use `_` for other parts. Keep them on ONE line, with spaces around `|`. No nesting:
`Some(A(x)) | Some(B(x))`, NOT `Some(A(x) | B(x))`. `...rest` cannot be one of them; it gets its own
final arm. `mut` goes once, first: `mut A(x) | B(x) -> ...`. In `match ~v` the names are lenses.
Redundant patterns are errors (`repeated-pattern`, `unreachable-arm`).

Matches must cover payloads too: `A(1)` alone is not exhaustive. Literal scalar patterns need
catch-all; Bool can cover both cases. Let/parameter patterns must be irrefutable. No width
subtyping; use record/union rows. Recursive types must be nominal and preserve recursive type
arguments unchanged. Bare tags/records become nominal only with already-known expected type;
qualify to avoid order dependence. Existing structural variables never auto-wrap. Prelude
`Some`/`None` default to `Option`; other bare tags are structural. Typos can create new tags.

## Loops

- Sources: `Vector`, `List` and `Map` (all four headers), `Range` (no `~`), `Set` (no write loop), a slice (`~` only),
  or a type with a walker. The binding is any irrefutable pattern: `for (k, v) in pairs`, `for _ in 0..n`.
- Keys: `for i, x in xs` (index of a vector or list), `for k, x in m` (map key). Over `~`, write
  `for k, ~x in ~m`; `for k, x in ~m` is a syntax error. `Range` and `Set` have no key. Keyed `for` needs
  braces where a comma separates things: `let y = { for k, ~x in ~m { ... } }`.
- `Map` loops visit values (`for ~v in ~m`); `Set` loops visit keys (`for ~x in ~s`; `for mut ~x` is rejected).
  Loops over a map or set build no list, and borrow the source: the body cannot insert, remove or clear it.
  Order is table-slot order, not insertion order, and can change after insertion, removal or growth.
- `for x in xs` CONSUMES a `mut xs`; use `for ~x in ~xs` or `for x in dup(~xs)`. `for mut x` needs an owned
  source. Write through elements with `for mut ~x in ~xs { x = x * 2 }`. A lens loop borrows a `mut` source: do not
  name it in the body.
- The body may read and assign outer `mut` bindings: `for x in xs { sum = sum + x }`. An outer value it moves
  must be put back before the pass ends (`loop-state`). The body's value is dropped.
- Loop to a live count: `for mut ~x in ~Vector.slice(~xs, 0, count)`, or `for i in 0..count { f(~xs[i]) }`.
- Early exit, two sources in step, removing while walking: write a recursive function.
- Own type: `impl T` members `walkShared(t, ...)`, `walkOwned(mut t, ...)`, `walk(~t, ...)`,
  `walkMut(mut ~t, ...)`, one for each header in order. Each then takes `mut ~env, ~view, visit`, calls
  `visit(element, ~env, ~view)` for each element, and passes `~env, ~view, visit` on when it recurses.
- `fn total(c) { ... for x in c ... }` is generic with no clause. With a signature, write the clause that
  `missing-constraint` prints.
- Over an own type, `acc = f(acc, x)` where `f` can throw is `unrestored-lens-on-throw`.

## Operators and builtins

- Arithmetic `+ - * / %`, unary `-`; equality `== !=`; order `< <= > >=` (numbers and `Char` only); boolean `not && ||`.
- Total order: `x.compare(y)` returns `Ordering` (`Less | Equal | Greater`). Built in for `Int`, `U8`,
  `U32`, `U64`, `Char`, `Bool`, `Float` (NaN greatest, `-0.0 < 0.0`), `String` (code point order),
  `Option`, `Result`, `List`, tuples, closed records and closed unions. Nominal types need
  `derive ord` in their own `impl`, or a `compare` member. Generic code: `where [a.compare : (a, a) => Ordering]`.
  `Ordering.of(x, y)`, `Ordering.reverse(o)`. `compare` can be `Equal` where `==` is false (NaN).
- `&&` / `||` short-circuit. Low → high: `..`, `||`, `&&`, equality, order, `%`, `+ -`, `* /`.
  `%` binds LESS tightly than `+`. Parenthesize. `not a == b` = `not (a == b)`.
- Bit ops: `bitAnd`, `bitOr`, `bitXor`, `bitNot`, `bitShiftLeft/Right`, `bitRotateLeft/Right`.
- `Vector.array(n, init)`, `Vector.size(~v)`, `Vector.swapElements(~v, i, j)`,
  `Vector.slice(~v, start, end)`; initializer copyable; slice fixed. `Vector.slice`,
  `Vector.swapElements` and `fst` need `mut ~v`; read-only code uses `~v[i]` or destructuring.
- Resize a `mut` vector: `v.push(x)`, `v.pop()` (`Option`), `v.unshift(x)`, `v.shift()` (`Option`),
  `v.insert(i, x)`, `v.remove(i)` (both `IndexOutOfBounds`), `v.append(other)` (consumes `other`),
  `v.truncate(n)`, `v.clear()`. `unshift`, `shift`, `insert`, `remove` are O(n).
- `Map.insert(~m, key, value)` and `Map.remove(~m, key)` move out the previous value as an
  `Option`. `Map.get(~m, key)` copies the value. `Set.insert(~s, key)` and
  `Set.remove(~s, key)` return whether membership changed. Iterate with `for` loops over the table;
  `Map.entries(~m)` and `Set.toList(~s)` copy a list when one is wanted. Order depends on table-slot placement.
- `String.charList(s)`, `String.charCount(s)`, `String.byteCount(s)`, `String.split(s, sep)`,
  `String.join(parts, sep)`, `String.stripPrefix(s, prefix)`; `Char.code(c)`, `Char.fromCode(i)`,
  `Char.isAsciiAlpha(c)`, `Char.isAsciiDigit(c)`, `Char.isAsciiAlnum(c)`.
- `StringBuilder.append(~out, x)` adds what `"${x}"` shows; `StringBuilder.take(~out)` returns the text and
  empties the builder; `StringBuilder.byteCount(~out)`. NOT `out.append(x)`. In a loop, never
  `s = "${s}${x}"`: it copies `s` each time.
- `String.toUtf8(s)` → `Vector(U8)`; `String.fromUtf8(~bytes)` → `Result(String, {offset: Int})`, strict, `offset` of
  the first bad sequence. Part of a buffer: `String.fromUtf8(~Vector.slice(~bytes, start, end))`.
- `Float.fromInt(i)`, `Float.fromInteger(n)` (any whole number), `Float.round/floor/ceil/trunc(f)` → Int.
- `Int.abs/min/max`, `Float.abs/min/max` (NaN if either is NaN), `Float.sqrt/sin/cos` (radians; the last
  digits of `sin` and `cos` differ between backends).
- `import Rng` (no file needed): `Rng.seeded(seed)`, `Rng.float(~rng)` in `[0.0, 1.0)`,
  `Rng.int(~rng, low, high)` in `[low, high)`, `Rng.next(~rng)` → U64; same sequence on every backend.
- `Int.fromInteger(n)`, `U8/U32/U64.fromInteger(n)` truncate to width.
- `Bool.not(b)`; globals `dup`, `fst`, `assert`, `assertEqual`, `panic`.
- `List.map(xs, f)`, `List.filterMap(xs, f)`, `List.all(xs, p)`, `List.tryMap(xs, f)`; pure
  callbacks; method forms `xs.map(f)`. `tryMap` returns the prelude `Result(List(b), e)`.
- No old globals `size`, `array`, `charList`, `toFloat`, `toU8`, etc.
- `Int` and unsigned arithmetic wrap; whole-number `/` and `%` can throw `DivisionByZero`. Default TS Int has safe-number limits;
  `--ints exact` where supported. Interpolation accepts supported display scalars/strings,
  not arbitrary container/opaque values.

## Members, modules, constants

- `impl T { fn ...; const ...; type ... }` (prefer newline items). One impl per local nominal
  type; none for aliases, imports, builtins, or prelude types. Members call each other by plain name.
- Known nominal `r.m(a)` = `T.m(r, a)`. A lens-first member borrows its receiver: `v.size()` =
  `Vector.size(~v)`; a writing receiver needs `mut` or `mut ~`; temporaries are `method-receiver`.
- `r.m` alone is a field, not a bound method. `T.m` obtains member value; `(r.m)(args)` calls field.
- `collections/Stack.lm` must declare `type Stack ... = ...`. Public = matching type + impl
  members recursively; all other definitions private; no top-level executable expressions.
- Imports BEFORE other items: `import collections/Stack as S exposing [push, empty]`.
  Unquoted path, no `.lm`; bare from source root, `./` / `../` relative. Exact case; no cycles.
- Lowercase entry files aren't importable. No wildcards, per-member aliases, or constructor imports.
- `const name = expression`: a shared value at file or `impl` level. Pure syntax rejects it
  (`pure-syntax`); there, use `fn name() { ... }` and call it. Computed once at
  compile time by the reference evaluator: may call functions, no effects/dependencies, errors must
  be caught in strict checking; functions/linear values are refused. A shared read, not a place:
  `~name` views it read-only; `let mut m = dup(name)` gives an owned copy.
- Namespace: `type Math = []` plus `impl Math { ... }`.
- Nominal record defaults: `type Settings = {width: Int = 800, title: String}`;
  `Settings.{title: "Hi"}` fills width. Only nongeneric, nonlinear nominal records; closed
  literals only (no const references/calls). No implicit Option default; no default-filling spreads.

## Dependencies, checked errors, effects

- Dependency read `#clock()`; `inject clock = topLevelFunction` for rest of block. Needs inferred.
  Closure needs come from CALLER.
- `throw Bad(payload)` throws STRUCTURAL union only. Nominal values may be payloads.
- `try { work() } catch { Bad(x) -> fallback(x); ...rest -> throw rest }`.
  One arm for several errors: `Constraint(m) | Failed(m) -> report(m)`.
  Unmatched errors propagate. Catching impossible cases fails (`unreachable-catch`).
- Short `try e` turns escaping checked errors into a value: `Ok(e)` or `Err(error)`.
  Desugars to `try { Ok(e) } catch { error -> Err(error) }`; with no expected type the type is
  structural `[Ok(T), Err(E)]` (name it with a local `alias` if needed). The prelude
  `Result(a, e)` is the nominal union `[Ok(a), Err(e)]`; an expected `Result` type makes the
  constructors nominal `Result.Ok`/`Result.Err`.
  Match nested `Err(Negative(n))`; `E = []` is empty and uninhabited when nothing can throw.
  `try` takes a tight operand (unary/postfix/primary, `(...)`, `{...}`) and binds tighter
  than infix: `try f() + g()` = `(try f()) + g()`. No lens or borrowed results. Catches
  checked errors only: effects, needs and traps behave as ordinary `try/catch`.
- Standalone script expressions must have NO unresolved dependencies or uncaught checked
  errors under `check`/strict. In defer, an error beyond the allowed row escapes, is reported
  and aborts the run (no `try` catches it). Wrap fallible arithmetic, indexing, conversion,
  assertions, and host operations as needed.
- All exiting lenses must be full; no live untransferred linear values on throw. Never empty a
  lens before a fallible call: use `let mut next = parse(dup(~x))` then `x := next` (`parse`
  takes `mut n`, so its result is owned).
- No escaping checked errors in a cleanup or a detached task. Traps are NOT catchable. Domain
  failures (division, indexing, conversion, `panic`, `assert`, console output) are checked errors;
  see [Runtime failures](language-guide.md#runtime-failures) for the labels and the exceptions.
- Arrow entries: `={log: (String) => (), [Bad(Int)], !Sleep}> Result`.
  Record entries = dependencies; union entries = throws; `!` entries = effects.
- Ordinary definition `=>` infers. `={}>` = no needs/throws (effects still inferred).
  `={e, []}>` = dependency row, no throws; lone `={e}>` can cover needs AND throws.
  `![]` explicitly forbids effects. Effects aren't exceptions.
- Nominal backing / dependency function type: bare `=>` = no needs/throws; stored nominal
  function types MUST state effects, e.g. `type Job = [Run(() ={![]}> ())]`.
- `effect Name` declares an identity; explicit platforms declare hosted operations/contracts.
  Apps select `app { pf: platform "../path" }` then `import pf.Console`; follow the contract.
- On a platform whose `main` is `() -> ()`, omit `main` and write one or more top-level
  expressions in the app root. They run in order as a synthesized entry: every value is dropped
  and the entry returns `()`. The cell paths (playground, hot CLI, `run --target reference` on a
  main-less document) show each value as a cell; compiled targets print nothing and a failing
  expression aborts the run. Definitions stay top-level; the contract still checks dependencies,
  effects, and throws. If `main` takes arguments or returns something other than `()`, write it
  explicitly or the app reports `platform/entry-needs-main`. On a platform that requires `main`,
  combining explicit `main` with top-level expressions is an error even in defer mode.
- Effectful host services (console I/O, files, randomness, tasks, channels, network) come from
  the selected platform, not ambient globals: call `Console.getInput(...)`, never `getInput`.
  `print`, `getInput`, `waitKey`, `sleep`, `random`, file, channel and network names are
  unbound outside a platform that declares them; so are the short effect spellings such as
  `!Stdout` and `!Sleep`.
- A headerless CLI or playground application selects `laminar:default`. Its `main` returns
  `()` and the root gets `Console.print(String)` (newline) and `Console.write(String)` (no newline).
  Use explicit output; there is no automatic display. For stdin, files or randomness, select a
  different platform, e.g. `demo-io`. To see a main-less document's values on the CLI, run it
  with `--target reference` (or `--repl`); each top-level expression is shown as a cell value.

## Async calls and tasks

Needs a platform that declares waiting operations (e.g. `Clock.pause`, `!Async`); the default platform
does not. Header: `app { pf: platform "../async-cli" }`. Details: [Async calls and tasks](language-guide.md#async-calls-and-tasks).

- `!Async` = may wait (builtin effect, inferred). Calling a waiting function just waits.
- `let t = ~async f(x)`: owned lens on a task; args evaluated by the caller. Bare `async f()` and a bare `~async f()`
  statement are syntax errors. Pure syntax rejects `async`.
- `Task.await(~t)` gives `t` or throws `e`, and consumes `t`: a second await is `use-after-move`.
- `Task.cancel(~t)` cancels and returns once unwound. Leaving scope does the same, newest first, one at a time.
  A cancelled task stops at its next wait; one that only computes is not interrupted.
- Unused task (name never mentioned again on any path) is `unused-task`. Use await, cancel or detach.
  Awaited on only some paths is fine.
- Errors of `~async f()` are open until awaited; `Task.await` closes them to what it throws.
- A linear value live across an async call is `linear-live-at-throw`. Finish with it first, or hold it in an owned lens.
- `Task.detach(~t)`: only for `Task((), [])`, so the task catches its own errors. Never cancelled; ends with the program.
- Groups: `Task.all(~[async f(1), async g(2)])` gives results in list order; first error to happen throws and cancels the rest.
  `Task.race(~[...])` gives the first to finish and cancels the others. Timeout = race with a sleep that throws.
- Group parameters: `(own =List(Task(t, [...e])))` in signatures, not `own ~List`. A list bound to a name is
  borrowed: `let ts = ~[...]; Task.all(~ts)` is `borrowed-lens-move`; write the list in the call.
- `Task.all(~[])` is `[]`. `Task.race(~[])` waits until cancelled (a deadlock is reported if nothing else can run).
- Losers of a race: results dropped. A cancelled task that already finished: result dropped.
- A send of a non-`Droppable` value is never interrupted; a cleanup that never finishes hangs its parent.
- C and direct Wasm reject tasks.

## Pure teaching syntax

`--pure` (CLI) or `pure: true` (API) checks one file in pure syntax, which the compiler rewrites
to ordinary Laminar first: every binding and parameter becomes `mut`, every lens writable (`~` =
`mut ~`), and local functions single-use. It rejects `mut`, `own`, `const`, `type linear`,
written `once`/`linear` types, `derive schema` and imports (`pure-syntax`). Diagnostics use the
ordinary spelling.

```laminar
fn increment(~x) { x = x + 1 }
{
    let pair = (2, 3)
    {
        let first = ~fst(~pair)
        increment(~first)
        ()
    }
    let (a, b) = pair
    Console.print("${a}, ${b}")
}
```

## Tests and final generation check

- `test "name" { assertEqual(actual, expected) }`.
- `rejects "use-after-move" { let mut x = [:1:]` newline `(x, x) }` checks rejection.
- Before emitting code: decide `mut` for every value you update or read twice; count owned
  uses; replenish every lens; scope borrowed views; qualify nominal constructors; use index lenses;
  handle inferred throws; use current builtin names; run strict checker. Do not declare
  unimplemented host APIs to bypass errors.
