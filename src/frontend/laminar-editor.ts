// Editor metadata for the Laminar grammar (src/frontend/laminar.cst), read by
// parser-generator/editor/tree-sitter/make.ts. The generator holds none of these facts itself.
import { laminarCaptures, laminarKeywords } from '@/parser-generator/highlight-metadata.ts';
import type { EditorMetadata } from '@/parser-generator/editor/tree-sitter/emit.ts';

/**
 * The conflicts that the tree-sitter grammar declares: places where the lowered grammar can read
 * the same text in two ways and an LR parser cannot tell which until later, so it keeps both and
 * picks one by the alternative's rank (dynamic precedence). Each set is made of rule ids as the
 * generator prints them (see `bun run tree-sitter -- --print-conflicts`):
 *
 * - `Linear_infix_expression` is the node that the alternatives of `Linear` with that label make.
 * - `Linear__with_boolean` holds the alternatives that several specializations of `Linear` share,
 *   named after the first label among them (factor.ts).
 * - `LinearStatement__semi_comma_space_colon_tight` and its `LensStatement` counterpart hold the
 *   specializations of one block statement, whose list the grammar now reads flat.
 * - `Linear__all` is `Linear` for input that may hold every kind of gap (contexts.ts).
 *
 * Adding an alternative does not change these names, unless its label comes before the others.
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
    ['Linear__with_boolean', 'Linear_float'],
    [
        'Lens__with_list_expression',
        'Lens_call_expression',
        'Lens_constructor_expression',
        'Lens_dotted_expression',
        'Lens_wrapper_expression',
        'Linear__with_boolean',
        'Linear_constructor_expression',
    ],
    ['FileItem_signature_declaration', 'Lens__with_list_expression', 'Linear__with_boolean'],
    ['Lens__with_list_expression', 'Lens_call_expression', 'Linear__with_boolean'],
    ['Lens__with_list_expression', 'Linear__with_boolean'],
    // One item, or the first statement of a block list.
    ['LinearStatement__semi_comma_space_colon_tight', 'Term__all'],
    ['Lens_tuple_expression', 'Linear_tuple_expression'],
    ['Lens_list_expression', 'Linear_list_expression'],
    // The same after a whole part that both rules have: `Some(a)`, `(a, b)`, a `match`, or a `let`
    // in braces.
    ['Linear__with_boolean', 'Linear_constructor_expression'],
    ['IfPart_one__colon_tight', 'Linear__with_boolean'],
    // After `try`, the body is read as `Linear` for the long form and as `TightOperand` for the
    // short one. Every tight operand can start a `Linear` too, so the parser keeps both readings
    // until `catch` or the end of the expression says which form it is.
    ['Linear__with_boolean', 'Linear_float', 'TightOperand__with_boolean'],
    ['Linear__with_boolean', 'TightOperand__with_boolean'],
    [
        'Linear__with_boolean',
        'Linear_constructor_expression',
        'TightOperand__with_boolean',
        'TightOperand_constructor_expression',
    ],
    ['Linear__with_float', 'TightOperand__colon_tight'],
    ['IfPart_one__colon_tight', 'Linear_infix_expression'],
    // `A` starts a constructor call, a dotted name or a wrapper in a lens, and stands alone in both.
    [
        'Lens__with_list_expression',
        'Lens_call_expression',
        'Lens_constructor_expression',
        'Lens_dotted_expression',
        'Lens_wrapper_expression',
        'Linear__with_boolean',
    ],
    ['Linear_string', 'TightOperand_string'],
    ['Linear_tuple_expression', 'TightOperand_tuple_expression'],
    ['Linear_list_expression', 'TightOperand_list_expression'],
    ['Linear_vector_expression', 'TightOperand_vector_expression'],
    // The parentheses in `f(a)` are those of a lens call or a suffix, and in `A.B(a)` those of a
    // constructor or a part of a longer dotted name.
    ['Lens_constructor_expression', 'Linear_constructor_expression'],
    ['Lens_call_expression', 'LinearOps_arguments'],
    // Types: an effectful flat type and a plain one start alike and only part ways at the `!`.
    [
        'EffectfulName_type_identifier',
        'EffectfulRun__all',
        'Type_dotted_type',
        'Type_generic_type',
        'Type_lens_type',
        'Type_type_identifier',
    ],
    [
        'EffectfulName_type_identifier',
        'EffectfulRun__all',
        'Type_generic_type',
        'Type_lens_type',
        'Type_type_identifier',
    ],
    ['EffectfulRun_statement_2', 'Type__with_type_identifier'],
    // A pattern as one entry of a list or on its own.
    ['Pat__none', 'Pat__space_colon_tight'],
    ['Linear_constructor_expression', 'TightOperand_constructor_expression'],
    ['ConstrainedType_function_type', 'TypeTuple_tuple_type', 'Type_function_type'],
    // A parameter of a function type and the parentheses around a type start alike, until `=>`.
    ['TypeParam__space_colon_tight', 'TypeTuple_tuple_type'],
    ['Lens_match_expression', 'Linear_match_expression'],
    ['EffectfulName_type_identifier', 'EffectfulRun__all', 'Type_lens_type'],
    ['LensBlockFirst_let_statement', 'LinearLetStatement_let_statement'],
    ['LensPart_lens_arguments', 'Lens_constructor_expression'],
    ['EffectfulName_type_identifier', 'EffectfulRun__all'],
    ['TypeTuple_tuple_type', 'Type_function_type'],
    ['Type__colon_tight', 'Type__none'],
    ['PatPart_pattern_arguments', 'Pat_constructor_pattern'],
    ['LensPrefixedMatch__colon_tight', 'LinearPrefixedMatch__colon_tight'],
    ['EffectfulContinuation__tight', 'TypePart_one__none'],
    ['EffectfulAfterDotted_statement', 'TypePart_one__none'],
    ['EffectfulSegmentName_type_segment', 'TypePart_type_segment'],
    // A `..` has the end of its range right after it, or after a gap.
    ['LinearOps_one__none', 'LinearOps_range_end'],
    // `!a.b[i]` is a copy, and also the start of the range `!a.b[i]..n` until its `..` is missing.
    ['LensOp_one__none', 'LinearOps_one__none'],
    ['LinearOps_subscript', 'Term__all'],
];

/**
 * Alternatives that win an ambiguity whatever their rank says (see `EditorMetadata.priorities`).
 * The strict parser takes the first alternative that matches, and rank alone does not reproduce
 * that where a later alternative makes a cheaper tree. Check a change here with
 * `bun parser-generator/editor/tree-sitter/measure.ts choices`.
 *
 * A key is a rule and a label, and stands for every alternative of the rule with that label.
 *
 * - `FileItem#signature_declaration` is `name :: Type`, which the infix alternative of `Linear` reads too.
 * - `Linear#assignment_expression` is `lens := value`, which the infix alternative after it reads too, with `:=` as
 *   its operator.
 * - `Linear#infix_expression` is a run of operands and operators, and `logical_expression`, for a run
 *   that mixes in `not`, `if` or `throw`, reads `a + {}` too.
 *   The bonus is small because it counts once per infix expression, and nested ones add up.
 * - `Lens#postfix_expression` is a lens and its suffixes. `dotted_expression`, for a longer dotted
 *   name, reads `A.B` too.
 */
export const laminarPriorities: Readonly<Record<string, number>> = {
    'FileItem#signature_declaration': 1000,
    'Linear#assignment_expression': 1000,
    'Linear#infix_expression': 100,
    'Lens#postfix_expression': 100,
    // The flat block rules above leave fewer alternatives before `match` in `Lens` than the
    // recursive ones did; keep its match expression as disfavoured as before in a conflict with
    // `Linear`'s.
    'Lens#match_expression': -50,
    // Lens block statements used to be alternatives of `Lens` itself, after its expression
    // alternatives; keep their weight below the plain linear statement alternatives they conflict
    // with inside a block that could also be read as an assignment's lens.
    'LensBlockFirst#let_statement': -160,
    'LensStatement#let_statement': -160,
    // The strict matcher tries the long `try e catch { ... }` before the short `try e`. When both
    // can read the same text (for example `try [] catch {}`), tree-sitter must take the long form.
    'Linear#try_expression': 100,
    // `!a.b` is a copy; only one that a `..` follows is the start of a range.
    'Linear#copy_expression': 100,
    'TightOperand#copy_expression': 100,
    // What follows a `..` with no gap is the end of the range, not another suffix.
    'LinearOps#range_end': 1000,
};

/**
 * `async f(x)` and `~async f(x)` in the place of a value, which `Linear` reads only to say what to write
 * instead. Where `async` is allowed, `Lens` and `Term` read it.
 */
const laminarRefused: readonly string[] = ['Linear#async_expression'];

export const laminarEditor: EditorMetadata = {
    name: 'laminar',
    entry: 'File',
    // `///` starts a documentation line, and `////` is an ordinary comment (see doc-comments.ts).
    docComment: { prefix: '///', notFollowedBy: '/' },
    conflicts: laminarConflicts,
    priorities: laminarPriorities,
    refused: laminarRefused,
    // `Lens` reads an expression where a place is expected, `Term` one that may borrow it, and
    // `TightOperand` the primary form of one that a short `try` takes.
    kinds: {
        expression: ['Linear', 'Lens', 'Term', 'TightOperand'],
        pattern: ['Pat'],
        type: ['Type'],
        item: ['FileItem'],
    },
    highlight: { keywords: laminarKeywords, captures: laminarCaptures },
    queries: {
        // A `let` is a sibling of the statements after it, so its scope is the block around it (the
        // rest of the block sees it, and so does a use before it; see locals.scm in the plan).
        scopes: [
            'block',
            'function_declaration',
            'function_expression',
            'for_expression',
            'match_arm',
        ],
        localName: 'lower_identifier',
        // A pattern binds its names at its top, in a tuple or list (`items`), or in the arguments of
        // a constructor (`args`). Deeper nesting is not read.
        definitions: [
            { rule: 'Linear', when: 'fn', path: 'args.pat' },
            { rule: 'Linear', when: 'fn', path: 'args.pat.items' },
            { rule: 'Linear', when: 'fn', path: 'args.pat.args' },
            { rule: 'LinearStatement', when: 'let', path: 'pat' },
            { rule: 'LinearStatement', when: 'let', path: 'pat.items' },
            { rule: 'LinearStatement', when: 'let', path: 'pat.args' },
            { rule: 'LensBlockFirst', when: 'let', path: 'pat' },
            { rule: 'LensBlockFirst', when: 'let', path: 'pat.items' },
            { rule: 'LensBlockFirst', when: 'let', path: 'pat.args' },
            { rule: 'LensStatement', when: 'let', path: 'pat' },
            { rule: 'LensStatement', when: 'let', path: 'pat.items' },
            { rule: 'LensStatement', when: 'let', path: 'pat.args' },
            { rule: 'Linear', when: 'for', path: 'key' },
            { rule: 'Linear', when: 'for', path: 'key.items' },
            { rule: 'Linear', when: 'for', path: 'key.args' },
            { rule: 'Linear', when: 'for', path: 'pat' },
            { rule: 'Linear', when: 'for', path: 'pat.items' },
            { rule: 'Linear', when: 'for', path: 'pat.args' },
            { rule: 'LinearCase', path: 'pat' },
            { rule: 'LinearCase', path: 'pat.items' },
            { rule: 'LinearCase', path: 'pat.args' },
            { rule: 'LensCase', path: 'pat' },
            { rule: 'LensCase', path: 'pat.items' },
            { rule: 'LensCase', path: 'pat.args' },
        ],
        items: [
            { rule: 'Linear', when: 'fn', path: 'name', kind: 'function', context: 'fn' },
            { rule: 'FileItem', when: 'const', path: 'name', kind: 'constant', context: 'const' },
            { rule: 'TypeDecl', when: 'alias', path: 'name', kind: 'type', context: 'alias' },
            { rule: 'TypeDecl', path: 'name', kind: 'type', context: 'type' },
            { rule: 'ImplItem', path: 'name', kind: 'impl', context: 'impl' },
            { rule: 'FileItem', when: '::', path: 'name', kind: 'signature' },
            { rule: 'FileItem', when: 'effect', path: 'name', kind: 'effect', context: 'effect' },
            { rule: 'TopItem', when: 'test', path: 'name', kind: 'test', context: 'test' },
        ],
        runnables: [{ rule: 'TopItem', when: 'test', path: 'name', tag: 'laminar-test' }],
    },
};

export default laminarEditor;
