/**
 * Evaluating the constants of a typed program, once, with the reference evaluator, and keeping
 * their values as data (`constants.ts`). This is the one place that decides what a constant
 * may hold, so every target is given the same values.
 */
import { startTypedProgram, type Data } from './eval-typed.ts';
import { list, named } from './runtime-values.ts';
import { freezeTree, type SemanticType } from './frontend/elaborated.ts';
import { fieldNames } from './runtime-values.ts';
import {
    ConstantDiagnostic,
    constantName,
    constantPool,
    defaultConstantSteps,
    defaultConstantValues,
    type ConstantEntry,
    type ConstantPool,
    type ConstantPoolOptions,
    type ConstantValue,
} from './constants.ts';
import {
    constructorsOfType,
    decodeLiteral,
    encodeInt,
    encodeNumber,
    nominalCase,
    type IRNominalType,
    type IRUnit,
    type TypedProgram,
} from './typed-ir/typed-ir.ts';
import { isWordType } from './scalars.ts';

/**
 * Evaluate every constant of `program`, used or not, and no other code in it. The evaluator
 * is given nothing of the host, no platform operation, and only the natives that need none, so
 * an effect that got past checking has nothing to run on. Compilation stops at the first constant that
 * cannot be evaluated or kept, with a `ConstantDiagnostic`.
 */
export function evaluateConstants(
    program: TypedProgram,
    options: ConstantPoolOptions = {},
): ConstantPool {
    const entries: ConstantEntry[] = [];
    /** The entries taken from `options.known`, which depend on nothing evaluated here. */
    const reused: ConstantEntry[] = [];
    const nominal = new Map((program.nominalTypes ?? []).map((t) => [t.name, t]));
    const maxValues = options.maxValues ?? defaultConstantValues;
    const run = startTypedProgram(program, {
        constants: {
            maxSteps: options.maxSteps ?? defaultConstantSteps,
            settle(unit, value, initializer) {
                entries.push(encodeEntry(program, nominal, maxValues, unit, value, initializer));
            },
            known(definition) {
                const entry = options.known?.get(definition);
                if (!entry) return undefined;
                reused.push(entry);
                return decodeConstant(entry.value);
            },
        },
    });
    const step = run.next();
    if (!step.done)
        throw new ConstantDiagnostic(
            'constant-host',
            `A constant cannot wait for the host (${step.value.op})`,
            undefined,
            '',
        );
    return constantPool([...reused, ...entries]);
}

/**
 * The evaluator's value for a constant's data: what `encodeEntry` read it from, and a value of
 * its own that no one else holds.
 */
export function decodeConstant(value: ConstantValue): Data {
    const all = (items: readonly ConstantValue[]) => items.map(decodeConstant);
    switch (value.tag) {
        case 'scalar':
            return decodeLiteral(value.value) as Data;
        case 'bool':
        case 'string':
            return value.value;
        case 'tuple':
            return value.items.length ? all(value.items) : null;
        case 'record':
            return named(
                value.fields.map((f) => decodeConstant(f.value)),
                value.fields.map((f) => f.name),
            );
        case 'construct':
        case 'variant':
            return { kind: 'variant', name: value.name, items: all(value.items) };
        case 'list':
            return list(all(value.items));
        case 'vector':
            return { kind: 'vector', items: all(value.items) };
    }
}

function encodeEntry(
    program: TypedProgram,
    nominal: ReadonlyMap<string, IRNominalType>,
    maxValues: number,
    unit: IRUnit,
    value: Data,
    initializer: string,
): ConstantEntry {
    const definition = unit.definition!;
    const name = constantName(definition);
    const type = unit.signature.type;
    const refuse = (code: string, message: string): never => {
        throw new ConstantDiagnostic(code, message, initializer, definition);
    };
    const result = type.tag === 'fn' ? type.result : undefined;
    if (result?.tag !== 'plain')
        return refuse('constant-unsupported', `The constant \`${name}\` is not a plain value`);
    // Ownership bounds say what a use may do with the type, not what the value is. Any other
    // makes the value depend on the type, which is only known where the constant is used.
    const bounded = unit.signature.bounds?.some(
        (b) => b.predicate !== 'Copyable' && b.predicate !== 'Droppable',
    );
    if (bounded)
        return refuse(
            'constant-unsupported',
            `The constant \`${name}\` needs a type known only at its uses, which a value cannot hold`,
        );
    let size = 0;
    const fail = (path: string[], what: string): never =>
        refuse(
            'constant-unsupported',
            `The constant \`${name}\` cannot be kept as data: ${path.length ? `its value at ${path.join('')} ` : 'its value '}${what}`,
        );
    const encode = (v: Data, t: SemanticType, path: string[]): ConstantValue => {
        if (++size > maxValues)
            return refuse(
                'constant-budget',
                `The constant \`${name}\` has more than ${maxValues} values`,
            );
        const items = (types: readonly SemanticType[], parts: Data[], at: string[]) =>
            parts.map((part, n) => encode(part, types[n]!, [...at, `.${n}`]));
        const shape = (message: string): never => fail(path, message);
        switch (t.tag) {
            case 'variable':
                return shape('has a type that is not known until it is used');
            case 'fn':
                return shape('is a function');
            case 'needs':
                return shape('depends on something the program supplies');
            case 'tuple':
                if (!t.items.length) {
                    if (v !== null) shape('is not ()');
                    return { tag: 'tuple', items: [] };
                }
                if (!Array.isArray(v) || v.length !== t.items.length) shape('is not a tuple');
                return { tag: 'tuple', items: items(t.items, v as Data[], path) };
            case 'record': {
                const names = (Array.isArray(v) && fieldNames.get(v)) || [];
                if (!Array.isArray(v) && v !== null) shape('is not a record');
                const parts = (v as Data[] | null) ?? [];
                return {
                    tag: 'record',
                    fields: parts.map((part, n) => {
                        const field = t.fields.find((f) => f.name === names[n]);
                        if (!field) shape(`has the field \`${names[n]}\`, whose type is not known`);
                        return {
                            name: names[n]!,
                            value: encode(part, field!.type, [...path, `.${names[n]}`]),
                        };
                    }),
                };
            }
            case 'union': {
                if (!isVariant(v)) return shape('is not a case of a union');
                const row = t.row.tag === 'record' ? t.row.fields : [];
                const payload = row.find((f) => f.name === v.name)?.type;
                if (payload?.tag !== 'tuple' || payload.items.length !== v.items.length)
                    return shape(`is the case \`${v.name}\`, whose type is not known`);
                return {
                    tag: 'variant',
                    name: v.name,
                    items: items(payload.items, v.items, [...path, `.${v.name}`]),
                };
            }
            case 'con':
                return encodeCon(v, t, path);
        }
    };
    const encodeCon = (
        v: Data,
        t: SemanticType & { tag: 'con' },
        path: string[],
    ): ConstantValue => {
        const mismatch = (): never => fail(path, `is not a ${t.name}`);
        switch (t.name) {
            case 'Int':
                return typeof v === 'bigint' ? { tag: 'scalar', value: encodeInt(v) } : mismatch();
            case 'Float':
                return typeof v === 'number'
                    ? { tag: 'scalar', value: encodeNumber(v) }
                    : mismatch();
            case 'Bool':
                return typeof v === 'boolean' ? { tag: 'bool', value: v } : mismatch();
            case 'String':
                return typeof v === 'string' ? { tag: 'string', value: v } : mismatch();
            case 'Char':
                return isKind(v, 'char')
                    ? { tag: 'scalar', value: { char: String.fromCodePoint(v.code) } }
                    : mismatch();
            case 'List':
                if (!Array.isArray(v)) return mismatch();
                return {
                    tag: 'list',
                    items: v.map((item, n) => encode(item, t.args[0]!, [...path, `[${n}]`])),
                };
            case 'Vector':
                if (!isKind(v, 'vector')) return mismatch();
                return {
                    tag: 'vector',
                    items: v.items.map((item, n) => encode(item, t.args[0]!, [...path, `[${n}]`])),
                };
        }
        if (isWordType(t.name))
            return isKind(v, 'word')
                ? { tag: 'scalar', value: { word: String(v.value), type: v.type } }
                : mismatch();
        // A program lowered without its nominal types still says which types have constructors.
        const declared =
            nominal.get(t.name) ??
            (constructorsOfType(program.imports, t.name).length
                ? ({} as Partial<IRNominalType>)
                : undefined);
        if (!declared)
            return fail(path, `has the type \`${t.name}\`, which has no value a program can hold`);
        if (declared.resource) return fail(path, `is a host resource (\`${t.name}\`)`);
        if (declared.linear) return fail(path, `is a linear value (\`${t.name}\`)`);
        if (!isVariant(v)) return mismatch();
        const payload = nominalCase(program.imports, t, v.name);
        if (!payload || payload.length !== v.items.length)
            return fail(path, `is the case \`${v.name}\`, which \`${t.name}\` does not have`);
        return {
            tag: 'construct',
            name: v.name,
            items: payload.map((type, n) =>
                encode(v.items[n]!, type, [...path, `.${v.name}.${n}`]),
            ),
        };
    };
    const encoded = freezeTree(encode(value, result.value, []));
    return freezeTree({
        definition,
        type: result.value,
        quantified: unit.signature.quantified,
        value: encoded,
        size,
    });
}

type Variant = { kind: 'variant'; name: string; items: Data[] };
const isVariant = (v: Data): v is Variant =>
    !!v && typeof v === 'object' && !Array.isArray(v) && v.kind === 'variant';
const isKind = <K extends 'char' | 'word' | 'vector'>(
    v: Data,
    kind: K,
): v is Extract<Data, { kind: K }> =>
    !!v && typeof v === 'object' && !Array.isArray(v) && v.kind === kind;
