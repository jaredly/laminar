import type { MethodEvidence } from '../elaborated.ts';
import type { Spot } from '../mismatch.ts';
import { displayEffect } from '../../effects.ts';
import type { Throws } from '../../throws.ts';
import {
    NO_NEEDS,
    NOWHERE,
    OWNED,
    READ_LENS,
    REPLACEABLE,
    SHARED,
    WRITE_LENS,
    con,
    fn,
    flow,
    namedCases,
    plain,
    printType,
    tuple,
    withMethods,
    type FlowTy,
    type MethodRequirement,
    type Scheme,
    type Solver,
    type Ty,
} from '../types.ts';
import type { WalkMode } from '../where-clauses.ts';

/** What calling a function needs, throws and performs. */
export type Arrow = { needs: Ty; throws: Ty; effects: number };

/** One loop's use of the member that walks its source (docs/done/for-loops-plan.md, Walkers). */
export type Walk = {
    mode: WalkMode;
    /** The source of the loop, which errors about the member point at. */
    at: Spot;
    receiver: Ty;
    /** Whether the lens on the source may replace it whole. */
    whole: Ty;
    /** What the header binds before the element, if it binds a key. */
    key?: Ty;
    element: Ty;
    /** Whether the lens on an element may replace it whole. */
    replaceable: Ty;
    /** What the body uses from outside, which is known once it is checked. */
    env: Ty;
    envReplaceable: Ty;
    view: Ty;
    /** The body, as the walker takes it, and the walker itself. */
    visit: Arrow;
    walker: Arrow;
    evidence: MethodEvidence<Ty, number>;
    /** Whether the member is known, and if so what it is. */
    found?: 'member' | 'clause' | 'built-in';
    /** For a member: its name and scheme, and what it lists before it is given the body. */
    callee?: { name: string; definition: string; scheme: Scheme };
    throwsItself: string[];
    performsItself: string[];
};

type Parts = Pick<
    Walk,
    | 'mode'
    | 'receiver'
    | 'whole'
    | 'key'
    | 'element'
    | 'replaceable'
    | 'env'
    | 'envReplaceable'
    | 'view'
> & { visit: Arrow; walker: Arrow };

/**
 * The type of the walker for `mode`, as a `where` clause writes it. A keyed walker gives `visit` a
 * key ahead of the element, which is shared in every mode.
 */
export function walkerType(p: Parts): Ty & { tag: 'fn' } {
    const passed = (type: Ty, replaceable: Ty): FlowTy => {
        switch (p.mode) {
            case 'shared':
                return plain(type, SHARED);
            case 'owned':
                return plain(type, OWNED);
            case 'read':
                return flow(type, type, replaceable, READ_LENS);
            case 'write':
                return flow(type, type, replaceable, WRITE_LENS);
        }
    };
    const carried = () => [
        flow(p.env, p.env, p.envReplaceable, WRITE_LENS),
        flow(p.view, p.view, REPLACEABLE, READ_LENS),
    ];
    const arrow = (args: FlowTy[], { needs, throws, effects }: Arrow) =>
        fn(args, plain(tuple(), OWNED), undefined, needs, throws, effects) as Ty & { tag: 'fn' };
    return arrow(
        [
            passed(p.receiver, p.whole),
            ...carried(),
            plain(
                arrow(
                    [
                        ...(p.key ? [plain(p.key, SHARED)] : []),
                        passed(p.element, p.replaceable),
                        ...carried(),
                    ],
                    p.visit,
                ),
                SHARED,
            ),
        ],
        p.walker,
    );
}

/** How a header is written, for messages. */
export const headers: Record<WalkMode, string> = {
    shared: 'for x in ...',
    owned: 'for mut x in ...',
    read: 'for ~x in ~...',
    write: 'for mut ~x in ~...',
};
/** As `headers`, with a key where `keyed`. */
export const header = (mode: WalkMode, keyed: boolean): string =>
    keyed ? headers[mode].replace('for ', 'for k, ') : headers[mode];

/**
 * The built-in types a loop may go over, with what each holds. A loop that names one of them needs
 * no member. The members that anything else uses are made from this table, in `walker-library.ts`.
 */
const builtInSources: Record<
    string,
    {
        modes: readonly WalkMode[];
        element: (t: Ty[]) => Ty;
        /** The type of what `for k, x` binds to `k`, for a type that has one. */
        key?: (t: Ty[]) => Ty;
        /** Whether it is a table, whose first type argument has to be `Hashable`. */
        hashed?: boolean;
        /** Why no header binds a key, and why none lends an element, where the usual words are wrong. */
        noKey?: string;
        noLens?: string;
    }
> = {
    Range: { modes: ['shared', 'owned'], element: () => con('Int') },
    Vector: {
        modes: ['shared', 'owned', 'read', 'write'],
        element: ([of]) => of!,
        key: () => con('Int'),
    },
    List: {
        modes: ['shared', 'owned', 'read', 'write'],
        element: ([of]) => of!,
        key: () => con('Int'),
    },
    Map: {
        modes: ['shared', 'owned', 'read', 'write'],
        element: ([, value]) => value!,
        key: ([key]) => key!,
        hashed: true,
    },
    // Its elements are its keys, which are never written.
    Set: {
        modes: ['shared', 'owned', 'read'],
        element: ([of]) => of!,
        hashed: true,
        noKey: `The elements of a \`Set\` are its keys, so a loop over it binds one name: write \`${headers.shared}\``,
        noLens: `The elements of a \`Set\` are its keys, which are never written, so no loop lends one to be written: write \`${headers.read}\``,
    },
};
export const builtInSource = (name: string) =>
    Object.hasOwn(builtInSources, name) ? builtInSources[name] : undefined;
/** Why the built-in type `name` cannot be gone over by a header that it has no mode for. */
export const noLens = (name: string): string =>
    builtInSource(name)?.noLens ??
    `A \`${name}\` stores no elements, so there is nothing for a lens to be of: write \`${headers.shared}\``;

/** Why no header can bind a key over the built-in type `name`. */
export const noKey = (name: string): string =>
    builtInSource(name)?.noKey ??
    `A \`${name}\` has no keys, so a loop over it binds the element alone: write \`${headers.shared}\``;

/**
 * `clause`, which a signature lacks, as it would be written there. `variables` has what the names in
 * the signature stand for, a throws row under `$throws:` and its name. This settles what is left
 * open in the clause, so it is only for a message.
 */
export function writeClause(
    solver: Solver,
    throws: Throws,
    clause: MethodRequirement,
    variables: ReadonlyMap<string, Ty>,
): string {
    const names = new Map<number, string>();
    const taken = new Set<string>(variables.keys());
    const variable = (t: Ty | undefined) => {
        const found = t && solver.prune(t);
        return found?.tag === 'meta' || found?.tag === 'rigid' ? found.id : undefined;
    };
    for (const [key, type] of variables) {
        const name = key.replace(/^\$throws:/, ''),
            id = variable(type);
        if (id !== undefined && /^[a-z_]\w*$/.test(name)) names.set(id, name);
    }
    const give = (id: number, name: string) => {
        let free = name;
        for (let i = 1; taken.has(free); i++) free = `${name}${i}`;
        taken.add(free);
        names.set(id, free);
    };
    const print = (t: Ty) =>
        printType(solver.resolve(t), undefined, names).replaceAll(/'(?=[a-z])/g, '');

    // An arrow that says nothing needs and throws nothing, and this need say no more.
    const { needs: needed, throws: thrown, effects, args } = clause.type as Ty & { tag: 'fn' };
    const row = solver.prune(needed ?? NO_NEEDS);
    const rest = variable(row.tag === 'needs' ? row.rest : row);
    if (rest !== undefined && !names.has(rest))
        solver.unify({ tag: 'meta', id: rest }, NO_NEEDS, NOWHERE);
    const tail = thrown && throws.tail(thrown);
    if (tail?.tag === 'meta' && !names.has(tail.id)) solver.closeRow(tail, NOWHERE);
    // `={e}` stands for what is thrown too, though a signature with no clause brings nothing there.
    const listed = rest === undefined ? undefined : names.get(rest);
    let errors = thrown;
    if (listed && variables.has(`$throws:${listed}`) && !tail) {
        const known = thrown && solver.prune(thrown);
        if (known?.tag !== 'record' || !namedCases(known.fields).length) {
            errors = throws.freshRow(NOWHERE);
            names.set(variable(errors)!, listed);
        }
    }

    ['env', 'view'].forEach((name, i) => clause.each?.[i] && give(clause.each[i]!, name));
    let letter = 0;
    for (const id of solver.free(withMethods(clause.receiver, [clause])))
        if (!names.has(id)) give(id, String.fromCharCode(97 + (letter++ % 26)));

    const visit = args[3]?.tag === 'plain' ? solver.prune(args[3].value) : undefined;
    const head = `${print(clause.receiver)}.${clause.member} : `;
    // A clause that was passed on may be for a member of some other shape.
    if (visit?.tag !== 'fn') return head + print(clause.type);
    // Rows print where something else mentions them, as the other arrow does.
    const made = fn([], plain(tuple(), SHARED), undefined, needed, errors, effects);
    const both = print(tuple(made, made));
    const one = both.slice('('.length, both.length / 2 - ')'.length);
    const rows = one.slice('() '.length, -' ()'.length);
    const terms = [...solver.effects.value(effects).keys()].flatMap(
        (atom) =>
            (typeof atom === 'string' ? displayEffect(atom) : solver.effects.writtenAs(atom)) ?? [],
    );
    const performed = terms.length === 1 ? `!${terms[0]}` : `![${terms.sort().join(', ')}]`;
    const arrow = !terms.length
        ? rows
        : rows === '=>'
          ? `={${performed}}>`
          : `${rows.slice(0, -'}>'.length)}, ${performed}}>`;
    const listedArgs = (given: FlowTy[]) => {
        const printed = print(fn(given, plain(tuple(), SHARED)));
        return printed.slice(1, printed.lastIndexOf(') => '));
    };
    const body = `(${listedArgs(visit.args)}) ${arrow} mut ()`;
    return `${head}(${listedArgs(args.slice(0, 3))}, ${body}) ${arrow} mut ()`;
}
