export type WrapperKind = '{' | '[' | '(' | '<' | '[:' | '{:' | '(:';
export type ListKind = ' ' | ':' | '' | '\n' | '"' | ',' | ';';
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
/** Explicit punctuation retained even when the structural lists collapse separators. */
export type SourceSeparator = { kind: ':' | ',' | ';'; loc: Loc; end: Loc };
/** A node covers the source from `loc` up to `end`. Nodes that are made up have no `end`. */
export type Wrapper = {
    type: 'wrapper';
    kind: WrapperKind;
    child?: Node;
    loc: Loc;
    end?: Loc;
    separators?: SourceSeparator[];
};
export type Node =
    | { type: 'id'; text: string; loc: Loc; end?: Loc }
    | { type: 'op'; text: string; loc: Loc; end?: Loc }
    | Wrapper
    | {
          type: 'list';
          kind: ListKind;
          children: Node[];
          loc: Loc;
          end?: Loc;
          separators?: SourceSeparator[];
      };
export type Id = Node & { type: 'id' };
export type List = Node & { type: 'list' };
export type Op = Node & { type: 'op' };

const listKinds: readonly ListKind[] = [' ', ':', '', '\n', '"', ',', ';'];
const makeList = (kind: ListKind, children: (Node | string)[]): List => {
    if (!listKinds.includes(kind))
        throw new TypeError(`unknown list kind: ${JSON.stringify(kind)}`);
    return {
        type: 'list',
        kind,
        loc: -1,
        children: children.map((child) => (typeof child === 'string' ? dsl.i(child) : child)),
    };
};

export const dsl = {
    /** Legacy wrapper+list shorthand. Use w/list when a spelling such as `[:` is ambiguous. */
    l: (kind: string, children: (Node | string)[]): Node => {
        if (listKinds.includes(kind as ListKind)) return makeList(kind as ListKind, children);
        // A three-character spelling can include a two-character opener, e.g. `[:,`.
        const opener = kind.slice(0, -1) as WrapperKind;
        const listKind = kind.slice(-1) as ListKind;
        if (!Object.hasOwn(closer, opener) || !listKinds.includes(listKind))
            throw new TypeError(`unknown wrapper/list shorthand: ${JSON.stringify(kind)}`);
        return dsl.w(opener, makeList(listKind, children));
    },
    list: makeList,
    w: (kind: WrapperKind, child?: Node): Wrapper => {
        if (!Object.hasOwn(closer, kind)) throw new TypeError(`unknown wrapper: ${kind}`);
        return { type: 'wrapper', kind, child, loc: -1 };
    },
    i: (text: string): Node => ({ type: 'id', text, loc: -1 }),
    o: (text: string): Node => ({ type: 'op', text, loc: -1 }),
};

type Compact = string | Compact[];
export const compact = (node: Node, loc = false): Compact => {
    if (node.type === 'wrapper') {
        if (node.child?.type === 'list' && node.child.kind !== '') {
            return [
                ...(loc ? [node.loc + ''] : []),
                node.kind + node.child.kind,
                ...node.child.children.map((c) => compact(c, loc)),
            ];
        }
    }
    return node.type === 'list'
        ? [...(loc ? [node.loc + ''] : []), node.kind, ...node.children.map((c) => compact(c, loc))]
        : node.type === 'wrapper'
          ? node.child
              ? [...(loc ? [node.loc + ''] : []), node.kind, compact(node.child, loc)]
              : [...(loc ? [node.loc + ''] : []), node.kind]
          : (loc ? node.loc + ':' : '') + node.text;
};

const encodeStringText = (node: Node): string => {
    if (node.type !== 'id') throw new Error('string text must be an id');
    return JSON.stringify(node.text).slice(1, -1).replace(/\$\{/g, '\\${');
};

export const stringify = (node: Node, config = defaultConfig): string => {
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
     * How far a `:` outranks a space. `contextual` (language source) lets a colon
     * bind tighter than a space only on a statement line. `tight` keeps the grammar
     * DSL reading, where `name:Rule` must always be a colon list.
     */
    colonPrecedence?: 'contextual' | 'tight';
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
// Patterns bind with `name:Rule`, so they keep the tight colon reading.
export const grammarConfig: Config = {
    ...defaultConfig,
    id: /[0-9a-zA-Z_']+/y,
    colonPrecedence: 'tight',
    attachedAngles: false,
    escapePolicy: 'permissive',
};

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

/** A list ends where the last thing in it does, which is known once it is all read. */
const closeLists = (node: Node): number | undefined => {
    if (node.type !== 'list' || node.kind === '"') return node.end;
    let end: number | undefined = node.loc;
    for (const child of node.children) end = closeLists(child) ?? end;
    return (node.end = end);
};

/** Read exactly one atom or delimited wrapper, without surrounding trivia. */
export const read = (text: string, config = defaultConfig) => {
    validateConfig(config);
    const result = read_(0, text, config);
    if (!result) throw new LexError(0, `failed to lex`);
    if (result.i !== text.length)
        throw new LexError(result.i, `unexpected text after the end`, text.length);
    return result.node;
};

/** Read one structural line, terminated by a newline or EOF. */
export const readLine = (text: string, config = defaultConfig): Node => {
    validateConfig(config);
    const result = readUntilCloser(0, text, config, '\n', 0, undefined, '\n');
    if (result.i < text.length - 1) {
        throw new LexError(result.i + 1, `unexpected text after the end of the line`, text.length);
    }
    if (!result.node) {
        throw new LexError(0, `nothing to lex`);
    }
    return result.node;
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
    separators: SourceSeparator[];
    pos: (loc: number) => { line: number; char: number };
} => {
    validateConfig(config);
    const pos = locLines(text.split('\n'));
    const { node, i, separators } = readUntilCloser(0, text, config, undefined, 0, undefined, '\n');
    if (i !== text.length) throw new LexError(i, `unexpected text`);
    if (!node) throw new LexError(0, `there is nothing here to compile`, text.length);
    return {
        nodes: node.type === 'list' && node.kind === '\n' ? node.children : [node],
        pos,
        separators,
    };
};

export const readFile = (
    text: string,
    config = defaultConfig,
): {
    node: Node;
    raw: string;
    pos: (loc: number) => { line: number; char: number };
} => {
    const lines = readLines(text, config);
    return {
        node: {
            type: 'list',
            kind: '\n',
            children: lines.nodes,
            loc: 0,
            end: text.length,
            separators: lines.separators,
        },
        pos: lines.pos,
        raw: text,
    };
};

const addToWrapper = (wrapper: { child?: Node }, sep: ListKind, next: Node, levels: ListKind[]) => {
    const level = levels.indexOf(sep);
    if (
        !wrapper.child ||
        wrapper.child.type !== 'list' ||
        wrapper.child.kind === '"' ||
        levels.indexOf(wrapper.child.kind) > level
    ) {
        wrapper.child = wrapper.child
            ? {
                  type: 'list',
                  kind: sep,
                  children: [wrapper.child, next],
                  loc: wrapper.child.loc,
              }
            : next; // ???
        return;
    }
    let parent = wrapper.child;
    while (parent.type === 'list') {
        if (parent.kind === sep) {
            parent.children.push(next);
            return;
        }
        if (!parent.children.length) {
            parent.children.push({
                type: 'list',
                kind: sep,
                children: [next],
                loc: next.loc,
            });
            return;
        }
        const lastChild = parent.children[parent.children.length - 1];
        if (
            lastChild.type !== 'list' ||
            lastChild.kind === '"' ||
            levels.indexOf(lastChild.kind) > level
        ) {
            parent.children[parent.children.length - 1] = {
                type: 'list',
                kind: sep,
                children: [lastChild, next],
                loc: lastChild.loc,
            };
            return;
        }
        parent = lastChild;
    }
    throw new Error(`Logic error; this should be unreachable.`);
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
    config.multiComment?.source === multiCommentrx.source &&
    config.multiComment.flags === multiCommentrx.flags;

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

const readId = (i: number, text: string, config: Config): void | { i: number; node: Node } => {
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
                    (defaultBlockComment(config) && text.startsWith('/*', at)))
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

const read_ = (
    i: number,
    text: string,
    config: Config,
    state?: ReaderState,
    previous?: Node,
    depth = 0,
): void | { i: number; node: Node } => {
    if (!state && depth > 128)
        throw new LexError(
            i,
            'structural reading stopped at its depth limit',
            text.length,
            'limit',
        );
    const idop = readId(i, text, config);
    const angle = angleOpener(i, config, idop?.node, previous);
    if (idop && !angle) return idop;

    switch (text[i]) {
        case '"':
            if (!config.quotes.includes('"')) return;
            return readString(i, text, config, state, depth);
        case "'":
            if (!config.quotes.includes("'")) return;
            return readChar(i, text, config);
        case '<':
        case '(':
        case '[':
        case '{': {
            if (text[i] === '<' && !angle) return;
            const paired = text[i] !== '<' && text[i + 1] === ':';
            const result = paired
                ? readUntilCloser(
                      i + 2,
                      text,
                      config,
                      closer[(text[i] + ':') as '[:'],
                      i,
                      state,
                      undefined,
                      depth + 1,
                  )
                : readUntilCloser(
                      i + 1,
                      text,
                      config,
                      closer[text[i]],
                      i,
                      state,
                      undefined,
                      depth + 1,
                  );
            if (!result) throw new LexError(i, 'could not read what is inside ' + text[i]);
            return {
                i: result.i + (result.closed === false ? 0 : 1),
                node: {
                    type: 'wrapper',
                    kind: (text[i] + (paired ? ':' : '')) as WrapperKind,
                    child: result.node,
                    loc: i,
                    end: result.i + (result.closed === false ? 0 : 1),
                    ...(result.separators.length ? { separators: result.separators } : {}),
                },
            };
        }
    }
};

export const listLevels: ListKind[] = ['\n', ';', ',', ' ', ':', ''];

/**
 * Records, argument lists and interpolations, where a space binds tighter than a
 * colon so that `x: 2 + 3` is a field `x` with the spaced value `2 + 3`.
 */
const looseLevels: ListKind[] = ['\n', ';', ',', ':', ' ', ''];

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
    const { node, separators } = readUntilCloser(0, text, config, undefined, 0, state, '\n');
    return {
        nodes: !node ? [] : node.type === 'list' && node.kind === '\n' ? node.children : [node],
        separators,
        errors: state.errors,
        recoveries: state.recoveries,
        complete: state.complete,
        pos: locLines(text.split('\n')),
    };
}

const readUntilCloser = (
    i: number,
    text: string,
    config: Config,
    expected?: string,
    opener = 0,
    state?: ReaderState,
    parentKind?: ListKind,
    depth = 0,
): {
    i: number;
    node?: Node;
    closed?: boolean;
    separators: SourceSeparator[];
} => {
    const separators: SourceSeparator[] = [];
    const node: { child?: Node } = {};
    const contextual = config.colonPrecedence !== 'tight';
    // A plain `{` is a record when its first field is `name: value`, and a block of
    // statements otherwise. Interpolations and `{:` wrappers stay loose.
    const braceBlock =
        expected !== undefined &&
        text[opener] === '{' &&
        text[opener + 1] !== ':' &&
        text[opener - 1] !== '$';
    // A colon is tighter than a space only on a statement line. A wrapper is not one,
    // unless what it holds starts after a newline (a block).
    let statementTight = !contextual || parentKind === '\n';
    let firstJoin = true;
    let previous: Node | undefined;
    const finish = (closed: boolean) => {
        if (node.child) closeLists(node.child);
        return { i, node: node.child, closed, separators };
    };
    if (expected) state?.stack.push(expected);
    try {
        let pendingLevel: ListKind = '';
        while (i < text.length) {
            if (expected && text.startsWith(expected, i)) {
                i += expected.length - 1;
                return finish(true);
            }
            const from = i;
            const levels = statementTight ? listLevels : looseLevels;
            let level = levels.indexOf(pendingLevel);
            try {
                if (
                    state &&
                    (++state.steps > state.options.maxSteps ||
                        state.stack.length > state.options.maxDepth ||
                        state.recoveries.length >= state.options.maxRepairs)
                ) {
                    state.complete = false;
                    throw new LexError(
                        i,
                        'structural reading stopped at its work limit',
                        text.length,
                        'limit',
                    );
                }
                pendingLevel = '';
                while (i < text.length) {
                    if (expected && text.startsWith(expected, i)) break;
                    const comment = readComment(i, text, config);
                    let separator = text[i];
                    let end = i + 1;
                    if (comment) {
                        config.onComment?.(comment.text, i, comment.multi);
                        // Comments separate atoms. Internal newlines are layout too.
                        separator = comment.text.includes('\n') ? '\n' : ' ';
                        end = comment.end;
                        if (expected === '\n' && !comment.multi && separator === '\n') {
                            i = end - 1;
                            return finish(true);
                        }
                    } else {
                        if (defaultBlockComment(config) && text.startsWith('/*', i))
                            throw new LexError(
                                i,
                                'this block comment is never closed',
                                text.length,
                                'suffix',
                            );
                        if (separator === '\r' || separator === '\t') {
                            if (separator === '\t') level = Math.min(level, levels.indexOf(' '));
                            i++;
                            continue;
                        }
                        if (!levels.includes(separator as ListKind)) break;
                        if (separator === ':') {
                            if (matchAt(config.aftercolon, text, i + 1)) break;
                            // A two-character closer belongs to a wrapper in every mode.
                            if (/^:[)\]}]/.test(text.slice(i, i + 2))) break;
                        }
                        if (separator === ':' || separator === ',' || separator === ';')
                            separators.push({ kind: separator, loc: i, end });
                    }
                    if (levels === listLevels && levels[level] === ':' && separator === ' ') {
                        // On a statement line, a colon binds across spaces.
                    } else if (
                        levels === listLevels &&
                        levels[level] === ' ' &&
                        separator === ':'
                    ) {
                        level = levels.indexOf(':');
                    } else if (
                        levels[level] !== ' ' &&
                        level < levels.length - 1 &&
                        separator === '\n'
                    ) {
                        // An explicit separator binds across a newline. A space does not, so
                        // trailing spaces on a line cannot change how the next line joins.
                    } else {
                        if (separator === ':' && level < levels.indexOf(':'))
                            throw new LexError(i, `a ':' cannot be here`);
                        level = Math.min(level, levels.indexOf(separator as ListKind));
                    }
                    i = end;
                }
                if (contextual && braceBlock && firstJoin && node.child) {
                    // The gap after the first token tells a record from a block.
                    firstJoin = false;
                    statementTight = levels[level] !== ':';
                }
                if (contextual) {
                    const join = levels[level];
                    if (join === '\n') statementTight = true;
                    else if (join === ',' || join === ';') statementTight = false;
                }
                if (i >= text.length) break;
                if (expected && text.startsWith(expected, i)) {
                    i += expected.length - 1;
                    return finish(true);
                }
                const found = /^:[)\]}]|^[)\]}]/.exec(text.slice(i, i + 2))?.[0];
                if (found) {
                    if (!state) throw unexpected(text, i + found.length - 1, expected, opener);
                    if (state.stack.slice(0, -1).includes(found) && expected) {
                        missing(state, text, opener, expected, i);
                        return finish(false);
                    }
                    const error = unexpected(text, i + (found.length - 1), expected, opener);
                    skipped(state, error, i, i + found.length);
                    if (expected) state.damagedOpeners.set(opener, state.errors.length - 1);
                    i += found.length;
                    pendingLevel = levels[level];
                    continue;
                }
                const next = read_(i, text, config, state, previous, depth);
                if (!next) throw unexpected(text, i, expected, opener);
                addToWrapper(node, levels[level], next.node, levels);
                previous = next.node;
                i = next.i;
            } catch (error) {
                if (!state || !(error instanceof LexError)) throw error;
                // Unclosed literals/comments have no trustworthy restart boundary.
                if (text.slice(from, error.loc).includes('\n')) level = 0;
                const suffix =
                    error.recovery === 'suffix' || error.recovery === 'limit' || !state.complete;
                let end = suffix ? text.length : i + (text.codePointAt(i)! > 0xffff ? 2 : 1);
                if (text[i] === "'" && !suffix) {
                    end = i + 1;
                    while (end < text.length && !'\n\r,;()[]{}'.includes(text[end])) {
                        if (text[end++] === "'") break;
                    }
                }
                end = Math.min(text.length, Math.max(from + 1, error.end, end));
                if (suffix) state.complete = false;
                skipped(state, error, error.loc, end);
                // Retain suffix evidence even when no normal source node could be read.
                if (suffix) {
                    state.complete = false;
                    addToWrapper(
                        node,
                        levels[level],
                        {
                            type: 'id',
                            text: text.slice(error.loc, end),
                            loc: error.loc,
                            end,
                        },
                        levels,
                    );
                }
                pendingLevel = levels[level];
                i = end;
            }
        }
        if (expected && expected !== '\n') {
            if (!state) throw unclosed(text, opener, expected);
            missing(state, text, opener, expected, i);
        }
        return finish(false);
    } finally {
        if (expected) state?.stack.pop();
    }
};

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
const readChar = (loc: number, text: string, config = defaultConfig): { i: number; node: Node } => {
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

const readString = (
    i: number,
    text: string,
    config: Config,
    state?: ReaderState,
    depth = 0,
): { i: number; node: Node } => {
    const nodes: Node[] = [];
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
            let li = i + 2;
            const result = readUntilCloser(
                li,
                text,
                config,
                '}',
                i + 1,
                state,
                undefined,
                depth + 1,
            );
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

// <> might be context-sensitive tbh.
// < at the start of something makes a list
// if ': ' exists inside a {[( list, then it wraps higher than a ' '
// if it's within a ' ', then it's lower.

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
        if (defaultBlockComment(config) && text.startsWith('/*', i)) {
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
