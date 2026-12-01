# Plan: test primitives

Status: implemented, with the decisions at the end as recommended. [As built](#as-built) lists
where it differs from the text below, which is kept as the plan was written.

## What we are building

```
fn inc(~c) { c := c + 1 }

test "inc adds one" {
    let x = 1
    inc(~x)
    assertEqual(x, 2)
}

test "the logger can be replaced" {
    inject log = fn (m) { assertEqual(m, "get a") }
    fetch("a")
}

rejects "unrestored-lens-on-throw" {
    fn bad(n) { if n == 0 then throw Zero else 1 }
    fn update(~x) { x := bad(x) }
}
```

- `test "name" { body }` is a top-level item that `laminar test` runs.
- `assert`, `assertEqual` and `panic` end the test when they fail.
- `rejects "code" { items }` passes when the checker refuses the items with that code.

`rejects` needs very little special machinery. The checker already works one top-level item at a
time, and a failed item publishes nothing. The TypeScript tests do the same thing by hand today
(`code()` in `test/throws.test.ts`).

## Findings that shape the design

Checked by running small programs on the reference evaluator.

1. **An assertion that throws cannot carry the values.** With
   `fn check(a, b) { if !a == !b then () else throw NotEqual(a, b) }`, calling `check(1, 2)` and
   `check("a", "a")` in one block is `type-mismatch`, because a label has one payload type in a row.
2. **It cannot carry them as strings either.** `throw NotEqual("${a}", "${b}")` accepts both calls,
   but interpolation takes only strings, numbers, booleans and tuples of these. Comparing two lists
   or two records is `not-displayable`.
3. **It cannot be called where tests need it.** A call that can throw is rejected while a lens is
   empty (`unrestored-lens-on-throw`) or a linear value is live (`linear-live-at-throw`). An
   assertion inside a function that holds a resource would not check.
4. **A helper written in Laminar also depends on the mode.** The pure-mode helper above, using
   `!a`, is `plain-lens` in dual mode.
5. **`test "name" { }` is free syntax.** It already lexes. Only the grammar rejects it. A call such
   as `test("x")` lexes differently, so `test` and `rejects` need not become reserved words.
6. **Top-level expressions are not a way to write tests.** The reference evaluator runs all of
   them. A native build of a file with two printed only the second one's output.

## Assertions

Failure **traps**, like an unmatched case or a bad index. It does not throw.

| Native | Source type | Fails when |
| --- | --- | --- |
| `panic(message)` | `(String) => a` | always |
| `assert(condition)` | `(Bool) => ()` | the condition is false |
| `assertEqual(actual, expected)` | `(a, a) => ()`, `a` comparable | `actual != expected` |

- A trap adds nothing to a throws row, so findings 1 and 3 do not arise.
- `assertEqual` treats its operands exactly as `==` does in each mode, including its bounds. It
  works on whatever `==` works on.
- They are runtime imports, not Laminar functions. That lets a backend print values of any
  comparable type (findings 2 and 4), and lets the failure point at the caller's line.
- A trap runs no cleanups and cannot be caught. A test run must therefore be isolated from the
  others (see [Running](#running)).
- A failure of `assertEqual` shows both values in source syntax: `NotFound(23)`, `{x: 1}`.
- `assert` takes no message, since there are no optional arguments. Use
  `if ok then () else panic("why")`.
- It is `panic` and not `fail` because the existing test programs define functions named `fail`. A
  user definition with a native's name is `duplicate-definition`. I found no `.lm` or test
  definition of the three names above.

Expecting a thrown error needs no new primitive:

```
test "rejects an empty string" {
    try {
        let _ = number("")
        panic("expected Empty")
    } catch {
        Empty -> ()
    }
}
```

An `assertThrows` could not name the expected label without new syntax, so I would not add one.

## `test`

- The name is a string literal with no interpolation. Names must be unique in a file
  (`duplicate-test`).
- The body is checked like a top-level expression. It sees the definitions above it, must need
  nothing, must catch what it throws, and has type `()`.
- A test defines no name, so nothing can refer to it.
- `check` type checks test bodies. `run` and `emit` check them too, then leave them out of the
  program. In particular, a test is never picked as the entry, which today is the last top-level
  expression.
- There is no `it`. One spelling is enough.

### `describe`

I would leave it out of the first version. It earns its place when it can hold shared helpers,
and that means nested scopes for definitions, which the checker does not have. Until then, write
the area in the name (`"inc: adds one"`) and select tests with `--filter`. If grouping is still
wanted, a `describe` that holds only `test` and `rejects` items and prefixes their names is a
grammar change and a loop.

There is also no module system, so a test must be in the same file as the code it tests.

## `rejects`

```
rejects "linear-unconsumed" {
    type linear Conn { Conn(Number) }
    fn leak() {
        let mut c = Conn(1)
        ()
    }
}
```

(This one is for a dual-mode file.)

- The block holds ordinary top-level items: types, signatures, functions and expressions.
- The block sees every definition above it. Nothing it declares is visible outside it. This works
  by checking it against a copy of the checker (`Checker.fork()`).
  *Since [mutual recursion](../type-inference.md#mutual-recursion), a block also sees later
  definitions, and the rule below is about the group holding the last item.*
- **Every item but the last must check. The last must fail with the stated code.** A signature
  counts as one item with its function. This pins down where the error is. Without it, a typo in
  the setup that happens to raise the expected code would pass.
- Only a `TypeDiagnostic` counts. An `internal` error, or any other exception, is reported as
  itself and never satisfies a `rejects`.
- A failure says which case happened: the block was accepted, an earlier item failed, or the last
  item failed with another code. It prints the actual code, message and position.
- The code identifies the block in test output, along with its line.
- An optional second string, `rejects "type-mismatch" "Number with String" { ... }`, requires
  that text in the message. Several codes cover more than one mistake.

What it cannot express:

- **Syntax errors.** The block must parse, since it is part of the file.
- **Backend errors.** It stops after type checking.
- **Errors that need the whole file**, such as `mode-mismatch`. The block has the file's mode.

A comment convention such as `// expect-error: code` on any item would avoid new syntax. I
prefer the block: the checker never sees comments, and a block says where the setup ends.

`laminar check` parses `rejects` blocks but does not evaluate them. A program should not stop
compiling because an expected error went away. `laminar test` reports it.

## Running

```
laminar test <file> [--filter <text>] [--mode pure|dual]
```

1. Check the file. An ordinary type error stops the run.
2. Evaluate each `rejects` block.
3. For each test, build a program from the definitions and that one test, leaving out all other
   top-level expressions, and run it in a fresh reference evaluator. A trap then ends only that
   test, and no state or step budget is shared.
4. Print each failure with its name, `file:line:column` and message, then the totals. Exit with 1
   if anything failed.

A test passes when it finishes without a trap. A deadlock and the evaluator's step limit are
traps. Input reads see end of input. Output is held back and shown only for a failing test.
`LAMINAR_SEED` fixes `random`.

## Implementation

Each phase is usable by itself.

1. **`test` and the runner.** Add the item to `src/frontend/ast.ts` and `src/frontend/laminar.cst`, and regenerate
   with `pnpm laminar-parser`. Every loop over `FileItem` must handle it: `checkSource` in
   `src/frontend.ts`, `checkItems` in `src/frontend/check.ts`, and the test helpers that parse items.
   `checkSource` keeps its result type and leaves tests out; a new `checkTests` returns the
   program, the test units and their names. Add `test` to `cli/laminar.ts`. Add `panic` as a
   runtime import for the reference backend.
2. **`assert` and `assertEqual`**, on the reference backend. This needs a printer for runtime
   values and the call's origin on the trap. Give `assertEqual` the bounds `==` gets in
   `src/frontend/builtins.ts`.
3. **`rejects`.** Add `Checker.fork()` and the grammar rule. This is independent of phase 2.
4. **Compiled backends.** First the three natives in C and Go, so that ordinary programs can use
   them. A trap there must write its message to stderr. `assertEqual` can reuse the per-type
   printers behind the printed entry result; whether they cover every comparable type is
   unchecked. Then `laminar test --target native|go`, with one build per file and the test chosen
   by an argument, so that each test still gets its own process.

Tests for the work itself, run one file at a time:

- A test that passes, one that fails, and a failure that does not stop the next test.
- `assertEqual` on numbers, strings, tuples, records, lists, vectors and unions, in both modes.
- `assertEqual` on a function is `not-comparable`.
- An assertion while a lens is empty and while a linear value is live is accepted.
- `run` and `emit` give the same output for a file with and without its tests.
- For `rejects`: accepted block, wrong code, early failure, wrong message, and a definition that
  must not leak.

## Decisions to make

| Question | Recommendation |
| --- | --- |
| Trap or throw on failure? | Trap. Findings 1 to 3 rule out throwing for now. |
| `describe` now? | No. |
| Message substring in `rejects`? | Yes, optional. |
| May a test body throw without catching it? | Not at first. It would be convenient, but the runner needs a way to show an error value of any type. Revisit after the phase 2 printer. |
| Keep `panic` in ordinary programs? | Yes. It is useful outside tests, and `assert` is too. |
| Compiled test runs? | Last. The corpus already compares backends from TypeScript. |

## Later

- `assertEqual` for floating-point numbers with a tolerance. `NaN` is unequal to itself.
- Testing that something traps.
- `test` blocks in the web playground and highlighting in `zed/tree-sitter-laminar`.
- Test files separate from the code, once there are modules.

## As built

All four phases are in. The tests are `test/testing.test.ts` and `test/testing-execution.test.ts`;
`LAMINAR_EXEC=1` runs the second one's compiled cases.

```
laminar test <file> [--target reference|native|go] [--filter <text>] [--mode pure|dual]
                    [--optimize] [--sanitize]
```

- **Compiled traps do not show values.** Specialization turns records into positions, so the
  field names are gone by the time C or Go is written, and the printers behind the entry result
  write the result protocol to stdout. A compiled program says `assertEqual failed` and nothing
  more. It writes `laminar trap [code]: message` to stderr, after flushing stdout.
- **`laminar test` gets the values and the line from the reference evaluator.** A test that fails
  compiled runs there too. If it fails there with the same code, the report is the
  reference's. Only the codes are compared, so the values shown are the reference's even if
  the compiled run compared others. If the reference passes the test or fails differently, the
  report says so, since that is a difference between backends. A program run with
  `laminar run` has no such second run.
- **Each test is a build of its own,** not one build per file with a selector. This uses the
  compiler as it is, with no made-up entry, and something a target lacks, such as `spawn` on
  native, fails only the tests that use it. It costs one compiler run per test.
- A compiled test is stopped after 10 seconds (`timeout`). wasm32 is not a test target.
- `Checker.fork()` came with `test`, not with `rejects`: each test is checked on a copy too, so
  a program is the same with and without its tests.
- A test body is checked as `let () = body`, so a body of another type is `type-mismatch`.
- `test` and `rejects` are in a grammar rule of their own, `TopItem`. `FileItem` is unchanged.
- The reference evaluator stores lists and tuples alike. It now marks lists, so that a failed
  `assertEqual` can write `[1, 2]` and `(1, 2)` apart, even inside a generic function.
- A branch that panics must still consume the linear values its other branches consume. The
  checker does not treat `panic` as never returning.

