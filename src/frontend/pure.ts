import type { ArmPat, File, FnArg, Lens, Linear, Term, TopItem, Type } from './ast.ts';

/** Translate parsed teaching syntax before name resolution. Keep the parsed tree for tooling. */
export function rewritePure(source: File) {
    const ast = structuredClone(source);
    const diagnostics: { code: string; message: string; loc: number }[] = [];
    function reject(form: string, loc: number) {
        diagnostics.push({
            code: 'pure-syntax',
            message: `${form} is unavailable in pure syntax`,
            loc,
        });
    }

    /** A parameter or result of a written function type, which moves unless it is a lens. */
    function owned(t: Type, fallback: number): Type {
        annotation(t, fallback);
        if (t.type === 'lens' || t.type === 'mut') return t;
        return { type: 'mut', value: t, loc: t.loc ?? fallback };
    }

    /** A written result. A function that borrows no lens can only return one it owns. */
    function result(t: Type, borrows: boolean, fallback: number): Type {
        const written = owned(t, fallback);
        if (written.type === 'lens' && !borrows) written.access = 'own';
        return written;
    }

    function annotation(t: Type, fallback: number, reusable = false) {
        const loc = t.loc ?? fallback;
        switch (t.type) {
            case 'mut':
                reject('`mut`', loc);
                break;
            case 'borrows':
                annotation(t.result, loc);
                break;
            case 'lens':
                if (t.access) reject(`\`${t.access}\``, loc);
                // `~` is always writable in pure syntax.
                t.access = 'mut';
                annotation(t.left, loc);
                if (t.right) annotation(t.right, loc);
                break;
            case 'tuple':
                t.items.forEach((x) => annotation(x, loc));
                break;
            case 'constr':
                t.args?.forEach((x) => annotation(x, loc));
                break;
            case 'union':
                t.cases.forEach((c) => c.args.forEach((x) => annotation(x, c.loc)));
                break;
            case 'record':
                for (const f of t.fields) {
                    annotation(f.type, f.loc);
                    if (f.default) f.default = expression(f.default);
                }
                break;
            case 'fn':
                if (t.kind) reject(`A ${t.kind} function type`, loc);
                // The outer arrow describes a named definition, reusable by name.
                if (!reusable) t.kind = 'once';
                t.args = t.args.map((arg) => owned(arg, loc));
                for (const item of t.needs ?? []) {
                    if ('include' in item) annotation(item.include, item.loc);
                    // Dependency functions are copyable top-level names.
                    if ('type' in item) annotation(item.type, item.loc, true);
                }
                t.body = result(
                    t.body,
                    // With a `borrows` clause, only the parameters it lists stay borrowed.
                    t.args.some(
                        (arg, i) =>
                            arg.type === 'lens' &&
                            (!t.borrows ||
                                t.borrows.names.some((n) => n.text === t.labels?.[i]?.text)),
                    ),
                    loc,
                );
        }
    }

    function bind(b: { pat: ArmPat; mut?: boolean }, borrowed = false) {
        if (b.mut) reject('`mut`', b.pat.loc);
        if (!borrowed) b.mut = true;
    }

    /** `x` becomes `mut x`, and `~x`, which is writable in pure syntax, becomes `mut ~x`. */
    function parameter(a: FnArg) {
        if (a.own) reject('`own`', a.pat.loc);
        delete a.own;
        bind(a);
    }

    function dependency(n: Term | Lens) {
        while (n.type === 'field') n = n.target;
        return n.type === 'need' ? n : undefined;
    }
    // Copy a whole selection so normalizeNeeds can still recognize #record.field.
    function copy(n: Linear): Linear {
        return {
            type: 'apply',
            fn: { type: 'id', text: 'dup', invented: true, loc: n.loc },
            args: [n],
            loc: n.loc,
        };
    }

    function expression<T extends Term | Lens>(n: T, top = false): T {
        switch (n.type) {
            case 'fn':
                if (!top || !n.name) n.once = true;
                for (const a of n.args) {
                    // The parser adds mut implicitly for once and linear callbacks. Report the
                    // forbidden function type only, not an unwritten keyword.
                    if (a.typ?.type === 'fn' && a.typ.kind) delete a.mut;
                    if (a.typ) annotation(a.typ, a.pat.loc);
                    parameter(a);
                }
                if (n.ann?.type === 'lens')
                    n.ann = result(
                        n.ann,
                        n.args.some((a) => a.pat.type === 'lens'),
                        n.loc,
                    );
                else if (n.ann) annotation(n.ann, n.loc);
                n.body = expression(n.body);
                break;
            case 'let':
                bind(n, n.value.type === 'lens');
                n.value = expression(n.value);
                n.body = expression(n.body);
                break;
            case 'for':
                // The binding is that of a parameter, so `~x` becomes `mut ~x` too.
                bind(n);
                n.source = expression(n.source);
                n.body = expression(n.body);
                break;
            case 'case':
            case 'try':
                for (const arm of n.cases) {
                    bind(arm, n.type === 'case' && n.value.type === 'lens');
                    arm.body = expression(arm.body);
                }
                if (n.type === 'case') n.value = expression(n.value);
                else n.body = expression(n.body);
                break;
            case 'need':
                n.ownedArgs = true;
                return copy(n) as T;
            case 'apply': {
                // Leave assignment targets intact for normalizeNeeds to diagnose.
                if (n.fn.type === 'op' && n.fn.text === ':=' && dependency(n.args[0])) break;
                const root = dependency(n.fn);
                if (root) root.ownedArgs = true;
                else n.fn = expression(n.fn);
                n.args.forEach((a, i) => (n.args[i] = expression(a)));
                break;
            }
            case 'lens':
                n.lens = expression(n.lens);
                break;
            case 'async':
                reject('`async`', n.loc);
                n.call = expression(n.call);
                break;
            case 'assign':
                n.lens = expression(n.lens);
                n.value = expression(n.value);
                break;
            case 'inject':
            case 'aslens':
                n.value = expression(n.value);
                n.body = expression(n.body);
                break;
            case 'throw':
                n.value = expression(n.value);
                break;
            case 'index':
                n.index = expression(n.index);
                n.target = expression(n.target);
                break;
            case 'field': {
                const root = dependency(n);
                if (root) {
                    root.ownedArgs = true;
                    return copy(n as Linear) as T;
                }
                n.target = expression(n.target);
                break;
            }
            case 'constructor':
                n.args.forEach((a, i) => (n.args[i] = expression(a)));
                break;
            case 'vector':
            case 'tuple':
                n.items.forEach((a, i) => (n.items[i] = expression(a)));
                break;
            case 'record':
            case 'update':
            case 'string':
                for (const f of n.type === 'record'
                    ? n.fields
                    : n.type === 'update'
                      ? n.items
                      : n.interp)
                    if (f.value) f.value = expression(f.value);
        }
        return n;
    }

    function item(n: TopItem): TopItem {
        switch (n.type) {
            case 'import':
                reject('An import (pure programs are single-file)', n.loc);
                break;
            case 'const':
                reject('`const`', n.loc);
                break;
            case 'derive':
                if (n.name.text === 'schema') reject('`derive schema`', n.loc);
                break;
            case 'type-alias':
            case 'nominal':
                if (n.linear) reject('`type linear`', n.loc);
                annotation(n.type === 'nominal' ? n.backing : n.alias, n.loc);
                break;
            case 'impl':
            case 'rejects':
                n.items = n.items.map((i) => item(i) as typeof i);
                break;
            case 'test':
                n.body = expression(n.body);
                break;
            case 'decl':
                // A constraint's receiver is passed shared, which pure syntax cannot say.
                if (n.constraints) reject('A `where` clause', n.loc);
                annotation(n.ann, n.loc, true);
                break;
            case 'requires-header':
                for (const req of n.items) if (req.kind === 'value') annotation(req.ann, req.loc);
                break;
            case 'app-header':
            case 'uses-header':
            case 'exposes-header':
            case 'platform-header':
                break;
            default:
                return expression(n, true);
        }
        return n;
    }
    return { ast: ast.map(item), diagnostics };
}
