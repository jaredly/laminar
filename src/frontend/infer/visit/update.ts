import type { Id, Linear, RecordItem } from '../../ast.ts';
import { UNWRAP, type Step } from '../../elaborated.ts';
import { pathKey } from '../../../keys.ts';
import { OWNED, plain, printType, tuple, type RecordTy, type Ty } from '../../types.ts';
import type { Env, SpreadValue } from '../context.ts';
import { wholeFlag } from '../context.ts';
import type { InferVisitContext } from './context.ts';
import type { Copy } from '../copies.ts';

/** `r` or `r.a.b` naming storage, as opposed to an expression that makes a new value. */
function isPlace(n: Linear, env: Env): boolean {
    if (n.type === 'field') return isPlace(n.target, env);
    if (n.type !== 'id') return false;
    const b = env.get(n.text);
    return !!b && !b.scheme;
}
/**
 * Move a record out of a spread place. Fields may already be empty; the caller requires an
 * operation to remove or replace each of those.
 */
function takeSpread(ctx: InferVisitContext, n: Linear, env: Env): SpreadValue {
    let b = n.type === 'field' ? ctx.fieldPlace(n, env) : ctx.lookup(env, (n as Id).text, n.loc);
    ctx.ownership.accessible(b, n.loc);
    // What is spread is a record, so an earlier read of all of it moved it.
    if (ctx.ownership.pendingAt(b))
        ctx.error('use-after-move', n.loc, 'Value has already been consumed');
    ctx.nominal.requireRepresentation(ctx.ownership.get(b, n.loc), n.loc);
    // A nominal type spreads the record it wraps, which is all that moves: the place keeps the
    // wrapper, with nothing in it.
    if (ctx.ownership.isWrappedRecord(ctx.solver.shape(ctx.ownership.get(b, n.loc)))) {
        if (wholeFlag(b)) ctx.requireFlag(wholeFlag(b), n.loc, 'move it out');
        b = { ...b, id: undefined, path: [...b.path, UNWRAP] };
        ctx.ownership.declare(b, '$spread', n, 'projection');
    }
    const within = (path: Step[]) =>
        path.length > b.path.length && b.path.every((step, i) => path[i] === step);
    if (b.root.empty.some((path) => !within(path) && ctx.ownership.overlaps(path, b.path)))
        ctx.error('use-after-move', n.loc, 'Value has already been consumed');
    if (wholeFlag(b)) ctx.requireFlag(wholeFlag(b), n.loc, 'move it out');
    const current = ctx.ownership.get(b, n.loc);
    const holes = b.root.empty.filter(within);
    // Parts a read may have emptied: the operations replace them, or they were copied.
    const read = ctx.ownership.pendingWithin(b);
    // Restore the moved parts' types, outermost first, to see what the record held.
    let original = current;
    for (const { path, copy } of read)
        original = ctx.ownership.replaceAt(original, path.slice(b.path.length), copy.type, n.loc);
    for (const path of [...holes].sort((x, y) => x.length - y.length))
        original = ctx.ownership.replaceAt(
            original,
            path.slice(b.path.length),
            b.root.vacated?.get(pathKey(path))?.type ?? tuple(),
            n.loc,
        );
    ctx.use(n, b, 'value');
    ctx.record(n, plain(current, OWNED));
    ctx.ownership.modes.set(n, OWNED);
    ctx.ownership.vacate(b, current, n.loc);
    return {
        current,
        // Nothing is missing from it, so no wrapper in it is open.
        original: ctx.ownership.closeWrappers(original, [], n.loc),
        holes: new Set(holes.map((path) => path[b.path.length] as string)),
        read: read.map(({ path, copy }) => ({ name: path[b.path.length] as string, copy })),
    };
}
/**
 * `{...a, x: e, y = e, -z, -w = e}`: the items apply left to right to an empty record.
 * Operands run first, then the spreads that are places are taken, so an operand can move
 * a field out of a record that is about to be spread, if an operation replaces it.
 */
export function update(ctx: InferVisitContext, n: Linear & { type: 'update' }, env: Env): Ty {
    if (!n.items.some((i) => i.kind === 'spread'))
        ctx.error(
            'record-literal-op',
            n.loc,
            'A record without a spread can only add fields, written `name: value`',
        );
    const values = new Map<RecordItem, SpreadValue>(),
        operands = new Map<RecordItem, Ty>();
    const held = ctx.ownership.temporaries.length;
    for (const item of n.items) {
        if (item.kind === 'field') {
            if (item.value)
                operands.set(item, ctx.ownership.hold(item.value, ctx.linear(item.value, env)));
        } else if (!isPlace(item.value, env)) {
            let type = ctx.ownership.hold(item.value, ctx.linear(item.value, env));
            const made = ctx.solver.shape(type);
            ctx.nominal.requireRepresentation(made, item.loc);
            if (ctx.ownership.isWrappedRecord(made))
                type = ctx.ownership.unwrap(made, item.loc).held;
            values.set(item, { current: type, original: type, holes: new Set(), read: [] });
        }
    }
    ctx.ownership.temporaries.length = held;
    for (const item of n.items)
        if (item.kind === 'spread' && !values.has(item))
            values.set(item, takeSpread(ctx, item.value, env));
    const spreads = [...values.keys()];
    const unknown = spreads.filter((item) => {
        const t = ctx.solver.prune(values.get(item)!.original);
        return t.tag === 'meta' || t.tag === 'rigid' || (t.tag === 'record' && !!t.rest);
    });
    if (spreads.length > 1 && unknown.length > 1)
        ctx.error(
            'unknown-spread',
            unknown[1]!.loc,
            'Records can be merged only when at most one of them has unknown fields at this point',
        );
    type Field = { type: Ty; current: Ty; hole: boolean; read?: Copy[] };
    const fields = new Map<string, Field>();
    let rest: Ty | undefined;
    const add = (name: string, field: Field, loc: number) => {
        if (fields.has(name)) ctx.error('duplicate-field', loc, `Duplicate record field ${name}`);
        if (rest) ctx.solver.requireLacks(rest, name, loc);
        fields.set(name, field);
    };
    /** Move fields that unification has revealed out of the remainder. */
    const settle = () => {
        const t = rest && ctx.solver.prune(rest);
        if (t?.tag !== 'record') return;
        for (const f of t.fields)
            fields.set(f.name, { type: f.type, current: f.type, hole: false });
        rest = t.rest;
    };
    const require = (name: string, loc: number): Field => {
        settle();
        if (!fields.has(name)) {
            const tail = rest && ctx.solver.prune(rest);
            if (tail?.tag !== 'meta')
                ctx.error(
                    'unknown-field',
                    loc,
                    `Record has no field ${name}${ctx.meant(name, fields.keys())}`,
                );
            ctx.requireField(tail!, name, loc);
            settle();
        }
        return fields.get(name)!;
    };
    const drop = (field: Field, loc: number) =>
        ctx.dropped(
            field.current,
            loc,
            'This operation drops the old field value, so it cannot be linear',
        );
    for (const item of n.items) {
        settle();
        if (item.kind === 'spread') {
            const value = values.get(item)!;
            const t = ctx.solver.prune(value.original);
            if (t.tag === 'record') {
                const current = ctx.solver.prune(value.current) as RecordTy;
                for (const f of t.fields)
                    add(
                        f.name,
                        {
                            type: f.type,
                            current: current.fields.find((g) => g.name === f.name)!.type,
                            hole: value.holes.has(f.name),
                            read: value.read.filter((r) => r.name === f.name).map((r) => r.copy),
                        },
                        item.loc,
                    );
            }
            const tail = t.tag === 'record' ? t.rest : t;
            if (tail) {
                // Only one spread has unknown fields, so there is no remainder yet.
                const row = ctx.solver.prune(tail);
                if (row.tag !== 'meta' && row.tag !== 'rigid')
                    ctx.error(
                        'type-mismatch',
                        item.loc,
                        `Only a record can be spread, found ${printType(ctx.solver.resolve(row))}`,
                    );
                ctx.solver.markRow(row as Ty & { tag: 'meta' | 'rigid' });
                for (const name of fields.keys()) ctx.solver.requireLacks(row, name, item.loc);
                rest = row;
            }
            continue;
        }
        const type = operands.get(item)!;
        if (item.op === 'extend') {
            add(item.name, { type, current: type, hole: false }, item.loc);
            continue;
        }
        const old = require(item.name, item.loc);
        if (item.op === 'update')
            ctx.expect(old.type, type, item.loc, () => ({
                subject: `the new value of field \`${item.name}\``,
                expected: 0,
            }));
        drop(old, item.loc);
        if (item.op === 'remove') fields.delete(item.name);
        else fields.set(item.name, { type, current: type, hole: false });
    }
    settle();
    for (const [name, field] of fields) {
        const moved = (): never =>
            ctx.error(
                'use-after-move',
                n.loc,
                `Field ${name} was moved out, so the spread must remove or replace it`,
            );
        if (field.hole) moved();
        for (const copy of field.read ?? []) ctx.ownership.requireCopy(copy, moved);
    }
    return ctx.solver.row(
        [...fields].map(([name, f]) => ({ name, type: f.type })),
        rest,
        n.loc,
    );
}
