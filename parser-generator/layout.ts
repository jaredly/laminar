import {
    classifySourceGap,
    type ListKind,
    type Node,
    type SourceContents,
    type SourceGap,
    type SourceNode,
    type SourceNonEmptySequence,
    type SourceSeparator,
} from './lexer.ts';

export type LayoutKind = '\n' | ' ' | ':' | '';
export type LayoutLevel = LayoutKind | readonly LayoutKind[];
export type CompiledLayout = {
    readonly classes: readonly (readonly LayoutKind[])[];
    readonly canonical: Readonly<Record<LayoutKind, LayoutKind>>;
    readonly ranks: Readonly<Record<LayoutKind, number>>;
};

/** Weakest first. Equivalence groups use their first spelling as canonical. */
export function compileLayout(levels: readonly LayoutLevel[]): CompiledLayout {
    const classes: LayoutKind[][] = [];
    const canonical = {} as Record<LayoutKind, LayoutKind>;
    const ranks = {} as Record<LayoutKind, number>;
    for (const level of levels) {
        const group = typeof level === 'string' ? [level] : [...level];
        if (typeof level !== 'string' && group.length < 2)
            throw new TypeError('a layout alias group needs at least two separators');
        for (const kind of group) {
            if (!['\n', ' ', ':', ''].includes(kind))
                throw new TypeError(`unsupported layout separator: ${JSON.stringify(kind)}`);
            if (Object.hasOwn(canonical, kind))
                throw new TypeError(`duplicate layout separator: ${JSON.stringify(kind)}`);
            canonical[kind] = group[0];
            ranks[kind] = classes.length;
        }
        classes.push(group);
    }
    for (const kind of ['\n', ' ', ':'] as const)
        if (!Object.hasOwn(canonical, kind))
            throw new TypeError(`missing layout separator: ${JSON.stringify(kind)}`);
    if (!Object.hasOwn(canonical, '')) {
        canonical[''] = '';
        ranks[''] = classes.length;
        classes.push(['']);
    }
    return Object.freeze({
        classes: Object.freeze(classes.map((group) => Object.freeze(group))),
        canonical: Object.freeze(canonical),
        ranks: Object.freeze(ranks),
    });
}

export const defaultLayout = compileLayout(['\n', ' ', ':']);
export function canonicalKind(layout: CompiledLayout, kind: ListKind): ListKind {
    return Object.hasOwn(layout.canonical, kind) ? layout.canonical[kind as LayoutKind] : kind;
}

/** Membership uses indices even when every synthetic atom has loc=-1. */
export type SourceFragment =
    | { type: 'sequence-fragment'; sequence: SourceNonEmptySequence; start: number; end: number }
    | { type: 'contents-fragment'; contents: SourceContents }
    | {
          type: 'children-fragment';
          kind: ListKind;
          children: SourceFragment[];
          loc: number;
          end?: number;
      };

export function sourceFragment(contents: SourceContents): SourceFragment {
    return contents.type === 'sequence'
        ? sequenceFragment(contents, 0, contents.tail.length + 1)
        : { type: 'contents-fragment', contents };
}
export function sequenceFragment(
    sequence: SourceNonEmptySequence,
    start = 0,
    end = sequence.tail.length + 1,
): SourceFragment & { type: 'sequence-fragment' } {
    if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        end < start ||
        end > sequence.tail.length + 1
    )
        throw new RangeError('fragment must be a contiguous atom range within its sequence');
    return { type: 'sequence-fragment', sequence, start, end };
}

/** Direct recursive matching frame; children retain their own original fragments. */
export type Projection = {
    node: Node | undefined;
    fragment: SourceFragment;
    children: Projection[];
    /** Owned structural container when this is an opaque fixed-list atom. */
    owned?: SourceContents;
    /** Boundary trivia is diagnostic evidence, never an extra operand. */
    leading?: SourceGap;
    trailing?: SourceGap;
};
export type ProjectionOptions = {
    /** Called for each visited frame and boundary, including nested owned contents. */
    work?: (depth: number) => void;
    /** Session-local recursive projection; frames still own all provenance. */
    project?: (fragment: SourceFragment, layout: CompiledLayout, depth: number) => Projection;
};

export function projectFragment(
    fragment: SourceFragment,
    layout: CompiledLayout = defaultLayout,
    options: ProjectionOptions = {},
    depth = 0,
): Projection {
    options.work?.(depth);
    if (depth > 512) throw new RangeError('source projection recursed too deeply');
    if (fragment.type === 'children-fragment') {
        const children = fragment.children.map((child) =>
            projectFragment(child, layout, options, depth + 1),
        );
        return {
            fragment,
            children,
            node: {
                type: 'list',
                kind: canonicalKind(layout, fragment.kind),
                children: children.map((child) => child.node!),
                loc: fragment.loc,
                end: fragment.end,
            },
        };
    }
    const projectContents = (contents: SourceContents, active = layout) =>
        options.project
            ? options.project(sourceFragment(contents), active, depth + 1)
            : projectFragment(sourceFragment(contents), active, options, depth + 1);
    const atom = (source: SourceNode, original: SourceFragment): Projection => {
        if (source.type === 'wrapper') {
            const child = projectContents(source.child);
            return {
                fragment: original,
                children: [child],
                node: {
                    ...source,
                    child: child.node,
                    separators: source.separators ?? sourceSeparators(source.child),
                },
            };
        }
        if (source.type === 'list' && source.kind === '"') {
            const children = source.children.map((child) =>
                child.type === 'id'
                    ? ({
                          node: child,
                          fragment: sourceFragment(sourceFromNode(child)),
                          children: [],
                      } satisfies Projection)
                    : projectContents(child, layout),
            );
            return {
                fragment: original,
                children,
                node: { ...source, children: children.map((child) => child.node!) },
            };
        }
        if (source.type === 'list') {
            const projected = projectContents(source);
            return { ...projected, fragment: original, owned: source };
        }
        return { node: source, fragment: original, children: [] };
    };
    if (fragment.type === 'contents-fragment') {
        const contents = fragment.contents;
        if (contents.type === 'sequence') return projectContents(contents);
        if (contents.type === 'empty')
            return {
                node: undefined,
                fragment,
                children: [],
                leading: contents.gap,
                trailing: contents.gap,
            };
        const children = contents.children.map((child) => projectContents(child));
        const nodes = children.flatMap((child) => (child.node ? [child.node] : []));
        // Keep historical empty/singleton collapse; the frame retains the fixed container.
        const node: Node | undefined =
            nodes.length > 1
                ? {
                      type: 'list',
                      kind: contents.kind,
                      children: nodes,
                      loc: nodes[0].loc,
                      end: nodes.at(-1)!.end,
                      separators: contents.separators,
                  }
                : nodes[0];
        if (nodes.length === 1)
            return { ...children.find((child) => child.node)!, fragment, owned: contents };
        return { node, fragment, children };
    }
    const { sequence, start, end } = fragment;
    // Validate callers constructing frames directly as well as helper users.
    sequenceFragment(sequence, start, end);
    const at = (index: number) => (index === 0 ? sequence.head : sequence.tail[index - 1].atom);
    const group = (from: number, to: number, rank: number): Projection => {
        options.work?.(depth + rank);
        const original = sequenceFragment(sequence, from, to);
        const boundary = (index: number) =>
            index === 0
                ? sequence.leading
                : index === sequence.tail.length + 1
                  ? sequence.trailing
                  : sequence.tail[index - 1].gap;
        const leading = boundary(from);
        const trailing = boundary(to);
        if (from === to)
            return { node: undefined, fragment: original, children: [], leading, trailing };
        if (to - from === 1) return { ...atom(at(from), original), leading, trailing };
        const children: Projection[] = [];
        let offset = from;
        for (let i = from; i < to - 1; i++) {
            options.work?.(depth + rank);
            if (layout.ranks[classifySourceGap(sequence.tail[i].gap)] !== rank) continue;
            children.push(group(offset, i + 1, rank + 1));
            offset = i + 1;
        }
        if (!children.length) return group(from, to, rank + 1);
        children.push(group(offset, to, rank + 1));
        const nodes = children.flatMap((child) => (child.node ? [child.node] : []));
        if (nodes.length < 2)
            return { node: nodes[0], fragment: original, children, leading, trailing };
        return {
            fragment: original,
            children,
            leading,
            trailing,
            node: {
                type: 'list',
                kind: layout.classes[rank][0],
                children: nodes,
                loc: nodes[0].loc,
                end: nodes.at(-1)!.end,
            },
        };
    };
    return group(start, end, 0);
}

/** Explicit legacy Node adapter. Logical list boundaries need no source offsets. */
export function sourceFromNode(
    node: Node,
    work?: (depth: number) => void,
    depth = 0,
): SourceContents {
    work?.(depth);
    if (depth > 512) throw new RangeError('ordinary node adaptation recursed too deeply');
    const end = node.end ?? node.loc;
    const gap = (kind: LayoutKind, loc: number): SourceGap => ({
        loc,
        end: loc,
        text: kind,
        separators: kind === ':' ? [{ kind: ':', loc, end: loc }] : [],
    });
    if (node.type === 'list' && (node.kind === ',' || node.kind === ';'))
        return {
            ...node,
            kind: node.kind,
            end,
            children: node.children.map((child) => sourceFromNode(child, work, depth + 1)),
            separators: node.separators ?? [],
        };
    if (node.type === 'list' && node.kind !== '"') {
        const parts = node.children.map((child) => sourceFromNode(child, work, depth + 1));
        const atoms: SourceNode[] = [];
        const gaps: SourceGap[] = [];
        for (const part of parts) {
            if (part.type === 'empty') continue;
            if (atoms.length) gaps.push(gap(node.kind as LayoutKind, part.loc));
            if (part.type === 'sequence') {
                atoms.push(part.head, ...part.tail.map(({ atom }) => atom));
                gaps.push(...part.tail.map(({ gap }) => gap));
            } else atoms.push(part);
        }
        if (!atoms.length) return { type: 'empty', loc: node.loc, end, gap: gap('', node.loc) };
        return {
            type: 'sequence',
            loc: node.loc,
            end,
            leading: gap('', node.loc),
            head: atoms[0],
            tail: atoms.slice(1).map((atom, i) => ({ atom, gap: gaps[i] })),
            trailing: gap('', end),
        };
    }
    let atom: SourceNode;
    if (node.type === 'wrapper')
        atom = {
            ...node,
            end,
            child: node.child
                ? sourceFromNode(node.child, work, depth + 1)
                : { type: 'empty', loc: node.loc, end, gap: gap('', node.loc) },
        };
    else if (node.type === 'list')
        atom = {
            ...node,
            kind: '"',
            end,
            children: node.children.map((child, i) => {
                if (i % 2 === 0) {
                    if (child.type !== 'id') throw new TypeError('string text must be an id');
                    return child;
                }
                const contents = sourceFromNode(child, work, depth + 1);
                if (contents.type === 'empty') throw new TypeError('empty string interpolation');
                return contents;
            }),
        };
    else atom = node;
    return {
        type: 'sequence',
        loc: node.loc,
        end,
        leading: gap('', node.loc),
        head: atom,
        tail: [],
        trailing: gap('', end),
    };
}

/** Preserve explicitly supplied empty ordinary lists at the compatibility boundary. */
export function fragmentFromNode(node: Node, work?: (depth: number) => void): SourceFragment {
    work?.(0);
    return node.type === 'list' && !node.children.length
        ? { type: 'children-fragment', kind: node.kind, children: [], loc: node.loc, end: node.end }
        : sourceFragment(sourceFromNode(node, work));
}

export function emptyFragmentFailure(frame: Projection) {
    const fragment = frame.fragment;
    const loc =
        frame.leading?.loc ??
        (fragment.type === 'sequence-fragment'
            ? fragment.sequence.loc
            : fragment.type === 'contents-fragment'
              ? fragment.contents.loc
              : fragment.loc);
    const end = frame.trailing?.end ?? loc;
    return { type: 'failure' as const, failure: { loc, end, reason: 'source fragment is empty' } };
}

/** Parser-local acceleration only: every frame independently owns its provenance. */
export class ProjectionSession {
    private cache = new WeakMap<object, Map<CompiledLayout, Map<string, Projection>>>();
    private slices = new WeakMap<Projection, Map<string, SourceFragment>>();
    constructor(private work?: (depth: number) => void) {}
    fragment(node: Node): SourceFragment {
        return fragmentFromNode(node, this.work);
    }
    project(fragment: SourceFragment, layout: CompiledLayout, depth = 0): Projection {
        if (depth > 512) throw new RangeError('source projection recursed too deeply');
        const identity =
            fragment.type === 'sequence-fragment'
                ? fragment.sequence
                : fragment.type === 'contents-fragment'
                  ? fragment.contents
                  : fragment;
        const range =
            fragment.type === 'sequence-fragment' ? `${fragment.start}:${fragment.end}` : '';
        let layouts = this.cache.get(identity);
        if (!layouts) this.cache.set(identity, (layouts = new Map()));
        let ranges = layouts.get(layout);
        if (!ranges) layouts.set(layout, (ranges = new Map()));
        let frame = ranges.get(range);
        if (!frame) {
            frame = projectFragment(
                fragment,
                layout,
                {
                    work: this.work,
                    project: (child, active, nestedDepth) =>
                        this.project(child, active, nestedDepth),
                },
                depth,
            );
            frame = this.intern(frame, layout);
            ranges.set(range, frame);
        }
        return frame;
    }
    /** Canonical child views keep traces and rule failures attached to the same nodes. */
    private intern(frame: Projection, layout: CompiledLayout): Projection {
        const fragment = frame.fragment;
        const identity =
            fragment.type === 'sequence-fragment'
                ? fragment.sequence
                : fragment.type === 'contents-fragment'
                  ? fragment.contents
                  : fragment;
        const range =
            fragment.type === 'sequence-fragment' ? `${fragment.start}:${fragment.end}` : '';
        let layouts = this.cache.get(identity);
        if (!layouts) this.cache.set(identity, (layouts = new Map()));
        let ranges = layouts.get(layout);
        if (!ranges) layouts.set(layout, (ranges = new Map()));
        const known = ranges.get(range);
        if (known) return known;
        const children = frame.children.map((child) => this.intern(child, layout));
        const node = frame.node;
        if (node?.type === 'list')
            frame = {
                ...frame,
                children,
                node: {
                    ...node,
                    children: children.flatMap((child) => (child.node ? [child.node] : [])),
                },
            };
        else if (node?.type === 'wrapper')
            frame = { ...frame, children, node: { ...node, child: children[0]?.node } };
        ranges.set(range, frame);
        return frame;
    }
    /** A singleton repeated-prefix chunk has an explicit matching list boundary. */
    listSlice(frame: Projection, start: number, end: number, kind: ListKind): SourceFragment {
        let slices = this.slices.get(frame);
        if (!slices) this.slices.set(frame, (slices = new Map()));
        const key = `list:${kind}:${start}:${end}`;
        let fragment = slices.get(key);
        if (!fragment) {
            const children = frame.children.slice(start, end);
            fragment = {
                type: 'children-fragment',
                kind,
                children: children.map((child) => child.fragment),
                loc: children[0]?.node?.loc ?? frame.node?.loc ?? -1,
                end: children.at(-1)?.node?.end ?? frame.node?.end,
            };
            slices.set(key, fragment);
        }
        return fragment;
    }
    slice(frame: Projection, start: number, end = frame.children.length): SourceFragment {
        let slices = this.slices.get(frame);
        if (!slices) this.slices.set(frame, (slices = new Map()));
        const key = `${start}:${end}`;
        const known = slices.get(key);
        if (known) return known;
        const children = frame.children.slice(start, end);
        const first = children[0]?.fragment,
            last = children.at(-1)?.fragment;
        const fragment: SourceFragment =
            first?.type === 'sequence-fragment' &&
            last?.type === 'sequence-fragment' &&
            first.sequence === last.sequence
                ? sequenceFragment(first.sequence, first.start, last.end)
                : {
                      type: 'children-fragment',
                      kind: frame.node?.type === 'list' ? frame.node.kind : '',
                      children: children.map((child) => child.fragment),
                      loc: children[0]?.node?.loc ?? frame.node?.loc ?? -1,
                      end: children.at(-1)?.node?.end ?? frame.node?.end,
                  };
        slices.set(key, fragment);
        return fragment;
    }
}

/** Fixed punctuation retains its historical ordering; layout separators use compiled ranks. */
export function layoutLevel(layout: CompiledLayout, kind: ListKind): number {
    // Fixed-list islands sit immediately inside newline, as in the reader.
    if (kind === ';') return layout.ranks['\n'] * 3 + 1;
    if (kind === ',') return layout.ranks['\n'] * 3 + 2;
    return Object.hasOwn(layout.ranks, kind) ? layout.ranks[kind as LayoutKind] * 3 : Infinity;
}

/** Separator evidence for this container, excluding nested wrappers and strings. */
export function sourceSeparators(contents: SourceContents): SourceSeparator[] {
    if (contents.type === 'empty') return contents.gap.separators;
    if (contents.type === 'list') {
        // Reader containers already own every punctuation span. Synthetic ordinary
        // trees can supply evidence only on descendants; retain that evidence too.
        const known = new Set(
            contents.separators.map((sep) => `${sep.kind}:${sep.loc}:${sep.end}`),
        );
        return [
            ...contents.separators,
            ...contents.children
                .flatMap(sourceSeparators)
                .filter(
                    (sep) =>
                        sep.kind === ':' &&
                        (sep.loc < 0 || !known.has(`${sep.kind}:${sep.loc}:${sep.end}`)),
                ),
        ].sort((a, b) => a.loc - b.loc);
    }
    const atoms = [contents.head, ...contents.tail.map(({ atom }) => atom)];
    return [
        ...[contents.leading, ...contents.tail.map(({ gap }) => gap), contents.trailing].flatMap(
            (gap) => gap.separators,
        ),
        ...atoms.flatMap((atom) =>
            atom.type === 'list' && atom.kind !== '"' ? sourceSeparators(atom) : [],
        ),
    ].sort((a, b) => a.loc - b.loc);
}

/** Walk lists, sequences, wrappers and interpolations directly through the tree. */
export function* sourceContents(contents: SourceContents): Generator<SourceContents> {
    yield contents;
    if (contents.type === 'empty') return;
    if (contents.type === 'list') {
        for (const child of contents.children) yield* sourceContents(child);
        return;
    }
    for (const atom of [contents.head, ...contents.tail.map(({ atom }) => atom)]) {
        if (atom.type === 'wrapper') yield* sourceContents(atom.child);
        else if (atom.type === 'list' && atom.kind !== '"') yield* sourceContents(atom);
        else if (atom.type === 'list') {
            for (const child of atom.children) {
                if (child.type !== 'id') yield* sourceContents(child);
            }
        }
    }
}
