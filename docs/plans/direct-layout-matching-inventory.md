# Direct layout matching: baselines, inventory and API change record

Stage 1 deliverables of the [direct layout matching plan](direct-layout-matching-plan.md). Nothing
here changes the compiler: it records what exists (at `91048bd`, the plan's starting point), how it
is measured, what the rollout must achieve, and which source-node contracts the later stages change
on purpose. Stage 6 and the differential tests treat this file as the list of intended differences.

## 1. Benchmark: `bench/layout-matching.ts`

```sh
bun bench/layout-matching.ts                       # full corpus, 7 samples, 2 warmup passes
bun bench/layout-matching.ts --quick               # ~1.5 min smoke run (every 8th corpus file, scale 0.2, 3 samples)
bun bench/layout-matching.ts --workload malformed --phase strict,report
bun bench/layout-matching.ts --json /tmp/out.json --check    # exit 1 when a conclusive budget gate fails
bun bench/layout-matching.ts --arms projected,current        # skip the original arm
```

A full run takes roughly 15 minutes. Run it alone: do not profile, build or test concurrently.

**Arms.** `original` is `e414b2a` (eager list-tree reader: `readFile` then `grammar.parse`).
`projected` is `5589c38` (`readSourceLayout` then `grammar.parseSource`, recursive projection).
`current` is the working tree, loaded through the same source-path adapter; today it is still the
projected design, so `current` and `projected` agree. It becomes the direct path as stages 2 to 5 land.
If those stages rename `readSourceLayout`/`parseSource`, adapt `sourceArm` in the bench, nothing else.
Archived arms are extracted with `parser-generator/archived-baseline.ts` (the loader factored out of
`layout-migration-probe.ts`, which now uses it too). Extraction, imports, corpus reads, input
generation and reader output used as matcher input are all outside timed regions.

**Phases.** `reader` (strict read), `matcher` (`File` rule on already-read input), `strict`
(read + match), `report` (`src/parse.ts`, tolerant read + per-item parse + diagnostics), `color`
(`src/highlight.ts`), `format` (`web/format-source.ts`; formatter refusals are timed as refusals).

**Workloads.** `corpus-valid` (468 repository `.lm` files that parse; `format` only for the 245
under `examples/`), `corpus-invalid` (22 reader-accepted files with syntax errors),
`corpus-recovery` (8 files the strict reader rejects: tolerant paths only), `many-small-items`
(150 and 1,200 small functions in one file), `large-sequences` (1,500-term sum, 300 calls, 120 lets,
2,000-element list, 200 match arms, 100-step path), `deep-nesting` (parens, calls, blocks and else-if
chains 30 to 80 deep), `malformed` (reader-valid syntax errors, an unbalanced opener and a stray
closer) and `repetition-ambiguity` (micro grammars for greedy `many` before a literal, `mrest` of a
two-alternative callee, `many-items` in a comma list and right recursion through `rest`, each
accepted and refused). The malformed `bad-tail` input is deliberately only 100 terms: matching its
failure is roughly cubic in the projected design (0.3 s at 100 terms, 14 s at 400 in a one-off probe).

**Method.** One sample is a whole pass over a workload; per-input times are kept as well. After warmup,
arm order is rotated every sample, passes run strictly sequentially and a GC runs before each. Output
is median, MAD% and the slowest input per arm, plus ratios to the first arm. Outcomes (acceptance and
semantic AST, report diagnostics/recoveries/items, highlight spans, formatter output) are hashed per
input in an untimed pass and compared to the first arm, so drift is visible next to timing.

**Counters** are gathered in a separate untimed pass. For legacy trees the bench temporarily wraps
`ProjectionSession` and reports `cacheHits`/`cacheMisses` (project calls), `sequenceSlices`
(`slice` + `listSlice`), `groupingNodes` (unique layout-kind list nodes in projection frames),
`projectionFrames` and `projectionWork` (steps charged through its work callback). The direct path
reports through a documented global: when `globalThis.__laminarLayoutCounters` is an object, it may
increment `boundaryScans`, `boundaryClassifications`, `cacheHits`, `cacheMisses`, `prefixAttempts`,
`sequenceSlices`, `groupingNodes`, `projectionFrames`. Production code must reduce this to one global
lookup per session, and must report explicit zeros for `groupingNodes` and `projectionFrames`
(unreported counts fail the allocation gate). `boundaryScans`, `boundaryClassifications` and
`prefixAttempts` have no legacy equivalent (shown as `-`): stage 2/3 should add them so before/after
use is comparable only from then on.

## 2. Recorded baseline (2026-12-13, `91048bd`)

Apple M5 Pro (18 cores), Bun 1.4.2, 7 samples, 2 warmups, scale 1, single run. Medians in ms over a
whole-workload pass. MAD was at most 8% on every row (almost all at most 3%). Ratio is projected over
original; `current` was within noise of `projected` everywhere (it is the same code).

| workload/phase | inputs | original | projected | ratio |
| --- | --- | --- | --- | --- |
| corpus-valid/reader | 468 | 21.8 | 29.7 | 1.36x |
| corpus-valid/matcher | 468 | 82.4 | 272.5 | 3.31x |
| corpus-valid/strict | 468 | 113.7 | 343.3 | 3.02x |
| corpus-valid/report | 468 | 136.5 | 368.2 | 2.70x |
| corpus-valid/color | 468 | 203.8 | 386.2 | 1.90x |
| corpus-valid/format | 245 | 39.1 | 87.2 | 2.23x |
| corpus-invalid/matcher | 22 | 2.3 | 9.7 | 4.20x |
| corpus-invalid/strict | 22 | 6.0 | 15.2 | 2.56x |
| corpus-invalid/report | 22 | 22.0 | 50.9 | 2.31x |
| corpus-invalid/color | 22 | 21.4 | 36.6 | 1.71x |
| corpus-recovery/report | 8 | 1.1 | 2.2 | 2.02x |
| corpus-recovery/color | 8 | 1.4 | 1.8 | 1.35x |
| many-small-items/reader | 2 | 7.1 | 12.1 | 1.72x |
| many-small-items/matcher | 2 | 41.7 | 91.5 | 2.20x |
| many-small-items/strict | 2 | 45.7 | 104.3 | 2.28x |
| many-small-items/report | 2 | 50.0 | 110.0 | 2.20x |
| many-small-items/color | 2 | 28.7 | 125.9 | 4.39x |
| many-small-items/format | 2 | 17.2 | 47.9 | 2.78x |
| large-sequences/reader | 6 | 3.0 | 4.8 | 1.62x |
| large-sequences/matcher | 6 | 4.2 | 388.3 | 92.89x |
| large-sequences/strict | 6 | 6.9 | 394.0 | 56.79x |
| large-sequences/report | 6 | 7.3 | 35.9 | 4.94x |
| large-sequences/color | 6 | 15.2 | 46.9 | 3.09x |
| large-sequences/format | 6 | 6.9 | 16.8 | 2.43x |
| deep-nesting/reader | 4 | 0.2 | 0.4 | 1.66x |
| deep-nesting/matcher | 4 | 1.4 | 124.9 | 90.03x |
| deep-nesting/strict | 4 | 2.2 | 122.7 | 56.46x |
| deep-nesting/report | 4 | 2.0 | 38.2 | 19.11x |
| deep-nesting/color | 4 | 4.2 | 65.9 | 15.67x |
| deep-nesting/format | 4 | 4.8 | 5.3 | 1.11x |
| malformed/matcher | 2 | 4.4 | 380.3 | 86.92x |
| malformed/strict | 2 | 5.4 | 377.0 | 69.73x |
| malformed/report | 4 | 21.1 | 57.9 | 2.75x |
| malformed/color | 4 | 25.8 | 85.6 | 3.32x |
| repetition-ambiguity/reader | 6 | 3.0 | 4.7 | 1.58x |
| repetition-ambiguity/matcher | 6 | 0.9 | 218.9 | 254.12x |
| repetition-ambiguity/strict | 6 | 3.5 | 228.1 | 64.30x |

What this baseline says:

- The earlier estimates hold for real source: the projected design costs about 2.7x (reporting) to
  3.0x (strict parsing) the original, and 3.3x for the matcher alone; its reader is 1.4x.
- Whole-file strict matching is far worse than per-item reporting on large or deep single items
  (57x to 93x versus 5x to 19x): the projected strict path projects the entire sequence under every
  nested layout. Reporting wins by partitioning into items first. The direct path must make
  both cheap.
- Failure and ambiguity are the long tail. A 100-term sum with a trailing operator costs about 280 ms
  to refuse, and the micro repetition grammars reach 250x the original matcher.
- Corpus-wide counters (strict, 468 files): 172,167 projection frames, of which 64,572 are
  materialized grouping lists, with 168,365 shallow slices and 389,969 cache hits against 70,443
  misses. Reporting builds 252,063 frames and 83,185 grouping lists over the same files.
  The direct path should read 0 for both.

Outcome drift already present between original and projected (reported by the bench, expected, and
not introduced by this plan): highlight output differs on 2 corpus-valid, 2 corpus-invalid and several
synthetic inputs (additional grammar labels, as the migration probe records for `tea-ui` and
friends); the formatter newly accepts `examples/platforms/tea-ui/platform/Driver.lm`; the report for a
few synthetic inputs differs in spans or diagnostics (`path-chain`, `else-if`, `bad-tail`);
action-free micro grammars (`rest-recursion`) return nodes of intentionally different shape.
Acceptance and semantic ASTs agree on every corpus input.

## 3. Rollout budget

Gates compare medians measured in the same run (machine speed cancels), require 7 samples and at most
15% MAD (either arm) to count as conclusive, and are encoded in `budget` in
`bench/layout-matching.ts`. `bun bench/layout-matching.ts --check` exits 1 on any conclusive failure.

| Gate | Typical workloads (`corpus-*`, `many-small-items`) | Stress workloads (`large-sequences`, `deep-nesting`, `malformed`, `repetition-ambiguity`) |
| --- | --- | --- |
| reader, current / original | at most 1.5x | at most 1.5x |
| matcher, strict, report, color, format, current / original | at most 1.25x | at most 2.0x |
| any phase, current / projected | at most 1.05x (never slower than what it replaces) | same |
| worst single input, current / original (inputs the original needs at least 0.25 ms for) | at most 2.0x | at most 2.0x |
| `groupingNodes`, `projectionFrames` in every counted phase | exactly 0, explicitly reported | exactly 0, explicitly reported |

Rationale: "near-baseline" means a quarter over the original on real source, where the baseline shows
today's cost is 2x to 3x. Stress inputs get a looser bound because the direct matcher may still pay
for ambiguous prefixes until profiling justifies pruning, but they must stay within a small constant
of the original instead of the present 50x to 250x. Neither bound promises a speedup over the
original. The reader bound reflects that the unified reader keeps spans and classified gaps the
original did not (1.4x to 1.7x now). Wall-clock numbers vary across machines; only ratios and the
zero-allocation counters are gates. Report remaining misses honestly at stage 6 instead of adjusting
the budget silently: change it only in this file and the bench together, with a reason.

Not gated but recorded each run: cache hits/misses, `sequenceSlices`, and (once reported) boundary
scans/classifications and prefix attempts. Stage 3 should set a numeric ceiling for prefix attempts
on `repetition-ambiguity` from its first measurement.

## 4. Consumer inventory

Everything below touches the projected tree, the `projectSource`/`parseFragment`/`traceFragment`
session API, `Node` grouping shape, or separator metadata at `91048bd`. "Stage" is where the plan
changes it.

### Matcher, reader and layout core

| File | Contract used today | Stage |
| --- | --- | --- |
| `parser-generator/lexer.ts` | `Node` union with `separators?` on wrapper and list; `SourceSeparator`; `SourceGap.separators`; `SourceFixedList.separators`; gap-punctuation helpers (`hard`, `RawSourceGap`, lines ~807 to 890); `structuralView` projects with `defaultLayout` to build ordinary nodes for `read`/`readLine`/`readLines`/`readFile`; `dsl` and `stringify`/`compact` assume list kinds `' '`, `':'`, `''`, `'\n'` | 2, 5 |
| `parser-generator/layout.ts` | `SourceFragment`, `projectFragment`, `ProjectionSession` (`project`/`intern`/`slice`/`listSlice`), `sourceFromNode`/`fragmentFromNode` (synthetic Node to source), `sourceSeparators`, `sourceContents` | 2 (cursor ops), 6 (delete projection) |
| `parser-generator/grammar-lexer.ts` | `Grammar.parse`/`parseSource`/`parseFragment`/`projectSource`/`parsePat*`/`trace*`; `Context.projections`; repetition matching around lines 885 to 1030 (`slice`/`listSlice` prefix chunks); `collectBindings`; `malformedLayout(node)` | 3 |
| `parser-generator/highlight.ts` | own `ProjectionSession` use with action-free matching, budgets and ranking | 5 |
| `parser-generator/debugFailures.ts` | `compact(failure.rule.node)` display of projected nodes | 4 |
| `parser-generator/toFile.ts`, `make.ts` | `stringify` of `any`-captured raw code/annotations (`function`, `const`, `import`, `rest:*any`, `ann:any`); `dslHead`; `make.ts` reads grammars with legacy `readFile` | 4 |
| `parser-generator/self.cst` (+ `self-lexer.ts`) | `:any` and `*any` captures (7), `Grammar.malformedLayout(node)` | 4 |
| `src/self-back.cst` | three `*any` raw captures | 4 |
| `parser-generator/json.cst` | `node as Id` cast on a regex capture only | 4 (check) |

### Grammar actions

Across `src/frontend/laminar.cst` (293 `node` mentions), `src/ir.cst` (39), `src/value-passing/ir.cst`
(35), `src/frontend/laminar-hs.cst` (23), `parser-generator/self.cst` (14): all but three are
`node.loc`/`node.end` and stay valid if the action `node` is the correct source range. The
grouping-sensitive ones are the only ones needing explicit regressions:

- `isBraced(node)` in `src/frontend/laminar.cst` (line 677, helper at 681, generated into
  `laminar-parser.ts`) walks `type === 'list'` and `children.length === 1`.
- `Grammar.malformedLayout(node)` in `self.cst` (line 32) inspects a layout declaration's raw node.
- `typePath(node)` and `asType(node)` take AST values named `node`, not source nodes (no change).

Generated parsers to regenerate and diff at stage 4 (`bun run laminar-parser`, `bun run self`,
`bun run irp`, two formatted self-generation passes must agree): `parser-generator/self-lexer.ts`,
`src/frontend/laminar-parser.ts`, `src/frontend/laminar-syntax.ts`, `src/ir-parser.ts`,
`src/value-passing/ir-parser.ts`.

### Production tree consumers

| File | Contract used today | Stage |
| --- | --- | --- |
| `src/parse.ts` | `projectSource('File')`, items from `root.children`/`root.node.kind === '\n'`, `parseFragment('TopItem', frame.fragment)`, recoveries intersected by `node.loc`/`node.end` | 5 |
| `src/frontend/syntax-errors.ts` | `grammar.trace*`/`parseFragment` with `trace.fragments` identity keyed on projected nodes; ~28 `list`/`children`/`kind` tests (lines 18 to 475) including `kind === ' '`, `'\n'`, `';'`, `','`, `':'` and `''` | 4 |
| `src/frontend/recovery.ts` | `wordsOf(node)` and `item.children.some(op '::')` over the ordinary `Node` | 4 |
| `src/entry-boundary.ts` | `projectSource('File')` twice, `kind === '\n'` partition, `parseFragment('FileItem', ...)` | 5 |
| `src/highlight.ts` | `readSourceLayoutTolerant` then `captureSourceSyntax` | 5 |
| `web/format-source.ts` | `projectSource('File').node`, `compact(projectSource(...))` self-check, `kind === '"'` and generic list branches (lines 72 to 96), `dsl` | 4 |
| `cli/run.ts` | `grammar.parseSource('File', readSourceLayout(...).root)` | 5 (likely unchanged) |
| `src/frontend/doc-comments.ts`, `laminar-helpers.ts` | `scanSource` / `Op` / `decodeChar` only: lexical, unaffected | none |
| `src/modules.ts`, `src/frontend.ts`, `src/frontend/impls.ts`, `src/repl.ts`, `src/platform*.ts`, `src/default-platform.ts`, `src/implicit-main.ts`, `web/platform.ts`, `web/bundled-platforms.ts` | call `parseSource`/`parseFragment` through the report API only, or read parsed AST (no source-node shape) | verify only |

### Programmatic layout-list builders (`dsl`)

Builders construct grouped trees by hand and `stringify` them; they need the decision in the plan
("audit `dsl.list` calls using layout kinds"):

| Site | Use |
| --- | --- |
| `src/decompose.ts` (31 calls, kinds `' '`, `''`, `'"'`, `'('`, `'{;'`), `maybeWrap` at line 962 reads `node.kind === ''` | IR printing for the legacy evaluator |
| `src/value-passing/decompose.ts` (25 calls), `maybeWrap` at line 272 | value-passing IR printing |
| `src/typed-ir/print-typed.ts` (12 calls) | typed-IR text, round-tripped by IR fixtures |
| `src/concrete-ir/print-concrete.ts` (13 calls) | concrete-IR text |
| `web/format-source.ts` | rebuilds formatted trees |
| tests: `parser-generator/layout.test.ts` (6 `dsl.list`), `layout-matching.test.ts` (1), `lexer-improvements.test.ts` (1) | synthetic layout-kind lists as matcher input |

All of these use `' '`, `':'`, `''`, `'\n'` list kinds as ordinary grouped output. The proposal is
that printers keep building `dsl` trees only to `stringify` them (printing is not matching) and that
`dsl.list` with layout kinds stays supported for printing, while matching synthetic layout lists is
either converted to sequence builders or goes through the documented legacy-input adapter, never
a hidden materializer.

### Public readers and fixtures

`read`, `readLine`, `readLines`, `readFile` (legacy ordinary-node API, built on `structuralView`) are
used by `parser-generator/make.ts`, `parser-generator/*.test.ts`, `test/lens.ts`,
`test/backend/{legacy-reference,lm-corpus,typed-program}.ts` and many `test/*.test.ts` files.
`readLinesTolerant` and `readSourceLayout*` feed `src/parse.ts`, `src/highlight.ts`,
`src/entry-boundary.ts`, `web/format-source.ts`, `cli/run.ts`, `test/fixtures.ts` and
`src/value-passing/fixtures.ts` (the last two also construct a `ProjectionSession` and slice item
frames for embedded `ir->` fixtures).

### Tests that assert the contracts being changed

Update (not bless) when the corresponding stage lands:

- Separators: `parser-generator/lexer.test.ts` (3 snapshots with `"separators"`),
  `lexer-improvements.test.ts` (lines 90 to 99: `node.separators`, `readLines(...).separators`,
  wrapper `separators`, tolerant parity), `source-layout.test.ts` (lines 105, 114, 161: container and
  gap punctuation), `layout-matching.test.ts` (line 373 returns `node.separators`),
  `layout-declarations.test.ts` line 96 is a layout-declaration test, unrelated.
- Projection and grouping shape: `parser-generator/layout.test.ts` (25 projection uses, 24 `compact`),
  `layout-matching.test.ts`, `source-layout.test.ts` (5 projection uses), `lexer.test.ts` and
  `lexer-improvements.test.ts` (`compact` snapshots of grouped trees), `angle-types.test.ts`,
  `grammar-lexer.test.ts`, `reconciliation.test.ts`, `self.test.ts`, `json.test.ts`.
- Consumers: `test/layout-migration.test.ts`, `test/parser-recovery.test.ts`,
  `test/highlight.test.ts`, `test/web-format.test.ts`, `test/doc-comments.test.ts`,
  `test/opaque-syntax.test.ts`, `test/method-calls.test.ts`, `test/mutual-recursion.test.ts`.
- The migration probe, `parser-generator/layout-migration-probe.ts`, remains the differential oracle
  (`ProjectionSession` import and `grammar.projectSource` use are removed only at stage 6).

## 5. Intended API changes (node shape and separator metadata)

These are intentional contract changes, to be asserted explicitly and excluded from "unexplained
language regression" diffs. Language acceptance, semantic ASTs, meaningful spans, diagnostics,
recovery and lexical events must still match the original/projected baselines.

| Surface | Today (`91048bd`) | After the plan | Where stated in tests/notes |
| --- | --- | --- | --- |
| `Node` union | `id`, `op`, `wrapper`, grouped `list` (kinds `' '`, `':'`, `''`, `'\n'`, `'"'`, `','`, `';'`) | adds `sequence` (`head` + `tail: {gap, atom}[]`); `list` remains only for `','`, `';'` and strings | stage 2 |
| Source-only types | `SourceSequence`, `SourceNonEmptySequence`, `SourceWrapper`, `SourceFixedList`, `SourceNode`, `SourceContents`, `SourceFragment`, `Projection` | consolidated into `Node`; `SourceFragment`/`Projection` deleted | stages 2, 6 |
| Wrapper contents | `child` is the grouped node (ordinary API) or `SourceContents` (source API) | one `child?: Node` | stage 2 |
| Action `node` | the grouped projected node for the matched pattern | the matched source node or shallow sequence slice; `node.loc`/`node.end` unchanged | stage 3, 4 |
| `node.type`/`kind`/`children` on grouping lists | grouping lists exist for space/colon/newline/adjacency | do not exist; consumers use `isBraced`-style predicates, ranges or `outerKind(input, layout)` | stage 4 |
| `any`/raw captures | grouped node (or slice) | source node or shallow sequence slice; serialized directly | stage 4 |
| `Wrapper.separators`, list `separators`, `readLines(...).separators`, `readFile(...).node.separators`, `sourceSeparators`, `SourceSeparator`, gap `separators` arrays | punctuation spans of discarded redundant `,`/`;`/`:` | removed; classified gaps only | stage 2 |
| Redundant punctuation | retained as evidence, printed back by consumers that read it | normalized: `[a,,b,]` reads and prints as `[a,b]` (no empty entries added); acceptance unchanged | stages 2, 5 |
| Fixed lists (`,`/`;`) | children plus punctuation ledger | normalized real children only | stage 2 |
| `read`/`readLine`/`readLines`/`readFile` | build the default-layout grouped tree via `structuralView` | return unified nodes (sequence-based); documented shape change; optional documented legacy-input adapter for external callers, not on production paths | stage 5, 6 |
| `dsl.list(kind, ...)` with layout kinds | grouped list (also matcher input via `sourceFromNode`) | builders for printing keep working; matching synthetic layout lists needs sequence builders or the documented adapter | stage 4 |
| `Grammar.projectSource`, `ProjectionSession`, `traceFragment`/`parseFragment` fragments | production session API | replaced by range/cursor entry points; projection kept only as a test oracle until stage 6 | stages 3, 5, 6 |
| `debugFailures`, `compact`/`stringify` display | grouped tree display | source sequence or range description; no effect on diagnostic selection | stage 4 |
| Formatting | grouped-tree walk | source-node walk with normalized separators; comment/doc attachment, idempotence and refusals unchanged | stage 4 |

Differential tests should therefore compare logical grouping decisions against the archived
projection oracle and semantic ASTs against both baselines, and assert node-shape changes only
through the new contracts above. Anything that changes outside this table is a regression.

## 6. Verification performed for stage 1

- `bun bench/layout-matching.ts` (full) produced section 2; `--quick` and `--check` runs confirm the
  budget plumbing.
- `bun parser-generator/layout-migration-probe.ts` still passes after switching to the shared
  baseline loader.
- `bun run typecheck` and `oxfmt` on the touched files.

## 7. Stage 2 record: unified `Node` and direct cursor operations

What landed (`parser-generator/lexer.ts`, `layout.ts`, new `layout-cursor.ts`):

- `Node = Id | Op | Wrapper | List | SourceSequence | EmptySource`. `SourceSequence`
  (`head`, `tail: {gap, atom}[]`, `leading`/`trailing`, spans) is the reader's output for every
  space/colon/newline/adjacency run; `list` is emitted for `,`, `;` and strings only. `Wrapper.child`
  is a `Node` (a sequence, a fixed list or, as read, `EmptySource`; the grouped/ordinary form still uses
  `undefined` for empty). `EmptySource` is the existing empty-content contract (it keeps its
  boundary trivia), not an operand.
- `SourceGap = {loc, end, text, kind}` where `kind` is the layout class decided once by the reader
  (colon, then newline, then any trivia, then adjacency). `classifySourceGap` is removed.
- Removed: `SourceSeparator`, `Wrapper.separators`, list `separators`, `SourceGap.separators`,
  `sourceSeparators`, `readLines(...).separators`, `readLinesTolerant(...).separators`,
  `readFile(...).node.separators`, and the source-only types `SourceNode`, `SourceWrapper`,
  `SourceFixedList`, `SourceNonEmptySequence`, `SourceContents`. The reader still tracks punctuation
  while structuring a gap, but only inside `structureSourceSequence`; nothing is stored. `[a,,b,]`
  reads as a two-entry list; `[,]` stays an empty fixed list.
- `LayoutSession` (`layout-cursor.ts`) provides ranges (`SequenceRange`: owner plus `[start,end)`,
  optional explicit `boundary` descriptor), `weakestRank`, `partition` (outer kind and child bounds,
  cached by owner, layout and range), `outerKind`, `children`, `chunk` (consecutive partition
  children), `slice` (shallow `SourceSequence` sharing atoms and gap/atom pairs; spans are those of
  the contained atoms, matching the old grouped node), `rangeSpan`/`nodeSpan`. It builds no grouping
  node or frame, supports synthetic `loc = -1` input by index, and takes an optional `charge`
  callback for budgets.
- Counter protocol: `LayoutSession` reads `globalThis.__laminarLayoutCounters` once per session and
  reports `boundaryScans`, `boundaryClassifications`, `cacheHits`, `cacheMisses` and
  `sequenceSlices`, with explicit zeros for `groupingNodes` and `projectionFrames`.
  `prefixAttempts` belongs to the stage 3 repetition matcher. `bench/layout-matching.ts` needed no
  change: its legacy wrappers and the global protocol already compose (a fresh run shows `current`
  within noise of `projected`, since production still projects).

Adapted minimally (kept compatible, migrated in the stage noted):

- Projection (`projectFragment`, `ProjectionSession`, `sourceFromNode`) now consumes the unified nodes
  and still produces grouped `list` nodes with layout kinds for the matcher, `read`/`readLine`/
  `readLines`/`readFile` and `dsl` printers. Those layout-kind lists remain legal in `List` until the
  consumers move (stages 3 to 6). `sourceFromNode` passes sequence nodes through unchanged.
- `stringify`/`compact` accept sequences directly (flat join by gap class; `['seq', atom, kind, atom,
  ...]`), without grouping.
- Tests updated for intentional changes: removed separator snapshots and assertions
  (`lexer.test.ts`, `lexer-improvements.test.ts`, `source-layout.test.ts`, `layout-matching.test.ts`)
  now assert normalization and the absence of separator metadata; `layout.test.ts` reads
  `gap.kind` instead of `classifySourceGap`.

Differential coverage (`parser-generator/layout-cursor.test.ts`, oracle `5589c38`): generated
sources (seeded) and tolerant-read garbage under a dozen layouts (permutations, aliases, explicit and
implicit adjacency) compare full logical grouping shapes (through wrappers, strings, fixed lists,
empty and singleton cases), outer kinds, partition bounds, slice membership/spans and gap
classification against the oracle projection for the whole root and random bounded ranges, repeated
through one cached session and fresh sessions, plus synthetic offset-free nodes reinterpreted
strict, loose, strict.

Deferred: grammar matching still goes through projection (stage 3); `isBraced`, raw captures, traces,
`syntax-errors.ts`, formatter and `src/parse.ts` partitioning (stages 4 and 5); narrowing `ListKind`
to `,`/`;`/`"` and deleting projection (stage 6). `EmptySource` gap trivia and the optional
`SequenceRange.boundary` are the only parts of the model stage 3 may still simplify.
