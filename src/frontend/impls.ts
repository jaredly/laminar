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
    type ImplItem,
    type Lens,
    type Linear,
    type LinearCase,
    type LensCase,
    type Pat,
    type RecordItem,
    type Term,
    type TopItem,
    type TypeDecl,
} from './ast.ts';
import { similarName } from './similar-name.ts';
import { isBuiltinTypeName, isPreludeTypeName } from './type-names.ts';
import { TypeDiagnostic } from './types.ts';

/** What a file declares by name, each with where it is first declared. */
export type Names = {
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

/**
 * Replace each `impl` with its members. `outer` is what an enclosing scope declares: for a
 * `rejects` block, the names of the file that it sees.
 */
export function expandImpls(source: readonly TopItem[], outer: Names = noNames): Expansion {
    const types = new Map<string, TypeDecl>(),
        values = new Map<string, number>(),
        members = new Map<string, number>();
    for (const item of source) {
        if (isTypeDecl(item)) {
            if (!types.has(item.name.text)) types.set(item.name.text, item);
        } else if (item.type === 'fn' && item.name) {
            if (!values.has(item.name)) values.set(item.name, item.loc);
        }
    }
    const errors: ImplError[] = [];
    const refuse = (
        error: TypeDiagnostic,
        source: number,
        lost: { values?: string[]; types?: string[] } = {},
    ) => errors.push({ error, source, lost: { values: [], types: [], ...lost } });

    /** Each item of the result, with where it came from. */
    let output: { item: FlatTopItem; source: number }[] = [];
    /** The signatures at the top of the file that are still waiting for what comes next. */
    let waiting: { item: FlatTopItem; source: number }[] = [];
    /** The first `impl` of each type. */
    const implemented = new Map<string, number>();

    /** Why `impl` cannot be given to the type it names, if it cannot. */
    const refusal = (impl: ImplItem): TypeDiagnostic | undefined => {
        const name = impl.name.text,
            declared = types.get(name);
        if (!declared) {
            const meant = similarName(name, types.keys());
            const why = outer.types.has(name)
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
                `\`${name}\` is an alias, which is not a type of its own, so it cannot have an \`impl\``,
            );
            error.related.push({ loc: declared.loc, label: 'the alias is declared here' });
            error.help.push('declare it with `:=` to make it a type of its own');
            return error;
        }
        const first = implemented.get(name);
        if (first === undefined) return undefined;
        const error = new TypeDiagnostic(
            'duplicate-impl',
            impl.loc,
            `There is already an \`impl ${name}\``,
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

    const expand = (impl: ImplItem, source: number): void => {
        const type = impl.name.text;
        const refused = refusal(impl);
        if (refused) {
            refuse(refused, source, { values: definedBy(impl, type) });
            return;
        }
        implemented.set(type, impl.loc);
        /** What each plain name means inside this block. */
        const scope = new Map<string, string>();
        for (const item of impl.items)
            if (item.type === 'fn' && item.name) {
                scope.set(item.name, `${type}.${item.name}`);
                if (!members.has(`${type}.${item.name}`))
                    members.set(`${type}.${item.name}`, item.loc);
            }
        // A signature is for the function right after it, in this block.
        let pending: Decl | undefined;
        const interrupt = () => {
            if (pending) orphan(pending, source);
            pending = undefined;
        };
        /** Refuse an item, which takes any signature waiting for it along. */
        const unsupported = (
            loc: number,
            message: string,
            lost: { values?: string[]; types?: string[] } = {},
        ) => {
            pending = undefined;
            const error = new TypeDiagnostic('impl-item', loc, message);
            error.help.push('an `impl` holds signatures and named functions');
            refuse(error, source, lost);
        };
        for (const item of impl.items) {
            if (item.type === 'decl') {
                interrupt();
                pending = item;
            } else if (isTypeDecl(item))
                unsupported(item.loc, 'A type cannot be declared in an `impl` yet', {
                    types: [item.name.text],
                });
            else if (item.type === 'impl')
                unsupported(item.loc, 'An `impl` cannot be nested in another yet', {
                    types: [item.name.text],
                    values: definedBy(item, `${type}.${item.name.text}`),
                });
            else if (item.type !== 'fn' || !item.name)
                unsupported(
                    item.loc,
                    item.type === 'fn'
                        ? 'A function in an `impl` needs a name'
                        : 'An expression cannot be written in an `impl`',
                );
            else {
                const name = scope.get(item.name)!;
                const shadowed = values.get(item.name) ?? outer.values.get(item.name);
                if (shadowed !== undefined) {
                    pending = undefined;
                    const error = new TypeDiagnostic(
                        'member-shadows',
                        item.loc,
                        `The member \`${name}\` would hide the top-level \`${item.name}\` inside its \`impl\``,
                    );
                    error.related.push({ loc: shadowed, label: 'the top-level one is here' });
                    error.help.push('rename one of them');
                    refuse(error, source, { values: [name] });
                    continue;
                }
                if (pending)
                    output.push({
                        item: {
                            ...pending,
                            name: {
                                ...pending.name,
                                text: `${type}.${pending.name.text}`,
                            },
                        },
                        source,
                    });
                pending = undefined;
                output.push({ item: { ...resolveItem(item, scope), name }, source });
            }
        }
        interrupt();
    };

    source.forEach((item, at) => {
        if (item.type === 'impl') {
            // An `impl` takes no signature, and one before it reaches nothing beyond it.
            if (waiting.length) {
                orphan(waiting.at(-1)!.item as Decl, at);
                output = output.filter((entry) => !waiting.includes(entry));
                waiting = [];
            }
            expand(item, at);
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
                    ? { ...item, body: resolveItem(item.body, new Map()) }
                    : resolveItem(item, new Map()),
            source: at,
        });
    });

    // A name that something else defines is not lost.
    const defined = new Set(
        output.flatMap(({ item }) => (item.type === 'fn' && item.name ? [item.name] : [])),
    );
    for (const { lost } of errors) {
        lost.values = lost.values.filter((name) => !defined.has(name));
        lost.types = lost.types.filter((name) => !types.has(name));
    }
    return {
        items: output.map((entry) => entry.item),
        sources: output.map((entry) => entry.source),
        errors,
        names: {
            types: new Map([...types].map(([name, item]) => [name, item.loc])),
            values,
            members,
        },
    };
}

/** The full names of the functions an `impl` would define, as `prefix.name`. */
const definedBy = (impl: ImplItem, prefix: string): string[] =>
    impl.items.flatMap((item) => {
        if (item.type === 'impl') return definedBy(item, `${prefix}.${item.name.text}`);
        return item.type === 'fn' && item.name ? [`${prefix}.${item.name}`] : [];
    });

/**
 * The member that `T.name` refers to, written as a field of a tag with no arguments. A field
 * of anything else, such as of the case `Color.Red`, is a field.
 */
function memberReference(node: (Linear | Lens) & { type: 'field' }): string | undefined {
    const target = node.target;
    return target.type === 'constructor' &&
        !target.of &&
        !target.wrapper &&
        !target.args.length &&
        /^[A-Z]/.test(target.name)
        ? `${target.name}.${node.name}`
        : undefined;
}

/**
 * A copy of `body` in which each reference to a member says its full name. A plain name is
 * one of `scope`'s members where no local binds it, by the scoping of `captureUses`.
 */
export function resolveItem<Item extends Linear>(
    body: Item,
    scope: ReadonlyMap<string, string>,
): Item {
    /** `scope` without what a local of one of these names hides. */
    type Visible = ReadonlyMap<string, string>;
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
        body: linear(c.body, bind(visible, c.pat)),
    });
    const lensArm = (c: LensCase, visible: Visible): LensCase => ({
        ...c,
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
                const member = memberReference(n);
                if (member === undefined) return { ...n, target: linear(n.target, visible) };
                const { target: _, name: __, type: ___, ...position } = n;
                return { ...position, type: 'id', text: member };
            }
            case 'constructor':
                return { ...n, args: n.args.map((v) => linear(v, visible)) };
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
                return { ...n, args: n.args.map((v) => lens(v, visible)) };
            case 'index':
                return { ...n, target: lens(n.target, visible), index: term(n.index, visible) };
            case 'field': {
                const member = memberReference(n);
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
                    value: linear(n.value, visible),
                    body: linear(n.body, bind(visible, n.pat)),
                };
            case 'let':
                return {
                    ...n,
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
    return linear(body, scope) as Item;
}
