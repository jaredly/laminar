# Name and reuse effect rows across a platform contract and driver

Status: open. From the [go-chat README](../../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar)
(item 10); listed in the [standard-library plan](../standard-library-from-go-chat.md).

## Problem

The same effect row is written several times. In
[`platform.lm`](../../../examples/platforms/go-chat/platform/platform.lm) the `requires` block lists
the effects of `setup` and `session`; in
[`Driver.lm`](../../../examples/platforms/go-chat/platform/Driver.lm) each callback parameter repeats
them and each wrapper states its own row again:

```laminar
// platform.lm
session :: () ={Db.Error, Password.Error, !Db.Access, !Log.Write, !Password.Use, !Rooms.Use, !Socket.Use}> ()

// Driver.lm
connect :: (() ={Db.Error, Password.Error, !Db.Access, !Log.Write, !Password.Use, !Rooms.Use, !Socket.Use}> ())
    ={!Db.Access, !Log.Write, !Password.Use, !Rooms.Use, !Socket.Use}> ()
```

What works today and what does not:

- A function type alias can name a callback type, e.g.
  `alias SetupCallback = () ={Db.Error, !Db.Access, !Log.Write}> ()`, and was checked in a copy of
  go-chat's `Driver.lm`. It still leaves the callback's effects named in the alias and the
  wrapper's own row stated separately.
- An effect-set alias works for simple effects inside a type module's `impl`, e.g.
  `alias Output = [Stdout]` used as `!Output`, and dotted effects can be re-exported as an alias
  (`impl Db { alias AccessSet = [Access] }`, used as `!Db.AccessSet`). A row combining effects
  from several modules cannot be written as one alias (`alias Effects = [Db.Access, Log.Write]`
  is rejected), and a contract's `requires` block cannot refer to an alias at all.
- An open effect row (`={![..., ...e]}>`, or `!e` in a row) parses, but a driver using one does not
  match the closed requirement row; the diagnostic prints identical-looking types
  (`type-mismatch`). Finding J6 in
  [platforms-plan-phase6](../platforms-plan-phase6.md) recorded that an effect-polymorphic
  driver was not tried.

## Goal

State each effect row once and share it between the platform contract and the driver, without
losing the closed-effect guarantees the checker gives.

## Likely design

Two pieces, either of which may be enough for the common case; choose based on how cleanly they
fit the existing row solver:

1. **A named effect row.**
   - Let a type alias name a set of effects, including associated effects from several modules
     and other effect-set aliases, and let that name appear wherever `!...` effects may appear,
     including inside a mixed `={needs, throws, !effects}>` row.
   - Let the `requires` header refer to a named type/signature from an exposed platform module
     (for example `requires { session :: Driver.Session }`), or let the contract share an alias
     declared in the platform package. The contract file currently allows headers only; decide
     whether to allow a qualified name, an import, or a platform-declared signature alias.
2. **Effect-row inference through a callback.** Make an open effect row on a wrapper unify with
   its closed callback parameter so the wrapper can say `={![...e]}>` (or omit its own row and let
   inference derive it), while the contract requirement is checked against the resulting closed
   row. If adopting effect polymorphism, keep contract mismatch diagnostics clear and preserve
   the rule that every stored function type states its effects explicitly.

Either way the existing `alias Output = [Stdout]` spelling stays valid. Do not widen effects so a
wrapper can silently omit an effect; the contract must still prove the handler runs under every
effect it reports.

## Scope

- Checker/type printer: effect alias resolution (`namedEffects` in
  [`annotations.ts`](../../../src/frontend/infer/annotations.ts)), open-row unification, and
  contract requirement checking in [`src/platform/contract.ts`](../../../src/platform/contract.ts).
- Grammar: effect-set aliases containing dotted/associated effect paths, and qualified names in
  `requires` if chosen.
- go-chat: rewrite `platform.lm` and `Driver.lm` so the setup and session rows are each stated
  once (or the wrapper rows follow from the callback), and keep `check --target go` and the real
  client test passing.
- Guide/cheatsheet wording for named effect rows.

## Done when

- go-chat's `platform.lm` and `Driver.lm` no longer repeat the setup/session effect rows; the
  contract and driver share one declaration per row.
- Effect-set aliases can combine associated effects from more than one module, and a `requires`
  entry can use the shared name.
- If effect polymorphism is accepted, an open wrapper row matches a closed callback row under a
  contract, with a targeted test.
- Unknown-effect, undeclared-effect and contract-mismatch diagnostics remain accurate; existing
  `test/effects.test.ts`, `test/effect-provenance.test.ts`, `test/effects-ir.test.ts` and platform
  contract tests pass.

## Plan

- [Share effect rows between a platform contract and its driver](../../plans/effect-row-reuse-plan.md).
