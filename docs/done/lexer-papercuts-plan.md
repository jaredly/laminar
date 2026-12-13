# Lexer papercuts: contextual colon precedence and trailing whitespace

Historical note: grammar-owned layouts have since replaced the contextual colon
mode described here; see the [completed layout plan](grammar-layouts-plan.md).

Status: implemented on `lexer-papercuts`. The design below was validated against a
throwaway copy of `parser-generator/lexer.ts` before the change. The brace lookahead
in section 3 was added during implementation to keep single-line blocks tight.

## Summary

Two small reader (`parser-generator/lexer.ts`) fixes:

1. **`:` must not outrank a space inside a record or argument list.** Today
   `{x: 2 + 3}` lexes as `x : 2 + 3` grouped `(x : 2) + 3`, because `:` is
   unconditionally tighter than `' '`. A colon should only be tighter than a
   space when the expression is a statement line (the parent is `\n`). Inside
   `{...}`, `[...]`, `(...)`, interpolations and other expression contexts, a
   space should bind tighter, so `x: 2 + 3` is a colon field whose value is the
   spaced expression `2 + 3`.
2. **Trailing spaces must not change a line join.** Today `x \ny` lexes as a
   spaced list while `x\n y` lexes as a newline list. A space at the end of a
   line should be ignored: the newline decides the join in both cases.

Both fixes live in the gap-level loop of `readUntilCloser` and in
`addToWrapper`; no parser or grammar changes are needed.

## Current behaviour (reproduced against HEAD)

Using `compact(readFile(...).node)` and `compact(read(...))`:

| Source                    | Current tree                                             |
| ------------------------- | -------------------------------------------------------- |
| `{x: 2 + 3}`              | `["{ ",[":","x","2"],"+","3"]`                           |
| `{x: 2 + 3, y: 4}`        | `["{,",[" ",[":","x","2"],"+","3"],[":","y","4"]]`       |
| `{case "Hello": return}`  | `["{ ","case",[":",["\"","Hello"],"return"]]`            |
| `[(a: b / m, c: d) => e + f]` | `["[ ",["(,",[" ",[":","a","b"],"/","m"],[":","c","d"]],...]` |
| `x \ny`                   | `["\n",[" ","x","y"]]`                                   |
| `x\n y`                   | `["\n","x","y"]`                                         |

The first three are the colon papercut; the last two are the trailing-space
papercut. `{a: 1}` is already correct (`[":","a","1"]`) only because the value
is a single atom.

## Desired behaviour

| Source                    | Desired tree                                              |
| ------------------------- | --------------------------------------------------------- |
| `{x: 2 + 3}`              | `["{:","x",[" ","2","+","3"]]`                            |
| `{x: 2 + 3, y: 4}`        | `["{,",[":","x",[" ","2","+","3"]],[":","y","4"]]`        |
| `{case "Hello": return}`  | `["{:",[" ","case",["\"","Hello"]],"return"]`             |
| `[(a: b / m, c: d) => e + f]` | `["[ ",["(,",[":","a",[" ","b","/","m"]],[":","c","d"]],...]` |
| `x \ny`, `x\n y`, `x\t\ny` | `["\n","x","y"]` for all three                            |

`fn f(x): String {}` and other statement lines keep the tight colon
(`return: Type` is `[":", ["","return"], Type]`).

## Design

### 1. Two level orderings

`listLevels` stays the statement/tight ordering. Add a second ordering used for
expression contexts, where `:` is looser than `' '`:

```ts
/** Statement lines and the grammar DSL: `:` binds tighter than a space. */
export const listLevels: ListKind[] = ['\n', ';', ',', ' ', ':', ''];

/** Records, argument lists and interpolations: a space binds tighter than `:`. */
const looseLevels: ListKind[] = ['\n', ';', ',', ':', ' ', ''];
```

Both lists contain the same members, so `levels.indexOf(...)` and
`levels.includes(...)` work with either. `listLevels` stays exported because
`grammar-lexer.ts` and `highlight.ts` import it.

### 2. A config switch, defaulting to contextual

```ts
export type Config = {
    // ...
    /**
     * How a `:` outranks a space. `contextual` (language source) only lets a colon
     * bind tighter than a space on a statement line. `tight` keeps the grammar
     * DSL reading, where `name:Rule` must always be a colon list.
     */
    colonPrecedence?: 'contextual' | 'tight';
};

// Patterns bind with `name:Rule`, so they keep the tight colon.
export const grammarConfig: Config = {
    ...defaultConfig,
    id: /[0-9a-zA-Z_']+/y,
    colonPrecedence: 'tight',
};
```

`defaultConfig` needs no new field: `undefined` means `contextual`
(`config.colonPrecedence !== 'tight'`).

The grammar DSL **must** stay tight. Under a loose colon, `[":" name:id
value:ConfigValue]` would parse as a spaced list (`":" name:id value` followed
by `:`, or worse), and every `.cst` file would break. This was verified: all six
`.cst` files produce identical trees with `grammarConfig` when the switch is
added.

### 3. Statement context is tracked per list, not per wrapper

`readUntilCloser` gains a trailing `parentKind?: ListKind` parameter and tracks a
mode:

```ts
const readUntilCloser = (
    i, text, config, expected?, opener = 0, state?, parentKind?: ListKind,
) => {
    const node: { child?: Node } = {};
    const contextual = config.colonPrecedence !== 'tight';
    // A colon is tighter than a space only on a statement line. A wrapper is not
    // one, unless what it holds starts after a newline (a block).
    let statementTight = !contextual || parentKind === '\n';
    // ...
    let pendingLevel: ListKind = '';
    while (i < text.length) {
        // ...
        const levels = statementTight ? listLevels : looseLevels;
        let level = levels.indexOf(pendingLevel);
```

After the gap loop, the join decides the mode for the next item:

```ts
if (contextual) {
    const join = levels[level];
    if (join === '\n') statementTight = true;
    else if (join === ',' || join === ';') statementTight = false;
}
```

That is the whole "contextual" rule:

- Top-level readers pass `parentKind = '\n'`, so statements start tight.
- A wrapper or interpolation passes no `parentKind`, so it starts loose. If its
  first item follows a newline (a `{` block), the first gap joins with `\n` and
  the mode switches to tight for the statements inside.
- A comma or semicolon starts a new expression/field, so the mode goes back to
  loose.
- A colon or space join leaves the mode alone, so `x: <expr>` stays in the
  record mode for the value, and `return: Type` stays in statement mode.

A plain `{` needs one more signal, because a block can open on the same line as
its brace: `{ let g = fn (x: R): R x }`. For a `{` wrapper, look at the gap after
the first token. If that gap is `:`, the brace is a record (`{x: 2 + 3}`) and it
stays loose. Otherwise it is a block of statements and the mode is tight.
Interpolations (`${...}`) and `{:` wrappers are excluded and stay loose.

```ts
const braceBlock =
    expected !== undefined &&
    text[opener] === '{' &&
    text[opener + 1] !== ':' &&
    text[opener - 1] !== '$';
// ...
if (contextual && braceBlock && firstJoin && node.child) {
    // The gap after the first token tells a record from a block.
    firstJoin = false;
    statementTight = levels[level] !== ':';
}
```

This is deliberately one bit of state plus one lookahead, not an AST walk. It is
what makes `fn f(x): String { ... }` and `fn f() { let g = fn (x: R): R x }`
work: the brace is a block, so its statements are tight.

### 4. Replace `listLevels` with the active ordering in the gap loop

In `readUntilCloser` and in `addToWrapper`, every level lookup uses the active
`levels` argument. The colon special cases become:

```ts
if (levels === listLevels && levels[level] === ':' && text[i] === ' ') {
    // On a statement line, a colon binds across spaces.
} else if (levels === listLevels && levels[level] === ' ' && text[i] === ':') {
    level = levels.indexOf(':');
} else if (levels[level] !== ' ' && level < levels.length - 1 && text[i] === '\n') {
    // An explicit separator binds across a newline. A space does not, so trailing
    // spaces on a line cannot change how the next line joins.
} else {
    if (text[i] === ':' && level < levels.indexOf(':'))
        throw new LexError(i, `a ':' cannot be here`);
    level = Math.min(level, levels.indexOf(text[i] as ListKind));
}
```

Notes:

- The first two cases are only meaningful in the tight ordering. In the loose
  ordering the ordinary `Math.min` already handles `' '` and `':'` correctly
  (`':'` has a lower index than `' '`).
- The newline change is the trailing-space fix. The old condition was
  `level < listLevels.length - 1`, which let *any* separator except tight bind
  across a newline. It must now also exclude the space level:
  `levels[level] !== ' '`. Without this, `x \ny` still becomes a spaced list.
- `pendingLevel` becomes a `ListKind` (`''` initially) and is converted with
  `levels.indexOf(pendingLevel)` at each use. This avoids an index from one
  ordering being read in the other if recovery switches modes. (The numeric form
  happens to be safe today because the differing indexes only arise when the
  mode does not change, but the kind form states that invariant locally.)
- The tab branch uses `levels.indexOf(' ')`.
- `addToWrapper` gains a `levels: ListKind[]` parameter, replaces its
  `listLevels.indexOf` calls with `levels.indexOf`, and is called with
  `levels[level]` as the separator kind.

### 5. Call sites

Pass `'\n'` for the statement-level readers only:

```ts
// readLine
readUntilCloser(0, text, config, '\n', 0, undefined, '\n');
// readLines
readUntilCloser(0, text, config, undefined, 0, undefined, '\n');
// readLinesTolerant
readUntilCloser(0, text, config, undefined, 0, state, '\n');
```

Leave these alone (they intentionally start loose):

- the wrapper branch in `read_` (`{`, `[`, `(`, and their `:`-open forms);
- the `readString` interpolation call (`${ ... }`);
- `read`, which reads one node with `read_` and therefore never sees a
  statement context at the top level. `read('{x: 2 + 3}')` works because the
  wrapper starts loose.

## Code sites

| File / symbol                       | Change                                                                 |
| ----------------------------------- | ---------------------------------------------------------------------- |
| `Config` (lexer.ts:126)             | add `colonPrecedence?: 'contextual' \| 'tight'`                        |
| `grammarConfig` (lexer.ts:146)      | set `colonPrecedence: 'tight'`                                         |
| `listLevels` (lexer.ts:445)         | keep; add `looseLevels` next to it                                     |
| `addToWrapper` (lexer.ts:287)       | add `levels` parameter; replace all `listLevels.indexOf` uses          |
| `readLine` (lexer.ts:236)           | pass `parentKind = '\n'`                                               |
| `readLines` (lexer.ts:266)          | pass `parentKind = '\n'`                                               |
| `readLinesTolerant` (lexer.ts:497)  | pass `parentKind = '\n'`                                               |
| `readUntilCloser` (lexer.ts:507)    | new parameter, `statementTight`, `braceBlock` lookahead, `levels`, newline rule, join update, `pendingLevel` kind, `addToWrapper` calls |
| `TypeField` (laminar.cst:174)       | keep only `[":" name:id type:Type]`; the tight-shape fields are unreachable |
| `FnArg` (laminar.cst:687)           | infer `mut` from a kinded function type; drop the unreachable kind rules |

No changes to `scanSource`, `readString`, `readChar`, or `read_`'s wrapper
branch.

## Tests

### Update the test that encodes the old shape

`parser-generator/lexer.test.ts`:

- `should handle stuff` — new inline snapshot:

  ```
  "["[ ",["(,",[":","a",[" ","b","/","m"]],[":","c","d"]],"=>","e","+","f"]"
  ```

- `should handle strings in context` keeps its old shape: `{case "Hello": ...}`
  is a block (its first gap is a space, not `:`), so it stays tight. The brace
  lookahead is what preserves this.
- Uncomment and correct the `should do record with op` test (lexer.test.ts:35):

  ```ts
  it('should do record with op', () => {
      expect(compact(read('{x: a + 1}'))).toEqual(['{:', 'x', [' ', 'a', '+', '1']]);
  });
  ```

### New tests

In `parser-generator/lexer.test.ts`:

- `{x: 2 + 3}` and `{x: 2 + 3, y: 4}` (both fields keep spaced values).
- `[a: b c]` → `['[:', 'a', [' ', 'b', 'c']]`.
- Statement lines stay tight: read `fn f(x): String {}` with `readFile` and
  assert the `:` groups the name and return type, or use `readLine`.
- `readFile('x \ny').node` equals `readFile('x\n y').node`; also tab and CRLF
  variants (`x\t\ny`, `x  \r\ny`).
- `grammarConfig` stays tight: read a small pattern such as
  `["x" name:id type:Type]` with `grammarConfig` and assert the colon lists.
- Existing JSON-style reads (`read` on `{"a": 1, ...}`) are unchanged.

## Verification

Run targeted tests only (per the repo's testing guidance, not the whole suite):

```sh
bun test parser-generator/lexer.test.ts
bun test parser-generator/grammar-lexer.test.ts parser-generator/json.test.ts \
  parser-generator/self.test.ts parser-generator/reconciliation.test.ts
```

Regenerate the checked-in parsers and confirm they are unchanged:

```sh
bun run self            # writes parser-generator/grammar-lexer.ts
bun run laminar-parser  # writes src/frontend/laminar-parser.ts, laminar-syntax.ts
bun run irp             # writes src/ir-parser.ts
git status --short      # expect only the lexer + tests + plan
```

Finally, compare the new reader against HEAD over the corpus: for every `.lm`
file, `compact(readFile(text).node)` should match except where the colon fix is
intended. The validated prototype produced exactly one difference
(`test/diagnostics/codes/duplicate-dependency.lm`) and identical trees for all
six `.cst` files under `grammarConfig` and for JSON-style `read(...)` inputs.

## Validation evidence (prototype)

A scratch copy of `lexer.ts` with the changes above was compared against HEAD:

- 20 of 22 existing `lexer.test.ts` cases pass unchanged; the two failures are
  exactly the old-shape expectations listed above.
- All target cases produce the desired trees, including the examples in this
  document.
- `.lm` corpus: 1 of 220 files differs
  (`test/diagnostics/codes/duplicate-dependency.lm`); the difference is better
  grouping of a function-valued field, with the same AST.
- `.cst` files: all six identical under `grammarConfig`.
- JSON-style reads and `fn f(x): String {}` are identical.
- Grammar acceptance over the `.lm` corpus showed no regressions; `{x: 2 + 3}`
  and its comma variant newly parse.

## Implementation result

Implemented in `parser-generator/lexer.ts` and `parser-generator/lexer.test.ts`,
with grammar adjustments in `src/frontend/laminar.cst` and regenerated parsers:

- `FnArg` infers `mut: true` from a kinded function type in its general rule
  (`f: once () => a`), and the tight-shape alternatives that no longer match were
  removed. `TypeField` kept only the general `[":" name:id type:Type]` rule.
- New lexer tests cover record fields, statement colons, single-line blocks,
  trailing whitespace, and `grammarConfig`.
- `bun test parser-generator/lexer.test.ts` → 29 pass.
- Targeted suites (parser-generator, function-type syntax, impl, ownership,
  diagnostics, examples, highlight, recovery, syntax) all pass.
- The corpus comparison still shows only `duplicate-dependency.lm` changed.
- `web-format.test.ts` fails on `examples/flow.lm` with both the HEAD and the new
  lexer. It is a pre-existing formatter bug (a multi-line block comment is
  emitted as `*/ test` on one line), not a regression.

## Risks and caveats

- **Grammar DSL must set `colonPrecedence: 'tight'`.** Forgetting it breaks
  every `.cst` pattern. The new lexer test covers this.
- **A brace is classified once, from its first field.** A `{` whose first gap is
  `:` is a record; it stays loose until a comma or semicolon, and records use
  commas between fields. Any other brace is a block of statements and stays
  tight. A block statement that began with `name:` would be misclassified, but no
  such statement form exists.
- **`{:` wrappers and interpolations are excluded from the lookahead** and stay
  loose.
- **`grammar-lexer.ts` and `highlight.ts` rank list kinds with `listLevels`.**
  `grammar-lexer.ts` is generated and only parses nodes read with
  `grammarConfig`, so it is unaffected. `highlight.ts` is also used on language
  source (`src/highlight.ts`), whose wrapper contents can now be loose. Its
  level comparison is a view heuristic, not parsing; the targeted highlight tests
  pass. If a mismatch turns up, pass the active ordering into `captureSyntax`
  instead of importing `listLevels`.
- **Recovery mode** (`readLinesTolerant`) uses the same loop; skipped spans keep
  their level and the mode rules above still apply.

## Follow-ups

- Update `docs/plans/tree-sitter-generation-plan.md`: the separator table says
  `a \nb` is **spaced** and `a : b c` groups `a : b`; after this change the
  first is `newline` and the colon rule depends on statement context. The
  external scanner is a second implementation of these rules, so it must mirror
  `statementTight`, `looseLevels`, the brace lookahead and the newline rule, and
  the differential test should cover record fields and trailing spaces.
- Fix the pre-existing `web-format.test.ts` failure: a multi-line block comment
  should end on its own line rather than `*/ test`.
- Consider replacing the `levels === listLevels` identity checks with a named
  boolean (`tight` mode) for readability.
- Consider replacing the `levels === listLevels` identity checks with a named
  boolean (`tight` mode) for readability.
