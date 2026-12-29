# Platform unions 07: `Option(t)` across the boundary

Implementation plan for [task 07](../tasks/07-boundary-option.md), following the landed plans for
[02](../done/platform-unions-02-boundary-payload-unions.md), [03](../done/platform-unions-03-boundary-lists.md) and
[04](../done/platform-unions-04-boundary-recursive-types.md).

## Outcome

These must work on all six profiles (`c-native`, `go-native`, `ts-node`, `ts-browser`,
`wasm-direct-node`, `wasm-direct-browser`):

```text
hosted lookup :: (Option(String)) ={!Read}> Option(String)
exported maybe :: (Option(String)) -> Option(String)
```

`Option` is just a declared nominal sum (`type Option(a) := [Some(a), None]`), so once the stop-gap
special case is gone it crosses through the nominal-sum machinery that 04 already built. No profile
gets an `Option`-specific wire shape, plan node, emitter branch or converter.

## Design decisions

- **Keep the nominal-sum union layout.** `Option(t)` resolves like any other nominal sum: cases
  sorted by code point, so `None` is tag 1 and `Some` is tag 2, with the nominal identity `Option`
  and `t` in the payload. There is no dedicated wire shape. The type is distinct from a structural
  `[Some(t), None]` union, as every nominal sum is.
- **Public TypeScript form stays tagged:** `{ tag: 'None' } | { tag: 'Some', items: [t] }`.
  Reject nullable `t | null`: it is not injective (`Some(None)` and `None` both become `null` for
  `Option(Option(String))`), C and Go would need different nullable representations per payload
  type, and it would require a new wire shape plus special-case conversion in every adapter. The
  tagged form is the existing TS stop-gap, so tea-ui and its hosts need no changes.
- **Public C and Go forms are the generated union forms.** Hosts use the same constructors,
  predicates and accessors as any nominal sum (`lm_u_<fp>_Some(...)`, `LmU_<fp>_Some(...)`, and the
  per-signature aliases). No `Option`-named declarations are generated; the generated bindings
  comment names the cases.
- **Remove the special case completely.** Delete `TransferPolicy.allowOption`, its
  `validate.ts` wiring and the early rejection in `resolveValue`. `Option` is validated and planned
  by the ordinary nominal-sum path on every profile. `allowNominalSums` stays as the existing
  test-only gate for nominal sums generally; `Option` gets no gate of its own.
- **Do not conflate the two external forms.** `derive schema` keeps its own option form
  (`{ tag: 'Some', value }` / `{ tag: 'None' }`) and byte format. The boundary form is the union
  form above. Document the distinction where the guide describes both.
- **Additive; no ABI or generator change expected.** The TS stop-gap already produces the
  nominal-sum identity and fingerprint for `Option`, so nothing accepted today changes.
  `DEFAULT_GENERATOR_VERSION` stays 5 and the binding-file schema stays unchanged. Advance the
  generator version only if the audit finds an existing accepted artifact whose emitted text moves.
- **Copy policy and limits unchanged.** `Option` values are deep-copied like other aggregates;
  `Option` wrapping a recursive type uses the existing `LM_WIRE_MAX_DEPTH` counter, and an
  `Option` inside a recursive type is an ordinary payload.

## Current implementation points

- `src/frontend/builtins.ts`: prelude `Option(a) := [Some(a), None]`; the cases are `Some` and
  `None` and the nominal is already in `program.nominalTypes`.
- `src/boundary/transfer.ts`: `TransferPolicy.allowOption` and the `Option` rejection in
  `resolveValue` (line 486); the nominal branch below routes to `resolveNominalSum`, which reads
  payloads with `nominalCase`. `allowNominalSums` is on by default for every profile.
- `src/boundary/validate.ts`: `allowOption: spec.profile === 'ts-node' || spec.profile ===
'ts-browser'` (line 377).
- Shared nominal-sum consumers already handle `Option`: `src/backends/{c,go}/boundary-marshal.ts`,
  `src/backend/boundary-plan.ts` (it comments that its union plan covers the prelude `Option`),
  `src/backends/ts/wire.ts`, the direct Wasm bridge
  (`src/backends/wasm/bridge.ts`), and the C/Go lowerers. The TypeScript ABI 3 reference path already
  carries `Option` values (tea-ui's `form` app).
- Existing tests and docs that pin the old rejection: `test/boundary/nominal-sums.test.ts`,
  `test/boundary/unions.test.ts`, `test/boundary/lists.test.ts`,
  `test/platforms/phase6-stage0.test.ts`, `test/platforms/phase6-extensibility.test.ts`; the
  positive TS stop-gap tests in `test/boundary/ts-recursive.test.ts`,
  `test/boundary/retained-values.test.ts` and `test/platforms/phase6-tea-ui.test.ts` already use
  the chosen public form. Guide rows: `docs/platform-author-guide.md` lines 113, 504, 524, 1007.

## Stage 0: audit the generic path (simple) — complete

Before deleting the gate, confirm there is no hidden `Option`-specific path in the lower levels,
then write the findings to `docs/plans/platform-unions-07-boundary-option.log.md`:

1. Temporarily bypass the `Option` rejection and emit and run an `Option(String)` boundary on
   `ts-node`, `c-native`, `go-native` and `wasm-direct-node`. Direct Wasm has
   its own bridge and does not convert through C, so audit it separately.
   Confirm the concrete layout on C and Go is the ordinary boxed nominal sum (no option/null
   special layout or optimization), and that the generated C/Go union declarations, helpers and
   converters are the generic nominal-sum ones.
2. Check the shapes that could expose a gap: `Option(Option(String))`, `Option` of a record/list/
   union/recursive type, `Option` in a record/list/union payload and in a checked-error payload,
   and an `Option` field inside a recursive nominal.
3. Confirm the TypeScript ABI 3 reference path still accepts `Option` without the flag (tea-ui
   already proves this) and that ABI 1/2 uses the tagged public form.
4. Confirm diagnostics for a bad payload (a resource, function or tuple inside `Option`) keep
   their existing codes and paths after the special-case branch is removed.

If any layout or emitter difference appears, revise this plan before stage 1; do not add an
`Option` branch in an emitter as a shortcut.

## Stage 1: shared boundary and validation (simple) — complete

- Remove `TransferPolicy.allowOption`, the early `Option` rejection in `resolveValue`, and the
  `allowOption` assignment in `validateBoundary`. Delete the "handled separately from lists"
  message. Keep the resource, linear and opaque checks ahead of the nominal-sum branch.
- Route `Option` through `resolveNominalSum` exactly like a user-declared nominal sum: cases
  `None`, `Some`; nominal id `Option`; payload resolved through `nominalCase` with the concrete
  type argument. Do not add a special `Option` path in `wire-graph.ts`, the marshalling plan or
  the emitters.
- Update tests that expected the old rejection to acceptance, and add
  `test/boundary/options.test.ts` for acceptance on every profile: parameter, result, record
  field, list/vector element, union payload, error payload, `Option(Option(String))`,
  `Option(Tree)` and an `Option` field in a recursive record; wrong payloads still report their
  own diagnostics at the payload path; `Option(Int)` and `Option(String)` have distinct
  fingerprints and `Option` differs from structural `[Some(t), None]`; every preexisting
  fingerprint and contract snapshot is unchanged except rows that asserted the old rejection.

Targeted checks: `bun test test/boundary/options.test.ts test/boundary/nominal-sums.test.ts
test/boundary/contracts.test.ts test/boundary/fingerprint.test.ts test/boundary/emit.test.ts`.

## Stage 2: TypeScript confirmation (simple) — complete

The TS stop-gap is now the ordinary path. Add TypeScript runtime and declaration coverage in
`test/boundary/ts-options.test.ts` (extending the `ts-recursive` harness):

- round trips of `Some` and `None` for `Option(String)` and a record payload; `Some(None)` versus
  `None` for nested options; `Option` in lists, records, unions and error payloads; `Option`
  wrapping a recursive `Tree` at and over the depth cap.
- invalid host input rejected with ordinary paths: unknown tag, `items` on `None`, wrong payload
  type and arity; mutate the host input after the call and the result after another call to pin
  copying; check the generated `.d.ts` compiles with `tsc --strict` and narrows on `tag`.
- Confirm both ABI 1/2 and ABI 3 (`ts-node`, `ts-browser`) compile and run the module; update the
  stop-gap comments in `ts-recursive.test.ts` and `phase6-tea-ui.test.ts`. No tea-ui host changes.

Targeted checks: `bun test test/boundary/ts-options.test.ts test/boundary/ts-recursive.test.ts
test/platforms/phase6-tea-ui.test.ts`.

## Stage 3: C conversion coverage (simple) — complete

Expect no converter change: the nominal-sum C path already handles `Option`'s boxed union layout.
If stage 0 found a real gap, fix the shared nominal-sum conversion rather than branching on the
name `Option`. Add `test/boundary/c-options.test.ts`, compiled and run as a real C host under
ASan/UBSan with optimization off and on:

- round trips of `Some`/`None`, nested options, options in records/lists/error payloads, an
  `Option(Tree)` at and over the depth cap; host input freed before the call ends and producer
  outcome released before reading the result.
- invalid tag, a `Some` with a missing/invalid payload, and partial cleanup on a bad value deep in
  an option/list structure (no leak under ASan); NULL pointer where a value is required rejected
  as `LM_CONV_INVALID`.

Targeted checks: `bun test test/boundary/c-options.test.ts` (both optimization settings).

## Stage 4: Go conversion coverage (simple) — complete

Expect no converter change; any gap belongs in the shared nominal-sum Go conversion. Add
`test/boundary/go-options.test.ts` running a real Go host:

- round trips of `Some`/`None`, nested options, options in records/lists/unions/error payloads,
  an `Option(Tree)` at and over the depth cap; mutating the host value after the call and the
  returned value after another call; invalid tag and payload reported as validation failures with
  the hole/panic classification unchanged; nil returned values where a value is required handled
  by the existing validation rules.

Targeted checks: `bun test test/boundary/go-options.test.ts`.

## Stage 4b: direct Wasm conversion coverage (simple) — complete

Expect no bridge change if stage 0 found none. Add the same round trips, depth cap and invalid-value
cases for `wasm-direct-node`, following `test/boundary/recursive-conformance-direct-host.ts`.
`wasm-direct-browser` uses the same bridge and loader, so one browser smoke case is enough.

## Stage 5: conformance on all six profiles (simple) — complete

Add `test/boundary/option-conformance.test.ts` with a shared corpus and per-profile hosts,
mirroring `recursive-conformance` and `list-conformance`. Native and Node profiles execute it,
browser profiles use the existing browser harness, and a missing toolchain is `UNAVAILABLE` (never
parity); `LAMINAR_REQUIRE_OPTION_CONFORMANCE=1` makes it a failure. The transcript covers the
task's done-when: a hosted operation taking and returning `Option(String)`; `Some` and `None`;
`Option(Option(String))` distinguishing `Some(None)` from `None`; options inside records, lists,
unions and checked-error payloads; an option wrapping a recursive type and an option inside one;
an invalid host value; and ownership after the producer releases.

Also move the `Option` probes in `test/platforms/phase6-stage0.test.ts` and
`test/platforms/phase6-extensibility.test.ts` from "ok on TS only" to accepted on every target.

Targeted checks: `bun test test/boundary/option-conformance.test.ts
test/platforms/phase6-stage0.test.ts test/platforms/phase6-extensibility.test.ts`.

## Stage 6: documentation and completion (simple)

- `docs/platform-author-guide.md`: the table row at line 113 becomes accepted on all profiles; the
  "what still needs compiler work" row at line 504 is removed or becomes supported; update the
  "staying inside the subset" advice (line 524) and the ABI 3 availability note (line 1007); add
  `Option` to the nominal-sum section spelling out the tag order, public forms and the difference
  from the `derive schema` option form.
- `docs/tasks/README.md`: mark 07 landed and link the plan/log. `docs/tasks/07-boundary-option.md`
  already links the plan; mark its status when the work lands.
- Refresh only snapshots affected by the old rejection; confirm no unrelated generated output or
  fingerprint moved. Move the plan and log to `docs/done/` with the phase checklist complete.

Suggested final checks (never the full suite):

```sh
bun test test/boundary/options.test.ts test/boundary/nominal-sums.test.ts test/boundary/contracts.test.ts
bun test test/boundary/fingerprint.test.ts test/boundary/emit.test.ts test/boundary/ts-options.test.ts
bun test test/boundary/c-options.test.ts test/boundary/go-options.test.ts test/boundary/option-conformance.test.ts
bun test test/boundary/recursive-conformance.test.ts test/boundary/list-conformance.test.ts
bun test test/platforms/phase6-tea-ui.test.ts test/platforms/phase6-stage0.test.ts test/platforms/phase6-extensibility.test.ts
```

## Order and risks

Stages run in order: 0 gates the rest, 1 is the shared change, 2 to 4b are independent per-profile
coverage, 5 is the cross-profile gate and 6 closes out. There are no dependencies on tasks 05/06.

- **A hidden `Option`-specific lowering or optimization path** on C, Go or direct Wasm would make the
  generic nominal-sum conversion disagree with the concrete layout. Stage 0 checks this before
  the gate is removed and before any profile tests rely on it; the fix, if needed, is in the
  generic nominal-sum path.
- **Test expectations pinned to the old rejection** are scattered across unit and platform
  suites; stage 1 and stage 5 list each file so a sweep does not miss one.
- **Two external forms.** Do not "fix" the boundary to match the `derive schema` option form or
  vice versa; they are separate contracts and both are documented.
- **Depth and ownership through options wrapping recursive values** must use the existing counter
  and arena/owner rules unchanged; the C and conformance suites cover the cap and release
  ordering.
