# Semantic highlighting in the web playground

Extend the playground's syntax highlighting so that names show what the checker knows about them:

- for a variable, its kind: shared, `mut`, lens (read-only), `mut` lens or `own` lens;
- for a function, whether calling it performs effects and whether it can throw.

## Visual design

Each channel means one thing, so the styles combine and can be learned one at a time.

### Variables

Color says whether you can write. Italic says it is a lens. A solid underline says you own the
lens, so its cleanup is yours.

| Kind | Color | Italic | Underline | Token modifiers |
| --- | --- | --- | --- | --- |
| shared | default text | | | none |
| `mut` | coral `#ff9e8a` | | | `mutable` |
| lens (`~`) | default text | yes | | `lens` |
| `mut` lens | coral | yes | | `lens`, `mutable` |
| `own` lens | coral | yes | solid | `lens`, `mutable`, `owned` |

### Functions

| What a call does | Style | Token modifiers |
| --- | --- | --- |
| nothing | blue `#8eb8ff` (today's function color) | none |
| only what its arguments do | lavender `#c3b6ff` | `polymorphic` |
| performs an effect | pink `#f28fd0`, bold | `effectful` |
| can throw | dotted underline, on top of any of the above | `throwing` |

A function that may throw and also calls a callback shows the dotted underline and is lavender,
unless it has effects of its own.

A variable that holds a function gets both sets of styles. If it is shared, which is the usual
case, the function color applies. Otherwise the kind picks the color, and bold and the dotted
underline still show purity. If a name needs both the solid and the dotted underline, draw the
dotted one as a `border-bottom`.

Types, fields, constructors, keywords and literals keep their current colors. The current
parameter color (`#e4c79b`) applies only until semantic results arrive.

## Design decisions

- **The checker records the kind of each binding.** `BindingRecord` gains
  `access: 'shared' | 'mut' | 'lens' | 'mut-lens' | 'own-lens'`. Today it cannot be recovered
  reliably: `let view = ~x` and a computed lens are both `kind: 'alias'` with a borrow, lens
  parameters keep their mode only in the signature, and `shared` lists a place only once some lens
  is taken of it. Reconstructing this in the language service would duplicate checker rules.
- **Highlighting lives in the language service**, not in `web/`. `semanticTokens` gains the
  modifiers above, so editors on the LSP get them too, and a later
  [move to Monaco](../tasks/playground-language-server.md) reuses them unchanged.
- **The playground checks each document once.** The inspection already checks the document and
  holds the checked module graph. `sourceIndex` reads that, rather than the worker running
  `analyzeDocument` as a second check.
- **A use is colored by its type at that use.** In `apply(boom, 1)`, `apply` is marked as throwing,
  while its declaration is lavender. This shows where errors enter a program.
- **A lens's cleanup counts toward the function that returns it.** A function returning an owned
  lens may do nothing when called and then print when the scope ends. The caller still causes that,
  so purity is the union of the arrow's effects and throws and those of ending its result.
- **Waiting is an effect.** `Async` counts. The reserved `%cancelled` case is not a throw.
- **Dependencies (`needs`) are not shown.** They are neither effects nor errors.
- **Pure syntax drops the coral.** Every binding there is `mut` and every lens writable, so the
  color would say nothing. Italic, underline and the function styles stay.
- **Unknown is unstyled.** A name the checker did not resolve keeps its syntax color. It is never
  shown as pure or shared by default.
- **Color alone separates shared from `mut`.** Adding a second cue would collide with a channel
  above. Coral and the default text also differ in lightness, but check this in a
  color-blindness simulator during phase 5 and adjust the hex values if needed.

## Phases

### 1. Record binding access in the checker (complex)

- Add `access` to `BindingRecord` (`src/frontend/elaborated.ts`) and fill it for locals,
  parameters, pattern names, aliases and captures.
- The inputs are in `src/frontend/infer/places.ts` and `infer/context.ts`: the written `mut`
  (`Id.shared`), a parameter's lens mode, `Root.readOnly`, `Root.shared` and `Root.ownedLens`.
  Some are decided after `declare` runs, so compute the value when the elaboration is finished.
- Check what compares or serializes bindings (`verify-elaboration.ts`, snapshots).

Tests, one per row: `let`, `let mut`, plain and `mut` parameters; `~x`, `mut ~x` and `own ~x`
parameters; `let v = ~place` of shared and of `mut` storage; `let f = ~open()`; names from
`match ~v` and `let (a, b) = ~pair`; a closure capture; an owned lens that has moved.

### 2. Compute access and purity in the source index (complex)

- In `src/language-service/source-index.ts`, give declarations and occurrences `access` and
  `purity`, where `purity` is
  `{ effects: Level, throws: Level, effectNames: string[], errorNames: string[] }` and `Level` is
  `'none' | 'conditional' | 'yes'`. Put the classification in its own module.
- `effects` is `yes` if the arrow or its result lens has a name. It is `conditional` if instead
  one of its sets is, or includes, a set that a parameter brings in. An empty set on a parameter
  is still conditional: inside `apply(f, x)`, `f` is not known to be pure. Collect the
  parameters' set ids from the enclosing functions' types.
- `throws` is `yes` if the row lists a named case (`namedCases`), and otherwise `conditional` if it
  has a row variable.
- Each occurrence uses its own instantiated type. Check that method calls (`v.size()`), imported
  and hosted operations, and builtins all get one.

Tests: a pure function, a printing one, a throwing one, a higher-order one at its declaration and
at a pure, printing and throwing use, a catch that swallows everything, a lens whose cleanup
prints, a function that waits, and a recursive group.

### 3. Emit semantic token modifiers (simple)

- In `src/language-service/semantic-tokens.ts`, append the modifiers `mutable`, `lens`, `owned`,
  `effectful`, `throwing`, `polymorphic` to the legend and set them from `access` and `purity`.
  `conditional` effects or throws give `polymorphic`, unless effects are `yes`. Only `throws: 'yes'`
  gives `throwing`.
- Keep the token type of a binding (`variable` or `parameter`). A binding with `purity` gets the
  purity modifiers too.
- Update the legend expectations in `test/lsp/`, and list the modifiers in
  `docs/language-server.md`.

### 4. Send highlights from the playground worker (complex)

- Have `checkDocumentSource` (`src/document-checker.ts`) return the checked module graph, and the
  insertion where a platform appended source, in the shape `sourceIndex` takes.
- Add `highlights` to `Inspection`: for each identifier in the document, its span, modifiers and a
  one-line description such as `mut lens: Int` or `performs Console.Stdout; throws Bad`.
- Compute it in `web/inspect.ts` before lowering, so a backend failure does not lose it.
- Cover a plain document, a bundled platform application, pure syntax, and a document with a type
  error (other definitions keep their highlights) in `test/web-inspect.test.ts`.

A syntax error stops the check, so no highlights arrive until the source parses again. Phase 5
covers what the editor shows meanwhile.

### 5. Render in the editor (complex)

- `SourceEditor` takes `highlights` with the source they were computed for. It draws the lexical
  highlighting first and adds classes to identifiers. Move `syntaxColors` into CSS classes in
  `web/editor.css` so the modifiers can compose.
- While a check is pending, or after a syntax error, keep the last highlights and shift them across
  the edit: unchanged prefix, unchanged suffix, and drop whatever the edit touched. Without this the
  colors flash on every keystroke.
- New results must repaint without moving the caret or taking focus: call the highlight function
  between `jar.save()` and `jar.restore()` only when the editor has focus. Undo must still work.
- Show the description as the span's `title`.
- `:root` sets `font-synthesis: none`, so check that the editor's monospace fonts have real italic
  and bold faces and that bold does not change the column width.

Verify in Chromium with a screenshot of one example that shows every row of both tables.

### 6. Legend and toggle (simple)

- Add a "Semantic colors" toggle to the source panel, on by default, saved in `localStorage`.
- Add a small legend next to it, with each sample styled by the same CSS classes as the editor.
- Note the feature in `docs/language-guide.md` or the playground's help text.

## Checks

Run `bun run typecheck`, `bun run format:check`, `bun run web:build` and the targeted test files
named above. Measure the inspection time of the largest playground example before and after phase
4; computing highlights should add less than 10%.

## Not included

- Showing when a variable has been moved out or is suspended by a borrow. That changes from point
  to point, unlike kind.
- Theme settings for Zed and Vim to style the new modifiers.
