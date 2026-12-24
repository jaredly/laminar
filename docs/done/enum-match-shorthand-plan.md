# Enum match shorthand

All three phases are complete.

Allow `match value EnumType.{ ... }` to name the enum once for the whole match. Use
`match value { ... }` with bare cases when the checker already knows the scrutinee type.
In Laminar, these enums are nominal types declared over a union, such as
`type Decision := [Accept, Reject(String)]`.

```laminar
fn reason(decision) {
    match decision Decision.{
        Accept -> "accepted"
        Reject(message) -> message
    }
}

fn isAccepted(decision: Decision): Bool {
    match decision {
        Accept -> true
        Reject(_) -> false
    }
}
```

The first function infers a `Decision` parameter from the prefix. The second uses the
existing contextual resolution for bare cases. The `placeholder` function in
[the schema CLI fixture](../../test/schema-stage1/Cli.lm) already declares
`descriptor: Schema.Descriptor`, so it can use bare `BoolKind(_)`, `EnumKind(cases)`, and
the other cases today. Its nested `match firstCase(cases)` can likewise use `Some(name)`
and `None` from the declared `Option(String)` result. A version with an unannotated
`descriptor` parameter can use `match descriptor Schema.Descriptor.{ ... }`.

## Design decisions

- The prefix names one visible nominal union and constrains the whole scrutinee, even
  in a match containing only `_` or a whole-value binding. Accept local and qualified
  type names, including `Schema.Descriptor`. For a generic enum such as `Option`, infer
  its type arguments from the scrutinee, payload patterns, and uses of their bindings.
  The prefix syntax takes a type name with no explicit type arguments.
- Bare constructor patterns at the root of an arm use that enum. A qualified root
  pattern may repeat the same resolved type. A different type is an error, even if it
  declares the same case names. Mutability markers, wildcard and binding arms, and a
  final `...rest` retain their usual semantics.
- Constructor payloads use their own expected types. For example, with
  `type Reply := [Found(Option(String)), Missing]`, `Found(Some(name))` matches a
  `Reply` containing an `Option`. A match in an arm body has its own scrutinee and context.
- A prefix naming a structural alias, record or scalar wrapper, or a type whose
  representation is opaque at the match site is an error. A value already inferred as
  structural cannot be converted to a nominal enum by adding the prefix.
- In an ordinary match, keep the existing rules for known scrutinee types, hints from
  qualified sibling arms, structural cases, and the prelude's `Some` and `None` defaults.
  Case names alone do not pick an enum from the types in scope. The new prefix applies to
  `match` expressions, including borrowed and lens-valued matches.

## Phase 1 — Parse the block prefix (simple, complete)

- Add the prefixed alternatives to the `Linear` and `Lens` match rules in
  [laminar.cst](../../src/frontend/laminar.cst), reusing the existing dotted type-name
  grammar and newline- and semicolon-separated arm rules. Keep the prefix in an optional
  field on the `case` nodes in [ast.ts](../../src/frontend/ast.ts) with its source location.
  The parser should distinguish the prefix from the scrutinee's dotted expressions and
  calls, and from `Type.{...}` record syntax outside the match header.
- Run `bun run laminar-parser` and include both generated TypeScript files. Cover a local
  name, a multi-segment name, a call or member access as the scrutinee, both separators,
  and incomplete input after the trailing dot. Run the parser reconciliation and recovery tests.

## Phase 2 — Resolve and check the prefix (complex, complete)

- Treat the prefix as a type reference during dependency collection in
  [dependencies.ts](../../src/frontend/dependencies.ts) and through module resolution.
  Use the same namespace, visibility, and identity rules as qualified patterns. Check
  that frontend rewrites, including borrowed-match normalization, retain the prefix.
- Share the checking step between `caseBody` and `lensCase` in
  [case.ts](../../src/frontend/infer/visit/case.ts). Resolve and validate the prefix once,
  instantiate the nominal type with fresh type arguments for this match, and use it as
  the expected scrutinee type during checking. Enforce agreement before checking any
  arm, including wildcard-only matches. Reuse the scrutinee's existing ownership and
  focus path so it is evaluated once and borrowed matches keep their restoration rules.
- Use the nominal pattern resolver in [nominal.ts](../../src/frontend/infer/nominal.ts).
  Integrate the prefix with the existing `hintPatterns` prepass so a conflicting root
  qualifier is diagnosed regardless of arm order and the override stays at the root.
  Report bad prefixes on the type name, unknown cases on the offending tag, and type
  conflicts at the offending qualifier or scrutinee with the prefix as context.
  The checked result should use the same constructor identities, coverage checking,
  and lowering as a match written with qualified patterns.
- Extend `test/nominal-union.test.ts` with inferred parameter types, generic payloads,
  nullary and payload cases, a wildcard-only match, and a user enum with `Some` or `None`
  cases. Cover imported nested types, opaque types, alias and wrapper prefixes, an unknown
  type or case, a mismatched scrutinee, conflicting qualifiers in both arm orders, and
  missing coverage. Add a nested payload or nested match on a different enum and confirm
  that an unprefixed match on an already typed enum still resolves all arms.

## Phase 3 — Verify tooling and document usage (simple, complete)

- Update the [language guide](../language-guide.md#control-flow-and-patterns) with both
  forms. Use the schema CLI example to show where the annotation makes the prefix
  optional. Exercise the imported `Schema.Descriptor` form in a schema fixture and check
  that the equivalent ordinary match gives the same result.
- Check the playground formatter and highlighting with complete and incomplete headers.
  Update grammar labels and [editor metadata](../../src/frontend/laminar-editor.ts) as
  needed. Run the tree-sitter Laminar parity tests and follow the
  [editor grammar workflow](../tree-sitter-workflow.md) for generated changes.
- Run targeted Bun tests for nominal unions, pattern coverage, borrowed patterns, and
  schema stage 1. Exercise a prefixed lens-valued match through the reference evaluator
  and the native lane in `test/c/lens-valued-match.test.ts`. Run the repository typecheck
  and the focused diagnostics tests if diagnostic codes or messages change.
