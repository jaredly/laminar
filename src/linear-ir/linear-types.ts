import type { SemanticFlow, SemanticType } from '../core/semantic.ts';
import { constructorDefinition } from '../definition-names.ts';
import { releasedArguments } from '../typed-ir/place-semantics.ts';
import type {
    Block,
    LinearConstructor,
    LinearProgram,
    LinearSignature,
    LinearType,
    Literal,
} from './linear-ir.ts';

export const linearTuple = (items: LinearType[]): LinearType => ({ tag: 'tuple', items });
export const linearTogether = (items: LinearType[]): LinearType =>
    items.length === 1 ? items[0]! : linearTuple(items);
export const linearScalar = (name: string): LinearType => ({ tag: 'con', name, args: [] });

export function lowerLinearType(type: SemanticType): LinearType {
    switch (type.tag) {
        case 'fn':
            return lowerLinearSignature(type);
        case 'tuple':
            return linearTuple(type.items.map(lowerLinearType));
        case 'con':
            return { ...type, args: type.args.map(lowerLinearType) };
        case 'union':
            return { tag: 'union', row: lowerLinearType(type.row) };
        case 'record':
            return {
                tag: 'record',
                fields: type.fields.map(({ name, type }) => ({
                    name,
                    type: lowerLinearType(type),
                })),
                ...(type.rest ? { rest: lowerLinearType(type.rest) } : {}),
            };
        case 'needs':
            return {
                tag: 'needs',
                entries: type.entries.map(({ name, type }) => ({
                    name,
                    type: lowerLinearType(type),
                })),
                ...(type.rest ? { rest: lowerLinearType(type.rest) } : {}),
            };
        case 'variable':
            return type;
    }
}

function lowerParameter(param: SemanticFlow): LinearType {
    if (param.tag === 'plain') return lowerLinearType(param.value);
    const read = lowerLinearType(param.read);
    return param.lensMode === 'own' ? linearTuple([read, putBackSignature(param.write, [])]) : read;
}

export function putBackSignature(write: SemanticType, finals: LinearType[]): LinearSignature {
    return {
        tag: 'fn',
        args: [lowerLinearType(write)],
        result: linearTogether(finals),
        putBack: true,
    };
}

/**
 * A function returns its result and the final values of its borrowed lens parameters. One that
 * returns a lens returns `(focus, back)`, where `back` gives the finals of the parameters that
 * the lens keeps borrowed, and then those of the `released` ones, which are final already.
 */
export function lowerLinearSignature(fn: SemanticType & { tag: 'fn' }): LinearSignature {
    const borrowed = fn.args.flatMap((param, index) =>
        param.tag === 'flow' && param.lensMode !== 'own'
            ? [{ index, type: lowerLinearType(param.write) }]
            : [],
    );
    const finals = borrowed.map((b) => b.type);
    const released = releasedArguments(fn);
    const ok =
        fn.result.tag === 'flow'
            ? [
                  lowerLinearType(fn.result.read),
                  putBackSignature(
                      fn.result.write,
                      borrowed.filter((b) => !released.includes(b.index)).map((b) => b.type),
                  ),
                  ...borrowed.filter((b) => released.includes(b.index)).map((b) => b.type),
              ]
            : [lowerLinearType(fn.result.value), ...finals];
    return {
        tag: 'fn',
        args: fn.args.map(lowerParameter),
        result: fn.throws
            ? {
                  tag: 'outcome',
                  ok,
                  raised: [{ tag: 'union', row: lowerLinearType(fn.throws) }, ...finals],
              }
            : linearTogether(ok),
    };
}

export function literalLinearType(value: Literal): LinearType {
    return linearScalar(
        typeof value === 'bigint'
            ? 'Int'
            : typeof value === 'number'
              ? 'Float'
              : typeof value === 'boolean'
                ? 'Bool'
                : typeof value === 'string'
                  ? 'String'
                  : value.kind === 'char'
                    ? 'Char'
                    : value.type,
    );
}

export function linearConstructorId(type: LinearType, name: string): string | undefined {
    if (type.tag === 'union') return `variant/${name}`;
    if (type.tag !== 'con') return undefined;
    const whole = type.name === '%open' ? type.args[0] : type;
    return whole?.tag === 'con' ? constructorDefinition(whole.name, name) : undefined;
}

/** The fields of this constructor for the given instantiation of its result type. */
export function linearConstructorFields(
    type: LinearType,
    name: string,
    id: string,
    constructors: ReadonlyMap<string, LinearConstructor>,
): LinearType[] | undefined {
    if (linearConstructorId(type, name) !== id) return undefined;
    if (type.tag === 'union' && type.row.tag === 'record') {
        const field = type.row.fields.find((field) => field.name === name);
        return field?.type.tag === 'tuple' ? field.type.items : undefined;
    }
    if (type.tag !== 'con') return undefined;
    if (type.name === '%open') return type.args.slice(1);
    const signature = constructors.get(id)?.signature;
    if (signature?.result.tag !== 'con') return undefined;
    const substitution = new Map(
        signature.result.args.flatMap((param, i) =>
            param.tag === 'variable' && type.args[i] ? [[param.id, type.args[i]!] as const] : [],
        ),
    );
    return signature.args.map((field) =>
        mapLinearType(field, (t) => (t.tag === 'variable' ? (substitution.get(t.id) ?? t) : t)),
    );
}

export function mapLinearType(type: LinearType, map: (type: LinearType) => LinearType): LinearType {
    const nested = (type: LinearType) => mapLinearType(type, map);
    const field = ({ name, type }: { name: string; type: LinearType }) => ({
        name,
        type: nested(type),
    });
    const rest = (type?: LinearType) => (type ? { rest: nested(type) } : {});
    switch (type.tag) {
        case 'tuple':
            return map({ tag: 'tuple', items: type.items.map(nested) });
        case 'con':
            return map({ ...type, args: type.args.map(nested) });
        case 'union':
            return map({ tag: 'union', row: nested(type.row) });
        case 'record':
            return map({ tag: 'record', fields: type.fields.map(field), ...rest(type.rest) });
        case 'needs':
            return map({ tag: 'needs', entries: type.entries.map(field), ...rest(type.rest) });
        case 'fn':
            return map({ ...type, args: type.args.map(nested), result: nested(type.result) });
        case 'outcome':
            return map({
                tag: 'outcome',
                ...(type.ok ? { ok: type.ok.map(nested) } : {}),
                ...(type.raised ? { raised: type.raised.map(nested) } : {}),
            });
        case 'variable':
            return map(type);
    }
}

export function linearPatternFields(
    type: LinearType,
    names: readonly string[],
): { fields: (LinearType | undefined)[]; rest: LinearType } | undefined {
    if (type.tag !== 'record') return undefined;
    return {
        fields: names.map((name) => type.fields.find((field) => field.name === name)?.type),
        rest: { ...type, fields: type.fields.filter((field) => !names.includes(field.name)) },
    };
}

/** Concrete data carried by a record operation, flattening the fields of a spread. */
export function linearRecord(
    fields: { name: string; type: LinearType }[],
    rest?: LinearType,
): LinearType {
    const entries = rest?.tag === 'record' ? [...rest.fields, ...fields] : [...fields];
    const row = rest?.tag === 'record' ? rest.rest : rest;
    return {
        tag: 'record',
        fields: entries.sort((a, b) => a.name.localeCompare(b.name)),
        ...(row ? { rest: row } : {}),
    };
}

export function fitsLinearType(actual: LinearType, expected: LinearType): boolean {
    const items = (a: readonly LinearType[], b: readonly LinearType[]) =>
        a.length === b.length && a.every((type, i) => fitsLinearType(type, b[i]!));
    const fields = (
        a: { name: string; type: LinearType }[],
        b: { name: string; type: LinearType }[],
    ) => {
        const map = new Map(b.map(({ name, type }) => [name, type]));
        return a.every(({ name, type }) => {
            const expected = map.get(name);
            return expected !== undefined && fitsLinearType(type, expected);
        });
    };
    if (actual.tag !== expected.tag) return false;
    switch (actual.tag) {
        case 'variable':
            return actual.id === (expected as typeof actual).id;
        case 'con': {
            const to = expected as typeof actual;
            return actual.name === to.name && items(actual.args, to.args);
        }
        case 'tuple':
            return items(actual.items, (expected as typeof actual).items);
        case 'record': {
            const to = expected as typeof actual;
            return (
                actual.fields.length === to.fields.length &&
                fields(actual.fields, to.fields) &&
                (actual.rest && to.rest
                    ? fitsLinearType(actual.rest, to.rest)
                    : !actual.rest && !to.rest)
            );
        }
        case 'union': {
            const from = actual.row;
            const to = (expected as typeof actual).row;
            return from.tag === 'record' && to.tag === 'record' && !from.rest && !to.rest
                ? fields(from.fields, to.fields)
                : fitsLinearType(from, to);
        }
        case 'fn': {
            const to = expected as LinearSignature;
            return (
                actual.putBack === to.putBack &&
                items(to.args, actual.args) &&
                fitsLinearType(actual.result, to.result)
            );
        }
        case 'needs': {
            const to = expected as typeof actual;
            return (
                actual.entries.length === to.entries.length &&
                fields(actual.entries, to.entries) &&
                (actual.rest && to.rest
                    ? fitsLinearType(actual.rest, to.rest)
                    : !actual.rest && !to.rest)
            );
        }
        case 'outcome': {
            const to = expected as typeof actual;
            return (['ok', 'raised'] as const).every(
                (arm) => !actual[arm] || (!!to[arm] && items(actual[arm], to[arm])),
            );
        }
    }
}

/** Join exceptional alternatives assembled by separate control-flow paths. */
export function joinLinearTypes(left: LinearType, right: LinearType): LinearType {
    if (left.tag === 'outcome' && right.tag === 'outcome') {
        const payload = (a: LinearType[] | undefined, b: LinearType[] | undefined) =>
            a && b && a.length === b.length
                ? a.map((type, i) => joinLinearTypes(type, b[i]!))
                : (a ?? b);
        return {
            tag: 'outcome',
            ok: payload(left.ok, right.ok),
            raised: payload(left.raised, right.raised),
        };
    }
    if (
        left.tag === 'union' &&
        left.row.tag === 'record' &&
        right.tag === 'union' &&
        right.row.tag === 'record'
    ) {
        const existing = new Set(left.row.fields.map((field) => field.name));
        const fields = [
            ...left.row.fields,
            ...right.row.fields.filter((field) => !existing.has(field.name)),
        ];
        return { tag: 'union', row: linearRecord(fields, left.row.rest ?? right.row.rest) };
    }
    return left;
}

export type LinearDeclarations = {
    constructors: ReadonlyMap<string, LinearConstructor>;
    globals: ReadonlyMap<string, LinearType>;
    globalIdentities: ReadonlyMap<string, string>;
    natives: ReadonlyMap<string, LinearType>;
};

export function linearDeclarations(program: LinearProgram): LinearDeclarations {
    return {
        constructors: new Map(program.constructors?.map((d) => [d.id, d])),
        globals: new Map([
            ...program.functions.flatMap((fn) =>
                fn.signature ? [[fn.name, fn.signature] as const] : [],
            ),
            ...program.units.flatMap((unit) =>
                unit.name && unit.entry.result.type
                    ? [[unit.name, unit.entry.result.type] as const]
                    : [],
            ),
        ]),
        globalIdentities: new Map(
            program.functions.flatMap((fn) =>
                fn.definition ? [[fn.name, fn.definition] as const] : [],
            ),
        ),
        natives: new Map(program.natives?.map((d) => [d.name, d.signature])),
    };
}

export function diverges(block: Block): boolean {
    const last = block.statements.at(-1);
    return (
        last?.op === 'let' &&
        (last.value.op === 'trap' ||
            (last.value.op === 'loop' && !last.value.each && diverges(last.value.body)) ||
            (last.value.op === 'match' &&
                last.value.arms.length > 0 &&
                last.value.arms.every((arm) => diverges(arm.body))))
    );
}
