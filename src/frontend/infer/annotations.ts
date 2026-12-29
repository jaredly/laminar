import type { Spot } from '../mismatch.ts';
import { builtinTypeArity, isBuiltinTypeName } from '../type-names.ts';
import type { Id, Type, EffectTerm, NeedsItem } from '../ast.ts';
import {
    CONSTANT_NOT_LINEAR,
    NOWHERE,
    endingAt,
    con,
    tuple,
    union,
    fn,
    plain,
    flow,
    printType,
    FIXED,
    OWNED,
    REPLACEABLE,
    SHARED,
    ASYNC,
    WAITS,
    CANCELLED,
    cancelledCase,
    needs,
    type Need,
    type Ty,
    type FlowTy,
    type Solver,
} from '../types.ts';
import type { Capture } from '../constraints.ts';
import { freshEffect } from '../../effects.ts';
import { annotatedLensMode } from './lens-mode.ts';
import type { InferContext, InferOptions, TypeDefinition, TypeHeader } from './context.ts';

/** A function whose kind cannot be shared or copied, so every position of it is owned. */
const isKinded = (t: Ty): boolean => t.tag === 'fn' && !!t.capture;

/**
 * The declared types, which are the nominal resolver's to know: what each name stands for,
 * and how an alias expands. The table is read live, since a group's own declarations extend it
 * while they resolve.
 */
export interface TypeScope {
    readonly typeDefinitions: ReadonlyMap<string, TypeDefinition | TypeHeader>;
    /** Expand an alias, reading its body back through the annotation resolver. */
    expandAlias(definition: TypeDefinition & { kind: 'alias' }, params: Map<string, Ty>): FlowTy;
}

/**
 * Written types, read as solver types and effect sets. It sees the inferencer only through its
 * context and the declared types it is given.
 */
export class AnnotationResolver {
    private readonly solver: Solver;
    private readonly options: InferOptions;
    /** The effect variables each scope of type names has, by what each is written as. */
    private effectVariables = new WeakMap<Map<string, Ty>, Map<string, number>>();
    /**
     * The `!` terms of the definition's own signature, and the variable each name among them
     * stands for. Every reading of the signature shares them, and the body may not decide
     * what they hold.
     */
    signatureTerms = new Set<object>();
    /** The type a constant's signature states, which is the arrow's result as it is written. */
    constantValue?: Type;
    private signatureEffects = new Map<string, number>();
    /** Whether the annotation being read is of what a function is given. */
    private parameterEffects = false;
    /** The lens types read that were written with a `!` suffix. */
    private statedLensEffects = new WeakSet<FlowTy>();
    /** Whether an arrow that says nothing about needs has them inferred. */
    inferOmitted = true;
    /**
     * Whether what is read is a method a `where` clause requires. It has no body to infer
     * from, so an arrow there that says nothing needs, throws and performs nothing.
     */
    private required = false;
    /** Collects the rows made for such arrows while a signature is read. */
    omitted?: number[];
    /** Whether an alias body is being expanded, which may name the defining scope's types. */
    resolvingAlias = false;
    constructor(
        private readonly context: InferContext,
        private readonly scope: TypeScope,
    ) {
        this.solver = context.solver;
        this.options = context.options;
    }
    private get typeDefinitions() {
        return this.scope.typeDefinitions;
    }
    /**
     * Resolve a named type. Builtins and declared types win over type variables; in a
     * `closed` scope (type declaration bodies) every variable must already be bound.
     */
    private constr(id: Id, args: Type[], vars: Map<string, Ty>, closed: boolean): FlowTy {
        const arity = (expected: number) => {
            if (args.length !== expected)
                this.context.error(
                    'type-arity',
                    id.loc,
                    `Type ${id.text} expects ${expected} argument${
                        expected === 1 ? '' : 's'
                    }, found ${args.length}`,
                );
        };
        if (isBuiltinTypeName(id.text)) {
            arity(builtinTypeArity[id.text]);
            const named = con(id.text, ...args.map((t) => this.valueAnnotation(t, vars, closed)));
            this.solver.channels(named);
            return plain(named);
        }
        const definition =
            this.typeDefinitions.get(id.text) ??
            (this.resolvingAlias ? this.options.aliasDefinitions?.get(id.text) : undefined);
        if (definition) {
            arity(definition.params.length);
            const values = args.map((t) => this.valueAnnotation(t, vars, closed));
            if (definition.kind !== 'alias') return plain(con(id.text, ...values));
            // Alias bodies were validated as closed over their parameters at declaration.
            return this.scope.expandAlias(
                definition,
                new Map(definition.params.map((name, i) => [name, values[i]])),
            );
        }
        if (args.length || !/^[a-z]/.test(id.text) || (closed && !vars.has(id.text)))
            this.context.error(
                'unknown-type',
                id.loc,
                `Unknown type ${id.text}${this.context.meant(id.text, [
                    ...Object.keys(builtinTypeArity),
                    ...this.typeDefinitions.keys(),
                ])}`,
            );
        if (!vars.has(id.text)) vars.set(id.text, this.solver.fresh());
        return plain(vars.get(id.text)!);
    }
    annotation(t: Type, vars: Map<string, Ty>, closed = false): FlowTy {
        try {
            return this.annotationInner(t, vars, closed);
        } catch (e) {
            throw endingAt(e, t);
        }
    }
    annotationInner(t: Type, vars: Map<string, Ty>, closed: boolean): FlowTy {
        switch (t.type) {
            case 'id': {
                return this.constr(t, [], vars, closed);
            }
            case 'lens': {
                const a = this.valueAnnotation(t.left, vars, closed);
                const mode = annotatedLensMode(t.access);
                if (t.right && this.solver.lensMode(mode) === 'read')
                    this.context.error(
                        'lens-access-mismatch',
                        t.loc ?? NOWHERE,
                        'A read-only lens has one type; write `mut A/B` for a lens that changes it',
                    );
                const lens = flow(
                    a,
                    t.right ? this.valueAnnotation(t.right, vars, closed) : a,
                    t.replaceable === false ? FIXED : REPLACEABLE,
                    mode,
                    t.effects ? this.effectSet(t.effects, t.loc ?? NOWHERE, vars) : freshEffect(),
                );
                if (t.effects) this.statedLensEffects.add(lens);
                return lens;
            }
            case 'constr': {
                return this.constr(t.name, t.args ?? [], vars, closed);
            }
            case 'tuple':
                return plain(tuple(...t.items.map((v) => this.valueAnnotation(v, vars, closed))));
            case 'record': {
                const fields = this.uniqueFields(t.fields, t.loc).map((f) => {
                    if (f.default !== undefined)
                        this.context.error(
                            'default-position',
                            f.default.loc ?? t.loc,
                            'field defaults are only allowed in a nominal record backing',
                        );
                    return { name: f.name, type: this.valueAnnotation(f.type, vars, closed) };
                });
                const rest = !t.rest
                    ? undefined
                    : t.rest.text === '_' && !closed
                      ? this.solver.fresh()
                      : this.valueAnnotation(t.rest, vars, closed);
                return plain(this.solver.row(fields, rest, t.loc));
            }
            case 'union':
                return plain(this.unionAnnotation(t, vars, closed));
            case 'mut':
                this.context.error(
                    'invalid-mut',
                    t.loc,
                    '`mut` marks a parameter in a function type, as in `(mut a) => b`',
                );
            case 'borrows':
                this.context.error(
                    'invalid-borrows',
                    t.loc,
                    '`borrows [...]` is written once, after the lens result of a function type',
                );
            case 'fn': {
                const parameter = this.parameterEffects;
                const args = t.args.map((v) => this.parameterType(v, vars, closed));
                const released = this.releasedParameters(t, args);
                let needed: Ty | undefined, thrown: Ty | undefined;
                this.parameterEffects = parameter;
                const effects = this.arrowEffects(t, vars);
                const items = t.needs?.filter((item) => !('effects' in item));
                if (items) {
                    ({ needed, thrown } = this.effectsAnnotation(items, vars, closed));
                    thrown = this.withCancelled(t, thrown, vars);
                } else if (this.inferOmitted && !this.required) {
                    needed = this.solver.fresh();
                    thrown = this.freshThrows(0);
                    for (const row of [needed, thrown])
                        this.omitted?.push((row as Ty & { tag: 'meta' }).id);
                }
                const result = this.resultType(t, args, released, vars, closed);
                const capture: Capture | undefined =
                    t.kind === 'once' ? 'state' : t.kind ? 'linear' : undefined;
                // Until the checker and the backends end a released argument at the return.
                if (released.length)
                    this.context.error(
                        'unsupported-borrows',
                        t.borrows!.loc,
                        'A `borrows` clause that leaves out a borrowed lens parameter is not supported yet; list every one, or remove the clause',
                    );
                return plain(fn(args, result, capture, needed, thrown, effects, released));
            }
        }
    }
    private unionAnnotation(
        t: Type & { type: 'union' },
        vars: Map<string, Ty>,
        closed: boolean,
    ): Ty {
        const seen = new Map<string, Spot>();
        const cases = t.cases.map((c) => {
            const first = seen.get(c.name);
            if (first)
                this.context.error(
                    'duplicate-case',
                    c.loc,
                    `Duplicate union case ${c.name}`,
                    this.context.labelled(first, 'it is first here'),
                );
            seen.set(c.name, c);
            return {
                name: c.name,
                args: c.args.map((a) => this.valueAnnotation(a, vars, closed)),
            };
        });
        const rest = !t.rest
            ? undefined
            : t.rest.text === '_' && !closed
              ? this.solver.fresh()
              : this.unionRow(this.valueAnnotation(t.rest, vars, closed), t.rest.loc);
        return this.solver.cases(cases, rest, t.loc);
    }
    /**
     * The row `...r` splices: `r` names a union, as `{...r}` names a record. A name seen
     * nowhere else yet becomes a union over a new row.
     */
    private unionRow(spliced: Ty, loc: number): Ty {
        const t = this.solver.prune(spliced);
        if (t.tag === 'union') return t.row;
        if (t.tag === 'meta' && this.solver.rowKind(t.id) === undefined) {
            const row = this.solver.fresh() as Ty & { tag: 'meta' };
            this.solver.markRow(row, 'union', loc);
            this.solver.unify(t, union(row), loc);
            return row;
        }
        return this.context.error(
            'type-mismatch',
            loc,
            `Only a union can be spliced into a union, found ${printType(this.solver.resolve(t))}`,
        );
    }
    parameterAnnotation(t: Type, vars: Map<string, Ty>, closed = false): FlowTy {
        return this.asParameter(() => this.annotation(t, vars, closed));
    }
    /** `read` a type of what a function is given. */
    private asParameter<T>(read: () => T): T {
        const outer = this.parameterEffects;
        this.parameterEffects = true;
        try {
            return read();
        } finally {
            this.parameterEffects = outer;
        }
    }
    /** The type of a method that a `where` clause requires, which a use of it supplies. */
    methodAnnotation(t: Type, vars: Map<string, Ty>): Ty {
        const outer = this.parameterEffects;
        this.required = this.parameterEffects = true;
        try {
            return this.valueAnnotation(t, vars);
        } finally {
            this.required = false;
            this.parameterEffects = outer;
        }
    }
    /**
     * The effect variable of a written arrow, from its `!` terms. With none it is inferred;
     * with any, they are all it may perform.
     */
    private arrowEffects(t: Type & { type: 'fn' }, vars: Map<string, Ty>): number {
        const items = t.needs?.flatMap((item) => ('effects' in item ? [item] : [])) ?? [];
        const loc = t.loc ?? NOWHERE;
        if (!items.length) {
            if (this.required) return this.effectSet([], loc, vars);
            // A declared type has no body to infer from.
            if (!this.inferOmitted)
                this.context.error(
                    'missing-effects',
                    loc,
                    'A function that a nominal type holds must say what effects it has',
                );
            return freshEffect();
        }
        if (items.length > 1 && items.some((item) => !item.effects.length))
            this.context.error(
                'invalid-effects',
                items.find((item) => !item.effects.length)!.loc,
                '`![]` says there are no effects, so no other `!` term can be beside it',
            );
        return this.effectSet(
            items.flatMap((item) => item.effects),
            loc,
            vars,
        );
    }
    /**
     * What a written arrow throws, with the reserved case where it says `!Async`. A list without
     * a variable otherwise promises that a function given here leaves in no other way, whatever
     * its effects are; with a variable, that says whether this case is there too. Where the
     * definition's own arrow says nothing of effects they are inferred, and so is this.
     */
    private withCancelled(
        t: Type & { type: 'fn' },
        thrown: Ty | undefined,
        vars: Map<string, Ty>,
    ): Ty | undefined {
        const terms = t.needs?.flatMap((item) => ('effects' in item ? [item] : [])) ?? [];
        const names = terms.flatMap((item) => item.effects.map((term) => term.name));
        const variable = (name: Id) => /^[a-z_]/.test(name.text);
        const loc = t.loc ?? NOWHERE;
        const row = thrown && this.solver.prune(thrown);
        const tail = row?.tag === 'record' ? row.rest && this.solver.prune(row.rest) : row;
        const open = tail?.tag === 'meta' ? tail : undefined;
        let presence: Ty | undefined;
        if (
            names.some(
                (name) =>
                    !variable(name) && this.namedEffects(name, loc, new Set()).includes(ASYNC),
            )
        )
            presence = WAITS;
        else if (
            terms.length
                ? open && names.some(variable)
                : this.inferOmitted && !this.required && (open || !this.parameterEffects)
        ) {
            // One variable for what is thrown brings one answer wherever it is written.
            const key = open && `$cancelled:${open.id}`;
            presence = (key ? vars.get(key) : undefined) ?? this.solver.fresh();
            if (key) vars.set(key, presence);
            if (presence.tag === 'meta') this.omitted?.push(presence.id);
        }
        if (!presence) {
            if (open) this.solver.requireLacks(open, CANCELLED, loc, 'union');
            return thrown;
        }
        return this.solver.row(
            [cancelledCase(presence), ...(row?.tag === 'record' ? row.fields : [])],
            open,
            loc,
            'union',
        );
    }
    /** A variable limited to what the terms of one arrow or lens list. */
    private effectSet(terms: readonly EffectTerm[], loc: number, vars: Map<string, Ty>): number {
        // A declared type has no body to infer from.
        const declared = !this.inferOmitted;
        const names = new Set<string>(),
            variables = new Set<number>();
        let scope = this.effectVariables.get(vars);
        if (!scope) this.effectVariables.set(vars, (scope = new Map()));
        for (const term of terms) {
            const { name, loc } = term;
            const own = this.signatureTerms.has(term);
            const held = own ? this.signatureEffects : scope;
            if (/^[a-z_]/.test(name.text)) {
                if (declared)
                    this.context.error(
                        'open-effects',
                        loc,
                        `A nominal type has no effect parameters, so \`!${name.text}\` cannot be used in what it holds`,
                    );
                let found = held.get(name.text);
                if (found === undefined) {
                    held.set(name.text, (found = freshEffect()));
                    if (own) this.solver.effects.rigid(found, name.text, loc);
                }
                variables.add(found);
            } else for (const effect of this.namedEffects(name, loc, new Set())) names.add(effect);
        }
        if (!names.size && variables.size === 1) return [...variables][0]!;
        const effects = freshEffect();
        for (const name of names) this.solver.effects.add(effects, name, NOWHERE);
        for (const variable of variables) this.solver.effects.include(variable, effects, NOWHERE);
        this.solver.effects.limit(effects, {
            names: [...names].sort(),
            vars: [...variables],
            loc,
            ...(this.parameterEffects ? { parameter: true as const } : {}),
        });
        return effects;
    }
    /** An effect, or those an alias such as `type Io = [Stdout, Stdin]` lists. */
    private namedEffects(name: Id, loc: number, seen: Set<string>): string[] {
        if (name.text === ASYNC) return [ASYNC];
        const definition =
            this.typeDefinitions.get(name.text) ?? this.options.aliasDefinitions?.get(name.text);
        if (definition?.kind === 'alias' && definition.effectId) return [definition.effectId];
        const aliased = this.options.effectAliases?.get(name.text);
        if (aliased) return [aliased];
        if (definition?.kind === 'alias' && !definition.params.length && !seen.has(name.text)) {
            seen.add(name.text);
            const body = definition.body;
            if (body.type === 'id') return this.namedEffects(body, loc, seen);
            if (body.type === 'union' && body.cases.every((c) => !c.args.length))
                return [
                    ...body.cases.flatMap((c) =>
                        this.namedEffects(
                            { type: 'id', text: c.effectReference ?? c.name, loc: c.loc },
                            loc,
                            new Set(seen),
                        ),
                    ),
                    ...(body.rest ? this.namedEffects(body.rest, loc, seen) : []),
                ];
        }
        return this.context.error('unknown-effect', loc, `Unknown effect ${name.text}`);
    }
    /** A declared type has no body to infer a lens's effects from either. */
    private requireLensEffects(lens: FlowTy, loc: number): void {
        if (this.required && lens.tag === 'flow' && !this.statedLensEffects.has(lens))
            this.solver.effects.limit(lens.effects, { names: [], vars: [], loc, parameter: true });
        if (!this.inferOmitted && !this.statedLensEffects.has(lens))
            this.context.error(
                'missing-effects',
                loc,
                'A lens in a function that a nominal type holds must say what ending it may perform, as in `~A![]`',
            );
    }
    /**
     * A parameter of a written function type. As in a definition, an unmarked one
     * only reads its argument and a `mut` one takes ownership of it. A lens says so itself.
     */
    private parameterType(t: Type, vars: Map<string, Ty>, closed: boolean): FlowTy {
        if (t.type === 'mut') {
            return plain(
                this.asParameter(() => this.valueAnnotation(t.value, vars, closed)),
                OWNED,
            );
        }
        const a = this.parameterAnnotation(t, vars, closed);
        if (a.tag === 'flow') {
            const owned = this.solver.lensMode(a.lensMode) === 'own';
            if (!owned && this.statedLensEffects.has(a))
                this.context.error(
                    'invalid-effects',
                    t.loc ?? NOWHERE,
                    `A borrowed lens parameter is never ended by the function that takes it, so it has no effects; remove the \`!\` suffix, or write \`own ~A\` if the function takes the lens`,
                );
            if (owned) this.requireLensEffects(a, t.loc ?? NOWHERE);
        }
        if (a.tag !== 'plain') return a;
        return plain(a.value, isKinded(a.value) ? OWNED : SHARED);
    }
    /** Whether a parameter of a written function type is a lens its caller keeps. */
    private borrowsParameter(a: FlowTy): boolean {
        return a.tag === 'flow' && this.solver.lensMode(a.lensMode) !== 'own';
    }
    /**
     * The borrowed lens parameters that the `borrows` clause of a written function type leaves
     * out, which the result does not keep borrowed. With no clause it keeps them all.
     */
    private releasedParameters(t: Type & { type: 'fn' }, args: FlowTy[]): number[] {
        const invalid: (loc: number, message: string) => never = (loc, message) =>
            this.context.error('invalid-borrows', loc, message);
        const labels = new Map<string, number>();
        t.labels?.forEach((label, i) => {
            if (!label) return;
            if (labels.has(label.text))
                invalid(label.loc, `Two parameters are labelled \`${label.text}\``);
            labels.set(label.text, i);
        });
        if (!t.borrows) return [];
        const listed = new Set<number>();
        for (const name of t.borrows.names) {
            const index = labels.get(name.text);
            if (index === undefined)
                invalid(
                    name.loc,
                    `No parameter of this function type is labelled \`${name.text}\`; write it as \`(${name.text}: mut ~A) => ...\``,
                );
            if (listed.has(index)) invalid(name.loc, `\`${name.text}\` is listed twice`);
            if (!this.borrowsParameter(args[index]!))
                invalid(
                    name.loc,
                    `\`${name.text}\` is not a borrowed lens, so the result cannot keep it borrowed; list only \`~\` and \`mut ~\` parameters`,
                );
            listed.add(index);
        }
        return args.flatMap((a, i) => (this.borrowsParameter(a) && !listed.has(i) ? [i] : []));
    }
    /**
     * The result of a written function type. An unmarked one is shared, so it
     * cannot be linear, and a `mut` one is the caller's. A lens says its own ownership, which
     * has to be the one that what it keeps borrowed gives it.
     */
    private resultType(
        arrow: Type & { type: 'fn' },
        args: FlowTy[],
        released: readonly number[],
        vars: Map<string, Ty>,
        closed: boolean,
    ): FlowTy {
        const t = arrow.body;
        const loc = t.loc ?? NOWHERE;
        const onlyLens = () => {
            if (arrow.borrows)
                this.context.error(
                    'invalid-borrows',
                    arrow.borrows.loc,
                    '`borrows [...]` says what a lens result keeps borrowed, and this result is not a lens',
                );
        };
        if (t.type === 'mut') {
            onlyLens();
            return plain(this.valueAnnotation(t.value, vars, closed), OWNED);
        }
        const result = this.annotation(t, vars, closed);
        if (result.tag === 'flow') {
            this.requireLensEffects(result, loc);
            const borrows = args.some((a, i) => this.borrowsParameter(a) && !released.includes(i));
            const owned = this.solver.lensMode(result.lensMode) === 'own';
            if (owned === borrows)
                this.context.error(
                    'lens-ownership-mismatch',
                    loc,
                    borrows
                        ? `This function borrows a lens, so the lens it returns is borrowed: write it as \`~A\` or \`mut ~A\`, not \`own ~A\``
                        : released.length
                          ? `The lens this function returns keeps nothing borrowed, so it is owned: write it \`own ~A\``
                          : `This function borrows no lens, so the lens it returns is owned: write it \`own ~A\``,
                );
            return result;
        }
        onlyLens();
        // A kind that cannot be shared says the result is owned by itself.
        if (isKinded(result.value)) return result;
        this.sharedResult(result.value, loc, t === this.constantValue);
        return plain(result.value, SHARED);
    }
    sharedResult(type: Ty, loc: number, constant = false): void {
        this.solver.require(
            'Copyable',
            type,
            loc,
            constant
                ? ['linear-constant', CONSTANT_NOT_LINEAR]
                : [
                      'linear-plain',
                      'A result not written `mut` is shared, so it cannot be linear; write `=> mut T`',
                  ],
        );
    }
    /** Whether an item of `={...}>` names particular entries, rather than a row variable. */
    isClosedNeed(item: NeedsItem): boolean {
        if ('effects' in item) return true;
        if ('rest' in item) return false;
        return 'name' in item || !this.isRowName(item.include);
    }
    private isRowName(type: Type): type is Id {
        return (
            type.type === 'id' &&
            /^[a-z]/.test(type.text) &&
            !isBuiltinTypeName(type.text) &&
            !this.typeDefinitions.has(type.text)
        );
    }
    /** A throws row that nothing has said anything about yet. */
    private freshThrows(loc: number): Ty {
        const row = this.solver.fresh() as Ty & { tag: 'meta' };
        this.solver.markRow(row, 'union', loc);
        return row;
    }
    /**
     * `={...}>`. Records and fields are what a function needs, merged, with at most one row
     * variable. Unions are what it throws. Where there is a union, the unions are all it
     * throws; otherwise a row variable stands for what is needed and for what is thrown.
     */
    private effectsAnnotation(
        items: NeedsItem[],
        vars: Map<string, Ty>,
        closed: boolean,
    ): { needed: Ty; thrown?: Ty } {
        const entries: Need[] = [];
        let rest: Ty | undefined;
        /** The name of the row variable, which names a throws row too. */
        let variable: Id | undefined;
        const thrown: { row: Ty; loc: number }[] = [];
        const add = (name: string, type: Ty, loc: number) => {
            if (entries.some((e) => e.name === name))
                this.context.error(
                    'duplicate-dependency',
                    loc,
                    `The dependency ${name} is listed twice`,
                );
            this.solver.selfContained(type, loc);
            entries.push({ name, type, from: loc });
        };
        const remainder = (id: Id) => {
            if (rest)
                this.context.error(
                    'invalid-needs',
                    id.loc,
                    'At most one row variable can be listed',
                );
            variable = id;
            rest =
                id.text === '_' && !closed
                    ? this.solver.fresh()
                    : this.valueAnnotation(id, vars, closed);
        };
        for (const item of items) {
            if ('effects' in item) continue;
            if ('rest' in item) remainder(item.rest);
            else if ('name' in item) {
                if (item.default !== undefined)
                    this.context.error(
                        'default-position',
                        item.default.loc,
                        'A dependency cannot have a default; field defaults are only allowed in a nominal record backing',
                    );
                add(item.name, this.valueAnnotation(item.type, vars, closed), item.loc);
            } else if (this.isRowName(item.include)) remainder(item.include);
            else {
                const type = this.solver.prune(this.valueAnnotation(item.include, vars, closed));
                if (type.tag === 'union') thrown.push({ row: type.row, loc: item.loc });
                else if (type.tag !== 'record' || type.rest)
                    this.context.error(
                        'invalid-needs',
                        item.loc,
                        'A list in `={...}>` names closed record types, fields, unions that are thrown, and one row variable',
                    );
                else type.fields.forEach((f) => add(f.name, f.type, item.loc));
            }
        }
        const needed = needs(entries, rest);
        if (thrown.length) return { needed, thrown: this.mergedThrows(thrown) };
        // A union declaration infers nothing, so there a variable only stands for needs.
        if (!variable || closed) return { needed };
        const key = `$throws:${variable.text}`;
        let row = variable.text === '_' ? undefined : vars.get(key);
        if (!row) {
            row = this.freshThrows(variable.loc);
            if (variable.text !== '_') vars.set(key, row);
        }
        return { needed, thrown: row };
    }
    /** Several unions as one throws row: no case twice, and at most one of them open. */
    private mergedThrows(unions: { row: Ty; loc: number }[]): Ty {
        if (unions.length === 1) return this.solver.prune(unions[0]!.row);
        const fields = new Map<string, Ty>();
        let rest: Ty | undefined;
        for (const { row, loc } of unions) {
            let t: Ty | undefined = this.solver.prune(row);
            if (t.tag === 'record') {
                for (const f of t.fields) {
                    if (fields.has(f.name))
                        this.context.error(
                            'duplicate-case',
                            loc,
                            `The error ${f.name} is listed twice`,
                        );
                    fields.set(f.name, f.type);
                }
                t = t.rest;
            }
            if (!t) continue;
            if (rest)
                this.context.error(
                    'invalid-needs',
                    loc,
                    'At most one of the unions thrown can be open',
                );
            rest = t;
        }
        return this.solver.row(
            [...fields].map(([name, type]) => ({ name, type })),
            rest,
            unions[0]!.loc,
            'union',
        );
    }
    valueAnnotation(t: Type, vars: Map<string, Ty>, closed = false): Ty {
        const a = this.annotation(t, vars, closed);
        if (a.tag !== 'plain')
            return this.context.error(
                'mode-mismatch',
                t.loc ?? NOWHERE,
                'Lens types are only allowed in function argument/result positions',
            );
        return a.value;
    }
    uniqueFields<F extends { name: string; loc: number }>(fields: F[], loc: number): F[] {
        const seen = new Map<string, F>();
        for (const f of fields) {
            const first = seen.get(f.name);
            if (first)
                this.context.error(
                    'duplicate-field',
                    f.loc ?? loc,
                    `Duplicate record field ${f.name}`,
                    this.context.labelled(first, 'it is first here'),
                );
            seen.set(f.name, f);
        }
        return fields;
    }
    components(type: Ty, count: number, loc: number): Ty[] {
        const items = Array.from({ length: count }, () => this.solver.fresh());
        this.solver.unify(type, tuple(...items), loc);
        return items;
    }
}
