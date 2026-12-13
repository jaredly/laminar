import type { ListKind } from './lexer.ts';

export type LayoutKind = '\n' | ' ' | ':' | '';
/**
 * What a grammar pattern or a layout operation can name as a list: a gap class of a source
 * sequence, or a fixed list or string. Input nodes have only `ListKind` lists (`,`, `;`, `"`);
 * layout kinds describe sequence boundaries and have no node of their own.
 */
export type PatternKind = LayoutKind | ListKind;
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
export function canonicalKind(layout: CompiledLayout, kind: PatternKind): PatternKind {
    return Object.hasOwn(layout.canonical, kind) ? layout.canonical[kind as LayoutKind] : kind;
}

/** Fixed punctuation retains its historical ordering; layout separators use compiled ranks. */
export function layoutLevel(layout: CompiledLayout, kind: PatternKind): number {
    // Fixed-list islands sit immediately inside newline, as in the reader.
    if (kind === ';') return layout.ranks['\n'] * 3 + 1;
    if (kind === ',') return layout.ranks['\n'] * 3 + 2;
    return Object.hasOwn(layout.ranks, kind) ? layout.ranks[kind as LayoutKind] * 3 : Infinity;
}
