// External scanner template for generated Laminar tree-sitter grammars.
//
// It has no Laminar rule names. It classifies the gap between two atoms exactly as
// `structureSourceSequence` in parser-generator/lexer.ts does, and lexes operators and
// attached angle brackets the way `readId`/`angleOpener` do. A generated grammar supplies
// "ops.h" and lists the externals in this order:
//
//   _tight _colon _sp _comma _semi _newline _lt_open _gt_close _op _error_sentinel
//   followed by one external per entry of OP_LITERALS, in table order.
//
// ops.h defines LANGUAGE_NAME (the grammar name, which the entry points are named after),
// OP_CHARS, ANGLE_PREFIX_CHARS, OP_LITERALS and OP_LITERAL_COUNT. The defaults below are for a
// hand-written test grammar.
//
// Gap tokens are zero width. They are valid only where the grammar joins two atoms, and
// no gap token is ever valid directly after another, so the scanner keeps no state. The
// comments and separator punctuation (`,` `;` `:`) of the gap are extras that the internal
// lexer reads as visible tokens. Before an operator the scanner skips only whitespace, so a
// gap with anything else in it is left to the internal lexer, which then hands the position
// after each extra back to the scanner.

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

void *SCANNER_ENTRY(_external_scanner_create)(void) { return NULL; }
void SCANNER_ENTRY(_external_scanner_destroy)(void *payload) { (void)payload; }
unsigned SCANNER_ENTRY(_external_scanner_serialize)(void *payload, char *buffer) {
    (void)payload;
    (void)buffer;
    return 0;
}
void SCANNER_ENTRY(_external_scanner_deserialize)(void *payload, const char *buffer,
                                                 unsigned length) {
    (void)payload;
    (void)buffer;
    (void)length;
}

#ifndef OP_CHARS
#define OP_CHARS "-+/~=*!@:#$%^&<>?.|"
#endif

static bool is_op_char(int32_t c) { return c > 0 && c < 128 && strchr(OP_CHARS, (int)c) != NULL; }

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
} Gap;

static bool only_whitespace(const Gap *gap) {
    return !gap->semi && !gap->comma && !gap->colon && !gap->comment;
}

// Skip the trivia and separators at the cursor. Stops at the first character that starts
// anything else. A `/` or `:` that turns out to start an operator has been consumed without
// skipping, so the token starts at it.
static Gap skip_gap(TSLexer *lexer, bool keep) {
    Gap gap = {false, false, false, false, false, false, false, -1, false};
    while (!lexer->eof(lexer)) {
        int32_t c = lexer->lookahead;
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
                gap.comment = gap.space = gap.skipped = true;
                pass(lexer, keep);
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
    (void)payload;
    // During error recovery every symbol is valid. Let the internal lexer recover.
    if (valid_symbols[ERROR_SENTINEL]) return false;

    bool gap_valid = valid_symbols[TIGHT] || valid_symbols[COLON] || valid_symbols[SP] ||
                     valid_symbols[COMMA] || valid_symbols[SEMI] || valid_symbols[NEWLINE];
    bool op_valid = valid_symbols[LT_OPEN] || valid_symbols[GT_CLOSE] || valid_symbols[OP];
    for (unsigned i = 0; !op_valid && i < OP_LITERAL_COUNT; i++)
        op_valid = valid_symbols[OP_LITERAL_BASE + i];
    if (!gap_valid && !op_valid) return false;

    // Zero-width gap tokens end where the scan began. Everything read after this is lookahead,
    // or is skipped trivia that no token covers.
    lexer->mark_end(lexer);
    // Only a gap token may cover trivia; an operator after trivia starts where the trivia ends.
    bool kept = GAP_CONSUMES && gap_valid;
    Gap gap = skip_gap(lexer, kept);
    if (gap.closer_colon) return false;
    if (gap.pending < 0 && lexer->eof(lexer)) return false;

    int32_t next = gap.pending >= 0 ? gap.pending : lexer->lookahead;
    // Whatever follows the gap closes the wrapper (or the file): a trailing gap has no class.
    bool at_closer = gap.pending < 0 && (next == ')' || next == ']' || next == '}' ||
                                         (next == '>' && valid_symbols[GT_CLOSE]));
    if (gap_valid && !at_closer) {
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
            if (lexer->lookahead == '/' || lexer->lookahead == '*') break;
            if (n < LEXEME_MAX) lexeme[n++] = '/'; else too_long = true;
            lexer->mark_end(lexer);
            continue;
        }
        if (n < LEXEME_MAX) lexeme[n++] = (char)c; else too_long = true;
        advance(lexer, false);
        lexer->mark_end(lexer);
        // `<` followed by a configured prefix opens an angle wrapper; only `<` is consumed.
        if (angle_allowed && n == 1 && lexeme[0] == '<' && lexer->lookahead > 0 &&
            lexer->lookahead < 128 && strchr(ANGLE_PREFIX_CHARS, (int)lexer->lookahead)) {
            lexer->result_symbol = LT_OPEN;
            return true;
        }
    }
    lexeme[n] = 0;
    if (n == 1 && lexeme[0] == '<' && angle_allowed) {
        lexer->result_symbol = LT_OPEN;
        return true;
    }
    if (!too_long) {
        for (unsigned i = 0; i < OP_LITERAL_COUNT; i++) {
            if (valid_symbols[OP_LITERAL_BASE + i] && strcmp(lexeme, OP_LITERALS[i]) == 0) {
                lexer->result_symbol = (TSSymbol)(OP_LITERAL_BASE + i);
                return true;
            }
        }
    }
    if (valid_symbols[OP]) {
        lexer->result_symbol = OP;
        return true;
    }
    return false;
}
