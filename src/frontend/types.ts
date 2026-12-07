import { isNumericType } from '../scalars.ts';
import { OPENED } from './elaborated.ts';
import {
    type Capture,
    requirements,
    predicateErrors,
    isNumberPredicate,
    type comparableUnions,
    type Bound,
    type Predicate,
} from './constraints.ts';
import { similarName } from './similar-name.ts';
import {
    EffectGraph,
    effectPrinter,
    displayEffect,
    freshEffect,
    writeEffects,
    type EffectEntry,
} from '../effects.ts';
/** Solver types are deliberately separate from parsed annotation syntax. */
export type Ty =
    | { tag: 'meta'; id: number }
    | { tag: 'rigid'; id: number }
    | { tag: 'con'; name: string; args: Ty[] }
    | { tag: 'tuple'; items: Ty[] }
    /**
     * Structural record. Fields are unique and sorted by name. `rest` is a row variable (a meta
     * or rigid) standing for the other fields; absent means closed. An open record always has a
     * field: a record that is only its remainder is written as the row variable itself.
     */
    | { tag: 'record'; fields: { name: string; type: Ty }[]; rest?: Ty }
    /**
     * A structural union (docs/done/polymorphic-unions-plan.md). `row` is a record whose fields are
     * the constructor labels, each holding the tuple of that constructor's arguments, or a row
     * variable standing for the whole row. The empty record is the union with no cases.
     */
    | { tag: 'union'; row: Ty }
    /**
     * `capture` restricts a closure because of what it captured (see `Capture`). It is decided
     * where the closure is written, never inferred.
     * `needs` is the row of dependencies a call supplies; absent means the function needs none.
     * `throws` is the row of errors a call may throw (docs/done/exceptions-plan.md): a union row, so
     * a record from labels to argument tuples, or a row variable. Absent means it throws none.
     */
    | {
          tag: 'fn';
          args: FlowTy[];
          result: FlowTy;
          capture?: Capture;
          needs?: Ty;
          throws?: Ty;
          /**
           * The effect variable of a call (docs/plans/effects-tracking-plan.md): what it
           * holds is in the solver's `effects` graph, or in the scheme that has this type.
           */
          effects: number;
          /** Worked out from a call, so nothing yet says what kind of function it is. */
          unstated?: true;
          /** Carried by a channel with no stated kind: the whole item decides: see `OpenKind`. */
          open?: OpenKind;
      }
    /**
     * A row of dependencies (docs/done/dependency-injection-plan.md). Unlike a record's fields, a
     * name may repeat: the first entry hides the later ones. Sorted by name, keeping the order
     * of equal names. `rest` is a row variable; a row that is only its remainder is written as
     * the variable.
     */
    | { tag: 'needs'; entries: Need[]; rest?: Ty };
/** The function types that must turn out to be of one kind, not yet chosen. */
export type OpenKind = {
    /** The most restricted kind of function sent where this one is expected. */
    floor: number;
    /** A path leaves one behind, which only a function that may be dropped allows. */
    abandoned?: true;
    members: (Ty & { tag: 'fn' })[];
};
/** A kind restricts its holder more than the ones ranked below it. */
export const kindRank = (capture: Capture | undefined): number =>
    capture === 'linear' ? 2 : capture === 'state' ? 1 : 0;
const kinds = [undefined, 'state', 'linear'] as const;
/** `from` is the offset of the `#name` that first required an entry, for diagnostics. */
export type Need = { name: string; type: Ty; from?: number };
/**
 * `replaceable` says whether the whole value of the lens can be replaced (`:=`, move-out,
 * a stored-lens argument). It is a `Ty` so that it unifies, generalizes and instantiates
 * with the existing machinery: `REPLACEABLE`, `FIXED` or a meta (see
 * docs/done/scattered-constructor-lenses.md). Every lens built before constructor lenses
 * exist is `REPLACEABLE`.
 *
 * `owned` says who ends a lens (docs/owned-lenses.md): `OWNED_LENS` moves with its holder,
 * `BORROWED_LENS` stays with the caller. It only means something on a function's parameters
 * and result. Also a `Ty`, so that a call to a callee not yet known can leave it open.
 *
 * `mode` is the ownership of a plain position (docs/plans/mut-and-linear-plan.md, 5a): `OWNED` for a
 * `mut` value that nothing else can read, `SHARED` for a plain value. Like `replaceable` it is a
 * `Ty`, so it unifies, generalizes and instantiates with the existing machinery.
 */
export type FlowTy =
    | { tag: 'plain'; value: Ty; mode: Ty }
    | {
          tag: 'flow';
          read: Ty;
          write: Ty;
          replaceable: Ty;
          owned: Ty;
          /**
           * The effect variable of ending the lens. It only means something on an owned
           * parameter and a result: whoever is handed a borrowed lens cannot end it.
           */
          effects: number;
      };
export type Scheme = {
    quantified: number[];
    bounds?: Bound[];
    /** The parameters bounded because a value of one is held where a throw could drop it. */
    heldAcrossThrow?: number[];
    /**
     * Errors this may list only because a definition catches them around a call of itself,
     * each with that definition's name. A diagnostic about one says so.
     */
    loopedErrors?: Record<string, string>;
    /** Why a function this is given must throw nothing, where the body is what says so. */
    silenced?: string[];
    /** Callback parameters this callable invokes or forwards exactly once on every path. */
    callsOnce?: readonly number[];
    /** What the arrows and lenses of the body say of their effects; absent without any. */
    effects?: EffectEntry[];
    /** Quantified parameters that are row variables, with the labels each must lack. */
    rows?: RowConstraint[];
    body: Ty;
};
export type RowKind = 'record' | 'union';
/** `kind` absent means the row is a record's remainder. */
export type RowConstraint = {
    parameter: number;
    lacks: string[];
    kind?: 'union';
};
export const con = (name: string, ...args: Ty[]): Ty => ({
    tag: 'con',
    name,
    args,
});
export const tuple = (...items: Ty[]): Ty => ({ tag: 'tuple', items });
const byName = (a: { name: string }, b: { name: string }) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
/** Build a record, absorbing a remainder that is already known. Use `Solver.row` to check lacks. */
export const record = (fields: { name: string; type: Ty }[], rest?: Ty): Ty => {
    if (rest?.tag === 'record') return record([...fields, ...rest.fields], rest.rest);
    if (rest && !fields.length) return rest;
    return {
        tag: 'record',
        fields: [...fields].sort(byName),
        ...(rest ? { rest } : {}),
    };
};
export type RecordTy = Ty & { tag: 'record' };
export const union = (row: Ty): Ty => ({ tag: 'union', row });
/** A closed or open union of the listed constructors. Use `Solver.cases` to check lacks. */
export const unionOf = (cases: { name: string; args: Ty[] }[], rest?: Ty): Ty =>
    union(
        record(
            cases.map((c) => ({ name: c.name, type: tuple(...c.args) })),
            rest,
        ),
    );
export const plain = (value: Ty, mode: Ty = OWNED): FlowTy => ({
    tag: 'plain',
    value,
    mode,
});
/** A parameter that only reads its argument, so it accepts shared and owned values alike. */
export const reads = (value: Ty): FlowTy => plain(value, SHARED);
/** The builtin channel type, `Chan(a)`. */
export const CHANNEL = 'Chan';
/** The names start with `$` so they cannot collide with a user-declared type. */
const REPLACEABLE_NAME = '$replaceable';
const FIXED_NAME = '$fixed';
const OWNED_NAME = '$owned';
const SHARED_NAME = '$shared';
const OWNED_LENS_NAME = '$owned-lens';
const BORROWED_LENS_NAME = '$borrowed-lens';
export const OWNED_LENS: Ty = con(OWNED_LENS_NAME);
export const BORROWED_LENS: Ty = con(BORROWED_LENS_NAME);
export const REPLACEABLE: Ty = con(REPLACEABLE_NAME);
export const FIXED: Ty = con(FIXED_NAME);
export const OWNED: Ty = con(OWNED_NAME);
export const SHARED: Ty = con(SHARED_NAME);
export const flow = (
    read: Ty,
    write: Ty,
    replaceable: Ty = REPLACEABLE,
    owned: Ty = BORROWED_LENS,
    effects: number = freshEffect(),
): FlowTy => ({
    tag: 'flow',
    read,
    write,
    replaceable,
    owned,
    effects,
});
/** Build a row of dependencies, absorbing a remainder that is already known. */
export const needs = (entries: Need[], rest?: Ty): Ty => {
    if (rest?.tag === 'needs') return needs([...entries, ...rest.entries], rest.rest);
    if (rest && !entries.length) return rest;
    // A stable sort: entries of one name keep their order.
    return {
        tag: 'needs',
        entries: [...entries].sort(byName),
        ...(rest ? { rest } : {}),
    };
};
export const NO_NEEDS: Ty = needs([]);
export const isNothing = (t: Ty | undefined): boolean =>
    !t || (t.tag === 'needs' && !t.entries.length && !t.rest);
/** The row of a function that throws nothing. */
export const NO_THROWS: Ty = { tag: 'record', fields: [] };
export const throwsNothing = (t: Ty | undefined): boolean =>
    !t || (t.tag === 'record' && !t.fields.length && !t.rest);
export const fn = (
    args: FlowTy[],
    result: FlowTy,
    capture?: Capture,
    needed?: Ty,
    thrown?: Ty,
    effects: number = freshEffect(),
): Ty => ({
    tag: 'fn',
    args,
    result,
    effects,
    ...(capture ? { capture } : {}),
    ...(isNothing(needed) ? {} : { needs: needed }),
    ...(throwsNothing(thrown) ? {} : { throws: thrown }),
});
export const mono = (body: Ty): Scheme => ({ quantified: [], body });

const STATEFUL_CLOSURE =
    'A closure that captured a `mut` value may change it, so it is called once and cannot be shared or copied. Keep it `mut`, and pass it to a `mut` parameter that calls it exactly once on every path';

export class TypeDiagnostic extends Error {
    /** The message already says which part of a function type it is about. */
    positioned?: true | boolean;
    /** The message already says why a callback had to throw nothing. */
    explained?: boolean;
    /** Where the source at `loc` that is at fault ends, if more than a word is. */
    end?: number;
    /** What to say under that source. */
    label?: string;
    /** Two types that were meant to be the same and are not. */
    mismatch?: Mismatch;
    /** The message already says why the two types had to match. */
    reasoned?: boolean;
    /** Other places that explain the mistake. */
    related: {
        loc: number;
        end?: number;
        label: string;
        sourceId?: string;
        hideSource?: boolean;
    }[] = [];
    /** What to do about it. */
    help: string[] = [];
    /** Recovery only: the node of the checked tree that was being checked. */
    site?: object;
    /** The same, where only the node's identity is at hand. */
    siteId?: string;
    /** Recovery only: the nodes that could be replaced by a trap, innermost first. */
    regions?: readonly string[];
    /** Recovery only: it was found on a path that already traps. */
    dead?: boolean;
    constructor(
        public code: string,
        public loc: number,
        message: string,
    ) {
        super(message);
        this.name = 'TypeDiagnostic';
    }
}

/** A step from a type into a part of it. */
export type PathStep =
    | { kind: 'field'; name: string }
    | { kind: 'case'; name: string }
    | { kind: 'item'; index: number }
    | { kind: 'parameter'; index: number }
    | { kind: 'result' }
    | { kind: 'dependency'; name: string }
    | { kind: 'argument'; of: string; index: number };

export type Mismatch = {
    /** The two types given to the outermost `unify`, in its order. */
    whole: [Ty, Ty];
    /** The parts of them that differ, in the same order. */
    leaf: [Ty, Ty];
    /** The way from the whole types to those parts. */
    path: PathStep[];
    /** What else there is to say, naming types as the rest of the message does. */
    note?: (print: (t: Ty) => string) => string;
};

/** The position of an error that has none: nothing in the source is to blame for it. */
export const NOWHERE = -1;

/**
 * Note on an error where its source ends, when `node` is what it is about. The checker calls
 * this as an error leaves each node, so the innermost one that starts there says.
 */
export function endingAt(error: unknown, node: object): unknown {
    const { loc, end } = node as { loc?: number; end?: number };
    if (error instanceof TypeDiagnostic && error.end === undefined && error.loc === loc)
        error.end = end;
    return error;
}

export function mapType(t: Ty, replace: (t: Ty) => Ty | undefined): Ty {
    const replacement = replace(t);
    if (replacement) return replacement;
    switch (t.tag) {
        case 'meta':
        case 'rigid':
            return t;
        case 'con':
            return { ...t, args: t.args.map((a) => mapType(a, replace)) };
        case 'tuple':
            return tuple(...t.items.map((a) => mapType(a, replace)));
        case 'record':
            return record(
                t.fields.map((f) => ({ name: f.name, type: mapType(f.type, replace) })),
                t.rest && mapType(t.rest, replace),
            );
        case 'union':
            return union(mapType(t.row, replace));
        case 'fn':
            return fn(
                t.args.map((a) => mapFlow(a, (v) => mapType(v, replace))),
                mapFlow(t.result, (v) => mapType(v, replace)),
                t.capture,
                t.needs && mapType(t.needs, replace),
                t.throws && mapType(t.throws, replace),
                t.effects,
            );
        case 'needs':
            return needs(
                t.entries.map((e) => ({ ...e, type: mapType(e.type, replace) })),
                t.rest && mapType(t.rest, replace),
            );
    }
}
export function mapFlow(t: FlowTy, f: (t: Ty) => Ty): FlowTy {
    return t.tag === 'plain'
        ? plain(f(t.value), f(t.mode))
        : flow(f(t.read), f(t.write), f(t.replaceable), f(t.owned), t.effects);
}

/**
 * Which effect variables of `t` are only handed out (`open`), and which a caller supplies:
 * in a parameter or a dependency. One in a lens or a declared type's argument is neither,
 * since whoever holds it may put something there but nothing says it is theirs to choose.
 */
export function effectPositions(t: Ty): {
    open: Set<number>;
    given: Set<number>;
} {
    const handed = new Set<number>(),
        given = new Set<number>(),
        held = new Set<number>();
    const walk = (t: Ty, out: boolean, fixed: boolean): void => {
        switch (t.tag) {
            case 'meta':
            case 'rigid':
                return;
            case 'con':
                return t.args.forEach((a) => walk(a, out, true));
            case 'tuple':
                return t.items.forEach((a) => walk(a, out, fixed));
            case 'record':
                t.fields.forEach((f) => walk(f.type, out, fixed));
                return t.rest && walk(t.rest, out, fixed);
            case 'union':
                return walk(t.row, out, fixed);
            case 'needs':
                t.entries.forEach((e) => walk(e.type, out, fixed));
                return t.rest && walk(t.rest, out, fixed);
            case 'fn': {
                (!out ? given : fixed ? held : handed).add(t.effects);
                for (const a of t.args) flow(a, !out, fixed);
                flow(t.result, out, fixed);
                if (t.needs) walk(t.needs, !out, fixed);
                if (t.throws) walk(t.throws, out, fixed);
            }
        }
    };
    const flow = (f: FlowTy, out: boolean, fixed: boolean) => {
        if (f.tag === 'plain') return walk(f.value, out, fixed);
        (!out ? given : fixed ? held : handed).add(f.effects);
        walk(f.read, out, true);
        walk(f.write, !out, true);
    };
    walk(t, true, false);
    return {
        open: new Set([...handed].filter((id) => !given.has(id) && !held.has(id))),
        given,
    };
}

/** A copy of `t` with the effect variable of each arrow and lens replaced. */
export function mapEffects(t: Ty, replace: (id: number) => number): Ty {
    const position = (p: FlowTy): FlowTy => {
        const mapped = mapFlow(p, (x) => mapEffects(x, replace));
        return mapped.tag === 'flow' ? { ...mapped, effects: replace(mapped.effects) } : mapped;
    };
    return mapType(t, (v) =>
        v.tag === 'fn'
            ? {
                  ...v,
                  effects: replace(v.effects),
                  args: v.args.map(position),
                  result: position(v.result),
                  ...(v.needs ? { needs: mapEffects(v.needs, replace) } : {}),
                  ...(v.throws ? { throws: mapEffects(v.throws, replace) } : {}),
              }
            : undefined,
    );
}

export class Solver {
    private next = 0;
    /** What each effect variable holds. */
    readonly effects = new EffectGraph();
    /** Fail if some effect variable holds more than it may. */
    checkEffects(): void {
        const found = this.effects.check();
        if (!found) return;
        const { written: identity, limit, path } = found;
        const identities = [identity, ...limit.names];
        const display = (id: string) =>
            displayEffect(
                id,
                identities.some(
                    (other) => other !== id && displayEffect(other) === displayEffect(id),
                ),
            );
        const written = display(identity);
        const places = path.filter((e) => e.loc >= 0 && e.loc !== limit.loc);
        const primary = places.at(-1)?.loc ?? limit.loc;
        const allowed = writeEffects([
            ...limit.names.map(display),
            ...limit.vars.flatMap((v) => {
                const name = this.effects.writtenAs(v);
                return name === undefined ? [] : [`...${name}`];
            }),
        ]);
        const error = new TypeDiagnostic(
            'undeclared-effect',
            primary,
            `This can perform \`${written}\`, which is not among the effects allowed here${
                limit.vars.some((v) => this.effects.writtenAs(v) === undefined)
                    ? ''
                    : `: \`${allowed}\``
            }`,
        );
        const seen = new Set([primary, limit.loc]);
        for (const [i, { loc, why }] of places.entries()) {
            if (seen.has(loc)) continue;
            seen.add(loc);
            error.related.push({
                loc,
                label:
                    i === 0
                        ? `\`${written}\` comes from here`
                        : why === 'merge'
                          ? 'the two types are made one here'
                          : why === 'end'
                            ? 'the lens ends here'
                            : 'it is called here',
            });
            if (error.related.length === 2) break;
        }
        if (limit.loc >= 0)
            error.related.push({
                loc: limit.loc,
                label: 'the limit is written here',
            });
        error.help.push(
            limit.parameter
                ? `this limits what the function may be given. To accept any callback, write an effect variable, as in \`() ={!e}> ()\`, and add \`!e\` to the effects of the function that calls it`
                : `add \`${
                      written.startsWith('!') ? written : `!${written}`
                  }\` to the \`={...}>\` that limits it`,
        );
        throw error;
    }
    /** Make the effects of two types of one shape the same, leaving the types alone. */
    linkEffects(a: Ty, b: Ty, seen = new Set<Ty>()): void {
        a = this.prune(a);
        b = this.prune(b);
        if (seen.has(a)) return;
        seen.add(a);
        const flows = (x: FlowTy, y: FlowTy) => {
            if (x.tag === 'plain' && y.tag === 'plain') this.linkEffects(x.value, y.value, seen);
            else if (x.tag === 'flow' && y.tag === 'flow') {
                this.effects.merge(x.effects, y.effects, NOWHERE);
                this.linkEffects(x.read, y.read, seen);
                this.linkEffects(x.write, y.write, seen);
            }
        };
        const named = (x: { name: string; type: Ty }[], y: { name: string; type: Ty }[]) => {
            for (const f of x) {
                const other = y.find((g) => g.name === f.name);
                if (other) this.linkEffects(f.type, other.type, seen);
            }
        };
        const each = (x: Ty[], y: Ty[]) =>
            x.forEach((t, i) => y[i] && this.linkEffects(t, y[i]!, seen));
        if (a.tag === 'fn' && b.tag === 'fn') {
            this.effects.merge(a.effects, b.effects, NOWHERE);
            a.args.forEach((x, i) => b.args[i] && flows(x, b.args[i]!));
            flows(a.result, b.result);
            if (a.needs && b.needs) this.linkEffects(a.needs, b.needs, seen);
            if (a.throws && b.throws) this.linkEffects(a.throws, b.throws, seen);
        } else if (a.tag === 'tuple' && b.tag === 'tuple') each(a.items, b.items);
        else if (a.tag === 'con' && b.tag === 'con') each(a.args, b.args);
        else if (a.tag === 'union' && b.tag === 'union') this.linkEffects(a.row, b.row, seen);
        else if (a.tag === 'record' && b.tag === 'record') named(a.fields, b.fields);
        else if (a.tag === 'needs' && b.tag === 'needs') named(a.entries, b.entries);
    }
    /**
     * A value of a function type is about to go somewhere. Where its effects are limited,
     * it goes as a copy that may be taken to perform more: a function that does less fits
     * wherever one that does more is expected.
     */
    relaxEffects(t: Ty, loc: number): Ty {
        const found = this.prune(t);
        if (found.tag !== 'fn' || !this.effects.bounded(found.effects)) return t;
        const copy: Ty = { ...found, effects: freshEffect() };
        this.effects.include(found.effects, copy.effects, loc);
        return this.alike(copy, found);
    }
    /** What is being checked now, which is where a variable bound now gets its type from. */
    at?: { loc: number; end?: number };
    private origins = new Map<number, { loc: number; end?: number }>();
    /** The way from the types first given to `unify` to those it is comparing now. */
    private trail: PathStep[] = [];
    private unifying?: [Ty, Ty];
    private step(step: PathStep, unify: () => void): void {
        this.trail.push(step);
        try {
            unify();
        } finally {
            this.trail.pop();
        }
    }
    /** Where the type `t` stands for came from, following it from variable to variable. */
    originOf(t: Ty): { loc: number; end?: number } | undefined {
        let found: { loc: number; end?: number } | undefined;
        const seen = new Set<number>();
        while (t.tag === 'meta' && !seen.has(t.id)) {
            seen.add(t.id);
            found = this.origins.get(t.id) ?? found;
            const next = this.substitutions.get(t.id);
            if (!next) break;
            t = next;
        }
        return found;
    }
    /** An error that two types differ, which the caller may go on to explain. */
    private differ(
        a: Ty,
        b: Ty,
        loc: number,
        note?: Mismatch['note'],
        code = 'type-mismatch',
        message?: string,
    ): TypeDiagnostic {
        const [left, right] = this.printTogether([a, b]);
        const error = new TypeDiagnostic(
            code,
            loc,
            message ??
                // A note may start by closing the sentence it is added to.
                `type mismatch between \`${left}\` and \`${right}\`${
                    note ? `: ${note((t) => this.printed(t)).replace(/^\. /, '')}` : ''
                }`,
        );
        error.mismatch = {
            whole: this.unifying ?? [a, b],
            leaf: [a, b],
            path: [...this.trail],
            note,
        };
        return error;
    }
    /** Prints types so that a variable has one name in all that one of these prints. */
    printer(): (t: Ty) => string {
        const names = new Map<number, string>();
        return (t) => this.printed(t, names);
    }
    /** Types printed so that a variable has one name in all of them. */
    printTogether(types: Ty[]): string[] {
        return types.map(this.printer());
    }
    private obligations: {
        predicate: Predicate;
        type: Ty;
        loc: number;
        diagnostic?: [string, string];
    }[] = [];
    require(predicate: Predicate, type: Ty, loc: number, diagnostic?: [string, string]): void {
        this.obligations.push({ predicate, type, loc, diagnostic });
    }
    /** Discharge concrete obligations and export those on the final contract's parameters. */
    finishBounds(
        scheme: Scheme,
        bodyVariables: Map<number, Ty>,
        unions: ReturnType<typeof comparableUnions>,
        linear: (name: string) => boolean,
    ): void {
        const bounds: Bound[] = [],
            held = new Set<number>();
        for (const { predicate, type, loc, diagnostic } of this.obligations) {
            const resolved = mapType(this.resolve(type), (t) =>
                t.tag === 'meta' ? bodyVariables.get(t.id) : undefined,
            );
            const copiesNoFunction = this.singleUseFunctions && predicate === 'Copyable';
            const remaining = requirements<number>(
                predicate,
                resolved,
                unions,
                linear,
                copiesNoFunction,
            );
            if (!remaining) {
                if (copiesNoFunction) {
                    // A caller with a more particular reason to refuse says so.
                    const [code, message] = diagnostic ?? [
                        'function-copy',
                        'In pure mode a function value is used once, so it cannot be copied, and neither can a value that holds one',
                    ];
                    throw new TypeDiagnostic(code, loc, message);
                }
                // Such a closure may be dropped: if dropping is fine, copying it is what failed.
                if (
                    predicate === 'Copyable' &&
                    requirements<number>('Droppable', resolved, unions, linear)
                )
                    throw new TypeDiagnostic('shared-closure', loc, STATEFUL_CLOSURE);
                const [code, message] = diagnostic ?? predicateErrors[predicate];
                throw new TypeDiagnostic(code, loc, message);
            }
            for (const variable of remaining) {
                const parameter = scheme.quantified.indexOf(variable);
                if (parameter >= 0 && diagnostic?.[0] === 'linear-live-at-throw')
                    held.add(parameter);
                if (
                    parameter >= 0 &&
                    !bounds.some((b) => b.parameter === parameter && b.predicate === predicate)
                )
                    bounds.push({ predicate, parameter });
            }
        }
        if (bounds.length) scheme.bounds = bounds;
        if (held.size) scheme.heldAcrossThrow = [...held];
    }
    /** Every scheme that the obligations so far bear on has had its bounds. */
    clearBounds(): void {
        this.obligations = [];
    }
    /**
     * A type that must be a number and is part of no scheme, such as that of a parameter of a
     * closure nothing calls, is `Int`: no caller is left to choose it. Each of `schemes` is
     * given with what its contract made of the inferred variables.
     */
    defaultNumbers(schemes: readonly (readonly [Scheme, Map<number, Ty>])[]): void {
        // Words first: `Int` would not satisfy a variable that must be one.
        for (const words of [true, false])
            for (const { predicate, type, loc } of this.obligations) {
                if (!isNumberPredicate(predicate) || (predicate === 'Word') !== words) continue;
                const seen = schemes.map(
                    ([scheme, bodyVariables]) =>
                        [
                            scheme,
                            mapType(this.resolve(type), (t) =>
                                t.tag === 'meta' ? bodyVariables.get(t.id) : undefined,
                            ),
                        ] as const,
                );
                if (
                    seen.some(([scheme, t]) => t.tag === 'meta' && scheme.quantified.includes(t.id))
                )
                    continue;
                for (const [, resolved] of seen)
                    if (resolved.tag === 'meta') {
                        this.unify(resolved, con(words ? 'U32' : 'Int'), loc);
                        break;
                    }
            }
    }
    /** Whether `t` is a variable that can only turn out to be a number or the like. */
    isNumberVariable(t: Ty): boolean {
        const found = this.prune(t);
        if (found.tag !== 'meta' && found.tag !== 'rigid') return false;
        return this.obligations.some(({ predicate, type }) => {
            if (!isNumberPredicate(predicate)) return false;
            const other = this.prune(type);
            return (other.tag === 'meta' || other.tag === 'rigid') && other.id === found.id;
        });
    }
    /** The types of literals written without a point: each can only become `Int` or `Float`. */
    private literalMetas = new Set<number>();
    markLiteral(t: Ty, origin?: { loc: number; end?: number }): void {
        if (t.tag !== 'meta') return;
        this.literalMetas.add(t.id);
        if (origin) this.origins.set(t.id, origin);
    }
    private isLiteral(t: Ty): boolean {
        return t.tag === 'meta' && this.literalMetas.has(t.id);
    }
    /**
     * `t` as a check on its shape should see it. A literal's type is not decided yet, but it is
     * not unknown either: it is a number, and `Int` is what it is if nothing says more.
     */
    shape(t: Ty): Ty {
        const found = this.prune(t);
        return this.isLiteral(found) ? con('Int') : found;
    }
    private substitutions = new Map<number, Ty>();
    private modeMetas = new Set<number>();
    /** Modes that fall back to something other than owned: see `openMode`. */
    private modeDefaults = new Map<number, Ty>();
    /** Row variables, metas and rigids alike, with the labels each must lack. */
    private lacks = new Map<number, Set<string>>();
    /** The row variables that are rows of constructors; the others are rows of fields. */
    private unionRows = new Set<number>();
    /** Variables that may not be bound while a body is checked against a limit on its needs. */
    readonly frozen = new Set<number>();
    private isRigid(t: Ty): boolean {
        return t.tag === 'rigid' || (t.tag === 'meta' && this.frozen.has(t.id));
    }
    /** Variables standing for part of a dependency's type: see `selfContained`. */
    private entryMetas = new Set<number>();
    /** The declared constructors, which a misspelled one may have meant: see `misspelled`. */
    declaredConstructors: readonly string[] = [];
    /** Each `:=` type, whose cases a structural tag may have been meant as. */
    nominalTypes: ReadonlyMap<string, { cases: readonly string[]; wraps: boolean }> = new Map();
    /** What to say where a structural union meets a `:=` type that has one of its tags. */
    private unwrapped(a: Ty, b: Ty): string | undefined {
        const [named, other] = a.tag === 'con' ? [a, b] : [b, a];
        if (named.tag !== 'con' || other.tag !== 'union') return undefined;
        const nominal = this.nominalTypes.get(named.name),
            row = this.prune(other.row);
        if (!nominal || row.tag !== 'record') return undefined;
        const tag = row.fields.find((f) => nominal.cases.includes(f.name))?.name;
        if (tag === undefined) return undefined;
        return nominal.wraps
            ? `\`${tag}(...)\` is a structural tag, not a \`${named.name}\`; to build one write \`${named.name}.(...)\``
            : `a structural union is not a \`${named.name}\`; where \`${tag}\` is written, write \`${named.name}.${tag}\``;
    }
    /** Pure mode: a function value is used once, so nothing that holds one can be copied. */
    singleUseFunctions = false;
    /** Dual mode: a function stored as a dependency reads its plain arguments. */
    plainEntries = false;
    /** Variables standing for what a channel carries: any function they turn out to be is one-use. */
    private carriedMetas = new Set<number>();
    fresh(): Ty {
        return { tag: 'meta', id: this.next++ };
    }
    rigid(): Ty {
        return { tag: 'rigid', id: this.next++ };
    }
    /**
     * `value` is carried by a channel (docs/concurrency.md). A channel's type says what kind of
     * function it carries. Where nothing does, because only a call has been seen, the kind
     * stays open until the whole item shows what it does with one.
     */
    private carried(value: Ty): void {
        const t = this.prune(value);
        if (t.tag === 'meta') this.carriedMetas.add(t.id);
        else if (t.tag === 'fn') {
            if (t.unstated && !t.open) this.openKind(t, 0);
        } else if (t.tag === 'tuple') t.items.forEach((v) => this.carried(v));
        else if (t.tag === 'record') {
            t.fields.forEach((f) => this.carried(f.type));
            if (t.rest) this.carried(t.rest);
        } else if (t.tag === 'union') this.carried(t.row);
        else if (t.tag === 'con' && t.name !== CHANNEL) t.args.forEach((v) => this.carried(v));
    }
    /**
     * `t` is part of a dependency. A function there cannot itself need dependencies, or the
     * type of what it needs could contain itself; and in dual mode a parameter nothing says is
     * `mut` only reads. This applies to whatever its variables turn out to be.
     */
    selfContained(t: Ty, loc: number): void {
        const p = this.prune(t);
        switch (p.tag) {
            case 'meta':
                this.entryMetas.add(p.id);
                return;
            case 'rigid':
                return;
            case 'fn':
                if (p.needs) this.requireNothing(p.needs, loc);
                if (p.throws) this.selfContained(p.throws, loc);
                for (const a of [...p.args, p.result])
                    if (a.tag === 'plain') this.selfContained(a.value, loc);
                    else {
                        this.selfContained(a.read, loc);
                        this.selfContained(a.write, loc);
                    }
                if (this.plainEntries)
                    for (const a of p.args)
                        if (a.tag === 'plain' && this.isUndecided(a.mode))
                            this.unifyMode(a.mode, SHARED, loc);
                return;
            case 'tuple':
                p.items.forEach((v) => this.selfContained(v, loc));
                return;
            case 'record':
                p.fields.forEach((f) => this.selfContained(f.type, loc));
                if (p.rest) this.selfContained(p.rest, loc);
                return;
            case 'union':
                this.selfContained(p.row, loc);
                return;
            case 'con':
                p.args.forEach((v) => this.selfContained(v, loc));
                return;
            case 'needs':
                return;
        }
    }
    /** Whether a value of this type is already known to be part of a dependency. */
    isDependency(t: Ty): boolean {
        const p = this.prune(t);
        return p.tag === 'meta' && this.entryMetas.has(p.id);
    }
    private requireNothing(row: Ty, loc: number): void {
        const t = this.prune(row);
        if (t.tag === 'needs' && t.entries.length)
            throw new TypeDiagnostic(
                'needy-dependency',
                loc,
                `A function stored in a dependency cannot need dependencies itself, but this one needs ${t.entries
                    .map((e) => e.name)
                    .join(', ')}`,
            );
        this.unify(t, NO_NEEDS, loc);
    }
    /**
     * The type of the first entry `name` of `row`, which gains one if its remainder allows.
     * `from` is where the need arose.
     */
    requireEntry(row: Ty, name: string, loc: number, from: number = loc): Ty {
        const t = this.prune(row);
        const entry = t.tag === 'needs' ? t.entries.find((e) => e.name === name) : undefined;
        if (entry) return entry.type;
        const open = t.tag === 'meta' ? t : t.tag === 'needs' ? t.rest && this.prune(t.rest) : null;
        if (!open || open.tag !== 'meta' || this.frozen.has(open.id))
            throw new TypeDiagnostic(
                'missing-dependency',
                loc,
                `The dependency ${name} is not among what this function may need`,
            );
        const type = this.fresh();
        this.unify(open, needs([{ name, type, from }], this.fresh()), loc);
        this.selfContained(type, loc);
        return type;
    }
    private unifyNeeds(a: Ty, b: Ty, loc: number): void {
        const mismatch = (): never => {
            throw new TypeDiagnostic(
                'needs-mismatch',
                loc,
                `These functions need different dependencies: ${printNeeds(
                    this.resolve(a),
                )} and ${printNeeds(this.resolve(b))}`,
            );
        };
        const left = this.prune(a),
            right = this.prune(b);
        if (left.tag !== 'needs' || right.tag !== 'needs') return this.unify(left, right, loc);
        // Entries of one name match in order; what is left over goes to the other remainder.
        const unmatched = (from: Need[], other: Need[]) => {
            const seen = new Map<string, number>();
            return from.filter((e) => {
                const n = seen.get(e.name) ?? 0;
                seen.set(e.name, n + 1);
                const match = other.filter((o) => o.name === e.name)[n];
                return !match;
            });
        };
        const used = new Map<string, number>();
        for (const e of left.entries) {
            const n = used.get(e.name) ?? 0;
            used.set(e.name, n + 1);
            const match = right.entries.filter((o) => o.name === e.name)[n];
            if (match)
                this.step({ kind: 'dependency', name: e.name }, () =>
                    this.unify(e.type, match.type, loc),
                );
        }
        if (this.prune(left) !== left || this.prune(right) !== right)
            return this.unifyNeeds(left, right, loc);
        const onlyLeft = unmatched(left.entries, right.entries),
            onlyRight = unmatched(right.entries, left.entries);
        const l = left.rest,
            r = right.rest;
        if (!l && !r) {
            if (onlyLeft.length || onlyRight.length) mismatch();
            return;
        }
        if (!l || !r) {
            const [open, missing, surplus] = l
                ? [l, onlyLeft, onlyRight]
                : [r!, onlyRight, onlyLeft];
            if (missing.length || open.tag !== 'meta' || this.isRigid(open)) mismatch();
            return this.unify(open, needs(surplus), loc);
        }
        if ((l.tag === 'meta' || l.tag === 'rigid') && (r.tag === 'meta' || r.tag === 'rigid'))
            if (l.id === r.id) {
                // Different leftovers on one remainder would never stop being rewritten.
                if (onlyLeft.length || onlyRight.length) mismatch();
                return;
            }
        if (!onlyLeft.length && !onlyRight.length) return this.unify(l, r, loc);
        if (this.isRigid(l) && this.isRigid(r)) mismatch();
        if (this.isRigid(l)) {
            if (onlyRight.length) mismatch();
            return this.unify(r, needs(onlyLeft, l), loc);
        }
        if (this.isRigid(r)) {
            if (onlyLeft.length) mismatch();
            return this.unify(l, needs(onlyRight, r), loc);
        }
        if (!onlyLeft.length) return this.unify(l, needs(onlyRight, r), loc);
        if (!onlyRight.length) return this.unify(r, needs(onlyLeft, l), loc);
        const tail = this.fresh();
        this.unify(l, needs(onlyRight, tail), loc);
        this.unify(r, needs(onlyLeft, tail), loc);
    }
    private openKinds = new Set<OpenKind>();
    /** Leave the kind of `t` open. Until it is chosen it is treated as must-call. */
    openKind(t: Ty & { tag: 'fn' }, floor: number): void {
        const open: OpenKind = { floor, members: [] };
        this.openKinds.add(open);
        this.join(open, t);
    }
    private join(open: OpenKind, t: Ty & { tag: 'fn' }): void {
        open.members.push(t);
        t.open = open;
        t.capture = 'linear';
        delete t.unstated;
    }
    /** A copy of a function type is of the same kind, stated or not, as the original. */
    alike(copy: Ty, original: Ty): Ty {
        if (copy.tag === 'fn' && original.tag === 'fn' && copy !== original) {
            if (original.open) this.join(original.open, copy);
            else if (original.unstated) copy.unstated = true;
        }
        return copy;
    }
    /** Choose an open kind. Nothing below what has been sent where it is expected will do. */
    stateKind(open: OpenKind, capture: Capture | undefined): void {
        if (kindRank(capture) < open.floor) return;
        this.openKinds.delete(open);
        for (const member of open.members) {
            delete member.open;
            if (capture) member.capture = capture;
            else delete member.capture;
        }
    }
    private unifyKinds(a: Ty & { tag: 'fn' }, b: Ty & { tag: 'fn' }): void {
        if (a.open && b.open) {
            if (a.open === b.open) return;
            const gone = b.open;
            a.open.floor = Math.max(a.open.floor, gone.floor);
            if (gone.abandoned) a.open.abandoned = true;
            this.openKinds.delete(gone);
            for (const member of gone.members) this.join(a.open, member);
        } else if (a.open || b.open) {
            const [open, other] = a.open ? [a.open, b] : [b.open!, a];
            if (other.unstated) this.join(open, other);
            else this.stateKind(open, other.capture);
        } else if (a.unstated !== b.unstated) {
            delete a.unstated;
            delete b.unstated;
        }
    }
    /** A value of type `t` is left behind somewhere without having been consumed. */
    abandoned(t: Ty): void {
        const p = this.prune(t);
        if (p.tag === 'fn') {
            if (p.open) p.open.abandoned = true;
        } else if (p.tag === 'tuple') p.items.forEach((v) => this.abandoned(v));
        else if (p.tag === 'record') p.fields.forEach((f) => this.abandoned(f.type));
        else if (p.tag === 'union') this.abandoned(p.row);
        else if (p.tag === 'con' && p.name !== CHANNEL) p.args.forEach((v) => this.abandoned(v));
    }
    /**
     * Each open kind becomes the one that accepts the most senders among those the item's
     * uses allow: must-call if every use only calls, a closure with state if one may drop
     * it, and a reusable function if one copies it.
     */
    settleOpenKinds(): void {
        const holds = (t: Ty, open: OpenKind): boolean => {
            const p = this.prune(t);
            if (p.tag === 'fn') return p.open === open;
            if (p.tag === 'tuple') return p.items.some((v) => holds(v, open));
            if (p.tag === 'record') return p.fields.some((f) => holds(f.type, open));
            if (p.tag === 'union') return holds(p.row, open);
            return p.tag === 'con' && p.name !== CHANNEL && p.args.some((v) => holds(v, open));
        };
        for (const open of [...this.openKinds]) {
            let allowed = open.abandoned ? 1 : 2;
            for (const { predicate, type } of this.obligations)
                if ((predicate === 'Copyable' || predicate === 'Droppable') && holds(type, open))
                    allowed = Math.min(allowed, predicate === 'Copyable' ? 0 : 1);
            // A sender that needs more than the uses allow is reported where the uses are.
            this.stateKind(open, kinds[Math.max(allowed, open.floor)]);
        }
    }
    /** Apply `carried` to what every channel type within `t` carries. */
    channels(t: Ty): void {
        mapType(t, (v) => {
            if (v.tag === 'con' && v.name === CHANNEL) v.args.forEach((a) => this.carried(a));
            return undefined;
        });
    }
    prune(t: Ty): Ty {
        if (t.tag === 'record') {
            if (!t.rest) return t;
            const rest = this.prune(t.rest);
            return rest === t.rest ? t : record(t.fields, rest);
        }
        if (t.tag === 'needs') {
            if (!t.rest) return t;
            const rest = this.prune(t.rest);
            return rest === t.rest ? t : needs(t.entries, rest);
        }
        if (t.tag !== 'meta') return t;
        const value = this.substitutions.get(t.id);
        if (!value) return t;
        const result = this.prune(value);
        this.substitutions.set(t.id, result);
        return result;
    }
    /** The labels a row variable must lack, or undefined for a variable that is not a row. */
    rowLacks(id: number): ReadonlySet<string> | undefined {
        return this.lacks.get(id);
    }
    /** What a row variable stands for, or undefined for a variable that is not a row. */
    rowKind(id: number): RowKind | undefined {
        if (!this.lacks.has(id)) return undefined;
        return this.unionRows.has(id) ? 'union' : 'record';
    }
    /** The kind of whichever of these row variables has one. */
    private kindOfRows(...rows: (Ty | undefined)[]): RowKind {
        for (const row of rows) {
            const t = row && this.prune(row);
            if (t && (t.tag === 'meta' || t.tag === 'rigid')) {
                const kind = this.rowKind(t.id);
                if (kind) return kind;
            }
        }
        return 'record';
    }
    private expectedRow(kind: RowKind, found: Ty, loc: number): never {
        throw new TypeDiagnostic(
            'type-mismatch',
            loc,
            `expected ${
                kind === 'union' ? 'a union' : 'a record'
            }, but found \`${this.printed(found)}\``,
        );
    }
    /** Require that `row` is a row, or a row variable, without the label `label`. */
    requireLacks(row: Ty, label: string, loc: number, kind: RowKind = 'record'): void {
        const t = this.prune(row);
        if (t.tag === 'record') {
            if (t.fields.some((f) => f.name === label))
                throw new TypeDiagnostic(
                    'row-lacks',
                    loc,
                    kind === 'union'
                        ? `Union already has a case ${label}, which this use requires it to lack`
                        : `Record already has a field ${label}, which this use requires it to lack`,
                );
            if (t.rest) this.requireLacks(t.rest, label, loc, kind);
        } else if (t.tag === 'meta' || t.tag === 'rigid') {
            this.markRow(t, kind, loc).add(label);
        } else this.expectedRow(kind, t, loc);
    }
    /** Record that a variable stands for the fields of a record, or the cases of a union. */
    markRow(t: Ty & { tag: 'meta' | 'rigid' }, kind: RowKind = 'record', loc = 0): Set<string> {
        let set = this.lacks.get(t.id);
        if (!set) {
            this.lacks.set(t.id, (set = new Set()));
            if (kind === 'union') this.unionRows.add(t.id);
        } else if (this.unionRows.has(t.id) !== (kind === 'union'))
            throw new TypeDiagnostic(
                'row-kind',
                loc,
                'One type variable cannot stand for both the other fields of a record and the other cases of a union',
            );
        return set;
    }
    /** Say a row variable stands for nothing more. False where something else decides that. */
    closeRow(row: Ty, loc: number): boolean {
        const t = this.prune(row);
        if (t.tag !== 'meta' || this.frozen.has(t.id)) return false;
        this.unify(t, record([]), loc);
        return true;
    }
    /** An open or closed row whose remainder lacks every one of `fields`. */
    row(
        fields: { name: string; type: Ty }[],
        rest: Ty | undefined,
        loc: number,
        kind: RowKind = 'record',
    ): Ty {
        if (!rest) return record(fields);
        const tail = this.prune(rest);
        if (tail.tag === 'meta' || tail.tag === 'rigid') this.markRow(tail, kind, loc);
        else if (tail.tag !== 'record') this.expectedRow(kind, tail, loc);
        for (const f of fields) this.requireLacks(tail, f.name, loc, kind);
        return record(fields, tail);
    }
    /** A union of the listed constructors, open to the cases of `rest` if there is one. */
    cases(cases: { name: string; args: Ty[] }[], rest: Ty | undefined, loc: number): Ty {
        return union(
            this.row(
                cases.map((c) => ({ name: c.name, type: tuple(...c.args) })),
                rest,
                loc,
                'union',
            ),
        );
    }
    /** Two unions unify as their rows do. What they most often differ in is said in their terms. */
    private unifyUnions(a: Ty & { tag: 'union' }, b: Ty & { tag: 'union' }, loc: number): void {
        const left = this.prune(a.row),
            right = this.prune(b.row);
        if (left.tag === 'record' && right.tag === 'record') {
            for (const f of left.fields) {
                const match = right.fields.find((g) => g.name === f.name);
                const one = this.prune(f.type),
                    other = match && this.prune(match.type);
                if (
                    one.tag === 'tuple' &&
                    other?.tag === 'tuple' &&
                    one.items.length !== other.items.length
                )
                    throw new TypeDiagnostic(
                        'constructor-arity',
                        loc,
                        `Constructor ${f.name} is given ${one.items.length} argument${
                            one.items.length === 1 ? '' : 's'
                        } in one place and ${other.items.length} in another: ${this.printTogether([
                            a,
                            b,
                        ])
                            .map((t) => `\`${t}\``)
                            .join(' and ')}`,
                    );
            }
            for (const [closed, open, shown] of [
                [left, right, a],
                [right, left, b],
            ] as const) {
                if (closed.rest) continue;
                const extra = open.fields.filter(
                    (f) => !closed.fields.some((g) => g.name === f.name),
                );
                if (extra.length) {
                    const missing = extra.map((f) => f.name),
                        hint = this.misspelled(
                            missing,
                            closed.fields.map((f) => f.name),
                        );
                    throw this.differ(
                        a,
                        b,
                        loc,
                        (print) => `\`${print(shown)}\` has no case ${missing.join(', ')}${hint}`,
                    );
                }
            }
        }
        // What a case holds comes first, so a mismatch there is reported as itself.
        if (left.tag === 'record' && right.tag === 'record')
            for (const f of left.fields) {
                const match = right.fields.find((g) => g.name === f.name);
                if (!match) continue;
                const one = this.prune(f.type),
                    other = this.prune(match.type);
                if (one.tag !== 'tuple' || other.tag !== 'tuple') this.unify(one, other, loc);
                else this.step({ kind: 'case', name: f.name }, () => this.unify(one, other, loc));
            }
        try {
            this.unify(left, right, loc);
        } catch (e) {
            // What is left is a mismatch between the rows, which print as unions.
            if (e instanceof TypeDiagnostic && e.code === 'type-mismatch')
                throw this.differ(a, b, loc);
            throw e;
        }
    }
    private unifyRecords(a: Ty, b: Ty, loc: number): void {
        const mismatch = (): never => {
            const kind = this.kindOfRows(
                a.tag === 'record' ? a.rest : a,
                b.tag === 'record' ? b.rest : b,
            );
            const shown = (t: Ty) => (kind === 'union' ? union(t) : t);
            throw this.differ(shown(a), shown(b), loc);
        };
        const left = this.prune(a),
            right = this.prune(b);
        // A field's payload may settle either remainder, so decompose again until none does.
        if (left.tag !== 'record' || right.tag !== 'record') return this.unify(left, right, loc);
        const other = new Map(right.fields.map((f) => [f.name, f.type]));
        for (const f of left.fields) {
            const match = other.get(f.name);
            if (match)
                this.step({ kind: 'field', name: f.name }, () => this.unify(f.type, match, loc));
        }
        if (this.prune(left) !== left || this.prune(right) !== right)
            return this.unifyRecords(left, right, loc);
        const onlyLeft = left.fields.filter((f) => !other.has(f.name)),
            onlyRight = right.fields.filter((f) => !left.fields.some((g) => g.name === f.name));
        const l = left.rest,
            r = right.rest;
        if (!l && !r) {
            if (onlyLeft.length || onlyRight.length) mismatch();
            return;
        }
        if (!l || !r) {
            // The closed side cannot gain a field, so the open side's remainder is the surplus.
            const [open, missing, surplus] = l
                ? [l, onlyLeft, onlyRight]
                : [r!, onlyRight, onlyLeft];
            if (missing.length || open.tag !== 'meta') mismatch();
            return this.unify(open, record(surplus), loc);
        }
        const kind = this.kindOfRows(l, r);
        if ((l.tag === 'meta' || l.tag === 'rigid') && (r.tag === 'meta' || r.tag === 'rigid')) {
            if (l.id === r.id) {
                if (onlyLeft.length || onlyRight.length) mismatch();
                return;
            }
        }
        if (!onlyLeft.length && !onlyRight.length)
            return l.tag === 'meta' ? this.unify(l, r, loc) : this.unify(r, l, loc);
        if (l.tag === 'rigid' && r.tag === 'rigid') mismatch();
        // A rigid side cannot gain a field, so the flexible side may bring none of its own.
        if (l.tag === 'rigid') {
            if (onlyRight.length) mismatch();
            return this.unify(r, this.row(onlyLeft, l, loc, kind), loc);
        }
        if (r.tag === 'rigid') {
            if (onlyLeft.length) mismatch();
            return this.unify(l, this.row(onlyRight, r, loc, kind), loc);
        }
        // With one side's surplus empty, its remainder is all of the other side.
        if (!onlyLeft.length) return this.unify(l, this.row(onlyRight, r, loc, kind), loc);
        if (!onlyRight.length) return this.unify(r, this.row(onlyLeft, l, loc, kind), loc);
        const tail = this.fresh() as Ty & { tag: 'meta' };
        this.markRow(tail, kind, loc);
        this.unify(l, this.row(onlyRight, tail, loc, kind), loc);
        this.unify(r, this.row(onlyLeft, tail, loc, kind), loc);
    }
    /** A hint for the first of `names` that looks like one of `meant` written wrong. */
    private misspelled(names: readonly string[], meant: readonly string[]): string {
        for (const name of names) {
            const found = similarName(name, meant);
            if (found) return `. Did you mean ${found} rather than ${name}?`;
        }
        return '';
    }
    /**
     * A declared type meeting a structural union usually means that a constructor of one is
     * not among the other's: say which names are taken as new.
     */
    private undeclared(a: Ty, b: Ty): string {
        const [named, other] = a.tag === 'con' ? [a, b] : [b, a];
        if (named.tag !== 'con' || other.tag !== 'union') return '';
        const row = this.prune(other.row);
        if (row.tag !== 'record') return '';
        const names = row.fields.map((f) => f.name);
        if (!names.length) return '';
        return `. ${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} not declared, so ${
            names.length === 1 ? 'it makes' : 'they make'
        } a structural union, which is never ${named.name}${this.misspelled(
            names,
            this.declaredConstructors,
        )}`;
    }
    /** Whether a union is anywhere within `t`. */
    private holdsUnion(t: Ty): boolean {
        let found = false;
        mapType(this.resolve(t), (v) => {
            if (v.tag === 'union') found = true;
            return undefined;
        });
        return found;
    }
    resolve(t: Ty): Ty {
        return mapType(t, (v) => {
            const p = this.prune(v);
            return p !== v ? this.resolve(p) : undefined;
        });
    }
    free(t: Ty): Set<number> {
        const ids = new Set<number>();
        mapType(this.resolve(t), (v) => {
            if (v.tag === 'meta') ids.add(v.id);
            return undefined;
        });
        return ids;
    }
    instantiate(s: Scheme, rigid = false): Ty {
        return this.instantiateWithArguments(s, rigid).type;
    }
    instantiateWithArguments(
        s: Scheme,
        rigid = false,
        loc = 0,
        /** Quantified variables that stay open in a rigid instance. */
        flexible?: ReadonlySet<number>,
    ): { type: Ty; arguments: Map<number, Ty> } {
        const vars = new Map(
            s.quantified.map((id) => [
                id,
                rigid && !flexible?.has(id) ? this.rigid() : this.fresh(),
            ]),
        );
        let type = mapType(this.resolve(s.body), (t) =>
            t.tag === 'meta' ? vars.get(t.id) : undefined,
        );
        if (s.effects) {
            const fresh = this.effects.instantiate(
                s.effects,
                rigid ? new Set() : effectPositions(this.resolve(s.body)).open,
                this.at?.loc ?? NOWHERE,
                !rigid,
            );
            type = mapEffects(type, (id) => fresh.get(id) ?? id);
        }
        this.channels(type);
        for (const r of s.rows ?? []) {
            const value = vars.get(s.quantified[r.parameter]!);
            if (!value || (value.tag !== 'meta' && value.tag !== 'rigid'))
                throw new TypeDiagnostic(
                    'open-signature',
                    loc,
                    'Row constraint on an unquantified parameter',
                );
            const lacks = this.markRow(value, r.kind ?? 'record', loc);
            r.lacks.forEach((label) => lacks.add(label));
        }
        for (const b of s.bounds ?? []) {
            const value = vars.get(s.quantified[b.parameter]!);
            if (!value)
                throw new TypeDiagnostic(
                    'open-signature',
                    loc,
                    'Constraint on an unquantified parameter',
                );
            this.require(
                b.predicate,
                value,
                loc,
                b.predicate === 'Droppable' && s.heldAcrossThrow?.includes(b.parameter)
                    ? [
                          'linear-live-at-throw',
                          'This holds the value across a call that may throw, so it cannot be linear. A signature in which that call throws nothing, as in `={e, []}>`, would allow it',
                      ]
                    : undefined,
            );
        }
        return { type, arguments: vars };
    }
    generalize(t: Ty, environment: Scheme[]): Scheme {
        const excluded = new Set(
            environment.flatMap((s) =>
                [...this.free(s.body)].filter((id) => !s.quantified.includes(id)),
            ),
        );
        // A mode nothing decided is owned, unless it says otherwise, and it is not a type
        // parameter.
        for (const id of this.free(t))
            if (this.modeMetas.has(id) && !excluded.has(id))
                this.substitutions.set(id, this.modeDefaults.get(id) ?? OWNED);
        const quantified = [...this.free(t)].filter((id) => !excluded.has(id));
        const rows = this.rowConstraints(quantified);
        let body = this.resolve(t);
        const arrows: number[] = [];
        mapEffects(body, (id) => (arrows.push(id), id));
        const { renamed, entries } = this.effects.generalize(arrows);
        if (entries.length) body = mapEffects(body, (id) => renamed.get(id) ?? id);
        return {
            body,
            quantified,
            ...(rows.length ? { rows } : {}),
            ...(entries.length ? { effects: entries } : {}),
        };
    }
    rowConstraints(ids: readonly number[]): RowConstraint[] {
        return ids.flatMap((id, parameter) => {
            const lacks = this.lacks.get(id);
            if (!lacks) return [];
            const row: RowConstraint = { parameter, lacks: [...lacks].sort() };
            if (this.unionRows.has(id)) row.kind = 'union';
            return [row];
        });
    }
    /** `unknown` while the flag is still a meta; callers decide how to treat it. */
    replaceability(t: FlowTy & { tag: 'flow' }): 'replaceable' | 'fixed' | 'unknown' {
        const r = this.prune(t.replaceable);
        return r.tag === 'con' && r.name === FIXED_NAME
            ? 'fixed'
            : r.tag === 'con' && r.name === REPLACEABLE_NAME
              ? 'replaceable'
              : 'unknown';
    }
    /** A mode that no constraint has decided yet; generalization makes it owned. */
    freshMode(): Ty {
        const mode = this.fresh();
        this.modeMetas.add((mode as Ty & { tag: 'meta' }).id);
        return mode;
    }
    /** A mode that may still change, and is `fallback` if nothing changes it. */
    openMode(fallback: Ty): Ty {
        const mode = this.freshMode();
        this.modeDefaults.set((mode as Ty & { tag: 'meta' }).id, fallback);
        return mode;
    }
    /** Nothing says yet what this mode is, not even what it would fall back to. */
    private isUndecided(mode: Ty): boolean {
        const r = this.prune(mode);
        return r.tag === 'meta' && !this.modeDefaults.has(r.id);
    }
    /**
     * A value that was converted where it was made is now being used itself: it is what it
     * was unless something has already said otherwise, and this use converts from there.
     */
    settleOpenMode(mode: Ty): void {
        const r = this.prune(mode);
        const fallback = r.tag === 'meta' ? this.modeDefaults.get(r.id) : undefined;
        if (r.tag === 'meta' && fallback) this.substitutions.set(r.id, fallback);
    }
    /** Give every open mode nothing changed its fallback, wherever it appears. */
    settleOpenModes(): void {
        for (const [id, fallback] of this.modeDefaults) {
            const mode = this.prune({ tag: 'meta', id });
            if (mode.tag === 'meta') this.substitutions.set(mode.id, fallback);
        }
        this.modeDefaults.clear();
    }
    /** `unknown` while the mode is still a meta. */
    ownership(t: FlowTy & { tag: 'plain' }): 'owned' | 'shared' | 'unknown' {
        return this.modeOf(t.mode);
    }
    modeOf(mode: Ty): 'owned' | 'shared' | 'unknown' {
        const r = this.prune(mode);
        return r.tag === 'con' && r.name === SHARED_NAME
            ? 'shared'
            : r.tag === 'con' && r.name === OWNED_NAME
              ? 'owned'
              : 'unknown';
    }
    /** An ownership mismatch between two function types names where they differ. */
    private unifyPosition(a: Ty, b: Ty, what: string, loc: number, unify: () => void): void {
        try {
            unify();
        } catch (e) {
            // The innermost function types say the most.
            if (e instanceof TypeDiagnostic && e.code === 'mode-mismatch' && !e.positioned) {
                const located = new TypeDiagnostic(
                    'mode-mismatch',
                    loc,
                    `${this.printed(a)} and ${this.printed(
                        b,
                    )} differ in who owns ${what}: it is \`mut\` in one and shared in the other, and neither fits where the other is expected`,
                );
                located.positioned = true;
                throw located;
            }
            throw e;
        }
    }
    private printed(t: Ty, names?: Map<number, string>): string {
        // A mode nothing has decided yet prints as what it would become, and so does a
        // literal.
        const settled = mapType(this.resolve(t), (v) =>
            v.tag !== 'meta'
                ? undefined
                : this.modeMetas.has(v.id)
                  ? (this.modeDefaults.get(v.id) ?? OWNED)
                  : this.literalMetas.has(v.id)
                    ? con('Int')
                    : undefined,
        );
        return printType(settled, undefined, !this.singleUseFunctions, names);
    }
    private unifyThrows(a: Ty, b: Ty, loc: number): void {
        const shown = [a, b].map((t) => this.printed(union(this.prune(t))));
        try {
            this.unify(a, b, loc);
        } catch (e) {
            if (e instanceof TypeDiagnostic && ['type-mismatch', 'row-lacks'].includes(e.code))
                throw new TypeDiagnostic(
                    'throws-mismatch',
                    loc,
                    `These functions throw different errors: ${shown[0]} and ${shown[1]}`,
                );
            throw e;
        }
    }
    unifyMode(a: Ty, b: Ty, loc: number): void {
        try {
            this.unify(a, b, loc);
        } catch (e) {
            if (e instanceof TypeDiagnostic && e.code === 'type-mismatch')
                throw new TypeDiagnostic(
                    'mode-mismatch',
                    loc,
                    'A `mut` value does not match a plain one here; `dup` it to change modes',
                );
            throw e;
        }
    }
    /** `unknown` while a call to an unknown callee has not been settled. */
    lensOwnership(owned: Ty): 'owned' | 'borrowed' | 'unknown' {
        const r = this.prune(owned);
        return r.tag === 'con' && r.name === OWNED_LENS_NAME
            ? 'owned'
            : r.tag === 'con' && r.name === BORROWED_LENS_NAME
              ? 'borrowed'
              : 'unknown';
    }
    unifyLensOwnership(a: Ty, b: Ty, loc: number): void {
        try {
            this.unify(a, b, loc);
        } catch (e) {
            if (e instanceof TypeDiagnostic && e.code === 'type-mismatch')
                throw new TypeDiagnostic(
                    'lens-ownership-mismatch',
                    loc,
                    'An owned lens position does not match a borrowed one; a callee that is not yet known borrows, so annotate it `mut ~A` if it takes ownership',
                );
            throw e;
        }
    }
    unifyReplaceable(a: Ty, b: Ty, loc: number): void {
        try {
            this.unify(a, b, loc);
        } catch (e) {
            if (e instanceof TypeDiagnostic && e.code === 'type-mismatch')
                throw new TypeDiagnostic(
                    'replaceable-mismatch',
                    loc,
                    'A lens whose whole value can be replaced does not match one built from a constructor of borrowed fields',
                );
            throw e;
        }
    }
    /**
     * Unify two positions. An annotation on a parameter or result says nothing about
     * ownership, so it skips the modes.
     */
    unifyFlow(a: FlowTy, b: FlowTy, loc: number, modes = true): void {
        if (a.tag === 'plain' && b.tag === 'plain') {
            this.unify(a.value, b.value, loc);
            if (modes) this.unifyMode(a.mode, b.mode, loc);
            return;
        }
        if (a.tag === 'flow' && b.tag === 'flow') {
            this.unify(a.read, b.read, loc);
            this.unify(a.write, b.write, loc);
            this.unifyReplaceable(a.replaceable, b.replaceable, loc);
            if (modes) this.unifyLensOwnership(a.owned, b.owned, loc);
            this.effects.merge(a.effects, b.effects, loc);
            return;
        }
        throw new TypeDiagnostic('mode-mismatch', loc, 'Expected matching value/lens modes');
    }
    unify(a: Ty, b: Ty, loc: number): void {
        if (this.unifying) return this.unifyInner(a, b, loc);
        this.unifying = [a, b];
        try {
            this.unifyInner(a, b, loc);
        } finally {
            this.unifying = undefined;
        }
    }
    private unifyInner(a: Ty, b: Ty, loc: number): void {
        a = this.prune(a);
        b = this.prune(b);
        if (
            a === b ||
            (a.tag === b.tag &&
                (a.tag === 'meta' || a.tag === 'rigid') &&
                a.id === (b as typeof a).id)
        )
            return;
        // A literal meeting something that is no number is refused here, as an `Int` would be,
        // so the error is where the two met and rules about mismatches see it.
        const noNumber = (t: Ty) =>
            t.tag !== 'meta' && t.tag !== 'rigid' && !(t.tag === 'con' && isNumericType(t.name));
        if (this.isLiteral(a) && noNumber(b)) a = con('Int');
        else if (this.isLiteral(b) && noNumber(a)) b = con('Int');
        const bindable = (t: Ty) => t.tag === 'meta' && !this.frozen.has(t.id);
        if (bindable(a) || bindable(b)) {
            const variable = (bindable(a) ? a : b) as Ty & { tag: 'meta' };
            const value = variable === a ? b : a;
            if (this.free(value).has(variable.id))
                throw new TypeDiagnostic(
                    'infinite-type',
                    loc,
                    this.holdsUnion(value) || this.rowKind(variable.id) === 'union'
                        ? 'Type contains itself. A structural union cannot be recursive; declare it as a type of its own, with `type Name := [...]`'
                        : 'Type contains itself',
                );
            // A row variable only ever becomes fields of a record, and keeps what it lacks.
            const required = this.lacks.get(variable.id);
            if (required) {
                const kind = this.rowKind(variable.id)!;
                if (value.tag === 'meta' || value.tag === 'rigid') this.markRow(value, kind, loc);
                else if (value.tag !== 'record') this.expectedRow(kind, value, loc);
                required.forEach((label) => this.requireLacks(value, label, loc, kind));
            }
            this.substitutions.set(variable.id, value);
            if (this.at && value.tag !== 'meta' && !this.origins.has(variable.id))
                this.origins.set(variable.id, this.at);
            if (this.literalMetas.has(variable.id)) this.markLiteral(value);
            const fallback = this.modeDefaults.get(variable.id);
            if (fallback && value.tag === 'meta' && !this.modeDefaults.has(value.id))
                this.modeDefaults.set(value.id, fallback);
            if (this.entryMetas.has(variable.id)) this.selfContained(value, loc);
            if (this.carriedMetas.has(variable.id)) this.carried(value);
            if (value.tag === 'con' && value.name === CHANNEL) this.channels(value);
            return;
        }
        if (
            a.tag === 'con' &&
            b.tag === 'con' &&
            a.name === b.name &&
            a.args.length === b.args.length
        ) {
            if (a.name === CHANNEL) {
                this.channels(a);
                this.channels(b);
            }
            const of = a.name;
            a.args.forEach((v, index) =>
                this.step({ kind: 'argument', of, index }, () => this.unify(v, b.args[index], loc)),
            );
            return;
        }
        if (a.tag === 'tuple' && b.tag === 'tuple' && a.items.length === b.items.length) {
            a.items.forEach((v, index) =>
                this.step({ kind: 'item', index }, () => this.unify(v, b.items[index], loc)),
            );
            return;
        }
        if (a.tag === 'record' && b.tag === 'record') return this.unifyRecords(a, b, loc);
        if (a.tag === 'union' && b.tag === 'union') return this.unifyUnions(a, b, loc);
        if (a.tag === 'needs' && b.tag === 'needs') return this.unifyNeeds(a, b, loc);
        if (a.tag === 'fn' && b.tag === 'fn') {
            if (a.args.length !== b.args.length)
                throw new TypeDiagnostic(
                    'arity-mismatch',
                    loc,
                    `Expected ${a.args.length} arguments, found ${b.args.length}`,
                );
            this.unifyKinds(a, b);
            if (a.capture !== b.capture)
                throw a.capture === 'linear' || b.capture === 'linear'
                    ? new TypeDiagnostic(
                          'linear-closure-mismatch',
                          loc,
                          'A closure that captured a linear value or an owned lens must be called, or passed to a function that is known to consume it',
                      )
                    : new TypeDiagnostic(
                          'stateful-closure-mismatch',
                          loc,
                          'One of these functions captured a `mut` value, so it is called only once, and the other can be called again. They cannot be mixed yet',
                      );
            const [first, second] = [a, b];
            a.args.forEach((v, index) =>
                this.unifyPosition(first, second, `parameter ${index + 1}`, loc, () =>
                    this.step({ kind: 'parameter', index }, () =>
                        this.unifyFlow(v, second.args[index]!, loc),
                    ),
                ),
            );
            this.unifyPosition(first, second, 'the result', loc, () =>
                this.step({ kind: 'result' }, () =>
                    this.unifyFlow(first.result, second.result, loc),
                ),
            );
            this.unify(a.needs ?? NO_NEEDS, b.needs ?? NO_NEEDS, loc);
            this.unifyThrows(a.throws ?? NO_THROWS, b.throws ?? NO_THROWS, loc);
            this.effects.merge(a.effects, b.effects, loc);
            return;
        }
        const hint = this.unwrapped(a, b) ?? this.undeclared(a, b);
        throw this.differ(a, b, loc, hint ? () => hint : undefined);
    }
}

/** A row of dependencies on its own, for diagnostics. */
const printNeeds = (row: Ty): string =>
    row.tag === 'needs'
        ? `{${[...row.entries.map((e) => e.name), ...(row.rest ? ['...'] : [])].join(', ')}}`
        : '{...}';
/**
 * Types print as they are written. `marks` is dual mode's, where `mut` says a position is
 * owned and an unmarked one is shared; pure mode writes no marks, every position being owned.
 */
export function printScheme(scheme: Scheme, marks = false): string {
    return printType(scheme.body, scheme, marks);
}

/** Where in a printed function type its own arrow lists errors and effects. */
export type PrintedSpans = {
    type: string;
    throws?: [number, number];
    effects?: { span: [number, number]; terms: string[] };
};

export function printSchemeSpans(scheme: Scheme, marks = false): PrintedSpans {
    let terms: string[] | undefined;
    // The printer marks what it writes, and the marks are then taken out.
    const marked = printType(scheme.body, scheme, marks, undefined, (found) => (terms = found));
    let type = '';
    const at: number[] = [];
    for (const c of marked) {
        const mark = spanMarks.indexOf(c);
        if (mark < 0) type += c;
        else at[mark] = type.length;
    }
    return {
        type,
        ...(at[0] === undefined ? {} : { throws: [at[0], at[1]!] as [number, number] }),
        ...(at[2] === undefined || !terms
            ? {}
            : { effects: { span: [at[2], at[3]!] as [number, number], terms } }),
    };
}
/** The starts and ends of the errors and of the effects; no type is written with these. */
const spanMarks = '\u0001\u0002\u0003\u0004';

export function printType(
    t: Ty,
    scheme?: Scheme,
    marks = false,
    /** The names given to variables so far, which types printed together share. */
    names = new Map<number, string>(),
    /** Mark where `t`'s own arrow lists errors and effects, and report the effect terms. */
    spanned?: (effects: string[]) => void,
): string {
    /** Row parameters print as the records they stand for; labels a record shows are implied. */
    const rows = new Map(
        (scheme?.rows ?? []).map((r) => [scheme!.quantified[r.parameter]!, new Set(r.lacks)]),
    );
    const unionRows = new Set(
        (scheme?.rows ?? [])
            .filter((r) => r.kind === 'union')
            .map((r) => scheme!.quantified[r.parameter]!),
    );
    const shown = new Map<number, Set<string>>();
    /** Only a scheme says what its arrows do; a type still being inferred prints without. */
    const effects = scheme?.effects && effectPrinter(scheme.effects, effectPositions(t).given);
    /** A needs row that appears nowhere else says nothing, so it is not printed. */
    const occurrences = new Map<number, number>();
    mapType(t, function count(v): Ty | undefined {
        if (v.tag === 'meta' || v.tag === 'rigid')
            occurrences.set(v.id, (occurrences.get(v.id) ?? 0) + 1);
        return undefined;
    });
    const rowId = (v: Ty | undefined): number | undefined =>
        v && (v.tag === 'meta' || v.tag === 'rigid') ? v.id : undefined;
    /** A row that appears nowhere else says nothing, so it is not printed. */
    const unmentioned = (v: Ty): boolean =>
        rowId(v) !== undefined && occurrences.get(rowId(v)!) === 1;
    const shownNeeds = (f: Ty & { tag: 'fn' }) =>
        f.needs && !unmentioned(f.needs) ? f.needs : undefined;
    const shownThrows = (f: Ty & { tag: 'fn' }) =>
        f.throws && !throwsNothing(f.throws) && !unmentioned(f.throws) ? f.throws : undefined;
    /** The variable standing for the rest of what an arrow needs. */
    const needsVariable = (f: Ty & { tag: 'fn' }) => {
        const row = shownNeeds(f);
        return rowId(row?.tag === 'needs' ? row.rest : row);
    };
    /**
     * Without a union in the braces, a variable there stands for what is needed and what is
     * thrown at once. These are the needs variables that can be written that way, each with
     * the throws variable it brings: wherever that one is thrown the other is needed, and it
     * appears nowhere else.
     */
    const linked = new Map<number, number>();
    {
        const arrows: (Ty & { tag: 'fn' })[] = [];
        mapType(t, function find(v): Ty | undefined {
            if (v.tag === 'fn') arrows.push(v);
            return undefined;
        });
        for (const f of arrows) {
            const n = needsVariable(f),
                thrown = rowId(shownThrows(f));
            if (n === undefined || thrown === undefined || linked.has(n)) continue;
            const bare = arrows.filter((g) => rowId(shownThrows(g)) === thrown);
            if (
                bare.length === occurrences.get(thrown) &&
                bare.every((g) => needsVariable(g) === n)
            )
                linked.set(n, thrown);
        }
    }
    const arrow = (f: Ty & { tag: 'fn' }): string => {
        const row = shownNeeds(f),
            thrown = shownThrows(f),
            n = needsVariable(f);
        const parts = row ? needsParts(row) : [];
        const id = rowId(thrown);
        const together = n !== undefined && id !== undefined && linked.get(n) === id;
        if (!together) {
            if (thrown) {
                const written =
                    thrown.tag === 'record' ? show(union(thrown)) : `[...${show(thrown, true)}]`;
                parts.push(
                    spanned && f === t ? `${spanMarks[0]}${written}${spanMarks[1]}` : written,
                );
            }
            // On the type's own arrow, a lone variable that nothing links brings no errors.
            else if (n !== undefined && (linked.has(n) || f !== t)) parts.push('[]');
        }
        if (effects) {
            const terms = effects(f.effects);
            const written = writeEffects(terms);
            if (spanned && f === t) {
                spanned(terms);
                parts.push(`${spanMarks[2]}${written}${spanMarks[3]}`);
            } else parts.push(written);
        }
        return row || thrown || effects ? `={${parts.join(', ')}}>` : '=>';
    };
    const needsParts = (row: Ty): string[] => {
        if (row.tag !== 'needs') return [show(row, true)];
        const parts = row.entries.map((e) => `${e.name}: ${show(e.type)}`);
        if (row.rest) parts.push(`...${show(row.rest, true)}`);
        return parts;
    };
    const showNeeds = (row: Ty): string => `{${needsParts(row).join(', ')}}`;
    /** The remainder of a row that shows `fields`, which says it lacks them. */
    const showRest = (rest: Ty, fields: { name: string }[]): string => {
        if (rest.tag === 'meta' || rest.tag === 'rigid') {
            const labels = shown.get(rest.id) ?? new Set<string>();
            fields.forEach((f) => labels.add(f.name));
            shown.set(rest.id, labels);
        }
        return show(rest, true);
    };
    const show = (t: Ty, asRest = false): string => {
        switch (t.tag) {
            case 'meta':
            case 'rigid': {
                if (!names.has(t.id)) {
                    const n = names.size;
                    names.set(
                        t.id,
                        String.fromCharCode(97 + (n % 26)) + (n >= 26 ? Math.floor(n / 26) : ''),
                    );
                }
                const name = (t.tag === 'rigid' ? "'" : '') + names.get(t.id);
                if (asRest || !rows.has(t.id)) return name;
                return unionRows.has(t.id) ? `[...${name}]` : `{...${name}}`;
            }
            case 'union': {
                const row = t.row;
                if (row.tag !== 'record') return `[...${show(row, true)}]`;
                const parts = row.fields.map((f) => {
                    const payload = f.type;
                    if (payload.tag !== 'tuple') return `${f.name}(...${show(payload)})`;
                    return payload.items.length
                        ? `${f.name}(${payload.items.map((a) => show(a)).join(', ')})`
                        : f.name;
                });
                if (row.rest) parts.push(`...${showRest(row.rest, row.fields)}`);
                return `[${parts.join(', ')}]`;
            }
            case 'con':
                if (t.name === OPENED) return show(t.args[0]!);
                return t.name + (t.args.length ? `(${t.args.map((a) => show(a)).join(', ')})` : '');
            case 'tuple':
                return `(${t.items.map((a) => show(a)).join(', ')})`;
            case 'record': {
                const parts = t.fields.map((f) => `${f.name}: ${show(f.type)}`);
                if (t.rest) parts.push(`...${showRest(t.rest, t.fields)}`);
                return `{${parts.join(', ')}}`;
            }
            case 'fn': {
                // Named in the order they are read.
                const args = `(${t.args.map((a) => sf(a)).join(', ')})`;
                const sign = arrow(t);
                const kind = t.capture === 'state' ? 'once ' : t.capture ? 'linear ' : '';
                return `${kind}${args} ${sign} ${sf(t.result, true)}`;
            }
            case 'needs':
                return showNeeds(t);
        }
    };
    const sf = (t: FlowTy, result = false): string => {
        if (t.tag === 'plain') {
            // A kind that cannot be shared says the position is owned by itself.
            const kinded = t.value.tag === 'fn' && !!t.value.capture;
            const owned = t.mode.tag === 'con' && t.mode.name === OWNED_NAME;
            return (marks && owned && !kinded ? 'mut ' : '') + show(t.value);
        }
        const fixed = t.replaceable.tag === 'con' && t.replaceable.name === FIXED_NAME;
        const owned = t.owned.tag === 'con' && t.owned.name === OWNED_LENS_NAME;
        // Next to `~`, `=` or `/`, a function type needs its parentheses.
        const side = (v: Ty) => (v.tag === 'fn' ? `(${show(v)})` : show(v));
        const read = side(t.read),
            write = side(t.write);
        const lens =
            read === write ? `${fixed ? '=' : '~'}${read}` : `${read}${fixed ? '/=' : '/'}${write}`;
        // A borrowed parameter's lens is never ended by who has it, so says nothing.
        const ends = effects && (owned || result) ? writeEffects(effects(t.effects)) : '';
        return (owned ? 'mut ' : '') + lens + ends;
    };
    const body = show(t);
    const parameter = (id: number) => show({ tag: 'meta', id }, true);
    const where = (scheme?.bounds ?? []).map(
        (b) => `${b.predicate}(${parameter(scheme!.quantified[b.parameter]!)})`,
    );
    for (const [id, lacks] of rows) {
        const hidden = [...lacks].filter((label) => !shown.get(id)?.has(label));
        if (hidden.length && names.has(id))
            where.push(`${parameter(id)} lacks ${hidden.join(' ')}`);
    }
    return where.length ? `${body} where ${where.join(', ')}` : body;
}
