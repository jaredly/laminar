# Plan: match layout sequences directly

Status: proposed (2026-12-12). Option A is selected: direct source matching with
shallow ordinary-node views and lazy, memoized structural getters. Implementation
has not started. This optimizes the completed [grammar layouts implementation](../done/grammar-layouts-plan.md) without
changing its DSL, source representation or language policies.

## Goal and recommendation

Match grammar patterns against source fragments directly. Keep the reader's
head/tail sequences, exact gaps, owned wrapper/interpolation contents and ordinary
comma/semicolon lists. Remove the requirement to construct and intern an ordinary
`Node` tree and a parallel recursive `Projection` tree before matching can proceed.

Implement one direct matcher shared by strict parsing and action-free recognition.
Consumers retain the ordinary `Node` interface through shallow views. Their top-level
`type`, `kind`, `loc`, `end` and lexical text are available without building children.
List `children` and wrapper `child` are lazy, memoized getters; they create only
immediate child views, whose descendants remain lazy.

This is the selected Option A. Do not migrate actions/tools to a tree-free public
contract as part of this plan, and do not make direct matching traverse the lazy
compatibility nodes. Keeping the existing projection engine temporarily as a
differential oracle is a migration tool, not a second permanent matcher.

## Motivation and current costs

The completed layout migration reported roughly 2.4× strict parsing and 2.6× reporting
overhead in one local corpus sample. A later warmed, matcher-only experiment with
already-read inputs measured median 108 ms for the original matcher versus 334 ms
for current source matching across 490 reader-accepted files. These measurements
have different boundaries and are not interchangeable benchmark guarantees.

Inspection and a CPU sample identify concrete work to remove:

- `layout.ts` recursively projects wrapper and interpolation contents before a
  pattern needs them. Different rule layouts can materialize different versions.
- `ProjectionSession.intern` walks newly constructed frames again and clones list
  and wrapper nodes to establish the identities used by caches and traces.
- Grouping repeatedly classifies gaps and scans a range at successive ranks.
- `src/parse.ts` projects a complete file, then starts fresh parsing sessions for
  individual top items. Diagnostics can start further sessions on the same input.
- Repetition constructs source slices and candidate projected lists, including
  special synthetic singleton list boundaries for `**`.

Direct matching should eliminate ordinary-tree construction from attempted matches,
not merely rename projection frames or make their getters lazy while eagerly building
all descendants. The remaining cost of grouping and grammar backtracking must still
be measured.

## Preserve the existing contract

The following are unchanged under either option:

- Named `@layout` declarations, weakest-first ordering, alias canonicalization and
  distinct strongest adjacency when omitted from a declaration.
- Grammar-wide default and per-rule overrides. An unannotated named callee uses
  the grammar default, not its caller's override. Anonymous patterns use their
  owning rule's layout.
- Existing pattern syntax, including `["" left:id "." right:id]`, space/colon/newline
  patterns, wrapper shorthand, and all repetition forms.
- Lexical comment/gap classification, explicit separator continuation, operator
  runs, literal decoding and colon-suffixed delimiter recognition.
- Comma/semicolon islands, string text IDs and direct ownership of nested contents.
  No layout or repeated slice may reach through a fixed delimiter/list boundary.
- Alternative priority, action rejection through `ActionFault`, fresh successful
  action execution and the current strict/tolerant acceptance boundary.
- Bounded parsing/coloring, item recovery, lexical fallback and source spans.

Ordinary `Grammar.parse(Node)`/`parsePat(Node)` callers are an explicit compatibility
surface. Define their behavior separately from original-source matching; never claim
that a tree already aliased by a previous layout contains its original spacing.

## Direct matching representation

Retain `SourceFragment` as the identity of an input range. Introduce an internal
matching input/cursor with three cases:

1. A sequence plus `[start, end)` atom indices.
2. An existing structural atom or a bounded range of fixed-list/string children.
3. An explicitly required list boundary around a bounded child range, for singleton
   coercion and repeated-prefix matching.

The third case is a matching instruction, not a fake source node or a materialized
list tree. It must preserve the distinction between a list holding one operand and
an operand that is itself a list. The previous migration found a real `**` bug here;
keep those nested-call/string/conditional regressions.

Use indices and original owners rather than source offsets for membership. This
supports synthetic `dsl` inputs where every `loc` is `-1`. Compute spans from the
selected atoms and boundaries; retain leading/trailing trivia as evidence, never
as extra operands.

Each cursor exposes bounded operations such as `span`, `atom`, `outerKind`,
`children(kind, layout)` and `slice`. These inspect source data and yield ranges;
they must not recursively allocate a shadow grouping tree. A range boundary index
or cached partition is permitted as optional derived acceleration. Source ownership
and fragment reconstruction cannot depend on a cache or lookup table.

### Matching a list pattern

For `[kind ...patterns]` against a sequence:

1. Canonicalize the requested kind using the effective layout.
2. Inspect internal gaps and find the weakest separator class in the selected
   range. Gap classification is lexical and can be computed once; rank and alias
   interpretation depend on layout.
3. Compare the actual outer class with the requested class using the same shape
   and singleton rules as the current matcher. Equal precedence without an alias
   group must never accidentally mean equivalent spelling.
4. Iterate boundaries of that class and yield contiguous child inputs. Stronger
   boundaries remain inside the yielded ranges. No child `Node` is constructed.
5. Match each child pattern or repetition against those inputs. Named children
   receive the original range and select their own layout.

A single atom has no separator to split. Preserve its actual atom shape and apply
only the singleton/coercion rules already supported by the grammar; do not invent
one-element lists to make arbitrary patterns succeed. Empty inputs and explicitly
supplied empty ordinary lists remain distinguishable.

For example, the value-layout field rule splits `x: 2 + 3` into `[0,1)` and `[1,4)`.
`Expr` matches `[1,4)` using its effective layout. Strict versus loose path matching
compares the gaps around `.` through the layout's aliases. None of these operations
requires a colon, space or adjacency node.

### Atoms, wrappers, strings and fixed lists

- Literal and regexp patterns inspect original ID/operator atoms directly.
- Wrapper patterns check the opener and enter owned contents only if the wrapper
  pattern is attempted. Unvisited wrappers are not traversed for grouping.
- String patterns preserve the alternating text-ID/interpolation structure. Text IDs
  are lexical data, not code to regroup. Named rules on interpolation contents use
  the same direct fragment path as other code.
- Comma/semicolon patterns iterate existing list entries and preserve punctuation
  evidence. Singleton collapse/coercion is a cursor operation; it does not erase
  the underlying fixed container.

`rest`, `many`, `many-items` and multi-rest must preserve consumed ranges, alternative
priority, zero-progress checks and named-callee layout selection. Do not allocate
an array of copied child inputs for every speculative prefix. Start with bounded
range cursors. Sound arity/first-pattern pruning can follow if profiling shows prefix
search remains hot; do not change which successful alternative wins.

## Sessions, caches and limits

Create a document-local matching session reusable for entry partitioning, top-item
matching and diagnostic retries. Separate reusable immutable grouping information
from per-operation budgets, action execution, failures and trace collection.
Sharing a session must not cause one item's exhausted limit to leak into another,
or permit a cached result to bypass the cost policy for a fresh operation.

Key failure and active-recursion caches by source owner, range/boundary descriptor,
effective layout, rule and selected alternative as appropriate. Do not key them by
synthetic ordinary-node identity. Alias views of the same fragment must remain
independently matchable. Cache only successful structural information, not AST action
results; successful actions must continue to run fresh. Failure summaries may be
cached, but diagnostic rendering should not eagerly stringify trees on successful
parse paths.

Charge boundary inspection, cursor traversal, prefix attempts and recursion to
limits. Cache construction is charged; define an affordable charge for lookup/hit
work too. Preserve deterministic exhaustion behavior and lexical coloring fallback,
without promising identical step counts to the projection implementation.

## Selected consumer strategy: shallow nodes with lazy structural getters

Audit authored source and generator code, not just generated parser output. Preserve
the existing action and raw-capture contracts through the following boundary:

| Consumer | Actual information used | Selected handling |
| --- | --- | --- |
| Most frontend/IR actions | Captured values, token text, `loc`/`end` | Existing bindings and cheap top-level node fields; no child expansion |
| `isBraced` in `laminar.cst` and other shape helpers | Selected wrapper/list shape | Open only immediate children reached by the helper |
| `any`, wildcard/raw bindings, tree-valued no-action results | Ordinary-node values | Return shallow lazy views, preserving current return contracts |
| Self grammar and `toFile.ts` | Raw JS actions/imports/functions and TS annotations | Existing serialization traverses only the requested lazy view |
| Traces and `syntax-errors.ts` | Matched/refused/shaped regions and containment | Collect fragment evidence during matching; expose stable lazy node views on demand |
| `debugFailures.ts` | Rule path, source excerpt and compact tree display | Tree display opens only the requested diagnostic views |
| `highlight.ts`/captures | Binding paths, spans and acceptance evidence | Direct recognition and ranges; no compatibility nodes or child getters |
| `src/parse.ts` | File partition, item spans, recovery intersections | Direct file cursor and item ranges |
| `web/format-source.ts` | Structural traversal, comments, printing and equivalence | Explicit tree consumer; traversal expands the required file view |
| Existing `Node` APIs/builders | Supplied tree contracts | Explicit adapter preserves current behavior; supplied trees need not be rebuilt |

### Node-view contract

Provide a `nodeView(input, layout)` boundary, with the exact API name chosen during
implementation. It returns the existing node union's shape, not a second recursively
built projection object:

- ID/operator/text atoms reuse existing lexical values where safe.
- Top-level list/wrapper classification and `loc`/`end` come from the direct input
  operations. Determining an outer list kind may scan that sequence's boundaries;
  it must not project descendants.
- A list has an own enumerable `children` getter. On first access it partitions the
  current input and creates an array of shallow child views. Repeated accesses return
  the same array and child objects. Child getters remain unevaluated.
- A wrapper has an own enumerable `child` getter with the same behavior, preserving
  the existing empty-wrapper result (`undefined`) and property shape.
- String lists keep text as IDs. Opening their `children` exposes the existing
  alternating structure, with interpolation contents represented by lazy views.
- Capture the original fragment, effective layout and explicit singleton/list
  boundary in the view. A getter invoked after a rule returns must not consult a
  mutable current-rule layout or reinterpret input with its caller's layout.
- Memoize views within an input/document session by original owner, range, layout
  and boundary descriptor. Preserve stable identity for repeated access, compatible
  trace sets/maps and consumers comparing children. Source provenance stays direct;
  this cache is not required to locate source contents.
- View creation and child access never mutate source sequences. Audit existing
  ordinary-node mutation assumptions and choose accessor/data-property behavior
  explicitly; assignments or array edits on a consumer view cannot change what the
  source matcher sees. Do not silently freeze previously mutable public nodes.

Do not implement an eager getter on the action's `node` binding that constructs a
whole subtree when an action destructures its parameters. Returning the shallow node
itself must be cheap: `({node}) => ({loc: node.loc})` does not evaluate any structural
getter. Existing generated signatures may continue to destructure `node`; no action
text inference or rewrite to a new span binding is required for that fast path.

`act` and fault handling should use the input span directly where possible, or the
cheap `node.loc`/`node.end` fields. They must not force children merely to complete
AST result ranges or report an action fault. All current raw-input surfaces, including
`any`, wildcard captures, no-action results and `Failure.rule.node`, need the same
lazy boundary rather than a fallback to eager projection.

### Traversal, enumeration and explicit expansion

`Object.keys` can list the ordinary property names without invoking getters, but
object spread, `Object.assign`, `JSON.stringify`, `compact` and `stringify` may read
structural properties and expand views. Preserve their observable values and test
their behavior rather than hiding enumerable properties to improve a benchmark.

Reading `children.length` creates that immediate array, not all descendant trees.
Traversing or serializing the whole view may legitimately expand all of it. An
explicit full-expansion helper may be provided for a consumer needing plain data,
but must be a separate opt-in operation. Requesting `node` or reading top-level
fields never calls that helper. Ordinary getter traversal is enough for consumers
that already walk trees; do not clone a second complete tree for them by default.

A formatter invocation is expected to traverse much of a file. A failed-parse debug
request may traverse its selected failure region. Those costs belong to those
consumers; neither should cause every successful parse to expand an entire tree.

### Trace identity and direct matching remain separate

The matcher stores source/range/layout/pattern identities and statuses. It does not
use shallow node identity as the key for recursion, failures or successful structural
caches. It must not read `node.children` or `node.child` in order to perform a match.

Diagnostic compatibility adapters can map that evidence onto stable shallow nodes
when existing trace/diagnostic consumers request them. Merely exposing those nodes
does not open their children. `syntax-errors.ts` and debug display can traverse them
where needed. Action-free recognition uses direct ranges and binding paths throughout
and never constructs compatibility nodes or calls compiler actions.

### Decision and performance gates

Option A is selected. The earlier Option B (migrating actions, raw captures,
diagnostics and formatter to a tree-free contract) is deferred and is not an
implementation stage or fallback in this plan. Such a migration would need a separate
explicit decision if measured lazy-view usage later justifies it.

Measure shallow node objects separately from expanded child arrays, getter hits,
full-expansion requests and ordinary nodes actually visited. Span-only actions may
create or receive a shallow view, but must expand zero children. Coloring must create
zero compatibility node views. Tree-heavy consumers may retain nontrivial cost;
include their real work in end-to-end benchmarks. Compatibility and stable identity
are requirements, not reasons to restore eager whole-tree construction.

## Implementation stages

### 1. Establish a maintained performance and allocation baseline

Add a focused benchmark under `bench/` for original `e414b2a`, current projected
`5589c38` and the new direct path. Reuse the archived-baseline machinery from
`layout-migration-probe.ts` without timing archive/import/file I/O as parsing.
Warm each implementation, rotate execution order, run repeated samples sequentially
and report medians/dispersion. Do not profile concurrently with timed samples.

Measure separately: reader-only, matcher-only with pre-read inputs, end-to-end strict
parse, tolerant reporting, coloring and formatting. Include valid/invalid corpus
inputs, many small items, one large nested item, large lists and ambiguous repetition.
Record the corpus/file counts and AST acceptance/checks alongside timings.

Add counters for gap classifications/scans, partition cache hits, prefix attempts,
ordinary nodes/projection frames created, shallow views created, structural getter
misses/hits, expanded child arrays and explicit full-expansion requests. Collect
allocation/heap profiles separately from wall-time samples. Establish a performance
budget before rollout; target near-baseline parsing, without claiming that a specific
speedup is guaranteed before measurement. Do not trade correctness for an attractive
aggregate or hide long-tail regressions behind the median.

### 2. Implement and differential-test direct input operations

Introduce cursor/range operations in `layout.ts` or a small adjacent module. Reuse
compiled layouts and shared lexical gap classification. Add per-sequence boundary
classification and optional per-layout range partition caching. Avoid map-of-string
range keys and recursive whole-tree interning if numeric ranges suffice.

Test outer-kind queries, alias groups, range partitions, wrappers, fixed-list and
string boundaries, synthetic explicit list boundaries, empty inputs and punctuation
evidence. Repeatedly reinterpret original ranges under strict/value/loose layouts.
Check cursor results against current projections in tests, including random bounded
sequences/layout permutations and malformed reader output. The production direct
operations must not call the oracle themselves.

### 3. Match every pattern and repetition form directly

Integrate cursors into `grammar-lexer.ts`, preserving defaults/overrides, alternative
order, selected-option calls, progress checks and fresh actions. Provide cheap
input spans and shallow node bindings to actions. Test `x: 2 + 3` field/Expr subranges,
strict callees after loose callers, aliases, recursive rules, all repetitions,
singleton nested list operands, action rejection and budget exhaustion.

Use a small no-tree action grammar for the first benchmark. Keep existing projected
matching available only for differential testing and explicitly selected transitional
consumer boundaries. Do not run both matchers on every production input.

Exit: structural matching has no dependency on materialized ordinary-node or
Projection trees. Identical source ranges can be tried under different layouts with
stable cache/trace identities and bounded work.

### 4. Implement shallow lazy nodes and preserve consumer contracts

Implement session-memoized shallow node views and one-level `children`/`child`
getters. Bind them to existing actions/raw captures; keep result-end/fault handling
on cheap spans. Verify actual generated action parameter destructuring leaves all
structural getters unopened for position-only actions. No new action-context API
or broad action rewrite is required.

Wire diagnostic trace adapters, debug display, self-grammar raw captures/serialization
and formatter traversal through those views. Preserve stable identity, enumerable
property behavior, empty wrappers/lists, string text IDs and ordinary public APIs.
Test repeated getter access, descendant laziness, deferred access after a rule layout
switch/return, object spread/JSON, view mutation isolation and zero expansion on
rejected alternatives that do not inspect a consumer node.

Regenerate self grammar, frontend parser/syntax and both IR parsers. Two formatted
self-generation passes and all maintained generation commands must be deterministic.
Keep a clear distinction between source fragments, lazy consumer nodes and pattern/AST
objects. The old eager projector remains an oracle only until comparisons pass.

### 5. Share the direct engine with action-free tooling and production entry points

Wire `highlight.ts` to the same splitting, aliases, shape/coercion and named-rule
layout operations. Preserve its independent ranking/partial-match policy and budgets;
sharing primitives must not run compiler actions or turn strict acceptance into a
requirement for coloring incomplete input.

Wire `src/parse.ts` file partitioning, top-item matching and diagnostic retry to one
source session with explicit per-operation limits. Migrate entry-boundary/CLI/IR
fixture adapters and web formatting through the selected shallow-view boundary. Retain
strict/tolerant recovery evidence; do not split the file before its entry layout has
interpreted the top-level sequence.

### 6. Validate, compare and remove the eager projection path

Run targeted reader/layout/declaration/matching/reconciliation/bootstrap/recovery,
diagnostic, highlighting, formatter and affected language/IR tests by explicit file.
Follow current AGENTS/CLAUDE instructions: preview change-aware selection, and do not
run a full/core suite without explicit authorization. Run repository typecheck and
scoped formatting/generated-artifact checks.

Use the maintained migration probe to compare against both the projected commit
and the original baseline. Preserve all accepted/rejected programs, semantic ASTs,
source ranges, diagnostic codes/messages, recovery metadata, lexical streams and
format/comment behavior except already documented migration corrections. Recount
inputs rather than copying previous totals; the completed migration covered 498
`.lm`, seven grammars and representative/embedded/emitted IR. Diagnostic and coloring
resource limits may complete more work when implementation costs shrink; record
such differences separately from language acceptance.

Repeat performance/allocation measurements with shallow consumer views fully wired.
Include view allocation and actual getter-triggered expansion, especially formatter
and diagnostic traversal, not just the no-action matcher microbenchmark. Verify large/deep/malformed input bounds
and repetition tails. Remove production `ProjectionSession`/`intern` and the eager
recursive projection path only once their consumers and caches are replaced. Keep
only shallow lazy consumer nodes, any explicitly requested full-expansion helper,
and declared legacy Node API support. Move this plan to `docs/done/` after the
selected design and all completion gates are satisfied.

## Completion checklist

- [ ] Source matching consumes ranges directly and never requires a projected tree.
- [ ] DSL syntax, defaults, overrides, aliases, fixed lists and string IDs are unchanged.
- [ ] Repetition, recursion, cache isolation and budgets preserve their contracts.
- [ ] Option A is implemented across actions, raw captures, traces, tools and APIs.
- [ ] Span-only actions expand zero child arrays; action-free coloring creates zero
  compatibility node views.
- [ ] `children`/`child` getters are one-level, lazy and memoized, with stable identities
  and deferred access using the view's captured fragment/layout.
- [ ] Raw captures, no-action returns, diagnostics, debugging and formatting follow
  the shallow lazy boundary explicitly; all structural expansion is accounted for.
- [ ] Differential corpus/IR/diagnostic/formatting checks and targeted tests pass.
- [ ] Typecheck, scoped formatting and deterministic bootstrap/generation pass.
- [ ] Warm end-to-end benchmarks and allocation profiles meet the agreed budget,
  with long-tail behavior and remaining costs reported honestly.
