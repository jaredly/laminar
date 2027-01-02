import { alwaysAgain, loopStorage } from '@/src/backend/imperative/loop-storage.ts';
import { forgetGone } from '@/src/backend/lens-joins.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { ConcreteBlock, ConcreteEach } from '@/src/concrete-ir/concrete-ir.ts';
import { expression as code, type Cell, type Data, type Leaf } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { leave } from './errors.ts';
import { joinPaths, phi, type Path } from './joins.ts';
import { unsupported } from './layouts.ts';
import { tableFields } from './maps.ts';
import type { Operands } from './operands.ts';
import { settle, through } from './projections.ts';
import {
    declare,
    fresh,
    nothing,
    onDemand,
    type FunctionState,
    type Handler,
    type Lens,
    type LowerBlock,
    type Of,
} from './state.ts';
import { addressed, read, sumWriteBack } from './storage.ts';

export function lowerThrow(
    f: FunctionState,
    i: Of<'throw'>,
    body: Statement[],
    { value }: Operands,
): void {
    const { low, locals } = f;
    // Taken before anything on the way out can write where it came from.
    const from = f.outputLayouts.get(i.value)!,
        thrown = fresh(f);
    if (low.layouts.layout(from).kind === 'unit') {
        // There are no values of an empty union, so this never runs.
        body.push('panic("unreachable")');
    } else {
        body.push(locals.declaration(thrown, low.names.type(from), value(i.value)));
        locals.mutable(thrown);
        leave(f, thrown, from, i.unwind, body, undefined, !!i.uncaught, i.origin);
    }
    f.values.set(i.out.id, () => low.code.zero(i.out.layout));
}

export function lowerScope(
    f: FunctionState,
    i: Of<'scope'>,
    body: Statement[],
    lowerBlock: LowerBlock,
): void {
    const result = lowerBlock(f, i.body, body);
    const lens = f.lenses.get(i.body.result);
    if (lens) {
        f.lenses.set(i.out.id, lens);
        return;
    }
    f.values.set(i.out.id, result);
    const data = f.dataValues.get(i.body.result);
    if (data) f.dataValues.set(i.out.id, data);
}

export function lowerLoop(
    f: FunctionState,
    i: Of<'loop'>,
    body: Statement[],
    lowerBlock: LowerBlock,
): void {
    const { low, storage, lensMaps } = f;
    const { go } = low.code;
    const entering = lensMaps.snapshot();
    const pass: Statement[] = [];
    const next =
        i.each && (i.each.kind === 'list' ? listWalk(f, i.each, body) : tableWalk(f, i.each, body));
    const homes = new Map<string, Home>();
    const finish = loopStorage(storage, low.layouts.layout, (data, layout) => {
        const home = new Home(f, layout, data, body);
        homes.set(home.name, home);
        return { expression: home.expression, key: home.name, layout };
    });
    const advance = next?.(pass);
    const again = lowerBlock(f, i.body, pass);
    if (i.body.diverges) finish();
    else {
        const forever = alwaysAgain(i.body);
        const condition = forever ? 'true' : declare(f, i.body.layout, code(again), pass);
        const writes: Statement[] = [];
        // The next values are all taken before any home is set, as for a parallel assignment.
        finish((home, data) => {
            const local = homes.get(home.key ?? '');
            if (local) return local.set(data, pass, writes);
            const value = declare(f, home.layout, read(low, data, home.layout), pass);
            if (home.address) writes.push(go`${through(low, home)} = ${value}`);
            else if (home.scattered) {
                const { lens, layout } = home.scattered;
                sumWriteBack(low, lens, layout, value, writes);
            }
        });
        pass.push(writes);
        if (!forever)
            pass.push({ kind: 'if', arms: [{ condition: go`!${condition}`, body: ['break'] }] });
        if (advance) pass.push(advance);
    }
    lensMaps.restore(entering);
    body.push({ head: 'for', body: pass });
    f.values.set(i.out.id, () => low.code.zero(i.out.layout));
}

/**
 * A local that holds something from one pass to the next. Go allows none that is only set, so it is
 * declared, and set, when something first reads it.
 */
class Home {
    readonly name: string;
    readonly expression: () => Expr;
    private demanded = false;
    private readonly sets: (() => void)[] = [];

    constructor(
        private readonly f: FunctionState,
        private readonly layout: string,
        initial: Data,
        body: Statement[],
    ) {
        this.name = fresh(f);
        const at: Statement[] = [];
        body.push(at);
        this.expression = onDemand(this.name, () => {
            this.demanded = true;
            declare(f, layout, read(f.low, initial, layout), at, this.name);
            this.sets.forEach((set) => set());
        });
    }

    /** At the end of `pass`, take `data`, and in `writes` leave it here. */
    set(data: Data, pass: Statement[], writes: Statement[]): void {
        const taken: Statement[] = [],
            written: Statement[] = [];
        pass.push(taken);
        writes.push(written);
        const set = () => {
            const { f, layout } = this;
            const value = declare(f, layout, read(f.low, data, layout), taken);
            written.push(f.locals.assign(this.name, value));
        };
        if (this.demanded) set();
        else this.sets.push(set);
    }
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
    const { low, locals, storage } = f;
    const { endpoint, layout, tagOf, variant } = low.layouts;
    const { caseMember, tagValue, type } = low.names;
    const { dot, go } = low.code;
    const lens = f.lenses.get(list)!;
    const id = endpoint(f.outputLayouts.get(list)!, 'read');
    const more = tagOf(id, 'cons');
    const held = variant(id, more);
    const [item, tail] = layout(held.layout).fields;
    if (!held.boxed || item?.kind !== 'value' || tail?.kind !== 'value')
        return unsupported('A list without boxes');
    const rest = fresh(f);
    body.push(locals.declaration(rest, type(id), read(low, storage.get(lens.view), id)));
    locals.mutable(rest);
    lens.finish(body);
    /** `rest` moves on only as a pass ends, so this names the same box all through it. */
    const box = dot(rest, caseMember(id, more));
    return (pass) => {
        pass.push({
            kind: 'if',
            arms: [
                { condition: go`${dot(rest, 'tag')} != ${tagValue(id, more)}`, body: ['break'] },
            ],
        });
        const place = dot(box, item.name);
        const lent: Leaf = {
            expression: place,
            layout: item.layout,
            ...addressed(low, place),
            heap: true,
        };
        const view = storage.own(lent);
        const readOnly = f.reading.lenses.has(element.id);
        // A write reaches the element where it happens.
        if (!readOnly && !Array.isArray(view)) f.inPlaceCells.add(view.cell);
        f.lenses.set(element.id, {
            view,
            readOnly,
            finish: (output) => {
                if (!readOnly) storage.put(view, settle(f, lent, storage.get(view), output));
            },
        });
        return go`${rest} = ${dot(box, tail.name)}`;
    };
}

/**
 * A walk over the occupied slots of the table that `table` is a lens on, as `listWalk`. The slot
 * slice is found once: the loop's loan lets nothing grow, shrink or replace it, and a slice names
 * the table's own slots. A move loop, whose table is its own, moves out of each slot in turn and
 * leaves the slot zeroed.
 */
function tableWalk(
    f: FunctionState,
    { table, key, value: held, take }: ConcreteEach & { kind: 'table' },
    body: Statement[],
): (pass: Statement[]) => Statement {
    const { low, locals, storage } = f;
    const { endpoint } = low.layouts;
    const { type } = low.names;
    const { dot, go } = low.code;
    const lens = f.lenses.get(table)!;
    const id = endpoint(f.outputLayouts.get(table)!, 'read');
    const [keyLayout, valueLayout] = tableFields(low, id);
    const whole = () => read(low, storage.get(lens.view), id);
    const slots = fresh(f);
    body.push(locals.declaration(slots, `[]${type(id)}Slot`, dot(whole(), 'slots')));
    const at = fresh(f);
    body.push(locals.declaration(at, 'int', '0'));
    locals.mutable(at);
    lens.finish(body);
    const slot = go`${slots}[${at}]`;
    const parts = [
        [key, 'key', keyLayout],
        [held, 'value', valueLayout],
    ] as const;
    return (pass) => {
        pass.push(
            { head: goText`for ${at} < len(${slots}) && !${slot}.occupied`, body: [go`${at}++`] },
            { kind: 'if', arms: [{ condition: go`${at} == len(${slots})`, body: ['break'] }] },
        );
        for (const [given, member, layout] of parts) {
            if (!given) continue;
            const place = dot(slot, member);
            if (!take) lend(f, given.id, place, layout!);
            else {
                if (given.layout !== layout) unsupported('A table that holds another layout');
                const name = declare(f, layout!, place, pass);
                // What the IR does not read is dropped, which Go does not spell, so it is used here.
                pass.push(go`_ = ${name}`);
                f.values.set(given.id, name);
            }
        }
        if (take) {
            // The slot is empty from here, and what drops the table passes over it.
            pass.push(go`${slot} = ${type(id)}Slot{}`);
            const before = storage.get(lens.view);
            const left = fresh(f);
            pass.push(locals.declaration(left, type(id), whole()));
            locals.mutable(left);
            pass.push(go`${left}.length--`);
            storage.put(lens.view, settle(f, before, { expression: left, layout: id }, pass));
        }
        return go`${at}++`;
    };
}

/** Make the lens `id` be on `place`, of layout `held`, which is in storage that the source owns. */
function lend(f: FunctionState, id: string, place: Expr, held: string): void {
    const { low, storage } = f;
    const lent: Leaf = { expression: place, layout: held, ...addressed(low, place), heap: true };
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

/** A side of a `try`: what it does, then how it leaves. Without `data`, it always throws. */
type Side = Path & { data: Data | undefined; lenses: Map<string, Lens>[] };

export function lowerTry(
    f: FunctionState,
    i: Of<'try'>,
    body: Statement[],
    lowerBlock: LowerBlock,
): void {
    const { low, locals, storage, lensMaps, handlers } = f;
    const { layout } = i.out,
        caught = i.caught.layout;
    const handler: Handler = {
        label: goText`caught${low.registry.nextRaised()}`,
        error: fresh(f),
        failed: fresh(f),
        layout: caught,
        forwarding: i.forwarding,
        edges: [],
    };
    /** Declared here, so both sides of the join can assign them. */
    const declarations: Statement[] = [
        locals.declaration(handler.error, low.names.type(caught), low.code.zero(caught)),
        locals.declaration(handler.failed, 'bool', 'false'),
        // Nothing may read the error, as under `catch { _ -> ... }`.
        low.code.go`_ = ${handler.error}`,
    ];
    locals.mutable(handler.error);
    locals.mutable(handler.failed);
    body.push(declarations);
    const before = storage.snapshot(),
        entering = lensMaps.snapshot();
    const side = (lowered: ConcreteBlock): Side => {
        const nested: Statement[] = [];
        const result = lowerBlock(f, lowered, nested);
        const data = lowered.diverges
            ? undefined
            : (f.dataValues.get(lowered.result) ?? {
                  expression: result,
                  layout,
                  key: fresh(f),
              });
        return {
            nested,
            data,
            state: storage.snapshot(),
            lenses: lensMaps.snapshot(),
        };
    };
    handlers.push(handler);
    const outer = f.masked;
    f.masked ||= !!i.masked;
    const succeeded = side(i.body);
    f.masked = outer;
    handlers.pop();
    if (!handler.edges.length) {
        // No checked edge reaches this handler. Keep the successful
        // body's storage state and skip the unreachable handler before
        // it can request declarations or callable/conversion helpers.
        declarations.length = 0;
        body.push(succeeded.nested);
        setResult(f, i.out, succeeded.data);
        return;
    }
    enterHandler(f, handler, before, entering, declarations);
    f.values.set(i.caught.id, handler.error);
    const handled = side(i.handler);
    const reaching = [succeeded, handled].filter((v) => v.data);
    forgetGone(storage, () => nothing(low), reaching, entering);
    const result = reaching.length
        ? phi(
              f,
              layout,
              () => reaching.map((v) => ({ data: v.data!, body: v.nested })),
              declarations,
          )
        : undefined;
    storage.reset(before);
    if (reaching.length) {
        joinPaths(f, reaching, before, declarations, 'scoped');
        lensMaps.restore(reaching[0]!.lenses);
    }
    body.push(
        {
            head: goText`${handler.label}: for`,
            body: [succeeded.nested, ...(succeeded.data ? [goText`break ${handler.label}`] : [])],
        },
        { kind: 'if', arms: [{ condition: handler.failed, body: handled.nested }] },
    );
    setResult(f, i.out, result);
}

/** Records the value of a branch. Without `data`, every way through it throws. */
export function setResult(
    { dataValues, low, values }: FunctionState,
    { id, layout }: { id: string; layout: string },
    data: Data | undefined,
): void {
    if (data) dataValues.set(id, data);
    values.set(id, () => (data ? read(low, data, layout) : low.code.zero(layout)));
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
    storage.reset(before);
    forgetGone(storage, () => nothing(f.low), edges, entering);
    storage.reset(before);
    joinPaths(f, edges, before, declarations, 'scoped');
    lensMaps.restore(edges[0]!.lenses);
    for (const map of lensMaps.maps)
        for (const key of [...map.keys()])
            if (!entering.some((was) => was.has(key))) map.delete(key);
}
