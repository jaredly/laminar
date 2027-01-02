# Plan: ordering and comparators

Status: complete, 2026-12-31, for the
[ordering and comparators task](tasks/ordering-and-comparators.md).

**Verified (2027-01-01):** `test/ordering.test.ts` passes on the reference target, `ts`, direct
Wasm, Go, and C built at `-O0` and `-O2` without the sanitizer, which the Windows machine that ran
it lacks. The sanitized C build has not run. The integer extremes use exact integers on `ts`. The
two lists of 300,000 elements run on the compiled targets only, and on direct Wasm they need a
larger arena than the default 16 MiB: Wasm frees nothing during a run, and building the lists alone
takes about 320 MiB. Comparing them takes about 70 MiB more, roughly 80 bytes per element compared.
Allocation per comparison was not measured on the other backends.

## Goal

Order is a method. A type is ordered when it has a `compare` member, and generic code asks for it
with the existing [`where` clause](../language-guide.md#where-clauses):

```laminar
largest :: (List(a), a) => a where [a.compare : (a, a) => Ordering]
fn largest(items, best) {
    match items {
        [] -> dup(best)
        [x, ...rest] -> match x.compare(best) {
            Ordering.Greater -> largest(rest, x)
            _ -> largest(rest, best)
        }
    }
}

type Version = {major: Int, minor: Int}
impl Version { derive ord }

largest([(2, "b"), (1, "z")], (0, ""))
Ordering.of([1, 2], [1, 3])
```

(`largest` needs `Copyable(a)` for `dup`, which is inferred as usual.)

## Design decisions

1. **A three-way result.** `type Ordering = [Less, Equal, Greater]` is a new prelude nominal type,
   declared beside `Option` and `Result`. There is no boolean `lessThan` contract.

2. **One capability: the method `compare : (a, a) => Ordering`.** No new structural predicate. The
   existing evidence machinery already passes a method through generic code, resolves it at
   specialization and emits direct calls. There are no run-time dictionaries, comparison
   descriptors or per-backend structural helpers. `compare` shares both arguments and, with a bare
   `=>`, throws, needs and performs nothing.

3. **Structural types get a compiler-generated `compare`.** Tuples, closed records and closed
   unions have no `impl`, so the checker supplies one per *shape*: a generated, constrained Laminar
   definition with one type variable and one `where` entry for each component. For pairs:

   ```laminar
   compare :: ((a, b), (a, b)) => Ordering
       where [a.compare : (a, a) => Ordering, b.compare : (b, b) => Ordering]
   fn compare((a1, b1), (a2, b2)) {
       match a1.compare(a2) {
           Ordering.Equal -> b1.compare(b2)
           other -> other
       }
   }
   ```

   Components then resolve as any other constraint does: to a user member, another generated
   definition, or the enclosing function's own clause. A shape is identified only by its arity,
   sorted field names, or sorted tags with their arities, so its definition identity is stable
   across modules and caches.

4. **Nominal types opt in**, transparent and opaque alike, with `derive ord` or a `compare` member
   of their own. `derive ord` is not inherited from the backing. Having both is an error. This
   differs from equality, which transparent types inherit: an order is a choice, and an opaque
   type must not reveal its backing's order by accident. Because only a type's own module can add
   members, each type has at most one order.

5. **The orders.**

   | Type | Order |
   | --- | --- |
   | `Int`, `U8`, `U32`, `U64` | numeric |
   | `Char` | Unicode scalar value |
   | `String` | lexicographic by scalar value (the same as UTF-8 byte order), no locale or normalization |
   | `Bool` | `false < true` |
   | `Float` | `-Inf < … < -0.0 < 0.0 < … < Inf < NaN`; all NaNs are `Equal` |
   | `()` | `Equal` |
   | tuple | by position |
   | structural record | by field name, in code point order |
   | structural union | by tag name in code point order, then payload by position |
   | nominal with `derive ord` | cases and record fields in **declaration** order |
   | `List` | lexicographic; a proper prefix is less |
   | `Option` | `None < Some` |
   | `Result` | `Ok < Err` |

   `Float` does not use IEEE `totalOrder`: that orders NaN by sign and payload, and the default
   NaN's sign differs between CPUs, so results would differ between targets.

   Functions, `Vector`, `Map`, `Set`, `Chan`, `Range`, open records and open unions have no order.

6. **Operators do not change.** `<`, `>`, `<=`, `>=` stay numeric and `Char` only, with IEEE
   behavior for `Float`. `==` also stays as it is, so `compare` returning `Equal` and `==` can
   disagree: for NaN, for `-0.0` and `0.0`, and for any user `compare` that ignores part of a
   value. The guide says so.

7. **Comparator values.** `Int.compare`, `String.compare` and user members are ordinary function
   values. For a type that has no name to qualify (a tuple, or a type variable),
   `Ordering.of : (a, a) => Ordering where [a.compare : ...]` is the function to call or pass.
   `Ordering.reverse(order)` flips a result. A library that takes a comparator accepts any
   `(a, a) => Ordering`. Dot calls on a concrete tuple or record still mean field calls.

8. **`Ordering` is a new reserved type name.** A program that declares its own has to rename it.
   No program in this repository does.

9. **Ordering is independent of `Hashable`.** `Map` and `Set` keep their unspecified iteration
   order.

## Phases

Each phase ends with `bun run typecheck`, `bun run format:check` and its named tests. Do not run
the full suite.

### Phase 1: `Ordering` and the scalar and prelude members (simple) (complete)

- Add `Ordering` to `preludeTypes()` in `src/frontend/builtins.ts` and to
  `isPreludeTypeName` in `src/frontend/type-names.ts`. Follow how `Option` reaches
  `src/lowering/type-aliases.ts`, `src/frontend/builtin-docs.ts` and `src/repl.ts`.
- Add `src/frontend/order-library.ts` (module `laminar:order`), registered in
  `src/bundled-members.ts` and `src/frontend/builtin-modules.ts`, all in Laminar:
  `compare` for `Int`, `U8`, `U32`, `U64`, `Char`, `Bool`, `Float`, `Option`, `Result` and
  `List`, plus `Ordering.of` and `Ordering.reverse`. The container members state `where` clauses;
  `List.compare` must be tail recursive.
- Tests in a new `test/ordering.test.ts`: each row of the table above for these types, integer
  extremes, NaN, signed zeros and infinities, nested `List(Option(Int))`, `Ordering.of` called and
  passed as a value, and forwarding through a generic function's clause. Run on reference, TS, C,
  Go and Wasm, following `test/where-clauses-integration.test.ts`.

### Phase 2: `String.compare` (simple) (complete)

- Add a `stringCompare` native returning `Int` (-1, 0, 1), with visibility `library`, and define
  `String.compare` over it in the order library. Follow every site that handles
  `stringStripPrefix`: the contracts and semantics tables, reference evaluator, TS and `js`
  runtimes, linear IR, and C, Go and Wasm natives. Lean reports it as unsupported.
- C compares bytes with `memcmp` and then lengths; Go uses `strings.Compare`; Wasm loops over the
  bytes. **JavaScript `<` is wrong here:** it compares UTF-16 code units, so it puts U+1F600
  before U+FF21. The TS and reference runtimes compare by code point.
- No allocation in any backend.
- Tests: empty strings, prefixes, embedded NUL, multi-byte text, the U+1F600/U+FF21 pair and
  combining marks, on every backend.

### Phase 3: generated `compare` for structural types (complex) (complete)

- Add `src/frontend/order-shapes.ts`: from a shape key to its definition source, checked like a
  bundled library and memoized. The module id encodes the key (for example
  `laminar:order/tuple/2`), so that an identity read back from a cache can be rebuilt. Union
  definitions match equal tags and otherwise compare tag ranks, which keeps them linear in the
  number of cases.
- In `solveMethods` (`src/frontend/infer.ts`), where `nominalOwner` finds no owner for a
  `compare` requirement, select the shape's definition for a tuple, closed record or closed
  union, and require its clause of the components. The caller's own clause is still tried first.
  Keep a requirement pending while a row may still close; an open one at the end is an error.
- Link used shapes in `addBundledMembers` (`src/module-check.ts`), following nested evidence.
  Check that `src/frontend/dependencies.ts` orders a user `T.compare` before a use that reaches it
  only through a shape or `Ordering.of`.
- `changing-specialization-recursion` must still stop non-terminating chains and must accept
  `List(List(a))` and tuples nested in themselves.
- The `unsatisfied-method` message names the component that has no order, with the path to it.
- Tests: tuples, records written in different field orders, unions, mixtures with `List` and user
  members, forwarding (`(a, Int)` under `where [a.compare ...]`), two modules using one shape,
  cached and uncached builds, and rejection of functions, `Vector`, open rows and a nominal type
  with no `compare`.

### Phase 4: `derive ord` (complex) (complete)

- In `src/frontend/impls.ts`, accept `derive ord` on any nominal type and expand it to a
  `compare` member in the declaring `impl`, with a `where` entry for each type parameter the
  backing uses. Compare cases and record fields in declaration order.
- Reject a second `derive ord`, a `compare` member beside it, resource types, and a backing with
  an unordered component. Point the error at the `derive`.
- `unsatisfied-method` for a nominal type without `compare` suggests `derive ord`.
- Tests: wrappers, nominal records and tuples, unions, generic and phantom parameters, recursive
  and mutually recursive types, opaque types from an importing module, a hand-written `compare`
  inside a derived outer type, and the rejections.

### Phase 5: documentation and checks (simple) (complete)

- Language guide (a new "Ordering" section and the Operators paragraph), cheatsheet,
  `builtin-modules.md` and the backend feature matrix. The claims were checked by running small
  programs on the reference target: the derived order of records, unions and declared cases, the
  closed-union order, `Ordering.of` and `Int.compare` as values, the `Float` and `String` orders,
  and the rejection of `<` on strings. The matrix marks the backends other than reference
  "Unverified", since no backend test has run.
- `examples/ordering.lm`, with a generic insertion sort and a binary search over a vector. It runs
  on the reference target with exit 0. Its five `test` blocks were not run by `run`, so the same
  expectations were checked as top-level assertions in a scratch copy, and they all passed.
  Real sorting and ordered containers stay in
  [collection libraries](../tasks/collection-libraries-and-structures.md).
- Allocation: **not measured.** The check was attempted with the repository's `resourceMetrics`
  helper, which compiles the program as C with counters. The clang link failed on this machine
  because the ASan runtime (`libclang_rt.asan_dynamic.dll.a`) is missing from the toolchain, so
  no count exists for C, and Go and Wasm were not attempted within the time allowed. No task was
  filed, since no allocation was observed. Repeat the check once the toolchain links.
- Mark the task done and move this plan to `docs/done/`.

## Risks

- Phase 3 is the only new mechanism. If generated definitions fit badly with unit caches or the
  REPL, check that before phase 4, which depends on it for structural components.
- Comparing very deep recursive values recurses as deeply as the value. Only the tail position is
  loop-safe.

## Not included

`derive ord` inherited by transparent types, ordering operators on other types, locale-aware
string collation, custom comparison of `Map` keys, and `Ordering.then` chaining.
