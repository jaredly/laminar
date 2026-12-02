# Plan: `Int`, `Float` and `Char`

**Status:** phases 1–6 are implemented. Phase 7 (`2n`) is not. See [Status](#status) at the
end for where the implementation differs and what is left.

Replace `Number` with separate `Int` and `Float` types, and add `Char`. There are no implicit
conversions. Arithmetic works on either numeric type through a built-in constraint.

## Decisions

### Types

| Type | Representation | C | Go |
| --- | --- | --- | --- |
| `Int` | 64-bit signed | `int64_t` | `int64` |
| `Float` | IEEE-754 double | `double` | `float64` |
| `Char` | Unicode scalar value | `uint32_t` | `rune` |

There are no sized variants. They would add conversions, literal range rules and backend cases,
and nothing needs them yet. If packed binary data matters later, add `Byte` (or `Vector` element
storage) for that purpose. `writeFile` keeps taking `Vector<Int>` and checking the range.

`Number` is removed, and so is the current `Int` → `Number` alias.

### Literals

`'a'` is a `Char`, and `1.0` is always a `Float`. An integer literal such as `1` can be an `Int`
or a `Float`: the surrounding code decides, and it is an `Int` if nothing does. This also applies
to integer literal patterns. It converts no values. A variable or named constant has one type, so
using an `Int` one in float arithmetic still needs `toFloat`.

**A plain literal never makes a definition generic.** Each one has a concrete type once its definition
has been checked.

```
fn half(x) { x / 2.0 }    // (Float) => Float
fn double(x) { x * 2 }    // (Int) => Int
fn add(x, y) { x + y }    // (a, a) => a where Numeric(a)

half :: (Float) => Float
fn half(x) { x / 2 }      // the signature makes 2 a Float
```

Giving `double` the signature `(a) => a where Numeric(a)` is an error, because `2` needs one
specific type. Likewise, `fn two() { 2 }` returns `Int` unless a signature says `Float`.

Within a definition, a later use can decide an earlier literal's type:

```
let h = 1 / 2    // 0 if nothing else decides the type
x * h            // if x : Float, h is a Float and is 0.5
```

This is the main cost compared with having the spelling alone decide the type.

An integer literal is range-checked against its final type. As an `Int` it must fit in 64 bits;
the check runs after a leading `-` is folded in, so the minimum value can be written. As a
`Float` it must be exactly representable, otherwise it is a compile error.

### Generic literals: `2n` (later phase)

Plain literals stay as above, because otherwise `fn ratio() { 7 / 2 }` would be generic and mean
3 or 3.5 depending on its caller. A definition can opt in with the `n` ("numeric") suffix:

```
fn double(x) { x * 2 }     // (Int) => Int
fn double(x) { x * 2n }    // (a) => a where Numeric(a)
fn sum(xs) {               // (List(a)) => a where Numeric(a)
    match xs {
        nil -> 0n
        cons(x, rest) -> x + sum(rest)
    }
}
```

- `2n : a where Numeric(a)`. Its surroundings can still make it an `Int` or a `Float`, and it
  can be quantified. If it is undecided and not part of the scheme, it becomes `Int`.
- Only whole numbers take the suffix. It must be within ±2^53, so both types hold it exactly.
- It is allowed only in expressions at first, not in patterns.
- A plain literal sharing its type still forces a concrete one. Without a signature,
  `x * 2n + 1` is `Int` only. With a generic signature it is an error, which should suggest `1n`.
- The suffix means something else in JavaScript (`bigint`), including in the evaluator's source.

Until this phase, `2n` is not accepted. Nothing earlier depends on it, and adding it does not
change what plain literals mean.

### Overloaded operators

Add two predicates beside `Comparable`, `Copyable`, `Droppable` and `Display`:

| Predicate | Satisfied by | Used by |
| --- | --- | --- |
| `Numeric` | `Int`, `Float` | `+ - * / %`, negation |
| `Ordered` | `Int`, `Float`, `Char` | `< > <= >=` |

```
+ : (a, a) => a      where Numeric(a)
< : (a, a) => Bool   where Ordered(a)
```

- Both operands have one type, so `1 + 2.0` is a type error.
- `fn add(x, y) { x + y }` is inferred as `(a, a) => a where Numeric(a)`. Specialization then
  produces separate `Int` and `Float` instances, so compiled code has no runtime dispatch.
- Written signatures need no new syntax. The existing `finishBounds` step exports bounds that the
  body needs onto the declared type parameters.
- `==` and `!=` stay `Comparable`.
- `String` is not `Ordered` for now.

This reuses the existing bound machinery (`requirements` in `src/frontend/constraints.ts`, bound checks in
`src/specialize/specialize.ts` and `src/typed-ir/verify-ir.ts`). We don't need user-defined type classes or separate
`+.` operators.

### Defaulting

Integer literals and constrained variables need the same step: choose `Int` for a type that
nothing else has decided, before elaboration is finished.

- Give each integer literal, including a pattern, a type variable with a `Numeric` bound, and
  record it.
- **Without a signature,** default undecided literal variables to `Int` before generalization, so
  they are never quantified.
- **With a signature,** wait until the inferred type has been unified with the declared one.
  Defaulting earlier would reject `half` above. Resolve each literal's variable through
  `bodyVariables`. A concrete numeric type is accepted, a declared type parameter is an error,
  and a still-undecided variable becomes `Int`. All of this happens before `finishBounds` and
  `builder.finish`.
- **Other constrained variables** can be missing from the scheme, for example inside a closure
  that is never called. Specialization currently defaults these to unit, which would not satisfy
  `Numeric`. Default a leftover `Numeric` or `Ordered` variable to `Int` too. Add a test for
  this first.

Errors should describe the literal. For example, using `2` as a `String` should report a type
mismatch, not an unsatisfied `Numeric` bound.

From reading `infer` in `src/frontend/infer.ts`, this order should work: elaboration is built after the
signature is applied. Nothing has been prototyped, so test the signature case early.

**Negation:** `-x` currently becomes `(-1) * x` (`negate` in `src/frontend/laminar-helpers.ts`). Because a
literal never makes a definition generic, `fn flip(x) { -x }` would infer `(Int) => Int`. Add a
`neg` native with type `(a) => a where Numeric(a)`. Negated literals still fold directly, and
`-0.0` must remain negative zero, as must `-0` when it becomes a `Float`.

### `Int` semantics

| Operation | Behaviour |
| --- | --- |
| `+ - *`, `neg` | wrap (two's complement) |
| `/` | truncates toward zero |
| `%` | takes the sign of the dividend |
| `/ 0`, `% 0` | trap |
| `minInt / -1` | wraps to `minInt`; `%` gives `0` |

`Float` behaviour is unchanged, including `%` as `fmod`.

Wrapping is recommended over trapping on overflow. It keeps `+ - *` free of traps, which the
backends assume for infix natives, and it costs nothing at run time. The downside is that
overflow bugs are silent.

### Conversions

All conversions are explicit natives.

| Native | Type | Traps on |
| --- | --- | --- |
| `toFloat` | `Int => Float` | never (rounds to nearest above 2^53) |
| `trunc`, `floor`, `ceil`, `round` | `Float => Int` | NaN, infinity, out of range |
| `charCode` | `Char => Int` | never |
| `charFromCode` | `Int => Char` | surrogates, values outside Unicode |

`round` changes its type but keeps its current rule for halves (toward +infinity).

### Existing natives

- These use `Int`: vector indexes and `length`, `array` length, `random`, `sleep`, `waitKey`'s
  timeout, `writeFile` bytes, network ports and handles, and `heapsize`. The "is it a whole
  number" runtime checks go away; range checks stay.
- `charList` returns `List<Char>`.
- `getInput`, `recv` and `waitKey` still return `String`.
- `Display` includes `Int`, `Float` and `Char`. `Float` formatting is unchanged, so `${2.0}`
  still prints `2`.

## Implementation notes

**Scalar lists.** `['Number', 'Bool', 'String']` and checks for the `f64` kind are repeated in
`constraints.ts`, `infer.ts`, `layouts.ts`, `concrete-layouts.ts`, `layout-definitions.ts`,
`verify-concrete.ts`, `verify-representations.ts`, `backend/type-names.ts`, `backend/names.ts`
and the backends. Put them in one table first. `Chan` is currently laid out as `f64` and becomes
`i64`.

**Typed IR literals.** `Int` and `Float` literals must stay distinct after JSON serialization,
and an `Int` can exceed JavaScript's safe integer range. Encode it as `{ int: "123" }` and keep
the existing `Float` encoding. The AST must keep an integer literal's digits and sign, because the
grammar now converts them with `+text` and the type isn't known yet. Lowering picks the encoding
from the literal's final type, so the evaluator and backends never see an undecided one. This
affects `typed-ir.ts`, `verify-ir.ts`, `print-concrete.ts` and `value-passing/ir-parser.ts` if it
is still in use.

**Reference evaluator.** It can run generic IR, so an operator can't always get its operand type
from the IR. Represent `Int` as `bigint`, `Float` as `number` and `Char` as a tagged value that
is distinct from a one-character string. Operators then dispatch on the value. Apply
`BigInt.asIntN(64, …)` after `Int` arithmetic. Update `equal`, interpolation, `displayValue`,
native argument checks and test expectations.

**Backends.**

- C: signed overflow is undefined behaviour. Do wrapping operations through `uint64_t`; don't
  depend on `-fwrapv`.
- C and Go: `Int` `/` and `%` need checked helpers. Remove them from the infix path for `Int`.
  Optimization must not drop or reorder one that can trap.
- Constant folding (`backend/imperative/locals.ts`) uses JavaScript numbers. It must fold `Int`
  with wrapping `bigint` and leave trapping operations unfolded.
- Go: constant expressions that overflow or divide by zero don't compile. Check that emitted
  literals are typed and placed so Go doesn't evaluate such expressions as constants.
- Zig: use wrapping operators (`+%`) and checked division. Keep its current feature subset.
- Host ABI: `Int` is `int64_t`, `Char` is `uint32_t`. Check how Emscripten library callers see
  64-bit integers (`BigInt`).

**Char lexing.** Both `src/lexer.ts` and `parser-generator/lexer.ts` allow `'` anywhere in an
identifier. Today `'a'` lexes as an identifier and `'('` fails with "unclosed )". Require
identifiers to start with another character (`x'` remains valid), then read character literals,
including escapes. A literal must contain exactly one scalar value. Update the grammar,
`display.ts` and the printers, then regenerate the parser.

## Phases

Land the current structural union work first. It has uncommitted changes in many of the same
files.

1. **Centralize scalars.** Add the shared table. No behaviour changes.
2. **Rename `Number` to `Float`.** Remove the `Int` alias. Mostly mechanical changes to source
   and tests.
3. **`Int` in the front end and evaluator.** Add flexible literals and IR encoding, `Numeric`,
   `Ordered`, defaulting, `neg`, conversions and new native signatures.
4. **`Int` in the backends.** C and Go, then Zig. Include layouts, helpers, folding and the host
   ABI.
5. **`Char`.** Add lexing, the type, patterns, `Display`, conversions and the new `charList`,
   through the evaluator and backends.
6. **Cleanup.** Migrate `examples/*.lm` and `web/examples.ts`, regenerate the `.lm.c` and
   `.lm.go` files, and update `backend-contract.md` and `type-inference.md`.
7. **Later: generic literals (`2n`).** This can wait until generic code needs its own numbers.
   - Grammar and AST: accept the suffix and mark the literal. `2n` already lexes as one token.
   - Inference: give it a `Numeric` bound without the early defaulting that plain literals get.
   - Typed IR and verifier: allow a numeric literal whose type is a bounded type parameter.
   - Specialization: choose the `Int` or `Float` encoding after substituting the type.
   - Reference evaluator: this is the main work. It runs generic IR and currently drops type
     arguments when it looks up a definition. Function values and closures need to carry them,
     so that a literal such as `fn zero() { 0n }` gets the right runtime value.
   - Library exports: a newly generic definition needs type arguments or a signature that fixes
     its type, as other generic exports do.

Phases 3 and 4 belong on one branch. When integer literals become `Int`, most backend execution
tests will fail until phase 4 is done. Migrate each test program in the phase that breaks it.
Run only the targeted tests for each change.

### Tests

- Type errors for `1 + 2.0`, `Float` indexes, `Numeric(String)` and `Ordered(Bool)`.
- A generic function used at both `Int` and `Float`, with and without a written signature.
- Literals decided by an operand, a signature, a pattern, a later use and defaulting.
- A literal under a signature with a type parameter is rejected.
- Literal range checks for both types, including `minInt`, `-0` as a `Float`, and an integer
  that a `Float` can't hold exactly.
- The never-called constrained closure.
- Differential tests across the evaluator, C and Go: overflow, negative division and remainder,
  division by zero, `minInt / -1`, integers above 2^53, conversion traps, `-0.0`, NaN, and
  non-ASCII characters.
- Constant and runtime versions of the arithmetic cases, to cover folding.

For `2n`, in its own phase:

- `double` and `sum` used at both types, in the evaluator and compiled backends.
- A returned literal with no operand to take a type from, including through a closure, a
  function value and nested generic calls.
- Mixing it with a plain literal, with and without a generic signature.
- The ±2^53 limit, rejection of `2.5n` and of patterns, and defaulting.

### Migration notes

- `mandelbrot.lm` mixes pixel counts with coordinates, so it still needs `toFloat` calls for
  values such as `n`, `x`, `y` and `width()`. Literals next to `Float` values need no change.
- `guess-my-number.lm` uses `Float.round((max + guess) / 2)`. With `Int`, `/` truncates. Either use
  `(max + guess) / 2` and accept the different guesses, or convert to `Float` before rounding.
  The server examples' Mandelbrot code also needs checking.

## Questions to confirm

1. **Overflow:** wrap or trap? (Recommended: wrap.)
2. **Sized types:** leave them out for now? (Recommended: yes.)

## Status

Done as planned, with wrapping `Int` overflow and no sized types. Differences and findings:

- **Lexing:** only `parser-generator/lexer.ts` reads `Char` literals. `src/lexer.ts` also reads
  the `.cst` grammar files, whose actions quote strings with `'`.
- **Defaulting:** the order described above works, including `half` under a signature.
- **`toFloat` in Go** is a function call. `float64(int64(0))` is a Go constant, so dividing by it
  did not compile.
- **Compiled `charList`** reads each byte that begins no well-formed UTF-8 sequence as U+FFFD, in
  both C and Go.
- **Zig** compiles `Int` arithmetic and negation, within its existing subset. It rejects `Char`.
- **Float code needs a point somewhere.** In the Mandelbrot examples, `escape` used only `2` and
  `4` as constants, so it was inferred as `Int` code and its callers failed to check.

- **Literals are refused where they meet a non-number.** Checking them only after the definition
  was inferred reported mismatches at the literal, and replaced errors such as `branch-state` and
  `unrestored-lens-on-throw` with a plain `type-mismatch`. Unification now treats a literal that
  meets anything but a number as an `Int`, and so do the checks that ask what shape a type has.
  Only the choice between `Int` and `Float` and the range check still wait.

Left to do:

- Negative number patterns were never in the grammar, so the least `Int` cannot be matched.
