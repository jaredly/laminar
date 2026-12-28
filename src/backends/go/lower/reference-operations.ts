/**
 * The hosted operations of a boundary that passes the program's own values (ABI 3): the interface
 * that the host implements, and the function that the program calls for each. That function hands
 * the host the arguments as they are and gives back what the host made, with no conversion.
 */
import type { ReferenceOperation } from '@/src/backend/boundary-plan.ts';
import type { PublishedDeclaration } from '@/src/backend/boundary-published.ts';
import type { WireTypeId } from '@/src/boundary/types.ts';
import type { ConcreteABI, ConcreteWrapper } from '@/src/concrete-ir/concrete-ir.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import type { Statement } from '../syntax.ts';
import { importNode } from '../reachable.ts';
import { goText } from './code.ts';
import { hotName, onInstance } from './hot.ts';
import { unsupported, type Layouts } from './layouts.ts';
import type { GoLowering, GoReference } from './module.ts';
import { cancelled } from './native-failures.ts';
import { crossingType, outcomeName } from './published.ts';
import { flush, readLens } from './storage.ts';

/** A type as the host has it, where a resource is a handle. */
const hostType =
    (low: GoLowering) =>
    (type: WireTypeId, layout: string | undefined): string =>
        layout === undefined ? 'uint64' : crossingType(low, type, layout);

/** What the host is passed for each parameter. */
const passedTypes = (
    low: GoLowering,
    { parameters, types }: Pick<ReferenceOperation, 'parameters' | 'types'>,
): string[] =>
    parameters.map(
        ({ how, layout }, n) =>
            `${how === 'lens' ? '*' : ''}${hostType(low)(types.parameters[n]!, layout)}`,
    );

/** The outcome of each operation, and the interface of them all. */
export function declareHost(
    low: GoLowering,
    operations: readonly ReferenceOperation[],
): PublishedDeclaration[] {
    const crossing = hostType(low);
    const held = (layout: string | undefined): boolean =>
        layout !== undefined && !isScalarStorage(low.layouts.layout(layout).kind);
    const methods = operations.map((operation) => {
        const { symbol, parameters, result, waits } = operation;
        const which = (how: string) =>
            parameters
                .flatMap((p, n) =>
                    p.how === how && (how === 'lens' || held(p.layout)) ? [`a${n}`] : [],
                )
                .join(' and ');
        const notes = [
            ...(which('given') ? [`It is given ${which('given')}.`] : []),
            ...(which('lens') ? [`It may write through ${which('lens')}.`] : []),
            ...(result.alone && held(result.layout) ? ['Its result must be alone.'] : []),
        ];
        const list = [
            // Done once the task is cancelled.
            ...(waits ? ['ctx context.Context'] : []),
            ...passedTypes(low, operation).map((type, n) => `a${n} ${type}`),
        ];
        return [
            ...(notes.length ? [`\t// ${notes.join(' ')}`] : []),
            `\t${symbol}(${list.join(', ')}) ${outcomeName(symbol)}`,
        ];
    });
    return [
        ...operations.map(({ symbol, result, error, types }, n): PublishedDeclaration => ({
            ...(n ? {} : { apart: true }),
            text: `type ${outcomeName(symbol)} = Outcome[${crossing(types.result, result.layout)}, ${error ? low.names.type(error) : 'struct{}'}]`,
        })),
        {
            apart: true,
            comment: 'What the host does for the program.',
            text: ['type Host interface {', ...methods.flat(), '}'].join('\n'),
        },
    ];
}

/** The layout of the variable that the thin lens layout `id` is on, whole. */
export function lentLayout(layouts: Layouts, id: string): string {
    const read = layouts.layout(id).fields.find((f) => f.name === 'read');
    if (read?.kind !== 'pointer' || !read.layout)
        return unsupported('Expected a lens on one variable');
    return read.layout;
}

/** The program's resource of layout `id` for a `handle` of the host. */
export function resource(low: GoLowering, id: string, handle: string): string {
    if (!low.layouts.onlyCase(id)) return unsupported('A resource needs a layout with one case');
    return String(low.code.tagged(id, 0, handle));
}

/** A function of the host's that the program calls. */
type HostCall = Pick<ReferenceOperation, 'parameters' | 'result' | 'error' | 'waits'> & {
    called: string;
};

/** The body of a function of the program that calls the host's, with the lenses of one ABI. */
export function callHost(
    low: GoLowering,
    { called, parameters, result, error, waits }: HostCall,
    abi: ConcreteABI,
): Statement[] {
    const { layout: layoutOf } = low.layouts;
    const { caseMember } = low.names;
    const { returning, zero } = low.code;
    /** Whether the lens `id` is one pointer. */
    const thin = (id: string) => layoutOf(id).fields.some((f) => f.name === 'read');
    const before: Statement[] = [];
    const after: Statement[] = [];
    const given = parameters.map(({ how, layout }, n) => {
        const argument = `arg${n}`;
        const id = abi.arguments[n]!;
        if (how === 'handle')
            return layoutOf(id).fields.some((f) => f.name === 'restore')
                ? `${argument}.read.${caseMember(lentLayout(low.layouts, id), 0)}`
                : `${argument}.${caseMember(id, 0)}`;
        if (how !== 'lens') return argument;
        if (thin(id)) return `${argument}.read`;
        // A lens on a tuple may have its items apart, but the host is lent one variable.
        const whole = `whole${n}`;
        before.push(goText`${whole} := ${readLens(low, argument, id, layout!)}`);
        flush(low, argument, id, { expression: whole, layout: layout! }, after);
        return `&${whole}`;
    });
    const made = result.layout ? 'out.Value' : resource(low, abi.result, 'out.Value');
    const module = low.hot?.version.module ? low.hot : undefined;
    const returned = onInstance(low, 'returned', 'out.Status', 'out.Failure', `${!!error}`);
    // Tasks call the host at the same time, so there is nothing to say of the instance.
    const calling = low.reference!.scheduler
        ? onInstance(low, 'proceed')
        : module
          ? `${hotName(module, 'HotHosting')}(instance)`
          : 'instance.hosting = true';
    const interruptible = waits === 'interruptible';
    if (waits) given.unshift(interruptible ? 'task' : low.names.noTask());
    return [
        // A task that is cancelled does not get to an operation that may wait, unless that would
        // lose what it was going to give it.
        ...(interruptible
            ? [
                  {
                      head: 'if task.Err() != nil',
                      body: [onInstance(low, 'proceed'), ...cancelled({ low, abi })],
                  },
              ]
            : []),
        ...before,
        calling,
        `out := ${called}(${given.join(', ')})`,
        ...(interruptible
            ? [
                  `interrupted := ${onInstance(low, 'interrupted', 'out.Status', 'task')}`,
                  { head: 'if !interrupted', body: [returned] },
              ]
            : [returned]),
        ...after,
        ...(interruptible ? [{ head: 'if interrupted', body: cancelled({ low, abi }) }] : []),
        ...(error
            ? [
                  {
                      head: 'if out.Status == StatusDeclaredError',
                      body: [goText`return ${zero(abi.result)}, out.Error, true`],
                  },
              ]
            : []),
        goText`return ${returning(abi, made)}`,
    ];
}

/** The function that the program calls for a hosted operation, with the lenses of one wrapper. */
export function addHostedOperation(
    low: GoLowering,
    { operations }: GoReference,
    w: Extract<ConcreteWrapper, { kind: 'host' }>,
): void {
    const { natives, returns, taskParameters, type } = low.names;
    const operation = operations.get(w.definition)!;
    const abi = low.layouts.abi(w.abi);
    const name = `native${natives.size}`;
    natives.set(w.id, name);
    low.registry.addHelper(name, () => {
        const parameters = [
            '_ any',
            ...taskParameters(abi),
            ...abi.arguments.map((id, n) => `arg${n} ${type(id)}`),
        ];
        const { hot } = low;
        const { symbol } = operation;
        const module = hot?.version.module ? hot : undefined;
        // A module has its own types, with the layouts of those that the host's method has.
        const types = [
            ...(operation.waits ? ['context.Context'] : []),
            ...passedTypes(low, operation),
        ];
        const asDeclared = `func(${types.join(', ')}) ${outcomeName(symbol)}`;
        const called = module
            ? `(*(*${asDeclared})(unsafe.Pointer(&method)))`
            : `instance.host.${symbol}`;
        return {
            signature: `func ${name}(${parameters.join(', ')}) ${returns(abi)}`,
            uses: ['lmBoundaryFailure', ...(operation.waits ? [importNode('context')] : [])],
            body: [
                ...(module ? [`method := ${hotName(module, 'HotHost')}(instance).${symbol}`] : []),
                ...callHost(low, { ...operation, called }, abi),
            ],
        };
    });
}
