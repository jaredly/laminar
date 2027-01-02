import type { Decl, Linear, Type } from './ast.ts';
import { TypeDiagnostic } from './types.ts';

/** The members a declaration's `where` clause calls with a lens on the receiver. */
export const lensMembers = (declaration: Decl | undefined): ReadonlySet<string> =>
    new Set(
        declaration?.constraints?.flatMap((c) =>
            c.ann.type === 'fn' && c.ann.args[0]?.type === 'lens' ? [c.member.text] : [],
        ),
    );

/**
 * The member that walks a type for each header of a `for`, by how the header binds an element
 * (docs/done/for-loops-plan.md, Walkers).
 */
export const walkers = {
    shared: 'walkShared',
    owned: 'walkOwned',
    read: 'walk',
    write: 'walkMut',
} as const;
export type WalkMode = keyof typeof walkers;
/** As `walkers`, for a header that binds a key before the element: `for k, x`. */
export const keyedWalkers = {
    shared: 'walkKeyedShared',
    owned: 'walkKeyedOwned',
    read: 'walkKeyed',
    write: 'walkKeyedMut',
} as const satisfies Record<WalkMode, string>;
export const walkerName = (mode: WalkMode, keyed: boolean): string =>
    (keyed ? keyedWalkers : walkers)[mode];
/** The mode of the header that the member `name` walks for, if it is a walker's name. */
export const walkerMode = (name: string): WalkMode | undefined =>
    (Object.keys(walkers) as WalkMode[]).find(
        (mode) => walkers[mode] === name || keyedWalkers[mode] === name,
    );
export const keyedWalkerNames: ReadonlySet<string> = new Set(Object.values(keyedWalkers));
export const walkerNames: ReadonlySet<string> = new Set([
    ...Object.values(walkers),
    ...keyedWalkerNames,
]);

/** How the header of `n` binds an element, which says what the loop does with its source. */
export const walkMode = (n: Linear & { type: 'for' }): WalkMode =>
    n.pat.type === 'lens' ? (n.mut ? 'write' : 'read') : n.mut ? 'owned' : 'shared';

/** Collect the type variables that `type` names, and its row variables apart from them. */
function typeVariables(type: Type, into: Set<string>, rows: Set<string>): void {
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
    variables(type, into);
}

/**
 * For each constraint, the variables that every use of the method picks anew: those that a walker
 * takes `env` and `view` as (`mut ~env`, `~view`). A variable that the signature or another
 * constraint also speaks of is not one, since the caller picks what it stands for.
 */
export function pickedByUses(declaration: Decl): ReadonlySet<string>[] {
    const constraints = declaration.constraints ?? [];
    const candidates = constraints.map(({ member, ann }) => {
        const found = new Set<string>();
        if (!walkerNames.has(member.text) || ann.type !== 'fn') return found;
        for (const arg of ann.args.slice(1, 3))
            if (arg.type === 'lens' && arg.access !== 'own' && !arg.right)
                if (arg.left.type === 'id' && /^[a-z_]/.test(arg.left.text))
                    found.add(arg.left.text);
        return found;
    });
    const elsewhere = new Set<string>();
    typeVariables(declaration.ann, elsewhere, elsewhere);
    constraints.forEach(({ receiver, ann }, i) => {
        const mentioned = new Set<string>();
        typeVariables(ann, mentioned, mentioned);
        // A constraint does not say what its own receiver is, so something else has to.
        if (receiver.type === 'id') mentioned.delete(receiver.text);
        for (const name of mentioned) if (!candidates[i]!.has(name)) elsewhere.add(name);
    });
    return candidates.map((names) => new Set([...names].filter((name) => !elsewhere.has(name))));
}

/** Validate source shape separately from the constraint solver. */
export function validateWhereClause(ast: Linear, declaration: Decl): void {
    if (!declaration.constraints && !declaration.predicateConstraints) return;
    const fail = (loc: number, message: string): never => {
        throw new TypeDiagnostic('invalid-where-clause', loc, message);
    };
    if (ast.type !== 'fn' || !ast.name || ast.constant || declaration.ann.type !== 'fn')
        fail(declaration.loc, 'A where clause belongs only on the signature of a named function');
    const available = new Set<string>();
    const rows = new Set<string>();
    const variables = (type: Type, into: Set<string>) => typeVariables(type, into, rows);
    // Only parameters and the result introduce receiver variables. Needs rows still
    // participate in kind checking, but cannot introduce a receiver on their own.
    variables(declaration.ann, new Set());
    if (declaration.ann.type === 'fn') {
        declaration.ann.args.forEach((t) => variables(t, available));
        variables(declaration.ann.body, available);
    }
    const seen = new Set<string>();
    const picked = pickedByUses(declaration);
    for (const [index, constraint] of (declaration.constraints ?? []).entries()) {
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
        const mentioned = new Set<string>();
        variables(type, mentioned);
        // What each use picks is known to no other constraint.
        for (const name of mentioned) if (!picked[index]!.has(name)) available.add(name);
    }
    for (const { predicate, variable, loc } of declaration.predicateConstraints ?? []) {
        const name = variable.text;
        if (!available.has(name) || rows.has(name))
            fail(loc, `${predicate} must name a type variable in the signature`);
        const key = `${predicate}(${name})`;
        if (seen.has(key)) fail(loc, `Duplicate constraint for ${key}`);
        seen.add(key);
    }
}
