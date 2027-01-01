// The compile-time half of the browser host adapter: from a hosted operation's checked signature,
// build the JSON-serializable codec plan that `browser-host-interpreter.ts` executes. A plan is
// plain data, so the in-process adapter (`browser-host-adapter.ts`) and the `host-adapter.ts` file
// `emitBoundary` writes into a standalone product share one description of the mapping.
//
// A type the mapping cannot express fails here as a `HostAdapterError` naming the operation, so a
// platform learns of it when the adapter is built, not at a call.
import type { CodecPlan, OperationPlan } from './browser-host-interpreter.ts';
import type { SemanticFlow, SemanticType } from './frontend/elaborated.ts';
import { namedCases } from './core/semantic.ts';
import { waits } from './typed-ir/hosted-waits.ts';
import {
    constructorsOfType,
    nominalCase,
    typeKey,
    wrapperStep,
    type TypedProgram,
} from './typed-ir/typed-ir.ts';

/** What planning needs of the checked program: how `Int` is represented and its nominals. */
export type BrowserHostProgram = Pick<TypedProgram, 'ints' | 'imports'>;

/** An unsupported type or signature, reported when the adapter is built. */
export class HostAdapterError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'HostAdapterError';
    }
}

const show = (type: SemanticType): string => {
    switch (type.tag) {
        case 'con':
            return type.args.length ? `${type.name}(${type.args.map(show).join(', ')})` : type.name;
        case 'tuple':
            return `(${type.items.map(show).join(', ')})`;
        case 'record':
            return `{${type.fields.map((f) => `${f.name}: ${show(f.type)}`).join(', ')}${type.rest ? ', ..' : ''}}`;
        default:
            return type.tag;
    }
};

const scalars: Record<string, CodecPlan> = {
    Bool: { k: 'bool' },
    String: { k: 'string' },
    Float: { k: 'float' },
    U8: { k: 'u8' },
    U32: { k: 'u32' },
    U64: { k: 'u64' },
    Char: { k: 'char' },
};

/** The plan for `type`, or a `HostAdapterError` naming `where` if it has no plain form. */
export function planType(
    type: SemanticType,
    program: BrowserHostProgram,
    resources: ReadonlySet<string>,
    where: string,
    /** The declared types that `type` is inside of. */
    inside: ReadonlySet<string> = new Set(),
): CodecPlan {
    const recur = (inner: SemanticType, within: ReadonlySet<string> = inside) =>
        planType(inner, program, resources, where, within);
    const refuse = (reason: string): never => {
        throw new HostAdapterError(`${where}: ${reason} (${show(type)})`);
    };
    switch (type.tag) {
        case 'tuple':
            return type.items.length
                ? { k: 'tuple', items: type.items.map((item) => recur(item)) }
                : { k: 'unit' };
        case 'record':
            if (type.rest) return refuse('open records are not supported');
            return {
                k: 'record',
                fields: type.fields.map((f) => ({ name: f.name, plan: recur(f.type) })),
            };
        case 'con': {
            if (resources.has(type.name)) return { k: 'resource' };
            if (type.name === 'Int') return { k: 'int', exact: program.ints === 'exact' };
            const simple = scalars[type.name];
            if (simple) return simple;
            if (type.name === 'Vector' && type.args.length === 1) {
                const itemType = type.args[0]!;
                return {
                    k: 'vector',
                    item: recur(itemType),
                    bytes: itemType.tag === 'con' && itemType.name === 'U8',
                };
            }
            if (type.name === 'List' && type.args.length === 1)
                return { k: 'list', item: recur(type.args[0]!) };
            // A plan is a finite tree, so a type that contains itself has none. The limit ends a
            // type whose arguments grow at each level.
            const key = typeKey(type);
            if (inside.has(key) || inside.size >= 64)
                return refuse('recursive types are not supported');
            const within = new Set(inside).add(key);
            const wrapper = wrapperStep(program.imports, type, 0);
            if (wrapper)
                return { k: 'wrapper', name: type.name, held: recur(wrapper.held, within) };
            const cases = constructorsOfType(program.imports, type.name);
            if (cases.length) {
                return {
                    k: 'union',
                    name: type.name,
                    cases: cases.map((name) => {
                        const payload = nominalCase(program.imports, type, name);
                        if (!payload) return refuse(`case ${name} has no payload shape`);
                        return { name, items: payload.map((item) => recur(item, within)) };
                    }),
                };
            }
            return refuse('this type has no plain form');
        }
        default:
            return refuse('this type has no plain form');
    }
}

/** Plan one hosted operation from its checked function type. */
export function planOperation(
    name: string,
    signature: SemanticType,
    program: BrowserHostProgram,
    resources: ReadonlySet<string>,
): OperationPlan {
    if (signature.tag !== 'fn')
        throw new HostAdapterError(`hosted operation ${name}: not a function`);
    const where = (what: string) => `hosted operation ${name}, ${what}`;
    const params = signature.args.map((flow: SemanticFlow, index) => {
        const place = where(`parameter ${index + 1}`);
        if (flow.tag === 'flow') {
            // A `~` borrow or an owned lens is only a resource handle to a plain host: the host
            // cannot replace a borrowed place.
            if (flow.read.tag !== 'con' || !resources.has(flow.read.name))
                throw new HostAdapterError(
                    `${place}: a borrowed or owned place of a non-resource type is not supported (${show(flow.read)})`,
                );
            return planType(flow.read, program, resources, place);
        }
        return planType(flow.value, program, resources, place);
    });
    if (signature.result.tag === 'flow')
        throw new HostAdapterError(`${where('result')}: a place result is not supported`);
    const result = planType(signature.result.value, program, resources, where('result'));
    // The declared error row: case name to payload plans. An absent row declares no errors.
    const errors: Record<string, CodecPlan[]> = {};
    const row = signature.throws;
    if (row) {
        if (row.tag !== 'record')
            throw new HostAdapterError(`${where('throws')}: the error row is not closed`);
        for (const entry of namedCases(row.fields)) {
            if (entry.type.tag !== 'tuple')
                throw new HostAdapterError(
                    `${where(`error ${entry.name}`)}: payload is not a tuple`,
                );
            errors[entry.name] = entry.type.items.map((item, i) =>
                planType(item, program, resources, where(`error ${entry.name} item ${i}`)),
            );
        }
    }
    return { name, params, result, errors, ...(waits(signature) ? { waits: true } : {}) };
}
