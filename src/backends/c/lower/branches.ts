import { loopStorage } from '@/src/backend/imperative/loop-storage.ts';
import { forgetGone } from '@/src/backend/lens-joins.ts';
import type { ConcreteBlock } from '@/src/concrete-ir/concrete-ir.ts';
import type { Cell, Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { leave } from './errors.ts';
import { joinPaths, type Path } from './joins.ts';
import { through } from './projections.ts';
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
        leave(f, thrown, from, i.unwind, body, undefined, !!i.uncaught);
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
    const finish = loopStorage(
        storage,
        (id) => low.layouts.layout(id).kind === 'unit',
        (data, layout) => ({
            expression: declare(f, layout, read(low, data, layout), body, fresh(f), { pure: true }),
            layout,
        }),
    );
    const pass: Statement[] = [];
    const repeat = lowerBlock(f, i.body, pass);
    if (i.body.diverges) finish();
    else {
        const condition = declare(f, i.body.layout, repeat, pass);
        const writes: Statement[] = [];
        // Take the next values before setting any of the homes, as for a parallel assignment.
        finish((target, data) => {
            const next = declare(f, target.layout, read(low, data, target.layout), pass);
            if (target.address) writes.push(cc`${through(low, target)} = ${next};`);
            else if (target.scattered) {
                const { lens, layout } = target.scattered;
                sumWriteBack(low, lens, layout, next, writes);
            } else writes.push(locals.assign(String(target.expression), next));
        });
        pass.push(writes, {
            kind: 'if',
            arms: [{ condition: cc`!(${condition})`, body: ['break;'] }],
        });
    }
    lensMaps.restore(entering);
    body.push({ head: 'for (;;)', body: pass });
    f.values.set(i.out.id, () => low.code.zero(i.out.layout));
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
