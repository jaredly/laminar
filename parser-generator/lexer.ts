import { defaultLayout, type LayoutKind, type PatternKind } from './layout.ts';
import { LayoutSession } from './layout-cursor.ts';
import { itemsOf, nodeOfInput } from './layout-shape.ts';

export type WrapperKind = '{' | '[' | '(' | '<' | '[:' | '{:' | '(:';
/** The lists a reader makes: fixed lists (`,` and `;`) and strings. Layout kinds are gaps, not lists. */
export type ListKind = '"' | ',' | ';';
const closer = {
    '(': ')',
    '{': '}',
    '[': ']',
    '<': '>',
    '[:': ':]',
    '{:': ':}',
    '(:': ':)',
} as const;

export type Loc = number;
/**
 * The layout class of the trivia between two atoms, decided once when the reader (or a
 * builder) creates the gap. Comment-separated atoms are `' '`/`'\n'` like whitespace; an
 * explicit colon makes the gap `':'`. Punctuation spans themselves are not retained.
 */
export type SourceGap = { loc: Loc; end: Loc; text: string; kind: LayoutKind };
/** Atoms of one source sequence: a head and a tail of gap/atom pairs, with boundary trivia. */
export type SourceSequence = {
    type: 'sequence';
    loc: Loc;
    end: Loc;
    leading: SourceGap;
    head: Node;
    tail: { gap: SourceGap; atom: Node }[];
    trailing: SourceGap;
};
/** The reader's contract for contents with no atoms; never an operand. */
export type EmptySource = { type: 'empty'; loc: Loc; end: Loc; gap: SourceGap };
/** A node covers the source from `loc` up to `end`. Nodes that are made up have no `end`. */
export type Wrapper = {
    type: 'wrapper';
    kind: WrapperKind;
    /** Owned contents: a source sequence, a fixed list or (as read) `EmptySource`. */
    child?: Node;
    loc: Loc;
    end?: Loc;
};
/**
 * One node model for ids, operators, wrappers, lists and source sequences. The reader emits
 * `list` only for `,`, `;` and strings; colon, space, newline and adjacency live in sequence
 * gaps. Layout kinds (`' '`, `':'`, `''`, `'\n'`) on a list are only the grouped form that
 * `dsl.list` builds for printing, which the matcher reads through the legacy-input adapter; no
 * reader or production consumer makes one. The structural readers (`read`, `readLine`,
 * `readLines`, `readFile`) return this model: see `lineNodes`.
 */
export type Node =
    | { type: 'id'; text: string; loc: Loc; end?: Loc }
    | { type: 'op'; text: string; loc: Loc; end?: Loc }
    | Wrapper
    | { type: 'list'; kind: ListKind; children: Node[]; loc: Loc; end?: Loc }
    | GroupedList
    | SourceSequence
    | EmptySource;
/**
 * The grouped form of a layout separator, as `dsl.list(' ', ...)` builds it. It prints
 * (`stringify`) and the matcher reads it only through the legacy-input adapter
 * (`legacy-input.ts`); the reader and production consumers never make one.
 */
export type GroupedList = {
    type: 'list';
    kind: LayoutKind;
    children: Node[];
    loc: Loc;
    end?: Loc;
};
export type Id = Node & { type: 'id' };
export type List = Node & { type: 'list' };
export type Op = Node & { type: 'op' };

const listKinds: readonly PatternKind[] = [' ', ':', '', '\n', '"', ',', ';'];
const makeList = (kind: PatternKind, children: (Node | string)[]): List => {
    if (!listKinds.includes(kind))
        throw new TypeError(`unknown list kind: ${JSON.stringify(kind)}`);
    return {
        type: 'list',
        kind,
        loc: -1,
        children: children.map((child) => (typeof child === 'string' ? dsl.i(child) : child)),
    } as List;
};

export const dsl = {
    /** Legacy wrapper+list shorthand. Use w/list when a spelling such as `[:` is ambiguous. */
    l: (kind: string, children: (Node | string)[]): Node => {
        if (listKinds.includes(kind as PatternKind)) return makeList(kind as PatternKind, children);
        // A three-character spelling can include a two-character opener, e.g. `[:,`.
        const opener = kind.slice(0, -1) as WrapperKind;
        const listKind = kind.slice(-1) as PatternKind;
        if (!Object.hasOwn(closer, opener) || !listKinds.includes(listKind))
            throw new TypeError(`unknown wrapper/list shorthand: ${JSON.stringify(kind)}`);
        return dsl.w(opener, makeList(listKind, children));
    },
    /**
     * A layout-kind list (`' '`, `':'`, `''`, `'\n'`) is the grouped form of the old reader. It still
     * prints (`stringify`) and is matched through the documented legacy-input adapter, which
     * reads it as the sequence boundaries it stands for. Use `seq` to build what the reader
     * itself makes; `,`, `;` and `"` lists are ordinary lists.
     */
    list: makeList,
    /**
     * A source sequence as the reader makes it: a head atom and gap/atom pairs, each gap with
     * its layout class (`dsl.seq('a', [':', 'b'], [' ', 'c'])` is `a: b c`). The nodes have no
     * offsets: matching them is by atom index, exactly as for source.
     */
    seq: (head: Node | string, ...tail: [LayoutKind, Node | string][]): SourceSequence => {
        const atom = (node: Node | string) => (typeof node === 'string' ? dsl.i(node) : node);
        const gap = (kind: LayoutKind): SourceGap => ({ loc: -1, end: -1, text: kind, kind });
        return {
            type: 'sequence',
            loc: -1,
            end: -1,
            leading: gap(''),
            head: atom(head),
            tail: tail.map(([kind, node]) => ({ gap: gap(kind), atom: atom(node) })),
            trailing: gap(''),
        };
    },
    w: (kind: WrapperKind, child?: Node): Wrapper => {
        if (!Object.hasOwn(closer, kind)) throw new TypeError(`unknown wrapper: ${kind}`);
        return { type: 'wrapper', kind, child, loc: -1 };
    },
    i: (text: string): Node => ({ type: 'id', text, loc: -1 }),
    o: (text: string): Node => ({ type: 'op', text, loc: -1 }),
};

type Compact = string | Compact[];
/**
 * A short description of a node: ids and operators as their text, a source sequence as its atoms
 * with the class of each gap (`['seq', 'a', ' ', 'b']`; a sequence of one atom is that atom),
 * wrappers and lists with their children.
 * It reads the node as written and builds no grouping. `limit` bounds how many nodes are
 * described, for display of a node that may be a whole file; what is left out reads as `…`.
 */
export const compact = (node: Node, loc = false, limit?: { left: number }): Compact => {
    if (limit && --limit.left < 0) return '…';
    const each = (nodes: Node[]): Compact[] => {
        const out: Compact[] = [];
        for (const child of nodes) {
            if (limit && limit.left <= 0) {
                out.push('…');
                break;
            }
            out.push(compact(child, loc, limit));
        }
        return out;
    };
    // A source sequence is described as written: atoms with the class of each gap between them.
    // One atom has no gap to describe: it reads as that atom, as it does to the matcher.
    if (node.type === 'sequence' && !node.tail.length && !loc)
        return compact(node.head, loc, limit);
    if (node.type === 'sequence') {
        const parts: Compact[] = [
            ...(loc ? [node.loc + ''] : []),
            'seq',
            compact(node.head, loc, limit),
        ];
        for (const { gap, atom } of node.tail) {
            // Once the limit is reached, what remains is one mark rather than one per atom.
            if (limit && limit.left <= 0) {
                parts.push('…');
                break;
            }
            parts.push(gap.kind, compact(atom, loc, limit));
        }
        return parts;
    }
    if (node.type === 'empty') return [...(loc ? [node.loc + ''] : []), 'empty'];
    if (node.type === 'wrapper') {
        if (node.child?.type === 'list' && node.child.kind !== '') {
            return [
                ...(loc ? [node.loc + ''] : []),
                node.kind + node.child.kind,
                ...each(node.child.children),
            ];
        }
    }
    return node.type === 'list'
        ? [...(loc ? [node.loc + ''] : []), node.kind, ...each(node.children)]
        : node.type === 'wrapper'
          ? node.child
              ? [...(loc ? [node.loc + ''] : []), node.kind, compact(node.child, loc, limit)]
              : [...(loc ? [node.loc + ''] : []), node.kind]
          : (loc ? node.loc + ':' : '') + node.text;
};

const encodeStringText = (node: Node): string => {
    if (node.type !== 'id') throw new Error('string text must be an id');
    return JSON.stringify(node.text).slice(1, -1).replace(/\$\{/g, '\\${');
};

const gapText: Record<SourceGap['kind'], string> = { '\n': '\n', ' ': ' ', ':': ': ', '': '' };

export const stringify = (node: Node, config = defaultConfig): string => {
    if (node.type === 'empty') return '';
    if (node.type === 'sequence')
        return (
            stringify(node.head, config) +
            node.tail.map(({ gap, atom }) => gapText[gap.kind] + stringify(atom, config)).join('')
        );
    if (node.type === 'wrapper') {
        let child = node.child ? stringify(node.child, config) : '';
        if (child.includes('\n') || child.length > 50) {
            child = '\n    ' + child.replace(/\n/g, '\n    ') + '\n';
        }
        // A disallowed prefix (or an empty argument list) still needs a gap.
        if (
            node.kind === '<' &&
            (!child ||
                (/^[-+/~=*!@:#$%^&<>?.|]/.test(child) && !angleOperator('<' + child, config)))
        )
            child = ' ' + child;
        return `${node.kind}${child}${closer[node.kind]}`;
    }
    if (node.type !== 'list') return node.text;
    const children = node.children.map((child) => stringify(child, config));
    switch (node.kind) {
        case '':
            return children.join('');
        case '"': {
            if (node.children.length && node.children.length % 2 !== 1)
                throw new Error('a string must alternate text and interpolation segments');
            return (
                '"' +
                node.children
                    .map((child, i) =>
                        i % 2 === 0
                            ? encodeStringText(child)
                            : '${' + stringify(child, config) + '}',
                    )
                    .join('') +
                '"'
            );
        }
        case ' ':
            return children.join(' ');
        case ':':
            return children.join(': ');
        case '\n':
            if (!children.length) return '';
            return children.join('\n');
        case ';':
            if (!children.length) return '';
            return children.join(';\n');
        case ',':
            return children.join(', ');
    }
};

// `'` may continue a name, as in `x'`, but one that starts with it is a `Char` literal.
const idrx = /[0-9a-zA-Z_][0-9a-zA-Z_']*/y;
const oprx = /[-+/~=*!@:#$%^&<>?.|]+/y;
const aftercolon = /[=:]+/y;
const lineCommentrx = /\/\/[^\n]*(?:\n|$)/y;
const multiCommentrx = /\/\*.*?\*\//sy;

export type Config = {
    id: RegExp;
    op: RegExp;
    aftercolon: RegExp;
    /** Enabled literal delimiters. Identifier rules still take precedence (grammar DSL). */
    quotes: string;
    /** Grammar action/regexp strings retain their historical permissive escaping. */
    escapePolicy?: 'strict' | 'permissive';
    lineComment?: RegExp;
    multiComment?: RegExp;
    /**
     * An attached `<` opens an angle wrapper after a name: `Box<a>`.
     * Comparisons use `a < b`; compound operators such as `<=` keep maximal munch.
     * Configured prefixes can attach too (`Box<~a>`); others need a gap.
     * Once opened, angles close at a leading `>` token boundary, including `>>`.
     */
    attachedAngles?: boolean;
    /**
     * Nonempty operator prefixes allowed immediately after an attached `<`.
     * Only `<` is consumed; the remainder is lexed normally inside the wrapper.
     * An empty list keeps every compound operator intact, even after a name.
     */
    attachedAnglePrefixes?: readonly string[];
    onComment?: (text: string, loc: number, multi: boolean) => void;
};

export const defaultConfig: Config = {
    attachedAngles: true,
    attachedAnglePrefixes: ['~'],
    id: idrx,
    op: oprx,
    aftercolon: aftercolon,
    quotes: `"'`,
    lineComment: lineCommentrx,
    multiComment: multiCommentrx,
};

// Grammar actions contain JavaScript single-quoted strings, which are not Laminar Char literals.
// Structural DSL reading uses the fixed default layout; lexical settings stay separate.
export const grammarConfig: Config = {
    ...defaultConfig,
    id: /[0-9a-zA-Z_']+/y,
    attachedAngles: false,
    escapePolicy: 'permissive',
};

/** Root contents as written: a source sequence, a `,`/`;` list or `empty`. */
export type SourceLayout = { root: Node };

/** Strict neutral reading. Nested sequences live directly in wrappers and strings. */
export function readSourceLayout(text: string, config = defaultConfig): SourceLayout {
    validateConfig(config);
    return { root: readSourceSequence(0, text, config).sequence };
}

/** Neutral recovery uses the same delimiter, literal and gap traversal as strict reading. */
export function readSourceLayoutTolerant(
    text: string,
    config = defaultConfig,
    options: ReaderOptions = {},
) {
    validateConfig(config);
    const state: ReaderState = {
        stack: [],
        errors: [],
        recoveries: [],
        complete: true,
        steps: 0,
        damagedOpeners: new Map(),
        options: { maxDepth: 128, maxSteps: 100_000, maxRepairs: 200, ...options },
    };
    const { sequence: root } = readSourceSequence(0, text, config, undefined, 0, 0, state);
    return {
        root,
        errors: state.errors,
        recoveries: state.recoveries,
        complete: state.complete,
        pos: locLines(text.split('\n')),
    };
}

/** A mistake the lexer found, with the source it is about. */
export class LexError extends Error {
    /** What to say under the source at fault. */
    label?: string;
    /** Other places that explain it. */
    related: { loc: Loc; end: Loc; label: string }[] = [];
    constructor(
        readonly loc: Loc,
        message: string,
        readonly end: Loc = loc + 1,
        readonly recovery: 'token' | 'suffix' | 'limit' = 'token',
    ) {
        super(message);
        this.name = 'LexError';
    }
}

const indentOf = (text: string, at: number): number => {
    const start = text.lastIndexOf('\n', at - 1) + 1;
    return /^[ \t]*/.exec(text.slice(start))![0].length;
};

/**
 * A delimiter that is never closed. Indentation often shows where it should have been: at the
 * first later line indented no further than the line that opens it, and not itself the closer.
 */
const unclosed = (text: string, opener: number, closer: string): LexError => {
    const open = text.slice(opener, opener + closer.length);
    const error = new LexError(opener, `this \`${open}\` is never closed`, opener + open.length);
    error.label = `needs a \`${closer}\``;
    const indent = indentOf(text, opener);
    let start = text.indexOf('\n', opener) + 1,
        previous: { at: number; end: number } | undefined;
    while (start > 0 && start < text.length) {
        const next = text.indexOf('\n', start),
            line = text.slice(start, next < 0 ? text.length : next),
            body = line.trimStart();
        if (body) {
            const column = line.length - body.length;
            if (column <= indent && !body.startsWith(closer) && previous) {
                error.related.push({
                    loc: previous.at,
                    end: previous.end,
                    label: `going by the indentation, \`${closer}\` belongs after this line`,
                });
                break;
            }
            previous = { at: start + column, end: start + line.trimEnd().length };
        }
        start = next < 0 ? text.length : next + 1;
    }
    return error;
};

/** A character where nothing can start: most often a delimiter that closes nothing open. */
const unexpected = (text: string, at: number, closer: string | undefined, opener: number) => {
    const found = String.fromCodePoint(text.codePointAt(at)!);
    if (!')]}'.includes(found)) {
        const name = found === '`' ? 'a backtick' : `\`${found}\``;
        return new LexError(at, `${name} cannot be used here`, at + found.length);
    }
    if (!closer) {
        const error = new LexError(at, `this \`${found}\` closes nothing`);
        error.label = 'nothing is open here';
        return error;
    }
    const error = new LexError(at, `\`${found}\` cannot close what \`${text[opener]}\` opened`);
    error.label = `expected \`${closer}\``;
    error.related.push({ loc: opener, end: opener + 1, label: 'opened here' });
    return error;
};

/**
 * The structural readers below (`read`, `readLine`, `readLines`, `readFile`, `readLinesTolerant`)
 * return the reader's own nodes: a source sequence for contents
 * with several atoms (its gaps carry the layout class), a lone atom or wrapper as itself, and
 * `,`/`;`/string lists with normalized real children. Lines are the entries of the newline
 * partition under the fixed default layout, as bounded shallow sequences over the same atoms;
 * nothing is regrouped into colon/space/newline lists.
 */
const lineNodes = (contents: Node): Node[] => {
    const entry = { layout: defaultLayout, session: new LayoutSession() };
    return itemsOf(entry, contents).map((item) => nodeOfInput(entry, item)!);
};

/** Read exactly one atom or delimited wrapper, without surrounding trivia. */
export const read = (text: string, config = defaultConfig): Node => {
    validateConfig(config);
    // In the atom API a standalone colon/angle is an operator, as before.
    const token = readId(0, text, config);
    if (token) {
        if (token.i !== text.length)
            throw new LexError(token.i, 'unexpected text after the end', text.length);
        return token.node;
    }
    const root = readSourceLayout(text, config).root;
    if (root.type !== 'sequence' || root.tail.length || root.leading.text || root.trailing.text)
        throw new LexError(0, 'expected exactly one atom without surrounding trivia', text.length);
    return root.head;
};

/** Read one structural line, terminated by a newline or EOF, including nested wrappers. */
export const readLine = (text: string, config = defaultConfig): Node => {
    validateConfig(config);
    const result = readSourceSequence(0, text, config, '\n');
    if (result.i < text.length)
        throw new LexError(result.i, 'unexpected text after the end of the line', text.length);
    const node = lineNodes(result.sequence)[0];
    if (!node) throw new LexError(0, 'nothing to lex');
    return node;
};

export const locLines =
    (lines: string[]) =>
    (loc: number): { line: number; char: number } => {
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (loc < line.length + 1) {
                return { line: i, char: loc };
            }
            loc -= line.length + 1;
        }
        return { line: lines.length, char: loc };
    };

export const showPos = ({ line, char }: { line: number; char: number }) => line + 1 + ':' + char;

export const readLines = (
    text: string,
    config = defaultConfig,
): {
    nodes: Node[];
    pos: (loc: number) => { line: number; char: number };
} => {
    const nodes = lineNodes(readSourceLayout(text, config).root);
    if (!nodes.length) throw new LexError(0, 'there is nothing here to compile', text.length);
    return { nodes, pos: locLines(text.split('\n')) };
};

export const readFile = (
    text: string,
    config = defaultConfig,
): {
    node: Node;
    raw: string;
    pos: (loc: number) => { line: number; char: number };
} => {
    const root = readSourceLayout(text, config).root;
    if (!lineNodes(root).length)
        throw new LexError(0, 'there is nothing here to compile', text.length);
    return { node: root, pos: locLines(text.split('\n')), raw: text };
};

/** Config patterns must match exactly at the cursor and always advance. */
const matchAt = (rx: RegExp, text: string, at: number): RegExpExecArray | null => {
    if (!rx.sticky) throw new TypeError('lexer patterns must use the sticky (y) flag');
    rx.lastIndex = at;
    const match = rx.exec(text);
    if (match && (match.index !== at || !match[0].length))
        throw new TypeError('lexer patterns must consume text at the cursor');
    return match;
};

const validateConfig = (config: Config) => {
    for (const rx of [
        config.id,
        config.op,
        config.aftercolon,
        config.lineComment,
        config.multiComment,
    ]) {
        if (rx) matchAt(rx, '', 0);
    }
    if ([...config.quotes].some((quote) => quote !== '"' && quote !== "'"))
        throw new TypeError('lexer quotes may only enable double and single quotes');
};

const defaultBlockComment = (config: Config) =>
    config.multiComment === multiCommentrx ||
    (config.multiComment?.source === multiCommentrx.source &&
        config.multiComment.flags === multiCommentrx.flags);

/** Shared by structural reading and lossless scanning; never consumes preceding whitespace. */
const readComment = (i: number, text: string, config: Config) => {
    for (const [rx, multi] of [
        [config.lineComment, false],
        [config.multiComment, true],
    ] as const) {
        if (!rx) continue;
        const match = matchAt(rx, text, i);
        if (match) return { end: i + match[0].length, text: match[0], multi };
    }
};

const readId = (i: number, text: string, config: Config): void | { i: number; node: Id | Op } => {
    const id = matchAt(config.id, text, i);
    if (id) {
        return {
            i: i + id[0].length,
            node: { type: 'id', text: id[0], loc: i, end: i + id[0].length },
        };
    }
    const op = matchAt(config.op, text, i);
    if (op) {
        let end = i + op[0].length;
        for (let at = i + 1; at < end; at++) {
            if (
                (text.startsWith('//', at) || text.startsWith('/*', at)) &&
                (readComment(at, text, config) ||
                    (text.startsWith('/*', at) && defaultBlockComment(config)))
            ) {
                end = at;
                break;
            }
        }
        return {
            i: end,
            node: { type: 'op', text: text.slice(i, end), loc: i, end },
        };
    }
};

/** Never split a compound angle operator unless its continuation is configured. */
const angleOperator = (text: string, config: Config): boolean =>
    text === '<' ||
    (text.startsWith('<') &&
        !!config.attachedAnglePrefixes?.some(
            (prefix) => prefix.length > 0 && text.startsWith(prefix, 1),
        ));

/** Only the preceding token and the current operator token decide attachment. */
const angleOpener = (
    i: number,
    config: Config,
    token: Node | undefined,
    previous?: { type: string; text?: string; end?: number },
): boolean =>
    !!config.attachedAngles &&
    previous?.type === 'id' &&
    previous.end === i &&
    /^[a-zA-Z_]/.test(previous.text ?? '') &&
    token?.type === 'op' &&
    angleOperator(token.text, config);

/** Fixed ordinary-node compatibility ordering; source rules use compiled layouts. */
export const listLevels: PatternKind[] = ['\n', ';', ',', ' ', ':', ''];

/** Reader repairs are side metadata; strict nodes and grammar acceptance stay unchanged. */
export type ReaderRecovery =
    | {
          kind: 'skipped';
          span: { start: number; end: number };
          diagnosticId: number;
      }
    | {
          kind: 'missing';
          expected: string;
          at: number;
          opener: number;
          diagnosticId: number;
      };
/** Steps count structural iterations; they do not bound regex or literal scanning time. */
export type ReaderOptions = {
    maxDepth?: number;
    maxSteps?: number;
    maxRepairs?: number;
};
type ReaderState = {
    stack: string[];
    errors: LexError[];
    recoveries: ReaderRecovery[];
    complete: boolean;
    suffixDiagnosticId?: number;
    damagedOpeners: Map<number, number>;
    steps: number;
    options: Required<ReaderOptions>;
};

function skipped(state: ReaderState, error: LexError, start: number, end: number) {
    const diagnosticId = state.errors.push(error) - 1;
    state.recoveries.push({
        kind: 'skipped',
        span: { start, end },
        diagnosticId,
    });
    if (!state.complete) state.suffixDiagnosticId ??= diagnosticId;
}
function missing(state: ReaderState, text: string, opener: number, expected: string, at: number) {
    const error = new LexError(
        at,
        `expected \`${expected}\` to close \`${text.slice(opener, opener + expected.length)}\``,
        at,
    );
    error.related.push({
        loc: opener,
        end: opener + expected.length,
        label: 'opened here',
    });
    const diagnosticId =
        state.suffixDiagnosticId ??
        state.damagedOpeners.get(opener) ??
        state.errors.push(error) - 1;
    state.recoveries.push({
        kind: 'missing',
        expected,
        at,
        opener,
        diagnosticId,
    });
}

/** Read all trustworthy structure, without guessing boundaries inside strings or comments. */
export function readLinesTolerant(
    text: string,
    config = defaultConfig,
    options: ReaderOptions = {},
) {
    const result = readSourceLayoutTolerant(text, config, options);
    return {
        nodes: lineNodes(result.root),
        errors: result.errors,
        recoveries: result.recoveries,
        complete: result.complete,
        pos: result.pos,
    };
}

/** What each escape other than the character itself stands for. */
const escapes: Record<string, string> = {
    n: '\n',
    b: '\b',
    f: '\f',
    v: '\v',
    '0': '\0',
    '\\': '\\',
    '"': '"',
    '/': '/',
    "'": "'",
    $: '$',
    t: '\t',
    r: '\r',
    // ESC, for terminal control sequences such as "\e[2J".
    e: '\x1b',
};

/** Decode one escape, retaining raw offsets for both the reader and scanner. */
const readEscape = (at: number, text: string, config: Config): { value: string; end: number } => {
    const next = text[at + 1];
    if (next === undefined) throw new LexError(at, 'an escape needs a character', at + 1);
    if (next === 'u' || next === 'x') {
        const braced = next === 'u' && text[at + 2] === '{';
        const pattern = braced
            ? /^u\{([0-9a-fA-F]{1,6})\}/
            : next === 'u'
              ? /^u([0-9a-fA-F]{4})/
              : /^x([0-9a-fA-F]{2})/;
        const match = pattern.exec(text.slice(at + 1));
        if (match) {
            const point = parseInt(match[1], 16);
            if (point <= 0x10ffff)
                return {
                    value: String.fromCodePoint(point),
                    end: at + 1 + match[0].length,
                };
        }
        if (config.escapePolicy !== 'permissive')
            throw new LexError(at, `invalid \\${next} escape`, Math.min(text.length, at + 2));
    }
    if (escapes[next] !== undefined) return { value: escapes[next], end: at + 2 };
    const point = String.fromCodePoint(text.codePointAt(at + 1)!);
    if (config.escapePolicy === 'permissive') return { value: point, end: at + 1 + point.length };
    throw new LexError(at, `unknown escape \\${point}`, at + 1 + point.length);
};

/** The one character a literal holds: `raw` is the whole literal, quotes included. */
export const decodeChar = (raw: string): string =>
    raw[1] === '\\' ? readEscape(1, raw, defaultConfig).value : raw.slice(1, -1);

/** A `Char` literal is an id spelled as written, so that it prints back unchanged. */
const readChar = (loc: number, text: string, config = defaultConfig): { i: number; node: Id } => {
    let i = loc + 1;
    if (text[i] === "'")
        throw new LexError(loc, "a character literal cannot be empty: ''", loc + 2);
    let value: string;
    if (text[i] === '\\') {
        const escape = readEscape(i, text, config);
        i = escape.end;
        value = escape.value;
    } else {
        const point = text.codePointAt(i);
        if (point === undefined) throw new LexError(loc, 'unterminated character literal');
        value = String.fromCodePoint(point);
        i += value.length;
    }
    const point = value.codePointAt(0)!;
    if (point >= 0xd800 && point <= 0xdfff)
        throw new LexError(loc, 'a character literal cannot hold half of a surrogate pair', i);
    if (text[i] !== "'")
        throw new LexError(
            loc,
            'a character literal holds exactly one character; use "…" for more',
            i,
        );
    return {
        i: i + 1,
        node: { type: 'id', text: text.slice(loc, i + 1), loc, end: i + 1 },
    };
};

/** Share literal decoding and recovery while allowing either representation of embedded code. */
const readStringWith = <T>(
    i: number,
    text: string,
    config: Config,
    interpolation: (start: number, opener: number) => { i: number; node?: T; closed?: boolean },
    state?: ReaderState,
): { i: number; node: { type: 'list'; kind: '"'; children: (Id | T)[]; loc: Loc; end: Loc } } => {
    const nodes: (Id | T)[] = [];
    const loc = i;
    i++;
    let head = '';
    let hi = i;
    while (i < text.length) {
        if (text[i] === '\\' && i < text.length - 1) {
            const escape = readEscape(i, text, config);
            head += escape.value;
            i = escape.end;
            continue;
        }
        if (text[i] === '$' && text[i + 1] === '{') {
            nodes.push({ type: 'id', text: head, loc: hi, end: i });
            head = '';
            const result = interpolation(i + 2, i + 1);
            if (!result) throw new LexError(i, `could not read this interpolation`, i + 2);
            if (state && result.closed === false) {
                // An ancestor delimiter is not a trustworthy boundary for a broken string.
                state.complete = false;
                const diagnosticId =
                    state.suffixDiagnosticId ?? state.recoveries.at(-1)!.diagnosticId;
                state.suffixDiagnosticId = diagnosticId;
                state.recoveries.push({
                    kind: 'skipped',
                    span: { start: loc, end: text.length },
                    diagnosticId,
                });
                missing(state, text, loc, '"', text.length);
                if (result.node) nodes.push(result.node);
                return {
                    i: text.length,
                    node: {
                        type: 'list',
                        kind: '"',
                        children: nodes,
                        loc,
                        end: text.length,
                    },
                };
            }
            if (!result.node) {
                const error = new LexError(i, `\`\${}\` must have something in it`, result.i + 1);
                if (!state) throw error;
                skipped(state, error, i, result.i + 1);
                i = result.i + 1;
                hi = i;
                continue;
            }
            i = result.i + 1;
            hi = i;
            nodes.push(result.node);
            continue;
        } else if (text[i] === '"') {
            nodes.push({ type: 'id', text: head, loc: hi, end: i });
            return {
                node: { type: 'list', kind: '"', children: nodes, loc, end: i + 1 },
                i: i + 1,
            };
        } else {
            head += text[i];
            i++;
        }
    }
    const error = new LexError(loc, 'this string is never closed', loc + 1, 'suffix');
    error.label = 'needs a closing `"`';
    throw error;
};

/** Reader-internal: punctuation inside a gap only decides structure and is never retained. */
type RawSeparator = { kind: ':' | ',' | ';'; loc: Loc; end: Loc };
type RawSourceGap = { loc: Loc; end: Loc; text: string; separators: RawSeparator[] };
type RawSourceSequence =
    | {
          loc: Loc;
          end: Loc;
          leading: RawSourceGap;
          head: Node;
          tail: { gap: RawSourceGap; atom: Node }[];
          trailing: RawSourceGap;
      }
    | { loc: Loc; end: Loc; gap: RawSourceGap };

/** Classify trivia text once. A colon outranks everything; comments separate like whitespace. */
const gapKind = (text: string, colon: boolean): SourceGap['kind'] =>
    colon
        ? ':'
        : text.length === 0
          ? ''
          : text.includes('\n')
            ? '\n'
            : !text.includes('\r') || text.replace(/\r/g, '').length
              ? ' '
              : '';

/** Build the fixed list islands, keeping only classified gaps in sequences. */
const structureSourceSequence = (raw: RawSourceSequence, text: string): Node => {
    const hard = (gap: RawSourceGap) => gap.separators.filter((sep) => sep.kind !== ':');
    const gapSlice = (gap: RawSourceGap, loc: number, end: number): SourceGap => {
        const slice = text.slice(loc, end);
        return {
            loc,
            end,
            text: slice,
            kind: gapKind(
                slice,
                gap.separators.some((sep) => sep.kind === ':' && sep.loc >= loc && sep.end <= end),
            ),
        };
    };
    const clean = (gap: RawSourceGap) => gapSlice(gap, gap.loc, gap.end);
    const prefix = (gap: RawSourceGap) => gapSlice(gap, gap.loc, hard(gap)[0]?.loc ?? gap.end);
    const suffix = (gap: RawSourceGap) => gapSlice(gap, hard(gap).at(-1)?.end ?? gap.loc, gap.end);
    // A classified slice only needs to remember whether it held a colon.
    const raws = (gap: SourceGap): RawSourceGap => ({
        ...gap,
        separators: gap.kind === ':' ? [{ kind: ':', loc: gap.loc, end: gap.end }] : [],
    });
    if ('gap' in raw) {
        const separators = hard(raw.gap);
        return separators.length
            ? {
                  type: 'list',
                  kind: separators.some((sep) => sep.kind === ';') ? ';' : ',',
                  children: [],
                  loc: raw.loc,
                  end: raw.end,
              }
            : { type: 'empty', loc: raw.loc, end: raw.end, gap: clean(raw.gap) };
    }
    const atoms = [raw.head, ...raw.tail.map(({ atom }) => atom)];
    const gaps = raw.tail.map(({ gap }) => gap);
    const group = (
        start: number,
        end: number,
        leading: RawSourceGap,
        trailing: RawSourceGap,
    ): Node => {
        const allGaps = [leading, ...gaps.slice(start, end - 1), trailing];
        const separators = allGaps.flatMap(hard);
        if (!separators.length)
            return {
                type: 'sequence',
                loc: leading.loc,
                end: trailing.end,
                leading: clean(leading),
                head: atoms[start],
                tail: atoms
                    .slice(start + 1, end)
                    .map((atom, i) => ({ gap: clean(gaps[start + i]), atom })),
                trailing: clean(trailing),
            };
        const kind = separators.some((sep) => sep.kind === ';') ? ';' : ',';
        const children: Node[] = [];
        let from = start;
        let before: RawSourceGap = raws(suffix(leading));
        for (let i = start; i < end - 1; i++) {
            if (!gaps[i].separators.some((sep) => sep.kind === kind)) continue;
            children.push(group(from, i + 1, before, raws(prefix(gaps[i]))));
            from = i + 1;
            before = raws(suffix(gaps[i]));
        }
        children.push(group(from, end, before, raws(prefix(trailing))));
        return { type: 'list', kind, children, loc: leading.loc, end: trailing.end };
    };
    // Newline has its existing fixed relation to comma/semicolon. A newline in
    // an explicit separator gap continues that separator, as in the ordinary reader.
    let from = 0;
    let leading: RawSourceGap = raw.leading;
    let result: SourceSequence | undefined;
    let pending: SourceGap | undefined;
    const append = (content: Node) => {
        if (content.type === 'empty') throw new Error('nonempty source chunk expected');
        const part: SourceSequence =
            content.type === 'sequence'
                ? content
                : {
                      type: 'sequence',
                      loc: content.loc,
                      end: content.end!,
                      leading: { loc: content.loc, end: content.loc, text: '', kind: '' },
                      head: content,
                      tail: [],
                      trailing: { loc: content.end!, end: content.end!, text: '', kind: '' },
                  };
        if (!result) {
            result = part;
            return;
        }
        result.tail.push({ gap: pending!, atom: part.head }, ...part.tail);
        result.trailing = part.trailing;
        result.end = part.end;
    };
    let split = false;
    for (let i = 0; i < gaps.length; i++) {
        if (gaps[i].separators.length || gapKind(gaps[i].text, false) !== '\n') continue;
        split = true;
        append(group(from, i + 1, leading, raws(gapSlice(gaps[i], gaps[i].loc, gaps[i].loc))));
        pending = clean(gaps[i]);
        leading = raws(gapSlice(gaps[i], gaps[i].end, gaps[i].end));
        from = i + 1;
    }
    if (!split) return group(0, atoms.length, raw.leading, raw.trailing);
    append(group(from, atoms.length, leading, raw.trailing));
    return result!;
};

/** Neutral delimiter/gap traversal; no precedence or record/block inference. */
const readSourceSequence = (
    start: number,
    text: string,
    config: Config,
    expected?: string,
    opener = 0,
    depth = 0,
    state?: ReaderState,
): { i: number; sequence: Node; closed: boolean } => {
    let i = start;
    let leading: RawSourceGap | undefined;
    let head: Node | undefined;
    const tail: { gap: RawSourceGap; atom: Node }[] = [];
    let previous: Node | undefined;
    let pendingSeparators: RawSeparator[] = [];
    const finish = (gap: RawSourceGap, closed: boolean) => ({
        i: i + (closed ? expected!.length : 0),
        closed,
        sequence: structureSourceSequence(
            head
                ? { loc: start, end: i, leading: leading!, head, tail, trailing: gap }
                : { loc: start, end: i, gap },
            text,
        ),
    });
    if (expected) state?.stack.push(expected);
    try {
        while (true) {
            const gapStart = previous?.end ?? start;
            const separators = pendingSeparators;
            try {
                if (state) {
                    if (
                        ++state.steps > state.options.maxSteps ||
                        state.recoveries.length >= state.options.maxRepairs
                    ) {
                        state.complete = false;
                        throw new LexError(
                            i,
                            'structural reading stopped at its work limit',
                            text.length,
                            'limit',
                        );
                    }
                    if (depth > state.options.maxDepth) {
                        state.complete = false;
                        throw new LexError(
                            i,
                            'structural reading stopped at its nesting limit',
                            text.length,
                            'limit',
                        );
                    }
                }
                while (i < text.length && !(expected && text.startsWith(expected, i))) {
                    const comment = readComment(i, text, config);
                    if (comment) {
                        config.onComment?.(comment.text, i, comment.multi);
                        i = comment.end;
                        if (expected === '\n' && !comment.multi && comment.text.endsWith('\n')) {
                            i--;
                            break;
                        }
                        continue;
                    }
                    if (text.startsWith('/*', i) && defaultBlockComment(config))
                        throw new LexError(
                            i,
                            'this block comment is never closed',
                            text.length,
                            'suffix',
                        );
                    const char = text[i];
                    if (' \t\r\n'.includes(char)) {
                        i++;
                        continue;
                    }
                    if (char !== ':' && char !== ',' && char !== ';') break;
                    if (
                        char === ':' &&
                        (matchAt(config.aftercolon, text, i + 1) ||
                            /^:[)\]}]/.test(text.slice(i, i + 2)))
                    )
                        break;
                    separators.push({ kind: char, loc: i, end: i + 1 });
                    i++;
                }
                const gap: RawSourceGap = {
                    loc: gapStart,
                    end: i,
                    text: text.slice(gapStart, i),
                    separators,
                };
                const closed = !!expected && text.startsWith(expected, i);
                if (closed || i === text.length) {
                    if (!closed && expected && expected !== '\n') {
                        if (!state) throw unclosed(text, opener, expected);
                        missing(state, text, opener, expected, i);
                    }
                    return finish(gap, closed);
                }
                const found = /^:[)\]}]|^[)\]}]/.exec(text.slice(i, i + 2))?.[0];
                if (found) {
                    if (!state) throw unexpected(text, i + found.length - 1, expected, opener);
                    if (expected && state.stack.slice(0, -1).includes(found)) {
                        missing(state, text, opener, expected, i);
                        return finish(gap, false);
                    }
                    skipped(
                        state,
                        unexpected(text, i + found.length - 1, expected, opener),
                        i,
                        i + found.length,
                    );
                    if (expected) state.damagedOpeners.set(opener, state.errors.length - 1);
                    i += found.length;
                    continue;
                }
                if (depth > (state?.options.maxDepth ?? 128))
                    throw new LexError(
                        i,
                        'structural reading stopped at its nesting limit',
                        text.length,
                        'limit',
                    );
                const idop = readId(i, text, config);
                const angle = angleOpener(i, config, idop?.node, previous);
                let atom: Node;
                if (idop && !angle) {
                    atom = idop.node;
                    i = idop.i;
                } else if (text[i] === '"' && config.quotes.includes('"')) {
                    const result = readStringWith<Node>(
                        i,
                        text,
                        config,
                        (start, opener) => {
                            const result = readSourceSequence(
                                start,
                                text,
                                config,
                                '}',
                                opener,
                                depth + 1,
                                state,
                            );
                            return {
                                i: result.i - (result.closed ? 1 : 0),
                                closed: result.closed,
                                node:
                                    result.sequence.type !== 'empty' &&
                                    (result.sequence.type !== 'list' ||
                                        result.sequence.children.length)
                                        ? result.sequence
                                        : undefined,
                            };
                        },
                        state,
                    );
                    atom = result.node;
                    i = result.i;
                } else if (text[i] === "'" && config.quotes.includes("'")) {
                    const result = readChar(i, text, config);
                    atom = result.node;
                    i = result.i;
                } else if ('([{'.includes(text[i]) || angle) {
                    const loc = i;
                    const paired = text[i] !== '<' && text[i + 1] === ':';
                    const kind = (text[i] + (paired ? ':' : '')) as WrapperKind;
                    const result = readSourceSequence(
                        i + kind.length,
                        text,
                        config,
                        closer[kind],
                        loc,
                        depth + 1,
                        state,
                    );
                    atom = { type: 'wrapper', kind, loc, end: result.i, child: result.sequence };
                    i = result.i;
                } else throw unexpected(text, i, expected, opener);
                if (head) tail.push({ gap, atom });
                else {
                    leading = gap;
                    head = atom;
                }
                previous = atom;
                pendingSeparators = [];
            } catch (error) {
                if (!state || !(error instanceof LexError)) throw error;
                const suffix =
                    error.recovery === 'suffix' || error.recovery === 'limit' || !state.complete;
                let end = suffix ? text.length : i + (text.codePointAt(i)! > 0xffff ? 2 : 1);
                if (text[i] === "'" && !suffix) {
                    end = i + 1;
                    while (end < text.length && !'\n\r,;()[]{}'.includes(text[end]))
                        if (text[end++] === "'") break;
                }
                end = Math.min(text.length, Math.max(i + 1, error.end, end));
                if (suffix) state.complete = false;
                skipped(state, error, error.loc, end);
                i = end;
                // A stopped suffix still owns its raw gap and recovery evidence.
                if (suffix) {
                    if (expected) missing(state, text, opener, expected, i);
                    return finish(
                        { loc: gapStart, end: i, text: text.slice(gapStart, i), separators },
                        false,
                    );
                }
            }
        }
    } finally {
        if (expected) state?.stack.pop();
    }
};

export type SourceToken = {
    start: number;
    end: number;
    kind:
        | 'identifier'
        | 'number'
        | 'string'
        | 'escape'
        | 'comment'
        | 'operator'
        | 'punctuation'
        | 'whitespace'
        | 'unknown';
};

/** Lossless lexical events, including damaged suffixes. Uses the reader's token rules. */
export function scanSource(text: string, config = defaultConfig): SourceToken[] {
    validateConfig(config);
    const tokens: SourceToken[] = [];
    const modes: ({ kind: 'string' } | { kind: 'code'; braces: number; closers: string[] })[] = [
        { kind: 'code', braces: 0, closers: [] },
    ];
    // Match tolerant reading when a closer skips damaged inner wrappers.
    const closeDelimiter = (mode: { closers: string[] }, expected: string) => {
        const at = mode.closers.lastIndexOf(expected);
        if (at !== -1) mode.closers.length = at;
    };
    const emit = (start: number, end: number, kind: SourceToken['kind']) => {
        if (end > start) tokens.push({ start, end, kind });
        return end;
    };
    let i = 0;
    while (i < text.length) {
        const mode = modes.at(-1)!;
        if (mode.kind === 'string') {
            if (text[i] === '\\') {
                let end: number;
                try {
                    end = readEscape(i, text, config).end;
                } catch {
                    const width = text.codePointAt(i + 1)! > 0xffff ? 2 : 1;
                    end = Math.min(text.length, i + 1 + width);
                }
                i = emit(i, end, 'escape');
            } else if (text.startsWith('${', i)) {
                i = emit(i, i + 2, 'punctuation');
                modes.push({ kind: 'code', braces: 0, closers: [] });
            } else if (text[i] === '"') {
                i = emit(i, i + 1, 'string');
                modes.pop();
            } else {
                let end = i + 1;
                while (
                    end < text.length &&
                    !['"', '\\'].includes(text[end]) &&
                    !text.startsWith('${', end)
                )
                    end++;
                i = emit(i, end, 'string');
            }
            continue;
        }
        if (/\s/.test(text[i])) {
            let end = i + 1;
            while (end < text.length && /\s/.test(text[end])) end++;
            i = emit(i, end, 'whitespace');
            continue;
        }
        const comment = readComment(i, text, config);
        if (comment) {
            i = emit(i, comment.end, 'comment');
            continue;
        }
        if (text.startsWith('/*', i) && defaultBlockComment(config)) {
            i = emit(i, text.length, 'comment');
            continue;
        }
        if (text[i] === '"' && config.quotes.includes('"')) {
            i = emit(i, i + 1, 'string');
            modes.push({ kind: 'string' });
            continue;
        }
        if (text[i] === '}' && modes.length > 1 && mode.braces === 0) {
            i = emit(i, i + 1, 'punctuation');
            modes.pop();
            continue;
        }
        const pair = /^(?:[([{]:|:[)\]}])/.exec(text.slice(i, i + 2));
        if (pair) {
            if ('([{'.includes(pair[0][0])) mode.closers.push(closer[pair[0] as '[:']);
            else closeDelimiter(mode, pair[0]);
            if (pair[0][0] === '{') mode.braces++;
            if (pair[0] === ':}') mode.braces--;
            i = emit(i, i + 2, 'punctuation');
            continue;
        }
        if ('()[]{},;'.includes(text[i])) {
            if ('([{'.includes(text[i])) mode.closers.push(closer[text[i] as '(']);
            else if (')]}'.includes(text[i])) closeDelimiter(mode, text[i]);
            if (text[i] === '{') mode.braces++;
            if (text[i] === '}') mode.braces--;
            i = emit(i, i + 1, 'punctuation');
            continue;
        }
        if (text[i] === ':') {
            if (!matchAt(config.aftercolon, text, i + 1)) {
                i = emit(i, i + 1, 'punctuation');
                continue;
            }
        }
        if (text[i] === '>' && mode.closers.at(-1) === '>') {
            mode.closers.pop();
            i = emit(i, i + 1, 'punctuation');
            continue;
        }
        const token = readId(i, text, config);
        const last = tokens.at(-1);
        const previous =
            last?.kind === 'identifier'
                ? { type: 'id', text: text.slice(last.start, last.end), end: last.end }
                : undefined;
        if (angleOpener(i, config, token?.node, previous)) {
            mode.closers.push('>');
            i = emit(i, i + 1, 'punctuation');
            continue;
        }
        if (token && (token.node.type === 'id' || token.node.type === 'op')) {
            const kind =
                token.node.type === 'op'
                    ? 'operator'
                    : /^\d+$/.test(token.node.text)
                      ? 'number'
                      : 'identifier';
            i = emit(i, token.i, kind);
            continue;
        }
        if (text[i] === "'" && config.quotes.includes("'")) {
            let end: number;
            try {
                end = readChar(i, text, config).i;
            } catch {
                end = i + 1;
                while (end < text.length && !'\n\r,;()[]{}'.includes(text[end]))
                    if (text[end++] === "'") break;
            }
            i = emit(i, end, 'string');
            continue;
        }
        i = emit(i, i + (text.codePointAt(i)! > 0xffff ? 2 : 1), 'unknown');
    }
    return tokens;
}
