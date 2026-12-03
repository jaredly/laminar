# Lexer papercuts: contextual colon precedence and trailing whitespace

Status: proposal. No code changes yet; the design below was validated against a
throwaway copy of `parser-generator/lexer.ts`.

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

This is deliberately one bit of state, not an AST walk. It is what makes
`fn f(x): String { ... }` work: the body is a block, its first join is `\n`, and
its statements are tight.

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
| `readUntilCloser` (lexer.ts:507)    | new parameter, `statementTight`, `levels`, newline rule, join update, `pendingLevel` kind, `addToWrapper` calls (lines 603, 623) |

No changes to `scanSource`, `readString`, `readChar`, or `read_`'s wrapper
branch.

## Tests

### Update the two tests that encode the old shape

`parser-generator/lexer.test.ts`:

- `should handle stuff` — new inline snapshot:

  ```
  "["[ ",["(,",[":","a",[" ","b","/","m"]],[":","c","d"]],"=>","e","+","f"]"
  ```

- `should handle strings in context` — the legacy `{case "Hello": return}`
  shape becomes a record-like colon list:

  ```ts
  expect(compact(read('{case "Hello": return}'))).toEqual([
      '{:',
      [' ', 'case', ['"', 'Hello']],
      'return',
  ]);
  ```

  This test is about strings, not the legacy `case` syntax; if that syntax is
  gone, drop the case and use a neutral record instead.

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

## Risks and caveats

- **Grammar DSL must set `colonPrecedence: 'tight'`.** Forgetting it breaks
  every `.cst` pattern. Add the test above so this cannot regress silently.
- **A wrapper's first item decides the mode via its first join.** A record
  written as `{ x: <expr>` (first field on the brace line) is loose and fixed.
  A wrapper that opens and immediately newlines (a block) switches to tight
  after the first gap. A pathological `{ x:\n 2 + 3 }` with the newline *inside*
  the field value would make the continuation tight; this is rare and can be
  revisited with a root-kind lookahead (see follow-ups).
- **Single-line brace blocks with a colon** (`fn f(): X { label: "x" }`) now
  read `label`/`"x"` as a loose field rather than a tight colon. This is the
  intended record reading, but highlighters and formatters that assumed the old
  grouping should be spot-checked.
- **`grammar-lexer.ts` and `highlight.ts` rank list kinds with `listLevels`.**
  `grammar-lexer.ts` is generated and only parses nodes read with
  `grammarConfig`, so it is unaffected. `highlight.ts` is also used on language
  source (`src/highlight.ts`), whose wrapper contents can now be loose. Its
  level comparison is a view heuristic, not parsing, but it should be checked
  against a record with a spaced value; if it matters, pass the active ordering
  into `captureSyntax` instead of importing `listLevels`.
- **Recovery mode** (`readLinesTolerant`) uses the same loop; skipped spans keep
  their level and the mode rules above still apply. Include a malformed record in
  a targeted test to make sure recovery diagnostics do not change.

## Follow-ups

- Update `docs/plans/tree-sitter-generation-plan.md`: the separator table says
  `a \nb` is **spaced** and `a : b c` groups `a : b`; after this change the
  first is `newline` and the colon rule depends on statement context. The
  external scanner is a second implementation of these rules, so it must mirror
  `statementTight`, `looseLevels` and the newline rule, and the differential
  test should cover record fields and trailing spaces.
- Consider a root-kind lookahead for wrappers whose first field is split across
  a newline, if real code hits that case.
- Consider replacing the `levels === listLevels` identity checks with a named
  boolean (`tight` mode) for readability.
