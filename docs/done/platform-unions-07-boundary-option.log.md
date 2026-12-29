# Platform unions 07: stage 0 audit log

Stage 0 of [the plan](platform-unions-07-boundary-option.md): audit the generic path before the
`Option` gate is removed. No source change is kept. The only temporary edit was one guard in
`src/boundary/transfer.ts` (`if (false && name === 'Option' && !policy.allowOption)`), used to
emit and run an `Option(String)` boundary, and it was reverted with `git checkout` before this log
was written (`git status` clean for `src/`).

Scratch programs lived in `/tmp/claude-0/s/315342875894/scratchpad/` (`corpus.ts`, `emit.ts`,
`run.ts`, `hosts/c/main.c`, `hosts/go/main.go`, `hosts/ts/{host,driver}.ts`, `hosts/direct/driver.mjs`,
`direct-run.ts`, `corpus-control.ts`, `diag.ts`, `diag-ctl.ts`, `shapes.ts`, `abi3-out/driver3.ts`).

## Corpus

The boundary program used for the runs (ABI 1 unless stated):

```text
alias HostError = [Broken(Option(String))]
type Lookup = {}
impl Lookup {
    type Tree = [Leaf(Option(Int)), Branch(List(Option(Tree)))]
    type Rec = { name: Option(String), kids: List(Option(Int)) }
    echo :: (Option(String)) => Option(String)      (hosted)
    nest :: (Option(Option(String))) => Option(Option(String))   (hosted)
    failing :: (Int) ={HostError}> Int               (hosted)
}
appEcho / appNest / appTree (identity on Option(Tree)) / appRec (identity) / appFailing (try/catch
into [Fine(Int), Broke(Option(String))])
```

Each host calls every export, and the hosted operations print what they receive. The C, Go and
TypeScript hosts are small programs written for this audit, not the recursive-conformance hosts.

## 1. Emission and execution

Commands: `bun emit.ts <profile> <dir>` (emission) and `bun run.ts <profile> <hostdir> [opt] [san]`
(assemble with `assembleArtifact`, run with `runArtifact`). Direct Wasm: `bun direct-run.ts [opt]`.

| Profile                           | Emitted      | Assembled and run                                                                                                               | Observed output                           |
| --------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `c-native`, -O0                   | yes, 6 files | yes, exit 0                                                                                                                     | see transcript below                      |
| `c-native`, -O2                   | yes          | yes, exit 0                                                                                                                     | identical transcript                      |
| `c-native`, -O2 with ASan/UBSan   | yes          | **not run**: clang's ASan/UBSan static runtime is not installed (`libclang_rt.asan_static-x86_64.a` missing), so the link fails |                                           |
| `go-native`, optimizer off        | yes, 4 files | yes, exit 0                                                                                                                     | identical transcript                      |
| `go-native`, optimizer on         | yes          | yes, exit 0                                                                                                                     | identical transcript                      |
| `ts-node` (ABI 1)                 | yes, 5 files | yes, exit 0                                                                                                                     | identical transcript (tagged public form) |
| `wasm-direct-node`, optimizer off | yes, 5 files | yes, run under Bun via `loader.mjs` (not under Node)                                                                            | identical transcript                      |
| `wasm-direct-node`, optimizer on  | yes          | yes                                                                                                                             | identical transcript                      |

The transcript is the same on c-native (both optimizer levels), go-native (both), ts-node and
wasm-direct-node (both). The `nest` result line is not the same everywhere, because each host
chooses its own return value for `Some(None)`: the C and Go hosts return `Some(None)`, and the
TypeScript, direct Wasm and ABI 3 drivers return `Some(Some("inner"))`. In every profile the host
received `Some(None)`, so the argument side is the same. The lines below are the C transcript:

```text
echo None -> Some("from-host")          (host saw None)
echo Some(hi) -> Some("from-host")      (host saw Some("hi"))
nest Some(None) -> Some(None)           (host saw Some(None); C and Go host logic)
tree Some(Branch) -> Some(Branch[None, Some(Leaf(Some(7)))])
rec -> Rec{name: Some("x"), kids: [None, Some(2)]}
failing 1 -> Broke(Some("boom"))
done
```

The TypeScript, direct and ABI 3 transcripts differ only on that `nest` line
(`Some(Some("inner"))`), which follows from their host logic. The ts-node `nest` value is printed
through a JSON helper, so the text there is `Some({"tag":"Some","items":["inner"]})`.

Not run: ts-browser, wasm-direct-browser (not in the stage 0 list; ts-browser was emitted, see 4).

## 2. Layout and generated code

Compared against a control program with a user-declared nominal sum, `type Maybe(a) = [Some(a), None]`
inside `impl Lookup`, with the same operations and the same shapes. Normalised by replacing the
64-hex identities and the `Option`/`Maybe` names.

- **C boundary header** (`laminar_generated/bindings.h`): identical to the control after name
  normalisation (zero differing lines). Case tags are code-point ordered: `None = 1`, `Some = 2`.
  Payloads are `lm_view` for `String`, and a `const <Tree> *` pointer for `Option(Tree)`, the
  existing recursive mechanism, not a special layout.
- **C program layout** (`program.c`): `struct Option_String { uint32_t tag; union { String v0; Unit v1; } as; }`
  with `Some = 0`, `None = 1` (declaration order), identical in structure to the control's
  `Lookup_u2e_Maybe_String`. Compared after masking identifiers: the only residue is generated
  helper counters (`lm_in_string_2` vs `lm_in_string_8`).
- **Go boundary** (`bindings/bindings.go`): identical to the control after normalisation
  (`sort` + name masking: zero differing lines). Generic `LmU_<fp>` structs with `Case`, `C1V0`/`C2V0`
  fields and `_Some`, `_None`, `__Get_Some`, `__Is_Some` helpers.
- **Go program** (`bindings/program.go`): same shape as the control; differences are generated
  counters only.
- **No `Option`-named declaration** on the ABI 1 boundary on C or Go; the names are `lm_u_<fp>` and
  `LmU_<fp>`.
- **Boundary tags versus program tags**: boundary `None = 1, Some = 2` (code-point order), program
  `Some = 0, None = 1` (declaration order). This is the generic behaviour for any nominal sum; the
  control shows the same split.

## 3. Shapes (plan item 2)

| Shape                                                        | Covered by                                               | Result                                                                                                                                                                                        |
| ------------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Option(Option(String))`                                     | `nest` (hosted and exported)                             | run on C, Go, TS, direct: the host received `Some(None)` in each; `Some(None)` and `None` stayed distinct through the boundary (the value each host returns is its own choice, see section 1) |
| `Option` in a record                                         | `Rec.name`                                               | run on all four                                                                                                                                                                               |
| `Option` in a list                                           | `Rec.kids: List(Option(Int))`                            | run on all four                                                                                                                                                                               |
| `Option` in a union payload                                  | `appFailing` result `[Fine(Int), Broke(Option(String))]` | run on all four                                                                                                                                                                               |
| `Option` in a checked-error payload                          | `HostError = [Broken(Option(String))]`                   | run on all four (host declared error; `Broke(Some("boom"))` on the export)                                                                                                                    |
| `Option(Tree)` at or over the depth cap                      | `appTree`                                                | **not run at the cap**; only a small tree was run                                                                                                                                             |
| `Option` field inside a recursive nominal                    | `Tree.Leaf(Option(Int))`, `Branch(List(Option(Tree)))`   | run on all four                                                                                                                                                                               |
| `Option` of a record, of a list, of a union (direct payload) | `shapes.ts`                                              | **emit only** on the four profiles, no run                                                                                                                                                    |
| `Option` of a resource                                       | not checked                                              | not checked                                                                                                                                                                                   |

## 4. Diagnostics for bad payloads (plan item 4)

`diag.ts` and `diag-ctl.ts`, validation only, through `buildBoundaryFixture(...).validate()`.

- `Option((Int) => Int)`: `boundary/unresolved-parameter` at `signature`, and
  `boundary/function-field` at `parameter 0,case "Some",payload 0`. The same on c-native, go-native,
  ts-node and wasm-direct-node, and the same for a user nominal sum `Lookup.Maybe((Int) => Int)` on
  c-native and ts-node.
- `Option((Int, String))`: `boundary/unsupported-tuple` at `parameter 0,case "Some",payload 0`, the
  same on the four profiles and for the user nominal sum.
- `Option(())` and `Option(Option((Int) => Int))`: the function case as above; `Option(())` validates.
- Resource payload: not checked (needs an authorised resource fixture).

Before the bypass, C and Go refused every `Option` with `boundary/unsupported-nominal` before the
payload was looked at, so there was no earlier code for bad payloads on those profiles. TypeScript
ABI 1 already reached the payload check, and its codes are the ones listed here.

## 5. ABI and the reference path (plan item 3)

- **ABI 1, TypeScript** (ts-node): tagged public form, `{tag: 'None'}` and `{tag: 'Some', items: [v]}`,
  as in the run above. ABI 2 was **not run**.
- **ABI 3, TypeScript reference path** (`createProgram(hostOperations)`): run with the temporary
  bypass active. The bypass was not needed for this path, because `allowOption` is already true for
  the reference interface (`validate.ts:367`). Operations took engine values and the program was
  called with `appEcho`, `appNest`, `appFailing`, `appRec` (`abi3-out/driver3.ts`). Output:
  `Some("from-host")`, `Some(Some("inner"))` (host logic), `Broke(Some("boom"))`, and the record round
  trip with `Some(2)` intact.
- **ABI 3, C and Go reference layout**: emitted for C (`abi3c-out/.../bindings.h`): published
  nominal layouts `lm_Option_String` with `LM_Option_String_Some = 0`, `None = 1` (declaration
  order). Identical in shape to the ABI 3 control `lm_Lookup_Maybe_String`. Not run.
- **Existing tests at HEAD** (run individually, no change): `test/boundary/c-hosted-operations.test.ts
-t 'keeps the names of a platform'` and `test/boundary/go-hosted-operations.test.ts -t 'keeps the
names of a platform'` both pass. Those tests use ABI 3 and already emit `lm_Option_Probe` and
  `Option_Probe`. So ABI 3 on C and Go already accepts `Option` at HEAD; the rejection in
  `transfer.ts` only affects the copying ABI 1/2 path. The plan's wording "the copying C, Go and
  Wasm boundaries keep refusing it" matches this, but the plan does not say that the reference
  layouts on C/Go are already the published `lm_Option_*` names.
- Go ABI 3 layout was **not inspected**; only the existing test run above.

## 6. Surprises and gaps (not fixed)

1. **ABI 3 plain-value host adapter refuses `Option`.** `src/backends/ts/boundary-host-adapter.ts`
   generates `host-adapter.ts` for ABI 3 TypeScript (emitted for `ts-browser` ABI 3 here). Its plan
   for each hosted operation is built by `src/browser-host-plan.ts`, which refuses every nominal
   sum that is not a plain wrapper. The emitted file says:
   `"unsupported": "hosted operation Lookup.echo, parameter 1: this type has no plain form (Option(String))"`
   and `createHostOperations` throws `TypeError` when a host implements such an operation. The
   user nominal `Maybe` gets the same refusal, so it is the generic declared-sum refusal, not an
   `Option` branch. The ABI 3 reference `createProgram` path (above) is unaffected. Whether
   `Option` must work through the plain adapter is a decision for the plan; it is not stated there.
   ts-node ABI 3 was not emitted, so I do not know whether it also produces the adapter.
2. **Option-named code outside the boundary** (none is boundary-specific):
   - `src/backends/go/lower/natives.ts:193-194`: `stringStripPrefix` refuses a boxed `Option` payload
     (`'Option payload must be stored by value'`). It decides by variant boxing, not by name. An
     `Option(String)` payload is stored by value, so it does not trigger.
   - `src/backends/c/lower/natives.ts:231` and `src/backends/wasm/lower/natives.ts:341`: the same
     `stringStripPrefix` native looks up the `Some`/`None` tags by name. Generic over case names.
   - `src/typed-ir/lower-typed.ts:949-953`: schema default values for `option`, a frontend/IR path,
     not the boundary.
   - `src/backends/lean/emit.ts`, `src/backends/ts/repl-value.ts`: other backend and REPL, not
     relevant to the six profiles.
3. The `src/boundary/transfer.ts` gate (`TransferPolicy.allowOption`) and its one use in
   `src/boundary/validate.ts:367` are the only `Option` special case in the boundary path. Stage 1
   removes them.

## Not checked

- ASan/UBSan C run (runtime library missing in this sandbox).
- ABI 2 on any profile.
- Go ABI 3 layout and runtime; ts-node ABI 3 emission.
- ts-browser and wasm-direct-browser runs; ts-browser emission under ABI 1 was checked (files only).
- Option of record, list and union as a direct payload: emitted only.
- Option at the depth cap, and an invalid host value (wrong tag, wrong payload): not run.
- Resource payloads and the diagnostics for them.
- Whether the `c-hosted-operations` and `go-hosted-operations` names tests pass after stage 1; they
  were only run at HEAD.
- No full test suite was run.

## Conclusion for stage 1

No `Option`-specific wire shape, plan node, emitter or converter was found on the copying paths
(C, Go, direct Wasm, TypeScript ABI 1): the generated declarations, layouts and converters are the
generic nominal-sum ones. The plan's design holds for those paths. Open question for stage 1 or
the plan: item 1 above (the ABI 3 plain adapter refuses every sum, `Option` included).

## Resolution (stage 6)

- Open item 1 (ABI 3 plain-value adapter refuses declared sums, `Option` included): kept as the adapter's
  documented limit, not a code change. The guide's "Option at the boundary" section states it; the reference
  `createProgram` path is unaffected.
- Items 2 and 3: no `Option` special path remains. `TransferPolicy.allowOption` and its use in `validate.ts` were
  removed in stage 1 (`d68f8230`).
