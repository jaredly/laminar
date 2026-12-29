// External scanner template for generated Laminar tree-sitter grammars.
//
// It has no Laminar rule names. It classifies the gap between two atoms as
// `structureSourceSequence` in parser-generator/lexer.ts does, and lexes operators and
// attached angle brackets the way `readId`/`angleOpener` do. As in the layout engine (see
// `gapRank` in layout-cursor.ts), a newline directly before `else`, or next to a binary
// operator, continues the expression and so is a space. A generated grammar supplies
// "ops.h" and lists the externals in this order:
//
//   _tight _colon _sp _comma _semi _newline _lt_open _gt_close _op _error_sentinel
//   doc_comment _string_text
//   followed by one external per entry of OP_LITERALS, in table order.
//
// ops.h defines LANGUAGE_NAME (the grammar name, which the entry points are named after),
// OP_CHARS, ANGLE_PREFIX_CHARS, OP_LITERALS and OP_LITERAL_COUNT, and for a language with doc
// comments DOC_PREFIX and DOC_NOT_FOLLOWED_BY. The defaults below are for a hand-written test
// grammar.
//
// Gap tokens are zero width. They are valid only where the grammar joins two atoms, and
// no gap token is ever valid directly after another, so gaps need no state. The
// comments and separator punctuation (`,` `;` `:`) of the gap are extras that the internal
// lexer reads as visible tokens. Before an operator the scanner skips only whitespace, so a
// gap with anything else in it is left to the internal lexer, which then hands the position
// after each extra back to the scanner.
//
// Doc comments are the one kind of trivia that the scanner returns itself, because only a line
// comment with nothing but whitespace before it on its line is one, and the internal lexer cannot
// look back. Such a comment comes out as an extra before the gap token of the gap that it starts.
// The rest of that gap has to count as one with a newline, so the scanner's only state is whether
// the token before was a doc comment. The state outlives the tokens of the internal lexer, so it
// means something only in column 0, where the comment ended. String text looks like any other place
// to the scanner, so the grammar makes _string_text valid where text may continue. The scanner never
// returns it.

#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include "ops.h"

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

enum TokenType {
    TIGHT,
    COLON,
    SP,
    COMMA,
    SEMI,
    NEWLINE,
    LT_OPEN,
    GT_CLOSE,
    OP,
    ERROR_SENTINEL,
    DOC_COMMENT,
    STRING_TEXT,
    OP_LITERAL_BASE,
};

#define LEXEME_MAX 32

// By default a gap token is zero width and the gap is left to extras. Defining GAP_CONSUMES in
// ops.h makes a gap token cover a nonempty gap instead (whitespace, comments and separators),
// which the phase 0 spike used to compare error recovery. Comments and `,` `;` `:` inside a gap
// are then not separate nodes.
#ifndef GAP_CONSUMES
#define GAP_CONSUMES 0
#endif

#ifndef LANGUAGE_NAME
#define LANGUAGE_NAME laminar
#endif
#define SCANNER_PASTE_(a, b) a##b
#define SCANNER_PASTE(a, b) SCANNER_PASTE_(a, b)
#define SCANNER_ENTRY(suffix) SCANNER_PASTE(SCANNER_PASTE(tree_sitter_, LANGUAGE_NAME), suffix)

typedef struct {
    // The last token of the scanner was a doc comment.
    bool after_doc;
    // The last operator returned by the scanner may end a line and continue the expression,
    // and the column just after it (so punctuation or another internal token clears it).
    bool after_op;
    unsigned after_op_column;
    int32_t after_op_lookahead;
} State;

void *SCANNER_ENTRY(_external_scanner_create)(void) { return ts_calloc(1, sizeof(State)); }
void SCANNER_ENTRY(_external_scanner_destroy)(void *payload) { ts_free(payload); }
unsigned SCANNER_ENTRY(_external_scanner_serialize)(void *payload, char *buffer) {
    State *state = payload;
    unsigned char bits = (state->after_doc ? 1 : 0) | (state->after_op ? 2 : 0);
    // No bytes for the usual state.
    if (!bits) return 0;
    buffer[0] = (char)bits;
    if (!state->after_op) return 1;
    unsigned column = state->after_op_column;
    int32_t lookahead = state->after_op_lookahead;
    buffer[1] = (char)(column & 0xff);
    buffer[2] = (char)((column >> 8) & 0xff);
    buffer[3] = (char)((column >> 16) & 0xff);
    buffer[4] = (char)((column >> 24) & 0xff);
    buffer[5] = (char)(lookahead & 0xff);
    buffer[6] = (char)((lookahead >> 8) & 0xff);
    buffer[7] = (char)((lookahead >> 16) & 0xff);
    buffer[8] = (char)((lookahead >> 24) & 0xff);
    return 9;
}
void SCANNER_ENTRY(_external_scanner_deserialize)(void *payload, const char *buffer,
                                                 unsigned length) {
    unsigned char bits = length > 0 ? (unsigned char)buffer[0] : 0;
    State *state = payload;
    state->after_doc = (bits & 1) != 0;
    state->after_op = (bits & 2) != 0 && length >= 9;
    if (state->after_op) {
        state->after_op_column =
            (unsigned char)buffer[1] | ((unsigned char)buffer[2] << 8) |
            ((unsigned char)buffer[3] << 16) | ((unsigned char)buffer[4] << 24);
        state->after_op_lookahead =
            (unsigned char)buffer[5] | ((unsigned char)buffer[6] << 8) |
            ((unsigned char)buffer[7] << 16) | ((unsigned char)buffer[8] << 24);
    } else {
        state->after_op_column = 0;
        state->after_op_lookahead = 0;
    }
}

#ifndef OP_CHARS
#define OP_CHARS "-+/~=*!@:#$%^&<>?.|"
#endif

// Membership of an ASCII character in a set. It stands in for strchr, which tree-sitter's wasm runtime
// does not provide, so a scanner that used it would fail to load in Zed. NUL is never a member.
static bool in_chars(const char *set, int32_t c) {
    if (c <= 0 || c >= 128) return false;
    for (const char *p = set; *p != '\0'; p++)
        if (*p == (char)c) return true;
    return false;
}

static bool is_op_char(int32_t c) { return in_chars(OP_CHARS, c); }

static void advance(TSLexer *lexer, bool skip) { lexer->advance(lexer, skip); }

// While `keep` is set the trivia belongs to the token being built, and its end follows it.
static void trivia(TSLexer *lexer, bool keep) {
    if (keep) lexer->mark_end(lexer);
}
static void pass(TSLexer *lexer, bool keep) { advance(lexer, !keep); }

typedef struct {
    bool semi, comma, colon, newline, space, comment;
    // Any character of trivia or a separator was passed. An attached `<` needs none.
    bool skipped;
    // A `/` or `:` was consumed to see what follows it, and starts an operator.
    int32_t pending;
    // The gap ends in `:)`, `:]` or `:}`, which closes a wrapper and is not a separator.
    bool closer_colon;
    // The gap starts with a doc comment, which was asked for. The scan stopped at its end.
    bool doc;
} Gap;

static bool only_whitespace(const Gap *gap) {
    return !gap->semi && !gap->comma && !gap->colon && !gap->comment;
}

#ifdef DOC_PREFIX
// After the first two characters of a line comment, read the rest of it. True if it is a doc
// comment, whose end is then the end of the token.
static bool read_doc_comment(TSLexer *lexer) {
    unsigned i = 2;
    while (DOC_PREFIX[i] && !lexer->eof(lexer) && lexer->lookahead == DOC_PREFIX[i]) {
        advance(lexer, false);
        i++;
    }
    if (DOC_PREFIX[i]) return false;
    if (!lexer->eof(lexer) && lexer->lookahead == DOC_NOT_FOLLOWED_BY) return false;
    while (!lexer->eof(lexer) && lexer->lookahead != '\n') advance(lexer, false);
    if (!lexer->eof(lexer)) advance(lexer, false);
    lexer->mark_end(lexer);
    return true;
}
#endif

// Skip the trivia and separators at the cursor. Stops at the first character that starts
// anything else. A `/` or `:` that turns out to start an operator has been consumed without
// skipping, so the token starts at it. With `doc`, stops after a doc comment that is the first
// thing in the gap and on its line.
static Gap skip_gap(TSLexer *lexer, bool keep, bool doc) {
    Gap gap = {false, false, false, false, false, false, false, -1, false, false};
    // The whitespace before the first other character.
    uint32_t indent = 0;
    while (!lexer->eof(lexer)) {
        int32_t c = lexer->lookahead;
        if (c == ' ' || c == '\t' || c == '\r') indent++;
        if (c == ' ' || c == '\t') {
            gap.space = gap.skipped = true;
            pass(lexer, keep);
            trivia(lexer, keep);
        } else if (c == '\r') {
            gap.skipped = true;
            pass(lexer, keep);
            trivia(lexer, keep);
        } else if (c == '\n') {
            gap.newline = gap.space = gap.skipped = true;
            pass(lexer, keep);
            trivia(lexer, keep);
        } else if (c == ',' || c == ';') {
            if (c == ',') gap.comma = true; else gap.semi = true;
            gap.skipped = true;
            pass(lexer, keep);
            trivia(lexer, keep);
        } else if (c == '/') {
            advance(lexer, false);
            if (lexer->lookahead == '/') {
#ifdef DOC_PREFIX
                // With no newline in the gap, the line has to start where the scan did. The
                // column is after the first slash. Asking for it is slow, so this is the only
                // place that does it for text without doc comments.
                bool may_be_doc = doc && only_whitespace(&gap) &&
                                  (gap.newline || lexer->get_column(lexer) == indent + 1);
#else
                bool may_be_doc = false;
                (void)doc;
#endif
                gap.comment = gap.space = gap.skipped = true;
                pass(lexer, keep || may_be_doc);
#ifdef DOC_PREFIX
                if (may_be_doc && read_doc_comment(lexer)) {
                    gap.doc = true;
                    return gap;
                }
#endif
                // The line comment includes its newline.
                while (!lexer->eof(lexer) && lexer->lookahead != '\n') pass(lexer, keep);
                if (!lexer->eof(lexer)) {
                    gap.newline = true;
                    pass(lexer, keep);
                }
                trivia(lexer, keep);
            } else if (lexer->lookahead == '*') {
                gap.comment = gap.space = gap.skipped = true;
                pass(lexer, keep);
                int32_t previous = 0;
                while (!lexer->eof(lexer)) {
                    int32_t d = lexer->lookahead;
                    if (d == '\n') gap.newline = true;
                    pass(lexer, keep);
                    if (previous == '*' && d == '/') break;
                    previous = d;
                }
                trivia(lexer, keep);
            } else {
                gap.pending = '/';
                return gap;
            }
        } else if (c == ':') {
            advance(lexer, false);
            int32_t d = lexer->lookahead;
            if (d == '=' || d == ':') {
                gap.pending = ':';
                return gap;
            }
            if (d == ')' || d == ']' || d == '}') {
                gap.closer_colon = true;
                return gap;
            }
            gap.colon = gap.skipped = true;
            trivia(lexer, keep);
        } else {
            break;
        }
    }
    return gap;
}

static bool is_id_char(int32_t c) {
    return c == '_' || c == '\'' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
           (c >= '0' && c <= '9') || c >= 128;
}

// Whether the next input is the keyword `else`, reading past it as lookahead. The scanner's
// token end stays where it was marked.
static bool peek_else(TSLexer *lexer) {
    if (lexer->lookahead != 'e') return false;
    advance(lexer, false);
    if (lexer->lookahead != 'l') return false;
    advance(lexer, false);
    if (lexer->lookahead != 's') return false;
    advance(lexer, false);
    if (lexer->lookahead != 'e') return false;
    advance(lexer, false);
    return !is_id_char(lexer->lookahead);
}

// Binary operators that may end a line and continue the expression on the next one, matching
// `trailingBinaryOperators` in parser-generator/line-continuation.ts.
static bool is_trailing_op(const char *text) {
    static const char *const ops[] = {
        "..", "||", "&&", "==", "!=", "<", ">", "<=", ">=", "%", "+", "-", "*", "/",
    };
    for (unsigned i = 0; i < sizeof(ops) / sizeof(ops[0]); i++)
        if (strcmp(text, ops[i]) == 0) return true;
    return false;
}

// Leading operators that may start a line and continue the expression above. `-` is omitted
// because a line-leading `-b` is unary negation (see `leadingBinaryOperators`).
static bool is_leading_op(const char *text) {
    return strcmp(text, "-") != 0 && is_trailing_op(text);
}

// Whether the next operator lexeme starts an unambiguous binary operator, reading past it as
// lookahead. The scanner's token end stays where it was marked.
static bool peek_leading_op(TSLexer *lexer, const Gap *gap) {
    char lexeme[LEXEME_MAX + 1];
    unsigned n = 0;
    bool too_long = false;
    if (gap->pending >= 0) {
        if (gap->pending != '/') return false;
        lexeme[n++] = '/';
    } else if (!is_op_char(lexer->lookahead)) {
        return false;
    }
    for (;;) {
        int32_t c = lexer->lookahead;
        if (lexer->eof(lexer) || !is_op_char(c)) break;
        if (c == '/' && n >= 1) {
            advance(lexer, false);
            if (lexer->lookahead == '/' || lexer->lookahead == '*') break;
            if (n < LEXEME_MAX) lexeme[n++] = '/'; else too_long = true;
            continue;
        }
        if (n < LEXEME_MAX) lexeme[n++] = (char)c; else too_long = true;
        advance(lexer, false);
    }
    lexeme[n] = 0;
    return !too_long && is_leading_op(lexeme);
}

static int gap_class(const Gap *gap) {
    if (gap->semi) return SEMI;
    if (gap->comma) return COMMA;
    if (gap->colon) return COLON;
    if (gap->newline) return NEWLINE;
    if (gap->space) return SP;
    return TIGHT;
}

bool SCANNER_ENTRY(_external_scanner_scan)(void *payload, TSLexer *lexer,
                                           const bool *valid_symbols) {
    State *state = payload;
    bool after_doc = state->after_doc;
    bool after_op = state->after_op &&
                    state->after_op_column == (unsigned)lexer->get_column(lexer) &&
                    state->after_op_lookahead == lexer->lookahead;
    state->after_doc = false;
    state->after_op = false;
    state->after_op_column = 0;
    state->after_op_lookahead = 0;
    // During error recovery every symbol is valid. Let the internal lexer recover, apart from doc
    // comments, which it cannot tell from others.
    bool recovering = valid_symbols[ERROR_SENTINEL];
    if (valid_symbols[STRING_TEXT] && !recovering) return false;

    bool gap_valid = valid_symbols[TIGHT] || valid_symbols[COLON] || valid_symbols[SP] ||
                     valid_symbols[COMMA] || valid_symbols[SEMI] || valid_symbols[NEWLINE];
    bool op_valid = valid_symbols[LT_OPEN] || valid_symbols[GT_CLOSE] || valid_symbols[OP];
    for (unsigned i = 0; !op_valid && i < OP_LITERAL_COUNT; i++)
        op_valid = valid_symbols[OP_LITERAL_BASE + i];
    bool doc_valid = valid_symbols[DOC_COMMENT];
    if (!gap_valid && !op_valid && !doc_valid) return false;

    // Zero-width gap tokens end where the scan began. Everything read after this is lookahead,
    // or is skipped trivia that no token covers.
    lexer->mark_end(lexer);
    // Only a gap token may cover trivia; an operator after trivia starts where the trivia ends.
    bool kept = GAP_CONSUMES && gap_valid;
    // This gap started with the doc comment (see the top of the file).
    bool line_started = after_doc && lexer->get_column(lexer) == 0;
    Gap gap = skip_gap(lexer, kept, doc_valid && !kept);
    if (gap.doc) {
        state->after_doc = true;
        state->after_op = after_op;
        state->after_op_column = after_op ? (unsigned)lexer->get_column(lexer) : 0;
        state->after_op_lookahead = after_op ? lexer->lookahead : 0;
        lexer->result_symbol = DOC_COMMENT;
        return true;
    }
    if (recovering) return false;
    if (line_started) gap.newline = gap.space = true;
    if (gap.closer_colon) return false;
    if (gap.pending < 0 && lexer->eof(lexer)) return false;

    int32_t next = gap.pending >= 0 ? gap.pending : lexer->lookahead;
    // Whatever follows the gap closes the wrapper (or the file): a trailing gap has no class.
    bool at_closer = gap.pending < 0 && (next == ')' || next == ']' || next == '}' ||
                                         (next == '>' && valid_symbols[GT_CLOSE]));
    if (gap_valid && !at_closer) {
        // A newline directly before `else` continues the conditional: it ranks as a space.
        if (gap.newline && !gap.semi && !gap.comma && !gap.colon && gap.pending < 0 &&
            next == 'e' && peek_else(lexer))
            gap.newline = false;
        // A newline next to a binary operator continues the expression; blank lines and
        // comments do not end it.
        else if (gap.newline && !gap.semi && !gap.comma && !gap.colon &&
                 (after_op || (next != 'e' && peek_leading_op(lexer, &gap))))
            gap.newline = false;
        int cls = gap_class(&gap);
        if (!valid_symbols[cls]) return false;
        // The end was marked after the last piece of trivia, or at the start for an empty gap.
        lexer->result_symbol = (TSSymbol)cls;
        return true;
    }
    if (!op_valid) return false;
    // A gap token that covers trivia has already taken it, so only `>` can follow, and its token
    // then starts at the gap. Anything but whitespace is left to the internal lexer's extras.
    if (kept && gap.skipped && !(gap.pending < 0 && next == '>')) return false;
    // Separators and comments are extras for the internal lexer, which visits each in turn.
    if (!only_whitespace(&gap)) return false;

    if (gap.pending < 0 && next == '>' && valid_symbols[GT_CLOSE]) {
        advance(lexer, false);
        lexer->mark_end(lexer);
        lexer->result_symbol = GT_CLOSE;
        return true;
    }
    if (gap.pending < 0 && !is_op_char(next)) return false;

    // The maximal operator lexeme, cut before a comment start. The end is marked after each
    // accepted character so that the token never includes a comment.
    char lexeme[LEXEME_MAX + 1];
    unsigned n = 0;
    bool too_long = false;
    // A slash consumed to peek at a comment start is past the token end (see the loop below).
    unsigned overshoot = 0;
    bool angle_allowed = valid_symbols[LT_OPEN] && !gap.skipped && gap.pending < 0;
    if (gap.pending >= 0) {
        lexeme[n++] = (char)gap.pending;
        lexer->mark_end(lexer);
    }
    for (;;) {
        int32_t c = lexer->lookahead;
        if (lexer->eof(lexer) || !is_op_char(c)) break;
        if (c == '/' && n >= 1) {
            advance(lexer, false);
            if (lexer->lookahead == '/' || lexer->lookahead == '*') {
                overshoot = 1;
                break;
            }
            if (n < LEXEME_MAX) lexeme[n++] = '/'; else too_long = true;
            lexer->mark_end(lexer);
            continue;
        }
        if (n < LEXEME_MAX) lexeme[n++] = (char)c; else too_long = true;
        advance(lexer, false);
        lexer->mark_end(lexer);
        // `<` followed by a configured prefix opens an angle wrapper; only `<` is consumed.
        if (angle_allowed && n == 1 && lexeme[0] == '<' &&
            in_chars(ANGLE_PREFIX_CHARS, lexer->lookahead)) {
            lexer->result_symbol = LT_OPEN;
            return true;
        }
    }
    lexeme[n] = 0;
    if (n == 1 && lexeme[0] == '<' && angle_allowed) {
        lexer->result_symbol = LT_OPEN;
        return true;
    }
    bool trailing = !too_long && is_trailing_op(lexeme);
    unsigned end_column = trailing ? (unsigned)lexer->get_column(lexer) - overshoot : 0;
    int32_t end_lookahead = trailing ? (overshoot ? '/' : lexer->lookahead) : 0;
    if (!too_long) {
        for (unsigned i = 0; i < OP_LITERAL_COUNT; i++) {
            if (valid_symbols[OP_LITERAL_BASE + i] && strcmp(lexeme, OP_LITERALS[i]) == 0) {
                state->after_op = trailing;
                state->after_op_column = end_column;
                state->after_op_lookahead = end_lookahead;
                lexer->result_symbol = (TSSymbol)(OP_LITERAL_BASE + i);
                return true;
            }
        }
    }
    if (valid_symbols[OP]) {
        state->after_op = trailing;
        state->after_op_column = end_column;
        state->after_op_lookahead = end_lookahead;
        lexer->result_symbol = OP;
        return true;
    }
    return false;
}
