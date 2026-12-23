# Plan: direct layout matching with sequences in Node

> **Closed 2026-12-22.** All six stages are implemented. The one real missed budget is the
> [large-file highlighting task](../tasks/highlight-large-files.md).

Status: stages 1 to 6 are implemented (2026-12-13) and the plan stays here because one benchmark gate is
unmet: highlighting a very large file whose step budget runs out (`many-small-items/color`, 2.48x of the
original against 1.25x) and, in one run, three worst-single-input measurements of 2.06x to 2.08x against
2.0x; see "Stage 6 record" in the inventory. The projection machinery is deleted, the language-level and
differential checks pass and the typical-source phases are at or below the original. This supersedes the
previous lazy-node-view design in this plan. The selected design makes source
sequences part of `Node`, matches them directly, and adapts consumers to that model.
It optimizes the completed [grammar layouts implementation](grammar-layouts-plan.md)
without changing the layout DSL or intended language acceptance.

## Goal and decisions

Use one source node model containing IDs, operators, wrappers, ordinary lists and
head/tail sequences. Match patterns directly against nodes and bounded sequence
ranges. Remove eager projection trees, parallel recursive `Projection` frames and
lazy facades that recreate colon/space/newline list trees for consumers.

The decisions are:

- `SourceSequence` is a variant of `Node`, not a parallel public source AST. Wrapper
  contents, interpolation contents and list children reference that same node model.
- A sequence retains a head atom and a tail of gap/atom pairs. Layout precedence and
  aliases are applied by the matcher, without constructing layout-list nodes.
- Commas and semicolons remain ordinary lists. Strings remain quote-kind lists with
  literal text as IDs, alternating with interpolation nodes.
- Remove optional `separators` metadata from wrappers and lists. Leading, repeated
  and trailing redundant punctuation is intentionally normalized; `[a,,b,]` should
  pretty-print as `[a,b]`, subject to the formatter's ordinary spacing style.
- Consumers use source nodes, matched ranges and cheap metadata. There is no
  materializer or lazy `children`/`child` getter strategy in this implementation.

The grammar's pattern AST remains distinct from its input nodes. A pattern such as
`[":" name:id value:Expr]` still describes a colon grouping, even though the input
is a sequence and no colon-list node is built.

## Motivation and baseline

The completed migration reported approximately 2.4× strict parsing and 2.6× reporting
overhead in one local corpus sample. A later warmed matcher-only experiment with
already-read inputs measured median 108 ms versus 334 ms across 490 reader-accepted
files. These are different measurement boundaries, not interchangeable guarantees.

Current costs include recursive projection under multiple layouts, a second
interning/cloning pass, repeated boundary scans/classification, fresh sessions for
already-projected report items, and allocations for speculative repeated prefixes.
The performance goal is to remove that extra representation and work, not rename it
or defer its construction behind getters.

## Unified node and gap representation

The target is schematically:

```ts
type Node = Id | Op | Wrapper | List | SourceSequence;

type Wrapper = {
    type: 'wrapper';
    kind: WrapperKind;
    child?: Node;
    // existing span fields
};

type SourceSequence = {
    type: 'sequence';
    head: Node;
    tail: { gap: Gap; atom: Node }[];
    // existing span and boundary-trivia fields
};
```

This sketch omits reader-empty handling and detailed spans; settle those using the
existing empty-content contracts rather than adding fake operands. Wrappers own
contents directly, and lists contain actual child nodes. The reader emits ordinary
lists only for comma, semicolon and strings; colon, space, newline and adjacency
live in sequence gaps. Keep grammar `Pat` list kinds and input `Node` kinds separate
in types and helpers, so adding sequences does not widen every pattern operation.

Classify gaps once with the shared lexical helpers. A gap needs its layout-relevant
class and source bounds; keep text/trivia only where a real reader/editor/formatter
consumer uses it. Adjacency is an empty gap. Comment-separated atoms, internal
comment newlines and explicit separator continuation keep their existing semantics.
Do not parse comment contents as punctuation or change maximal operators such as
`::` and `+-` while simplifying gap storage.

Remove `Wrapper.separators`, list `separators`, the redundant punctuation evidence
collection/merging helpers and their tests. Remove gap-level punctuation arrays too
if they exist only to reconstruct redundant punctuation; a classified colon gap
must not need an array of colon occurrences. Retain legitimate source spans,
comments, recovery markers and lexical tokens used by tooling.

Comma/semicolon lists contain normalized real children, not empty entries added to
remember redundant punctuation. No replacement delimiter ledger, raw copy of each
list or parallel separator array is required. Keeping the original source buffer
for source excerpts and comments is useful, but the plan does not require consumers
to recover punctuation that the reader deliberately discards. Serialized nodes and
normalized printing are not lossless source encodings.

## Language and API boundaries

Preserve the following:

- Existing `@layout` declarations, ordering, aliases and implicit strongest adjacency.
- Grammar-wide default and per-rule overrides. Named callees use their own override
  or the grammar default; anonymous patterns use the owning rule's layout.
- Existing pattern syntax, wrapper shorthand and all repetition forms.
- Fixed comma/semicolon scope, delimiter variants, lexical escapes/comments/operators,
  string text IDs, recovery behavior and meaningful source spans.
- Alternative priority, `ActionFault`, fresh successful action execution, bounded
  parsing/coloring and lexical fallback.

This intentionally changes the input-node contract for consumers that expected a
space/colon/newline list tree. Update those consumers explicitly. An action's `node`
now denotes the matched source node or shallow sequence slice, not the old grouped
view. `node.loc`/`node.end` remain cheap, but old grouping-sensitive `node.type`,
`node.kind` and `node.children` assumptions must be audited too.

Keep the `Node` name rather than introducing a second public source-capture API
alongside it. Preserve useful programmatic builders and entry points by adapting
them to the unified model. Audit `dsl.list` calls using layout kinds and either make
them construct equivalent sequence boundaries or provide an explicit documented
legacy-input adapter. Do not silently reinterpret synthetic inputs or preserve their
old grouped shape through a hidden production materializer. Tests and release/API
notes must identify intentional node-shape changes separately from language changes.

No new acceptance or stricter separator validation is introduced. In particular,
removing punctuation metadata does not enable newline-separated records or change
how explicit colon operators are tokenized. Redundant punctuation remains accepted
where current policy accepts it and is normalized when printed.

## Direct matcher

### Input ranges

Retain original owners and `[start, end)` atom indices for sequence fragments.
For other inputs, use the actual node or a bounded range of fixed-list/string
children. Repetition and singleton coercion may need an explicitly required list
boundary around a range; represent that as a small cursor descriptor, not a fake
source node or recursive grouping tree.

Indices define membership even when synthetic nodes all have `loc = -1`. Source
spans locate diagnostics. If an action or raw binding receives a subrange rather
than the entire original sequence, provide a shallow sequence slice with correct
head/tail membership and bounds. It may reuse atoms and gap/atom pairs; it must not
return the whole owner accidentally or copy descendants.

### Pattern matching

For `[kind ...patterns]` on a sequence:

1. Canonicalize the requested kind under the effective layout.
2. Find the weakest internal gap class in the selected range.
3. Check the actual class against the pattern, preserving existing singleton rules.
4. Iterate boundaries of that class to yield contiguous child ranges. Stronger
   gaps stay inside those ranges; no child grouping node is allocated.
5. Match child patterns directly, giving named calls their original ranges and
   letting them choose their own layouts.

A bare atom has no separator to split. Do not invent singleton lists to make
arbitrary patterns succeed. Distinguish empty input, empty fixed containers and a
synthetic explicit list boundary where the existing matcher requires it.

For `x: 2 + 3`, a value-layout field rule passes `[0,1)` to `name` and `[1,4)` to
`Expr`. Strict versus loose path rules inspect gap equivalence around `.` directly.
Wrapper patterns enter owned children only when attempted. String patterns traverse
the existing alternating text/interpolation structure; text IDs are never code to
regroup. Fixed-list patterns iterate normalized real children.

All `rest`, `many`, `many-items` and multi-rest forms must preserve consumption,
priority, progress checks and callee layouts. Keep the regressions for singleton
repeated operands that are themselves calls, strings or lists. Use bounded cursor
ranges instead of copying arrays for every candidate prefix. Sound prefix/arity
pruning may follow profiling, without changing the winning alternative.

### Sessions, caches and limits

Use a document-local session for reusable boundary classification/partition data,
entry partitioning, item matches and diagnostic retries. Keep per-operation limits,
actions, failures and trace collection distinct so one item's exhausted budget or
action results do not leak into another operation.

Key failures and recursion by original owner, range/boundary descriptor, effective
layout, rule and selected alternative as needed. Do not intern ordinary grouping
nodes to obtain cache identities. Cache structural information, not successful AST
action results. Classify gaps once; optional numeric range indexes/partitions are
acceleration, never the storage required to locate source contents.

Charge scans, cursor traversal, cache construction/lookups, prefix attempts and
recursion to budgets. Preserve deterministic exhaustion and coloring fallback,
without requiring identical implementation-specific step counts. Generate compact
failure evidence while matching; do not stringify source trees for every speculative
failure on an otherwise successful parse.

## Consumer migration

| Consumer                                                                | Required change                                                                                                        |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Position-only frontend/IR actions                                       | Keep cheap `node.loc`/`node.end`; ensure `node` is the correct source range, not a projected group                     |
| `isBraced` and other shape helpers                                      | Inspect singleton sequence membership or explicit wrapper predicates, rather than old list branches                    |
| `any`, wildcard/raw bindings and tree-valued no-action results          | Return unified source nodes/shallow sequence slices; update types and callers explicitly                               |
| Self grammar, `toFile.ts`, `dslHead`, `collectBindings`                 | Accept sequence-valued raw code/annotations and serialize directly without constructing a grouped Node tree            |
| Traces and `syntax-errors.ts`                                           | Store fragment/layout/pattern evidence and query source containment instead of projected-node identity                 |
| `debugFailures.ts`, `compact`, `stringify`                              | Handle sequence nodes directly, or display source slices/range summaries; do not materialize grouped trees for display |
| `highlight.ts`                                                          | Use direct splitting, ranges and binding paths without actions or grouping nodes                                       |
| `src/parse.ts`                                                          | Partition the file into original ranges and reuse a session for item parsing/diagnostics                               |
| `web/format-source.ts`                                                  | Traverse source nodes and layout-aware range iterators; print normalized separators directly                           |
| `read`/`readLine`/`readLines`/`readFile`, builders and external callers | Return/accept the unified node model with documented source-node shape semantics                                       |

The action contract can keep the `node` binding: extending `Node` is sufficient.
Use an internal matched span to complete absent AST ends and report faults. Helpers
that need an effective outer kind use a direct `outerKind(input, layout)` operation;
they do not request a projected node. Prefer explicit grammar captures for semantic
structure already represented by patterns.

Raw grammar code/imports/functions/type annotations can use original source slices
when a buffer exists. Synthetic nodes need a direct sequence serializer or explicit
text. Preserve the grammar DSL's lexical conventions and deterministic generation;
a fragment is not automatically a byte-for-byte source encoding.

Trace evidence needs stable source/range/layout/pattern identities and explicit
matched/shaped/refused/rejected status, plus ordered action faults. Refactor the
current diagnostic traversal deliberately so codes, messages, help and meaningful
ranges remain stable. Debug output may change from a compact grouped tree to a source
sequence/range description, but that must not change diagnostic selection.

The formatter should walk actual source nodes and interpret sequence ranges using
the active layout where needed. Keep comment/doc attachment, literal spelling,
semantic preservation, idempotence and refusal of meaning-changing edits. Normalize
leading/repeated/trailing commas and semicolons. Test `[a,,b,]` and `[a,b]` producing
the same normalized list/output (with the formatter's chosen spacing). Compare
formatted structure directly or through semantic parsing, not by constructing
projection trees just to compare `compact` output.

## Implementation stages

### 1. Establish maintained performance and compatibility baselines

Add a focused benchmark under `bench/` for original `e414b2a`, projected `5589c38`
and the direct path. Reuse archived-baseline loading from `layout-migration-probe.ts`,
keeping archive/import/file I/O outside timed parsing. Warm implementations, rotate
order, run samples sequentially and report medians/dispersion. Do not profile
concurrently with timing samples.

Separate reader-only, matcher-only, end-to-end strict parsing, reporting, coloring
and formatting. Include valid/invalid corpus inputs, many small items, large/deep
sequences and ambiguous repetitions. Track boundary scans/classifications, cache
hits, prefix attempts, shallow sequence slices and any unexpected grouping-node or
projection-frame allocations. Set a measurable rollout budget before implementation;
target near-baseline parsing without promising an unmeasured speedup.

Inventory all source-node consumers and programmatic layout-list builders before
changing the union. Record intended node-shape and separator-metadata API changes,
so differential tests do not mistake these for unexplained language regressions.

Status: done. The benchmark is `bench/layout-matching.ts` (archived-baseline loading is shared
in `parser-generator/archived-baseline.ts`). The recorded baseline, rollout budget, consumer and
builder inventory, and node-shape/separator change record are in
[direct-layout-matching-inventory.md](direct-layout-matching-inventory.md).

Rollout budget (ratios of same-run medians, 7 samples, at most 15% MAD; enforced by
`bun bench/layout-matching.ts --check`): on real source (corpus, many small items) the matcher,
strict, report, coloring and formatting phases stay within 1.25x of the original `e414b2a` and the
reader within 1.5x; on synthetic stress inputs (large, deep, malformed, ambiguous repetition) within
2.0x; no phase is slower than the projected `5589c38` (1.05x noise allowance); no single input
exceeds 2.0x of the original; and the direct path explicitly reports zero grouping-node and
projection-frame allocations. Baseline today is about 2.7x to 3.0x on real source and 50x to 250x on
stress inputs, so this is a near-baseline target, not a promised speedup.

### 2. Unify Node and implement direct cursor operations

Include source sequences in `Node`, wire wrapper/list/string children to the unified
type and consolidate redundant source-only types. Retain the existing head/tail and
empty-content contracts. Remove wrapper/list separator arrays and evidence-merging
helpers; replace gap punctuation ledgers with classified gaps where appropriate.
Preserve spans, comments, lexical scanning and recovery data.

Implement bounded span/outer-kind/partition/slice operations in `layout.ts` or a small
adjacent module. They may cache partitions, but never construct a shadow recursive
grouping tree. Support synthetic inputs without meaningful offsets.

Differential-test logical grouping decisions against the archived projection oracle,
not raw equality between intentionally different node unions. Include layout
permutations/aliases, random bounded ranges, wrappers, fixed lists, strings,
empty/singleton cases, malformed input and repeated strict/loose reinterpretation.

Status: done. `Node` now includes `SourceSequence` (and the reader's `EmptySource` contract); wrapper,
list and string contents use that one model, gaps carry a class decided once by the reader, and all
`separators` metadata and evidence helpers are gone. The cursor operations are in
`parser-generator/layout-cursor.ts` (`LayoutSession`: ranges, weakest-class partitions with a
document-local cache, outer kind, children, chunks, explicit one-item boundaries, shallow slices with
atom-based spans). `layout-cursor.test.ts` checks them against the archived 5589c38 projection. The
projected matcher still runs in production until stage 3; see "Stage 2 record" in
[direct-layout-matching-inventory.md](direct-layout-matching-inventory.md) for what changed, what
was adapted minimally and what is deferred.

### 3. Match all patterns and repetitions directly

Integrate cursors into `grammar-lexer.ts`, preserving defaults/overrides, alternative
order, selected-option calls, fresh actions and limits. Pass original source nodes
or shallow range slices to actions/raw captures. Test field/Expr subranges, strict
callees after loose callers, aliases, recursion, every repetition form and synthetic
singleton boundaries.

Benchmark a small grammar first. Keep projected matching as an external/test oracle,
not a production fallback or a second engine run on each input. Exit: matching has
no dependency on recursively grouped Node trees or Projection frames.

Status: done. `Grammar.parse*`/`parsePat*`/`trace*` match original `SequenceRange`s, fixed lists, strings
and `ItemsRange` windows through `LayoutSession` in `grammar-lexer.ts`; no projection session or frame
is created or read while matching (a test makes `ProjectionSession.project` throw). Grouped `Node`
input is adapted once at the entry, by the legacy-input adapter. `src/parse.ts` item partitioning,
`projectSource` and the diagnostic `Trace` node sets still use projection (`trace-projection.ts`),
to be removed in stages 4 and 5. Details, measurements and what is deferred are in "Stage 3 record" of
[direct-layout-matching-inventory.md](direct-layout-matching-inventory.md).

### 4. Adapt actions, generation and tree consumers

Update the consumer inventory above to accept sequence nodes. Port shape helpers,
raw captures, self grammar/code generation, traces, diagnostics, debugging and
formatting directly. Regenerate the self parser, frontend parser/syntax and both IR
parsers; two formatted self-generation passes must agree. Do not substitute a new
name for the old projected tree or introduce lazy structural getters.

Preserve lexical ID/operator/text types and common span-only actions where possible.
Document the changed raw-input node shape rather than claiming full compatibility
with consumers expecting grouped `node.children`. Add targeted regressions for each
actual grouping-dependent consumer.

Status: done. `isBraced` is gone: `IfPart` captures a lone brace block through a `BraceBlock` rule.
Traces are range evidence (`trace-evidence.ts`) that `syntax-errors.ts` queries while it walks source
ranges under the layout; the formatter, `make.ts`/`toFile.ts` raw captures, recovery and debug output read
sequences directly; `dsl.seq` builds source sequences and grouped `dsl.list` stays a printing form with
a documented adapter. Generated parsers are regenerated and a second formatted generation pass is
identical. Differential runs against `034b900` show no change in ASTs, diagnostics, recoveries,
colors or formatted output over the corpus and thousands of mutations. Details, the intentional API
changes and the deferred items (partitioning in `src/parse.ts`/`entry-boundary.ts`, `highlight.ts`,
the grouped `read*` API) are in "Stage 4 record" of
[direct-layout-matching-inventory.md](direct-layout-matching-inventory.md).

### 5. Wire production parsing and action-free tooling

Share splitting, aliases, coercion and rule-layout operations with `highlight.ts`,
while retaining its independent partial-match ranking, budgets and action-free
policy. Production reporting partitions complete input using the entry layout and
passes original item ranges to grammar/diagnostics; it does not eagerly group the
file first. Migrate entry-boundary, CLI, IR fixtures and formatter consumers too.

Keep strict/tolerant agreement, bounded recovery and lexical fallback. Update public
structural-reader tests to the unified model. Update separator tests to assert
intentional normalization, not preservation of discarded punctuation evidence.

Status: done. `src/parse.ts`, `src/entry-boundary.ts`, `test/fixtures.ts` and
`src/value-passing/fixtures.ts` partition complete input with the entry layout into original item ranges
(`itemsOf` in `parser-generator/layout-shape.ts`) and pass them to `Grammar.parseInput` and the
diagnostics; reporting reuses one document-local `LayoutSession` for every item. `highlight.ts` reads
the same shapes (splitting, aliases, coercion, rule layouts) through `layout-shape.ts` while keeping its
own ranking, budget and action-free policy. `read`/`readLine`/`readLines`/`readFile` return the
unified model, `Grammar.projectSource`/`parseFragment`/`traceFragment` and `trace-projection.ts` are
gone, and no production path creates a `ProjectionSession`. Differential runs against `ff4ea5b` show no
change in reports, colors, formatting or entry adapters over the corpus and thousands of mutations.
Details and the deferred items are in "Stage 5 record" of
[direct-layout-matching-inventory.md](direct-layout-matching-inventory.md).

### 6. Validate, benchmark and remove obsolete projection machinery

Status: implemented, with the benchmark gates listed above not all met. `ProjectionSession`, recursive
projection, `SourceFragment`, `fragmentFromNode` and the facade helpers are deleted; `ListKind` is
`'"' | ',' | ';'` with a documented legacy-input adapter (`legacy-input.ts`) for `dsl.list` layout kinds;
oracle tests load the archived 5589c38 from git. Profiling led to lazy failure messages, sound `**` prefix
pruning and an index for long ranges. Differential runs against f7c9d6f over 7,968 inputs show no
difference, generation is byte-identical, targeted tests pass apart from failures that exist at the
starting commit. Measurements, unmet gates and their causes are in "Stage 6 record" of
[direct-layout-matching-inventory.md](direct-layout-matching-inventory.md).

Run explicit targeted reader/layout/declaration/matching/reconciliation/bootstrap,
recovery, diagnostic, highlighting, formatter and affected language/IR tests. Follow
AGENTS/CLAUDE: preview change-aware selection, do not run full/core without explicit
authorization, and run repository typecheck plus scoped formatting/generation checks.

Compare against the projected commit and original baseline for language acceptance,
semantic ASTs, meaningful spans, diagnostics, recovery, lexical events and normalized
formatting. Recount inputs; the prior migration covered 498 `.lm`, seven grammars
and embedded/representative/emitted IR. Source-node snapshots and redundant separator
metadata intentionally differ: replace those assertions with tests of the new
contracts. Do not broadly bless unrelated AST, diagnostic or recovery drift.

Measure the full consumer pipeline, not just a no-action matcher microbenchmark.
Check large/deep/malformed bounds and repetition tails, allocation profiles and
long-tail timings. Delete production `ProjectionSession`/`intern`, recursive
projection, lazy-node facade plans/helpers, redundant source-node types and optional
separator bookkeeping once all consumers use the unified model. Keep only any
explicitly documented legacy-input adapter needed by external callers; it cannot
reintroduce a source-tree materializer on production paths.

Move this plan to `docs/done/` only when all gates pass. Scanner-event unification,
new syntax and lossless source editing remain separate work.

## Completion checklist

- [x] `SourceSequence` is a case of `Node`; owned contents use the same node model (stage 2).
- [x] Matching and action-free recognition operate directly on bounded source ranges (matching: stage 3;
      action-free recognition in `highlight.ts`: stage 5).
- [x] No eager/lazy projected grouping trees or recursive Projection frames are needed on any production
      path (matcher, stage 3; diagnostics traces and formatter, stage 4; item partitioning, fixtures,
      entry adapters, reporting and highlighting, stage 5). The projection code is deleted (stage 6); the
      archived 5589c38 is loaded from git as the test oracle.
- [x] Wrapper/list `separators` metadata and redundant evidence ledgers are removed (stage 2).
- [x] Redundant comma/semicolon spelling intentionally normalizes; `[a,,b,]` prints
      like `[a,b]`, without adding empty entries to preserve punctuation (reader: stage 2; formatter
      test: stage 4).
- [x] Defaults, overrides, aliases, patterns, strings and fixed-list scope are unchanged (differential
      against the archived matcher, direct-matching tests, 7,968-input corpus differential; stage 6).
- [x] Actions/raw captures, helpers, generation, diagnostics and formatting handle
      sequences directly, with documented input-node API changes (stage 4; item partitioning in
      `src/parse.ts` and highlighting are stage 5).
- [x] Cache isolation, fresh actions, spans, recursion and resource limits are tested (stage 3,
      `direct-matching.test.ts`).
- [x] Corpus/IR/diagnostic/format checks and targeted tests pass, accounting narrowly
      for intended node-shape/normalization changes (stage 6; only failures already present at the
      starting commit remain).
- [x] Typecheck, scoped formatting and deterministic generation pass (stage 6).
- [ ] Warm end-to-end performance and allocation measurements meet the agreed budget,
      with remaining costs and long-tail behavior reported honestly. Allocation gate and every typical
      phase except `many-small-items/color` meet it; that phase and a few worst-single-input
      readings do not (inventory section 11).
