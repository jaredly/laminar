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

| workload/phase               | inputs | original | projected | ratio   |
| ---------------------------- | ------ | -------- | --------- | ------- |
| corpus-valid/reader          | 468    | 21.8     | 29.7      | 1.36x   |
| corpus-valid/matcher         | 468    | 82.4     | 272.5     | 3.31x   |
| corpus-valid/strict          | 468    | 113.7    | 343.3     | 3.02x   |
| corpus-valid/report          | 468    | 136.5    | 368.2     | 2.70x   |
| corpus-valid/color           | 468    | 203.8    | 386.2     | 1.90x   |
| corpus-valid/format          | 245    | 39.1     | 87.2      | 2.23x   |
| corpus-invalid/matcher       | 22     | 2.3      | 9.7       | 4.20x   |
| corpus-invalid/strict        | 22     | 6.0      | 15.2      | 2.56x   |
| corpus-invalid/report        | 22     | 22.0     | 50.9      | 2.31x   |
| corpus-invalid/color         | 22     | 21.4     | 36.6      | 1.71x   |
| corpus-recovery/report       | 8      | 1.1      | 2.2       | 2.02x   |
| corpus-recovery/color        | 8      | 1.4      | 1.8       | 1.35x   |
| many-small-items/reader      | 2      | 7.1      | 12.1      | 1.72x   |
| many-small-items/matcher     | 2      | 41.7     | 91.5      | 2.20x   |
| many-small-items/strict      | 2      | 45.7     | 104.3     | 2.28x   |
| many-small-items/report      | 2      | 50.0     | 110.0     | 2.20x   |
| many-small-items/color       | 2      | 28.7     | 125.9     | 4.39x   |
| many-small-items/format      | 2      | 17.2     | 47.9      | 2.78x   |
| large-sequences/reader       | 6      | 3.0      | 4.8       | 1.62x   |
| large-sequences/matcher      | 6      | 4.2      | 388.3     | 92.89x  |
| large-sequences/strict       | 6      | 6.9      | 394.0     | 56.79x  |
| large-sequences/report       | 6      | 7.3      | 35.9      | 4.94x   |
| large-sequences/color        | 6      | 15.2     | 46.9      | 3.09x   |
| large-sequences/format       | 6      | 6.9      | 16.8      | 2.43x   |
| deep-nesting/reader          | 4      | 0.2      | 0.4       | 1.66x   |
| deep-nesting/matcher         | 4      | 1.4      | 124.9     | 90.03x  |
| deep-nesting/strict          | 4      | 2.2      | 122.7     | 56.46x  |
| deep-nesting/report          | 4      | 2.0      | 38.2      | 19.11x  |
| deep-nesting/color           | 4      | 4.2      | 65.9      | 15.67x  |
| deep-nesting/format          | 4      | 4.8      | 5.3       | 1.11x   |
| malformed/matcher            | 2      | 4.4      | 380.3     | 86.92x  |
| malformed/strict             | 2      | 5.4      | 377.0     | 69.73x  |
| malformed/report             | 4      | 21.1     | 57.9      | 2.75x   |
| malformed/color              | 4      | 25.8     | 85.6      | 3.32x   |
| repetition-ambiguity/reader  | 6      | 3.0      | 4.7       | 1.58x   |
| repetition-ambiguity/matcher | 6      | 0.9      | 218.9     | 254.12x |
| repetition-ambiguity/strict  | 6      | 3.5      | 228.1     | 64.30x  |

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

| Gate                                                                                    | Typical workloads (`corpus-*`, `many-small-items`) | Stress workloads (`large-sequences`, `deep-nesting`, `malformed`, `repetition-ambiguity`) |
| --------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| reader, current / original                                                              | at most 1.5x                                       | at most 1.5x                                                                              |
| matcher, strict, report, color, format, current / original                              | at most 1.25x                                      | at most 2.0x                                                                              |
| any phase, current / projected                                                          | at most 1.05x (never slower than what it replaces) | same                                                                                      |
| worst single input, current / original (inputs the original needs at least 0.25 ms for) | at most 2.0x                                       | at most 2.0x                                                                              |
| `groupingNodes`, `projectionFrames` in every counted phase                              | exactly 0, explicitly reported                     | exactly 0, explicitly reported                                                            |

Rationale: "near-baseline" means a quarter over the original on real source, where the baseline shows
today's cost is 2x to 3x. Stress inputs get a looser bound because the direct matcher may still pay
for ambiguous prefixes until profiling justifies pruning, but they must stay within a small constant
of the original instead of the present 50x to 250x. Neither bound promises a speedup over the
original. The reader bound reflects that the unified reader keeps spans and classified gaps the
original did not (1.4x to 1.7x now). Wall-clock numbers vary across machines; only ratios and the
zero-allocation counters are gates. Report remaining misses honestly at stage 6 instead of adjusting
the budget silently: change it only in this file and the bench together, with a reason.

Not gated but recorded each run: cache hits/misses, `sequenceSlices`, boundary scans/classifications
and prefix attempts. Prefix attempts on `repetition-ambiguity` have a deterministic ceiling (set at
stage 3, see section 8): the counter is exact, so it is checked even when timing is noisy.

## 4. Consumer inventory

Everything below touches the projected tree, the `projectSource`/`parseFragment`/`traceFragment`
session API, `Node` grouping shape, or separator metadata at `91048bd`. "Stage" is where the plan
changes it.

### Matcher, reader and layout core

| File                                            | Contract used today                                                                                                                                                                                                                                                                                                                                                                                  | Stage                                 |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `parser-generator/lexer.ts`                     | `Node` union with `separators?` on wrapper and list; `SourceSeparator`; `SourceGap.separators`; `SourceFixedList.separators`; gap-punctuation helpers (`hard`, `RawSourceGap`, lines ~807 to 890); `structuralView` projects with `defaultLayout` to build ordinary nodes for `read`/`readLine`/`readLines`/`readFile`; `dsl` and `stringify`/`compact` assume list kinds `' '`, `':'`, `''`, `'\n'` | 2, 5                                  |
| `parser-generator/layout.ts`                    | `SourceFragment`, `projectFragment`, `ProjectionSession` (`project`/`intern`/`slice`/`listSlice`), `sourceFromNode`/`fragmentFromNode` (synthetic Node to source), `sourceSeparators`, `sourceContents`                                                                                                                                                                                              | 2 (cursor ops), 6 (delete projection) |
| `parser-generator/grammar-lexer.ts`             | `Grammar.parse`/`parseSource`/`parseFragment`/`projectSource`/`parsePat*`/`trace*`; `Context.projections`; repetition matching around lines 885 to 1030 (`slice`/`listSlice` prefix chunks); `collectBindings`; `malformedLayout(node)`                                                                                                                                                              | 3                                     |
| `parser-generator/highlight.ts`                 | own `ProjectionSession` use with action-free matching, budgets and ranking                                                                                                                                                                                                                                                                                                                           | 5                                     |
| `parser-generator/debugFailures.ts`             | `compact(failure.rule.node)` display of projected nodes                                                                                                                                                                                                                                                                                                                                              | 4                                     |
| `parser-generator/toFile.ts`, `make.ts`         | `stringify` of `any`-captured raw code/annotations (`function`, `const`, `import`, `rest:*any`, `ann:any`); `dslHead`; `make.ts` reads grammars with legacy `readFile`                                                                                                                                                                                                                               | 4                                     |
| `parser-generator/self.cst` (+ `self-lexer.ts`) | `:any` and `*any` captures (7), `Grammar.malformedLayout(node)`                                                                                                                                                                                                                                                                                                                                      | 4                                     |
| `src/self-back.cst`                             | three `*any` raw captures                                                                                                                                                                                                                                                                                                                                                                            | 4                                     |
| `parser-generator/json.cst`                     | `node as Id` cast on a regex capture only                                                                                                                                                                                                                                                                                                                                                            | 4 (check)                             |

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

| File                                                                                                                                                                                              | Contract used today                                                                                                                                                                                            | Stage                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `src/parse.ts`                                                                                                                                                                                    | `projectSource('File')`, items from `root.children`/`root.node.kind === '\n'`, `parseFragment('TopItem', frame.fragment)`, recoveries intersected by `node.loc`/`node.end`                                     | 5                    |
| `src/frontend/syntax-errors.ts`                                                                                                                                                                   | `grammar.trace*`/`parseFragment` with `trace.fragments` identity keyed on projected nodes; ~28 `list`/`children`/`kind` tests (lines 18 to 475) including `kind === ' '`, `'\n'`, `';'`, `','`, `':'` and `''` | 4                    |
| `src/frontend/recovery.ts`                                                                                                                                                                        | `wordsOf(node)` and `item.children.some(op '::')` over the ordinary `Node`                                                                                                                                     | 4                    |
| `src/entry-boundary.ts`                                                                                                                                                                           | `projectSource('File')` twice, `kind === '\n'` partition, `parseFragment('FileItem', ...)`                                                                                                                     | 5                    |
| `src/highlight.ts`                                                                                                                                                                                | `readSourceLayoutTolerant` then `captureSourceSyntax`                                                                                                                                                          | 5                    |
| `web/format-source.ts`                                                                                                                                                                            | `projectSource('File').node`, `compact(projectSource(...))` self-check, `kind === '"'` and generic list branches (lines 72 to 96), `dsl`                                                                       | 4                    |
| `cli/run.ts`                                                                                                                                                                                      | `grammar.parseSource('File', readSourceLayout(...).root)`                                                                                                                                                      | 5 (likely unchanged) |
| `src/frontend/doc-comments.ts`, `laminar-helpers.ts`                                                                                                                                              | `scanSource` / `Op` / `decodeChar` only: lexical, unaffected                                                                                                                                                   | none                 |
| `src/modules.ts`, `src/frontend.ts`, `src/frontend/impls.ts`, `src/repl.ts`, `src/platform*.ts`, `src/default-platform.ts`, `src/implicit-main.ts`, `web/platform.ts`, `web/bundled-platforms.ts` | call `parseSource`/`parseFragment` through the report API only, or read parsed AST (no source-node shape)                                                                                                      | verify only          |

### Programmatic layout-list builders (`dsl`)

Builders construct grouped trees by hand and `stringify` them; they need the decision in the plan
("audit `dsl.list` calls using layout kinds"):

| Site                                                                                                                     | Use                                          |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| `src/decompose.ts` (31 calls, kinds `' '`, `''`, `'"'`, `'('`, `'{;'`), `maybeWrap` at line 962 reads `node.kind === ''` | IR printing for the legacy evaluator         |
| `src/value-passing/decompose.ts` (25 calls), `maybeWrap` at line 272                                                     | value-passing IR printing                    |
| `src/typed-ir/print-typed.ts` (12 calls)                                                                                 | typed-IR text, round-tripped by IR fixtures  |
| `src/concrete-ir/print-concrete.ts` (13 calls)                                                                           | concrete-IR text                             |
| `web/format-source.ts`                                                                                                   | rebuilds formatted trees                     |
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

| Surface                                                                                                                                                               | Today (`91048bd`)                                                                                                                              | After the plan                                                                                                                                         | Where stated in tests/notes |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| `Node` union                                                                                                                                                          | `id`, `op`, `wrapper`, grouped `list` (kinds `' '`, `':'`, `''`, `'\n'`, `'"'`, `','`, `';'`)                                                  | adds `sequence` (`head` + `tail: {gap, atom}[]`); `list` remains only for `','`, `';'` and strings                                                     | stage 2                     |
| Source-only types                                                                                                                                                     | `SourceSequence`, `SourceNonEmptySequence`, `SourceWrapper`, `SourceFixedList`, `SourceNode`, `SourceContents`, `SourceFragment`, `Projection` | consolidated into `Node`; `SourceFragment`/`Projection` deleted                                                                                        | stages 2, 6                 |
| Wrapper contents                                                                                                                                                      | `child` is the grouped node (ordinary API) or `SourceContents` (source API)                                                                    | one `child?: Node`                                                                                                                                     | stage 2                     |
| Action `node`                                                                                                                                                         | the grouped projected node for the matched pattern                                                                                             | the matched source node or shallow sequence slice; `node.loc`/`node.end` unchanged                                                                     | stage 3, 4                  |
| `node.type`/`kind`/`children` on grouping lists                                                                                                                       | grouping lists exist for space/colon/newline/adjacency                                                                                         | do not exist; consumers use `isBraced`-style predicates, ranges or `outerKind(input, layout)`                                                          | stage 4                     |
| `any`/raw captures                                                                                                                                                    | grouped node (or slice)                                                                                                                        | source node or shallow sequence slice; serialized directly                                                                                             | stage 4                     |
| `Wrapper.separators`, list `separators`, `readLines(...).separators`, `readFile(...).node.separators`, `sourceSeparators`, `SourceSeparator`, gap `separators` arrays | punctuation spans of discarded redundant `,`/`;`/`:`                                                                                           | removed; classified gaps only                                                                                                                          | stage 2                     |
| Redundant punctuation                                                                                                                                                 | retained as evidence, printed back by consumers that read it                                                                                   | normalized: `[a,,b,]` reads and prints as `[a,b]` (no empty entries added); acceptance unchanged                                                       | stages 2, 5                 |
| Fixed lists (`,`/`;`)                                                                                                                                                 | children plus punctuation ledger                                                                                                               | normalized real children only                                                                                                                          | stage 2                     |
| `read`/`readLine`/`readLines`/`readFile`                                                                                                                              | build the default-layout grouped tree via `structuralView`                                                                                     | return unified nodes (sequence-based); documented shape change; optional documented legacy-input adapter for external callers, not on production paths | stage 5, 6                  |
| `dsl.list(kind, ...)` with layout kinds                                                                                                                               | grouped list (also matcher input via `sourceFromNode`)                                                                                         | builders for printing keep working; matching synthetic layout lists needs sequence builders or the documented adapter                                  | stage 4                     |
| `Grammar.projectSource`, `ProjectionSession`, `traceFragment`/`parseFragment` fragments                                                                               | production session API                                                                                                                         | replaced by range/cursor entry points; projection kept only as a test oracle until stage 6                                                             | stages 3, 5, 6              |
| `debugFailures`, `compact`/`stringify` display                                                                                                                        | grouped tree display                                                                                                                           | source sequence or range description; no effect on diagnostic selection                                                                                | stage 4                     |
| Formatting                                                                                                                                                            | grouped-tree walk                                                                                                                              | source-node walk with normalized separators; comment/doc attachment, idempotence and refusals unchanged                                                | stage 4                     |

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

## 8. Stage 3 record: direct matching of all patterns and repetitions

What landed (`parser-generator/grammar-lexer.ts`, `layout-cursor.ts`, new `trace-projection.ts`):

- The matcher (`parsePatInput`/`parseInput`) takes a `MatchInput`: a `SequenceRange` (owner plus atom
  range, optionally an explicit one-item `boundary`), an `ItemsRange` (a window `[from, to)` over a
  fixed list's, string's or caller's children, with the list kind it must match as; nothing is copied)
  or a non-sequence `Node` (fixed-list contents, string text). A `Shape` (`none`, `leaf`, `wrapper`
  or `list`) is read under the current layout through `LayoutSession.partition`; `ctx.layout` is the
  layout of the rule being matched, and a named callee reads the same original input under its own
  layout (no reprojection). Singleton and empty fixed lists collapse onto their entry exactly as the
  projected view did. No grouping node, projection frame or `ProjectionSession` exists while matching.
- Repetition forms keep their old consumption, priority and progress behaviour: `many`, `many-items`,
  `rest` (the remaining entries as one merged range, or a window over fixed-list entries) and `**`
  multi-rest (shortest prefix first, per option in order; a single entry is a one-item boundary, a
  longer prefix is the merged range). The wrapper "singleton coercion" and the empty-content list are
  explicit one-item/empty `ItemsRange`s made once per wrapper. Alternative order, `ActionFault`,
  `selectedOption` calls and fresh successful actions are unchanged.
- Caches are per operation and keyed by owner, range or boundary, layout, rule and selected option
  (`Slot`: remembered failures and the rules being matched). Successes are never cached. The
  document-local `LayoutSession` (partitions, shallow slices) can be shared across operations through
  `MatchLimits.session`; `forOperation` gives each operation its own budget. Budgets charge every
  gap scan, cache lookup, pattern step, prefix attempt and the entry adapter's traversal.
- Actions and raw captures receive source nodes: the atom itself for a single atom, a cached shallow
  `SourceSequence` slice for a range (spans are those of its atoms), and a span-adjusted shallow copy
  for a fixed list (its own span includes boundary trivia). `any`/`*` values and raw captures are the
  same. `node.loc`/`node.end` are unchanged for every position-only action.
- Counters: `prefixAttempts` is reported next to the stage 2 counters. First measurement on
  `repetition-ambiguity` at scale 1 is 1,201 attempts (every counted phase); `budget.prefixAttempts`
  in the benchmark sets the ceiling at 2,000 (about 1.7x headroom), checked at scale 1. The direct
  matcher reports `groupingNodes = 0` and `projectionFrames = 0`.
- The old verbatim matching of ordinary grouped trees for grammars without layout declarations is gone:
  `Grammar.parse`/`parsePat`/`trace` and the exported rule-set `parse`/`parsePat` (used by the IR
  fixtures) adapt grouped `Node` input once (`sourceFromNode`; an explicit empty or single-entry
  grouping stays a boundary) and match it like source under the default layout. A grouping that
  disagrees with the layout is reinterpreted exactly as the source is.

Deferred or adapted minimally (kept compatible until the stage noted):

- `Grammar.projectSource` and `src/parse.ts`, `src/entry-boundary.ts`, `test/fixtures.ts`,
  `src/value-passing/fixtures.ts`, `web/format-source.ts` still partition and display with projection
  (stage 5; `parseFragment` accepts the `SourceFragment` they hold and reads it as a range).
- `Trace` is still a set of projected nodes for `syntax-errors.ts`. The matcher records evidence
  (matched, shaped, rejected, refused, with input and layout; faults directly) and
  `trace-projection.ts` looks the matching projected nodes up afterwards, in a session that also
  projects the trace root. Only the diagnostic trace entry points project, never the matcher. Evidence
  on repeated-prefix chunks and one-item boundaries is not recorded (those are not in the tree
  consumers walk), so `refused`/`matched` sets are smaller than before while every node on the root
  tree is identical. Stage 4 replaces this with range/layout evidence.
- `isBraced` in `src/frontend/laminar.cst` was the only grouping-sensitive action; it now recognizes a
  one-atom sequence slice (`laminar-parser.ts` regenerated, one added line). Stage 4 replaces it with
  an explicit capture. `debugFailures.ts` still prints `compact` of the source node/slice stored in
  `Failure.rule.node`.
- `highlight.ts` keeps its own projection-based, action-free matcher (stage 5).
- Failure messages are still built eagerly per attempt, and `partition` rescans a range per distinct
  range (right recursion through `rest` over a long sequence is quadratic in boundary
  classifications: 1.1M for the 1,381 scans of the scale 1 ambiguity workload). Both are candidates
  for sound pruning/indexing once profiled at stage 6; no budget change.

Tests: `parser-generator/direct-matching.test.ts` differentially compares acceptance, action values
and action spans with the archived 5589c38 matcher (every layout default, handwritten and seeded
generated sources, damaged tolerant reads, all repetition forms and callee layouts), and tests that no
projection runs, counters, `rest`/`**`/`many`/`many-items` behaviour including singleton operands,
aliases, recursion, synthetic singleton boundaries, shared-session isolation, budgets, fresh actions
and the prefix-attempt ceiling. `layout-matching.test.ts` was updated for the intended changes: action
`node` is a source sequence (`['seq', ...]`), grouped input is adapted rather than preserved verbatim,
and depth is the matcher's own recursion, no longer the depth of the whole input's projection.

Measured (`bun bench/layout-matching.ts --quick`: every 8th corpus file, scale 0.2, 3 samples, so
conclusive only for ranking; Apple M5 Pro, ratios of same-run medians; `current` is the working
tree; `report` still projects to partition items):

| workload/phase               | projected/original | current/original (direct matcher) |
| ---------------------------- | ------------------ | --------------------------------- |
| corpus-valid/matcher         | 2.64x              | 1.58x                             |
| corpus-valid/strict          | 2.30x              | 1.37x                             |
| corpus-valid/report          | 3.14x              | 1.65x                             |
| many-small-items/matcher     | 2.08x              | 1.18x                             |
| many-small-items/strict      | 2.12x              | 1.43x                             |
| large-sequences/matcher      | 7.32x              | 2.66x                             |
| deep-nesting/matcher         | 5.82x              | 2.42x                             |
| malformed/matcher            | 5.00x              | 2.04x                             |
| repetition-ambiguity/matcher | 51.2x              | 3.46x                             |
| repetition-ambiguity/strict  | 13.7x              | 1.51x                             |

Outcome agreement (acceptance, semantic AST, report, colors, format) is identical to the projected arm
in every row, with the same pre-existing drift as the baseline. The direct path is faster than the
projected one everywhere. It does not yet meet the typical-source budget (1.25x of the original) for
the matcher/strict/report phases or the stress budget (2.0x) for `large-sequences`, `deep-nesting`,
`malformed` and `repetition-ambiguity/matcher`; those are stage 6 measurements, after the remaining
projection users and eager message building go away. `--check` reports them as failing/inconclusive
for the same reason.

## 9. Stage 4 record: actions, generation and tree consumers

What landed. Consumers that read grouped (projected) trees now read source sequences, bounded ranges
and range evidence; none of them builds a projection while it runs.

- **`isBraced` replaced by an explicit capture** (`src/frontend/laminar.cst`). The brace-headed
  alternatives of `Linear` (the record forms and the `{`-block forms) moved, in their old relative
  order, into a rule `BraceBlock:Linear`; `Linear` has one option `block:BraceBlock -> block` in their
  place. `IfPart` asks for `["" one:BraceBlock]` (`braced: true`) ahead of `["" one:Linear]`
  (`braced: false`), so no action inspects a node's shape and `laminar-parser.ts` no longer contains
  `isBraced`. `laminar-syntax.ts` (highlight tables) moved the same options under `BraceBlock`;
  highlight output is unchanged (below).
- **Traces are evidence by range** (`parser-generator/trace-evidence.ts`). `Trace` is now
  `{ root: MatchInput, layout, faults, evidence }`; `TraceEvidence` answers `matched`, `shaped`,
  `rejected` and `refused` for a bounded sequence range or fixed list under a layout. A fixed list of
  one entry, or one that stands alone among the atoms of a sequence (a `;` island), has the identity of
  its entry or list; repeated-prefix windows, one-item boundaries and string text have none (as in
  stage 3). `Grammar.traceInput` and `Grammar.parseInput` are the entry points; `traceSource`,
  `traceFragment` and `trace(rule, node)` remain over them. `trace-projection.ts` no longer projects
  evidence (it keeps only `projectContents` and `inputOfFragment` for stage 5's item partitioning).
- **`syntax-errors.ts` walks ranges.** A `Source` reads a part (a range of one sequence, a fixed list of
  two or more entries, or string text) under the layout of `TopItem`: the kind is the weakest gap class
  from `LayoutSession.partition`, `inside` is the partition or what a lone atom owns, `words`,
  `firstToken` and `operator` read atoms directly. Culprit selection, `isArm`, `itemOfBlock`, `impl`,
  `let`, typed-constant and `;` explanations are the same decisions as before, now over evidence queries
  and `same()` range identity instead of node identity. `syntaxDiagnostic(item, limits?)` and
  `syntaxDiagnostics(item, limit?, limits?)` take a range (or a node, adapted by the legacy-input adapter,
  `adaptInput`); the `fragment` argument is gone. `src/parse.ts` passes `inputOfFragment(frame.fragment)`.
  The walk is charged to `limits.maxSteps` through the layout session.
- **Raw captures and generation.** `parser-generator/make.ts` reads grammar files with
  `readSourceLayout(text, grammarConfig)` and matches `self.parseSource('File', root)`; raw `function`,
  `const`, `import` bodies and `ann:any` annotations are shallow sequence slices (or one atom) printed
  by `stringify`. All generated parsers (`self-lexer.ts`, `laminar-parser.ts`, `laminar-syntax.ts`,
  `ir-parser.ts`, `value-passing/ir-parser.ts`) and the three other `.cst` files (`laminar-hs`,
  `json`, `self-back`) generate byte-identical output through the old grouped reader and the new
  source reader, and the generation is a fixed point. `self.cst` gained one alternative, `File` =
  `item:FileItem`, because a one-line grammar file has no line break to split at (the old reader forced
  a one-item `\n` list around every file). `Grammar.malformedLayout` and `collectBindings` needed no
  change (the first reads the span of the captured slice; the second reads the `Pat` AST).
- **Formatter** (`web/format-source.ts`) walks the reader's nodes: sequences (atoms with their gap
  classes), wrappers, fixed lists and strings, with comments placed before the atom they precede. It no
  longer imports a grammar or projects. The lexical-structure self-check compares a `structure()` of the
  source before and after: atoms and gap classes, wrapper kinds, strings and fixed lists, where a fixed
  list of one entry (or a line that is only such a list) is its entry and an empty one is nothing. So
  `f([a,,b,])` and `f([a,b])` format the same (`f([a, b])`), and `{,x}` equals `{x}`.
- **`recovery.ts`** `wordsOf`/`addUnparsed` read the atoms of a sequence (the method has no caller yet;
  it is tested directly).
- **`debugFailures.ts` / `compact`.** `compact(node, loc?, limit?)` describes a source sequence as
  `['seq', atom, gapKind, atom, ...]` and now takes an optional node budget (`{ left }`); what is cut
  reads as one `…`. The debug output bounds what it shows, since `Failure.rule.node` can be a slice as
  large as a file; it never needs a grouped tree.
- **Builders.** `dsl.seq(head, ...[gapKind, atom])` builds a source sequence with offset-free gaps, as
  the reader makes it; matching and printing it equals the reader's output. `dsl.list` with a layout
  kind is documented as the grouped form: it still prints and is matched through the legacy-input
  adapter (`sourceFromNode`/`adaptInput`), which reads it as the boundaries it stands for. The printers
  (`decompose`, `print-typed`, `print-concrete`) only build and `stringify` grouped trees, so they are
  unchanged. Callers that match synthetic layout lists in tests use the adapter on purpose
  (`layout.test.ts`, `layout-matching.test.ts`, `lexer-improvements.test.ts`).

Intentional API/shape changes from this stage (in addition to the table in section 5): `Trace` has no
`matched`/`shaped`/`rejected`/`refused` sets or `fragments` map, only range evidence;
`syntaxDiagnostic(s)` lose the `fragment` parameter; `compact` has a third parameter; `dsl.seq` is new;
`Grammar.parseInput`/`traceInput` are public.

Differential checks against the commit before this stage (`034b900`, same inputs through both
trees, in a temporary worktree): `parseSource` (items with spans and AST values, diagnostics with
primary span and help, recoveries, completeness) over all 490 repository `.lm` files and 2,966 seeded
mutations of them (character deleted or duplicated, `=>` or one of `{ ( , ; -> = let :` inserted):
3,456 inputs, 0 differences, including every mutated input that reaches `syntaxDiagnostics`.
`highlightSource` and `formatSource` over the corpus and 746 seeded mutations (1,236 inputs, each
highlighted and formatted): 0 differences in colors, formatted text and refusals. A first version of the `syntax-errors.ts` port
differed on 16 of 1,476 inputs (a `;` island is an atom of the file's sequence, so the evidence
key and the walk had to treat a lone fixed-list atom as the list); the regressions
`explains a \`;\` island ...`and`gives a fixed list ... the identity of its entry` cover it.

Tests (new): `parser-generator/source-consumers.test.ts` (raw captures, deterministic and
legacy-equal generation for the four grammars, one-line grammar files, malformed layout span, bounded
debug output, `dsl.seq`, evidence by range with no projection) and `test/source-consumers.test.ts`
(`braced` captures, `if` blocks, diagnostics from ranges and legacy nodes with projection disabled,
`;` island, match arms, recovery names, normalized formatting, no projection in the formatter);
`layout-matching.test.ts` asserts range evidence instead of node sets.

Unrelated failure noted in stage 3: `test/optimized-ir/boundary.test.ts` "external-runtime CLI
artifacts remain byte-identical for both baseline examples" also fails at `3b041c2` (stage 2) and at
`91048bd` (the plan's starting point, a clean checkout): its expected `import {...}` line lacks
`LaminarUncaught`, which `src/backends/ts/runtime.ts` exports. It is a stale fixture, not caused by
this plan.

Deferred (stage 5 unless noted): `src/parse.ts`, `src/entry-boundary.ts`, `test/fixtures.ts` and
`src/value-passing/fixtures.ts` still partition files with `Grammar.projectSource`/`ProjectionSession`;
`highlight.ts` keeps its own projection; `read`/`readLine`/`readLines`/`readFile` still return the
grouped default-layout tree built by `structuralView` (stage 5/6; `make.ts` no longer uses them, many
tests do). `Grammar.parseFragment`/`traceFragment` and `SourceFragment` stay for those callers. The
formatter bench rows report no counters (the formatter has no layout session), which the allocation
gate reads as unreported; report explicit zeros there at stage 6. Evidence for repeated-prefix chunks
is still not recorded (stage 3). Measured quick smoke (`--quick --workload corpus-valid`, 60 files,
3 samples, ratios of same-run medians): report 0.63x and format 0.57x of the projected arm, outcomes
`same`; this is not budget evidence (stage 6).

## 10. Stage 5 record: production parsing and action-free tooling

What landed. Nothing on a production path builds a projected tree, a grouping node or a
`ProjectionSession` any more; the archived projection in `layout.ts` is read only by oracle tests.

- **Shared shapes** (`parser-generator/layout-shape.ts`, new). The part of `grammar-lexer.ts` that
  says what an input looks like under a layout moved here unchanged (`Shape`, `shapeOf`, `entryOf`,
  `entriesOf`, `aloneOf`, spans, `nodeOfShape`, `memoItems`) and takes a small `ShapeContext`
  (`layout`, `session`, optional `views`) instead of the matcher's `Context`. The matcher, `highlight.ts`
  and the consumers below read the same splitting, aliases, singleton collapse and rule layouts. New
  there: `identityOf` (owner and range key, shared by the matcher's failure slots and highlight's
  match cache), `itemsOf(ctx, root)` (the top-level items of complete input) and `entriesFrom`
  (entries from an index on, for an embedded `ir->` marker).
- **Reporting** (`src/parse.ts`). The whole input is partitioned once with `File`'s layout into original
  item ranges (`itemsOf`, a single cached weakest-class partition of the file range); each item goes to
  `Grammar.parseInput('TopItem', item, { session, ... })` and, on failure, to `syntaxDiagnostics(item,
  max, limits)`. One document-local `LayoutSession` serves every item; budgets, failures, actions and
  traces stay per operation (`syntax-errors.ts` now builds its `Source` from `limits.session` too).
  Item spans are `spanOf(item)`. The item limit, `parse-limit` diagnostics, recoveries between items
  and the strict/tolerant agreement are unchanged. The file is never grouped first.
- **Entry adapters and fixtures** (`src/entry-boundary.ts`, `test/fixtures.ts`,
  `src/value-passing/fixtures.ts`) use `itemsOf`, `parseInput`, `locOf`/`nodeOfInput` for the item's
  source node, and `entriesFrom(item, 1)` for what follows an `ir->` marker. `cli/run.ts` and the
  other `parseSource('File', root)` callers were already ranges.
- **Highlighting** (`parser-generator/highlight.ts`) was rewritten over `MatchInput`s. It keeps its own
  recognizer: partial-match ranking (`better`), anchoring, keyword and binding-path captures, the
  per-call step budget, the depth guard, `stopped` exhaustion and the lexical fallback. It no longer
  projects: shapes, partitions (charged to the same budget through `LayoutSession`'s `charge`),
  singleton wrapper coercion, `**` prefix chunks and `many-items` windows come from `layout-shape.ts`
  and `layout-cursor.ts`. Matches are cached by owner, range or boundary, layout, rule and selected
  option. `captureSyntax(nodes)` adapts ordinary nodes once (`adaptInput`) and reads them like
  source; the old verbatim matching of grammars without layouts is gone, as in stage 3.
- **Structural readers** (`parser-generator/lexer.ts`). `read` is the atom or wrapper as read (its
  contents are a sequence, a fixed list or `EmptySource`), `readLine` the single line's node,
  `readLines(...).nodes` and `readLinesTolerant(...).nodes` the entries of the newline partition under
  the default layout (a lone atom, or a bounded shallow sequence over the file's own atoms), and
  `readFile(...).node` the reader's root. `structuralView` is gone. Redundant `,`/`;` still
  normalizes: `[a,,b,]` reads as `[a,b]`. `compact` prints a sequence of one atom as that atom, since
  such a sequence has no gap to describe and the matcher reads it as the atom.
- **Removed**: `Grammar.projectSource`, `Grammar.parseFragment`, `Grammar.traceFragment` and
  `parser-generator/trace-projection.ts` (`inputOfFragment`, `projectContents`). Callers use
  `parseInput`/`traceInput` with a range. `SourceFragment`, `projectFragment`, `ProjectionSession` and
  `fragmentFromNode` stay in `layout.ts` for the oracle tests (`layout.test.ts`, `layout-cursor.test.ts`)
  and go in stage 6. `layout-migration-probe.ts` now partitions with `itemsOf`.

Intentional API/shape changes from this stage (in addition to sections 5, 7 and 9): `read*` return
unified nodes (sequences with gap classes, no `' '`/`':'`/`''`/`'\n'` lists, `readFile(...).node` is a
sequence, not a `'\n'` list); the grammar-less verbatim mode of `captureSyntax` is gone; the removed
`Grammar` methods above; `compact` collapses one-atom sequences.

Differential checks against `ff4ea5b` (the previous commit, extracted next to the working tree, same
inputs through both): `parseSource` (items with spans and AST values, diagnostics, recoveries,
completeness), `highlightSource`, `formatSource`, `checkedEntry` and `caughtEntry` over all 490
repository `.lm` files and 7,478 seeded mutations of them (character deleted or duplicated, or one of
`=> { ( , ; -> = let : } ) \n " [ . ` inserted): 7,968 inputs, 0 differences in every output. Highlighting
at the default budget agrees everywhere. At small explicit budgets the results differ because the step
accounting differs (partition scans and cursor lookups are charged, projection nodes no longer exist):
at budget 50,000, 19 of 1,494 inputs differ in spans, of which 3 became incomplete and 2 complete;
at 500, 165 inputs that completed no longer do. The smallest budget at which each of the 12 largest
corpus files colors completely is within about 15% either way of the old one.

Tests. New: `parser-generator/structural-readers.test.ts` (unified readers, lines as shallow slices,
normalization, agreement of line matching with whole-source reporting, tolerant lines) and
`test/production-partition.test.ts` (reporting, partitioning, entry adapters, highlighting, formatting and
the IR fixture splitter with every `ProjectionSession` entry point made to throw; session reuse and zero
grouping/projection counters; item limit and recoveries). Updated for the intended changes:
`lexer.test.ts`, `lexer-improvements.test.ts`, `angle-types.test.ts`, `source-layout.test.ts` (compact
and snapshot assertions now describe sequences and gap classes; the four wrapper snapshots use a `shape`
helper), `layout-matching.test.ts` (a deeply nested input no longer trips the highlight depth guard,
because wrappers are entered only as a pattern asks for them; recursion in the grammar still does) and
`test/layout-migration.test.ts`. `parser-generator/` (168 tests plus the new ones), and these `test/`
files pass: layout-migration, highlight, parser-recovery, diagnostics, diagnostics-coverage,
diagnostics-mutations, web-format, doc-comments, source-consumers, strings, pointers, infer, union,
constructor-lens, constructor-lens-syntax, aslens, aslens-patterns, lens-branches, elaborated, di,
function-type-syntax, throws, legacy-lens-cleanup, production-partition. A further batch (examples,
compiler, typed-ir, owned-lenses, records, method-calls, nominal-union and others) has exactly the same
set of failures before and after (68 lines, including the stale `print-concrete` and
`throws-execution` fixtures that fail at `ff4ea5b` too), so this stage introduces none.

Measured (`bun bench/layout-matching.ts --quick`, ratios of same-run medians, Apple M5 Pro; quick runs rank
but are not budget evidence): `corpus-valid` strict 1.54x, report 1.44x, color 1.07x of the original
(projected: 2.96x, 2.93x, 1.58x), outcomes `same`; `many-small-items` strict 1.94x, report 1.21x, color
1.80x (projected 2.27x, 2.03x, 2.16x); `large-sequences` 3.12x, 2.82x, 2.13x (projected 6.16x, 6.34x,
3.58x); `deep-nesting` 1.72x, 2.33x, 1.56x (projected 3.39x, 5.15x, 2.74x). Counters on every phase:
`groupingNodes` 0, `projectionFrames` 0. Reporting is now cheaper than strict parsing of the whole file
(it no longer projects the file), and the budget gates are still open items for stage 6.

`bun parser-generator/layout-migration-probe.ts` stops at the `json.cst` "Grammar DSL AST" check both at
`ff4ea5b` and here (the check predates this stage), so it was not usable as evidence.

Deferred to stage 6: delete `ProjectionSession`, `projectFragment`, `SourceFragment`, `fragmentFromNode`
and `sourceFromNode`'s projection-era helpers once the oracle tests move to archived-baseline loading;
narrow `ListKind`; report explicit zero counters for the formatter bench rows; the full budget run and
profiling (sound prefix pruning, lazy failure messages, indexing of partitions for right recursion);
`src/value-passing/fixtures.ts` has no caller (it was ported, not removed). Evidence for repeated-prefix
chunks is still not recorded (stage 3).

## 11. Stage 6 record: validation, benchmark and removal of the projection machinery

What was removed. `layout.ts` is now only the layout vocabulary (`compileLayout`, `canonicalKind`,
`layoutLevel`, `LayoutKind`, `PatternKind`). `ProjectionSession` (`project`/`intern`/`slice`/`listSlice`),
`projectFragment`, `Projection`, `SourceFragment`, `sourceFragment`/`sequenceFragment`, `fragmentFromNode`,
`emptyFragmentFailure`, `sourceContents` and the lazy-facade helpers are gone. The archived 5589c38 is the
only projection left, loaded from git by `archived-baseline.ts` in tests (`layout-cursor.test.ts`,
`direct-matching.test.ts`) and the benchmark.

- `ListKind` is `'"' | ',' | ';'`, the lists a reader makes. Pattern and layout operations use
  `PatternKind = LayoutKind | ListKind`. `GroupedList` (a `dsl.list` with a layout kind) stays a member of
  `Node` only as printing input and as legacy input. The one place that turns it into sequence boundaries is
  `parser-generator/legacy-input.ts` (`sourceFromNode`, `adaptInput`), used once at the entry of
  `Grammar.parse`/`parsePat`/`trace`, the rule-set `parse`/`parsePat`, `highlight.captureSyntax` and
  `syntaxDiagnostic(s)` given a node. No reader, no production partitioning and no printer calls it, and it
  builds no grouped tree: it builds the same shallow sequence the reader would.
- Reader-internal punctuation tracking (`RawSeparator`, used inside `structureSourceSequence` to decide where a
  fixed list begins and ends) is kept: it is structure, nothing is stored from it. No separator metadata is
  left on a node.
- Oracle tests no longer touch a live projection. `layout.test.ts` and `source-layout.test.ts` state the
  hand-written contracts through `LayoutSession`; `layout-oracle.ts` (test support) holds the grouping-shape
  helpers shared with the oracle comparison in `layout-cursor.test.ts`. The "no projection runs" tests now
  assert that the module exports none (`direct-matching.test.ts`) instead of patching a class.
- `layout-counters.ts` holds the benchmark counter protocol. `LayoutSession` and `formatSource` both call
  `reportNoGrouping()`, so the formatter rows report explicit zeros for `groupingNodes` and
  `projectionFrames` (the allocation gate passes on every counted phase).

What was done for speed. Profiling the stage 5 tree (`--cpu-prof`) put about a fifth of the matcher in
building failure messages and the quadratic cost in repeated `**` prefixes and `partition` scans:

- Failures are lazy (`Refusal` in `grammar-lexer.ts`). A refusal is its own match result (`type`,
  `failure`), records a position (or the input whose position is looked up on first read) and a message
  function with two arguments, and builds the words, the per-option `children` and the `rule.node` of those
  children only when read (`debugFailures`, tests). Nothing stringifies a source tree for a failure that
  nobody reads. `RuleRefusal` keeps the options' results and an uncharged operation session for the node.
- `**` prefix attempts are pruned, soundly: a one-entry chunk is refused at once when the option's list
  cannot take one item or its only item is a literal or wrapper the entry is not; a longer prefix is not tried
  when its kind under the callee's layout (the weakest class inside it, `PrefixKinds` in `layout-shape.ts`) is
  not the option's kind, and the search stops when longer prefixes can only get weaker than that kind; when
  the callee reads as the caller did, a fixed-arity option stops at its arity. `highlight.ts` applies the kind
  and arity cuts that cannot change a chosen match (a blank or an equal-but-incomplete match never beats the
  one already chosen).
- `LayoutSession` indexes the gaps of a sequence once per layout (`RankIndex`, ranges with at least 24 inner
  gaps) so the weakest class, the child count and each boundary of any long range are found without scanning
  it: right recursion through `rest` and repeated prefixes no longer rescan. `Partition` is a class with a
  lazy `bounds`, and a boundary range has a numeric identity key.
- Smaller: failure-cache option keys are made once, leaf tokens use a stack instead of a slot, the last slot is
  remembered, plain regexps use `test`, the reader tests for `/*` before comparing the comment pattern
  (`get source`/`get flags` were a quarter of reader time, in the original reader too) and `highlight.ts`
  looks capture specifications up by rule once.

Validation (Apple M5 Pro, Bun 1.4.2, `bun bench/layout-matching.ts --check`, full corpus, 7 samples, three
arms, one run; ratios of same-run medians). Current over original and projected over original:

| workload/phase               | original ms | current ms | current/orig | budget | projected/orig |
| ---------------------------- | ----------- | ---------- | ------------ | ------ | -------------- |
| corpus-valid/reader          | 21.1        | 19.6       | 0.93x        | 1.5x   | 1.51x          |
| corpus-valid/matcher         | 89.7        | 56.6       | 0.63x        | 1.25x  | 3.16x          |
| corpus-valid/strict          | 118.0       | 78.9       | 0.67x        | 1.25x  | 2.93x          |
| corpus-valid/report          | 132.2       | 83.9       | 0.63x        | 1.25x  | 2.63x          |
| corpus-valid/color           | 186.2       | 213.8      | 1.15x        | 1.25x  | 2.17x          |
| corpus-valid/format          | 39.6        | 37.6       | 0.95x        | 1.25x  | 2.22x          |
| corpus-invalid/strict        | 6.0         | 6.5        | 1.08x        | 1.25x  | 2.88x          |
| corpus-invalid/color         | 20.0        | 22.9       | 1.14x        | 1.25x  | 1.78x          |
| many-small-items/reader      | 7.2         | 9.3        | 1.29x        | 1.5x   | 1.70x          |
| many-small-items/strict      | 48.2        | 31.9       | 0.66x        | 1.25x  | 2.14x          |
| many-small-items/color       | 27.4        | 67.7       | 2.48x        | 1.25x  | 3.99x          |
| large-sequences/matcher      | 4.5         | 4.2        | 0.95x        | 2.0x   | 79.8x          |
| large-sequences/color        | 14.0        | 12.8       | 0.92x        | 2.0x   | 3.11x          |
| deep-nesting/matcher         | 2.0         | 1.5        | 0.72x        | 2.0x   | 66.0x          |
| deep-nesting/color           | 4.2         | 4.5        | 1.08x        | 2.0x   | 16.6x          |
| malformed/matcher            | 4.4         | 2.9        | 0.66x        | 2.0x   | 89.2x          |
| malformed/color              | 25.8        | 35.6       | 1.38x        | 2.0x   | 3.28x          |
| repetition-ambiguity/matcher | 1.0         | 1.0        | 0.96x        | 2.0x   | 227x           |
| repetition-ambiguity/strict  | 4.0         | 3.8        | 0.95x        | 2.0x   | 59.2x          |

(Other rows are in the same range; the run's complete table is reproduced by the command.) Every phase is
within its budget against the original except `many-small-items/color`; no phase is slower than the
projected arm; `groupingNodes` and `projectionFrames` are explicitly 0 in every counted phase, formatter
included. Budget gates that still fail in that run:

1. `many-small-items/color` 2.48x (budget 1.25x) and its worst input `items-large` 3.27x. Both arms
   exhaust the 500,000-step highlighting budget on the 1,200-function file, and they stop at different places:
   the original charged its projection work to the same budget, so it stops after about 30 ms of matching,
   while the direct matcher spends the same steps on 70 ms to 110 ms of cheaper-per-step work. `items-small`
   (no exhaustion) is 1.2x. Not changed: lowering the default budget would change colors; the original's outcome
   already differs from both later arms on this input.
2. Worst single input, which the gate takes from one call of a (sub-)millisecond input: `corpus-valid/strict`
   (`sqlite/platform/Driver.lm` 2.08x), `corpus-valid/format` (`server-pool.lm` 2.06x) and `malformed/color`
   (`bad-tail` 2.08x). Which input is worst changes from run to run (earlier runs named `zlib-stored.lm`,
   `server.lm`, `report.lm`), and a steady-state loop on those files measures the current reader equal to or faster
   than the original (zlib-stored 0.33 ms against 0.40 ms), so they look like a pause landing in one call.
   They are reported as failures, not excluded. `bad-tail` (a 100-term sum with a trailing operator, refused)
   is real: matcher 1.6x of the original (0.8 ms against 0.5 ms) and in the color phase 2.0x.

Differentials against f7c9d6f (extracted next to the working tree, same inputs through both): `parseSource`
(items with spans and values, diagnostics with codes, messages, primary spans and help, recoveries,
completeness), `highlightSource` (spans and completeness), `formatSource`, `checkedEntry` and `caughtEntry` over
all 498 repository `.lm` files and 7,470 seeded mutations (character deleted or duplicated, or one of
`=> { ( , ; -> = let : } ) \n " [ .` inserted): 7,968 inputs, 0 differences in every output. The corpus
counts: 498 `.lm` files, seven grammars (self, laminar, laminar-hs, json, self-back, both IR). Generated
parsers (`bun run self`, `irp`, `laminar-parser`, and `src/value-passing/ir-parser.ts` from `ir.cst`) are
byte-identical to the committed ones, and a second formatted self-generation pass agrees.

Tests run: all of `parser-generator/` (177), and `test/` layout-migration, highlight, parser-recovery,
diagnostics, diagnostics-coverage, diagnostics-mutations, web-format, doc-comments, source-consumers,
production-partition (453 together with `parser-generator/`, 0 failures); each file of examples, compiler,
typed-ir, typed-ir-throws, owned-lenses, records, method-calls, nominal-union, strings, pointers, infer,
union, constructor-lens(-syntax), aslens(-patterns), lens-branches, elaborated, di, function-type-syntax,
throws, legacy-lens-cleanup, opaque-syntax, mutual-recursion and deferred-type-errors: 0 failures except
`deferred-type-errors` "rejects an effect the parameter does not allow", which fails identically at f7c9d6f.
Failures already present at the plan's start and not touched (`boundary.test.ts` external-runtime artifacts,
the `print-concrete` snapshot, `throws-execution` fixtures and the `json.cst` check of
`layout-migration-probe.ts`) were not re-run as a gate and not masked. New tests: refusal laziness and
rewording (`direct-matching.test.ts`), the shared `layout-oracle.ts` helpers.

Intentional changes of this stage beyond section 5: `ListKind` is narrowed; `adaptInput`/`sourceFromNode`
moved to `legacy-input.ts` (and `adaptInput` is no longer exported from `grammar-lexer.ts`); `Failure`
objects the matcher makes are `Refusal`s (own `reason`, `loc`, `children`, `rule` are lazily computed
accessors, so spreading one copies no words); highlighting and matching charge long ranges to their budgets
once per sequence and layout instead of once per scanned range, so budget-bound results can differ at small
explicit budgets (default-budget results over the corpus and mutations did not change).
