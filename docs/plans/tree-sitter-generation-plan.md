# Plan: generate the tree-sitter grammar and queries from `.cst` grammars

Status: proposed (2026-12-01). Nothing here is implemented.

## Goal

`src/frontend/laminar.cst` plus a small amount of editor metadata should produce the
tree-sitter `grammar.js`, the external scanner and the `.scm` query files. These
replace the hand-written ones in `../zed/tree-sitter-laminar` and
`../zed/zed-gleam/languages/laminar`.

The hand-written grammar has drifted from the language. For example, it has no records,
`try`/`catch`, `if`, floats or `Char` literals, its identifiers exclude `'`, and its
highlight queries are largely commented-out Gleam. (This comes from reading the files.
It has not been run, because no `tree-sitter` CLI is installed.)

The strict parser stays the authority on what is valid. The generated parser may accept
more than it does, but must not reject a program that it accepts.

## The central problem

A `.cst` grammar does not match tokens. `parser-generator/lexer.ts` first builds a tree
of atoms, wrappers, strings and separated lists, and the rules pattern-match that tree.
Translating the rules alone is therefore not enough: the tree-sitter parser has to
reproduce the reader's structure too.

List kinds, loosest first, are `\n`, `;`, `,`, space, `:` and tight (no gap). The gap
between two atoms decides which list they join. Observed with `readFile`:

| Source              | Reader result                 |
| ------------------- | ----------------------------- |
| `a b`               | spaced                        |
| `a(b)` / `a (b)`    | tight / spaced                |
| `a\nb`, `a\n b`     | newline                       |
| `a \nb`             | **spaced** (trailing space)   |
| `a // c\nb`         | newline                       |
| `a/* c */b`         | tight                         |
| `a : b c`           | spaced, containing `a : b`    |
| `a :: b`            | spaced; `::` is an operator   |
| `a,\nb`             | comma                         |

The hand-written grammar ignores all of this (`extras: [/\s/, comment]`), which forces
it to guess where statements and applications end.

## Design: separators as external tokens

The separator between two nodes depends only on the text of the gap between them. So an
external scanner can compute it exactly, and each tree pattern then translates
mechanically:

```text
[" " "type" name:id "=" ...alias:*Type]
  => seq("type", $._sp, field("name", $.identifier), $._sp, "=", $._sp, <Type, spaced tail>)
```

The scanner provides `_tight`, `_colon`, `_sp`, `_comma`, `_semi` and `_newline`:

- It marks the token end first, then looks ahead over the whole gap and applies the
  level rules from `readUntilCloser`. The token is zero-width.
- It emits nothing before a closer (including `:)`, `:]`, `:}`) or at end of file. This
  covers trailing separators. Leading ones are never valid in the parser state, so the
  scanner is not asked for them.
- Punctuation and comments inside the gap are then consumed as extras. This includes
  `,` and `;`, and `:` only where the reader treats it as a separator. The scanner needs
  no saved state, because no separator is valid directly after one has been shifted.
- `_tight` has to be a real token. Without it, a state that allows only a tight join
  would skip whitespace as an extra and accept a spaced one.
- It does nothing during error recovery (detected with an unused sentinel token).

Making `,` an unrestricted extra would let stray commas through. That is acceptable
under the superset rule, but the spike should check whether anonymous `,` tokens can be
kept in the tree for highlighting and indentation. One option is for the scanner to
return a non-zero-width `_comma` that ends at the comma.

The scanner is hand-written once, as a template in this repo, and copied into the
output. It is a second implementation of the reader's level logic, so it needs a
differential test (see Testing). It should reproduce the `a \nb` behaviour as it is. If
that behaviour is a bug, fix it in the reader separately and update both.

Strings and interpolation also need scanner modes or `token.immediate`, so that gaps
inside a string never produce separators.

### Alternatives rejected

- **Flatten to an ordinary token grammar**, ignoring the reader. This is what the
  hand-written grammar does. Many rules exist only because of how the reader groups
  text, so the result would be ambiguous and would disagree with the compiler.
- **Have the scanner emit list open and close tokens.** It would need unbounded
  lookahead to know how deeply a list nests.

## Translating the patterns

`laminar.cst` has 26 rules and 216 alternatives. Lower them to a small intermediate
form (`seq`, `choice`, `repeat`, `token`, `ref`), then print that as `grammar.js`.
Start from `Pat[]`, the same data `toHighlightFile` already emits without actions.
The entry rule is `File`.

| `.cst` construct | Lowering |
| --- | --- |
| `list(k, a, b)` | `a`, separator `k`, `b`. Each item may only be an atom, a wrapper, a string or a list that binds tighter than `k`. |
| `...x:R` (many) | One or more `R` joined by the separator for `k`. As in `sequence`/`matchPat`, a following fixed item gets what `R` does not match. |
| `...x:*R` (rest) | Splice in the `k`-list alternatives of `R`, applied to the remaining items. |
| `...x:**R` | Repeat the item sequences of `R`'s list alternatives. |
| `...x:(a b)` (many-items) | `repeat` of the group, joined by the separator for `k`. `laminar.cst` uses it once, for infix operator and operand pairs. |
| `[k one:R]` | The one-item tail of a `*R`. It is not a real list elsewhere, so it adds no node. |
| wrapper `(`, `[`, `{`, `[:`, `{:`, `(:` | The literal open and close tokens. |
| wrapper holding a lone spread list | Zero, one or many items, matching the coercion in `matchPat`. |
| wrapper with no child | Open immediately followed by close, allowing comments and whitespace. |
| a list anywhere else | At least two items, because the reader never builds a shorter one. |

**Level specialization.** Each reference to `R` becomes a hidden rule such as
`_R_above_comma`, containing only the alternatives whose shape can occur there. Remove
duplicate and empty specializations, and rules that become unreachable.

**Statement lists.** `["{\n" [... "let" ...] ...body:*Linear]` is right-recursive, so
each statement would nest inside the one before it. Detect "head, then a tail of the
same rule on the same separator" and flatten it to `repeat`. Keep this as an explicit
pass with its own tests. Do the same for `Lens`.

**Tokens.**

- `id`, `chars` and `op` come from the lexer `Config`, so the generator must take the
  config as input (`grammarConfig` differs from `defaultConfig`). `//` and `/*` handling
  must match the order of `skipComments` and `readId`.
- Support only the regex forms the grammar uses: `/^[0-9]+$/`,
  `/^0x[0-9a-fA-F]+$/`, `/^[A-Z]/` (an id starting with a capital), `/^'/` (the char
  literal token) and `/true|false/` (two keywords). The last is unanchored, so the
  strict matcher also accepts ids that merely contain those words. Anchor it in the
  `.cst`. Fail generation on any other form instead of guessing.
- Set `word` to the identifier token for keyword extraction. Words such as `fn`, `type`
  and `match` are not in `reserved`, so test them used as identifiers.
- Leave `reserved` unenforced at first, since over-acceptance is allowed. Tree-sitter
  0.25 has a `reserved` feature, but check that Zed supports its ABI before using it.

**Actions and helpers.** Ignore them all. `ActionFault` rejections and helpers such as
`partition`, `infixOf` and `ifExpr` mean that infix and `if` expressions will be flat
runs of operands and operators. That is enough for editor features. Add precedence
later only if something needs it.

**Ambiguity.** The reader fixes the nesting, but rules such as `Linear`, `Lens`, `Pat`
and `Type` still accept the same shapes.

1. Preserve ordered choice with `prec.dynamic`, ranking earlier alternatives higher.
   This only approximates the strict matcher's backtracking, so test the chosen trees.
2. Merge alternatives that have identical lowered shapes and node names.
3. Declare the remaining conflicts in a generated list, driven by metadata that is
   checked in. Generation should fail on a new conflict and print it, not add it
   silently.
4. If the table grows too large or conflicts keep multiplying, let metadata alias
   several rules to one editor-only rule (for example `Linear`, `Term` and `Lens`).

## Naming nodes

Queries need stable node and field names. Rules are too coarse (`Linear` covers dozens
of forms) and alternative numbers are fragile.

**Recommendation:** add optional labels to `.cst` alternatives.

```text
@let_expression ["{\n" [" " "let" pat:Pat "=" ...value:*Term] ...body:*Linear] -> (...)
```

- Several alternatives can share a label, such as the six `let` forms.
- Unlabelled alternatives are hidden.
- Pattern bindings become `field(...)` names.
- A shared label must give each field a compatible meaning, which the generator checks.
- Labels sit next to the syntax they describe, so adding syntax prompts adding a name.

This needs a new `RawOption` form in `self.cst`, a `label` in `grammar-lexer.ts` and
`toFile.ts`, and `bun run self`. The strict parser ignores labels. Check the exact
spelling against the reader before settling on it.

The alternative is a side file that selects alternatives by rule and distinctive
literal, as `CaptureSpec.when` does. It leaves the grammar untouched, but many
alternatives (calls, tuples, atoms) have no distinctive literal.

## Generating the queries

Extend `parser-generator/highlight-metadata.ts`, or add a sibling file, so that one
validated description drives both the web highlighter and the editor queries.

| File | Source |
| --- | --- |
| `highlights.scm` | Keywords from `laminarKeywords`. Brackets and operators from pattern literals. Atoms by token kind. `laminarCaptures` rule and binding paths resolved to labelled nodes and fields. One table maps `HighlightRole` to capture names. |
| `brackets.scm` | Wrapper kinds, plus string quotes. |
| `indents.scm` | Wrapper kinds. |
| `locals.scm` | Metadata: scope labels (block, `fn`, case arm) and definition paths (`let` pattern, `fn` argument, case pattern). Check that a flattened `let` still scopes acceptably. |
| `outline.scm`, `tags.scm` | Metadata: functions, type declarations and tests, each with a name path. |
| `runnables.scm` | Metadata: `test "name"` blocks. Check `tasks.json` against the CLI's real test filter. |
| `injections.scm` | Empty. |

Validate every query path at generation time, as `validateCaptures` does now, and
compile each query against the built parser. Binding paths through spliced and
flattened rules may not map one-to-one onto fields. Report those as errors.

`config.toml`, `tasks.json`, `extension.toml` and the Rust extension stay hand-written.

## Layout and workflow

```text
parser-generator/tree-sitter/
  lower.ts        Pat[] + lexer Config -> intermediate form
  emit.ts         intermediate form -> grammar.js
  queries.ts      metadata -> .scm
  scanner.c       template
  make.ts         CLI: grammar, metadata, output directory
  *.test.ts
```

Add `bun run tree-sitter -- --out <dir> --zed-out <dir>`. The target directories are
outside this repo, so pass them explicitly rather than hard-coding sibling paths.
Generated files get a "do not edit" header. A `--check` mode reports stale output.
Output must be deterministic.

The generator writes `grammar.js`, `src/scanner.c` and `queries/`. Then
`tree-sitter generate` writes `parser.c` and the related files. `queries/` in the
grammar repo and the Zed language directory get identical copies, apart from any
Zed-only files.

Zed builds the grammar from the commit pinned in `extension.toml`, a `file://` URL. So
shipping a change means: generate, commit in `tree-sitter-laminar`, update the hash.
Document this, or script it without committing or pushing automatically. Both
`origin` remotes still point to the Gleam upstream repos, so any script must never push.

Adding `tree-sitter-cli` (pinned) and `web-tree-sitter` for tests brings in new
dependencies, including a downloaded CLI binary.

## Testing

Run only the targeted tests, not the whole suite.

1. **Scanner against reader.** Generate pairs of atoms and closers with random gaps
   (spaces, tabs, CRLF, both comment kinds, `,`, `;`, `:`). The scanner's separator
   must match the list kind that `read` builds. Run this through a minimal test grammar
   so that the real C code is exercised.
2. **Accept parity.** Every `.lm` file the strict parser accepts must parse without
   `ERROR` or `MISSING` nodes. On 2026-12-01 it accepted 158 of the 189 files under
   `src`, `test`, `examples`, `cli`, `bench`, `web` and `misc`. The rest were not
   triaged. Some are deliberate diagnostic fixtures.
3. **Each alternative.** Report which labelled and unlabelled alternatives the corpus
   exercises, and add small snippets for the missing ones. Corpus files alone may miss
   rare forms.
4. **Structure.** Golden trees for the ambiguous cases: lens or expression, `{x}` as a
   block or record, `Name.(…)` or field access, type lens forms, and the table above.
5. **Highlight parity.** Compare spans from `highlights.scm` with `highlightSource` over
   the accepted corpus. List intentional differences explicitly.
6. **Incomplete input.** Re-parse every prefix and some middle edits of representative
   files. Check for no hangs or crashes, and that intact definitions keep their
   highlighting. Compare incremental parses with fresh ones.
7. **Freshness.** `--check` fails when the generated output is out of date.

## Phases

Each phase ends with something that can be checked.

0. **Spike (go or no-go).** Write the scanner, and hand-lower a hard slice: `File`,
   blocks and `let`, tight suffixes and calls, `Lens :=`, records, `match` and strings.
   Pass if scanner tests agree with the reader, `tree-sitter generate` finishes with a
   manageable conflict list, and damaged input recovers locally. Record `parser.c`
   size and generation time. The main risks are GLR conflicts and poor error recovery
   around zero-width tokens. If recovery is poor, try tokens that consume the gap
   wherever it is not empty, before reconsidering the design.
1. **Lowering and emitter.** Generate all of `laminar.cst` with hidden nodes only, and
   unit-test each row of the pattern table. Meet accept parity.
2. **Labels.** Extend `self.cst`, label `laminar.cst`, and add fields, flattening and
   golden trees. Check that `bun run laminar-parser` changes nothing about strict
   parsing.
3. **Queries.** Generate highlights, brackets and indents, then locals, outline, tags
   and runnables. Meet highlight parity.
4. **Switch over.** Write into the Zed directories and try it in Zed. Remove
   `grammar-gleam.js`, the Gleam tests and fixtures, the old scanner and stale metadata.
   Replace the corpus tests with generated-parser tests. Check which language bindings
   are worth keeping. Document the workflow.

Phase 0 decides whether the rest of the plan holds, so do not estimate later phases
until it is done.

## Scope

- **In:** `laminar.cst`. Keep the generator free of Laminar-specific rule names, with
  those in metadata. Test it on `json.cst` as a second, small grammar.
- **Later, if wanted:** `src/ir.cst` and `src/value-passing/ir.cst`, which use extra
  regex forms.
- **Out:** the language server, formatter, semantic tokens, and replacing the strict
  parser or web highlighter.

## Open decisions

1. In-grammar `@labels` (recommended) or a side file of selectors?
2. Should generated output stay in the separate `tree-sitter-laminar` repo
   (recommended, as Zed already pins it), or move into this repo?
3. Is the `a \nb` spaced-list behaviour intended? The plan reproduces it either way.
4. May existing node names change? The recommendation is yes: nothing but the queries
   being replaced appears to use them, though other editors were not checked.
