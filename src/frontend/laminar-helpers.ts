import { Lens, Linear, IfPart, Pat, Term, type ArmPat, type OrPat } from './ast.ts';
import { Op } from '@/parser-generator/lexer.ts';
import { ActionFault } from '@/parser-generator/grammar-lexer.ts';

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

/** What an arm matches: its one pattern, or the alternatives written `first | ...more`. */
export function armPat(first: Pat, more: { pat: Pat }[]): ArmPat {
    if (!more.length) return first;
    const alternatives: OrPat['alternatives'] = [first, ...more.map((m) => m.pat)];
    return { type: 'or', alternatives, loc: first.loc, ...endOf(alternatives.at(-1)) };
}

/**
 * One statement of a block, read flat before the block's action folds the statements into the
 * nested `let`/`inject` AST. `loc` and `end` are the statement's own source range.
 */
export type BlockStatement =
    | { kind: 'expression'; value: Linear; loc: number; end?: number }
    | { kind: 'let'; pat: Pat; value: Term; mut?: boolean; loc: number; end?: number }
    | { kind: 'inject'; name: string; value: Linear; loc: number; end?: number };

export type LensBlockStatement =
    | { kind: 'expression'; value: Lens | Term; loc: number; end?: number }
    | { kind: 'let'; pat: Pat; value: Term; mut?: boolean; loc: number; end?: number };

type SourceRange = { loc: number; end?: number };

function foldLinear(
    items: readonly BlockStatement[],
    outerLoc: number,
    outerEnd: number,
    innerEnd: number,
): Linear {
    const last = items.at(-1);
    if (!last) fault('a block needs an expression');
    if (last.kind !== 'expression')
        fault('a block must end with an expression', { loc: last.loc, end: last.end });
    if (items.length === 1) return enclosed(last.value);
    let body: Linear = last.value;
    for (let i = items.length - 2; i >= 0; i--) {
        const at = items[i]!;
        const loc = i === 0 ? outerLoc : at.loc;
        const end = i === 0 ? outerEnd : innerEnd;
        if (at.kind === 'expression')
            body = {
                type: 'let',
                pat: { type: 'drop', loc },
                value: at.value,
                body,
                loc,
                ...endOf({ end }),
            };
        else if (at.kind === 'let')
            body = {
                type: 'let',
                pat: at.pat,
                value: at.value,
                body,
                ...(at.mut ? { mut: true } : {}),
                loc,
                ...endOf({ end }),
            };
        else
            body = {
                type: 'inject',
                name: at.name,
                value: at.value,
                body,
                loc,
                ...endOf({ end }),
            };
    }
    return body;
}

/** Fold a `\n` list of statements as `Linear` did when its grammar was right-recursive. */
export const foldLinearStatements = (items: BlockStatement[], node: SourceRange): Linear => {
    const first = items[0];
    if (!first) fault('a block needs an expression');
    const end = node.end ?? items.at(-1)?.end ?? node.loc;
    return foldLinear(items, first.loc, end, end);
};

/** Fold the statements after a lens block's first statement, as its `Linear` body. */
export const foldLinearRest = (items: BlockStatement[], node: SourceRange): Linear =>
    foldLinearStatements(items, { loc: node.loc, end: items.at(-1)?.end ?? node.end });

/** Fold the statements of a braced block; an explicit binding starts at the `{`. */
export const foldBlockStatements = (items: BlockStatement[], node: SourceRange): Linear => {
    const first = items[0];
    if (!first) fault('a block needs an expression');
    const end = items.at(-1)?.end ?? node.end ?? node.loc;
    const explicit = first.kind !== 'expression';
    return foldLinear(
        items,
        explicit ? node.loc : first.loc,
        explicit ? (node.end ?? end) : end,
        end,
    );
};

/** Fold the statements of a `~{ ... }` block into the nested lens AST. */
export const foldLensBlockStatements = (items: LensBlockStatement[], node: SourceRange): Lens => {
    const last = items.at(-1);
    if (!last) fault('a block needs an expression');
    if (last.kind !== 'expression')
        fault('a block must end with an expression', { loc: last.loc, end: last.end });
    if (items.length === 1) return last.value as Lens;
    const end = items.at(-1)?.end ?? node.end ?? node.loc;
    let body: Lens = last.value as Lens;
    for (let i = items.length - 2; i >= 0; i--) {
        const at = items[i]!;
        const loc = i === 0 ? node.loc : at.loc;
        const until = i === 0 ? (node.end ?? end) : end;
        if (at.kind === 'let')
            body = {
                type: 'let',
                pat: at.pat,
                value: at.value,
                body,
                ...(at.mut ? { mut: true } : {}),
                loc,
                ...endOf({ end: until }),
            };
        else
            body = {
                type: 'let',
                pat: { type: 'drop', loc },
                value: at.value as Term,
                body,
                loc,
                ...endOf({ end: until }),
            };
    }
    return body;
};
export { decodeChar } from '@/parser-generator/lexer.ts';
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

/** A conditional or short-circuit branch: a match on the Bool. */
export const branch = (cond: Linear, yes: Linear, no: Linear, loc: Linear['loc']): Linear => ({
    type: 'case',
    value: cond,
    cases: [
        { pat: { type: 'bool', value: true, loc }, body: yes },
        { pat: { type: 'bool', value: false, loc }, body: no },
    ],
    loc,
});

const negatedDigits = (digits: string) => (digits.startsWith('-') ? digits.slice(1) : `-${digits}`);

type Bounds = { start: Linear; end?: Linear };
/** The bounds of a `start..end` with nothing around it, which an operator beside it joins. */
const openBounds = (value: Linear): Bounds | undefined => {
    if (value.type !== 'constructor' || !value.openRange) return undefined;
    const [bounds] = value.args;
    if (bounds?.type !== 'record') return undefined;
    return { start: bounds.fields[0]!.value, end: bounds.fields[1]?.value };
};
/** What braces hold, which no operator outside them reaches into. */
const enclosed = (value: Linear): Linear => {
    if (value.type !== 'constructor' || !value.openRange) return value;
    return openBounds(value)?.end ? { ...value, openRange: undefined } : unfinished(value);
};
const unfinished = (at: { loc: number; end?: number }): never =>
    fault('`..` needs the end of the range after it', at);

/** `start..end`, which is `Range.{start: start, end: end}`. A `start..` waits for its end. */
const range = (start: Linear, end?: Linear): Linear => {
    const loc = start.loc;
    return {
        type: 'constructor',
        name: 'Range',
        of: { type: 'id', text: 'Range', invented: true, loc },
        wrapper: true,
        openRange: true,
        args: [
            {
                type: 'record',
                fields: [
                    { name: 'start', value: start, loc: start.loc },
                    ...(end ? [{ name: 'end', value: end, loc: end.loc }] : []),
                ],
                loc,
                ...endOf(end),
            },
        ],
        loc,
        ...endOf(end),
    };
};
const chained = (at: { loc: number; end?: number }): never =>
    fault('`..` cannot follow another `..`: a range has one start and one end', at);
/** `start..end` written with no gap inside it, or `start..` before one. */
export const tightRange = (start: Linear, end?: Linear): Linear =>
    end && openBounds(end) ? chained(end) : range(start, end);

/**
 * The parts of an infix expression with the bounds of each `start..end` beside the operators
 * that join them, so that `0..n - 1` reads as `0`, `..`, `n`, `-`, `1`.
 */
const spreadRanges = (parts: IfPart[]): IfPart[] =>
    parts.flatMap((part): IfPart[] => {
        const { loc } = part;
        const dots: IfPart = { kind: 'op', op: { type: 'op', text: '..', loc }, loc };
        const bounds = part.kind === 'value' && openBounds(part.value);
        if (!bounds) return [part];
        const value = (value: Linear): IfPart => ({
            kind: 'value',
            value,
            loc: value.loc,
            ...endOf(value),
        });
        return [value(bounds.start), dots, ...(bounds.end ? [value(bounds.end)] : [])];
    });
const isDots = (part: IfPart) => part.kind === 'op' && part.op.text === '..';

/** `-x`: a literal negates in place; anything else is the `~-` native. */
export const negate = (arg: Linear, loc: Linear['loc']): Linear => {
    // `-a..b` starts at `-a`.
    const bounds = openBounds(arg);
    return bounds ? range(negated(bounds.start, loc), bounds.end) : negated(arg, loc);
};
const negated = (arg: Linear, loc: Linear['loc']): Linear =>
    arg.type === 'number'
        ? {
              ...arg,
              value: -arg.value,
              ...(arg.int === undefined ? {} : { int: negatedDigits(arg.int) }),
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
    if (openBounds(left) || rights.some(({ op, right }) => op.text === '..' || openBounds(right)))
        return infixOf(
            [
                { kind: 'value', value: left, loc: left.loc },
                ...rights.flatMap(({ op, right }): IfPart[] => [
                    { kind: 'op', op, loc: op.loc },
                    { kind: 'value', value: right, loc: right.loc },
                ]),
            ],
            left.loc,
        );
    let data: Data<Linear> | Linear = left;
    rights.forEach(({ op, right }) => {
        data = add(data, op, right);
    });
    return dataToExpr(data);
};

/**
 * An infix expression whose tokens may include `not`, which negates up to the next `&&` or `||`
 * (so `not a == b && c` is `(not (a == b)) && c`, as in Python). Each such stretch becomes one
 * operand of the logical operators. `..` binds more loosely than all of them.
 */
export const infixOf = (written: IfPart[], loc: Linear['loc']): Linear => {
    const parts = spreadRanges(written);
    const dots = parts.findIndex(isDots);
    if (dots !== -1) {
        const start = parts.slice(0, dots),
            end = parts.slice(dots + 1);
        const again = end.find(isDots);
        if (again) chained(again);
        if (!start.length) fault('Expected an operand before an operator', parts[dots]);
        if (!end.length) unfinished(parts[dots]!);
        return range(infixOf(start, loc), infixOf(end, end[0]!.loc));
    }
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
    if (logical && !current.first) fault('Expected an operand after an operator', logical);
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

/** A `then` written where the old `if cond then yes else no` form had it. */
const strayThen = (parts: IfPart[]): IfPart | undefined =>
    parts.find(
        (part, i) =>
            part.kind === 'value' &&
            !part.braced &&
            part.value.type === 'id' &&
            part.value.text === 'then' &&
            parts[i - 1]?.kind === 'value',
    );

/**
 * `if` followed by a condition and a braced branch block, with an optional `else` and a braced
 * block or another `if`, where a missing `else` is `()`. Both branches need braces, so a nested
 * `if` anywhere but an `else` chain needs braces or parentheses.
 */
export const ifExpr = (parts: IfPart[], loc: Linear['loc']): Linear => {
    const otherwise = parts.findIndex((p) => p.kind === 'else');
    const before = otherwise === -1 ? parts : parts.slice(0, otherwise);
    const body = before.at(-1);
    if (before.length < 2 || !body || !isBlock(body)) {
        const then = strayThen(parts);
        if (then) fault('`if` branches use braces, not `then`', then);
        fault('`if` needs a `{...}` block after its condition');
    }
    const cond = before.slice(0, -1);
    const then = strayThen(cond);
    if (then) fault('`if` branches use braces, not `then`', then);
    const after = otherwise === -1 ? undefined : parts.slice(otherwise + 1);
    const no = !after
        ? unit(loc)
        : after[0]?.kind === 'if'
          ? ifExpr(after.slice(1), loc)
          : after.length === 1 && isBlock(after[0]!)
            ? blockValue(after[0]!, loc)
            : fault('`else` here needs a `{...}` block or another `if`');
    return branch(infixOf(cond, loc), blockValue(body, loc), no, loc);
};
type Block = IfPart & { kind: 'value' };
const isBlock = (part: IfPart): part is Block => part.kind === 'value' && !!part.braced;
const unit = (loc: Linear['loc']): Linear => ({ type: 'tuple', items: [], loc });
/** `{}` is the empty record as a value, and does nothing as a block. */
const blockValue = ({ value }: Block, loc: Linear['loc']): Linear =>
    value.type === 'record' && !value.fields.length ? unit(loc) : value;

type Binding = { key?: Pat; pat: Pat; mut?: true };
/** The key of `for key, x`, which is written as a bare pattern. */
export const forKey = (key: Pat): Pat => {
    const lens = lensIn(key);
    if (lens)
        fault('the key of a `for` is shared, so it takes no `~`; write `~` on the element', lens);
    return key;
};
/** A `~` anywhere in a pattern. */
const lensIn = (pat: object): (Pat & { type: 'lens' }) | undefined => {
    if ((pat as Pat).type === 'lens') return pat as Pat & { type: 'lens' };
    for (const child of Object.values(pat)) {
        const found = child && typeof child === 'object' ? lensIn(child) : undefined;
        if (found) return found;
    }
    return undefined;
};
/** `for x in source { body }`, from the binding and what follows `in`. */
export const forExpr = (binding: Binding, parts: IfPart[], loc: number): Linear => {
    const body = parts.at(-1);
    if (!body || !isBlock(body)) fault('`for` needs a `{...}` block after its source');
    if (parts.length < 2) fault('`for` needs a source between `in` and its block', body);
    const source = infixOf(parts.slice(0, -1), parts[0]!.loc);
    if (binding.pat.type === 'lens')
        fault('`for` with a `~` binding borrows its source, which needs a `~` too', {
            loc: source.loc ?? parts[0]!.loc,
            ...endOf(parts.at(-2)),
        });
    return { type: 'for', ...binding, source, body: blockValue(body, loc), loc };
};
/** `for ~x in ~source { body }`. */
export const forLens = (binding: Binding, lens: Lens, block: Linear, loc: number): Linear => {
    if (binding.pat.type !== 'lens')
        fault('`for` over a `~` source needs a `~` binding', binding.pat);
    const body = blockValue({ kind: 'value', value: block, braced: true, loc: block.loc! }, loc);
    return { type: 'for', ...binding, source: { type: 'lens', lens }, body, loc };
};

/**
 * Short `try e` is the explicit `try { Ok(e) } catch { mut error -> Err(error) }`: one arm
 * catches the whole escaping error union and moves it into `Err`, as the handler owns it; a
 * linear error payload needs that move. `$` cannot start a source name, so the arm binds nothing
 * the user wrote. `short` marks the synthetic node so binding modes move its catch arm. The
 * synthetic nodes take the short `try`'s location.
 */
export const shortTry = (body: Linear, loc: Linear['loc']): Linear & { type: 'try' } => {
    const error = '$tryError';
    return {
        type: 'try',
        short: true,
        body: { type: 'constructor', name: 'Ok', args: [body], loc },
        cases: [
            {
                pat: { type: 'id', text: error, loc },
                body: {
                    type: 'constructor',
                    name: 'Err',
                    args: [{ type: 'id', text: error, loc }],
                    loc,
                },
            },
        ],
        loc,
    };
};

/** `async f(x)`, whose operand is a call that a task then makes. */
export const asyncCall = (call: Linear, loc: Linear['loc']): Lens & { type: 'async' } =>
    call.type === 'apply' && call.fn.type !== 'op' && !(call.fn.type === 'id' && call.fn.invented)
        ? { type: 'async', call, loc, ...endOf(call) }
        : fault('`async` starts a call, so it needs one after it, as in `~async f(x)`', call);

/**
 * What starts a message about a `place = value` that fails, since one may have been written to
 * compare the two. A part that is not short to name is left out.
 */
function assigning(lens: Lens, value: Linear): string {
    const place = briefly(lens),
        written = briefly(value);
    if (place === undefined) return 'in this assignment: ';
    return written === undefined
        ? `when assigning to \`${place}\`: `
        : `when assigning \`${written}\` to \`${place}\`: `;
}

/** How a message names what was written, if it can do so briefly. */
function briefly(n: Lens | Term): string | undefined {
    switch (n.type) {
        case 'lens':
            return briefly(n.lens);
        case 'id':
            return n.text;
        case 'number':
            return n.int ?? String(n.value);
        case 'bool':
            return String(n.value);
        case 'string':
            return n.interp.length || !/^[^"\\\n]{0,20}$/.test(n.head) ? undefined : `"${n.head}"`;
        case 'field': {
            const target = briefly(n.target);
            return target === undefined ? undefined : `${target}.${n.name}`;
        }
        case 'index': {
            const target = briefly(n.target);
            return target === undefined ? undefined : `${target}[...]`;
        }
        case 'constructor':
            return n.wrapper ? undefined : n.args.length ? `${n.name}(...)` : n.name;
        case 'apply':
            return n.fn.type === 'id' && !n.fn.invented ? `${n.fn.text}(...)` : undefined;
        default:
            return undefined;
    }
}

/**
 * `place = value` assigns and drops what was there: it is `let _ = place := value` followed by
 * `()`, with the assignment marked so that the checker can speak of `=`.
 */
export const droppingAssign = (lens: Lens, value: Linear, loc: number): Linear => {
    // `:=` leaves what is no place for the checker to refuse. Here `1 = 2` is a comparison
    // mistake, and `const = 1` a constant without its name, so neither parses.
    if (lens.type === 'id' && /^([0-9]|'|true$|false$|const$)/.test(lens.text))
        fault('`=` needs a place to assign to');
    return {
        type: 'let',
        pat: { type: 'drop', loc },
        value: { type: 'assign', lens, value, drops: assigning(lens, value), loc, ...endOf(value) },
        body: { type: 'tuple', items: [], loc },
        loc,
        ...endOf(value),
    };
};

/**
 * Refuse a `place = value` that is written where a value goes, such as an argument or the right
 * of a binding. It may be a line of a block, or the whole of a function body, branch, arm or
 * test, where it gives `()`. A file can nest its blocks deeply, so this keeps its own stack.
 */
export function standaloneAssignments<T>(item: T): T {
    const pending: [node: unknown, statement: boolean][] = [[item, true]];
    const visit = (node: unknown, statement: boolean) => {
        if (node && typeof node === 'object') pending.push([node, statement]);
    };
    while (pending.length) {
        const [node, statement] = pending.pop()!;
        if (Array.isArray(node)) {
            for (const each of node) visit(each, statement);
            continue;
        }
        const n = node as any;
        if (n.openRange && !openBounds(n)?.end) unfinished(n);
        if (n.type === 'let' && n.value?.type === 'assign' && n.value.drops) {
            if (!statement)
                fault(
                    '`=` cannot be used as a value: put it on its own line, or write `:=` to get the old value',
                    n.value,
                );
            visit(n.value.lens, false);
            visit(n.value.value, false);
            continue;
        }
        for (const [key, child] of Object.entries(n)) {
            // The arms of a `match`, `if` or `catch`, and the items of an `impl` or `rejects` block.
            if (key === 'cases' || (key === 'items' && (n.type === 'rejects' || n.type === 'impl')))
                visit(child, true);
            else if (key === 'body') visit(child, true);
            else if (key === 'value' && n.type === 'let') visit(child, n.pat.type === 'drop');
            // Parentheses around one thing only group it.
            else if (key === 'items' && n.type === 'tuple' && n.items.length === 1)
                visit(child, statement);
            else visit(child, false);
        }
    }
    return item;
}
