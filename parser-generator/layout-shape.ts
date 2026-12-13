// What an input looks like under a layout, shared by every consumer that reads source ranges
// directly: the grammar matcher (grammar-lexer.ts), action-free highlighting (highlight.ts) and
// item partitioning (src/parse.ts, fixtures). Splitting, aliases, singleton collapse and rule
// layouts come from `LayoutSession`; nothing here builds a grouping node or a projection frame.
import { canonicalKind, type CompiledLayout, type LayoutKind, type PatternKind } from './layout.ts';
import {
    atomAt,
    inputOf,
    itemsRange,
    nodeSpan,
    rangeSpan,
    sequenceRange,
    atomCount,
    bounded,
    type ItemsRange,
    type LayoutSession,
    type MatchInput,
    type Partition,
    type SequenceRange,
} from './layout-cursor.ts';
import type { Id, Node, Op } from './lexer.ts';

/** What reading an input needs: the layout in force and the document's boundary structure. */
export type ShapeContext = {
    layout: CompiledLayout;
    session: LayoutSession;
    /** Stable one-item and empty lists made up while matching, so that each is made up once. */
    views?: WeakMap<object, Map<string, ItemsRange>>;
};

/**
 * Where failures and results about one input are remembered: its owner, and a key for the
 * range or boundary within it. A caller adds the layout and whatever else it keys by.
 */
const boundaryKinds = [' ', ':', '', '\n', ',', ';', '"'];
export function identityOf(input: MatchInput): { owner: object; key: number | string } {
    if ('owner' in input) {
        const range = input.start * (atomCount(input.owner) + 1) + input.end;
        // A range with an explicit boundary is a different input from the bare range: its key is
        // negative, so both can be numbers.
        return {
            owner: input.owner,
            key:
                input.boundary === undefined
                    ? range
                    : -(1 + range * boundaryKinds.length + boundaryKinds.indexOf(input.boundary)),
        };
    }
    if (input.type === 'items')
        return { owner: input.children, key: `${input.kind}/${input.from}:${input.to}` };
    return { owner: input, key: 0 };
}

/**
 * The top-level items of complete input under the entry layout: the lines of a file (the
 * entries of a newline list) or the input itself. They are bounded ranges of the original
 * source, found by one partition of the whole; no tree of the file is built.
 */
export function itemsOf(ctx: ShapeContext, root: Node): MatchInput[] {
    const shape = shapeOf(ctx, inputOf(root));
    switch (shape.t) {
        case 'none':
            return [];
        case 'leaf':
        case 'wrapper':
            return [inputOf(shape.node)];
        case 'list': {
            if (shape.list.kind !== '\n') return [shape.list.input];
            const entries: MatchInput[] = [];
            for (let i = 0; i < shape.list.count; i++) entries.push(entryOf(shape.list, i));
            return entries;
        }
    }
}

/** A made-up list of `kind` over `children` that is the same object each time it is asked for. */
export const memoItems = (
    ctx: ShapeContext,
    owner: object,
    key: string,
    make: () => ItemsRange,
): ItemsRange => {
    ctx.views ??= new WeakMap();
    let known = ctx.views.get(owner);
    if (!known) ctx.views.set(owner, (known = new Map()));
    let found = known.get(key);
    if (!found) known.set(key, (found = make()));
    return found;
};

// ---------------------------------------------------------------------------------------------
// What an input looks like under the current layout. Nothing below builds a node for the
// grouping of a range: a list view is a partition (or a window of the owner's entries) read
// through the shared session.
// ---------------------------------------------------------------------------------------------

/** A list as seen under a layout: its kind and children, read in place. */
export type ListView = {
    readonly kind: PatternKind;
    readonly count: number;
    /** The input that is the list, after singleton fixed lists collapse onto their child. */
    readonly input: MatchInput;
    readonly part?: Partition;
    readonly children?: readonly (Node | SequenceRange)[];
    readonly from: number;
};
export type Shape =
    | { t: 'none' }
    | { t: 'leaf'; node: Id | Op }
    | { t: 'wrapper'; node: Extract<Node, { type: 'wrapper' }> }
    | { t: 'list'; list: ListView };

export const NONE: Shape = { t: 'none' };

export const shapeOf = (ctx: ShapeContext, input: MatchInput): Shape => {
    if ('owner' in input) {
        if (input.boundary === undefined) {
            const size = input.end - input.start;
            if (size === 0) return NONE;
            if (size === 1) return shapeOfNode(ctx, atomAt(input.owner, input.start));
        }
        const part = ctx.session.partition(input, ctx.layout);
        return { t: 'list', list: { kind: part.kind!, count: part.count, input, part, from: 0 } };
    }
    if (input.type === 'items')
        return {
            t: 'list',
            list: {
                kind: canonicalKind(ctx.layout, input.kind),
                count: input.to - input.from,
                input,
                children: input.children,
                from: input.from,
            },
        };
    return shapeOfNode(ctx, input);
};

export const shapeOfNode = (ctx: ShapeContext, node: Node): Shape => {
    switch (node.type) {
        case 'id':
        case 'op':
            return { t: 'leaf', node: node as Id | Op };
        case 'wrapper':
            return { t: 'wrapper', node };
        case 'sequence':
            return shapeOf(ctx, sequenceRange(node));
        case 'empty':
            return NONE;
        case 'list': {
            if (node.kind !== '"') {
                // An empty fixed list is no node; a singleton collapses onto its entry.
                if (node.children.length === 0) return NONE;
                if (node.children.length === 1) return shapeOf(ctx, inputOf(node.children[0]));
            }
            return {
                t: 'list',
                list: {
                    kind: canonicalKind(ctx.layout, node.kind),
                    count: node.children.length,
                    input: node,
                    children: node.children,
                    from: 0,
                },
            };
        }
    }
};

/** Entry `index` of a list view, as an input of its own. */
export const entryOf = (view: ListView, index: number): MatchInput =>
    view.part ? view.part.child(index) : inputOf(view.children![view.from + index]);

/**
 * Entries `from..to-1` as one input: consecutive source ranges merge into one range, and a
 * single entry is just itself. Entries of a fixed list or string become a window over them.
 */
export const entriesOf = (view: ListView, from: number, to: number): MatchInput => {
    if (view.part)
        return sequenceRange(view.part.range.owner, view.part.bound(from), view.part.bound(to));
    const children = view.children!;
    const first = children[view.from + from];
    // A fixed list that is an entry stays a one-item list: it is not a bare entry.
    if (to - from === 1 && !('owner' in first) && first.type === 'list' && first.kind !== '"')
        return itemsRange(view.kind, children, view.from + from, view.from + to);
    if (to - from === 1) return inputOf(first);
    return itemsRange(view.kind, children, view.from + from, view.from + to);
};
export const nodeSpanOf = (
    entry: Node | SequenceRange,
): { loc: number; end: number | undefined } =>
    'owner' in entry ? rangeSpan(entry) : nodeSpan(entry);

/** A single entry matched as a list of exactly one item of the kind a pattern asked for. */
export const aloneOf = (view: ListView, index: number, kind: PatternKind): MatchInput =>
    view.part
        ? bounded(view.part.child(index), kind)
        : itemsRange(kind, view.children!, view.from + index, view.from + index + 1);

/** Where an input starts: the cheap half of `spanOf`, which failures need on every attempt. */
export const nodeLoc = (node: Node): number =>
    node.type === 'sequence'
        ? nodeLoc(node.head)
        : node.type === 'list' && node.kind !== '"' && node.children.length
          ? nodeLoc(node.children[0])
          : node.loc;
export const locOf = (input: MatchInput): number => {
    if ('owner' in input)
        return input.start < input.end
            ? nodeLoc(atomAt(input.owner, input.start))
            : rangeSpan(input).loc;
    if (input.type === 'items')
        return input.from < input.to
            ? 'owner' in input.children[input.from]
                ? locOf(input.children[input.from] as SequenceRange)
                : nodeLoc(input.children[input.from] as Node)
            : input.loc;
    return input.type === 'empty' ? input.gap.loc : nodeLoc(input);
};

/** The span a matched input covers: of its atoms, never of the trivia around them. */
export const spanOf = (input: MatchInput): { loc: number; end: number | undefined } => {
    const span = spanOfRaw(input);
    return span.loc < 0 ? { loc: span.loc, end: undefined } : span;
};
export const spanOfRaw = (input: MatchInput): { loc: number; end: number } => {
    if ('owner' in input) return rangeSpan(input);
    if (input.type === 'items') {
        if (input.from < input.to)
            return {
                loc: nodeSpanOf(input.children[input.from]).loc,
                end: nodeSpanOf(input.children[input.to - 1]).end ?? -1,
            };
        return { loc: input.loc, end: input.end ?? input.loc };
    }
    if (input.type === 'empty') return { loc: input.gap.loc, end: input.gap.end };
    return nodeSpan(input);
};

/** Fixed lists report the span of their entries; this is that, on a shallow copy made once. */
export const spanned = new WeakMap<Node, Node>();
export const withEntrySpan = (node: Node): Node => {
    if (node.type !== 'list' || node.kind === '"') return node;
    const span = nodeSpan(node);
    if (span.loc === node.loc && span.end === node.end) return node;
    let known = spanned.get(node);
    if (!known) spanned.set(node, (known = { ...node, loc: span.loc, end: span.end }));
    return known;
};

/** The source node an input stands for: a token, wrapper or list as written, else a shallow slice. */
export const nodeOfShape = (ctx: ShapeContext, shape: Shape): Node | undefined => {
    switch (shape.t) {
        case 'none':
            return undefined;
        case 'leaf':
        case 'wrapper':
            return shape.node;
        case 'list': {
            const input = shape.list.input;
            if ('owner' in input) return ctx.session.slice(input);
            if (input.type === 'items') {
                const nodes: Node[] = [];
                for (let i = input.from; i < input.to; i++) {
                    const found = nodeOfShape(ctx, shapeOf(ctx, inputOf(input.children[i])));
                    if (found) nodes.push(found);
                }
                const span = spanOf(input);
                return {
                    type: 'list',
                    kind: shape.list.kind,
                    children: nodes,
                    loc: span.loc,
                    end: span.end,
                };
            }
            return withEntrySpan(input);
        }
    }
};
export const nodeOfInput = (ctx: ShapeContext, input: MatchInput) =>
    nodeOfShape(ctx, shapeOf(ctx, input));

/** Whether there is anything to match: an empty range or an empty fixed list has no node. */
export const hasMatchable = (ctx: ShapeContext, input: MatchInput) =>
    shapeOf(ctx, input).t !== 'none';

/**
 * The entries of `input` from index `from` on, as one input (a consumer that skips a leading
 * marker, such as `ir->`); `undefined` when the input has no list entries left.
 */
export function entriesFrom(
    ctx: ShapeContext,
    input: MatchInput,
    from: number,
): MatchInput | undefined {
    const shape = shapeOf(ctx, input);
    return shape.t === 'list' && shape.list.count > from
        ? entriesOf(shape.list, from, shape.list.count)
        : undefined;
}

/**
 * Which prefixes of the entries from `from` on can be read as a list of one kind by a callee.
 * A prefix of two or more entries of a partitioned range reads, under the callee's layout, as
 * the weakest class of the gaps inside it (found through the session, which indexes long
 * sequences). Longer prefixes only get weaker. A prefix whose class is not `wanted` cannot be
 * matched by a list pattern of that kind, so a consumer need not try it (`skip`), and once the
 * class is weaker than `wanted` (or `wanted` is no layout class) no longer prefix can match
 * (`stop`). Prefixes of a fixed list or of one entry are not judged here (`try`).
 */
export class PrefixKinds {
    private readonly wantedRank: number | undefined;
    private readonly wanted: PatternKind;
    constructor(
        private readonly view: ListView,
        private readonly from: number,
        private readonly callee: CompiledLayout,
        wanted: PatternKind,
    ) {
        this.wanted = canonicalKind(callee, wanted);
        this.wantedRank = Object.hasOwn(callee.ranks, this.wanted)
            ? callee.ranks[this.wanted as LayoutKind]
            : undefined;
    }
    step(end: number, session: LayoutSession): 'try' | 'skip' | 'stop' {
        const part = this.view.part;
        if (!part || end <= this.from + 1) return 'try';
        const prefix = sequenceRange(part.range.owner, part.bound(this.from), part.bound(end));
        const weakest = session.weakestRank(prefix, this.callee)!;
        if (this.callee.classes[weakest][0] === this.wanted) return 'try';
        return this.wantedRank === undefined || weakest < this.wantedRank ? 'stop' : 'skip';
    }
}
