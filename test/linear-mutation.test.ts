/**
 * Mutation tests of the linear verifier on IR lowered from the corpus: each way of damaging
 * a verified program must be rejected. Damage to put-back functions (a lost call, a dropped
 * `must` variable) joins these once the lowering makes them.
 */
import { describe, expect, it } from 'bun:test';
import { compileLinear } from '../src/compiler.ts';
import {
    boundVars,
    forEachUse,
    operands,
    patternVars,
    type Block,
    type Expr,
    type LinearProgram,
    type Statement,
    type Var,
} from '../src/linear-ir/linear-ir.ts';
import { verifyLinearProgram } from '../src/linear-ir/verify-linear.ts';
import { corpus } from './backend/accepted-corpus.ts';
import { linearRejection } from './backend/backends.ts';
import { checkedEntry } from './backend/checked-entry.ts';
import {
    nominalUnionSamples,
    recordFieldSamples,
    wrapperSamples,
} from './backend/nominal-union-samples.ts';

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

/** One change to the block it was found in, made on a copy of the program. */
type Mutation = (block: Block) => void;
/** The places in a block where one kind of damage can be done. */
type Sites = (block: Block) => Mutation[];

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

const lowered = [...corpus, ...nominalUnionSamples, ...wrapperSamples, ...recordFieldSamples]
    .filter((c) => linearRejection(c.source) === undefined)
    .map((c) => ({ name: c.name, program: compileLinear(checkedEntry(c.source)) }));

describe('mutated linear IR', () => {
    for (const [kind, sites] of Object.entries(kinds))
        it(`rejects ${kind}`, () => {
            let tried = 0;
            const accepted: string[] = [];
            for (const { name, program } of lowered)
                blocks(program).forEach((block, n) => {
                    for (const mutate of sites(block)) {
                        const copy = structuredClone(program);
                        mutate(blocks(copy)[n]!);
                        tried++;
                        try {
                            verifyLinearProgram(copy);
                            accepted.push(name);
                        } catch (error) {
                            expect((error as { code?: string }).code).toBe('invalid-linear-ir');
                        }
                    }
                });
            expect(tried).toBeGreaterThan(10);
            expect(accepted).toEqual([]);
        }, 60_000);
});
