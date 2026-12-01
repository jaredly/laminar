# Plan: parser error recovery and permissive syntax highlighting

Status: implemented initial recovery/highlighting release (2026-11-29).

The original design below is retained for context. Implementation now provides:

- `src/parse.ts`: `parseSource` returns ordered valid/invalid items, shared diagnostics,
  missing/skipped recovery markers, and completion status. Compilation and test
  checking reject reports with any parse diagnostic or incomplete work before
  constructing a checker. Type-error recovery for syntactically valid files remains.
- `readLinesTolerant` in `parser-generator/lexer.ts` shares the strict reader's logic,
  maintains an opener stack, and handles extra/ancestor closers, EOF insertions,
  bounded malformed character literals, and unknown Unicode code points. Unclosed
  strings/interpolations/comments preserve prior items and mark the suffix incomplete.
  Default limits are 128 reader levels, 100,000 reader steps and 200 repairs.
- Nested diagnostic recovery initially covers explicitly separated `match` and
  `catch` arms. It strictly parses each intact arm after the enclosing item fails
  and discards that item's AST. Existing common-mistake explanations are reused;
  block sequencing and comma-separated recovery remain future extensions.
- `scanSource` emits lossless raw lexical events. `src/highlight.ts` exports
  `highlightSource`, backed by an independent bounded evaluator and generated
  `src/frontend/laminar-syntax.ts`. The playground's CodeJar callback colors buffers
  synchronously without compilation. Role bindings and selectors live in the validated
  companion `parser-generator/highlight-metadata.ts`; regenerate both tables with
  `bun run laminar-parser`. No AST action or checker is imported by this path.
- Parse reports retain 20 primary diagnostics plus a truncation notice by default.
  Item count and grammar matching also have independent limits, with incomplete
  reports on exhaustion. Highlight grammar work defaults to 50,000 steps and always
  retains full-buffer lexical fallback.

Decisions: recovery remains a sidecar; no AST holes or inferred missing-close
boundaries are introduced. Highlight captures use named binding paths, optionally
selected by a distinctive literal, rather than action-source inspection or numeric
alternative indexes. Distinctive declaration prefixes (the explicit `fn` selector)
retain priority over broad expression patterns that would only fail inside semantic
actions; this keeps incomplete function declarations colorable. Other complete
matches use grammar order, and tied conflicting partial captures stay generic.
The editor adapter is synchronous, so stale-response versioning
is not needed. Phase 5 remains a future decision gate.

Validation includes raw-span checks for every prefix and middle edits of representative
programs, delimiter mutations, all six active wrapper pairs, EOF damage, Unicode,
CRLF, diagnostic caps, reader/matcher limits, grammar reconciliation, metadata
validation, and action/checker independence. Local warm-run measurements for 300
small definitions: strict/tolerant reading both approximately 0.5–0.6 ms, parse reports
approximately 6 ms, highlighting approximately 9 ms. Malformed nested matches at
depths 10/20/40/80 took approximately 13/21/63/121 ms; these are local measurements,
not performance guarantees.

Verification: the full `bun test` suite passed with 4,589 tests passing and 485
skipped (Zig caches redirected to writable temporary directories); TypeScript
checking and `vite build web` passed. Focused parser/highlighting checks were rerun
after the final lexical and capture refinements (221 focused tests passing). A further
480 malformed prefixes and insertions passed a source-span and diagnostic-reference audit.

## Recommendation

Keep the structural lexer and generated grammar. Support three separate contracts:

- **Strict parsing:** produces an AST only for accepted syntax.
- **Diagnostic recovery:** explains malformed source and preserves intact items.
- **Permissive highlighting:** produces source labels for arbitrary editor buffers;
  it requires neither an accepted program nor a valid AST.

Generate an action-free highlighting description from the same grammar and evaluate
it with a separate permissive evaluator. Share pattern definitions and lexical rules,
not the strict parser's success contract. Add recovery in stages:

1. Parse all intact top-level items and collect their syntax diagnostics.
2. Recover conservatively from structural lexer errors, preserving explicit evidence
   of missing delimiters and skipped source.
3. Recover within selected repeated constructs to find more errors in one item.
4. Deliver lexical fallback plus grammar-guided highlighting, independently of AST
   construction and checking.
5. Add a small set of common-mistake productions. Consider expression holes or
   general repair search only when editor features justify them.

The first milestone is useful on its own: two malformed definitions separated by
valid definitions should produce two diagnostics in one run. Recovery must never
turn a malformed program into an executable program.

## Existing architecture and related work

- [lexer.ts](../../parser-generator/lexer.ts) is a structural reader, not just a
  token scanner. `readUntilCloser` and `addToWrapper` build wrappers and lists;
  separator precedence is `newline`, `;`, `,`, space, `:`, adjacency. Strings and
  interpolation have their own nested reading behavior. There is no general
  indentation grammar here.
- `readLines` reads the entire source before returning top-level nodes. An extra
  closer, missing closer, malformed character literal, or unterminated string can
  stop that process. Structured `LexError` diagnostics now carry source ranges;
  tolerant reading must preserve those diagnostics while continuing where possible.
- [grammar-lexer.ts](../../parser-generator/grammar-lexer.ts) matches patterns
  against those trees. `Grammar.parse` returns success or a structured `Failure`
  tree, tries alternatives in order, and executes semantic actions on successful
  matches. Actions can also throw. Failed rule/node matches and synthetic tree
  views are already memoized within a parse call.
- [laminar.cst](../../src/frontend/laminar.cst) defines `TopItem`, `FileItem`,
  expressions, patterns, types, and repeated children. The generated
  [laminar-parser.ts](../../src/frontend/laminar-parser.ts) uses the shared matcher.
- [frontend.ts](../../src/frontend.ts) mixes parsing and checking in `analyze`.
  The current code collects problems across intact top-level items, uses
  [syntax-errors.ts](../../src/frontend/syntax-errors.ts) to explain failures, and
  tracks failed definitions to limit downstream errors. Lexical failure still stops
  structural reading. The AST has no general error/hole variant.

The [better errors plan](error-messages-plan.md) already proposes shared diagnostics,
spans, common-mistake productions, and recovery between top-level items. Reuse that
work rather than creating a second diagnostic system. This proposal expands its
recovery design: that plan deliberately stops on lexer errors and excludes recovery
inside an item. Its observation about missing matcher memoization is historical;
the current matcher already caches failures and views. Re-measure before changing it.
Since the original draft, shared diagnostics, reader `end` spans, action faults,
and top-level error collection have landed. Reuse
[diagnostics.ts](../../src/diagnostics.ts) and the existing syntax explanation and
checker recovery work. The phases below describe target behavior; audit what is
already present before implementing missing pieces. Richer type errors remain
separate work.

## Common approaches and the choices here

| Approach | How it works | Advantages | Costs and fit for Laminar |
| --- | --- | --- | --- |
| Panic mode / synchronization | Abandon the failing construct and resume at a known boundary. | Simple, predictable, limits cascades. | Loses detail inside skipped source. Best starting point: intact top-level sibling nodes are already boundaries. |
| Local repair / phrase-level recovery | Insert an expected token or delete an unexpected one when nearby syntax supports that repair. | Retains more surrounding structure. | Can guess wrong. Separator edits can reshape Laminar's structural tree; start with delimiter repairs in the reader, not arbitrary grammar-token insertion. |
| Error productions | Recognize a common invalid form and attach a tailored diagnostic. | Good explanations and targeted recovery. | Requires maintained cases and careful alternative ordering. Useful for missing `=`, wrong arm arrows, and incomplete conditionals. |
| Error nodes and missing nodes | Represent damaged or absent syntax explicitly in the returned tree. | Preserves context for editors and makes damage observable. | A representation strategy, not a recovery algorithm by itself. Use a recovery sidecar first; defer adding holes to every AST visitor. |
| Minimum-cost repair search | Search candidate insertions/deletions and rank repairs by cost and subsequent parse progress. | More systematic than ad hoc heuristics. | Substantial machinery and budget control. LR algorithms such as CPCT+ are not drop-in replacements for this tree matcher. Defer. |
| Separate tolerant/incremental parser | Maintain an editor-oriented syntax tree, potentially using an existing parsing framework. | Can support navigation through incomplete code and incremental updates. | Grammar duplication or a parser migration. Incrementality alone does not provide recovery. Revisit only for broader tooling needs. |

These techniques can be combined. Panic mode and error productions are described
in [Crafting Interpreters](https://craftinginterpreters.com/parsing-expressions.html).
[Chevrotain's recovery documentation](https://chevrotain.io/docs/tutorial/step4_fault_tolerance.html)
illustrates single-token insertion/deletion and resynchronization. The relevant
lesson is to prefer a small, well-supported repair before discarding a larger region.

[Tree-sitter's syntax-tree documentation](https://tree-sitter.github.io/tree-sitter/using-parsers/queries/1-syntax.html)
distinguishes unrecognized source (`ERROR`) from inserted, zero-width missing tokens
(`MISSING`). Adopt that distinction without assuming we need Tree-sitter itself.
[Laurence Tratt's CPCT+ explanation](https://tratt.net/laurie/blog/2020/automatic_syntax_error_recovery.html)
describes repair-sequence search over LR parser state; applying the same idea here
would require a new search model for structural trees.

## Result contract and compiler behavior

Introduce a platform-neutral parsing entry point separate from checking. Illustrative
names, to align with the shared diagnostic implementation:

```ts
type Span = { start: number; end: number }; // half-open UTF-16 source offsets
type Recovery =
    | { kind: 'skipped'; span: Span; diagnosticId: number }
    | { kind: 'missing'; expected: string; at: number; diagnosticId: number };
type ParsedItem =
    | { kind: 'valid'; span: Span; value: TopItem }
    | { kind: 'invalid'; span: Span; diagnosticIds: number[] };
type ParseReport = {
    items: ParsedItem[];
    diagnostics: Diagnostic[];
    recoveries: Recovery[];
    complete: boolean; // false if a work limit or unrecoverable suffix stopped parsing
};
```

`Diagnostic` is the shared shape in `src/diagnostics.ts`. An invalid item
can have a structurally repaired tree internally, but never a normal `TopItem` in
this API. Keep invalid entries in source order rather than silently filtering them
out: a consumer must not accidentally attach a declaration to a later implementation
across a skipped item. A completely inspected malformed file can have `complete: true`;
that flag does not mean the program is valid.

- Existing strict reader and grammar APIs retain their behavior; add tolerant APIs
  rather than globally weakening success or changing grammar acceptance.
- `checkSource` and `checkTests` obtain a parse report first. If there are any parse
  errors, or parsing is incomplete, report failure before starting the checker or
  lowering. No partial evaluation, backend execution, or successful build output.
- CLI and playground can display the collected diagnostics through the same
  browser-compatible representation. Preserve `CompileError` compatibility while
  adding an aggregate diagnostic payload as described in the better-errors plan.
- This proposes parsing completely before type checking starts. A type error in an early item
  must not hide a syntax error in a later one. Continuing type checking after parse
  errors can instead reuse the existing failed-name handling, but is not required
  by the parsing/highlighting APIs. Preserve current checker-recovery behavior if
  retaining the mixed analysis path; changing that policy is a separate decision.
- `rejects` remains a type-checking assertion. A syntax error inside it is a parse
  error for the source file, never a successful rejection test.

Use real end positions, including quotes and closing delimiters. Reuse reader `end`
fields and ensure synthetic matcher views and recovery ranges have accurate spans.
Do not derive ends from `stringify`, which normalizes the source. Missing syntax
gets a zero-width span; skipped source gets its actual range. Related labels can
point to an opener. Keep recovery markers outside the strict `Node` union initially
to avoid forcing all reader clients and grammar actions to handle new node kinds.

## Permissive highlighting: a separate grammar evaluator

Highlighting is required scope, not contingent on eventually producing partial ASTs.
Its output is a list of source spans with syntax roles. A half-written function can
have useful keyword, function-name, and parameter labels even though no valid
`TopItem` exists. Type checking and name resolution are unnecessary for this contract.

### Options and recommendation

| Implementation | Assessment |
| --- | --- |
| Lexical labels only | Necessary fallback and a useful first delivery. Cannot reliably distinguish identifier roles such as a parameter declaration, field, or type reference. |
| Instrument the normal AST parser | Shares traversal, but couples coloring to semantic actions and complete matches. A failed enclosing rule must not erase all useful labels. Avoid making this the primary highlighting API. |
| A separate evaluator over generated grammar patterns | Recommended. Shares language syntax while allowing partial matches, label capture, and independent budgets without constructing AST values. |
| Generate a wholly separate editor-parser grammar | Possible later, but translation and grammar equivalence become additional work. Not required to deliver span labels. |

There is a natural generation seam: [toFile.ts](../../parser-generator/toFile.ts)
receives `RawRule` options with separate `pat` and `res` fields, and emits pattern
constructors plus action functions. Extend generation to also emit an action-free
pattern table and highlight metadata, consumed by a dedicated evaluator. It may be
an interpreted table initially; duplicating the generator's matching code is not
required. Keep strict and highlighting outputs generated together and test them
for structural agreement. The highlighting module must not import AST actions or
runtime helper code just to obtain the patterns.

If factoring out a common pattern IR is useful, share only syntax recognition
primitives, traversal, and span bookkeeping. Keep acceptance, recovery scoring,
capture selection, and caches specific to each evaluator.

### Preserve source tokens before trying to understand structure

The current reader tree is insufficient as the sole highlighting input: it discards
separators, decodes strings, and normally skips comments. Introduce a lossless token
or source-event stream alongside structural reading. Retain raw half-open UTF-16
ranges for identifiers, operators, delimiters, separators, string segments, escapes,
interpolation boundaries, comments, whitespace, and otherwise unknown source.
Share the language's lexical rules rather than maintaining a second set of regexes.

This scan always advances and covers the entire buffer, even when structural reading
stops. It can label an unterminated string/comment through EOF according to lexical
state; that is useful highlighting, not a claim that following text is executable
code. An editor-only newline heuristic may be considered later, explicitly separate
from language validity. Preserve original ranges through string escapes and decoded
characters; never calculate highlight spans from AST values or pretty-printed trees.

Build baseline lexical labels first. Apply grammar labels only where structural or
partial matching has enough evidence. If a region cannot be structured, keep its
lexical labels. A malformed wrapper must not prevent all earlier tokens from being
colored, nor prevent scanning the rest of the buffer.

### Highlight roles need declarative metadata

The grammar encodes syntax, but arbitrary JavaScript actions contain information
that cannot safely be recovered by the generator. Binding names such as `name` are
not sufficient to decide a highlight role across all rules.

Add a small declarative capture mapping for rule occurrences/binding paths, either
as grammar annotations or a companion configuration validated against the grammar.
Prefer named binding paths and explicit option identifiers where needed over fragile
numeric alternative indexes. Select the exact annotation syntax during implementation;
do not analyze action source or execute actions to discover captures.

Initial roles: keyword, operator, punctuation, number, string, escape, comment,
identifier, function declaration, parameter declaration, type name/reference, and
field name. Map roles to theme colors outside the parser. Derive candidate keyword
spellings from grammar literals/configuration, but require role/context metadata:
not every literal is a keyword and contextual words need not be keywords everywhere.
Lexical categories must also respect Laminar's character, numeric, and operator rules.

### Partial matching and ambiguous alternatives

1. Try action-free complete structural matches in grammar order. Complete matching
   here means the pattern matched; an AST action could still reject that construct.
2. If none fits, match anchored fragments of plausible alternatives. For example,
   the recognized `fn` prefix and parameter wrapper can label a name and parameters
   without requiring the closing wrapper or function body.
3. Evaluate candidate captures locally. Prefer complete matches, then candidates
   supported by distinctive literals/wrappers, greater matched coverage, and fewer
   gaps. Use grammar order for deterministic ties. Start with bounded prefix and
   intact-child matching; defer unrestricted edit-distance search.
4. Commit only captures supported by the selected interpretation. Where candidates
   disagree without strong evidence, retain a generic lexical identifier label.
   Do not union incompatible captures from every attempted alternative.
5. Continue across sibling fragments and use lexical fallback when the budget runs
   out. Do not let a broad `any` or identifier pattern erase more specific evidence.

Annotations alone will not make a whole-tree matcher permissive: it must retain
captures from supported submatches and incomplete prefixes. Recovery can inspect
damaged regions without satisfying AST binding or semantic-action preconditions.
Missing synthetic punctuation has no source width and receives no colored token.

### Public output and editor behavior

```ts
type HighlightSpan = {
    start: number;
    end: number;
    role: HighlightRole;
    basis: 'lexical' | 'grammar';
};
type HighlightReport = {
    spans: HighlightSpan[];
    grammarComplete: boolean; // budget/coverage status, not syntax validity
};
// highlightSource(source, options): HighlightReport
```

Return sorted, nonoverlapping, nonempty spans within the source. An unstyled gap is
plain text; the underlying token stream still covers it. Normalize overlapping
captures deterministically: string/comment lexical regions own their contents except
explicit interpolation/escape subranges, grammar roles refine generic code-token
roles, and specificity resolves nested captures. Syntax diagnostics and error
underlines remain a separate overlay; permissive recognition does not suppress them.

Full-buffer evaluation is sufficient initially. Bound grammar work and always retain
lexical output. Later incremental reuse must include lexical entry state, source
version, and affected structural context; a quote/comment edit can change the entire
suffix. An asynchronous editor adapter must discard stale-version responses.

Existing systems illustrate related designs:
[Lezer](https://lezer.codemirror.net/docs/guide/) builds editor-oriented syntax trees
with recovery, then [assigns highlight tags](https://lezer.codemirror.net/examples/highlight/).
[Tree-sitter](https://tree-sitter.github.io/tree-sitter/3-syntax-highlighting.html)
uses queries to capture syntax for highlighting. The proposal here emits captures
directly, avoiding a requirement for a complete intermediate syntax tree.

## Recovery rules

### Intact top-level items

When structural reading succeeds, parse every returned node independently as
`TopItem`. On failure, emit one useful diagnostic and record an invalid item, then
move to the next node. This requires no guessing about statement starts.

Use the existing failure tree as evidence, not as a user-facing dump. Prefer a
specific committed construct diagnostic; otherwise summarize meaningful expectations
at the most relevant failure. `findDeepest` in
[debugFailures.ts](../../parser-generator/debugFailures.ts) is a useful starting
point, but the furthest speculative alternative can be misleading. Avoid dumping
every alternative or promising that furthest-offset selection always finds the cause.

### Structural reader recovery

Implement this inside the stateful reader, which knows wrappers, quotes, escapes,
interpolation, and comments. Splitting the source into physical lines and retrying
would break valid multiline constructs.

| Situation | Initial tolerant behavior |
| --- | --- |
| Unexpected closer with no matching open wrapper | Report and consume the closer, record skipped source, and continue in the current container. |
| Closer belongs to an ancestor wrapper | Record missing closers for intervening wrappers; return without consuming the ancestor's closer so its owner consumes it exactly once. |
| Closer matches no active wrapper | Treat it as unexpected and consume it; do not reinterpret ordinary expression operators as closers. |
| EOF inside wrappers | Record zero-width missing closers at EOF, with related opener spans; unwind the stack and retain the damaged region. |
| Invalid character outside literals/comments | Report and advance by a Unicode code point; retain the skipped range. |
| Malformed character literal | Consume a bounded malformed literal region, stopping before a structural boundary when no closing quote is found; retain the damage. |
| Unterminated string, interpolation, or block comment | Preserve already completed items, diagnose the damaged suffix, and stop if no trustworthy boundary exists. Do not resume at a guessed newline. |

Handle two-character wrapper pairs (`[:` / `:]`, `{:`, `(:`) explicitly. The same
reader serves grammar source through `grammarConfig`; preserve its quote/name rules
and comment callbacks. Audit malformed comments as well as existing thrown errors:
a comment regex failing to match its terminator must not silently reclassify the
opening text as ordinary operators.

Every top-level item whose span intersects a repair is invalid, even if the repaired
tree matches the grammar. Suppress a generic grammar error caused solely by that
known structural damage, while retaining independently located errors where safe.

An important limitation: synthesizing `}` at EOF does not recover top-level siblings
already swallowed by an unclosed function body. Initial recovery preserves earlier
items, not a guaranteed correct interpretation of the rest of the file. Inferring a
missing close before a later `fn` or from indentation is a separate, optional heuristic:
functions can be nested and indentation is not authoritative. Add it only with a
corpus demonstrating useful, predictable behavior.

### Selected repeated constructs

Start with explicitly separated block children and match/catch arms; consider
comma-separated arguments and fields after those work. Synchronize at a sibling of
the same structural list, bounded by its wrapper. Do not jump into nested children
or treat every newline as a statement boundary. Confirm each selected rule's actual
grammar shape; `Linear` bodies include sequencing and bindings, not just independent
statement arrays.

Recovery must happen only after strict matching of the relevant construct fails.
Ordered alternatives must not accept an early repaired option before a later valid
option is tried. Prefer a separate diagnostic traversal of the damaged item's known
child boundaries initially: parse intact children strictly, report failed children,
and discard the enclosing AST. Do not call a normal semantic action with omitted
arguments, missing patterns, or shortened binding sequences.

If editor features later require a partial expression tree, add explicit error
expressions/patterns/types and update every relevant consumer together. Never use
`undefined`, an ordinary identifier, or a fabricated literal as a semantic hole.

### Common mistakes and action failures

Add targeted invalid forms after all valid alternatives, preferably in a diagnostic
pass. They report errors rather than expanding the accepted language. Start with
the cases in the better-errors plan (`let b 2`, wrong arm arrows, missing `else`).

Convert expected, source-caused exceptions in grammar actions/helpers into typed
parse diagnostics with spans. Keep compiler bugs as exceptions. Do not catch every
`Error` and label it bad syntax. Diagnostics and repairs from speculative alternatives
must be buffered and committed only for the selected result; abandoned alternatives
must leave no messages or mutations behind.

## Termination, memoization, and cascades

- Every recovery step consumes source/a child, unwinds a wrapper, or terminates.
  A zero-width insertion cannot repeat at the same offset and reader state.
- Default to at most 20 primary diagnostics, followed by one truncation notice if
  further errors are encountered. Retain source order and deterministic tie-breaking.
- Bound reader nesting, repair attempts, diagnostic traversal, and failure-tree
  formatting independently. Budget exhaustion produces an explicit incomplete
  report rather than a hang or a successful parse. Tune limits from measurements.
- Preserve the existing strict failure/view caches. A tolerant result can depend on
  recovery mode, budget, and synchronization context: never store it under the
  existing rule/node-only cache key. Separate contexts are simplest initially.
- Treat repairs as immutable views or side metadata. Mutating a cached source node
  invalidates assumptions made by strict alternatives.
- Report the primary structural fault once; avoid one derived message per enclosing
  rule. Diagnostic suppression must not suppress a later intact sibling's error.

## Implementation phases and acceptance checks

### 1. Parse reports and top-level collection

Extract parsing from `analyze`; reuse spans, shared parse diagnostics, expected action
fault handling, and existing top-level collection; add the result contract.
Leave strict low-level APIs unchanged.
Wire aggregate failure through CLI/playground. Stop before checking any invalid file.

Acceptance: valid programs produce identical ASTs/results; two bad top-level items
both report, valid siblings remain available in the report, and a prior type error
cannot prevent later parse diagnostics. Parse failures still fail builds and tests.

### 2. Tolerant structural reading

Add opener-stack recovery, repair metadata, structured lexical errors, and explicit
incomplete-suffix handling. Keep strict and tolerant reader paths sharing the valid
input logic. Audit comments, strings, characters, and interpolation independently.

Acceptance: extra/mismatched closers can recover later intact items; EOF repair is
marked missing and cannot produce executable output; no guessed literal/comment
boundary is treated as trustworthy. Include all two-character wrapper pairs.

### 3. Nested diagnostics and common mistakes

Add explicit recovery boundaries for selected repeated constructs. Diagnose children
after strict alternatives fail; keep the enclosing item invalid. Add targeted error
productions with messages and spans, regenerating the parser from `laminar.cst` when
the grammar changes. Do not hand-edit generated output.

Acceptance: two bad arms in one well-delimited match produce separate diagnostics;
a valid later arm is still inspected; malformed nested lists never escape their
wrapper; no normal action receives a partial binding set.

### 4. Deliver permissive highlighting

Add the lossless lexical stream and baseline labels, generate the action-free
pattern table and validated role metadata, and implement the bounded partial-match
evaluator. Expose `highlightSource` independently of compiler entry points. Connect
it to the playground's coloring surface without requiring successful compilation.

Acceptance: `fn greet(na` labels the keyword, function name, punctuation, and
incomplete parameter; malformed bodies retain supported surrounding labels; comments,
escapes, and interpolation preserve raw spans. Action failures and invalid AST shapes
cannot prevent highlighting. Budget exhaustion returns lexical fallback for the
whole buffer. No compiler action or checker runs on this path.

### 5. Evaluate further editor needs

Use the error corpus and playground experience to decide whether partial AST holes,
additional local separator repairs, or missing-close boundary heuristics are useful.
Compare complexity and recovery quality before considering a parser replacement or
general cost-based repair search. This phase is a decision gate, not required scope
for the first recovery/highlighting release. Span-only highlighting is already
required in phase 4 and does not depend on this decision.

## Validation

Extend [lexer.test.ts](../../parser-generator/lexer.test.ts),
[grammar-lexer.test.ts](../../parser-generator/grammar-lexer.test.ts), and
[reconciliation.test.ts](../../parser-generator/reconciliation.test.ts); add frontend
recovery fixtures and shared diagnostic snapshots as needed.

Cover independent errors, a bad first/middle/last item, signature–implementation gaps,
empty/comment-only files, all delimiter mismatches, nested EOF damage, malformed
strings/chars/comments, interpolation, CRLF, and astral Unicode offsets. Test both
valid alternatives after a near-match and expected action diagnostics versus genuine
internal exceptions. Test error caps, work limits, and deterministic repeated parses.

For highlighting, test every prefix of representative valid programs, edits in the
middle, unknown characters, unclosed delimiters/literals/comments, ambiguous
identifier roles, numeric and character literals, and interpolation. Assert bounded,
sorted, nonoverlapping raw spans and stable labels in unaffected regions. Compare
complete action-free captures on valid input with the strict grammar's selected
pattern structure, while allowing action-rejected shapes to remain colorable. Add
generation reconciliation tests, metadata-reference validation, and a test proving
that highlighting never invokes AST actions. Exercise lexical fallback under a tiny
grammar budget and stale-version rejection in any asynchronous editor adapter.

For each malformed fixture assert the diagnostic spans, recovery markers, surviving
siblings, completion status, and rejection by compilation/test execution. For valid
fixtures compare strict/tolerant output and require no repairs or diagnostics.

Run focused tests per phase and the full `bun test` suite before landing parser-wide
changes. Use generated malformed inputs (delete/duplicate delimiters or separators
in known-valid programs) to check termination and bounds. Measure valid-path overhead
and nested malformed-input scaling separately; include the nested-match regression
from the better-errors plan rather than assuming existing memoization solves every
recovery performance problem.

## Decisions to settle during implementation

- Span coverage: reuse node `end` fields; decide where recovery and lexical-event
  metadata live without losing raw source ranges.
- First nested recovery sites: choose from corpus results, with block/arm lists first.
- Editor partial ASTs: defer until a concrete consumer needs more than valid items
  and damage ranges. Highlighting only needs captures and is included now.
- Highlight annotations: inline grammar captures versus a validated companion map;
  generated patterns and syntax stay sourced from the same grammar either way.
- Missing-close inference before EOF: defer; document ambiguity instead of promising
  that later definitions can always be recovered.

The recommended scope includes the remaining work in phases 1–2, a measured selection
from phase 3, and the permissive highlighting evaluator in phase 4. Lexical highlighting
can land before nested diagnostic recovery. Checking and code generation remain
restricted to fully valid source; highlighting accepts every editor buffer.
