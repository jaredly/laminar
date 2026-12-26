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
 * - `Linear_statement` holds the statements of a flattened list (statements.ts).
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
    ['Lens__with_tuple_expression', 'Linear__with_boolean'],
    ['Lens__with_tuple_expression', 'Lens_call_expression', 'Linear__with_boolean'],
    ['FileItem_signature_declaration', 'Lens__with_tuple_expression', 'Linear__with_boolean'],
    // The same after a whole part that both rules have: `Some(a)`, `(a, b)`, a `match`, or a `let`
    // in braces.
    ['Lens_constructor_expression', 'Linear_constructor_expression'],
    ['Lens_tuple_expression', 'Linear_tuple_expression'],
    ['Lens_match_expression', 'Linear_match_expression'],
    // Inside a prefixed match, the same ambiguity recurs at each segment before the arm block.
    ['LensPrefixedMatch__colon_tight', 'LinearPrefixedMatch__colon_tight'],
    ['Lens_let_statement', 'Linear_let_statement'],
    // `A` starts a constructor call, a dotted name or a wrapper in a lens, and stands alone in both.
    [
        'Lens__with_tuple_expression',
        'Lens_call_expression',
        'Lens_constructor_expression',
        'Lens_dotted_expression',
        'Lens_wrapper_expression',
        'Linear__with_boolean',
    ],
    [
        'Lens__with_tuple_expression',
        'Lens_call_expression',
        'Lens_constructor_expression',
        'Lens_dotted_expression',
        'Lens_wrapper_expression',
        'Linear__with_boolean',
        'Linear_constructor_expression',
    ],
    ['Linear__with_boolean', 'Linear_constructor_expression'],
    // The parentheses in `f(a)` are those of a lens call or a suffix, and in `A.B(a)` those of a
    // constructor or a part of a longer dotted name.
    ['Lens_call_expression', 'LinearOps_arguments'],
    ['LensPart_lens_arguments', 'Lens_constructor_expression'],
    ['PatPart_pattern_arguments', 'Pat_constructor_pattern'],
    // `1.5` is a float, or `1` followed by a tight `.5` suffix, until the next token.
    ['Linear__with_boolean', 'Linear_float'],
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
    ['Linear_string', 'TightOperand_string'],
    ['Linear_tuple_expression', 'TightOperand_tuple_expression'],
    ['Linear_list_expression', 'TightOperand_list_expression'],
    ['Linear_vector_expression', 'TightOperand_vector_expression'],
    ['Linear_constructor_expression', 'TightOperand_constructor_expression'],
    // One item, or the first statement of a list: at the top of a file and in braces.
    ['FileItem__all', 'FileItem__semi_comma_space_colon_tight'],
    ['FileItem__semi_comma_space_colon_tight', 'Linear__all'],
    ['FileItem__semi_comma_space_colon_tight', 'Linear_statement'],
    ['Linear_statement', 'Term__semi_comma_space_colon_tight'],
    // An operand is an entry of a plain infix run or of one that has `not`, `if` or `throw` in it.
    ['IfPart_one__colon_tight', 'Linear__with_boolean'],
    ['IfPart_one__colon_tight', 'Linear_infix_expression'],
    // A pattern as one entry of a list or on its own.
    ['Pat__none', 'Pat__space_colon_tight'],
    // Types: a name, an applied name or a lens type is a type of its own, or the first of the tight
    // parts of a longer one (`~a!e`, `Box(a)/b!e`).
    ['TypePart_type_identifier', 'Type_type_identifier'],
    ['TypePart_type_identifier', 'Type_generic_type', 'Type_lens_type', 'Type_type_identifier'],
    [
        'TypePart_type_identifier',
        'Type_dotted_type',
        'Type_generic_type',
        'Type_lens_type',
        'Type_type_identifier',
    ],
    ['TypePart_one__none', 'Type_lens_type'],
    ['Type__colon_tight', 'Type__none'],
    ['NeedsItem_effect_set', 'TypePart_effect_set'],
    // `(a, b)` is a tuple type, the arguments of a part, or the parameters of a function type.
    ['TypeArgs_type_arguments', 'Type_tuple_type'],
    ['Type_function_type', 'Type_tuple_type'],
    // The type of a signature is read as `Type` and as one with a `where` clause, until its end.
    ['ConstrainedType_function_type', 'Type_function_type', 'Type_tuple_type'],
    [
        'ConstrainedType_function_type',
        'TypeArgs_type_arguments',
        'Type_function_type',
        'Type_tuple_type',
    ],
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
 * - `Type#effectful_type` is a run of parts that has to end in `!`, and it comes after every form
 *   of a lens type. Its parts can be read as tuples or arguments, and without this `(a, b)/(c, d)`
 *   would be one.
 * - `TypePart#type_identifier` is a name among the parts of a longer type, which could be a whole
 *   type too. The two make the same node with another field name (`name` or `text`). The bonus only
 *   has to outweigh the rank of the alternative.
 */
export const laminarPriorities: Readonly<Record<string, number>> = {
    'FileItem#signature_declaration': 1000,
    'Linear#assignment_expression': 1000,
    'Linear#infix_expression': 100,
    'Lens#postfix_expression': 100,
    'Type#effectful_type': -1000,
    'TypePart#type_identifier': 120,
};

export const laminarEditor: EditorMetadata = {
    name: 'laminar',
    entry: 'File',
    // `///` starts a documentation line, and `////` is an ordinary comment (see doc-comments.ts).
    docComment: { prefix: '///', notFollowedBy: '/' },
    conflicts: laminarConflicts,
    priorities: laminarPriorities,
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
        scopes: ['block', 'function_declaration', 'function_expression', 'match_arm'],
        localName: 'lower_identifier',
        // A pattern binds its names at its top, in a tuple or list (`items`), or in the arguments of
        // a constructor (`args`). Deeper nesting is not read.
        definitions: [
            { rule: 'Linear', when: 'fn', path: 'args.pat' },
            { rule: 'Linear', when: 'fn', path: 'args.pat.items' },
            { rule: 'Linear', when: 'fn', path: 'args.pat.args' },
            { rule: 'Linear', when: 'let', path: 'pat' },
            { rule: 'Linear', when: 'let', path: 'pat.items' },
            { rule: 'Linear', when: 'let', path: 'pat.args' },
            { rule: 'Lens', when: 'let', path: 'pat' },
            { rule: 'Lens', when: 'let', path: 'pat.items' },
            { rule: 'Lens', when: 'let', path: 'pat.args' },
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
