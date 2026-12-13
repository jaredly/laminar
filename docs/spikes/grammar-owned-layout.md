# Grammar-owned layout investigation

Status: implemented in production. The completed [grammar layouts plan](../done/grammar-layouts-plan.md)
records the DSL, source contracts, migration evidence and measured limitations.
This investigation originally addressed [lexer improvements §3](lexer-improvements.md#3-colon-precedence-embeds-language-context-in-the-reader).

## Final implementation

- [lexer.ts](../../parser-generator/lexer.ts) reads neutral head/tail sequences with
  exact ambiguous gaps, direct wrapper/interpolation contents, fixed comma/semicolon
  islands and explicit separator spans. Strict, tolerant and ordinary structural APIs
  share that traversal and the lexical helpers used by scanning. Strings remain
  quote-kind lists with decoded literal text IDs. There is no contextual colon mode
  or record/block inference.
- [layout.ts](../../parser-generator/layout.ts) compiles arbitrary named layouts,
  canonicalizes aliases, projects contiguous original fragments and retains direct
  matching frames. Parser-local caches accelerate views without owning source contents.
- [grammar-lexer.ts](../../parser-generator/grammar-lexer.ts) selects the grammar
  default or a rule override. Named calls use the callee's layout, including after
  aliases, repetitions and failed alternatives. The ordinary `Node` adapter remains
  explicit; programmatic builders need no source text. Grammars without declarations
  preserve supplied ordinary grouping. Source entries always use the resolved layout.
- [laminar.cst](../../src/frontend/laminar.cst) declares statement/value layouts and
  field/parameter overrides. Both IR grammars select an explicit default. Production
  parsing, recovery, highlighting and formatting retain original contents/fragments.
- [source-layout.test.ts](../../parser-generator/source-layout.test.ts), the generic
  layout suites and migration tests maintain the useful prototype fixtures.
  [layout-migration-probe.ts](../../parser-generator/layout-migration-probe.ts) imports
  the actual immutable baseline from Git; it needs no contextual compatibility reader.

`read`, `readLine`, `readLines` and `readFile` retain their atom/line/file contracts,
using one fixed default layout everywhere. These structural views do not infer
language contexts. Source clients needing grammar-selected layouts use
`readSourceLayout`/`readSourceLayoutTolerant` and `Grammar.parseSource` or
`parseFragment`. `grammarConfig` retains the DSL's lexical conventions independently.

Ambiguous gaps retain text and colon spans. Fixed lists retain spans and explicit
separator evidence without redundant raw copies of every nested list. Keep the
original buffer for exact source slices (`readFile.raw` remains available).
Normalized printing and the serialized source tree are not lossless source encodings.

## What the prototype established

The original opt-in experiment used hardcoded statement/value/record contexts and
per-wrapper precedence metadata. A record projection also rewrote newlines to commas.
Those mechanisms have been removed. Newline-separated records remain rejected;
changing that syntax is a separate language decision.

The original corpus contained 482 `.lm` and seven `.cst` files. Of 451 frontend
successes, a global statement-brace interpretation retained only 331; a global
record-brace interpretation retained only 45. These were rejected migration
strategies, demonstrating why the grammar must select each rule's layout.

The final archived-baseline comparison covers 498 `.lm`, seven grammar inputs,
125 embedded fixtures per IR grammar, representative/emitted IR, diagnostics,
recovery, lexical events, coloring and formatting. It preserves all frontend
acceptance and semantic ASTs, with only the exact span/coloring/formatter exceptions
recorded in the completed plan. Projection has measurable overhead and multi-rest
search can be superlinear; explicit budgets and large/deep/damaged-input tests bound
work. No full test suite was required or run.

Run the maintained comparison from the repository root:

```sh
bun parser-generator/layout-migration-probe.ts
```
