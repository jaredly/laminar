// Direct cursor operations over source sequences (docs/done/direct-layout-matching-plan.md,
// stage 2). A cursor is a bounded atom range `[start, end)` of one owning `SourceSequence`.
// Layout precedence and aliases are applied here, when asked, by comparing the ranks of the
// already-classified gaps: no grouping node, projection frame or shadow tree is ever built.
// Membership is by index, so synthetic nodes whose offsets are all -1 behave like source.
import type { Node, SourceGap, SourceSequence } from './lexer.ts';
import { layoutCounters, reportNoGrouping } from './layout-counters.ts';
import { canonicalKind, type CompiledLayout, type PatternKind } from './layout.ts';
import { gapContinues } from './line-continuation.ts';

/**
 * `owner` atoms `start..end-1`. `boundary` is set only for an explicitly required list boundary
 * around a unit (a repeated operand that must match as a one-item list); it is a descriptor on
 * the range, never a node.
 */
export type SequenceRange = {
    readonly owner: SourceSequence;
    readonly start: number;
    readonly end: number;
    readonly boundary?: PatternKind;
};
/** What layout operations accept: a node (a sequence stands for its whole range) or a range. */
export type LayoutInput = Node | SequenceRange;
/**
 * Consecutive entries of a fixed list, a string or a repeated prefix of one, with the list
 * kind they must match as. A descriptor over the owner's children: nothing is copied and no
 * node is made. `children` entries are fixed-list/string children or already-bounded ranges.
 */
export type ItemsRange = {
    readonly type: 'items';
    readonly kind: PatternKind;
    readonly children: readonly (Node | SequenceRange)[];
    readonly from: number;
    readonly to: number;
    /** Source span for an empty range, where no child can report one. */
    readonly loc: number;
    readonly end?: number;
};
/**
 * What the direct matcher reads: a bounded sequence range, a node that is not a sequence (a
 * fixed list, string text, wrapper or token) or a range of list entries.
 */
export type MatchInput = SequenceRange | ItemsRange | Node;

export const isItems = (input: MatchInput): input is ItemsRange =>
    !('owner' in input) && input.type === 'items';
export function itemsRange(
    kind: PatternKind,
    children: readonly (Node | SequenceRange)[],
    from = 0,
    to = children.length,
    loc = -1,
    end?: number,
): ItemsRange {
    return { type: 'items', kind, children, from, to, loc, end };
}
/** A child as an input: a sequence stands for its whole range, anything else for itself. */
export const inputOf = (value: Node | SequenceRange | ItemsRange): MatchInput =>
    'owner' in value ? value : value.type === 'sequence' ? sequenceRange(value) : value;

export const isRange = (input: LayoutInput): input is SequenceRange => 'owner' in input;
export const atomCount = (owner: SourceSequence) => owner.tail.length + 1;

export function sequenceRange(
    owner: SourceSequence,
    start = 0,
    end = atomCount(owner),
    boundary?: PatternKind,
): SequenceRange {
    if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        end < start ||
        end > atomCount(owner)
    )
        throw new RangeError('range must be a contiguous atom range within its sequence');
    return boundary === undefined ? { owner, start, end } : { owner, start, end, boundary };
}
/** The same atoms with an explicit list boundary required around them. */
export const bounded = (range: SequenceRange, boundary: PatternKind): SequenceRange =>
    sequenceRange(range.owner, range.start, range.end, boundary);

export const atomAt = (owner: SourceSequence, index: number): Node =>
    index === 0 ? owner.head : owner.tail[index - 1].atom;
/** Boundary `index` of `0..atomCount`: leading trivia, the gap before atom `index`, or trailing. */
export const boundaryGap = (owner: SourceSequence, index: number): SourceGap =>
    index === 0
        ? owner.leading
        : index === atomCount(owner)
          ? owner.trailing
          : owner.tail[index - 1].gap;

/**
 * The span a grouped view reports for a node: fixed lists and sequences report the span of what
 * they contain, not of the punctuation and trivia around it. Offsets are -1 for synthetic nodes.
 */
export function nodeSpan(node: Node): { loc: number; end: number } {
    if (node.type === 'sequence')
        return {
            loc: nodeSpan(node.head).loc,
            end: nodeSpan(atomAt(node, atomCount(node) - 1)).end,
        };
    if (node.type === 'list' && node.kind !== '"' && node.children.length)
        return {
            loc: nodeSpan(node.children[0]).loc,
            end: nodeSpan(node.children[node.children.length - 1]).end,
        };
    return { loc: node.loc, end: node.end ?? node.loc };
}

/** Source span of the atoms in the range; an empty range reports its boundary trivia. */
export function rangeSpan(range: SequenceRange): { loc: number; end: number } {
    if (range.start === range.end) {
        const gap = boundaryGap(range.owner, range.start);
        return { loc: gap.loc, end: gap.end };
    }
    return {
        loc: nodeSpan(atomAt(range.owner, range.start)).loc,
        end: nodeSpan(atomAt(range.owner, range.end - 1)).end,
    };
}

/**
 * A shallow sequence for the range: it shares the atoms and the gap/atom pairs of its owner and
 * copies no descendant. Spans are those of the atoms, as in a grouped view, so `node.loc` and
 * `node.end` of an action keep their meaning. Boundary trivia is the owner's at both ends.
 */
export function sliceRange(range: SequenceRange): SourceSequence {
    const { owner, start, end } = range;
    if (start === end) throw new RangeError('an empty range has no atoms to slice');
    const head = atomAt(owner, start);
    const span = rangeSpan(range);
    return {
        type: 'sequence',
        loc: span.loc,
        end: span.end,
        leading: boundaryGap(owner, start),
        head,
        tail:
            start === 0 && end === atomCount(owner) ? owner.tail : owner.tail.slice(start, end - 1),
        trailing: boundaryGap(owner, end),
    };
}

/**
 * Where the gaps of one class are, for one sequence under one layout, so that the weakest class
 * inside any range, how many children it has and where it splits are found without scanning the
 * range: `prefix[r][k]` counts the gaps before gap `k` that have rank `r`, and `positions[r]`
 * lists the gaps of rank `r`. Built once per (sequence, layout), when a range is long enough
 * that scanning it again and again (a repeated prefix, right recursion) would add up.
 */
type RankIndex = {
    readonly prefix: readonly Int32Array[];
    readonly positions: readonly Int32Array[];
};
/** Ranges with at least this many inner gaps use the index instead of scanning. */
const INDEXED_GAPS = 24;

/**
 * The rank of the gap before atom `k + 1`: a newline directly before `else` continues the
 * conditional, and a newline next to a binary operator continues the expression, so they rank
 * as a space rather than a statement break.
 */
const gapRank = (owner: SourceSequence, layout: CompiledLayout, k: number): number => {
    const { gap, atom } = owner.tail[k];
    if (gap.kind === '\n' && atom.type === 'id' && atom.text === 'else') return layout.ranks[' '];
    if (gap.kind === '\n') {
        const previous = k === 0 ? owner.head : owner.tail[k - 1]!.atom;
        if (gapContinues(previous, atom, gap)) return layout.ranks[' '];
    }
    return layout.ranks[gap.kind];
};

function buildRankIndex(owner: SourceSequence, layout: CompiledLayout): RankIndex {
    const gaps = owner.tail.length;
    const classes = layout.classes.length;
    const prefix = Array.from({ length: classes }, () => new Int32Array(gaps + 1));
    const total = new Int32Array(classes);
    const ranks = new Int32Array(gaps);
    for (let k = 0; k < gaps; k++) {
        const rank = gapRank(owner, layout, k);
        ranks[k] = rank;
        total[rank]++;
    }
    const positions = Array.from({ length: classes }, (_, r) => new Int32Array(total[r]));
    const seen = new Int32Array(classes);
    for (let k = 0; k < gaps; k++) {
        for (let r = 0; r < classes; r++) prefix[r][k + 1] = prefix[r][k];
        prefix[ranks[k]][k + 1]++;
        positions[ranks[k]][seen[ranks[k]]++] = k;
    }
    return { prefix, positions };
}

/** The layout partition of one range: its outer kind and the child boundaries it splits at. */
export class Partition {
    readonly count: number;
    private explicit: readonly number[] | undefined;
    constructor(
        readonly range: SequenceRange,
        /** Effective outer kind, or `undefined` for an empty range or a lone non-list atom. */
        readonly kind: PatternKind | undefined,
        /**
         * Atom indices `start, b1, ..., end`; each consecutive pair is one child range. Or, for a
         * long range, the number of children and where the splitting gaps are (see `RankIndex`).
         */
        bounds: readonly number[] | { count: number; positions: Int32Array; from: number },
    ) {
        if ('count' in bounds) {
            this.count = bounds.count;
            this.positions = bounds.positions;
            this.from = bounds.from;
        } else {
            this.count = Math.max(bounds.length - 1, 0);
            this.explicit = bounds;
        }
    }
    private positions: Int32Array | undefined;
    private from = 0;
    /** The atom index where child `index` starts (`count` is where the range ends). */
    bound(index: number): number {
        if (this.explicit) return this.explicit[index];
        if (index === 0) return this.range.start;
        if (index === this.count) return this.range.end;
        return this.positions![this.from + index - 1] + 1;
    }
    /** All boundaries, `start, ..., end`; made on first use for indexed partitions. */
    get bounds(): readonly number[] {
        return (this.explicit ??= Array.from({ length: this.count + 1 }, (_, i) => this.bound(i)));
    }
    child(index: number): SequenceRange {
        if (!(index >= 0 && index < this.count)) throw new RangeError('no such child');
        return sequenceRange(this.range.owner, this.bound(index), this.bound(index + 1));
    }
}

type Counters = Record<string, number>;
type Shared = {
    readonly cache: WeakMap<SourceSequence, Map<CompiledLayout, Map<number, Partition>>>;
    readonly slices: WeakMap<SourceSequence, Map<number, SourceSequence>>;
    readonly indexes: WeakMap<SourceSequence, Map<CompiledLayout, RankIndex>>;
    readonly counters: Counters | undefined;
};

/**
 * Document-local acceleration: boundary partitions and shallow slices cached by owner, layout
 * and range. It holds structure only, never match results, so one session may serve many
 * independent operations; `forOperation` gives each its own budget over the same structure.
 */
export class LayoutSession {
    private readonly shared: Shared;
    /** `charge` is called with the number of gaps scanned or cache lookups made. */
    constructor(
        private readonly charge?: (units: number) => void,
        shared?: Shared,
    ) {
        if (shared) this.shared = shared;
        else {
            // One global lookup per session; see bench/layout-matching.ts for the protocol.
            this.shared = {
                cache: new WeakMap(),
                slices: new WeakMap(),
                indexes: new WeakMap(),
                counters: layoutCounters(),
            };
        }
        const { counters } = this.shared;
        // This path builds no grouping nodes and no projection frames: report that explicitly,
        // since the benchmark's allocation gate treats an unreported count as a failure.
        reportNoGrouping(counters);
    }
    /** The same cached structure with a different (or no) budget for one operation. */
    forOperation(charge?: (units: number) => void): LayoutSession {
        return new LayoutSession(charge, this.shared);
    }
    /** Count a named event for the benchmark protocol. */
    note(name: string, by = 1) {
        const { counters } = this.shared;
        if (counters) counters[name] = (counters[name] ?? 0) + by;
    }
    private count(name: string, by = 1) {
        this.note(name, by);
    }
    /** Charge matcher work (prefix attempts, traversal) to this operation's budget. */
    spend(units = 1) {
        this.charge?.(units);
    }
    /** The index of a sequence's gaps under a layout, built (and charged) once per document. */
    private indexOf(owner: SourceSequence, layout: CompiledLayout): RankIndex {
        let layouts = this.shared.indexes.get(owner);
        if (!layouts) this.shared.indexes.set(owner, (layouts = new Map()));
        let index = layouts.get(layout);
        if (!index) {
            this.count('boundaryScans');
            this.count('boundaryClassifications', owner.tail.length);
            this.charge?.(owner.tail.length + 1);
            layouts.set(layout, (index = buildRankIndex(owner, layout)));
        }
        return index;
    }
    /** `min` over the ranks of the gaps strictly inside the range; `undefined` when none. */
    weakestRank(range: SequenceRange, layout: CompiledLayout): number | undefined {
        const { owner, start, end } = range;
        const gaps = Math.max(0, end - start - 1);
        if (gaps >= INDEXED_GAPS) {
            const { prefix } = this.indexOf(owner, layout);
            this.charge?.(1);
            for (let r = 0; r < prefix.length; r++)
                if (prefix[r][end - 1] - prefix[r][start] > 0) return r;
            return undefined;
        }
        let weakest: number | undefined;
        this.count('boundaryScans');
        this.charge?.(gaps + 1);
        for (let i = start; i < end - 1; i++) {
            const rank = gapRank(owner, layout, i);
            if (weakest === undefined || rank < weakest) weakest = rank;
        }
        this.count('boundaryClassifications', gaps);
        return weakest;
    }
    /** Child ranges of the weakest gap class; a bare atom or an explicit boundary is one child. */
    partition(range: SequenceRange, layout: CompiledLayout): Partition {
        const { owner, start, end } = range;
        if (range.boundary !== undefined || end - start <= 1) {
            // Trivial partitions cost nothing to rebuild, so they are not cached.
            this.charge?.(1);
            return new Partition(
                range,
                range.boundary !== undefined
                    ? canonicalKind(layout, range.boundary)
                    : end - start === 1
                      ? this.atomKind(atomAt(owner, start), layout)
                      : undefined,
                end === start ? [start] : [start, end],
            );
        }
        let layouts = this.shared.cache.get(owner);
        if (!layouts) this.shared.cache.set(owner, (layouts = new Map()));
        let ranges = layouts.get(layout);
        if (!ranges) layouts.set(layout, (ranges = new Map()));
        const key = start * (atomCount(owner) + 1) + end;
        const known = ranges.get(key);
        this.charge?.(1);
        if (known) {
            this.count('cacheHits');
            return known;
        }
        this.count('cacheMisses');
        if (end - start - 1 >= INDEXED_GAPS) {
            const { prefix, positions } = this.indexOf(owner, layout);
            this.charge?.(1);
            for (let r = 0; r < prefix.length; r++) {
                const inside = prefix[r][end - 1] - prefix[r][start];
                if (inside === 0) continue;
                const result = new Partition(range, layout.classes[r][0], {
                    count: inside + 1,
                    positions: positions[r],
                    from: prefix[r][start],
                });
                ranges.set(key, result);
                return result;
            }
        }
        const weakest = this.weakestRank(range, layout)!;
        const bounds = [start];
        for (let i = start; i < end - 1; i++)
            if (gapRank(owner, layout, i) === weakest) bounds.push(i + 1);
        bounds.push(end);
        const result = new Partition(range, layout.classes[weakest][0], bounds);
        ranges.set(key, result);
        return result;
    }
    /** The kind a lone atom contributes: fixed lists and strings keep theirs. */
    private atomKind(atom: Node, layout: CompiledLayout): PatternKind | undefined {
        return this.outerKind(atom, layout);
    }
    /**
     * The effective outer kind of an input under a layout: the class of the weakest gap for a
     * multi-atom range, the list kind of a lone fixed list or string, and `undefined` otherwise.
     * Singleton and empty fixed lists collapse as the grouped view historically did.
     */
    outerKind(input: LayoutInput, layout: CompiledLayout): PatternKind | undefined {
        if (isRange(input)) return this.partition(input, layout).kind;
        switch (input.type) {
            case 'sequence':
                return this.partition(sequenceRange(input), layout).kind;
            case 'list': {
                if (input.kind === '"') return '"';
                if (input.kind !== ',' && input.kind !== ';')
                    return canonicalKind(layout, input.kind);
                if (input.children.length === 1) return this.outerKind(input.children[0], layout);
                return input.children.length ? input.kind : undefined;
            }
            default:
                return undefined;
        }
    }
    /**
     * The inputs one level inside: child ranges for a multi-atom range, otherwise what a lone
     * atom owns (wrapper contents, fixed-list entries, string segments). Used to walk without
     * building any tree.
     */
    children(input: LayoutInput, layout: CompiledLayout): LayoutInput[] {
        if (isRange(input)) {
            const part = this.partition(input, layout);
            if (input.boundary === undefined && input.end - input.start === 1)
                return this.children(atomAt(input.owner, input.start), layout);
            return Array.from({ length: part.count }, (_, i) => part.child(i));
        }
        switch (input.type) {
            case 'sequence':
                return this.children(sequenceRange(input), layout);
            case 'wrapper':
                return input.child && input.child.type !== 'empty' ? [input.child] : [];
            case 'list':
                return input.children;
            default:
                return [];
        }
    }
    /**
     * A shallow sequence for a sub-range (counted by the benchmark protocol). Slices are
     * structure, not match results, so each distinct range is made once per document.
     */
    slice(range: SequenceRange): SourceSequence {
        const { owner, start, end } = range;
        let known = this.shared.slices.get(owner);
        if (!known) this.shared.slices.set(owner, (known = new Map()));
        const key = start * (atomCount(owner) + 1) + end;
        let found = known.get(key);
        if (!found) {
            this.count('sequenceSlices');
            known.set(key, (found = sliceRange(range)));
        }
        return found;
    }
    /** The range covering consecutive children `from..to-1` of a partition. */
    chunk(part: Partition, from: number, to: number): SequenceRange {
        if (!(from >= 0 && from < to && to <= part.count))
            throw new RangeError('chunk must select consecutive children of the partition');
        return sequenceRange(part.range.owner, part.bound(from), part.bound(to));
    }
}
