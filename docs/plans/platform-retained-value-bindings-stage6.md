# Stage 6 results: measure, document and close the task

Status: complete, 2026-12-12. Implements "6. Measure, document and close the task" and the "Validation and
completion" section of [platform-retained-value-bindings.md](platform-retained-value-bindings.md). No compiler,
runtime or platform behavior changed in this stage: it adds the three-arm measurement, one test file, and the
documentation that closes [task 06](../tasks/06-retained-values-and-handles.md).

| Deliverable | Where |
| --- | --- |
| Three-arm comparison | `bench/tea-ui-reference-compare.ts` (with `bench/tea-ui-arms.ts`), summary tables by `bench/summarize-tea-ui-compare.ts` |
| Raw results | `bench/results/tea-ui-reference-compare.jsonl` (+ `.log`, `.md`) and an independent second run `...-rerun.jsonl` (+ `.log`) |
| Carry-over fixed | `bench/tea-ui-boundary-baseline.ts` and `bench/tea-ui-step.ts` now extract the structural tea-ui from `1eee99e` with `git archive` instead of building the (now ABI 3) shipped one |
| Completion checks | `test/boundary/retained-values-closure.test.ts` (schema independence, no registry, harness smoke) |
| Docs | `docs/platform-author-guide.md`, `docs/host-bindings-api.md`, `examples/platforms/tea-ui/Readme.md`, task 06, the tasks index, `spikes/retained-values/README.md` (marked historical) |

Reproduce (Bun 1.4.2, macOS arm64, Apple M5 Pro, Node 24.13.1; from the repository root, nothing else running):

```sh
bun bench/tea-ui-reference-compare.ts --out bench/results/tea-ui-reference-compare.jsonl      # about 35 s
bun bench/tea-ui-reference-compare.ts --out bench/results/tea-ui-reference-compare-rerun.jsonl
bun bench/summarize-tea-ui-compare.ts bench/results/tea-ui-reference-compare.jsonl bench/results/tea-ui-reference-compare-rerun.jsonl
bun bench/tea-ui-boundary-baseline.ts --out /tmp/baseline.jsonl   # the stage 0 script, now on the extracted baseline
bun test ./test/boundary/retained-values-closure.test.ts
```

## Method

The same todo application, built optimized (`optimize: true`, build cache disabled, no tracing) for `ts-browser`,
in three arms. The script builds two measurement copies, one of tea-ui extracted from `BASELINE_COMMIT` (`1eee99e`,
the last commit on the structural ABI, `git archive` into a fresh temporary directory) and one of the working tree,
each with the stage 0 measurement entries added (`bench/tea-ui-arms.ts`: pass-through and echo entries, a view built
from a model, an update that returns a status). The shipped sources are never modified.

| Arm | What it is |
| --- | --- |
| structural | tea-ui on ABI 1: the module's static entries take and return plain public objects; every crossing validates and rebuilds (stage 0's baseline) |
| reference | the shipped tea-ui on ABI 3 (`createProgram({})`), read in place: direct field and cell reads, `LmList.iterate`, the generated in-place `vdom.ts` renderer |
| materialized | the same ABI 3 program driven the way the structural ABI forced: each frame `Model.fromHost` and `Msg.fromHost` in, `platformStep`, `Model.toHost` and `Node.toHost` out, then the structural host's renderer over the plain view. Explicit full materialization |

Workloads are the spike's sizes (0, 10, 100 and 1000 todo items, half done): a **view-created** message (a checkbox's
`Toggle` taken from the actual view; `Add` at 0 items, which has no checkbox), a **host-created** message (`Add`,
built inside the timed call: an object literal, `Msg.Add(...)`, or `fromHost`), and a **rejected** message (`Remove` of
a missing id, the **unchanged-model** case: the model comes back as given). Toggle and Add are the **small updates**.
Each cell is the mean of `inner` back-to-back calls (calibrated so a sample lasts about 2 ms, at most 20000 calls), 5
warmup rounds, then 25 samples; every result is stored in a sink so a call cannot be optimized away. Reported: median
and min to p90, raw per-sample values in the JSONL. Phases are grouped so the program call, the host's traversal and
persistence are not added together by accident (the **frame** group is the sum a host pays per interaction). The arms
are checked against each other before timing: the step's model and view are equal across arms (JSON text of `toHost`
versus the structural result), a rejection gives status 3 in both, and identity facts are recorded per size.

Typechecking of host access against the emitted representations is not repeated in the script (its reads are `any`
so the three arms can share code): the reference arm's `actions`, `toVirtual` and `LmList.iterate` rows run the
shipped tea-ui host, which the production assembler typechecks against the generated `bindings.ts` when the script
builds it, and `test/ts/retained-values.test.ts` and the stage 5 tests typecheck and reject ill-typed hosts.

## Results

Times in microseconds, median (min to p90), run 1 (`tea-ui-reference-compare.jsonl`). Every phase of both runs is in
`bench/results/tea-ui-reference-compare.md` and the JSONL.

### Program call

| phase | arm | 0 | 10 | 100 | 1000 |
| --- | --- | ---: | ---: | ---: | ---: |
| `platformStep`, view-created | structural | 1.53 (1.21 to 1.87) | 8.60 (6.76 to 23.7) | 67.4 (61.0 to 78.1) | 604 (552 to 673) |
| | reference | 0.95 (0.86 to 1.08) | 4.59 (3.82 to 5.52) | 37.9 (33.4 to 41.1) | 375 (337 to 424) |
| `platformStep`, host-created | structural | 1.13 (1.01 to 1.43) | 10.3 (7.76 to 13.5) | 58.0 (49.8 to 63.6) | 501 (480 to 570) |
| | reference | 0.86 (0.78 to 0.98) | 4.23 (3.59 to 4.85) | 35.2 (29.1 to 39.7) | 317 (299 to 325) |
| `platformStep`, rejected (unchanged model) | structural | 1.28 (1.16 to 1.44) | 12.0 (9.10 to 13.7) | 63.0 (57.4 to 68.4) | 522 (486 to 566) |
| | reference | 0.97 (0.81 to 1.11) | 4.46 (4.06 to 5.13) | 36.0 (33.8 to 40.7) | 350 (325 to 384) |
| model and message in, `update`, status out | structural | 0.39 | 2.82 | 23.7 | 222 |
| | reference | 0.30 | 1.23 | 9.30 | 90.9 |
| model in, view built, view out | structural | 0.40 | 5.16 | 53.4 | 450 |
| | reference | 0.26 | 2.91 | 27.3 | 279 |

The shipped step is 1.4 to 2.1 times faster at every size, message kind and run (view-created at 1000 items: 1.61x in
run 1, 1.92x in run 2; at 10 items: 1.88x and 1.69x). The stage 0 note predicted a ceiling near the conversion share, about
a quarter of the step (measured here again: model in, view out and model out add up to about 150 us of 604 at 1000
items, 15 us of 67 at 100). The measured gain is larger than that share: the structural step also runs `update` and `view`
more slowly (`update.only` minus its 87 us model conversion is about 135 us against 91 us, and building the view 450 versus
279 us). That residual is not attributed. The two arms are different builds, and values the program builds for itself may
simply have a better layout than values rebuilt by the adapter. Treat the 1.5 to 2 times as a measurement, not a derived
saving.

### Pass-through: no model-size-dependent work

| entry | arm | 0 items | 1000 items | extra ns per item |
| --- | --- | ---: | ---: | ---: |
| model in, returns 0 | structural | 66.6 ns | 87 172 ns | 87.1 |
| | reference | 5.0 ns | 4.3 ns | -0.001 |
| message in | structural | 64.2 ns | 60.4 ns | 0 |
| | reference | 5.1 ns | 4.0 ns | -0.001 |
| view in, returns 0 | structural | 620 ns | 438 817 ns | 438 |
| | reference | 5.1 ns | 3.3 ns | -0.002 |
| model echoed (in and out) | structural | 91 ns | 96 417 ns | 96.3 |
| | reference | 19.9 ns | 15.0 ns | -0.005 |
| view echoed | structural | 721 ns | 495 067 ns | 494 |
| | reference | 18.5 ns | 15.6 ns | -0.003 |

On the reference interface, passing or echoing a model or a whole view costs a few nanoseconds (the call and the loop
around it, below what the timer separates from noise) at 0 and at 1000 items: the 1000-item value is not walked, copied
or touched. The structural arm pays about 87 ns per model item and 440 ns per view item in, and about the same again out.
The identity records agree: the reference arm's echoed model and view are `===` the input, and a rejected message
returns the model it was given; the structural arm returns fresh objects for each. A message crosses in about 5 ns on
the reference arm and 60 ns structurally, independent of the model.

### Host traversal of the returned view

| phase | arm | 0 | 10 | 100 | 1000 |
| --- | --- | ---: | ---: | ---: | ---: |
| read down to the leftmost leaf | structural, reference | ~0 | ~0 | ~0 | ~0 |
| every action message, direct cell walk (no helper) | reference | 0.03 | 0.18 | 1.61 | 18.9 (17.7 to 20.6) |
| `actions(view)`, helper | structural (arrays) | 0.03 | 0.24 | 2.11 | 23.8 (19.9 to 28.3) |
| | reference (`LmList.iterate`) | 0.07 | 0.55 | 5.14 | 44.2 (40.6 to 94.2) |
| `toVirtual(view)`, no message text | structural (builds `data-message` JSON) | 0.51 | 5.20 | 45.9 | 462 (430 to 514) |
| | reference | 0.14 | 1.31 | 11.9 | 145 (127 to 161) |
| `toVirtual(view, Msg.toHost)` (the old renderer's work) | reference | 0.52 | 6.61 | 55.5 | 598 (560 to 651) |
| `toHtml(toVirtual(view))` | structural | 1.80 | 19.6 | 167 | 1600 |
| | reference | 1.07 | 11.3 | 93.2 | 950 |

- A selective read of the result (the status, the first nodes) is free of size: it touches what it reads. A full
  renderer still pays for the nodes it visits, as the plan says: rendering is O(view), and at 1000 items it is
  145 us (in-place `toVirtual`) to 950 us (HTML) per frame against a 375 us program call.
- The `LmList.iterate` helper is a generator and is about 2.3 times slower than walking the cells directly (44 against
  19 us for the same walk at 1000 items) and about 1.9 times slower than iterating the structural arrays. It is optional;
  tea-ui's renderers use it for readability, and a hot renderer can walk `items[1]` as `walk.actions` does.
- The in-place renderer is 3.2 times faster than the structural one only partly because of the representation. The old
  renderer wrote each message as JSON text into `data-message` on every frame, which is a materialization. The same
  renderer given `Msg.toHost` does that work again and costs 598 us, 1.3 times the structural renderer (the explicit
  `toHost` per message is a bit costlier than the structural arm's already-plain objects). The live DOM path no longer builds it.

### Explicit materialization (the third arm)

| phase | 0 | 10 | 100 | 1000 |
| --- | ---: | ---: | ---: | ---: |
| `Model.fromHost` (plain model in) | 0.11 | 1.70 | 13.8 | 164 (139 to 204) |
| `Msg.fromHost` | 0.08 | 0.08 | 0.08 | 0.08 |
| `Model.toHost` | 0.03 | 0.40 | 3.44 | 36.2 |
| `Node.toHost` (view out) | 0.23 | 2.33 | 19.9 | 218 (187 to 274) |

Materializing the model, message and view every frame costs about 420 us at 1000 items (`fromHost` of the model
dominates). A **frame** in the materialized arm (`fromHost` in, step, `toHost` out, structural renderer over plain data)
is 1204 us at 1000 items against 1151 for the structural arm, 1.05 times (1.12 times in the second run): explicit
materialization of everything costs about what the structural ABI cost, as it should, and it is now something a host
asks for rather than something every call pays.

### Persistence (explicit; the same entries in both ABIs)

| phase | arm | 0 | 10 | 100 | 1000 |
| --- | --- | ---: | ---: | ---: | ---: |
| `platformSave` + bytes out | structural | 30.4 | 517 | 5014 | 47 384 (41 396 to 66 352) |
| | reference | 31.6 | 490 | 4070 | 46 303 (40 020 to 69 764) |
| `platformLoad` of bytes copied in | structural | 35.9 | 686 | 6257 | 74 934 (48 611 to 94 990) |
| | reference | 38.6 | 592 | 4465 | 62 800 (51 164 to 82 319) |

Persistence is unchanged within noise and is two orders of magnitude larger than a step at 1000 items (46 ms to save,
60 to 75 ms to load, against 0.4 ms). It is explicit and off the hot path, and a snapshot's bytes and malformed-file
behavior are identical across ABIs (stage 5). The spread is wide (p90 up to 95 ms), so the two arms are not distinguishable.

### Frame: one interaction, trace off

| frame | arm | 0 | 10 | 100 | 1000 |
| --- | --- | ---: | ---: | ---: | ---: |
| view-created, step + in-place render | structural | 2.27 | 12.7 | 109 | 1151 (1063 to 1293) |
| | reference | 1.16 | 4.92 | 46.8 | 568 (459 to 637) |
| | materialized | 2.53 | 13.6 | 116 | 1204 (1161 to 1272) |
| host-created, step + render | structural | 2.15 | 11.9 | 107 | 1069 |
| | reference | 1.11 | 5.35 | 41.1 | 460 |
| | materialized | 2.39 | 14.3 | 114 | 1185 |
| rejected, step + render | structural | 1.78 | 13.3 | 108 | 1088 |
| | reference | 1.01 | 5.77 | 44.5 | 474 |
| | materialized | 1.99 | 15.4 | 116 | 1187 |
| view-created, step + selective read (status, leftmost leaf) | structural | 1.10 | 8.14 | 59.2 | 677 |
| | reference | 0.80 | 3.89 | 33.9 | 396 |
| `Loop.send`, rejected, trace off | structural | 1.23 | 7.29 | 53.7 | 573 |
| | reference | 0.85 | 4.31 | 34.3 | 350 |

A full frame is about twice as fast (1.9 to 2.6 times, both runs), a selective frame 1.4 to 2.1 times, and the
unchanged-model case is no cheaper than a changing one in either arm (the update and view cost remain), as stage 0
found. At 1000 items about 40% of the frame gain (229 of 583 us) is the program call and about 55% (317 us) the
renderer, whose `data-message` JSON no longer exists on this path.

### Variation

Two complete independent runs are stored. Relative differences between their medians (126 phases of 5 us or more):
median 10%, p90 30%, largest 54% (`frame.host.render`, reference arm, 1000 items). Which arm is faster never changes, and
the ratios quoted above come from both runs. The third digit of any cell is noise, and a ratio should be read to one
significant figure. Stage 0 measured the same structural step at 533 us at 1000 items; today's two runs give 604 and 760 us, so absolute
times drift between sessions and only ratios inside one run are used for conclusions.

### Heap behavior (evidence, not asserted)

`Bun.gc(true)` twice, then JavaScriptCore's `heapUsed`, after 3000 frames at 1000 items in which the host drops the
previous model and view each frame; then 50 successive steps held at once (models and views, models only, views only).

| | settled heap after 0, 750, 1500, 2250, 3000 frames (MB) | KB held per step (model and view / model / view) |
| --- | --- | --- |
| structural | 36.5, 37.3, 37.1, 38.0, 38.0 (run 2: 36.0 to 37.7) | 545 / 82 / 479 (run 2: 657 / 84 / 591) |
| reference | 36.1, 36.2, 36.2, 36.2, 36.2 (run 2: 35.6 to 35.5) | 818 / 95 / 739 (both runs) |

- Dropping references frees everything: the reference arm's settled heap is flat at 36.2 MB over 3000 frames (35.5 in the
  second run), so nothing retains old models or views. The structural arm's settled heap rose by 1.5 to 1.7 MB in each run, which
  was not investigated (allocator behavior is the likely cause and it is the baseline, not this work).
- What a host that keeps old steps pays is higher on the reference arm, by about 1.2 to 1.5 times: the runtime layouts (a
  nominal box around a fields object, a cons cell with a two-element `items` array per list element, a `{tag, items}` per
  node) are bulkier than the plain arrays and objects the structural arm held. There is no structural sharing to offset
  it here because this application's `update` and `view` rebuild the list and the tree in full on every step. An
  application that shares sub-values would retain less. This is the price of holding the program's real values and it is
  the figure to know before keeping long histories (undo stacks).

## Completion checklist

The plan's "Validation and completion" and the stage 6 text, against evidence. "Met" means a passing test or a
recorded measurement; the commands are in the earlier stage notes. Everything here was run as targeted test files, never
the full suite.

| Requirement | Status | Evidence and caveats |
| --- | --- | --- |
| Identity-preserving compound calls in both directions | Met | Stage 2: optimized `echo(model) === model`, `stepOf(m, g).model === m`, view and message identity, host-seen identity through a hosted operation. Stage 3: `roundBag`/`roundPt`. Stage 4: 1000 entries over a 5000-element bag return the same object. Stage 5: the model given to `platformStep` is the one the loop held, the message is the object inside the view. Stage 6 records echo identity at four sizes. Caveat: **optimized builds only**; an unoptimized program keeps the copies a shared read implies (`rt.copy(rt.read(...))`), so identity is asserted for optimized builds, equality for both |
| Legal signature-driven ownership and cleanup | Met | Stage 3: 15 scenarios against the reference evaluator and host-driven generated TS (in-place update, replacement, repeated lends, scalar borrow, slice unwinding after a throw, a hosted operation updating program storage, owned transfer, `dup`, compound round trip, error payload), scoped cleanup order, restoration on checked and fatal failure. Caveat: owned lenses, lens results and closures remain rejected (stated limits, not gaps) |
| Accurate generated runtime types | Met | `tsc` typechecks hosts that read and narrow every kind of value and rejects ill-typed ones (stage 2, 3, 4); the production assembler typechecks tea-ui and keeper hosts (stage 4, 5, and again in this stage's build). Caveat: the wrapper bodies bridge public and internal spellings with an erased cast, so drift between the runtime layout and the declarations is caught by the executed direct-read tests, not by the type system |
| Direct selective access | Met | Stage 2 and 5 tests read fields, tags, cells and `Vector.items` in place; stage 6 `select.*` and `walk.*` phases show reads that do not scale with the model |
| Explicit conversion | Met | `toHost`/`fromHost` and the byte copy helpers (stage 2, 5); measured here (`materialize.*`). Neither is called on the live tea-ui path (stage 5 spy test) |
| Recursive and nominal correctness | Met | `Node(Msg)` recursive, `Id`/`Tag` and `Option(Int)`/`Option(String)` distinct, opaque types unpublished (stage 1, 2); a 2500-level view renders (stage 5). Caveat: the nominal `tag` string embeds the declaring module's absolute path (follow-up below) |
| Unchanged legacy ABI behavior | Met for what was run | The ABI 1/2 TypeScript boundary suites (`ts-lists`, `ts-unions`, `ts-recursive`, `fingerprint`, `resources`, `nominal-sums`, `payloadless-errors`, `fixture`, `emit`, `bindings`) and `phase6-tea-ui` pass; the stage 4 conformance test pins that ABI 1 keeps its static module and operations module. Not run here: the native C, Go and Emscripten conformance tiers (they need toolchains) and the rest of the suite |
| tea-ui integration | Met | Stage 5 (corpus parity on both hosts, save/load parity, DOM typechecking, no whole-tree conversion on the live path); stage 6 builds and runs the shipped hosts for the comparison |
| Reproducible current-baseline measurements | Met | Stage 0 (`bench/tea-ui-boundary-baseline.ts`, now on the extracted `1eee99e` sources, re-run in this stage as a check) and this stage's `tea-ui-reference-compare.ts` with raw JSONL, logs, two runs and commands. Caveat: one machine, ts-browser adapter (ts-node shares the lowering and was measured the same in stage 0), medians vary about 10% between runs |
| No runtime hostile-host enforcement | Met | Nothing validates a value on entry or return. Two deliberate exceptions, both cheap and both documented: `fromHost` validates (an explicit conversion), and a hosted operation that throws a checked case it does not declare is an `invalid-value` trap (an O(1) tag check, stage 3) |
| No global lifetime manager or registry | Met | `test/boundary/retained-values-closure.test.ts`: no `FinalizationRegistry`, `WeakRef`, handle table, `new Map`/`new Set`, `retain` or `release` in the generated bindings or the program factory of the keeper and tea-ui products on both profiles, none in the ABI 3 generator and helper sources; the stage 4 conformance test asserts the same on the factory |
| No automatic rollback | Met | Fatal and unexpected failures keep today's behavior (stage 0 table, stage 3) |
| No new Laminar ownership syntax | Met | No change under `src/frontend/` or `parser-generator/` in the six stages (`git diff 4d38341 HEAD --stat -- src/frontend parser-generator` is empty) |
| No new UI session abstraction | Met | No tea-ui concept in `src/` (stage 5 test); `Loop` lives in the example's host |
| Independent of schemas | Met | The keeper example derives no schema and its emitted product has no schema module and no codec mention; the same build runs (`test/boundary/retained-values-closure.test.ts`, stage 4 conformance). tea-ui keeps its schemas for save and load only |
| Documentation | Met | Author guide section (direct-value defaults, layout coupling, trusted-host contract, ownership and borrow examples with `values.borrow/move/finish`, `createProgram`, explicit materialization, schema independence, availability, ABI 1/2 migration), host bindings API section, tea-ui README measurements, task 06 and the tasks index, spike marked historical |

### Not met, or only partly

- **No browser run.** `dom.ts` is typechecked and driven against a stand-in document; "mounts in a real browser" is not
  claimed (unchanged from stage 5). The measurements use the DOM-free renderer.
- **Hosted-operation overhead is not measured.** tea-ui has no hosted operation; the keeper example exercises one for
  correctness (stage 4) but is not benchmarked, so a statement about the cost of the checked-error shim or of a hosted
  call under ABI 3 versus ABI 1 has no measurement behind it.
- **Memory is informational and mixed.** Dropping references is clean, but a held history is about 1.2 to 1.5 times larger
  on the reference arm (above). No allocation-rate measurement was made.
- **Host layout independence is not offered.** By design (the plan), generated declarations are coupled to the runtime
  layout, and the nominal tag in them is a source-path-derived string (follow-up below).
- **Native tiers and the full suite were not run**, by the repository's instruction; the ABI 1/2 regression evidence is the
  TypeScript boundary suites listed.
- **C, Go and Wasm have no reference ABI.** Intentionally: this is not parity and not an announced follow-up.

## Follow-ups noted, none started

- **Path-independent nominal tags in the generated declarations.** A nominal's runtime `tag` is its identity string, which
  today embeds the declaring module's absolute path (`@%2FUsers%2F...%2FModel%2Elm@Model`). Hosts here never spell it, but
  the generated `bindings.ts` text then differs between checkouts and machines. The runtime layout and fingerprints would
  have to change together, so it is a separate piece of work.
- `LmList.iterate` as a non-generator (or a documented direct-walk idiom) if a hot renderer needs it.
- Reference ABIs for C, Go and Wasm; exported escaping lens results and owned lenses (blocked on the draft return-borrow
  plan); function values at the boundary.
