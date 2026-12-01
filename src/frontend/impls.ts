// An `impl` is name resolution, so it is removed before anything else looks at a file. Each
// member becomes a definition whose name is the string `Type.member`, and each reference is
// rewritten to the full name it resolves to. No name in the source can contain a dot, so
// these collide with nothing the programmer writes. Nothing is checked here beyond the
// rules of `impl` itself.
import {
    isTypeDecl,
    names,
    type Decl,
    type FlatTopItem,
    type Id,
    type ImplItem,
    type Lens,
    type Linear,
    type LinearCase,
    type LensCase,
    type Pat,
    type RecordItem,
    type Term,
    type TopItem,
    type Type,
    type TypeDecl,
} from './ast.ts';
import { similarName } from './similar-name.ts';
import { isBuiltinTypeName, isPreludeTypeName } from './type-names.ts';
import { TypeDiagnostic } from './types.ts';

/** What a file declares by name, each with where it is first declared. */
export type Names = {
    /** The types at the top of the file, and the nested ones by their full names. */
    types: ReadonlyMap<string, number>;
    /** The definitions at the top of the file. */
    values: ReadonlyMap<string, number>;
    /** The members of every `impl`, by their full names. */
    members: ReadonlyMap<string, number>;
};
export const noNames: Names = { types: new Map(), values: new Map(), members: new Map() };

/** Something wrong with an `impl`, and what it left out of the program. */
export type ImplError = {
    error: TypeDiagnostic;
    /** The position, among the items as written, of the item that is refused. */
    source: number;
    /** What is not defined because of it, whose uses say nothing more. */
    lost: { values: string[]; types: string[] };
};

export type Expansion = {
    /** The items with each `impl` replaced by its members, in the order of the source. */
    items: FlatTopItem[];
    /** For each of `items`, the position of the item it was written as, or in. */
    sources: number[];
    /** In the order of the source. */
    errors: ImplError[];
    names: Names;
};

/** What each plain name of a member means, where it is visible. */
export type Scope = {
    values: ReadonlyMap<string, string>;
    types: ReadonlyMap<string, string>;
};
const noScope: Scope = { values: new Map(), types: new Map() };

/** The file, or an `impl`, and what a block nested in it can see. */
type Block = {
    /** What the full name of a type declared here starts with: `''`, or `Point.`. */
    prefix: string;
    /** The types declared right here, by their plain names. */
    types: ReadonlyMap<string, TypeDecl>;
    /** The types declared here whose names are refused. */
    refused: ReadonlySet<string>;
    scope: Scope;
    /** The members of this `impl` and those around it, with where each is declared. */
    members: { values: ReadonlyMap<string, number>; types: ReadonlyMap<string, number> };
    /** The plain names of the types declared in the scopes around this one. */
    outerTypes: ReadonlySet<string>;
};

type Lost = { values: string[]; types: string[] };

/**
 * Replace each `impl` with its members. `outer` is what an enclosing scope declares: for a
 * `rejects` block, the names of the file that it sees.
 */
export function expandImpls(source: readonly TopItem[], outer: Names = noNames): Expansion {
    const types = new Map<string, TypeDecl>(),
        values = new Map<string, number>(),
        members = new Map<string, number>(),
        /** The nested types that are defined, by their full names. */
        nested = new Map<string, number>();
    for (const item of source) {
        if (isTypeDecl(item)) {
            if (!types.has(item.name.text)) types.set(item.name.text, item);
        } else if (item.type === 'fn' && item.name) {
            if (!values.has(item.name)) values.set(item.name, item.loc);
        }
    }
    const errors: ImplError[] = [];
    const refuse = (error: TypeDiagnostic, source: number, lost: Partial<Lost> = {}) =>
        errors.push({ error, source, lost: { values: [], types: [], ...lost } });

    /** Each item of the result, with where it came from. */
    let output: { item: FlatTopItem; source: number }[] = [];
    /** The signatures at the top of the file that are still waiting for what comes next. */
    let waiting: { item: FlatTopItem; source: number }[] = [];
    /** The first `impl` of each type, by its full name. */
    const implemented = new Map<string, number>();

    const file: Block = {
        prefix: '',
        types,
        refused: new Set(),
        scope: noScope,
        members: { values: new Map(), types: new Map() },
        outerTypes: new Set(),
    };

    /** Why `impl`, written in `block`, cannot be given to the type it names, if it cannot. */
    const refusal = (impl: ImplItem, block: Block): TypeDiagnostic | undefined => {
        const name = impl.name.text,
            full = block.prefix + name,
            declared = block.types.get(name);
        if (!declared) {
            const meant = similarName(name, block.types.keys());
            const why =
                block.outerTypes.has(name) || outer.types.has(name)
                    ? `\`${name}\` is declared in an outer scope, and an \`impl\` goes in the same scope as its \`type\``
                    : isBuiltinTypeName(name)
                      ? `\`${name}\` is a built-in type, so it cannot have an \`impl\``
                      : isPreludeTypeName(name)
                        ? `\`${name}\` is a type of the prelude, so it cannot have an \`impl\``
                        : `No type \`${name}\` is declared here, so it cannot have an \`impl\`${meant ? `. Did you mean ${meant}?` : ''}`;
            return new TypeDiagnostic('impl-without-type', impl.loc, why);
        }
        if (declared.type === 'type-alias') {
            const error = new TypeDiagnostic(
                'impl-alias',
                impl.loc,
                `\`${full}\` is an alias, which is not a type of its own, so it cannot have an \`impl\``,
            );
            error.related.push({ loc: declared.loc, label: 'the alias is declared here' });
            error.help.push('declare it with `:=` to make it a type of its own');
            return error;
        }
        const first = implemented.get(full);
        if (first === undefined) return undefined;
        const error = new TypeDiagnostic(
            'duplicate-impl',
            impl.loc,
            `There is already an \`impl ${full}\``,
        );
        error.related.push({ loc: first, label: 'the first one is here' });
        error.help.push('put all the members in one `impl`');
        return error;
    };

    const orphan = (declaration: Decl, source: number) =>
        refuse(
            new TypeDiagnostic(
                'orphan-declaration',
                declaration.loc,
                'Declaration has no implementation',
            ),
            source,
        );

    /**
     * Why a member called `name` would silently capture what its plain name already means,
     * if it would. Values and types have their own names.
     */
    const shadowing = (
        kind: 'values' | 'types',
        name: string,
        full: string,
        loc: number,
        around: Block,
    ): TypeDiagnostic | undefined => {
        const top =
            kind === 'values'
                ? (values.get(name) ?? outer.values.get(name))
                : (types.get(name)?.loc ?? outer.types.get(name));
        const shadowed = top ?? around.members[kind].get(name);
        if (shadowed === undefined) return undefined;
        const error = new TypeDiagnostic(
            'member-shadows',
            loc,
            top !== undefined
                ? `The member \`${full}\` would hide the top-level \`${name}\` inside its \`impl\``
                : `The member \`${full}\` would hide the member \`${around.scope[kind].get(name)}\` of an enclosing \`impl\``,
        );
        error.related.push({
            loc: shadowed,
            label: `the ${top !== undefined ? 'top-level' : 'enclosing'} one is here`,
        });
        error.help.push('rename one of them');
        return error;
    };

    /** Why a type cannot be declared in an `impl` under this name, if it cannot. */
    const typeNameRefusal = (declared: TypeDecl, full: string): TypeDiagnostic | undefined => {
        const name = declared.name.text;
        const why =
            isBuiltinTypeName(name) || isPreludeTypeName(name)
                ? `A nested type cannot be called \`${name}\`, which would change what a plain \`${name}\` means in its \`impl\``
                : /^[A-Z]/.test(name)
                  ? undefined
                  : `The name of a nested type starts with a capital letter, since \`${full}\` would be read as a value`;
        return why === undefined
            ? undefined
            : new TypeDiagnostic('type-name-case', declared.name.loc, why);
    };

    /** The block that `impl` opens inside `around`, and which of its types are refused. */
    const open = (impl: ImplItem, full: string, around: Block) => {
        const prefix = `${full}.`;
        const declared = new Map<string, TypeDecl>(),
            refusals = new Map<TypeDecl, TypeDiagnostic>(),
            refused = new Set<string>();
        const scope = {
                values: new Map(around.scope.values),
                types: new Map(around.scope.types),
            },
            own = { values: new Map<string, number>(), types: new Map<string, number>() };
        // Order within a block does not matter, so all of its names come first.
        for (const item of impl.items) {
            if (item.type === 'fn' && item.name) {
                scope.values.set(item.name, prefix + item.name);
                if (!own.values.has(item.name)) own.values.set(item.name, item.loc);
            } else if (isTypeDecl(item)) {
                const name = item.name.text;
                const first = !declared.has(name);
                if (first) declared.set(name, item);
                const misnamed = typeNameRefusal(item, prefix + name);
                const error =
                    misnamed ?? shadowing('types', name, prefix + name, item.name.loc, around);
                if (error) {
                    refusals.set(item, error);
                    if (first) refused.add(name);
                }
                // A built-in name that is refused goes on meaning the built-in.
                if (isBuiltinTypeName(name) || isPreludeTypeName(name)) continue;
                scope.types.set(name, prefix + name);
                if (!own.types.has(name)) own.types.set(name, item.name.loc);
            }
        }
        const block: Block = {
            prefix,
            types: declared,
            refused,
            scope,
            members: {
                values: new Map([...around.members.values, ...own.values]),
                types: new Map([...around.members.types, ...own.types]),
            },
            outerTypes: new Set([...around.outerTypes, ...around.types.keys()]),
        };
        return { block, refusals };
    };

    /** `around` is the block `impl` is written in, and `source` the item of the file it is in. */
    const expand = (impl: ImplItem, around: Block, source: number): void => {
        const type = around.prefix + impl.name.text;
        // The type is refused already, and its `impl` goes with it.
        if (around.refused.has(impl.name.text)) {
            refusedImpls.push({ type, lost: definedBy(impl, type) });
            return;
        }
        const refused = refusal(impl, around);
        if (refused) {
            refuse(refused, source, definedBy(impl, type));
            return;
        }
        implemented.set(type, impl.loc);
        const { block, refusals } = open(impl, type, around);
        for (const item of impl.items)
            if (item.type === 'fn' && item.name && !members.has(block.prefix + item.name))
                members.set(block.prefix + item.name, item.loc);
        // A signature is for the function right after it, in this block.
        let pending: Decl | undefined;
        const interrupt = () => {
            if (pending) orphan(pending, source);
            pending = undefined;
        };
        for (const item of impl.items) {
            if (item.type === 'decl') {
                interrupt();
                pending = item;
            } else if (isTypeDecl(item)) {
                interrupt();
                const full = block.prefix + item.name.text;
                const error = refusals.get(item);
                if (error) refuse(error, source, { types: [full] });
                else {
                    if (!nested.has(full)) nested.set(full, item.name.loc);
                    output.push({ item: resolveDecl(item, full, block.scope.types), source });
                }
            } else if (item.type === 'impl') {
                interrupt();
                expand(item, block, source);
            } else if (item.type !== 'fn' || !item.name) {
                // The refused item takes any signature waiting for it along.
                pending = undefined;
                const error = new TypeDiagnostic(
                    'impl-item',
                    item.loc,
                    item.type === 'fn'
                        ? 'A function in an `impl` needs a name'
                        : 'An expression cannot be written in an `impl`',
                );
                error.help.push('an `impl` holds signatures, named functions, types and `impl`s');
                refuse(error, source);
            } else {
                const name = block.prefix + item.name;
                const shadowed = shadowing('values', item.name, name, item.loc, around);
                if (shadowed) {
                    pending = undefined;
                    refuse(shadowed, source, { values: [name] });
                    continue;
                }
                if (pending)
                    output.push({
                        item: {
                            ...pending,
                            name: { ...pending.name, text: block.prefix + pending.name.text },
                            ann: resolveType(pending.ann, block.scope.types),
                        },
                        source,
                    });
                pending = undefined;
                output.push({ item: { ...resolveItem(item, block.scope), name }, source });
            }
        }
        interrupt();
    };
    /** The `impl`s of refused types, which have no errors of their own. */
    const refusedImpls: { type: string; lost: Lost }[] = [];

    source.forEach((item, at) => {
        if (item.type === 'impl') {
            // An `impl` takes no signature, and one before it reaches nothing beyond it.
            if (waiting.length) {
                orphan(waiting.at(-1)!.item as Decl, at);
                output = output.filter((entry) => !waiting.includes(entry));
                waiting = [];
            }
            expand(item, file, at);
            return;
        }
        if (item.type === 'rejects') {
            output.push({ item, source: at });
            return;
        }
        if (isTypeDecl(item)) {
            output.push({ item, source: at });
            return;
        }
        if (item.type === 'decl') {
            const entry = { item, source: at };
            output.push(entry);
            waiting.push(entry);
            return;
        }
        waiting = [];
        output.push({
            item:
                item.type === 'test'
                    ? { ...item, body: resolveItem(item.body, noScope) }
                    : resolveItem(item, noScope),
            source: at,
        });
    });

    // What the `impl` of a refused type would define goes with the error about the type.
    for (const { type, lost } of refusedImpls) {
        const found = errors.find((e) => e.lost.types.includes(type))!.lost;
        found.values.push(...lost.values);
        found.types.push(...lost.types);
    }
    // A name that something else defines is not lost.
    const defined = new Set(
        output.flatMap(({ item }) => (item.type === 'fn' && item.name ? [item.name] : [])),
    );
    for (const { lost } of errors) {
        lost.values = lost.values.filter((name) => !defined.has(name));
        lost.types = lost.types.filter((name) => !types.has(name) && !nested.has(name));
    }
    return {
        items: output.map((entry) => entry.item),
        sources: output.map((entry) => entry.source),
        errors,
        names: {
            types: new Map([
                ...[...types].map(([name, item]) => [name, item.loc] as const),
                ...nested,
            ]),
            values,
            members,
        },
    };
}

/** The full names of what an `impl` of the type `type` would define. */
const definedBy = (impl: ImplItem, type: string): Lost => {
    const lost: Lost = { values: [], types: [] };
    for (const item of impl.items) {
        const name = `${type}.`;
        if (item.type === 'impl') {
            const inner = definedBy(item, name + item.name.text);
            lost.values.push(...inner.values);
            lost.types.push(...inner.types);
        } else if (isTypeDecl(item)) lost.types.push(name + item.name.text);
        else if (item.type === 'fn' && item.name) lost.values.push(name + item.name);
    }
    return lost;
};

/** A written type name, whose first part is a nested type where its plain name means one. */
function resolveName(name: string, types: Scope['types']): string {
    const dot = name.indexOf('.');
    const first = dot < 0 ? name : name.slice(0, dot);
    const full = types.get(first);
    return full === undefined ? name : full + name.slice(first.length);
}
const resolveId = (id: Id, types: Scope['types']): Id => ({
    ...id,
    text: resolveName(id.text, types),
});

/** A copy of `type` in which each nested type says its full name. */
function resolveType(type: Type, types: Scope['types']): Type {
    const inner = (t: Type) => resolveType(t, types);
    switch (type.type) {
        case 'id':
            return resolveId(type, types);
        case 'constr':
            return {
                ...type,
                name: resolveId(type.name, types),
                ...(type.args ? { args: type.args.map(inner) } : {}),
            };
        case 'lens':
            return {
                ...type,
                left: inner(type.left),
                ...(type.right ? { right: inner(type.right) } : {}),
            };
        case 'mut':
            return { ...type, value: inner(type.value) };
        case 'tuple':
            return { ...type, items: type.items.map(inner) };
        case 'record':
            return {
                ...type,
                fields: type.fields.map((f) => ({ ...f, type: inner(f.type) })),
                ...(type.rest ? { rest: resolveId(type.rest, types) } : {}),
            };
        case 'union':
            return {
                ...type,
                cases: type.cases.map((c) => ({ ...c, args: c.args.map(inner) })),
                ...(type.rest ? { rest: resolveId(type.rest, types) } : {}),
            };
        case 'fn':
            return {
                ...type,
                args: type.args.map(inner),
                ...(type.needs
                    ? {
                          needs: type.needs.map((need) =>
                              'rest' in need
                                  ? { ...need, rest: resolveId(need.rest, types) }
                                  : 'name' in need
                                    ? { ...need, type: inner(need.type) }
                                    : { ...need, include: inner(need.include) },
                          ),
                      }
                    : {}),
                body: inner(type.body),
            };
    }
}

/**
 * A copy of the declaration of the type `full`, with the types it is written in terms of
 * resolved in the scope it is declared in. Its parameters hide any type of their names.
 */
function resolveDecl(declared: TypeDecl, full: string, types: Scope['types']): TypeDecl {
    const visible = new Map(types);
    for (const param of declared.args ?? []) visible.delete(param.text);
    const name = { ...declared.name, text: full };
    return declared.type === 'nominal'
        ? { ...declared, name, backing: resolveType(declared.backing, visible) }
        : { ...declared, name, alias: resolveType(declared.alias, visible) };
}

/** A constructor's type, and its own name where that is the name of the type. */
function resolveConstructor<Node extends { name: string; of?: Id; wrapper?: true }>(
    node: Node,
    types: Scope['types'],
): Node {
    if (!node.of) return { ...node };
    const of = resolveId(node.of, types);
    return { ...node, of, ...(node.wrapper ? { name: of.text } : {}) };
}

/** A copy of `pat` in which each nested type says its full name. What it binds stays. */
function resolvePat(pat: Pat, types: Scope['types']): Pat {
    const inner = (p: Pat) => resolvePat(p, types);
    switch (pat.type) {
        case 'id':
        case 'bool':
        case 'char':
        case 'number':
        case 'drop':
        case 'string':
            return { ...pat };
        case 'tuple':
            return { ...pat, items: pat.items.map(inner) };
        case 'constructor':
            return { ...resolveConstructor(pat, types), args: pat.args.map(inner) };
        case 'record':
            return {
                ...pat,
                fields: pat.fields.map((f) => ({ ...f, pat: inner(f.pat) })),
                ...(pat.rest ? { rest: inner(pat.rest) } : {}),
            };
        case 'lens':
        case 'others':
            return { ...pat, inner: inner(pat.inner) };
    }
}

/**
 * The member that `T.name` or `T.U.name` refers to, written as a field of a tag with no
 * arguments or of a case that has none. Whether `T.U` is a type or a case is not known here,
 * and the checker says if it turns out to be a case.
 */
function memberReference(
    node: (Linear | Lens) & { type: 'field' },
    types: Scope['types'],
): string | undefined {
    const target = node.target;
    if (target.type !== 'constructor' || target.wrapper || target.args.length) return undefined;
    if (!target.of && !/^[A-Z]/.test(target.name)) return undefined;
    const type = target.of ? `${target.of.text}.${target.name}` : target.name;
    return resolveName(`${type}.${node.name}`, types);
}

/**
 * A copy of `body` in which each reference to a member says its full name. A plain value
 * name is one of `scope`'s members where no local binds it, by the scoping of
 * `captureUses`. No local hides a type.
 */
export function resolveItem<Item extends Linear>(body: Item, scope: Scope): Item {
    const { types } = scope;
    const pattern = (p: Pat) => resolvePat(p, types);
    const written = (t: Type) => resolveType(t, types);
    /** `scope`'s values without what a local of one of these names hides. */
    type Visible = Scope['values'];
    const without = (visible: Visible, bound: readonly string[]): Visible => {
        if (!bound.some((name) => visible.has(name))) return visible;
        const rest = new Map(visible);
        bound.forEach((name) => rest.delete(name));
        return rest;
    };
    const bind = (visible: Visible, pat: Pat) => without(visible, names(pat));
    /** What the body of a `let` sees. */
    const letScope = (n: (Linear | Lens) & { type: 'let' }, visible: Visible) =>
        n.pat.type === 'drop' && n.value.type === 'fn' && n.value.name
            ? without(visible, [n.value.name])
            : bind(visible, n.pat);
    const term = (n: Term, visible: Visible): Term =>
        n.type === 'lens' ? { ...n, lens: lens(n.lens, visible) } : linear(n, visible);
    const linearArm = (c: LinearCase, visible: Visible): LinearCase => ({
        ...c,
        pat: pattern(c.pat),
        body: linear(c.body, bind(visible, c.pat)),
    });
    const lensArm = (c: LensCase, visible: Visible): LensCase => ({
        ...c,
        pat: pattern(c.pat),
        body: lens(c.body, bind(visible, c.pat)),
    });
    const recordItem = (item: RecordItem, visible: Visible): RecordItem =>
        item.value ? { ...item, value: linear(item.value, visible) } : { ...item };
    const linear = (n: Linear, visible: Visible): Linear => {
        switch (n.type) {
            case 'id': {
                const full = n.invented ? undefined : visible.get(n.text);
                return full === undefined ? { ...n } : { ...n, text: full };
            }
            case 'op':
            case 'number':
            case 'char':
            case 'bool':
            case 'need':
                return { ...n };
            case 'string':
                return {
                    ...n,
                    interp: n.interp.map((v) => ({ ...v, value: linear(v.value, visible) })),
                };
            case 'tuple':
            case 'vector':
                return { ...n, items: n.items.map((v) => linear(v, visible)) };
            case 'index':
                return { ...n, target: linear(n.target, visible), index: term(n.index, visible) };
            case 'field': {
                const member = memberReference(n, types);
                if (member === undefined) return { ...n, target: linear(n.target, visible) };
                const { target: _, name: __, type: ___, ...position } = n;
                return { ...position, type: 'id', text: member };
            }
            case 'constructor':
                return {
                    ...resolveConstructor(n, types),
                    args: n.args.map((v) => linear(v, visible)),
                };
            case 'record':
                return {
                    ...n,
                    fields: n.fields.map((f) => ({ ...f, value: linear(f.value, visible) })),
                };
            case 'update':
                return { ...n, items: n.items.map((v) => recordItem(v, visible)) };
            case 'throw':
                return { ...n, value: linear(n.value, visible) };
            case 'try':
                return {
                    ...n,
                    body: linear(n.body, visible),
                    cases: n.cases.map((c) => linearArm(c, visible)),
                };
            case 'inject':
                return {
                    ...n,
                    value: linear(n.value, visible),
                    body: linear(n.body, visible),
                };
            case 'assign':
                return { ...n, lens: lens(n.lens, visible), value: linear(n.value, visible) };
            case 'apply':
                return {
                    ...n,
                    fn: linear(n.fn, visible),
                    args: n.args.map((v) => term(v, visible)),
                };
            case 'fn':
                return {
                    ...n,
                    args: n.args.map((a) => ({
                        ...a,
                        pat: pattern(a.pat),
                        ...(a.typ ? { typ: written(a.typ) } : {}),
                    })),
                    ...(n.ann ? { ann: written(n.ann) } : {}),
                    body: term(
                        n.body,
                        without(
                            visible,
                            n.args.flatMap((a) => names(a.pat)),
                        ),
                    ),
                };
            case 'let':
                return {
                    ...n,
                    pat: pattern(n.pat),
                    value: term(n.value, visible),
                    body: linear(n.body, letScope(n, visible)),
                };
            case 'case':
                return {
                    ...n,
                    value: term(n.value, visible),
                    cases: n.cases.map((c) => linearArm(c, visible)),
                };
        }
    };
    const lens = (n: Lens, visible: Visible): Lens => {
        switch (n.type) {
            case 'id': {
                const full = n.invented ? undefined : visible.get(n.text);
                return full === undefined ? { ...n } : { ...n, text: full };
            }
            case 'tuple':
                return { ...n, items: n.items.map((v) => lens(v, visible)) };
            case 'constructor':
                return {
                    ...resolveConstructor(n, types),
                    args: n.args.map((v) => lens(v, visible)),
                };
            case 'index':
                return { ...n, target: lens(n.target, visible), index: term(n.index, visible) };
            case 'field': {
                const member = memberReference(n, types);
                if (member === undefined) return { ...n, target: lens(n.target, visible) };
                const { target: _, name: __, type: ___, ...position } = n;
                return { ...position, type: 'id', text: member };
            }
            case 'apply':
                return {
                    ...n,
                    fn: linear(n.fn, visible),
                    args: n.args.map((v) => term(v, visible)),
                };
            case 'aslens':
                return {
                    ...n,
                    pat: pattern(n.pat),
                    value: linear(n.value, visible),
                    body: linear(n.body, bind(visible, n.pat)),
                };
            case 'let':
                return {
                    ...n,
                    pat: pattern(n.pat),
                    value: term(n.value, visible),
                    body: lens(n.body, letScope(n, visible)),
                };
            case 'case':
                return {
                    ...n,
                    value: term(n.value, visible),
                    cases: n.cases.map((c) => lensArm(c, visible)),
                };
        }
    };
    return linear(body, scope.values) as Item;
}
