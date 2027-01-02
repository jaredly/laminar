// What is wrong with an item that the grammar does not match.
//
// The lexer has already read the source as sequences of atoms, so a mistake can be narrowed
// down to one part of it before it is explained: the part that no rule would take, though it
// took everything else around it. The explanation then looks at what that part is shaped like.
//
// A part is a bounded range of one source sequence, or a fixed list of the source, read
// under the layout of the rule that was traced. It is split where the layout splits it, by
// comparing the classes of the gaps inside it; no grouped tree of the source is ever built.
// What the grammar made of each part comes from the trace's evidence, asked by range.
import type { CompiledLayout } from '@/parser-generator/layout.ts';
import {
    LayoutSession,
    atomAt,
    isItems,
    nodeSpan,
    rangeSpan,
    sequenceRange,
    type SequenceRange,
} from '@/parser-generator/layout-cursor.ts';
import type { PatternKind } from '@/parser-generator/layout.ts';
import { adaptInput } from '@/parser-generator/legacy-input.ts';
import type { Node } from '@/parser-generator/lexer.ts';
import {
    MatchLimit,
    type Failure,
    type Trace,
    type MatchLimits,
} from '@/parser-generator/grammar-lexer.ts';
import type { MatchInput } from '@/parser-generator/layout-cursor.ts';
import type { Diagnostic, Span } from '../diagnostics.ts';
import { grammar } from './laminar-parser.ts';

/**
 * A piece of the source: a range of atoms of one sequence (a single atom is a range of one),
 * a fixed `,`/`;` list with at least two entries, or the text of a string. A one-entry fixed
 * list is its entry, and an empty one is nothing, as under every layout.
 */
export type Part = SequenceRange | Extract<Node, { type: 'list' | 'id' }>;

/** Reading parts under one layout; the session holds boundary structure only. */
class Source {
    constructor(
        readonly layout: CompiledLayout,
        charge?: (units: number) => void,
        private readonly session = new LayoutSession(charge),
    ) {}
    /** The part a node of the source is, if it is anything: empty and one-entry lists collapse. */
    part(node: Node): Part | undefined {
        if (node.type === 'sequence') return this.range(sequenceRange(node));
        if (node.type === 'id') return node;
        if (node.type !== 'list' || node.kind === '"') return undefined;
        const entries = node.children.flatMap((child) => this.part(child) ?? []);
        if (entries.length === 0) return undefined;
        return entries.length === 1 ? entries[0] : node;
    }
    /**
     * A range as a part. A fixed list written among the atoms of a sequence is that list, which
     * collapses to its entry (or to nothing) like any other.
     */
    range(range: SequenceRange): Part {
        const atom = this.single(range);
        if (atom?.type === 'list' && atom.kind !== '"') return this.part(atom) ?? range;
        return range;
    }
    /** What a matcher input is as a part. */
    root(input: MatchInput): Part {
        if (isItems(input)) throw new TypeError('a repeated window of entries has no source part');
        if ('owner' in input) return this.range(input);
        const part = this.part(input);
        if (!part) throw new TypeError('there is no source here to explain');
        return part;
    }
    /** The one token, wrapper or string a part is, when it is no more than that. */
    single(part: Part): Node | undefined {
        if (!('owner' in part)) return part.type === 'id' ? part : undefined;
        return part.boundary === undefined && part.end - part.start === 1
            ? atomAt(part.owner, part.start)
            : undefined;
    }
    /** The text of an identifier or operator that a part is. */
    text(part: Part | undefined): string | undefined {
        const one = part && this.single(part);
        return one && (one.type === 'id' || one.type === 'op') ? one.text : undefined;
    }
    /** Whether a part is exactly a wrapper of this kind. */
    isWrapper(part: Part | undefined, kind: string): boolean {
        const one = part && this.single(part);
        return one?.type === 'wrapper' && one.kind === kind;
    }
    /** The kind of list a part is written as, under the layout; `"` for a string. */
    kind(part: Part): PatternKind | undefined {
        if (!('owner' in part)) return part.type === 'list' ? part.kind : undefined;
        const atom = this.single(part);
        if (atom) return atom.type === 'list' && atom.kind === '"' ? '"' : undefined;
        return this.session.partition(part, this.layout).kind;
    }
    /** Whether a part has several parts of its own, split by the layout (or a fixed list). */
    isGroup(part: Part): boolean {
        const kind = this.kind(part);
        return kind !== undefined && kind !== '"';
    }
    /** What is directly inside a part. */
    inside(part: Part): Part[] {
        if (!('owner' in part))
            return part.type === 'list'
                ? part.children.flatMap((child) => this.part(child) ?? [])
                : [];
        const atom = this.single(part);
        if (!atom) {
            const split = this.session.partition(part, this.layout);
            return Array.from({ length: split.count }, (_, i) => this.range(split.child(i)));
        }
        if (atom.type === 'wrapper') {
            const child = atom.child && this.part(atom.child);
            return child ? [child] : [];
        }
        if (atom.type === 'list' && atom.kind === '"')
            return atom.children.flatMap((child) => this.part(child) ?? []);
        return [];
    }
    /** The parts a part is made of when it is written with spaces between them. */
    words(part: Part): Part[] {
        return this.kind(part) === ' ' ? this.inside(part) : [part];
    }
    /** The token a part starts with. */
    firstToken(part: Part): Node {
        if (!('owner' in part)) {
            if (part.type === 'id') return part;
            return this.firstToken(this.inside(part)[0]!);
        }
        return atomAt(part.owner, part.start);
    }
    /** The word a part starts with, however tightly the first thing in it binds. */
    firstWord(part: Part | undefined): string | undefined {
        const token = part && this.firstToken(part);
        return token && (token.type === 'id' || token.type === 'op') ? token.text : undefined;
    }
    /** The first operator written `op` anywhere in a part. */
    operator(part: Part, op: string): Node | undefined {
        const one = this.single(part);
        if (one?.type === 'op' && one.text === op) return one;
        for (const child of this.inside(part)) {
            const found = this.operator(child, op);
            if (found) return found;
        }
        return undefined;
    }
    /** The source a part covers; a part made up of no more than one token spans that token. */
    span(part: Part | Node): Span {
        if ('owner' in part) {
            const { loc, end } = rangeSpan(part);
            return { start: loc, end: end > loc ? end : loc + 1 };
        }
        // A fixed list covers its entries, not the punctuation around them.
        if (part.type === 'list' && part.kind !== '"') {
            const entries = this.inside(part);
            if (entries.length)
                return { start: this.span(entries[0]).start, end: this.span(entries.at(-1)!).end };
        }
        const { loc, end } = nodeSpan(part);
        return { start: loc, end: end > loc ? end : loc + 1 };
    }
    /** What is written at `at`, which is somewhere in `part`. */
    written(part: Part, at: Span): string {
        const one = this.single(part);
        if (one && one.loc === at.start && (one.type === 'id' || one.type === 'op'))
            return one.text;
        for (const child of this.inside(part)) {
            const found = this.written(child, at);
            if (found) return found;
        }
        return '';
    }
}

const same = (a: Part, b: Part): boolean =>
    'owner' in a
        ? 'owner' in b &&
          a.owner === b.owner &&
          a.start === b.start &&
          a.end === b.end &&
          a.boundary === b.boundary
        : a === b;

/** The parts from `root` down to the smallest one at fault, taking the first in the source. */
function culpritPath(root: Part, trace: Trace, v: Source): Part[] {
    const { evidence, layout } = trace;
    // A part with the right shape is wrong all the same if an action refused what it held.
    const right = (part: Part) =>
        evidence.matched(part, layout) ||
        (evidence.shaped(part, layout) && !evidence.rejected(part, layout));
    const within = (part: Part): Part[] | undefined => {
        for (const child of v.inside(part)) {
            // Whatever a rule took is right, as far as the grammar can say.
            if (v.inside(child).length === 0 || right(child)) continue;
            const found = within(child);
            if (found) return [part, ...found];
            if (evidence.refused(child, layout)) return [part, child];
        }
        return undefined;
    };
    return within(root) ?? [root];
}

type Explanation = { message: string; at: Span; label?: string; help?: string[] };

/** Words from other languages, and what to write here instead. */
const foreign: Record<string, string> = {
    var: 'write `let name = value`, or `let mut name = value` to change it later',
    function: 'write `fn name(a, b) { ... }`',
    func: 'write `fn name(a, b) { ... }`',
    def: 'write `fn name(a, b) { ... }`',
    return: 'leave out `return`: a block has the value of its last expression',
    pub: 'every member is public, so leave out `pub`',
    while: 'write a function that calls itself, or `for x in source { ... }` to go over a collection',
};

const forHelp = 'write `for x in source { ... }`, or `for ~x in ~source { ... }` to borrow';
const noForBlock = (at: Span): Explanation => ({
    message: '`for` needs a `{...}` block after its source',
    at,
    help: [forHelp],
});
/** Whether the part at fault is in the header of a `for`, and whether that has a block after it. */
function inForHeader(path: Part[], v: Source): 'no block' | 'header' | undefined {
    // The `for k` of a keyed header is no header by itself: the list around it is.
    const keyed = (p: Part) => v.kind(p) === ',' && v.firstWord(p) === 'for';
    const at = path.findLastIndex(
        (p, i) =>
            i < path.length - 1 &&
            (keyed(p) || (v.text(v.words(p)[0]) === 'for' && !(i > 0 && keyed(path[i - 1]!)))),
    );
    if (at < 0) return undefined;
    const header = keyed(path[at]!) ? v.inside(path[at]!).at(-1)! : path[at]!;
    const last = v.words(header).at(-1);
    if (!v.isWrapper(last, '{')) return 'no block';
    return same(last!, path[at + 1]!) ? undefined : 'header';
}

/** Whether `path[i + 1]` is a block of arms in `path[i]`; undefined if it is no block at all. */
function holdsArms(path: Part[], i: number, v: Source): boolean | undefined {
    const parts = v.words(path[i]!);
    // The arms are a block that follows the word, and perhaps the value matched.
    const block = path[i + 1]!;
    if (!v.isWrapper(block, '{')) return undefined;
    const at = parts.findIndex((p) => same(p, block));
    return parts
        .slice(0, Math.max(at, 0))
        .some((p) => ['match', 'catch'].includes(v.text(p) ?? ''));
}

/** Whether the parts around the one at fault make it an arm of a `match` or a `catch`. */
function isArm(path: Part[], v: Source): boolean {
    for (let i = path.length - 2; i >= 0; i--) {
        const arms = holdsArms(path, i, v);
        if (arms !== undefined) return arms;
    }
    return false;
}

/** What is wrong with the patterns of an arm that the part at fault is in, if it is a `|`. */
function armAlternatives(path: Part[], v: Source): Explanation | undefined {
    for (let i = path.length - 2; i >= 0; i--) {
        if (!holdsArms(path, i, v)) continue;
        const contents = path[i + 2];
        // Several arms are a list around the one at fault.
        const listed = contents && ['\n', ';'].includes(v.kind(contents) ?? '');
        const arm = listed ? path[i + 3] : contents;
        const found = arm && alternativesOf(arm, v);
        if (found) return found;
    }
    return undefined;
}

const nestedBar = '`|` only goes between the whole patterns of a `match` or `catch` arm';

/** What is wrong with how `arm` lists its patterns, if it lists several or tries to. */
function alternativesOf(arm: Part, v: Source): Explanation | undefined {
    const all = v.words(arm),
        arrow = all.findIndex((p) => v.text(p) === '->'),
        words = arrow < 0 ? all : all.slice(0, arrow);
    const isBar = (part: Part | undefined) => v.text(part) === '|';
    const example = 'write the patterns on one line, as in `A(x) | B(x) -> body`';
    const several = words.some(isBar);
    for (const [i, part] of words.entries()) {
        // With no `->`, this may be the operator of a body.
        if (arrow >= 0 && v.text(part) === '||')
            return {
                message: 'the patterns of an arm are separated by a single `|`',
                at: v.span(part),
                label: 'write `|`',
            };
        if (isBar(part)) {
            const before = words[i - 1],
                after = words[i + 1];
            const missing =
                !before || v.text(before) === 'mut'
                    ? 'before'
                    : !after || isBar(after)
                      ? 'after'
                      : undefined;
            if (missing)
                return {
                    message: `a pattern is missing ${missing} this \`|\``,
                    at: v.span(part),
                    help: [example],
                };
            continue;
        }
        if (several && v.firstWord(part) === '...')
            return {
                message: '`...` cannot be one of several patterns of an arm',
                at: v.span(part),
                help: ['give `...rest` an arm of its own, after the others'],
            };
        if (several && i > 0 && v.text(part) === 'mut')
            return {
                message: '`mut` goes before the first pattern of an arm',
                at: v.span(part),
                help: ['write `mut A(x) | B(x) -> body`; it applies to every pattern of the arm'],
            };
        const nested = v.operator(part, '|');
        if (!nested) continue;
        if (v.kind(part) === '' && v.inside(part).some(isBar))
            return {
                message: 'the `|` between two patterns has a space on each side',
                at: v.span(nested),
                help: ['write `A(x) | B(x) -> body`'],
            };
        return {
            message: nestedBar,
            at: v.span(nested),
            help: ['write each pattern out, as in `Some(A(x)) | Some(B(x)) -> body`'],
        };
    }
    // `A | B body`, or nothing after the patterns at all.
    if (!several || arrow >= 0) return undefined;
    const extra = words.find((part, i) => i > 1 && !isBar(part) && !isBar(words[i - 1]));
    const end = v.span(words.at(-1)!).end;
    return {
        message: 'expected `->` after the patterns of this arm',
        at: extra ? v.span(extra) : { start: end, end: end + 1 },
        label: 'expected `->`',
    };
}

/** The words that an item may start with, where an expression does not. */
const itemWords = ['fn', 'const', 'impl', 'type', 'test', 'rejects'];

/**
 * Whether the part at fault is an item of an `impl` or of a `rejects` block: either the whole
 * of what is in its braces, or one of what is separated there. Returns the keyword of the
 * block, with the separator.
 */
function itemOfBlock(
    path: Part[],
    v: Source,
): { of: 'impl' | 'rejects'; separator?: string } | undefined {
    let at = path.length - 2;
    const list = path[at];
    const kind = list && v.kind(list);
    const separator = kind && ['\n', ';', ','].includes(kind) ? kind : undefined;
    if (separator !== undefined) at--;
    const block = path[at],
        item = path[at - 1];
    if (!v.isWrapper(block, '{') || !item) return undefined;
    const keyword = v.text(v.words(item)[0]);
    return keyword === 'impl' || keyword === 'rejects' ? { of: keyword, separator } : undefined;
}

/** An `impl` whose name or block is not as it has to be. */
function implHeader(parts: Part[], v: Source): Explanation | undefined {
    const [keyword, name, block, extra] = parts;
    // Anything else that starts with this word is an expression, which may use it as a name.
    if (v.text(keyword) !== 'impl' || !name || v.single(name)?.type === 'op') return undefined;
    if (v.single(name)?.type === 'id' && v.isWrapper(block, '{') && !extra) return undefined;
    // `S(a)` is lexed as the name with its parentheses right after it.
    const [first, parameters] = v.kind(name) === '' ? v.inside(name) : [];
    if (v.text(first) && v.isWrapper(parameters, '('))
        return {
            message: 'an `impl` names its type without parameters',
            at: v.span(name),
            help: [`write \`impl ${v.text(first)}\`, and name the parameters in each signature`],
        };
    return {
        message: 'an `impl` is the name of one type, followed by its members in `{ }`',
        at: v.span(name),
        help: ['write `impl Name { ... }`'],
    };
}

/** A `;` between two items, which are separated by line breaks alone. */
function semicolon(part: Part, v: Source): Explanation | undefined {
    if (v.kind(part) !== ';') return undefined;
    const entries = v.inside(part);
    if (!entries.some((c) => itemWords.includes(v.firstWord(c) ?? ''))) return undefined;
    const after = v.span(entries[0]!).end;
    return {
        message: 'items go on lines of their own, with no `;`',
        at: { start: after, end: after + 1 },
        help: ['leave out the `;`, and start the next item on a new line'],
    };
}

/** The type of a constant written beside its name, which a signature is for. */
function typedConstant(path: Part[], v: Source): Explanation | undefined {
    const part = path.at(-1)!;
    // `name: Type` is what is at fault, or the whole item is, with its `::`.
    const parent = path.at(-2),
        around = parent && v.words(parent);
    const words = v.words(part);
    const beside =
        v.kind(part) === ':' && v.text(around?.[0]) === 'const'
            ? around![1] && same(around![1], part)
                ? part
                : undefined
            : v.text(words[0]) === 'const' && v.text(words[2]) === '::'
              ? words[1]
              : undefined;
    if (!beside) return undefined;
    return {
        message: 'the type of a constant is written as a signature on the line before',
        at: v.span(beside),
        help: ['write `name :: Type`, then `const name = value` on the next line'],
    };
}

/** What is wrong with a part that is written as an item of the file or of a block. */
function item(path: Part[], v: Source): Explanation | undefined {
    const part = path.at(-1)!,
        parts = v.words(part),
        keyword = v.text(parts[0]),
        around = itemOfBlock(path, v);
    if (path.length > 1 && !around) return undefined;
    const joined = semicolon(part, v);
    if (joined) return joined;
    if (around?.of === 'impl' && around.separator === ',')
        return {
            message: 'the members of an `impl` go on lines of their own, with no `,`',
            at: v.span(v.firstToken(part)),
            help: ['leave out the `,` between them'],
        };
    if (v.kind(part) !== ' ') return undefined;
    if ((keyword === 'test' || keyword === 'rejects') && around)
        return {
            message: `\`${keyword}\` only works at the top of a file`,
            at: v.span(parts[0]!),
            help: [`move the \`${keyword}\` block out of the \`${around.of}\``],
        };
    if (keyword === 'let' && around?.of === 'impl' && !binding(parts, keyword, v))
        return {
            message: 'an `impl` cannot hold a `let`',
            at: v.span(parts[0]!),
            help: ['for a value that belongs to the type, write `const name = value`'],
        };
    return keyword === 'impl' ? implHeader(parts, v) : undefined;
}

/** A `let` or an `inject` that lacks one of its pieces. */
function binding(parts: Part[], keyword: string, v: Source): Explanation | undefined {
    const start = v.text(parts[1]) === 'mut' ? 2 : 1,
        equals = parts.findIndex((p) => v.text(p) === '=');
    const named = keyword === 'let' ? 'pattern' : 'name';
    const first = parts[start];
    if (!first || equals === start) {
        const at = first ?? parts.at(-1)!;
        return {
            message: `expected a ${named} after \`${v.text(parts[start - 1])}\``,
            at: v.span(at),
        };
    }
    if (equals < 0) {
        const next = parts[start + 1];
        const after = v.span(first).end;
        return {
            message: `expected \`=\` after the ${named} of this \`${keyword}\``,
            at: next ? v.span(next) : { start: after, end: after + 1 },
            label: 'expected `=`',
        };
    }
    if (equals === parts.length - 1)
        return { message: 'expected a value after `=`', at: v.span(parts[equals]!) };
    return undefined;
}

/** The fault to explain: an unknown operator says the most, then whatever is furthest in. */
function chooseFault(faults: Failure[], part: Part, v: Source): Failure | undefined {
    const { start, end } = v.span(part);
    const within = faults.filter((f) => f.loc >= start && f.loc < end);
    return (
        within.find((f) => f.reason.endsWith('is not an operator')) ??
        within.reduce<Failure | undefined>((a, b) => (!a || b.loc > a.loc ? b : a), undefined)
    );
}

/** What a part was meant to be, going by the rules that were tried on it. */
function intended(rules: ReadonlySet<string> | undefined): string {
    const tried = (...names: string[]) => names.some((n) => rules?.has(n));
    if (tried('TopItem')) return 'top-level item';
    if (tried('LinearCase', 'LensCase')) return '`match` arm';
    if (tried('Linear', 'Term', 'Lens')) return 'expression';
    if (tried('Pat', 'FnArg', 'PatField')) return 'pattern';
    if (tried('Type', 'TypeField', 'UnionPart', 'NeedsItem')) return 'type';
    return 'piece of syntax';
}

function explain(path: Part[], trace: Trace, v: Source): Explanation {
    const part = path.at(-1)!,
        parts = v.words(part),
        head = v.firstWord(part),
        isItem = path.length === 1,
        fault = chooseFault(trace.faults, part, v);

    const imported = path.find((node) => v.firstWord(node) === 'import');
    if (imported)
        return {
            message:
                path.indexOf(imported) > 0
                    ? '`import` only works at file top level, before other items'
                    : 'expected an import path, with an optional alias and exposing list',
            at: v.span(v.firstToken(imported)),
            help: [
                'write `import collections/Stack as S exposing [push, empty]` at the start of the file; paths are unquoted and the exposing list uses brackets',
            ],
        };

    const misplaced = typedConstant(path, v) ?? item(path, v);
    if (misplaced) return misplaced;

    if (head && Object.hasOwn(foreign, head) && v.isGroup(part))
        return {
            message: `Laminar has no \`${head}\``,
            at: v.span(v.firstToken(part)),
            help: [foreign[head]!],
        };

    const joined = v.inside(part).find((p) => /^\.\.[-!~#]$/.test(v.text(p) ?? ''));
    if (joined)
        return {
            message: `\`${v.text(joined)}\` reads as one operator`,
            at: v.span(joined),
            help: [`put a space after \`..\`, as in \`0.. ${v.text(joined)!.slice(2)}n\``],
        };

    const fat = v.operator(part, '=>');
    if (fat && isArm(path, v))
        return {
            message: 'a `match` arm uses `->`',
            at: v.span(fat),
            label: 'write `->`',
        };
    const thin = v.operator(part, '->');
    if (thin && (v.operator(part, '::') || head === 'type'))
        return {
            message: 'function types use `=>`',
            at: v.span(thin),
            label: 'write `=>`',
        };

    if (head === 'let' || head === 'inject') {
        const missing = binding(parts, head, v);
        if (missing) return missing;
        if (isItem)
            return {
                message: `\`${head}\` only works inside a block`,
                at: v.span(parts[0]!),
                help: ['put it between the `{ }` of a function or a test'],
            };
    }
    if (head === 'const' && v.text(parts[0]) === 'const') {
        const missing = binding(parts, head, v);
        if (missing) return missing;
        // All of it is right, apart from where it is.
        if (!isItem && grammar.parseInput('FileItem', part).type === 'success')
            return {
                message: '`const` only works at the top of a file or in an `impl`',
                at: v.span(parts[0]!),
                help: ['in a block, write `let name = value`'],
            };
    }
    const alternatives = armAlternatives(path, v);
    if (alternatives) return alternatives;
    if (isArm(path, v) && !v.operator(part, '->'))
        return {
            message: 'expected `->` after the pattern of this arm',
            at: parts[1] ? v.span(parts[1]) : v.span(part),
            label: 'expected `->`',
        };
    if (head === 'for' && v.kind(part) === ',') {
        const [first] = v.inside(part);
        const key = v.words(first!);
        if (v.text(key[1]) === 'mut')
            return {
                message: 'the key of a `for` is shared, so it takes no `mut`',
                at: v.span(key[1]!),
                help: ['write `mut` on the element, as in `for key, mut x in source { ... }`'],
            };
    }
    if (head === 'for' && v.kind(part) === ',' && !fault) {
        const [, element, extra] = v.inside(part);
        if (extra)
            return {
                message: 'a `for` binds at most a key and an element',
                at: v.span(extra),
                help: [forHelp],
            };
        const words = v.words(element!);
        const at = v.text(words[0]) === 'mut' ? 1 : 0;
        if (v.text(words[at + 1]) !== 'in')
            return {
                message: 'a `for` names what it goes over after `in`',
                at: v.span(words[at + 1] ?? words[at]!),
                help: [forHelp],
            };
        if (!v.isWrapper(words.at(-1), '{')) return noForBlock(v.span(part));
    }
    // A header with the wrong pieces: an action refuses one whose pieces do not fit together.
    if (head === 'for' && v.text(parts[0]) === 'for' && !fault) {
        const at = v.text(parts[1]) === 'mut' ? 2 : 1;
        if (v.text(parts[at + 1]) !== 'in')
            return {
                message: 'a `for` names what it goes over after `in`',
                at: v.span(parts[at + 1] ?? parts[at] ?? parts[0]!),
                help: [forHelp],
            };
        if (!v.isWrapper(parts.at(-1), '{')) return noForBlock(v.span(part));
    }
    if (head === 'match' && !parts.some((p) => v.isWrapper(p, '{')))
        return {
            message: 'the arms of a `match` go in `{ }`',
            at: v.span(part),
            help: ['write `match value { pattern -> result }`'],
        };
    if (head === 'fn' && parts.length < 3)
        return {
            message: 'this `fn` is incomplete: it needs parameters and a body',
            at: v.span(part),
            help: ['write `fn name(a, b) { ... }`'],
        };
    if (head === 'type') {
        if (v.text(parts[1]) === 'opaque' && v.text(parts[2]) === 'linear')
            return {
                message: 'type modifiers are written in the order `linear opaque`',
                at: v.span(parts[2]!),
                help: ['write `type linear opaque Name = Backing`'],
            };
        const assign = v.operator(part, ':=');
        if (assign) {
            const written = parts
                .slice(1)
                .map((p) => v.firstWord(p))
                .find(
                    (word) =>
                        word !== undefined &&
                        /^[A-Za-z_]/.test(word) &&
                        !['linear', 'opaque', 'resource'].includes(word),
                );
            const name = written ?? 'X';
            return {
                message: `use \`type ${name} =\` for a nominal type or \`alias ${name} =\` for an alias`,
                at: v.span(assign),
                help: ['`:=` only updates a location; declare a type with `=`'],
            };
        }
        const body = parts.find((p) => v.isWrapper(p, '{'));
        // The cases written in braces after the name, with nothing between them.
        if (body && !parts.some((p) => v.text(p) === '='))
            return {
                message: 'a type is declared with `=` and what it wraps',
                at: v.span(body),
                help: ['write `type Name = [A, B(Int)]`, or `type Name = Int`'],
            };
        const block = parts.find((p) => v.isWrapper(p, '['));
        const lower =
            block &&
            v
                .inside(block)
                .flatMap((c) => {
                    const kind = v.kind(c);
                    return kind === '\n' || kind === ',' ? v.inside(c) : [c];
                })
                .find((c) => /^[a-z_]/.test(v.firstWord(c) ?? ''));
        if (lower)
            return {
                message: 'the name of a constructor starts with a capital letter',
                at: v.span(lower),
            };
    }

    if (fault) {
        const at = { start: fault.loc, end: fault.end ?? fault.loc + 1 };
        const operatorAt = () => `\`${v.written(part, at)}\``;
        // The body of an `impl` that opens with a `let` is read as statements, which then end
        // with no expression.
        if (
            fault.reason === 'a block must end with an expression' &&
            path.length === 2 &&
            v.firstWord(path[0]!) === 'impl'
        )
            return {
                message: 'an `impl` cannot hold a `let`',
                at,
                help: ['for a value that belongs to the type, write `const name = value`'],
            };
        if (fault.reason === '`=` is not an operator')
            return {
                message: '`=` is not an operator',
                at,
                help: ['to compare two values, write `==`'],
            };
        if (fault.reason === '`=>` is not an operator')
            return {
                message: '`=>` writes a function type, and is not an operator',
                at,
                help: ['to write a function, use `fn (x) body`'],
            };
        if (fault.reason === 'Expected an operator')
            return {
                message: 'expected `,` or an operator before this',
                at,
                label: 'nothing joins this to what is before it',
            };
        if (fault.reason === 'Expected an operand after an operator')
            return { message: `an operand is missing after ${operatorAt()}`, at };
        if (fault.reason === 'Expected an operand before an operator')
            return { message: `an operand is missing before ${operatorAt()}`, at };
        if (fault.reason === '`if` branches use braces, not `then`')
            return {
                message: '`if` branches use braces, not `then`',
                at,
                help: ['write `if condition { ... } else { ... }`'],
            };
        const help = fault.reason.startsWith('`if`')
            ? ['write each branch as a block: `if condition { ... } else { ... }`']
            : fault.reason.startsWith('`for`')
              ? [forHelp]
              : [];
        return { message: fault.reason, at, help };
    }

    const header = inForHeader(path, v);
    if (header === 'no block') return noForBlock(v.span(part));
    const meant = intended(trace.evidence.refused(part, trace.layout)),
        bar = meant === 'pattern' && v.operator(part, '|');
    if (bar) return { message: nestedBar, at: v.span(bar) };
    return {
        message: `this is not a complete ${meant}`,
        at: v.span(part),
        // `for (x in xs) { ... }`, as other languages write it.
        ...(header ? { help: [forHelp] } : {}),
    };
}

/** A source of parts under the layout the items are read with, charged to the given limits. */
function sourceFor(limits?: MatchLimits): Source {
    let left = limits?.maxSteps;
    const charge =
        left === undefined
            ? undefined
            : (units: number) => {
                  if ((left! -= units) < 0) throw new MatchLimit();
              };
    // The document's own structure (partitions, slices) is reused; the budget is this walk's.
    return new Source(
        grammar.layoutForRule('TopItem'),
        charge,
        limits?.session ? limits.session.forOperation(charge) : undefined,
    );
}

/** An item as the matcher reads it: a range of the source, or a grouped node adapted to one. */
type Item = MatchInput | Node;
const inputOfItem = (item: Item): MatchInput =>
    'owner' in item || item.type === 'items' ? item : adaptInput(item);

/** What is wrong with `item`, a top-level part of the source that the grammar does not match. */
export function syntaxDiagnostic(item: Item, limits?: MatchLimits): Diagnostic {
    const v = sourceFor(limits);
    const root = v.root(inputOfItem(item));
    const trace = grammar.traceInput('TopItem', root, limits);
    const { message, at, label, help = [] } = explain(culpritPath(root, trace, v), trace, v);
    return {
        stage: 'parse',
        code: 'syntax',
        message,
        primary: { span: at, ...(label ? { label } : {}) },
        related: [],
        help,
    };
}

/** Diagnose explicitly separated arms only after the enclosing strict parse has failed. */
export function syntaxDiagnostics(item: Item, limit = 20, limits?: MatchLimits): Diagnostic[] {
    const v = sourceFor(limits);
    const root = v.root(inputOfItem(item));
    const found: Diagnostic[] = [];
    let steps = 0;
    const visit = (part: Part, parents: Part[]) => {
        if (++steps > 10_000) throw new MatchLimit();
        if (found.length >= limit + 1) return;
        const parts = v.words(part);
        for (let i = 0; i < parts.length; i++) {
            if (!['match', 'catch'].includes(v.text(parts[i]) ?? '')) continue;
            const block = parts.slice(i + 1).find((p) => v.isWrapper(p, '{'));
            const contents = block && v.inside(block)[0];
            if (!block || !contents) continue;
            const kind = v.kind(contents);
            const children = kind === '\n' || kind === ';' ? v.inside(contents) : [contents];
            for (const child of children) {
                if (found.length >= limit + 1) break;
                if (grammar.parseInput('LinearCase', child, limits).type === 'success') continue;
                const trace = grammar.traceInput('LinearCase', child, limits);
                const path = [...parents, part, block, ...culpritPath(child, trace, v)];
                const { message, at, label, help = [] } = explain(path, trace, v);
                found.push({
                    stage: 'parse',
                    code: 'syntax',
                    message,
                    primary: { span: at, label },
                    related: [],
                    help,
                });
            }
        }
        for (const child of v.inside(part)) visit(child, [...parents, part]);
    };
    visit(root, []);
    return found.length ? found : [syntaxDiagnostic(root, limits)];
}
