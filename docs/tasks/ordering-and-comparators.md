# Ordering and comparators

Status: done. Implemented by the [ordering and comparators plan](../done/ordering-and-comparators.md), in five phases.

## Problem

The comparison operators `<`, `>`, `<=`, `>=` only accept a number or `Char` (see the `Ordered`
predicate in [`src/frontend/constraints.ts`](../../src/frontend/constraints.ts)). There is no way to
order strings, records, tuples, lists or user types, and no comparator value or capability that
generic algorithms can use. Sorting, binary search, ordered maps/sets and priority queues therefore
cannot be written generically. The [self-hosting notes](../spikes/self-hosting.md) also list
string ordering and sorting as missing standard-library pieces.

The separate [Map and Set plan](../done/map-and-set.md) adds a `Hashable` capability for hash-table
keys, but a hash key does not provide an order and hash-table iteration order is not sorted order.

## Goal

Provide one general ordering capability that ordinary Laminar functions can require and pass on,
with built-in ordering for the standard data types and an opt-in path for user nominal types, so
sorting and ordered collections can be implemented once as generic Laminar libraries.

## Design decisions to settle

- **What an ordering value is.** Choose between an `Ordering` result (`Less | Equal | Greater`),
  a boolean `lessThan` comparator, or a `compare(a, a) -> Ordering` member/method contract. Decide
  whether `Ordering` is a small prelude nominal union, a builtin type, or an existing type
  convention. A three-way result is usually better for `compare` methods and stable sorting than a
  boolean callback.
- **How generic code names it.** Reuse the existing `where` clause method-evidence mechanism
  (`a.compare : (a, a) -> Ordering`) and/or add a structural `Ordered`/`Ord` predicate alongside
  `Comparable`. Decide whether structural order is derived automatically for tuples, records,
  closed unions, `List`, `Option` and `Result` (and in what field/tag order), and how transparent
  nominal types inherit it. Opaque types need an explicit opt-in/`derive ord` or a `compare`
  member; user-defined nominal types should be able to supply their own comparison.
- **Built-in types.** Define ordering for `Int`, `U8`, `U32`, `U64`, `Char` and `String`. String
  order must be specified by Unicode scalar value (or UTF-8 byte order where they coincide) and
  tested against TypeScript's UTF-16 behavior; decide whether existing `<` operators are extended
  to strings or remain numeric/`Char` only while the generic API handles all ordered types.
- **Float ordering.** State how `compare` treats `NaN` and `-0.0`/`0.0`. IEEE comparisons leave
  `NaN` unordered, while sorting needs a total order or an explicit failure policy. Consider
  matching IEEE totalOrder for the generic comparator while keeping operators' existing IEEE
  behavior, or define a clear `Float` comparison contract.
- **Performance and code generation.** Decide whether structural comparisons use per-layout helpers
  like the existing equality helpers (C/Go/Wasm) and runtime descriptors (TypeScript/reference), and
  ensure comparisons of hot scalar/string cases avoid boxing or closure allocation where possible.
- **No operator overloading by accident.** Existing language design says user `impl` members do not
  change operators. Keep `<`/`>` semantics clear, or explicitly extend them only as a documented
  language rule rather than through user comparison methods.

## Scope

- Predicate/constraint or `Ordering` plumbing in the frontend, builtin scalar members (if chosen),
  and structural comparison helpers in all backends.
- Tests for all ordered builtins and aggregates, string Unicode edge cases, floats (`NaN`, signed
  zero, infinities), user nominal/opaque opt-in behavior, and generic `where` clause propagation.
- Documentation in the language guide, builtin modules and cheatsheet. Sorting and ordered
  containers themselves are follow-up library work tracked in
  [collection libraries and structures](collection-libraries-and-structures.md).

## Done when

- A generic function can take an ordered type through a `where` clause or structural bound and
  compare values consistently; both direct calls and first-class member/comparator values work.
- Strings and the documented aggregate/built-in cases have specified total-order behavior and
  cross-backend conformance tests.
- User nominal types can opt into comparison cleanly; opaque types do so explicitly rather than
  accidentally exposing their backing.
- The design is documented and can support a generic sorting implementation without another
  language feature.

## Depends on

- Nothing required. It should coordinate with the `Hashable` capability in
  [`docs/done/map-and-set.md`](../done/map-and-set.md), but ordering and hashing are independent
  capabilities.

## Plan

- [Ordering and comparators plan](../done/ordering-and-comparators.md).
