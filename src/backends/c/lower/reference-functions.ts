/**
 * Functions that cross a boundary of the program's own values (ABI 3). One is the program's closure
 * record as it is. The host calls it through a helper that catches what faults, and makes one from
 * a function of its own, whose record has code like any other: the program cannot tell them apart.
 *
 * A call is allowed between entries, and wherever the host runs inside one: in a hosted operation,
 * or in a function of its own that the program called. There the fault stops at the call, so that
 * nothing jumps over the host's frames, and what called the host ends once it is back.
 */
import type { FunctionView, PublishedDeclaration } from '@/src/backend/boundary-published.ts';
import { describeCall } from '@/src/backend/boundary-published.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import type { Statement, TranslationUnit } from '../syntax.ts';
import { cText } from './code.ts';
import type { CLowering } from './module.ts';
import { shareValue } from './ownership.ts';
import { crossingType } from './published.ts';
import { named } from './reference-entries.ts';
import { callHost } from './reference-operations.ts';

type CFunction = TranslationUnit['functions'][number];

/** Makes the environment of a host's function, and gives up a hold on one. */
const makeHosted = 'host_function';
const disposeHosted = 'dispose_host_function';

/** The functions that every host function shares. */
export function addHostedClosures(low: CLowering): void {
    if (!low.published?.functions.length) return;
    const { refs, type, use } = low.names;
    const { zero } = low.code;
    const { unit } = low.layouts;
    const { declarations, helpers } = low.registry;
    const add = (name: string, signature: () => string, body: () => Statement[]) =>
        refs.within(name, () => {
            const text = signature();
            declarations.push(new Declaration(name, text + ';'));
            helpers.push({ name, signature: text, body: body() });
        });
    add(
        makeHosted,
        () =>
            `lm_hosted *${makeHosted}(lm_code call, void *context, void (*release)(void *context))`,
        () => [
            `lm_hosted *made = ${use('allocate_context')}(sizeof *made);`,
            '*made = (lm_hosted){.call = call, .context = context, .release = release};',
            'lm_hosted_add(lm_current(), made);',
            'return made;',
        ],
    );
    add(
        disposeHosted,
        () => `${type(unit.id)} ${disposeHosted}(void *environment)`,
        () => [
            {
                head: `if (${use('unique_context')}(environment))`,
                body: ['lm_hosted_release(lm_current(), environment);'],
            },
            `${use('release_context')}(environment);`,
            `return ${String(zero(unit.id))};`,
        ],
    );
}

/** What the host has for one way that a function crosses. */
export function functionHelpers(
    low: CLowering,
    view: FunctionView,
    /** A name for the helper `T_<suffix>`. */
    name: (suffix: string) => string,
): { header: PublishedDeclaration[]; functions: CFunction[] } {
    const { call, once, types } = view;
    const T = view.name;
    const [outcome, make, invoke] = ['outcome', 'make', 'call'].map(name) as [
        string,
        string,
        string,
    ];
    const parameters = call.parameters.map(({ how, layout }, n) =>
        named(
            `${crossingType(low, types.parameters[n]!, layout)}${how === 'lens' ? ' *' : ''}`,
            `a${n}`,
        ),
    );
    const list = parameters.map((p) => `, ${p}`).join('');
    const host = `lm_status (*call)(void *context${list}, ${outcome} *out)`;
    const signatures = {
        call: `lm_status ${invoke}(lm_instance *instance, ${T} function${list}, ${outcome} *out)`,
        make: `${T} ${make}(${host}, void *context, void (*release)(void *context))`,
    };
    const scalar = (layout: string) => isScalarStorage(low.layouts.layout(layout).kind);
    const notes = describeCall(view, scalar);
    return {
        header: [
            {
                comment: `What a call of ${T} fills in, whoever made it.${notes ? ` ${notes}` : ''}`,
                text: [
                    `typedef struct ${outcome} {`,
                    '    union {',
                    `        struct { ${crossingType(low, types.result, call.result.layout)} value; } ok;`,
                    '        lm_failure failure;',
                    '    } as;',
                    `} ${outcome};`,
                ].join('\n'),
            },
            {
                comment: once
                    ? 'Ends the hold on the function, unless it returns LM_STATUS_LIFECYCLE_ERROR.'
                    : 'Leaves the hold on the function to the host.',
                text: `${signatures.call};`,
            },
            {
                comment:
                    'Calls `release`, unless it is NULL, when no one holds the function, at the latest in lm_destroy.',
                text: `${signatures.make};`,
            },
        ],
        functions: [
            { signature: signatures.call, body: callBody(low, view) },
            { signature: signatures.make, body: [makeBody(low, view, host, outcome)] },
        ],
    };
}

/** The record of a host's function: its environment, and code of the program's for each entry. */
function makeBody(low: CLowering, view: FunctionView, host: string, outcome: string): string {
    const { type, use } = low.names;
    const { layout: id, name: T } = view;
    const entries = low.layouts.program.callables
        .find((c) => c.descriptor.kind === 'callable' && c.layout === id)!
        .entries.map((e, n) => {
            const code = `${T}_hosted${n}`;
            addHostedCode(low, view, code, e.abi, host, outcome);
            return `, .${e.field} = (lm_code)${use(code)}`;
        });
    return `return (${type(id)}){.environment = ${use(makeHosted)}((lm_code)call, context, release), .dispose = (lm_code)${use(disposeHosted)}${entries.join('')}};`;
}

/** The host's call: the program's code runs as it does in an entry. */
function callBody(low: CLowering, view: FunctionView): Statement[] {
    const { call, layout: id, once } = view;
    const lent = call.parameters.flatMap((p, n) => (p.how === 'lens' ? [`!a${n} || `] : []));
    const abi = low.layouts.abi(call.abi);
    const given = call.parameters.map(({ how }, n) =>
        how === 'lens' ? lensOn(low, abi.arguments[n]!, `a${n}`) : `a${n}`,
    );
    return [
        'lm_call call;',
        {
            // Entering is last, since it is what has to be undone.
            head: `if (!instance || !out || ${lent.join('')}!lm_call_enter(instance, &call))`,
            body: [
                {
                    head: 'if (out)',
                    body: [
                        'out->as.failure = (lm_failure){"lifecycle", "function cannot be called now"};',
                    ],
                },
                'return LM_STATUS_LIFECYCLE_ERROR;',
            ],
        },
        {
            head: 'if (setjmp(call.jump))',
            body: [
                'out->as.failure = instance->pending;',
                'lm_call_leave(instance, &call, true);',
                'return LM_STATUS_FATAL;',
            ],
        },
        // The program ends a hold with every call.
        ...(once ? [] : [`(void)${String(shareValue(low, 'function', id))};`]),
        `out->as.ok.value = ${String(low.code.entry('function', id, call.field))}(function.environment${given.map((a) => `, ${a}`).join('')});`,
        'lm_call_leave(instance, &call, false);',
        'return LM_STATUS_OK;',
    ];
}

/** The lens `id` on the variable at `pointer`, which is whole, also where the lens has parts. */
function lensOn(low: CLowering, id: string, pointer: string): string {
    const { fields } = low.layouts.layout(id);
    const type = low.names.type(id);
    if (fields.some((f) => f.name === 'read')) return `(${type}){.read = ${pointer}}`;
    const items = fields.flatMap((f) =>
        f.kind === 'value'
            ? [`.${f.name} = ${lensOn(low, f.layout, `&(${pointer})->${f.name}`)}`]
            : [],
    );
    return `(${type}){${items.join(', ') || '0'}}`;
}

/** The code of a host's function for one entry of its record. */
function addHostedCode(
    low: CLowering,
    { call }: FunctionView,
    name: string,
    abiId: string,
    host: string,
    outcome: string,
): void {
    const { refs, returns, type, use } = low.names;
    const { declarations, helpers } = low.registry;
    const abi = low.layouts.abi(abiId);
    refs.within(name, () => {
        const signature = cText`${returns(abi)} ${name}(void *environment${abi.arguments.map((id, n) => cText`, ${type(id)} arg${n}`).join('')})`;
        declarations.push(new Declaration(name, signature + ';'));
        const { parameters, result } = call;
        const called = `((${host.replace('(*call)', '(*)')})hosted->call)`;
        const body = [
            'lm_hosted *hosted = environment;',
            ...callHost(
                low,
                { parameters, result, outcome, called, context: 'hosted->context' },
                abi,
                [`${use(disposeHosted)}(environment);`],
            ),
        ];
        helpers.push({ name, signature, body });
    });
}
