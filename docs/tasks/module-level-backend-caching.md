# Reuse inferred and lowered modules between compiles

Status: open, needs a design. Follows from
[number to string in Laminar](../done/number-to-string-in-laminar.md).

## Problem

Checking, typed lowering and optimizing are cached per definition. After that, the C, Go and Wasm
pipeline works on the whole program: representation inference, concrete lowering and emission run
again for everything whenever anything changes. `EmitCache` helps only when the whole program is the
same.

The formatter that shows a Float (`laminar:float-display`) makes this visible, since it is added to
every program that shows one and is the same each time. For a one-line program compiled to Go, in a
warm process on one Windows machine:

| Stage | Shows a Float | Shows an Int |
| --- | --- | --- |
| Specialize | 5 ms | 4 ms |
| Infer representations | 47 ms | 1 ms |
| Lower to concrete IR | 64 ms | 1 ms |
| Emit Go | 34 ms | 1 ms |

In a fresh process the same three stages cost about 600 ms, as nothing is warm. C and Wasm were not
timed. The other bundled libraries and unchanged user modules have the same problem in principle; how
much they cost has not been measured.

## Goal

Infer, lower and, if it pays, emit a module once, and reuse the result in every program whose use of
it is the same. Keep it in memory first, then on disk, so that a new process benefits too.

The unit of reuse is a module's specialized functions, not its source: a generic function has
different code for each set of types, and those come from its callers. The formatter is the easy first
case. It is not generic, takes no functions, and has two fixed entry points.

## What depends on the whole program today

Four programs that show a Float were compared after lowering to Go: a one-line one, one that calls a
function of its own, one that passes `(Int) => Int` functions around, and one that passes
`(Float) => String` functions around.

- **Inference gave the formatter the same 20 variants in all four.** Only the work is repeated.
- **Code names change with every program.** `codeKey`, `wrapperKey` and `entryKey` contain `graphKey`,
  a hash of all the program's variants and callable contracts. Apart from these names, the formatter's
  lowered code was the same in the first three programs.
- **A record for a function type depends on how the whole program calls that type.** Every function
  value of one type has the same record, with a code pointer for each call shape that some indirect
  call uses. In the fourth program, calling a `(Float) => String` through a parameter added an
  `invoke0` field. That changed one layout in the formatter, where `display` calls a helper of the same
  type: even a direct call first makes a callable value (`make-callable`). If direct calls did not,
  the formatter would not have this dependency. See
  [function record layouts](function-record-layouts.md).

Other program-wide inputs that a design has to account for:

- `RepresentationAnalysis.callables`: the functions that can be a value of each type. An indirect call
  inside a module goes to all of them, including ones from other modules.
- `errorTypes`, which reads what every function type throws from the whole program.
- `canonicalLensPolicies`, and the options `specializeLenses`, `replaceable` and `lendsAlways`.
- Layout definitions, derived from every constructor that the program imports.
- Names that the emitters give out in order, and facts they read across units. The comment at the top
  of [`src/emit-cache.ts`](../../src/emit-cache.ts) explains why output is not cached per definition.

## Suggested shape

1. **Make names stable.** Name code and wrappers by what they depend on, not by the whole program.
   This is needed for everything below. The verifier recomputes the names, so it changes too.
2. **Say what a lowered module needs and provides**: its code, layouts, ABIs and wrappers, and the
   callable types, error types and layout definitions it read. A cached module is used only if those
   have the same answers in the new program.
3. **Seed inference and lowering with cached modules** and merge their tables. Start with the
   formatter, then the other bundled libraries, then user modules.
4. **Decide on emission from measurements.** Reusing emitted text or Wasm also needs stable names in
   the emitters, and Wasm function and type indexes would have to be relocated.
5. **Store it on disk**, following the [phase-owned cache rules](../architecture.md#phase-owned-caches):
   each phase owns its key and codec. Keys include the compiler version, the target and the options above.

If a module reads the members of a function type that other modules also use, falling back to
recomputing it is fine at first. Measure how often that happens before doing anything cleverer.

## What this does not cover

Checking and optimizing the formatter takes about another 580 ms in each new process (about 430 ms
and 150 ms). That happens before inference. `checkLibrary` in `src/bundled-members.ts` does not use the
checked-item store, for this library or the other bundled ones, so it is a smaller, separate fix. A disk
entry for the lowered formatter could avoid this cost too, but only if it can be found and used without
the checked library. Today `ConcreteProgram.semantic` carries the library's units, and the verifier
reads them.

## Done when

- A second program that shows a Float does not infer or lower the formatter again in the same process,
  and neither does a new process with a warm disk store.
- Output is byte-for-byte the same with and without the cache, over every example and for C, Go and
  Wasm. `test/emit-cache.test.ts` does this for the whole-program cache.
- Tests cover a module whose cached result must not be used, such as the `(Float) => String` program
  above, a new function of a type that the module calls, and a changed error type.
- The table above is measured again, for first and later compiles and for all three backends, with at
  least one larger program made of several modules.
- Programs that gain nothing from the cache do not compile noticeably slower.
