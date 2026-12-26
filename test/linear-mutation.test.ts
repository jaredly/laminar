/**
 * Mutation tests of the linear verifier on IR lowered from the corpus, from programs over
 * owned lenses and from programs that throw: each way of damaging a verified program must be
 * rejected. That includes losing a put-back: a call of a `back` or of a closure that holds
 * one deleted, any `must` variable dropped, or the mark taken off such a closure. The way
 * out of a throw is held to the same, and is damaged on its own too.
 */
import { describe, expect, it } from 'bun:test';
import { compileLinear } from './backend/checked-source.ts';
import {
    boundVars,
    forEachUse,
    freeVars,
    operands,
    patternVars,
    type Block,
    type Expr,
    type LinearProgram,
    type Pattern,
    type Statement,
    type Var,
} from '../src/linear-ir/linear-ir.ts';
import { verifyLinearProgram } from '../src/linear-ir/verify-linear.ts';
import { corpus } from './backend/accepted-corpus.ts';
import { linearRejection } from './backend/backends.ts';
import { internalOutputBindings } from './backend/internal-output.ts';
import { checkedEntry } from './backend/checked-entry.ts';
import {
    nominalUnionSamples,
    recordFieldSamples,
    wrapperSamples,
} from './backend/nominal-union-samples.ts';
import {
    linearOwnedLensProgram,
    linearOwnedLensSamples,
    lowerOwned,
} from './backend/linear-owned-lens-programs.ts';
import { linearThrowsProgram } from './backend/linear-throws-random.ts';
import { lowerDual, throwingHeader, throwingPrograms } from './backend/linear-throws-samples.ts';
import { throwsProgram } from './backend/throws-programs.ts';
import { throwsSamples } from './backend/throws-samples.ts';

/** Every block of a program: bodies, entries, arms and lambdas. */
function blocks(program: LinearProgram): Block[] {
    const within = (block: Block): Block[] => [
        block,
        ...block.statements.flatMap((s) => {
            if (s.op !== 'let') return [];
            if (s.value.op === 'lambda') return within(s.value.body);
            return s.value.op === 'match' ? s.value.arms.flatMap((a) => within(a.body)) : [];
        }),
    ];
    return [
        ...program.functions.flatMap((f) => within(f.body)),
        ...program.units.flatMap((u) => within(u.entry)),
    ];
}

/** For each block of `blocks(program)`, whether only a path that has thrown reaches it. */
function onTheWayOut(program: LinearProgram): boolean[] {
    const within = (block: Block, thrown: boolean): boolean[] => [
        thrown,
        ...block.statements.flatMap((s) => {
            if (s.op !== 'let') return [];
            if (s.value.op === 'lambda') return within(s.value.body, false);
            if (s.value.op !== 'match') return [];
            return s.value.arms.flatMap((a) =>
                within(
                    a.body,
                    thrown || (a.pattern.kind === 'construct' && a.pattern.name === 'Raised'),
                ),
            );
        }),
    ];
    return [
        ...program.functions.flatMap((f) => within(f.body, false)),
        ...program.units.flatMap((u) => within(u.entry, false)),
    ];
}

/** One change to the block it was found in, made on a copy of the program. */
type Mutation = (block: Block) => void;
/**
 * The places in a block where one kind of damage can be done. `must` holds the ids of the
 * must variables of the block's function or unit.
 */
type Sites = (block: Block, must: ReadonlySet<string>) => Mutation[];

/** For each block of `blocks(program)`, the must variables of its function or unit. */
function mustVars(program: LinearProgram): ReadonlySet<string>[] {
    const scopes = [...program.functions.map((f) => f.body), ...program.units.map((u) => u.entry)];
    return scopes.flatMap((body) => {
        const must = new Set(boundVars(body).flatMap((v) => (v.must ? [v.id] : [])));
        return blocks({ functions: [], units: [{ entry: body }] }).map(() => must);
    });
}

/** A unit bound to `v`, to stand where something else gave a value. */
const unit = (v: Var): Statement => ({
    op: 'let',
    pattern: { kind: 'bind', var: v },
    value: { op: 'tuple', items: [] },
});

/** The calls in a block of a variable that must be used: the calls that put a lens back. */
const putBacks = (block: Block, must: ReadonlySet<string>) =>
    block.statements.flatMap((s, at) =>
        s.op === 'let' && s.value.op === 'call' && must.has(s.value.callee.id)
            ? [{ at, statement: s, call: s.value }]
            : [],
    );

const duplicate = (v: Var): Statement[] => {
    const copy: Var = { id: `copy of ${v.id}`, hint: 'copy' };
    return [
        { op: 'let', pattern: { kind: 'bind', var: copy }, value: { op: 'use', value: v } },
        { op: 'drop', value: copy },
    ];
};

/** A copy of part of a block in which the variable `from` is called `to`. */
function renamed<T>(node: T, from: string, to: string): T {
    if (Array.isArray(node)) return node.map((n) => renamed(n, from, to)) as T;
    if (!node || typeof node !== 'object') return node;
    const entries = Object.entries(node).map(([k, v]) => [
        k,
        k === 'id' && v === from ? to : renamed(v, from, to),
    ]);
    return Object.fromEntries(entries) as T;
}

const kinds: Record<string, Sites> = {
    'a use duplicated': (block) =>
        block.statements.flatMap((s, at) =>
            (s.op === 'drop' ? [s.value] : operands(s.value)).map(
                (v): Mutation =>
                    (b) =>
                        b.statements.splice(at, 0, ...duplicate(v)),
            ),
        ),
    'a drop deleted': (block) =>
        block.statements.flatMap((s, at): Mutation[] =>
            s.op === 'drop' ? [(b) => b.statements.splice(at, 1)] : [],
        ),
    // What a value was taken apart into must all go into the one that is built again.
    'a part left out of a value': (block) =>
        block.statements.flatMap((s, at): Mutation[] => {
            if (s.op !== 'let') return [];
            const built = (b: Block) => (b.statements[at] as Statement & { op: 'let' }).value;
            switch (s.value.op) {
                case 'tuple':
                case 'construct':
                    return s.value.items.map((_, n) => (b) => {
                        (built(b) as Expr & { op: 'tuple' }).items.splice(n, 1);
                    });
                case 'record': {
                    const dropped: Mutation[] = s.value.fields.map((_, n) => (b) => {
                        (built(b) as Expr & { op: 'record' }).fields.splice(n, 1);
                    });
                    return s.value.rest
                        ? [...dropped, (b) => delete (built(b) as Expr & { op: 'record' }).rest]
                        : dropped;
                }
                case 'string':
                    return s.value.parts.map((_, n) => (b) => {
                        (built(b) as Expr & { op: 'string' }).parts.splice(n, 1);
                    });
                default:
                    return [];
            }
        }),
    'a record field named twice': (block) =>
        block.statements.flatMap((s, at): Mutation[] => {
            if (s.op !== 'let' || s.value.op !== 'record' || s.value.fields.length < 2) return [];
            return [
                (b) => {
                    const { value } = b.statements[at] as Statement & { op: 'let' };
                    const { fields } = value as Expr & { op: 'record' };
                    fields[1]!.name = fields[0]!.name;
                },
            ];
        }),
    // What a lambda moves in is gone from around it.
    'a capture used again after its lambda': (block) =>
        block.statements.flatMap((s, at): Mutation[] =>
            s.op === 'let' && s.value.op === 'lambda'
                ? freeVars(s.value).map((v) => (b) => {
                      b.statements.splice(at + 1, 0, ...duplicate(v));
                  })
                : [],
        ),
    // The body uses a unit of its own, so the lambda no longer moves the variable in.
    'a capture left behind by its lambda': (block) =>
        block.statements.flatMap((s, at): Mutation[] =>
            s.op === 'let' && s.value.op === 'lambda'
                ? freeVars(s.value).map((v) => (b) => {
                      const statement = b.statements[at] as Statement & { op: 'let' };
                      const lambda = statement.value as Expr & { op: 'lambda' };
                      const stand: Var = { id: `instead of ${v.id}`, hint: 'instead' };
                      lambda.body = renamed(lambda.body, v.id, stand.id);
                      lambda.body.statements.unshift(unit(stand));
                  })
                : [],
        ),
    // The first arm consumes a unit of its own in place of a variable from outside, which
    // leaves that variable to the other arms alone.
    'two arms unbalanced': (block) =>
        block.statements.flatMap((s, at): Mutation[] => {
            if (s.op !== 'let' || s.value.op !== 'match' || s.value.arms.length < 2) return [];
            const { pattern, body } = s.value.arms[0]!;
            const inside = new Set([...patternVars(pattern), ...boundVars(body)].map((v) => v.id));
            const outer = new Map<string, Var>();
            forEachUse(body, (v) => {
                if (!inside.has(v.id)) outer.set(v.id, v);
            });
            return [...outer.values()].map((v) => (b) => {
                const statement = b.statements[at] as Statement & { op: 'let' };
                if (statement.value.op !== 'match') return;
                const arm = statement.value.arms[0]!;
                const stand: Var = { id: `instead of ${v.id}`, hint: 'instead' };
                arm.body = renamed(arm.body, v.id, stand.id);
                arm.body.statements.unshift({
                    op: 'let',
                    pattern: { kind: 'bind', var: stand },
                    value: { op: 'tuple', items: [] },
                });
            });
        }),
};

const backKinds: Record<string, Sites> = {
    'a call of a put-back deleted': (block, must) =>
        putBacks(block, must).map(
            ({ at }): Mutation =>
                (b) =>
                    b.statements.splice(at, 1),
        ),
    // Everything else stays in order: what the call gave is made of units, and what it took
    // is dropped. Only the `must` mark of the put-back says that this loses anything.
    'a call of a put-back replaced by drops': (block, must) =>
        putBacks(block, must).map(({ at, statement, call }): Mutation => (b) => {
            b.statements.splice(
                at,
                1,
                { op: 'drop', value: call.callee },
                ...call.args.map((value): Statement => ({ op: 'drop', value })),
                ...patternVars(statement.pattern).map(unit),
            );
        }),
    // Wherever a must variable is used, whatever uses it is given a unit instead.
    'a must variable dropped': (block, must) =>
        [...block.statements, undefined].flatMap((s, at): Mutation[] => {
            const used = !s ? [block.result] : s.op === 'drop' ? [] : operands(s.value);
            return used
                .filter((v) => must.has(v.id))
                .map((v): Mutation => (b) => {
                    const stand: Var = { id: `instead of ${v.id}`, hint: 'instead' };
                    const next = b.statements[at];
                    if (next) b.statements[at] = renamedStatement(next, v.id, stand);
                    else b.result = stand;
                    b.statements.splice(at, 0, { op: 'drop', value: v }, unit(stand));
                });
        }),
};

/** A statement that names `to` wherever it named the variable `from` as an operand. */
function renamedStatement(statement: Statement, from: string, to: Var): Statement {
    if (statement.op === 'drop') return statement;
    const swap = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(swap);
        if (!value || typeof value !== 'object') return value;
        if ((value as Var).id === from) return to;
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swap(v)]));
    };
    return { ...statement, value: swap(statement.value) as Expr };
}

/** The variables a block gives back, directly or in tuples. */
function returned(block: Block): Set<string> {
    const found = new Set([block.result.id]);
    for (const s of [...block.statements].reverse())
        if (s.op === 'let' && s.pattern.kind === 'bind' && found.has(s.pattern.var.id))
            if (s.value.op === 'tuple') s.value.items.forEach((v) => found.add(v.id));
    return found;
}

/**
 * A lambda that holds a put-back and stays here has to be marked as one, or nothing would
 * say that it must be called. Only owned lenses make one.
 */
const unmarked: Sites = (block, must) =>
    block.statements.flatMap((s, at): Mutation[] =>
        s.op === 'let' &&
        s.value.op === 'lambda' &&
        s.pattern.kind === 'bind' &&
        s.pattern.var.must &&
        !returned(block).has(s.pattern.var.id) &&
        freeVars(s.value).some((v) => must.has(v.id))
            ? [
                  (b) => {
                      const statement = b.statements[at] as Statement & { op: 'let' };
                      const { var: made } = statement.pattern as Pattern & { kind: 'bind' };
                      // Its uses are the same variable, but only the binding's mark counts.
                      statement.pattern = { kind: 'bind', var: { id: made.id, hint: made.hint } };
                  },
              ]
            : [],
    );
backKinds['a closure that holds a put-back left unmarked'] = unmarked;

/** Damage that is also tried where only a path that has thrown goes. */
const unwinding: Record<string, Sites> = {
    'a drop deleted on the way out of a throw': kinds['a drop deleted']!,
    'a call of a put-back deleted on the way out of a throw':
        backKinds['a call of a put-back deleted']!,
    'a call of a put-back replaced by drops on the way out of a throw':
        backKinds['a call of a put-back replaced by drops']!,
    'a value left out of what a throw carries': kinds['a part left out of a value']!,
};

/** The damage that is well formed but for a must variable. */
const onlyMust = new Set([
    'a call of a put-back replaced by drops',
    'a call of a put-back replaced by drops on the way out of a throw',
    'a must variable dropped',
    'a closure that holds a put-back left unmarked',
]);

const owned = [
    ...linearOwnedLensSamples,
    ...Array.from({ length: 40 }, (_, seed) => ({
        name: `owned lenses, seed ${seed}`,
        source: linearOwnedLensProgram(seed),
    })),
];
const outputBindings = internalOutputBindings();

const lowered = [
    ...[...corpus, ...nominalUnionSamples, ...wrapperSamples, ...recordFieldSamples]
        .filter((c) => linearRejection(c.source) === undefined)
        .map((c) => ({
            name: c.name,
            program: compileLinear(checkedEntry(c.source), { serviceBindings: outputBindings }),
        })),
    ...owned.map((c) => ({ name: c.name, program: lowerOwned(c.source) })),
    ...Object.entries(throwingPrograms).map(([name, body]) => ({
        name,
        program: compileLinear(throwingHeader + body, {
            pure: true,
            serviceBindings: outputBindings,
        }),
    })),
    // The two that use dependencies are not lowered.
    ...throwsSamples
        .filter((c) => !c.name.includes('dependenc'))
        .map((c) => ({ name: c.name, program: lowerDual(checkedEntry(c.source)) })),
    ...Array.from({ length: 40 }, (_, seed) => ({
        name: `throws, seed ${seed}`,
        program: lowerDual(checkedEntry(throwsProgram(seed))),
    })),
    ...Array.from({ length: 40 }, (_, seed) => ({
        name: `throws through computed lenses, seed ${seed}`,
        program: compileLinear(linearThrowsProgram(seed), {
            pure: true,
            serviceBindings: outputBindings,
        }),
    })),
];

describe('mutated linear IR', () => {
    for (const [kind, sites] of Object.entries({ ...kinds, ...backKinds, ...unwinding }))
        it(`rejects ${kind}`, () => {
            let tried = 0;
            const accepted: string[] = [];
            for (const { name, program } of lowered) {
                const must = mustVars(program);
                const thrown = kind in unwinding ? onTheWayOut(program) : undefined;
                blocks(program).forEach((block, n) => {
                    if (thrown && !thrown[n]) return;
                    for (const mutate of sites(block, must[n]!)) {
                        const copy = structuredClone(program);
                        mutate(blocks(copy)[n]!);
                        tried++;
                        try {
                            verifyLinearProgram(copy);
                            accepted.push(name);
                        } catch (error) {
                            expect((error as { code?: string }).code).toBe('invalid-linear-ir');
                            // Nothing else is wrong with what only loses a put-back.
                            if (onlyMust.has(kind))
                                expect((error as Error).message).toMatch(/must be (used|bound)/);
                        }
                    }
                });
            }
            expect(tried).toBeGreaterThan(10);
            expect(accepted).toEqual([]);
            // The kind with the most sites takes about four minutes on a busy CI machine.
        }, 600_000);
});
