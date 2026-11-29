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

export const stringify = (node: Node): string => {
    if (node.type === 'wrapper') {
        let child = node.child ? stringify(node.child) : '';
        if (child.includes('\n') || child.length > 50) {
            child = '\n    ' + child.replace(/\n/g, '\n    ') + '\n';
        }
        return `${node.kind}${child}${closer[node.kind]}`;
    }
    if (node.type !== 'list') return node.text;
    const children = node.children.map((child) => stringify(child));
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
                            : '${' + stringify(child) + '}',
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
const lineCommentrx = /\s*\/\/[^\n]*\n/y;
const multiCommentrx = /\s*\/\*.+?\*\//sy;

type Config = {
    id: RegExp;
    op: RegExp;
    aftercolon: RegExp;
    quotes: string;
    lineComment?: RegExp;
    multiComment?: RegExp;
    onComment?: (text: string, loc: number, multi: boolean) => void;
};

export const defaultConfig: Config = {
    id: idrx,
    op: oprx,
    aftercolon: aftercolon,
    quotes: `"'`,
    lineComment: lineCommentrx,
    multiComment: multiCommentrx,
};

// Grammar actions contain JavaScript single-quoted strings, which are not Laminar Char literals.
export const grammarConfig: Config = { ...defaultConfig, id: /[0-9a-zA-Z_']+/y };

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
    const found = text[at]!;
    if (!')]}'.includes(found)) {
        const name = found === '`' ? 'a backtick' : `\`${found}\``;
        return new LexError(at, `${name} cannot be used here`);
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
    const result = readUntilCloser(0, text, config, '\n');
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
    const { node, i } = readUntilCloser(0, text, config);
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

const addToWrapper = (wrapper: { child?: Node }, sep: ListKind, next: Node) => {
    const level = listLevels.indexOf(sep);
    if (
        !wrapper.child ||
        wrapper.child.type !== 'list' ||
        wrapper.child.kind === '"' ||
        listLevels.indexOf(wrapper.child.kind) > level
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
            listLevels.indexOf(lastChild.kind) > level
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

const read_ = (i: number, text: string, config: Config): void | { i: number; node: Node } => {
    const idop = readId(i, text, config);
    if (idop) {
        return idop;
    }

    switch (text[i]) {
        case '"':
            return readString(i, text, config);
        case "'":
            return readChar(i, text);
        // case '<':
        case '(':
        case '[':
        case '{': {
            const result =
                text[i + 1] === ':'
                    ? readUntilCloser(i + 2, text, config, closer[(text[i] + ':') as '[:'], i)
                    : readUntilCloser(i + 1, text, config, closer[text[i]], i);
            if (!result) throw new LexError(i, 'could not read what is inside ' + text[i]);
            return {
                i: result.i + 1,
                node: {
                    type: 'wrapper',
                    kind: (text[i] + (text[i + 1] === ':' ? ':' : '')) as WrapperKind,
                    child: result.node,
                    loc: i,
                    end: result.i + 1,
                },
            };
        }
    }
};

export const listLevels: ListKind[] = ['\n', ';', ',', ' ', ':', ''];

const readUntilCloser = (
    i: number,
    text: string,
    config: Config,
    closer?: string,
    /** Where the delimiter that `closer` closes was written. */
    opener = 0,
): { i: number; node?: Node } => {
    let node: { child?: Node } = {};
    // let node: Wrapper = { type: 'wrapper', kind: wrapper, loc: i };
    while (i < text.length && text[i] !== closer) {
        if (closer?.length === 2 && text[i] === closer[0] && text[i + 1] === closer[1]) {
            i++;
            break;
        }
        let lc;
        [i, lc] = skipComments(i, text, config);
        if (i >= text.length || text[i] === closer) break;
        if (closer?.length === 2 && text[i] === closer[0] && text[i + 1] === closer[1]) {
            i++;
            break;
        }
        let level = listLevels.length - 1;
        if (lc) {
            level = listLevels.indexOf('\n');
        }
        while (listLevels.includes(text[i] as '')) {
            if (text[i] === ':') {
                config.aftercolon.lastIndex = i + 1;
                if (config.aftercolon.exec(text)) {
                    break; // allow : to be at the start of operators
                }
            }
            // between whitespace and colon, colon always wins
            if (level === listLevels.length - 2 && text[i] === ' ') {
                // ignore the whitespace if we have a colon already
            } else if (level === listLevels.indexOf(' ') && text[i] === ':') {
                level = listLevels.indexOf(':');
            } else if (level < listLevels.length - 1 && text[i] === '\n') {
                // ignore newline if we alreayd have another sep
            } else {
                if (text[i] === ':' && level < listLevels.indexOf(':')) {
                    throw new LexError(i, `a ':' cannot be here`);
                }
                level = Math.min(level, listLevels.indexOf(text[i] as ''));
            }
            i = skipComments(i + 1, text, config)[0];
        }
        if (i >= text.length || text[i] === closer) break;
        if (closer?.length === 2 && text[i] === closer[0] && text[i + 1] === closer[1]) {
            i++;
            break;
        }
        const next = read_(i, text, config);
        if (!next) throw unexpected(text, i, closer, opener);
        addToWrapper(node, listLevels[level], next.node);
        i = next.i;
    }
    if (closer && i >= text.length) throw unclosed(text, opener, closer);
    if (node.child) closeLists(node.child);
    return { i, node: node.child };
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

const readString = (i: number, text: string, config: Config): { i: number; node: Node } => {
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
            const result = readUntilCloser(li, text, config, '}', i + 1);
            if (!result) throw new LexError(i, `could not read this interpolation`, i + 2);
            if (!result.node)
                throw new LexError(i, `\`\${}\` must have something in it`, result.i + 1);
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
