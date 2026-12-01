import { TypeDiagnostic } from './types.ts';
import type { Linear, Id, Lens, Pat, Term } from './ast.ts';

/**
 * Names the lens each borrowed pattern matches, and marks the arms that borrow it. An arm
 * keeps the pattern the source wrote: its names are views of what they match, and the checker
 * and `lower-typed.ts` treat the arm as a focus on the owner. `focus.written` is the same
 * pattern binding nothing, on which the checker records what the arm leaves behind.
 */
export function normalizeBorrowed(source: Linear): Linear {
    let next = 0;
    const used = new Set<string>();
    const collect = (v: unknown): void => {
        if (!v || typeof v !== 'object') return;
        if ('text' in v && typeof v.text === 'string') used.add(v.text);
        Object.values(v).forEach(collect);
    };
    collect(source);
    const fresh = (loc: number): Id => {
        let text: string;
        do text = `$borrowed${next++}`;
        while (used.has(text));
        used.add(text);
        return { type: 'id', text, loc };
    };
    const copy = (id: Id): Id => ({ ...id });
    const hasConstructor = (p: Pat): boolean =>
        p.type === 'constructor' ||
        (p.type === 'tuple' && p.items.some(hasConstructor)) ||
        (p.type === 'record' && p.fields.some((f) => hasConstructor(f.pat)));
    const letNode = (
        pat: Pat,
        value: Term,
        body: Linear | Lens,
        loc: number,
        borrowedOwner = false,
    ): any => ({
        type: 'let',
        pat,
        value,
        body,
        loc,
        ...(borrowedOwner ? { borrowedOwner } : {}),
    });
    /** `p` with its parts replaced by what `each` makes of them. */
    const withParts = (p: Pat, each: (p: Pat) => Pat): Pat =>
        p.type === 'constructor'
            ? { ...p, args: p.args.map(each) }
            : p.type === 'tuple'
              ? { ...p, items: p.items.map(each) }
              : p.type === 'record'
                ? { ...p, fields: p.fields.map((f) => ({ ...f, pat: each(f.pat) })) }
                : { ...p };
    /** Check that `p` can borrow what it matches, and put it in the form a focus takes. */
    const prepare = (p: Pat): Pat => {
        if (p.type === 'record') {
            if (p.rest)
                throw new TypeDiagnostic(
                    'inexact-borrowed-record',
                    p.loc,
                    'A borrowed match with constructors rebuilds its records, so a record pattern in it must list every field',
                );
            // The parts of a record are rebuilt in name order, the order it is stored in.
            // They are rebuilt from the named fields, so there must be no others.
            const fields = [...p.fields].sort((a, b) => (a.name < b.name ? -1 : 1));
            return withParts({ ...p, exact: true, fields }, prepare);
        }
        if (p.type === 'others')
            throw new TypeDiagnostic(
                'unsupported-lens-rest',
                p.loc,
                'A borrowed match cannot bind `...rest`; use a plain name for the whole value',
            );
        if (p.type === 'lens')
            throw new TypeDiagnostic(
                'invalid-lens-pattern',
                p.loc,
                'Nested lens patterns are not allowed in borrowed matching',
            );
        return withParts(p, prepare);
    };
    const unbound = (p: Pat): Pat =>
        p.type === 'id' ? { type: 'drop', loc: p.loc } : withParts(p, unbound);
    const borrow = (p: Pat, body: Linear | Lens) => {
        const pat = prepare(p);
        return { pat, body, focus: { written: unbound(pat) } };
    };
    const matching = (owner: Id, cases: ReturnType<typeof borrow>[], loc: number): any => ({
        type: 'case',
        value: copy(owner),
        cases,
        loc,
    });
    const visit = (n: any): any => {
        if (!n || typeof n !== 'object') return n;
        if (Array.isArray(n)) return n.map(visit);
        // Normalize children first; generated core nodes need no second pass.
        // Written types are not terms, though they too have nodes called `fn`.
        const c: any = Object.fromEntries(
            Object.entries(n).map(([k, v]) => [k, k === 'typ' || k === 'ann' ? v : visit(v)]),
        );
        if (c.type === 'fn') {
            const matched = c.args.flatMap((a: any, i: number) =>
                a.pat.type === 'lens' && hasConstructor(a.pat.inner) ? [i] : [],
            );
            if (matched.length) {
                const args = [...c.args];
                let body = c.body.type === 'lens' ? c.body.lens : c.body;
                // Wrapped from the last, so the first is matched first and restored last.
                for (const at of matched.reverse()) {
                    const param = c.args[at];
                    const owner = fresh(param.pat.loc);
                    body = matching(owner, [borrow(param.pat.inner, body)], c.loc);
                    args[at] = { ...param, pat: { ...param.pat, inner: owner } };
                }
                return {
                    ...c,
                    args,
                    body: c.body.type === 'lens' ? { type: 'lens', lens: body } : body,
                };
            }
        }
        if (c.type === 'let' && c.value.type === 'lens' && hasConstructor(c.pat)) {
            const owner = fresh(c.loc);
            return letNode(
                owner,
                c.value,
                matching(owner, [borrow(c.pat, c.body)], c.loc),
                c.loc,
                true,
            );
        }
        if (c.type === 'case' && c.value.type === 'lens') {
            const owner = fresh(c.loc);
            const cases = c.cases.map((arm: any) => borrow(arm.pat, arm.body));
            return letNode(owner, c.value, { ...c, value: copy(owner), cases }, c.loc, true);
        }
        return c;
    };
    return visit(source);
}
