// Shared lexical token table for editor grammars (tree-sitter now, TextMate later).
//
// The table is plain data: strings, arrays, objects and null. It contains no RegExp and no
// tree-sitter or TextMate names, and it round-trips through JSON. Regex sources are portable:
// no lookaround, backreference, named group or \p{...}. What a regex cannot say is a separate
// field, such as `stopBefore`, `cutBefore`, `afterName` or `context`, and each emitter applies
// those fields in its own way.
//
// The table mirrors the strict lexer in lexer.ts (`scanSource`, `readId`, `readChar`,
// `readEscape`, `angleOpener`). Facts that exist only in that code are written here once, each
// with a comment naming the code it mirrors. tokens.test.ts checks the table against
// `scanSource` over the tracked corpus.

import type { Pat } from '../grammar-lexer.ts';
import type { Config } from '../lexer.ts';
import type { SyntaxDescription } from '../highlight-metadata.ts';

export type NameClass = {
    /** Stable identifier for emitters and tests, such as `decimal`. */
    id: string;
    /** `number` for numeric literals. Other classes are `name`. */
    kind: 'name' | 'number';
    /** A regex that the entire name token must match. */
    whole?: string;
    /** A bracket-expression body that the name's first character must match, such as `A-Z`. */
    first?: string;
};

export type TokenTable = {
    version: 1;
    /** Each character of a run matching this class is whitespace (`\s`). */
    whitespace: string;
    comments: {
        /** From `//` to the end of the line, including the newline. */
        line: { start: string; source: string } | null;
        /**
         * From `/*` to the first `*` + `/`. When it never closes, the comment runs to the end of
         * the file (`unterminated`).
         */
        block: { start: string; source: string; unterminated: 'end-of-file' | null } | null;
        /**
         * A line comment that starts with `prefix` and whose next character is not the first
         * character of `notFollowedBy`. With `context: 'line-start'`, only whitespace may precede
         * it on its line. Mirrors `isDocLine` in src/frontend/doc-comments.ts.
         */
        doc: { prefix: string; notFollowedBy: string; context: 'line-start' } | null;
    };
    /**
     * A name is one token matching `source`. The lexer's identifier rule is `config.id`. `start`
     * and `rest` are the characters that can begin a name and continue one, derived from `source`.
     * Classes name subsets of names. They are in priority order: the first class that matches
     * names the token, and a name that matches none is a plain name.
     */
    names: { source: string; start: string; rest: string; classes: NameClass[] };
    /**
     * A character literal. `source` is the valid form: one character or one escape between
     * quotes. `fallback` is the damaged form the lexer skips over: it runs to the next quote, and
     * stops early at a character in the fallback's stop set. Mirrors `readChar` and the fallback in
     * `scanSource`.
     */
    chars: { quote: string; source: string; fallback: string } | null;
    /**
     * A string literal. Its quote characters and escapes are tokens, and the text between them
     * forms runs. A run ends before any `stopBefore` string. `${` opens code that ends at the `}`
     * that balances its braces, and string text resumes after it.
     */
    strings: {
        quote: string;
        text: { source: string; stopBefore: string[] };
        /**
         * An escape. When `source` does not match, the escape is `prefix` and one code point, as
         * the lexer's recovery in `scanSource` does.
         */
        escape: { source: string; prefix: string; fallback: 'prefix-and-one-code-point' };
        interpolation: { open: string; close: string };
    } | null;
    /** Single characters that are punctuation tokens on their own. */
    punctuation: string;
    /**
     * Wrapper pairs. `paired` is the form with a colon inside the delimiters (`(:` and `:)`).
     * Mirrors `closer` in lexer.ts.
     */
    wrappers: {
        open: string;
        close: string;
        paired: { open: string; close: string } | null;
    }[];
    /**
     * An attached angle bracket opens a wrapper only when it directly follows a name token whose
     * first character matches `afterName.first`, and when the operator run at it is exactly `open`
     * or `open` followed by one of `prefixes`. Inside an open angle, `close` is a token of its own
     * when it is the innermost open wrapper. Mirrors `angleOpener` and `angleOperator` in lexer.ts.
     */
    angles: {
        open: string;
        close: string;
        afterName: { first: string };
        prefixes: string[];
    } | null;
    /**
     * An operator is a maximal run matching `source`, cut before any comment start listed in
     * `cutBefore`. A colon is a punctuation token, unless the text after it matches
     * `colonOperator.followedBy`, in which case the colon starts an operator. Mirrors `readId` and
     * the colon rule in `scanSource`.
     */
    operators: {
        source: string;
        cutBefore: string[];
        colonOperator: { followedBy: string };
    };
    /** Names that are keywords. The lexer does not distinguish them, so these are for emitters. */
    keywords: string[];
    /** Literal spellings that the strict grammar reserves. */
    reserved: string[];
};

/** Caller-supplied facts that are not part of the lexer `Config`. */
export type TokenOptions = {
    /**
     * The doc-comment spelling, or null for a language without one. The caller owns it: the
     * generator holds no language spelling of its own.
     */
    docComment: { prefix: string; notFollowedBy: string } | null;
};

// Mirrors `lineCommentrx` and `multiCommentrx` in lexer.ts, which are not exported. A config with
// other comment regexes is rejected, because the table could not describe it.
const lineCommentSource = String.raw`\/\/[^\n]*(?:\n|$)`;
const blockCommentSource = String.raw`\/\*.*?\*\/`;

// Mirrors `escapes` and `readEscape`. `\u{…}` takes one to six hex digits and at most 0x10FFFF:
// six digits are valid from 000000 to 0FFFFF or from 100000 to 10FFFF.
const escapeSource = String.raw`\\(?:u\{(?:[0-9a-fA-F]{1,5}|0[0-9a-fA-F]{5}|10[0-9a-fA-F]{4})\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[nbfv0\\"/'$tre])`;
// Mirrors `readChar`: exactly one character or escape between quotes, and never an empty pair.
const charSource = String.raw`'(?:${escapeSource}|[^'\\])'`;
// Mirrors the fallback of `scanSource` for a character literal: stop at `\n \r , ; ( ) [ ] { }`.
const charFallbackSource = String.raw`'[^'\n\r,;()\[\]{}]*'?`;
// Mirrors `punctuation` in `scanSource`, the characters `()[]{},;` that stand alone.
const punctuation = '()[]{},;';
// Mirrors `/^[a-zA-Z_]/` in `angleOpener`.
const angleFirst = 'a-zA-Z_';
// Single characters, for deriving character classes from the config's regexes.
const ASCII = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code));

const fail = (message: string): never => {
    throw new TypeError(message);
};

/** Regex sources that a grammar regex may not use, because a tree-sitter or TextMate emitter cannot. */
const jsOnly = /\(\?[=!]|\(\?<[=!A-Za-z]|\(\?[a-z-]+\)|\\[pPk]|\\[1-9]/;
const portable = (label: string, rx: RegExp) => {
    if (rx.flags.replace(/[yu]/g, '') !== '') fail(`${label} may only use the y and u flags`);
    if (jsOnly.test(rx.source)) fail(`${label} uses a regex feature no emitter supports: ${rx}`);
    return rx.source;
};

/** The match length of `rx` at the start of `text`, or 0 when it does not match there. */
const matchLengthAtStart = (rx: RegExp, text: string): number => {
    const copy = new RegExp(rx.source, rx.flags.replace('g', '') + (rx.sticky ? '' : 'y'));
    copy.lastIndex = 0;
    const match = copy.exec(text);
    return match && match.index === 0 ? match[0].length : 0;
};

/** A bracket-expression body for these characters, with runs written as ranges. */
const bracketBody = (chars: readonly string[]): string => {
    const esc = (ch: string) => ('\\^-[]'.includes(ch) ? '\\' + ch : ch);
    const codes = chars.map((ch) => ch.charCodeAt(0)).sort((a, b) => a - b);
    let body = '';
    for (let k = 0; k < codes.length;) {
        let end = k;
        while (end + 1 < codes.length && codes[end + 1] === codes[end] + 1) end++;
        const from = String.fromCharCode(codes[k]);
        const to = String.fromCharCode(codes[end]);
        body +=
            end - k >= 2
                ? `${esc(from)}-${esc(to)}`
                : ASCII.slice(codes[k], codes[end] + 1)
                      .map(esc)
                      .join('');
        k = end + 1;
    }
    return body;
};

/** Regex forms the grammar may use, and the class each names. Any other regex is an error. */
const wholeNameForms: Record<string, { id: string; kind: 'number' }> = {
    '^[0-9]+$': { id: 'decimal', kind: 'number' },
    '^0x[0-9a-fA-F]+$': { id: 'hex', kind: 'number' },
};
const firstCharForms: Record<string, string> = {
    '^[A-Z]': 'upper',
    '^[a-z_]': 'lower',
};
const charForm = "^'";
// Alternatives of the form `^word$`, such as `^true$|^false$`, name a set of whole names.
const wordAlternative = /^\^([A-Za-z_][A-Za-z0-9_]*)\$$/;

/**
 * The token class that a grammar regex names: a `names.classes` id, or `char` for the character
 * literal form. Undefined for any other regex. Lowering uses it to turn a pattern regex into a token
 * without a second copy of the supported forms.
 */
export function regexClassId(source: string): string | undefined {
    if (source === charForm) return 'char';
    if (Object.hasOwn(wholeNameForms, source)) return wholeNameForms[source].id;
    if (Object.hasOwn(firstCharForms, source)) return firstCharForms[source];
    if (source.split('|').every((alt) => wordAlternative.test(alt))) return 'word-set';
    return undefined;
}

// Sort key for `names.classes`: numbers first, then whole-name sets, then first-character classes.
const classRank = (cls: NameClass) => (cls.kind === 'number' ? 0 : cls.whole ? 1 : 2);

/** Every regex in the grammar's patterns, in order. Rule regexes and `re` patterns alike. */
const grammarRegexes = (syntax: SyntaxDescription): { regex: RegExp[]; wrapper: string[] } => {
    const regex: RegExp[] = [];
    const wrapper: string[] = [];
    const walk = (pat: Pat): void => {
        switch (pat.type) {
            case 'literal':
            case 'rest':
            case 'many':
                return;
            case 'regexp':
                regex.push(pat.regexp);
                return;
            case 'rule':
                if (pat.rule.type === 'regex') regex.push(pat.rule.rx);
                return;
            case 'wrapper':
                wrapper.push(pat.kind.text);
                if (pat.child) walk(pat.child);
                return;
            case 'list':
            case 'many-items':
                pat.items.forEach(walk);
                return;
        }
    };
    for (const pats of Object.values(syntax.rules)) pats.forEach(walk);
    return { regex, wrapper };
};

/**
 * Build the token table for a lexer config and a syntax description. Throws on any regex in the
 * grammar that the table cannot express, and on any lexer setting this table does not mirror.
 */
export function buildTokenTable(
    config: Config,
    syntax: SyntaxDescription,
    options: TokenOptions,
): TokenTable {
    const id = portable('the identifier regex', config.id);
    const op = portable('the operator regex', config.op);
    const after = portable('the colon-operator regex', config.aftercolon);
    if (!config.id.sticky || !config.op.sticky || !config.aftercolon.sticky)
        fail('identifier, operator and colon-operator regexes must use the y flag');
    if (
        config.lineComment &&
        (config.lineComment.source !== lineCommentSource || config.lineComment.flags !== 'y')
    )
        fail(`unsupported line comment regex ${config.lineComment}`);
    if (
        config.multiComment &&
        (config.multiComment.source !== blockCommentSource || config.multiComment.flags !== 'sy')
    )
        fail(`unsupported block comment regex ${config.multiComment}`);
    // `escapePolicy` is not read: strict and permissive escapes have the same token boundaries.
    const lineComment = !!config.lineComment;
    const blockComment = !!config.multiComment;
    const quotes = config.quotes;

    // Names: the identifier rule, its first and continuing characters, and the classes the grammar
    // uses.
    const start = ASCII.filter((ch) => matchLengthAtStart(config.id, ch) === 1);
    const rest = ASCII.filter((ch) => matchLengthAtStart(config.id, 'a' + ch) === 2);
    const startSet = new Set(start);

    const regexes = grammarRegexes(syntax);
    const seen = new Map<string, RegExp>();
    let charsUsed = false;
    const classes: NameClass[] = [];
    for (const rx of regexes.regex) {
        if (rx.flags !== '') fail(`unsupported regex form ${rx}: flags are not supported`);
        if (seen.has(rx.source)) continue;
        seen.set(rx.source, rx);
        if (rx.source === charForm) {
            charsUsed = true;
        } else if (Object.hasOwn(wholeNameForms, rx.source)) {
            const form = wholeNameForms[rx.source];
            classes.push({ id: form.id, kind: form.kind, whole: rx.source.slice(1, -1) });
        } else if (Object.hasOwn(firstCharForms, rx.source)) {
            const first = ASCII.filter((ch) => startSet.has(ch) && rx.test(ch));
            if (!first.length) fail(`regex ${rx} matches no name start character`);
            classes.push({
                id: firstCharForms[rx.source],
                kind: 'name',
                first: bracketBody(first),
            });
        } else if (rx.source.split('|').every((alt) => wordAlternative.test(alt))) {
            const words = rx.source.split('|').map((alt) => wordAlternative.exec(alt)![1]);
            for (const word of words)
                if (matchLengthAtStart(config.id, word) !== word.length)
                    fail(`regex ${rx} names ${word}, which is not a name`);
            classes.push({ id: 'word-set', kind: 'name', whole: words.join('|') });
        } else {
            fail(
                `unsupported regex form ${rx}: the token table supports whole-name, first-character, word-set and quote forms`,
            );
        }
    }
    if (charsUsed && !quotes.includes("'"))
        fail(`regex ${charForm} needs character literals enabled`);
    classes.sort((a, b) => classRank(a) - classRank(b));

    // Wrappers: the grammar's wrapper kinds must exist in the table.
    const wrappers = [
        { open: '(', close: ')', paired: { open: '(:', close: ':)' } },
        { open: '[', close: ']', paired: { open: '[:', close: ':]' } },
        { open: '{', close: '}', paired: { open: '{:', close: ':}' } },
    ];
    const angles = config.attachedAngles
        ? {
              open: '<',
              close: '>',
              afterName: { first: angleFirst },
              prefixes: [...(config.attachedAnglePrefixes ?? [])],
          }
        : null;
    for (const kind of regexes.wrapper) {
        const known =
            wrappers.some((w) => w.open === kind || w.paired?.open === kind) ||
            (angles && angles.open === kind);
        if (!known) fail(`the grammar uses wrapper ${kind}, which the token table does not have`);
    }

    const cutBefore = [...(lineComment ? ['//'] : []), ...(blockComment ? ['/*'] : [])];
    const doc = options.docComment
        ? {
              prefix: options.docComment.prefix,
              notFollowedBy: options.docComment.notFollowedBy,
              context: 'line-start' as const,
          }
        : null;
    if (doc && !lineComment) fail('a doc comment needs line comments enabled');

    return {
        version: 1,
        whitespace: String.raw`\s`,
        comments: {
            line: lineComment ? { start: '//', source: String.raw`//[^\n]*\n?` } : null,
            block: blockComment
                ? {
                      start: '/*',
                      source: String.raw`/\*([^*]|\*+[^*/])*\*+/`,
                      unterminated: 'end-of-file',
                  }
                : null,
            doc,
        },
        names: { source: id, start: bracketBody(start), rest: bracketBody(rest), classes },
        chars: quotes.includes("'")
            ? { quote: "'", source: charSource, fallback: charFallbackSource }
            : null,
        strings: quotes.includes('"')
            ? {
                  quote: '"',
                  text: { source: String.raw`[^"\\]`, stopBefore: ['${'] },
                  escape: {
                      source: escapeSource,
                      prefix: '\\',
                      fallback: 'prefix-and-one-code-point',
                  },
                  interpolation: { open: '${', close: '}' },
              }
            : null,
        punctuation,
        wrappers,
        angles,
        operators: {
            source: op,
            cutBefore,
            colonOperator: { followedBy: after },
        },
        keywords: [...syntax.keywords],
        reserved: [...syntax.reserved],
    };
}
