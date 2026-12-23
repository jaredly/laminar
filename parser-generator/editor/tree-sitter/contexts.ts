// Contexts for lowering grammar rules to a context-free grammar over tokens and gap classes.
//
// The reader gives every gap between two atoms one class (newline, `;`, `,`, space, colon or
// tight), and a rule's `@layout` says how those classes nest. A rule can only match input whose gaps
// belong to some set of classes, and a list pattern of a kind that is not in that set cannot match.
// Lowering therefore specializes each rule by the set of gap classes that can occur inside its
// input, and gives each item of a list the classes that bind tighter than the list's own.
//
// This file holds what does not depend on the shape of a pattern: the class sets, the order of
// classes under each layout, and the table of specialized rules with its worklist and the merging
// of specializations that turn out identical. `lower.ts` applies them to patterns.

import { compileLayout, type LayoutLevel, type PatternKind } from '../../layout.ts';
import type { LayoutMetadata } from '../../grammar-lexer.ts';

/**
 * The class of the gap between two atoms. The reader names `;` and `,` through fixed lists and the
 * others through gaps in a sequence, but they all nest as a single order, which is what lowering
 * uses.
 */
export type GapClass = '\n' | ';' | ',' | ' ' | ':' | '';

/** Every class, in the one order that sets, keys and ids use. It is not the nesting order. */
export const GAP_CLASSES: readonly GapClass[] = ['\n', ';', ',', ' ', ':', ''];

const gapNames: Record<GapClass, string> = {
    '\n': 'newline',
    ';': 'semi',
    ',': 'comma',
    ' ': 'space',
    ':': 'colon',
    '': 'tight',
};

/** A set of gap classes, without duplicates, in `GAP_CLASSES` order. */
export type ClassSet = readonly GapClass[];

/** Every class: the context of a whole file, and of the contents of a wrapper. */
export const ALL_CLASSES: ClassSet = GAP_CLASSES;

export const classSet = (classes: Iterable<GapClass>): ClassSet => {
    const present = new Set(classes);
    return GAP_CLASSES.filter((cls) => present.has(cls));
};

export const hasAny = (set: ClassSet, classes: readonly GapClass[]): boolean =>
    classes.some((cls) => set.includes(cls));

/** A readable and identifier-safe name for a set, such as `space_colon_tight` or `all`. */
export const classSetName = (set: ClassSet): string =>
    set.length === GAP_CLASSES.length
        ? 'all'
        : set.length === 0
          ? 'none'
          : set.map((cls) => gapNames[cls]).join('_');

export const isGapClass = (kind: string): kind is GapClass =>
    (GAP_CLASSES as readonly string[]).includes(kind);

/** A problem with a layout, found while building its order. */
export class LayoutOrderError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'LayoutOrderError';
    }
}

/**
 * How the gap classes nest under one layout. `groups` run from the loosest to the tightest. A group
 * has several classes when the layout aliases them, and they split a list together.
 *
 * Newline, `;` and `,` have a fixed place, in that order, ahead of everything the layout names,
 * because the reader groups them before any layout is known. A layout that does not put newline
 * first and alone cannot be lowered: the reader's grouping would no longer agree with it.
 */
export type LayoutOrder = {
    readonly name: string;
    readonly groups: readonly (readonly GapClass[])[];
    /** The classes that split a list of this kind together with it. */
    group(kind: PatternKind): readonly GapClass[];
    /** The classes of `within` that bind tighter than a list of this kind. */
    tighter(kind: PatternKind, within: ClassSet): ClassSet;
    /** The classes of `within` that a list of this kind or anything tighter can hold. */
    inclusive(kind: PatternKind, within: ClassSet): ClassSet;
};

export function layoutOrder(name: string, levels: readonly LayoutLevel[]): LayoutOrder {
    let classes: readonly (readonly GapClass[])[];
    try {
        classes = compileLayout(levels).classes as readonly (readonly GapClass[])[];
    } catch (error) {
        throw new LayoutOrderError(`layout ${name}: ${(error as Error).message}`);
    }
    const first = classes[0];
    if (first.length !== 1 || first[0] !== '\n')
        throw new LayoutOrderError(
            `layout ${name} does not put newline first and alone, so the reader's order of newline, ";" and "," cannot hold under it`,
        );
    const groups: readonly (readonly GapClass[])[] = [['\n'], [';'], [','], ...classes.slice(1)];
    const indexOf = (kind: PatternKind): number => {
        const at = groups.findIndex((group) => (group as readonly string[]).includes(kind));
        if (at < 0) throw new LayoutOrderError(`${JSON.stringify(kind)} is not a gap class`);
        return at;
    };
    return {
        name,
        groups,
        group: (kind) => groups[indexOf(kind)],
        tighter: (kind, within) => {
            const at = indexOf(kind);
            return classSet(
                groups
                    .slice(at + 1)
                    .flat()
                    .filter((cls) => within.includes(cls)),
            );
        },
        inclusive: (kind, within) => {
            const at = indexOf(kind);
            return classSet(
                groups
                    .slice(at)
                    .flat()
                    .filter((cls) => within.includes(cls)),
            );
        },
    };
}

/** The layout of every rule: its own `@layout`, else the default, else the built-in default. */
export class RuleLayouts {
    private readonly orders = new Map<string, LayoutOrder>();
    private readonly ruleLayouts: Readonly<Record<string, string>>;
    private readonly fallback: LayoutOrder;

    constructor(metadata: LayoutMetadata) {
        for (const [name, levels] of Object.entries(metadata.layouts ?? {}))
            this.orders.set(name, layoutOrder(name, levels));
        this.ruleLayouts = metadata.ruleLayouts ?? {};
        const chosen = metadata.defaultLayout;
        if (chosen !== undefined) {
            const order = this.orders.get(chosen);
            if (!order) throw new LayoutOrderError(`unknown default layout: ${chosen}`);
            this.fallback = order;
        } else {
            this.fallback = layoutOrder('default', ['\n', ' ', ':']);
        }
        for (const [rule, name] of Object.entries(this.ruleLayouts))
            if (!this.orders.has(name))
                throw new LayoutOrderError(`rule ${rule} uses unknown layout ${name}`);
    }

    of(rule: string): LayoutOrder {
        const name = this.ruleLayouts[rule];
        return name === undefined ? this.fallback : this.orders.get(name)!;
    }
}

/**
 * What a specialized rule is for:
 * - `rule`: the rule matching any input of its classes.
 * - `single`: a repeat unit of `**R`, which is one entry of the caller's list read as a list of
 *   one item. Only `R`'s list alternatives take part.
 * - `multi`: a repeat unit of `**R` that holds two or more consecutive entries.
 */
export type SpecMode = 'rule' | 'single' | 'multi';

export type SpecKey = { rule: string; mode: SpecMode; classes: ClassSet };

/** A rule, a mode and a set of classes. Its id is a valid identifier and is unique in a table. */
export type Specialization = SpecKey & { id: string };

const modeSuffix: Record<SpecMode, string> = { rule: '', single: '_one', multi: '_run' };

/** The specialized rules of one lowering, found by following references from the entry. */
export class SpecializationTable {
    private readonly byId = new Map<string, Specialization>();
    private readonly order: Specialization[] = [];
    private cursor = 0;

    /** The id of the specialization of `rule` for input whose gaps are in `classes`. */
    request(rule: string, mode: SpecMode, classes: ClassSet): string {
        const id = `${rule}${modeSuffix[mode]}__${classSetName(classes)}`;
        const known = this.byId.get(id);
        if (known) {
            if (known.rule !== rule || known.mode !== mode)
                throw new Error(`rule names ${known.rule} and ${rule} give the same id ${id}`);
            return id;
        }
        const spec: Specialization = { id, rule, mode, classes };
        this.byId.set(id, spec);
        this.order.push(spec);
        return id;
    }

    /** The next specialization not handed out yet, in the order they were requested. */
    take(): Specialization | undefined {
        return this.order[this.cursor++];
    }

    get(id: string): Specialization {
        const spec = this.byId.get(id);
        if (!spec) throw new Error(`unknown specialization ${id}`);
        return spec;
    }

    /** Every specialization requested so far, in request order. */
    all(): Specialization[] {
        return [...this.order];
    }

    /**
     * Merge specializations that are identical. Two are identical when they specialize the same
     * rule in the same mode and their definitions are the same once references to identical
     * specializations are taken as equal. `signature` renders one definition, naming each reference
     * through `canon`. The merge starts from the coarsest partition and splits it until it is
     * stable, so it also merges specializations that refer to each other.
     *
     * Of each group the specialization with the most classes represents it, ties going to the
     * smaller id, so the result does not depend on request order. Returns each id's representative.
     */
    mergeEquivalent(
        ids: readonly string[],
        signature: (id: string, canon: (ref: string) => string) => string,
    ): Map<string, string> {
        const sorted = [...ids].sort();
        const cls = new Map<string, number>();
        let count = 0;
        const assign = (key: (id: string) => string) => {
            const seen = new Map<string, number>();
            const next = new Map<string, number>();
            for (const id of sorted) {
                const k = key(id);
                if (!seen.has(k)) seen.set(k, seen.size);
                next.set(id, seen.get(k)!);
            }
            cls.clear();
            for (const [id, n] of next) cls.set(id, n);
            const previous = count;
            count = seen.size;
            return count !== previous;
        };
        assign((id) => {
            const spec = this.get(id);
            return `${spec.rule}/${spec.mode}`;
        });
        const canon = (ref: string) => `#${cls.get(ref) ?? ref}`;
        while (assign((id) => `${cls.get(id)}|${signature(id, canon)}`));
        const representative = new Map<number, string>();
        const better = (a: string, b: string) => {
            const sa = this.get(a);
            const sb = this.get(b);
            return sa.classes.length !== sb.classes.length
                ? sa.classes.length > sb.classes.length
                : a < b;
        };
        for (const id of sorted) {
            const n = cls.get(id)!;
            const current = representative.get(n);
            if (current === undefined || better(id, current)) representative.set(n, id);
        }
        return new Map(sorted.map((id) => [id, representative.get(cls.get(id)!)!]));
    }
}
