# Plan: better parse and type errors

Status: implemented (2026-11-29). Each phase notes where it differs from the text. The [decisions](#decisions) are
accepted.

## What we are building

Today, a missing `=` on line 3 reports this:

```
a.lm:1:1: parse error [syntax]: Unrecognized top-level item
```

It should report something like this:

```
parse error [syntax]: expected `=` after the pattern of this `let`
  --> a.lm:3:11
   |
 3 |     let b 2
   |           ^ expected `=`
```

And a type error should say what was expected, what was found, and why:

```
type error [type-mismatch]: the right side of `+` must be a Number, but this is a String
  --> a.lm:3:9
   |
 2 |     let a = 1
   |             - `a` is a Number because of this
 3 |     a + "two"
   |         ^^^^^ String
```

- Every error has a position, covers a range of source, and shows that source.
- A mistake never makes the compiler appear to hang.
- One run reports the errors of every independent top-level item.
- Error codes stay as they are. Message text changes.

## Where we started

These come from running `laminar check` on small broken programs.

### Parsing

| Mistake | Today's output (file name omitted) |
| --- | --- |
| Missing `}` | `parse error [lex]: unclosed }`, with no position |
| Extra `}` | `parse error [lex]: cannot read until closer undefined at {"line":0,"char":13}` |
| `(x]` | `parse error [lex]: cannot read until closer ) at {"line":0,"char":12}` |
| Unterminated string | `parse error [lex]: unterminated string`, with no position |
| `let b 2` | `1:1: parse error [syntax]: Unrecognized top-level item` |
| `if x then 2` | ``` `if` with `then` needs `else` ```, with no position, stage or code |
| `A => 1` in a `match` | `Expected an operator`, with no position, stage or code |
| `f(a b)` | `Expected an operator`, with no position, stage or code |

**A broken item takes exponentially longer to reject.** These are nested `match` blocks, with one
missing `=` at the bottom:

| Depth | Valid | Broken |
| --- | --- | --- |
| 1 | 1 ms | 10 ms |
| 2 | 1 ms | 52 ms |
| 3 | 2 ms | 313 ms |
| 4 | 2 ms | 2,761 ms |

Each level costs about 6 to 9 times more, so depth 6 would take minutes. Phase 2 fixed this:
the matcher ([grammar-lexer.ts](../../parser-generator/grammar-lexer.ts)) did not remember which
rules had already failed at a node. It also spent most of its time on valid programs building
debug paths.

Other causes:

- The lexer ([lexer.ts](../../parser-generator/lexer.ts)) throws a plain `Error` in most cases.
  Where it has a position, it prints it as 0-based JSON.
- Grammar actions and [laminar-helpers.ts](../../src/frontend/laminar-helpers.ts) throw a plain `Error`.
  It escapes `analyze`, so it has no position. It can also fire while the matcher is only
  trying an alternative, which stops it from trying the others.
- The matcher builds a tree of failures with positions, and
  [frontend.ts](../../src/frontend.ts) discards it. `findDeepest` in
  [debugFailures.ts](../../parser-generator/debugFailures.ts) finds the right line for `let b 2`,
  but its reason is ``regex failed to match /^[A-Z]/ vs let``.

### Type checking

The checker does better: every `TypeDiagnostic` has a code, and some messages are already good
(`Did you mean Square rather than Sqare?`). The problems:

- **Wrong positions.** An unbound name inside a function is reported at the start of the
  function, because the capture loop in [infer.ts](../../src/frontend/infer.ts) calls `lookup` with the
  function's position. A body that disagrees with its signature is reported at the signature,
  as `Cannot unify Number with String`.
- **No direction.** `Cannot unify A with B` does not say which was expected, what asked for it,
  or where the other type came from.
- **No path.** A mismatch deep in a record or function type reports only the two leaf types.
- **Misleading variables.** `printed` names the variables of each type separately. In
  `Cannot unify [Circle(a), Square(a)] with [Sqare(Number), ...a]`, the same `a` can stand for
  different variables.
- **One error.** `analyze` throws on the first.
- **One position.** `CompileError` has a line and column, with no end and no second location.
  The CLI prints one line, and the [playground](../../web/useProgram.ts) prints only the message.

## Design

### One diagnostic

The lexer, parser and checker all report the same shape:

```ts
type Span = { start: number; end: number };
type Diagnostic = {
    stage: CompileStage;
    code: string;
    message: string;
    primary?: { span: Span; label?: string };
    related: { span: Span; label: string }[];
    help: string[];
};
```

One renderer turns it into text. It must run in a browser, so the CLI, the test runner and the
playground can share it. The one-line `file:line:column: ...` form stays the first line of
`--error-format short`, for tools.

`CompileError` keeps `stage`, `code`, `message` and `location`, and gains `diagnostics`.

### Parsing: keep the grammar, and teach it to fail

We keep the generated grammar. As built:

1. **The matcher remembers failures** by rule and node, so that a rule fails once at each place.
2. **A failed item is narrowed down.** It is parsed a second time, noting what each rule took
   and refused. The part to explain is the smallest one that nothing took, first in the source.
   The token tree makes this reliable. (The first design tracked the furthest failure, which
   often belonged to an alternative that was never going to match.)
3. **Common mistakes are recognized from the shape of that part**, in
   [syntax-errors.ts](../../src/frontend/syntax-errors.ts). This does not add alternatives to the
   grammar, so it cannot change what is accepted. Otherwise the message says what the part was
   meant to be, from the rules tried on it.
4. **An action that refuses what it matched** fails that alternative, and what it said is used
   when its part is the one explained.

The common mistakes:

| Written | Report |
| --- | --- |
| `let b 2` | expected `=` |
| `A => 1`, or `A 1`, in a `match` or `catch` | arms use `->` |
| `(Int) -> String` in a type | function types use `=>` |
| `if c then x` | add `else`, or use a `{...}` block |
| `f(a b)`, or two expressions in a row | add `,` or an operator |
| `1 + + 2`, `a +` | an operand is missing |
| `const x = 1`, `var`, `function`, `return` | the Laminar form |

Any run of symbols used to be accepted as an infix operator, so `if x = 1 { 2 }` parsed. Only
the operators the language defines are accepted now.

### Lexing: delimiters

All lexer failures become diagnostics with spans:

- An unclosed delimiter points at the **opener**. Where indentation suggests which line should
  have closed it, a second label says so.
- A mismatched or extra closer points at it, and at the open delimiter if there is one.
- An unterminated string points at its opening quote.

### Spans

Lexer nodes get an `end`. The AST keeps `loc` as it is and gains `end`, which the matcher sets
on each value an action returns, so most of the grammar does not change. For a `rest` match, it
is the end of the last child used.

Positions must be real. `loc: 0` and `?? 0` fallbacks become optional, so that a missing
position shows as missing and not as line 1.

### Type mismatches

- **Say why.** A call to `unify` that a user can cause passes a reason: argument `n` of `f`, a
  branch of an `if`, an operand, a `match` arm, a field update, an annotation, a signature.
  The reason says which side was expected and carries the related span. About 40 calls in
  `infer.ts` need to be looked at. Calls inside the solver pass the reason on.
- **Say where.** While `unify` descends, it records the path, so a message can say
  ``in field `person.age` `` or `in the result of parameter 1`. Print the whole types, then the
  part that differs.
- **Share names.** One naming table covers every type printed in one diagnostic.
- **Remember origins.** The solver stores the span that bound each variable. This gives the
  "`a` is a Number because of this" label. Show it only where it differs from the primary span.

### Names and other codes

- `unbound-name`, `unknown-type`, `unknown-field` and `unknown-constructor` suggest a similar
  name with [similar-name.ts](../../src/frontend/similar-name.ts).
- There are about 90 codes. Review each one for a plain message, the right span, and a `help`
  line where the fix is known. Start with moves, lenses, throws and dependencies, which are the
  least familiar. Where a message names two events, such as `use-after-move`, label both.
- `internal` says that this is a compiler bug, and keeps the stack for a debug flag.

### Several errors

Recovery happens between top-level items, never inside one.

- A syntax error skips its item. A lexer error still stops the run, since nothing after it can
  be trusted.
- When a definition fails and has a complete signature, publish the signature, so that its
  callers are still checked.
- Otherwise mark its name as failed. An item that uses it is skipped without a message.
- A failed type declaration does the same for the names it declares.
- A failed item must leave nothing behind in the shared checker, such as partial substitutions
  or published names. Check each item on a fork, or roll back.
- Print at most 20 errors, in source order.

Tests and backends run only when there are no errors. `rejects` blocks behave as they do now.

## Phases

Each phase lands by itself. Run only the tests that the phase affects.

### 1. Error corpus

Add `test/diagnostics/`, with one broken program per mistake and a snapshot of its full output.
Start with every row above. Later phases are reviewed mostly as changes to these snapshots.

**Done when:** the corpus records today's output.

### 2. Stop the hang

Remember results. (The two copies of the matcher were merged before this plan was started.)

**Done when:** a broken program at depth 8 is rejected in under 100 ms, valid programs parse to
the same ASTs, and parsing the examples is no slower.

### 3. One diagnostic, everywhere

Add `Diagnostic` and the renderer. Add `end` to nodes and the AST. Convert every lexer,
grammar-action and helper `throw`. Fix the two wrong positions. Use the renderer in the CLI, the
test runner and the playground.

**Done when:** every corpus entry shows a code and underlined source in the right place, and no
user mistake reaches the CLI as a plain `Error`.

### 4. Delimiters and syntax messages

Add the lexer's delimiter errors, narrowing a failed item down, and the common mistakes. Also take each example and delete or swap one token at a time.

**Done when:** each corpus entry names the mistake, and for the generated mutations the reported
line, or the line of a second label, is within one line of the change in at least 90% of
rejected files. (As built: 94%.) No message contains a
regex or a grammar rule name.

### 5. Explain mismatches

Add reasons, paths, shared variable names and origins.

**Done when:** no message begins with `Cannot unify`, and each mismatch in the corpus says what
was expected and why.

As built, [mismatch.ts](../../src/frontend/mismatch.ts) words a mismatch from the reason its
call site gives. A few paths that no corpus program reaches still say only which two types
differ. Origins are shown for a name used as an operand or as the first branch.

### 6. Review the other codes

Add suggestions, second labels and help, in groups by area. Each reachable code gets a corpus
entry.

**Done when:** a test fails if a code has no corpus entry and is not listed as unreachable from
source.

As built, each code has a program in `test/diagnostics/codes/`, most of them taken from the
existing tests. The [coverage test](../../test/diagnostics-coverage.test.ts) lists the codes with
none. Some of those are "no program found", which is weaker than unreachable. Messages that
were already clear keep their wording.

### 7. Several errors

Add recovery between items.

**Done when:** a file with three independent mistakes reports three errors, and one broken
definition with ten callers reports one.

As built, [recovery.ts](../../src/frontend/recovery.ts) does this. No fork or rollback was
needed, since a check publishes nothing unless it succeeds. A signature is kept by checking the
function with a body that only calls `panic`. A lexer error still stops the run.

Phases 5 to 7 need only phase 3, so they can come before phase 4.

## Compatibility

- Codes do not change, so `rejects "code"` blocks keep passing.
- A `rejects` block that also gives message text may need new text, and so will tests that
  compare messages. Update them in the phase that changes the message.
- [One kind of union](one-kind-of-union-plan.md) changes union messages and removes some
  declared-union errors. If it is going ahead soon, do it before phase 6, so that union codes
  are reviewed once. Phases 1 to 4 do not depend on it.

## Not in this plan

- An editor service (LSP), or types on hover.
- Recovery inside an item, or checking a partial AST.
- Warnings.
- New wording for backend errors, beyond using the shared renderer.

## Decisions

1. **Keep the grammar, or write a recursive-descent parser?** Keep it. The hang and the missing
   positions are faults in the matcher and its callers, and a rewrite would put the whole syntax
   at risk. Phase 4 met the mutation target without a rewrite.
2. **Keep the token tree?** Yes. It makes delimiter matching independent of the grammar, which
   helps recovery between items.
3. **Multi-line output by default?** Yes, with `--error-format short` for the one-line form.
4. **Color?** Only when stderr is a terminal and `NO_COLOR` is unset.
5. **Recover inside an item?** No. It needs error types throughout the checker, and tends to
   produce misleading follow-on errors.
