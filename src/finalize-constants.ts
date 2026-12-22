/**
 * Finalizing the constants of a program: they are evaluated once (`eval-constants.ts`), and
 * every compiler path is then given those values, whatever the initializers were.
 *
 * - A constant's unit keeps its definition, signature and place, but its function no longer
 *   computes anything: it builds the evaluated value out of literals, constructors and tuples.
 *   So no target runs an initializer, and a polymorphic constant, such as `[]`, is still one
 *   generic definition that specialization instantiates as it does any other.
 * - A read of a scalar, boolean or `()` constant is a literal of the value read.
 * - A read of anything with backing storage (a string, an aggregate) stays a call of its
 *   definition, marked with it (`call.constant`). Every read is a shared, immutable value (only
 *   dual mode has constants), and nothing here copies it on a read. The builder is what gives
 *   the value its storage, and each target runs it once per loaded program image, keeps the
 *   result for as long as the program is loaded, and has a read give that storage itself.
 * - The program carries the values (`TypedProgram.constants`), and the units rewritten here are
 *   keyed by what they were made from and by the values, so a cache never holds a unit made for
 *   a different value.
 */
import type { ConstantEntry, ConstantPoolOptions } from './constants.ts';
import type { LoweringMemo } from './cache-types.ts';
import { evaluateConstants } from './eval-constants.ts';
import { freezeTree, type SemanticType } from './frontend/elaborated.ts';
import { BackendDiagnostic } from './backend/target.ts';
import { countUses } from './optimized-ir/native.ts';
import {
    irPlain,
    nestedBlocks,
    specializeScheme,
    typeKey,
    type EncodedLiteral,
    type Instance,
    type Instruction,
    type IRBlock,
    type IRFunction,
    type IRUnit,
    type Schemes,
    type TypedProgram,
    type ValueId,
} from './typed-ir/typed-ir.ts';
import type { ConstantValue } from './constants.ts';
import { verifyIR } from './verification.ts';
import { verifyTypedProgram } from './typed-ir/verify-ir.ts';

export type FinalizeOptions = ConstantPoolOptions & {
    /** Told which units were made from which, so their keys say so (`UnitIRCache`). */
    lowering?: LoweringMemo;
};

/**
 * `program` with its constants evaluated and in place, or `program` itself if it has none. A
 * constant that cannot be evaluated or kept stops with a `ConstantDiagnostic`.
 */
export function finalizeConstants<P extends TypedProgram>(
    program: P,
    options: FinalizeOptions = {},
): P {
    if (!program.units.some((unit) => unit.constant)) return program;
    const pool = evaluateConstants(program, options);
    const units = program.units.map((unit) => {
        const entry = unit.constant && unit.definition ? pool.get(unit.definition) : undefined;
        const [made, key] = entry
            ? [build(unit, entry, program.imports), entry.value]
            : folded(unit, pool);
        if (made !== unit) options.lowering?.refine(unit, made, JSON.stringify(key));
        return made;
    });
    const finished = freezeTree({ ...program, units, constants: pool.entries });
    if (verifyIR) {
        verifyFinalizedConstants(finished);
        verifyTypedProgram(finished);
    }
    return finished;
}

/** What a builder may hold: it only makes the value, from literals, and holds no code to run. */
const builderOperations: ReadonlySet<string> = new Set([
    'closure',
    'constant',
    'string',
    'tuple',
    'construct',
    'variant',
    'global',
    'call',
]);

/**
 * A finalized program holds no initializer and no read that nothing resolves: the function of
 * each constant only builds its value, with the vector natives that make a vector, and every
 * read left in the program names a constant that the program has the value of. A target is
 * given nothing else of a constant, so it has nothing to run when a read happens.
 */
export function verifyFinalizedConstants(program: TypedProgram): void {
    const values = new Set((program.constants ?? []).map((e) => e.definition));
    const fail = (message: string, node?: string): never => {
        throw new BackendDiagnostic('constant-failed', message, node);
    };
    for (const unit of program.units) {
        const name = unit.definition ?? unit.id;
        for (const root of roots(unit))
            for (const [block, n] of instructions(root)) {
                const i = block.instructions[n]!;
                if (i.op === 'call' && i.constant !== undefined && !values.has(i.constant))
                    fail(`A read of \`${i.constant}\` has no value in the program`, i.origin);
            }
        if (!unit.constant) continue;
        if (!values.has(unit.definition ?? ''))
            fail(`The constant \`${name}\` has no value in the program`);
        if (unit.functions.length !== 1)
            fail(`The constant \`${name}\` is not one function that builds its value`);
        const natives = new Map<ValueId, string>();
        for (const root of roots(unit))
            for (const [block, n] of instructions(root)) {
                const i = block.instructions[n]!;
                if (!builderOperations.has(i.op))
                    fail(`The constant \`${name}\` still runs \`${i.op}\``, i.origin);
                if (i.op === 'global') natives.set(i.out.id, i.instance.definition);
                else if (
                    i.op === 'call' &&
                    !/^native\/\[(::|:push:)\]$/.test(natives.get(i.callee) ?? '')
                )
                    fail(`The constant \`${name}\` still calls code`, i.origin);
            }
    }
}

type Literal = { op: 'constant'; value: EncodedLiteral | boolean | null };

/**
 * The instruction that gives `value`, if one does without any storage: a string is bytes that
 * a target has to keep somewhere, so only a scalar, a boolean or `()` is one.
 */
function literal(value: ConstantValue): Literal | undefined {
    switch (value.tag) {
        case 'scalar':
        case 'bool':
            return { op: 'constant', value: value.value };
        case 'tuple':
            return value.items.length ? undefined : { op: 'constant', value: null };
        default:
            return undefined;
    }
}

const roots = (unit: IRUnit): IRBlock[] => [unit.entry, ...unit.functions.map((f) => f.body)];
function* instructions(block: IRBlock): Generator<[IRBlock, number]> {
    for (let n = 0; n < block.instructions.length; n++) {
        yield [block, n];
        for (const nested of nestedBlocks(block.instructions[n]!)) yield* instructions(nested);
    }
}

/** What a read of a constant in `call` is, if it is a literal: the entry that has it. */
const literalRead = (
    call: Instruction,
    pool: { get(definition: string): ConstantEntry | undefined },
): ConstantEntry | undefined => {
    if (call.op !== 'call' || call.constant === undefined) return undefined;
    const entry = pool.get(call.constant);
    return entry &&
        literal(entry.value) &&
        call.out.type.tag === 'plain' &&
        typeKey(call.out.type.value) === typeKey(entry.type)
        ? entry
        : undefined;
};

/**
 * `unit` with each read of a literal constant replaced by the literal, and what it was made
 * from; `unit` itself if it reads none.
 */
function folded(
    unit: IRUnit,
    pool: { get(definition: string): ConstantEntry | undefined },
): [IRUnit, unknown] {
    const pending = roots(unit).some((root) => {
        for (const [block, n] of instructions(root))
            if (literalRead(block.instructions[n]!, pool)) return true;
        return false;
    });
    if (!pending) return [unit, undefined];
    const copy = structuredClone(unit);
    const reads: [string, ConstantValue][] = [];
    for (const root of roots(copy)) {
        const callees = new Set<ValueId>();
        for (const [block, n] of instructions(root)) {
            const call = block.instructions[n]!;
            const entry = literalRead(call, pool);
            if (!entry || call.op !== 'call') continue;
            reads.push([entry.definition, entry.value]);
            callees.add(call.callee);
            block.instructions[n] = {
                ...literal(entry.value)!,
                origin: call.origin,
                out: call.out,
            };
        }
        if (callees.size) dropUnused(root, callees);
    }
    return [freezeTree(copy), reads];
}

/**
 * Drop the definitions of `callees` that nothing uses now, a `widen` taking those it adapts
 * with it. They only named what was called, which a literal does not.
 */
function dropUnused(root: IRBlock, callees: Set<ValueId>): void {
    for (let removed = true; removed;) {
        removed = false;
        const uses = new Map<ValueId, number>();
        countUses(root, uses);
        const sweep = (block: IRBlock) => {
            block.instructions = block.instructions.filter((i) => {
                if (
                    (i.op === 'global' || i.op === 'widen') &&
                    callees.has(i.out.id) &&
                    !uses.get(i.out.id)
                ) {
                    if (i.op === 'widen') callees.add(i.value);
                    removed = true;
                    return false;
                }
                nestedBlocks(i).forEach(sweep);
                return true;
            });
        };
        sweep(root);
    }
}

/** `unit` with the body of its function made to build `entry`'s value and nothing else. */
function build(unit: IRUnit, entry: ConstantEntry, imports: Schemes): IRUnit {
    const closure = unit.entry.instructions.find((i) => i.op === 'closure');
    const fn = closure?.op === 'closure' && unit.functions.find((f) => f.id === closure.function);
    if (!fn) throw malformed(unit, 'has no function to give its value');
    const origin = fn.body.origin;
    const body: IRBlock = { origin, instructions: [], result: '', cleanup: [] };
    let next = 0;
    const emit = (operation: object, type: SemanticType): ValueId => {
        const out = { id: `${unit.id}/k${next++}`, type: irPlain(type) };
        body.instructions.push({ ...operation, origin, out } as Instruction);
        return out.id;
    };
    const instances = new Map<string, Instance>();
    const instance = (definition: string, args: SemanticType[]): Instance => {
        const key = `${definition}\0${args.map(typeKey).join('\0')}`;
        let found = instances.get(key);
        if (!found) {
            found = specializeScheme(imports, definition, args);
            if (!found) throw malformed(unit, `needs \`${definition}\`, which is not imported`);
            instances.set(key, found);
        }
        return found;
    };
    const make = (value: ConstantValue, type: SemanticType): ValueId => {
        const items = (types: readonly SemanticType[], parts: readonly ConstantValue[]) =>
            parts.map((part, n) => make(part, types[n]!));
        switch (value.tag) {
            case 'scalar':
            case 'bool':
                return emit({ op: 'constant', value: value.value }, type);
            case 'string':
                return emit({ op: 'string', head: value.value, parts: [] }, type);
            case 'tuple':
                // `()` is a constant, with no fields to hold.
                return value.items.length
                    ? emit({ op: 'tuple', items: items(tupleItems(unit, type), value.items) }, type)
                    : emit({ op: 'constant', value: null }, type);
            case 'record': {
                if (type.tag !== 'record') throw malformed(unit, 'holds a record of another type');
                const byName = new Map(value.fields.map((f) => [f.name, f.value]));
                const fields = type.fields.map((f) => {
                    const part = byName.get(f.name);
                    if (!part) throw malformed(unit, `lacks the field \`${f.name}\``);
                    return make(part, f.type);
                });
                return emit({ op: 'tuple', items: fields }, type);
            }
            case 'variant': {
                const payload =
                    type.tag === 'union' && type.row.tag === 'record'
                        ? type.row.fields.find((f) => f.name === value.name)?.type
                        : undefined;
                if (payload?.tag !== 'tuple') throw malformed(unit, 'holds a case of another type');
                return emit(
                    { op: 'variant', name: value.name, items: items(payload.items, value.items) },
                    type,
                );
            }
            case 'construct': {
                const named = conType(unit, type);
                const made = instance(`constructor/${named.name}/${value.name}`, named.args);
                const parts =
                    made.type.tag === 'fn'
                        ? made.type.args.map((a) => (a.tag === 'plain' ? a.value : a.read))
                        : [];
                return emit(
                    {
                        op: 'construct',
                        name: value.name,
                        items: items(parts, value.items),
                        instance: made,
                    },
                    type,
                );
            }
            case 'list': {
                const element = conType(unit, type).args[0]!;
                const cons = (tag: string) => instance(`constructor/List/${tag}`, [element]);
                let list = emit(
                    { op: 'construct', name: 'nil', items: [], instance: cons('nil') },
                    type,
                );
                for (let n = value.items.length - 1; n >= 0; n--)
                    list = emit(
                        {
                            op: 'construct',
                            name: 'cons',
                            items: [make(value.items[n]!, element), list],
                            instance: cons('cons'),
                        },
                        type,
                    );
                return list;
            }
            case 'vector': {
                const element = conType(unit, type).args[0]!;
                const call = (native: '[::]' | '[:push:]', args: ValueId[]): ValueId => {
                    const made = instance(`native/${native}`, [element]);
                    const callee = emit({ op: 'global', instance: made }, made.type);
                    return emit({ op: 'call', callee, args }, type);
                };
                let vector = call('[::]', []);
                for (const item of value.items)
                    vector = call('[:push:]', [vector, make(item, element)]);
                return vector;
            }
        }
    };
    body.result = make(entry.value, entry.type);
    const rebuilt: IRFunction = { ...fn, body };
    return freezeTree({
        ...unit,
        // The initializer's own bindings and loans are gone with the code that used them.
        bindings: unit.bindings.filter((b) => b.kind === 'global'),
        loans: [],
        functions: [rebuilt],
    });
}

const tupleItems = (unit: IRUnit, type: SemanticType): readonly SemanticType[] =>
    type.tag === 'tuple' ? type.items : fail(unit, 'holds a tuple of another type');
const conType = (unit: IRUnit, type: SemanticType) =>
    type.tag === 'con' ? type : fail(unit, 'holds a value of another type');
const fail = (unit: IRUnit, what: string): never => {
    throw malformed(unit, what);
};
const malformed = (unit: IRUnit, what: string) =>
    new BackendDiagnostic(
        'constant-failed',
        `The constant \`${unit.definition}\` ${what}`,
        unit.functions[0]?.body.origin,
    );
