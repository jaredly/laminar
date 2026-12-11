# Grammar-owned colon and layout prototype

Status: experimental, opt-in. Addresses §3 of [lexer improvements](lexer-improvements.md).
The production frontend still uses the existing reader. This records the executable
experiment, not a completed frontend migration. The subsequent
[implementation plan](../plans/grammar-layouts-plan.md) retains the direct head/tail
source representation and replaces hardcoded interpretation contexts with
grammar-defined defaults, aliases and rule overrides.

## Proposal

Read lexical facts once, then interpret layout in the syntax context that requests
it. A wrapper should retain atoms and the gaps between them, rather than commit to
record or statement syntax based on the first gap. Grammar alternatives can project
the same sequence differently without lexing again.

Keep the current `Node` matcher during migration. A grammar-side adapter projects
neutral sequences into its existing list trees. This bounds the experiment to layout
interpretation and avoids replacing expression parsing or the grammar bootstrap.

Use named, fixed contexts:

| Context | Colon versus space | Newline | Result shape |
| --- | --- | --- | --- |
| Statement | Colon binds tighter | Statement boundary | Existing newline/space/colon lists |
| Value | Space binds tighter | Sequence boundary | Existing loose colon/value lists |
| Record | Space binds tighter | Field boundary | Always a comma list of fields |
| Grammar DSL | Fixed statement precedence everywhere | Rule boundary | Existing tight grammar trees |

Explicit punctuation continues across a newline, as today. Comments separate atoms;
newlines inside comments contribute layout. Leading/repeated/trailing punctuation
is retained as evidence, although this prototype does not enforce a stricter policy.
Spaces around calls and operators retain their existing significance.

The record policy deliberately experiments with accepting newline-separated fields.
It is independently selectable; this proposal does not enable that syntax globally.

## Prototype

- `parser-generator/lexer.ts`: `readSourceLayout(text, config)` builds a direct source
  tree with no list grouping or contextual precedence state machine. It reuses atom,
  comment, angle, character and string helpers. Both readers share string decoding
  and recovery code, supplying their own interpolation reader. The neutral traversal
  retains every ambiguous gap, including raw text and colon spans. Commas and
  semicolons form normal list nodes immediately, using fixed semicolon-over-comma
  precedence and the existing newline scope/continuation rules.
- `parser-generator/source-layout.ts`: `LayoutInterpreter` projects a sequence under
  `statement`, `value` or `record`. Its required wrapper-context callback represents
  the grammar's decision; there is no first-gap brace classification. Interpolations
  use value context. The same source can be projected more than once.
- `parser-generator/grammar-lexer.ts`: optional `Wrapper.listPrecedence` metadata
  supplies each projected wrapper's precedence to singleton-list coercion. It is
  carried directly on that wrapper. Existing reader trees omit the field and retain
  the historical precedence table. No matcher configuration callback or side table
  is needed.
- `parser-generator/source-layout.test.ts`: executable demonstrations and regressions.
- `parser-generator/source-layout-probe.ts`: repeatable tracked-file corpus experiment.

### Direct head/tail representation

A nonempty sequence has a head atom and a tail of gap/atom pairs. Leading and
trailing trivia are separate boundary fields. Empty contents use a distinct `empty`
case with one gap, so they cannot contain a tail without a head.

```ts
type SourceNonEmptySequence = {
    type: 'sequence';
    leading: SourceGap;
    head: SourceNode;
    tail: { gap: SourceGap; atom: SourceNode }[];
    trailing: SourceGap;
    // source span omitted
};
```

For `x: 2 + 3`, the head is `id(x)` and the tail is:

```text
[(gap(": "), id(2)), (gap(" "), op(+)), (gap(" "), id(3))]
```

An empty gap represents adjacency. Only colon, space and newline are deferred in
these sequences. Commas and semicolons are explicit `list` nodes with `children`;
they are never punctuation in a public sequence gap. List children can themselves
be sequences or fixed lists. For example, `a,b;c,d` produces a semicolon list of two
comma lists. `a,b\nc` produces a sequence whose head is a comma list and whose tail
joins `c` with a newline. An explicit separator continues across following layout,
so `a,:\nb` is a comma list whose second entry has leading `:\n` before `b`.

Fixed lists retain punctuation spans and their raw spelling, including trivia among
leading/repeated/trailing delimiters. Projection preserves the existing normalized
collapse of empty/singleton lists; the source representation retains the evidence.

A source wrapper owns its contents directly in `child`: a sequence, fixed list, or
empty case. Strings retain `list(kind: '"')` with children alternating between text
`id` nodes and nonempty interpolation contents (sequences or fixed lists). No
separate string or text node type is introduced.

There are no parallel atom/gap arrays, placeholder adjacency lists, or side tables.
The source tree survives JSON serialization and can still be projected afterward.
The explicit `SourceNode` union distinguishes neutral wrapper/string contents from
ordinary `Node` trees expected by the matcher.

For example, one neutral `x: 2 + 3` sequence projects as:

```text
statement: space(colon(x, 2), +, 3)
value:     colon(x, space(2, +, 3))
```

The documented problematic record:

```text
{x: 2 + 3
 y: 4 + 5}
```

projects in record context as a comma list containing two colon fields. Both values
are spaced expressions. The existing generated `Linear` parser accepts the projected
tree; its AST matches the comma-separated spelling after removing source positions.
Annotated functions and ordinary statement blocks retain the tested existing ASTs.
`let x: T = y` is a useful grouping example, but is not currently accepted as an
annotated let by the frontend; the prototype does not claim to add that syntax.

Canonicalizing the record sequence, including empty and singleton records, lets the
demo grammar use just one wrapper pattern:

```ts
wrapper('{', list(',', many('fields', 'Field')))
```

Its test covers `{}`, `{x: 1}`, comma-separated fields, and newline-separated fields.
This replaces the separate empty/single/multiple record shapes for that demo rule.
No production `.cst` alternatives have been removed yet.

## Compatibility experiment

Run from the worktree root:

```sh
bun parser-generator/source-layout-probe.ts
```

At the prototype base revision, the tracked corpus contains 482 `.lm` files and 7
`.cst` files. Eight `.lm` files are rejected by the existing strict reader and are
skipped. All 474 reader-accepted `.lm` files and all 7 `.cst` files also pass neutral
reading. Reconstructing sequences from their head/tail entries and checking the
raw spelling of fixed lists reproduces their exact source slices. All seven grammar DSL files have identical compact trees under a
fixed tight policy, including both IR grammars.

The probe deliberately tries two inadequate global brace choices to quantify why
wrapper kind alone cannot select the context:

| Choice for every plain brace | Same trees out of 474 `.lm` files | Retained acceptance out of 451 legacy `File` parser successes |
| --- | ---: | ---: |
| Statement | 354 | 331 |
| Record, with canonical field lists | 46 | 45 |

The remaining differences are expected migration failures, not evidence of full
compatibility. A single source file can contain records, blocks, declaration bodies
and match arms. Assigning one context to all braces cannot preserve that language.
The probe prints every differing path to support choosing the next grammar contexts.
Parser comparison uses precedence metadata stored directly on projected wrappers.

There are no tracked standalone `.ir` files in this corpus. IR coverage consists of
both `.cst` grammars and eight AST comparisons across representative expressions in
the two IR parsers, not an exhaustive emitted-IR corpus comparison.

## Validation

The focused lexer, improvements, layout, bootstrap, highlighting, parser-recovery and
doc-comment suites pass: **110 tests, 0 failures**. Targeted strict TypeScript checking
passes for both modified modules, the adapter, its tests and the corpus probe. The
whole core suite was not run for this spike.

## Migration and remaining work

1. Introduce an explicit layout context on grammar rules or alternatives, then carry
   it through recursive matching. A record rule requests record projection; a block
   rule requests statement projection. Ambiguous braces can try these alternatives
   over the same neutral input. The prototype's callback is the seam for this work,
   not a replacement for rule-directed context propagation.
2. Preserve separate grammar-DSL configuration and rerun its tree/bootstrap checks.
   Add contexts for parameter/type fields, function result annotations, match arms,
   declaration bodies and IR blocks. Do not assume value versus statement covers all
   of them.
3. Cache projections by sequence, context and grammar policy. Make speculative
   interpretation budgets explicit, preserve matcher tracing/source identity, and
   compare per-file ASTs and diagnostics before switching a frontend entry point.
4. Decide newline-record and malformed-separator policy separately. The source
   sequence retains the evidence to support either policy.
5. Extend the neutral API to tolerant reading and eventually a shared source-event
   pipeline. This prototype is strict-only; it does not replace highlighting or
   recovery. The neutral traversal and legacy structural traversal still have separate
   delimiter/gap loops; consolidating these behind a shared event pipeline is future
   work. The dedicated neutral union already removes placeholder nodes and offset-
   indexed sequence lookup.

The experiment establishes that colon/layout interpretation can leave the reader
without changing literal/delimiter recognition, and that canonical context-specific
shapes reduce grammar cases. It also establishes that a global precedence flag is
insufficient. Proceed by grammar context, keeping the existing frontend available
until corpus AST and diagnostic comparisons agree.
