# Line breaks around binary operators

Status: done. binary expressions continue across line breaks next to operators in the strict parser, tree-sitter scanner and formatter; blank lines/comments do not end a continuation, and a line-leading `-`/`not` remains a statement. From the [go-chat README](../../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar)
(item 9); listed as follow-up work at the end of the
[standard-library plan](../standard-library-from-go-chat.md).

## Problem

A binary expression cannot break across lines, either after an operator or before one. In a block,
a newline is a statement separator, so `nameChars` in
[`chat.lm`](../../../examples/platforms/go-chat/apps/chat.lm) has to hold the whole character test on
one long line:

```laminar
let ok = (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || (char >= '0' && char <= '9') || char == '-' || char == '_'
```

Both of these are rejected:

```laminar
(a || b) ||
    c

a ||
    b
```

The source grammar in [`laminar.cst`](../../../src/frontend/laminar.cst) gives newline higher
precedence than space in the `statement` layout (`@layout statement = "\n" < " " < ":"`), and the
`infix_expression` / `logical_expression` rules require space gaps around an operator. The same gap
rules are regenerated into the parser, the tree-sitter grammar and the language-service view.

## Goal

Let a binary expression continue across a line break when the newline is next to a binary operator,
without changing operator precedence, associativity or the rules that separate statements in a
block.

## Design decisions to settle

- **Trailing and leading forms.** Accept both:
  - a line that ends with a binary operator continues on the next line;
  - a line that starts with an unambiguous binary operator continues the expression above it.
  Both forms are unambiguous for operators that can neither end an expression nor begin one.
- **Which operators.** Cover the binary operators in the precedence table (`||`, `&&`, `==`, `!=`,
  `<`, `>`, `<=`, `>=`, `%`, `+`, `-`, `*`, `/`). `-` and `not` are special:
  - a line ending with `-` can continue (`a -\n b`), because a trailing `-` is not a complete
    expression;
  - a line *starting* with `-` must stay a unary-negation statement (`-b`), so it is not a
    leading continuation;
  - `not` can follow a trailing `&&`/`||` (`a &&\n not b`), but is not a leading continuation
    because `not b` can be a statement of its own.
- **Blank lines and comments.** Decide whether a blank line ends the expression and whether a
  comment between the operator and the next operand is allowed. Keep the rule simple and test it.
- **Where it applies.** Braced block expressions, `if`/`else` condition chains, `match` arm bodies
  and function bodies. Parenthesized expressions already have grouping; do not make arbitrary
  newlines inside every construct meaningful unless that falls out cleanly.
- **Formatter and LSP.** The formatter should preserve a deliberate break (and ideally not rejoin
  it onto one line); tree-sitter and the incremental parser must agree with the generated parser.

## Scope

- Grammar in [`src/frontend/laminar.cst`](../../../src/frontend/laminar.cst) plus the generated
  `laminar-parser.ts` and `laminar-syntax.ts` (`bun run laminar-parser`).
- Tree-sitter grammar regeneration (`bun run tree-sitter`) and the editor/syntax-error messages.
- Checker: only syntax-level; type checking should see the same infix tree as before.
- Formatter in [`src/language-service/format.ts`](../../../src/language-service/format.ts).
- Guide and cheatsheet examples, plus parser and formatter tests.

## Done when

- `nameChars` in go-chat can be written with trailing or leading `||` line breaks and the app still
  checks with `--target go`.
- Trailing and leading forms work for every binary operator, associativity and precedence are
  unchanged, and a line-leading `-` or `not` still starts an independent statement.
- A trailing operator with no operand before the end of the block gives a clear diagnostic.
- `bun run laminar-parser`, `bun run tree-sitter`, the targeted parser/syntax/formatter tests and
  `bun run typecheck` pass.
