# ABI 3 for C and Go

Status: done, all ten phases, 2026-12-28. [What is not done](#what-is-not-done) is at the end. Written 2026-12-26 against `5a910b0`, before any of it was built, so the text above the phases and the text below each status note say what was planned. It covers the C and Go parts of
[data lenses and functions across the C, Go and Wasm boundaries](tasks/native-boundary-lending.md).

## Short answer

ABI 3 is the boundary mode where a host gets the program's own values and functions instead of converted copies. Only `ts-node` and `ts-browser` had it when this was written.

C and Go can do the same, with **the real layouts published** so host code works on the program's own structs. The host is trusted to keep the invariants, including reference counts on C.

The main gain is that a C host can keep `State` and let `step` update it in place. The [lending task](tasks/native-boundary-lending.md) measures 69 µs for a C entry that hands a 1,000-row value straight back (about 38 µs without a leak that is now fixed), against under 3 µs for an in-place update of a list that size.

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

## Where C and Go stood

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

### The host's invariants

Breaking one of these corrupts memory without an error, so they are the real interface. The contract is in [What a native host must keep true](../host-invariants.md), for C and for Go. In short, on C:

1. **End every hold once.** A plain argument is lent and stays the host's. A `mut` argument is given away.
2. **Write only what is alone.** That includes what is lent as `mut ~T` or given as `mut T`. `_dup` anything else first.
3. **Count inside the instance that made the value**, between `lm_begin` and `lm_end` or in a hosted operation, on one thread at a time.
4. **Nothing outlives `lm_destroy`.**
5. **After a fault, only destroy.** After a declared error the lent value is whole.
6. **While a value is lent, leave it alone**, and afterwards start again from the variable.
7. **A `once` function is called at most once**, which ends the hold on it.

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

Status: done.

- The contract is [docs/host-invariants.md](../host-invariants.md), tested by `test/boundary/host-invariants.test.ts`.
- **Settled:** writes through a lens, and matches that take a `mut` value apart, never test a count. They rely on the type checker, which makes every `mut` value the only holder of its boxes at every depth. A count of one on the outer box is therefore not a check that a host can use. `dup` copies every box and string, whoever holds them, and shares only functions.
- **Changed from the first list:** a plain argument is lent, not given. Entries already compile that way (`borrowedParameters`), whatever the optimizer does to inner calls. A plain result may be shared, or be a constant, so `start` must return `mut State` for its result to be lent to `step`.
- **How the tests work before the layouts are published:** the C host includes the generated `program.c`, and the Go host is put into `program.go`. Both call the program's functions directly, with hand-written stand-ins for `lm_begin`, `lm_end` and the entries. C runs under AddressSanitizer with the pool off, and under UBSan with it on, because each hides what the other finds.

Left for later phases:

- **4 (done):** compile the C host against the published header and replace its struct and helper names, `begin` and `end`. `_dup` recurses along lists (the stack overflowed between 100,000 and 200,000 cells on an 8 MB stack), so it should loop as `_drop` does. An export symbol that equals a function's own name, such as `step`, gives C that does not compile, because the package's names do not avoid it.
- **5 (done):** replace `ENTER` with real entries. An entry must not drop plain arguments, which its ABI 1 and 2 glue does because it made them.
- **6 (done):** lend through the real entries, and add a value whose lens is made of parts: a lens on a tuple is a struct of one pointer for each item.
- **7 (done):** test the hosted column of the contract. The pieces of a `mut ~(A, B)` argument may lie apart (`~(a, b)`), so the glue has to put them together for the host and write them back. Running out of memory in a helper that a hosted operation calls would jump across the host's frames.
- **8 (done):** move the Go probe to a host in another package.
- **9 (done):** replace the direct use of closure records. Calling a function that is still held copies what it captured each time, shared captures too, as the risk below supposed.

Verify: a hand-written host program per rule that follows it runs clean under AddressSanitizer and matches the reference evaluator.

### 3. Accept ABI 3 on `c-native` and `go-native` (complex)

Status: done.

- C and Go get the type graph, ownership, errors and effects that `ts-node` gets for the same signatures, tuples, `Option`, opaque types and functions included. Tested in `test/boundary/native-reference.test.ts`.
- **Only TypeScript:** an exported wrapper that throws is refused there alone. A native entry has an outcome that carries a declared error, as ABI 1 and 2 do.
- **Only copying Go:** ABI 1 and 2 still refuse to lend a resource to a Go entry. ABI 3 accepts it, for phase 8 to build.
- **Versions:** `REFERENCE_CONVENTIONS` says what "by reference" means everywhere. Each language has its own layout and helper versions (`TS_`, `C_` and `GO_REFERENCE_VERSIONS`), so a C change does not move a TypeScript fingerprint. C and Go stay at 1 until something is published.
- **Emission** is refused in one place, `compileBoundary`, with `unsupported-boundary-abi`. `check` passes. Direct Wasm still refuses ABI 3 itself.

Left for later phases:

- **4 (done):** the interface fingerprint is made at validation, before layouts exist, so putting layouts into it needs a second step after lowering. An opaque type crosses with no shape in the graph, but a C host needs its struct to hold it by value. The graph has one node for `Vector(U8)` (`bytes`), which on C is a vector.
- **5 (done):** the graph is no wire plan: `signaturePlan` and `WirePlans` have no tuple, vector, opaque or function, so the ABI 3 path should part from the copying one before them.
- **6 and 8 (done):** ownership is `borrowed` for data and for resources alike; the parameter's node (`resource` or not) tells them apart. `wrapperParameters` makes every lens thin, which is wrong for one on a tuple.
- **8 (done):** an adapter with `"scheduler": true` is accepted under ABI 3, but its tasks call the host at the same time, while the contract lets one goroutine at a time use the values.

Change the profile rules, validation, transfer rules and conventions (`abi-profiles.ts`, `boundary/validate.ts`, `boundary/transfer.ts`, `boundary/types.ts`). Separate what "by reference" means from what only TypeScript does. Refuse emission until phase 4.

Verify: fingerprints and golden output for ABI 1, ABI 2 and TypeScript ABI 3 don't move. Update the tests that expect C and Go to refuse ABI 3.

### 4. Publish the C layouts (complex)

Status: done.

- `emitCReferenceSource` (`src/backends/c/boundary.ts`) gives the four generated files. `src/backends/c/lower/published.ts` makes the declarations and helpers. Building is still refused, in `compileBoundary`. Tested by `test/boundary/c-published-layouts.test.ts`, whose host has only the header, and `test/boundary/host-invariants.test.ts` now uses the published names. What the header has is in [the contract](../host-invariants.md#what-the-c-header-has).
- **What is published:** every type of every signature, also of operations that the program never calls. Specialization and concrete lowering take these types beside the roots (`published`), so their layouts exist whatever is compiled. The layouts do not depend on optimization.
- **Records have no struct of their own.** Lowering erases a record to the tuple of its fields, so two records with the same field types share a struct, and its members stay `item0`, `item1`. The names of the fields are functions, `lm_State_at_count(&state)`, which also hide whether the record is in a box. Unions do have members named after their cases, in `program.c` too.
- **Names** come from types alone. Types that would share one all get a digest, so which came first does not matter. In `program.c` a name that starts with `lm_` is never the program's own.
- **Opaque types** are declared with all that they hold, and have `_share`, `_dup` and `_drop` but no constructors.
- **Fingerprint:** validation's fingerprint stays as it was. `publishedFingerprint` hashes it with all the declarations once they exist. A target can return it from `emit` as `abiFingerprint`, and it is `LM_ABI_FINGERPRINT` in the header.
- **`_dup`** loops along lists under ABI 3, in the program as well. ABI 1 and 2 keep the recursive copy, since their output may not move. `_drop` already looped, and `_share` never recurses.
- **Out of memory** between `lm_begin` and `lm_end` ends the process with a message.
- **Fixed on ABI 1 and 2 as well:** an export symbol that equals a function's own name now compiles.

Left for later phases:

- **5 (done):** `lm_host` has only the context, and `lowerC` keeps the code of the entries without entries around it (`low.published` in `src/backends/c/lower.ts`). The target has to return `abiFingerprint` and put the same one into its recipe.
- **7 (done):** a hosted operation that the program calls is a stand-in that faults (`addMissingHost`). `bindings.c` has no `lm_boundary_host_fail` under ABI 3 yet. If the glue clears `jump` while the host runs, a helper that runs out of memory ends the process there too, instead of jumping across the host's frames.
- **8 (done):** `compileReferenceBoundary` (`src/backend/boundary-compile.ts`) knows nothing of C, so Go can use it.
- **9 (done):** a type that holds functions is refused, also one inside an opaque type.
- **Hot reload:** nothing compares `LM_ABI_FINGERPRINT` yet.

Move the type declarations into the shared header, with stable readable names, for ABI 3 only. Emit and keep the helpers for every type that crosses. Add `lm_begin` and `lm_end`, and put the layouts into the interface fingerprint.

Verify: a host that reads every shape, recursive ones included, compiles with warnings as errors. ABI 1 and 2 output is unchanged.

### 5. C entries pass values unchanged (complex)

Status: done.

- The entries are in `src/backends/c/lower/reference-entries.ts`. A C platform of ABI 3 builds and runs through the CLI if it has no hosted operation and no entry lends data. Tested by `test/boundary/c-reference-entries.test.ts`, and `test/boundary/host-invariants.test.ts` now calls real entries where they exist.
- **Arguments by value**, not in a struct and not by pointer as sketched above: `step(instance, state, msg, &out)`. A pointer then only ever means that the host's variable is lent. Entries with parameters under ABI 1 and 2 keep their argument struct.
- **The outcome** is that of ABI 2 without an owner. A result or a declared error is one hold for the host. The text of a failure lasts until `lm_destroy`.
- **Refused entries take nothing.** `LM_STATUS_LIFECYCLE_ERROR` means that the program did not run, also for a `NULL` instance or outcome, so `mut` arguments are still the host's. This is part of the contract now.
- **Outcome types and prototypes** are published declarations, so they are in the interface fingerprint, and `emit` and the recipe have that fingerprint.
- **Resources:** an entry can only borrow one, and takes the handle. The program's lens is on a cell in the entry's own frame, where ABI 2 allocates one.
- **What is refused** (`unsupported-boundary-abi`): a platform that declares a hosted operation, even one that is never called, since its host table would lack it; an entry that lends data; a type that holds functions; hot reload; and all of Go.
- **Measured once**, on a list of 1,000 strings that comes straight back: about 40 ns for the call and the drop of the result. Nothing in it depends on the length.

Left for later phases:

- **6 (done):** `ReferenceEntry.parameters` says `lens` where an entry lends data. `referenceEntries` skips such an entry and only keeps its code, and `emitReferenceProduct` (`src/backends/c/boundary.ts`) refuses it. The rest of the glue does not change.
- **7 (done):** the check on `boundary.operations` in `emitReferenceProduct`, and the stand-in `addMissingHost`. An entry copies `instance->pending`, so the text of a host's failure has to stay with the instance.
- **8 (done):** `compileBoundary` now refuses only Go.
- **Hot reload** of a C program of ABI 3 needs a check of the published layouts first.

Arguments and results are the program's structs, with no converters. `boundary-compile.ts` stops any ABI 3 boundary today.

Verify: a value returned unchanged keeps its pointers, and thousands of calls leave the heap flat. Run under AddressSanitizer and UBSan, and optimized.

### 6. C lending for `mut ~T` (complex)

Status: done. The boundary of `game-2d` was ported in phase 7.

- **An entry** takes a `mut ~T` parameter as `T *`, a pointer to the host's variable, and the program writes there directly. Nothing is copied before or after the call. A `NULL` pointer is refused like a `NULL` outcome, before anything runs. Any `T` that can be published can be lent, scalars, strings, vectors and tuples included.
- **A lens on a tuple stays thin** in an entry. The phase 3 note called that wrong, but the host lends one whole variable, so its items are never apart, and the program splits it where it needs to. Items lie apart only when the program lends to the host, in phase 7.
- **Read-only `~T`** is still refused as a parameter of an entry (`boundary/lens`). `game-2d` does not need it: `draw` and `done` are called inside the program, where `~State` works, and only `platformStep` crosses.
- **`game-2d`:** `draw` and `done` take `~State`, in the contract, the apps and the driver. The driver lends one `mut ~State` to a frame, so its only `dup` is of what `init` gives, which may be a constant. `platformStart` already gives a `mut` result.
- **Tested** by `test/boundary/c-lending.test.ts`: an update in place, a replacement, a declared error and a trap against the reference evaluator, and a platform shaped as `game-2d` will be. `test/boundary/host-invariants.test.ts` now lends through real entries.
- **Measured once**, optimized: a step that writes two fields takes 19 ns, whether the state's list has 10 or 1,000,000 items.

Left for later phases:

- **7, to finish `game-2d` (done):** it declares six hosted `Draw` operations, so ABI 3 cannot build it yet. Set `abiVersion` to 3. Make the last entry `platformStep :: (mut ~State, Input) ={!Draw.Draw}> Bool`, with the body `Driver.step(step, draw, done, ~state, input)`. Then move `main.c` to the published types: keep one `lm_State`, lend it, and build `Input` with the constructors. With these two Laminar changes the program was checked, and its C compiled, but it was not run. `main.c` was not touched.
- **SDL2:** the build and run cases of `test/platforms/game-2d.test.ts` skip without it.
- **Found, not fixed:** with deferred type errors, an ill-typed value assigned to a field (`s.count := by + "oops"`) stops C emission with `record-erasure` instead of trapping. It does so on `main` too.

Then port `game-2d`: `platformStep` takes `mut ~State`, and `draw` and `done` take `~State`, so the driver stops calling `dup`. Apps' signatures and the C host change with it.

Verify: the same results as the reference evaluator for an in-place update, a whole replacement, a thrown error and a trap. Step time stays flat as the state grows.

### 7. C hosted operations (complex)

Status: done, except that `game-2d` was not run with real SDL2, which the machine did not have.

- **The glue** is in `src/backends/c/lower/reference-operations.ts`. An operation is a member of `lm_host` that takes the program's structs by value, a `T *` for `mut ~T` and a handle for a resource. Nothing is converted or copied. Tested by `test/boundary/c-hosted-operations.test.ts`. The contract has [the host's side](../host-invariants.md#what-the-c-header-has).
- **One status:** the outcome of an operation has no `status`. What it returns is what counts, so the two cannot disagree, as they could under ABI 1 and 2. A status that it may not return ends the entry with `invalid-value`.
- **Holds:** the program gives a native a hold on each argument. The glue ends those of plain arguments after the call, so the host is only lent them. A `mut` argument is the host's to end, also when it throws.
- **A lens whose items lie apart** (`~(a, b)`) is gathered into one struct for the call and written back after it, also after a declared error. A lens on one variable is passed as it is.
- **Out of memory in a helper** that an operation calls ends the process. The glue clears `jump` while the host runs, because the host's frames are not compiled to be jumped over. A failure that the operation returns does end only the entry.
- **The text of a failure** is copied into the instance after the operation returned (`lm_boundary_host_fail`). There is no owner to release it, as there is in ABI 1 and 2.
- **Outcomes and the table** are published declarations, so they are in the interface fingerprint, for every declared operation, called or not.
- **Async:** C has no scheduler. An entry that performs `!Async`, tasks included, is refused at validation (`boundary/no-scheduler`), as before. No platform or test on C under any ABI has one. An `!Async` operation that is only declared is a plain member of the table.
- **Names of platform types are stable.** An application with a type of its own called `Input` gave the platform's `Input` a digest too, and then the host did not compile. Types that a platform package declares now keep their names (`nameTypes` in `published.ts`).
- **`game-2d`** has ABI 3. `platformStep` is as planned. `platformStart` takes nothing, since it ignored its `Input`, and gives `mut (State, Bool)` instead of a `Frame(State)`, whose C name would depend on the application's. The headless output is the same as before the port. Memory is the same after 1,000 and 200,000 frames.
- **SDL2 was not run.** The tests that need it ran against a stand-in header outside the repository, which draws nothing: all cases of `test/platforms/game-2d.test.ts` passed, and `main.c` ran in window mode under AddressSanitizer and UBSan.

Left for later phases:

- **8 (done):** `ReferenceOperation` (`src/backend/boundary-plan.ts`) knows nothing of C. Go needs the same gathering of a lens on a tuple. `nameTypes` is only for C, and Go may need the same rule for platform types.
- **9 (done):** a platform that declares an operation with a function in it is refused whole, called or not. `jump` is cleared while the host runs, so a call of a function from inside an operation has to set its own, and end the outer entry after the operation returned.
- **Structural records** that share their field names still both get a digest, also if one is the platform's.

The host reads arguments in place, takes a hold on what it keeps, builds results with the constructors and writes through `mut ~T` pointers.

Verify: a value echoed through the host, declared errors, and a flat heap.

### 8. Go (complex)

Status: done.

- **The published types** are in `bindings.go`: exported fields, case constants, constructors, and `State_at_count(&state)` for where a record's field is. `_dup` is in `program.go`, because it uses the program's own copying functions. The contract has [the list](../host-invariants.md#what-the-go-package-has). Which types they are and how they are named is shared with C now (`src/backend/boundary-published.ts`), the rule for platform types included.
- **Names** have no prefix, since the package qualifies them. The program's own package names start with a small letter under ABI 3, so what is exported is exactly what is published. A type named like something of the package (`Host`, `Status`) gets a digest.
- **Entries** are methods of the instance that take their arguments by value and `mut ~T` as a pointer (`src/backends/go/lower/reference-entries.ts`). A nil pointer is refused, as `NULL` is on C. A step that writes two fields allocates nothing, whatever the size of the state.
- **Hosted operations** are methods of `Host` (`reference-operations.ts`). A lens whose items lie apart is gathered and written back as on C. An operation's outcome has a status here, since it is the return value itself.
- **Resources:** an entry can borrow one, as its handle. ABI 1 and 2 on Go still cannot.
- **A scheduler was refused** in this phase (`boundary/reference-scheduler`), and so was an entry that performs `!Async`, because tasks on Go are goroutines: they call the host at the same time, and a detached one can read a plain argument after its entry ended, while the host writes it. [It works now](#tasks-on-go-added-afterwards), with rules for both.
- **`_dup`** goes along a list in a loop under ABI 3, as on C. A Go stack that grows too deep ends the process, which no `recover` stops.
- **Fingerprint:** the declarations and the signatures of the entries, as on C, but not the code of the methods. It is `LmAbiFingerprint` in the package.
- **Tested** by `go-published-layouts`, `go-reference-entries`, `go-lending` and `go-hosted-operations` in `test/boundary/`, which run the programs of the C tests with hosts in a package of their own. `host-invariants.test.ts` has such a host too. ABI 1 and 2 output did not move.
- **Fixed on C:** the playground failed to show the C of `game-2d`, because it still took the copying path.
- **What is refused:** a type that holds functions, and hot reload.

Left for later phases:

- **9 (done):** a Go host calls a function only from inside `program.go`, in `host-invariants.test.ts`. Published types cannot hold a closure record: `publish` refuses code fields, and the names of ABI types (`func_...`) are not exported. Copying treats a record with code as shared (`src/backend/last-self.ts` and `duplicate`).
- **Hot reload** of a Go program of ABI 3 needs a check of the published layouts first, as on C.
- **No example platform** uses ABI 3 on Go yet.

Export fields and case constants under ABI 3, then entries, lending, hosted operations and borrowed resources, which Go lacks today.

Verify: the C scenarios ported to Go and compared with the reference evaluator.

### 9. Functions, C then Go (complex)

Status: done.

- **Call entries.** `boundaryFunctions` (`src/representations/boundary-functions.ts`) finds every function type in the published types, and the analysis lists one call by the host of each that crosses (`RepresentationAnalysis.boundary`). Lowering then builds its entry for every function of the type, as it does for calls in the program, and `ConcreteProgram.publishedFunctions` says which entry it is. This was as small as tried first: no other part of lowering changed.
- **A host can make functions of a type too**, so the program's are not all there are. A call of a type with one function, a native one, went straight to it. It does not for a type that crosses.
- **What the host has** is `T_call`, `T_make`, `T_share` and `T_drop` on C, and `T_call` and `T_make` on Go, in `reference-functions.ts` of each backend. The contract has [the rules](../host-invariants.md#functions-on-c).
- **A call leaves the host its hold**, except on a `once` function. The plan had every call end one, but a host between entries would have to begin, share and end around each call. The helper takes the hold that the program's code gives up.
- **Names say how a function is called** (`lm_Once_mut_State_to_Unit`). `once`, `mut` and effects do not change the record, so such names are for one struct. Signatures use the name with the right rules.
- **The host does not see what code takes.** On C the header has `lm_code` pointers and the program casts them to call them. On Go the fields are not exported. A function that an opaque type hides is a record with a name and nothing else, whatever its type.
- **A nested call** has its own `jump`, or `recover` on Go. A fault there marks the instance as broken, every later call is refused, and what called the host ends the entry when it is back, whatever the host returned.
- **A host's function** has a record with code like the program's. On C its environment is in a list of the instance, so that `lm_destroy` can release those that are still held, after a fault too. This list is not a registry: nothing is looked up in it.
- **Between entries** a call works on a `single` instance as well, after its one entry. Such a call is not an entry.
- **Copying per call was real, and is fixed.** A call of a function that is still held copied each capture deeply: 61 ns with a captured list of 10, 7.2 µs with 1,000 and 867 µs with 100,000 (optimized, measured once). Only a reusable function can be shared, and the checker lets no reusable function capture what may be written, so the call takes a hold instead: about 25 ns for each. This is `bindCaptures`, so it holds for every C program. Go never copied.
- **Measured once**, optimized on C: a call from the host takes about 25 ns, and an entry that calls a function of the host three times takes 28 ns. A call allocates nothing on Go.
- **Tested** by `test/boundary/c-functions.test.ts` and `go-functions.test.ts`, which run one program and compare it with the reference evaluator. `host-invariants.test.ts` calls functions through the helpers now.

Left out:

- **Hot reload** is still refused. The record of a function has one pointer for each way that the program calls the type, so a new version can change a published layout by using a function in a new way.
- **A function belongs to one instance.** Nothing checks that, as for every other value.

First register a boundary call for every function type that crosses, much as `representations/native-callbacks.ts` does for natives that call their arguments. Then publish the records and helpers.

Verify: a function called zero, one and many times, after its entry returned and from inside a hosted operation. A handler in a recursive tree updates lent state. A handler the program never calls works in an optimized build. A host function passed in is called and released. A function that names `!Async` is rejected.

### 10. Documentation (simple)

Status: done.

- **The guide** has [a section for C and Go](../platform-author-guide.md#passing-values-by-reference-on-c-and-go-abi-3), with one small platform whose view holds functions, and a C and a Go host that call them and give the program one of theirs. It was built and run on both from outside the repository, as were the snippets of the [contract](../host-invariants.md). The C ran under AddressSanitizer and UBSan, with the pool off and on, and the Go under `go vet` and the race detector.
- **No test builds these examples**, so a change of the generated names can make them wrong without a failure.
- **Found while writing it:** an entry that takes the state as a plain `State` can give a view that shares boxes with it, and the state must not be lent after that. The guide lends the state to `view` and has the application take `~State`, so that the view holds copies.
- The [lending task](tasks/native-boundary-lending.md) is closed, and the [function plan](boundary-function-values-plan.md) is retired in favour of phase 9.

The contract and examples in the platform author guide, the backend feature matrix and the roadmap. Close the native lending task and retire the older function plan.

## Left out for now

- Copy helpers like `toHost` and `fromHost`.
- Read-only `~T`, owned lenses and lens results, which TypeScript ABI 3 also rejects.
- WebAssembly.

## Risks

- **Silent memory corruption:** a host that breaks an invariant gets no error. Tests can use AddressSanitizer, which also turns the pool off.
- **Layout coupling:** a program or compiler change can change the header. A rebuilt host fails to compile where it no longer fits, but hot reload has to refuse a swap that changes a published layout.
- **Function entry points (settled in phase 9):** by my reading the C and Go lowering only builds the call entries the program uses. This changes representation analysis and lowering as well as glue, so try it small before phase 9.
- **Copying per call (fixed in phase 9):** calling a function that the host still holds duplicates its non-scalar captures each time (`bindCaptures` in `src/backends/c/lower/functions.ts`). Measure it.
- **Nearby work:** read-only `~T` at the boundary (a task, and a plan for hosted operations on an unmerged branch) touches the same glue. `Option` (task 07) and tuples (task 08) are still rejected on C and Go.

## Basis

**Read:** `main` at `5a910b0`: the ABI 3 plans and stage notes, the native lending and C leak tasks, the C and Go boundary, type, allocator, ownership and closure code, parts of the platform author guide, and related files on unmerged branches.

**Inferred:** the design, the phases and their difficulty, and the function entry point risk. Phase 2 confirmed how lens writes treat shared boxes and that calls copy captures.

**Not done:** nothing was built or run for this plan. Timings come from the repository's notes.

## Tasks on Go, added afterwards

Status: done, 2026-12-28. `"scheduler": true` works with ABI 3 on Go. [The contract](../host-invariants.md#tasks-on-go) has the rules for a host.

- **What was wrong before:** the glue kept who may call in plain fields (`hosting`, `broken`). With the refusal taken out, the race detector reported them at once, and a call of a function from an operation was refused because the operation of another task had returned.
- **With a scheduler there is no such state.** A call of a function is allowed until the instance is stopped, on any goroutine, since the program runs in parallel as it is. What several goroutines use is one atomic pointer to what stopped the instance, and one context that all tasks come from.
- **A fault in a task ends the instance, not the process**, unlike under ABI 1 and 2. An embedding host can then go on. The context wakes what waits, and each goroutine unwinds to its entry, its call or its task. `Destroy` uses the same way to end detached tasks, which otherwise would call a host that is gone.
- **The checker needed no change.** A task cannot borrow what is lent. It can keep a plain argument, so the rule is that what crosses without `mut` is not written again.
- **`!Async` operations** take a context and may be interrupted, as under ABI 1 and 2. They do so without a scheduler too, where the program cannot call them, so that a host's methods do not depend on it.
- **Hot reload** works: a module calls the same methods of the instance through `hot.go`.
- **Without a scheduler** the generated code is what it was, except for the context of an operation that is declared `!Async`.
- **Tested** by `test/boundary/go-scheduler.test.ts`, under the race detector: the same work by four tasks and by one, faults, cancellation, detached tasks between entries, and a new version while a task waits.
- **Left as it is:** a task that only computes is not stopped, and `Destroy` does not wait for operations that are under way.

## What is not done

- **Hot reload** was refused at first, and `game-2d` lost it in phase 7. It was [done afterwards](../tasks/hot-reload-next-steps.md#4-c-and-go-platforms-of-abi-3): a swap that would change what the host was compiled against asks for a restart, and [all others work](../hot-reload.md#hosts-that-hold-the-programs-values). The notes of the phases above that call it refused describe the time before.
- **Concurrency on C:** it has no scheduler, so no entry can perform `!Async`. Go was refused one at first, and [has it now](#tasks-on-go-added-afterwards).
- **Direct Wasm** has no ABI 3. That part of the lending task was left out.
- **Still rejected at the boundary**, as on TypeScript: [read-only `~T` parameters](../tasks/readonly-lens-parameters.md), owned lenses, lens results, `Char`, and functions that are `linear`, throw, have an open effect row or name `!Async`.
- **`game-2d` was not run with real SDL2**, which the machine did not have. Its headless mode and its window mode ran against a stand-in header that draws nothing.
- **Go's race detector** was run on the guide's example and on the tests of tasks, not on the others of ABI 3. ThreadSanitizer was not run on C.
- **No example platform in the repository uses ABI 3 on Go**, or passes functions on C or Go. Only tests and the guide do.
- **Nothing checks a host.** That was the decision. The [contract](../host-invariants.md#what-checks-the-rules) says which mistakes a tool can find, and that none finds a shared value that is lent.
- **Copy helpers** like `toHost` and `fromHost` do not exist on C and Go.
- **Small things left:** two structural records with the same field names both get a digest in their name, also if one is the platform's. With deferred type errors, an ill-typed value assigned to a field stops C emission with `record-erasure` instead of trapping, as it did before this work.
- **The timings** were each measured once, on one machine.
