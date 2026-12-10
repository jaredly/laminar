# Lexer improvements spike

## Assessment

The biggest constraint is that `lexer.ts` is already a structural parser. Before the
`.cst` grammar runs, it has committed to a hierarchy of newline, semicolon, comma,
space, colon and adjacency lists. It also guesses whether braces contain a record or
a statement block. A nicer grammar cannot recover punctuation that this step has
discarded, or freely reinterpret a tree that this step has already grouped.

I would first fix the observable correctness issues, then make the boundary between
lexical facts and syntax decisions explicit. There is useful infrastructure to keep:
delimiter trees, source spans, strict and tolerant entry points, recovery metadata,
and a lossless scanner for tooling. A wholesale parser replacement is not a
prerequisite for improvement.

This is an investigation, not an implementation plan or a proposal to change every
existing whitespace convention. Examples below were checked against the current
code. Parser acceptance means `grammar.parse('Linear', node)` unless stated otherwise.

## 1. Comments can erase significant whitespace

**Priority: fix first.** See [comment skipping](../../parser-generator/lexer.ts#L364)
and [separator reading](../../parser-generator/lexer.ts#L576).

The default comment regexes start with `\s*`. `skipComments` therefore consumes
whitespace *before* a comment, including newlines. Its boolean result only records
whether it encountered a line comment; block comments do not report consumed
newlines. These source pairs produce different top-level structures:

| Source | Result of `readLines` |
| --- | --- |
| `a\nb` | Two items, `a` and `b` |
| `a\n/* comment */b` | One adjacency list containing `a`, `b` |
| `a/* comment */\nb` | Two items, `a` and `b` |
| `a/*\n*/b` | One adjacency list containing `a`, `b` |

The second example is particularly concerning: inserting a comment after an existing
newline changes the statement boundary. Separately, `a/* comment */b` becomes two
adjacent identifiers; `stringify` emits `ab`, which reads as one identifier.

**Suggestion:** recognize comments at their actual start, and accumulate gap metadata
separately: horizontal whitespace, newline presence and comment spans. Decide
explicitly whether a newline *inside* a block comment is significant. Preserve a
newline outside the comment regardless. Define whether comments separate tokens,
and make printing retain any boundary needed to avoid merging tokens.

Also decide how comment markers interact with operator runs. `a+/*c*/b` currently
contains the operators `+/*` and `*/`, not a comment, because the greedy operator
regex consumes the comment opener. This is a language policy choice, but it needs
an explicit rule and examples; adjacency to an operator is easy to get wrong.

## 2. Separator collapsing hides malformed syntax from the grammar

**Priority: fix information loss before adding more grammar workarounds.** See
[list construction](../../parser-generator/lexer.ts#L298) and the separator loop.

The reader collects a separator level until it finds the next node. It does not
retain the individual separators or represent missing elements:

| Source spellings | Reader structure, ignoring spans |
| --- | --- |
| `[1,2]`, `[1,,2]` | The same two-element comma list inside brackets |
| `[1]`, `[1,]`, `[,1]` | The same single child inside brackets |
| `(1)`, `(1,)` | The same single child inside parentheses |

The current `Linear` grammar accepts all these examples. Ignoring trailing commas is
explicitly tested, as is ignoring commas between semicolons. Those may be deliberate
conveniences. The footgun is that leading/repeated separators get collapsed too,
and the grammar no longer has the structural evidence to distinguish those cases.
Likewise, distinguishing grouping from a singleton tuple using a trailing comma
would require a reader change, not just a grammar rule.

There is also a concrete strict/tolerant disagreement: strict `readLines('[1:]')`
accepts it as an ordinary bracket wrapper, and the `Linear` grammar accepts the
result. The strict separator loop consumes the colon, then recognizes `]` as the
closer. Tolerant reading preserves the `:]` pair long enough to report a delimiter
error. Ordinary and colon-suffixed wrappers should agree about their closers in both
modes, even if the decision is to permit a trailing colon.

**Suggestion:** preserve separator tokens and spans, or at least leading, trailing
and repeated separator metadata. Express allowed trailing separators as a grammar
policy. Share closer recognition between strict and tolerant reading; tolerance
should add recovery, not change the accepted language.

## 3. Colon precedence embeds language context in the reader

**Priority: main architectural constraint.** See
[precedence tables](../../parser-generator/lexer.ts#L462) and
[context inference](../../parser-generator/lexer.ts#L538).

The default source configuration has two precedence tables. Statement lines bind
colon more tightly than space; records and argument contexts do the reverse. Plain
braces use the gap after their first node to infer which interpretation applies.
Newlines, commas and semicolons can then change the mode. The grammar DSL has a
separate `tight` setting so that `name:Rule` continues to work.

That solves real current syntax needs: `let x: T = y` groups `x: T`, while
`{x: 2 + 3}` keeps the entire expression as the field value. But grammar authors
have to understand this state machine before they can predict what a rule receives.

A checked example illustrates the interaction:

```text
{x: 2 + 3
 y: 4 + 5}
```

The first field has a colon list whose value is the spaced expression. After the
newline, the second line instead becomes a space list starting with `y: 4`, followed
by `+` and `5`. The current grammar rejects the result. Adding a comma before the
newline makes both fields group alike and the grammar accepts it. Requiring commas
may be intentional; the inconsistent intermediate grouping still makes a future
newline-separated-record rule harder to express.

There is a second coupling: the matcher imports the single exported `listLevels`
table and uses it for singleton list coercion in wrapper patterns
([matcher](../../parser-generator/grammar-lexer.ts#L494)), while the source reader
can use `looseLevels`. That is a maintenance hazard when either table changes;
I have not established a separate failing matcher case from this mismatch.

**Suggestion:** let the reader retain a sequence of atoms and gaps inside each
wrapper, then let explicit syntax contexts interpret colons and layout. As an
incremental step, extract and name the existing layout policies, document a context
matrix, and stop making downstream code infer policy from one global table. Keep
source and grammar-DSL configurations separate during migration.

## 4. Whitespace and operator boundaries restrict expression grammar

See [atom recognition](../../parser-generator/lexer.ts#L119) and
[expression patterns](../../src/frontend/laminar.cst).

`a + b` is a space list; `a+b` is an adjacency list; `a +b` is a space list with
an adjacent `+b` child. This is visible user behavior: the current grammar accepts
`1 + 2` and rejects `1+2`, `1 +2` and `1+ 2`. Similarly, `f(x)` and `f (x)` have
different shapes. These may be desirable conventions, but accepting optional spaces
later requires handling several tree shapes rather than matching the same tokens
with a spacing constraint.

The operator regex also takes an entire punctuation run: `a+-b` has one `+-`
operator. If arbitrary user-defined operators are intended, maximal runs are a
reasonable choice. If the desired syntax is binary `+` followed by unary `-`, the
grammar cannot match two operator nodes because it receives only one.

**Suggestion:** decide and document which spaces are syntax. Retain adjacency as
metadata even if expression rules eventually work over a common sequence. Choose
between arbitrary operator runs and a known operator vocabulary before expanding
expression syntax. A Pratt/precedence-climbing expression parser is worth a small
experiment if conventional operator precedence and optional spacing are goals;
changing the lexer alone will not establish expression precedence.

## 5. String printing can change meaning

**Priority: correctness fix independent of architecture.** See
[string printing](../../parser-generator/lexer.ts#L87),
[escape decoding](../../parser-generator/lexer.ts#L700) and
[string reading](../../parser-generator/lexer.ts#L736).

Two round-trip failures were reproduced:

- Source `"\${x}"` reads as literal text `${x}`. `stringify` emits `"${x}"`,
  which reads as interpolation.
- Source `"\e"` decodes to ESC. `stringify` uses JSON escaping and emits
  `"\u001b"`; the reader does not implement Unicode escapes, so it reads back
  as the literal text `u001b`.

Unknown escapes silently drop the backslash: `"\u0041"` becomes `u0041`, not
`A` or an error. The code acknowledges unsupported escape forms, but accepting
them with a different value is an easy source of surprises.

String nodes are also ordinary `list` nodes with kind `"`, whose children alternate
between text stored as `id` nodes and interpolation expressions. That invariant is
implicit. Printing relies on index parity, and malformed trees can reach a fallback
that serializes a node as JSON text. Numbers and character literals are also `id`
nodes; the grammar reclassifies their spelling. The grammar already needs a `chars`
builtin to avoid applying reserved-word restrictions to string content.

**Suggestion:** give strings an explicit text/interpolation segment representation,
retaining raw spans alongside decoded values. Share a language-specific escape codec
between reading and printing; escape literal `${`, and either implement or diagnose
unsupported escapes. Dedicated literal kinds would help, but require coordinated
changes to the matcher and generated grammar, so need not block the printing fix.

## 6. Scanner and reader have separate lexical control flow

[scanSource](../../parser-generator/lexer.ts#L829) is already lossless and is used by
highlighting and documentation-comment indexing. That is valuable. It shares atom
regexes and the character reader, but independently implements comments, strings,
interpolation modes and punctuation pairing. The structural reader does not consume
its events. For example, `scanSource('[a:]')` reports a `:]` punctuation token,
while strict structural reading accepts the colon as a separator before `]`.

**Suggestion:** converge on a shared source-event layer with exact offsets and raw
text slices. Let the structural reader consume those events, with a compatibility
adapter that still produces today's `Node` trees. The scanner must remain useful on
incomplete input; strict validation belongs in a consumer, not in highlighting.
This also gives comments and separator policies a single foundation.

## 7. Smaller API and maintenance traps

- **`readLine` requires a terminating newline.** `readLine('a')` throws an
  unclosed-delimiter error that says `a` needs a newline; `readLine('a\n')` works.
  A line comment can consume the required terminator, so even
  `readLine('a // comment\n')` fails. `read` only accepts a single atom/wrapper,
  while `readLines` reads a sequence. Clarify the names/contracts and let the line
  API stop at either newline or EOF without treating EOF as a missing delimiter.
- **`Config.quotes` is unused.** Setting it to an empty string still reads double
  quotes as strings. Remove it or implement and validate its semantics.
- **Config regexes have an undocumented operational contract.** `readId` and comment
  scanning set `lastIndex`, but do not check sticky anchoring, match position or
  nonempty progress. An unanchored regex can match ahead of the cursor; a zero-width
  match can prevent progress. Validate configuration once, enforce matching at the
  cursor, and reject zero-length matches. Avoid relying on regex object identity to
  select correctness behavior: unterminated default block-comment detection currently
  depends on `config.multiComment === multiCommentrx`.
- **Recovery policy depends on message wording.** The tolerant loop identifies an
  unclosed suffix using `error.message.includes('never closed')`. Give `LexError`
  a stable code/recovery category so editing diagnostic prose cannot change recovery.
- **Resource limits are partial.** Tolerant reading has depth, steps and repair
  budgets; strict reading has none. A step is an outer reader iteration, not a bound
  on work inside regexes or a long literal. Define the intended guarantees before
  calling this a general work limit, and consider common depth limits for strict use.
- **Some public types overpromise.** `WrapperKind` includes `<`, but the reader treats
  `<` as an operator; `dsl.l` uses string length and unchecked casts to distinguish
  wrappers from lists, although wrapper openers can themselves have two characters.
  `compact` can also conflate wrapper-plus-list notation with colon-suffixed wrappers.
  Prefer explicit builders and use full nodes, not just compact snapshots, for
  delimiter regression tests.

## Suggested sequence and validation

1. Pin down current behavior with small regression cases for comments, repeated
   separators, strict/tolerant delimiter parity, EOF line reading and string
   round-tripping. Fix the correctness cases without broad syntax changes.
2. Record a syntax-policy matrix: spaces around calls/operators, comment boundaries,
   newline-separated records, trailing separators, operator runs and supported escapes.
   Preserve intentional language choices; stop accidental behavior becoming policy.
3. Extract shared lexical events and gap metadata behind the current tree API.
   Keep the `.cst` bootstrap working with `grammarConfig`, and compare old/new trees
   and parser acceptance across the existing Laminar and IR corpus.
4. Prototype grammar-owned colon/layout interpretation on records and annotated
   statements. Measure whether it actually removes alternatives and special cases
   before migrating the whole frontend. Explore expression parsing separately.

Useful invariants for follow-up tests: lexical events cover the source exactly once;
comments do not erase external statement boundaries; strict and tolerant reading agree
on valid input; every real node has a bounded source span; printing and rereading a
valid tree preserves its structure and decoded literal values, ignoring locations.
Choose a documented exception if printing is intentionally only a debug view, and
avoid using that view to regenerate executable source.

Validation for this spike: exercised the examples above with Bun and ran
`bun test parser-generator/lexer.test.ts parser-generator/self.test.ts test/highlight.test.ts`:
**48 passed, 0 failed**. These passing tests establish a focused baseline, not an
exhaustive parser audit. No lexer, grammar or generated parser changes were made.
