import type { Decl, Linear, Type } from './ast.ts';
import { TypeDiagnostic } from './types.ts';

/** The members a declaration's `where` clause calls with a lens on the receiver. */
export const lensMembers = (declaration: Decl | undefined): ReadonlySet<string> =>
    new Set(
        declaration?.constraints?.flatMap((c) =>
            c.ann.type === 'fn' && c.ann.args[0]?.type === 'lens' ? [c.member.text] : [],
        ),
    );

/** Validate source shape separately from the constraint solver. */
export function validateWhereClause(ast: Linear, declaration: Decl): void {
    if (!declaration.constraints) return;
    const fail = (loc: number, message: string): never => {
        throw new TypeDiagnostic('invalid-where-clause', loc, message);
    };
    if (ast.type !== 'fn' || !ast.name || ast.constant || declaration.ann.type !== 'fn')
        fail(declaration.loc, 'A where clause belongs only on the signature of a named function');
    const available = new Set<string>();
    const rows = new Set<string>();
    const variables = (type: Type, into: Set<string>): void => {
        if (type.type === 'id') {
            if (/^[a-z_]/.test(type.text)) into.add(type.text);
        } else if (type.type === 'constr') type.args?.forEach((t) => variables(t, into));
        else if (type.type === 'mut') variables(type.value, into);
        else if (type.type === 'lens') {
            variables(type.left, into);
            if (type.right) variables(type.right, into);
        } else if (type.type === 'tuple') type.items.forEach((t) => variables(t, into));
        else if (type.type === 'record') {
            type.fields.forEach((f) => variables(f.type, into));
            if (type.rest) rows.add(type.rest.text);
        } else if (type.type === 'union') {
            type.cases.forEach((c) => c.args.forEach((t) => variables(t, into)));
            if (type.rest) rows.add(type.rest.text);
        } else if (type.type === 'fn') {
            type.args.forEach((t) => variables(t, into));
            variables(type.body, into);
            type.needs?.forEach((n) => {
                if ('include' in n) {
                    if (n.include.type === 'id' && /^[a-z_]/.test(n.include.text))
                        rows.add(n.include.text);
                    else variables(n.include, into);
                } else if ('rest' in n) rows.add(n.rest.text);
                else if ('type' in n) variables(n.type, into);
            });
        }
    };
    // Only parameters and the result introduce receiver variables. Needs rows still
    // participate in kind checking, but cannot introduce a receiver on their own.
    variables(declaration.ann, new Set());
    if (declaration.ann.type === 'fn') {
        declaration.ann.args.forEach((t) => variables(t, available));
        variables(declaration.ann.body, available);
    }
    const seen = new Set<string>();
    for (const constraint of declaration.constraints) {
        const receiver = constraint.receiver;
        const name = receiver.type === 'id' ? receiver.text : '';
        if (!name || !/^[a-z_]/.test(name) || !available.has(name) || rows.has(name))
            fail(
                constraint.loc,
                'The receiver must be a type variable in the signature or determined by an earlier constraint',
            );
        const key = `${name}.${constraint.member.text}`;
        if (seen.has(key)) fail(constraint.loc, `Duplicate constraint for ${key}`);
        seen.add(key);
        const type = constraint.ann;
        if (type.type !== 'fn')
            fail(constraint.loc, 'A method constraint must state a whole function type');
        if (type.type === 'fn') {
            const first = type.args[0];
            // A borrowed lens gives back what it took, so it says neither `own` nor a second type.
            const passed =
                first?.type === 'mut'
                    ? first.value
                    : first?.type === 'lens' && first.access !== 'own' && !first.right
                      ? first.left
                      : first;
            if (passed?.type !== 'id' || passed.text !== name)
                fail(
                    constraint.loc,
                    'The first parameter must be the receiver variable, passed plainly or as `mut`, `~` or `mut ~`',
                );
        }
        variables(type, available);
    }
}
