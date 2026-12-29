# Unboxed records

A named record is stored by value unless it can hold itself. Today it goes on the heap as soon as
it holds any other named type.

Status: not started. Written 2026-12-29 against `383548d`.

## Why

Most records are already by value on C. Named records that hold other named types are not, and
every named record carries a tag that nothing needs.

| Record | C layout today |
| --- | --- |
| Structural, like `{x: Int, y: Int}` | A struct, by value |
| Named, with only scalar and `String` fields | By value, plus a `uint32_t` tag (8 bytes with padding) |
| Named, holding any named type, `Vector`, `List` or `Option` | A reference-counted heap box, plus the tag |

The last row comes from `deriveNominalLayoutDefinitions` in
[`layout-definitions.ts`](../../src/concrete-ir/layout-definitions.ts). It boxes any payload that
mentions a named type. That keeps recursive types finite, but it catches far more than those. So
declaring a `Vec2` and putting it in a `Body` costs a heap allocation for every body:

```laminar
type Vec2 = {x: Float, y: Float}
type Body = {pos: Vec2, vel: Vec2}
```

## What a trial showed

The test program updates `pos` by `vel` through a lens for a `Vector` of 100,000 bodies, 200
times. Times are the best of 5 runs at `-O2`. Memory is for 2,000,000 bodies over 2 frames.

| Version | clang 18 | gcc 13 | Memory (clang) |
| --- | --- | --- | --- |
| Today | 62 ms | 430 ms | 154 MB |
| Box only recursive records | 42 ms | 212 ms | 108 MB |
| Also drop the tags | 22 ms | 23 ms | 63 MB |
| `Vec2` as a structural `alias`, today | 30 ms | 30 ms | 78 MB |

The second row is a small trial change to the layout rule. For the third, the tags were removed
from the generated C by hand, so treat it as what the emitter change could reach.

With the trial change, the C tests, the corpus and several record suites gave the same results as
without it. A wider boundary, Go and Wasm run found three kinds of difference:

- Snapshot text.
- Host tests that compare box pointers. Some suites did not run until those comparisons were
  removed in a scratch copy.
- `lends_shared`, a test of a host that breaks a lending rule.

The typecheck and the tests that need npm packages were not run.

[Asteroids](../../examples/platforms/game-2d/apps/asteroids.lm) is unlikely to get visibly faster.
Its entities are already by value, so only the tags matter to them (`Boid` 40 to 32 bytes,
`Asteroid` 64 to 56, `Bullet` 48 to 40). Its `State` is boxed, but there is only one per game.

## Design decisions

- **Box a record only if it can hold itself by value.** Follow by-value edges through named types,
  including type arguments that are stored inline. `type Node = {next: Option(Node)}` stays boxed.
  Recursion through a `Vector` or a `List` needs no box, since both already hold their elements
  behind a pointer.
- **The rule changes in the shared layout, so C, Go and Wasm agree.** A C-only rule would need a
  switch per target. Go and Wasm speed has not been measured.
- **Records that a host holds become whole structs too.** Keeping them boxed would be a special
  case for compatibility.
- **No size limit.** A large record is copied by value, as large structural records already are.
- **Multi-case unions keep today's rule.** The same test could unbox `Circle(Point)`, but it would
  also change which lenses are split into fields.

## Risks

- **Deeper stack frames without `--optimize`.** For one recursive rebuild of a `Body` on an 8 MB
  stack with clang `-O0`, the maximum depth fell from about 65,000 to 29,000. With clang `-O2` it
  rose from about 260,000 to over 2,000,000, because the call could become a loop. gcc `-O2` kept
  it a call, with larger frames.
- **Host behavior changes.** `T_share` of such a record copies its fields instead of sharing one
  box. A host that already breaks the lending rules will see different results. The ABI
  fingerprint changes, so bindings need to be generated again.

## Related plans

- [For loops](../done/for-loops-plan.md): some recursions on C do not become loops and can overflow the
  stack. Fix that, or land loops, before or with phase 2.
- [Scalar copies](../done/scalar-copy-plan.md): changes the checker and not layouts. After this plan, `dup`
  of a record that is not recursive stops allocating.
- [Reuse boxes in owned rebuilds](owned-box-reuse.md): records drop out of it, and lists and trees
  remain.

## Phases

### Phase 1: add the benchmark (simple)

- Put the nested record program above, and a version that rebuilds an owned `Body`, under
  [`bench/`](../../bench/).
- Record today's time and memory on C and Go.

### Phase 2: box only recursive records (complex)

- Replace the `mentionsNominal` rule for single-case named types (records and other wrappers) in
  [`layout-definitions.ts`](../../src/concrete-ir/layout-definitions.ts) with a test for a by-value
  cycle.
- A type argument counts as inline only if the declaration stores it by value, so `List(Self)` needs
  no box.
- Test recursion through `Option`, a generic wrapper around itself, mutual recursion, `Vector` and
  `List`. Run C under AddressSanitizer, and the Go and Wasm suites.

### Phase 3: host tests and docs (simple)

- Remove the box pointer comparisons in the C and Go host tests under
  [`test/boundary/`](../../test/boundary/).
- Regenerate the snapshots, and change the expected `lends_shared` result.
- Update [host invariants](../host-invariants.md) and the
  [platform author guide](../platform-author-guide.md).

### Phase 4: drop the tag from single-case wrappers in C (complex)

- Tag reads and writes appear in many places in the C emitter. Route them through one helper that
  knows when a union has one case, and leave the field out of its struct.

### Phase 5: measure again (simple)

- Run the benchmark and the asteroids stress mode.
- Check stack use without `--optimize`.
