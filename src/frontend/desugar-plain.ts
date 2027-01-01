import { captureUses } from './captures.ts';
import {
    names,
    type ArmPat,
    type FnArg,
    type Id,
    type Lens,
    type Linear,
    type Pat,
    type Term,
} from './ast.ts';
import { desugarAsync } from './desugar-async.ts';
import { plainLens, sharedName } from './infer/lens-mode.ts';
import { TypeDiagnostic } from './types.ts';

/**
 * Binding modes, as a rewrite in front of the checker. A binding is either `mut`
 * (exclusive and lensable, consumed by a read) or plain (shared and
 * immutable, readable any number of times). Plain is the default; `let mut`, `fn (mut x)`,
 * `~x` parameters, `let x = ~lens` aliases and the names a borrowed `match ~x` binds are `mut`.
 *
 * Reading a plain binding is rewritten to `dup(~x)`, so a shared value is, for now, a deep copy
 * that nothing can tell apart from sharing. The checker, IR and backends see only the pure
 * language. A lens of a plain binding is marked, and the checker makes it read-only; assigning
 * to one is an error. A closure that reads a plain binding, by value or through a lens, captures
 * a copy and rebinds the name plain inside its body.
 */
type Mode = 'plain' | 'mut';
type Scope = ReadonlyMap<string, Mode>;

export type PlainResult = {
    ast: Linear;
    /** Source offsets of the plain binders, for the checks that need their types. */
    plainBinders: Set<number>;
    /** Source offsets of the `mut` binders, to say what access each name gives. */
    mutBinders: Set<number>;
};

/** The binders of `pat`, in each of its alternatives. */
const ids = (pat: ArmPat): Id[] => {
    switch (pat.type) {
        case 'id':
            return [pat];
        case 'tuple':
            return pat.items.flatMap(ids);
        case 'constructor':
            return pat.args.flatMap(ids);
        case 'record':
            return pat.fields.flatMap((f) => ids(f.pat)).concat(pat.rest ? ids(pat.rest) : []);
        case 'lens':
        case 'others':
            return ids(pat.inner);
        case 'or':
            return pat.alternatives.flatMap(ids);
        default:
            return [];
    }
};

/** `lensMembers` are the methods the definition's `where` clause gives a lens receiver. */
export function desugarPlain(
    source: Linear,
    lensMembers: ReadonlySet<string> = new Set(),
): PlainResult {
    const plainBinders = new Set<number>();
    const mutBinders = new Set<number>();
    let fresh = 0;
    const bind = (scope: Scope, pat: ArmPat, mode: Mode): Scope => {
        const next = new Map(scope);
        for (const id of ids(pat)) {
            next.set(id.text, mode);
            (mode === 'plain' ? plainBinders : mutBinders).add(id.loc);
        }
        return next;
    };
    /** The binding a field/index place hangs off, if it is one. */
    const rootOf = (n: { type: string }): Id | undefined => {
        let node = n as Linear | Lens;
        while (node.type === 'field' || node.type === 'index') node = node.target;
        return node.type === 'id' ? node : undefined;
    };
    /** A value-position place (`p.x`, `p[i]`) as the lens a share read borrows. */
    const placeOf = (n: Linear | Lens, scope: Scope): Lens => {
        switch (n.type) {
            case 'field':
                return { ...n, target: placeOf(n.target, scope) } as Lens;
            case 'index':
                return {
                    ...n,
                    target: placeOf(n.target, scope),
                    index: term(n.index, scope),
                } as Lens;
            default:
                return n as Lens;
        }
    };
    const copyOf = (place: Lens, loc: number): Linear => ({
        type: 'apply',
        fn: { type: 'id', text: 'dup', loc },
        args: [{ type: 'lens', lens: place }],
        share: true,
        loc,
    });
    const term = (n: Term, scope: Scope): Term =>
        n.type === 'lens' ? { ...n, lens: lens(n.lens, scope) } : linear(n, scope);

    /** What an assignment writes: only a `mut` binding has a place to write. */
    const assignable = (n: Lens, scope: Scope): void => {
        const root = rootOf(n);
        if (root && scope.get(root.text) === 'plain') throw plainLens(root.text, root.loc);
    };

    const letScope = (
        n: { pat: Pat; value: Term; mut?: boolean; evaluated?: true },
        scope: Scope,
    ): Scope => {
        // A named function, or an alias of a lens, is owned and consumed like a pure binding.
        const mode: Mode =
            n.mut ||
            n.evaluated ||
            n.value.type === 'lens' ||
            (n.pat.type === 'drop' && n.value.type === 'fn' && n.value.name)
                ? 'mut'
                : 'plain';
        const next = bind(scope, n.pat, mode);
        if (n.pat.type === 'drop' && n.value.type === 'fn' && n.value.name)
            return new Map(next).set(n.value.name, 'mut');
        return next;
    };
    const arm = (value: Term, c: { pat: ArmPat; mut?: boolean }, scope: Scope): Scope =>
        bind(scope, c.pat, value.type === 'lens' || c.mut ? 'mut' : 'plain');

    const linear = (n: Linear, scope: Scope): Linear => {
        switch (n.type) {
            case 'id':
                return scope.get(n.text) === 'plain' ? copyOf(n, n.loc) : n;
            case 'op':
            case 'number':
            case 'char':
            case 'bool':
                return n;
            case 'string':
                return {
                    ...n,
                    interp: n.interp.map((p) => ({ ...p, value: linear(p.value, scope) })),
                };
            case 'tuple':
            case 'vector':
                return { ...n, items: n.items.map((v) => linear(v, scope)) };
            case 'index':
            case 'field': {
                // A place under a plain binding is read as a shared value.
                const root = rootOf(n);
                if (root && scope.get(root.text) === 'plain')
                    return copyOf(placeOf(n, scope), n.loc);
                return n.type === 'index' ? { ...n, index: term(n.index, scope) } : n;
            }
            case 'constructor':
                return { ...n, args: n.args.map((v) => linear(v, scope)) };
            case 'record':
                return {
                    ...n,
                    fields: n.fields.map((f) => ({ ...f, value: linear(f.value, scope) })),
                };
            case 'update':
                return {
                    ...n,
                    items: n.items.map((i) =>
                        i.value ? { ...i, value: linear(i.value, scope) } : i,
                    ),
                };
            case 'need':
                return n;
            case 'inject':
                return { ...n, value: linear(n.value, scope), body: linear(n.body, scope) };
            case 'throw':
                // The handler owns what it catches, so a plain binding is thrown as a copy.
                return { ...n, value: unshared(linear(n.value, scope)) as Linear };
            case 'try':
                return {
                    ...n,
                    body: linear(n.body, scope),
                    // Short `try` owns the error it catches and moves it into `Err`, so the
                    // synthetic arm is `mut` even when its name was never written.
                    cases: n.cases.map(({ mut, ...c }) => ({
                        ...c,
                        body: linear(c.body, bind(scope, c.pat, mut || n.short ? 'mut' : 'plain')),
                    })),
                };
            case 'assign':
                try {
                    assignable(n.lens, scope);
                } catch (e) {
                    if (n.drops && e instanceof TypeDiagnostic) e.message = n.drops + e.message;
                    throw e;
                }
                return { ...n, lens: lens(n.lens, scope), value: linear(n.value, scope) };
            case 'apply':
                return application(n, scope);
            case 'fn':
                return closure(n, scope);
            case 'let': {
                return {
                    ...n,
                    value: term(n.value, scope),
                    body: linear(n.body, letScope(n, scope)),
                };
            }
            case 'for':
                // The binding is that of a parameter: `~x` and `mut x` are `mut`, and `x` is plain.
                return {
                    ...n,
                    source: term(n.source, scope),
                    body: linear(
                        n.body,
                        bind(
                            n.key ? bind(scope, n.key, 'plain') : scope,
                            n.pat,
                            n.mut || n.pat.type === 'lens' ? 'mut' : 'plain',
                        ),
                    ),
                };
            case 'case':
                return {
                    ...n,
                    value: term(n.value, scope),
                    cases: n.cases.map(({ mut: _, ...c }) => ({
                        ...c,
                        body: linear(c.body, arm(n.value, { ...c, mut: _ }, scope)),
                    })),
                };
        }
    };

    /**
     * `dup(e)` on a value: an owned deep copy of a shared one. Lowered to the same unshared copy a
     * plain read makes internally (a plain read is the `share` flavour of it); source cannot borrow
     * a plain binding, so this is the only way to write it. A non-binding expression is bound to a
     * plain temporary first. A `mut` binding would be moved and then copied, so it must say
     * `dup(~x)`.
     */
    const dupValue = (n: Linear & { type: 'apply' }, scope: Scope): Linear => {
        const arg = n.args[0] as Linear;
        const loc = n.loc;
        const borrow = (name: string, at: number): Linear => ({
            ...n,
            args: [{ type: 'lens', lens: { type: 'id', text: name, loc: at } }],
        });
        if (arg.type === 'id') {
            if (scope.get(arg.text) === 'plain') return borrow(arg.text, arg.loc);
        }
        const temporary = `$dup${fresh++}`;
        const value = linear(arg, scope);
        return {
            type: 'let',
            pat: { type: 'id', text: temporary, loc },
            // Reading a \`mut\` one would move it, unless it is a scalar: the checker says.
            value:
                arg.type === 'id' && scope.get(arg.text) === 'mut' && value.type === 'id'
                    ? { ...value, dupOfOwned: arg.text }
                    : value,
            body: borrow(temporary, loc),
            loc,
        };
    };

    /**
     * The receiver of a message owns it, so a plain binding that is sent goes as a real copy:
     * the two tasks must not share anything either could change.
     */
    const unshared = (n: Term): Term => {
        switch (n.type) {
            case 'apply': {
                if (!n.share) return n;
                const { share: _, ...copy } = n;
                return copy;
            }
            case 'tuple':
            case 'vector':
                return { ...n, items: n.items.map((v) => unshared(v) as Linear) };
            case 'record':
                return {
                    ...n,
                    fields: n.fields.map((f) => ({ ...f, value: unshared(f.value) as Linear })),
                };
            case 'update':
                return {
                    ...n,
                    items: n.items.map((i) =>
                        i.value ? { ...i, value: unshared(i.value) as Linear } : i,
                    ),
                };
            case 'constructor':
                return { ...n, args: n.args.map((v) => unshared(v) as Linear) };
            default:
                return n;
        }
    };

    const application = <T extends Linear | Lens>(n: T & { type: 'apply' }, scope: Scope): T => {
        if (
            n.type === 'apply' &&
            n.fn.type === 'id' &&
            n.fn.text === 'dup' &&
            !scope.has('dup') &&
            n.args.length === 1 &&
            n.args[0].type !== 'lens'
        )
            return dupValue(n as Linear & { type: 'apply' }, scope) as T;
        // A dot call's callee is not read as a field: the receiver is its first argument, and
        // a copied receiver is a place again, so a structural field call still works when the
        // member turns out not to be a method.
        if (n.method && n.fn.type === 'field') {
            const target = n.fn.target,
                root = rootOf(target);
            if (root && scope.get(root.text) === 'plain') {
                if (lensMembers.has(n.method.name))
                    return {
                        ...n,
                        method: { ...n.method, copied: true },
                        fn: {
                            ...n.fn,
                            // Marked as a lens of a shared place, unlike the copies that reads make.
                            target: unshared(
                                copyOf(lens(target as Lens, scope), target.loc),
                            ) as Linear,
                        },
                        args: n.args.map((a) => term(a, scope)),
                    };
                const temporary = `$recv${fresh++}`,
                    receiver = { type: 'id' as const, text: temporary, loc: target.loc };
                const body = {
                    ...n,
                    fn: { ...n.fn, target: receiver },
                    args: n.args.map((a) => term(a, scope)),
                } as T;
                return {
                    type: 'let',
                    mut: true,
                    pat: { type: 'id', text: temporary, loc: n.loc },
                    // An owned copy, which the call may read or move as its receiver.
                    value: unshared(copyOf(placeOf(target, scope), n.loc)) as Linear,
                    body,
                    loc: n.loc,
                } as T;
            }
            return {
                ...n,
                fn: { ...n.fn, target: linear(target, scope) },
                args: n.args.map((a) => term(a, scope)),
            };
        }
        const fn = linear(n.fn, scope);
        const args = n.args.map((a) => term(a, scope));
        if (fn.type === 'id' && fn.text === 'chanSend' && !scope.has('chanSend') && args[1])
            args[1] = unshared(args[1]);
        return { ...n, fn, args };
    };

    const closure = (n: Linear & { type: 'fn' }, scope: Scope): Linear => {
        const argMode = (a: FnArg): Mode => (a.mut || a.pat.type === 'lens' ? 'mut' : 'plain');
        let inner = scope;
        for (const a of n.args) inner = bind(inner, a.pat, argMode(a));
        const bound = new Set(n.args.flatMap((a) => names(a.pat)));
        const { values, lenses } = captureUses(n.body, bound);
        // A lens of a plain binding is made in the body, of the copy that is captured.
        const captured = [...new Set([...values, ...lenses])].filter(
            (name) => scope.get(name) === 'plain',
        );
        // A lens parameter is read-only as `~x`, writable as `mut ~x` and owned as `own ~x`.
        const args = n.args.map(({ mut, own, ...a }, i) => ({
            ...a,
            shared: argMode(n.args[i]) === 'plain',
            ...(a.pat.type === 'lens'
                ? { lensMode: own ? ('own' as const) : mut ? undefined : ('read' as const) }
                : {}),
        }));
        let body = term(n.body, inner);
        const loc = n.loc;
        const temporaries = captured.map(() => `$plain${fresh++}`);
        // Inside the body the copy is bound plain again, under the original name.
        captured.forEach((name, i) => {
            const rebind = {
                pat: { type: 'id', text: name, loc } as Pat,
                value: { type: 'id', text: temporaries[i], loc } as Term,
            };
            body =
                body.type === 'lens'
                    ? { type: 'lens', lens: { type: 'let', ...rebind, body: body.lens, loc } }
                    : { type: 'let', ...rebind, body, loc };
        });
        let result: Linear = { ...n, args, body };
        captured.forEach((_, i) => {
            const index = captured.length - 1 - i;
            result = {
                type: 'let',
                pat: { type: 'id', text: temporaries[index], loc },
                value: copyOf({ type: 'id', text: captured[index], loc }, loc),
                body: result,
                loc,
            };
        });
        return result;
    };

    const lens = (n: Lens, scope: Scope): Lens => {
        switch (n.type) {
            case 'id':
                // A plain binding may be lent to be read, and is marked for the checker.
                return scope.get(n.text) === 'plain' ? { ...n, shared: sharedName(n.text) } : n;
            case 'field':
                return { ...n, target: lens(n.target, scope) };
            case 'index':
                return { ...n, target: lens(n.target, scope), index: term(n.index, scope) };
            case 'tuple':
                return { ...n, items: n.items.map((v) => lens(v, scope)) };
            case 'constructor':
                return { ...n, args: n.args.map((v) => lens(v, scope)) };
            case 'apply':
                return application(n, scope);
            case 'async':
                return lens(
                    desugarAsync(
                        n,
                        (name) => scope.get(name) === 'mut',
                        () => `$async${fresh++}`,
                    ),
                    scope,
                );
            case 'aslens':
                // The pattern is an owned temporary that the body consumes.
                return {
                    ...n,
                    value: linear(n.value, scope),
                    body: linear(n.body, bind(scope, n.pat, 'mut')),
                };
            case 'let': {
                return {
                    ...n,
                    value: term(n.value, scope),
                    body: lens(n.body, letScope(n, scope)),
                };
            }
            case 'case':
                return {
                    ...n,
                    value: term(n.value, scope),
                    cases: n.cases.map(({ mut: _, ...c }) => ({
                        ...c,
                        body: lens(c.body, arm(n.value, { ...c, mut: _ }, scope)),
                    })),
                };
        }
    };

    return { ast: linear(source, new Map()), plainBinders, mutBinders };
}
