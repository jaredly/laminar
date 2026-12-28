/**
 * Functions that cross a boundary of the program's own values (ABI 3). One is the program's closure
 * record as it is. The host calls it through a function that catches what panics, and makes one
 * from a function of its own, whose record has code like any other: the program cannot tell them
 * apart.
 *
 * Without a scheduler a call is allowed between entries, and wherever the host runs inside one: in a
 * hosted operation, or in a function of its own that the program called. There a panic stops at the
 * call, and what called the host ends once it is back. With a scheduler a call is allowed at any
 * time, on any goroutine, and a panic stops the instance.
 */
import {
    describeCall,
    type FunctionView,
    type PublishedDeclaration,
} from '@/src/backend/boundary-published.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import type { GoFunction } from '../syntax.ts';
import { goText } from './code.ts';
import type { GoLowering } from './module.ts';
import { crossingType } from './published.ts';
import { callHost } from './reference-operations.ts';

/** What the host has for one way that a function crosses. */
export function functionHelpers(
    low: GoLowering,
    view: FunctionView,
    /** A name for the function `T_<suffix>`. */
    name: (suffix: string) => string,
): { declaration: PublishedDeclaration; functions: GoFunction[] } {
    const { call, name: T, types } = view;
    const { use } = low.names;
    const outcome = name('outcome');
    const parameters = call.parameters.map(
        ({ how, layout }, n) =>
            `a${n} ${how === 'lens' ? '*' : ''}${crossingType(low, types.parameters[n]!, layout)}`,
    );
    const signature = `func(${parameters.join(', ')}) ${outcome}`;
    const scalar = (layout: string) => isScalarStorage(low.layouts.layout(layout).kind);
    const notes = describeCall(view, scalar);
    return {
        declaration: {
            comment: `What a call of ${T} gives, whoever made it.${notes ? ` ${notes}` : ''}`,
            text: `type ${outcome} = Outcome[${crossingType(low, types.result, call.result.layout)}, struct{}]`,
        },
        functions: [
            callFunction(low, view, use(name('call')), parameters, outcome),
            {
                signature: goText`func ${use(name('make'))}(instance *Instance, call ${signature}) ${T}`,
                shared: true,
                uses: ['lmBoundaryFailure'],
                body: [`var made ${T}`, ...entries(low, view), 'return made'],
            },
        ],
    };
}

/** The host's call: the program's code runs as it does in an entry. */
function callFunction(
    low: GoLowering,
    { call, name: T }: FunctionView,
    name: string,
    parameters: readonly string[],
    outcome: string,
): GoFunction {
    const abi = low.layouts.abi(call.abi);
    const needed = call.parameters.flatMap((p, n) => (p.how === 'lens' ? [`a${n} == nil`] : []));
    const given = call.parameters.map(({ how }, n) =>
        how === 'lens' ? lensOn(low, abi.arguments[n]!, `a${n}`) : `a${n}`,
    );
    const list = ['instance *Instance', `function ${T}`, ...parameters].join(', ');
    const called = `out.Value = function.${call.field}(${['function.environment', ...given].join(', ')})`;
    if (low.reference!.scheduler)
        // Any goroutine may call while the instance goes on, whatever others do.
        return {
            signature: `func ${name}(${list}) (out ${outcome})`,
            shared: true,
            body: [
                {
                    head: `if ${['instance == nil', ...needed, 'instance.stopped.Load() != nil'].join(' || ')}`,
                    body: ['return lmBoundaryUncalled(instance, out)'],
                },
                // It recovers, so it has to be what is deferred.
                'defer instance.leaveCall(&out.Status, &out.Failure)',
                called,
                'return',
            ],
        };
    return {
        signature: `func ${name}(${list}) (out ${outcome})`,
        shared: true,
        body: [
            {
                head: `if ${['instance == nil', ...needed].join(' || ')}`,
                body: ['return lmBoundaryUncalled(out)'],
            },
            'resumes, entered := instance.enterCall()',
            { head: 'if !entered', body: ['return lmBoundaryUncalled(out)'] },
            // It recovers, so it has to be what is deferred.
            'defer instance.leaveCall(resumes, &out.Status, &out.Failure)',
            called,
            'return',
        ],
    };
}

/** The lens `id` on the variable at `pointer`, which is whole, also where the lens has parts. */
function lensOn(low: GoLowering, id: string, pointer: string): string {
    const { fields } = low.layouts.layout(id);
    const { field, type } = low.names;
    if (fields.some((f) => f.name === 'read')) return `${type(id)}{read: ${pointer}}`;
    const items = fields.flatMap((f) =>
        f.kind === 'value'
            ? [
                  `${field(f.name)}: ${lensOn(low, f.layout, `&${pointer.replace(/^&/, '')}.${field(f.name)}`)}`,
              ]
            : [],
    );
    return `${type(id)}{${items.join(', ')}}`;
}

/** The code of a host's function `call`, for each entry of its record. */
const entries = (low: GoLowering, { call, layout: id }: FunctionView) =>
    low.layouts.program.callables
        .find((c) => c.descriptor.kind === 'callable' && c.layout === id)!
        .entries.map((e) => {
            const abi = low.layouts.abi(e.abi);
            const list = ['_ any', ...abi.arguments.map((a, n) => `arg${n} ${low.names.type(a)}`)];
            const { parameters, result } = call;
            return {
                head: `made.${e.field} = func(${list.join(', ')}) ${low.names.returns(abi)}`,
                body: callHost(low, { parameters, result, called: 'call' }, abi),
            };
        });
