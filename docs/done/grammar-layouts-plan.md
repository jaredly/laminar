# Plan: grammar-defined layouts

Status: complete (2026-12-12). All five stages are implemented and validated. The
[original investigation](../spikes/grammar-owned-layout.md) now points to this final
implementation; its context-selected facade and experimental record policy are removed.
The motivating issue is [lexer improvements §3](../spikes/lexer-improvements.md#3-colon-precedence-embeds-language-context-in-the-reader).
The follow-up [direct layout matching plan](../plans/direct-layout-matching-plan.md)
addresses projection overhead by making sequences part of `Node`, matching them
directly and adapting consumers. It also intentionally drops redundant separator
metadata; the earlier lazy-node-view proposal has been superseded.

## Recommendation

Add named layout declarations to the grammar DSL, select a grammar-wide default,
and allow individual rules to override it. Keep head/tail sequences as the source
representation for ambiguous layout. Project them into the existing
`list/id/op/wrapper` model when matching a rule, so ordinary grammar patterns and
actions continue to work.

A sequence preserves the atoms and their interleaved gaps before any layout groups
them. A fragment is then a contiguous atom range in one sequence. This avoids the
extra machinery needed to recover fragments crossing branches of an already-grouped
list tree. Projection must leave the original sequence available: merging adjacency
and spaces for one rule cannot destroy the distinction needed by another rule.

Commas and semicolons remain ordinary lists. Wrappers own their contents directly;
there are no placeholder nodes or tables required to find nested sequences. Strings
retain the existing `list` with kind `"`, alternating literal text IDs and embedded
source contents. Delimiters, literal decoding, comments, operator tokenization and
recovery remain lexical work. This change does not introduce a new expression parser
or operator precedence.

## DSL and defaults

Declarations order separators from weakest to strongest:

```text
@layout statement = "\n" < " " < ":"
@layout value     = "\n" < ":" < " "
@layout loose     = "\n" < ":" < (" " | "")

@config {
    defaultLayout: statement
}

Field @layout(value) {
    [":" name:id value:Expr] -> ...
}

Path {
    ["" left:id "." right:id] -> ...
}

SpacedPath @layout(loose) {
    ["" left:id "." right:id] -> ...
}
```

`statement`, `value` and `loose` are user-defined names. There are no runtime
branches keyed by those names, and no built-in record/block layout inference.

The concrete semantics are:

- `"\n"`, `" "` and `":"` must each appear exactly once. `""` is optional; if
  omitted, it is appended as a distinct strongest level. An explicit `""` can
  occupy a level or join an equivalence group.
- Parenthesized `|` groups mean separator equivalence, not merely equal precedence.
  The first spelling is canonical. Thus `(" " | "")` projects both adjacency and
  horizontal separation as a space list. Pattern kinds are normalized through the
  same equivalence relation, so `["" ...]` and `[" " ...]` mean the same thing in
  that layout. Canonicalization flattens adjacent layout lists in the same class.
- Each class forms an n-ary list, matching the current list model. No associativity
  declaration is needed for these separators.
- Comma, semicolon, wrapper and string kinds are not permitted in a layout
  declaration. Their existing fixed structure is outside this ordering.
- `defaultLayout` selects an ordinary declared name. If omitted, use a built-in
  fallback equivalent to `"\n" < " " < ":"`, with distinct strongest adjacency.
  That fallback is one fixed policy, not today's contextual source-reader mode.
- An unannotated rule always uses the grammar-wide default. An annotated rule uses
  its own named layout for its patterns. Named calls select the callee's layout;
  they do **not** dynamically inherit a caller's override. Returning restores the
  caller's matching frame. Anonymous nested patterns use their owning rule's layout.
- The entry rule follows exactly the same rule. `parsePat` outside a named rule uses
  the grammar default. Builtins such as `id` and `chars` retain their lexical tests;
  `any` returns the current fragment's view.

For example, `Path` above accepts `a.b` and rejects `a . b`. `SpacedPath` accepts
`a.b`, `a . b`, `a. b` and `a .b`. This does not split a maximal operator token such
as `+-`, and does not make whitespace within literal text disappear.

Allow forward references to layouts; resolve and validate the whole grammar before
emitting it. Reject duplicate names, unknown defaults/overrides, empty or singleton
alias groups, duplicate separator spellings and unsupported kinds with declaration
spans. Preserve the existing return annotation syntax:

```text
Field:FieldAST @layout(value) {
    ...
}
```

The grammar DSL's own `name:Rule` syntax continues to use its separate fixed
`grammarConfig`. A declaration describes the language being matched; it does not
change how subsequent grammar declarations or JavaScript actions are read.

## Source sequences and projected lists

Keep the prototype's direct representation for a nonempty sequence:

```ts
type SourceNonEmptySequence = {
    type: 'sequence';
    leading: SourceGap;
    head: SourceNode;
    tail: { gap: SourceGap; atom: SourceNode }[];
    trailing: SourceGap;
    loc: Loc;
    end: Loc;
};
```

An empty case holds one gap and no head/tail. A wrapper's `child` owns its source
contents directly. Contents can be a sequence, an empty case, or an explicit comma
or semicolon list whose children own their contents in turn. String lists keep text
as IDs; interpolation positions hold nonempty source contents. No separate
`SourceString` or text-segment node type is needed.

For `x: 2 + 3`, the source is:

```text
head: id(x)
tail: [(gap(": "), id(2)), (gap(" "), op(+)), (gap(" "), id(3))]
```

The statement and value layouts produce these ordinary-node views:

```text
statement: space(colon(x, 2), +, 3)
value:     colon(x, space(2, +, 3))
```

The value expression `2 + 3` is simply the source atom range `[1, 4)`. It does not
require finding or reconstructing a subtree in the statement-shaped view. Each
projected list must retain its corresponding source range in the matching frame,
so named child rules can project that same range under their own layouts.

Implement generic projection in `parser-generator/layout.ts`: compile ranks and
aliases, classify the gaps between the selected atoms, and group weakest boundaries
first into ordinary list nodes. Projecting a fragment considers only its internal
gaps; it does not absorb atoms from outside that range. Preserve boundary trivia
for spans and separator diagnostics without turning it into an extra operand.

The representation and projection invariants are:

1. The reader applies no colon/space/newline precedence and never aliases adjacency
   into spaces. Exact gaps and their spans remain available independently of any
   grammar default. Empty gaps represent adjacency; comments separate atoms.
2. Commas and semicolons become explicit list nodes in the reader. They do not live
   in sequence gaps. Preserve the fixed relationship between newline and those
   lists, plus continuation after explicit punctuation, established by the prototype.
   Layouts operate within those structural boundaries; they never lift atoms across
   a comma, semicolon or delimiter. Newline-record acceptance belongs in grammar
   rules, not a built-in newline-to-comma layout rewrite.
3. Wrappers and strings are opaque atoms until a pattern enters them. A wrapper
   pattern enters its owned contents. A string pattern enters interpolation
   contents without regrouping literal text IDs. Fixed-list patterns enter their
   children explicitly.
4. Gap classification shares lexical comment recognition and the retained
   continuation policy: colon with following layout is a colon boundary, a bare
   newline is a newline boundary, horizontal trivia/comments separate atoms, and
   no gap means adjacency. Keep raw text and colon spans so projection never has
   to infer a gap from normalized printing.
5. Preserve leading/trailing/repeated punctuation evidence on its owning source
   container. Projection is not permission to validate or discard that evidence
   differently. Invalid escapes and mismatched delimiters remain reader errors;
   layout-dependent colon placement is grammar work.
6. Keep fragments directly in recursive match frames: the source sequence plus
   start/end atom indices, or an owned structural node when matching a whole fixed
   list/wrapper. Source offsets locate diagnostics; indices define membership.
   Ranges must also work for synthetic inputs without real source offsets.
7. Projection is immutable and repeatable. It returns the ordinary-node view and
   enough direct partition/range information to pass original fragments to child
   matches. Source contents never depend on a view lookup table. Parser-local caches
   may accelerate projection but are not necessary to recover nested contents.

Existing programmatic `dsl` node builders and `Grammar.parse` calls should remain
usable. Keep an explicit compatibility adapter for callers supplying an ordinary
`Node` tree: list kinds provide synthetic logical boundaries, so no source text is
required. Production source parsing uses sequences directly, and does not round-trip
through a grouped ordinary tree before matching. Test this adapter separately;
remove it only through an explicit API migration.

## Matcher and generated representation

Add a small compiled layout value containing ordered equivalence classes, a
canonical-kind lookup and ranks. Store layout definitions and the resolved default
on `Grammar`; store an optional layout name on each raw rule. Extend `Grammar.add`
with an optional rule-options argument so existing programmatic grammars still work.
Resolve effective layouts before parsing or code generation.

At a named rule call:

1. Select the rule override or grammar default.
2. Obtain its view from the **original input fragment**, not the caller's projected
   node. This must also work for `rest`, `many` and `many-items` fragments.
3. Match alternatives in the existing order, normalizing layout pattern kinds with
   the same aliases used for the source view. Explicit fixed lists remain structural.
4. Pass each named child rule its source fragment. Run successful actions against
   the matched ordinary-node view, retaining lexical atom identity, direct source
   provenance for wrapper/list views and bounded source spans. Failed alternatives cannot mutate the source.

Replace global `listLevels` assumptions in singleton wrapper coercion with the
active compiled layout. Use that layout for aliased comparisons too; canonical
space/adjacency views must not accidentally be wrapped or rejected differently.
The prototype's per-wrapper `listPrecedence` field is not the final selection API:
the matching rule, rather than the wrapper's first interpretation, chooses layout.

Caches are optional optimizations, never the storage required to recover source
contents. Extend view/failure/recursion keys to include source identity, fragment
range, effective layout and rule or pattern as appropriate. Count regrouping work
against matching budgets. Keep the current policy that successful actions execute
fresh; caching views must not cache action effects.

Update action-free highlighting with the same projection/alias utilities and layout
metadata. Trace/refusal records and diagnostic ranges must identify source fragments
through view changes. Recovery damage remains damage under every layout.

## Implementation stages

### 1. Generalize the existing sequence prototype

Work primarily in `parser-generator/lexer.ts`, the spike's `source-layout.ts`, and a
new `parser-generator/layout.ts`, with focused tests. Retain the direct head/tail
source representation and explicit comma/semicolon lists. Replace hardcoded
`LayoutContext` branches with compiled ranks/aliases and generic source-fragment
projection. Keep lexical gap classification shared rather than adding another
reader for the DSL feature.

Cover `x: 2 + 3`, annotated function parameters/results, compound colon/layout gaps,
comments with newlines, adjacency, nested wrappers, comma/semicolon islands and
strings containing interpolations. Prove that a loose view can be followed by a
strict view of the same original range, including a named call on `2 + 3` from the
example above. Test both direct source sequences and the compatibility adapter for
synthetic `dsl` trees without offsets. Keep legacy entry points available until
grammar migration proves compatibility.

Exit: generic layouts project head/tail source fragments without hardcoded context
names, source-tree flattening provenance, placeholder nodes or source lookup tables.

Implemented: `layout.ts` compiles separator ranks/equivalence classes and projects
`SourceFragment` ranges into recursive `Projection` frames. Each frame retains its
original sequence/range (or owned fixed container), child frames and boundary trivia;
`sourceFromNode` adapts synthetic ordinary trees using logical list boundaries.
`classifySourceGap` is shared by the reader's fixed-list structuring and projection.
The named-child example is tested by projecting `[1, 4)` from the original sequence
and passing that view to an existing named rule; automatic rule-local fragment
propagation remains stage 3. No DSL declarations or frontend migration are included.

At the end of stage 1, the deprecated `LayoutInterpreter`/`LayoutContext`/`layoutLevels`
entry points remained an isolated compatibility facade over compiled layouts. Stage 5
removed that facade, its hardcoded context names, record newline rewrite and
per-wrapper precedence metadata.

Validation: 85 focused tests across layout, source-layout, lexer, lexer improvements,
self-bootstrap, reconciliation and parser recovery pass; targeted strict TypeScript
checking passes for the new runtime/tests and existing lexer/adapter/probe. Tests
include 10,000-piece n-ary alias projection and 100 nested wrappers. The corpus probe
recounts 482 `.lm` files (eight pre-existing strict-reader rejections) and seven
`.cst` files, with no standalone `.ir` files. All 474 accepted `.lm` and seven `.cst`
files project under three generic layouts (1,443 projections); source coverage and
all legacy probe counts remain unchanged. The historical global-brace acceptance
losses remain rejected migration strategies, not new regressions or acceptance goals.

### 2. Parse, validate and emit declarations

Extend `parser-generator/self.cst`, `grammar-lexer.ts` raw `FileItem`/`RawRule`
types, `toFile.ts` and `make.ts` for declarations, aliases, the config default and
rule annotations. Preserve layouts in `toSyntax` output and round-trips. Emit
metadata for both executable grammars and `SyntaxDescription` in
`highlight-metadata.ts`/`toHighlightFile`.

Bootstrap in order: teach the runtime/generator the metadata; describe the new
forms in `self.cst` using existing pattern syntax; generate `self-lexer.ts` with the
current parser; only then add declarations or annotations that require the new
parser. Regenerate it with itself. Two self-generation passes must produce identical
formatted output. No separate bootstrap parser is needed.

Exit: a small generated grammar preserves a default, an override and a whitespace
alias in its emitted metadata; bad declarations fail during grammar loading, before
program input is matched. Layout-dependent matching follows in stage 3.

Implemented: the self grammar parses weakest-first declarations, aliases and rule
annotations (including return annotations). Whole-file validation resolves forward
references and rejects malformed declarations, duplicate names/separators,
unsupported kinds and unknown defaults/overrides with source spans before matching
program input. `Grammar` stores compiled layouts, definitions and optional rule
options; `layoutForRule` resolves the effective metadata without changing matching.
`toFile`, `toSyntax` and action-free syntax emission preserve layout metadata. Existing
programmatic `add`/`addRaw` callers and grammars without declarations remain supported.
The grammar DSL retains its separate fixed lexical `grammarConfig`.

Bootstrapped `self.cst` with the existing parser, then self-regenerated; two formatted
passes agree. Focused declaration/round-trip, self-bootstrap, existing matcher,
reconciliation, recovery and generic-layout tests pass, together with targeted strict
TypeScript checking. Production frontend/IR grammars and rule-local matching are
unchanged; source-fragment propagation and highlight matching belong to stage 3.

### 3. Integrate rule-local matching

Wire projection and source-fragment propagation through `Grammar.parse`, `parsePat`,
all repetition forms, wrapper coercion, action input, tracing and budgets. Implement
the same rules in `parser-generator/highlight.ts`. Test that a loose caller can call
an unannotated strict-default rule on the original fragment, and that one rule's
failed interpretation cannot poison another rule or alternative's cached result.

Exit: existing list-pattern syntax works under explicit layouts, including
`["" left:id "." right:id]`, without grammar actions knowing about fragments.

Implemented: `Grammar.parseSource`, `parseFragment`, `parsePatSource` and `traceSource`
accept original contents/ranges. Named calls select the callee's override or grammar
default, while anonymous patterns retain the caller's layout. Direct recursive frames
propagate provenance through wrappers, string interpolation, fixed lists and every
repetition form; aliases normalize both views and pattern kinds. Synthetic ordinary
trees use logical boundaries, including explicit empty lists. Original adjacency
cannot be recovered from an already-aliased ordinary view; callers needing another
interpretation must retain original contents or a fragment.

Ordinary-node compatibility is explicit: ordinary `parse(Node)`, `parsePat(Node)` and
`trace(Node)` preserve supplied grouping for grammars with no layout declarations.
Declaring layouts opts those entries into the adapter. Source entries always use the
resolved layout, including the fixed built-in fallback when nothing is declared.
Action-free `captureSyntax` follows the same ordinary-node policy, and
`captureSourceSyntax` always consumes original contents. This preserved the frontend during migration and continues to support explicit
ordinary-node callers and the grammar DSL. There is no contextual source inference
in the matcher.

Projection caches key original identity/range/layout; failure and active-recursion
keys use the resulting stable view plus rule/alternative. Successful actions run
fresh. Projection visits and boundary scans consume matching budgets, recursive
projection is depth-bounded, and trace views retain direct source fragments.
Multi-rest tries finite original prefixes in alternative order; ambiguous repeated
prefixes can require superlinear work, bounded by an explicit `maxSteps`/coloring budget.
The deprecated prototype renderer remains compatible with collapsed fixed containers.

Validation: 17 focused rule-local tests cover original-range reinterpretation,
strict/loose calls, all repetitions, aliases, wrappers/interpolation, synthetic trees,
failed alternatives, action freshness, provenance/spans, empty/malformed/deep inputs,
budgets and action-free parity. Existing focused reader, matcher, bootstrap, recovery,
highlighting and documentation suites also pass; targeted strict TypeScript checking
and deterministic self-generation pass. Production grammar migration, tolerant source
reading integration and corpus behavior comparisons remain stage 4; prototype removal
remains stage 5.

### 4. Migrate grammar contexts and compare behavior

Declare a default in `src/frontend/laminar.cst` and annotate rules that need another
layout. Start with value/record/type/pattern fields and annotated functions; audit
statement blocks, arguments, type arguments, declarations and match/catch arms.
Keep wrappers opaque until their grammar patterns enter them. If one rule mixes
incompatible contexts, extract a named helper rule carrying the override rather
than adding another contextual exception to the reader.

Choose layouts explicitly for both `src/ir.cst` and `src/value-passing/ir.cst`.
Retain the separate tight grammar-DSL configuration. Update `src/parse.ts`, frontend
reading/recovery and highlighting consumers together: they must pass complete source
contents to rules. Pass the complete top-level sequence to the entry rule; do not
split it with legacy `readLines` before the layout gets to interpret newline.
Provide a source-content entry point alongside existing `Grammar.parse(Node)`
compatibility. Preserve API contracts for callers that actually request a structural
line, and extend tolerant reading to the same source representation rather than
silently falling back to a different accepted language.

Run old/new trees, ASTs, acceptance, diagnostics, spans and coloring over the tracked
Laminar corpus, grammar bootstrap, IR fixtures and representative emitted IR. The
prototype probe found 474 reader-accepted `.lm` files, seven `.cst` files and no
standalone tracked `.ir` files at its base revision. Recount at implementation time;
use emitted IR or fixtures rather than claiming an absent `.ir` corpus was checked.

The prototype's one-policy-for-all-braces experiment retained only 331/451 frontend
parser successes with statement braces and 45/451 with canonical record braces.
Those are rejected migration strategies, not compatibility targets. Require zero
unexplained regressions after actual rule overrides are wired.

Keep newline-separated records a separate language decision. First migrate existing
accepted programs. The DSL can express separate comma/newline field productions
without a hardcoded `record` layout or automatic newline-to-comma rewrite.

Implemented: the frontend declares `statement` as its default and `value` for
`TypeField`, `PatField`, `RecordField` and `FnArg`. `AppPlatform` and
`ValueRequirement` extract value contexts from rules that also contain statement
contexts. Function/result annotations, args and type args, declaration/statement
bodies, record updates, match/catch arms, interpolation and nested calls were audited
and exercised. Both historical IR grammars explicitly select `statement`. The grammar
DSL retains `grammarConfig`; newline-separated records remain rejected.

Production `parseSource` reads original contents with `readSourceLayoutTolerant`,
projects the complete input using the `File` entry layout, and only then exposes
`TopItem` fragments for independent recovery. Highlighting projects the same complete
source with action-free syntax metadata and matches original top-item fragments.
`Grammar.projectSource` and `traceFragment` retain direct frames; traces expose their
actual root so diagnostics inspect the same identities that matching visited.
CLI/entry-boundary adapters, historical frontend/IR snapshot consumers and the web
formatter now retain original source contents/fragments. Structural `readLine`,
`readLines` and ordinary-node API compatibility remain available for external callers.
Neutral strict/tolerant reading shares delimiter, literal, comment and gap traversal;
recovery uses the existing errors/repair metadata rather than reconstructing source
from a contextual tree or inserting placeholder nodes.

Migration exposed two stage-3 bugs. A `**` singleton chunk needs its own list-shaped
matching boundary even when its operand is already a list (calls, strings and nested
conditionals exposed this). Multi-item chunks still project their original contiguous
range under the callee's layout, preserving strict spacing after a loose caller.
Recursive projections are now interned in a parser-local session: named-rule views
and parent child views must share node identities for refusal/fault traces. The cache
is acceleration only; each frame retains all original provenance. Regressions cover
nested singleton calls/throw/if parts and existing syntax diagnostic snapshots.

Reproducible comparison: `bun parser-generator/layout-migration-probe.ts` archives
immutable baseline `e414b2a` into a temporary directory, imports its actual reader,
grammars, reporting/coloring and formatter, and compares against current source APIs.
It does not rely on retaining the contextual reader after stage 5. Current counts:
498 tracked `.lm`, seven `.cst`, zero standalone `.ir`; 490 `.lm` are reader-accepted,
468 frontend-parser-accepted. All 468 successes and all 30 rejections are preserved;
all successful semantic ASTs agree. All 498 lexical event streams agree exactly.
Diagnostics, recovery metadata, report completion
and tolerant semantic items agree across all 498 files. Seven original grammar DSL
inputs agree with the baseline, and all seven current grammars agree between ordinary
and source parsing. Embedded `ir->` fixtures supply 125 cases per IR grammar: legacy
IR retains 123 successes/two failures; value-passing IR retains 12 successes/113
failures. Every successful fixture AST agrees exactly. Twelve representative IR
parses and eight IR strings emitted by both historical lowering/printer pairs also agree.
244 repository examples format identically and remain idempotent. Tea-ui platform
Driver was previously refused because formatting its multiline first function-type
parameter changed the contextual tree; it now formats idempotently with an unchanged
semantic AST. The probe checks this single additional formatting acceptance explicitly. No full or backend execution suite was run.

The exact differences are bounded and checked by the comparison probe:

- Two first parameters beginning on a new line had function-type annotations without
  `loc`/`end` because the contextual reader chose a different special annotation
  action. They now retain the same ranges as comma-started parameters. This demonstrated
  missing-span defect has a focused multiline-parameter regression. Added ranges:
  retained-values platform Driver `[842, 860)` and tea-ui platform Driver `[2363, 2399)`.
  The latter also gains two previously uncolored type identifiers (`Ui.Error`).
- The strict `File` fallback on `test/diagnostics/syntax-top-level-let.lm` now ends at
  the final token (12), instead of the artificial file envelope including its trailing
  newline (13). This program remains invalid to the production frontend; its tolerant
  diagnostics, item spans and acceptance are unchanged.
- Three previously budget-exhausted colorings (`src/systematic.test.lm`,
  `test/flow.test.lm`, `test/schema-stage1/Json.lm`) now complete, adding respectively
  6, 63 and 233 grammar labels. All previous grammar labels are preserved. The other
  494 file colorings are byte-for-byte identical. Explicit caller budgets remain
  bounded; production defaults account for projection (300,000 parser steps per item,
  500,000 coloring steps per buffer).

One local corpus timing sample (milliseconds; not a benchmark guarantee): legacy/new
strict parser 162/394, reporting 216/563, coloring 372/595, legacy strict reader/neutral
tolerant reader 50/73. Projection therefore carries a measured cost, not a claimed
speedup. Recursive view caching, 10,000-atom alias projection, nested wrappers and
malformed/deep/budget tests bound work; multi-rest prefix search remains potentially
superlinear and budget-limited as documented in stage 3.

Validation: 508 tests, zero failures, 12 snapshots across the explicit files
`parser-generator/{lexer,lexer-improvements,layout,layout-declarations,layout-matching,source-layout,reconciliation,self}.test.ts`
and `test/{layout-migration,parser-recovery,highlight,web-format,diagnostics,diagnostics-coverage,pointers,infer}.test.ts`.
`bun run typecheck` passes. Two generation passes for self, frontend parser/syntax and
both IR parsers produce identical SHA-256 hashes. `git diff --check` passes.
`test:changed --dry-run` selected `test:full`, so the explicit files above were run
instead. The remaining cleanup at this checkpoint was completed in stage 5 below.

### 5. Remove the spike machinery and contextual reader policy

After the comparisons pass, promote the source-sequence reader to the production
source path. Retain its head/tail representation and directly owned wrapper/string
contents. Remove the hardcoded `LayoutContext`/`layoutLevels` adapter and per-wrapper
precedence metadata; the grammar-selected compiled layout replaces both. Consolidate
raw source preservation and separator evidence rather than carrying redundant
experimental string copies. Port useful fixtures and corpus checks into maintained
tests, and remove obsolete spike-only helpers.

Remove the old `contextual` colon mode and record/block heuristic. Keep the grammar
DSL's distinct lexical settings and the ordinary-node API compatibility adapter.
Use one shared lexical foundation for strict/tolerant source reading and tooling.

Update the spike documents to point to the implemented plan, then move this plan to
`docs/done/` only once all exit conditions are satisfied.

Implemented: the neutral source-sequence traversal is now the sole structural
reader foundation. Strict and tolerant source entry points and ordinary `read`,
`readLine`, `readLines`, `readLinesTolerant` and `readFile` share delimiter, gap,
literal and recovery handling. `read` still accepts exactly one atom without
surrounding trivia (including standalone colon/angle operators); `readLine` still
accepts EOF/trailing comments and rejects a second structural line. Ordinary views
use one fixed default throughout every wrapper, with no record/block inference.
Language clients use original contents/fragments and grammar-selected layouts.
`grammarConfig` now contains only the DSL's distinct lexical settings.

Removed the contextual colon configuration/state machine, first-gap brace heuristic,
`LayoutInterpreter`/`LayoutContext`/`layoutLevels`, per-wrapper `listPrecedence`,
projection callback seams for wrapper/interpolation policies, the old `source-layout.ts`
facade and `source-layout-probe.ts`. The ordinary `Node` compatibility adapter and
its grouping policy remain intentional public APIs, tested independently.

Fixed lists now retain every explicit punctuation span, including colons between
repeated commas/semicolons that would otherwise be lost when fixed islands form.
Separator enumeration merges descendant evidence without duplicating real spans,
including after JSON serialization. This replaces redundant per-list `raw` copies;
original source buffers provide exact slices, and ambiguous gaps keep their text.
`readFile.raw` remains available. Neither normalized printing nor serialized source
contents promise lossless source serialization.

Useful prototype ownership, serialization, lexical-error, fixed-list and continuation
fixtures now exercise generic compiled layouts in `source-layout.test.ts`. The generic
layout/rule suites retain the context/reinterpretation, synthetic API, 10,000-atom,
100-wrapper and matching-budget checks. Added structural atom/line contract checks
and a deterministic 500-input delimiter/string/comment damage probe, checking lexical
coverage, repeatable recovery and strict/tolerant equality whenever strict reading
succeeds. Migration tests now assert final behavior and explicit ordinary API parity;
true legacy comparisons remain in the independently archived baseline probe.

Final validation: **1,563 passed, 176 skipped, zero failures, 11 snapshots**, across
39 explicit test files. The skips are optional backend execution cases, not executed
backend coverage. No full/core suite was run. `test:changed --dry-run` again selected
`test:full`, so only these explicit files were used:

- `parser-generator/{lexer,lexer-improvements,layout,layout-declarations,layout-matching,source-layout,reconciliation,self,angle-types,grammar-lexer,json}.test.ts`
- `test/{layout-migration,parser-recovery,highlight,web-format,diagnostics,diagnostics-coverage,pointers,infer,doc-comments,function-type-syntax,constructor-lens-syntax,records,row-records,strings,throws,nominal-union,union,aslens-patterns,aslens,borrowed-patterns,constructor-lens,lens-branches,function-ownership,owned-lenses,elaborated,typed-ir,di,diagnostics-mutations}.test.ts`

Repository `bun run typecheck` passes. Self/frontend parser and syntax/both IR
regeneration remains identical across formatted passes, checked by SHA-256 hashes;
value-passing regeneration retains its `./expr1.ts` type import. `git diff --check`
passes. The final `layout-migration-probe.ts` run repeats every stage-4 corpus count
and every exact documented exception unchanged: 498 lexical/report comparisons,
468 frontend accepts and 30 rejects, seven original/current grammar inputs, 125
fixtures per IR grammar, twelve representative IR parses, eight emitted IR parses,
244 identical/idempotent format results and the one documented formatter improvement.
Semantic ASTs remain equal, with no added exceptions. The archived comparison does
not import any removed spike code from the current checkout.

A final local timing sample (milliseconds): strict legacy/source 167/395,
reporting 219/580, coloring 382/634, strict legacy reader/neutral tolerant reader
53/80. This confirms roughly 2.4× strict and 2.6× reporting overhead in that sample;
it is not a speedup or benchmark guarantee. Large/deep/damaged tests and explicit
matching/coloring budgets bound work. Multi-rest prefix search remains potentially
superlinear and budget-limited. No required migration work remains; newline-record
syntax, stricter separator policy, scanner-event unification and broad optimization
remain separate decisions.

## Validation and completion criteria

Use focused suites and generated-artifact checks for migration. The latest repository
instructions require explicit targeted test files; run a core/full suite only when
explicitly authorized. At minimum:

- [x] Declaration/default/override/alias tests, including errors with useful spans.
- [x] `Path` strict versus loose spacing; alias groups flattened to one canonical kind;
  nested rule calls using defaults rather than caller overrides.
- [x] Colon field values versus statement annotations; mixed layouts within one file.
- [x] Original-fragment reinterpretation after aliases, repetition and failed alternatives.
- [x] Fixed comma/semicolon lists, delimiter variants, leading/repeated/trailing punctuation,
  comment-separated atoms, newline continuation and unchanged literal text IDs.
- [x] Strict/tolerant agreement on valid input, bounded recovery on damaged input,
  budget exhaustion, deterministic traces and action-free highlighting parity.
- [x] Deterministic self-bootstrap, Laminar parser/syntax metadata and both IR grammar
  regeneration, followed by targeted and repository TypeScript checking. Record
  baseline failures separately instead of treating them as passing checks.
- [x] Corpus AST/acceptance/diagnostic comparisons and representative formatting/source
  printing checks. Normalized printing is not a lossless source serialization.

Completion means grammar-defined layouts, one grammar-wide default and per-rule
overrides work without hardcoded language-context names; existing patterns remain
usable; adjacency/space equivalence is explicit; direct head/tail source sequences
preserve the facts needed for all interpretations; and fragments are contiguous
ranges rather than cross-branch reconstructions. Performance comparisons must show
bounded projection/cache behavior
on large lists and malformed/deep input before replacing the legacy reader path.
