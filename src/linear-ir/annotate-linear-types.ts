import type { Block, Expr, LinearProgram, LinearType, Pattern, Var } from './linear-ir.ts';
import { operands } from './linear-ir.ts';
import {
    diverges,
    joinLinearTypes,
    linearDeclarations,
    linearConstructorFields,
    linearConstructorId,
    linearPatternFields,
    linearRecord,
    linearScalar,
    linearTogether,
    linearTuple,
    literalLinearType,
} from './linear-types.ts';

/**
 * Finish typing the administrative bindings made by lowering. The lowering supplies source
 * types and callback parameters. Tuple assembly, destructuring and outcome joins determine the
 * remaining types from the values that flow into them.
 */
export function annotateLinearTypes(program: LinearProgram): void {
    const { constructors, globals } = linearDeclarations(program);
    for (const fn of program.functions) annotateScope(fn.params, fn.body, fn.signature?.result);
    for (const unit of program.units) annotateScope([], unit.entry);

    function annotateScope(params: Var[], body: Block, result?: LinearType) {
        const types = new Map(params.map((v) => [v.id, v.type]));
        const read = (v: Var): LinearType | undefined => {
            v.type ??= types.get(v.id);
            return v.type;
        };
        const bind = (v: Var, type?: LinearType) => {
            v.type ??= type;
            types.set(v.id, v.type);
        };
        const all = (values: Var[]): LinearType[] | undefined => {
            const items = values.map(read);
            return items.every((item): item is LinearType => item !== undefined)
                ? items
                : undefined;
        };
        const pattern = (p: Pattern, type?: LinearType): void => {
            switch (p.kind) {
                case 'bind':
                    bind(p.var, type);
                    return;
                case 'literal':
                    return;
                case 'tuple':
                    p.items.forEach((item, i) =>
                        pattern(item, type?.tag === 'tuple' ? type.items[i] : undefined),
                    );
                    return;
                case 'record': {
                    const fields =
                        type &&
                        linearPatternFields(
                            type,
                            p.fields.map((f) => f.name),
                        );
                    p.fields.forEach((f, i) => pattern(f.pattern, fields?.fields[i]));
                    if (p.rest) pattern(p.rest, fields?.rest);
                    return;
                }
                case 'construct': {
                    if (type && !p.outcome) p.constructorId ??= linearConstructorId(type, p.name);
                    const items = p.outcome
                        ? type?.tag === 'outcome'
                            ? type[p.outcome]
                            : undefined
                        : type && p.constructorId
                          ? linearConstructorFields(type, p.name, p.constructorId, constructors)
                          : undefined;
                    p.items.forEach((item, i) => pattern(item, items?.[i]));
                    return;
                }
            }
        };
        const block = (block: Block, expected?: LinearType): LinearType | undefined => {
            for (const statement of block.statements) {
                if (statement.op === 'drop') read(statement.value);
                else {
                    const returns =
                        statement.pattern.kind === 'bind' &&
                        statement.pattern.var.id === block.result.id;
                    const value = expression(statement.value, returns ? expected : undefined);
                    statement.value.type ??= value;
                    pattern(statement.pattern, statement.value.type);
                }
            }
            return read(block.result);
        };
        const expression = (expr: Expr, expected?: LinearType): LinearType | undefined => {
            operands(expr).forEach(read);
            switch (expr.op) {
                case 'trap':
                    return expr.type ?? expected;
                case 'constant':
                    return expr.type ?? literalLinearType(expr.value);
                case 'use':
                    return read(expr.value);
                case 'global':
                    return expr.type ?? globals.get(expr.name);
                case 'string':
                    return linearScalar('String');
                case 'tuple': {
                    const items = all(expr.items);
                    return items ? linearTuple(items) : undefined;
                }
                case 'record': {
                    const result = all(expr.fields.map((f) => f.value));
                    return result
                        ? linearRecord(
                              expr.fields.map((f, i) => ({ name: f.name, type: result[i]! })),
                              expr.rest ? read(expr.rest) : undefined,
                          )
                        : undefined;
                }
                case 'construct': {
                    if (!expr.outcome) {
                        const result = expr.type ?? expected;
                        if (result) expr.constructorId ??= linearConstructorId(result, expr.name);
                        return result;
                    }
                    const items = all(expr.items);
                    if (!items) return undefined;
                    return expected?.tag === 'outcome'
                        ? expected
                        : { tag: 'outcome', [expr.outcome]: items };
                }
                case 'lambda': {
                    const known = expr.type?.tag === 'fn' ? expr.type : undefined;
                    expr.params.forEach((param, i) => bind(param, known?.args[i]));
                    const result = block(expr.body, known?.result);
                    const args = all(expr.params);
                    return (
                        known ??
                        (args && result
                            ? {
                                  tag: 'fn',
                                  args,
                                  result,
                                  ...(expr.putBack ? { putBack: true } : {}),
                              }
                            : undefined)
                    );
                }
                case 'call': {
                    const callee = read(expr.callee);
                    return callee?.tag === 'fn' ? callee.result : undefined;
                }
                case 'view': {
                    const seen = read(expr.value);
                    return seen && linearTuple([seen, seen]);
                }
                case 'loop': {
                    const { each } = expr;
                    const list = each && read(each.list);
                    if (each) bind(each.element, list?.tag === 'con' ? list.args[0] : undefined);
                    expr.params.forEach((param, i) => bind(param, expr.initial[i]!.type));
                    const pass = block(expr.body);
                    const state = all(expr.params);
                    if (!state) return undefined;
                    const back = list && !each.reads ? [list] : [];
                    const given = [...back, ...state];
                    if (!expr.throws) return linearTogether(given);
                    if (pass?.tag !== 'outcome' || !pass.raised) return undefined;
                    const [error, ...left] = pass.raised;
                    return {
                        tag: 'outcome',
                        ...(pass.ok || each ? { ok: given } : {}),
                        raised: [error!, ...back, ...left.slice(back.length)],
                    };
                }
                case 'match': {
                    const scrutinee = read(expr.value);
                    let joined: LinearType | undefined;
                    for (const arm of expr.arms) {
                        pattern(arm.pattern, scrutinee);
                        const result = block(arm.body, expected);
                        if (!result || diverges(arm.body)) continue;
                        joined = joined ? joinLinearTypes(joined, result) : result;
                    }
                    return joined ?? expected;
                }
            }
        };
        block(body, result);
    }
}
