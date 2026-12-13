import {
    type ListKind,
    type Node,
    type SourceGap,
    type SourceNode,
    type SourceWrapper,
    type SourceLayout,
    type SourceContents,
    type SourceSeparator,
    type Wrapper,
} from './lexer.ts';

/** Fixed policies selected by syntax rules, never inferred from source gaps. */
export type LayoutContext = 'statement' | 'value' | 'record';
export const layoutLevels: Record<LayoutContext, readonly ListKind[]> = {
    statement: ['\n', ';', ',', ' ', ':', ''],
    value: ['\n', ';', ',', ':', ' ', ''],
    record: [';', ',', ':', ' ', ''],
};

/**
 * Prototype grammar adapter. A grammar supplies the context for every wrapper.
 * The same neutral sequence can be tried in multiple contexts without rereading.
 * record opts into newline-separated fields and always supplies a comma list,
 * including empty/singleton records, so a record rule needs only one shape.
 */
export class LayoutInterpreter {
    constructor(
        readonly source: SourceLayout,
        readonly wrapperContext: (wrapper: SourceWrapper, parent: LayoutContext) => LayoutContext,
    ) {}

    project(contents = this.source.root, context: LayoutContext = 'statement'): Node | undefined {
        const grouped = this.contents(contents, context);
        if (context !== 'record') return grouped;
        if (grouped?.type === 'list' && grouped.kind === ',') return grouped;
        return {
            type: 'list',
            kind: ',',
            children: grouped ? [grouped] : [],
            loc: grouped?.loc ?? contents.loc,
            end: grouped?.end ?? contents.end,
        };
    }

    private contents(sequence: SourceContents, context: LayoutContext): Node | undefined {
        const levels = layoutLevels[context];
        if (sequence.type === 'list') {
            const children = sequence.children
                .map((child) => this.contents(child, context))
                .filter((node): node is Node => !!node);
            if (!children.length) return undefined;
            if (children.length === 1) return children[0];
            return this.list(sequence.kind, children, context);
        }
        if (sequence.type === 'empty') return undefined;
        const atoms = [
            this.atom(sequence.head, context),
            ...sequence.tail.map(({ atom }) => this.atom(atom, context)),
        ];
        const joins = sequence.tail.map(({ gap }) => this.join(gap, context));
        // Split weakest boundaries first; atoms and literal segment lists are opaque.
        const group = (start: number, end: number, level: number): Node => {
            if (end - start === 1) return atoms[start];
            const kind = levels[level];
            const children: Node[] = [];
            let from = start;
            for (let i = start; i < end - 1; i++) {
                if (joins[i] !== kind) continue;
                children.push(group(from, i + 1, level + 1));
                from = i + 1;
            }
            if (!children.length) return group(start, end, level + 1);
            children.push(group(from, end, level + 1));
            return this.list(kind, children, context);
        };
        return group(0, atoms.length, 0);
    }

    private list(kind: ListKind, children: Node[], context: LayoutContext): Node {
        // Explicit comma islands and implicit record newlines produce the same field list.
        if (context === 'record' && kind === ',')
            children = children.flatMap((child) =>
                child.type === 'list' && child.kind === ',' ? child.children : [child],
            );
        return { type: 'list', kind, children, loc: children[0].loc, end: children.at(-1)!.end };
    }

    private join(gap: SourceGap, context: LayoutContext): ListKind {
        // Only colons remain as punctuation in sequence gaps. Commas and
        // semicolons have already become fixed list nodes in the reader.
        if (gap.separators.length) return ':';
        if (gap.text.includes('\n')) return context === 'record' ? ',' : '\n';
        // Comments separate atoms; a bare CR has the ordinary reader's historical behavior.
        return gap.text.replace(/\r/g, '').length ? ' ' : '';
    }

    private atom(node: SourceNode, parent: LayoutContext): Node {
        if (node.type === 'wrapper') {
            const context = this.wrapperContext(node, parent);
            const separators = sourceSeparators(node.child);
            const wrapper: Wrapper = {
                ...node,
                child: this.project(node.child, context),
                listPrecedence: layoutLevels[context],
                ...(separators.length ? { separators } : {}),
            };
            return wrapper;
        }
        if (node.type === 'list' && node.kind !== '"') return this.contents(node, parent)!;
        if (node.type === 'list' && node.kind === '"') {
            return {
                ...node,
                children: node.children.map((child) =>
                    child.type === 'id' ? child : this.contents(child, 'value')!,
                ),
            };
        }
        return node;
    }
}

/** Separator evidence for this container, excluding nested wrappers and strings. */
export function sourceSeparators(contents: SourceContents): SourceSeparator[] {
    if (contents.type === 'empty') return contents.gap.separators;
    if (contents.type === 'list')
        return [
            ...contents.separators,
            ...contents.children.flatMap(sourceSeparators).filter((sep) => sep.kind === ':'),
        ].sort((a, b) => a.loc - b.loc);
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
