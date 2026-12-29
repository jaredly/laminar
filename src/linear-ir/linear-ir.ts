/**
 * The linear IR of the value-passing backend: a first-order-looking functional language in
 * A-normal form, with no assignment, borrow, scope, cleanup or lens form. The contract is in
 * docs/linear-ir.md.
 */
import type { SemanticType } from '../core/semantic.ts';
import type {
    CharValue,
    IRNominalType,
    IRUnit,
    TrapDiagnostic,
    WordValue,
} from '../typed-ir/typed-ir.ts';

/** The runtime shape after loans and checked exceptions have become values. */
export type LinearType =
    | Extract<SemanticType, { tag: 'variable' }>
    | { tag: 'con'; name: string; args: LinearType[] }
    | { tag: 'tuple'; items: LinearType[] }
    | { tag: 'record'; fields: { name: string; type: LinearType }[]; rest?: LinearType }
    | { tag: 'union'; row: LinearType }
    | { tag: 'needs'; entries: { name: string; type: LinearType }[]; rest?: LinearType }
    | LinearSignature
    /** An absent branch is unreachable, for example in a region that always throws. */
    | { tag: 'outcome'; ok?: LinearType[]; raised?: LinearType[] };

export type LinearSignature = {
    tag: 'fn';
    args: LinearType[];
    result: LinearType;
    /** A call discharges the obligation to put the lens back. */
    putBack?: true;
};

type ConstructorIdentity =
    | { constructorId?: string; outcome?: undefined }
    | { constructorId?: undefined; outcome: 'ok' | 'raised' };

export type LinearDeclaration = { id: string; name: string; signature: LinearSignature };
export type LinearConstructor = LinearDeclaration;

/**
 * `id` is the identity, unique within one top-level function or unit entry, lambdas
 * included. `hint` is what the printer names it after. A `must` variable cannot be dropped.
 * Only the binding occurrence's `must` counts.
 */
export type Var = { id: string; hint: string; must?: true; type?: LinearType; origin?: string };
/** An `Int` is a `bigint` and a `Float` a `number`. Unit is the empty tuple, not a literal. */
export type Literal = bigint | number | boolean | string | CharValue | WordValue;
export type Block = { statements: Statement[]; result: Var };
export type Statement = { origin?: string } &
    /** Traps if the pattern does not match. */
    ({ op: 'let'; pattern: Pattern; value: Expr } | { op: 'drop'; value: Var });
export type Arm = { pattern: Pattern; body: Block };
export type Expr = { type?: LinearType } & (
    | { op: 'constant'; value: Literal }
    /** Never returns; its binding is only the enclosing block's nominal result. */
    | { op: 'trap'; diagnostic: TrapDiagnostic }
    /** A variable as it is, which is what a pattern takes apart: `let (a, b) = p`. */
    | { op: 'use'; value: Var }
    | { op: 'string'; head: string; parts: { value: Var; tail: string }[] }
    | { op: 'tuple'; items: Var[] }
    /**
     * With `rest`, a record holding every field of that one besides these. It traps if `rest`
     * already has one of them, whose value would be lost.
     */
    | { op: 'record'; fields: { name: string; value: Var }[]; rest?: Var }
    | ({
          op: 'construct';
          name: string;
          items: Var[];
          reporting?: { opaque: string };
      } & ConstructorIdentity)
    /** A definition or a native, which may be used as often as needed. */
    | { op: 'global'; name: string; definition?: string }
    /** Moves its free variables in. */
    | { op: 'lambda'; params: Var[]; body: Block; putBack?: true }
    /** Consumes the callee and the arguments. */
    | { op: 'call'; callee: Var; args: Var[] }
    | { op: 'match'; value: Var; arms: Arm[] }
    /**
     * `(seen, value)`: the value as it is, and again for something that only reads it. Nothing
     * writes the value while `seen` is used, and nothing of `seen` is kept, so it need not be a copy.
     */
    | { op: 'view'; value: Var }
    /**
     * Runs `body` until it gives `false`. `params` hold `initial` in the first pass and what a pass
     * gave in the next. The body names nothing else from outside, since that would be used twice.
     *
     * A pass gives `again` and the next `params`, and the loop gives the last ones, both as a
     * function gives several values. With `throws`, each is an outcome. What a pass gives as `Raised`
     * leaves the loop as it is.
     */
    | {
          op: 'loop';
          initial: Var[];
          params: Var[];
          body: Block;
          throws?: true;
          /**
           * A pass for each element of `list`, which it gets as `element`. A pass gives its element
           * back, after `again` or the error, and the loop gives the list of them ahead of the last
           * `params`, or after the error. With `reads`, neither is given back.
           */
          each?: { list: Var; element: Var; reads?: true };
      }
);
export type Pattern =
    | { kind: 'bind'; var: Var }
    | { kind: 'literal'; value: Literal }
    | { kind: 'tuple'; items: Pattern[] }
    /** Without `rest`, it matches only a record with exactly these fields. */
    | { kind: 'record'; fields: { name: string; pattern: Pattern }[]; rest?: Pattern }
    | ({ kind: 'construct'; name: string; items: Pattern[] } & ConstructorIdentity);

export type LinearFunction = {
    name: string;
    definition?: string;
    origin?: string;
    signature?: LinearSignature;
    generics?: Pick<IRUnit['signature'], 'quantified' | 'bounds'>;
    params: Var[];
    body: Block;
};
/**
 * The entry block of one unit. With a `name`, its result is the value of that global;
 * the unit without one is the program's entry.
 */
export type LinearUnit = { name?: string; entry: Block };
export type LinearProgram = {
    functions: LinearFunction[];
    units: LinearUnit[];
    constructors?: LinearConstructor[];
    natives?: LinearDeclaration[];
    nominalTypes?: IRNominalType[];
    origins?: IRUnit['origins'];
};

/** The variables a pattern binds, left to right. */
export function patternVars(pattern: Pattern): Var[] {
    switch (pattern.kind) {
        case 'bind':
            return [pattern.var];
        case 'literal':
            return [];
        case 'tuple':
        case 'construct':
            return pattern.items.flatMap(patternVars);
        case 'record':
            return [
                ...pattern.fields.flatMap((f) => patternVars(f.pattern)),
                ...(pattern.rest ? patternVars(pattern.rest) : []),
            ];
    }
}

/** The variables an expression names itself, not counting those in blocks it holds. */
export function operands(expr: Expr): Var[] {
    switch (expr.op) {
        case 'constant':
        case 'global':
        case 'trap':
        case 'lambda':
            return [];
        case 'string':
            return expr.parts.map((p) => p.value);
        case 'tuple':
        case 'construct':
            return expr.items;
        case 'record':
            return [...expr.fields.map((f) => f.value), ...(expr.rest ? [expr.rest] : [])];
        case 'call':
            return [expr.callee, ...expr.args];
        case 'use':
        case 'match':
        case 'view':
            return [expr.value];
        case 'loop':
            return [...(expr.each ? [expr.each.list] : []), ...expr.initial];
    }
}

/** The blocks in an expression, each with what is bound for it alone. */
export function innerBlocks(expr: Expr): { own: Var[]; body: Block }[] {
    switch (expr.op) {
        case 'lambda':
            return [{ own: expr.params, body: expr.body }];
        case 'loop':
            return [{ own: loopParams(expr), body: expr.body }];
        case 'match':
            return expr.arms.map((arm) => ({ own: patternVars(arm.pattern), body: arm.body }));
        default:
            return [];
    }
}

/** What each pass of a loop is given: the element, and then the parameters. */
export const loopParams = (loop: Expr & { op: 'loop' }): Var[] => [
    ...(loop.each ? [loop.each.element] : []),
    ...loop.params,
];

/** Calls `use` for every place a variable is named other than where it is bound. */
export function forEachUse(block: Block, use: (v: Var) => void): void {
    for (const s of block.statements)
        if (s.op === 'drop') use(s.value);
        else {
            operands(s.value).forEach(use);
            innerBlocks(s.value).forEach(({ body }) => forEachUse(body, use));
        }
    use(block.result);
}

/** The variables bound anywhere inside a block. */
export function boundVars(block: Block): Var[] {
    return block.statements.flatMap((s) => {
        if (s.op === 'drop') return [];
        const nested = innerBlocks(s.value).flatMap(({ own, body }) => [
            ...own,
            ...boundVars(body),
        ]);
        return [...patternVars(s.pattern), ...nested];
    });
}

/** What a lambda moves in: the variables its body names and does not bind, each listed once. */
export function freeVars(lambda: Expr & { op: 'lambda' }): Var[] {
    const inside = new Set([...lambda.params, ...boundVars(lambda.body)].map((v) => v.id));
    const free = new Map<string, Var>();
    forEachUse(lambda.body, (v) => {
        if (!inside.has(v.id)) free.set(v.id, v);
    });
    return [...free.values()];
}
