/**
 * Checks that a linear IR program is strictly linear: every variable is consumed exactly
 * once on every path, so nothing is used twice and nothing is silently lost. It sees only
 * the linear IR. The rules are in docs/linear-ir.md.
 */
import { BackendDiagnostic } from '../backend/target.ts';
import {
    boundVars,
    freeVars,
    loopParams,
    operands,
    patternVars,
    type Block,
    type Expr,
    type LinearProgram,
    type Pattern,
    type Var,
} from './linear-ir.ts';
import { linearNames } from './print-linear.ts';
import { fitsLinearType, linearDeclarations } from './linear-types.ts';
import { hasPutBack, verifyLinearTypes } from './verify-linear-types.ts';

/** What can be seen of a result without types: whether it is a tuple, and of what. */
type Shape = { items: (Shape | undefined)[] } | undefined;

export function verifyLinearProgram(
    program: LinearProgram,
    options: { typed?: boolean } = {},
): void {
    const functions = new Map<string, number>();
    const globals = new Set<string>();
    const declare = (name: string) => {
        if (globals.has(name))
            throw new BackendDiagnostic(
                'invalid-linear-ir',
                `Invalid linear IR: @${name} is defined twice`,
                name,
            );
        globals.add(name);
    };
    for (const fn of program.functions) {
        declare(fn.name);
        functions.set(fn.name, fn.params.length);
    }
    for (const unit of program.units) if (unit.name !== undefined) declare(unit.name);
    if (options.typed) {
        const declarations = linearDeclarations(program);
        for (const fn of program.functions) {
            const fail = (message: string, node = fn.origin): never => {
                throw new BackendDiagnostic(
                    'invalid-linear-ir',
                    `Invalid linear IR in @${fn.name}: ${message}`,
                    node,
                );
            };
            const signature = fn.signature ?? fail('function has no lowered signature');
            if (signature.args.length !== fn.params.length)
                fail('signature and parameter count differ');
            fn.params.forEach((param, i) => {
                const type = param.type;
                const declared = signature.args[i]!;
                if (!type || !fitsLinearType(type, declared) || !fitsLinearType(declared, type))
                    fail(`parameter ${param.hint} differs from its signature`);
            });
            verifyLinearTypes(declarations, fn.params, fn.body, fail, signature.result, fn.origin);
        }
        for (const unit of program.units)
            verifyLinearTypes(declarations, [], unit.entry, (message, node) => {
                throw new BackendDiagnostic(
                    'invalid-linear-ir',
                    `Invalid linear IR in entry: ${message}`,
                    node,
                );
            });
    }
    for (const fn of program.functions)
        verifyScope(`@${fn.name}`, functions, fn.params, fn.body, options.typed, fn.origin);
    for (const unit of program.units)
        verifyScope(
            unit.name === undefined ? 'entry' : `entry @${unit.name}`,
            functions,
            [],
            unit.entry,
            options.typed,
        );
}

/** What a function that may throw returns when it does not. */
const isOk = (expr: Expr & { op: 'construct' }): boolean =>
    expr.outcome === 'ok' || (!expr.constructorId && expr.name === 'Ok');

/** Checks one top-level function or unit entry. */
function verifyScope(
    where: string,
    functions: ReadonlyMap<string, number>,
    params: Var[],
    body: Block,
    typed?: boolean,
    rootOrigin?: string,
): void {
    /** Every variable bound so far, anywhere in this scope, with its binding occurrence. */
    const bound = new Map<string, Var>();
    const consumed = new Set<string>();
    const shapes = new Map<string, Shape>();
    /** The variables known to hold a global, by id. */
    const globalValues = new Map<string, string>();
    const divergent = new WeakSet<Block>();
    let names: ReadonlyMap<string, string> | undefined;
    let origin = rootOrigin;

    const describe = (v: Var): string => {
        names ??= linearNames(params, body);
        return names.get(v.id) ?? `${v.hint} (${v.id})`;
    };
    const fail = (message: string): never => {
        throw new BackendDiagnostic(
            'invalid-linear-ir',
            `Invalid linear IR in ${where}: ${message}`,
            origin ?? where,
        );
    };

    /** `live` is the variables that can be used here and have not been. */
    const bind = (v: Var, live: Set<string>) => {
        if (bound.has(v.id)) fail(`${describe(v)} is bound twice`);
        bound.set(v.id, v);
        live.add(v.id);
    };
    const consume = (v: Var, live: Set<string>) => {
        if (live.delete(v.id)) consumed.add(v.id);
        else if (!bound.has(v.id)) fail(`${describe(v)} is used before it is bound`);
        else if (consumed.has(v.id)) fail(`${describe(v)} is used twice`);
        else fail(`${describe(v)} is used out of scope`);
    };
    const mustVar = (v: Var): boolean => {
        const binding = bound.get(v.id);
        return !!binding?.must || (!!typed && hasPutBack(binding?.type));
    };
    /** Once a scope ends, naming one of its variables is out of scope, not a second use. */
    const leave = (own: Var[], block: Block) =>
        [...own, ...boundVars(block)].forEach((v) => consumed.delete(v.id));

    const distinct = (names: string[], what: string) => {
        const seen = new Set<string>();
        for (const name of names) {
            if (seen.has(name)) fail(`${what} names the field ${name} twice`);
            seen.add(name);
        }
    };
    const checkPattern = (pattern: Pattern): void => {
        if (pattern.kind === 'tuple' || pattern.kind === 'construct')
            pattern.items.forEach(checkPattern);
        else if (pattern.kind === 'record') {
            distinct(
                pattern.fields.map((f) => f.name),
                'a record pattern',
            );
            pattern.fields.forEach((f) => checkPattern(f.pattern));
            if (pattern.rest) checkPattern(pattern.rest);
        }
    };
    const bindPattern = (pattern: Pattern, live: Set<string>) => {
        checkPattern(pattern);
        patternVars(pattern).forEach((v) => bind(v, live));
    };

    const mergeShapes = (a: Shape, b: Shape): Shape => {
        if (!a || !b) return a ?? b;
        if (a.items.length !== b.items.length)
            return fail(
                `the arms of a match give tuples of ${a.items.length} and ${b.items.length} values`,
            );
        return { items: a.items.map((item, i) => mergeShapes(item, b.items[i])) };
    };

    /**
     * Checks a block whose variables `own` were bound just outside it, for its pattern or
     * parameters. All of them, and all it binds itself, must be consumed by its end.
     */
    const checkBlock = (block: Block, live: Set<string>, own: Var[]): Shape => {
        const introduced = [...own];
        const outer = origin;
        /** What the block gives back, directly or as part of a tuple or an `Ok`. */
        const returned = new Set([block.result.id]);
        for (let i = block.statements.length - 1; i >= 0; i--) {
            const s = block.statements[i]!;
            if (s.op === 'let' && s.pattern.kind === 'bind' && returned.has(s.pattern.var.id))
                if (
                    s.value.op === 'tuple' ||
                    (s.value.op === 'construct' && (isOk(s.value) || (typed && s.value.outcome)))
                )
                    s.value.items.forEach((v) => returned.add(v.id));
        }
        let terminated = false;
        for (const statement of block.statements) {
            origin = statement.origin ?? outer;
            if (terminated) fail('code follows a fatal trap');
            if (statement.op === 'drop') {
                consume(statement.value, live);
                if (mustVar(statement.value))
                    fail(`${describe(statement.value)} must be used, and is dropped`);
                continue;
            }
            const { pattern, value } = statement;
            const target = pattern.kind === 'bind' ? pattern.var : undefined;
            const shape = checkExpr(value, live, (captured) => {
                if (
                    !target ||
                    !(target.must || (typed && hasPutBack(target.type)) || returned.has(target.id))
                )
                    fail(
                        `a lambda captures ${describe(captured)}, which must be used, so it must be bound to a must variable or be returned`,
                    );
            });
            const globalName = value.op === 'global' ? value.name : undefined;
            bindPattern(pattern, live);
            introduced.push(...patternVars(pattern));
            if (
                value.op === 'trap' ||
                (value.op === 'loop' && !value.each && divergent.has(value.body)) ||
                (value.op === 'match' &&
                    value.arms.length > 0 &&
                    value.arms.every((arm) => divergent.has(arm.body)))
            ) {
                divergent.add(block);
                terminated = true;
            }
            if (target) {
                shapes.set(target.id, shape);
                if (globalName !== undefined) globalValues.set(target.id, globalName);
            }
        }
        const shape = shapes.get(block.result.id);
        consume(block.result, live);
        for (const v of introduced)
            if (!divergent.has(block) && live.has(v.id))
                fail(`${describe(v)} is never used or dropped`);
        origin = outer;
        return shape;
    };

    /** `captured` is told of a must variable that a lambda moves in. */
    const checkExpr = (expr: Expr, live: Set<string>, captured: (v: Var) => void): Shape => {
        switch (expr.op) {
            case 'constant':
            case 'global':
            case 'trap':
                return undefined;
            case 'use': {
                const shape = shapes.get(expr.value.id);
                consume(expr.value, live);
                return shape;
            }
            case 'string':
                expr.parts.forEach((p) => consume(p.value, live));
                return undefined;
            case 'tuple': {
                const items = expr.items.map((v) => shapes.get(v.id));
                expr.items.forEach((v) => consume(v, live));
                return { items };
            }
            case 'record':
                distinct(
                    expr.fields.map((f) => f.name),
                    'a record',
                );
                operands(expr).forEach((v) => consume(v, live));
                return undefined;
            case 'construct':
                expr.items.forEach((v) => consume(v, live));
                return undefined;
            case 'call': {
                const name = globalValues.get(expr.callee.id);
                const arity = name === undefined ? undefined : functions.get(name);
                consume(expr.callee, live);
                expr.args.forEach((v) => consume(v, live));
                if (arity !== undefined && arity !== expr.args.length)
                    fail(`@${name} takes ${arity} arguments and is given ${expr.args.length}`);
                return undefined;
            }
            case 'lambda': {
                const free = freeVars(expr);
                free.forEach((v) => consume(v, live));
                const must = free.find(mustVar);
                if (must) captured(must);
                // The body is checked on its own, with what was moved in live once more.
                const inside = new Set<string>();
                for (const v of free) {
                    consumed.delete(v.id);
                    inside.add(v.id);
                }
                expr.params.forEach((v) => bind(v, inside));
                checkBlock(expr.body, inside, [...free, ...expr.params]);
                leave(expr.params, expr.body);
                return undefined;
            }
            case 'view':
                consume(expr.value, live);
                if (mustVar(expr.value)) fail(`${describe(expr.value)} must be used, and is seen`);
                return { items: [undefined, shapes.get(expr.value.id)] };
            case 'loop': {
                operands(expr).forEach((v) => consume(v, live));
                if (expr.initial.length !== expr.params.length)
                    fail(
                        `a loop is given ${expr.initial.length} values and its passes take ${expr.params.length}`,
                    );
                // The body runs more than once, so what is live outside it is not live in it.
                const own = loopParams(expr);
                const inside = new Set<string>();
                own.forEach((v) => bind(v, inside));
                checkBlock(expr.body, inside, own);
                leave(own, expr.body);
                return undefined;
            }
            case 'match': {
                consume(expr.value, live);
                const outer = [...live];
                let first: Set<string> | undefined;
                let shape: Shape;
                for (const arm of expr.arms) {
                    const here = new Set(live);
                    // Each arm is its own path: what another consumed is still there.
                    outer.forEach((id) => consumed.delete(id));
                    bindPattern(arm.pattern, here);
                    const own = patternVars(arm.pattern);
                    shape = mergeShapes(shape, checkBlock(arm.body, here, own));
                    leave(own, arm.body);
                    const taken = new Set(outer.filter((id) => !here.has(id)));
                    // A fatal arm does not rejoin the value-passing continuation.
                    if (!divergent.has(arm.body)) {
                        if (!first) first = taken;
                        else {
                            const odd = outer.find((id) => first!.has(id) !== taken.has(id));
                            if (odd !== undefined)
                                fail(
                                    `${describe(bound.get(odd)!)} is used by some arms of a match and not others`,
                                );
                        }
                    }
                }
                for (const id of first ?? []) {
                    live.delete(id);
                    consumed.add(id);
                }
                return shape;
            }
        }
    };

    const live = new Set<string>();
    params.forEach((v) => bind(v, live));
    checkBlock(body, live, params);
}
