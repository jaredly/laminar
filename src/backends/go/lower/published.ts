/**
 * The types that a host shares with the program (ABI 3) in Go: their declarations, whose fields and
 * case constants are exported, and the functions for their values.
 * `src/backend/boundary-published.ts` says which types they are, and what each is named after.
 *
 * The declarations are part of the bindings and use nothing of the program, so they are the whole
 * interface. Only `_dup` is in the program's file, because it uses the functions of the program that
 * copy a value.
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
    type Published,
    type PublishedDeclaration,
    type RecordView,
} from '@/src/backend/boundary-published.ts';
import type { ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { exported, GoNames } from '../names.ts';
import type { GoFunction } from '../syntax.ts';
import { goText } from './code.ts';
import { unsupported, type Layouts } from './layouts.ts';
import type { GoLowering } from './module.ts';
import { duplicate } from './ownership.ts';

/** Names of the bindings that are not of a type: no type's name may be one of them. */
const fixedNames = [
    ...['Status', 'StatusOk', 'StatusDeclaredError', 'StatusFatal', 'StatusLifecycleError'],
    ...['Fatal', 'Outcome', 'Host', 'Instance', 'New', 'LmAbiFingerprint'],
];

/** The outcome type of the entry or the hosted operation with this symbol. */
export const outcomeName = (symbol: string): string => `Lm${symbol}Outcome`;

export const publish = (
    layouts: Layouts,
    crossing: CrossingTypes,
    calls: readonly Pick<ReferenceEntry | ReferenceOperation, 'symbol'>[],
): Published =>
    publishTypes(layouts, crossing, {
        fixed: [...fixedNames, ...calls.map(({ symbol }) => outcomeName(symbol))],
        // A string is Go's own.
        declares: (l) => !isScalarStorage(l.kind),
        type: exported,
        constant: (type, name) => `${type}_${name}`,
        member: exported,
        names: (reserved) => new GoNames(reserved),
        members: () => new GoNames(['Tag']),
        unsupported,
    });

/**
 * The declarations of the published types, with the functions that make and look into values, and
 * the program's `_dup` of each type that a host can hold. All are kept. None needs an instance.
 */
export function publishedTypes(
    low: GoLowering,
    published: Published,
): { declarations: PublishedDeclaration[]; functions: GoFunction[] } {
    const { layouts, names } = low;
    const { field, tagValue, type } = names;
    const declarations: PublishedDeclaration[] = [];
    /** Whether the next declaration is the first for its type. */
    let first = false;
    const add = (declaration: PublishedDeclaration) => {
        declarations.push(first ? { ...declaration, apart: true } : declaration);
        first = false;
    };
    /** Every function's name, which a field or a case may spell like another's. */
    const api = new GoNames([
        ...published.fixed,
        ...published.types.values(),
        ...published.records.map((record) => record.name),
        ...[...published.tags.values()].flat(),
    ]);
    const define = (name: string, parameters: readonly string[], result: string, value: string) =>
        add({
            text: `func ${api.source(name)}(${parameters.join(', ')}) ${result} { return ${value} }`,
        });
    const item = (n: number) => field(`item${n}`);
    const held = published.layouts.filter((l) => published.views.has(l.id));
    const copies = new Map(held.map((l) => [l.id, api.source(`${type(l.id)}_dup`)]));

    const declare = (l: ConcreteLayout): void => {
        const T = type(l.id);
        const view = published.views.get(l.id);
        const comment =
            view && (l.kind === 'union' || view.kind === 'opaque')
                ? { comment: describeType(published, l.id, item) }
                : {};
        if (l.kind === 'unit') return add({ ...comment, text: `type ${T} struct{}` });
        if (l.kind === 'vector')
            return add({ ...comment, text: `type ${T} []${type(layouts.element(l.id))}` });
        if (l.kind === 'record')
            return add({
                ...comment,
                text: struct(
                    T,
                    l.fields.map((f, n) => `${item(n)} ${type((f as { layout: string }).layout)}`),
                ),
            });
        const cases = l.fields.map((_, n) => {
            const { boxed, layout } = layouts.variant(l.id, n);
            return `${names.caseMember(l.id, n)} ${boxed ? '*' : ''}${type(layout)}`;
        });
        add({ ...comment, text: struct(T, [`${field('tag')} uint32`, ...cases]) });
        for (const n of l.fields.keys()) add({ text: `const ${tagValue(l.id, n)} uint32 = ${n}` });
    };

    /** The parameters for `fields`, by names that Go allows. */
    const parametersOf = (fields: readonly Field[]) => {
        const taken = new GoNames([], true);
        const given = fields.map((f) => taken.source(f.name));
        return { given, list: fields.map((f, n) => `${given[n]} ${type(f.layout)}`) };
    };
    /** A value of the struct `id`, whose members are `given`. */
    const together = (id: string, given: readonly string[]): string =>
        `${type(id)}{${given.map((value, n) => `${item(n)}: ${value}`).join(', ')}}`;
    /** A constructor of the case `n` of `id`, whose payload is `fields`. */
    const construct = (
        name: string,
        id: string,
        n: number,
        fields: readonly Field[],
        /** Whether the fields are together in one struct, however many there are. */
        inStruct: boolean,
    ) => {
        const { boxed, layout } = layouts.variant(id, n);
        const { given, list } = parametersOf(fields);
        const contents = inStruct ? together(layout, given) : given[0]!;
        // A case without items holds the unit value, which it needs only in a box.
        const member =
            fields.length || boxed
                ? `, ${names.caseMember(id, n)}: ${boxed ? '&' : ''}${contents}`
                : '';
        define(name, list, type(id), `${type(id)}{${field('tag')}: ${tagValue(id, n)}${member}}`);
    };
    const accessors = ({ name, layout: id, struct, fields }: RecordView) =>
        fields.forEach((f, n) =>
            define(
                `${name}_at_${f.name}`,
                [`value *${name}`],
                `*${type(f.layout)}`,
                `&value.${struct === id ? '' : `${names.caseMember(id, 0)}.`}${item(n)}`,
            ),
        );

    for (const l of published.layouts) {
        first = true;
        declare(l);
        const view = published.views.get(l.id);
        const T = type(l.id);
        if (view?.kind === 'tuple' && view.items.length) {
            const { given, list } = parametersOf(view.items);
            define(`${T}_make`, list, T, together(l.id, given));
        } else if (view?.kind === 'record') {
            construct(`${T}_make`, l.id, 0, view.record.fields, true);
            accessors(view.record);
        } else if (view?.kind === 'union')
            view.cases.forEach((c, n) =>
                construct(`${T}_make_${c.name}`, l.id, n, c.items, c.items.length !== 1),
            );
    }
    for (const record of published.records) {
        first = true;
        add({ text: `type ${record.name} = ${type(record.struct)}` });
        const { given, list } = parametersOf(record.fields);
        define(`${record.name}_make`, list, record.name, together(record.struct, given));
        define(
            `${record.name}_dup`,
            [`value ${record.name}`],
            record.name,
            `${copies.get(record.struct)!}(value)`,
        );
        accessors(record);
    }
    const functions = held.map(({ id }) => ({
        signature: goText`func ${names.use(copies.get(id)!)}(value ${type(id)}) ${type(id)}`,
        shared: true as const,
        body: [goText`return ${duplicate(low, 'value', id)}`],
    }));
    return { declarations, functions };
}

const struct = (name: string, members: readonly string[]): string =>
    [`type ${name} struct {`, ...members.map((member) => `\t${member}`), '}'].join('\n');
