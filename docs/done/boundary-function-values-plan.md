# Function values across the platform boundary

Status: retired 2026-12-28, never implemented. C and Go pass functions under ABI 3 without the tokens, registry and
call counts proposed here: the host is trusted, and gets the program's own closure record. See phase 9 of
[ABI 3 for C and Go](c-go-abi3-plan.md#9-functions-c-then-go-complex) and
[the contract](../host-invariants.md#functions-on-c). `linear` functions, which stage 3 covers, are still rejected.
What follows is the old proposal.

> **2026-12-24:** this plan now applies only to **C and Go**. The TypeScript profiles have direct function
> values under ABI 3, covered by the completed
> [functions across the TypeScript boundary](ts-boundary-functions-plan.md) plan, which passes functions
> directly and trusts the host. Everything that follows is the proposal for C and Go.

## Goal

Let a platform receive a Laminar function and invoke it through generated, typed bindings.
Start with callbacks used synchronously during one hosted operation, supporting both reusable
and affine functions. Extend to host-retained callbacks only after their memory, entry and
shutdown lifetimes have an explicit implementation.

Preserve Laminar's existing function kinds. Single-use functions do not need to be excluded just
because foreign code is trusted: move their ownership into a generated callback handle and
enforce its call count at runtime. The generated boundary, rather than each handwritten adapter,
should provide these checks in ordinary and optimized builds.

This plan starts with Laminar functions passed to the host. Passing arbitrary foreign closures
into Laminar and returning functions from hosted operations is a separate direction, described
under deferred work. Ordinary hosted declarations already let Laminar call foreign operations;
that is different from importing a dynamically created foreign function value.

## Mental model

A callback has two independent properties:

1. **How often it may run.** Its existing function type says reusable, `once` or `linear`.
2. **How long the host may keep it.** The boundary contract says during this hosted call, or
   explicitly retained for later invocation.

Reusable does not mean immortal, and single-use does not mean synchronous. A reusable callback
can expire when a hosted operation returns; an affine callback can be saved until one later
event if the runtime supports retaining it.

| Function kind | Calls permitted | May be abandoned uncalled | Foreign-side obligation |
| --- | --- | --- | --- |
| `(A) => B` | Zero or more | Yes | Respect its handle lifetime and invocation context. |
| `once (A) => B` | At most one | Yes | Transfer ownership; share one consumption state across all handle aliases. |
| `linear (A) => B` | Exactly one on ordinary completion | No | Also prove at runtime that the host did not discard the call obligation. |

These are the dual-mode distinctions represented by `Capture` in
`src/frontend/constraints.ts`: absent, `state`, and `linear`. Preserve pure mode's existing
single-use rules; do not infer reusable permission from a missing capture flag alone when the
language policy says otherwise. Stage 0 must establish the supported pure-mode mapping, or reject
that combination explicitly until it is implemented.

## First supported surface

Accept function values only as top-level parameters of hosted operations. Callback parameters
and results must be concrete, nonsuspending, lens-free wire data; checked errors may use the
existing closed error-payload representation. Initially exclude nested function values, function
results, callbacks inside records, resource/lens arguments and returned lenses.

Use existing function-kind syntax. For example, a platform may declare these schematic APIs:

```text
hosted visit :: ((String) ={!Console.Stdout}> Bool) ={Error, !Walk, !Console.Stdout}> ()

hosted deliver :: (once (String) ={!Console.Stdout}> ()) ={Error, !Deliver, !Console.Stdout}> ()
```

`visit` can invoke its callback repeatedly while the hosted call is active. `deliver` can invoke
its callback once or discard it. The latter consumes the Laminar function value even if the
hosted operation fails: moving it to foreign code does not provide an implicit retry copy.

The default lifetime is **call-scoped**: copying a handle does not extend it past the hosted
call. No new function kind is needed. Displayed signatures and generated bindings must state
this boundary lifetime, including when the source omits an explicit lifetime marker. Stage 0
should settle a copyable display/source spelling such as a contextual `scoped` parameter modifier
without changing ordinary Laminar function types.

For later retention, prototype an explicit boundary parameter modifier such as `retained`:

```text
hosted subscribe :: (retained ((String) ={!Ui.Dispatch}> ()))
    ={Error, !Ui.Register, !Ui.Dispatch}> mut Subscription
```

This spelling is provisional. The retention policy must be part of the checked declaration,
displayed signature and interface fingerprint, not an adapter-only manifest promise. A reusable
retained argument needs an owned registry root even though the Laminar caller may keep using
its shared function value. A retained `once` argument transfers its unique ownership.

## Generated callback handles

Generate a typed invocation interface backed by a runtime registry. A callback descriptor
contains its signature identity, function kind, lifetime policy, owning instance/session,
generation-tagged handle and invocation capability. The captured Laminar closure stays rooted
in runtime-managed storage; foreign code never receives a naked pointer to a temporary closure.

Representation by adapter:

- **C:** a generated descriptor/token plus typed invoke functions with explicit outcomes. Keep
  raw closure layouts and allocator details out of host code.
- **Go:** a generated callback value exposing typed invocation and lifetime operations, whose
  copies share registry state. It must not become an unrestricted native `func` that bypasses
  the checks.
- **TypeScript:** a generated callable facade or object sharing the same registry checks and
  typed outcome protocol. Do not expose the underlying JavaScript closure directly.

The logical protocol is identical across adapters; ergonomic facade syntax can differ.
Signature fingerprints cover callback argument/result shapes, ownership, kind, checked errors,
effects and lifetime policy. Validate the actual supplied closure's kind before erasing its
representation. The host cannot relabel a `once` function as reusable.

Copied tokens share one registry entry. A release invalidates aliases; it does not clone the
function or reset its call count. Slot reuse changes the generation. Include instance/session
identity so handles cannot be used against another instance.

Native wrapper control storage must outlive every issued handle, including expired ones that
the host may present for rejection. Destroying the instance must not make checking a late token
dereference freed instance memory. Resolve tokens through a live binding/control registry, or
retain a small control shell until host references are released. Unloading native code or
destroying the binding registry itself remains the embedding host's responsibility.

## Invocation and consumption

Use one generated state machine in release builds, not only the internal debug closure checks
in `src/backends/ts/runtime.ts`.

| State | Reusable callback | Affine callback |
| --- | --- | --- |
| Live | May admit an invocation. | May admit its one invocation. |
| Running | Reject overlapping invocation in the initial implementation. | Already consumed; reject another invocation. |
| Completed | Return to Live after success or checked error. | Stay consumed after success or checked error. |
| Released or expired | Reject without executing Laminar. | Reject without executing Laminar. |
| Instance failed or destroyed | Reject without executing Laminar. | Reject without executing Laminar. |

Validate the token, signature, input data and invocation context before admitting a call.
Once admitted, atomically mark an affine callback consumed **before running its body**. A
recursive invocation, a second host copy, a race or a checked exception cannot call it twice.
Rejected calls that executed no body do not consume a valid live callback. A failed token or
argument validation must not partially move callback inputs.

For reusable callbacks, admission is serialized by the owning execution context in this first
version. The language allowing repeated calls does not grant arbitrary foreign-thread access
to an allocator, scheduler or instance. Release/cancel while running prevents new invocations;
actual capture reclamation waits until the admitted invocation has completed.

For an unused affine callback, expiration/cancellation releases its captures through normal
ownership machinery without executing its body. A callback that captures a linear resource or
owned lens is `linear`, not droppable `once`; never discard that obligation under affine rules.

### Must-call functions

Add `linear` support as a separate stage after reusable and affine support. A scoped linear
callback transfers an exactly-once obligation to the hosted call. Before an ordinary success
or declared-error return, verify that it was invoked once. Zero calls is a host protocol failure;
two calls is rejected before the second body executes. A checked error from its one invocation
still counts as that invocation.

Do not permit `release` to silently satisfy a must-call obligation. A platform requiring
cancellation should take a droppable affine closure, or accept cancellation as an explicit
argument to the one required invocation. Fatal instance failure keeps the existing abandonment
and host-reclamation policy; it does not promise to run a pending callback during unwinding.

Retained linear callbacks remain unsupported until there is a lifecycle contract for surviving
entry completion with their linear captures, and an explicit unfulfilled-obligation failure at
shutdown. Double-call protection alone is insufficient to advertise that feature.

## Call-scoped lifetime and re-entry

Allocate a callback frame around each hosted call. All callback handles from that frame expire
on every return path, including checked errors and fatal exit. The registry roots their captures
while the frame or an admitted invocation needs them.

The host must invoke on the current permitted execution thread/context while that exact hosted
frame is active. Invoking after the operation returns, from another thread, from a different
instance or through an expired outer frame is rejected before running user code. No borrowed
capture becomes legal merely because the callback is scoped: retain existing checker restrictions
for the first version.

Today an ordinary entry is rejected while its instance is Running. A callback must therefore
use a **dedicated generated callback continuation**, not call an exported entry wrapper or disable
the lifecycle guard. Grant the active hosted frame a narrow invocation capability. The outer
entry stays active, and an unrelated/re-entrant exported entry still receives `LifecycleError`.

Callbacks may invoke hosted operations that in turn receive callbacks. Model this as a stack
of authorized frames and restore the previous frame and runtime context on return. Do not hold
registry locks while executing callback or host code. Re-entering the same active callback is
rejected; bounded, distinct nested callbacks are supported and tested.

On TypeScript profiles, callbacks must execute within the correct runtime/task context. Calling
`rt.runProgram` recursively is not an acceptable shortcut: it may create or finish the wrong
scheduler run. The implementation must invoke a nonsuspending continuation in the existing
context, or reject the profile until that path exists. Native profiles also remain nonsuspending.

## Errors and effects

Invocation returns a generated outcome: success, the callback's declared checked error, fatal
failure, or a callback protocol/lifecycle rejection. No Laminar exception, C unwinding or Go
panic may cross the foreign stack without conversion at the trampoline.

The host can handle a callback's checked error and continue, or deliberately translate/rethrow it
through the hosted operation's own declared error channel. Those rows need not be identical.
Keep callback error types in generated invocation outcomes even on TypeScript; exported-wrapper
restrictions must not erase the callback's checked errors.

A fatal callback poisons its owning instance. Record that state before returning to host code,
invalidate callbacks and make the enclosing hosted call return fatal even if the adapter ignores
the immediate callback outcome. Do not let a host turn a fatal callback into apparent success.
Protocol rejections have stable reasons such as consumed, expired, wrong-signature, wrong-context
and busy, execute no callback body, and remain distinct from application checked errors.

For scoped callbacks, the hosted operation's effect contract must cover callback invocation
effects as well as its own effects. Validate this inclusion in the compiler; accepting a callable
must not let an operation declared effect-free invoke an effectful closure. Initially require
closed, concrete effect sets and empty dependency rows at the callback boundary. Do not silently
capture the caller's `inject` environment; explicit environment capture needs its own design.

Retained callback authority must be recorded with the callback, not reconstructed from whatever
entry happens to be running later. The proposed first policy conservatively includes callback
effects in registration's declared contract and stores that checked grant for later dispatch.
Stage 0 for retention must prove this remains meaningful for effect checking before enabling it.
Unknown effect parameters, unresolved needs and suspending callbacks remain diagnostics.

## Retained callbacks

Retaining a callback across entry completion requires more than saving a function pointer. The
current per-entry allocation, owned-resource and task lifetimes do not provide that promise.
Implement a persistent registry owned by an explicitly supported embedded callback session.
Do not infer support from an adapter having repeatable entries; Go/native and each TypeScript
module/runtime model need their own verified implementation and capability gate.

The first retained subset is reusable or droppable affine callbacks with owned/promotable data
captures. No borrowed lenses, entry-local resource handles, owned lenses, tasks or implicit
dependency scopes may survive through a retained closure. Verify capture eligibility before
erasing its environment. Deep reachability matters; checking only the function's kind is not
enough. Promote/root all necessary captured data until invocation or explicit release.

Use registration and release rules that handle partial failure:

- Create provisional handles during registration. Same-frame synchronous invocation may use the
  scoped continuation rules, but later delivery cannot start before registration commits.
- On successful registration, commit roots for callbacks the host may retain. On failure,
  invalidate provisional handles and release unconsumed affine/shared storage. A moved affine
  callback remains consumed from the caller's perspective even if registration failed.
- Return a platform subscription/resource when cancellation is meaningful. Its consuming close
  operation invokes the generated release API; it must not maintain an unrelated handwritten
  copy of callback consumption state.
- A later invocation enters only an idle owning callback session. Never migrate a closure to a
  fresh unrelated instance. A busy session rejects invocation in the first version; hosts may
  queue events outside the runtime and retry. An admitted affine call is never retried.
- Cancel prevents future starts and reclaims storage after any admitted call completes. Callback
  invocation that unregisters itself must not deadlock or free its own active environment.
- Graceful shutdown stops new delivery, lets admitted calls finish, invalidates/releases remaining
  droppable callbacks, reports outstanding handles, then destroys the instance. Fatal shutdown
  invalidates handles and follows existing host-side recovery rules.

No native scheduler, suspended operation or implicit background thread is required: a later
callback invocation can be a synchronous event entry into the owning persistent session.
Persistent memory and callback-specific entry semantics are still mandatory compiler work.

## Compiler and adapter changes

| Area | Required work |
| --- | --- |
| `src/boundary/transfer.ts` | Recognize supported callback positions, recursively validate their concrete wire signatures, kinds, effects, needs and suspension. Keep unsupported positions explicit. |
| `src/boundary/types.ts`, validation and fingerprints | Add callback descriptors, lifetime policy, invocation outcomes and ABI version/capability checks. Existing ABI artifacts continue to reject unsupported callbacks. |
| Frontend types and signatures | Preserve ownership and function kinds; validate hosted callback effect contracts. Add lifetime metadata if needed for checked scoped/retained parameter policy and display it consistently. |
| Checked IR and verifier | Carry callback contracts, root/transfer captures correctly and independently verify callback lowering. Optimizations must keep callback bodies reachable even if Laminar never calls them directly. |
| C/Go binding emitters and lowerings | Generate typed handles, trampolines, registry/lifecycle guards, outcome conversions, allocator ownership and correct closure-environment retention. |
| TypeScript lowering/runtime | Generate the guarded facade, always-on boundary consumption state, active-runtime continuation and correct context restoration. Existing debug-only affinity checks are supplementary. |
| Profiles and manifests | Advertise callback capabilities explicitly; reject unsupported retention, suspension or direction before building. Binding files cannot rewrite checked callback signatures. |
| Artifacts and documentation | Fingerprint callback bodies/contracts and the new ABI convention, preserve importable interfaces, document generated invocation/release APIs and keep type displays explicit. |

This is an ABI extension. Do not append an unversioned raw function pointer to the current wire
subset, weaken general re-entry guards, or rely on adapters to reconstruct closure ownership.
Callbacks reuse the wire subset available at implementation time; they need not wait for every
option/union/collection feature to land.

## Implementation stages

### Stage 0 Settle invocation and ownership traces

Prototype one reusable and one affine call-scoped callback, a throwing callback, an indirect
closure with moved state, and a callback calling another hosted operation. Trace setup, admission,
consumption, completion and expiration in the reference runtime and each proposed adapter path.
Resolve pure-mode ownership, the scoped display spelling, runtime/context re-entry, effect
inclusion and allocation cleanup before fixing the ABI. Keep retained callbacks disabled.

Exit condition: written signatures, generated host calls and lifetime traces agree on every
fixture, including a malicious host that calls the affine callback twice.

### Stage 1 Validate and describe callback contracts

Implement checked callback metadata, signature display, wire descriptors, fingerprints, profile
gates and precise diagnostics. Add parser/display tests for any boundary policy syntax. Keep
execution disabled until its generated guards and trampoline are available for a profile.
No callback kind should become transferable just by deleting the current `fn` rejection.

### Stage 2 Ship scoped reusable and affine callbacks

Implement the registry, runtime continuation, all-outcome invalidation, always-on call-count
checks and typed trampolines. Add a small platform example using repeated visits and a one-shot
delivery. Support release/optimized output as well as debug output on each advertised profile;
unsupported profiles fail early. Extend the independent IR verifier and preserve existing entry
guards. Do not make this first release reusable-only if affine ownership and guards pass the
same conformance contract.

### Stage 3 Add scoped must-call callbacks

Transfer the call obligation to a hosted frame and check it on success and declared-error exits.
Exercise owned-lens/linear captures, cleanup and a host that never invokes the callback. Reject
retained linear callbacks and any profile lacking obligation enforcement.

### Stage 4 Add explicitly retained reusable and affine callbacks

First settle persistent session memory, eligible captures, effects/authority, provisional
registration and idle dispatch. Then implement lifecycle transitions, cancellation, stale-token
checks and shutdown. Add an embedded event-subscription or timer example. This stage is a
separate milestone; scoped callback support must not advertise retention prematurely.

## Validation

Use one cross-adapter corpus with the same invocation outcomes and visible call/cleanup counts.
Include ordinary, optimized and debug configurations; boundary protection must not depend on
debug mode. Extend existing boundary, runtime and platform suites with focused callback tests.

Required cases:

- A reusable closure runs zero, one and many times with its captured shared values intact.
- An affine closure with moved state runs once; the caller cannot use it again. A second call
  through either token alias, recursive call or racing foreign caller never executes its body.
- A checked callback error still consumes an affine callback. Bad arguments and refused
  lifecycle admission execute no body and perform no partial ownership transfer.
- Zero-call affine disposal releases captures. Zero-call linear completion is a protocol failure;
  both success and declared-error host returns enforce the obligation.
- Scoped tokens expire on success, checked error and fatal exit. Tokens used after slot reuse,
  cancellation, instance destruction or against another signature/instance fail safely.
- Nested host/callback frames restore context and cleanup order. Ordinary re-entrant exported
  entries remain rejected. Wrong-thread and overlapping calls fail without deadlock.
- Callback checked errors round-trip as typed outcomes; fatal callbacks poison the instance even
  when the host tries to ignore them. No exception or panic escapes the generated trampoline.
- Effectful callbacks cannot hide behind effect-free hosted declarations, and unresolved needs
  or suspending functions cannot bypass the supported subset.
- C ownership/leak checks and sanitizers exercise late calls and destroyed instances; Go race
  tests exercise admission/release; TypeScript verifies the same behavior without debug checks.
- Retention tests cover entry completion, registration failure, one later invocation, explicit
  cancellation, self-unregistration, busy-session refusal and shutdown with unused callbacks.
- Displayed and imported signatures preserve kind and lifetime. Changing a callback contract or
  body changes the appropriate artifact/cache keys.

Stage 0 should identify the exact focused test commands from the suites it extends. Run those
and the affected boundary/profile regression suites under the repository's targeted-test policy;
do not use the full repository suite as a substitute for adversarial host fixtures.

## Related and deferred work

[Return borrow annotations](../plans/return-borrow-annotations-plan.md) describe which input lenses a
returned lens retains. Callback retention describes a function value's foreign lifetime. Keep
them separate: `borrows []` does not by itself authorize keeping a closure after an entry ends.
The initial lens-free callback signature subset does not depend on that proposal landing.

Later work can cover arbitrary foreign-created function values entering Laminar, callbacks as
results or nested data, callback-to-callback parameters, borrowed/lens/resource callback
arguments, explicit dependency-context capture, retained must-call closures, suspension and
parallel invocation within one instance. Foreign-created `once` functions would need the same
ownership/token protocol on the Laminar side and a lifetime guarantee for their foreign context;
they should not be treated as an automatic consequence of outbound callback support.

Platforms remain trusted foreign code. Generated checks make contract violations diagnosable
and prevent supported API misuse from double-running Laminar code; they do not sandbox C code
that bypasses the generated ABI or corrupts memory.
