# Plan: generate the tree-sitter grammar and queries from `.cst` grammars

Status: proposed 2026-12-01, revised 2026-12-22 for grammar-owned layouts. Phases 0 to 9 are done
(phase 0 with a conditional go). Phase 10 is applied locally and awaits a trial in Zed.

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
  The token is zero width.
- It emits nothing before a closer (including `:)`, `:]`, `:}`) or at end of file, which covers
  trailing separators. Leading ones are never valid in the parser state.
- It needs no saved state for gaps, because no separator is valid directly after another.
- `_tight` has to be a real token. Otherwise a state that allows only a tight join would skip
  whitespace as an extra and accept a spaced one.
- It does nothing during error recovery, detected with an unused sentinel token.
- Before an operator it skips whitespace only. Comments and `,` `;` `:` in the gap are extras that
  the internal lexer reads, and it then calls the scanner again at the position after each.
  (Phase 0 found this is required, see below.)

Phase 0 settled the question of keeping `,` visible, and the answer is no. A plain string in
`extras` is a lexer separator: it is not a node, and the internal lexer skips it without calling
the scanner again, so an operator after it (`a:-1`) fails. The separators have to be one named
extra token (`punct: token(choice(',', ';', ':'))`). They appear as `(punct)`, not as anonymous
`","` nodes, so queries match them by text. An anonymous alias of an extra is rejected by
`tree-sitter generate`.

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

Phase 3 measured the real grammar: 105 specialized rules reached from `File`, 60 after dropping dead
ones and merging identical ones, with 489 alternatives (660 considered, 171 dropped with a reason) and
6 distinct sets. Generation rejects a layout that does not put newline first and alone, since the
reader's order of newline, `;` and `,` then no longer agrees with it.

| `.cst` construct | Lowering |
| --- | --- |
| `list(k, a, b)` | `a`, separator `k`, `b`, with each item in the tighter context. |
| `...x:R` (many) | Zero or more `R` joined by `k`. It is greedy, and a following fixed item gets what `R` does not match. |
| `...x:*R` (rest) | Splice in `R` applied to the one or more remaining items, including its `k`-list alternatives. |
| `...x:**R` | Repeat `R`'s list alternatives over consecutive items. Each repeat may take several items. |
| `...x:(a b)` (many-items) | `repeat` of the group. Used once, for infix operator and operand pairs. |
| `[k one:R]` | Dead as a rule alternative, and reported as `one-item-list`: a list holds two entries. It matters only as one entry of a `**R` run, where the matcher reads the entry as a list of one item. Under `*R` a single remaining entry is just the entry, so a one-item alternative is never tried. |
| wrapper `(`, `[`, `{`, `<`, `[:` | Open and close tokens. `{:` and `(:` exist in the reader but are unused here. |
| wrapper holding a lone spread list | Zero, one or many items, matching the coercion in `matchPat`. The one-entry case reads its item with the classes tighter than `k`, and contents with a gap looser than `k` do not match (`(a\nb)` fails for a `,` list). |
| wrapper with no child | Open then close, allowing whitespace, comments and stray separators. |
| a list anywhere else | At least two items in total, because a single item is never a list. |

**Statement lists.** Statements are right-recursive, so each would nest inside the one before it.
The head can be in one rule and the tail in another: `BraceBlock` starts with `{\n` and continues
through `Linear`'s `\n` alternatives. Detect "head, then a `*R` tail on the same separator", follow
it through `R`, and flatten it to `repeat`. Keep this as an explicit pass with its own tests.

**Tokens.**

- Every operator lexeme comes from the scanner, not the internal lexer. A literal such as `=` in
  an internal lexer would match the first half of `==`. The generated `ops.h` lists the literal
  operators (each an external token, aliased to its text) and the scanner returns the generic
  operator token for any other lexeme.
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
@let_statement ["{\n" [" " "let" pat:Pat "=" ...value:*Term] ...body:*Linear] -> (...)
```

- Several alternatives can share a label, such as the `let` forms in `Linear` and `BraceBlock`.
- Unlabelled alternatives are hidden.
- Pattern bindings become `field(...)` names.
- A shared label must give each field a compatible meaning, which the generator checks.
- On a statement alternative the label names the statement alone (see
  [Phase 7 results](#phase-7-results)).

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
    subsume.ts, factor.ts   drop redundant alternatives, share common ones
    statements.ts   make statement lists flat
    labels.ts       checks on labels and fields, and the list of nodes
    form-interpreter.ts, lower-fixtures.ts   test support: run the form over reader output
    emit.ts         intermediate form -> grammar.js
    leaves.ts       the leaf nodes, with the lexical kind of each
    queries.ts      metadata -> .scm
    scanner.c       template
    make.ts         CLI: grammar, metadata, output directory, --print-conflicts, --print-nodes
    golden.ts, golden/*.txt   golden trees, updated with golden.ts --update
    highlight-spans.ts   test support: the roles that Zed would show, compared with the web highlighter
    measure.ts      slow measurements: recovery, perf, choices, highlights
```

`bun run tree-sitter -- --out <dir>` writes the generated files and runs `tree-sitter generate`.
`--zed-out <dir>` writes the same query files directly into the Zed language directory, with or without
`--out`. Output is deterministic and has a "do not edit" header. `--check` reports stale output in both
directories and writes nothing (see [Phase 4 results](#phase-4-results)).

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

- **Phase 0: spike, go or no-go (complex). Done 2026-12-22: conditional go.** Write the scanner and
  its differential test. Hand-lower a hard slice: `File`, blocks and `let`, tight suffixes and
  calls, `Lens :=`, records and `FnArg` (which switch layout), `match`, strings and `Box<a>`. Pass
  if the scanner agrees with the reader, `tree-sitter generate` finishes with a manageable
  conflict list, and damaged input recovers locally. Record `parser.c` size and generation time.
  If recovery is poor around zero-width tokens, try tokens that consume the gap where it is not
  empty before reconsidering the design. Evidence and corrections are in
  [Phase 0 results](#phase-0-results).
- **Phase 1: anchor the boolean regex (simple). Done 2026-12-22.** Change both uses to `^true$|^false$`, a form
  that `toHighlightFile`'s keyword discovery already understands. Regenerate and add regression
  tests. It does not depend on phase 0 and is worth doing even if the spike fails.
- **Phase 2: shared token table (simple). Done 2026-12-22.** `buildTokenTable(config, syntax,
  { docComment })` in `parser-generator/editor/tokens.ts` returns plain data, with no RegExp. Its
  test tokenizes all 529 tracked `.lm` files from the table alone and matches `scanSource` on
  offsets and kinds, with one listed difference: 13 hex literals are `number` in the table and
  `identifier` to `scanSource`. Notes for later phases:
  - The caller passes the doc-comment spelling (`///`, not `////`, only indentation before it on
    its line). The generator holds no Laminar literal, apart from the wrapper and escape facts it
    mirrors from `lexer.ts`.
  - Regex forms beyond the five the grammar uses, and flags, throw with the regex in the message.
    Lookaround, backreferences and `\p{}` are refused in the config regexes too.
  - Context fields are for the emitter: `strings.text.stopBefore`, `operators.cutBefore`,
    `operators.colonOperator`, `angles.afterName` and `prefixes`, and `comments.doc.context`. The
    last needs the scanner in tree-sitter, or a lookbehind in TextMate.
  - `escapePolicy` is not read. Strict and permissive escapes have the same token boundaries.
  - `parser-generator/editor/tokens.test.ts` has a small tokenizer that reads only the table. Later
    phases can reuse it as a reference reader.
- **Phase 3: contexts and pattern lowering (complex). Done 2026-12-22.** Specialize rules by gap
  classes and lower each row of the pattern table, with unit tests for both layouts. See
  [Phase 3 results](#phase-3-results) for the shape of the result and what later phases need.
- **Phase 4: emitter and command (simple). Done 2026-12-22.** Print `grammar.js`, copy the scanner,
  add `bun run tree-sitter` and `--check`. Test on `json.cst`, and on small two-layout fixtures.
  Notes for phase 5: `bun run tree-sitter` stops at the first undeclared Laminar conflict, which is
  expected until phase 5 declares them in `src/frontend/laminar-editor.ts`. See
  [Phase 4 results](#phase-4-results).
- **Phase 5: conflicts and accept parity (complex). Done 2026-12-23.** Generate all of `laminar.cst`
  with hidden nodes, resolve or record conflicts, and meet accept parity. Parity and ordered choice
  are met. Error recovery was measured again and did not improve. See
  [Phase 5 results](#phase-5-results).
- **Phase 6: label syntax (simple). Done 2026-12-23.** `@name` before an alternative, in
  `self.cst`, `grammar-lexer.ts` and `toFile.ts`. Labels reach `SyntaxDescription.labels` (by rule and
  alternative index, only for rules with a label) and `syntaxFromCst`. The strict parser ignores them:
  `laminar-parser.ts` and `laminar-syntax.ts` are unchanged, and a fixture generates identical code and
  reads the same with and without labels. `layout` is reserved, and a label must be a lowercase
  identifier. The rule annotation `@layout(...)` follows a rule name, so the two do not clash. The
  syntax is documented in [architecture](../architecture.md#parser-generation).
  Notes for phase 7: no `laminar.cst` alternative is labelled yet. The field-compatibility check for
  shared labels waits for fields. A label on one of the covered alternatives still needs reporting
  (see [Phase 5 results](#phase-5-results)). A malformed `@` line fails with the generic parse
  error, not a label-specific one.
- **Phase 7: labelled trees (complex). Done 2026-12-23.** Label `laminar.cst`, add fields and
  statement flattening, and add the golden trees. See [Phase 7 results](#phase-7-results) for the node
  and field names that phases 8 to 10 use.
- **Phase 8: highlights (complex). Done 2026-12-23.** Generate `highlights.scm` and meet highlight
  parity. See [Phase 8 results](#phase-8-results).
- **Phase 9: other queries (simple). Done 2026-12-23.** Generate brackets, indents, locals, outline, tags and
  runnables, each with a few fixtures. See [Phase 9 results](#phase-9-results).
- **Phase 10: switch over (simple). Applied 2026-12-23, awaiting a trial in Zed.** Write
  into the Zed directories and fix `tasks.json`. Remove `grammar-gleam.js`, the Gleam corpus tests, the
  old scanner and stale metadata. Document the workflow. Nothing in the real repositories has changed;
  see [Phase 10 results](#phase-10-results). Someone has to try the result in Zed.

## Phase 0 results

Everything below was run with `tree-sitter-cli` and `web-tree-sitter` 0.27.3 (ABI 15).

**What was built.** `parser-generator/editor/tree-sitter/scanner.c` is the template (no Laminar
names, no state). `scanner.test.ts` runs it, built to wasm from a minimal grammar
(`test-grammar/`), against `readSourceLayout`. `spikes/tree-sitter/lower-slice.ts` was a throwaway
version of phase 3 (deleted in phase 10, see below). It reads the action-free patterns from `laminar-syntax.ts`, specializes rules by
gap-class set and prints `grammar.js` and `ops.h`, rather than lowering by hand. The slice is 23
of the 45 rules. Alternatives that name a rule outside it are dropped. `slice.ts` declares every
conflict tree-sitter reports and measures the result. `recovery.ts` damages a slice-valid file.

**Reproduce.** Prerequisites are `bun install` and a C toolchain only for the CLI. The first
`tree-sitter build --wasm` makes the CLI download wasi-sdk and binaryen into `~/.cache/tree-sitter`,
so no emscripten or docker is needed. Builds are cached in `node_modules/.cache/laminar-tree-sitter`.

```sh
bun test ./parser-generator/editor/tree-sitter/scanner.test.ts   # cold build plus run: 1.4 s
```

The spike scripts (`spikes/tree-sitter/`) were deleted in phase 10. Their measurements that still
apply are reproduced for the full grammar by `measure.ts perf` (sizes, generation time, wasm size) and
`measure.ts recovery`, and the conflict count by `bun run tree-sitter -- --print-conflicts`. The
23-rule slice figures in this section were measured once and cannot be rerun.

I chose wasm with `web-tree-sitter` over a native library with `tree-sitter parse`, because later
phases need queries and incremental parses, which the CLI does not expose. The tests stay in
process, and a native build is not needed.

### 1. Scanner against the reader: pass

- The differential test compares atoms, offsets, wrapper delimiters, string and `${}` structure
  and the class and offset of every gap. It runs 4000 seeded random texts (gaps from spaces, tabs,
  CRLF, lone `\r`, both comment kinds, `,` `;` `:`; operators including `:=`, `::`, `<=`, `+:`,
  `<~`, `>>`; nested angles; strings with escapes and interpolation). 3639 are readable by the
  strict reader and all of them agree. The other 361 are rejected by the reader (unclosed
  delimiters, bad character literals) and skipped. It also checks every row of the gap table above
  and 30 hand-picked operator, angle and string cases.
- The texts cover all six gap classes, comments (2992 of the readable ones), `:=` (249), strings with
  interpolation (1131) and angle wrappers (1374, of which 507 close more than one).
- Four deliberate scanner bugs (`,` outranking `;`, comments not cutting operators, no newline
  class, no trailing gap before `>`) each fail the test.
- The same test passes for the fallback in which gap tokens consume the gap (`GAP_CONSUMES`).
- Not covered: non-ASCII text, `{:`-style wrappers (unused by the grammar), unterminated block
  comments (the reader rejects them, the scanner reads to end of file), character escapes beyond
  `\n` and `\'`, and the tolerant reader.

### 2. Generation and conflicts: pass, with caveats

| | slice (23 rules) | all rules (`--all`, unverified) |
| --- | --- | --- |
| specialized rules, after merging identical ones | 35 (64 before) | 51 (90 before) |
| alternatives | 395 | 461 |
| conflict sets declared | 67 (175 rule mentions, largest 8) | 76 |
| `tree-sitter generate`, median of 3 | 0.22 s | 0.23 s |
| `parser.c` | 3.08 MB | 3.32 MB |
| states / symbols | 6852 / 128 | 7397 / 166 |
| `parser.wasm` | 461 KB | not built |

- The 67 conflict sets are 15 distinct combinations of base rules. The commonest are
  `Lens + Linear` (22 with `_id`), `Linear` alone (9 plus 6 with `_id`) and `Type` (9, plus 5). The
  rest involve `Pat`, `FileItem`, `BraceBlock` and `Term`. Tree-sitter reports one conflict per run,
  so `slice.ts` loops, adding each reported set. That loop is how phase 5 can generate the list.
- The `--all` figure only shows that the whole grammar lowers and generates at about this size. It
  was not parsed against anything.
- Ordered choice by `prec.dynamic` is only approximate. A rank of one per alternative number made
  `x :: Int` and `r := 3` parse as infix expressions, because the sums over unrelated rules are not
  comparable. What worked best was giving only multi-part alternatives a rank, scaled to the
  fraction of their rule's alternatives (`100 * (n - i) / n`). With that, 28 hand-written
  snippets parse without errors (records against blocks, `Box<Box<a>>`, calls, `match`, strings,
  `FnArg` under `value` layout, `Lens :=`), and I checked the tree of each hard case by eye. Two
  have the wrong tree: `a.b := 3` and `r.x := 1` come out as infix expressions with `:=` as the
  operator, not as assignments, because the dotted lens is also a `Linear` suffix chain.
- `name<` forks the parse: the scanner returns `lt_open` for one stack version and an operator `<`
  for the other, and both can complete. The angle alternative needs `prec.dynamic(100, …)` or the
  operator reading wins for some inputs (`Foo<a>:`). The real grammar has no tight operator after a
  name, so this may not recur there. Check it in phase 5.
- Statement lists were lowered as right recursion (`Linear_n → Linear n Linear_n`) and cost no
  conflicts. The flattening pass is an optimisation for tree depth, not a requirement.

### 3. Recovery: partial

`recovery.ts` makes 340 single edits to a 450-byte file of eight top-level items, and reports the
share of items after the edit (before it, for truncation) that come back unchanged and without
errors. Parses took under 2 ms.

| edit | clean parse | later items intact | errors stay in the damaged item | zero-width / consuming |
| --- | --- | --- | --- | --- |
| delete a word (80) | 49% | 88% | 95% | 88% / 88% |
| delete `,` `:` `=` `.` `->` (50) | 16% | 90% | 94% | 90% / 90% |
| insert a stray token (60) | 28% | 82% | 80% | 82% / 82% |
| delete an opener (30) | 13% | 57% | 70% | 57% / 63% |
| half-typed line (60) | 23% | 59% | 63% | 59% / 62% |
| delete a closer (60) | 0% | 33% | 33% | 33% / 40% |
| truncate (40) | 10% | 77% (earlier items) | n/a | 77% / 77% |

- Damage that does not touch delimiters stays local, and the items after it are intact in about
  nine cases out of ten. Missing `)` or `}` is not local: tree-sitter inserts `MISSING "}"` at the
  end of the file, so everything after the opener nests inside it, and a missing `)` in a `fn`
  head can make the root an `ERROR`. The control below shows the same for JavaScript.
- **Control.** The same edit generator was run on an equivalent eight-item JavaScript file with
  `tree-sitter-javascript` 0.25.0. Items intact, JavaScript against ours: closer 35% / 33%, opener
  100% / 57%, word 100% / 88%, mark 100% / 90%, half-typed line 72% / 59%, stray token 90% / 82%,
  truncation 100% / 77%. So the lost-closer result is normal for tree-sitter, but **openers,
  half-typed lines and truncation are weaker than they should be** and are targets for phases 5
  and 7. The files differ in syntax, so small differences mean little.
- Zero-width tokens are not the cause. Gap tokens that consume the gap gained 3 to 7 points on the
  delimiter cases and nothing elsewhere. That does not justify the cost: comments and separators
  inside a gap stop being nodes, and a `>` token then includes the gap before it. The default
  stays zero width.
- The reader's own recovery uses indentation to guess where a closer was lost. Closing the gap
  needs scanner help: during error recovery the scanner could emit a zero-width token at a line
  that starts in column 0 with a top-level keyword. That is untested, and it is the main open risk
  for phases 5 and 8.

### Verdict

Conditional go. The scanner design and the lowering both work, and generation is fast and small.
The two things not shown to work are exact ordered choice (needs per-case work in phase 5) and
local recovery from a lost opener or an unfinished line. Neither blocks phases 3 and 4. A lost closer is no worse than in JavaScript, so the column-0 token
is optional. Phase 5 should instead rerun the recovery measurements on the full grammar and try to
close the opener, half-typed-line and truncation gaps before phases 8 to 10.

### Corrections to the design

1. Separators must be a named extra (`punct`), and the scanner skips only whitespace before an
   operator (see Design). Anonymous `","` nodes cannot be had.
2. All operator literals are scanner tokens (`ops.h` plus a generic token). The scanner needs the
   list of reserved operators only if generic matches must be refused. The strict `op` builtin
   accepts any operator, so this is not needed now.
3. String text needs `token.immediate(prec(1, …))`, or the comment extra (valid everywhere) swallows
   `"// not a comment"`. A lone `$` is its own token so that `${` wins.
4. A rule that can match the empty string is an error, so `chars` must be `optional(repeat1(…))`.
5. Gap tokens are hidden. Specialized rules should be hidden too, with labelled nodes from phase 7;
   the spike left them visible as `Rule_<classes>`.
6. A lone `...x:R` inside a wrapper lowers to `optional(choice(R[all gaps], R[tighter] (sep R[tighter])+))`.
   A list of one rule (`[k one:R]`) is dropped, since `*R` already reaches a single item.
7. The grammar directory needs its own `package.json` with `"type": "commonjs"`, because this
   repo's is `"type": "module"` and tree-sitter reads `grammar.js` as CommonJS. `tree-sitter
   generate --js-runtime native` avoids node, and was not tried.
8. `trustedDependencies: ["tree-sitter-cli"]` is set in `package.json`. Bun ran its install script
   here without it, but not every Bun version will.
9. Not tested: keywords used as identifiers with `word`, `reserved`, parity over the corpus,
   incremental parsing, and any query.

## Phase 3 results

Code is in `parser-generator/editor/tree-sitter/`: `contexts.ts` (classes, layout orders, the table of
specialized rules and their merging), `lower.ts` (`lowerGrammar`), and for tests `form-interpreter.ts`
(an interpreter of the lowered form over reader output, a sampler and a printer) and
`lower-fixtures.ts` (small `.cst` fixtures checked against the strict matcher). Tests are
`contexts.test.ts` and `lower.test.ts`. `tokens.ts` gained `regexClassId`, so that a pattern regex maps
to a token class by the table's own forms.

**Entry point.** `lowerGrammar(syntax, table, { entry })` returns `{ entry, rules, dropped, stats }`.
The entry is a parameter, so the generator holds no rule name. Everything is plain data and survives
`JSON.stringify`. `rules` is sorted by id.

**The form.**

```text
Form  = seq(items) | choice(alternatives) | repeat(item, min 0|1) | optional(item)
      | token(Token) | separator(cls) | ref(rule id) | field(name, item)
Token = literal(text, word|operator) | class(class id, regex source) | name | operator | text
      | open(wrapper) | close(wrapper) | quote | interpolation-open | interpolation-close
LoweredRule = { id, rule, mode, classes, layout, count, alternatives: { rank, form }[], merged }
```

- `rank` is the alternative's index in its source rule and `count` the rule's alternative count, so
  phase 5 can scale a rank as `100 * (count - rank) / count`. Ranks keep gaps where alternatives were
  dropped. Alternatives are in rank order.
- `separator` sits between every two adjacent entries, because the reader gives each pair a gap
  class. There is none after an `open` or before a `close`, and none inside a string.
- `field` wraps the item of a pattern binding (`name:id`, `...x:R`, `x:re"..."`). For a repeat it
  wraps each element, not the repeat. Names repeat across alternatives. Phase 6 and 7 decide what to
  keep, and nothing is a label yet.
- A `ref` names a specialized rule. Ids are identifier-safe: `Rule__classes` for a rule, `Rule_one__…`
  for a `**R` unit of one entry and `Rule_run__…` for one of several. Specializations that came out
  identical are merged. The survivor has the most classes (ties by id), so its `classes` can list more
  than a merged-away id says, and `merged` lists those ids.
- Tokens are not tied to a generator: `name` is the `id` builtin (names, numbers and character
  literals, reserved words not excluded), `text` is the possibly empty text of a string (so it is
  always inside `optional`), and `class` carries its regex source because several word sets can
  exist. A literal is `operator` when it matches the operator regex of the table, and `word` when it
  matches the name regex. Any other literal throws.

**What it covers, by table row.** Each row has a test in `lower.test.ts` that compares the lowered
form with the strict matcher on explicit and sampled text.

| Row | Lowering and test |
| --- | --- |
| `list(k, a, b)` | Items in the classes tighter than `k` under the rule's layout, joined by the separator of `k`'s group (several when the layout aliases classes). Statement and value layouts, and value called from statement and the other way round, are tested. |
| `...x:R` | `R (sep R)*` with a minimum so that the list holds two entries. A fixed item after it gets what R stops matching, and a second form covers the matcher's rule that a repeat which takes every entry asks nothing of the fixed items after it. |
| `...x:R ...y:*S` | Handled, which the plan did not list: the repeat, then the tail. |
| `...x:*R` | A `ref` to R for the classes from `k` inwards. |
| `...x:**R` | `repeat` of a choice between `Rule_one` (one entry, classes tighter than `k`) and `Rule_run` (two or more, classes from `k` inwards). A list made only of `**R` needs two entries, from one run or two. |
| `...x:(a b)` | `repeat` of the group. |
| `[k one:R]` | Dropped as `one-item-list` in a rule, kept as an alternative of `Rule_one`. |
| wrappers | `(`, `[`, `{`, `<` and `[:`, a wrapper with a rule, a nested list or nothing inside. Unknown kinds throw. |
| lone spread in a wrapper | `optional` for `many`, `**` and groups, required for `*R`. |
| empty wrapper | `open close`. Whitespace, comments and stray separators are the scanner's business. |
| list elsewhere | Two entries at least, enforced by the forms. |
| strings | `quote text? (interpolation-open code interpolation-close text?)* quote`. A `**R` in a string is lowered inline, and its code starts again with every class. |

**Dropped alternatives.** Every alternative of a final rule that is not lowered is in `dropped` with a
reason: `separator-not-in-context` (a list of a kind the input cannot hold), `one-item-list`,
`entry-count` (a `**R` unit cannot hold what the pattern asks, a string with no text at an end),
`no-viable-item`, `no-viable-reference` (the detail names the rule and why its alternatives went) and
`duplicate` (the same form as an earlier alternative of the same rule). A dropped part of an inline
string run has `part` set. Anything that cannot be expressed throws `UnsupportedPattern`, naming the
rule and alternative: the `any` and `*` builtins, `chars` outside a string, items after a spread that
takes every entry, two repeated items, a repeat before `**R`, `*R` or `**R` inside a `,` or `;` list, a
list of only `*R`, a literal that is neither a name nor an operator, a regex with no class in the table
and an unknown wrapper.

**Real grammar** (`entry: 'File'`, 17 ms):

| | |
| --- | --- |
| source rules reached | 44 of 45 (the other, `LinearInterp`, is only read inline in a string) |
| specialized rules | 105 requested, 100 viable, 60 final: 50 rule, 6 `_one`, 4 `_run`, 6 distinct class sets |
| alternatives | 660 considered, 489 lowered, 171 dropped |
| dropped, by reason | `separator-not-in-context` 122, `one-item-list` 31, `entry-count` 15, `duplicate` 3 |
| 306 source alternatives | 20 appear in no specialization (below) |

The 20 are 12 one-item lists (`["" one:Pat]`, `[" " one:Linear]`, `["\n" one:Lens]` and the like, two of them
as `["{\n" one:X]` in a wrapper), one repeated alternative (`["("]` twice in `Lens`), the empty string
`["\""]` in `Pat` (the reader always gives a string a text), `LinearInterp`, which is read inline, and
five that no input can reach in any context: `FnArg` 4 to 7 (a space list holding a colon list, which
the `value` layout cannot produce) and `Derivation` 0 (a `,` list in the tail of a space list, where
`,` is looser). The grammar could lose all of these, and that is left alone.

**Parity.** Over the corpus, 501 of 529 tracked `.lm` files are accepted by the strict matcher
(`File`) and all 501 are accepted by the lowered form (the others are rejected by the matcher or the
reader). The interpreter checks them in about three seconds. A scratch run, not part of the suite,
drew 600 texts from the lowered form of each of the 41 rules that can be an entry (21,299 of them
read back as drawn) and made four damaged variants of each (a gap class swapped, or an event removed):
77,298 variants, of which the matcher accepts 46,425, and the lowered form accepted every one of them.
A second run damaged 5159 variants of small corpus files in the same way, 1937 of them accepted by the
matcher, with no miss. The suite repeats a smaller run over seven rules, plus every fixture. In the
other direction, 2580 of the 21,299 drawn texts (12%) are rejected by the matcher, which is expected:
actions are ignored, and so is the order of alternatives.

**Known gaps.**

- A tail `...x:*R` may cover several entries, which a form cannot tell from one. So `[k ...xs:W
  ...y:*R]` accepts an input that is the tail alone, where the matcher wants two entries. This does
  not occur in the grammar.
- The matcher reads the entries of a `,` or `;` list through a different view, so `*R` and `**R`
  there throw instead of lowering. The grammar has none.
- The first-match order of the matcher is not modelled, only recorded as `rank`.
- Reserved words are not excluded from `name` (the plan already left this for later).
- Run-only rules (`LensOp`, `IfPart`, `LinearOps`, whose alternatives are one-item lists, and
  `LinearInterp`, read inline in strings) have no alternative as an entry, so lowering one as the entry throws. Reach them through a rule that uses
  `**`.

**Corrections to earlier text.**

1. The phase 0 note that a lone spread in a wrapper lowers to `optional(choice(R[all gaps],
   R[tighter] (sep R[tighter])+))` over-accepted. The one-entry case uses the tighter classes, as the
   matcher does: `(a\nb)` is not a `,` list of one entry.
2. `[k one:R]` is not "the one-item tail of `*R`". Under `*R` a single remaining entry is just the
   entry. The one-item form is only a unit of `**R`.
3. The statement that the 98 specializations and 975 alternatives "look workable" is replaced by the
   measured figures above, which are smaller because dead and identical ones go.

## Phase 4 results

Code is in `parser-generator/editor/tree-sitter/`: `emit.ts` (`emitTreeSitter`, a pure function from
`lowerGrammar` output and the token table to `grammar.js`, `src/ops.h` and `package.json`, plus the
`EditorMetadata` type), `make.ts` (the command, and `syntaxFromCst`, which reads a `.cst` the way
`parser-generator/make.ts` does), and `scanner.c`, which now takes its grammar name, operator characters and
entry points from `ops.h`. Tests are `emit.test.ts` and `make.test.ts`. The Laminar metadata is
`src/frontend/laminar-editor.ts`, and `package.json` has the `tree-sitter` script.

**The command.** `bun run tree-sitter -- --out <dir>` (defaults: `src/frontend/laminar.cst` and
`src/frontend/laminar-editor.ts`, and `--grammar` and `--metadata` override them) writes `grammar.js`,
`src/scanner.c`, `src/ops.h` and `package.json`, then runs `tree-sitter generate` in `<dir>`. It never
commits or pushes. `--check` writes nothing: it names the stale files, and it runs `tree-sitter
generate` on the fresh output in a temporary directory, so an undeclared conflict fails the check
too. `--zed-out` exits 2 with a message. When tree-sitter reports a conflict that the metadata does
not declare, the command prints the rule names and the `conflicts` entry to add, and exits 1.

**Emitter choices.**

- Every specialized rule is hidden (`_` prefix). The entry is `source_file`.
- The externals follow the scanner's enum. Literal operators are `alias($._op_i, "text")`, and the
  generic operator is the visible `operator` node.
- Number classes (`decimal`, `hex`) are visible tokens at precedence 2. The name token is `identifier`
  and is the word token. `upper` and `lower` are not tokens of their own, so they accept any name:
  this over-accepts, which the design allows, and it avoids a clash with keywords.
- `true` and `false` are keyword literals. Strings are `string_content`, a run of text, escapes and
  lone `$`. Interpolation opens with `token.immediate("${")`.
- Doc comments are a visible `doc_comment` extra at precedence 2. A `///` in the middle of a line is
  also a doc comment, where the strict reader calls it an ordinary comment. Parsing is unaffected, but
  highlights will differ, so this is a gap for phase 8.
- The scanner template assumes facts that the emitter checks against the table (colon operator, cut
  list, punctuation, angle brackets). A table that differs is refused.
- Ranks are scaled from the source rule's alternative count and applied to multi-part alternatives,
  as the spike found.
- The `field` form prints its item and ignores the name. Phase 6 and 7 replace that case.

**Changes outside the emitter.**

- `parser-generator/json.cst` anchors its number pattern to `re"^[0-9]+$"`. The unanchored form matched
  any leaf containing a digit, so `[a1]` was a number. `parser-generator/json-parser.ts` has the same
  anchored pattern, so the strict matcher used by `json.test.ts` and the tree-sitter tests agrees.
- `lower.ts` reads `id` in a string's text slot as text. The strict matcher reads one name there, and
  text accepts more, which is allowed. json.cst needs it.
- `scanner.c` takes its entry points from `LANGUAGE_NAME` and its operator characters from `OP_CHARS`.
  Its defaults still serve the hand-written test grammar.

**Tests.** `emit.test.ts` builds json.cst and three two-layout fixtures with the real CLI through the
harness and loads them as wasm. Each fixture is checked against the strict matcher probe by probe:
valid texts parse with no `hasError`, invalid ones do not, and everything the matcher accepts is
accepted by tree-sitter. The layout tests check acceptance, not tree shape, because the nodes are
hidden until labels exist (phase 7). `make.test.ts` runs the command for `--zed-out`, an undeclared
conflict, the declared build, determinism, `--check` on fresh, stale and missing output, and a
conflict under `--check`.

**Laminar.** `bun run tree-sitter -- --out <dir>` fails at once with the first undeclared conflict,
`Lens__colon_tight` against several others. A scratch loop that declared each reported set in turn
needed 66 sets (144 rule mentions, largest 7) before `tree-sitter generate` succeeded in 13 s. Nothing
is declared yet, and the grammar has no parity claim. Phase 5 resolves or declares these, and it
should rerun the recovery measurements.

**Known gaps for later phases.** Labels and fields (6, 7). Tree shape is not tested. `upper` and
`lower` are not distinguished (done in phase 5). Mid-line `///` is a doc comment (8). The Laminar
conflict list (done in phase 5). Phase 5 also replaced the name token and the ranking above.

## Phase 5 results

All of `laminar.cst` generates with `bun run tree-sitter -- --out <dir>`.

| | start of phase 5 | end |
| --- | --- | --- |
| accepted corpus files that parse with no `ERROR` or `MISSING` | 454 of 500 | **500 of 500** |
| conflict sets declared | 66 (largest 7 rules) | 25 (largest 4) |
| `parser.c` | 3.76 MB | 3.12 MB, 5581 states, wasm 448 KB |
| `tree-sitter generate` | not measured | 0.14 s |

**Parity.** No file is excluded. The accepted set is what `parseSource` reads without diagnostics (500
of the 529 tracked files). Tree-sitter's leaves also have the same offsets as `scanSource` in every one
of them. To look for a right parse lost to tree-sitter's limit on parallel readings, 5446 random files
that the strict matcher accepts were parsed too, with no error. The tests are
`laminar-parity.test.ts`, with a smaller random run.

**What parity needed.** All 46 failures were one problem: the scanner returned the literal token of a
prefix `-` where an infix `-` was meant. The generic `operator` rule now takes the literal tokens too,
and the gap after the operator tells the readings apart.

**Token fixes.** The review's concern was right: `12abc` and `0xfg` split into a number and a name,
because tree-sitter prefers precedence to length. Number tokens have no precedence now and are
defined first. `////` had the same fault against `///`. Names are three tokens that cannot match the
same text, `upper_identifier`, `lower_identifier` (the word token) and `other_identifier` (a digit
first), instead of one `identifier`. This replaces the phase 4 choice to let `^[A-Z]` take any name.

**Conflicts.** Two passes between lowering and printing reduce them. `subsume.ts` drops an alternative
that an earlier one of its rule covers (41, such as `{ one }` after `{ ...many }`), and narrows one that is
covered in part (59). `factor.ts` moves alternatives that several specializations share into one rule.
Neither changes what is accepted, which `simplify.test.ts` checks against the lowered form on random
and damaged texts. The rest are in `laminar-editor.ts`, grouped by cause. `bun run tree-sitter --
--print-conflicts` prints the full list the grammar needs and names stale and missing entries. It
changes no file.

Reading `Lens` as `Linear` (option 4 under Ambiguity) was tried. It gave 24 sets instead of 25 and the
same recovery, so it is not used.

**Ordered choice.** `Grammar.choicesSource` returns the alternatives that a strict parse took.
`laminar-choices.ts` builds a debug parser with a node per alternative and compares the two, by rule
and source range. Run `bun parser-generator/editor/tree-sitter/measure.ts choices [n]` for a table.

| ranking | choices that differ, corpus (about 72,000) |
| --- | --- |
| spike's ranking, one name token | 18% |
| spike's ranking, upper and lower names apart | 1.75% |
| penalty of 10 per rank, on every alternative | 0.04% |
| the same, with four `priorities` in the metadata | **0** |

Over 14,483 random texts (108,578 choices), 74 differ. In 72 the strict parser matched the same
alternative as tree-sitter first and its action refused it (`x :: ~A.B!e`), which no context-free parser
can see. Two are real, both in deeply nested texts. `a.b := 3` and `r.x := 1` are now assignments.
The debug parser has more rules than the shipped one, so this shows what labelled alternatives will
do, not the shipped parser's hidden choices.

**Coverage.** Of the 306 alternatives, the corpus uses 192 and 64 snippets in `laminar-snippets.ts` add
71. The other 43 cannot be chosen: 19 match nothing (phase 3 counted `LinearInterp`, which strings
do use, as a twentieth) and 24 are always beaten by an earlier alternative. The test fails if a new
alternative is reachable and unused.

**Recovery: not improved.** The phase 0 edits, judged as in phase 0. An item counts if it is still a
top-level node of its own with no error.

| edit | before | after | JavaScript | after, 11 corpus files |
| --- | --- | --- | --- | --- |
| delete a closer | 20% | 20% | 35% | 59% |
| delete an opener | 52% | 55% | 100% | 92% |
| delete a word | 83% | 83% | 100% | 99% |
| delete a mark | 82% | 82% | 100% | 99% |
| half-typed line | 58% | 58% | 72% | 69% |
| stray token | 84% | 84% | 90% | 92% |
| truncate | 100% | 100% | 100% | 100% |

- On the same corpus files the grammar at the start of the phase kept 59%, 93%, 98%, 97%, 72%, 92% and
  100%. So half-typed lines lost three points there and marks gained two.
- The full grammar is a little worse than the phase 0 slice on closers (33%) and words (88%). The
  truncation gap in phase 0 came from the measurement: the root becomes an `ERROR`, but the items
  before the cut are still nodes in it.
- One cause is known. To recover, tree-sitter goes back to an earlier state, and it looks at no more
  than 16 stack entries. Every gap token is an entry, so a function head and two or three unfinished
  statements use them up, and then the root becomes an `ERROR`.
- Tried and dropped: a scanner token for a line at column 0 during recovery (half-typed lines 58% to
  66% on the small file, but closers 59% to 55% and truncation 100% to 93% on corpus files), lists that
  may end after one entry (worse), and a hand-flattened statement list (no change beyond two points).
- `measure.ts recovery` reruns this, with `--control <wasm> <file>` for another grammar.

**Performance.** The largest file (25 KB) parses in 3.5 ms and the whole accepted corpus (422 KB) in
63 ms. Every prefix of three 11 to 15 KB files parses, the slowest in 3.9 ms. 4000 random edits gave
the same tree incrementally as from scratch, with and without errors.

**For later phases.**

- *Phases 6 and 7.* A label on one of the 24 covered alternatives can never appear, and the bindings
  shown are those of the covering one. The generator should report such a label. A label adds a rule,
  so the conflict list will change (the debug parser, with every alternative labelled, needs 39
  sets). `priorities` and conflict ids use positions (`Linear#31`), which move when an alternative is
  added before them. Labels would be steadier keys. `LinearInterp` is lowered in place, so it has no
  rule to label. Keep `laminar-choices.test.ts` passing through flattening.
- *Phase 8.* Leaf names are the three name tokens, `decimal`, `hex`, `char`, `string_content`,
  `comment`, `doc_comment`, `punct` and `operator`. An infix operator is always an `operator` node, even
  one that is a literal elsewhere. Angle brackets are now anonymous `"<"` and `">"` nodes. A `///` in
  the middle of a line is still a `doc_comment`.

**Known gaps.** A word that starts a construct is always the keyword where that construct may start,
so `fn(1)`, `match(1)`, `try(1)` and `throw(1)` as calls, `test(1)` as a whole top-level item and `type
opaque = Int` are errors here and valid to the strict parser. None occurs in the corpus, and a test
lists them. Lifting this means letting each keyword also be a name, at the cost of more conflicts.

## Phase 7 results

All labels are in `laminar.cst`. `laminar-parser.ts` is unchanged, and `laminar-syntax.ts` gained only
`labels`. `bun run tree-sitter -- --print-nodes` prints the current list of nodes, the alternatives they
come from, their fields and what each field can hold.

| | phase 5 | now |
| --- | --- | --- |
| accepted corpus files with no error, and with the leaves of `scanSource` | 500 of 500 | 500 of 500 |
| choices that differ, corpus, debug parser | 0 of 72,248 | 0 of 72,248 |
| labelled nodes that differ from the strict matcher, corpus, **shipped parser** | no nodes | **0 of 33,858** |
| conflict sets | 25 (largest 4) | 30 (largest 7) |
| `parser.c`, states, wasm | 3.12 MB, 5581, 448 KB | 3.69 MB, 5434, 573 KB |
| `tree-sitter generate`; whole corpus | 0.14 s; 67 ms | 0.14 s; 71 ms |

**Checking the shipped parser.** `compareNodes` in `laminar-choices.ts` takes each labelled alternative
that the matcher chose, and requires a node with that name and range and with no field that the
alternative does not bind. The tree may have no other labelled node. Over 5421 random texts (23,280
nodes), 28 texts differ. In 27 an action refused the first match, as in phase 5 (`x :: ~A.B!e`), and
one is a deep nesting. This comparison found two faults that the debug parser cannot show. Tree-sitter
drops the dynamic precedence of a hidden rule with one child in some states only, so `(a, b)/(c, d)`
took the wrong alternative. Such alternatives now have no rank at all, and two more priorities settle
the types.

**What a label names.**

- An alternative with a label is a node, and its bindings are fields. An unlabelled alternative adds no
  node, and its bindings are not printed. When a binding is inside another, only the outer one is.
- On a statement alternative (a nested list or a rule, then a `...x:*R` tail) the label is that of the
  statement. When the head is only a rule, as in `["{\n" value:Term ...body:*Lens]`, the label is that
  of the list with its braces. `statements.ts` explains the pass. A `block` has statements as children,
  with no field, and nothing nests the rest of the block.
- `LinearInterp` is read in place, so its label names the `${...}` alone.

**Checks.** Generation fails on a label that no parse can take, naming the alternative that covers it.
21 of the covered alternatives would otherwise have had a label. Alternatives that share a label must
agree on each field: of the two sets of nodes that it can hold, one must contain the other. The
metadata's `kinds` says which rules count as one kind (`Linear`, `Lens` and `Term` are expressions).

**Metadata.** `priorities` use `Rule#label`. A position is only accepted for an alternative with no
label. Conflict ids use labels too: `Linear_infix_expression` is a node, `Linear_statement` a list of
statements, and `Linear__with_boolean` a part that specializations share, named after its first label.
Only ids such as `Linear__all` and `TypePart_one__none`, which name a context, are as before. Five more
sets are needed because a node such as `Lens_tuple_expression` is reduced before the parser knows
whether it reads a lens or an expression.

**Nodes and fields.** Leaves are as in phase 5. A field may repeat. `expr`, `pat` and `type` stand for
any node of that kind, which includes bare leaves: a name in an expression or a pattern has no node
around it.

| Group | Nodes, with their fields |
| --- | --- |
| Items | `function_declaration` (name, args, ann, body), `const_declaration` (name, value), `signature_declaration` (name, ann; `name :: Type` and `hosted`), `effect_declaration` (name), `type_declaration` (name, args, alias for `=`, backing for `:=`), `impl_declaration` (name, items, one), `derive_declaration` (name, clauses), `wire_clause` (target), `test_declaration` (name, body), `rejects_declaration` (code, message, items), `rejected_items` (items, one) |
| Modules | `import_declaration` (path, alias, exposing), `import_path` (name, parts), `exposed_names` (names), `app_header` (app), `app_platform` (alias, path), `platform_header` (name), `requires_header` (items), `required_value` (name, ann), `required_type` (name, derives), `uses_header` (entries), `uses_entry` (alias, path, modules), `exposes_header` (items), `exposed_module` (name, alias, as) |
| Statements | `block` (lens, only for `{~x}`), `let_statement` (pat, value), `inject_statement` (name, value), `lens_statement` (pat, value) |
| Functions, arms | `function_expression` (args, ann, body), `parameter` (pat, typ), `match_expression` (value, cases), `match_arm` (pat or rest, body), `try_expression` (body, cases), `catch_arms` (cases), `if_expression` (parts), `throw_expression` (value) |
| Expressions | `postfix_expression` (target, then suffixes, or ops in a lens), `arguments` (args), `subscript` (index), `record_arguments` (first, items, one), `infix_expression` (left, op, right), `logical_expression` (left, parts; a run with `not`, `if` or `throw`), `unary_expression` (arg), `copy_expression` (value, or target and ops), `need_expression` (name, suffixes), `lens_expression` (lens), `assignment_expression` (lens, value), `constructor_expression` (of, fn, args), `tuple_expression` (items), `list_expression` (items, tail), `vector_expression` (items) |
| Lens positions only | `call_expression` (fn, or of or target with name; args), `wrapper_expression` (of, args), `dotted_expression` (first, second, parts), `member_call` (name, args), `lens_arguments` (args), `lens_wrapper_arguments` (args) |
| Records | `record_expression` (first, items, one), `record_field` (name, value), `record_update` (name, value), `record_removal` (name), `record_spread` (head, suffixes) |
| Literals | `string` (text, head, interp), `interpolation` (value), `float` (one, two), `boolean` (bool, in patterns) |
| Patterns | `wildcard_pattern`, `constructor_pattern` (of, name, args), `wrapper_pattern` (of, args, fields), `dotted_pattern` (first, second, parts), `pattern_arguments` (args), `wrapper_arguments` (args, fields), `lens_pattern` (inner), `record_pattern` (fields), `field_pattern` (name, pat), `rest_pattern` (rest), `tuple_pattern` (items), `list_pattern` (items, tail) |
| Types | `type_identifier` (text, or name as a part of a longer type), `generic_type` (name, args), `type_arguments` (args), `type_parameters` (args), `lens_type` (left, right, name, args, first, second, parts), `dotted_type` (first, second, parts), `type_segment` (name), `effectful_type` (parts), `effect_set` (name, effects, first, second, more), `effect_name` (name, first, second, more), `function_type` (args, needs, body), `needs` (items), `modified_type` (value), `tuple_type` (items), `record_type` (fields), `type_field` (name, type, value), `union_type` (items), `union_case` (name, args), `rest_type` (rest, first, second, more) |

Things to know when writing queries:

- A call, a field access and `Name.(...)` in an expression are all one flat `postfix_expression`:
  `a.b(c)` has the target `a` and the suffixes `.`, `b` and `(arguments)`. Only a lens has
  `call_expression`. A function that is called is a target or a name followed by `(arguments)`.
- `if` is a flat run in `parts`, with its keywords, and so is `not`. A branch in braces is a `block`.
- One field or one item is in `one` where the grammar has an alternative for it (`{x: 1}`), and in
  `items` otherwise. An `impl` or `rejects` body with one item normally has `items`.
- `punct` nodes and comments are children too, so anchors (`.`) in a query have to allow for them.
- A `let` scopes over the statements after it. In the tree they are its siblings, so in `locals.scm` the
  scope is the `block`, and a name is also visible before its `let`.

A test checks that every path in `laminarCaptures` is a field of a labelled node, for each alternative
that can be reached.

**Golden trees.** 68 cases in `golden/*.txt`, in the layout of tree-sitter's corpus files, with the
text of each leaf. I read each of them. `golden.test.ts` also requires that the strict parser accepts
each case and agrees on the nodes. Update them with
`bun parser-generator/editor/tree-sitter/golden.ts --update`, and read the diff.

**Recovery.** Items kept, before and after, with the same measurement:

| edit | small file | 11 corpus files | 85 corpus files |
| --- | --- | --- | --- |
| delete a closer | 20% to 22% | 59% to 48% | 54% to 54% |
| delete an opener | 55% to 82% | 92% to 88% | 88% to 90% |
| delete a word | 83% to 88% | 99% to 99% | 99% to 99% |
| delete a mark | 82% to 87% | 99% to 99% | 98% to 98% |
| half-typed line | 58% to 66% | 69% to 64% | 78% to 77% |
| stray token | 84% to 84% | 92% to 91% | 93% to 94% |
| truncate | 100% to 100% | 100% to 100% | 100% to 100% |

On the 11 files of phase 5, lost closers and half-typed lines are clearly worse. On the larger sample,
which `measure.ts recovery` now prints as well, nothing moves by more than two points. So the change is
about even, and the 11 files are too few to compare grammars with. The labels alone do not change
recovery. Without the flattening pass the 85 files give 56% for closers and 78% for half-typed lines.

**Known gaps.**

- `{~x}` is a `block` with a `lens` field and no `lens_expression` in it, because one alternative reads
  both.
- `x :: ~A.B!e` is a `lens_type` with the effect in its parts, where the strict parser makes what
  `effectful_type` stands for (see above).
- `~a` and `=a` are both `lens_type`, as `mut`, `once` and `linear` are `modified_type`. The token tells
  them apart.
- Phase 5's keyword gap is unchanged (`fn(1)`, `match(1)` and so on).

## Phase 8 results

`roles.ts` has the capture name of each role, `queries.ts` prints `highlights.scm` from the metadata
(`highlight` in `laminar-editor.ts`, which passes on `laminarKeywords` and `laminarCaptures`), and
`make.ts` writes it.

**Parity.** Over the 500 accepted files, 87,617 spans of `highlightSource` were compared and 13 differ, all
for one listed reason: `scanSource` calls a hexadecimal literal an identifier, and here it is a number.
The 64 snippets (588 spans) add two of the same. Over 1408 random texts (16,072 spans), 86 more are hex
literals, and 59 are in texts with a `let`, `inject` or `lens` outside a block. The web highlighter reads
each top-level line on its own and does not know those words there, and the compiler refuses them.

| Role | Capture | Role | Capture |
| --- | --- | --- | --- |
| `keyword` | `@keyword` | `identifier` | `@variable` |
| `operator` | `@operator` | `function-declaration` | `@function` |
| `punctuation` | `@punctuation` | `parameter-declaration` | `@variable.parameter` |
| `number` | `@number` | `type` | `@type` |
| `string` | `@string` | `field` | `@property` |
| `escape` | `@string.escape` | `comment` | `@comment` |
| `doc-comment` | `@comment.doc` | | |

All are in Zed's list of captures. A theme without a dotted name uses the part before the dot.

**How Zed picks a capture.** Its documentation does not say, so this comes from its source
(`BufferChunks::next`) and tree-sitter's. The innermost captured node wins, and for one node the last
pattern wins. The parity test works out roles the same way, on the real order of `query.captures`, with
Zed's limit of 64 matches (the corpus needs 2). This has not been tried in Zed itself.

**Names have no pattern.** A capture of `ann` or `args.pat` covers a node, and every name inside it has to
take the role, as in `~a` or `Box<b>`. A query cannot say "every name below this node", but the rule
above does it, as long as no name has a capture of its own. So the root is captured as `@variable`, and
so is `ERROR`, which is the root of a badly damaged file. In a tool where the first pattern wins, or
that ignores nesting, this file would look wrong.

**Checks.** Every path has to be a field of a labelled node in each alternative that a parse can take, or
generation fails with the path and the reason (no such rule, literal or binding, a rule with no label, a
binding that is not a field, an alternative that is never taken). It also fails for a field with two
roles, for a field that a capture covers in only some of the alternatives with that label, and for a
keyword that the grammar does not spell out. `resolvePath` is separate from highlighting, so phase 9 can
use it for name paths, and `files` in `queries.ts` is where the other queries go.

**Changes to the parser.** The nodes, conflicts, choices and recovery are as in phase 7. `parser.c` is
3.62 MB and the corpus parses in 69 ms.

- *Doc comments* come from the scanner, which can see that a comment has its line to itself. They now
  agree with `isDocLine`, also after damage, and `x /// y` is a `comment`. The scanner has one bit of state
  for this. A gap token now follows the doc comments that its gap starts with.
- *Escapes* are `escape_sequence` nodes in `string_content`. One golden tree changed. `treeText` shows the
  text of a node that has text of its own.
- `>` is both a bracket and the end of `={...}>`. The generator finds such a clash and prints
  `(function_type ">" @operator)` after the general pattern.

**`true` and `false`.** They were already keywords in match arms. They were identifiers only as a whole
parameter (`fn f(true)`), where the web highlighter had two roles for one word and chose neither. A word
that the grammar matched as a keyword now wins there, with a test in `test/highlight.test.ts`.

**Damaged files.** With the edits of the recovery measurement on the 11 corpus files, these shares of
the items away from the edit look exactly as before (`measure.ts highlights`):

| closer | opener | word | mark | half-typed line | stray token | truncated |
| --- | --- | --- | --- | --- | --- | --- |
| 94.3% | 99.0% | 99.9% | 99.8% | 95.3% | 98.1% | 100% |

An unfinished `const x =` or `import a as` still changes some roles in the next item, and an unfinished
string takes the rest of the file. Tests list these.

**Known gaps.**

- `app`, `derives`, `effect`, `exposes`, `hosted`, `platform`, `requires`, `resource` and `wire` are not in
  `laminarKeywords`, so neither highlighter shows them as keywords.
- Brackets, commas and `${` all have the one `punctuation` role, though Zed has finer names.
- About one random edit in 10,000 gives another tree incrementally than from scratch. The same edits did
  so before this phase, which corrects the claim of phase 5 (it tried 4000).

## Phase 9 results

Code is in `parser-generator/editor/tree-sitter/queries.ts`, which prints brackets, indents, locals,
outline, tags and runnables through the same `files` table and `resolvePath` as highlights. Its input
types are `QueryMetadata` in `emit.ts`, and the Laminar values are `queries` in
`src/frontend/laminar-editor.ts`. Tests are `other-queries.test.ts`, and `make.test.ts` now lists all
eight query files for `--out`, `--zed-out` and `--check`.

| File | Source | Captures and output |
| --- | --- | --- |
| `brackets.scm` | Wrapper pairs, angle brackets, `${` and `}`, and the string quote, from the token table. Each pair is printed for each labelled node that holds both of its delimiters. | `@open`, `@close`. 50 patterns. |
| `indents.scm` | The same pairs, except quotes: `(label open close @end) @indent`. | `@indent`, `@end`. |
| `locals.scm` | `scopes` (labels), `definitions` (paths through `resolvePath`), and `localName`, the named leaf that a name is. | `@local.scope`, `@local.definition`, `@local.reference`. |
| `outline.scm` | `items`: functions, constants, types, impls, signatures, effects and tests, each with a name path and an optional context token. | `@item`, `@name`, `@context`. |
| `tags.scm` | The same items. | `@name` and `@definition.function`, `.constant`, `.type`, `.class` (impl), `.interface` (effect). |
| `runnables.scm` | `runnables`: `test` blocks, with a tag. | `@run` and `@name` on the name text (phase 10), and `(#set! tag laminar-test)`. |
| `injections.scm` | Nothing. | The header only. |

**Zed's documentation.** The page at zed.dev/docs/extensions/languages confirms the captures for
brackets (`@open`, `@close`), indents (`@indent`, `@end`), outline (`@item`, `@name`, `@context`) and
runnables (`@run`). It does not mention `locals.scm` or `tags.scm`, and it marks `#set! tag` as TBD. So
locals use tree-sitter's own `@local.*` names and tags use tree-sitter's tag kinds. `laminar-test` is the
tag that the Zed Gleam extension's `tasks.json` expects. Whether Zed reads `tags.scm` is not documented,
so the file goes to the Zed directory as the table says, and Zed ignores it if it does not use it.

**Validation.** Every binding path goes through `resolvePath`, so a bad one fails generation with its
name (for example `Linear[let].pat.nothing`). A scope must be a labelled node, `localName` a named leaf,
and an item's name a direct field of its node. A context must be a token of the item's node. `resolvePath`
and the context check have tests for each message.

**Locals and `let`.** A `let` is a sibling of the statements after it, so its scope is the enclosing
block. That is acceptable for an editor, with these limits. The query gives no order, so the test
resolves references itself, with a definition in effect from the end of its statement. Under that rule
`let x = 1; let x = x + 1; x` resolves as expected, and a use before its `let` is not bound to it. A
resolver that ignores position would bind `let x = x` to the new `x`, and would bind an earlier use to
the later `let`. Zed's resolver was not checked.

**Fixtures.** `other-queries.test.ts` has 20 tests, with these checks:

- Every query compiles against the built parser, and `injections.scm` captures nothing.
- Brackets pair `Box<Box<a>>` as `<Box<a>>` with `<a>`, and `"p ${g("q")} r"` with its interpolation,
  the call's parentheses, the parameter's and the inner string.
- Indents give the function, the call's arguments, a record and the body block, and an unclosed block
  closes at the missing `}` that the parser inserts at the end of the file.
- Outline lists ten items in source order, with the two items of an impl inside it, and the context of
  each. Tags give each item its kind.
- Runnables capture `adds` and `subtracts`. An empty test name has no text, so it is not captured.
- Locals: parameters (including a tuple), let and match-arm patterns are definitions in the right scope,
  and resolution covers shadowing, a use before a `let`, and a match arm's `z`.

**Corpus.** All 500 accepted files run through every query without an exception. The outline has 2028
items, of which 6 are in a block or in a `rejects` body. The other 2022 equal the strict parser's
top-level and impl declarations, by kind (`fn` with a name, `const`, `type`, `nominal`, effects,
signatures, `test` and `impl`). The strict parser lists a top-level `fn` without a name as a function
expression, which is not a declaration, and the outline does not list it either.

**Known gaps.**

- Bracket pairs come from sibling patterns, so two openers under one node could pair across. The
  fixtures and the corpus did not show it, but nothing checks it.
- Definitions go two levels into a pattern (tuple, list and constructor items). A deeper name is not a
  definition, and a reference to it is unresolved.
- A reference is any lowercase name, so a field after `.` or a record field name counts as one.
- Outline has no `@annotation`, so doc comments are not shown with their item.
- Runnables capture the name with `@run` and with `@name`, which a task reads as `ZED_CUSTOM_name` (phase 10).

## Phase 10 results

Status: **applied locally, awaiting a trial in Zed.** On 2026-12-23, after approval, the patches were
applied on a local `tree-sitter-generated` branch in each repository: `b923b32` in
`tree-sitter-laminar` and `bdb0a12` in `zed-gleam`, which pins it. `--check` passes against both and
all 68 corpus cases pass. Nothing was pushed. The rest of this section records the rehearsal.

**What is in this repo.**

- `make.ts` and `emit.ts`: the command writes `package.json` only where there is none, or over one
  that it wrote itself (its `generatedBy` key). Any other `package.json` is left byte for byte. A
  `"type": "module"` there fails before anything is written, with a message, and so does invalid
  JSON. `--check` follows the same rule. Six tests in `make.test.ts`.
- `scanner.c`: `strchr` is replaced by `in_chars`, which returns false for NUL and for anything at or
  above 128, as `strchr` did at both call sites. A test in `scanner.test.ts` fails if the built wasm
  imports a function that the wasm runtime does not provide (the CLI's own build also refuses one).
- `queries.ts`: a runnable's name is captured as `@name` on the same node as `@run`, so a task can read
  `ZED_CUSTOM_name`. `other-queries.test.ts` checks both captures.
- `spikes/tree-sitter/` is deleted. Nothing else referred to it. Its phase 0 measurements are
  reproduced for the full grammar by `measure.ts perf` and `measure.ts recovery`, and the conflict
  count by `--print-conflicts`. The 23-rule slice figures cannot be rerun.
- `docs/tree-sitter-workflow.md` is the procedure for the editor: generating, testing, committing in
  the grammar repository, pinning, reinstalling the dev extension, `--check`, new conflicts, labels,
  goldens and the origin warning. `docs/architecture.md` links to it.

**Patch sets.** Rehearsal branch `laminar-generated` in each clone, made from the real HEADs
(`6e70b3c` for `tree-sitter-laminar`, `f6fd8d2` for `zed-gleam`). The rehearsal hashes are
`b89239c240e4959eb7c391fd566b404a76c18484` and `274fde24e3d6b11c44b9bb21a2bdc55fe83b6792`. The patches are in
`/Users/jared/.claude/jobs/ee5bad93/tmp/rehearsal/patches/`. `apply-to-real-repos.sh` in the same folder
checks the preconditions and prints the plan by default. With `--apply` it makes the two commits on
branch `tree-sitter-generated`, pins the real grammar hash in `extension.toml`, and runs the `--check`.
Applying the patches to fresh clones gives trees identical to the rehearsal, so the patches are the
rehearsal's content.

**Files each real repository would change.**

`tree-sitter-laminar` (61 files: 9 added, 16 modified, 30 deleted, 6 renamed):

- Added: `src/ops.h`, `queries/brackets.scm`, `queries/indents.scm`, `queries/outline.scm`,
  `queries/runnables.scm`, `test/corpus/ambiguous.txt`, `test/corpus/items.txt`,
  `test/corpus/patterns.txt`, `test/corpus/types.txt`.
- Modified: `grammar.js`, `src/parser.c`, `src/grammar.json`, `src/node-types.json`, `src/scanner.c`,
  `src/tree_sitter/array.h` (header from the new CLI), `queries/highlights.scm`,
  `queries/injections.scm` (now the generated header only), `queries/locals.scm`,
  `queries/tags.scm`, `test/corpus/functions.txt`, `test/corpus/statements.txt`,
  `test/corpus/strings.txt`, `tree-sitter.json` (file-types), `package.json` (`build-wasm` removed,
  `tree-sitter-cli` pinned to 0.27.3), `package-lock.json` (one entry).
- Renamed: `bindings/python/tree_sitter_gleam/*` to `tree_sitter_laminar/` (4 files, which
  `setup.py` already names); `bindings/swift/TreeSitterGleamTests/TreeSitterGleamTests.swift` to
  `TreeSitterLaminarTests/TreeSitterLaminarTests.swift` (which `Package.swift` already names);
  `bindings/swift/TreeSitterLaminar/gleam.h` to `tree-sitter-laminar.h`.
- Deleted: `grammar-gleam.js`, 19 Gleam corpus files (`test/corpus/*.txt` except the four kept above and
  the three added), `test/highlight/*.gleam` (10 files), `test/tags/*.gleam` (2 files).

`zed-gleam` (10 files modified, none added or deleted):

- `extension.toml`: the `commit` pin only.
- `languages/laminar/`: `brackets.scm`, `highlights.scm`, `indents.scm`, `injections.scm`, `locals.scm`,
  `outline.scm`, `runnables.scm`, `tags.scm` (generated, identical to the grammar's `queries/`), and
  `tasks.json`.
- `config.toml` is unchanged. Nothing in it is wrong for Laminar.

`git diff --stat`: `tree-sitter-laminar` 61 files, 146078 insertions, 27011 deletions (most of it is
`parser.c`). `zed-gleam` 10 files, 245 insertions, 251 deletions.

**Tree-sitter ABI and Zed's build.** The pinned commit (`5b6f949`), HEAD and the new output are all
ABI 15 (`LANGUAGE_VERSION 15`). The new CLI, 0.27.3, emits ABI 15 too, so the ABI does not change. Zed
does not run the tree-sitter CLI. Its `compile_grammar`, in `crates/extension/src/extension_builder.rs`,
runs WASI SDK clang with `-fPIC -shared -Os`, `-Wl,--export=tree_sitter_<name>`,
`-Wl,--max-memory=4294967296`, `-I src`, `src/parser.c`, and `src/scanner.c` if it exists. It checks no
ABI. Whether Zed's runtime accepts ABI 15 was not read from source, and the existing pin (ABI 15) is the
evidence that it does. The grammar's wasm, built with those flags, imports `calloc`, `free` and `strcmp`
as functions, plus memory, table and globals. Zed's WASI SDK pin is 34. The local clang is another version,
so the result is close to Zed's build, not identical.

**libc in the scanner.** Tree-sitter's wasm runtime does not export `strchr`. The CLI's own wasm build
reports the symbols that a Wasm parser may use: `calloc free iswalnum iswalpha iswblank iswdigit
iswlower iswpunct iswspace iswupper iswxdigit malloc memchr memcmp memcpy memmove memset realloc strcmp
strlen strncat strncmp strncpy towlower towupper`. The `lib/src/wasm/stdlib-symbols.txt` file in the
tree-sitter repository could not be fetched (404 on `master` and on `v0.27.3`), so this list comes from
the CLI and the web runtime's exports, which agree. In this build the old `strchr` call compiled to a
`memchr` import, which the runtime provides, so the old scanner would probably have loaded. It was
replaced anyway, because it depended on the optimiser. The CLI's wasm build refuses a scanner that
uses a symbol outside that list: a probe with a `strtol` call failed with `Missing symbols: strtol`. So
`scanner.test.ts` fails loudly for such a call, and the check is not only a symbol-name test. Whether
Zed's host provides the same list was not verified.

**tasks.json.**

Before:

```json
[
  { "label": "laminar test", "command": "laminar", "args": ["test"] },
  { "label": "laminar test $ZED_SYMBOL", "command": "laminar",
    "args": ["test", "--", "--test-name-filter=$ZED_SYMBOL"], "tags": ["laminar-test"] }
]
```

After:

```json
[
  { "label": "laminar test $ZED_FILENAME", "command": "laminar", "args": ["test", "$ZED_FILE"] },
  { "label": "laminar test $ZED_CUSTOM_name", "command": "laminar",
    "args": ["test", "$ZED_FILE", "--filter", "$ZED_CUSTOM_name"], "tags": ["laminar-test"] }
]
```

The old first task ran with no file, and `laminar test` requires one. The old second task passed
`--`, `--test-name-filter=`, which the CLI does not take. Checked with the CLI:
`laminar test examples/language/flow.lm --filter "nested lens"` runs one test and passes. The test name comes
from `ZED_CUSTOM_name`, which Zed documents as the form for non-`run` captures. Zed's documentation
does not show a worked example, so this was not seen in Zed.

**Verification (in the rehearsal clones unless stated).**

- `bun run tree-sitter -- --out <clone> --zed-out <zed clone>/languages/laminar` ran and wrote 11 and 8
  files. `--check` on the clone reports up to date. `tree-sitter generate` ran in the clone with the
  worktree's pinned CLI.
- Corpus: `test/corpus` holds the 68 golden cases in 7 files, one per golden file. Expectations were
  recorded with `tree-sitter test --update` and then checked. The golden trees are in the other layout
  (not s-expressions), so they were not copied. `tree-sitter test` passes 68 of 68, and no expectation
  contains `ERROR` or `MISSING`.
- Files: all 529 tracked `.lm` files were parsed one at a time. The 500 that the strict parser accepts
  all parse with no error node. The 18 files with error nodes are all among the 29 that the strict parser
  rejects. Eleven strictly rejected files parse cleanly, which the design allows (over-acceptance).
- Queries: each of the 8 files loads with `tree-sitter query` against a real file. A query with an
  unknown node name fails the same check. The eight `zed-gleam` copies are byte-identical to the grammar's.
- Runnables: `tree-sitter query runnables.scm examples/language/flow.lm` gives `run` and `name` captures with the
  test names (`inc`, `nested lens`, `incfst`, `idf`).
- Rust: `cargo check` and `cargo test` pass in the clone (the doc test parses Laminar source).
- Python: `binding.c` and `__init__.py` compile, and the paths `setup.py` names exist after the rename.
  Not built: the package was not installed.
- Not verified: Go (`go vet` stops at a missing `go.sum`, and fetching needs network), Node (`node-gyp`
  not run), Swift (not built). `npm ci` was not run; the lockfile was changed by `npm install
  --package-lock-only`, which touched one entry.
- In this repo: `make.test.ts` 17 pass, `scanner.test.ts` 8 pass and 1 pre-existing `test.if` skip,
  `other-queries.test.ts` 20 pass. `bun test ./parser-generator/ ./test/highlight.test.ts`: 441 pass, 0
  fail. `bun run typecheck` and `bun run format:check` pass.

**Metadata that needs the user's decision.** These were left as they are, because they are the user's
statements about authorship and location.

- `tree-sitter.json` `authors` (two people with email addresses), `links.repository`
  (`laminar-lang/tree-sitter-laminar`), `bugs` and `homepage` in `package.json`.
- `package.json`: `author` (Jonathan Arnett), `repository`, `bugs` and `homepage`, which point to
  `J3RN/tree-sitter-laminar`. This does not match `tree-sitter.json`, `Cargo.toml`, `pyproject.toml` or
  `go.mod`, which use `laminar-lang`. Pick one.
- `package.json` `peerDependencies`: `tree-sitter ^0.21.0`, which is older than the runtimes used here.
- `package.json` `tree.file-types` is now `lm`. Its `injection-regex` (`^laminar$`) is kept.
- `tree-sitter.json` `version` and `license`; `package.json` `keywords` and `nan`/`node-gyp`/`prettier`
  (whether prettier still checks `grammar.js`, which was not run).
- `.github/workflows/generate-parser.yml` runs `npx tree-sitter generate` on each push to `main` and
  pushes a commit to it. With generated output committed, this is at odds with the generator. Remove it,
  or change it to run `--check`. This is a decision for the user, and it is the workflow most likely to
  push to the wrong place.
- `README.md` still describes the hand-written grammar ("largely based on the Laminar parser itself")
  and was not edited.
- `zed-gleam` `extension.toml`: `authors` and `repository` (`laminar-lang/zed-laminar`) are untouched.
- The `test/integration` directory and the scripts `scripts/integration_test.sh` and
  `scripts/parse_repo.sh` name `laminar-lang/*` repositories. Left as they are.

**Known gaps.**

- Zed has not been run. The dev extension has not been reinstalled, and the pinned grammar has not been
  fetched and built by Zed. This is the trial that the plan asks for.
- The rehearsal hashes differ from the real ones, which exist only after the grammar commit. The apply
  script handles this, but the patch files still carry the rehearsal hash in `extension.toml` until it runs.
- Zed's `tags.scm` support is not documented. Zed ignores the file if it does not use it.
- `tree-sitter.json` has no entries for `brackets`, `indents`, `outline` or `runnables`. Zed reads those
  from its own language directory, and the tree-sitter CLI schema was not checked for them.
- The corpus expectations were recorded from the grammar, so they confirm the current behaviour, not a
  review of each tree. The golden trees, which were read in phase 7, are the reviewed record.
- The phase 5 keyword gap is unchanged: `fn(1)`, `match(1)` and similar keyword-named calls are errors.
- The real `tree-sitter-laminar` checkout has an untracked `laminar.dylib`, which the commit leaves alone.
- Early in the work, a plain `git status` ran in both real repositories. It can refresh the index stat
  cache but changes no content, and every later check used `--no-optional-locks`.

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
Staying is recommended, because Zed already pins it. It only affects phase 10. Phase 10 is prepared for staying. The user has not yet decided.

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

The [language server](../done/language-server-plan.md), formatter, semantic tokens, and replacing the strict
parser or web highlighter.
