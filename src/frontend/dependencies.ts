// What the items of one file (or one `rejects` block) refer to, and the order that puts
// each definition after the ones it needs. Only names are read here: nothing is checked.
import {
    isTypeDecl,
    type Decl,
    type FlatTopItem,
    type Linear,
    type TopItem,
    type Type,
    type TypeDecl,
} from './ast.ts';
import { captureUses } from './captures.ts';
import { expandImpls, type ImplError, type Names } from './impls.ts';

type Function = Linear & { type: 'fn' };

/** One item, with the signature that is waiting for a function when it is reached. */
export type PreparedItem<Item extends FlatTopItem = FlatTopItem> = {
    item: Item;
    /** Its position among the items, which stays the same in whatever order they check. */
    index: number;
    /**
     * A signature is for the next function or expression. A type, a `rejects` block or
     * another signature leaves it waiting; each caller says whether that is allowed.
     */
    pending?: Decl;
};

export type TypeNode = {
    name: string;
    item: TypeDecl;
    index: number;
    arity: number;
    linear: boolean;
    /** The types of this file that the declaration mentions, in source order. */
    types: number[];
};

export type FunctionNode = {
    name: string;
    item: Function;
    declaration?: Decl;
    index: number;
    /** The functions of this file it refers to, whether or not it calls them. */
    functions: number[];
    /** The types of this file named by its signature, annotations and constructors. */
    types: number[];
};

/** An expression or test, which uses finished definitions and is never a part of a group. */
export type UseNode = { index: number; functions: number[]; types: number[] };

export type Prepared = {
    /** Every item in source order, with each `impl` replaced by its members. */
    items: PreparedItem[];
    /** For each item, the position of the item it was written as, or in. */
    sources: number[];
    /** What is wrong with the `impl`s, in the order of the source. */
    errors: ImplError[];
    /** What these items declare, which a `rejects` block takes as its outer scope. */
    names: Names;
    /** The signature still waiting at the end, which nothing implements. */
    orphan?: Decl;
    /** By item index. */
    types: ReadonlyMap<number, TypeNode>;
    functions: ReadonlyMap<number, FunctionNode>;
    uses: ReadonlyMap<number, UseNode>;
    /** Types that refer to each other, each group after the ones it refers to. */
    typeGroups: TypeNode[][];
    /** Functions that refer to each other, each group after the ones it refers to. */
    functionGroups: FunctionNode[][];
};

/**
 * The strongly connected components of a graph whose nodes are `0` to `size - 1`. A
 * component follows every component it has an edge to. Where that leaves a choice, the one
 * with the earliest node comes first, and the nodes of a component are in order.
 */
export function stronglyConnected(
    size: number,
    edges: (node: number) => readonly number[],
): number[][] {
    // Tarjan's algorithm, with its own stack so that a long chain cannot overflow.
    const order = new Array<number>(size).fill(-1),
        low = new Array<number>(size).fill(0),
        component = new Array<number>(size).fill(-1),
        open: number[] = [],
        components: number[][] = [];
    let next = 0;
    for (let start = 0; start < size; start++) {
        if (order[start] >= 0) continue;
        const stack: { node: number; edges: readonly number[]; at: number }[] = [];
        const enter = (node: number) => {
            order[node] = low[node] = next++;
            open.push(node);
            stack.push({ node, edges: edges(node), at: 0 });
        };
        enter(start);
        while (stack.length) {
            const frame = stack[stack.length - 1]!;
            if (frame.at < frame.edges.length) {
                const to = frame.edges[frame.at++]!;
                if (order[to] < 0) enter(to);
                else if (component[to] < 0)
                    low[frame.node] = Math.min(low[frame.node]!, order[to]!);
                continue;
            }
            stack.pop();
            const parent = stack[stack.length - 1];
            if (parent) low[parent.node] = Math.min(low[parent.node]!, low[frame.node]!);
            if (low[frame.node] !== order[frame.node]) continue;
            const members = open.splice(open.lastIndexOf(frame.node));
            for (const node of members) component[node] = components.length;
            components.push(members.sort((a, b) => a - b));
        }
    }
    // Order the components again: source order wherever the edges allow either.
    const waiting = components.map(() => new Set<number>()),
        dependents = components.map(() => new Set<number>());
    for (let node = 0; node < size; node++)
        for (const to of edges(node)) {
            const [a, b] = [component[node]!, component[to]!];
            if (a === b) continue;
            waiting[a]!.add(b);
            dependents[b]!.add(a);
        }
    const ready = components.flatMap((_, i) => (waiting[i]!.size ? [] : [i]));
    const result: number[][] = [];
    while (ready.length) {
        let best = 0;
        for (let i = 1; i < ready.length; i++)
            if (components[ready[i]!]![0]! < components[ready[best]!]![0]!) best = i;
        const [done] = ready.splice(best, 1);
        result.push(components[done!]!);
        for (const dependent of dependents[done!]!) {
            waiting[dependent]!.delete(done!);
            if (!waiting[dependent]!.size) ready.push(dependent);
        }
    }
    return result;
}

/** Every type name written in a type. Whether it is a type or a variable is not said. */
export function typeNames(type: Type, found: string[]): void {
    switch (type.type) {
        case 'id':
            found.push(type.text);
            return;
        case 'constr':
            found.push(type.name.text);
            type.args?.forEach((a) => typeNames(a, found));
            return;
        case 'lens':
            typeNames(type.left, found);
            if (type.right) typeNames(type.right, found);
            return;
        case 'mut':
            typeNames(type.value, found);
            return;
        case 'tuple':
            type.items.forEach((v) => typeNames(v, found));
            return;
        case 'record':
            type.fields.forEach((f) => typeNames(f.type, found));
            if (type.rest) typeNames(type.rest, found);
            return;
        case 'union':
            type.cases.forEach((c) => c.args.forEach((a) => typeNames(a, found)));
            if (type.rest) typeNames(type.rest, found);
            return;
        case 'fn':
            type.args.forEach((a) => typeNames(a, found));
            type.needs?.forEach((need) => {
                if ('rest' in need) typeNames(need.rest, found);
                else typeNames('name' in need ? need.type : need.include, found);
            });
            typeNames(type.body, found);
            return;
    }
}

/**
 * The type names an expression writes: in annotations, and where a constructor or pattern
 * says which type it is of. A bare tag names none.
 */
function expressionTypeNames(tree: unknown, found: string[]): void {
    if (!tree || typeof tree !== 'object') return;
    if (Array.isArray(tree)) {
        tree.forEach((v) => expressionTypeNames(v, found));
        return;
    }
    const node = tree as { type?: unknown; name?: unknown; of?: { text: string }; wrapper?: true };
    if (node.type === 'constructor') {
        if (node.of) found.push(node.of.text);
        else if (node.wrapper) found.push(node.name as string);
    }
    for (const [key, value] of Object.entries(tree)) {
        if ((key === 'typ' || key === 'ann') && value) typeNames(value as Type, found);
        else expressionTypeNames(value, found);
    }
}

/** Pair each item with the signature waiting for it, by the rules the parser attaches them by. */
export function attachSignatures<Item extends FlatTopItem>(
    items: readonly Item[],
): { items: PreparedItem<Item>[]; orphan?: Decl } {
    let pending: Decl | undefined;
    const attached = items.map((item, index): PreparedItem<Item> => {
        const result = { item, index, ...(pending ? { pending } : {}) };
        if (item.type === 'decl') pending = item;
        else if (!isTypeDecl(item) && item.type !== 'rejects') pending = undefined;
        return result;
    });
    return { items: attached, ...(pending ? { orphan: pending } : {}) };
}

/**
 * Collect what a file declares and refers to. A `rejects` block is a file of its own: it
 * gets no node here, and nothing in it is an edge of this graph. `impl`s are expanded
 * first, and every index is a position among the items that result. `outer` is what an
 * enclosing scope declares.
 */
export function prepareFile(source: readonly TopItem[], outer?: Names): Prepared {
    const expanded = expandImpls(source, outer);
    const { items, orphan } = attachSignatures(expanded.items);
    // A name is its first declaration. A later one is refused when it is checked.
    const typeIndex = new Map<string, number>(),
        functionIndex = new Map<string, number>();
    for (const { item, index } of items) {
        if (isTypeDecl(item)) {
            if (!typeIndex.has(item.name.text)) typeIndex.set(item.name.text, index);
        } else if (item.type === 'fn' && item.name) {
            if (!functionIndex.has(item.name)) functionIndex.set(item.name, index);
        }
    }
    const resolve = (found: Iterable<string>, table: ReadonlyMap<string, number>): number[] =>
        [
            ...new Set(
                [...found].flatMap((name) => {
                    const index = table.get(name);
                    return index === undefined ? [] : [index];
                }),
            ),
        ].sort((a, b) => a - b);
    /** The functions `body` refers to where `bound` does not hide them. */
    const references = (body: Linear, bound: Set<string>): number[] => {
        const { values, lenses } = captureUses(body, bound);
        return resolve([...values, ...lenses], functionIndex);
    };

    const types = new Map<number, TypeNode>(),
        functions = new Map<number, FunctionNode>(),
        uses = new Map<number, UseNode>();
    for (const { item, index, pending } of items) {
        if (item.type === 'decl' || item.type === 'rejects') continue;
        const found: string[] = [];
        if (isTypeDecl(item)) {
            typeNames(item.type === 'nominal' ? item.backing : item.alias, found);
            const first = typeIndex.get(item.name.text)!;
            types.set(index, {
                name: item.name.text,
                item,
                index,
                arity: item.args?.length ?? 0,
                linear: !!item.linear,
                // As for functions, a second declaration waits for the first.
                types: resolve(found, typeIndex).concat(first === index ? [] : [first]),
            });
            continue;
        }
        if (pending && item.type !== 'test') typeNames(pending.ann, found);
        if (item.type === 'test') {
            expressionTypeNames(item.body, found);
            uses.set(index, {
                index,
                functions: references(item.body, new Set()),
                types: resolve(found, typeIndex),
            });
            continue;
        }
        expressionTypeNames(item, found);
        if (item.type !== 'fn' || !item.name) {
            uses.set(index, {
                index,
                functions: references(item, new Set()),
                types: resolve(found, typeIndex),
            });
            continue;
        }
        // Through the function itself, which binds its parameters but not its name.
        const own = references(item, new Set());
        // A second definition of a name waits for the first, which it is compared with.
        const first = functionIndex.get(item.name)!;
        functions.set(index, {
            name: item.name,
            item,
            ...(pending ? { declaration: pending } : {}),
            index,
            functions: first === index ? own : resolve([item.name], functionIndex),
            types: resolve(found, typeIndex),
        });
    }

    const groups = <Node extends { index: number }>(
        nodes: ReadonlyMap<number, Node>,
        edges: (node: Node) => number[],
    ): Node[][] => {
        const list = [...nodes.values()];
        const position = new Map(list.map((node, i) => [node.index, i]));
        return stronglyConnected(list.length, (i) =>
            edges(list[i]!).map((index) => position.get(index)!),
        ).map((members) => members.map((i) => list[i]!));
    };
    return {
        items,
        sources: expanded.sources,
        errors: expanded.errors,
        names: expanded.names,
        ...(orphan ? { orphan } : {}),
        types,
        functions,
        uses,
        typeGroups: groups(types, (node) => node.types),
        functionGroups: groups(functions, (node) => node.functions),
    };
}

/** One step of checking a file: a group, or an expression or test on its own. */
export type Unit = {
    /** The items checked in this step. */
    indices: number[];
    /** The items it refers to, some of which may be its own. */
    needs: number[];
} & (
    | { kind: 'types'; types: TypeNode[] }
    | { kind: 'functions'; functions: FunctionNode[] }
    | { kind: 'use'; entry: PreparedItem }
);

/**
 * The order to check a file in, which puts every step after those it refers to: types, then
 * functions, then expressions and tests as they are written. That is only the order of
 * checking: expressions still run in the order of the file.
 */
export function checkingOrder(prepared: Prepared): Unit[] {
    const unit = (nodes: readonly { index: number }[], needs: number[]) => ({
        indices: nodes.map((n) => n.index),
        needs,
    });
    return [
        ...prepared.typeGroups.map((types) => ({
            kind: 'types' as const,
            types,
            ...unit(
                types,
                types.flatMap((t) => t.types),
            ),
        })),
        ...prepared.functionGroups.map((functions) => ({
            kind: 'functions' as const,
            functions,
            ...unit(
                functions,
                functions.flatMap((f) => [...f.functions, ...f.types]),
            ),
        })),
        ...prepared.items.flatMap((entry) => {
            const use = prepared.uses.get(entry.index);
            return use
                ? [
                      {
                          kind: 'use' as const,
                          entry,
                          ...unit([use], [...use.functions, ...use.types]),
                      },
                  ]
                : [];
        }),
    ];
}

/**
 * The definitions of a file that a `rejects` block at position `at` does not see: those
 * written after it under a name it declares for itself, and whatever refers to one of them.
 * The members of a type go with it.
 * The ones above it are taken, as a name is anywhere else in the file.
 */
export function hiddenFrom(
    file: Prepared,
    at: number,
    block: Prepared,
): { values: Set<string>; types: Set<string> } {
    const typeNames = new Set([...block.types.values()].map((t) => t.name)),
        // Those at the top count even where they are refused, as a constant that is made
        // of one of the file's is when the block is read on its own.
        valueNames = new Set([
            ...[...block.functions.values()].map((f) => f.name),
            ...block.names.values.keys(),
        ]);
    const hidden = new Set(
        [
            ...[...file.types.values()].filter((t) => typeNames.has(t.name)),
            ...[...file.functions.values()].filter((f) => valueNames.has(f.name)),
        ]
            .filter((node) => node.index > at)
            .map((node) => node.index),
    );
    const typeIndices = new Map([...file.types.values()].map((t) => [t.name, t.index]));
    /** The type that a member such as `Point.add` or `Point.Bounds` is of. */
    const owner = (name: string): number[] => {
        const dot = name.lastIndexOf('.');
        const index = dot < 0 ? undefined : typeIndices.get(name.slice(0, dot));
        return index === undefined ? [] : [index];
    };
    const nodes = [
        // A nested type goes with its parent, and so do the types and members within it.
        ...[...file.types.values()].map((t) => ({ ...t, needs: [...t.types, ...owner(t.name)] })),
        ...[...file.functions.values()].map((f) => ({
            ...f,
            needs: [...f.functions, ...f.types, ...owner(f.name)],
        })),
    ];
    for (let size = -1; size !== hidden.size;) {
        size = hidden.size;
        for (const node of nodes)
            if (node.needs.some((index) => hidden.has(index))) hidden.add(node.index);
    }
    const named = (table: ReadonlyMap<number, { name: string }>) =>
        new Set([...table].flatMap(([index, node]) => (hidden.has(index) ? [node.name] : [])));
    return { values: named(file.functions), types: named(file.types) };
}

/** What a `rejects` block sees of the names a file declares, without those it hides. */
export function outerScope(
    names: Names,
    hidden: { values: Set<string>; types: Set<string> },
): Names {
    const without = (table: ReadonlyMap<string, number>, gone: Set<string>) =>
        new Map([...table].filter(([name]) => !gone.has(name)));
    return {
        types: without(names.types, hidden.types),
        values: without(names.values, hidden.values),
        members: without(names.members, hidden.values),
        constants: new Set([...names.constants].filter((name) => !hidden.values.has(name))),
    };
}
