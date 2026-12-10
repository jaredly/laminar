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
/** A node covers the source from `loc` up to `end`. Nodes that are made up have no `end`. */
export type Wrapper = { type: 'wrapper'; kind: WrapperKind; child?: Node; loc: Loc; end?: Loc };
export type Node =
    | { type: 'id'; text: string; loc: Loc; end?: Loc }
    | { type: 'op'; text: string; loc: Loc; end?: Loc }
    | Wrapper
    | { type: 'list'; kind: ListKind; children: Node[]; loc: Loc; end?: Loc };
export type Id = Node & { type: 'id' };
export type List = Node & { type: 'list' };
export type Op = Node & { type: 'op' };

export const dsl = {
    l: (kind: string, children: (Node | string)[]): Node =>
        kind.length === 2
            ? {
                  type: 'wrapper',
                  kind: kind[0] as WrapperKind,
                  loc: -1,
                  child: {
                      type: 'list',
                      kind: kind[1] as ListKind,
                      children: children.map((c) => (typeof c === 'string' ? dsl.i(c) : c)),
                      loc: -1,
                  },
              }
            : {
                  type: 'list',
                  kind: kind as ListKind,
                  children: children.map((c) => (typeof c === 'string' ? dsl.i(c) : c)),
                  loc: -1,
              },
    w: (kind: WrapperKind, child?: Node): Node => ({ type: 'wrapper', kind, child, loc: -1 }),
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

const fail = (msg: string) => {
    throw new Error(msg);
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
            return (
                '"' +
                node.children
                    .map((child, i) =>
                        i % 2 === 0
                            ? JSON.stringify(
                                  child.type === 'id' || child.type === 'op'
                                      ? child.text
                                      : JSON.stringify(child), // fail('string text not an id'),
                              ).slice(1, -1)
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
const lineCommentrx = /\s*\/\/[^\n]*(?:\n|$)/y;
const multiCommentrx = /\s*\/\*.*?\*\//sy;

export type Config = {
    id: RegExp;
    op: RegExp;
    aftercolon: RegExp;
    quotes: string;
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

export const read = (text: string, config = defaultConfig) => {
    const result = read_(0, text, config);
    if (!result) throw new LexError(0, `failed to lex`);
    if (result.i !== text.length)
        throw new LexError(result.i, `unexpected text after the end`, text.length);
    return result.node;
};

export const readLine = (text: string, config = defaultConfig): Node => {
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
): { nodes: Node[]; pos: (loc: number) => { line: number; char: number } } => {
    const pos = locLines(text.split('\n'));
    const { node, i } = readUntilCloser(0, text, config, undefined, 0, undefined, '\n');
    if (i !== text.length) throw new LexError(i, `unexpected text`);
    if (!node) throw new LexError(0, `there is nothing here to compile`, text.length);
    return {
        nodes: node.type === 'list' && node.kind === '\n' ? node.children : [node],
        pos,
    };
};

export const readFile = (
    text: string,
    config = defaultConfig,
): { node: Node; raw: string; pos: (loc: number) => { line: number; char: number } } => {
    const lines = readLines(text, config);
    return {
        node: { type: 'list', kind: '\n', children: lines.nodes, loc: 0 },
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
            parent.children.push({ type: 'list', kind: sep, children: [next], loc: next.loc });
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

/*

general approach:

if we're in a wrapped context,
keep reading until you find the pair.
Otherwise, there's a hierarchy to the levels.

export type ListKind = ' ' | ': ' | '' | '\n' | '"' | ',' | ';';



*/

const skipComments = (i: number, text: string, config: Config): [number, boolean] => {
    let lineComments = false;
    while (i < text.length) {
        if (config.lineComment) {
            config.lineComment.lastIndex = i;
            const lc = config.lineComment.exec(text);
            if (lc) {
                const first = lc[0].match(/^\s+/y)?.[0].length ?? 0;
                config.onComment?.(lc[0].slice(first), i + first, false);
                lineComments = true;
                i += lc[0].length;
                continue;
            }
        }
        if (config.multiComment) {
            config.multiComment.lastIndex = i;
            const lc = config.multiComment.exec(text);
            if (lc) {
                const first = lc[0].match(/^\s+/y)?.[0].length ?? 0;
                config.onComment?.(lc[0].slice(first), i + first, true);
                i += lc[0].length;
                continue;
            }
        }
        const at = i + (/^\s*/.exec(text.slice(i))?.[0].length ?? 0);
        if (config.multiComment === multiCommentrx && text.startsWith('/*', at))
            throw new LexError(at, 'this block comment is never closed', text.length);
        break;
    }
    return [i, lineComments];
};

const readId = (i: number, text: string, config: Config): void | { i: number; node: Node } => {
    config.id.lastIndex = i;
    const id = config.id.exec(text);
    if (id) {
        return {
            i: i + id[0].length,
            node: { type: 'id', text: id[0], loc: i, end: i + id[0].length },
        };
    }
    config.op.lastIndex = i;
    const op = config.op.exec(text);
    if (op) {
        return {
            i: i + op[0].length,
            node: { type: 'op', text: op[0], loc: i, end: i + op[0].length },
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
): void | { i: number; node: Node } => {
    const idop = readId(i, text, config);
    const angle = angleOpener(i, config, idop?.node, previous);
    if (idop && !angle) return idop;

    switch (text[i]) {
        case '"':
            return readString(i, text, config, state);
        case "'":
            return readChar(i, text);
        case '<':
        case '(':
        case '[':
        case '{': {
            if (text[i] === '<' && !angle) return;
            const paired = text[i] !== '<' && text[i + 1] === ':';
            const result = paired
                ? readUntilCloser(i + 2, text, config, closer[(text[i] + ':') as '[:'], i, state)
                : readUntilCloser(i + 1, text, config, closer[text[i]], i, state);
            if (!result) throw new LexError(i, 'could not read what is inside ' + text[i]);
            return {
                i: result.i + (result.closed === false ? 0 : 1),
                node: {
                    type: 'wrapper',
                    kind: (text[i] + (paired ? ':' : '')) as WrapperKind,
                    child: result.node,
                    loc: i,
                    end: result.i + (result.closed === false ? 0 : 1),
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
    | { kind: 'skipped'; span: { start: number; end: number }; diagnosticId: number }
    | { kind: 'missing'; expected: string; at: number; opener: number; diagnosticId: number };
export type ReaderOptions = { maxDepth?: number; maxSteps?: number; maxRepairs?: number };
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
    state.recoveries.push({ kind: 'skipped', span: { start, end }, diagnosticId });
    if (!state.complete) state.suffixDiagnosticId ??= diagnosticId;
}
function missing(state: ReaderState, text: string, opener: number, expected: string, at: number) {
    const error = new LexError(
        at,
        `expected \`${expected}\` to close \`${text.slice(opener, opener + expected.length)}\``,
        at,
    );
    error.related.push({ loc: opener, end: opener + expected.length, label: 'opened here' });
    const diagnosticId =
        state.suffixDiagnosticId ??
        state.damagedOpeners.get(opener) ??
        state.errors.push(error) - 1;
    state.recoveries.push({ kind: 'missing', expected, at, opener, diagnosticId });
}

/** Read all trustworthy structure, without guessing boundaries inside strings or comments. */
export function readLinesTolerant(
    text: string,
    config = defaultConfig,
    options: ReaderOptions = {},
) {
    const state: ReaderState = {
        stack: [],
        errors: [],
        recoveries: [],
        complete: true,
        steps: 0,
        damagedOpeners: new Map(),
        options: { maxDepth: 128, maxSteps: 100_000, maxRepairs: 200, ...options },
    };
    const { node } = readUntilCloser(0, text, config, undefined, 0, state, '\n');
    return {
        nodes: !node ? [] : node.type === 'list' && node.kind === '\n' ? node.children : [node],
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
): { i: number; node?: Node; closed?: boolean } => {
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
        return { i, node: node.child, closed };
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
                    );
                }
                let lc;
                [i, lc] = skipComments(i, text, config);
                level = lc ? levels.indexOf('\n') : levels.indexOf(pendingLevel);
                pendingLevel = '';
                while (i < text.length) {
                    if (expected && text.startsWith(expected, i)) break;
                    if (text[i] === '\r' || text[i] === '\t') {
                        if (text[i] === '\t') level = Math.min(level, levels.indexOf(' '));
                        i++;
                        continue;
                    }
                    if (!levels.includes(text[i] as ListKind)) break;
                    if (text[i] === ':') {
                        config.aftercolon.lastIndex = i + 1;
                        if (config.aftercolon.exec(text)) break;
                        // A two-character closer belongs to a wrapper, never a separator.
                        if (state && /^:[)\]}]/.test(text.slice(i, i + 2))) break;
                    }
                    if (levels === listLevels && levels[level] === ':' && text[i] === ' ') {
                        // On a statement line, a colon binds across spaces.
                    } else if (levels === listLevels && levels[level] === ' ' && text[i] === ':') {
                        level = levels.indexOf(':');
                    } else if (
                        levels[level] !== ' ' &&
                        level < levels.length - 1 &&
                        text[i] === '\n'
                    ) {
                        // An explicit separator binds across a newline. A space does not, so
                        // trailing spaces on a line cannot change how the next line joins.
                    } else {
                        if (text[i] === ':' && level < levels.indexOf(':'))
                            throw new LexError(i, `a ':' cannot be here`);
                        level = Math.min(level, levels.indexOf(text[i] as ListKind));
                    }
                    i++;
                    // The default comment regexes can look across whitespace. Re-running
                    // them for each space would make a whitespace-only suffix quadratic.
                    if (
                        !/\s/.test(text[i] ?? '') ||
                        config.lineComment !== lineCommentrx ||
                        config.multiComment !== multiCommentrx
                    )
                        i = skipComments(i, text, config)[0];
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
                if (state && found) {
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
                const next = read_(i, text, config, state, previous);
                if (!next) throw unexpected(text, i, expected, opener);
                addToWrapper(node, levels[level], next.node, levels);
                previous = next.node;
                i = next.i;
            } catch (error) {
                if (!state || !(error instanceof LexError)) throw error;
                // Unclosed literals/comments have no trustworthy restart boundary.
                if (text.slice(from, error.loc).includes('\n')) level = 0;
                const suffix = error.message.includes('never closed') || !state.complete;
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
        if (expected) {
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
    t: '\t',
    r: '\r',
    // ESC, for terminal control sequences such as "\e[2J".
    e: '\x1b',
};

/** The one character a literal holds: `raw` is the whole literal, quotes included. */
export const decodeChar = (raw: string): string => {
    const body = raw.slice(1, -1);
    return body.startsWith('\\') ? (escapes[body.slice(1)] ?? body.slice(1)) : body;
};

/** A `Char` literal is an id spelled as written, so that it prints back unchanged. */
const readChar = (loc: number, text: string): { i: number; node: Node } => {
    let i = loc + 1;
    if (text[i] === '\\') i++;
    else if (text[i] === "'")
        throw new LexError(loc, "a character literal cannot be empty: ''", loc + 2);
    const point = text.codePointAt(i);
    if (point === undefined) throw new LexError(loc, 'unterminated character literal');
    if (point >= 0xd800 && point <= 0xdfff)
        throw new LexError(loc, 'a character literal cannot hold half of a surrogate pair', i + 1);
    i += point > 0xffff ? 2 : 1;
    if (text[i] !== "'")
        throw new LexError(
            loc,
            'a character literal holds exactly one character; use "…" for more',
            i,
        );
    return { i: i + 1, node: { type: 'id', text: text.slice(loc, i + 1), loc, end: i + 1 } };
};

const readString = (
    i: number,
    text: string,
    config: Config,
    state?: ReaderState,
): { i: number; node: Node } => {
    const nodes: Node[] = [];
    const loc = i;
    i++;
    let head = '';
    let hi = i;
    while (i < text.length) {
        if (text[i] === '\\' && i < text.length - 1) {
            const next = text[i + 1];
            // TODO: support \012 octal
            // and \x12ab
            // and \u1234
            head += escapes[next] ?? next;
            i += 2;
            continue;
        }
        if (text[i] === '$' && text[i + 1] === '{') {
            nodes.push({ type: 'id', text: head, loc: hi, end: i });
            head = '';
            let li = i + 2;
            const result = readUntilCloser(li, text, config, '}', i + 1, state);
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
                    node: { type: 'list', kind: '"', children: nodes, loc, end: text.length },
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
    const error = new LexError(loc, 'this string is never closed');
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
                const width = text.codePointAt(i + 1)! > 0xffff ? 2 : 1;
                i = emit(i, Math.min(text.length, i + 1 + width), 'escape');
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
        let comment: RegExpExecArray | null = null;
        for (const rx of [config.lineComment, config.multiComment]) {
            if (!rx) continue;
            rx.lastIndex = i;
            comment = rx.exec(text);
            if (comment) break;
        }
        if (comment) {
            i = emit(i, i + comment[0].length, 'comment');
            continue;
        }
        if (config.multiComment === multiCommentrx && text.startsWith('/*', i)) {
            i = emit(i, text.length, 'comment');
            continue;
        }
        if (text[i] === '"') {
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
            config.aftercolon.lastIndex = i + 1;
            if (!config.aftercolon.exec(text)) {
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
        if (text[i] === "'") {
            let end: number;
            try {
                end = readChar(i, text).i;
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
