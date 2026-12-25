import type { Expr } from '@/src/backend/imperative/code.ts';
import type { CallableLayout } from '@/src/concrete-ir/concrete-ir.ts';
import type { Statement } from '../syntax.ts';
import { closureLens } from './lenses.ts';
import type { GoLowering } from './module.ts';
import type { Operands } from './operands.ts';
import type { FunctionState, Lowered, Of } from './state.ts';
import { calledWrapper } from './wrappers.ts';

/** A closure record, with an environment that holds what it captures. */
export function lowerMakeCallable(
    f: FunctionState,
    i: Of<'make-callable'>,
    body: Statement[],
    { value }: Operands,
): Lowered | undefined {
    const { low } = f;
    const { layout, program } = low.layouts;
    const { type } = low.names;
    const { go, joinCode, zero } = low.code;
    const id = i.out.layout;
    const callable = program.callables.find((c) => c.id === i.callable)!;
    // A captured lens rides in the environment as a self-contained struct.
    const packed = new Map(
        i.captures.flatMap((capture, n) => {
            const lens = f.lenses.get(capture.value);
            if (!lens) return [];
            const slot = layout(callable.environment).fields[n] as { layout: string };
            return [[capture.value, closureLens(f, lens, slot.layout, body, false)]];
        }),
    );
    if (!i.captures.length) {
        if (callable.entries.some((e) => entryFunction(low, e.wrapper) !== undefined))
            return {
                expr: () => go`${type(id)}{environment: nil${entryFields(low, callable)}}`,
                unnamed: true,
            };
        f.values.set(i.out.id, () => zero(id));
        return undefined;
    }
    // Built when something reads the value, so that what it mentions
    // follows what survives.
    return {
        expr: () =>
            go`${type(id)}{environment: &${type(callable.environment)}{${joinCode(
                i.captures.map((c, n) => go`capture${n}: ${packed.get(c.value) ?? value(c.value)}`),
                ', ',
            )} }${entryFields(low, callable)}}`,
    };
}

/** The function of a wrapper that a closure record can hold. Asking is not a mention. */
function entryFunction({ layouts, names }: GoLowering, id: string | undefined): string | undefined {
    const { callables, codes, natives, resultAdapters } = names;
    const w = calledWrapper(layouts.program, id)!;
    if (w.kind === 'invoke') return callables.get(w.id) ?? codes.get(w.code);
    if (w.kind === 'adapt-lens-result') return resultAdapters.get(w.id);
    return w.kind === 'native' || w.kind === 'host' ? natives.get(w.id) : undefined;
}

/** The initializer of each entry of a closure record that some indirect call may use. */
function entryFields(low: GoLowering, callable: CallableLayout): Expr {
    const { go, joinCode, member } = low.code;
    return joinCode(
        callable.entries.map((e) => {
            const name = entryFunction(low, e.wrapper);
            return name === undefined ? '' : go`, ${member(e.field)}: ${low.names.use(name)}`;
        }),
        '',
    );
}
