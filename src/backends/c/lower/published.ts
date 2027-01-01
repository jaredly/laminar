/**
 * The types that a host shares with the program (ABI 3) in C: their declarations, which `program.c`
 * and the host both compile against, and the helpers for their values. `src/backend/boundary-published.ts`
 * says which types they are, and what each is named after.
 */
import type {
    CrossingTypes,
    ReferenceEntry,
    ReferenceOperation,
} from '@/src/backend/boundary-plan.ts';
import {
    describeType,
    publish as publishTypes,
    type Field,
    type FunctionView,
    type Published as SharedPublished,
    type PublishedDeclaration,
    type RecordView,
} from '@/src/backend/boundary-published.ts';
import type { ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';
import type { WireTypeId } from '@/src/boundary/types.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { CNames, cScalars } from '../names.ts';
import { builderMember, stringType } from '../strings.ts';
import type { Statement, TranslationUnit } from '../syntax.ts';
import { unsupported, type Layouts } from './layouts.ts';
import type { CLowering } from './module.ts';
import type { PublishedNames } from './names.ts';
import { drop, duplicate, shareValue } from './ownership.ts';

/** Names of the header that are not of a type: no type's name may be one of them. */
const fixedNames = [
    ...['instance', 'status', 'failure', 'host', 'create', 'destroy', 'begin', 'end', 'code'].map(
        (name) => `lm_${name}`,
    ),
    ...['OK', 'DECLARED_ERROR', 'FATAL', 'LIFECYCLE_ERROR'].map((name) => `LM_STATUS_${name}`),
    'LM_ABI_FINGERPRINT',
];

/** What `publish` finds, with the C program's own name for a string, and the members of all unions. */
export type Published = SharedPublished & PublishedNames;

/** The outcome type of the entry or the hosted operation with this symbol. */
export const outcomeName = (symbol: string): string => `lm_${symbol}_outcome`;

export function publish(
    layouts: Layouts,
    {
        crossing,
        entries,
        operations,
    }: {
        crossing: CrossingTypes;
        entries: readonly Pick<ReferenceEntry, 'symbol'>[];
        operations: readonly Pick<ReferenceOperation, 'symbol'>[];
    },
): Published {
    const shared = publishTypes(layouts, crossing, {
        fixed: [
            ...fixedNames,
            ...entries.map(({ symbol }) => symbol),
            ...[...entries, ...operations].map(({ symbol }) => outcomeName(symbol)),
        ],
        declares: (l) => l.kind === 'string' || !isScalarStorage(l.kind),
        type: (readable) => `lm_${readable}`,
        constant: (type, name) => `LM_${type.slice('lm_'.length)}_${name}`,
        member: (name) => name,
        names: (reserved) => new CNames(reserved),
        members: () => new CNames(),
        unsupported,
    });
    // The type names of the program itself: a string is `String` there.
    const strings = shared.layouts.filter((l) => l.kind === 'string').map((l) => l.id);
    return {
        ...shared,
        types: new Map([...shared.types, ...strings.map((id) => [id, cScalars.string] as const)]),
        reserved: [...shared.members.values()].flat(),
    };
}

/** The program's own names for what the header declares. */
export const publishedAliases = (published: Published): string[] =>
    published.layouts.some((l) => l.kind === 'string')
        ? [`typedef struct ${stringType} ${stringType};`, `typedef lm_String ${cScalars.string};`]
        : [];

/** The declarations of the published types, which come before every use of them. */
export function declarePublished(low: CLowering, published: Published): PublishedDeclaration[] {
    const { tagValue } = low.names;
    const type = hostType(low);
    const structs = published.layouts.filter((l) => l.kind !== 'string');
    const declaration = (l: ConcreteLayout): PublishedDeclaration[] => {
        if (l.kind === 'unit')
            return [{ text: `struct ${type(l.id)} { unsigned char inhabitant; };` }];
        if (l.kind === 'vector')
            return [
                {
                    text: `struct ${type(l.id)} { ${type(low.layouts.element(l.id))} *elements; size_t length; size_t capacity; };`,
                },
            ];
        if (l.kind === 'string_builder')
            return [{ text: `struct ${type(l.id)} { ${builderMember} };` }];
        if (l.origin.kind === 'callable') {
            const code = l.fields.slice(1).map((f) => `    lm_code ${f.name};`);
            const text = block(`struct ${type(l.id)}`, ['    void *environment;', ...code]);
            // One that only an opaque type holds is never apart from it.
            const comment = published.views.has(l.id)
                ? describeType(published, l.id, (n) => `item${n}`)
                : 'A function that an opaque type hides.';
            return [{ comment, text }];
        }
        if (l.kind === 'record') {
            const fields = l.fields.map((_, n) => {
                const held = (l.fields[n] as { layout: string }).layout;
                return `    ${type(held)} item${n};`;
            });
            return [{ text: block(`struct ${type(l.id)}`, fields) }];
        }
        const cases = l.fields.map((_, n) => {
            const { boxed, layout } = low.layouts.variant(l.id, n);
            const pointer = boxed ? '*' : '';
            return `        ${type(layout)} ${pointer}${published.members.get(l.id)![n]};`;
        });
        return [
            {
                text: block(
                    'enum',
                    l.fields.map((_, n) => `    ${tagValue(l.id, n)} = ${n},`),
                ),
            },
            {
                ...(published.views.has(l.id)
                    ? { comment: describeType(published, l.id, (n) => `item${n}`) }
                    : {}),
                text: block(`struct ${type(l.id)}`, [
                    '    uint32_t tag;',
                    '    union {',
                    ...cases,
                    '    } as;',
                ]),
            },
        ];
    };
    return [
        ...(structs.length === published.layouts.length
            ? []
            : [
                  {
                      comment:
                          'A string is counted UTF-8 that no one writes, with no zero at its end. The empty one is NULL.',
                      text: `typedef struct ${stringType} { size_t length; unsigned char bytes[]; } *lm_String;`,
                  },
              ]),
        ...(structs.some((l) => l.origin.kind === 'callable')
            ? [
                  {
                      comment: 'Code that only the program calls.',
                      text: 'typedef void (*lm_code)(void);',
                      apart: true as const,
                  },
              ]
            : []),
        ...group(structs.map((l) => ({ text: `typedef struct ${type(l.id)} ${type(l.id)};` }))),
        ...structs.flatMap((l): PublishedDeclaration[] => {
            const parts = declaration(l);
            return l.kind === 'union' ? group(parts) : parts;
        }),
        ...group(
            [...published.records, ...published.functions].flatMap(({ name, layout }) =>
                name === type(layout) ? [] : [{ text: `typedef ${type(layout)} ${name};` }],
            ),
        ),
    ];
}

/** `parts` after a blank line. */
const group = (parts: readonly PublishedDeclaration[]): PublishedDeclaration[] =>
    parts.map((part, n) => (n ? part : { ...part, apart: true }));

const block = (head: string, lines: readonly string[]): string =>
    [`${head} {`, ...lines, '};'].join('\n');

/** A type as the header spells it. */
export const hostType =
    (low: CLowering) =>
    (id: string): string =>
        low.layouts.layout(id).kind === 'string' ? 'lm_String' : low.names.type(id);

/** A type of a signature, where a function has the name that says how it is called. */
export const crossingType = (low: CLowering, type: WireTypeId, layout: string): string =>
    low.published!.functionName(type) ?? hostType(low)(layout);

/** The functions for published values: what the header says of them, and what the program defines. */
export type PublishedHelpers = {
    readonly header: PublishedDeclaration[];
    readonly functions: TranslationUnit['functions'];
};

/** What the host has for one way that a function crosses, by names for its `T_<suffix>`. */
type FunctionHelpers = (
    low: CLowering,
    view: FunctionView,
    name: (suffix: string) => string,
) => PublishedHelpers;

/**
 * `_share`, `_dup`, `_drop` and the constructors of every type that crosses. Each is a root, so all
 * are kept. What allocates or counts is defined in the program; the rest is inline in the header.
 */
export function publishedHelpers(
    low: CLowering,
    published: Published,
    functionHelpers: FunctionHelpers,
): PublishedHelpers {
    const { variant } = low.layouts;
    const { tagValue, use } = low.names;
    const { cc } = low.code;
    const type = hostType(low);
    const header: PublishedDeclaration[] = [];
    const functions: TranslationUnit['functions'] = [];
    /** Whether the next function is the first for its type. */
    let first = false;
    const add = (declaration: PublishedDeclaration) => {
        header.push(first ? { ...declaration, apart: true } : declaration);
        first = false;
    };
    /** Every function's name, which a field or a case may spell like another's. */
    const names = new CNames([
        ...published.fixed,
        ...published.types.values(),
        ...[...published.records, ...published.functions].map((entry) => entry.name),
        ...[...published.tags.values()].flat(),
    ]);
    const spaced = (t: string) => (t.endsWith('*') ? t : `${t} `);
    const define = (
        result: string,
        name: string,
        parameters: readonly string[],
        body: Statement[],
        comment?: string,
    ) => {
        const signature = `${spaced(result)}${names.source(name)}(${parameters.join(', ') || 'void'})`;
        add({ ...(comment ? { comment } : {}), text: `${signature};` });
        functions.push({ signature, body });
    };
    const inline = (result: string, name: string, parameters: readonly string[], value: string) =>
        add({
            text: `static inline ${spaced(result)}${names.source(name)}(${parameters.join(', ') || 'void'}) { ${result === 'void' ? '' : 'return '}${value}; }`,
        });
    const addFunction = (view: FunctionView) => {
        const made = functionHelpers(low, view, (suffix) => names.source(`${view.name}_${suffix}`));
        made.header.forEach(add);
        functions.push(...made.functions);
    };
    /** The parameters for `fields`, by names that C allows. */
    const parametersOf = (fields: readonly Field[]) => {
        const taken = new CNames(published.reserved);
        const given = fields.map((f) => taken.source(f.name));
        return { given, list: fields.map((f, n) => `${spaced(type(f.layout))}${given[n]}`) };
    };
    /** A constructor of the case `n` of `id`, whose payload is `contents` of `fields`. */
    const construct = (
        name: string,
        id: string,
        n: number,
        fields: readonly Field[],
        /** Whether the fields are together in one struct, however many there are. */
        together: boolean,
    ) => {
        const { boxed, layout: held } = variant(id, n);
        const { given, list } = parametersOf(fields);
        const contents = together ? `{${given.join(', ')}}` : given[0]!;
        const tagged = `(${type(id)}){.tag = ${tagValue(id, n)}`;
        const member = published.members.get(id)![n]!;
        if (!fields.length) return inline(type(id), name, [], `${tagged}}`);
        if (!boxed) return inline(type(id), name, list, `${tagged}, .as.${member} = ${contents}}`);
        const box = new CNames(given).source('box');
        define(type(id), name, list, [
            cc`${type(held)} *${box} = ${use('allocate_context')}(sizeof *${box});`,
            `*${box} = ${together ? `(${type(held)})${contents}` : contents};`,
            `return ${tagged}, .as.${member} = ${box}};`,
        ]);
    };
    const accessors = ({ name, layout: id, struct, fields }: RecordView) =>
        fields.forEach((f, n) => {
            const nominal = struct !== id;
            const at = nominal
                ? variant(id, 0).boxed
                    ? `value->as.${published.members.get(id)![0]}->item${n}`
                    : `value->as.${published.members.get(id)![0]}.item${n}`
                : `value->item${n}`;
            inline(`${type(f.layout)} *`, `${name}_at_${f.name}`, [`${name} *value`], `&${at}`);
        });

    for (const l of published.layouts) {
        const view = published.views.get(l.id);
        if (!view) continue;
        first = true;
        const id = l.id;
        const T = type(id);
        const dropped: Statement[] = [];
        drop(low, { expression: 'value', layout: id }, dropped);
        define(T, `${T}_share`, [`${T} value`], [cc`return ${shareValue(low, 'value', id)};`]);
        // A function is only ever shared.
        if (view.kind !== 'function')
            define(T, `${T}_dup`, [`${T} value`], [cc`return ${duplicate(low, 'value', id)};`]);
        define('void', `${T}_drop`, [`${T} value`], dropped.length ? dropped : ['(void)value;']);
        if (view.kind === 'string') {
            define(
                T,
                `${T}_make`,
                ['const char *bytes', 'size_t length'],
                [cc`return ${use('string_new')}(bytes, length);`],
                'Copies `bytes`, which must be valid UTF-8.',
            );
            inline('size_t', `${T}_length`, [`${T} value`], 'value ? value->length : 0');
            inline(
                'const char *',
                `${T}_bytes`,
                [`${T} value`],
                'value ? (const char *)value->bytes : ""',
            );
        } else if (view.kind === 'vector') {
            const element = type(view.element);
            define(
                T,
                `${T}_make`,
                [`const ${spaced(element)}*elements`, 'size_t length'],
                [
                    { head: 'if (!length)', body: [`return (${T}){0};`] },
                    {
                        head: 'if (length > SIZE_MAX / sizeof *elements)',
                        body: [cc`${use('laminar_out_of_memory')}("vector construction");`],
                    },
                    `${T} value = {.length = length, .capacity = length};`,
                    cc`value.elements = ${use('allocate_context')}(length * sizeof *elements);`,
                    'memcpy(value.elements, elements, length * sizeof *elements);',
                    'return value;',
                ],
                'Takes over the holds of the elements, and copies the array itself.',
            );
        } else if (view.kind === 'tuple') {
            const { given, list } = parametersOf(view.items);
            inline(T, `${T}_make`, list, `(${T}){${given.join(', ')}}`);
        } else if (view.kind === 'record') {
            const { record } = view;
            construct(`${T}_make`, id, 0, record.fields, true);
            accessors(record);
        } else if (view.kind === 'function') {
            published.functions.filter((f) => f.name === T).forEach(addFunction);
        } else if (view.kind === 'union')
            view.cases.forEach((c, n) =>
                construct(`${T}_make_${c.name}`, id, n, c.items, c.items.length > 1),
            );
    }
    for (const record of published.records) {
        first = true;
        const { given, list } = parametersOf(record.fields);
        const struct = type(record.struct);
        for (const helper of ['share', 'dup'])
            inline(
                record.name,
                `${record.name}_${helper}`,
                [`${record.name} value`],
                `${struct}_${helper}(value)`,
            );
        inline('void', `${record.name}_drop`, [`${record.name} value`], `${struct}_drop(value)`);
        inline(record.name, `${record.name}_make`, list, `(${record.name}){${given.join(', ')}}`);
        accessors(record);
    }
    for (const view of published.functions) {
        const struct = type(view.layout);
        if (view.name === struct) continue;
        first = true;
        if (!view.once)
            inline(
                view.name,
                `${view.name}_share`,
                [`${view.name} value`],
                `${struct}_share(value)`,
            );
        inline('void', `${view.name}_drop`, [`${view.name} value`], `${struct}_drop(value)`);
        addFunction(view);
    }
    return { header, functions };
}
