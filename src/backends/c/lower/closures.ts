import type { Expr } from '@/src/backend/imperative/code.ts';
import type { CallableLayout, ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';
import type { Statement } from '../syntax.ts';
import type { Layouts } from './layouts.ts';
import { closureLens } from './lenses.ts';
import type { CLowering } from './module.ts';
import { cell, fresh, value, type FunctionState, type Lowered, type Of } from './state.ts';

/** A closure record, with an environment that holds what it captures. */
export function lowerMakeCallable(
    f: FunctionState,
    i: Of<'make-callable'>,
    body: Statement[],
): Lowered | undefined {
    const { layouts, names, code } = f.low;
    const { type, use } = names;
    const { asEntry, cc } = code;
    const id = i.out.layout;
    const callable = layouts.program.callables.find((c) => c.id === i.callable)!;
    const environmentLayout = layouts.layout(callable.environment);
    // A captured lens rides in the environment as a self-contained struct.
    const packed = new Map(
        i.captures.flatMap((capture, n) => {
            const lens = f.lenses.get(capture.value);
            if (!lens) return [];
            const slot = environmentLayout.fields[n] as { layout: string };
            return [[capture.value, closureLens(f, lens, slot.layout, body, false)]];
        }),
    );
    const entries = entryFields(f.low, callable, id);
    if (!i.captures.length && !entries) {
        f.values.set(i.out.id, () => code.zero(id));
        return undefined;
    }
    if (!i.captures.length || (f.optimize && holdsUnits(layouts, environmentLayout)))
        return { expr: cc`(${type(id)}){.environment=NULL${entries}}` };
    const environment = fresh(f);
    cell(
        f,
        environment,
        `${type(callable.environment)} *`,
        cc`${use('allocate_context')}(sizeof *${environment})`,
        body,
    );
    i.captures.forEach((capture, n) =>
        body.push(
            cc`${environment}->capture${n} = ${packed.get(capture.value) ?? value(f, capture.value)};`,
        ),
    );
    return {
        expr: cc`(${type(id)}){.environment=${environment}, .dispose=${asEntry(use(names.disposers.get(callable.dispose)!), id)}${entries}}`,
    };
}

const holdsUnits = (layouts: Layouts, environment: ConcreteLayout): boolean =>
    environment.fields.every((f) => f.kind === 'value' && layouts.layout(f.layout).kind === 'unit');

/** The initializer of each entry of a closure record that some indirect call may use. */
function entryFields(low: CLowering, callable: CallableLayout, id: string): string {
    const { borrowAdapters, codes, natives, resultAdapters, use } = low.names;
    const { asEntry, cc, member } = low.code;
    return callable.entries
        .map((e): Expr => {
            const w = low.layouts.program.wrappers.find((w) => w.id === e.wrapper)!;
            // Runtime joins reify native entries; ordinary intrinsics keep their storage lowering.
            return w.kind === 'invoke'
                ? cc`, .${member(e.field)}=${asEntry(use(codes.get(w.code)!), id)}`
                : w.kind === 'adapt-lens-result'
                  ? cc`, .${member(e.field)}=${asEntry(use(resultAdapters.get(w.id)!), id)}`
                  : w.kind === 'adapt-borrows'
                    ? cc`, .${member(e.field)}=${asEntry(use(borrowAdapters.get(w.id)!), id)}`
                    : (w.kind === 'native' || w.kind === 'host') && natives.has(w.id)
                      ? cc`, .${member(e.field)}=${asEntry(use(natives.get(w.id)!), id)}`
                      : '';
        })
        .join('');
}
