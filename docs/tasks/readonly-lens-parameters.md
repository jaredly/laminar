# Accept read-only `~T` parameters at the boundary

Status: open. From the [declarative UI note](../spikes/declarative-ui.md#signatures-the-boundary-rejects).

## Problem

ABI 3 accepts `mut ~T` and rejects `~T` with `boundary/lens`. So an entry that only reads the model has to ask for a
writable lens, and the host has to lend the model for a pure read:

```text
platformView :: (mut ~Model) ={![]}> View(Model)    // should be (~Model)
fn platformView(mut ~model) { view(~model) }
```

```ts
const place = program.values.borrow(model);
const tree = program.platformView(place);
model = program.values.finish(place);
```

The alternative, a plain `Model` parameter, compiles and is unsafe for a host that updates the model in place. The
view may keep parts of a shared value, in a handler's captures for example, and a later update would change them.
Reading through a lens copies what the program keeps.

The diagnostic is also misleading: it says only a "borrow of storage (`~T`, same read and write type)" can cross, and
`~T` is what the author wrote.

## Goal

`~T` is accepted on ABI 3 in the places `mut ~T` is: exported entries, hosted operations, and the parameters of
function values. The declaration tells the host that the callee will not write.

## Design question

What does the host pass?

- **The value itself (recommended).** `platformView(model)`, with the generated entry wrapping it in a lens. There is
  nothing to give back, so `borrow` and `finish` have no purpose. The generated type can be `Readonly`-style or plain
  `T`, with the mode in the doc comment like the others.
- **A read-only place**, `LmBorrowRead<T>`. Closer to `mut ~T`, but it keeps a ceremony that does nothing.

The first needs a wrapper wherever a `~T` crosses. Entries and hosted operations already have generated glue.
A function value does not, because it [crosses as itself](../done/ts-boundary-functions-plan.md#design-decisions), so its
`~T` parameter would have to stay a lens. Either accept that difference and document it, or leave function values out of
the first version. The UI design does not need them.

## Work

- `referenceBorrow` in `src/boundary/transfer.ts` decides what is admitted. Give a read-only borrow its own ownership
  (`read`, beside `borrowed`) so the bindings, the fingerprint and diagnostics can tell them apart. Existing
  fingerprints must not move.
- Generate the entry and hosted-operation glue, and the declarations in `src/backends/ts/boundary-bindings.ts`.
- Correct `lensMessage`: say `mut ~T` where it means a writable borrow. This is worth doing even if nothing else is.
- Update the ownership table in the
  [platform author guide](../platform-author-guide.md#ownership-and-borrows).

C and Go have ABI 3 too, and reject `~T` as TypeScript does. There it would be a pointer that the program only reads.

ABI 1 and 2 and Wasm keep rejecting it here. Their values are copied, so `~T` could be accepted there as a
plain copied input, which would let one contract serve every backend. Decide that with
[values and functions across C, Go and Wasm](../done/tasks/native-boundary-lending.md).

## Done when

- An entry `(~Model) ={![]}> View(Model)` builds for `ts-node` and `ts-browser`, ordinary and optimized.
- A test keeps part of the model in a returned closure, updates the model in place, and sees the old part unchanged.
- Changing `~T` to `mut ~T` or `T` changes the fingerprint, and `own ~T` and lens results are still rejected.
