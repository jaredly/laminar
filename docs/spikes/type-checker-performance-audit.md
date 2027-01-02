# Type checker performance audit

Status: items 1 and 2 ([results](#items-1-and-2-as-implemented)) and 5 ([results](#item-5-as-implemented)) are
implemented. The rest are recommendations. Measurements elsewhere are from before that work, or from its prototypes.
Date: 2027-01-01. Base: `main` at `e86cd94c`. Windows 10, 8 cores, Bun 1.5.0.

This covers checking, inference, elaboration and the lowering that `check` runs. More caching was out of
scope, so nothing below adds a cache. Two ideas could be mistaken for one: computing a result once and
passing it to everyone who needs it, and letting equal types share one object.

## Answer

**TypeScript is not the limit. The checker does too much work.**

1. **`check` repeats the whole check once per platform adapter.** Asteroids has three adapters, so all 138
   definition groups are inferred three times, with the same result each time. Sharing one result, along with
   the small fixes in point 2, took an uncached check from 4.7 s to 2.3 s. This is the largest fix.
2. **Types and trees are copied constantly.** Resolving, finishing, cloning, freezing and lowering each
   rebuild structures that mostly did not change. About 43% of self time is in built-ins such as `map`,
   object spread, `structuredClone`, `Set` and `freeze`. Small fixes gave 14–15% per pass; the rest needs
   shared types.
3. **Several algorithms grow faster than the program.** Branches, mutual recursion and large matches are the
   worst. This matters for long functions more than for the apps I profiled.

The core algorithm, unification over a substitution, is fine: it is about 10% of a pass.

| Asteroids, `laminar check`, median of 4 | Base | Small fixes | Small fixes + one check for all adapters |
| --- | ---: | ---: | ---: |
| `--no-cache` | 4.72 s | 4.42 s | **2.34 s** |
| Empty cache | 3.63 s | 3.46 s | **2.84 s** |
| Warm cache | 2.11 s | 2.05 s | **1.48 s** |

The cached rows gain less because the cache already absorbs part of the repeated work.

## Is TypeScript the limit?

I ran a large type checker written in JavaScript on the same Bun: `tsc` 5.9.3, checking this repository. (The
repository's own `tsc` is 7.1.2, which is native Go, so it cannot answer the question.)

| Checker | Input | Check time | Lines per second |
| --- | ---: | ---: | ---: |
| `tsc` 5.9.3, JavaScript, cold | 489k lines, plus 242k of definitions | 28.6 s | ~17,000 |
| `tsc` 7.1.2, Go | 794k lines in total | 2.2 s | ~360,000 |
| Laminar `checkGroup`, cold | 1,326 lines | 0.90 s | ~1,500 |
| Laminar `checkGroup`, warmed up | 1,326 lines | 0.58 s | ~2,300 |

Lines are not equivalent between languages, and Laminar infers effects, ownership and places that TypeScript
does not. A short run also spends proportionally more on warm-up. Read this as "JavaScript can go several
times faster", not as an exact ratio.

What the runtime does cost:

- **Warm-up is about 2×.** The first check in a process takes 1.9 s and later ones 1.0 s. A CLI run always
  pays it; a long-lived process does not.
- **Startup is about 0.3 s** (`--help`).
- **A native port would be faster**, as the Go `tsc` shows, but it would carry the same repeated work along.
  Fix the work first.

## Where one pass goes

Asteroids, one adapter, in process, after warm-up, about 1.2 s with the profiler on.

| Part | Share |
| --- | ---: |
| Inferring bodies (`checkBody`) | 21% |
| Lowering to typed IR | 14% |
| Parsing | 11% |
| Finishing elaborated trees (`ElaborationBuilder.finish`) | 11% |
| Loading modules and files | 8% |
| Finishing groups, excluding the row above | 6% |
| `checkGroup` outside inference: desugaring, name scans | 6% |
| Importing schemes into IR | 4% |
| Cloning and freezing the input (`prepare`) | 4% |
| Building the checker | 4% |
| Everything else | 10% |

Parsing is overstated, because the harness has no session to share parses. No single function dominates, so
there is no one hot loop to fix. One pass makes 165,713 `resolve` calls, 28,883 `unify` calls and 15,761
`free` calls.

## How cost grows

Synthetic programs of one shape, total milliseconds, one run each, so small differences are noise. "Growth" is
how much inference time rose when the size last doubled; 2.0 is linear.

| Shape | Size | Base | Growth | With small fixes | Growth |
| --- | ---: | ---: | ---: | ---: | ---: |
| `let` statements in one function | 400 | 255 | 2.4 | 155 | 2.2 |
| Calls in one function | 400 | 223 | 2.4 | 140 | 2.5 |
| `if` expressions in one function | 200 | 377 | 3.3 | 233 | 3.2 |
| Arms matching an open tag union | 80 | 109 | 3.1 | 48 | 2.5 |
| Mutually recursive functions | 80 | 351 | 3.1 | 281 | 3.0 |
| Record fields | 80 | 60 | 2.2 | 37 | 2.5 |
| Chain of generic functions | 400 | 323 | 1.9 | 240 | 1.9 |
| Nested `if` | 40 | 21 | 1.9 | 15 | 1.8 |

The small fixes cut times by roughly 20–55%. They do not change the growth of branches or recursion; items 3
and 4 below are meant to. Separate functions scale linearly, at about 1–2 ms each.

## Recommendations

In suggested order of value. Gains were measured for items 1 and 2; the others are a reading of the
profile.

### 1. Check once for all adapters (complex, implemented)

`check` loops over adapters and runs the complete pipeline for each (`cli/laminar.ts:1024` and `:1273`,
through `src/platform/prepare.ts`). Count of `checkGroup` calls with `--no-cache`:

| App | Calls | Distinct |
| --- | ---: | ---: |
| `game-2d/asteroids` | 414 | 138 |
| `tea-ui/counter` | 438 | 219 |
| `declarative-ui/stream` | 130 | 65 |
| `sqlite/notes` | 42 | 21 |
| `go-chat/chat` | 254 | 254 |
| `go-http/server` | 21 | 21 |

18 of the 25 example platforms declare more than one adapter. For asteroids, all 217 elaborations and lowered
units were identical across its three adapters.

Split the preparation in two: a target-independent step that checks and lowers the program, and a per-adapter
step that validates bindings and marshalling. `check` then calls the first once and the second per adapter.
The prototype instead remembers the last result, which is good enough to measure but not to ship. Before
relying on this, compare adapters on every platform, not just asteroids: any adapter that selects different
source or bindings must still get its own check.

[The earlier performance work](../done/check-performance.md) noticed that each group is visited three times and
guessed that the repeats cost 0.3–0.5 s. For asteroids the cause is the three adapters.

There was a second repeat. `checkWithSlots` (`src/platform/check.ts`) checked the whole program twice when an
adapter binds runtime services: once for the services' types, once to use them. This is why
`declarative-ui/stream`, which has one adapter, shows 130 calls for 65 groups.

### 2. Stop rebuilding what did not change (simple, implemented)

Together these gave 14–15% per pass in process, and 6% of uncached CLI time without item 1. Each is local.
All are done except where noted:

- `mapType` and `mapFlow` (`src/frontend/types.ts:206`) always build a new type. Return the original when no
  part changed. Function types with open effects are mutated in place, so those must still be copied.
- The occurs check and `free` resolve a whole type, then walk it. Walk it directly and stop at the first match.
- `finish` (`src/frontend/elaborated.ts:580`) fully resolves a type at each level on the way down, which is
  O(size × depth). Resolve one level at a time.
- `unifyThrows` (`src/frontend/types.ts:1624`) prints both effect rows before it knows whether there is an
  error: 3,268 prints in one pass. Print on failure.
- `prepare` uses `structuredClone` and then always freezes the copy. Use a plain tree copy, and freeze only
  when IR verification is on, as `freezeChecked` already does elsewhere. Lowering also always froze (about 5%
  of a pass), because the evaluator and optimizer took a frozen program as safe to share. Phase 3 of the
  [plan for item 5](../done/shared-checked-types-plan.md) changed that.
- `watch` (`src/frontend/infer/effects.ts:181`) copies the state of every place for each lens argument. Copy
  only places with something pending or empty.
- `captureUses` (`src/frontend/captures.ts:25`) copies the whole scope set for each binder. Keep one counted
  map and add and remove names while walking.
- `valueImports`, `lensReceiverNames` and `readerMethodNames` (`src/frontend/check.ts:408`, `:584`) scan or
  convert the whole environment repeatedly. Filter first, and index names once.

### 3. Record only changes at branches (complex)

Each arm copies the state of all places, and `joinArms` (`src/frontend/infer.ts:4063`) compares all of them.
The elaborated tree also records a full list per branch, which `findAbandoned`, `dropRequirements` and `finish`
then walk. This is O(branches × places) in time and output.

Keep one mutable state with an undo log: entering an arm marks a position, leaving it collects what changed
and rolls back, and the join looks only at places some arm touched. Record only those in the tree. In the `if`
benchmark this code is most of the time: `joinArms` 27%, `finish` 21%, `find` 12%, `dropRequirements` 9%.

### 4. Merge effect variables that depend on each other (complex)

`EffectGraph.reaching` (`src/effects.ts:98`) runs a fresh graph search for each variable, and in a recursive
group every variable can reach every other. Collapse each cycle into one node (union-find, or strongly
connected components when a group closes), then compute reachable sets once in dependency order. Keep the
original edges for diagnostics, which explain the path an effect took. This is about 30% of the mutual
recursion benchmark.

`finishBounds` and `defaultNumbers` (`src/frontend/types.ts:518`, `:582`) scan the obligations repeatedly,
about another 10% there. Index obligations by variable.

### 5. Share equal types, and build the tree once (complex, implemented)

This was the recommendation; [what was done](#item-5-as-implemented) differs in places.

This is the deeper version of item 2 and the main way to make a single pass much faster. Today a type is a
plain nested object that gets resolved, converted, cloned, frozen, lowered and serialized, often as a full
copy each time.

- Give each solved type one shared object with an id, so equality is `===` and passes can skip types they
  have seen. [The architecture review](performance-architecture-review.md) found each distinct type repeated 9
  to 12 times in lowered programs, and proposes the same thing as its item 11.
- Keep unsolved variables out of the table. Store on each type whether it contains any, so `resolve` and `free`
  can return at once for types that contain none.
- Have `finish` write the final tree directly in the form lowering reads, instead of a tree that is then
  converted.

Finishing, lowering, scheme imports and input cloning are about a third of a pass, which is the main pool this
draws from. I have not measured how much of it this would recover.

Plan: [Share equal types, and build the elaborated tree once](../done/shared-checked-types-plan.md).

### 6. Import schemes when first used (complex)

Each group copies every visible scheme into a new solver. The architecture review covers this as its item 10.
It matters more as modules and libraries grow.

## Items 1 and 2 as implemented

| `laminar check`, median | Cache | Before | After |
| --- | --- | ---: | ---: |
| `game-2d/asteroids`, 3 adapters | `--no-cache` | 4.52 s | 2.17 s |
| | empty | 3.47 s | 2.71 s |
| | warm | 1.99 s | 1.41 s |
| `tea-ui/counter`, 2 adapters | `--no-cache` | 4.52 s | 2.58 s |
| | empty | 4.27 s | 3.76 s |
| | warm | 1.87 s | 1.58 s |

`preparePlatformAdapters` (`src/platform/prepare.ts`) takes one input per adapter. An adapter can affect the
check in only two ways: the entries it links into the root, and the runtime services it binds. Adapters that
agree on both share one check and one lowering; each then gets its own boundary validation and its own copy of
the program's containers. Nothing is kept after the call, so this is not a cache. `check` and
`scripts/check-examples.ts` use it through `checkApplicationTargets`.

**Runtime services** (`checkWithServices` in `src/platform/check.ts`): the type of a service operation depends
only on the module that declares it and what that imports. Only those modules are now checked first; then the
program is checked once. They are still checked twice, because their own elaboration depends on the result. If
one has an error, the whole program is checked as before, so that every error is reported. Checking a single
platform module works the same way. `stream` went from 130 group checks to 76.

| `laminar check`, median, all changes | Cache | Before | After |
| --- | --- | ---: | ---: |
| `declarative-ui/stream`, 1 adapter | `--no-cache` | 3.27 s | 1.98 s |
| | empty | 4.18 s | 2.34 s |
| | warm | 1.48 s | 1.18 s |
| `demo-net/conformance`, 1 adapter | `--no-cache` | 1.02 s | 0.88 s |
| | empty | 1.23 s | 1.03 s |
| | warm | 0.72 s | 0.64 s |

**A check that fills an empty cache is slower than one without a cache**: 2.71 s against 2.17 s for asteroids.
Before, the cache hid this by absorbing the repeated checks. It still pays off on the next run.

## Item 5 as implemented

Measured on Linux (4 cores), Bun 1.4.5, so compare only within this table. Medians, alternating the versions:

| | asteroids before | after | tea-ui `form` before | after |
| --- | ---: | ---: | ---: | ---: |
| One pass, in process, one adapter | 707 ms | 615 ms | 1,345 ms | 1,169 ms |
| `laminar check`, `--no-cache` | 1.62 s | 1.52 s | 2.48 s | 2.24 s |
| `laminar check`, empty cache | 1.86 s | 1.57 s | 2.85 s | 2.43 s |
| `laminar check`, warm cache | 0.95 s | 0.83 s | 1.27 s | 1.07 s |
| Type objects in the elaborations | 41,753 | 4,652 | 137,435 | 11,509 |
| Distinct types, counted per definition | 3,880 | 3,880 | 9,080 | 9,080 |

- **A pass is 13% faster**, not "much faster" as hoped above. Most of that is from no longer freezing in a normal
  run; sharing by itself pays where a cache is written or read.
- **Types are shared within a definition**, and identity proves only that two types are equal. Equality is not
  `===`, which needs one table for the whole program.
- **Solved types only.** No mark for unsolved variables was added, since it would save a few milliseconds at most.
- **`finish` writes final ids and types**, and nothing rewrites the tree afterwards. It is still converted to
  typed IR by lowering, which now takes about half as long.
- **Checking very small functions got about 5 to 7% slower**, 0.04 ms each. `finish` itself is no faster.
- **Not done:** scheme imports (item 6) and the copying and numbering of the input, both of which this item
  counted in its "third of a pass".

The [plan](../done/shared-checked-types-plan.md#phase-7-measure-and-decide-what-is-next-simple--done) has all the
tables and a new profile.

## Suggested order for the rest

1. Number the input's nodes more cheaply in `ElaborationBuilder.prepare`: the walk that does it is 4 to 6% of a
   pass, and it is small and local.
2. Item 6, up to 6% of a pass, and more as modules grow.
3. Item 3, for long functions with many branches. In the two apps joining arms is only 1 to 4% of a pass.
4. Item 4, once recursive groups get large.

About 0.3 s of an uncached check is startup, and most of the rest is one pass at unwarmed speed. Going well
below that in the CLI means making the pass itself do less. No single item above would do that alone.

## How this was checked

- CLI times alternate the versions in one script, with a new cache directory each round, 3 or 4 rounds each.
  In-process times alternate the versions and ignore the first run unless stated.
- **Output is unchanged.** I hashed the elaborated tree, lowered program and diagnostics of 628 `.lm` and `.fl`
  files before and after: none differ.
- **Sharing gives what separate checks give.** For all 114 applications in `examples/` and `test/` whose platform
  has several adapters, the program, boundary and errors of each adapter equal those of checking it alone. None
  of them has adapters that need separate checks; `test/platforms/shared-check.test.ts` covers that case.
- **Runtime services give the same results.** For every platform application and target, strict and deferring
  (666 checks), the program, boundary and errors match those from before that change. So do 58 checks of single
  platform modules, apart from internal variable numbers.
  `test/platforms/service-check.test.ts` covers the single check and error reporting.
- About 70 related test files have no failures that the unmodified source does not also have on this Windows
  machine. Many of the ones that fail either way build or run platform programs, so they say little here; they
  need a run on macOS or Linux.
- Not measured: macOS or Linux, memory use, the editor and playground, and where the time goes in a
  warm-cache run.
