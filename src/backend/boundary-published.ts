/**
 * The types that a host shares with the program (ABI 3), for each language that publishes the
 * layouts of concrete programs: which they are, what a host may do with each, and their names.
 *
 * Every type of a boundary signature is published, with all that it holds. Names follow from the
 * types alone, so they change only with the types. Records have no layout of their own: two with
 * the same field types share the struct of the tuple of them, so a host is given a function for
 * each field that says where it is.
 *
 * A function is a record of code that only the program looks into. A host has functions that call
 * one and that make one from its own code, for each way that a type of the boundary passes the
 * arguments: types that differ only there share the record.
 *
 * A type that crosses inside an opaque one is declared, because its size matters, but has no
 * constructors: a Laminar program could not make one either.
 */
import type { CrossingTypes } from '@/src/backend/boundary-plan.ts';
import { commentSafe } from '@/src/backend/boundary-wire.ts';
import type { NameAllocator } from '@/src/backend/names.ts';
import { structureKey } from '@/src/keys.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { concreteOrder } from '@/src/boundary/emit/wire-plan.ts';
import type {
    ErrorRow,
    WireFunctionShape,
    WireSignature,
    WireShape,
    WireTypeId,
} from '@/src/boundary/types.ts';
import type {
    ConcreteLayout,
    ConcreteProgram,
    PublishedFunction,
} from '@/src/concrete-ir/concrete-ir.ts';
import { spellNominal } from '@/src/concrete-ir/layout-definitions.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';
import { decodeDeclarationIdentity, declaringPackage } from '@/src/frontend/identity.ts';
import { stableHash } from '@/src/stable-hash.ts';
import { typeKey } from '@/src/typed-ir/typed-ir.ts';

/** The names of the layouts that a host sees, which do not depend on the rest of the program. */
export type PublishedNames = {
    readonly types: ReadonlyMap<string, string>;
    /** The constant of each case of a union. */
    readonly tags: ReadonlyMap<string, readonly string[]>;
    /** The member that holds each case of a union. */
    readonly members: ReadonlyMap<string, readonly string[]>;
};

/** One declaration that a host has, with what is only said to its reader kept apart. */
export type PublishedDeclaration = {
    readonly comment?: string;
    readonly text: string;
    /** Whether a blank line comes first. */
    readonly apart?: true;
};

/** What a target knows of its layouts. */
type PublishedLayouts = {
    readonly program: ConcreteProgram;
    layout(id: string): ConcreteLayout;
    variant(id: string, n: number): { layout: string };
    tagOf(id: string, name: string): number;
    element(id: string): string;
};

/** How a language spells what is published. */
export type PublishedSpelling = {
    /** Names of the interface that are not of a type: no type's name may be one of them. */
    readonly fixed: readonly string[];
    /** Whether a layout has a declaration of its own. */
    declares(l: ConcreteLayout): boolean;
    /** A type's name, from a readable one. */
    type(readable: string): string;
    /** The constant of a case, from the name of its type. */
    constant(type: string, name: string): string;
    /** The member that holds a case. */
    member(name: string): string;
    /** The namespace of the interface, which has `reserved` already. */
    names(reserved: readonly string[]): NameAllocator;
    /** The namespace of the members of one union. */
    members(): NameAllocator;
    unsupported(message: string): never;
};

/** A part of a value that a host names, and its layout. */
export type Field = { name: string; layout: string };
/** A record as a host names it: its struct, and what is in each member of it. */
export type RecordView = {
    /** Its name, which those of its functions start with. */
    name: string;
    /** The type a host holds: the struct itself, or the nominal type around it. */
    layout: string;
    /** The struct with the fields, in the order of its members. */
    struct: string;
    fields: Field[];
};
/** A function type as a host uses it: a name for the record, and what crosses in a call. */
export type FunctionView = {
    /** Its name, which those of its functions start with. It is the record's own if it can be. */
    name: string;
    layout: string;
    /** It is called at most once, which ends the hold on it. */
    once: boolean;
    call: NonNullable<PublishedFunction['call']>;
    /** What its parameters and its result are. */
    types: WireSignature;
};
export type CaseView = { name: string; items: Field[] };
/** What a host can do with a type, beyond holding it. */
export type View =
    | { kind: 'record'; record: RecordView }
    | { kind: 'tuple'; items: Field[] }
    | { kind: 'union'; cases: CaseView[] }
    | { kind: 'vector'; element: string }
    | { kind: 'string' }
    | { kind: 'function' }
    | { kind: 'opaque' };

export type Published = PublishedNames & {
    /** Names of the interface that are not of a type or its helpers. */
    readonly fixed: readonly string[];
    /** Every layout that is declared for the host, each after what it holds by value. */
    readonly layouts: readonly ConcreteLayout[];
    /** The types of values that cross, by layout. The rest are only parts of these. */
    readonly views: ReadonlyMap<string, View>;
    /** Structural records, which are other names for the struct of a tuple. */
    readonly records: readonly RecordView[];
    /** Each way that a function crosses. */
    readonly functions: readonly FunctionView[];
    /**
     * The name of a function type where a signature has it. Another name of the record would do, but
     * this one says how the function is called. None for other types.
     */
    functionName(type: WireTypeId): string | undefined;
};

/** A type as part of a name. How a function takes its arguments is left out, except for lenses. */
function spell(type: SemanticType): string {
    if (type.tag === 'con')
        return spellNominal(
            decodeDeclarationIdentity(type.name)?.path.join('_') ?? type.name,
            type.args.map(spell),
        ).join('_');
    if (type.tag === 'tuple')
        return type.items.length ? ['Tuple', ...type.items.map(spell)].join('_') : 'Unit';
    if (type.tag === 'fn')
        return [
            'Fn',
            ...type.args.map((a) => (a.tag === 'flow' ? `ref_${spell(a.read)}` : spell(a.value))),
            'to',
            spell(type.result.tag === 'flow' ? type.result.read : type.result.value),
        ].join('_');
    throw Error('A published type has no name');
}

/** `spell` for the way that a function crosses, which is the same if no part has to be alone. */
const spellCall = (type: SemanticType & { tag: 'fn' }, once: boolean, call: FunctionView['call']) =>
    [
        once ? 'Once' : 'Fn',
        ...type.args.map((a, n) =>
            a.tag === 'flow'
                ? `ref_${spell(a.read)}`
                : `${call.parameters[n]!.how === 'given' ? 'mut_' : ''}${spell(a.value)}`,
        ),
        'to',
        ...(call.result.alone ? ['mut'] : []),
        type.result.tag === 'plain' ? spell(type.result.value) : '',
    ].join('_');

/** A case as a host names it. The one of a nominal record has the identity of its type. */
const caseName = (name: string): string => decodeDeclarationIdentity(name)?.path.at(-1) ?? name;

const digest = (text: string): string => stableHash(text).slice(0, 8);

/** The names of what the language has built in, which a declared type may not take. */
const builtin = ['String', 'Unit'];

/** Whether only platform packages and the language declare `type`, whatever the application is. */
const ofPlatform = (type: SemanticType): boolean => {
    if (type.tag === 'tuple') return type.items.every(ofPlatform);
    if (type.tag === 'fn')
        return [...type.args, type.result].every((flow) =>
            ofPlatform(flow.tag === 'flow' ? flow.read : flow.value),
        );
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
    spelling: PublishedSpelling,
) {
    const taken = new Set([...builtin.map(spelling.type), ...spelling.fixed]);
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
            const unclear =
                identity !== undefined && (taken.has(spelling.type(name)) || count.get(name)! > 1);
            return [id, spelling.type(unclear ? `${name}_${digest(identity)}` : name)] as const;
        }),
    );
}

export function publish(
    layouts: PublishedLayouts,
    crossing: CrossingTypes,
    spelling: PublishedSpelling,
): Published {
    const { layout, variant } = layouts;
    const { unsupported } = spelling;
    const views = new Map<string, View>();
    /** Structural records, by the id of their type. */
    const structural = new Map<WireTypeId, RecordView>();
    /** Each way that a function crosses, by what tells them apart, and its type. */
    const functions = new Map<string, { view: FunctionView; type: PublishedFunction['type'] }>();
    const functionTypes = new Map<WireTypeId, FunctionView>();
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
            case 'fn': {
                const { type: semantic, call } = calledAs(shape, id);
                const types = {
                    parameters: shape.parameters.map((p) => p.type),
                    result: shape.result.type,
                };
                const view = { name: '', layout: id, once: shape.kind === 'once', call, types };
                const hows = call.parameters.map((p) => p.how);
                const way = structureKey([id, view.once, hows, call.result.alone]);
                if (!functions.has(way)) functions.set(way, { view, type: semantic });
                functionTypes.set(type, functions.get(way)!.view);
                views.set(id, { kind: 'function' });
                shape.parameters.forEach((p, n) => visit(p.type, call.parameters[n]!.layout));
                return visit(shape.result.type, call.result.layout);
            }
            case 'resource':
                return unsupported(`A ${shape.tag} has no published layout`);
        }
    };
    /** Nothing has to be alone in a scalar, whatever its type says. */
    const scalar = (id: string): boolean => {
        const { kind } = layout(id);
        return kind === 'unit' || (kind !== 'string' && isScalarStorage(kind));
    };
    /** What the program says of calls of a function of this shape in the record `id`. */
    const calledAs = (shape: WireFunctionShape, id: string) => {
        const how = { owned: 'given', shared: 'lent', borrowed: 'lens' } as const;
        for (const { type, layout, call } of layouts.program.publishedFunctions ?? []) {
            if (layout !== id || !call || call.parameters.length !== shape.parameters.length)
                continue;
            const parameters = call.parameters.map((p) =>
                p.how === 'given' && scalar(p.layout) ? { ...p, how: 'lent' as const } : p,
            );
            const alone = shape.result.ownership === 'owned' && !scalar(call.result.layout);
            const same = shape.parameters.every(({ ownership }, n) => {
                const { how: passed, layout } = parameters[n]!;
                return (
                    passed === (ownership === 'owned' && scalar(layout) ? 'lent' : how[ownership])
                );
            });
            if (same)
                return { type, call: { ...call, parameters, result: { ...call.result, alone } } };
        }
        return unsupported('A function that crosses has no call for its host');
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
        if (layout(id).origin.kind === 'callable') return;
        for (const f of layout(id).fields)
            if (f.kind === 'code' || !f.layout) unsupported('A published layout holds code');
            else reach(f.layout);
    };
    [...crossing.values, ...crossing.errors].forEach((entry) => reach(entry.layout));
    // What only passes through a function's calls.
    for (const { view } of functions.values())
        [...view.call.parameters, view.call.result].forEach((part) => reach(part.layout));
    const unsorted = layouts.program.layouts.filter(
        (l) => reached.has(l.id) && spelling.declares(l),
    );

    /** The type that a layout is named after. Records of functions may have several. */
    const typeOf = (id: string): SemanticType => {
        const { origin } = layout(id);
        if (origin.kind === 'data') return origin.type;
        if (origin.kind === 'aggregate') return { tag: 'tuple', items: origin.items.map(typeOf) };
        const [first] = (layouts.program.publishedFunctions ?? [])
            .filter((f) => f.layout === id)
            // One that crosses comes first, and then the order of their names.
            .map((f) => ({ type: f.type, order: `${f.call ? 0 : 1}${spell(f.type)}` }))
            .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
        return first?.type ?? unsupported('A published layout is not of data');
    };
    const ways = [...functions].map(([key, { view, type }]) => {
        const readable = spellCall(type, view.once, view.call);
        return { key, view, type, readable, own: readable === spell(typeOf(view.layout)) };
    });
    const names = nameTypes(
        [
            ...unsorted.map((l) => {
                const type = typeOf(l.id);
                // A function that only an opaque type holds takes no name from one that crosses.
                const hidden = l.origin.kind === 'callable' && !views.has(l.id);
                const own = l.kind === 'string' || l.kind === 'unit';
                return {
                    id: l.id,
                    readable: hidden ? `Hidden_${spell(type)}` : spell(type),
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
            ...ways
                .filter((way) => !way.own)
                .map(({ key, type, readable }) => ({
                    id: key,
                    readable,
                    identity: `${readable} ${typeKey(type)}`,
                    platform: ofPlatform(type),
                })),
        ],
        spelling,
    );
    // Names from different types and members can still meet, as those of a type `A_B` and of `A(B)`.
    const api = spelling.names(spelling.fixed);
    const claimed = new Map([...names].map(([id, name]) => [id, api.source(name)]));
    // By name, so that a type more or less leaves the rest of the interface as it was.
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
            l.fields.map((f) => api.source(spelling.constant(types.get(l.id)!, caseName(f.name)))),
        ]),
    );
    const members = new Map(
        unions.map((l) => {
            const member = spelling.members();
            return [l.id, l.fields.map((f) => member.source(spelling.member(caseName(f.name))))];
        }),
    );
    for (const [id, view] of views) if (view.kind === 'record') view.record.name = types.get(id)!;
    for (const [type, record] of structural) record.name = claimed.get(type)!;
    for (const { key, view, own } of ways) view.name = claimed.get(own ? view.layout : key)!;
    const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);
    return {
        fixed: spelling.fixed,
        layouts: declared,
        views,
        records: [...structural.values()].sort(byName),
        functions: ways.map((way) => way.view).sort(byName),
        functionName: (type) => functionTypes.get(type)?.name,
        types,
        tags,
        members,
    };
}

/** What a host may know of the type `id`: the cases of a union, or the fields of a record. */
export function describeType(
    published: Published,
    id: string,
    /** The member that has part `n` of a payload or a struct. */
    member: (n: number) => string,
): string {
    const view = published.views.get(id)!;
    const list = (fields: readonly Field[]) =>
        fields
            .map((f, n) => (f.name === `item${n}` ? member(n) : `${member(n)} is ${f.name}`))
            .join(', ');
    if (view.kind === 'function')
        return 'A function: call it and pass it on with what is below, and do not look inside.';
    return commentSafe(
        view.kind === 'record'
            ? `A record: ${list(view.record.fields) || 'no fields'}.`
            : view.kind === 'union'
              ? `Cases: ${view.cases.map((c) => (c.items.length ? `${c.name}(${list(c.items)})` : c.name)).join(', ')}.`
              : 'Opaque in Laminar: hold it and pass it on, and do not look inside.',
    );
}

/** What a host has to know of a call of `view` beyond its types, in either direction. */
export const describeCall = ({ once, call }: FunctionView, scalar: (id: string) => boolean) => {
    const which = (how: string) =>
        call.parameters
            .flatMap((p, n) => (p.how === how && !scalar(p.layout) ? [`a${n}`] : []))
            .join(' and ');
    return [
        ...(once ? ['It is called at most once, which ends the hold on it.'] : []),
        ...(which('given') ? [`It is given ${which('given')}.`] : []),
        ...(which('lens') ? [`It may write through ${which('lens')}.`] : []),
        ...(call.result.alone ? ['Its result is alone.'] : []),
    ].join(' ');
};
