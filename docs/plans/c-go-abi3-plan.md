# ABI 3 for C and Go

Status: proposed. Written 2026-12-26 against `5a910b0`. It plans the C and Go parts of
[data lenses and functions across the C, Go and Wasm boundaries](../tasks/native-boundary-lending.md).

## Short answer

ABI 3 is the boundary mode where a host gets the program's own values and functions instead of converted copies. Only `ts-node` and `ts-browser` have it today.

C and Go can do the same, with **the real layouts published** so host code works on the program's own structs. The host is trusted to keep the invariants, including reference counts on C.

The main gain is that a C host can keep `State` and let `step` update it in place. The [lending task](../tasks/native-boundary-lending.md) measures 69 µs for a C entry that hands a 1,000-row value straight back (about 38 µs without a leak that is now fixed), against under 3 µs for an in-place update of a list that size.

The two hardest parts are stating the host's invariants exactly, and functions.

## Decisions

- **Settled:** hosts see the real layouts and keep reference counts themselves. Nothing is checked at run time.
- **Assumed:** every record, union, list and vector passes unchanged, as TypeScript ABI 3 does.
- **Assumed:** functions are included, in both directions, as the last code phase.

## What ABI 3 does today

- Passes compound values unchanged in both directions. It converts only when the host asks (`toHost`, `fromHost`).
- Lends storage to `mut ~T` for one call.
- Passes reusable and `once` functions, also inside data. It rejects `linear` or throwing functions, open effect rows and functions that name `!Async`.
- Generates declarations of the real layouts, and one program instance per `createProgram`.
- Trusts the host. There is no handle table and no ownership check.
- Still rejects read-only `~T` parameters, owned lenses, lens results and `Char`.

## Where C and Go stand

|  | C | Go |
| --- | --- | --- |
| Compound values | Copied both ways (ABI 1 and 2) | Copied both ways |
| ABI 3 | Rejected | Rejected |
| `mut ~T` on data | Rejected | Rejected |
| `mut ~Resource` | Works | Rejected |
| Functions | Rejected | Rejected |
| Tuples and `Option` | Rejected | Rejected |
| Repeated entries on one instance | Yes | Yes, since phase 1 |
| Memory | Reference counts, per-instance pool with no lock | Garbage collected |
| Layouts visible to the host | No, only separate copy types | No, fields are unexported |

## Design

### C

One generated header declares the types, and both `program.c` and the host compile against it. Names below are illustrative.

```c
#include "bindings.h"

lm_State state;                                /* the program's own struct */
platform_start(instance, &started);            /* returned unconverted */
state = started.as.ok.value;
platform_step(instance, &state, &input, &out); /* mut ~State: updated in place */

lm_begin(instance);                            /* whose memory this is */
lm_State_drop(state);                          /* end the host's hold */
lm_end(instance);
```

- **Reads:** the host reads fields and tags directly. Union members are named after their cases.
- **Helpers:** each type that crosses gets `_share`, `_dup`, `_drop` and constructors. Most of the logic exists already as internal helpers in `program.c`.
- **Strings:** the host sees the program's own string, a length and bytes, with no copy or second check.
- **Lending:** a `mut ~T` parameter takes a pointer to the host's variable.
- **Resources:** top-level resource handles cross as they do today.

### The host's invariants (C)

Breaking one of these corrupts memory without an error, so they are the real interface.

1. **One hold per kept copy.** Take it with `_share` and end it with `_drop`. Passing an owned argument gives the hold away.
2. **Write only what you alone hold.** Take a `_dup` before changing anything shared.
3. **Allocate and release inside the instance**, between `lm_begin` and `lm_end` or in a hosted operation, on one thread at a time. A pooled block released outside it crashes.
4. **Nothing outlives `lm_destroy`.**
5. **After a trap, don't read what you lent.** The instance is failed, and `lm_destroy` frees everything.
6. **After a `mut ~T` call, keep no pointer into the old value.** The program may have replaced it.
7. **Call a `once` function at most once.**

Rule 2 needs the most care. C checks the count in some paths, such as drops and consuming matches. Writes through a lens appear to assume sole ownership.

### Go

The same idea with no counting: under ABI 3 the generated types export their fields and case constants, so a host in another package reads and builds them directly. Lending passes a pointer to the host's variable. The garbage collector keeps values alive, and a panic marks the instance failed, as now.

### Functions

A function crosses as the program's own closure record: an environment, a release function and typed entry points. Generated helpers call it (catching traps), share it and drop it. A constructor builds the same record from a host function and a context pointer.

There is no registry and no run-time check. This would replace the token design in the
[function values plan](boundary-function-values-plan.md).

A call has to work between entries and from inside a hosted operation. A trap in a nested call must stop at that call without jumping across the host's frames, and the outer entry must still end as failed.

## Order of work

### 1. Repeatable entries on Go (simple)

Status: done.

- Go follows the adapter's `entryPolicy`, as C does. `single` stays the default and its output is unchanged. `repeatable` is accepted on executable and embedded `go-native` adapters.
- A result or a declared error leaves the instance ready. A panic, a host fault or an invalid value leaves it failed.
- Tested in `test/boundary/go-repeatable-entries.test.ts`.
- Not changed: a detached task on Go is not stopped when an entry ends, so it can run between entries. Channels stay in a process-wide table until the process ends, so a program that makes them in each entry grows.

A Go instance serves one successful entry today, so a host has nothing to come back to. Change `src/backends/go/boundary-bindings.ts`.

Verify: many entries on one instance, and a failed instance stays failed.

### 2. Write down the host's invariants (complex)

Read every place the C and Go backends write in place or test a reference count, and turn the list above into a precise contract. Settle how `dup` and lens writes treat shared boxes.

Verify: a hand-written host program per rule that follows it runs clean under AddressSanitizer and matches the reference evaluator.

### 3. Accept ABI 3 on `c-native` and `go-native` (complex)

Change the profile rules, validation, transfer rules and conventions (`abi-profiles.ts`, `boundary/validate.ts`, `boundary/transfer.ts`, `boundary/types.ts`). Separate what "by reference" means from what only TypeScript does. Refuse emission until phase 4.

Verify: fingerprints and golden output for ABI 1, ABI 2 and TypeScript ABI 3 don't move. Update the tests that expect C and Go to refuse ABI 3.

### 4. Publish the C layouts (complex)

Move the type declarations into the shared header, with stable readable names, for ABI 3 only. Emit and keep the helpers for every type that crosses. Add `lm_begin` and `lm_end`, and put the layouts into the interface fingerprint.

Verify: a host that reads every shape, recursive ones included, compiles with warnings as errors. ABI 1 and 2 output is unchanged.

### 5. C entries pass values unchanged (complex)

Arguments and results are the program's structs, with no converters. `boundary-compile.ts` stops any ABI 3 boundary today.

Verify: a value returned unchanged keeps its pointers, and thousands of calls leave the heap flat. Run under AddressSanitizer and UBSan, and optimized.

### 6. C lending for `mut ~T` (complex)

Then port `game-2d`: `platformStep` takes `mut ~State`, and `draw` and `done` take `~State`, so the driver stops calling `dup`. Apps' signatures and the C host change with it.

Verify: the same results as the reference evaluator for an in-place update, a whole replacement, a thrown error and a trap. Step time stays flat as the state grows.

### 7. C hosted operations (complex)

The host reads arguments in place, takes a hold on what it keeps, builds results with the constructors and writes through `mut ~T` pointers.

Verify: a value echoed through the host, declared errors, and a flat heap.

### 8. Go (complex)

Export fields and case constants under ABI 3, then entries, lending, hosted operations and borrowed resources, which Go lacks today.

Verify: the C scenarios ported to Go and compared with the reference evaluator.

### 9. Functions, C then Go (complex)

First register a boundary call for every function type that crosses, much as `representations/native-callbacks.ts` does for natives that call their arguments. Then publish the records and helpers.

Verify: a function called zero, one and many times, after its entry returned and from inside a hosted operation. A handler in a recursive tree updates lent state. A handler the program never calls works in an optimized build. A host function passed in is called and released. A function that names `!Async` is rejected.

### 10. Documentation (simple)

The contract and examples in the platform author guide, the backend feature matrix and the roadmap. Close the native lending task and retire the older function plan.

## Left out for now

- Copy helpers like `toHost` and `fromHost`.
- Read-only `~T`, owned lenses and lens results, which TypeScript ABI 3 also rejects.
- WebAssembly.

## Risks

- **Silent memory corruption:** a host that breaks an invariant gets no error. Tests can use AddressSanitizer, which also turns the pool off.
- **Layout coupling:** a program or compiler change can change the header. A rebuilt host fails to compile where it no longer fits, but hot reload has to refuse a swap that changes a published layout.
- **Function entry points:** by my reading the C and Go lowering only builds the call entries the program uses. This changes representation analysis and lowering as well as glue, so try it small before phase 9.
- **Copying per call:** calling a function that the host still holds appears to duplicate its non-scalar captures each time (`src/backends/c/lower/functions.ts`). Measure it.
- **Nearby work:** read-only `~T` at the boundary (a task, and a plan for hosted operations on an unmerged branch) touches the same glue. `Option` (task 07) and tuples (task 08) are still rejected on C and Go.

## Basis

**Read:** `main` at `5a910b0`: the ABI 3 plans and stage notes, the native lending and C leak tasks, the C and Go boundary, type, allocator, ownership and closure code, parts of the platform author guide, and related files on unmerged branches.

**Inferred:** the design, the phases and their difficulty, how lens writes treat shared boxes, and the two function risks.

**Not done:** nothing was built or run for this plan. Timings come from the repository's notes.
