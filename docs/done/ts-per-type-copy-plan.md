# A copy function per type for `dup` on TypeScript

From [the declarative UI spike](../spikes/declarative-ui.md#why-the-rollback-copy-is-slow).

Today every `dup` in generated TypeScript calls one `copy` function (`src/backends/ts/runtime.ts`). It finds out
what each value is at run time, and rebuilds a record through `Object.entries` and `Object.fromEntries`. The
compiler knows the type at almost every one of these calls, so it can emit a copy written for that type:

```ts
function copyRowList<T>(value: T): T {
    const links: any[] = [];
    let at: any = value;
    for (; at.tag === 'Cons'; at = at.items[1]) links.push(at);
    let out: any = { ...at, items: [] };
    for (let k = links.length - 1; k >= 0; k--)
        out = { ...links[k], items: [{ ...links[k].items[0] }, out] };
    return out;
}
```

A throwaway Node 22.24 script copying a list of 1,000 `{id, title, on}` rows took 0.30 ms per copy with a walk
like `rt.copy`'s, 0.022 to 0.027 ms with object spread, and 0.018 ms with a written-out object literal.

## Scope

In: the generic TypeScript backend (`src/backends/ts/`), at every place lowering emits a copy of a value whose
type it has:

- `copy-read` instructions (`lower/lenses.ts`, both the lens form and the path form);
- `dup` used as a native, including as a first-class value (`scalars.ts`);
- a constant's result handed to a host (`lower/exports.ts`);
- the element copy of `array(n, value)` (phase 3).

Out: copies the runtime makes of values it has no type for (dependencies in `need`, `taskStart` and `supply`,
closure captures), the `linear`/`js` path, and the C, Go and Wasm backends.

## Design decisions

**The runtime value is the same as today.** A typed copy returns what `rt.copy` returns: every object, array and
`Vector` is new; strings, numbers, bigints, `Char` and handles are shared; closures go through `rt.copy`, which
keeps their state and the `owned-lens-copy` trap. Nothing that can be written is shared, even a payload that
holds only scalars, because a lens can write into it.

**`rt.copy` stays as the fallback, at the smallest subtree.** It is used where the type does not settle the shape:
a type variable, a function, `needs`, a structural union, a record with a row variable, an opened or
`$replaceable`/`$fixed` type, and a nominal type with no constructors. So `List(T)` in generic code still gets
its own list loop, and calls `rt.copy` only for the elements. There are no copier dictionaries passed to generic
functions: that would change every generic signature for a small gain.

**Records and tagged values are copied by spread.** `{ ...v, rows: copyRows(v.rows) }` keeps the key order of the
value, which need not be the order of the type, and only names the fields that need a copy. A record of scalars
is `{ ...v }`. The written-out literal was only slightly faster, and could reorder keys.

Laminar rejects surplus fields when unifying a closed row. A module that can receive raw TypeScript
values checks the object's own shape before using spread, so wider host values still get a full runtime copy.

**A list-like type is copied in a loop.** Where a constructor's last field has the type being copied, the copier
walks that chain with a loop, as `rebuildSpine` does now, so a long list cannot overflow the stack. A chain that
runs through two or more nominal types (`A`'s last field is a `B` whose last field is an `A`) uses `rt.copy` for
the whole type. Other recursion (trees, `Vector` of self) is ordinary recursion, as deep as it is today.

**Instantiations are bounded.** A type such as `Nest(a) = [Flat(a), Deep(Nest(List(a)))]` needs a new copier at
every level. The planner stops at a fixed nesting depth and uses `rt.copy` from there.

**One copier per type key, private to the module.** Copiers are hoisted function declarations printed with the
definitions, so program, library, reference (inside `createProgram`) and hot modules all get them. They take
`<T>(value: T): T` and cast inside, so they need no type declarations of their own. Their names are reserved in
`prepareModule`, before any local is named, as the constant freezer's is.

**Debug and unoptimized builds use the same copiers.** One path to test. The checker requires a `dup`ed value to
be full, and debug builds still check it before the copy (`scalarRead`, `read`), so copiers do not handle `EMPTY`
objects. A scalar element or field that is `EMPTY` passes through unchanged.

## Phases

### 1. Plan and print copiers (complex) — complete

Add `src/backends/ts/copiers.ts`: from a `SemanticType` and the program's imports, produce a plan (`share`,
`rt.copy`, vector, tuple, record, nominal) and print the functions it needs, deduplicated by `typeKey`. Field
types of constructors come from `nominalCase`. No change to lowering yet.

Before relying on spread, confirm that a value of a closed record type cannot carry fields that its type lacks. If
it can, such records use `rt.copy`.

Tests, in a new `test/ts/copiers.test.ts`: build values, run the printed copiers against `rt.copy`, and assert
equal structure, equal key order and no shared objects. Cover scalars, records, tuples, unit, `Vector`, sums with
several constructors, a 100,000-element list, a tree, mutual recursion, the growing type above, `List(T)` with `T`
unknown, a closure field, and a channel.

### 2. Use them in lowering (complex) — complete

In `prepareModule`, collect the types of every `copy-read`, every `dup` global and every exported constant result,
and reserve their names. Route the three `rt.copy` emission sites through one helper that returns a copier call,
`rt.copy`, or the value itself. Print the copiers with the definitions.

Tests: programs that `dup` and then write to the copy and the original, compared with the reference evaluator, in
optimized, debug, suspending, exact-integer and JavaScript modes, plus one hot module and one reference module.
Run `test/ts/readability.test.ts`, `test/ts/phase1.test.ts` and `test/ts/retained-values.test.ts`. Expect emitted
text snapshots and the `rt.copy` wording in `docs/ts-backend.md` to change.

### 3. Typed element copy for `array` (simple) — complete

`rt.array` takes an optional element copier, defaulting to `rt.copy`. The `array` native passes the copier for its
element type, and passes none where the plan is `rt.copy`. For scalar elements it supplies `null` to fill the
array with the shared value. Test `array` of records,
of vectors and of a generic element, with a negative length still disposing the value.

### 4. Measure and record (simple) — complete

Add a "copy, then toggle the copy" program to `test/ts/pointer-lenses-programs.ts` and
`test/ts/measure-pointer-lenses.ts`, with a small-size differential test beside the others. Record before and after
figures in this plan, for that program and for `bench/tea-ui-step.ts`, and update the "Work that could be skipped"
row in the spike. The spike's copy figure was 0.53 ms a step, against 0.13 ms without the copy.

Measured on WSL Linux x64 with Bun 1.4.5 and Node 22.24.0. The baseline was `ab612791`,
with the same benchmark sources in both runs.

| Workload | Before | After |
| --- | ---: | ---: |
| Copy a 1,000-item closed `List(Item)` and toggle the middle of the copy, 1,001 times | 725.34 ms | 623.51 ms |
| Current tea-ui reference entry, 1,000 tasks, toggle | 2.383 ms | 2.177 ms |
| Current tea-ui reference entry, 1,000 tasks, rejected removal | 1.700 ms | 1.655 ms |

`bun test/ts/measure-pointer-lenses.ts --copy-only` reports the median time of `main` across three
fresh Bun processes. Both versions returned `(0, 1)` and recorded the same lens and construction
counters. The closed-list workload took 14% less time. An earlier run with an inferred open item
row used `rt.copy` for each item and was slower; these results cover the known item shape.

`bun bench/tea-ui-step.ts --reference` reports medians of nine samples of ten calls after ten warmups,
using the same held model for each call. The archived ABI 1 mode failed to build with `Unknown type
Schema.Result`, so the table uses the current ABI 3 application. Tea-ui rebuilds the view on a toggle
and the samples varied. Its end-to-end numbers do not isolate the rollback copy from the spike.

## Not planned

The spike's other TypeScript cost, closure records that only debug builds and mutable captures need, is separate
work: it changes how `rt.closure` is emitted, not how values are copied.
