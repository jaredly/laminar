/**
 * The entries of a boundary that passes the program's own values (ABI 3). Each is a public
 * function that calls the program's code with the host's arguments as they are, and puts the
 * result or the error into an outcome. Nothing is converted, copied or dropped: a plain argument
 * is lent for the call, a `mut ~T` argument is a pointer to the host's variable, which the program
 * writes where it is, and what comes back is a hold of the host's.
 *
 * What an entry does around the call is only for the instance: it is entered and current while
 * the program runs, and a fault jumps back here and ends it.
 */
import type { ReferenceEntry } from '@/src/backend/boundary-plan.ts';
import type { PublishedDeclaration } from '@/src/backend/boundary-published.ts';
import type { ConcreteABI, ConcreteCode } from '@/src/concrete-ir/concrete-ir.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { CNames } from '../names.ts';
import type { Statement, TranslationUnit } from '../syntax.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';
import { shareValue } from './ownership.ts';
import { crossingType, hostType, outcomeName } from './published.ts';

type CFunction = TranslationUnit['functions'][number];

/** The entry points of the boundary, for the header and the program. */
export function referenceEntries(
    low: CLowering,
    entries: readonly ReferenceEntry[],
): { header: PublishedDeclaration[]; functions: CFunction[] } {
    const header: PublishedDeclaration[] = [];
    const functions: CFunction[] = [];
    const { program } = low.layouts;
    const { refs, use } = low.names;
    entries.forEach((entry, n) => {
        const code = program.code.find((c) => c.id === program.entries[n])!;
        use(entry.symbol);
        const abi = low.layouts.abi(code.abi);
        header.push(...declareEntry(low, entry, abi));
        functions.push(refs.within(entry.symbol, () => defineEntry(low, entry, abi, code)));
    });
    return { header, functions };
}

/** What the host passes for each parameter. */
const parameterTypes = (low: CLowering, entry: ReferenceEntry, abi: ConcreteABI): string[] =>
    abi.arguments.map((id, n) => {
        const how = entry.parameters[n]!;
        if (how === 'handle') return 'uint64_t';
        const whole = how === 'lens' ? lentLayout(low, id) : id;
        const type = crossingType(low, entry.types.parameters[n]!, whole);
        return how === 'lens' ? `${type} *` : type;
    });

/** The declaration of a parameter `name`. */
export const named = (type: string, name: string): string =>
    type.endsWith('*') ? type + name : `${type} ${name}`;

/** The layout of the variable that the thin lens layout `id` is on, whole. */
export function lentLayout(low: CLowering, id: string): string {
    const read = low.layouts.layout(id).fields.find((f) => f.name === 'read');
    if (read?.kind !== 'pointer' || !read.layout)
        return unsupported('Expected a lens on one variable');
    return read.layout;
}

/** The outcome type and the prototype, as the host sees them. */
function declareEntry(
    low: CLowering,
    entry: ReferenceEntry,
    abi: ConcreteABI,
): PublishedDeclaration[] {
    const { symbol } = entry;
    const type = hostType(low);
    const outcome = outcomeName(symbol);
    const parameters = parameterTypes(low, entry, abi).map((t, n) => `, ${named(t, `a${n}`)}`);
    const scalar = (id: string) => isScalarStorage(low.layouts.layout(id).kind);
    const given = abi.arguments.flatMap((id, n) =>
        entry.parameters[n] === 'given' && !scalar(id) ? [`a${n}`] : [],
    );
    const lent = abi.arguments.flatMap((_, n) => (entry.parameters[n] === 'lens' ? [`a${n}`] : []));
    const notes = [
        ...(given.length ? [`Takes ${given.join(' and ')} from the host.`] : []),
        ...(lent.length ? [`Writes through ${lent.join(' and ')}.`] : []),
        ...(entry.alone && !scalar(abi.result) ? ['The result is alone.'] : []),
    ];
    return [
        {
            apart: true,
            text: [
                `typedef struct ${outcome} {`,
                '    lm_status status;',
                '    union {',
                `        struct { ${crossingType(low, entry.types.result, abi.result)} value; } ok;`,
                ...(abi.error ? [`        struct { ${type(abi.error)} error; } declared;`] : []),
                '        lm_failure failure;',
                '    } as;',
                `} ${outcome};`,
            ].join('\n'),
        },
        {
            ...(notes.length ? { comment: notes.join(' ') } : {}),
            text: `lm_status ${symbol}(lm_instance *instance${parameters.join('')}, ${outcome} *out);`,
        },
    ];
}

function defineEntry(
    low: CLowering,
    entry: ReferenceEntry,
    abi: ConcreteABI,
    code: ConcreteCode,
): CFunction {
    const { codes, package: names, returns, use } = low.names;
    const { symbol } = entry;
    const outcome = outcomeName(symbol);
    // The entry calls the program's functions, so its own names must not hide one.
    const local = new CNames(names.taken);
    const instance = local.source('instance');
    const parameters = parameterTypes(low, entry, abi).map((type, n) => ({
        type,
        name: local.source(`a${n}`),
    }));
    const out = local.source('out');
    const jump = local.source('jump');
    const previous = local.source('previous');
    const made = local.source('made');
    const leave = (status: string, failed: 0 | 1): Statement[] => [
        `${out}->status = ${status};`,
        `${instance}->jump = NULL;`,
        `lm_set_current(${previous});`,
        `lm_complete(${instance}, ${failed});`,
        `return ${status};`,
    ];
    const cells: Statement[] = [];
    const given = parameters.map(({ name }, n) => {
        const layout = abi.arguments[n]!;
        const how = entry.parameters[n]!;
        if (how === 'lens') return `(${low.names.type(layout)}){.read = ${name}}`;
        if (how === 'handle') return resourceLens(low, layout, name, local.source('cell'), cells);
        // Code borrows what its signature lends. If it takes one, it gets a hold of its own.
        return how === 'given' || abi.borrowed?.includes(n) ? name : shareValue(low, name, layout);
    });
    const lent = parameters.filter((_, n) => entry.parameters[n] === 'lens');
    const needed = [instance, out, ...lent.map(({ name }) => name)];
    const body: Statement[] = [
        {
            // Entering is last, since it is what has to be undone.
            head: `if (${needed.map((name) => `!${name} || `).join('')}!lm_enter(${instance}))`,
            body: [
                {
                    head: `if (${out})`,
                    body: [
                        `${out}->status = LM_STATUS_LIFECYCLE_ERROR;`,
                        `${out}->as.failure = (lm_failure){"lifecycle", "entry is not available"};`,
                    ],
                },
                'return LM_STATUS_LIFECYCLE_ERROR;',
            ],
        },
        `lm_instance *${previous} = lm_current();`,
        `lm_set_current(${instance});`,
        `jmp_buf ${jump};`,
        `${instance}->jump = &${jump};`,
        {
            head: `if (setjmp(${jump}))`,
            body: [`${out}->as.failure = ${instance}->pending;`, ...leave('LM_STATUS_FATAL', 1)],
        },
        ...cells,
        `${returns(abi)} ${made} = ${use(codes.get(code.id)!)}(NULL${given.map((a) => `, ${a}`).join('')});`,
        ...(abi.error
            ? [
                  {
                      head: `if (${made}.failed)`,
                      body: [
                          `${out}->as.declared.error = ${made}.as.error;`,
                          ...leave('LM_STATUS_DECLARED_ERROR', 0),
                      ],
                  },
              ]
            : []),
        `${out}->as.ok.value = ${made}${abi.error ? '.as.ok' : ''};`,
        ...leave('LM_STATUS_OK', 0),
    ];
    const list = parameters.map(({ type, name }) => `, ${named(type, name)}`).join('');
    return {
        name: symbol,
        signature: `lm_status ${symbol}(lm_instance *${instance}${list}, ${outcome} *${out})`,
        body,
    };
}

/** The lens `id` on a resource, in the local `cell` that holds its `handle` for the call. */
function resourceLens(
    low: CLowering,
    id: string,
    handle: string,
    cell: string,
    body: Statement[],
): string {
    const { caseMember, tagValue, type } = low.names;
    const held = lentLayout(low, id);
    if (!low.layouts.onlyCase(held)) return unsupported('A resource needs a layout with one case');
    body.push(
        `${type(held)} ${cell} = {.tag = ${tagValue(held, 0)}, .as.${caseMember(held, 0)} = ${handle}};`,
    );
    return `(${type(id)}){.read = &${cell}}`;
}
