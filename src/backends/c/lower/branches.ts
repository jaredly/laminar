import { alwaysAgain, loopStorage } from '@/src/backend/imperative/loop-storage.ts';
import { forgetGone } from '@/src/backend/lens-joins.ts';
import type { ConcreteBlock, ConcreteEach } from '@/src/concrete-ir/concrete-ir.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Cell, Data, Leaf } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { leave } from './errors.ts';
import { joinPaths, type Path } from './joins.ts';
import { unsupported } from './layouts.ts';
import { tableFields } from './maps.ts';
import { settle, through } from './projections.ts';
import {
    cell,
    declare,
    fresh,
    nothing,
    value,
    type FunctionState,
    type Handler,
    type Lens,
    type LowerBlock,
    type Lowered,
    type Of,
} from './state.ts';
import { read, sumWriteBack } from './storage.ts';

export function lowerThrow(f: FunctionState, i: Of<'throw'>, body: Statement[]): void {
    const { low } = f;
    const from = f.outputLayouts.get(i.value)!;
    if (low.layouts.layout(from).kind === 'unit') {
        // There are no values of an empty union, so this never runs.
        body.push('abort();');
    } else {
        // Taken before anything on the way out can write its storage.
        const thrown = fresh(f);
        cell(f, thrown, low.names.type(from), value(f, i.value), body);
        leave(f, thrown, from, i.unwind, body, undefined, !!i.uncaught, i.origin);
    }
    f.values.set(i.out.id, () => low.code.zero(i.out.layout));
}

export function lowerScope(
    f: FunctionState,
    i: Of<'scope'>,
    body: Statement[],
    lowerBlock: LowerBlock,
): Lowered | undefined {
    const result = lowerBlock(f, i.body, body);
    const lens = f.lenses.get(i.body.result);
    if (!lens) return { expr: result };
    f.lenses.set(i.out.id, lens);
    return undefined;
}

export function lowerLoop(
    f: FunctionState,
    i: Of<'loop'>,
    body: Statement[],
    lowerBlock: LowerBlock,
): void {
    const { low, locals, storage, lensMaps } = f;
    const { cc } = low.code;
    const entering = lensMaps.snapshot();
    const pass: Statement[] = [];
    const next =
        i.each && (i.each.kind === 'list' ? listWalk(f, i.each, body) : tableWalk(f, i.each, body));
    const finish = loopStorage(storage, low.layouts.layout, (data, layout) => ({
        expression: declare(f, layout, read(low, data, layout), body, fresh(f), { pure: true }),
        layout,
    }));
    const advance = next?.(pass);
    const again = lowerBlock(f, i.body, pass);
    if (i.body.diverges) finish();
    else {
        const forever = alwaysAgain(i.body);
        const condition = forever ? '1' : declare(f, i.body.layout, again, pass);
        const writes: Statement[] = [];
        // The next values are all taken before any home is set, as for a parallel assignment.
        finish((home, data) => {
            const value = declare(f, home.layout, read(low, data, home.layout), pass);
            if (home.address) writes.push(cc`${through(low, home)} = ${value};`);
            else if (home.scattered) {
                const { lens, layout } = home.scattered;
                sumWriteBack(low, lens, layout, value, writes);
            } else writes.push(locals.assign(String(home.expression), value));
        });
        pass.push(writes);
        if (!forever)
            pass.push({ kind: 'if', arms: [{ condition: cc`!${condition}`, body: ['break;'] }] });
        if (advance) pass.push(advance);
    }
    lensMaps.restore(entering);
    body.push({ head: 'for (;;)', body: pass });
    f.values.set(i.out.id, () => low.code.zero(i.out.layout));
}

/**
 * A pointer walk along the list that `list` is a lens on. The answer starts a pass: it leaves the
 * loop after the last element, lends the next one where it is, and gives what moves on from it.
 */
function listWalk(
    f: FunctionState,
    { list, element }: ConcreteEach & { kind: 'list' },
    body: Statement[],
): (pass: Statement[]) => Statement {
    const { low, storage } = f;
    const { endpoint, layout, tagOf, variant } = low.layouts;
    const { tagValue, type } = low.names;
    const { cc, dot, field, star, variantField } = low.code;
    const lens = f.lenses.get(list)!;
    const id = endpoint(f.outputLayouts.get(list)!, 'read');
    const more = tagOf(id, 'cons');
    const held = variant(id, more);
    const item = layout(held.layout).fields[0]!;
    if (!held.boxed || item.kind !== 'value') return unsupported('A list without boxes');
    const rest = cell(f, fresh(f), type(id), read(low, storage.get(lens.view), id), body);
    lens.finish(body);
    return (pass) => {
        pass.push({
            kind: 'if',
            arms: [
                { condition: cc`${dot(rest, 'tag')} != ${tagValue(id, more)}`, body: ['break;'] },
            ],
        });
        const box = cell(f, fresh(f), `${type(held.layout)} *`, variantField(rest, id, more), pass);
        lend(f, element.id, field(star(box), 0), item.layout);
        return cc`${rest} = ${field(star(box), 1)};`;
    };
}

/** Make the lens `id` be on `place`, of layout `held`, which is in storage that the source owns. */
function lend(f: FunctionState, id: string, place: Expr, held: string): void {
    const { storage } = f;
    const lent: Leaf = {
        expression: place,
        layout: held,
        address: f.low.code.cc`&${place}`,
        lvalue: place,
        heap: true,
    };
    const view = storage.own(lent);
    const readOnly = f.reading.lenses.has(id);
    // A write reaches the element where it happens.
    if (!readOnly && !Array.isArray(view)) f.inPlaceCells.add(view.cell);
    f.lenses.set(id, {
        view,
        readOnly,
        finish: (output) => {
            if (!readOnly) storage.put(view, settle(f, lent, storage.get(view), output));
        },
    });
}

/**
 * A walk over the occupied slots of the table that `table` is a lens on, as `listWalk`. The slot
 * array is found once: the loop's loan lets nothing grow, shrink or replace it. A move loop, whose
 * table is its own, and so holds the only reference to its slots, moves out of each slot in turn.
 */
function tableWalk(
    f: FunctionState,
    { table, key, value: held, take }: ConcreteEach & { kind: 'table' },
    body: Statement[],
): (pass: Statement[]) => Statement {
    const { low, storage } = f;
    const { endpoint } = low.layouts;
    const { type } = low.names;
    const { cc, dot } = low.code;
    const lens = f.lenses.get(table)!;
    const id = endpoint(f.outputLayouts.get(table)!, 'read');
    const [keyLayout, valueLayout] = tableFields(low, id);
    const whole = () => read(low, storage.get(lens.view), id);
    const slots = cell(f, fresh(f), `struct ${type(id)}_slot *`, dot(whole(), 'slots'), body);
    const capacity = cell(f, fresh(f), 'size_t', dot(whole(), 'capacity'), body);
    const at = cell(f, fresh(f), 'size_t', '0', body);
    lens.finish(body);
    const slot = cc`${slots}[${at}]`;
    const parts = [
        [key, 'key', keyLayout],
        [held, 'value', valueLayout],
    ] as const;
    return (pass) => {
        pass.push(
            {
                head: cc`while (${at} < ${capacity} && !${slot}.occupied)`,
                body: [cc`${at}++;`],
            },
            { kind: 'if', arms: [{ condition: cc`${at} == ${capacity}`, body: ['break;'] }] },
        );
        for (const [given, member, layout] of parts) {
            if (!given) continue;
            const place = cc`${slot}.${member}`;
            if (!take) lend(f, given.id, place, layout!);
            else {
                if (given.layout !== layout) unsupported('A table that holds another layout');
                f.values.set(given.id, declare(f, layout!, place, pass, fresh(f), { pure: true }));
            }
        }
        if (take) {
            // The slot is empty from here, and what drops the table passes over it.
            pass.push(cc`${slot}.occupied = false;`);
            const before = storage.get(lens.view);
            const left = cell(f, fresh(f), type(id), whole(), pass);
            pass.push(cc`${left}.length--;`);
            storage.put(lens.view, settle(f, before, { expression: left, layout: id }, pass));
        }
        return cc`${at}++;`;
    };
}

/** A side of a `try`: what it does, then how it leaves. */
type Side = Path & { lenses: Map<string, Lens>[]; reaches: boolean };

export function lowerTry(
    f: FunctionState,
    i: Of<'try'>,
    body: Statement[],
    name: string,
    lowerBlock: LowerBlock,
): void {
    const { low, storage, lensMaps, handlers } = f;
    const { zero } = low.code;
    const { layout } = i.out,
        caught = i.caught.layout;
    const n = low.registry.nextRaised();
    const handler: Handler = {
        label: cText`catch${n}`,
        error: fresh(f),
        layout: caught,
        forwarding: i.forwarding,
        edges: [],
    };
    /** Declared here, so both sides of the join can assign them. */
    const declarations: Statement[] = [];
    body.push(declarations);
    cell(f, handler.error, low.names.type(caught), zero(caught), declarations);
    declare(f, layout, zero(layout), declarations, name);
    const before = storage.snapshot(),
        entering = lensMaps.snapshot();
    const side = (lowered: ConcreteBlock): Side => {
        const nested: Statement[] = [];
        const result = lowerBlock(f, lowered, nested);
        if (!lowered.diverges) nested.push(f.locals.assign(name, result));
        return {
            nested,
            state: storage.snapshot(),
            lenses: lensMaps.snapshot(),
            reaches: !lowered.diverges,
        };
    };
    handlers.push(handler);
    const succeeded = side(i.body);
    handlers.pop();
    storage.reset(before);
    // Without a way into the handler, nothing runs it.
    let handled: Side | undefined;
    if (handler.edges.length) {
        enterHandler(f, handler, before, entering, declarations);
        f.values.set(i.caught.id, handler.error);
        handled = side(i.handler);
    }
    const reaching = [succeeded, handled].filter((v): v is Side => !!v?.reaches);
    forgetGone(storage, () => nothing(low), reaching, entering);
    storage.reset(before);
    lensMaps.restore(entering);
    if (reaching.length) {
        joinPaths(f, reaching, before, declarations, 'scoped');
        lensMaps.restore(reaching[0]!.lenses);
    }
    emitTry(handler.label, cText`caught${n}`, succeeded, handled, body);
    f.values.set(i.out.id, name);
}

/** The handler starts from whatever its ways in leave. */
function enterHandler(
    f: FunctionState,
    { edges }: Handler,
    before: Map<Cell, Data>,
    entering: Map<string, Lens>[],
    declarations: Statement[],
): void {
    const { storage, lensMaps } = f;
    forgetGone(storage, () => nothing(f.low), edges, entering);
    storage.reset(before);
    joinPaths(f, edges, before, declarations, 'scoped');
    lensMaps.restore(edges[0]!.lenses);
    for (const map of lensMaps.maps)
        for (const key of [...map.keys()])
            if (!entering.some((was) => was.has(key))) map.delete(key);
}

/** The braces keep a jump from landing where a local of the other side is in scope. */
function emitTry(
    label: string,
    done: string,
    succeeded: Side,
    handled: Side | undefined,
    body: Statement[],
): void {
    const skips = handled && succeeded.reaches;
    body.push({
        head: '',
        body: [succeeded.nested, ...(skips ? [cText`goto ${done};`] : [])],
    });
    if (handled) body.push(cText`${label}: ;`, { head: '', body: handled.nested });
    if (skips) body.push(cText`${done}: ;`);
}
