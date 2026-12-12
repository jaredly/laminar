# Stage 3 results: hosted calls and ownership

Status: complete, 2026-12-12. Implements "3. Bridge hosted calls and ownership faithfully" of
[platform-retained-value-bindings.md](platform-retained-value-bindings.md). On the ABI 3 reference
interface a host can lend call-scoped storage (`~T`) to an exported wrapper, a hosted operation can
receive one, and a hosted operation's checked-error protocol is unchanged with a named failure for a
case it does not declare. Exported wrappers that cannot throw stay data-returning.
Tests: `test/ts/retained-values-calls.test.ts` (81 tests; evaluator parity, ownership, cleanup,
errors, rejection, `tsc`).

```sh
bun test ./test/ts/retained-values-calls.test.ts
bun test ./test/ts/retained-values.test.ts ./test/boundary/retained-values.test.ts ./test/boundary/retained-values-baseline.test.ts
```

## What changed

| Area | Change |
| --- | --- |
| `src/boundary/transfer.ts` | `referenceBorrow(flow, policy)`: under the reference policy a non-owned lens with `replaceable !== false` and equal read/write types is a `borrowed` parameter at a wrapper or hosted operation (its wire node is the read type). Everything else about lenses is still `boundary/lens`; the message now says what would be accepted (owned lens: pass the owned value; result: it would outlive the call). ABI 1/2 messages are unchanged. |
| `src/backend/boundary-reference.ts`, `src/boundary/emit/ts.ts` | `referenceValueType`: a `borrowed` mode over a non-resource type is `LmBorrow<T>`; a resource stays its bare `bigint` handle. Bindings declare `LmBorrow<T>` (`peek`, `replace`, branded) and `LmValues.borrow/finish/move`; mode comments distinguish resource handle from place. Helper API version 2. |
| `src/backends/ts/reference.ts` | `values.borrow(v)` = `rt.cell(v)`, `values.finish(p)` = `rt.read(p)` then `p.finish()` (returns the restored owner), `values.move(p)` = `rt.move(p)`. Only existing runtime operations. Also `__lm_hosted_error` (below). |
| `src/backends/ts/lower.ts` | `borrowedPlace`: a reference wrapper may take `~T`; the wrapper hands the host's lens to the program untouched (a cast, no wrapping, no `finish`). Hosted calls with declared checked-error cases get the undeclared-case guard. |
| `src/boundary/emit/index.ts` | Passes each hosted operation's declared case names to the lowering (`reference.hostErrors`). |

## The call-scoped borrow bridge

- **Host to program** (`~T` parameter of an export): the host calls `values.borrow(value)` for a place
  holding that very value (no copy), passes it, and after the call `values.finish(place)` returns the
  restored owner: the lent value, or the whole replacement a callee wrote. Record updates rebuild the
  path (the runtime's `setPath`), so the original object is not mutated; the *place* is what carries
  the update, which is why a place is needed rather than passing the value. The place can be lent
  again for any number of calls. `values.move(place)` takes the value out and leaves the place empty
  (the place must not be used afterwards).
- **Program to host** (`~T` parameter of a hosted operation): the host receives the program's runtime
  lens as `LmBorrow<T>` and uses `peek()` and `replace(v)`. It must not keep it past the call or end
  it; the program ends it exactly as for any call, so scoped lenses (a `~temp()` whose producer runs
  cleanup) restore and clean up after the host returns, on success and on a checked or fatal failure.
  Executed: the `viaTemp` fixture logs `bumpInt, close, after` in that order.
- Nothing runs at call entry beyond the existing guard; the helpers are reached only through `values`
  (asserted on the emitted wrapper bodies). The entry guard is the existing one.
- A hosted `~Vector(Int)` cannot be fed a `Vector.slice` lens: a slice's whole value is not
  replaceable, so the checker (not the boundary) refuses it (`replaceable-mismatch`). That is language
  semantics, not a bridge limit; the slice cleanup scenario is covered through a host-lent vector.

## Ownership audit

- Boundary: no `rt.copy` and no conversion at any exported wrapper or hosted call, optimized or not
  (test "never adds a copy..."). Hosted arguments and results already crossed unchanged (stage 2);
  stage 3 pins that an owned argument reaches the host operation as the program's own owner (same box
  and same `Vector` object) and a hosted result is returned as is.
- Program-internal copies in optimized code are exactly the source's `dup`s: three in the fixture
  (`viaHostBump`, `viaHostFail`, `copyRenamed`), asserted by function. `dup` remains a deep copy
  (new box, new vector, original untouched) and a program that dups what it was lent leaves the
  caller's value alone.
- Unoptimized code additionally copies a shared value it reads into a call through `rt.copy(rt.read(lens))`
  (the generated `dup`-shaped call shim). That is the program's semantics, kept; identity pass-through
  is therefore asserted only for optimized builds, equality for both (stage 2 decision stands).
- Owned arguments are mutated by the program on its own copy-on-write path; because record updates
  rebuild the path, the host's old object is usually left unchanged. The contract (stop using the
  owner unless it is returned) is still the documented one; no test depends on either behavior.

## Checked errors

- Existing protocol, unchanged: the host throws `new LaminarThrow({tag, items})`, the program's
  `catch` receives it, payloads pass by reference (the payload object caught is the object the host
  threw, executed). Exported wrappers that cannot throw stay data-returning; `boundary/wrapper-throws`
  (stage 1) refuses the rest. No new exception type or channel.
- **Decision for an undeclared case.** Before: no `catch` arm matched, the function fell out without a
  value and the wrapper failed with a plain `TypeError` (stage-0 table, not intended). Now, for an
  operation that declares at least one checked case, the call is wrapped by `__lm_hosted_error`, which
  checks only the thrown value's `tag` against the declared case names (O(1), no payload walk). A
  `LaminarThrow` with another tag, or whose value is not an object with a string tag, becomes
  `LaminarTrap('invalid-value', 'hosted <symbol> threw the undeclared error case "Nope"; declared: Bad')`.
  It is the same trap code ABI 1/2 use for a result the program refuses, it is fatal (nothing in the
  program catches it), the entry guard is released and the next entry runs. Non-`LaminarThrow`
  exceptions propagate unchanged. An operation that declares **no** case has no `catch` to fall
  through, so its call stays a direct unwrapped host call and a `LaminarThrow` from it escapes as the
  host's own exception. ABI 1/2 behavior is untouched (they still fall through).
- The guard allocates a small closure per call of an error-declaring operation, as the ABI 1/2
  converter shim already does; it does not touch values.

## Exit criteria

| Criterion | Evidence |
| --- | --- |
| Legal calls match the evaluator for mutation, ownership, cleanup, checked errors | 15 scenarios run as Laminar by the reference evaluator over the fixture's real bodies and as host-driven generated TS, optimized and not: in-place update, whole replacement, repeated lends, scalar `~Int`, slice unwinding after a throw, a hosted operation updating program storage, an update kept across a caught checked error, a hosted vector replacement, owned transfer, `dup` copy, compound round trip, hosted-built compound, error payload and `Ok` path |
| Compound round trip without translation | `roundBag`/`roundPt`: the host sees and returns the caller's very object (optimized); owned argument reaches the host as the program's owner |
| Cleanup | scoped lens restore order with a close action; slice restore after throw; the entry usable after failures |
| Unsupported cases fail explicitly | owned lens (wrapper and hosted), lens result, generic borrow, function-valued borrow, ABI 1/2 `~T` all rejected with `boundary/*` codes and messages that name the alternative |
| Declarations | `tsc` accepts a host lending places and implementing borrowed operations (both profiles) and rejects a value passed as a place and a place of the wrong type (5 errors) |

## Open for later stages

- **Owned lenses** (`mut ~x`) stay rejected at both directions: the callee ends the lens, and a host
  cannot supply a lens with producer cleanup. Pass `mut T` instead. Revisit only with a concrete need.
- **Escaping lens results and closures** are unchanged and still `boundary/lens` / `boundary/function-field`.
- `values.finish` on a place a hosted operation received is a misuse (the program ends it); nothing
  checks it (trusted host). In a debug build `finish` and `read` trap `empty-place` on an emptied place;
  generated programs use `debug: false`, so a moved-out place reads as the empty sentinel.
- Stage 4 moves `values` (and the borrow helpers) into the program factory with the runtime; the
  declarations do not change. A place is bound to its runtime, so it must stay with its originating
  program instance (already the plan's rule for lenses).
- `docs/host-bindings-api.md` and the author guide do not describe borrows yet (stage 6).
