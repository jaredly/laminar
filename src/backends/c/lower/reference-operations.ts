/**
 * The hosted operations of a boundary that passes the program's own values (ABI 3): the table that
 * the host fills in, and the function that the program calls for each. That function hands the host
 * the arguments as they are and gives back what the host made, with no conversion. It has a hold on
 * each argument, as every native does, so it ends those that the host was only lent.
 *
 * While the host runs there is nowhere to jump to: its frames are not compiled to be jumped over.
 * So a helper that runs out of memory there ends the process, as between `lm_begin` and `lm_end`.
 */
import type { ReferenceOperation } from '@/src/backend/boundary-plan.ts';
import type { PublishedDeclaration } from '@/src/backend/boundary-published.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { ConcreteWrapper } from '@/src/concrete-ir/concrete-ir.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';
import { drop } from './ownership.ts';
import { hostType, outcomeName } from './published.ts';
import { lentLayout, named } from './reference-entries.ts';
import { flush, readLens } from './storage.ts';

/** A type as the host has it, where a resource is a handle. */
const crossingType = (low: CLowering, layout: string | undefined): string =>
    layout === undefined ? 'uint64_t' : hostType(low)(layout);

/** The outcome of each operation, and the table of them all. */
export function declareHost(
    low: CLowering,
    operations: readonly ReferenceOperation[],
): PublishedDeclaration[] {
    const counted = (layout: string | undefined): layout is string =>
        layout !== undefined && !isScalarStorage(low.layouts.layout(layout).kind);
    const members = operations.map(({ symbol, parameters }) => {
        const list = parameters.map(({ how, layout }, n) => {
            const type = crossingType(low, layout);
            return `, ${named(how === 'lens' ? `${type} *` : type, `a${n}`)}`;
        });
        return `    lm_status (*${symbol})(void *context${list.join('')}, ${outcomeName(symbol)} *out);`;
    });
    return [
        ...operations.map(({ symbol, parameters, result, error }): PublishedDeclaration => {
            const which = (how: string) =>
                parameters
                    .flatMap((p, n) =>
                        p.how === how && (how === 'lens' || counted(p.layout)) ? [`a${n}`] : [],
                    )
                    .join(' and ');
            const notes = [
                ...(which('given') ? [`It is given ${which('given')}.`] : []),
                ...(which('lens') ? [`It may write through ${which('lens')}.`] : []),
                ...(result.alone && counted(result.layout) ? ['Its result must be alone.'] : []),
            ];
            return {
                apart: true,
                comment: [`For the hosted operation ${symbol}.`, ...notes].join(' '),
                text: [
                    `typedef struct ${outcomeName(symbol)} {`,
                    '    union {',
                    `        struct { ${crossingType(low, result.layout)} value; } ok;`,
                    ...(error
                        ? [`        struct { ${crossingType(low, error)} error; } declared;`]
                        : []),
                    '        lm_failure failure;',
                    '    } as;',
                    `} ${outcomeName(symbol)};`,
                ].join('\n'),
            };
        }),
        {
            apart: true,
            comment: `${operations.length ? 'What the host does for the program. ' : ''}The context is borrowed for as long as the instance lives.`,
            text: ['typedef struct {', '    void *context;', ...members, '} lm_host;'].join('\n'),
        },
    ];
}

/** The function that the program calls for a hosted operation, with the lenses of one wrapper. */
export function addHostedOperation(
    low: CLowering,
    w: Extract<ConcreteWrapper, { kind: 'host' }>,
): void {
    const { layout: layoutOf, onlyCase } = low.layouts;
    const { caseMember, natives, refs, returns, tagValue, type } = low.names;
    const { cc, returning, zero } = low.code;
    const operation = low.operations!.get(w.definition)!;
    const abi = low.layouts.abi(w.abi);
    const name = `native${natives.size}`;
    natives.set(w.id, name);
    /** The handle in the resource `value`. */
    const handle = (value: string, id: string): string => {
        if (!onlyCase(id)) return unsupported('A resource needs a layout with one case');
        return `${value}as.${caseMember(id, 0)}`;
    };
    refs.within(name, () => {
        const signature = cText`${returns(abi)} ${name}(void *environment${abi.arguments.map((id, n) => cText`, ${type(id)} arg${n}`).join('')})`;
        low.registry.declarations.push(new Declaration(name, signature + ';'));
        const before: Statement[] = [];
        const after: Statement[] = [];
        const passed = operation.parameters.map(({ how, layout }, n) => {
            const argument = `arg${n}`;
            const id = abi.arguments[n]!;
            const lens = layoutOf(id).fields.some((f) => f.name === 'restore');
            if (how === 'handle')
                return lens
                    ? handle(`${argument}.read->`, lentLayout(low, id))
                    : handle(`${argument}.`, id);
            if (how === 'lent') drop(low, { expression: argument, layout: id }, after);
            if (how !== 'lens') return argument;
            if (layoutOf(id).fields.some((f) => f.name === 'read')) return `${argument}.read`;
            // A lens on a tuple may have its items apart, but the host is lent one variable.
            const whole = `whole${n}`;
            before.push(cc`${type(layout!)} ${whole} = ${readLens(low, argument, id, layout!)};`);
            flush(low, argument, id, { expression: whole, layout: layout! }, after);
            return `&${whole}`;
        });
        const declared = operation.error ? ' && status != LM_STATUS_DECLARED_ERROR' : '';
        const made = 'out.as.ok.value';
        const result =
            layoutOf(abi.result).kind === 'unit'
                ? zero(abi.result)
                : operation.result.layout !== undefined
                  ? made
                  : onlyCase(abi.result)
                    ? cc`(${type(abi.result)}){.tag = ${tagValue(abi.result, 0)}, .as.${caseMember(abi.result, 0)} = ${made}}`
                    : unsupported('A resource needs a layout with one case');
        const body: Statement[] = [
            '(void)environment;',
            'lm_instance *instance = lm_current();',
            ...before,
            `${outcomeName(operation.symbol)} out = {0};`,
            'jmp_buf *jump = instance->jump;',
            'instance->jump = NULL;',
            `lm_status status = instance->host.${operation.symbol}(instance->host.context${passed.map((a) => `, ${a}`).join('')}, &out);`,
            'instance->jump = jump;',
            'if (status == LM_STATUS_FATAL) lm_boundary_host_fail(out.as.failure);',
            {
                head: `if (status != LM_STATUS_OK${declared})`,
                body: ['lm_boundary_fail("invalid-value", "invalid host outcome status");'],
            },
            ...after,
            ...(operation.error
                ? [
                      {
                          head: 'if (status == LM_STATUS_DECLARED_ERROR)',
                          body: [
                              cc`return (${returns(abi)}){.failed = true, .as.error = out.as.declared.error};`,
                          ],
                      },
                  ]
                : []),
            cc`return ${returning(abi, result)};`,
        ];
        low.registry.helpers.push({ name, signature, body });
    });
}
