// A minimal grammar that exercises parser-generator/editor/tree-sitter/scanner.c.
// Every atom is a leaf, so the differential test can read the token stream back.
module.exports = grammar({
    name: 'laminar',
    externals: ($) => [
        $.tight,
        $.colon,
        $.sp,
        $.comma,
        $.semi,
        $.newline,
        $.lt_open,
        $.gt_close,
        $.op,
        $._error_sentinel,
        $.doc_comment,
        $._string_text,
        $._op_eq,
        $._op_coloneq,
        $._op_tilde,
        $._op_dot,
    ],
    extras: ($) => [/\s/, $.comment, $.doc_comment, $.punct],
    conflicts: ($) => [[$._atom, $.angled_name]],
    rules: {
        source: ($) => optional($._chain),
        _chain: ($) => seq($._item, repeat(seq($._gap, $._item))),
        _gap: ($) => choice($.tight, $.colon, $.sp, $.comma, $.semi, $.newline),
        _item: ($) => choice($._atom, $.angled_name),
        // The scanner opens an angle wrapper for `name<` whenever lt_open is valid, but the parser
        // also keeps the reading where `<` is an operator, and both can complete. The reader
        // always opens one, so prefer it.
        angled_name: ($) =>
            prec.dynamic(
                100,
                seq($.identifier, $.tight, $.lt_open, optional($._chain), $.gt_close),
            ),
        _atom: ($) =>
            choice(
                $.identifier,
                $.number,
                $.char,
                $.op,
                alias($._op_eq, '='),
                alias($._op_coloneq, ':='),
                alias($._op_tilde, '~'),
                alias($._op_dot, '.'),
                $.string,
                $.paren,
                $.bracket,
                $.brace,
            ),
        identifier: ($) => /[a-zA-Z_][0-9a-zA-Z_']*/,
        number: ($) => /[0-9][0-9a-zA-Z_']*/,
        char: ($) => /'([^'\\\n]|\\.)'/,
        paren: ($) => seq('(', optional($._chain), ')'),
        bracket: ($) => seq('[', optional($._chain), ']'),
        brace: ($) => seq('{', optional($._chain), '}'),
        string: ($) =>
            seq(
                '"',
                repeat(choice($.string_content, $.escape, $.interpolation, $._string_text)),
                token.immediate('"'),
            ),
        // Precedence keeps string text from being read as a comment extra, which is valid
        // everywhere. A lone `$` is separate so that `${` (longer, same precedence) wins.
        string_content: ($) => choice(token.immediate(prec(1, /[^"\\$]+/)), token.immediate('$')),
        escape: ($) => token.immediate(/\\(u\{[0-9a-fA-F]+\}|.)/),
        interpolation: ($) => seq(token.immediate('${'), optional($._chain), '}'),
        punct: ($) => token(choice(',', ';', ':')),
        comment: ($) => token(choice(/\/\/[^\n]*/, /\/\*([^*]|\*[^/])*\*\//)),
    },
});
