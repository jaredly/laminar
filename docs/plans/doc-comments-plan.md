# Plan: load-bearing documentation comments

Status: stages 1 and 2 implemented; stage 3 partially implemented (2026-12-05). This plan supplies
the descriptions that phase 3 of the [`derive schema`
plan](derive-schema-plan.md#3-add-metadata-and-common-validation) consumes. It also implements the
documentation-comment attachment rule required by the [language server
plan](language-server-plan.md). Stage 3's formatter preservation, `doc-comment` highlight role, and
playground display landed; the language-server hover/completion/symbols wiring waits on the server
milestones, which do not exist yet.

## Goal

A three-slash comment describes the declaration that follows it, and that description is
available to tools and to generated schema descriptors:

```laminar
/// A window's saved settings.
type Settings := {
    /// The window title.
    title: String,
    /// Whether to draw a preview pane.
    preview: Bool,
}

/// Open a saved settings file.
fn openSettings(path: String): Result(Settings, String) { ... }
```

There is one string per declaration. It is called the declaration's **description**. There is no
separate label and no separate help text. Descriptions are free text, not identifiers: they never
rename fields, cases or external keys.

The feature is metadata only. It does not affect parsing meaning, type checking, ownership,
lowering, runtime behavior, equality or type identity. It is load-bearing in two places:

- schema descriptors expose descriptions for nominal types, record fields and (proposed) enum
  cases;
- the language server uses them for hover, completion and document symbols.

## Decisions confirmed

Confirmed by the owner on 2026-12-04:

- Documentation comments are `///` line comments, not `/** ... */` blocks.
- A `///` block immediately before a declaration belongs to that declaration.
- A `///` block immediately before a record field line belongs to that field.
- Every top-level form can carry a description, not only type declarations.
- The description is one string. There are no `label` or `help` parts.
- Schema bounds (`min`/`max`) are out of scope. Applications that need more validation do it in
  ordinary code.

## Scope

In scope:

- top-level imports, type aliases, nominal types, functions, constants, impls, derive items,
  tests and rejects blocks;
- members inside an `impl`;
- fields of record types, including the backing record of a nominal type;
- one normalized `description` string per declaration;
- schema descriptor consumption;
- editor hover/completion/documentation consumption and comment-preserving formatting.

Deferred:

- block documentation comments (`/** ... */`) and inner/module comments (`//!`);
- structured doc tags such as `@param`, `@deprecated` or `@example`;
- a documentation renderer or generated documentation site;
- descriptions for builtin declarations (the language server plan already reserves a policy for
  builtin metadata);
- parameter descriptions and local-binding descriptions;
- union-case descriptions are **proposed** below but need confirmation; they are not needed for
  top-level forms or record fields, but the schema descriptor already has a place for them.

## Existing foundations

| Current implementation | Change needed |
| --- | --- |
| The reader discards comments. `parser-generator/lexer.ts:123-124` defines the comment regexes and `:364-393` skips them; nothing survives into the reader tree. | Do not change the grammar. Recover comments with the existing lossless `scanSource` (`parser-generator/lexer.ts:830-883`), which already emits `whitespace`, `comment`, `string` and punctuation tokens with exact spans. |
| Every top-level item has a source span. `parseSource` records `{start, end}` for each item (`src/parse.ts:43-44,81-82`) and sorts items by start (`:109`). | Use item spans as attachment points. No parser regeneration. |
| AST nodes carry start `loc` (`src/frontend/ast.ts`), including `TypeEntry` (`:575-580`). Most do not carry `end`. | Leading attachment only needs starts; adjacency is checked against raw source text. |
| No AST node carries documentation and there is no trivia. | Add a separate `DocIndex` over the parsed report rather than changing every AST union. |
| `ImplItem.items` nests `FileItem[]` (`ast.ts:143`). | Walk impl members recursively as attachment points. |
| `TypeField` is reused by `NeedsItem` (`ast.ts:93-96`). | Only treat fields inside record/union **type** nodes as documentable, not every `TypeField`. |
| The formatter already replays comments by offset (`web/format-source.ts:14-63`). | Preserve `///` blocks as comments and add round-trip tests. |
| Highlighting already gets comments from `scanSource` (`src/highlight.ts:20-33`). | Optionally add a distinct `doc-comment` role, but do not change lexical losslessness. |
| The language server plan requires a shared attachment rule (`language-server-plan.md:119,131`). | This plan supplies it; the server consumes it later. |
| The schema prototype exposes `Field = {key, label, schema}` and `Case = {key, label}` (`src/frontend/schema-library.ts:59-60`). | Phase 3 replaces `label` with `description: Option(String)` and uses the same text for the field's presentation. |

Comments are not grammar rules and cannot become them cheaply: the reader deletes comments
before the grammar sees a tree, and a line comment currently changes list grouping while a block
comment does not. A grammar change would touch the generated parser, the CST, highlighting and
the proposed tree-sitter lowering. A post-parse pass over `scanSource` avoids all of that.

## Syntax and association

### What counts as a documentation comment

A documentation line is a line comment whose first non-whitespace characters are exactly `///`:

- it must begin the line; only indentation may precede the slashes;
- exactly three slashes; `////` is an ordinary comment;
- the rest of the line is text.

`///` is currently lexed as an ordinary `//` comment, so the doc pass must inspect the comment
text and require the `///` prefix. A `///` sequence inside a string or block comment is not a
documentation comment because `scanSource` does not emit it as a line-comment token.

### Blocks

A block is one or more documentation lines with no blank line and no other token between them.
A blank line, an ordinary `//` comment, code, or a string ends the block. A line containing only
`///` is an empty documentation line and remains inside the block.

The nearest block before a declaration attaches. Earlier blocks separated by a blank line remain
ordinary comments. A documentation block at end of file, before a closing brace, or before a
construct that is not an attachment point also remains an ordinary comment.

Association is deliberately strict: a blank line between the block and the declaration means the
block does **not** attach. This prevents a decorative `///` section heading from silently becoming
a field's user-visible description. Unattached blocks are not errors initially; they behave like
ordinary comments. A later lint may report suspected misattachment.

### Normalization

For each line:

1. remove all indentation before the slashes;
2. remove exactly the three slashes;
3. remove at most one following space (or tab), preserving any additional indentation;
4. remove the line terminator, including the `\r` of CRLF input.

`scanSource` line-comment tokens include their trailing newline, so the line text and the block
span are derived from the token after removing that terminator.

Join the resulting lines with `\n`. Trim leading and trailing empty lines but keep interior empty
lines. Do not wrap, collapse whitespace, parse Markdown, or interpret escapes. A block whose text
is empty after trimming is treated as absent, not as an empty description.

Examples:

```laminar
/// The window title.
/// Shown in the title bar.
title: String,
```

becomes `"The window title.\nShown in the title bar."`.

```laminar
/// Layout options:
///
/// - compact
/// - roomy
```

becomes `"Layout options:\n\n- compact\n- roomy"`.

### Attachment points

The pass attaches a block to the first documentable source node that starts after the block, when
the only text between them is whitespace with no blank line.

Documentable nodes:

- every top-level `TopItem`: `ImportItem`, `TestItem`, `RejectsItem`, and each `FileItem`
  variant (`Linear` functions with a name, `Decl`, `TypeDecl`, `ImplItem`, `ConstItem`,
  `DeriveItem`);
- every member of an `ImplItem.items` list, under the same rules;
- every field of a record type (`TypeEntry`), including record types nested in another type;
- proposed: every case of a union type in a nominal backing.

Not documentable:

- record fields in `NeedsItem` (the AST reuses `TypeField`, but `needs` has no descriptions);
- expressions, parameters, local bindings, patterns, imports' exposed names, and other
  non-declaration positions;
- synthetic/generated nodes and nodes whose `loc` is copied from another source node.

For a top-level function, the attachment point is the start of the `fn` item, which is the
top-level item span. For an `impl`, a block before `impl` belongs to the impl; a block after `{`
belongs to the first member. For a `derive` item, the block belongs to the derive request, not to
the type declaration. The nominal type's own declaration supplies the schema root description;
the derive item's description is tooling metadata and does not replace it.

### Avoid accidental attachment

The pass must not treat these as documentation:

- `///` after code on the same line;
- `///` inside a multi-line string or block comment;
- `///` followed by a blank line and then a declaration;
- `///` followed by an ordinary comment and then a declaration;
- `///` before a non-documentable construct.

In each case the text remains an ordinary comment. No compiler behavior changes.

## Representation and API

Add a platform-neutral pass, for example `src/frontend/doc-comments.ts`:

```ts
type DocLine = { text: string; span: Span };
type DocBlock = { text: string; span: Span; lines: DocLine[] };
type DocIndex = {
    /** Every `///` block, attached or not, for tooling and diagnostics. */
    blocks: readonly DocBlock[];
    /** Attached description by the declaration's start offset. */
    byStart: ReadonlyMap<number, DocBlock>;
};

function indexDocComments(source: string, report: ParseReport): DocIndex;
function descriptionAt(index: DocIndex, start: number): string | undefined;
```

The index is built from `scanSource(source)` plus `report.items` and a walk of each valid item's
AST. It is returned alongside the parse result or stored in the immutable source snapshot used by
the language server. Attaching through `byStart` is preferred over adding `doc?:` to every AST
union for three reasons:

- the AST is generated and widely consumed; documentation is not needed by lowering;
- most nodes share a `loc` only when they are synthetic, so keying by source start is unambiguous
  for source declarations;
- tooling can render or validate all blocks without walking the whole tree.

If a consumer needs attached docs in the AST for ergonomics, add a `doc?: DocComment` field to the
specific documentable variants later; the index remains the source of truth. Do not put
descriptions into the parser grammar or generated parser.

`DocBlock.span` covers the slashes and text, not the trailing newline. `DocLine.span` supports
precise hover and diagnostics within one line.

## Consumers

### Schema descriptors

This plan's phase 3 integration is the only compiler consumer:

- the nominal type declaration's description becomes the root `NominalKind` description;
- a record field's description becomes that `Field`'s description;
- proposed: a union case's description becomes that `Case`'s description;
- derivation reads the `DocIndex` through its existing context/request rather than re-scanning
  source; nested nominal types contribute their own descriptions through their runtime
  descriptors;
- absent descriptions are `Option.None`, and consumers fall back to the source key or type name
  for display. Presentation libraries may humanize the key; the compiler does not;
- descriptions never rename external keys and never affect decode/encode acceptance.

The descriptor library changes are described in the
[`derive schema` plan](derive-schema-plan.md#metadata-defaults-and-validation). In particular,
`label` becomes `description: Option(String)`, and `min`/`max` are removed rather than left as
unused fields.

A description-only change must change generated documentation and form models, so descriptions
belong in the schema/artifact fingerprint. They do not belong in the type checker's semantic
identity or in the shared validation corpus.

### Language server

The server plan already lists hover and completion as early features. This plan supplies the
missing attachment rule so all editors agree:

- hover renders the attached description as Markdown above the resolved type;
- completion items carry it as `documentation`;
- document symbols use the description as detail where the protocol allows;
- signature help and parameter documentation are later work because parameters are not
  documentable yet;
- builtins use their own stable metadata, never source comments.

The server must rebuild the index when the document version changes and must never apply offsets
from an old version to new text.

### Highlighting and formatting

Highlighting already receives comment tokens from `scanSource`; add a distinct documentation role
only if the editor theme needs it. The formatter must preserve `///` blocks, blank-line
separation, indentation and line order. Comment-preserving formatting already exists; add
round-trip tests for doc blocks before, between and after declarations.

## Semantics and caching

- Descriptions have no effect on parsing, checking, ownership, optimization, lowering or runtime
  behavior. A program with every doc comment removed has the same meaning and the same compiled
  output.
- Descriptions do not participate in type equality, nominal identity, exported type signatures or
  validation. They are not accepted as keys.
- Descriptions are part of generated schema descriptors and generated forms, so they participate
  in artifact invalidation. Include them in the schema fingerprint or a sibling documentation
  fingerprint; a description-only edit may reuse type checking but must regenerate affected
  artifacts.
- The `DocIndex` is derived from one immutable source snapshot. Cache it with that snapshot and
  never mix indices across versions.

## Diagnostics

Phase 1 adds no new errors. A `///` block that does not attach is an ordinary comment. Reasons:

- `///` is already legal `//` syntax, and decorative or commented-out documentation is common;
- a load-bearing metadata system should not make an intentional section heading fail the build;
- diagnostics currently have no warning severity. If a lint channel appears later, report
  suspected unattached blocks there.

A future lint may report an unattached block immediately followed by a declaration after one
blank line, since that is the most likely mistake. The grammar and type checker do not depend on
that lint.

## Delivery stages and acceptance gates

### 1. Index and attach top-level forms and record fields

Implement `doc-comments.ts` over `scanSource` and `ParseReport`; add the `DocBlock`/`DocIndex`
types; attach to all top-level forms, impl members and record-type fields. Add unit tests for
normalization, CRLF, blank lines, ordinary comments, multi-line strings, block comments,
decorative `///`, duplicate blocks, empty blocks and nested impl/type contexts.

Gate: every top-level form variant and every record field can carry a description; `//` and
`/* */` behavior is unchanged; parsing and checking results are unaffected when descriptions are
added or removed; all reported attachment spans slice the expected source. A program that never
reads descriptions compiles to the same output with or without them.

### 2. Schema descriptions

With `derive schema` phase 3, read the type, field and (if confirmed) case descriptions into the
generated descriptor. Replace `label` with `description: Option(String)` in the schema library
and prototypes; update the CLI/form consumers to fall back to the key. Extend the fixture corpus
so descriptions appear in descriptors but do not change accepted values or error codes.

Gate: `Settings.describe()` carries the type's and each field's description; a missing description
falls back to the key; changing only a description changes generated artifact metadata but no
decode/encode outcome; descriptions never rename keys.

### 3. Editor and formatting integration

Wire the index into hover, completion and document symbols in the language server; add a
documentation highlight role if needed; verify formatter round trips. This stage may follow the
server's existing milestones and does not block schema phase 3.

Gate: hover over a type, function, constant, impl member and field shows its description; the
formatter preserves every doc block; no editor feature invents documentation when none is
attached.

### 4. Union cases and further forms (proposed)

If confirmed, attach descriptions to union cases in nominal backings and expose them as
`Case.description`. This is required if schema case descriptions are to come from source.
Builtin documentation, block doc comments and structured tags remain separate follow-ups.

Gate: an enum's cases carry descriptions in its schema descriptor; a case without a doc comment
falls back to its source case name.

## Changes required in the `derive schema` plan

When this plan lands, revise the parent plan's metadata section and its stage 1 "Settled
customization grammar":

- remove the `label`, `help`, `min` and `max` clauses; descriptions come from doc comments and
  numeric bounds are out of scope;
- change `Schema.Field` and `Schema.Case` from `label: String` to `description: Option(String)`;
- change `NominalKind` to carry the type's description separately from its source name;
- restate phase 3 as consuming attached descriptions rather than parsing a metadata block;
- keep labels/help out of validation and out of external keys, and include descriptions only in
  the artifact/documentation fingerprint.

Defaults come from the separate [record field defaults plan](record-field-defaults-plan.md), not
from this metadata system.

## Open decisions

Confirm these in stage 1:

1. **Union cases.** Include `///` before cases of a nominal union in the same attachment rule?
   Recommended yes, because the schema descriptor already describes cases and there is otherwise
   no source for their descriptions.
2. **Strict blank-line rule.** Keep blank lines as a separator with silent non-attachment, or
   allow attachment across a blank line like some editors? Recommended strict and silent.
3. **Tests, rejects and imports.** They are top-level forms and get descriptions in the AST/index,
   but no consumer uses them initially. Recommended yes for uniformity.
4. **`////` and trailing `///`.** Treat both as ordinary comments. Recommended yes.
5. **Side table versus AST field.** Start with `DocIndex.byStart`; revisit only if a consumer
   cannot use the map. Recommended side table.
6. **Description text format.** Store raw text and leave Markdown rendering to consumers.
   Recommended yes.
