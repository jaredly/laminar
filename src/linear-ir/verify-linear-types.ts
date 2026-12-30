import { nativeName } from '../definition-names.ts';
import { avoidableError, ruledOutError } from '../runtime-imports.ts';
import {
    freeVars,
    type Block,
    type Expr,
    type LinearType,
    type Pattern,
    type Var,
} from './linear-ir.ts';
import {
    diverges,
    fitsLinearType,
    linearConstructorFields,
    linearPatternFields,
    linearRecord,
    linearScalar,
    linearTogether,
    linearTuple,
    literalLinearType,
    mapLinearType,
    type LinearDeclarations,
} from './linear-types.ts';

export function hasPutBack(type: LinearType | undefined): boolean {
    if (!type) return false;
    switch (type.tag) {
        case 'fn':
            return !!type.putBack;
        case 'tuple':
            return type.items.some(hasPutBack);
        case 'outcome':
            return !!type.ok?.some(hasPutBack) || !!type.raised?.some(hasPutBack);
        case 'record':
            return type.fields.some((f) => hasPutBack(f.type)) || hasPutBack(type.rest);
        case 'con':
            return type.args.some(hasPutBack);
        case 'union':
            return hasPutBack(type.row);
        case 'needs':
            return type.entries.some((e) => hasPutBack(e.type)) || hasPutBack(type.rest);
        case 'variable':
            return false;
    }
}

/** The union that a function raises, if its type lists every case. */
const raisedCases = (type: LinearType) => {
    const raised = type.tag === 'fn' && type.result.tag === 'outcome' && type.result.raised?.[0];
    return raised && raised.tag === 'union' && raised.row.tag === 'record' ? raised.row : undefined;
};
/** The error that the type of a native leaves out, which its arguments may rule out. */
function omittedError(
    { definition }: Expr & { op: 'global' },
    declared: LinearType,
): string | undefined {
    const error = definition === undefined ? undefined : avoidableError(definition);
    const cases = raisedCases(declared);
    return error && cases && !cases.fields.some((f) => f.name === error) ? error : undefined;
}
/** The type of a native without the case `error` of what it raises. */
function withoutRaised(type: LinearType, error: string): LinearType {
    const row = raisedCases(type);
    if (!row || type.tag !== 'fn' || type.result.tag !== 'outcome') return type;
    const [, ...finals] = type.result.raised!;
    const fields = row.fields.filter((f) => f.name !== error);
    const raised = [{ tag: 'union' as const, row: { ...row, fields } }, ...finals];
    return { ...type, result: { ...type.result, raised } };
}

/** Validate a typed scope while reading each operand through its binding. */
export function verifyLinearTypes(
    declarations: LinearDeclarations,
    params: Var[],
    body: Block,
    fail: (message: string, node?: string) => never,
    result?: LinearType,
    rootOrigin?: string,
): void {
    const types = new Map<string, LinearType>();
    /** The whole numbers that variables hold. */
    const literals = new Map<string, bigint>();
    /** Variables that hold a native whose type leaves out an error, which a call has to rule out. */
    const narrowed = new Map<string, string>();
    let origin = rootOrigin;
    const requireType = (type: LinearType | undefined, what: string): LinearType =>
        type ?? fail(`${what} has no lowered type`, origin);
    const matches = (actual: LinearType, expected: LinearType, what: string) => {
        if (!fitsLinearType(actual, expected))
            fail(
                `${what} has type ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
                origin,
            );
    };
    const exact = (a: LinearType, b: LinearType, what: string) => {
        matches(a, b, what);
        matches(b, a, what);
    };
    const type = (var_: Var): LinearType => {
        const bound = requireType(types.get(var_.id), var_.hint);
        exact(requireType(var_.type, var_.hint), bound, `use of ${var_.hint}`);
        return bound;
    };
    const bind = (var_: Var, expected?: LinearType) => {
        const declared = requireType(var_.type, var_.hint);
        if (expected) matches(expected, declared, `binding ${var_.hint}`);
        types.set(var_.id, declared);
    };
    const sameLength = (given: readonly unknown[], expected: readonly unknown[], what: string) => {
        if (given.length !== expected.length)
            fail(`${what} has ${given.length} fields, expected ${expected.length}`, origin);
    };
    const fields = (value: LinearType, name: string, id?: string, outcome?: 'ok' | 'raised') => {
        if (outcome) {
            if (name !== (outcome === 'ok' ? 'Ok' : 'Raised'))
                return fail(`constructor ${name} does not match its outcome identity`, origin);
            if (value.tag !== 'outcome' || !value[outcome])
                return fail(`impossible ${name} outcome for this value`, origin);
            return value[outcome];
        }
        if (!id) return fail(`constructor ${name} has no stable identity`, origin);
        const declared = linearConstructorFields(value, name, id, declarations.constructors);
        if (!declared) return fail(`constructor ${id} does not belong to this value type`, origin);
        return declared;
    };
    const pattern = (pattern_: Pattern, value: LinearType): void => {
        switch (pattern_.kind) {
            case 'bind':
                bind(pattern_.var, value);
                return;
            case 'literal':
                exact(literalLinearType(pattern_.value), value, 'literal pattern');
                return;
            case 'tuple':
            case 'construct': {
                const items =
                    pattern_.kind === 'construct'
                        ? fields(value, pattern_.name, pattern_.constructorId, pattern_.outcome)
                        : value.tag === 'tuple'
                          ? value.items
                          : fail('tuple pattern requires a tuple', origin);
                sameLength(pattern_.items, items, `${pattern_.kind} pattern`);
                pattern_.items.forEach((item, i) => pattern(item, items[i]!));
                return;
            }
            case 'record': {
                const parts = linearPatternFields(
                    value,
                    pattern_.fields.map((f) => f.name),
                );
                if (!parts || parts.rest.tag !== 'record')
                    return fail('record pattern requires a record', origin);
                pattern_.fields.forEach((f, i) =>
                    pattern(f.pattern, requireType(parts.fields[i], `field ${f.name}`)),
                );
                if (pattern_.rest) pattern(pattern_.rest, parts.rest);
                else if (parts.rest.fields.length || parts.rest.rest)
                    fail('record pattern leaves some fields unbound', origin);
                return;
            }
        }
    };
    const checkBlock = (block: Block, expected?: LinearType): void => {
        const outer = origin;
        for (const statement of block.statements) {
            origin = statement.origin ?? outer;
            if (statement.op === 'drop') {
                if (hasPutBack(type(statement.value)))
                    fail(`put-back obligation in ${statement.value.hint} is dropped`, origin);
                continue;
            }
            const declared = requireType(statement.value.type, statement.value.op);
            checkExpr(statement.value, declared);
            if (statement.value.op === 'trap' && statement.pattern.kind === 'bind')
                bind(statement.pattern.var, declared);
            else pattern(statement.pattern, declared);
            const { value } = statement;
            if (statement.pattern.kind === 'bind') {
                const { id } = statement.pattern.var;
                if (value.op === 'constant' && typeof value.value === 'bigint')
                    literals.set(id, value.value);
                const omitted = value.op === 'global' && omittedError(value, declared);
                if (omitted) narrowed.set(id, value.definition!);
            }
        }
        const result = type(block.result);
        if (expected && !diverges(block)) matches(result, expected, 'block result');
        origin = outer;
    };
    const checkExpr = (expr: Expr, declared: LinearType): void => {
        switch (expr.op) {
            case 'trap':
                return;
            case 'constant':
                matches(literalLinearType(expr.value), declared, 'literal');
                return;
            case 'use':
                matches(type(expr.value), declared, 'moved value');
                return;
            case 'global': {
                const global = declarations.globals.get(expr.name);
                const identity = declarations.globalIdentities.get(expr.name);
                if (identity && identity !== expr.definition)
                    fail(`definition identity does not match ${expr.name}`, origin);
                const scheme = global ?? declarations.natives.get(expr.name);
                if (!scheme) return fail(`global ${expr.name} has no declaration`, origin);
                if (!global && (!expr.definition || nativeName(expr.definition) !== expr.name))
                    fail(`native identity does not match ${expr.name}`, origin);
                if (!global && declared.tag === 'fn' && declared.args.some(hasPutBack))
                    fail('cannot track a put-back through a native call', origin);
                // A polymorphic global can be instantiated at each occurrence.
                const variables = new Map<string, LinearType>();
                const instantiate = (a: LinearType, b: LinearType): void => {
                    const list = (a: readonly LinearType[] = [], b: readonly LinearType[] = []) =>
                        a.forEach((item, i) => {
                            if (b[i]) instantiate(item, b[i]!);
                        });
                    if (a.tag === 'variable') {
                        const known = variables.get(a.id);
                        if (known) exact(known, b, 'global type parameter');
                        else variables.set(a.id, b);
                    } else if (a.tag === 'fn' && b.tag === 'fn') {
                        list(a.args, b.args);
                        instantiate(a.result, b.result);
                    } else if (a.tag === 'tuple' && b.tag === 'tuple') {
                        list(a.items, b.items);
                    } else if (a.tag === 'con' && b.tag === 'con') {
                        list(a.args, b.args);
                    } else if (a.tag === 'outcome' && b.tag === 'outcome') {
                        list(a.ok, b.ok);
                        list(a.raised, b.raised);
                    } else if (a.tag === 'union' && b.tag === 'union') {
                        instantiate(a.row, b.row);
                    } else if (a.tag === 'record' && b.tag === 'record') {
                        for (const { name, type } of a.fields) {
                            const corresponding = b.fields.find((field) => field.name === name);
                            if (corresponding) instantiate(type, corresponding.type);
                        }
                        if (a.rest && b.rest) instantiate(a.rest, b.rest);
                    }
                };
                instantiate(scheme, declared);
                const instantiated = mapLinearType(scheme, (type) =>
                    type.tag === 'variable' ? (variables.get(type.id) ?? type) : type,
                );
                const omitted = !global && omittedError(expr, declared);
                exact(
                    omitted ? withoutRaised(instantiated, omitted) : instantiated,
                    declared,
                    `global ${expr.name}`,
                );
                return;
            }
            case 'string':
                expr.parts.forEach(({ value }) => {
                    if (hasPutBack(type(value)))
                        fail('cannot format a put-back obligation', origin);
                });
                matches(linearScalar('String'), declared, 'interpolated string');
                return;
            case 'tuple':
                matches(linearTuple(expr.items.map(type)), declared, 'tuple');
                return;
            case 'record': {
                const record = linearRecord(
                    expr.fields.map((f) => ({ name: f.name, type: type(f.value) })),
                    expr.rest ? type(expr.rest) : undefined,
                );
                if (hasPutBack(record)) fail('cannot track a put-back through a record', origin);
                exact(record, declared, 'record');
                return;
            }
            case 'construct': {
                const args = fields(declared, expr.name, expr.constructorId, expr.outcome);
                sameLength(expr.items, args, `constructor ${expr.name}`);
                expr.items.forEach((item, i) => {
                    const actual = type(item);
                    if (!expr.outcome && hasPutBack(actual))
                        fail('cannot track a put-back through a source constructor', origin);
                    matches(actual, args[i]!, `field ${i + 1} of ${expr.name}`);
                });
                return;
            }
            case 'lambda': {
                if (declared.tag !== 'fn') return fail('lambda requires a signature', origin);
                if (
                    !declared.putBack &&
                    freeVars(expr).some((capture) => hasPutBack(type(capture)))
                )
                    fail('cannot track a put-back captured by an ordinary lambda', origin);
                sameLength(expr.params, declared.args, 'lambda');
                expr.params.forEach((param, i) => {
                    exact(
                        requireType(param.type, param.hint),
                        declared.args[i]!,
                        'lambda parameter',
                    );
                    bind(param);
                });
                checkBlock(expr.body, declared.result);
                return;
            }
            case 'call': {
                const callee = type(expr.callee);
                if (callee.tag !== 'fn') return fail('callee has no function signature', origin);
                const native = narrowed.get(expr.callee.id);
                if (
                    native !== undefined &&
                    !ruledOutError(
                        native,
                        expr.args.map((arg) => ({ literal: literals.get(arg.id) })),
                    )
                )
                    fail(
                        `a call of ${native} omits checked error ${avoidableError(native)}, which its arguments do not rule out`,
                        origin,
                    );
                sameLength(expr.args, callee.args, 'call');
                expr.args.forEach((arg, i) =>
                    matches(type(arg), callee.args[i]!, `argument ${i + 1}`),
                );
                exact(callee.result, declared, 'call result');
                return;
            }
            case 'view': {
                const seen = type(expr.value);
                if (hasPutBack(seen)) fail('a put-back obligation is only seen', origin);
                exact(linearTuple([seen, seen]), declared, 'view');
                return;
            }
            case 'loop': {
                const { each } = expr;
                const list = each && type(each.list);
                if (list && (list.tag !== 'con' || list.name !== 'List'))
                    return fail('a loop goes over the elements of a list', origin);
                const element = list?.tag === 'con' ? list.args[0]! : undefined;
                if (each) {
                    exact(requireType(each.element.type, 'an element'), element!, 'loop element');
                    bind(each.element);
                }
                sameLength(expr.initial, expr.params, 'loop');
                const state = expr.params.map((param, i) => {
                    const held = requireType(param.type, param.hint);
                    exact(type(expr.initial[i]!), held, 'loop parameter');
                    bind(param);
                    return held;
                });
                const given = (back: LinearType | undefined): LinearType[] => [
                    ...(back && !each?.reads ? [back] : []),
                    ...state,
                ];
                const next = [linearScalar('Bool'), ...given(element)];
                if (!expr.throws) {
                    checkBlock(expr.body, linearTogether(next));
                    exact(linearTogether(given(list)), declared, 'loop result');
                    return;
                }
                if (declared.tag !== 'outcome' || !declared.raised)
                    return fail('a loop that throws gives an outcome', origin);
                const [error, ...left] = declared.raised;
                if (!error) return fail('a loop that throws gives no error', origin);
                const back = list && !each?.reads ? [list] : [];
                if (back.length) exact(requireType(left[0], 'a list'), list!, 'loop list');
                checkBlock(expr.body, {
                    tag: 'outcome',
                    ok: next,
                    raised: [error, ...back.map(() => element!), ...left.slice(back.length)],
                });
                if (declared.ok) exact(linearTuple(declared.ok), linearTuple(given(list)), 'loop');
                else if (each) fail('a loop over a list may end without a throw', origin);
                return;
            }
            case 'match': {
                const value = type(expr.value);
                if (value.tag === 'outcome') {
                    const arms = new Set<'ok' | 'raised'>();
                    for (const arm of expr.arms) {
                        const tag =
                            arm.pattern.kind === 'construct' ? arm.pattern.outcome : undefined;
                        if (!tag || arms.has(tag))
                            fail(
                                'outcome match requires one pattern for each possible branch',
                                origin,
                            );
                        else arms.add(tag);
                    }
                    if (!!value.ok !== arms.has('ok') || !!value.raised !== arms.has('raised'))
                        fail('outcome match omits a possible branch', origin);
                }
                for (const arm of expr.arms) {
                    pattern(arm.pattern, value);
                    checkBlock(arm.body, declared);
                }
                return;
            }
        }
    };
    params.forEach((param) => bind(param));
    checkBlock(body, result);
}
