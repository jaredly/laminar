# Lower mutual tail calls to loops in Go

This plan implements [Mutual tail calls become loops](../done/tasks/mutual-tail-calls.md). A
connection should be able to alternate between `guestLoop` and `roomLoop` without adding a Go
stack frame or allocating dispatcher state on each transition.

## Design decisions

- Group capture-free, named top-level functions from the same Laminar source module that
  are emitted together. Use concrete function identities after specialization, so different
  instances of the same source function stay distinct. Cross-module, indirect, adapter and
  external calls remain ordinary calls. Keep mutual lowering disabled for hot-reload builds
  so a transition still checks the destination's current version.
- Build strongly connected components from eligible direct tail edges. A component with two
  or more members gets one private dispatcher with a state tag and typed argument slots.
  Keep the original signatures as entry wrappers. Calls that do work after returning still
  enter through those wrappers and get their own activation.
- Members can have different parameter counts, names and representations. Require one
  concrete success-result layout and one checked-error convention and layout for the whole
  component. This covers unit, value and checked returns, including a value returned from a
  different member than the one entered. An incompatible edge stays a call. Include hidden
  ABI arguments such as the Go task context in the transition when present.
- Ship Go first. C shares the tail-position matcher, but its dispatcher would also have to
  preserve ownership transfers and rule out pointers into any frame being reused. Treat C
  mutual lowering as a follow-up and regression-test C's current self-call lowering here.

## Phase 1 — Extract tail-site matching (complex)

- Refactor the finished-statement traversal in
  [shared tail calls](../../src/backend/imperative/tail-calls.ts) so it can identify a tail
  site and supply a replacement for the recognized suffix. Keep recognition and rewriting
  on the same traversal. Retain the existing single-function loop builder for the C and Go
  self-call paths.
- Preserve the existing shapes for unit statements, result assignments through nested
  `if` and `match`, and exact forwarding through result fields or checked-error branches.
  Preserve suffixes that still drop a value, restore a lens, use or convert a result, or
  catch or translate an error. Only fold result destructuring when the existing matcher
  proves it reconstructs exactly what the callee returned.
- Keep the existing self-call suites green and add a matcher regression if the new API can
  discover a site it would fail to rewrite.

## Phase 2 — Discover eligible Go groups (complex)

- In [Go function lowering](../../src/backends/go/lower/functions.ts), collect candidate
  bodies after `placeLocals` has placed writebacks and finalized checked results, and
  before `loopSelfTailCalls` changes the body shape. Carry the concrete identity, source
  module, parameter descriptors and return ABI from lowering. Use the mapped generated
  callee name to resolve a direct call to its concrete identity, with no inference from a
  source name or a function value. Exclude constants, generated entries, and candidates
  whose source provenance or target cannot be established.
- Reuse the eligibility checks in the [Go tail-call dialect](../../src/backends/go/tail-calls.ts).
  Exclude a body with `defer`, a parameter captured by a closure or whose address is taken,
  an environment parameter, or an unsupported signature. Check argument counts and return
  compatibility before adding an edge. Build components in stable concrete function order
  and keep the original self-call path for functions outside mutual groups.
- Test that a one-way tail edge or a cycle completed only by a non-tail or ineligible edge
  creates no group. Cover a three-member cycle, an incompatible result or error ABI, and
  two concrete instances of a source definition. Verify the hot-reload path still uses its
  current forwarding prologues.

## Phase 3 — Emit wrappers and the dispatcher (complex)

- Each wrapper passes its state tag and arguments into the dispatcher and forwards the
  return unchanged. Allocate one fixed set of typed Go slots per dispatcher invocation.
  Keep the slots in backend storage and carry already-lowered ABI arguments individually,
  including any eligible lens arguments.
- Use a labeled `for` with a state `switch`. Each case binds only its own parameters and
  runs the original body in its own scope. Keep fresh locals on each iteration and handle
  unused parameters when turning them into Go locals. Allocate synthetic names that cannot
  shadow an identifier in a moved body. Clear consumed pointer-bearing slots once their
  values are bound, so inactive states cannot retain old payloads.
- On an eligible edge within the group, evaluate the complete argument list in the existing
  Go evaluation order before writing any destination slot. Store the arguments in parallel,
  set the tag, and continue the dispatcher loop. Include eligible self edges of group
  members. Base-case returns and actual throws use the original statements and common ABI.
  Leave all other call sites and their surrounding statements intact.
- Register the dispatcher before [Go reachability pruning](../../src/backends/go/reachable.ts).
  Give wrappers a dependency on the dispatcher and carry the moved bodies' dependencies
  on types, imports, helpers and remaining calls to it. The reference graph is conservative.
  It can retain an extra wrapper, and it must keep a wrapper still called from a moved body.
  Check both standalone and platform emission with a fixture where only one member is
  reached from the entry and another member needs a helper or import.

## Phase 4 — Verify semantics and resource use (complex)

- Extend [shared tail-call tests](../../test/tail-calls.test.ts) and use
  [Go-specific tests](../../test/go/tail-calls.test.ts) for emission and runtime probes.
  Add a deterministic go-chat-shaped fixture with guest and room handlers, repeated
  transitions under `if` and `match`, permuted arguments, different parameter lists and an
  intermediate value. Assert both wrappers can be entered and that eligible transitions
  inside the dispatcher are loop jumps. Compare short runs with the reference evaluator.
- Exercise successful unit and non-unit returns, plus unit and value checked returns. Throw
  from a late state and assert that the entry caller sees the original error. Use observable
  effects in the short fixtures to verify that cleanup, lens restoration and non-tail
  result use still run when an edge stays a call. Cover rejected Go bodies with backend
  statement fixtures where a source program cannot express the condition directly.
- Run at least 1,000,000 transitions in the compiled Go fixture. In an isolated Go test
  process, use `runtime/debug.SetMaxStack` with a cap generous for the harness but far below
  what a million recursive frames require. Use an allocation-free input and iteration body,
  warm up the harness, and compare allocated bytes or allocation counts for short and long
  runs to catch per-transition allocation even if garbage collection would hide it in live
  heap measurements. Assert the returned value or digest in the resource probe as well.
- Run the three targeted lanes below. Confirm that the compiled cases executed with the
  required toolchains present.

```sh
bun test ./test/tail-calls.test.ts ./test/go/tail-calls.test.ts
bun run test:go ./test/tail-calls.test.ts ./test/go/tail-calls.test.ts
bun run test:native ./test/tail-calls.test.ts
```

## Phase 5 — Document the guarantee (simple)

- Update the [compiler notes](../done/compiler.md#self-tail-calls) and the recursion section
  of the [language guide](../language-guide.md) with Go's constant-stack behavior for
  eligible mutual tail cycles, the lowered cleanup rule, and the module, ABI and hot-reload
  limits. Record the C follow-up and the frame-lifetime reason in the task.
