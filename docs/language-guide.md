# Laminar Language Guide

Laminar is a statically checked, expression-oriented language built around **flow typing**:
functions can consume values, borrow storage through lenses, and put values back with a
different type. Its compiler has reference execution and several compiled backends.

This guide describes the language implemented in this checkout. Each Laminar code block is an
independent example, checked as ordinary Laminar unless it says otherwise. The one
[pure teaching syntax](#pure-teaching-syntax) is a separate, single-file surface and is marked
where it appears. For a compact generation reference, see the [LLM cheatsheet](language-cheatsheet.md).

## Contents

- [Getting started](#getting-started)
- [Source and expressions](#source-and-expressions)
- [Values and operators](#values-and-operators)
- [Functions and types](#functions-and-types)
- [Ownership](#ownership)
- [Assignment and lenses](#assignment-and-lenses)
- [Control flow and patterns](#control-flow-and-patterns)
- [Lists and vectors](#lists-and-vectors)
- [Records](#records)
- [Unions and nominal types](#unions-and-nominal-types)
- [Type members and modules](#type-members-and-modules)
- [Dependencies, errors, and effects](#dependencies-errors-and-effects)
- [Constants and tests](#constants-and-tests)
- [Platforms and host operations](#platforms-and-host-operations)
- [Common mistakes](#common-mistakes)
- [Pure teaching syntax](#pure-teaching-syntax)

## Getting started

From the repository root, check and run a source file with:

```sh
bun run laminar check main.lm
bun run laminar run main.lm --target reference --type-errors strict
bun run laminar test main.lm --type-errors strict
```

`check` always rejects type errors. By default, `run`, `build`, `emit`, and `test` report type
errors but defer them to a fatal `trap` if the invalid code is reached. Therefore a
successful run alone does **not** prove a program type checks. Use `check` and strict execution
while developing. The [command-line reference](cli.md) lists every command, target and option.

In defer mode a top-level expression and a platform `main` may throw beyond their declared rows.
Such an error is not caught by anything that does not name it; it unwinds, is reported, and aborts
the run, like an uncaught exception. This is a reported abort, not a trap. `check` and
`--type-errors strict` still reject it.

A file with no header runs as an application on the bundled `laminar:default` platform. If the
file has no `main`, its top-level expressions run as REPL-style **cells**, in file order: each is
checked and run on its own, like a line typed at the REPL, and declarations stay declarations.
This applies in the reference evaluator only: the playground's Reference interpreter, the hot CLI
(`run --hot-reload`, `run --repl`) and `run --target reference`. A cell's value is shown with its
type, a unit result is not shown, and a failing cell is reported at its line while the remaining
cells still run. A file of cells need not end in `()`. Output comes from `Console.print` calls, in
either form.

Compiled targets run the same expressions as a synthesized entry instead: each expression runs
in file order, every value is dropped, the entry returns `()`, and a failing expression is
reported at its own location and aborts the run as an uncaught error. `run --target reference`
also takes the synthesized route with `--type-errors strict`, `--source-root`, `--ints`, a
lockfile, or an import that leaves the document's directory. `laminar test` ignores
top-level expressions altogether. See
[Platforms and host operations](#platforms-and-host-operations) for the entry rules.

```laminar
fn inc(mut ~x) { x = x + 1 }

{
    let mut count = 4
    inc(~count)
    Console.print("Count: ${count}")
}
```

The program prints `Count: 5`. Storage that a function updates is declared `mut`, and the call borrows it
with `~`. The binding rules are described in [Ownership](#ownership).

The web playground colors names by what the checker knows: whether you can write a variable,
whether it is a lens and whether you own it, and whether calling a function performs effects or can
throw. The legend under the source explains each style, and **Semantic colors** turns them off.

## Source and expressions

Use `.lm` files, `//` line comments, and `/* ... */` block comments. Type names and constructor
tags start with a capital letter; ordinary function, constant, and local names conventionally
start with a lowercase letter. Apostrophes can occur in identifiers, as in `length'`.

Blocks sequence expressions and return their last expression. Use newlines to separate block
items. A binding is `let pattern = expression`, and its scope is the rest of its block.
`()` is unit, useful when only an effect or update matters. There is no explicit `return`
statement. Parentheses group expressions or construct tuples; `{}` is an empty record.

```laminar
fn twice(n) {
    let doubled = n * 2
    doubled
}

(twice(3), (), {answer: 42})
```

Call syntax is `f(a, b)`, including `f()` for zero arguments. Arity matters: `f((a, b))` passes
one tuple argument, whereas `f(a, b)` passes two arguments. Use braces or parentheses around a
compound expression when its extent would otherwise be unclear.

## Values and operators

### Scalar types

| Type | Meaning / literal |
| --- | --- |
| `Int` | Signed 64-bit integer; `42`, `0xff`, `-3` |
| `Float` | IEEE-754 double; `1.5`, `2.0` |
| `U8`, `U32`, `U64` | Unsigned words, selected by type context or conversion |
| `Bool` | `true`, `false` |
| `Char` | A Unicode scalar, such as `'a'`, `'\n'` |
| `String` | `"hello"`, `"value: ${expression}"` |
| `()` | Unit |

A decimal integer literal can become a numeric type required by context, and defaults to `Int`.
A decimal-point literal is `Float`. A literal does not by itself make a definition generic:
`fn twice(x) { x * 2 }` defaults to `Int`; use a `Float` signature or `2.0` for floating-point
code. Hexadecimal integer literals are supported. Negative expressions are supported, but
negative numeric patterns are not.

`Int` is logically 64-bit; the default TypeScript integer representation uses JavaScript numbers
and has a safe-integer range restriction. Use `--ints exact` for exact `Int` arithmetic on the
TypeScript backend where supported. Do not assume every platform adapter supports that option.
Unsigned words have their fixed widths, including wrapping arithmetic.

There is no implicit conversion between established numeric types. Use `Float.fromInt`,
`Float.fromInteger` (from any whole number type),
`Float.round`, `Float.floor`, `Float.ceil`, `Float.trunc`, `Int.fromInteger`, or
`U8.fromInteger` / `U32.fromInteger` / `U64.fromInteger`. Integer conversions truncate to the
result width; they are not checked range conversions. `Char.code` returns a character's code,
and `Char.fromCode` validates a Unicode scalar.

`Int` and `Float` have `abs`, `min` and `max`, and `Float` has `sqrt`, `sin` and `cos`, which take
radians. None of them throws. `Float.min` and `Float.max` are NaN if either argument is, and
`Float.sqrt` is NaN below zero. The last digits of `Float.sin` and `Float.cos` can differ between
backends. See [builtin modules](builtin-modules.md) for the edge cases.

Text and numbers convert both ways with `Int.parse`, `U8.parse` and the other `parse` members, and
`Int.toString`, `Float.toString` and the other formatters. Every parse returns an `Option`, and none
of them throws. `Float.toBits` and `Float.fromBits` give a `Float`'s IEEE-754 bits as a `U64`. The
exact grammar, rounding and range rules are in [builtin modules](builtin-modules.md#number-text-and-bits).

`String.charCount(text)` counts Unicode scalar values and `String.byteCount(text)` counts UTF-8
bytes. `String.split(text, separator)` splits on literal, non-overlapping separators and keeps
empty fields, including leading and trailing ones; an empty separator splits into scalar strings.
`String.join(parts, separator)` joins a `List(String)` with buffered linear assembly and
`String.stripPrefix(text, prefix)` returns `Option(String)` (`Some(text)` for an empty prefix).
`Char.isAsciiAlpha`, `Char.isAsciiDigit` and `Char.isAsciiAlnum` use the exact ASCII ranges
`A-Z`, `a-z` and `0-9`. The string members also work as methods (`text.charCount()`,
`text.split(",")`, `text.stripPrefix("pre-")`) and the character predicates as `ch.isAsciiAlpha()`.
To build text a piece at a time, or to convert it to and from bytes, see
[string builders and UTF-8 bytes](#string-builders-and-utf-8-bytes).

### Operators

Arithmetic uses `+`, `-`, `*`, `/`, `%`, and unary `-`. Operands must have a common compatible
numeric type. Equality uses `==` and `!=`; ordering uses `<`, `<=`, `>`, `>=`, which accept only
numbers and `Char` (`Float` keeps IEEE behavior, so `NaN` is unordered). Equality requires
comparable contents, and functions are not comparable. For a total order on other types, use
`compare`, described under [ordering](#ordering). `compare` and `==` are separate: `compare` can
return `Equal` for values that `==` reports unequal, such as two NaNs, and `==` reports `-0.0`
equal to `0.0` while `compare` orders them. `&&` and `||` short-circuit. Use `not` for boolean
negation, or
`Bool.not(value)`.

The implemented binary precedence, from lowest to highest, is:

| Priority | Operators |
| --- | --- |
| 0 | `..` |
| 1 | `\|\|` |
| 2 | `&&` |
| 3 | `==`, `!=` |
| 4 | `<`, `>`, `<=`, `>=` |
| 5 | `%` |
| 6 | `+`, `-` |
| 7 | `*`, `/` |

Operators in the same row associate left, but `..`, which makes a [range](#ranges), does not chain. In particular, `%` binds **less tightly** than `+`;
write parentheses when mixing them. `not a == b && c` means `(not (a == b)) && c`. Do not infer
additional operators from another language: use the global `bitAnd`, `bitOr`, `bitXor`,
`bitNot`, `bitShiftLeft`, `bitShiftRight`, `bitRotateLeft`, and `bitRotateRight` for word operations.

A binary expression may continue across a line break when the break is directly after a binary
operator (`a ||` then the next line `b`) or directly before an unambiguous binary operator (`a`
then the next line `|| b`). Precedence and associativity are unchanged, and blank lines or comments
between the operator and its operand do not end the continuation. A line-ending `-` continues the
expression (`a -` then the next line `b`), while a line-leading `-` or `not` starts its own
statement (so `-b` stays unary negation and `not b` stays a negation statement). `not` may follow a
trailing `&&` or `||` on the next line. A trailing operator with no operand is a syntax error
naming the missing operand.

Integer arithmetic wraps at its fixed width; integer division and remainder can raise
`DivisionByZero`, unless [the divisor is a literal other than zero](#runtime-failures). String
interpolation reads its inputs like any other value expression, so an owned `mut` value that is not a
[scalar](#scalars-are-copied) is consumed by it. Use `dup(~x)` to interpolate a copy and keep `x`. Interpolate
supported display values such as scalars and strings; arbitrary containers and opaque values do
not acquire a display conversion merely because the CLI can print a final result.

## Functions and types

Definitions infer parameter, result, ownership, dependency, error, and effect information.
A separate signature uses `::`; parameter and result annotations use `:`. Put `mut` before the result's
type, as in `fn origin(): mut {x: Int} { {x: 0} }`, to say that the caller owns the result; returning a
shared value there is an error. With no `mut`, the ownership of the result is inferred.

```laminar
identity :: (a) => a
fn identity(x) { x }

fn add(x: Int, y: Int): Int { x + y }

fn apply(f, x) { f(x) }

(identity(true), add(2, 3), apply(fn (n) { n + 1 }, 9))
```

Anonymous functions use `fn (args) { body }`. They are not JavaScript arrow functions.
Function types use `(A, B) => C`; a single tuple parameter has type `((A, B)) => C`.
Type applications use parentheses: `List(Int)`, `Vector(String)`, `Option(Int)`.
Lowercase variables in signatures stand for generic types; they are not explicit call-site type
arguments. Structural aliases use `alias Name = T` or `alias Name(a) = T`; nominal types use
`type Name = T` or `type Name(a) = T`.

Top-level functions are reusable polymorphic definitions. Local stored values, including local
function values, are monomorphic. A local function that captures only shared values can be called
repeatedly; one that captures owned state is single-use (see
[Linear resources and closures](#linear-resources-and-closures)). Call the top-level name directly
when each use needs fresh polymorphism. Local named functions can be written inside blocks, but do
not assume they have top-level reuse or generalization rules.

Functions and nominal types may be mutually recursive within a module. Recursion uses one type
per definition within its recursive group: polymorphic recursion is unsupported. Use signatures
when recursive error/dependency inference otherwise becomes ambiguous. A pass over a range or a
collection is written with [`for`](#for-loops). Other repeated work, such as a search that stops at the
first match, is a recursive function. There is no `while`, `break` or `continue`.

Constraints such as `Numeric(a)`, `Copyable`, row `lacks`, and printed `where` clauses describe
inference results. Only [method constraints](#where-clauses) can be written in source; do not paste diagnostic type
printing blindly into a signature.

## Ownership

Laminar has one language. A binding is either **shared**, which is immutable and may be read
again and again, or **owned**, which is declared `mut`, may be assigned, and is consumed by a read
unless it is a [scalar](#scalars-are-copied).
A lens borrows storage for the length of a call. The lens spellings are described once, in
[Lens spellings](#lens-spellings).

### Shared and owned bindings

| Form | Meaning |
| --- | --- |
| `let x = value` / `fn f(x)` | Shared, immutable binding / parameter |
| `let mut x = value` / `fn f(mut x)` | Owned binding / parameter |

```laminar
{
    let mut v = [:6:]
    let kept = dup(~v)
    (kept, v)
}
```

Reading an owned value consumes it, so `(v, v)` on a `mut` vector is `use-after-move`. Copy it with
`dup(~v)` or `!v`, which keep `v`; `!record.field` and `!vector[index]` copy places in the same way.
A consumed place is empty until it is assigned again, so `v := [::]` replenishes it. A plain
`let a = v` moves an owned value into a shared binding, and `a` then cannot be assigned.
[Scalars](#scalars-are-copied) are the exception: reading one copies it.

Shared values are copied with `dup(s)` or `dup(~s)`. `dup(ownedValue)` is rejected (`dup-of-owned`),
because it would move the value being copied: write `dup(~ownedValue)` instead. A shared aggregate
cannot initialize `mut` storage, fill an owned slot, or be passed to a `mut` parameter without
copying (`shared-into-mut`). A fresh constructed value is owned and can be used directly. A shared
value can be read repeatedly and viewed through a read-only lens, but
it cannot be assigned or lent to a writable lens (`plain-lens`).

```laminar
// The explicit owned copy of shared data, and a writable borrow of it.
fn sum(xs) {
    match xs {
        [] -> 0
        [head, ...tail] -> head + sum(tail)
    }
}
fn bump(mut ~xs) {
    match ~xs {
        [] -> ()
        [head, ...tail] -> {
            head = head + 1
            bump(~tail)
        }
    }
}
{
    let original = [1, 2, 3]
    let mut editable = dup(original)
    bump(~editable)
    (sum(original), sum(editable), sum(original))
}
```

The result is `(6, 9, 6)`. Written function types mark owned positions with `mut`: an unmarked
position is shared, as in `(String) => String`, and `(mut String) => mut String` takes and returns
owned values. A signature must agree with the parameters' ownership. A result can be published as
shared by freezing an owned result; a shared result cannot be promised as owned.

### Scalars are copied

The scalars are `Int`, `Float`, `Bool`, `Char`, `U8`, `U32`, `U64`, and a type variable with a
number bound (`Numeric`, `Ordered`, `Integer` or `Word`). `String`, nominal wrappers such as
`type Id = Int`, linear types, tuples and records are not scalars.

Reading a scalar by name or field copies it, and the place keeps its value. That holds through any
lens, a read-only one included. A shared scalar may initialize `mut` storage without `dup`, and a
closure that reads a `mut` scalar captures a copy.

```laminar
fn next(~state) { state.ticks + 1 }

{
    let mut state = {ticks: 1}
    let tick = state.ticks
    state.ticks = next(~state)
    (tick, state.ticks + state.ticks)
}
```

The result is `(1, 4)`. When the type of a place is not known where it is read, the checker decides
after it has checked the whole definition: the read copied if the type turned out to be a scalar,
and moved otherwise. A type that stays generic moves. So that an annotation never changes what a
definition returns, using the result of `:=` on a generic place that was read is an error
(`generic-old-value`): annotate the type, or write `=`.

### Linear resources

`type linear Token = Int` declares a linear value. A linear value must be transferred or consumed
exactly once; it cannot be copied or silently dropped. Store it with `let mut` and accept it with a
`mut` parameter. A nominal type containing linear data must itself be declared linear. `alias` does
not accept `linear` or `opaque`; use `type linear` or `type opaque`.

```laminar
type linear Token = Int
fn finish(mut token) {
    match token { mut Token.(number) -> number }
}
{
    let mut token = Token.(42)
    finish(token)
}
```

The `mut` match arm keeps destructured bindings owned. An ordinary arm binds shared values, so keep
ownership explicit when a pattern extracts linear payloads.

### Linear resources and closures

A closure captures values when it is created. A shared capture stays shared. A scalar that the
closure only reads is copied into it. Any other owned capture is moved into the closure, so a closure that captures a `mut` aggregate is
called once.
Borrowing an outer variable inside a closure is rejected, read-only lenses included; a closure
cannot outlive or secretly retain someone else's borrowed storage. A closure may use `~s` of a
shared value `s`, because it captures `s` itself.

Function types carry a kind that describes what their holder may do:

| Function type prefix | Holder's permission |
| --- | --- |
| Ordinary function | Call, copy, and drop, subject to its contents |
| `once (A) => B` | Call once or drop |
| `linear (A) => B` | Must call once |

A closure capturing mutable owned state can be `once`; one capturing a linear value or an
owned lens is linear. `once` and `linear` imply ownership (`mut`). A locally stored callback
is not automatically reusable just because its syntax looks like a normal function.

## Assignment and lenses

### `=` assigns

`place = value` installs a value and drops what was there. It is a statement: write it on its own
line, or as the whole body of a function, branch or `match` arm, where it gives `()`.

```laminar
{
    let mut name = "old"
    name = "new"
    let mut count = 0
    if true { count = 1 }
    (name, count)
}
```

Using it as a value, as in `f(x = 1)`, `a = b = 1` or `let y = x = 1`, is a parse error. Since it
drops the old value, that value cannot be linear; use `:=` and consume what it returns. A new value
made from the old one is fine, as in `token = step(token)`, because nothing is left to drop.

### `:=` is a swap

`place := value` installs a value and returns the previous contents of the place at the moment
of the swap. Reading a scalar copies it, so `x := x + 3` returns the old `x`. If evaluating the
right side moved the contents out, the previous slot is empty and the result is unit.

```laminar
{
    let mut x = 1
    let previous = x := 2
    let updateResult = x := x + 3
    (previous, updateResult, x)
}
```

The result is `(1, 2, 5)`. So `fn inc(mut ~x) { x := x + 1 }` returns the old number, and
`x = x + 1` is the form that returns unit. With an owned vector, `v := grow(v)` returns unit
because `v` moved into the call, whereas `v := [::]` returns the original vector.

Use `:=` where you want the old value, and `=` otherwise. `:=` is an expression: do not assume it
returns unit.

### Borrow storage with `~`

A lens gives a function temporary access to storage, with an obligation to put a value back.
A lens parameter is marked in its signature and the call site always writes `~`. Write `~x` for a
read-only parameter, `mut ~x` for a writable one, and `own ~x` for an owned one; see
[Lens spellings](#lens-spellings). A lens is not a reference value that you can store in records or
lists. To hold several, build one larger lens: see [How to think about lenses](#how-to-think-about-lenses).

```laminar
fn first(mut ~(a, b)) { ~a }
fn replaceWithText(mut ~x) { x := "updated" }

{
    let mut pair = (10, true)
    replaceWithText(~first(~pair))
    pair
}
```

The result is `("updated", true)`. In a signature, `A/B` describes a lens that starts with
`A` and must end with `B`; `~A` abbreviates `A/A`. For example, a selector can have signature
`((a, b)/(c, b)) => a/c`. Lenses may appear in any argument position, and a function can return
a lens. Call a lens-returning function in lens position with `~f(...)`, or assign directly to
its result with `f(...) := value`.

`let view = ~place` keeps a persistent borrowed view until its enclosing scope ends. During that time,
access to overlapping owner storage is suspended. A nested view similarly suspends access
through its parent. End a view's lifetime with a nested block before reading the owner.

```laminar
{
    let mut pair = (1, 2)
    {
        let left = ~fst(~pair)
        left = 9
        ()
    }
    pair
}
```

Every borrowed focus must be full when its lifetime ends, including on a checked throw.
Reading an owned focus that is not a scalar through a borrowed view consumes it; replenish it before
scope exit. Raw returned
lenses must be rooted in lens parameters, not in local variables that would disappear.

Two arguments to one call cannot borrow overlapping storage. Different elements of one vector
count as overlapping for this check. Copy one element before making a call that borrows another,
or use a purpose-built operation such as `Vector.swapElements`.

### Borrowed destructuring and fixed lenses

`let (a, b) = ~pair`, `let {x, y} = ~record`, and `match ~value { ... }` bind lenses into the
original data. Mutations write through. A borrowed match reconstructs the selected constructor
when its scope closes; it must preserve the case and the payload types it matched. It cannot
bind a union `...rest` arm. Every focus must be replenished.

A lens can also assemble a constructor from separate focuses: `~Some(x)`, for example.
Such a lens can be **fixed**: you can inspect and mutate its payloads, but cannot replace the
assembled constructor as a whole. Fixed types use `=A` (same endpoints) or `A/=B` (different
endpoints). Do not assume every lens accepts whole-value assignment. Structural constructor
lenses and vector slices have this restriction.

### Lens spellings

A lens has one of three kinds, spelled as a prefix on a lens type or parameter. The call site
always writes `~`, and the kind comes from the parameter or from the producing function.

| Spelling | Meaning |
| --- | --- |
| `~A` | Read-only: reads and copies through it, but cannot write, replace, or move out of it |
| `mut ~A` | Writable borrow from `mut` storage; the caller gets it back when the call ends |
| `own ~A` | Owned: the callee ends it, and it is always writable |

`mut A/B` and `mut =A` are writable borrows with differing or fixed endpoints, and `own A/B` is
the owned form with differing endpoints. The same prefixes go on parameters: `fn draw(~s)`,
`fn step(mut ~s)`, `fn take(own ~s)`.

```laminar
fn step(mut ~state) {
    state.ticks := dup(~state.ticks) + 1
}
fn draw(~state) {
    "ticks: ${dup(~state.ticks)}"
}
{
    let mut state = {ticks: 0}
    step(~state)
    let snapshot = {ticks: 9}
    (draw(~state), draw(~snapshot))
}
```

The result is `("ticks: 1", "ticks: 9")`. Reads through any lens are explicit. `dup(~x)` or `!x`
copies the focus. A bare `x` or `x.n` that is a [scalar](#scalars-are-copied) copies it too; a bare
read of anything else would move the value out, so it is rejected (`readonly-lens-write`).

- **Weakening.** A writable lens may be passed to a read-only parameter, returned as `~A`, joined
  in a branch with a read-only one, or used as a function value of a read-only type. `draw(~state)`
  above takes `mut` storage this way.
  The reverse is rejected (`lens-access-mismatch`): a read-only lens cannot go to a `mut ~` or
  `own ~` parameter, nor be returned as writable.
- **Sources.** A read-only lens can view `mut` storage or a shared value: a plain `let`, a plain
  parameter, a constant, or a part of one. A view of mutable storage takes the exclusive borrow
  described above, so two lenses of one `mut` place in one call are rejected even if both are
  read-only (`alias-conflict`). Views of a shared value take no loan and may overlap, so
  `draw(~s, ~s)` is accepted when `s` is shared. Inside a `~` parameter's body the source is
  unknown, so two of its views are still exclusive.
- **Writing to shared values.** A shared value cannot be lent to a writable lens (`plain-lens`),
  and a constant cannot either (`constant-place`). Copy it first with `let mut editable = dup(s)`.
- **No escape.** A borrowed lens cannot be captured by a closure (`borrowed-capture`). An owned one can,
  and moves into it. No lens is stored in data; [compose a larger lens](#how-to-think-about-lenses) instead.
- **Projection.** `fst`, `Vector.slice` and `Vector.swapElements` need a writable lens. Read-only
  code gets a part by projecting it (`~r.x`, `~v[i]`) or by destructuring a pair
  (`let (a, _) = ~pair`), since `~pair.0` is not a tuple projection.
- **Limits.** A hosted operation cannot take a `~A` parameter; use `mut ~A` (see the
  [platform author guide](platform-author-guide.md#ownership-and-borrows)). A computed lens
  (`~{ ... }`) cannot be made over a read-only lens. An unannotated callback that is called with
  a writable lens and then with a read-only one must be annotated, as `(~A) => B`.

### Computed lenses and cleanup

A computed lens can expose a temporary value and run restoration code later:

```laminar
fn shifted(mut ~x) ~{
    lens final <- x + 2
    x = final - 2
}

{
    let mut n = 1
    shifted(~n) = 10
    n
}
```

The result is `8`. `lens final <- initial` evaluates `initial` once to create the focus.
When the consumer finishes, `final` binds its **final** contents, and the remaining body runs
as cleanup. Here the temporary's final `10` is translated back into the original storage.
The cleanup pattern describes the final value, so it can differ in type from the initial value.
Cleanup cannot throw a checked error. This is specialized lens syntax inside `~{ ... }`, not a
general replacement for `let`.

A producer borrowing caller storage returns a borrowed lens. A producer managing
its own temporary can return an owned lens. Such a lens may be transferred to an `own ~x`
parameter or an owning closure, and its eventual holder is responsible for ending it. A reborrow
of someone else's lens cannot be transferred this way.

### Returned lenses and borrows

A returned lens keeps the listed inputs borrowed until it ends.

A signature says which inputs a returned lens keeps with a `borrows [...]` clause after the lens
result and its effect suffix. Each name is a labeled parameter:

```laminar
second :: (pair: mut ~(Int, Int), config: mut ~Int) => mut ~Int borrows [pair]
fn second(mut ~(a, b), mut ~config) ~b

{
    let mut pair = (1, 7)
    let mut config = 2
    let p = ~second(~pair, ~config)
    config = 3
    p
}
```

While `p` lives, `pair` is still borrowed, so assigning to it is `use-while-borrowed`. `config` is
free again as soon as the call returns, so it can be written. An empty list, `borrows []`, means the
call has finished with all its inputs before it returns the lens. Such a lens keeps nothing, so it
is owned and must be written `own ~T`; a `mut ~T` result with `borrows []` is `lens-ownership-mismatch`:

```laminar
open :: (db: mut ~Int) => own ~Int borrows []
fn open(mut ~db) ~{
    lens handle <- dup(~db) + 100
    ()
}

{
    let mut db = 1
    let handle = ~open(~db)
    db = 2
    handle
}
```

A body whose lens depends on an input that the clause leaves out is rejected (`unlisted-borrow`).
List the input, or return a lens that does not use it.

Without a clause, the result keeps every borrowed lens parameter, so it is a sublease of all of
them. The labels exist only for the clause to refer to; renaming one does not change the type.

### How to think about lenses

A lens is **access to a place, plus a duty to finish with it**. It is not a value. The value is what the
lens focuses on, and that is ordinary data. So a list never holds lenses, but one lens can focus on a
whole list.

When you find yourself wanting a tuple, record or list *of lenses*, ask instead: **what larger thing do I want one
lens on?** Then build that lens from the smaller ones. `~(a, b)` does not put two lenses in a tuple. It
is a single lens whose focus is a tuple, and ending it ends both parts.

```laminar
import pf.Console
fn say(s) { try { Console.print(s) } catch { _ -> () } }

// An owned lens: it borrows nothing, and its cleanup runs when its holder is done.
fn open(mut name: String) ~{
    lens file <- name
    say("close ${file}")
}

// One lens on a pair.
fn openBoth(mut a: String, mut b: String) {
    ~(open(a), open(b))
}

// One lens on a whole list, however long it is.
fn openAll(names) ~{
    match names {
        [] -> []
        [name, ...rest] -> [open(dup(name)), ...openAll(rest)]
    }
}

fn main() {
    let (left, right) = ~openBoth("a.txt", "b.txt")
    let files = ~openAll(["c.txt", "d.txt"])
    say("using ${dup(~left)} and ${dup(~right)}")
}
```

All four files close when `main` ends, and they would on a throw too.

| You want to | Do this |
| --- | --- |
| Hold two resources together | `~(a, b)`, a lens on a pair |
| Hold one that may be absent | `~Some(a)` |
| Hold any number | `~[a, b]` or `~[a, ...rest]`, often from a recursive function as above |
| Hand several to one owner | Pass `~(a, b)` to an `own ~` parameter; every part must be owned |
| Use one later, or in another task | Capture an **owned** lens in a closure, which must then be called |
| Add and remove members over time | One owned lens on a list of linear handles, whose cleanup closes what is left |
| Have data refer to part of other data | Store an index or key, and make the lens when you need it: `~items[i]` |

**Why lenses are not data.** Dropping data does nothing you can observe. If data could hold a lens, dropping it
would run that lens's cleanup, and any generic function that drops an `a` could perform effects that its type
does not mention. A larger lens has no such problem. It is still a lens, so its type says that it ends
and [what ending it may do](#effects). A borrowed lens in data could also outlive what it borrows.

So if a design seems to need lenses in data, that is a sign to look for the larger focus, not a missing
feature. The [composed lens spike](spikes/composing-owned-lenses.md) has the details and the current limits:
there is no record form, such as `~{x: a}`, and an owned pair cannot be split into two owned lenses.

## Control flow and patterns

`if condition { yes } else { no }` returns an expression, and both branches must be braced. There
is no `then` keyword. `else if` chains use the same form, and `else` or `else if` may start on the
same line as the closing `}` or on the following line. `else` may be omitted only when the true
branch produces unit or never returns. Returning branches must agree in type and leave compatible
ownership states.

```laminar
fn classify(n) {
    if dup(~n) < 0 {
        "negative"
    }
    else if n == 0 {
        "zero"
    }
    else {
        "positive"
    }
}
classify(3)
```

`match value { pattern -> expression ... }` supports booleans, literal patterns, tuples,
records, list patterns, and constructor patterns. Separate arms with newlines or semicolons.
`_` ignores a value; a lowercase binding matches the whole remaining value.

```laminar
fn describe(xs) {
    match xs {
        [] -> "empty"
        [head, ...tail] -> {
            let _ = tail
            "starts with ${head}"
        }
    }
}
describe([3, 4])
```

For a nominal union, put its type name before the arm block to give all the root constructor
patterns the same context. The prefix also lets the checker infer the scrutinee type.

```laminar
type Decision = [Accept, Reject(String)]

fn reason(decision) {
    match decision Decision.{
        Accept -> "accepted"
        Reject(message) -> message
    }
}
```

Use an ordinary match with bare cases when the scrutinee already has a known nominal type.
For example, the [schema CLI fixture](../test/schema-stage1/Cli.lm) declares
`descriptor: Schema.Descriptor`, so its match can use `RecordKind` and `NominalKind` directly.

```laminar
fn fieldsOf(descriptor: Schema.Descriptor): List(Schema.Field) {
    match descriptor {
        RecordKind(fields) -> fields
        NominalKind(_, _, inner) -> fieldsOf(inner)
        _ -> []
    }
}
```

With an unannotated parameter, the same arms can follow `match descriptor Schema.Descriptor.{`.
The prefix accepts a local or qualified type name and infers any type arguments. Nested
constructor patterns use their own payload types. In the fixture's `placeholder` function,
`match firstCase(cases)` uses bare `Some(name)` and `None` because `firstCase` returns
`Option(String)`.

Matches must be exhaustive, including payloads: `Case(1)` does not cover `Case(2)`. Integer,
float, character, and string literal patterns need a catch-all. Boolean matches can cover
`true` and `false` explicitly. `let` and parameter patterns must be irrefutable for their input
type. A nominal union containing several cases cannot be destructured by a single-case `let`.

A final `...rest -> body` arm narrows a union to the cases not completely handled by earlier
arms. In contrast, `other -> other` preserves the whole original type. Use the latter to
update one constructor and keep all other values unchanged. Empty matches are unsupported.

### Several patterns in one arm

An arm can list several patterns with ` | ` between them. It runs its body if any of them matches,
trying them from left to right.

```laminar
type Shape = [Circle(Float), Square(Float), Tilted(Bool, Float), Empty]

fn width(shape: Shape): Float {
    match shape {
        Circle(w) | Square(w) | Tilted(_, w) -> w
        Empty -> 0.0
    }
}
(width(Shape.Circle(2.0)), width(Shape.Tilted(true, 3.0)), width(Shape.Empty))
```

Every pattern of the arm must bind the same names, each at the same type, since the body is checked
once. The names can be in another order or at another depth. Use `_` for a part that only some of the
patterns have, as `Tilted(_, w)` does. `A(x) | B(y)` is an `or-pattern-names` error, and `x` as an
`Int` in one pattern and a `String` in another is a `type-mismatch`.

- Write the patterns of an arm on one line. `|` does not continue a line.
- `|` goes between whole patterns only. Instead of `Some(A(x) | B(x))`, write each one out:
  `Some(A(x)) | Some(B(x))`. `let` and parameter patterns do not take `|`.
- `...rest` needs an arm of its own, after the others. It binds what none of their patterns cover.
- `mut` goes before the first pattern and applies to all of them: `mut A(x) | B(x) -> x`.
- Each pattern counts toward an exhaustive match. A pattern that adds nothing to those before it in
  its arm is an error (`repeated-pattern`), and so is an arm with several patterns that earlier arms
  already cover (`unreachable-arm`).

In a borrowed match the names are lenses, and writing to one updates the owner through whichever
pattern matched:

```laminar
type Counter = [Small(Int), Large(String, Int), Off]

reset :: (mut ~Counter) => ()
fn reset(mut ~counter) {
    match ~counter {
        Small(n) | Large(_, n) -> n = 0
        Off -> ()
    }
}
{
    let mut counter = Counter.Large("many", 7)
    reset(~counter)
    counter
}
```

The arms of a `catch` take several patterns too, as shown under [checked errors](#checked-errors).

### `for` loops

`for` runs its body once for each element of a source. It is an expression of type `()`. The header
says how each element is given to the body, spelled as a parameter is, and the source is spelled as an
argument is:

| Header | The source | What `x` is |
| --- | --- | --- |
| `for x in xs` | read, so a `mut xs` is consumed | a shared value |
| `for mut x in xs` | consumed | an owned value |
| `for ~x in ~xs` | borrowed until the loop ends | a read-only lens on the element |
| `for mut ~x in ~xs` | borrowed until the loop ends | a writable lens on the element |

```laminar
fn sumAndDouble(mut xs: Vector(Int)): (Int, Vector(Int)) {
    let mut sum = 0
    for ~x in ~xs { sum = sum + x }
    for mut ~x in ~xs { x = x * 2 }
    (sum, xs)
}
sumAndDouble([:1, 2, 3:])
```

`x` can be any pattern that always matches, as in `for (key, value) in entries` or `for _ in 0..3`.

`Vector`, `List` and a [map](#keys-maps-and-sets) take all four headers, and a [range](#ranges) or a
[set](#keys-maps-and-sets) the two without `~`. A lens loop also
takes a slice of `mut` storage. Its bounds are checked once, before the loop:
`for mut ~x in ~Vector.slice(~xs, 0, count)`. A loop over one of these is a real loop on every compiled
target. It makes no function, and uses no stack for each element. A lens loop over a vector cannot throw
`IndexOutOfBounds`, as `~xs[i]` can.

A shared source has to be copied for `for mut x`, as for any `mut` parameter. A `mut` source that a loop
should not consume can be copied too, with `for x in dup(~xs)`, or walked with `for ~x in ~xs`.

The body follows these rules:

- It may read and assign the `mut` bindings and writable lenses around it. As each pass ends they must be
  as they were when it began: of the same type, and as full or empty (`loop-state`). So a body cannot
  move an outer value away, unless it puts one back.
- What the body makes ends with the pass. A linear value has to be consumed there, and a task awaited,
  cancelled or detached.
- While a lens loop runs, its `mut` source is borrowed, and the body cannot name it.
- The body's value is dropped, so it need not be `()`. A body may end with an assignment.
- A `throw` leaves the loop. What is left of a source that the loop owns is dropped, so a move loop over
  linear elements cannot throw.

There is no `break`. A loop that stops early, follows a chain, or walks two sources in step is a
recursive function.

### Keys, maps and sets

A header may bind a key before the element, as in `for i, x in xs` for the index of a vector or list,
or `for name, score in scores` for the key of a map. The key is always a shared value, written as a
bare pattern. Over a `~` source the element takes its lens, as in `for name, ~score in ~scores`; the
plain `for name, score in ~scores` is a syntax error.

```laminar
fn weighted(xs: Vector(Int)): Int {
    let mut sum = 0
    for i, ~x in ~xs { sum = sum + i * x }
    sum
}
{
    let mut scores = Map.fromList([("Ada", 7), ("Lin", 8)])
    let mut total = 0
    for ~score in ~scores { total = total + score }
    for name, mut ~score in ~scores { score = score + String.byteCount(dup(~name)) }
    let mut seen = Set.empty()
    for name, ~score in ~scores { Set.insert(~seen, dup(~name)) }
    (weighted([:10, 20, 30:]), total, Map.getOr(~scores, "Ada", 0), Set.size(~seen))
}
```

`Map` and `Set` are built-in sources, so their loops read the table in place and build no list:

| Source | Element | Key |
| --- | --- | --- |
| `Vector(a)`, a slice, `List(a)` | `a` | the index, from 0 |
| `Map(k, v)` | `v` | `k` |
| `Set(k)` | `k` | none |
| `Range` | the number | none |

- `for x in m` and `for k, x in m` visit the values of a map; the key is the one `for k, x` binds.
- Over a `Map`, every header is allowed, and a `mut ~x` writes the stored value in place. The key is
  never written, so the table keeps each entry in its slot.
- A `Set` has no write loop. Its elements are its keys, so `for mut ~x in ~s` is rejected and suggests
  `for ~x in ~s`. A `Range` and a `Set` have no key: `for k, x` over either is rejected.
- While a loop over a `Map` or `Set` runs, its source is borrowed, so the body cannot insert, remove or
  clear it.
- A `Map` or `Set` loop visits the table's slots in ascending order. That is the order of `Map.keys`,
  `Map.entries` and `Set.toList`. It is not insertion order, and it can change after an insertion, a
  removal or growth, so it should not drive program logic.

A keyed `for` is a statement, so where a comma already separates things it needs braces around it: in a
`let`, in an argument list, or as a `match` arm body. Write `let y = { for k, ~x in ~m { ... } }`.

### Ranges

`start..end` is each `Int` from `start` up to, not including, `end`. It is empty when `end` is not greater.
It has the prelude type `Range`, a record of `start` and `end`, and is ordinary data: it can be bound,
passed, stored and walked again.

```laminar
fn sumOfSquares(numbers: Range): Int {
    let mut sum = 0
    for i in numbers { sum = sum + i * i }
    sum
}
{
    let digits = 0..10
    (sumOfSquares(digits), sumOfSquares(1..4), digits.end)
}
```

`..` binds more loosely than every other operator, so `0..n - 1` is `0..(n - 1)`. An end that starts with
`-` or `!` needs a space before it, as in `0.. -1`.

### Loops over your own types

A type takes part in `for` by having a **walker**, a member that goes through it and calls `visit` with
each element. There is one for each header:

| Header | Member | First parameter |
| --- | --- | --- |
| `for x in xs` | `walkShared` | `xs` |
| `for mut x in xs` | `walkOwned` | `mut xs` |
| `for ~x in ~xs` | `walk` | `~xs` |
| `for mut ~x in ~xs` | `walkMut` | `mut ~xs` |

After it come `mut ~env`, `~view` and `visit`. A closure cannot borrow what is around it, so these two
lenses carry what the body uses from outside: `env` what it may write, and `view` what it only reads. A
walker passes both on, and needs to know nothing about them. A type writes the walkers it wants to
support.

```laminar
type Tree = [Tip, Node(Tree, Int, Tree)]
impl Tree {
    fn walkShared(tree: Tree, mut ~env, ~view, visit) {
        match tree {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walkShared(left, ~env, ~view, visit)
                visit(value, ~env, ~view)
                walkShared(right, ~env, ~view, visit)
            }
        }
    }

    fn walkMut(mut ~tree: mut ~Tree, mut ~env, ~view, visit) {
        match ~tree {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walkMut(~left, ~env, ~view, visit)
                visit(~value, ~env, ~view)
                walkMut(~right, ~env, ~view, visit)
            }
        }
    }
}
{
    let mut tree = Tree.Node(Tree.Node(Tree.Tip, 1, Tree.Tip), 2, Tree.Tip)
    for mut ~value in ~tree { value = value * 10 }
    let mut sum = 0
    for value in tree { sum = sum + value }
    sum
}
```

A walker can hand the walk on, to a `for` or to the walker of what its type holds, as in
`Vector.walkShared(bag.items, ~env, ~view, visit)`. It can also give `visit` one lens made of several
places, which lets a loop go over vectors side by side:

```laminar
type Particles = {position: Vector(Float), velocity: Vector(Float)}
impl Particles {
    fn walkMut(mut ~p: mut ~Particles, mut ~env, ~view, visit) {
        for i in 0..Vector.size(~p.position) {
            visit(~(p.position[i], p.velocity[i]), ~env, ~view)
        }
    }
}

fn step(mut ~particles: mut ~Particles) {
    for mut ~(position, velocity) in ~particles {
        position = position + velocity
    }
}
```

A loop has the errors, needs and effects of its body and of the walker, so `step` may throw
`IndexOutOfBounds`. Three things differ from a loop over a built-in source:

- The walker lends what the body writes, so each such place must be full wherever the body can throw.
  `acc = add(acc, x)` moves `acc` out, and is `unrestored-lens-on-throw` if `add` can throw.
- A walker is a recursive function, and a tree takes stack for its height. A call that a walker ends with is
  a jump on TypeScript, C, Go and direct Wasm, with few exceptions, so a long list takes none. JavaScript
  (`--target js`) takes stack for each element, and some walks overflow at about 8,000.
- A walker with a signature writes `mut ()` as its result and as that of `visit`.

A header with a key has a walker that takes the key too: `walkKeyedShared`, `walkKeyedOwned`,
`walkKeyed` and `walkKeyedMut`, each with the key ahead of the element in `visit`, as
`visit(k, ~x, ~env, ~view)`. A type writes the ones it supports, with whatever its key is. They are not
derived from the plain four, and the plain four are not derived from them.

### Loops in generic functions

A function without a signature may loop over a parameter of unknown type. It then takes any type with the
walker that the header names, built in or not:

```laminar
fn total(c) {
    let mut sum = 0
    for x in c { sum = sum + x }
    sum
}
(total([1, 2]), total([:3, 4:]), total(0..5))
```

A function with a signature states the walker in a [`where` clause](#where-clauses). Without one, the
`missing-constraint` error prints the clause to add:

```laminar
total :: (c) ={e}> mut Int where [
    c.walkShared : (c, mut ~env, ~view, (Int, mut ~env, ~view) ={e}> mut ()) ={e}> mut ()
]
fn total(c) {
    let mut sum = 0
    for x in c { sum = sum + x }
    sum
}
total([:1, 2, 3:])
```

Such a function does not take everything that a loop can name:

- A type whose walker throws errors of its own, as `Particles.walkMut` does, does not fit. Catch them in
  the walker.
- `for mut x` does not take a `Vector` or `List` of linear elements.
- `for mut ~x` does not take a slice.
- A written clause for a lens loop names the element type. `(mut ~Int, mut ~env, ~view)` fits, and
  `(mut ~a, mut ~env, ~view)` with a type variable does not.

## Lists and vectors

Lists and vectors are different types with different literal and access syntax.

| Operation | List | Vector |
| --- | --- | --- |
| Type | `List(a)` | `Vector(a)` |
| Empty | `[]` | `[::]` |
| Literal | `[1, 2, 3]` | `[:1, 2, 3:]` |
| Prefix / tail | `[head, ...tail]` | No list-tail pattern |
| Access | `match`, `for` | Index lens `~v[i]`, `for` |

Lists are homogeneous, nominal prelude data. `[x, ...xs]` constructs a prefix with a tail; it
is not an arbitrary JavaScript-style array spread. `List.map`, `List.filterMap`, `List.all` and
`List.tryMap` traverse a list in order with a pure callback; they also work as method calls
(`xs.map(f)`). Callbacks are effect-free functions and may throw checked errors, which propagate.
`List.map` and `List.filterMap` return owned lists; `List.all` stops at the first false
predicate; `List.tryMap` stops at the first `Result.Err` and returns a `Result` value. Use
[`for`](#for-loops) for other folds and traversals, or a recursive function for one that stops early.
`String.charList(text)` produces
`List(Char)`, and `String.split(text, separator)` produces `List(String)`; `String.join` and the
character predicates are described under [scalar types](#scalar-types).

Vector indexing is **lens-only**. A bare `v[i]` in value position is rejected. Copy with
`dup(~v[i])` or `!v[i]`, update with `v[i] := value`, pass `~v[i]`, or bind `let element = ~v[i]`.
Nested index lenses are supported. Elements cannot change type or remain empty, and bounds
failures are checked errors.

A field of an element is a place in the same way, at any depth: `!v[i].x`, `~v[i].x`,
`v[i].x = value`, `world.items[i].pos.x = value`. It is short for a view of the element and then of
its field, which ends with the expression (or, for `let x = ~v[i].x`, with the scope of `x`):

```laminar
try {
    let mut points = [:{x: 1, y: 2}, {x: 3, y: 4}:]
    points[1].x = !points[0].y + 5
    let old = points[0].y := 9
    (old, points)
} catch {
    _ -> (0, [::])
}
```

The result is `(2, [:{x: 1, y: 9}, {x: 7, y: 4}:])`. An assignment to a field of an element runs the
index first, then the value, and only then borrows the element and checks the index. So the value may
use the vector, and it has run even if the index turns out to be out of bounds. The view borrows the
whole vector: `f(~v[0].x, ~v[1].x)` is rejected, as `f(~v[0], ~v[1])` is.

```laminar
try {
    let mut v = [:10, 20:]
    let first = dup(~v[0])
    v[1] = first + 1
    (Vector.size(~v), v)
} catch {
    _ -> (0, [::])
}
```

Use `Vector.array(length, initializer)` for repeated initialization; the initializer must be
copyable. Other builtin members are `Vector.swapElements(~v, i, j)` and
`Vector.slice(~v, start, end)`. A slice is a fixed lens: its elements can be updated but its whole
vector cannot be replaced. `Vector.slice`, `fst` and `Vector.swapElements` take a writable lens, so
code that only has a read-only one (`~A`) projects a field or an element, or destructures a pair,
instead: `~v[i]`, `~r.x`, `let (a, b) = ~pair`. Bind a vector you will update with `let mut`; a
shared vector can be read through `~v[i]` or `dup(~v[i])`, but `v[i] := value` needs `mut` storage.
`Vector.slice` and `Vector.swapElements` take `mut ~v`.

A vector can change length. Each member below takes the vector first, so it reads as a method
call on a `mut` binding or a `mut ~` lens:

| Member | Result | Errors | Cost |
| --- | --- | --- | --- |
| `v.push(x)` | `()` | none | amortized O(1) |
| `v.pop()` | `Option(a)` | none | O(1) |
| `v.unshift(x)` | `()` | none | O(n) |
| `v.shift()` | `Option(a)` | none | O(n) |
| `v.insert(i, x)` | `()` | `IndexOutOfBounds` | O(n) |
| `v.remove(i)` | `a` | `IndexOutOfBounds` | O(n) |
| `v.append(other)` | `()` | none | O(length of `other`) |
| `v.truncate(length)` | `()` | none | O(elements dropped) |
| `v.clear()` | `()` | none | O(n) |

`insert` accepts `i` equal to the size. `append` consumes `other`. `truncate` to a length that is
not shorter does nothing, and a negative length counts as 0. `truncate` and `clear` drop elements,
so they do not take linear elements. A vector cannot be resized while an element, a slice or a loop
holds it, and a slice cannot be resized. Capacity is not observable. See
[`examples/vector-stack-queue.lm`](../examples/vector-stack-queue.lm).

## Records

Records are structural and independent of field order: `{x: 1, y: true}`. Project with `r.x`,
lens with `~r.x`, and assign with `r.x := value`. Reading an owned field `r.x` that is not a scalar consumes that field;
the rest of the record keeps its own availability. Patterns can rename fields (`{x: horizontal}`),
ignore fields, or bind the rest (`{x, ...rest}`). Borrowed record patterns cannot bind `...rest`.

Record types written directly are structural. `alias Point = {x: Int, y: Int}` names that structural
record; `type Point = {x: Int, y: Int}` declares a distinct nominal record (see
[Unions and nominal types](#unions-and-nominal-types)).

Record types have no width subtyping. A function that accepts exactly `{x: Int}` cannot be
assumed to accept `{x: Int, y: Bool}`. Use an open row, such as `{x: Int, ...r}` or
`{x: Int, ..._}`, to describe additional fields. Ordinary field access can infer these rows.

Record update syntax consumes and rebuilds a record:

| Expression | Operation |
| --- | --- |
| `{...r, label: value}` | Add a field that must be absent |
| `{...r, label = value}` | Update an existing field, retaining its type |
| `{...r, -label}` | Remove an existing field |
| `{...r, -label = value}` | Replace an existing field, permitting a type change |

```laminar
fn rename(r) { {...r, name = "Laminar"} }
fn changeAgeType(r) { {...r, -age = "unknown"} }

changeAgeType(rename({name: "Lam", age: 5}))
```

Update items apply left to right; duplicate fields are rejected. Multiple spreads cannot contain
conflicting fields, and at most one spread can have unknown fields at a given point. A record can
move and rename a field with `{...r, -old, new: r.old}`. Update operands and computed
spreads evaluate before place spreads are taken, allowing this form.

Nominal records also have fields, but their nominal type must already be known at the access.
Their declared field types cannot be changed by assignment. A field-only function without a
signature generally infers a structural record parameter; annotate it if it must accept a
particular nominal record, as in `fn getX(p: Point) { p.x }`.

## Unions and nominal types

### Structural unions

Capitalized tags need no declaration: `Circle(2)` and `Empty` are structural union cases.
A union type is `[Circle(Int), Empty]`; `[Circle(Int), ...r]` has an open case row. Different
constructors returned by branches join into one union. A tag has no global arity: the union
containing it determines its payload.

```laminar
fn area(shape) {
    match shape {
        Circle(r) -> 3 * dup(~r) * r
        Rect(w, h) -> w * h
    }
}
(area(Circle(2)), area(Rect(3, 4)))
```

A misspelled capitalized tag creates another case. A catch-all may hide that error, so use
qualified nominal constructors where the type is fixed. Structural unions and aliases cannot
be recursive.

### Nominal declarations

`type Name = Backing` creates a distinct nominal type; `alias Name = Backing` is only a structural
alias. `:=` is the swap operator and is not accepted in a type declaration. The legacy
`type Name := Backing` spelling reports a migration diagnostic pointing to `type` or `alias`.
The backing may be a scalar, tuple, record, or closed union. An open record or union cannot
serve as the backing. Recursive data must pass through nominal types.

```laminar
type UserId = Int
type Point = {x: Int, y: Int}
type Tree(a) = [Leaf(a), Node(Tree(a), Tree(a))]

fn total(tree) {
    match tree {
        Tree.Leaf(n) -> n
        Node(left, right) -> total(left) + total(right)
    }
}

(UserId.(7), Point.{x: 1, y: 2}, total(Tree.Node(Leaf(3), Leaf(4))))
```

| Backing | Construct | Destructure / pattern |
| --- | --- | --- |
| Scalar or tuple | `UserId.(7)` | `UserId.(n)` |
| Record | `Point.{x: 1, y: 2}` | `Point.{x, y}` |
| Union | `Tree.Leaf(3)` | `Tree.Leaf(n)` |

Recursive references within a mutually recursive type group must pass the type parameters
unchanged and in order. Type arguments cannot expand at each recursive step.

Bare tags and record literals become nominal only when an expected nominal type is already
known. A qualified pattern in any arm supplies context for other patterns at that position.
A constructor supplies context for its arguments. In ordinary expressions inference order can
matter: `[Color.Red, Green]` can establish a nominal list while `[Green, Color.Red]` does not.
A variable already holding structural data does not implicitly become nominal. Scalars always
require the explicit wrapper.

Prelude `Some(value)` and `None` default to nominal `Option` when no stronger context says
otherwise. For example, `Some(3)` has `Option(Int)` type. Other bare tags have no such default.
Thrown cases remain structural, even when spelled `Some` or `None`.

### Nominal record defaults

A nongeneric, nonlinear nominal record may give fields literal defaults:

```laminar
type Settings = {
    width: U32 = 800,
    title: String = "Untitled",
    enabled: Bool,
}
{
    let settings = Settings.{enabled: true}
    (settings.width, settings.title, settings.enabled)
}
```

Omitted fields with defaults are filled during construction; explicit values win. An omitted
field without a default is still an error, including an `Option` field unless it explicitly
defaults to `None`. Defaults must be closed literal data: no calls, operators, interpolation,
spreads, references to constants, or references to other fields. Nested nominal literals may
use their own defaults. Defaults are not supported on structural records, aliases, generic or
linear nominal declarations, or function parameters. Record spreads cannot rely on filling an
omitted defaulted field. Defaults do not change pattern matching or the record's field types.

### Opaque types

`type opaque Token = String` hides its representation from other files. Importers may name,
pass, borrow, and replace the whole value, and call public operations. They cannot construct,
match, project, or update its backing. The defining file, including its tests and helpers, can.
The modifier order is `type linear opaque Token = T`. `alias` cannot carry `linear` or `opaque`.

Transparent nominal types inherit equality from comparable contents. Opaque types require
`derive eq` inside their own `impl` to opt into equality:

```laminar
type opaque Token = String
impl Token {
    derive eq
    fn make(text) { Token.(text) }
}
Token.make("same") == Token.make("same")
```

Opacity does not change copying or dropping capabilities. Automatic result formatting redacts
opaque contents; it does not grant them interpolation or `print` support.

## Type members and modules

### `impl` and receiver calls

An `impl Name { ... }` adds functions, constants, and nested types to a nominal type declared in
the same scope. There is at most one `impl` per type. Aliases, imported types, builtin types,
and prelude types cannot receive user `impl` blocks. Members see each other by plain name,
regardless of declaration order. Outside the block, use `Type.member`.

```laminar
type Counter = Int
impl Counter {
    fn zero() { Counter.(0) }
    fn add(Counter.(n), amount) { Counter.(n + amount) }
    fn value(Counter.(n)) { n }
}
Counter.zero().add(3).value()
```

When a receiver already has a known nominal type, `receiver.member(args)` calls
`Type.member(receiver, args)`. If the member takes a borrowed lens first (`~T` or `mut ~T`),
the dot call lends the receiver: `v.size()` means `Vector.size(~v)`, and `x.grow(2)` lends
`mut ~x` when the member takes `mut ~`. The receiver must be a variable, field path or index
place, such as `grid[i].push(x)`. A member that writes needs a `mut` binding or a `mut ~`
lens; calling it on a shared value is `plain-lens`, and calling it on a temporary is
`method-receiver`. An owned lens receiver (`own ~`) cannot be called as a method.
`~receiver.member(...)` requests the call's returned lens, not a borrowed receiver.

An unresolved or structural receiver may instead call a function stored in a record field.
`(r.f)(args)` explicitly calls the field. A bare `r.f` is field access, not a bound method;
use `Type.f` to obtain the member function as a value.

### `where` clauses

A generic function can call a method of a type it does not know if its signature states the
method. The clause follows the type, and gives the method's type with the receiver first:

```laminar
render :: (a) => String where [a.show : (a) => String]
fn render(x) { "<${x.show()}>" }

type Name = String
impl Name { fn show(Name.(text)) { text } }
render(Name.("Ada"))
```

Each use of `render` finds `show` on the type it is given, a nominal or builtin type, and is
rejected with `unsatisfied-method` if there is none that fits. A generic function that passes its
own type on states the method in turn. A clause for a method call is never inferred: without one,
`x.show()` on an unknown type is an error. Only [`for` loops](#loops-in-generic-functions) have theirs
inferred. Only named functions have clauses, and the calls are direct.

A type that occurs only in the clause is determined by the member that is found, as `item` is in
`(c) => item where [c.get : (c) => item]`.

The receiver may be `mut`, as in `(mut a) => Int where [a.close : (mut a) => Int]`. The call then
consumes it, so it may be linear. A method that only shares its receiver also fits such a clause.

The receiver may also be a lens, `~a` or `mut ~a`. A dot call then borrows its receiver as it does
for a known nominal type: `x.grow(2)` below is given a lens on `x`, because the clause says so. The
receiver has to be a variable, field or index place, and one that the method writes must be `mut`
or a `mut ~` lens:

```laminar
twice :: (mut ~a) => mut () where [a.grow : (mut ~a, Int) => mut ()]
fn twice(mut ~x) {
    x.grow(2)
    x.grow(2)
}
```

A method that takes `~` fits a clause that says `mut ~`, but not the other way round.

The caller decides what each type variable of a clause stands for, so a method has the same type at
every call in the body. The members `walkShared`, `walkOwned`, `walk` and `walkMut` differ. They call
a function on each element, and hand it two lenses on what it uses from outside. Where a clause
writes these, its second and third parameters, as `mut ~env` and `~view`, each call picks its own:

```laminar
summary :: (c) => (Int, String) where [
    c.walkShared : (c, mut ~env, ~view, (Int, mut ~env, ~view) => mut ()) => mut ()
]
fn summary(c) {
    let mut sum = 0
    let nothing = ()
    c.walkShared(~sum, ~nothing, fn (x, mut ~sum, ~nothing) { sum = dup(~sum) + x })
    let mut text = ""
    c.walkShared(~text, ~sum, fn (x, mut ~text, ~sum) { text = "${dup(~text)}${x}/${dup(~sum)} " })
    (sum, text)
}
```

That function has no need to call the walker itself: two `for` loops over `c` mean the same.
The member must accept any type for both. A variable that the signature or another clause also
mentions is the caller's as usual.

A bare `=>` in a clause lets the method throw, need and perform nothing. To let it, share
variables with the function's own arrow: in
`(a) ={e, !f}> () where [a.visit : (a) ={e, !f}> ()]`, `e` is what `visit` throws and needs and
`!f` its effects.

See [`examples/language/where-clauses.lm`](../examples/language/where-clauses.lm).

### Source modules

A capitalized module file, such as `collections/Stack.lm`, must declare the matching top-level
nominal type `Stack`. That type and its `impl` members form the public interface, including
nested types and their members. Other definitions are private. A type module cannot have
top-level executable expressions or unnamed functions. A lowercase program file is an entry,
not an importable module.

For example, these two blocks belong in separate files.

`collections/Stack.lm`:

```laminar
// file: collections/Stack.lm
type Stack(a) = List(a)
impl Stack {
    fn empty() { Stack.([]) }
    fn push(Stack.(items), item) { Stack.([item, ...items]) }
}
```

`main.lm`:

```laminar
// file: main.lm
import collections/Stack as S exposing [empty, push]
push(S.push(empty(), 1), 2)
```

Imports must precede other items. Paths are unquoted, slash-separated, and omit `.lm`. Bare
paths resolve from the source root (the CLI defaults to the entry directory); `./` and `../`
resolve from the importing file. Use lowercase directory identifiers and a capitalized final
type name, with exact filesystem case. Import cycles are rejected.

`as S` changes the local type name. `exposing [member]` selects direct public members. There are
no wildcard imports, constructor-only imports, per-member aliases, or re-export declarations.
Without `exposing`, call `Stack.push(...)`. An empty nominal union, `type Math = []`, can serve
as a namespace for members; it has no constructible values.

A larger multi-file example is the [state library](state-library.md): two modules in `lib/state/` with
hand-written edit types, and a todo example that imports them.

### Builtin type members

These are available without imports:

| Owner | Members |
| --- | --- |
| `Vector` | `array`, `size`, `swapElements`, `slice` |
| `Map` | `empty`, `size`, `isEmpty`, `contains`, `get`, `getOr`, `insert`, `remove`, `clear`, `keys`, `values`, `entries`, `fromList` |
| `Set` | `empty`, `size`, `isEmpty`, `contains`, `insert`, `remove`, `clear`, `toList`, `fromList`, `union`, `intersection`, `difference` |
| `String` | `charList`, `charCount`, `byteCount`, `split`, `join`, `stripPrefix`, `toUtf8`, `fromUtf8` |
| `StringBuilder` | `empty`, `append`, `take`, `byteCount` |
| `Char` | `code`, `fromCode`, `isAsciiAlpha`, `isAsciiDigit`, `isAsciiAlnum` |
| `Float` | `fromInt`, `fromInteger`, `round`, `floor`, `ceil`, `trunc`, `abs`, `min`, `max`, `sqrt`, `sin`, `cos` |
| `Float` | `parse`, `toString`, `toBits`, `fromBits` |
| `Int`, `U8`, `U32`, `U64` | `parse`, `parseHex`, `parseBinary`, `toString`, `toHex`, `toBinary` |
| `Int` | `abs`, `min`, `max` |
| `Int`, `U8`, `U32`, `U64` | `fromInteger` |
| `Bool` | `not` |
| `List` | `map`, `filterMap`, `all`, `tryMap` |
| `Range`, `Vector`, `List` | `walkShared`, `walkOwned`, which [`for` loops](#for-loops) stand for |
| `Vector`, `List` | `walk`, `walkMut`, likewise |

The old global spellings (`size`, `array`, `charList`, `toFloat`, etc.) have been removed.
`List` collection members, `Char` predicates, and `abs`, `min`, `max` and `Float.fromInteger` are
bundled Laminar definitions checked as part
of the prelude, so they need no import and have the same tooltips and member lookup as native
members. `Option` has its
constructors; `Result(a, e)` is the prelude nominal union `[Ok(a), Err(e)]`. See
[builtin modules](builtin-modules.md) for the inventory.

### Maps, sets, and hashable keys

`Map(k, v)` associates a key with a value. `Set(k)` stores each key at most once. Both
types are builtin. Operations borrow the collection as their first argument. Insertion,
removal and clearing require a writable place.

```laminar
{
    let mut scores = Map.fromList([("Ada", 7), ("Ada", 9)])
    let a = Set.fromList(["Ada", "Lin"])
    let b = Set.fromList(["Ada", "Pat"])
    let common = Set.intersection(~a, ~b)
    (Map.getOr(~scores, "Ada", 0), Set.toList(~common))
}
```

Map insertion moves the supplied value into the table. For an equal key, it keeps the
stored key, drops the incoming key, and returns the displaced value as `Option.Some`.
Removal drops the stored key and moves its value out. Missing keys return `Option.None`.
`Map.get` copies a value, and `keys`, `values` and `entries` copy the parts they return.
`Map.clear` requires droppable values. `Map.fromList` keeps the last value for each key
and drops any displaced value. `getOr` drops its fallback when the key is present.
Set insertion and removal return whether the set changed.

`Hashable` requires comparable, copyable and droppable keys. It covers `Int`, the
unsigned words, `Bool`, `Char`, `String`, and tuples, closed records, closed unions,
lists, options, results and transparent nominal values whose contents are hashable.
Floats, functions, opaque values, channels, vectors, maps and sets are excluded.
`dup` copies a collection when its contents are copyable. Equality compares the
contents independently of their order when they are comparable.

Generic functions can state `where Hashable(k)` for a key type parameter. That bound
also supplies `Comparable(k)`, `Copyable(k)` and `Droppable(k)` evidence.

The table hashes keys deterministically, probes forward through collisions, and shifts
remaining entries back on deletion. The returned lists use table-slot order. That
order can change after insertion, removal or growth and should not drive program logic.
Iterate over a map or set with a [`for` loop](#keys-maps-and-sets), which builds no list; the
`keys`, `values`, `entries` and `toList` members are for when a list is wanted. Collections cannot be interpolated,
transferred across a host boundary, or described with `derive schema`.

See the [collection example](../examples/language/map-set.lm) for Set algebra and a function
that moves a linear value into and out of a map.

### Ordering

A type is ordered when it has a `compare` member of type `(a, a) => Ordering`. `Ordering` is the
prelude type `[Less, Equal, Greater]`; the name is reserved, so a program cannot declare its own.
`compare` shares both of its arguments. Generic code asks for it with a
[`where` clause](#where-clauses), and calls it as a method:

```laminar
type Version = {major: Int, minor: Int}
impl Version {
    derive ord
    fn make(major, minor) { Version.({major: major, minor: minor}) }
}

Ordering.of(Version.make(1, 9), Version.make(2, 0))
```

`Ordering.of(x, y)` compares any two values of an ordered type, including tuples and records, which
have no name to qualify a `compare` call. `Ordering.reverse` turns `Less` into `Greater` and back,
and leaves `Equal`. The comparators are ordinary function
values: `Int.compare`, `String.compare` and a user's `compare` member can be passed wherever a
`(a, a) => Ordering` is expected. [The ordering example](../examples/ordering.lm) writes an
insertion sort and a binary search this way.

Built-in orders:

- `Int`, `U8`, `U32` and `U64` are ordered numerically, and `Char` by Unicode scalar value.
- `Bool` has `false` less than `true`.
- `String` is ordered by Unicode scalar value, which is the same as UTF-8 byte order. There is no
  locale and no normalization. The `<` operator does not order strings, and a JavaScript `<`
  compares UTF-16 code units, so `"\u{1F600}"` is greater than `"\u{FF21}"` under `compare`.
- `Float` is ordered `-Inf` < ... < `-0.0` < `0.0` < ... < `Inf` < `NaN`. All NaNs are `Equal` to
  each other, whatever their sign bit. This is not IEEE `totalOrder`, whose NaN order depends on
  the sign and payload, which differ between CPUs.
- `()` is always `Equal`. A tuple is ordered by position.
- A closed record is ordered by its field names in code point order, then by field values. A closed
  union is ordered by its tag names in code point order, then by the payload of the case.
- `Option` has `None` less than `Some`, and `Result` has `Ok` less than `Err`. Two values of the same
  case compare by their payloads.
- `List` is ordered lexicographically, and a proper prefix is less than the longer list.

Tuples, closed records and closed unions need no declaration: their components' orders are used.
Functions, `Vector`, `Map`, `Set`, `Chan`, `Range`, open records and open unions have no order. A
generic function that needs one of them reports `unsatisfied-method` and names the component.

A nominal type is not ordered unless it asks for it. Write `derive ord` in its own `impl` to compare
its cases and record fields in the order they are declared, or write a `compare` member by hand.
Unlike equality, an order is not inherited from the backing, including for a transparent type, so
an opaque type does not reveal its backing's order by accident. A type cannot have both `derive ord`
and a `compare` member, and cannot derive `ord` twice. Resource types cannot derive an order. The
`unsatisfied-method` error for a nominal type without `compare` suggests `derive ord`.

Equality and order are separate. The operators `==`, `<`, `<=`, `>` and `>=` keep their own
rules, described under [operators](#values-and-operators), so `compare` returning `Equal` can
disagree with `==`: two NaNs compare `Equal` but are not `==`, and `-0.0` and `0.0` are `==` but
compare `Less`. A user `compare` that ignores some of a value's fields can also return `Equal` for
values that are not `==`.

### String builders and UTF-8 bytes

`text = "${text}${piece}"` in a loop copies the whole text on every pass. Append to a `StringBuilder`
instead. Each append costs in proportion to the piece alone.

```laminar
fn numbers(n) {
    let mut out = StringBuilder.empty()
    for i in 0..n {
        if i > 0 { StringBuilder.append(~out, ", ") }
        StringBuilder.append(~out, i)
    }
    StringBuilder.take(~out)
}
numbers(5)
```

The result is `"0, 1, 2, 3, 4"`. `append` takes any value that interpolation takes, and adds what `"${x}"`
would show. `take` returns the text and leaves the builder empty, so it can be used again. To look at the text
and keep it, take from `dup(~out)`. `StringBuilder.byteCount(~out)` is the length so far in UTF-8 bytes.

A builder is an ordinary owned value, not a linear one: it can be dropped, copied with `dup`, and kept in a field or
a vector. It cannot be compared, interpolated, sent across a host boundary or described with `derive schema`.
Write a function that appends to its caller's builder with a lens parameter, and use the qualified names, since
`out.append(x)` does not work:

```laminar
fn quoted(mut ~out: mut ~StringBuilder, word: String): () {
    StringBuilder.append(~out, '"')
    StringBuilder.append(~out, word)
    StringBuilder.append(~out, '"')
}
{
    let mut out = StringBuilder.empty()
    quoted(~out, "yes")
    StringBuilder.take(~out)
}
```

Bytes are a `Vector(U8)`. `String.toUtf8(text)` makes one, and `String.fromUtf8(~bytes)` borrows one and
returns a `Result`:

```laminar
fn decoded(bytes: Vector(U8)): String {
    match String.fromUtf8(~bytes) {
        Result.Ok(text) -> text
        Result.Err({offset}) -> "not UTF-8 at byte ${offset}"
    }
}
(decoded(String.toUtf8("h\u{e9}")), decoded([:104, 105, 255:]))
```

The result is `("hé", "not UTF-8 at byte 2")`. Decoding is strict: anything that is not well-formed UTF-8 is an
error at the first byte of the first bad sequence, and nothing is replaced. A byte order mark is kept, as an ordinary
character. To decode part of a buffer, pass a slice: `String.fromUtf8(~Vector.slice(~bytes, start, end))`.
The costs and exact rules are in [builtin modules](builtin-modules.md#string-builders-and-utf-8-bytes), and there is a
[runnable example](../examples/language/string-builder.lm).

## Dependencies, errors, and effects

These are three distinct parts of a function's contract, written together in the braces of
`={...}>` when explicit. Inference propagates them through calls and callbacks.

| Entry in `={...}>` | Meaning |
| --- | --- |
| `log: (String) => ()` or a record alias | Injected dependencies |
| `[BadInput(String)]` or a union alias | Checked errors the function may throw |
| `!Sleep`, `![Sleep, Random]`, `!e` | Effects / effect row |

### Dependency injection

`#name` reads a dependency. `inject name = value` supplies it for the rest of the block.
Needs are inferred, including needs of callees. A closure gets its dependencies from its caller,
not by capturing the environment at creation.

```laminar
fn noon() { "noon" }
fn greeting(who) { "${#clock()} ${who}" }

{
    inject clock = noon
    greeting("Lam")
}
```

A top-level expression must have all its dependencies supplied. Dependency entries are reusable,
so they cannot be linear. Injecting a function with needs resolves those needs at injection.
Injected function values are reusable, so a closure that captures owned state cannot be injected.

In a definition signature, `=>` allows inference. `={}>` fixes dependencies and checked errors
to none; it does not by itself forbid effects. `={Http, Clock}>` combines record aliases;
`={log: (String) => (), ...e}>` lists a field and an open row. Recursive calls under `inject`
may need a closed dependency signature to keep their environment type stable.

### Checked errors

`throw Case(payload)` raises a structural union value. `try expression catch { pattern -> body }`
handles matching cases and returns either the successful body's value or a handler result.
Unmatched errors propagate. Nominal union values cannot themselves be thrown, but structural
error payloads may contain nominal data.

```laminar
alias InputError = [Negative(Int)]
checked :: (Int) ={InputError}> Int
fn checked(n) {
    if dup(~n) < 0 {
        throw Negative(n)
    } else {
        n
    }
}

try { checked(-2) } catch {
    Negative(n) -> 0 - n
}
```

One arm can handle several errors, by the same rules as [in a match](#several-patterns-in-one-arm):

```laminar
alias SaveError = [Constraint(String), Failed(String), Busy(Int)]

save :: (Int) ={SaveError}> String
fn save(n) {
    match n {
        0 -> throw Constraint("no rows")
        1 -> throw Failed("disk full")
        2 -> throw Busy(5)
        _ -> "saved"
    }
}

fn report(n) {
    try { save(n) } catch {
        Constraint(m) | Failed(m) -> "not saved: ${m}"
        Busy(seconds) -> "try again in ${seconds}s"
    }
}
(report(0), report(1), report(2), report(3))
```

A catch arm for an error the body cannot throw is rejected as unreachable, apart from
[two errors that arguments can rule out](#runtime-failures). A final `...rest`
arm can bind the remaining error cases. A top-level expression cannot leave any checked error
uncaught, except under defer mode's allowance above: there an error beyond the declared row
escapes, is reported, and aborts the run, and no `try` catches it. Wrap fallible work in
`try/catch`, or let an explicit platform's driver handle it.
Even operations that seem safe for a particular input, such as indexed access or integer
division by a variable, may have an inferred error contract to handle.

A signature `={[A, B(Int)]}>` bounds the body's errors. With a union in the braces, that union
specifies the thrown row and a separate variable covers dependencies. `={e, []}>` allows
inferred dependencies but no checked errors. A lone `={e}>` can stand for both dependencies
and errors. In a nominal backing or dependency function type, bare `=>` means no dependencies
or checked errors, and stored function types also require explicit effects.

Throws must preserve ownership obligations. All lenses ending on the way out must be full,
and cleanup runs from inner scopes outward. No untransferred linear value may be left live.
For an update involving a fallible function, a scalar target stays full, because reading it copies.
Anything else moves into the call, so compute from a copy:

```laminar
fn parse(mut v) { if Vector.size(~v) == 0 { throw Empty(0) } else { v } }
fn update(mut ~x) {
    let mut next = parse(dup(~x))
    x = next
}

try {
    let mut v = [:3:]
    update(~v)
    Vector.size(~v)
} catch { _ -> 0 }
```

`x = parse(x)` would leave `x` empty if `parse` threw. This is rejected even if some outer
caller catches the error. Cleanup bodies must not let checked errors escape, and neither may a task that is detached.
Traps are not catchable checked errors and do not promise Laminar cleanup; [Runtime
failures](#runtime-failures) lists which failures are traps. An uncaught error beyond a declared
row in defer mode is likewise not caught by `try`, but it is a reported abort rather than a trap.

Short `try` turns escaping checked errors into an ordinary value. `try e` evaluates `e` and
returns `Ok(result)` on success, or `Err(error)` carrying the whole escaping error union when
`e` throws a checked error. A `catch` following the expression selects the long `try/catch`
form instead.

```laminar
alias InputError = [Negative(Int)]

checked :: (Int) ={InputError}> Int
fn checked(n) {
    if dup(~n) < 0 {
        throw Negative(n)
    } else {
        n
    }
}

fn parse(n): Result(Int, InputError) {
    try checked(n)
}

match parse(-2) {
    Result.Ok(n) -> n
    Result.Err(Negative(k)) -> 0 - k
}
```

`try e` is the same as `try { Ok(e) } catch { error -> Err(error) }`; the catch binding is owned,
so a linear payload moves into `Err` (write `mut error` in the explicit form when a payload is
linear). With no expected type the result is the structural union
`[Ok(T), Err(E)]`, where `T` is the body's value and `E` is the escaping checked-error union;
name it with a local `alias` if needed. The prelude `Result(a, e)` is the nominal union
`[Ok(a), Err(e)]`. When the expected type is nominal `Result`, the ordinary constructor rules
use that type. The error is one value of the whole escaping union, so match it with nested
patterns such as `Err(Negative(k))`. If the body cannot throw, `E` is the empty union `[]` and
`Err` is uninhabited, as in `fn plain(n): Result(Int, []) { try { n + 1 } }`; an exhaustive
match still needs an `Err(_)` arm.

`try` takes a tight operand: a unary, postfix, or primary expression, a parenthesized expression,
or a `{ ... }` block. It binds tighter than every infix operator, so `try f() + g()` means
`(try f()) + g()` and `try f().x` wraps the whole postfix chain. To catch errors from a larger
expression, write `try (f() + g())` or `try { f() + g() }`.

A Result union is a value and cannot carry a lens or borrowed focus, so short `try` on a
lens-returning or borrowed result is rejected by the ordinary mode rules. Short `try` catches
checked errors only: needs and effects remain in the surrounding type, and effects and fatal
traps are not caught, exactly as for `try/catch`.

### Runtime failures

Domain failures are checked errors. A program that checks has each one in the throws row of the
function that can raise it, and `try`/`catch` handles it with the same ownership and cleanup rules
as `throw`:

```laminar
fn safeQuotient(a, b): Int {
    try { a / b } catch { DivisionByZero -> 0 }
}
```

The built-in labels are below. Each label has one payload type in every throws row.

| Label | Raised by |
| --- | --- |
| `DivisionByZero` | `/` and `%` on whole numbers, unless the divisor is a literal other than zero |
| `NegativeShift(Int)` | `bitShiftLeft` and `bitShiftRight` with a negative count |
| `IntConversion(Float)` | `Float.round`, `Float.floor`, `Float.ceil` and `Float.trunc` when the result is not an Int |
| `InvalidCharCode(Int)` | `Char.fromCode` for a value that is not a Unicode scalar value |
| `InvalidArrayLength(Int)` | `Vector.array` with a negative length, unless the length is a literal that is not negative |
| `ResourceLimit(String)` | `Vector.array` with a length the backend cannot represent, raised before allocating |
| `IndexOutOfBounds({index: Int, length: Int})` | `v[i]`, `Vector.swapElements`, `Vector.insert` and `Vector.remove` |
| `InvalidSlice({start: Int, end: Int, length: Int})` | `Vector.slice` |
| `Panic(String)` | `panic`, which always raises it |
| `AssertionFailed(String)` | `assert` and `assertEqual` |
| `IoError({operation: String, resource: String, message: String})` | Console output on the default platform, such as `Console.print` and `Console.write` |

A call lists an error only where its arguments leave it possible:

- Dividing a Float raises nothing: division by zero gives an infinity or NaN. Nor does `n / 2` or
  `n % 2`, whose divisor is written out and is not zero. A name for a number, as in
  `let two = 2` and then `n / two`, does not count.
- `Vector.array(9, x)` cannot raise `InvalidArrayLength`. It can still raise `ResourceLimit`.
- A function that is generic over numbers, such as `fn ratio(a, b) { a / b }`, may be given whole
  numbers, so it keeps `DivisionByZero` wherever it is used. Annotate a parameter as Float to drop it.
- The types of the operands have to be known by the end of the closure, `try` body or loop body that
  divides them. If only later code says that they are Floats, the error stays; annotate one of them.

A `catch` may name `DivisionByZero` or `InvalidArrayLength` even where nothing in its `try` raises
it, so that changing a divisor or a length does not make an arm an error.

A program that checks has its domain failures in its throws rows, and can catch them. These are
the exceptions:

- **Host memory exhaustion** in an implicit allocation aborts the program with a message. The
  standalone C executable names the operation and exits with status 71. Representation limits, such
  as `ResourceLimit`, are raised as checked errors before anything is allocated.
- **Stack exhaustion** from deep recursion is fatal. C executables for the default platform, from
  `laminar run` or `laminar build`, print `laminar: stack exhaustion: recursion is too deep` and
  exit with status 71. So do standalone C executables. Go, TypeScript and direct Wasm report their
  runtime's own error. The other C builds get no signal handler and die of a segmentation fault:
  platforms whose host has its own `main`, C libraries, threads other than the main thread, and an
  unlimited stack limit.
- **A program that a signal ends** cannot say why. `laminar run` names the signal, as in
  `laminar: the program was ended by SIGSEGV (often a stack overflow: recursion that is too deep)`.
  An executable from `laminar build` that you start yourself leaves that to your shell.
- **Default `ts` integers.** The default TypeScript target keeps `Int` within ±(2^53 − 1). A result
  outside that range stops the program with `LaminarTrap: Int exceeds the safe range; use exact
  integers`, even when the throws row is empty. This is a current limitation and an open design
  question, not the intended behavior. Exact integers (`--ints exact`) are 64-bit and wrap.
- **Host-boundary transfer limits.** A value too deep or too large to cross a host boundary fails
  that host call under the boundary's failure contract. No `catch` sees it.

These remain traps: deferred type errors under `--type-errors defer`, the `trap` instruction,
host-boundary contract violations, and internal compiler invariant failures. A trap is never
caught by `try`, and it runs no Laminar cleanup.

### Effects

Effects describe interactions such as sleeping, randomness, and I/O. They are not exceptions
and cannot be caught. `![]` explicitly permits no effects; omitting an effect annotation on an
ordinary definition lets inference determine them.

```laminar
// With a selected platform that declares `Clock.pause` and the `Clock.Pause` effect. Pausing waits,
// so it also has the builtin effect `Async`.
pause :: () ={!Clock.Pause, !Async}> ()
fn pause() { Clock.pause(1) }

quiet :: (a) ={![]}> a
fn quiet(x) { x }
```

`effect Name` declares an effect identity, including inside a type's `impl`. A function type
stored in a nominal type must explicitly state its effects; for example,
`type Action = [Run(() ={![]}> ())]`. Effect annotations on lens types take a suffix written
without a space, such as `~Int![]` to describe deferred lens work; `~Int ![]` does not parse.
Explicit platforms control which effectful hosted operations an application may use.

`Async` is the builtin effect of anything that may wait: a hosted operation declared `!Async`, or a
channel operation or `sleep` where the platform provides them. Unlike other effects it says how a call
behaves rather than what the host allows, so a platform lists `!Async` in what it requires, as well as in
the operations that wait. A call to an `!Async` function waits for its result, as any call does.

### Async calls and tasks

`~async f(x)` starts the call as a task instead of waiting for it. It is an owned lens on the task,
written like any lens: bind it with `let`, put it in a list, or hand it to a function. Its arguments are
evaluated by the caller, so an error in them is thrown there, and they move or are shared as for a closure.
A borrowed lens cannot be an argument. `async f(x)` without `~` is a syntax error, and so is a bare
`~async f(x)` statement, because the lens would be dropped at once.

The examples in this section run on the [`async-cli`](../examples/platforms/async-cli) platform, which
declares `Clock.pause` as an `!Async` operation. The application header is the only platform-specific line. Its
path is relative to the file: from a file beside `async-cli`, such as one in
[`examples/platforms/async-demo`](../examples/platforms/async-demo/requests.lm), it is `../async-cli`.

```laminar
app { pf: platform "../async-cli" }

fn double(n) {
    Clock.pause(1)
    n * 2
}

fn both() {
    let a = ~async double(1)
    let b = ~async double(2)
    (Task.await(~a), Task.await(~b))
}

fn main() {
    let (x, y) = both()
    Console.line("${x} ${y}")
}
```

`Task.await(~t)` waits for the task and gives what it returned, or throws what it threw. It takes the
lens, so awaiting a task twice is `use-after-move`.

Leaving the scope of a task that has not been awaited cancels it. `Task.cancel(~t)` does the same
early, and returns once the task has unwound. A cancelled task is stopped at its current or next wait,
and a task that only computes is not interrupted. Tasks are cancelled newest first, one at a time, like
nested scopes, and a cleanup runs before the task is gone. A task cancelled before it starts still runs to its
first wait. A task that has finished before it is cancelled has its result dropped.

```laminar
app { pf: platform "../async-cli" }

fn say(text) { try { Console.line(text) } catch { OutputFailed -> () } }

// Holds a name until its lens ends, then says that it is closed.
fn open(mut name: String) ~{
    lens held <- name
    say("close ${held}")
}

fn forever() {
    Clock.pause(1000000)
    forever()
}

fn worker(mut name: String) {
    let x = ~open(name)
    forever()
}

// Waits for the tasks only when asked to. Otherwise they are cancelled as they leave scope, newest first.
fn job(wanted) {
    let a = ~async worker("a")
    let b = ~async worker("b")
    if wanted {
        Task.await(~a)
        Task.await(~b)
    } else {
        say("leaving")
    }
}

fn main() {
    job(false)
    say("after")
}
```

A task that nothing uses is an error (`unused-task`), because a forgotten `await` would silently cancel
the work. A name counts as used on the paths where it is mentioned, so a task awaited on only some paths is
accepted; the error says to use `Task.await`, `Task.cancel` or `Task.detach`.

Every async call may be cancelled where it waits, so a throw can leave there. A linear value that is still
live at that point is refused (`linear-live-at-throw`): finish with it first, or hold it in an owned lens
whose cleanup runs on the way out. A cleanup that waits is itself waited for, but is never cancelled. One
that never finishes hangs its parent, which is the cost of never leaving a task running; a send of a value
that cannot be dropped, such as a linear one, is not interrupted either, so it waits until something takes it.

Errors are open until something waits for them. `fn start(n) ~{ async fetch(n) }` gives a task whose errors
are whatever `fetch` throws. A short `try` around `Task.await` closes them to what the caller sees, and the
`Missing` arm handles that in the example below.

```laminar
app { pf: platform "../async-cli" }

fn fetch(n) {
    Clock.pause(1)
    if n == 0 { throw Missing } else { n * 10 }
}

// The task's errors are open until something waits for it.
fn start(n) ~{ async fetch(n) }

fn main() {
    let t = ~start(0)
    match (try Task.await(~t)) {
        Ok(n) -> Console.line("${n}")
        Err(Missing) -> Console.line("missing")
    }
}
```

`Task.all(~[async f(), async g()])` waits for every task and gives their results in the order of the
list. It throws the first error to happen, wherever in the list that is, and cancels the rest before it
does. `Task.race(~[...])` gives or throws what the first task to finish does, and cancels the others; the
results of the others are dropped. A timeout is a race with a task that sleeps and then throws:

```laminar
app { pf: platform "../async-cli" }

fn timeout(milliseconds) {
    Clock.pause(milliseconds)
    throw Timeout
}

fn work(milliseconds) {
    Clock.pause(milliseconds)
    milliseconds
}

// Gives the work's result, or Timeout if it takes longer.
fn within(milliseconds, job) {
    Task.race(~[async work(job), async timeout(milliseconds)])
}

fn main() {
    let quick = try within(100, 1)
    let slow = try within(20, 1000)
    match quick {
        Ok(n) -> Console.line("quick ${n}")
        Err(Timeout) -> Console.line("quick timed out")
    }
    match slow {
        Ok(n) -> Console.line("slow ${n}")
        Err(Timeout) -> Console.line("slow timed out")
    }
}
```

Groups have two rules. `Task.all` and `Task.race` take the list with `own =List(Task(t, [...e]))`, so a
user function that is given a group, and has a signature, must say `own =List(...)` too; with `own ~List(...)`
it refuses a list built in the call (`replaceable-mismatch`). And a list bound to a name is borrowed, so
`let ts = ~[async f(), async g()]` followed by `Task.all(~ts)` is `borrowed-lens-move`: write the list in
the call, or have a function make it. The group below does both.

```laminar
app { pf: platform "../async-cli" }

fn ms(n) {
    Clock.pause(n)
    n
}

// A group is taken with `=`, as Task.all takes it, so a list built in the call is accepted.
all2 :: (own =List(Task(Int, []))) ={!Async}> List(Int)
fn all2(own ~ts) { Task.all(~ts) }

// A function that starts a task for each path and gives the list, which the caller can use as a group.
fn startAll(paths) ~{
    match paths {
        [] -> []
        [n, ...rest] -> [async ms(n), ...startAll(rest)]
    }
}

fn main() {
    match all2(~[async ms(1), async ms(2)]) {
        [x, y] -> Console.line("${x + y}")
        _ -> Console.line("none")
    }
    match Task.all(~startAll([3, 1])) {
        [x, y] -> Console.line("${x * 10 + y}")
        _ -> Console.line("none")
    }
}
```

`Task.all(~[])` gives `[]`. `Task.race(~[])` has no task that could finish, so it waits until it is cancelled;
when nothing else can run, the program reports a deadlock.

`Task.detach(~t)` lets a task outlive the scope that started it. It is never cancelled, and it ends with
the program. Its result must be `()` and it may not throw, so the task catches what it can throw:

```laminar
app { pf: platform "../async-cli" }

fn worker(n) {
    Clock.pause(n)
    try { Console.line("work ${n}") } catch { _ -> () }
}

fn main() {
    Task.detach(~async worker(1))
    Clock.pause(3)
    Console.line("main")
}
```

Pure syntax rejects `async` (`pure-syntax`). C and direct Wasm reject tasks, and a platform program that
waits on them needs a scheduler (see the [feature matrix](backend-feature-matrix.md)). The reference evaluator, TypeScript and Go run tasks.
Channels and `sleep` are platform operations, declared `!Async` where they may wait, as the
[platform author guide](platform-author-guide.md#operations-that-wait-async) describes.

## Constants and tests

`const name = expression` works at file scope or in an `impl`. A constant is a value that every
read shares. Pure syntax has no shared values, so it rejects `const` (`pure-syntax`), in the root
file or in any imported file. Write a function of no arguments instead (`fn limit() { 10 }`, read
as `limit()`).

A constant can be computed. Its initializer can call functions, use operators, and read other
constants, in any order. It cannot perform effects, read a dependency that it does not `inject`
itself, or run a top-level expression or a test. Every constant of the program is computed once,
while compiling, by the reference evaluator, whether or not anything reads it, and each one is
computed before the constants that read it:

```laminar
fn sum(xs) {
    match xs {
        [] -> 0
        [head, ...tail] -> head + sum(tail)
    }
}

const table = [1, 2, 3, 4]
const total = sum(table) + offset
const offset = 2 * limit
const limit = 5
const average = try { total / sum([]) } catch { DivisionByZero -> -1 }

fn over(n) { n > total }

(total, over(20), table, average)
```

A constant is refused or stops the compilation when:

- Its initializer lets an error escape. Strict checking (`check`, `--type-errors strict`, and
  the API default) reports `uncaught-error` at the error, whether or not anything reads the
  constant; catch whatever the initializer throws, as `average` does. The other type-error policy (`defer`, the
  default for `run`, `build`, `emit` and `test`) let it through and stop the compilation with
  `constant-uncaught`, at the constant that lets it escape.
- A read of it, through any chain of functions, reaches itself: `constant-cycle`, which names the
  chain. A direct cycle is `recursive-constant`, at check time.
- Its evaluation does not finish within 5,000,000 steps: `constant-budget`.
- Its value is a function, which cannot be kept as data: `constant-unsupported`.

A constant is a shared value, like any shared binding, and its value never changes. Its storage
lives as long as the program does, and a read does not make a copy. It is not a place: `~table`
and `~table[i]` view it through a read-only lens, but writing to it is rejected (`constant-place`,
as is `table[0] := 9`), and so is `let mut x = total`, since a shared value cannot initialize
`mut` storage. `let mut editable = dup(table)` makes a copy that can be changed, and the constant
is unchanged. A generic empty collection can be used at
different types. Linear constants are rejected.

Tests are file-level items:

```laminar
fn inc(mut ~x) { x = x + 1 }

test "increments in place" {
    let mut n = 2
    inc(~n)
    assertEqual(n, 3)
}

rejects "use-after-move" {
    let mut v = [:2:]
    (v, v)
}
```

`test "description" { ... }` executes assertions. `rejects "diagnostic-code" { ... }` checks
that code is refused, independently of deferred runtime error policy. An optional second string
matches diagnostic message text. Imported module tests retain access to their own private
helpers. Run `bun run laminar test main.lm --dependencies --type-errors strict` to include
reachable dependency tests. `laminar test` ignores top-level expressions altogether: they are
neither type-checked nor run, so a broken or slow one cannot fail or delay a test run.

## Platforms and host operations

The CLI and playground select the bundled `laminar:default` platform for a program with no
header. You can also write `app { pf: platform "laminar:default" }`. A written `app` header
always takes precedence, including when the CLI receives `--platform`.

```laminar
Console.print("The answer is ${6 * 7}.")
```

A custom platform application starts with `app { pf: platform "../platform-path" }` and
imports public modules as `import pf.Console`. The selected platform defines startup,
permitted effects, checked errors and adapter support. There are no ambient host operations or
short effect names such as `!Stdout` and `!Sleep`.

The bundled platform auto-imports `Console` into the application root. `Console.print(String)`
adds a newline and `Console.write(String)` does not. Neither is an unqualified builtin. End
`main` with `()` or an expression that returns `()`, such as a print call. There is no automatic
result display. Use string interpolation for supported scalar values. For input, files, or
randomness, choose an explicit platform such as [demo-io](../examples/platforms/demo-io/Readme.md),
which has native, Go, Node/TypeScript and direct Wasm adapters. Those operations are not available on the
bundled platform (though the [`Rng` module](#random-numbers) needs only a seed): for example, direct Wasm has no stdin or file imports, and the browser's
bundled host only receives a stdout callback.

The bundled platform runs on `reference`, `js`, direct `wasm`, `native`, `go`, `ts`, and
`ts-browser`. `emit --target linear` shows the IR used by `js`. `test` supports
`reference`, `native`, and `go`. `build --target ts-browser` produces a browser
module instead of a CLI executable. Import `run(stdout)` from `dist/host/ts-browser/index.js`
in the artifact directory; the callback receives text, and `run` reports the application exit
status. For assembled targets,
CLI `emit` and `build` take `-o <artifact-directory>` rather than a filename; direct Wasm and
JavaScript still write individual files.

While developing, the playground's **Reference interpreter** and **Typescript** backends can
hot-reload a running program and evaluate REPL cells against its live state; the CLI offers
`run --hot-reload` (swap edited definitions) and `run --repl` (the same plus a terminal REPL) for
reference and TypeScript runs, and `--hot-reload` also for native and Go. See [hot reload and the live REPL](hot-reload.md) for what hot-swaps,
the backend support matrix, and its limits.

For compiler tests and compiler runs, select the minimal test platform under
`examples/platforms/test-platform` with `--platform`. The test platform package requires
`main :: () => ()`, declares no throws row or effects, and provides a `Console.print(String)`
hosted operation. On that platform a `main` written in the file is ordinary code: call it from
a top-level expression to run it. `--platform` also supplies the compiler authority to
`emit --concrete`, `emit --target ts --runtime <directory>`, `check --published`, and
`emit --export … --header …`; the compiler APIs take the same platform parameter (`platform`),
defaulting to `laminar:default` at the CLI and to the test platform in test helpers. To see a
main-less document's values, run it on the cell path instead: `bun run laminar run
examples/pure/1-plain-fns.lm --pure --target reference` shows each top-level expression's value with its
type.

If the contract requires a zero-argument `main` returning `()`, you can omit it and write one
or more expressions at the top level of the application root. These run in file order as a
**synthesized entry**: every expression runs, every value is discarded, and the entry returns
`()`. The cell paths (the playground, the hot CLI, and `run --target reference` on a main-less
document) show each value as a cell (see above); compiled targets print nothing for values, and
a failing expression is reported at its own location and aborts the run as an uncaught error.
Definitions and tests stay at the top level. The application still uses the platform's driver; it
does not automatically print the result. For example,
[hello-cli](../examples/platforms/hello-cli/main.lm) ends with a `Console.line(...)` call, which
prints a message and returns the required unit value `()`.

If the required `main` takes arguments or returns anything other than `()`, and the file has
top-level expressions but no explicit `main`, the compiler reports
`platform/entry-needs-main` at the first expression: define `main` explicitly. If there are no
top-level expressions or `main`, the bundled platform supplies an empty `main`, so files can
contain only definitions or tests. Custom platforms still require their entry definitions. Do not
mix an explicit `main` with top-level expressions when the contract requires `main`: those
expressions never run, so the compiler rejects them even in defer mode. This rule does not apply
to imported modules or to platforms that require a different entry function instead of `main`.

Platform modules declare `hosted name :: signature` operations; `type resource Name` declares
a platform-owned linear opaque resource. These are platform authoring facilities, not a way
for an ordinary application to invent host functions.

`~async f(x)` starts a call as a task, and is an owned lens on it. `Task.await(~t)` gives what the call
gives or throws, `Task.cancel(~t)` and leaving the scope of `t` stop it, and `Task.detach(~t)` lets it go
on. Its arguments move or are shared, and none can be a borrowed lens. The reference
evaluator, TypeScript and Go run tasks. Channels (`Channel.new`, `send`, `recv`) and
`Clock.sleep` exist only where the selected platform declares them and the host supports them. See the
[runnable platforms](../examples/platforms), [platform author guide](platform-author-guide.md),
and [host bindings API](host-bindings-api.md) for contracts and examples. Schema/wire derivation
is another specialized facility; see the schema examples and tests before using `derive` forms
beyond opaque equality. The compiler-supplied `Schema` module carries the portable `Schema.Input`
algebra (ordered `Schema.InputField` records), the typed `decode`/`encode` bridge, the canonical
byte codec `Schema.encodeBytes` / `Schema.decodeBytes`, and the typed JSON codec
`Schema.decodeJson` / `Schema.encodeJson`; the
[platform author guide](platform-author-guide.md#the-snapshot-and-transport-byte-format) documents
the byte format and limits.

### Random numbers

The compiler-supplied `Rng` module is a random number generator that starts from a seed, so it needs
no platform. The same seed gives the same sequence on every backend. Like `Json` below, it is imported
explicitly and needs no file loader:

```laminar
import Rng

fn main() {
    let mut rng = Rng.seeded(42)
    let die = Rng.int(~rng, 1, 7)
    let x = Rng.float(~rng)
    Console.print("${die} ${x}")
}
```

`Rng.int(~rng, low, high)` is in `[low, high)` and gives `low` for an empty range. `Rng.float(~rng)` is
in `[0.0, 1.0)`. `Rng.next(~rng)` gives 64 random bits as a `U64`. An `Rng` is a small record: keep it
in your state, and lend it to what draws from it. For a new sequence each run, get the seed from a
platform. It is not for secrets.

### JSON

The compiler-supplied `Json` module is imported explicitly (`import Json`) and needs no file
loader; a local file named `Json.lm` is imported with `./Json`. It provides a pure syntax tree
and parser/printer, independent of `Schema.Input`:

```laminar
import Json

{
    let text = match Json.parse("{\"tag\":\"Add\",\"items\":[1,2]}") {
        Result.Ok(value) -> match Json.stringify(value) {
            Result.Ok(out) -> out
            Result.Err(_) -> "bad JSON"
        }
        Result.Err(_) -> "bad JSON"
    }
    Console.print(text)
}
```

`Json.Value` has cases `Null`, `Bool(Bool)`, `Number(String)`, `String(String)`,
`Array(List(Json.Value))` and `Object(List(Json.Member))`, where
`Json.Member = {key: String, value: Json.Value}` keeps object order and duplicate keys and
`Number` keeps the validated JSON number lexeme rather than a rounded binary float.
`Json.parse(text): Result(Json.Value, Json.Error)` accepts one complete document; whitespace may
surround it. Strings accept JSON escapes and valid Unicode scalars (a high/low surrogate pair
combines to one scalar; a lone surrogate and an unescaped control character are errors), and
numbers follow the strict JSON grammar. `Json.Error` is `Syntax({offset: Int, message: String})`
with a zero-based Unicode scalar offset, `InvalidNumber(String)`, `TooDeep` or `TooLarge`.
`Json.stringify(value): Result(String, Json.Error)` prints compact JSON and reports a non-JSON
number lexeme, or a document over the limits. A parsed or printed document is at most 1,048,576
UTF-8 bytes and nests at most 64 arrays/objects; `Json.maxBytes()` and `Json.maxDepth()` return
those bounds.

`Schema.decodeJson(schema, text)` parses JSON, maps `Json.Value` to `Schema.Input` using the
descriptor, then calls the same typed decoder as `Schema.decode`; `Schema.encodeJson(schema,
value)` encodes through `Schema.encode`, maps to `Json.Value`, then prints. Both return a
`Result` whose error is `Schema.JsonError`: `JsonFailure(Json.Error)` for JSON syntax, limit or
print failures, and `ValidationFailure(List(Schema.ValidationError))` for schema mapping and
validation failures. Records, options (`{tag: "None"}` / `{tag: "Some", value: ...}`, including
nested options), enums and lists use the schema's external conventions. Unions are
`{tag: "Case", items: [payload...]}`: keys may appear in any order, payloads are positional, a
nullary case may omit `items` (an empty list is also accepted), and an omitted `items` on a case
with payloads reports `case-arity`. Unknown, duplicate and missing keys are rejected; record
fields may be named `tag` or `items` without being mistaken for a union. Integer tokens stay
exact text through the range check. Float tokens, including integer-shaped ones such as `42`,
are converted by a checked decimal-to-binary64 conversion; overflowing/non-finite tokens report
`non-finite`, and signed zero is preserved. See
[builtin modules](builtin-modules.md#compiler-supplied-modules) for the full mapping and limits.

## Common mistakes

- **Forgetting `mut`:** a shared binding cannot be assigned or lent to a writable lens, and a `mut`
  binding that is not a scalar is consumed by its first read. Declare storage you update `mut`, and
  copy with `dup(~x)` when you need the value again.
- **Confusing copying forms:** `dup(~place)` / `!place` copies any place, shared or owned, through a
  lens; `dup(value)` copies a shared value without a lens, and `dup(ownedValue)` is rejected.
- **Writing with a read-only lens:** `~x` only reads. Use `mut ~x` to write through a parameter, and
  `own ~x` when the callee ends the lens.
- **Assuming `:=` returns unit:** it returns the old contents, so `n := n + 1` is the old `n`. They
  are unit only when the right side moved them out first. Write `=` to assign without them.
- **Trying to put a lens in data:** a tuple, record or list cannot hold lenses. Make one lens on the larger
  thing, such as `~(a, b)` or `~[a, ...rest]`; see [How to think about lenses](#how-to-think-about-lenses).
- **Keeping borrowed views live too long:** finish their nested block before accessing the owner.
- **Reading a vector as `v[i]` or `v[i].x`:** use a copying or borrowing lens form and handle checked errors.
- **Using `[]` for a vector:** it is a list; vectors use `[: ... :]` and `[::]`.
- **Using `alias` as a nominal type, or `type` as an alias:** `alias Name = Backing` is structural
  and shares its backing type; only `type Name = Backing` creates a new nominal identity. `alias`
  takes no `linear` or `opaque` modifier; write `type linear Name = ...` or `type opaque Name = ...`.
  `alias` is a reserved word, so ordinary bindings cannot be named `alias`.
- **Writing `type Name := Backing`:** `:=` only swaps. Declare a nominal type as
  `type Name = Backing` or a structural alias as `alias Name = Backing`.
- **Starting a task without `~`:** `async f()` is a syntax error. Write `~async f()` and bind or pass the lens.
- **Awaiting a task twice, or leaving it unused:** `Task.await` consumes the task, and a task nothing uses is
  `unused-task`. Use `Task.cancel` or `Task.detach` to say what should happen.
- **Passing a bound list of tasks to `Task.all`:** `let ts = ~[...]` is a borrowed lens, so `Task.all(~ts)` is
  `borrowed-lens-move`. Write the list in the call, or have a function make it.
- **Writing `then` in an `if`:** conditionals are always braced:
  `if condition { yes } else { no }`. Both branches need braces, `then` is not syntax, and
  `else`/`else if` may start on the next line after `}`.
- **Relying on contextual constructors too early:** qualify the constructor or provide a signature.
- **Calling a lens-first method on a temporary or a shared value it writes:** bind the receiver to a
  variable, field or index place (`method-receiver`), and declare a writing receiver `mut`
  (`plain-lens`).
- **Ignoring fallible restoration:** never leave borrowed storage empty across a throwing call.
- **Losing a `mut` collection to a loop:** `for x in xs` reads `xs`, so a `mut xs` is consumed. Use
  `for ~x in ~xs`, or loop over `dup(~xs)`.
- **Writing `~` on one side of a `for`:** the binding and the source both have it or neither does:
  `for x in xs`, `for ~x in ~xs`, `for mut ~x in ~xs`.
- **Treating old snapshots as specifications:** some historical examples exercise unchecked APIs.
  Validate new code with the current strict checker.

The [frontend grammar](../src/frontend/laminar.cst),
[implemented inference rules](done/type-inference.md), and language tests under
[`test/`](../test) provide more detail on corner cases. Some older design documents describe
proposals or historical syntax; implementation and strict checking take precedence.

## Pure teaching syntax

`--pure` on the CLI (`check`, `run`, `emit` and `test`), `pure: true` in the programmatic APIs, and
the playground's Pure setting select a teaching surface for a single file. The file is rewritten to
ordinary Laminar before it is checked, so diagnostics and printed types use the ordinary spelling
(a pure user sees `mut ~A`). The rewrite:

- makes every binding `mut`: `let`, function and lambda parameters, and match patterns;
- makes every lens writable: `~x` means `mut ~x`, and a written lens result is `own ~` when the
  function borrows no lens;
- makes every local function single-use (`once`), so it cannot be copied. Top-level functions stay
  reusable by name.

It rejects these forms as `pure-syntax`: `mut`, `own`, `const`, `type linear`, written `once` or
`linear` function types, `where` clauses, `derive schema`, and imports, since a pure program is one file. Pure
programs have no shared values and no read-only or owned lens spelling: `~` is always writable,
and a function that only reads through a lens also takes `~`. Teaching examples live in
[`examples/pure/`](../examples/pure/).

```laminar
fn inc(~x) { x = x + 1 }

{
    let count = 4
    inc(~count)
    Console.print("Count: ${count}")
}
```

This is the program from [Getting started](#getting-started) in pure syntax; it is checked with
`--pure`.
