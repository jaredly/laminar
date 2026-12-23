// Editor metadata for the Laminar grammar (src/frontend/laminar.cst), read by
// parser-generator/editor/tree-sitter/make.ts. The generator holds none of these facts itself.
import type { EditorMetadata } from '@/parser-generator/editor/tree-sitter/emit.ts';

/**
 * The conflicts that the tree-sitter grammar declares: places where the lowered grammar can read
 * the same text in two ways and an LR parser cannot tell which until later, so it keeps both and
 * picks one by the alternative's rank (dynamic precedence). Each set is made of lowered rule ids as
 * the generator prints them (see `bun run tree-sitter -- --print-conflicts`). An id like
 * `Linear__alt1` is the part of `Linear` that several of its specializations share (factor.ts), and
 * `Linear__all` is `Linear` for input that may hold every kind of gap (contexts.ts).
 *
 * The generator fails on a conflict that is not listed, and the command prints the list that the
 * grammar needs now. It never edits this file. A conflict that disappears after a grammar change is
 * reported by the same command as "not needed". Before adding one, check that it cannot be removed
 * by changing the grammar or the lowering, since each one costs parse states and risks a parse
 * that drops the right reading (docs/plans/tree-sitter-generation-plan.md, Phase 5 results).
 */
export const laminarConflicts: readonly (readonly string[])[] = [
    // Lens and Linear both start with a name, a call or a dotted name, so after `name` the parser
    // cannot tell a lens (the left side of `:=`) from an expression until it sees `:=` or not.
    ['Lens__alt0', 'Linear__alt1'],
    ['Lens__alt0', 'Lens__alt4', 'Linear__alt1'],
    ['Lens__alt0', 'Lens__alt4', 'Linear__alt0', 'Linear__alt1'],
    ['Lens__alt4', 'Linear__alt0'],
    ['Lens__alt4', 'LinearOps_one__none'],
    ['Lens__all', 'Linear__alt19'],
    ['FileItem__alt0', 'Lens__alt0', 'Linear__alt1'],
    ['FileItem__semi_comma_space_colon_tight', 'Linear__all'],
    // `1.5` is a float, or `1` followed by a tight `.5` suffix, until the next token.
    ['Linear__alt0', 'Linear__alt1'],
    // Dotted names and calls inside a lens: `a.b(c)` is one alternative or a target and its ops.
    ['LensPart_one__none', 'Lens__alt4'],
    // A braced block, a record and a newline list inside braces all start with `{`.
    ['BraceBlock__all', 'Linear__all'],
    ['Linear__all', 'Term__semi_comma_space_colon_tight'],
    ['FileItem__all', 'FileItem__semi_comma_space_colon_tight'],
    ['Linear__all', 'Linear__semi_comma_space_colon_tight'],
    // `not`, `if` and `else` are infix parts and also start an expression.
    ['IfPart_one__colon_tight', 'Linear__alt1'],
    ['IfPart_one__colon_tight', 'Linear__alt19'],
    // A pattern with a tight suffix, as one entry of a list or on its own.
    ['Pat__none', 'Pat__space_colon_tight'],
    ['PatPart_one__none', 'Pat__space_colon_tight'],
    // Types: a name with tight parts (`a.b`, `Box<a>`) as one entry or a run of parts.
    ['TypeArgs__none', 'Type__alt0'],
    ['TypePart_one__none', 'Type__alt0'],
    ['TypePart_one__none', 'Type__alt1'],
    ['TypePart_one__none', 'Type__alt0', 'Type__alt1'],
    ['Type__all', 'Type__alt0'],
    ['Type__colon_tight', 'Type__none'],
    ['NeedsItem__all', 'TypePart_run__tight'],
];

/**
 * Alternatives that win an ambiguity whatever their rank says (see `EditorMetadata.priorities`).
 * The strict parser takes the first alternative that matches, and rank alone does not reproduce
 * that where a later alternative makes a cheaper tree. Check a change here with
 * `bun parser-generator/editor/tree-sitter/measure.ts choices`.
 *
 * - `FileItem#2` is `name :: Type`, which the infix alternative of `Linear` reads too.
 * - `Linear#31` is `lens := value`, which the infix alternative after it reads too, with `:=` as
 *   its operator.
 * - `Linear#32` is infix, and `Linear#34`, for expressions that mix in `not`, reads `a + {}` too.
 *   The bonus is small because it counts once per infix expression, and nested ones add up.
 * - `Lens#11` is a lens and its suffixes. `Lens#12`, for a longer dotted name, reads `A.B` too.
 */
export const laminarPriorities: Readonly<Record<string, number>> = {
    'FileItem#2': 1000,
    'Linear#31': 1000,
    'Linear#32': 100,
    'Lens#11': 100,
};

export const laminarEditor: EditorMetadata = {
    name: 'laminar',
    entry: 'File',
    // `///` starts a documentation line, and `////` is an ordinary comment (see doc-comments.ts).
    docComment: { prefix: '///', notFollowedBy: '/' },
    conflicts: laminarConflicts,
    priorities: laminarPriorities,
};

export default laminarEditor;
