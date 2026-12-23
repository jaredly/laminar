# Plan: generate the tree-sitter grammar and queries from `.cst` grammars

Status: proposed 2026-12-01, revised 2026-12-22 for grammar-owned layouts. Nothing here is
implemented.

## Goal

`src/frontend/laminar.cst` plus a small amount of editor metadata should produce the
tree-sitter `grammar.js`, the external scanner and the `.scm` query files. These replace the
hand-written ones in `../zed/tree-sitter-laminar` and `../zed/zed-gleam/languages/laminar`.

The hand-written grammar was last changed on 2026-11-21 and covers a small part of the language.
It has no records, `if`, `try`/`catch`, floats, `Char` literals, imports, headers, `impl` or
`const`. Its identifiers exclude `'`, and its highlight queries are largely commented-out Gleam.
(This comes from reading the files; no `tree-sitter` CLI is installed to run them.)

The strict parser stays the authority on what is valid. The generated parser may accept more than
it does, but must not reject a program that it accepts.

## What changed since the first version

- **The reader no longer decides precedence.** It used to build nested colon, space and newline
  lists. It now returns a flat sequence of atoms, each gap carrying one class. Rules choose how
  those classes nest, through `@layout`. See
  [grammar-owned layout](../done/grammar-owned-layout.md) and
  [direct layout matching](../done/direct-layout-matching-plan.md).
- **This makes the scanner easier and the lowering harder.** The scanner only classifies one gap.
  It needs no level rules, brace lookahead or record/block inference. The lowering has to apply
  each rule's layout.
- **The grammar grew** from 26 rules and 216 alternatives to 45 and 306. New forms include module
  headers, imports, `impl`, `const`, effects and attached angle brackets (`Box<a>`).
- **`a \nb` is now a newline gap**, which settles an old open question.
- **The input already exists as data.** `src/frontend/laminar-syntax.ts` exports action-free
  patterns, layouts, reserved words, keywords and captures.
- `src/ir.cst` and `src/value-passing/ir.cst` were deleted, so they are no longer later targets.

## How source is read now

`structureSourceSequence` in `parser-generator/lexer.ts` gives each gap one class, using the first
row that applies:

| Gap contains | Class |
| --- | --- |
| `;` outside a comment | `;` |
| `,` outside a comment | `,` |
| `:` outside a comment, not starting `:=`, `::`, `:)`, `:]` or `:}` | `:` |
| a newline, including one inside a comment | `\n` |
| any other whitespace or comment | space |
| nothing, or only `\r` | tight |

Observed with `readSourceLayout`:

| Source | Classes |
| --- | --- |
| `a(b)` / `a (b)` | tight / space |
| `a \nb`, `a // c\nb` | `\n` |
| `a/* c */b` | space (it was tight in the first version of this plan) |
| `a: b c`, `a : b c` | `:` then space |
| `a\n: b` | `:` |
| `a :: b` | space, the operator `::`, space |
| `a,\nb`, `a\n,b` | `,` |
| `a\nb, c` | `\n` outermost, then `,` |
| `a, b; c` | `;` outermost, then `,` |
| `[a,,b,]` | same as `[a,b]` |

Nesting, loosest first, is newline, `;`, `,`, then the order given by the active layout:

- `statement` (the default): space, then `:`, then tight. `a: b c` is `(a: b) c`.
- `value`: `:`, then space, then tight. `a: b c` is `a: (b c)`. It is used by `TypeField`,
  `PatField`, `RecordField`, `FnArg`, `AppPlatform` and `ValueRequirement`.

A named rule rereads the atoms it is given under its own layout, whatever its caller's layout.

## Design: separators as external tokens

The class of a gap depends only on its text, so an external scanner can compute it exactly. Each
pattern then translates mechanically:

```text
[" " "type" name:id "=" ...alias:*Type]
  => seq("type", $._sp, field("name", $.identifier), $._sp, "=", $._sp, <Type, spaced tail>)
```

The scanner provides `_tight`, `_colon`, `_sp`, `_comma`, `_semi` and `_newline`:

- It marks the token end first, then looks ahead over the whole gap and applies the table above.
  The token is zero-width.
- It emits nothing before a closer (including `:)`, `:]`, `:}`) or at end of file, which covers
  trailing separators. Leading ones are never valid in the parser state.
- Whitespace, comments and separator punctuation in the gap are then consumed as extras.
- It needs no saved state for gaps, because no separator is valid directly after another.
- `_tight` has to be a real token. Otherwise a state that allows only a tight join would skip
  whitespace as an extra and accept a spaced one.
- It does nothing during error recovery, detected with an unused sentinel token.

Making `,` an unrestricted extra lets stray commas through. The superset rule allows that, but the
spike should check that anonymous `,` tokens stay in the tree for highlighting and indentation.
The alternative is a `_comma` that ends at the comma.

Three lexical rules cannot be written as a plain tree-sitter regex, so handle them in the scanner:

- **Operators.** `:` starts one only before `=` or `:`, so `a:-1` is a colon gap and then `-`.
  An operator also stops before `//` or `/*`.
- **Angle brackets.** `<` opens a wrapper only directly after a name, and only alone or before `~`.
  Inside one, a leading `>` closes it, so `Box<Box<a>>` closes twice. `x<=y` is still an operator.
- **Strings.** Gaps inside string text must never produce separators, and `${` starts code that
  ends at its matching `}`.

The scanner is hand-written once, as a template in this repo, and copied into the output. It is a
second implementation of the gap and operator rules, so it needs a differential test.

### Alternatives rejected

- **Flatten to an ordinary token grammar.** This is what the hand-written grammar does with
  `extras: [/\s/, comment]`. Many rules exist only because of how gaps group, so the result would
  be ambiguous and would disagree with the compiler.
- **Have the scanner emit list open and close tokens.** It would need unbounded lookahead, and
  would also need to know the active layout.

## Translating the patterns

Lower the rules to a small intermediate form (`seq`, `choice`, `repeat`, `token`, `ref`), then
print that as `grammar.js`. The input is a `SyntaxDescription` plus the lexer `Config`. The entry
rule is `File`.

**Contexts.** The first version specialized a rule by "binds tighter than separator `k`". With
layouts, specialize by the rule and the set of gap classes that can occur in its input:

- A list pattern of kind `k` survives only if `k` is in the set.
- Its items get the classes that bind tighter than `k` under the owning rule's layout. A `*R` or
  `**R` tail also keeps `k` itself.
- Wrapper contents start again with every class.
- The set passes unchanged to a named rule, which applies its own layout to it.

A trial count over the current grammar, before removing empty or duplicate results, gives 98
specialized rules and 975 alternatives, using 8 distinct sets. That size looks workable.
Generation must still reject a layout that breaks the fixed newline, `;`, `,` order.

| `.cst` construct | Lowering |
| --- | --- |
| `list(k, a, b)` | `a`, separator `k`, `b`, with each item in the tighter context. |
| `...x:R` (many) | Zero or more `R` joined by `k`. It is greedy, and a following fixed item gets what `R` does not match. |
| `...x:*R` (rest) | Splice in `R` applied to the one or more remaining items, including its `k`-list alternatives. |
| `...x:**R` | Repeat `R`'s list alternatives over consecutive items. Each repeat may take several items. |
| `...x:(a b)` (many-items) | `repeat` of the group. Used once, for infix operator and operand pairs. |
| `[k one:R]` | The one-item tail of a `*R` or `**R`. Not a real list elsewhere, so it adds no node. |
| wrapper `(`, `[`, `{`, `<`, `[:` | Open and close tokens. `{:` and `(:` exist in the reader but are unused here. |
| wrapper holding a lone spread list | Zero, one or many items, matching the coercion in `matchPat`. |
| wrapper with no child | Open then close, allowing whitespace, comments and stray separators. |
| a list anywhere else | At least two items in total, because a single item is never a list. |

**Statement lists.** Statements are right-recursive, so each would nest inside the one before it.
The head can be in one rule and the tail in another: `BraceBlock` starts with `{\n` and continues
through `Linear`'s `\n` alternatives. Detect "head, then a `*R` tail on the same separator", follow
it through `R`, and flatten it to `repeat`. Keep this as an explicit pass with its own tests.

**Tokens.**

- Support only the regex forms the grammar uses: `/^[0-9]+$/`, `/^0x[0-9a-fA-F]+$/`, `/^[A-Z]/`,
  `/^[a-z_]/`, `/^'/` and `/true|false/`. Fail generation on any other form instead of guessing.
- `/true|false/` is unanchored, and this is a compiler bug today: `untrue` and `falsey` both parse
  as the boolean `false`. Anchor it in `Pat` and `Linear` first (phase 1).
- Set `word` to the identifier token for keyword extraction. `fn`, `type`, `match`, `const`,
  `impl`, `test` and others are not in `reserved`, so test them used as identifiers. `not` is
  reserved but is also a member name.
- Leave `reserved` unenforced at first, since over-acceptance is allowed. If it is needed later,
  check that Zed supports the parser ABI that tree-sitter's `reserved` feature requires.

**Actions and helpers.** Ignore them all. Infix, `if` and dotted-name forms will be flat runs of
operands and operators, and `ActionFault` rejections will be accepted. That is enough for editor
features. Add precedence later only if something needs it.

**Ambiguity.** `Linear`, `Lens`, `Term`, `Pat` and `Type` accept many of the same shapes.

1. Preserve ordered choice with `prec.dynamic`, ranking earlier alternatives higher. This only
   approximates the strict matcher's backtracking, so test the chosen trees.
2. Merge alternatives that have identical lowered shapes and node names.
3. Declare the remaining conflicts in a generated list, driven by checked-in metadata. Generation
   fails on a new conflict and prints it, rather than adding it silently.
4. If conflicts keep multiplying, let metadata alias several rules to one editor-only rule, such
   as `Linear`, `Term` and `Lens`.

## Naming nodes

Queries need stable node and field names. Rules are too coarse (`Linear` has 42 alternatives) and
alternative numbers are fragile. Add optional labels to `.cst` alternatives:

```text
@let_expression ["{\n" [" " "let" pat:Pat "=" ...value:*Term] ...body:*Linear] -> (...)
```

- Several alternatives can share a label, such as the `let` forms in `Linear` and `BraceBlock`.
- Unlabelled alternatives are hidden.
- Pattern bindings become `field(...)` names.
- A shared label must give each field a compatible meaning, which the generator checks.

This follows the existing `@layout(...)` rule annotation. It needs new `RawOption` forms in
`self.cst`, a `label` in `grammar-lexer.ts`, output from `toHighlightFile` and `toSyntax`, and
`bun run self`. The strict parser ignores labels.

## Generating the queries

Extend `parser-generator/highlight-metadata.ts` so one validated description drives both the web
highlighter and the editor queries.

| File | Source |
| --- | --- |
| `highlights.scm` | `laminarKeywords`, pattern literals, token kinds, and `laminarCaptures` paths resolved to labelled nodes and fields. One table maps `HighlightRole` to capture names, including `escape` and `doc-comment`. Resolve captures to roles before printing, so the table can gain a TextMate column. |
| `brackets.scm` | Wrapper kinds, including angle brackets, plus string quotes. |
| `indents.scm` | Wrapper kinds. |
| `locals.scm` | Metadata: scope labels (block, `fn`, case arm) and definition paths (`let` pattern, `fn` argument, case pattern). Check that a flattened `let` still scopes acceptably. |
| `outline.scm`, `tags.scm` | Metadata: functions, constants, type declarations, `impl` blocks and tests, each with a name path. |
| `runnables.scm` | Metadata: `test "name"` blocks. |
| `injections.scm` | Empty. |

`///` lines are ordinary comments to the reader, so give them their own token, with a rule that
matches the [doc comments](../done/doc-comments-plan.md) definition.

Validate every query path at generation time, as `validateCaptures` does now, and compile each
query against the built parser. Report paths that do not map onto one field after splicing.

`config.toml`, `tasks.json`, `extension.toml` and the Rust extension stay hand-written.
`tasks.json` needs fixing: it passes `-- --test-name-filter=…` and no file, but the CLI takes
`laminar test <file> --filter <text>`.

## Layout and workflow

```text
parser-generator/editor/
  tokens.ts         lexer Config + SyntaxDescription -> token table
  roles.ts          HighlightRole -> editor names
  tree-sitter/
    contexts.ts     rule layouts -> specialized rules
    lower.ts        specialized rules + token table -> intermediate form
    emit.ts         intermediate form -> grammar.js
    queries.ts      metadata -> .scm
    scanner.c       template
    make.ts         CLI: grammar, metadata, output directory
```

Add `bun run tree-sitter -- --out <dir> --zed-out <dir>`. The targets are outside this repo, so
pass them explicitly. Output is deterministic and has a "do not edit" header. A `--check` mode
reports stale output.

The generator writes `grammar.js`, `src/scanner.c` and `queries/`. Then `tree-sitter generate`
writes `parser.c` and the related files. The Zed language directory gets the same queries.

Zed builds the grammar from the commit pinned in `extension.toml`, a `file://` URL. Shipping a
change means: generate, commit in `tree-sitter-laminar`, update the hash. The pin is already behind
that repo's HEAD. Both `origin` remotes still point to the Gleam upstream repos, so no script may
push.

New dev dependencies are a pinned `tree-sitter-cli`, which downloads a binary, and
`web-tree-sitter` for tests.

## Testing

Run only the targeted tests, not the whole suite.

1. **Scanner against reader.** Generate atoms and closers with random gaps (spaces, tabs, CRLF, lone
   `\r`, both comment kinds, `,`, `;`, `:`), plus operators, angles and interpolation. The scanner
   must match the gap classes and atoms from `readSourceLayout`. Use a minimal test grammar so that
   the real C code is exercised.
2. **Accept parity.** Every `.lm` file that `parseSource` accepts without diagnostics must parse
   without `ERROR` or `MISSING` nodes. On 2026-12-22 that is 500 of 529 tracked files. Of the other
   29, 28 are in `test/diagnostics`; the last is `src/pointers.test.lm`, not triaged.
3. **Each alternative.** Report which alternatives the corpus exercises, and add snippets for the
   rest. Angle-bracket types need them: at most two corpus files use one.
4. **Structure.** Golden trees for ambiguous cases: lens or expression, `{x}` as a block and
   `{x: 1}` as a record, `Name.(…)` or field access, type lens forms, and `a: b c` under both
   layouts.
5. **Highlight parity.** Compare spans from `highlights.scm` with `highlightSource` over the
   accepted corpus. List intentional differences explicitly.
6. **Incomplete input.** Re-parse every prefix and some middle edits of representative files. Check
   for no hangs or crashes, that intact definitions keep their highlighting, and that incremental
   parses equal fresh ones.
7. **Freshness.** `--check` fails when the generated output is out of date.

## Phases

Each phase ends with something that can be checked. Phase 0 decides whether phases 3 to 10 go ahead.

- **Phase 0: spike, go or no-go (complex).** Write the scanner and its differential test. Hand-lower
  a hard slice: `File`, blocks and `let`, tight suffixes and calls, `Lens :=`, records and `FnArg`
  (which switch layout), `match`, strings and `Box<a>`. Pass if the scanner agrees with the reader,
  `tree-sitter generate` finishes with a manageable conflict list, and damaged input recovers
  locally. Record `parser.c` size and generation time. If recovery is poor around zero-width tokens,
  try tokens that consume the gap where it is not empty before reconsidering the design.
- **Phase 1: anchor the boolean regex (simple).** Change both uses to `^true$|^false$`, a form
  that `toHighlightFile`'s keyword discovery already understands. Regenerate and add regression
  tests. It does not depend on phase 0 and is worth doing even if the spike fails.
- **Phase 2: shared token table (simple).** Describe names, numbers, characters, strings, escapes,
  comments, operators, keywords and wrapper pairs as plain data, with no tree-sitter types. Test it
  against `scanSource` over the corpus. It does not depend on phase 0.
- **Phase 3: contexts and pattern lowering (complex).** Specialize rules by gap classes and lower
  each row of the pattern table, with unit tests for both layouts.
- **Phase 4: emitter and command (simple).** Print `grammar.js`, copy the scanner, add
  `bun run tree-sitter` and `--check`. Test on `json.cst`, and on small two-layout fixtures.
- **Phase 5: conflicts and accept parity (complex).** Generate all of `laminar.cst` with hidden
  nodes, resolve or record conflicts, and meet accept parity.
- **Phase 6: label syntax (simple).** Extend `self.cst` and the generated outputs. Check that strict
  parsing is unchanged.
- **Phase 7: labelled trees (complex).** Label `laminar.cst`, add fields and statement flattening,
  and add the golden trees.
- **Phase 8: highlights (complex).** Generate `highlights.scm` and meet highlight parity.
- **Phase 9: other queries (simple).** Generate brackets, indents, locals, outline, tags and
  runnables, each with a few fixtures.
- **Phase 10: switch over (simple).** Write into the Zed directories and fix `tasks.json`. Remove
  `grammar-gleam.js`, the Gleam corpus tests, the old scanner and stale metadata. Document the
  workflow. Someone has to try the result in Zed.

## Design decisions

1. **Labels go in the grammar, not a side file.** They sit next to the syntax they describe, so
   adding syntax prompts adding a name. A side file would select alternatives by a distinctive
   literal, and many alternatives have none.
2. **Specialize by gap-class set** rather than adding layout logic to the scanner. The scanner stays
   independent of the grammar.
3. **Existing node names may change.** Nothing found so far uses them except the queries being
   replaced. Other editors were not checked.
4. **The generator holds no Laminar rule names.** Those live in metadata.
5. **Token rules and highlight roles are independent of tree-sitter**, so that a TextMate generator
   can reuse them. The lowered grammar is not shared, because TextMate has no use for it.

## Open decision

Should generated output stay in the separate `tree-sitter-laminar` repo, or move into this one?
Staying is recommended, because Zed already pins it. It only affects phase 10.

## Next step: a TextMate grammar

Not part of this plan. It would give highlighting to VS Code and other TextMate-based tools. TextMate
matches regexes line by line with a stack of begin/end pairs, so it cannot use gap classes, contexts,
lowering or the scanner. It needs only phase 2's token table and the role table, so it could go ahead
even if the phase 0 spike fails.

1. **Tokens (simple).** Print the table as `laminar.tmLanguage.json`. Lookarounds can express the
   operator and angle-bracket rules that tree-sitter needs a scanner for. Wrappers and `${…}` become
   nested begin/end pairs.
2. **Declarations (complex).** Derive rules from alternatives where a literal leads to a captured
   name, such as `fn name`, `type Name` and `const name`. Fail generation if one cannot be derived.
3. **Tests (simple).** Run the real TextMate engine over the corpus. Token roles must match
   `scanSource`. Compare the rest with `highlightSource` and record the known gaps.

It will be less precise than tree-sitter. Roles that need a parse, such as a lowercase name used as a
type or a record field against an annotation, will be approximate or left plain.

## Out of scope

The [language server](language-server-plan.md), formatter, semantic tokens, and replacing the strict
parser or web highlighter.
