# Language and compiler suggestions from the algorithm benchmarks

Status: proposed. These recommendations follow the initial
[algorithm benchmark delivery](algorithms-and-data-structures-benchmark-plan.md).
They are separate implementation tasks, not changes already made to the compiler.

Follow-up measurements for the implemented items are in the
[implemented-suggestions results](../../bench/algorithms/suggestion-results/README.md).

Prioritize unsigned word operations and packed bytes for expressiveness, and
cleanup placement for lowering. Borrowing improvements address demonstrated source
friction. More aggressive specialization and inlining need additional evidence.

## Evidence and limits

The [capability audit](../../bench/algorithms/FRICTION.md),
[findings](../../bench/algorithms/FINDINGS.md), and
[recorded evidence](../../bench/algorithms/final-evidence.json) distinguish three
kinds of result:

- Missing word/bit and binary-buffer facilities prevent ordinary implementations
  of several planned workloads.
- Indexed assignment and borrow scopes require concrete source workarounds.
- Explicit batch scopes substantially reduced generated C peak RSS. The remaining
  execution gaps have not been attributed to particular lowering mechanisms.

The measurements come from one uncontrolled machine. Process timings include
startup, parsing, construction, validation and cleanup. The Go CPU profiles are
short, and emitted C scaffolding can disappear under downstream optimization.
No compiler correctness defect was confirmed by this delivery.

## Language and library recommendations

### 1. Unsigned words and bit operations

**Implemented** ([semantics](../done/compiler.md#unsigned-words), `test/word-types.test.ts`). The matched
CRC-32 and FNV-1a-32 matched benchmarks are now in `bench/algorithms`; SHA-256 throughput is still unmeasured.

Start with unsigned 8-, 32- and 64-bit types; `U8`, `U32` and `U64` are provisional
names. Provide AND, OR, XOR, complement, shifts, rotates, unsigned comparisons and
explicit conversions. The source spelling can be decided independently of the
semantics.

Specify wrapping arithmetic, shift-count behavior, narrowing and widening,
signed/unsigned conversion, and literal range/precision. Keep full-width literals
exact through parsing and checking. Implement equivalent reference, C and Go
behavior, with no reliance on undefined signed C arithmetic or invalid shifts.

This unlocks ordinary CRC-32, FNV-1a, SHA-256 and compression components. Arithmetic
emulation of missing bit operations should remain a separately labelled experiment.

Acceptance evidence:

- Cross-backend tests at zero, maximum values, high-bit boundaries, overflow,
  conversion boundaries and shift counts at and beyond the word width.
- Independently checked full-width literal cases, beyond the current small fixture
  model's JavaScript-number range.
- Known-answer tests for representative hashes, followed by matched benchmarks.

### 2. Packed byte buffers, binary I/O and borrowed views

**Implemented** ([semantics](../done/compiler.md#byte-buffers-and-views), `test/byte-buffers.test.ts`):
`Vector(U8)` is packed, with `readBytes`, `writeBytes` and `slice` views. Replacing a view itself is
caught at run time, not by the checker. Not yet done: byte-key maps, the next compression
milestone, and copy-eliminating practical benchmark comparisons. Representation-matched packed Adler/stored-zlib and a borrowed-view Adler variant are now in `bench/algorithms`.

Provide packed byte storage, binary reads/writes and slices that borrow existing
storage. Prefer expressing byte buffers through the vector system if its layout
can support them. Endian loads and stores can initially be library functions.

Define slice bounds, owner lifetime, mutation permissions and invalidation under
growth. A borrowed view must not silently copy a buffer. Keep text decoding
separate from byte input.

The current matched Adler-32 and stored-zlib implementations use eight-byte
integer slots for byte values on every path. Packed storage enables realistic
binary workloads and byte-key maps without that representation cost.

Acceptance evidence: packed element layout on both native targets; binary round
trips containing zero and high bytes; empty/end-boundary slices; rejection of
invalidated views; and separate representation-matched and practical comparisons.

### 3. Read-before-write indexed assignment

**Implemented** ([semantics](../done/compiler.md#assigning-from-the-vector-being-assigned-to),
`test/indexed-assignment.test.ts`), for values that read the destination's vector only through
`dup(~place)` and `Vector.size(~place)`. The original benchmark sources keep their explicit temporaries; `heap-indexed` measures the direct-assignment form alongside them.

Allow an ordinary same-vector assignment such as:

```lm
buf[i] := dup(~buf[j])
```

The heap currently needs an explicit temporary because this form gets
`alias-conflict`. Consider reserving the destination, completing the RHS read,
then activating the exclusive write. A completed read need not require proving
that `i` and `j` differ.

Define evaluation order and evaluate destination/index expressions once. Do not
keep an element pointer across an RHS operation that can resize, replace or move
the owner. Initially accept only cases whose owner identity and storage stability
are established; broader cases can retain the existing diagnostic.

Test equal and distinct indices, RHS traps, effectful indices and attempted owner
replacement. Preserve the explicit-temporary form as an equivalent implementation.
This is a source ergonomics improvement; a runtime benefit is not established.

### 4. Borrow lifetimes ending at last use

Where safe, end field/index aliases after their last use rather than requiring the
end of their lexical block. The queue needed a separate `full(~q)` helper so that
field aliases ended before `grow(~q)` borrowed the whole owner.

Account for aliases captured by closures, returned lenses, restoration obligations
and exceptional paths. Last textual use alone is insufficient. Retain explicit
scopes as a predictable fallback, with diagnostics identifying the alias or
restoration obligation that keeps a borrow active.

Acceptance evidence: the ordinary queue form checks without its extra helper;
escaping or subsequently used aliases remain rejected; restoration and mutation
sequencing agree across reference/C/Go.

### 5. Small container operations before more ownership syntax

**Implemented** ([semantics](../done/compiler.md#moving-elements-without-copying),
`test/container-operations.test.ts`). `swapElements` is a new import. Replacement needed
nothing new, since an assignment already returns the value it replaces. The `heap-swap` benchmark compares it with the original scalar exchange helper. It is not named `swap`
or `replace`, which a program's own functions could then not use.

Add or establish reusable `swap` and `replace` operations, including returning the
previous owned value from replacement. Use these to test moving elements out of
containers without deep duplication before introducing new ownership syntax.

Keep copying explicit for aggregates. Convenience for scalar reads should not
silently turn into buffer copies for generic element types. Validate the APIs
with owned aggregate elements as well as the current integer workloads.

## Compiler and lowering recommendations

### 1. Earlier cleanup where semantics permit it

Move cleanup to the last required use, including before recursive calls when the
callee cannot reach the value. Prefer implementing the analysis in shared lowering
so target behavior follows the same ownership decisions.

The original sort batch owned its intermediate output and scratch across the
recursive call. Explicitly scoping each worker result reduced generated C RSS for
10,000 sorts of 512 records from 223,051,776 bytes to 2,916,352 bytes: approximately
213 MiB to 2.8 MiB. This confirms a useful source-lifetime improvement, not a
compiler defect or a guarantee of the same benefit on Go.

Establish which cleanup timing is observable before changing it. Respect borrowed
arguments, aliases, captures, restoration and error/unwind ordering. Start with
provably dead owned buffers whose cleanup can move safely; preserve required
cleanup order elsewhere.

Validation should include an unchanged-source before/after comparison, semantic
sequencing tests and a small deterministic peak-live-resource regression using
shared instrumentation. RSS remains supporting evidence, not an allocation counter.

### 2. Explicit lowering of eligible self-tail calls to loops

**Implemented** for C and Go ([semantics](../done/compiler.md#self-tail-calls),
`test/tail-calls.test.ts`), ahead of suggestion 1. Cleanup is not moved, so a call that still
has a drop after it, in C, is not eligible. The pass is shared between the targets and works
on each lowered function.

After cleanup placement, identify self-tail calls with no remaining restoration or
other required continuation and lower them to loops. Evaluate next arguments
before replacing current parameters, and dispose of replaced owned values exactly
once. Do not depend on C tail-call optimization or Go stack growth for this case.

Test large iteration counts, argument permutations, owned arguments and error
paths. Confirm bounded stack use on both native targets and equivalent reference
results. Calls with required post-call work must remain ineligible. This is a
proposed robustness improvement; the current benchmarks do not establish its
individual contribution to execution time.

### 3. Investigate projection reads separately from writable lenses

A read of a tuple or record field should ideally lower to a projected load without
materializing an unnecessary writable restoration path. Preserve such a distinction
in IR if profiling shows it is being lost. Elide restoration only when it cannot
change observable state or discharge a required obligation.

This is an investigation target. The emitted sort code contains scattered tuple
lens materialization, but the downstream C compiler already removes the `key`
call. Generated source size alone does not demonstrate executed overhead.

Before changing lowering, compare direct ordering, generic comparators and supported
capture forms; inspect optimized assembly and longer C/Go profiles. Any optimization
needs semantic regressions for computed lenses and restoration, plus resource or
execution evidence showing that the suspected work survives downstream compilation.

## Measurement prerequisites and implementation order

Add a monotonic host clock so experiments can report kernel boundaries alongside
process time. Coordinate allocation/free, requested/peak-live-byte, retain/release
and copied-byte counters with the shared cost-measurement work described in the
benchmark plan. Avoid a second incompatible counter scheme. Use equivalent Go
allocation/GC measurements, and keep instrumented runs separate from timing runs.
The existing C live-context leak guard does not measure allocation volume.

Recommended sequence:

1. Specify and implement unsigned word semantics with cross-backend tests. Add
   representative hash correctness cases as the first consumer.
2. Establish shared resource measurements and cleanup-timing rules, then implement
   conservative earlier cleanup and eligible self-tail-call lowering.
3. Add packed bytes, binary I/O and borrowed views; revisit byte-key maps and the
   next independently validated compression milestone.
4. Improve indexed assignment and borrow lifetimes in separate scoped changes,
   with the heap and queue examples as acceptance cases.
5. Investigate projection/lens costs using better timing boundaries, comparator
   variants and longer profiles before selecting a lowering optimization.

Keep compiler revisions separate from algorithm/source tuning, retain effective
settings and raw artifacts, and rerun affected four-way comparisons after changes.
Do not install timing thresholds from these initial measurements.

## Changes not yet justified by the evidence

Do not prioritize blanket inlining, aggressive specialization or removal of bounds
checks from the current timing tables. Comparator/capture variants are incomplete,
profiles do not isolate those costs, and downstream optimization already eliminates
some apparent overhead. Consider each mechanism once a minimized workload and
profile demonstrate a surviving cost.
