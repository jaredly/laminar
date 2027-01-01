// What the items of one file (or one `rejects` block) refer to, and the order that puts
// each definition after the ones it needs. Only names are read here: nothing is checked.
import {
    isTypeDecl,
    type EffectTerm,
    type Decl,
    type FlatTopItem,
    type Linear,
    type TopItem,
    type Type,
    type TypeDecl,
} from './ast.ts';
import { captureUses } from './captures.ts';
import { walkerNames } from './where-clauses.ts';
import type { DocIndex } from './doc-comments.ts';
import { expandImpls, type ImplError, type Names, type Scope, type Expansion } from './impls.ts';
import { decodeDeclarationIdentity } from './identity.ts';
import { stronglyConnected } from './strongly-connected.ts';

export { stronglyConnected };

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

/**
 * The names an item uses that this file does not define, sorted. They are whatever an
 * enclosing scope, an import or the prelude provides; which is which is not known here.
 */
export type ExternalNames = {
    /** Value and lens uses. */
    values: string[];
    /** Every type name written, including type variables, which no scope defines. */
    types: string[];
    /** The `member` of each `receiver.member(args)` candidate, as written or as resolved. */
    methods: string[];
};

export type TypeNode = {
    name: string;
    item: TypeDecl;
    index: number;
    arity: number;
    linear: boolean;
    /** The types of this file that the declaration mentions, in source order. */
    types: number[];
    external: ExternalNames;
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
    external: ExternalNames;
};

/** An expression or test, which uses finished definitions and is never a part of a group. */
export type UseNode = {
    index: number;
    functions: number[];
    types: number[];
    external: ExternalNames;
};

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
    /** Each accepted `derive schema`, by the type's full local name. */
    schemaShapes?: ReadonlyMap<string, import('./schema-derive.ts').SchemaSummary>;
};

/** An alias for effects is a type the signature depends on. */
const effectAliases = (terms: readonly EffectTerm[], found: string[]): void => {
    for (const { name } of terms) if (!/^[a-z_]/.test(name.text)) found.push(name.text);
};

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
            effectAliases(type.effects ?? [], found);
            return;
        case 'mut':
            typeNames(type.value, found);
            return;
        case 'borrows':
            typeNames(type.result, found);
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
                if ('effects' in need) effectAliases(need.effects, found);
                else if ('rest' in need) typeNames(need.rest, found);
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
        if ((key === 'typ' || key === 'ann' || key === 'matchType') && value)
            typeNames(value as Type, found);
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
export function prepareFile(
    source: readonly TopItem[],
    outer?: Names,
    scope?: Scope,
    transform?: (expanded: Expansion) => Expansion,
    schemaImports?: ReadonlyMap<string, string>,
    schemaModule = true,
    /** The file's documentation index, for descriptions in generated schemas. */
    docs?: DocIndex,
    /** The members that the `where` clauses of values from outside the file require. */
    importedClauses: ReadonlyMap<string, readonly string[]> = new Map(),
    /** A compiler-supplied bundled module may add members to a prelude type. */
    preludeImpl = false,
): Prepared {
    const raw = expandImpls(source, outer, scope, schemaImports, schemaModule, docs, preludeImpl);
    const expanded = transform ? transform(raw) : raw;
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
    /** The names of `found` that `table` does not define. */
    const outside = (found: Iterable<string>, table: ReadonlyMap<string, number>): string[] =>
        [...new Set([...found].filter((name) => !table.has(name)))].sort();
    /** Whether `name` is a member of a type: `T.m`, or an identity whose path is nested. */
    const isMemberName = (name: string): boolean => {
        const identity = decodeDeclarationIdentity(name);
        return identity ? identity.path.length > 1 : name.includes('.');
    };
    /**
     * Members by the name written after their dot. A call `x.m(a)` may name a member whose
     * type is not known while this graph is built, so it contributes an edge to every local
     * member called `m`; the group may only grow.
     */
    const memberShort = new Map<string, number[]>();
    for (const { item, index } of items) {
        if (item.type !== 'fn' || !item.name || !isMemberName(item.name)) continue;
        if (functionIndex.get(item.name) !== index) continue;
        const short = item.name.slice(item.name.lastIndexOf('.') + 1);
        memberShort.set(short, [...(memberShort.get(short) ?? []), index]);
    }
    /** The members each function with a `where` clause requires of the types it is used at. */
    const clauses = new Map<string, readonly string[]>([
        ...importedClauses,
        ...items.flatMap(({ item, pending }) =>
            item.type === 'fn' && item.name && pending?.constraints
                ? [[item.name, pending.constraints.map((c) => c.member.text)] as const]
                : [],
        ),
    ]);
    const shortName = (name: string) => name.slice(name.lastIndexOf('.') + 1);
    /** What each function uses, through itself: it binds its parameters but not its name. */
    const ownUses = new Map<Linear, ReturnType<typeof captureUses>>();
    const usesOf = (item: Linear) => {
        let found = ownUses.get(item);
        if (!found) ownUses.set(item, (found = captureUses(item, new Set())));
        return found;
    };
    // A function with no signature may be given a clause for the walker of each loop in it, and
    // of each such clause of what it uses (docs/done/for-loops-plan.md, Generic functions).
    const unsigned = items.flatMap(({ item, pending }) =>
        item.type === 'fn' && item.name && !pending ? [{ name: item.name, item }] : [],
    );
    for (let changed = true; changed;) {
        changed = false;
        const ofMembers = new Map<string, Set<string>>();
        for (const [name, required] of clauses)
            if (isMemberName(name)) {
                const short = shortName(name);
                const held = ofMembers.get(short) ?? new Set();
                required.forEach((m) => held.add(m));
                ofMembers.set(short, held);
            }
        for (const { name, item } of unsigned) {
            const { values, candidates, loops } = usesOf(item);
            const held = clauses.get(name) ?? [];
            const found = new Set([...held, ...loops]);
            for (const used of values)
                clauses.get(used)?.forEach((m) => walkerNames.has(m) && found.add(m));
            for (const used of candidates)
                ofMembers.get(shortName(used))?.forEach((m) => walkerNames.has(m) && found.add(m));
            if (found.size === held.length) continue;
            clauses.set(name, [...found]);
            changed = true;
        }
    }
    /** As `clauses`, for every member written with one name after its dot. */
    const memberClauses = new Map<string, string[]>();
    for (const [name, required] of clauses)
        if (isMemberName(name)) {
            const short = shortName(name);
            memberClauses.set(short, [...(memberClauses.get(short) ?? []), ...required]);
        }
    /**
     * The members that using `values` and calling `candidates` may select without naming
     * them. A member selected for a clause may have a clause of its own, and so on.
     */
    const requiredMembers = (values: string[], candidates: Iterable<string>): Set<string> => {
        const found = new Set(values.flatMap((name) => clauses.get(name) ?? []));
        for (const name of candidates)
            memberClauses.get(shortName(name))?.forEach((m) => found.add(m));
        // A set's iteration visits what is added to it on the way.
        for (const name of found) memberClauses.get(name)?.forEach((m) => found.add(m));
        return found;
    };
    /**
     * What `body` refers to where `bound` does not hide it: the functions of this file, and
     * the names of values and members it uses that no function here defines.
     */
    const references = (
        body: Linear,
    ): { functions: number[]; values: string[]; methods: string[] } => {
        const { values, lenses, candidates } = usesOf(body);
        const used = [...values, ...lenses];
        const found = new Set(resolve(used, functionIndex));
        const methods = new Set([...candidates, ...requiredMembers(used, candidates)]);
        for (const method of methods)
            for (const index of memberShort.get(shortName(method)) ?? []) found.add(index);
        return {
            functions: [...found].sort((a, b) => a - b),
            values: outside(used, functionIndex),
            methods: [...methods].sort(),
        };
    };

    const types = new Map<number, TypeNode>(),
        functions = new Map<number, FunctionNode>(),
        uses = new Map<number, UseNode>();
    /** The type that a member is of, or a type itself, as the parts of its name. */
    const path = (name: string): string => decodeDeclarationIdentity(name)?.path.join('.') ?? name;
    /**
     * What a derived `compare` needs: the `compare` of the types of this file that its type is
     * made of. Naming them keeps unrelated `compare` members out of its recursion group, where
     * they would all be checked at one type each.
     */
    const derivedReferences = (name: string): number[] => {
        const whole = path(name);
        const owner = whole.slice(0, whole.lastIndexOf('.'));
        const members = new Map(
            (memberShort.get(shortName(name)) ?? []).map((index) => {
                const member = path((items[index]!.item as Function).name!);
                return [member.slice(0, member.lastIndexOf('.')), index];
            }),
        );
        const found = new Set<number>(),
            seen = new Set<string>();
        const visit = (declared: TypeDecl) => {
            const names: string[] = [];
            typeNames(declared.type === 'nominal' ? declared.backing : declared.alias, names);
            for (const used of names) {
                const index = typeIndex.get(used);
                if (index === undefined || seen.has(used)) continue;
                seen.add(used);
                const next = items[index]!.item as TypeDecl;
                // An alias is what it stands for. A nominal type answers for its own parts.
                if (next.type === 'type-alias') visit(next);
                else {
                    const member = members.get(path(used));
                    if (member !== undefined) found.add(member);
                }
            }
        };
        for (const [type, index] of typeIndex)
            if (path(type) === owner) visit(items[index]!.item as TypeDecl);
        return [...found].sort((a, b) => a - b);
    };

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
                external: { values: [], types: outside(found, typeIndex), methods: [] },
            });
            continue;
        }
        if (pending && item.type !== 'test') {
            typeNames(pending.ann, found);
            pending.constraints?.forEach((c) => typeNames(c.ann, found));
        }
        if (item.type === 'test') {
            expressionTypeNames(item.body, found);
            const used = references(item.body);
            uses.set(index, {
                index,
                functions: used.functions,
                types: resolve(found, typeIndex),
                external: {
                    values: used.values,
                    types: outside(found, typeIndex),
                    methods: used.methods,
                },
            });
            continue;
        }
        expressionTypeNames(item, found);
        if (item.type !== 'fn' || !item.name) {
            const used = references(item);
            uses.set(index, {
                index,
                functions: used.functions,
                types: resolve(found, typeIndex),
                external: {
                    values: used.values,
                    types: outside(found, typeIndex),
                    methods: used.methods,
                },
            });
            continue;
        }
        const own = references(item);
        // A second definition of a name waits for the first, which it is compared with.
        const first = functionIndex.get(item.name)!;
        functions.set(index, {
            name: item.name,
            item,
            ...(pending ? { declaration: pending } : {}),
            index,
            functions:
                first !== index
                    ? resolve([item.name], functionIndex)
                    : item.derivedOrd
                      ? derivedReferences(item.name)
                      : own.functions,
            types: resolve(found, typeIndex),
            external: {
                values: own.values,
                types: outside(found, typeIndex),
                methods: own.methods,
            },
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
        ...(expanded.schemaShapes ? { schemaShapes: expanded.schemaShapes } : {}),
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
