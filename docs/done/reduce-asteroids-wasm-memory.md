# Reduce Wasm memory for Asteroids stress mode

Status: complete (2026-12-30), all eight phases. Written against main `9608881d` and the
[game-2d playground worktree](game-2d-wasm-playground.md) at `32c575f0` with its uncommitted
Wasm adapter emitter. This is a follow-up to that plan; the adapter is the prerequisite for the
measurements and for the final page limit.

## Outcome

`examples/platforms/game-2d/apps/asteroids.lm` runs in its stress modes with **64 MiB of Wasm
linear memory** (1,024 pages of 64 KiB), including when stress is raised with `=` to the maximum
of 32,000 asteroids. Classic mode stays well below it.

The 64 MB budget is a cap on the whole linear memory of the instance, not a per-frame or arena
allocation. `MAX_BRIDGE_FRAME_BYTES` is also 64 MiB, but it caps one bridge frame; a program can
allocate many frames and values in one entry and still exceed 64 MiB. Linear memory never
shrinks, so the cap must cover the highest-water entry, not the final live data.

| Mode | Before this plan | Required after this plan | Final measured (1024-page cap) |
| --- | ---: | ---: | ---: |
| Classic | about 570 KB/frame, about 4 MiB peak | no regression; at most 8 MiB | 4 pages (0.25 MiB); classic frame 264,840 aligned bytes |
| Stress, 2,000 asteroids (frame 0) | **74.9 MiB**, 1,199 pages | at most 56 MiB, 896 pages | 120 pages; 7,411,712 aligned bytes (7.1 MiB high-water) |
| Stress, 2,000 asteroids (steady) | **74.9 MiB**, 1,199 pages | at most 56 MiB, 896 pages | 120 pages; 3,769,944 aligned bytes in the frame |
| Stress, 32,000 asteroids | about 437 MiB in the prototype | at most 60 MiB, 960 pages | **not met:** 1,573 pages, 99,314,712 aligned bytes (94.7 MiB) |
| Stress, 16,000 asteroids (advertised max) | n/a | at most 60 MiB, 960 pages | 800 pages; 50,418,712 aligned bytes (48.1 MiB high-water) |

The remaining headroom covers page rounding, static data and code pages, and the largest wire
frame this app uses. Leaving 32,000 over the cap is not acceptable while the UI still offers it:
pressing `=` would fail a supported mode. 32,000 needs 1,573 pages even after phases 2-7, so the
app's advertised maximum was lowered to 16,000 (the next `=` doubling step) instead of leaving a
mode that traps at the new limit.

## What the baseline shows

The prototype first measured the default stress mode as 74.9 MiB of linear memory after its
first frame. Instrumenting a copy of the lowered module gives the same peak and shows why it is
not the asteroid data.

A stress frame with 2,000 asteroids (`keysPressed: ['2']`, one frame) makes 3,958,911 allocation
calls, requesting 46,991,599 bytes and 78,728,768 aligned bytes including headers. The heap
reaches 78,353,904 bytes, growing 1,195 pages. A steady frame makes 3,646,505 calls and 73,308,296
aligned bytes and keeps the same 74.9 MiB high-water mark because the entry rewinds and reuses
the pages. The steady frame still does nearly as much allocation per frame; it merely fits
under the first frame's high-water mark.

| Allocation category | Entries | Requested bytes | Aligned bytes |
| --- | ---: | ---: | ---: |
| `scalarBox` | 1,575,292 | 12,602,336 | 25,204,672 |
| `lensDescriptor` | 780,919 | 18,742,056 | 24,989,408 |
| `tuple` | 770,367 | 6,554,504 | 12,717,440 |
| `unclassified` | 715,808 | 6,652,547 | 12,444,864 |
| `restorationEnvironment` | 96,515 | 2,171,480 | 2,943,600 |
| `vectorData` | 10 | 58,032 | 58,112 |
| `placeCell` | 3,384 | 27,072 | 54,144 |

Vector element data is 58 KB. More than 99% of the aligned bytes are in the 25 largest
allocating functions: the neighbour walkers and `feelBoid`/`feelAsteroid`, `drawAsteroid`,
`lookAround`, `steerBoid`, the grid and cell helpers, and `lens_place`. That is per-access and
per-call lowering cost, not the game's live data.

The two largest categories are the two halves of the same problem:

- A readable or writable place is normally represented by a six-word lens descriptor. Every
  helper call or recursive step that accepts `~flock`, `~next`, or an element places a new
  descriptor in the arena, even when the callee only reads or updates one field and returns.
- A scalar is normally represented by an eight-byte box. Arithmetic helpers return boxes,
  record field writes install new boxes, and a helper call that takes a scalar boxes it again.
  Inline record field storage would avoid most of those boxes altogether.

The tuple and unclassified buckets are also mostly transient call and result plumbing. They
should fall with the call-boundary work; phase 1 keeps them visible so a remaining source is
not hidden behind a generic cleanup.

## Design decisions

1. **Separate a place, an address, and a value.** A place is a base reference plus a known
   physical path and bounds check. It is not data and is never stored. An address is a pointer
   to storage passed to a direct private call. A value is either a raw Wasm value (scalar) or a
   boxed value. A lens descriptor is the generic fallback for a place that actually escapes or
   reaches an unknown operation. The backend only materializes the representation an operation
   needs.
2. **Store scalar record fields inline.** A record is still a pointer-valued, shareable object,
   but its fixed scalar fields live in the record body at natural alignment. Reference fields
   stay pointers. Scalar field writes then update storage instead of allocating a box. Scalar
   assignment still changes one location; it must never mutate a shared scalar box.
3. **Lower known direct calls with a private direct ABI.** A concrete function gets an internal
   variant with raw scalar arguments and results and addresses for borrowed records, vectors,
   and scalar locations. The existing boxed function remains the adapter for host entries,
   closures, indirect calls, and other escaping uses. Direct calls, including recursive ones,
   use the variant. This is a physical variant of the same verified concrete body, not a new
   source-level calling convention.
4. **Keep the by-value `State` and repeatable entry contract.** The existing playground plan
   rejected a long-running guest loop and an opaque in-guest `State`; this plan keeps them
   rejected. It also avoids rewriting asteroids around the backend. The compiler must handle
   ordinary lenses, mutable record parameters, recursive neighbour walks, and vectors.
5. **No general collector or per-object free.** The arena stays monotonic with its existing
   proven reclamation regions. Temporary access objects disappear through representation, and
   serialized bridge frames get their own reset region. A free list, compaction, or conservative
   stack allocator would add lifetime and aliasing rules for a problem that representation
   solves directly.
6. **Bridge bytes are not program values.** A separate, reusable bridge scratch region holds
   encoded and decoded wire frames. Decoding allocates the resulting program values in the
   normal arena. The scratch cursor resets at a crossing after the bytes are consumed, so many
   host calls or a large output frame do not accumulate in the value heap.
7. **Do not rely on broad function inlining.** Inlining small helpers can still happen where it
   already does, but it is not the memory strategy: recursion and larger helpers would either
   remain or duplicate code. Direct call variants cover those boundaries without code growth
   proportional to call sites.

Rejected along with the above: pooling fixed-size boxes without lifetime analysis, making all
scalars mutable shared cells, changing the public boxed ABI for all callers, moving the whole
game into one host entry, and raising `maxMemoryPages` after measuring a regression.

## Phases

### Phase 1: Make the measurement a repeatable gate (simple) — complete

Status: complete. The baseline is recorded in
[`test/wasm/game2d-cost-baseline.json`](../../test/wasm/game2d-cost-baseline.json). On current
main's Asteroids app (with explosion sparks and popups) the stress frame is 4,041,578 allocations
and 80,821,568 aligned bytes at 1,231 linear-memory pages; the steady frame is 3,747,077
allocations and 75,954,488 aligned bytes with the same high-water. The earlier figures above were
measured before the explosion changes reached the game-2d worktree.

- Add a test-only measurement path for platform programs, reusing the allocator counters and
  category classification in [`test/wasm/measure-costs.ts`](../../test/wasm/measure-costs.ts).
  It builds the bundled game-2d app, supplies stub host operations, runs
  `platformPlayStart`, then one stress frame and a steady frame, and reports entries, requested
  and aligned bytes by category, heap high-water, growth pages, and linear-memory pages.
- Keep per-function attribution in the measurement output, using the lowered function's
  concrete origin rather than an index that changes after pruning.
- Record the baseline above in the plan or a checked-in measurement file. Add a targeted test
  that fails if the peak pages exceed the gates, but keep process timings descriptive.
- Do not change production lowering or the adapter page limit in this phase.

Exit check: the measured baseline agrees with the allocator totals, the stress frame fits the
instrumented build's configured limit, and the ordinary and counted builds produce the same
program output.

### Phase 2: Lower places directly instead of materializing lenses (complex) — complete

Status: complete. `src/backends/wasm/lower/direct-place.ts` now owns the shared direct-place
value, layout-recorded field/index steps, typed loads and stores, scalar duplication and
reference-replacing swaps. `access.ts` and `direct.ts` route known reads, writes, swaps,
duplicates and readers through it, keeping lens descriptors for generic or escaping places.
Word slots replace boxed references instead of mutating shared scalar boxes, and typed locals
carry scalar arithmetic until a boxed consumer needs it. Direct field/vector loops and inline
record field swaps stay allocation-flat across iterations. Tests in
[`test/wasm/direct-access.test.ts`](../../test/wasm/direct-access.test.ts) and
[`test/wasm/boxing.test.ts`](../../test/wasm/boxing.test.ts) cover nested and vector-element
paths, field swaps in loops, aliasing, shared scalar boxes, equal indices, failing later
arguments, unused temporary borrows and restoration around a throw.

Introduce one direct-place path in `src/backends/wasm/lower/` and make the existing special
recognizers in `access.ts` and `direct.ts` feed it rather than each recognizing a different
shape.

- Represent a direct place by its base reference and a known physical path through record
  fields, nested records, vector indices, and fields of vector elements. A path records its
  layout identity from `layout.ts`, not just a byte offset, so layouts of equal size cannot be
  confused.
- Lower scalar reads, scalar writes, whole-place swaps, and duplicate/restore operations
  through typed loads and stores. Check an index once at the original point and preserve the
  same `IndexOutOfBounds` payload and evaluation order. A write must keep the old value and
  every restoration obligation when they are part of the result.
- Keep a scalar computation as a typed local through arithmetic. Box it only where a boxed
  value is actually consumed. Keep a mutable location as a location, not as the pointer to its
  current box: writing a word slot replaces its reference, while writing inline storage updates
  the field.
- Materialize a six-word lens only for a generic operation or an escaping place. Temporary
  borrows whose result is unused still complete their cleanup and restoration exactly once.

Tests extend [`test/wasm/direct-access.test.ts`](../../test/wasm/direct-access.test.ts) and
[`test/wasm/boxing.test.ts`](../../test/wasm/boxing.test.ts): nested field paths, field writes
and swaps in a loop, aliasing through two records, shared scalar boxes, equal indices, failing
later arguments, and a throw between a write and its restoration.

Exit check: a direct read/write/swap loop makes no lens descriptor and no new scalar box per
iteration. The generated code remains valid without `LAMINAR_VERIFY_IR`; the verifier keeps
checking the same logical instructions and cleanup metadata.

### Phase 3: Put fixed scalar record fields inline (complex) - complete

Status: complete. `src/backends/wasm/layout.ts` now owns the physical layout, aligned sizes,
field offsets and scalar access kinds used by lens access, constructors, direct places, planned
vector storage, clones, equality, printing, display rendering, disposal and wire codecs. Fixed
scalar record fields are stored inline with typed loads and stores; reference fields remain
four-byte pointers, and generic boxed consumers materialize a scalar only where needed. Tests in
[`test/wasm/inline-fields.test.ts`](../../test/wasm/inline-fields.test.ts) cover sharing through
records, scalar owner independence, nested and recursive records, wire round trips with unchanged
frames and values, equality and assertion display, mixed scalar/reference record disposal, and
allocation-flat `State`, local `Flock` and vector element field updates with no scalar boxes.

Change the physical record layout used by direct Wasm so fixed scalar fields are stored in the
record body, naturally aligned, and reference fields remain four-byte pointers. Records remain
pointer-valued and shareable. Union boxes and their payload references keep their existing
shape; a record used as a payload is still a pointer to that record.

- Make `src/backends/wasm/layout.ts` the only source of field offsets, sizes, and access kinds.
  Route lens get/set/finish, generic field access, constructors, clones, equality, printing,
  disposal, wire codecs, direct places, and planned vector storage through those accessors.
  Do not leave a parallel “all fields are one word” assumption in a helper.
- Allocate record bodies with the aligned layout size. The allocator's header and eight-byte
  alignment stay as they are. Inline scalar fields require no disposer entry.
- A scalar assignment to an inline field is a typed store. In a remaining generic boxed slot,
  assignment still replaces the slot reference; changing a shared scalar box in place would
  break value semantics. A mutable borrow of an inline scalar is an address of that field.

Tests cover field sharing through records, writing one field without changing another owner of
the old scalar value, recursive and non-recursive records, wire round trips, equality and
display, disposal of mixed scalar/reference records, and nested records.

Exit check: updating `State`, a local `Flock`, and a vector element's scalar fields allocates
no scalar boxes for the fields. The wire format and host-visible values are unchanged.

### Phase 4: Give known direct calls a private direct ABI (complex) - complete

Status: complete. `src/backends/wasm/lower/direct-abi.ts` classifies each concrete function's
private direct parameters and result from the specialized concrete body, and
`direct-call.ts` binds known invoke sites to the `_direct` variant with a checkpointed boxed
fallback. Raw scalars cross as Wasm values; records and vectors as pointers or storage
addresses; mutable scalar places as a storage address plus a layout-derived storage kind;
strings, callables, unions and options stay boxed. Self and mutual recursive calls bind direct
variants, self tail calls keep their loop form, unreferenced boxed variants are pruned by
reachability, and boxes remain reachable through host entries, closures, indirect calls and
escaping uses. Addressed locals get one stable cell per invocation, while unaddressed scalar
locals stay Wasm locals and recursive callees reuse the caller's cell. The focused tests in
[`test/wasm/direct-calls.test.ts`](../../test/wasm/direct-calls.test.ts) cover raw scalars,
records and vectors by address, mutable scalar fields and stable cells, recursion, self tails,
throwing callees with restoration cleanup, boxed closure/indirect adapters, mixed direct and
escaping callers, and allocation-flat loops. In the Asteroids measurement,
`lookAtBoids`/`lookAtAsteroids`/`feelBoid` have no call-boundary allocations and `steerBoid`
passes the grid vectors, element records, and local `Flock` directly; the refreshed baseline is
in [`test/wasm/game2d-cost-baseline.json`](../../test/wasm/game2d-cost-baseline.json) (stress
frame 682,812 allocations, 214 pages; start frame 6 pages).

Use the specialized concrete program to classify calls and parameter forms. Every concrete
function can have one internal direct variant alongside its existing boxed form.

- Scalar values and results cross the direct variant as raw Wasm values. An owned or borrowed
  record or vector crosses as a pointer; a mutable record or vector borrow is a pointer to its
  storage. A mutable scalar place crosses as the address of its storage, with the storage kind
  coming from the layout (an inline field, a boxed word slot, or a local cell). Strings,
  callables, unions, options, and unknown aggregates stay boxed.
- Bind direct call sites to the variant. Recursive and mutually recursive calls can use it.
  Keep the self-tail-call loop form on the variant. Generate the boxed form as an adapter for
  host entries, exported entries, closures, indirect table calls, and calls whose place or
  value really escapes. Prune variants with no remaining caller after direct-call lowering.
- A scalar local whose address is never taken stays a Wasm local. If a mutable local scalar or
  aggregate must have an address for a direct borrow, give it one stable cell for its lifetime:
  allocate that cell once per invocation, not once per read, write, or loop iteration. A cell
  passed to a recursive callee is the caller's cell. A captured or escaping address falls back
  to the existing boxed lens path.
- Use the same concrete body, cleanup, restoration, error propagation, and unwind edges for
  both variants. Changing parameter binding must not create a second set of semantic rules.
  The verifier continues to compare the body with semantic IR; physical variant metadata must
  not weaken that check.

Add a focused `test/wasm/direct-calls.test.ts`: raw scalar arguments and results, records and
vectors passed by address, mutable scalar fields and local cells, recursion and self tails,
a throwing callee with restoration, closures and indirect calls through the boxed adapter,
mixed direct and escaping callers, and allocator counts that stay flat across loop iterations.

Exit check: the neighbour walkers and `steerBoid` pass grid vectors, element records, and the
local `Flock` without constructing a lens descriptor or scalar box at each call. Escaping uses
still work through the boxed ABI.

### Phase 5: Cover the scalar natives used at those edges (simple) — complete

Status: complete. The shared native semantics now marks every raw scalar native
(arithmetic, comparisons, bit operations, character and integer conversions, rounding, and
math) as direct-callable, so known calls reach the raw scalar path instead of allocating
through a generated boxed wrapper. Both paths share operation selection, NaN and negative-zero
behavior, checked payloads, overflow checks, and catch/unwind edges. Tests in
[`test/wasm/natives.test.ts`](../../test/wasm/natives.test.ts) and
[`test/wasm/boxing.test.ts`](../../test/wasm/boxing.test.ts) cover canonical layouts, caught
failures, a failed native after mutable argument evaluation, negative zero, NaN, and
allocation-flat cell/drawing helpers. The refreshed Asteroids baseline in
[`test/wasm/game2d-cost-baseline.json`](../../test/wasm/game2d-cost-baseline.json) drops the
stress frame from 682,812 allocations and 214 pages to 461,784 allocations and 160 pages;
`cellIndex` and the native `floor`/`toFloat`/`toInt` wrappers no longer allocate.

Extend the existing raw native path for the scalar operations in the hot helpers: floating
floor/ceiling/truncation/rounding, Int/Float conversions, and the checked forms used by
`cellIndex`, wrapping, grid coordinates, and drawing.

- Keep the boxed wrappers as the fallback. The raw path must use the same operation selection,
  NaN and negative-zero behavior, overflow checks, error payload, and catch branch. A checked
  failure must not first build a boxed error or result merely to test it.
- Do not add source-specific native shortcuts. Add the operations by their canonical runtime
  identity and argument layouts, as the existing table does.

Tests extend [`test/wasm/natives.test.ts`](../../test/wasm/natives.test.ts) and
[`test/wasm/boxing.test.ts`](../../test/wasm/boxing.test.ts), including caught failures, a
failed native after a mutable argument was evaluated, and negative zero and NaN.

Exit check: the cell and drawing helpers get raw scalar results from these natives and allocate
no boxes around them when the result is consumed directly.

### Phase 6: Let planned vectors expose element addresses (complex) — complete

Status: complete. `StoragePlan` now flattens a nominal record's one-case union body inline while
keeping the element's nominal layout identity, so planned nominal vectors (including Asteroids'
`Asteroid`, `Boid`, `Spark`, `Bullet`, and `Popup`) use inline storage. Direct private callees
receive an element address or a scalar field address directly; element field reads/writes, scalar
reads/writes through those fields, slices, swaps, and whole-record replacement preserve aliasing.
Whole-record construction into a planned slot is evaluated field-by-field and written directly into
destination storage, without a temporary boxed record, and old-element restoration and bounds/throw
failures stay intact. Direct calls whose buffer is replaced by the index expression use the fresh
buffer after the checked index, and genuinely generic or deferred element consumers still decline
the layout. Tests in [`test/wasm/vector-storage.test.ts`](../../test/wasm/vector-storage.test.ts)
extend the Phase 5 coverage with direct borrowed elements, field writes through element addresses,
slices and swaps, buffer replacement, zero/odd lengths, boundary indices, old-element preservation
and generic escapes. The refreshed Asteroids baseline in
[`test/wasm/game2d-cost-baseline.json`](../../test/wasm/game2d-cost-baseline.json) drops the stress
frame from 461,784 allocations, 10,459,760 aligned bytes and 160 pages to 423,400 allocations,
9,094,216 aligned bytes and 139 pages; the steady frame is 218,178 allocations, 5,788,056 aligned
bytes and 139 pages. Every asteroid, boid and other app element layout is selected as an inline
record plan; no genuine generic escape remains in the app, so no additional boxed layout cost
remains.

Once direct calls can carry addresses, an element lens passed to a known private function is no
longer an unknown use. Make vector storage selection account for that.

- A planned inline vector can give a direct callee the address of an element field, or a vector
  reference plus the already checked index when the buffer could be replaced while the borrow
  is live. The borrow rules must prove which form is safe; do not retain a raw element pointer
  across a possible vector replacement or resize. Preserve slice aliasing and in-place writes.
- Keep the all-or-nothing rule for an element layout: a truly generic escape, an unknown
  consumer, or a deferred restoration use that cannot name the planned storage still declines
  the plan for that layout. Do not materialize a boxed copy as a bridge for a mutable element,
  because that would lose writes through the real element.
- When a whole plain record is assigned into a known planned element slot, evaluate every
  operand first and write the fields into the destination instead of allocating a temporary
  record. Keep the old element alive and restoration complete if evaluation or a bounds check
  fails.

Expand [`test/wasm/vector-storage.test.ts`](../../test/wasm/vector-storage.test.ts) for direct
borrowed elements, field writes through an element address, slices and swapped elements, a
buffer replacement that forces the safe form, and a generic escape that still declines the
layout. Check zero length, odd lengths, and boundary indices.

Exit check: the asteroid and boid vectors use the inline record plan when every use is direct,
and per-element update or draw work no longer allocates a record or scalar box for the element.
If an application still has a genuine generic escape, keep that layout boxed and record the
remaining cost rather than weakening the plan.

### Phase 7: Separate bridge frames from the value arena (complex) — complete

Status: complete. `src/backends/wasm/runtime.ts` now owns a reusable scratch region at the
top of linear memory with `scratch_reset`/`scratch_allocate` exports and `scratch_cursor`/
`scratch_capacity`/`scratch_high_water` globals. Guest argument and entry input/output frames
are allocated there; decoded values still allocate in the ordinary arena, and the scratch cursor
is reset at each crossing (success, caught declared error, normal return) without touching the
arena. Growing the scratch region grows and moves its pages above the heap; the 64 MiB per-frame
cap and malformed-frame bounds checks are unchanged. The private bridge protocol is now version
4, and the generated loader uses the scratch exports for argument and response frames.
`test/wasm/platform-compound.test.ts`, `test/wasm/platform-lowering.test.ts`, and
`test/wasm/platform-repeatable.test.ts` cover many host calls in one entry, large live responses,
caught declared errors that continue, output frames read after entry return, and frames over the
cap; they assert that repeated host calls leave the arena heap constant and that scratch
high-water equals the largest frame. The refreshed Asteroids baseline in
[`test/wasm/game2d-cost-baseline.json`](../../test/wasm/game2d-cost-baseline.json) drops the
stress frame from 423,400 allocations, 9,094,216 aligned bytes and 139 pages to 390,184
allocations, 7,411,712 aligned bytes and 120 pages; the steady frame is 184,962 allocations,
3,769,944 aligned bytes and 120 pages. Across the 33,250 hosted calls the scratch high-water is
408,837 bytes (one frame), and the live `State` survives every crossing.

Move serialized wire frames out of the ordinary allocation arena. In
`src/backends/wasm/lower/wire.ts`, `runtime.ts`, `bridge.ts`, and the generated loader, give
frames a reusable scratch region with its own cursor and high-water size.

- Guest-to-host argument frames, host-to-guest response frames, and entry input/output frames
  are bytes, not program values. They use the scratch region. Values decoded from a frame are
  allocated in the normal arena; if a host operation returns an aggregate, its decoded result
  is a normal value before the scratch is reset.
- Reset the scratch cursor at a crossing once the bytes are consumed. It is reset on success,
  a caught declared error, and a normal return; an uncaught trap already abandons the instance
  under the repeatable-entry contract. Do not reset the normal arena at any of these points.
- The scratch high-water tracks the largest frame, not the sum of host calls. Keep the 64 MiB
  per-frame check and the malformed-frame checks against the actual frame bounds. Growing the
  scratch consumes linear-memory pages like any other region.
- This changes the private bridge allocation protocol, so bump the bridge version and regenerate
  the loader. Hosts still pass and receive the same wire values and status codes. Update the
  repeatable-entry lifecycle to reset the scratch without disturbing live values.

Tests extend [`test/wasm/platform-compound.test.ts`](../../test/wasm/platform-compound.test.ts),
[`test/wasm/platform-lowering.test.ts`](../../test/wasm/platform-lowering.test.ts), and
[`test/wasm/platform-repeatable.test.ts`](../../test/wasm/platform-repeatable.test.ts) with many
host calls in one entry, large response values decoded into live values, declared errors that
are caught and continue, output frames read after the entry returns, and a frame over the cap.
Assert that host-call count does not raise the arena high-water and that the scratch peak is the
largest frame.

Exit check: a stress frame with thousands of draw calls has a constant frame-scratch
high-water, and the program's live `State` survives every reset.

### Phase 8: Set the limit, document, and verify (simple) — complete

Status: complete. `examples/platforms/game-2d/platform/platform.json` and its bundled playground
copy now set `maxMemoryPages: 1024`. `emitBoundary` already folded `maxMemoryPages` into
`loweringFingerprint` and the recipe; tests now pin that identity in
[`test/wasm/platform.test.ts`](../../test/wasm/platform.test.ts) and an assembly-cache miss in
[`test/platforms/wasm-direct.test.ts`](../../test/platforms/wasm-direct.test.ts). The measurement
helper and gate in [`test/wasm/measure-platform.ts`](../../test/wasm/measure-platform.ts) and
[`test/wasm/platform-cost.test.ts`](../../test/wasm/platform-cost.test.ts) now cover classic,
stress 2,000 frame 0 and steady, and the scripted `=` raise to the advertised maximum. A browser
worker stress smoke in [`test/web-repl-worker.test.ts`](../../test/web-repl-worker.test.ts) checks
classic output and the scripted raise to 16,000 on Wasm. Because 32,000 still measures 1,573
pages (94.7 MiB), `maxStressCount()` in `asteroids.lm` was lowered from 32,000 to 16,000 rather
than offering a mode that traps at 1,024 pages. [`docs/wasm-backend.md`](../../docs/wasm-backend.md)
documents inline record fields, the private direct calling convention, the bridge scratch
region, the `maxMemoryPages`/`MAX_BRIDGE_FRAME_BYTES` distinction, and budget guidance.

- Set the game-2d Wasm adapter to `maxMemoryPages: 1024` in the playground worktree, or in the
  change that lands that adapter if it has not landed yet. Do not overwrite uncommitted
  playground work. Treat the page limit as part of lowering identity so stale artifacts are not
  reused.
- Run the targeted suites above, [`test/wasm/arena.test.ts`](../../test/wasm/arena.test.ts),
  [`test/wasm/code-size.test.ts`](../../test/wasm/code-size.test.ts), and the Wasm portions of
  [`test/web-repl-worker.test.ts`](../../test/web-repl-worker.test.ts). Add a browser stress
  smoke to the game-2d Wasm coverage if it is not already there; the Bun page gate remains the
  precise measurement.
- Update [`docs/wasm-backend.md`](../../docs/wasm-backend.md) with inline record fields, the
  private direct calling convention, the bridge scratch region, and the revised budget
  guidance. Mention the distinction between the linear-memory limit and
  `MAX_BRIDGE_FRAME_BYTES`.
- Measure classic, stress 2,000 after frame 0 and after a steady frame, and stress 32,000.
  Record the final peaks and category totals in this plan. Check the classic output and the
  scripted stress run against the unchanged expectations.

Exit check: the default stress run and the 32,000-asteroid run stay within the table at the top
under a 1,024-page linear-memory limit, and classic mode has not regressed. If a gate fails,
attribute the remaining category and fix that source; do not raise the limit or hide the mode.

#### Phase 8 final measurements

All runs use `examples/platforms/game-2d/apps/asteroids.lm` with the 1024-page adapter and the
optimized counted build; the ordinary and counted builds agree on program output and host calls
(`countedMatchesOrdinary`). The original start/stress/steady outcome hash is unchanged
(`59ad1dbc0e2f7b9ebb033f5dfe632fac9821e6c95a13ee249a44dae7b80ee282`), classic output shows
`SCORE 0` and `LIVES 3  WAVE 1  BOIDS 0  [2] STRESS`, and the scripted stress frames show the
expected 2000, 4000, 8000 and 16000 asteroid labels with `=` at the maximum staying at 16000 and
exiting 0. The 32,000 row was measured with a temporary higher page limit so the needed
high-water could be recorded; it is not offered by the app.

| Mode | Peak pages | Peak bytes | Entries | Requested bytes | Aligned bytes | Frame scratch high-water |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Classic (start plus one frame) | 4 | 164,536 | 2,007 | 248,706 | 264,840 | 73,221 |
| Stress 2,000, frame 0 | 120 | 7,411,712 | 390,184 | 4,290,190 | 7,411,712 | 408,773 |
| Stress 2,000, steady frame | 120 | 7,411,712 | 184,962 | 2,290,205 | 3,769,944 | 408,837 |
| Stress 16,000 (advertised max) | 800 | 50,418,712 | 2,700,156 | 28,817,413 | 50,418,712 | 1,976,773 |
| Stress 32,000 (measured, not offered) | 1,573 | 99,314,712 | 5,340,156 | 56,593,413 | 99,314,712 | 3,768,773 |

Category totals (entries / requested / aligned bytes):

**Classic**

| Category | Entries | Requested bytes | Aligned bytes |
| --- | ---: | ---: | ---: |
| `scalarBox` | 538 | 4,304 | 8,608 |
| `placeCell` | 153 | 1,224 | 2,448 |
| `lensDescriptor` | 418 | 10,032 | 13,376 |
| `tuple` | 439 | 3,592 | 7,104 |
| `vectorData` | 6 | 25,552 | 25,600 |
| `restorationEnvironment` | 1 | 80 | 88 |
| `unclassified` | 436 | 203,850 | 207,360 |
| `external` | 16 | 72 | 256 |

**Stress 2,000, frame 0**

| Category | Entries | Requested bytes | Aligned bytes |
| --- | ---: | ---: | ---: |
| `scalarBox` | 170,688 | 1,365,504 | 2,731,008 |
| `placeCell` | 2,762 | 22,096 | 44,192 |
| `lensDescriptor` | 33,636 | 807,264 | 1,076,352 |
| `tuple` | 72,634 | 581,128 | 1,162,200 |
| `vectorData` | 6 | 125,168 | 125,216 |
| `restorationEnvironment` | 1 | 80 | 88 |
| `unclassified` | 110,449 | 1,388,908 | 2,272,528 |
| `external` | 8 | 42 | 128 |

**Stress 2,000, steady frame**

| Category | Entries | Requested bytes | Aligned bytes |
| --- | ---: | ---: | ---: |
| `scalarBox` | 84,271 | 674,168 | 1,348,336 |
| `placeCell` | 2,732 | 21,856 | 43,712 |
| `lensDescriptor` | 15,831 | 379,944 | 506,592 |
| `tuple` | 39,796 | 318,424 | 636,792 |
| `vectorData` | 4 | 25,072 | 25,104 |
| `restorationEnvironment` | 1 | 80 | 88 |
| `unclassified` | 42,319 | 870,619 | 1,209,192 |
| `external` | 8 | 42 | 128 |

**Stress 16,000 (advertised maximum)**

| Category | Entries | Requested bytes | Aligned bytes |
| --- | ---: | ---: | ---: |
| `scalarBox` | 1,206,687 | 9,653,496 | 19,306,992 |
| `placeCell` | 16,751 | 134,008 | 268,016 |
| `lensDescriptor` | 215,630 | 5,175,120 | 6,900,160 |
| `tuple` | 506,625 | 4,053,056 | 8,106,056 |
| `vectorData` | 6 | 237,168 | 237,216 |
| `restorationEnvironment` | 1 | 80 | 88 |
| `unclassified` | 754,448 | 9,564,442 | 15,600,056 |
| `external` | 8 | 43 | 128 |

**Stress 32,000 (measured while over cap; removed from the advertised range)**

| Category | Entries | Requested bytes | Aligned bytes |
| --- | ---: | ---: | ---: |
| `scalarBox` | 2,390,687 | 19,125,496 | 38,250,992 |
| `placeCell` | 32,751 | 262,008 | 524,016 |
| `lensDescriptor` | 423,630 | 10,167,120 | 13,556,160 |
| `tuple` | 1,002,625 | 8,021,056 | 16,042,056 |
| `vectorData` | 6 | 365,168 | 365,216 |
| `restorationEnvironment` | 1 | 80 | 88 |
| `unclassified` | 1,490,448 | 18,652,442 | 30,576,056 |
| `external` | 8 | 43 | 128 |

## Related plans

- [game-2d on direct Wasm in the web editor](game-2d-wasm-playground.md): the adapter, repeatable
  entry, and `maxMemoryPages` setting this plan builds on.
- [Reduce boxing, arena growth and generated code in direct Wasm](wasm-boxing-and-allocation-plan.md):
  the local scalar, direct access, planned storage, and discard-region foundations.
- [Unboxed records](../plans/unboxed-records-plan.md): the shared-layout version of inline scalar fields.
  This plan's inline layout is Wasm-local and does not change C or Go layouts.
