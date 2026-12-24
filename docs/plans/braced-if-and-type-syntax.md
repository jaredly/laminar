# Plan: braced-only `if` and explicit `alias` vs `type`

## Decisions

- Every conditional uses braces: `if cond { ... } else { ... }`; remove `then` entirely. `else if` chains remain, `else` is optional only when the true branch is unit or never returns, and braced `if` remains an expression.
- Allow `else`/`else if` to begin on the line after `}` as well as the same line, so multi-line conditionals are layout-tolerant.
- `alias Name = T` and `alias Name(args) = T` declare structural aliases. `type Name = T` declares a nominal type, replacing `type Name := T`; `type linear`, `type opaque`, `type linear opaque`, `type resource Name`, and `effect` keep their modifiers. `alias` does not accept `linear`/`opaque`.
- `:=` remains only the mutation/swap operator. Keep internal AST/IR kinds `type-alias` and `nominal`; change surface syntax, diagnostics, highlighting, and docs. No permanent compatibility mode.

## Phases

1. **Complex — add the `alias` bridge.** Add reserved `alias` plus `alias Name = ...` / `alias Name(args) = ...` rules as synonyms for today's structural alias, regenerate `laminar-parser.ts` and `laminar-syntax.ts`, update editor/highlight tables, and add parse/check tests. Run a codemod converting every repo-owned legacy alias (`type X =` where the current AST says alias) to `alias X =`, leaving `:=` nominals untouched.
2. **Complex — make `type =` nominal.** Switch nominal declaration rules from `:=` to `=`, reject `:=` in type declarations with a migration diagnostic (`use type X = for a nominal type or alias X = for an alias`), and remove the legacy `type X =` alias rules plus modifier-on-alias paths. Update checker errors/help (`check.ts`, `help.ts`, `impls.ts`) and tests for opaque, linear, and `impl` wording. Codemod all `type ... :=` declarations to `type ... =` across `.lm` files, fixtures, and inline test programs.
3. **Complex — migrate conditionals to braces.** While the old `then` form still parses, add a one-off AST-based codemod converting repo-owned `if ... then ... else ...` in `.lm` files and inline fixtures to `if ... { ... } else { ... }`, parenthesizing expression-position conditionals where needed. Verify with the existing checker before removing the old form.
4. **Complex — remove `then`, harden braced `if` parsing.** Delete `then` from the grammar and reserved words, remove `IfPart`/`ifExpr` then-chain logic, and parse braced branches explicitly so `else`/`else if` may follow `}` on the same or next line; require braces on both branches. Regenerate parser/syntax tables and update highlighting. Add parser tests for chains, newline `else`, nested and expression-position `if`, and a targeted error for stray `then`.
5. **Simple — update docs.** Rewrite the control-flow, types/aliases, records, and common-mistakes sections of `docs/language-guide.md` plus affected platform/author docs and comments; update doc snippets that tests execute. Leave historical `docs/done/` plans unchanged.
6. **Simple — cleanup and verification.** Migrate `examples/platforms/text-game/apps/sobokan.lm` and remaining examples, delete the one-off codemod, and run targeted parser, declaration, diagnostics, highlight, and representative language tests plus `bun run format:check`. Search for leftover `if ... then` and `type ... :=` forms to confirm the corpus is clean.
