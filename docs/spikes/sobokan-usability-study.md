# Sobokan usability study: Laminar syntax and semantics friction

**Session:** `02a071f8-69e9-493f-90dc-dfb39981017d` (local model qwen4), one user prompt, about 19 minutes, 43 unique tool calls.
**Artifact:** `examples/platforms/text-game/apps/sobokan.lm` (156 lines, commit `cfbf9d59`).
**Method:** reviewed the full transcript (thinking, tool calls, tool results), the final program, the language guide, and the relevant grammar rules. Rechecked the record-type question against the current compiler.

**Limits of this study:** one small, pure, single-file platform app. It never used ownership/borrows (`~`), local mutation (`:=`, `mut`), lenses, linear resources, effects, injection, or checked errors, so the study says nothing about those parts of Laminar.

**Syntax update:** the conditional and type-declaration friction in sections 1 and 3 has since been
addressed. Conditionals now always use braces (`if cond { ... } else { ... }`), with `else` and
`else if` allowed on the line after `}`, and the old `then` form has been removed. Structural
aliases use `alias Name = T` and nominal types use `type Name = T`. Snippets below use that
current syntax.

## Bottom line

The Laminar core was **not** the main obstacle. The model wrote a correct program on its first attempt except for **one syntax rule**:

1. **Multi-line conditionals did not parse**, and the error message actively misled when `else` was on the next line. This caused all three parse errors in the first draft and took 7 of 43 tool calls to diagnose and fix. (Fixed since: conditionals are braced and `else` may start on the next line.)
2. Uncertainty about **string indexing / text operations** pushed the model away from parsing an ASCII level map and into hard-coded coordinate predicates. No error resulted, but the language shaped the design.
3. **Record and type spelling is inconsistent across examples** (`type` vs `alias` and the old nominal spelling, bare vs type-qualified records, `:` vs `=` in record literals). The model paused and guessed; it guessed right, so no compiler error resulted. (Fixed since: `type Name = T` is nominal, `alias Name = T` is structural, and examples are consistent.)
4. The **text-game platform contract** adds a few semantic constraints (`step` is required even when never called; `done` ends the run; piped keys arrive as one batch). These are platform-level, not core-language, issues.
5. Most of the session's time went to **scripted verification tooling**, not Laminar: 22 of 43 tool calls (~51%) went to discovering that `laminar run` ignores piped stdin and then reverse-engineering the internal test-harness API.

After the parse fix, `laminar check` passed on the first try with zero type errors, and the scripted end-to-end run passed every check (15-move win, blocked push, `q` quit, `r` restart).

## Friction scorecard

| # | Friction | Layer | Errors observed | Cost in session | Severity |
| --- | --- | --- | --- | --- | --- |
| 1 | Multi-line `if`/`else` + misleading diagnostic | parser / syntax | 3 parse errors in 1 draft | 7 tool calls, 2 edits | **Medium** |
| 2 | String indexing / text and list operations | stdlib + docs discoverability | 0 | shaped board representation; hand-written recursion | Low–Medium |
| 3 | Record/type/constructor spelling inconsistency | syntax + examples | 0 | repeated deliberation, guessing from examples | Low |
| 4 | Text-game contract semantics (`step`, `done`, key batches) | platform semantics | 0 | design deliberation; shapes scripted tests | Low |
| 5 | Scripted run and internal `buildArtifact` APIs | tooling (not language) | 1 TypeError, several wrong-API attempts | 22 tool calls (~51%) | **High wall-clock**, out of language scope |

## 1. Multi-line conditionals were a hard syntax trap

This was the only actual Laminar language failure in the session.

At the time, the compiler accepted both a single-line condition form using `then` and the braced
form, and a newline ended the `then` chain. The model wrote the natural multi-line layout in three
places (`onKey`, `cell`, `display`), for example the braced equivalent shown here:

```laminar
fn onKey(state: State, key: String): State {
    if key == "r" {
        init()
    } else if state.won || state.quit {
        state
    } else if key == "q" {
        State.{...state, quit = true}
    } else {
        match key {
            ...
        }
    }
}
```

Under the old rule, the compiler rejected the first `else` line: the error said the `if` needed
`else` even though `else` was visibly on the next line, and suggested writing the branch as a
block.

The model's reaction was immediate: *"Wait, I definitely wrote `else`."* The error message did not
say that the newline had terminated the `if`.

The guide at the time offered `then` as the main form and the braced form as an alternative, and
required `else` on the same line as the preceding `}`. It never stated that the `then` form had to
be on one line, and its only example was single-line. The grammar explained the behavior: the
`then` form consumed same-line tokens, while only a braced block could begin with `{` and span
newlines. A single-line `then` with a multi-line braced `else` in `tryMove` also parsed, which
helped isolate the rule after the model read the guide. The `then` form has since been removed:
every conditional is braced, and `else`/`else if` may start on the line after `}`.

**Recommendation (implemented):**

- Accept a newline before `else`, or at minimum give an accurate diagnostic; conditionals are now
  braced-only and `else` may start on the next line.
- Document the newline rule with a multi-line `else if` example, as the guide's control-flow
  section now does.

Any model or human formatting a multi-branch expression conventionally would hit the old rule.
Because the help text said "add `else`" when `else` was visibly present, the failure cost extra
turns for both humans and models.

## 2. String operations were not discoverable, so the design avoided strings

While planning the board representation, the model considered parsing ASCII rows but backed off:

> "does string indexing exist? Unknown. Safer approach: hardcode the wall positions as a list of `(Int, Int)` pairs, and derive floors from the level layout constants."

It never discovered `String.charList`, which is the only built-in `String` member (`docs/language-guide.md:849`), and it assumed character indexing might not exist. Instead it encoded the level directly in predicates:

```laminar
fn isWall(spot: (Int, Int)): Bool {
    let (x, y) = spot
    x == 0 || x == width() - 1 || y == 0 || y == height() - 1 || spot == (3, 3)
}

fn isGoal(spot: (Int, Int)): Bool {
    spot == (2, 4) || spot == (4, 4)
}
```

and rendered the board through recursive string interpolation (`rowText`, `rowsText`, `sobokan.lm:134-140`). This works, but changing the level means editing the ASCII diagram in the comment *and* matching predicates, and the model had to verify the 15-move solution by hand.

Relevant language facts:

- `String` has only `charList`; there are no slicing or scanning builtins. The repo's own `examples/platforms/image-draw/Text.lm:1-2` says so explicitly: "The language has `String.charList` but no slicing or scanning builtins, so this is ordinary library code."
- `+` is arithmetic only (`docs/language-guide.md:138`); strings are built with interpolation (`"${a}${b}"`) or by converting to `List(Char)` and recursing.
- `List` intentionally has no collection member library (`docs/language-guide.md:856-857`), so the model hand-wrote `contains`, `moveBox`, and `solved` as recursive matches. It copied `contains` from `snake-game.lm`; for four boxes total, this was not onerous.

**Impact:** no compiler errors, but an important design choice (coordinate predicates instead of parsing a map) was driven by uncertainty rather than preference.

**Recommendation:**

- Add a short "Text and strings" section to the language guide covering `String.charList`, `List(Char)` to `String` via recursion, interpolation for concatenation, and the absence of slicing/indexing.
- Add a compact "working with lists" recipe set (`all`, `any`, `replaceFirst`) since the guide explicitly says not to expect a `List` library.
- At minimum, make `String.charList` visible next to the string literal description, not only in the builtin-member table.

## 3. Record and type spelling is inconsistent across examples

None of these produced an error, but the model spent visible thinking time resolving them, and its choices were driven by which example it copied.

### Construction vs update

- Construction uses `:`: `State.{player: (3, 5), moves: 0, ...}`
- Update uses `=` for existing fields: `State.{...state, quit = true}` and `:` for adding absent fields (`docs/language-guide.md:610-617`).

The model noted the asymmetry explicitly: *"Interesting: construction is `Type.{f: v}` and update is `Type.{...state, f = v}`."* It then used `=` correctly everywhere; all updated fields already existed. A larger edit that adds a field would need `:` instead, and using `=` on an absent field (or `:` on an existing one) is an easy trap.

### Conflicting type declaration spellings

The two text-game examples used different type declarations:

- `smoke.lm`: `type State = {count: U32}`
- `snake-game.lm`: the older nominal declaration spelling using `:=`

The model followed `snake-game.lm` and a note in its context saying parameterized record fields
required `:=`. At the time, both `type F = {a: List(Int)}` and the `:=` spelling checked
successfully; the real difference was nominal vs structural/alias identity. So the example split
was cosmetic here, but it made the model rely on a rule that no longer holds. (The stale memory
note should be retired.)

The syntax has since been unified: `type Name = T` always declares a nominal type, `alias Name = T`
declares a structural alias, and `:=` is only the swap operator. The examples and guide now use
that spelling.

### Qualification and pattern forms

- Both bare `{...state, x = 1}` (`smoke.lm`) and qualified `State.{...state, x = 1}` (`snake-game.lm`, sobokan) are accepted.
- `snake-game.lm` matches bare constructors (`Down`, `Up`) but constructs `Direction.Up`; sobokan matches and constructs `Direction.Up`. Both check.
- The guide says to qualify nominal constructors when the type is fixed and use bare cases when the scrutinee type is known, with a `match value Type.{ ... }` prefix form (`docs/language-guide.md:515-547`), but the accepted overlap means examples do not enforce one style.

**Impact:** low on a small app; cumulative on larger edits. No wrong behavior resulted.

**Recommendation (implemented):** canonicalize `smoke.lm` and `snake-game.lm` to the style the
guide recommends (for example `type State = ...`, consistently qualified `State.{...}` and
constructors), so template-copying does not require judgment. Add a small cheat-sheet table for
construction, update, add-field, and pattern qualification.

## 4. Text-game contract semantics

These are platform-contract constraints rather than Laminar syntax, but they shaped the implementation:

- **Event-driven mode still requires `step`.** With `fps = 0`, `entry.lm` never calls `step`, yet the contract requires a function of that name; the model copied the no-op `fn step(state: State): State { state }` from `smoke.lm`.
- **`done` ends the loop after the frame is shown.** The model spent thinking cycles on whether `r` should restart after a win. Its `onKey` checks `"r"` before the `won` guard, but once `won` is true `done(state)` ends the run and no further keys arrive. It accepted end-on-win and made the win message advertise only `q`. This is a reasonable contract, but "restart after win" is not expressible without changing the contract or the `done` definition.
- **Keys are delivered in batches.** `press` applies every key in the batch before one `Screen.show` and one `done` check (`entry.lm`). Piped input therefore yields initial + final frames, not one frame per move. This is important for anyone writing scripted assertions, and is not obvious outside `entry.lm`.

## 5. Verification and tooling friction (not a language problem, but the main time sink)

This is outside the requested scope, but it dominated the session and should not be mistaken for Laminar language hardness.

- **`laminar run` ignores piped stdin.** Piping the 15-move solution into `bun run laminar run ...` printed only the initial frame, on both the reference path and `--target ts`. Running the same pipe against the existing `smoke.lm` produced the same result, confirming it was not a bug in the new game. The model then switched to the built-artifact path the tests use.
- **The verification harness is the internal compiler API, not a public scripted-run surface.** Building a one-off verification script took about 15 tool calls because:
  - the `@/` import alias only resolves from files inside the repo;
  - `prepareProject` requires a `text` field; omitting it throws a deep `TypeError: undefined is not an object (evaluating 'text.length')` in `parser-generator/lexer.ts` rather than naming the missing option;
  - `prepareProject` returns a project object with no `.ok` flag (diagnostics live under `.checked.diagnostics`), so the model initially printed a huge diagnostic object as a "failure";
  - `buildArtifact` returns the artifact directly and throws `CompileError` on failure (`src/platform-project.ts:620-635`), with no `.ok` / `.diagnostics`;
  - `runArtifact` does return `{ ok, status, stdout, stderr, ... }`.

**Recommendation:**

- Make `laminar run` honor piped stdin (or add a `--script` / `--keys` option). That would turn this verification into one command and help every text-game app.
- Provide a small documented test helper for building and running an artifact with scripted stdin.
- Validate `prepareProject` inputs up front with a readable diagnostic, and document the return shapes of these API functions.

## What did not get in the way

- Pattern matching on tuples, lists, strings, and constructors; recursive list functions; `match` as an expression.
- Structural equality on `(Int, Int)` tuples (`spot == (2, 4)`), `&&`/`||`, and `!=`.
- Record spread updates (`State.{...moved, won = true}`), field access, and string interpolation with `\n`.
- `fps :: U32` annotation requirement and the contract's function set — the model copied them from `smoke.lm`/`snake-game.lm` without trouble.
- Zero type errors and zero logic errors once the `if` parse issue was fixed; the implementation matched the model's plan and the scripted checks passed on the first successful run.

The nearby examples were the biggest enabler. The model copied `contains`, `advance`, recursive row rendering, `width()`/`height()` helpers, the `State` declaration, and `State.{...}` directly from `snake-game.lm`, and the event-driven shape from `smoke.lm`. That also means example inconsistencies directly shape model priors — worth keeping the canonical examples internally consistent.

## Suggested priority

| Priority | Change | Area | Effort |
| --- | --- | --- | --- |
| 1 | Accept newline before `else`, or emit an accurate diagnostic; document the newline rule with a multi-line example (implemented: braced conditionals, `else` may start on the next line) | parser + guide | Small |
| 2 | Scripted stdin support for `laminar run`, or a documented artifact-run helper; guard `prepareProject` missing `text` | CLI + tooling | Medium |
| 3 | Add "Text and strings" / "List recursion" recipes to the language guide (lead with `String.charList`) | docs | Small |
| 4 | Canonicalize `smoke.lm` and `snake-game.lm`; add a record construction/update/pattern cheat sheet | examples + docs | Small |
| 5 | Document text-game key batching and `done`-after-batch semantics for scripted runs | platform docs | Small |

## Appendix: tool-call breakdown

43 unique tool calls (the raw log contains 47 tool-use blocks because 4 tool calls are duplicated in the JSONL; counts below use unique calls):

| Phase | Calls | Share |
| --- | --- | --- |
| Explore examples and platform docs | 8 | 19% |
| Write `sobokan.lm` | 1 | 2% |
| Install dependencies in worktree | 1 | 2% |
| Diagnose and fix multi-line `if` parse errors | 7 | 16% |
| Investigate piped stdin and build verification script | 22 | 51% |
| Formatting check, commit, push | 4 | 9% |

Tool mix: 26 Bash, 9 Edit, 7 Read, 3 Write, 1 ToolSearch, 1 EnterWorktree.
