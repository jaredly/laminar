import { Linear, Id, IfPart } from './ast.ts';
import { Op } from '../../parser-generator/lexer.ts';
import { ActionFault } from '../../parser-generator/grammar-lexer.ts';

/** Refuse what the grammar matched, because it means nothing. */
export const fault: (message: string, at?: { loc: number; end?: number }) => never = (
    message,
    at,
) => {
    throw new ActionFault(message, at);
};

/**
 * Where a part that the matcher built ends, to be spread into a node built around it. The
 * matcher notes the end on what each action returns; a node built inside another needs this.
 */
export const endOf = (part: unknown): { end?: number } => {
    const end = (part as { end?: number } | undefined)?.end;
    return end === undefined ? {} : { end };
};
export { decodeChar } from '../../parser-generator/lexer.ts';
type Data<Expr> = {
    type: 'tmp';
    left: Expr | Data<Expr>;
    op: Op;
    prec: number;
    right: Expr | Data<Expr>;
};

const precedence = [
    ['||'],
    ['&&'],
    ['!=', '=='],
    ['>', '<', '>=', '<='],
    ['%'],
    ['+', '-'],
    ['*', '/'],
    ['^'],
];

const opprec: Record<string, number> = {};
precedence.forEach((row, i) => {
    row.forEach((n) => (opprec[n] = i));
});

const add = <Expr extends { type: string }>(
    data: Data<Expr> | Expr,
    op: Op,
    right: Expr,
): Data<Expr> => {
    const prec = opprec[op.text];
    // `:=` reaches here when what it assigns to is no lens, which the checker refuses.
    if (prec === undefined && op.text !== ':=') fault(`\`${op.text}\` is not an operator`, op);
    if (!data) fault('cant add nothing');
    if (data.type !== 'tmp' || prec <= (data as Data<Expr>).prec) {
        return { type: 'tmp', left: data, op, prec, right };
    } else {
        const d = data as Data<Expr>;
        return { ...d, right: add(d.right, op, right) };
    }
};

const bool = (value: boolean, loc: Linear['loc']): Linear => ({ type: 'bool', value, loc });

/** `if cond then yes else no`: a match on the Bool. */
export const branch = (cond: Linear, yes: Linear, no: Linear, loc: Linear['loc']): Linear => ({
    type: 'case',
    value: cond,
    cases: [
        { pat: { type: 'bool', value: true, loc }, body: yes },
        { pat: { type: 'bool', value: false, loc }, body: no },
    ],
    loc,
});

const negated = (digits: string) => (digits.startsWith('-') ? digits.slice(1) : `-${digits}`);

/** `-x`: a literal negates in place; anything else is the `~-` native. */
export const negate = (arg: Linear, loc: Linear['loc']): Linear =>
    arg.type === 'number'
        ? {
              ...arg,
              value: -arg.value,
              ...(arg.int === undefined ? {} : { int: negated(arg.int) }),
              loc,
          }
        : { type: 'apply', fn: { type: 'id', text: '~-', loc }, args: [arg], loc };

const dataToExpr = (data: Data<Linear> | Linear): Linear => {
    if (data.type !== 'tmp') return data;
    const left = dataToExpr(data.left);
    const right = dataToExpr(data.right);
    if (data.op.text === '~') {
        console.log('bad datatoexpropp ~');
    }
    // `&&` and `||` short-circuit, so they are a branch on the left operand.
    const spanned = (node: Linear) => ({ ...node, ...endOf(right) });
    if (data.op.text === '&&') return spanned(branch(left, right, bool(false, left.loc), left.loc));
    if (data.op.text === '||') return spanned(branch(left, bool(true, left.loc), right, left.loc));
    return {
        type: 'apply',
        fn: data.op,
        args: [left, right],
        loc: left.loc,
        ...endOf(right),
    };
};

// This is probably the same algorithm as the simple precedence parser
// https://en.wikipedia.org/wiki/Simple_precedence_parser
export const partition = (left: Linear, rights: { op: Op; right: Linear }[]): Linear => {
    // console.log(left, rights);
    let data: Data<Linear> | Linear = left;
    rights.forEach(({ op, right }) => {
        data = add(data, op, right);
    });
    return dataToExpr(data);
};

/**
 * An infix expression whose tokens may include `not`, which negates up to the next `&&` or `||`
 * (so `not a == b && c` is `(not (a == b)) && c`, as in Python). Each such stretch becomes one
 * operand of the logical operators.
 */
export const infixOf = (parts: IfPart[], loc: Linear['loc']): Linear => {
    // A branch of an `if` may throw; `throw` takes all of it.
    if (parts[0]?.kind === 'throw')
        return { type: 'throw', value: infixOf(parts.slice(1), loc), loc };
    type Stretch = { negate: boolean; first?: Linear; rights: { op: Op; right: Linear }[] };
    const operands: { op?: Op; stretch: Stretch }[] = [];
    let current: Stretch = { negate: false, rights: [] };
    let logical: Op | undefined;
    let pending: Op | undefined;
    const finish = () => {
        if (!current.first) fault('Expected an expression');
        operands.push({ op: logical, stretch: current });
    };
    for (const part of parts) {
        if (part.kind === 'not') {
            if (current.first || pending) fault('`not` must start an operand', part);
            current.negate = true;
        } else if (part.kind === 'op') {
            if (!current.first || pending) fault('Expected an operand before an operator', part);
            if (part.op.text === '&&' || part.op.text === '||') {
                finish();
                logical = part.op;
                current = { negate: false, rights: [] };
            } else pending = part.op;
        } else if (part.kind === 'value') {
            if (!current.first) current.first = part.value;
            else if (pending) {
                current.rights.push({ op: pending, right: part.value });
                pending = undefined;
            } else fault('Expected an operator', part);
        } else fault(`Unexpected ${part.kind}`, part);
    }
    if (pending) fault('Expected an operand after an operator', pending);
    finish();
    const expr = (s: Stretch): Linear => {
        const value = partition(s.first!, s.rights);
        return s.negate
            ? {
                  type: 'apply',
                  fn: { type: 'id', text: 'Bool.not', invented: true, loc },
                  args: [value],
                  loc,
                  ...endOf(value),
              }
            : value;
    };
    return partition(
        expr(operands[0]!.stretch),
        operands.slice(1).map(({ op, stretch }) => ({ op: op!, right: expr(stretch) })),
    );
};

/**
 * `if` followed by `cond then yes else no`, each an expression, or by `cond { yes }` with an
 * optional `else { no }`, where a missing `else` is `()`. Either kind of `else` may start
 * another `if`, so they chain; a nested `if` anywhere else needs braces.
 */
export const ifExpr = (parts: IfPart[], loc: Linear['loc']): Linear => {
    const then = parts.findIndex((p) => p.kind === 'then');
    const otherwise = parts.findIndex((p) => p.kind === 'else');
    const no = otherwise === -1 ? undefined : parts.slice(otherwise + 1);
    const rest = (last: (parts: IfPart[]) => Linear) =>
        no![0]?.kind === 'if' ? ifExpr(no!.slice(1), loc) : last(no!);
    // A `then` further on belongs to an `else if`.
    if (then !== -1 && (otherwise === -1 || then < otherwise)) {
        if (!no) fault('`if` with `then` needs `else`');
        return branch(
            infixOf(parts.slice(0, then), loc),
            infixOf(parts.slice(then + 1, otherwise), loc),
            rest((parts) => infixOf(parts, loc)),
            loc,
        );
    }
    const before = otherwise === -1 ? parts : parts.slice(0, otherwise);
    const body = before.at(-1);
    if (before.length < 2 || !body || !isBlock(body))
        fault('`if` needs `then`, or a `{...}` block after its condition');
    return branch(
        infixOf(before.slice(0, -1), loc),
        blockValue(body, loc),
        !no
            ? unit(loc)
            : rest((parts) => {
                  if (parts.length !== 1 || !isBlock(parts[0]!))
                      fault('`else` here needs a `{...}` block or another `if`');
                  return blockValue(parts[0], loc);
              }),
        loc,
    );
};
type Block = IfPart & { kind: 'value' };
const isBlock = (part: IfPart): part is Block => part.kind === 'value' && !!part.braced;
const unit = (loc: Linear['loc']): Linear => ({ type: 'tuple', items: [], loc });
/** `{}` is the empty record as a value, and does nothing as a block. */
const blockValue = ({ value }: Block, loc: Linear['loc']): Linear =>
    value.type === 'record' && !value.fields.length ? unit(loc) : value;
