# Plan: shared reads alias in the TypeScript backend

Status: implemented, 2026-12-09. Stage 1 (data reads), Stage 2 (closure bookkeeping),
Stage 3 (`#x` reads; the spawned-task context copy is deliberately deferred) and Stage 4
(tests, docs, measurements) are done. Details in
[Implementation](#implementation-2026-12-09) below.
Related: [TypeScript code generation plan](ts-codegen-plan.md),
[TypeScript backend](../ts-backend.md), [mut and linear ownership](../done/mut-and-linear.md),
[owned lenses](../done/owned-lenses.md), [shared storage tests](../../test/shared-storage.test.ts),
and the [snapshot writer tests](../../test/snapshot-writer-lists.test.ts).

## Goal

A shared read of a plain (immutable) value must not copy it in generated TypeScript.
`rt.copy` in emitted code should mean exactly one thing: a real deep copy that the program
asked for, or that the language's ownership rules require. Reads alias.

The immediate symptom is the reported list-size limit: the compiled TypeScript backend
deep-copies a `List` every time a function reads a plain parameter, because a shared read is
currently lowered as a copy. A cons list of about eight thousand elements then overflows the
JS stack inside `rt.copy`, and a tail-recursive loop over the list does O(n²) work.

Concretely, this program's current output:

```laminar
fn sum(xs: List(Int)): Int {
    match xs {
        [] -> 0
        [x, ...rest] -> x + sum(rest)
    }
}
sum([1, 2, 3])
```

contains `rt.copy(rt.scalarRead(xs_2))` when matching the parameter and
`rt.copy(rt.scalarRead(rest))` when passing the tail. Neither is semantically needed: the
list is plain and immutable, so both reads are aliases.

## Background: why the copy is there

Dual mode makes a plain binding shared and immutable. The language and IR already say the
read is a shared read:

- `src/frontend/desugar-plain.ts:11-15` rewrites a read of a plain binding to `dup(~x)` and
  marks it `share: true`: "a shared value is, for now, a deep copy that nothing can tell
  apart from sharing."
- `src/typed-ir/typed-ir.ts:218-220`: "`share` marks the read of a plain binding: the result
  is shared storage … instead of a fresh owned copy. **A backend may alias it; until then
  it is still a `dup`.**"
- The concrete IR preserves the distinction as `out.type.mode === 'shared'`, and a test
  asserts it survives optimization (`test/shared-storage.test.ts:50-53`).

C and Go already implement the intended behavior:

- C keeps a reference count and `shareValue` retains the existing allocation
  (`src/backends/c/lower.ts:975-1008,4925`).
- Go aliases: `copyRead(..., shared)` returns the source when `shared`
  (`src/backends/go/lower.ts:2547-2569`).
- `docs/done/mut-and-linear-plan.md` (§5b, §5c): a plain read is "the one place a backend
  may alias instead of copy"; Go aliases, C retains; "a plain `dup` still deep-copies."
- `docs/done/mut-and-linear.md:66`: "**Reads never copy**: a plain binding is readable any
  number of times because it is plain."

The TypeScript backend is the outlier. Its `copy-read` lowering
(`src/backends/ts/lower.ts:1606-1612`) checks only that the type is plain and then wraps the
read in `rt.copy`, never consulting `out.type.mode`. `rt.copy`
(`src/backends/ts/runtime.ts:180-196`) is structural and recursive:

```ts
if (value instanceof Vector) return new Vector(value.items.map(copy));
if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)]));
```

`Vector` is a flat array, so its copy depth is nesting depth. `List` is a cons chain
(`src/backends/ts/runtime.ts:994-997`), so copying it recurses once per element. Measured on
Bun, the runtime copies a 6,000-cell list and throws `RangeError: Maximum call stack size
exceeded` at 8,000. `String.charList` builds the same cons chain, which is why a long string
has the same limit (`examples/platforms/tea-ui/platform/Snapshot.lm:15-24`).

## Decisions

Confirmed in discussion with the owner on 2026-12-09:

1. **Reads alias; only real copies copy.** The TypeScript backend never inserts `rt.copy` for
   a shared read. `rt.copy` is for explicit `dup(...)` (and its `!` spelling), the implicit
   copy of a plain value into `mut` storage, the copy a branch makes when it unshares a value
   before a write, and the other copies the language defines (`send` giving the receiver a
   message it owns, `array` giving each element an independent copy, an explicit `dup` out
   of a lens focus). This matches the C and Go backends.
2. **Lens exclusivity is a language guarantee.** A lens is an exclusive focus
   (`docs/done/mut-and-linear.md:47`); there are no shared read-only borrows. A shared read
   never originates from a lens, because a plain binding cannot be lensed (`plain-lens`).
   The `rt.copy` in the opaque-incoming-lens branch (`lower.ts:1549-1563`) is an explicit
   `dup` of a lens focus and stays: a read leaves the focus in place, and the owned result
   can outlive the loan.
3. **Closure ownership is the checker's job.** The runtime must not decide whether a closure
   may be called again. A stateful closure (one that captured a `mut` place) is rejected from
   shared positions (`shared-closure`, `src/frontend/types.ts:240-241,650`); a closure the
   checker admits to a shared position has only immutable captures, so sharing it and calling
   it repeatedly is sound. The TypeScript runtime's debug-only `used` flag currently makes a
   second call trap (`affine-twice`), only because the shared read hands out a fresh clone.
   That bookkeeping must follow the type system, not force the copy.
4. **No language-visible identity.** Equality is structural, writes cannot reach shared
   memory, and natives that could keep or mutate a shared argument are already rejected or
   require owned arguments (`checkReads`, `src/runtime-imports.ts`; `dup`/`array` take owned
   inputs). Aliasing is therefore observationally equivalent to copying for shared values.
5. **JS needs no reference counts.** The runtime is GC-managed; sharing a closure or an
   aggregate adds a JS reference. C's `shareCallable`/retain machinery has no TypeScript
   counterpart, and `dispose` is already debug-only (`runtime.ts:197-210`).

## Scope

In scope:

- data shared reads: parameters, locals, plain record/list/vector/string fields, and the
  captures a closure takes of plain bindings;
- shared closures: alias in release and keep the debug checks honest;
- dependency reads (`#x`) of plain values;
- tests, docs, and the `Snapshot.lm` size note.

Deferred / out of scope:

- changing the C or Go backends;
- changing the language or checker rules;
- changing `List`/`String` representation (a list stays a cons chain; `Vector` stays a
  vector);
- a general refcounting or ownership representation in TypeScript;
- the spawned-task context copy (see Stage 3) unless the dependency model is extended in the
  same change;
- deep non-tail recursion, which still overflows by design.

## Stages

### Stage 1: data shared reads alias

**Implemented.** `src/backends/ts/lower.ts`, `case 'copy-read'`:

- If `i.out.type.tag === 'plain'` and `i.out.type.mode === 'shared'`, emit the read without
  `rt.copy`. The existing `rt.scalarRead` (fullness check, path projection, identity result)
  may remain; it does not allocate.
- Where the existing scalar-read fast path already replaces a direct, unpathed, non-cell
  place with a reference (`lower.ts:1565-1573`), the same conditions may replace a shared
  copy-read with a reference too. This is an optimization, not a requirement.
- Keep `rt.copy` when the output mode is owned: explicit `dup`/`!`, the copy into `mut`,
  and the unshare before a write.

The desugared capture of a plain binding in a closure
(`src/frontend/desugar-plain.ts:335-357`) is also a `share` read and stops copying with this
change. That is correct: the captured value is plain and immutable.

Expected effects:

- A tail-recursive loop over a list becomes O(n) and has no per-call copy stack, so the
  ~8,000-element limit disappears for flat lists. Nesting depth remains the limit for stack
  and for the transport decoder (64).
- `Snapshot.lm`'s `sizeOf`/`write`/`putChars`/`byteCount` loops stop copying their list and
  string arguments on every call.

### Stage 2: shared closures

The release lowering needs no extra call: a shared read of a function-typed value is just the
reference, like any other shared read.

The debug runtime needs to distinguish a shared closure from an affine one.

**Implemented.** The IR closure's function type carries the checker's capture kind
(`nested.type.capture`: `'state'`, `'linear'`, or absent). In debug the lowering passes a
fourth `rt.closure(factory, captures, linear, shared)` argument, with
`shared = nested.type.capture === undefined`. `closure()` and `dispose()` skip
`affine-twice` and `owned-lens-leak` for a shared closure while still counting its disposal;
the `owned-lens-copy` trap remains for linear captures. Hand-written `rt.closure` fixtures
stay affine by default, so the runtime's established contract is unchanged. Release output
does not emit the flag: the checks are off, and a shared read is already a plain reference.

Do not remove the checker's `function-copy`/`shared-closure` rules; they are the guarantee.

Verification needed in this stage: confirm that `captures.some((c) => c.lens)` is exactly the
"stateful" category in `test/stateful-closures.test.ts` and
`test/backend/shared-closure-samples.ts` (captured `mut` place). If it is not, add an explicit
affine/shared bit to the closure construction or to `rt.closure`'s arguments rather than
inferring it.

### Stage 3: dependency reads (`#x`)

`rt.need(name)` currently returns `copy(needs.get(name))` (`runtime.ts:803-806`). The
dependency design says `#x` is "a copy, or a shared read for a plain value"
(`docs/done/dependency-injection-plan.md:87,166-168`). The lowering
(`src/backends/ts/lower.ts:1425-1426`) knows the needed type, so it can pass a boolean:
`rt.need(name, shared)` aliases when `shared`, copies otherwise.

The spawned-task context (`spawnTask`, `runtime.ts:669-675`) copies every dependency into a
new `Map`. Sharing an owned dependency between tasks is unsound, so this stage should either:

- defer the task-context change and keep copying there, or
- record a shared bit per context entry (from `enterNeed`/`supply`) and alias only shared
  entries.

Prefer deferring unless a test demonstrates the cost. It is a task-ownership question, not a
read-lowering question.

### Stage 4: tests, docs and evidence

Tests (targeted runs only; do not run the full suite):

- **Lowering:** compile the `sum` example and assert the emitted code has no `rt.copy` around
  the shared reads; assert an explicit `dup(...)`/`!` still emits `rt.copy`. A small helper
  around `compileTs` makes this a unit test.
- **Large list end to end:** extend `test/snapshot-writer-lists.test.ts` (currently 2,000
  elements through compiled TypeScript, `:307-335`) to a size well above the old limit, for
  example 20,000 list elements and a 20,000-character string, under Bun and Node. Keep the
  reference-evaluator case small.
- **Shared closure:** a stateless closure and a closure capturing a plain value, each read
  twice from a plain binding and called twice, in release and debug. A stateful closure in a
  plain position still fails `shared-closure` in the checker. `dup` of a closure still obeys
  `function-copy`.
- **Copy semantics retained:** `dup` of a plain vector/list, followed by an in-place update,
  leaves the original unchanged. `send` of a plain message still gives the receiver its own
  value. `Vector.array` still copies per element.
- **Shared storage:** add a TypeScript leg to `test/shared-storage.test.ts`, or a sibling
  test, that shares a tree between two readers and shares strings/vectors, matching the
  native/Go cases. (That file builds native/Go binaries with `spawnSync`; TypeScript needs
  the `compileTs` + `buildTs` path used by `snapshot-writer-lists`.)
- **Disposal/debug counters:** check debug disposal counts and `affine-twice` expectations
  in the closure tests, updating them only where the shared model changes the diagnostic.

Docs:

- `docs/platform-author-guide.md:421-424`: remove the "passed by deep copy / five to eight
  thousand" warning and describe the remaining real limits (nesting depth, transport 1 MiB).
- `examples/platforms/tea-ui/platform/Snapshot.lm:15-24`: update the runtime-limit comment.
  Keep the "never builds a list of output bytes" rationale.
- `docs/ts-backend.md`: state that shared reads alias and that `rt.copy` is emitted for
  explicit copies only.
- This plan's log, once implemented, records the measured before/after (list size, O(n²) to
  O(n), generated-code size).

## Acceptance criteria

- Emitted TypeScript contains `rt.copy` only for explicit `dup`/`!` and the language-defined
  copies; no automatic copy for a shared read.
- A 20,000-element flat list and a 20,000-character string pass through compiled TypeScript
  under Bun and Node, through a tail-recursive function and through `Snapshot.lm`.
- C and Go behavior and all shared-storage tests are unchanged; TypeScript matches them.
- A checker-accepted shared closure is callable from two plain reads in debug and release;
  a stateful closure is still refused in a shared position.
- No new stack overflow, no change in observable results, and targeted tests pass.

## Implementation (2026-12-09)

- `src/backends/ts/lower.ts`: a shared `copy-read` skips `rt.copy`; debug closures pass the
  checker's capture kind as `rt.closure`'s fourth argument.
- `src/backends/ts/runtime.ts`: `ClosureState.shared`; shared closures skip the affine
  `used`/leak checks while disposal is still counted; `copy` preserves the flag.
- `test/ts/shared-reads.test.ts`: asserts no `rt.copy` for a shared list read, still a copy
  for `dup`, and runs a 20,000-element list under Bun and Node.
- `test/snapshot-writer-lists.test.ts`: the compiled case saves 20,000 integers and 20,000
  cases; its builders were made tail-recursive so list construction is not the limit.
- Docs updated: `docs/platform-author-guide.md`, `docs/ts-backend.md`, and the
  `Snapshot.lm` header.
- Targeted checks: `test/ts/shared-reads`, `test/ts/readability`, `test/ts/phase4`,
  `test/ts/phase6`, `test/snapshot-writer-lists`, `test/shared-storage`,
  `test/stateful-closures` pass; `oxfmt` applied. `bunx tsc --noEmit` reports only the
  pre-existing missing generated module and Buffer typing errors in platform tests.

- Stage 3: `rt.need(name, shared)` aliases when the lowering sees a plain, shared-mode output
  (`src/backends/ts/lower.ts`, `case 'need'`; `runtime.ts`, `need`), and copies otherwise.
  `spawnTask` still copies every context entry: sharing an owned dependency between tasks is
  unsound, and no test shows the cost.
- Stage 4 tests, in `test/ts/shared-reads.test.ts`: emitted code for a plain `#x` has the
  shared flag and `dup(#x)` still copies; a reference-evaluator gate (debug and release, Bun
  and Node, both Int modes) over a nested plain value read twice, shared strings/vectors,
  `dup` then in-place update, `Vector.array` element independence, closures read and called
  twice, and shared versus `dup`ed `#x`. Shared-closure and `send` coverage already existed in
  `test/backend/shared-closure-samples.ts`, `test/backend/task-samples.ts` and
  `test/stateful-closures.test.ts`, all of which pass unchanged against the TS backend. The
  checker's `shared-closure`/`function-copy` rules are untouched.
- Targeted checks after Stage 3: `test/ts/shared-reads`, `test/ts/phase4`, `test/ts/phase6`,
  `test/ts/readability`, `test/ts/library-tasks`, `test/stateful-closures`,
  `test/snapshot-writer-lists`, `test/shared-storage` pass (111 pass, 0 fail).
- Measured, tail-recursive build-then-sum of an N-element `List(Int)` through compiled
  TypeScript (end-to-end including the `tsc` batch step, so absolute times are inflated):

  | N | before | after |
  | --- | --- | --- |
  | 2,000 | 4 `rt.copy` in output, ~2.0 s | 0 `rt.copy`, ~0.2 s |
  | 5,000 | Bun ok, Node stack overflow, ~8 s | ~0.2 s on both |
  | 20,000 | stack overflow on both | correct on both, ~0.2 s |
  | 40,000 | stack overflow on both | correct on both, ~0.2 s |

  The before time grows quadratically and the after time is flat at the fixed build cost.

## Risks and open questions

- **Closure debug model.** Stage 2's recommended `rt.share` mark is slightly more machinery
  than gating on `linear`. Decide once the stateful-closure fixtures confirm the
  classification. Release behavior is the same either way.
- **`suppliedCopies` / affine DI wrappers.** They are affine by construction; sharing them
  must remain rejected by the checker. Verify the lowering never sees `share` on their type.
- **`rt.scalarRead` fullness checks.** They traverse the value iteratively and stay. A large
  shared list is checked each read; this is O(n) per read in debug, but pre-existing and not
  O(n²) across a loop unless the loop re-reads the whole list. It does not overflow the
  stack.
- **Native boundaries.** The `checkReads` rule already prevents a native with a generic
  `reads` parameter from retaining a shared argument in its result or an owned parameter.
  Concrete-type natives are trusted (`charList` copies its string). Re-verify before
  removing the copies at shared reads that feed natives.
- **Performance evidence.** The change should be measured, not assumed: generated-code size
  for the existing samples, and the list/string sizes and timings for the snapshot writer.
  Record numbers in the implementation log.

## Files expected to change

- `src/backends/ts/lower.ts` — shared-read lowering; debug share mark; `need` flag.
- `src/backends/ts/runtime.ts` — `share` (debug), closure `used`/`dispose` gating, `need`
  shared flag.
- `test/snapshot-writer-lists.test.ts` — larger compiled cases.
- `test/shared-storage.test.ts` (or a TS sibling) — TypeScript sharing leg.
- `test/stateful-closures.test.ts` — debug expectations for shared closures.
- A small lowering unit test (new file or an existing TypeScript backend test).
- `docs/platform-author-guide.md`, `docs/ts-backend.md`,
  `examples/platforms/tea-ui/platform/Snapshot.lm`.
