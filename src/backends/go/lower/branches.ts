import { loopStorage } from '@/src/backend/imperative/loop-storage.ts';
import { forgetGone } from '@/src/backend/lens-joins.ts';
import type { ConcreteBlock } from '@/src/concrete-ir/concrete-ir.ts';
import { expression as code, type Cell, type Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { leave } from './errors.ts';
import { joinPaths, phi, type Path } from './joins.ts';
import type { Operands } from './operands.ts';
import { through } from './projections.ts';
import {
    declare,
    defer,
    fresh,
    nothing,
    type FunctionState,
    type Handler,
    type Lens,
    type LowerBlock,
    type Of,
} from './state.ts';
import { read, sumWriteBack } from './storage.ts';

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
        leave(f, thrown, from, i.unwind, body, undefined, !!i.uncaught);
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
    const { low, locals, storage, lensMaps } = f;
    const { go } = low.code;
    const entering = lensMaps.snapshot();
    const finish = loopStorage(
        storage,
        (id) => low.layouts.layout(id).kind === 'unit',
        (data, layout) => defer(f, layout, () => read(low, data, layout), body),
    );
    const pass: Statement[] = [];
    const repeat = lowerBlock(f, i.body, pass);
    if (i.body.diverges) finish();
    else {
        const condition = declare(f, i.body.layout, code(repeat), pass);
        const writes: Statement[] = [];
        // Take the next values before setting any of the homes, as for a parallel assignment.
        finish((target, data) => {
            const next = declare(f, target.layout, read(low, data, target.layout), pass);
            if (target.address) writes.push(go`${through(low, target)} = ${next}`);
            else if (target.scattered) {
                const { lens, layout } = target.scattered;
                sumWriteBack(low, lens, layout, next, writes);
            } else {
                const name = String(code(target.expression));
                writes.push(locals.assign(name, next));
                // Go requires a read even when the cell is only ever written.
                writes.push(go`_ = ${name}`);
            }
        });
        pass.push(writes, {
            kind: 'if',
            arms: [{ condition: go`!(${condition})`, body: ['break'] }],
        });
    }
    lensMaps.restore(entering);
    body.push({ head: 'for', body: pass });
    f.values.set(i.out.id, () => low.code.zero(i.out.layout));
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
            : (f.dataValues.get(lowered.result) ?? { expression: result, layout, key: fresh(f) });
        return { nested, data, state: storage.snapshot(), lenses: lensMaps.snapshot() };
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
