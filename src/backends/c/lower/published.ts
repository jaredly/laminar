/**
 * The types that a host shares with the program (ABI 3): their declarations, which `program.c` and
 * the host both compile against, and the helpers for their values.
 *
 * Every type of a boundary signature is published, with all that it holds. Names follow from the
 * types alone, so they change only with the types. Records have no layout of their own: two with
 * the same field types share the struct of the tuple of them, so the header has a function for
 * each field that says where it is.
 *
 * A type that crosses inside an opaque one is declared, because its size matters, but has no
 * constructors: a Laminar program could not make one either.
 */
import type {
    CrossingTypes,
    ReferenceEntry,
    ReferenceOperation,
} from '@/src/backend/boundary-plan.ts';
import { commentSafe } from '@/src/backend/boundary-wire.ts';
import { concreteOrder } from '@/src/boundary/emit/wire-plan.ts';
import type { ErrorRow, WireShape, WireTypeId } from '@/src/boundary/types.ts';
import { spellNominal } from '@/src/concrete-ir/layout-definitions.ts';
import type { ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';
import { decodeDeclarationIdentity, declaringPackage } from '@/src/frontend/identity.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { stableHash } from '@/src/stable-hash.ts';
import { typeKey } from '@/src/typed-ir/typed-ir.ts';
import { CNames, cScalars } from '../names.ts';
import { stringType } from '../strings.ts';
import type { PublishedDeclaration, Statement, TranslationUnit } from '../syntax.ts';
import { unsupported, type Layouts } from './layouts.ts';
import type { CLowering } from './module.ts';
import type { PublishedNames } from './names.ts';
import { drop, duplicate, shareValue } from './ownership.ts';

/** Names of the header that are not of a type: no type's name may be one of them. */
const fixedNames = [
    ...['instance', 'status', 'failure', 'host', 'create', 'destroy', 'begin', 'end'].map(
        (name) => `lm_${name}`,
    ),
    ...['OK', 'DECLARED_ERROR', 'FATAL', 'LIFECYCLE_ERROR'].map((name) => `LM_STATUS_${name}`),
    'LM_ABI_FINGERPRINT',
];

type Field = { name: string; layout: string };
/** A record as a host names it: its struct, and what is in each member of it. */
type RecordView = {
    /** The prefix of its functions. */
    name: string;
    /** The type a host holds: the struct itself, or the nominal type around it. */
    layout: string;
    /** The struct with the fields, in the order of its members. */
    struct: string;
    fields: Field[];
};
type CaseView = { name: string; items: Field[] };
/** What a host can do with a type, beyond holding it. */
type View =
    | { kind: 'record'; record: RecordView }
    | { kind: 'tuple'; items: Field[] }
    | { kind: 'union'; cases: CaseView[] }
    | { kind: 'vector'; element: string }
    | { kind: 'string' }
    | { kind: 'opaque' };

export type Published = PublishedNames & {
    /** Names of the header that are not of a type or its helpers. */
    readonly fixed: readonly string[];
    /** Every layout that is declared in the header, each after what it holds by value. */
    readonly layouts: readonly ConcreteLayout[];
    /** The types of values that cross, by layout. The rest are only parts of these. */
    readonly views: ReadonlyMap<string, View>;
    /** Structural records, which are other names for the struct of a tuple. */
    readonly records: readonly RecordView[];
};

/** A type as part of a C name. */
function spell(type: SemanticType): string {
    if (type.tag === 'con')
        return spellNominal(
            decodeDeclarationIdentity(type.name)?.path.join('_') ?? type.name,
            type.args.map(spell),
        ).join('_');
    if (type.tag === 'tuple')
        return type.items.length ? ['Tuple', ...type.items.map(spell)].join('_') : 'Unit';
    return unsupported('A published type has no name');
}

/** A case as a host names it. The one of a nominal record has the identity of its type. */
const caseName = (name: string): string => decodeDeclarationIdentity(name)?.path.at(-1) ?? name;

const digest = (text: string): string => stableHash(text).slice(0, 8);

/** The names of what the language has built in, which a declared type may not take. */
const builtin = new Set(['String', 'Unit']);

/** Whether only platform packages and the language declare `type`, whatever the application is. */
const ofPlatform = (type: SemanticType): boolean => {
    if (type.tag === 'tuple') return type.items.every(ofPlatform);
    if (type.tag !== 'con') return false;
    const declared = decodeDeclarationIdentity(type.name);
    return (!declared || !!declaringPackage(declared.sourceId)) && type.args.every(ofPlatform);
};

/**
 * A readable name for each of `types`. Those that would share one all get a digest of what they
 * are, so that which came first does not matter. But a type of the platform keeps its name if only
 * the application's have it too, since one host is compiled against many applications.
 */
function nameTypes(
    types: readonly {
        id: string;
        readable: string;
        /** What tells the type from others of its name. None for one that is built in. */
        identity: string | undefined;
        platform: boolean;
    }[],
) {
    const counts = { all: new Map<string, number>(), platform: new Map<string, number>() };
    const short = (name: string) =>
        name.length > 80 ? `${name.slice(0, 70)}_${digest(name)}` : name;
    for (const { readable, platform } of types)
        for (const count of platform ? [counts.all, counts.platform] : [counts.all])
            count.set(short(readable), (count.get(short(readable)) ?? 0) + 1);
    return new Map(
        types.map(({ id, readable, identity, platform }) => {
            const name = short(readable);
            const count = platform ? counts.platform : counts.all;
            const unclear = identity !== undefined && (builtin.has(name) || count.get(name)! > 1);
            return [id, `lm_${name}${unclear ? `_${digest(identity)}` : ''}`] as const;
        }),
    );
}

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
    const { layout, variant } = layouts;
    const views = new Map<string, View>();
    /** Structural records, by the id of their type. */
    const structural = new Map<WireTypeId, RecordView>();
    const seen = new Set<string>();
    const shapeOf = (type: WireTypeId): WireShape => crossing.types.nodes.get(type)!.shape;
    const fieldLayout = (id: string, n: number): string =>
        (layout(id).fields[n] as { layout: string }).layout;

    /** Finds what each type that `type` holds is in the layout `id` of it. */
    const visit = (type: WireTypeId, id: string): void => {
        const key = `${type}\0${id}`;
        if (seen.has(key)) return;
        seen.add(key);
        const shape = shapeOf(type);
        switch (shape.tag) {
            case 'record': {
                const nominal = shape.nominalId !== undefined;
                const struct = nominal ? variant(id, 0).layout : id;
                const order = concreteOrder(shape.fields.map((f) => f.name));
                const fields = order.map((name, n) => ({ name, layout: fieldLayout(struct, n) }));
                const record = { name: '', layout: id, struct, fields };
                // A record without fields is the unit value.
                if (nominal) views.set(id, { kind: 'record', record });
                else if (fields.length) {
                    structural.set(type, record);
                    if (!views.has(id))
                        views.set(id, { kind: 'tuple', items: itemsOf(id, fields.length) });
                }
                for (const [n, name] of order.entries())
                    visit(shape.fields.find((f) => f.name === name)!.type, fields[n]!.layout);
                return;
            }
            case 'union':
                return visitCases(id, shape.cases);
            case 'list': {
                const cons = layouts.tagOf(id, 'cons');
                const [head, tail] = itemsOf(variant(id, cons).layout, 2);
                views.set(id, {
                    kind: 'union',
                    cases: layout(id).fields.map((f, n) => ({
                        name: f.name,
                        items:
                            n === cons
                                ? [
                                      { ...head!, name: 'head' },
                                      { ...tail!, name: 'tail' },
                                  ]
                                : [],
                    })),
                });
                return visit(shape.element, head!.layout);
            }
            case 'vector':
                views.set(id, { kind: 'vector', element: layouts.element(id) });
                return visit(shape.element, layouts.element(id));
            case 'bytes':
                views.set(id, { kind: 'vector', element: layouts.element(id) });
                return;
            case 'tuple':
                views.set(id, { kind: 'tuple', items: itemsOf(id, shape.items.length) });
                return shape.items.forEach((item, n) => visit(item, fieldLayout(id, n)));
            case 'opaque':
                if (!isScalarStorage(layout(id).kind)) views.set(id, { kind: 'opaque' });
                return;
            case 'string':
                views.set(id, { kind: 'string' });
                return;
            case 'fn':
            case 'resource':
                return unsupported(`A ${shape.tag} has no published layout`);
        }
    };
    const itemsOf = (id: string, count: number): Field[] =>
        Array.from({ length: count }, (_, n) => ({ name: `item${n}`, layout: fieldLayout(id, n) }));
    const visitCases = (id: string, cases: ErrorRow['cases']): void => {
        const found = new Map<string, Field[]>();
        for (const { name, payload } of cases) {
            const held = variant(id, layouts.tagOf(id, name)).layout;
            const items =
                payload.length === 1
                    ? [{ name: 'item0', layout: held }]
                    : itemsOf(held, payload.length);
            found.set(name, items);
        }
        views.set(id, {
            kind: 'union',
            // In the order of the tags.
            cases: layout(id).fields.map((f) => ({ name: f.name, items: found.get(f.name)! })),
        });
        for (const { name, payload } of cases)
            payload.forEach((type, n) => visit(type, found.get(name)![n]!.layout));
    };
    crossing.values.forEach(({ type, layout }) => visit(type, layout));
    crossing.errors.forEach(({ row, layout }) => visitCases(layout, row.cases));

    // All that the program lays out for these types, whether or not a host may look at it.
    const reached = new Set<string>();
    const reach = (id: string): void => {
        if (reached.has(id)) return;
        reached.add(id);
        for (const f of layout(id).fields)
            if (f.kind === 'code' || !f.layout) unsupported('A function has no published layout');
            else reach(f.layout);
    };
    [...crossing.values, ...crossing.errors].forEach((entry) => reach(entry.layout));
    const unsorted = layouts.program.layouts.filter(
        (l) => reached.has(l.id) && (l.kind === 'string' || !isScalarStorage(l.kind)),
    );

    const names = nameTypes([
        ...unsorted.map((l) => {
            if (l.origin.kind !== 'data') return unsupported('A published layout is not of data');
            const { type } = l.origin;
            const own = l.kind === 'string' || l.kind === 'unit';
            return {
                id: l.id,
                readable: spell(type),
                identity: own ? undefined : typeKey(type),
                platform: ofPlatform(type),
            };
        }),
        ...[...structural].map(([type, { fields }]) => ({
            id: type,
            readable: ['Record', ...fields.map((f) => f.name)].join('_'),
            identity: type,
            platform: false,
        })),
    ]);
    // Names from different types and members can still meet, as those of a type `A_B` and of `A(B)`.
    const fixed = [
        ...fixedNames,
        ...entries.map(({ symbol }) => symbol),
        ...[...entries, ...operations].map(({ symbol }) => outcomeName(symbol)),
    ];
    const api = new CNames(fixed);
    const claimed = new Map([...names].map(([id, name]) => [id, api.source(name)]));
    // By name, so that a type more or less leaves the rest of the header as it was.
    const declared: ConcreteLayout[] = [];
    const placed = new Set<string>();
    const place = (l: ConcreteLayout | undefined): void => {
        if (!l || placed.has(l.id)) return;
        placed.add(l.id);
        for (const f of l.fields) if (f.kind === 'value') place(byId.get(f.layout));
        declared.push(l);
    };
    const byId = new Map(unsorted.map((l) => [l.id, l]));
    [...unsorted].sort((a, b) => (claimed.get(a.id)! < claimed.get(b.id)! ? -1 : 1)).forEach(place);
    const types = new Map(declared.map((l) => [l.id, claimed.get(l.id)!]));
    const unions = declared.filter((l) => l.kind === 'union');
    const tags = new Map(
        unions.map((l) => [
            l.id,
            l.fields.map((f) =>
                api.source(`LM_${types.get(l.id)!.slice('lm_'.length)}_${caseName(f.name)}`),
            ),
        ]),
    );
    const members = new Map(
        unions.map((l) => {
            const member = new CNames();
            return [l.id, l.fields.map((f) => member.source(caseName(f.name)))];
        }),
    );
    for (const [id, view] of views) if (view.kind === 'record') view.record.name = types.get(id)!;
    for (const [type, record] of structural) record.name = claimed.get(type)!;
    // The type names of the program itself: a string is `String` there.
    const strings = declared.filter((l) => l.kind === 'string').map((l) => l.id);
    return {
        fixed,
        layouts: declared,
        views,
        records: [...structural.values()].sort((a, b) => (a.name < b.name ? -1 : 1)),
        types: new Map([...types, ...strings.map((id) => [id, cScalars.string] as const)]),
        tags,
        members,
        reserved: [...members.values()].flat(),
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
                ...(published.views.has(l.id) ? { comment: describeUnion(published, l.id) } : {}),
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
        ...group(structs.map((l) => ({ text: `typedef struct ${type(l.id)} ${type(l.id)};` }))),
        ...structs.flatMap((l): PublishedDeclaration[] => {
            const parts = declaration(l);
            return l.kind === 'union' ? group(parts) : parts;
        }),
        ...group(
            published.records.map(({ name, layout }) => ({
                text: `typedef ${type(layout)} ${name};`,
            })),
        ),
    ];
}

/** `parts` after a blank line. */
const group = (parts: readonly PublishedDeclaration[]): PublishedDeclaration[] =>
    parts.map((part, n) => (n ? part : { ...part, apart: true }));

const block = (head: string, lines: readonly string[]): string =>
    [`${head} {`, ...lines, '};'].join('\n');

/** The cases of a union that a host reads, or the fields of a record. */
function describeUnion(published: Published, id: string): string {
    const view = published.views.get(id)!;
    const list = (fields: readonly Field[]) =>
        fields.map((f, n) => (f.name === `item${n}` ? f.name : `item${n} is ${f.name}`)).join(', ');
    return commentSafe(
        view.kind === 'record'
            ? `A record: ${list(view.record.fields) || 'no fields'}.`
            : view.kind === 'union'
              ? `Cases: ${view.cases.map((c) => (c.items.length ? `${c.name}(${list(c.items)})` : c.name)).join(', ')}.`
              : 'Opaque in Laminar: hold it and pass it on, and do not look inside.',
    );
}

/** A type as the header spells it. */
export const hostType =
    (low: CLowering) =>
    (id: string): string =>
        low.layouts.layout(id).kind === 'string' ? 'lm_String' : low.names.type(id);

/** The functions for published values: what the header says of them, and what the program defines. */
export type PublishedHelpers = {
    readonly header: PublishedDeclaration[];
    readonly functions: TranslationUnit['functions'];
};

/**
 * `_share`, `_dup`, `_drop` and the constructors of every type that crosses. Each is a root, so all
 * are kept. What allocates or counts is defined in the program; the rest is inline in the header.
 */
export function publishedHelpers(low: CLowering, published: Published): PublishedHelpers {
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
    return { header, functions };
}
