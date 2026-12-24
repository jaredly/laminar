/**
 * Phase 2 of docs/plans/ts-benchmark-improvements-plan.md: prove, from the optimized IR alone,
 * that a function is a read-only "vector field reader" whose element storage is trusted. The
 * result is a decision per reader-shaped definition; production lowering is unchanged until
 * phase 3 consumes it.
 *
 * Two shapes are recognized, both purely structurally:
 *
 * - `vector-field` (`key(i, ~nodes)`): acquire the borrowed vector, index it with `native/[]`,
 *   borrow the element lens, copy/scalar-read one static field, and release. `height` keeps the
 *   exact `i < 0 ? 0 : read` guard of the benchmark.
 * - `tuple-field` (`key(~item)`): a scope that copies one static field out of a borrowed tuple.
 *
 * A reader is eligible only when every direct call site reaches storage this analysis can trace
 * back to a compiler-created `native/array` local. The trace crosses direct calls with a
 * monotone fixpoint over vector-lens parameters, so a generic caller such as mergesort's `merge`
 * resolves its element tuple through the concrete seed planted in `kernel`. Unseeded cycles stay
 * untrusted; a parameter reached by two different tuple types becomes unknown.
 *
 * The analysis never mutates the frozen program and never looks at source or benchmark names.
 */
import { scalarCopyType } from '@/src/typed-ir/place-semantics.ts';
import { useIndex } from '@/src/optimized-ir/native.ts';
import {
    isEncodedInt,
    nestedBlocks,
    typeKey,
    type Cleanup,
    type IRBlock,
    type IRFunction,
    type IRUnit,
    type Instruction,
    type SlotRef,
    type ValueId,
} from '@/src/typed-ir/typed-ir.ts';
import type { SemanticType, SemanticFlow } from '@/src/frontend/elaborated.ts';
import type { OptimizedProgram } from '@/src/optimized-ir/optimized-ir.ts';
import { nativeDefinition } from '@/src/definition-names.ts';

/**
 * A recognized reader. `valueParameter` is the parameter index of the borrowed value container
 * (the vector in `vector-field`, the tuple in `tuple-field`). `indexParameter` is the parameter
 * supplying the vector index. `tupleParameter` names the parameter that yields the tuple being
 * read; the vector element and the borrowed tuple both derive from `valueParameter` today, so it
 * equals `valueParameter`, but keeping it explicit leaves room for a future three-parameter form.
 */
export type ReaderShape =
    | {
          kind: 'vector-field';
          valueParameter: number;
          tupleParameter: number;
          indexParameter: number;
          field: number;
          guard: 'nonnegative-index' | undefined;
      }
    | { kind: 'tuple-field'; valueParameter: number; field: number };

export type AccessDecision = {
    definition: string;
    shape: ReaderShape;
    eligible: boolean;
    element?: SemanticType;
    fieldType?: SemanticType;
    /** Rejection reasons; empty exactly when `eligible` is true. */
    reasons: readonly string[];
};

export type VectorAccessAnalysis = {
    decisions: readonly AccessDecision[];
    /** Only eligible decisions, keyed by definition identity. */
    fastReader(definition: string): AccessDecision | undefined;
    /**
     * Phase 4: a direct call argument that may pass the caller's own lens handle instead of a
     * borrowed adapter, with no preparation and no caller-side finish.
     */
    transparentArgument(call: Instruction, position: number): boolean;
    /**
     * Phase 5: the types of the fields, all scalars, when an index operation only feeds the `dup`
     * right after it. Asked with either of the two. The element is then read without a lens, and
     * copied field by field.
     */
    copiedFields(instruction: Instruction): readonly SemanticType[] | undefined;
    /** The `acquire` value whose `rt.borrow` adapter lowering may be skipped. */
    transparentAcquire(value: ValueId): boolean;
};

const NATIVE_ARRAY = nativeDefinition('array');
const NATIVE_DUP = nativeDefinition('dup');
const NATIVE_INDEX = nativeDefinition('[]');
const NATIVE_LT = nativeDefinition('<');
const VECTOR = 'Vector';

/** All instructions in a block, in deterministic source order, nested bodies inline. */
function flatten(block: IRBlock): Instruction[] {
    const out: Instruction[] = [];
    for (const instruction of block.instructions) {
        out.push(instruction);
        for (const nested of nestedBlocks(instruction)) out.push(...flatten(nested));
    }
    return out;
}

/** Every block in a root, including nested bodies, so cleanup obligations are visible. */
function allBlocks(block: IRBlock): IRBlock[] {
    const out: IRBlock[] = [block];
    for (const instruction of block.instructions)
        for (const nested of nestedBlocks(instruction)) out.push(...allBlocks(nested));
    return out;
}

const hasOut = (i: Instruction): i is Instruction & { out: { id: ValueId; type: SemanticFlow } } =>
    'out' in i;

const slotEmptyNoPermit = (slot: SlotRef): boolean =>
    slot.path.length === 0 && slot.permit === undefined;

/**
 * The call emitter prepares a flow argument with `arg.replace(materialize(arg.peek()))`.
 * `materialize` in lower.ts rebuilds `tuple` and `record` values into fresh storage; every
 * other type is returned unchanged. Skipping the preparation is therefore inert only when the
 * argument's read type is not a tuple or record. Keep this in step with lower.ts.
 */
const inertMaterialization = (flow: SemanticFlow): boolean =>
    flow.tag !== 'flow' || (flow.read.tag !== 'tuple' && flow.read.tag !== 'record');

const valueOfFlow = (flow: SemanticFlow): SemanticType =>
    flow.tag === 'plain' ? flow.value : flow.read;

/** The element type of `Vector(E)`, if `type` is that shape. */
function vectorElement(type: SemanticType): SemanticType | undefined {
    return type.tag === 'con' && type.name === VECTOR && type.args.length === 1
        ? type.args[0]
        : undefined;
}

const isInt = (type: SemanticType): boolean =>
    type.tag === 'con' && type.name === 'Int' && type.args.length === 0;

const isZero = (instruction: Instruction): boolean =>
    instruction.op === 'constant' &&
    isEncodedInt(instruction.value) &&
    instruction.value.int === '0';

const cleanupKey = (cleanup: Cleanup): string =>
    cleanup.kind === 'release'
        ? `release:${cleanup.loan}`
        : cleanup.kind === 'restored'
          ? `restored:${cleanup.slot.place}:${JSON.stringify(cleanup.slot.path)}`
          : cleanup.kind === 'drop-place'
            ? `drop:${cleanup.slot.place}:${JSON.stringify(cleanup.slot.path)}`
            : `end:${cleanup.slot.place}:${JSON.stringify(cleanup.slot.path)}`;

function sameCleanups(actual: readonly Cleanup[], expected: readonly Cleanup[]): boolean {
    if (actual.length !== expected.length) return false;
    const left = actual.map(cleanupKey).sort();
    const right = expected.map(cleanupKey).sort();
    return left.every((value, index) => value === right[index]);
}

/** The parameter's bound place, when it is a plain binding. */
function parameterSlot(parameter: IRFunction['parameters'][number]): SlotRef | undefined {
    return parameter.pattern.kind === 'bind' ? parameter.pattern.slot : undefined;
}

function functionTypeOf(
    instruction: Instruction,
    producer: ReadonlyMap<ValueId, Instruction>,
): (SemanticType & { tag: 'fn' }) | undefined {
    if (instruction.op === 'native')
        return instruction.instance.type.tag === 'fn' ? instruction.instance.type : undefined;
    if (instruction.op !== 'call') return undefined;
    const callee = producer.get(instruction.callee);
    const type =
        callee?.op === 'global'
            ? callee.instance.type
            : callee && hasOut(callee)
              ? valueOfFlow(callee.out.type)
              : undefined;
    return type?.tag === 'fn' ? type : undefined;
}

type RootInfo = {
    unit: IRUnit;
    root: IRBlock;
    /** Present when the root is a function body rather than the unit entry. */
    fn?: IRFunction;
    /** Set only when `fn` is the definition's entry-closure function. */
    defId?: string;
    producer: Map<ValueId, Instruction>;
    order: Map<Instruction, number>;
    /**
     * Place identity -> flat indices of moves, gives, aslens holds and owned-argument uses.
     * Invalidation is flow-sensitive: an event only distrusts acquires *after* it, because a
     * seed may legitimately be moved after it is handed to a callee (mergesort's `kernel`
     * returns its vector after `passes` has borrowed it).
     */
    invalidated: Map<string, number[]>;
    /** Places captured by a closure anywhere in this root. A capture is never undone. */
    captured: Set<string>;
    uses: ReturnType<typeof useIndex>;
    /** Callee value identity -> number of `call` instructions naming it. */
    calleeCount: Map<ValueId, number>;
    /** Parameter place -> parameter index. */
    paramByPlace: Map<string, number>;
};

function invalidate(map: Map<string, number[]>, place: string, index: number): void {
    const list = map.get(place);
    if (list) list.push(index);
    else map.set(place, [index]);
}

function buildRoot(unit: IRUnit, root: IRBlock, fn: IRFunction | undefined): RootInfo {
    const instructions = flatten(root);
    const producer = new Map<ValueId, Instruction>();
    const order = new Map<Instruction, number>();
    const calleeCount = new Map<ValueId, number>();
    instructions.forEach((instruction, index) => {
        order.set(instruction, index);
        if (hasOut(instruction)) producer.set(instruction.out.id, instruction);
        if (instruction.op === 'call')
            calleeCount.set(instruction.callee, (calleeCount.get(instruction.callee) ?? 0) + 1);
    });
    const invalidated = new Map<string, number[]>();
    const captured = new Set<string>();
    for (const [index, instruction] of instructions.entries()) {
        if (instruction.op === 'closure')
            instruction.captures.forEach((capture) => captured.add(capture.place));
        else if (instruction.op === 'move') invalidate(invalidated, instruction.slot.place, index);
        else if (instruction.op === 'give') {
            const from = instruction.from;
            if ('place' in from) invalidate(invalidated, from.place, index);
            else if ('loan' in from) {
                const loan = unit.loans.find((candidate) => candidate.id === from.loan);
                if (loan) invalidate(invalidated, loan.place, index);
            }
        } else if (instruction.op === 'aslens') {
            instruction.holds.forEach((slot) => invalidate(invalidated, slot.place, index));
            const initial = producer.get(instruction.initial);
            if (initial?.op === 'acquire') invalidate(invalidated, initial.slot.place, index);
        } else if (instruction.op === 'call' || instruction.op === 'native') {
            const type = functionTypeOf(instruction, producer);
            if (!type) continue;
            instruction.args.forEach((arg, position) => {
                const flow = type.args[position];
                if (flow?.tag !== 'flow' || flow.lensMode !== 'own') return;
                const actual = producer.get(arg);
                if (actual?.op === 'acquire') invalidate(invalidated, actual.slot.place, index);
            });
        }
    }
    const paramByPlace = new Map<string, number>();
    fn?.parameters.forEach((parameter, index) => {
        const slot = parameterSlot(parameter);
        if (slot) paramByPlace.set(slot.place, index);
    });
    return {
        unit,
        root,
        ...(fn ? { fn } : {}),
        producer,
        order,
        invalidated,
        captured,
        uses: useIndex(root),
        calleeCount,
        paramByPlace,
    };
}

/** The function a definition's entry closure names, exactly as lower.ts builds definitions. */
function definitionFunction(unit: IRUnit): IRFunction | undefined {
    const closure = unit.entry.instructions.find((i) => i.op === 'closure');
    if (!closure || closure.op !== 'closure') return undefined;
    return unit.functions.find((fn) => fn.id === closure.function);
}

type DefinitionRecord = { id: string; unit: IRUnit; fn: IRFunction };

function signatureOwns(unit: IRUnit, index: number): boolean {
    const type = unit.signature.type;
    if (type.tag !== 'fn') return false;
    const flow = type.args[index];
    return flow?.tag === 'flow' && flow.lensMode === 'own';
}

type Match = { shape?: ReaderShape; reasons: Set<string> };

/**
 * Match the read of one static field through an element loan. `expectedCleanup` is the block's
 * own cleanup obligation: `[drop index, restored vector]` at the function root, empty inside the
 * false arm of `height`.
 */
function matchReadTail(
    block: IRBlock,
    p0: string,
    p1: string,
    unit: IRUnit,
    expectedCleanup: readonly Cleanup[],
    reasons: Set<string>,
): { field: number; scopeOut: ValueId } | undefined {
    const scope = block.instructions.find((i) => i.op === 'scope' && i.out.id === block.result);
    if (!scope || scope.op !== 'scope') return undefined;
    const body = scope.body;
    const borrow = body.instructions.find((i) => i.op === 'borrow');
    // `key`-style readers of a generic field copy-read; `height` reads a concrete `Int` field
    // with scalar-read. Both are the same single static projection.
    const copyRead = body.instructions.find((i) => i.op === 'copy-read' || i.op === 'scalar-read');
    if (
        !borrow ||
        borrow.op !== 'borrow' ||
        !copyRead ||
        (copyRead.op !== 'copy-read' && copyRead.op !== 'scalar-read')
    )
        return undefined;
    if (body.instructions.length !== 2) reasons.add('extra-effects');
    const loanId = borrow.loan;
    const loan = unit.loans.find((l) => l.id === loanId);
    if (!loan) return undefined;
    const field = copyRead.slot.path[0];
    if (
        copyRead.slot.path.length !== 1 ||
        typeof field !== 'number' ||
        !Number.isInteger(field) ||
        field < 0 ||
        copyRead.slot.permit !== loanId ||
        copyRead.slot.place !== loan.place
    )
        return undefined;
    if (!loan.owners?.some((owner) => owner.place === p1 && owner.path.length === 0))
        return undefined;
    if (!sameCleanups(body.cleanup, [{ kind: 'release', loan: loanId }]))
        reasons.add('extra-effects');
    // The borrowed element lens and its operands must sit in the same block as the scope.
    const nativeIndex = block.instructions.find((i) => hasOut(i) && i.out.id === borrow.lens);
    if (
        !nativeIndex ||
        nativeIndex.op !== 'native' ||
        nativeIndex.instance.definition !== NATIVE_INDEX
    )
        return undefined;
    const [indexValue, parentLens] = nativeIndex.args;
    if (indexValue === undefined || parentLens === undefined || nativeIndex.args.length !== 2)
        return undefined;
    const indexRead = block.instructions.find((i) => hasOut(i) && i.out.id === indexValue);
    if (
        !indexRead ||
        indexRead.op !== 'scalar-read' ||
        indexRead.slot.place !== p0 ||
        !slotEmptyNoPermit(indexRead.slot)
    )
        return undefined;
    const acquire = block.instructions.find((i) => hasOut(i) && i.out.id === parentLens);
    if (
        !acquire ||
        acquire.op !== 'acquire' ||
        acquire.slot.place !== p1 ||
        !slotEmptyNoPermit(acquire.slot)
    )
        return undefined;
    if (!sameCleanups(block.cleanup, expectedCleanup)) reasons.add('extra-effects');
    const consumed = new Set<Instruction>([
        scope,
        borrow as Instruction,
        copyRead as Instruction,
        nativeIndex,
        indexRead,
        acquire,
    ]);
    if (block.instructions.some((i) => !consumed.has(i))) reasons.add('extra-effects');
    return { field, scopeOut: scope.out.id };
}

function matchVectorField(def: DefinitionRecord): Match {
    const { fn, unit } = def;
    const reasons = new Set<string>();
    if (fn.parameters.length !== 2) return { reasons };
    const index = fn.parameters[0]!;
    const vector = fn.parameters[1]!;
    const p0 = parameterSlot(index);
    const p1 = parameterSlot(vector);
    if (!p0 || !p1 || index.lensPlace || !vector.lensPlace) return { reasons };
    if (vector.lensPlace !== p1.place) return { reasons };
    if (!isInt(index.pattern.type)) return { reasons };
    if (!vectorElement(vector.pattern.type)) return { reasons };
    const rootCleanup: Cleanup[] = [
        { kind: 'drop-place', slot: p0 },
        { kind: 'restored', slot: p1, type: vector.pattern.type },
    ];
    const body = fn.body;
    const plain = matchReadTail(body, p0.place, p1.place, unit, rootCleanup, reasons);
    if (plain)
        return {
            shape: {
                kind: 'vector-field',
                valueParameter: 1,
                tupleParameter: 1,
                indexParameter: 0,
                field: plain.field,
                guard: undefined,
            },
            reasons,
        };
    // Guarded form: scalar-read index, compare with zero, true arm returns zero, false arm reads.
    const guardRead = body.instructions.find(
        (i) => i.op === 'scalar-read' && i.slot.place === p0.place,
    );
    const zero = body.instructions.find((i) => isZero(i));
    const less = body.instructions.find(
        (i) =>
            i.op === 'native' &&
            i.instance.definition === NATIVE_LT &&
            guardRead !== undefined &&
            zero !== undefined &&
            hasOut(i) &&
            i.args.length === 2 &&
            i.args[0] === (guardRead as Instruction & { out: { id: ValueId } }).out.id &&
            i.args[1] === (zero as Instruction & { out: { id: ValueId } }).out.id,
    );
    const guardCase = body.instructions.find(
        (i) =>
            i.op === 'case' &&
            less !== undefined &&
            i.value === (less as Instruction & { out: { id: ValueId } }).out.id,
    );
    if (
        !guardRead ||
        !zero ||
        !less ||
        !guardCase ||
        guardCase.op !== 'case' ||
        guardCase.out.id !== body.result ||
        guardCase.cases.length !== 2 ||
        guardCase.cases.some((arm) => arm.setup?.length || arm.restored?.length)
    )
        return { reasons };
    const trueArm = guardCase.cases.find(
        (arm) => arm.pattern.kind === 'literal' && arm.pattern.value === true,
    );
    const falseArm = guardCase.cases.find(
        (arm) => arm.pattern.kind === 'literal' && arm.pattern.value === false,
    );
    if (!trueArm || !falseArm) return { reasons };
    if (
        trueArm.body.instructions.length !== 1 ||
        !isZero(trueArm.body.instructions[0]!) ||
        trueArm.body.result !==
            (trueArm.body.instructions[0] as Instruction & { out: { id: ValueId } }).out.id ||
        trueArm.body.cleanup.length !== 0
    )
        return { reasons };
    const read = matchReadTail(falseArm.body, p0.place, p1.place, unit, [], reasons);
    if (!read) return { reasons };
    if (!sameCleanups(body.cleanup, rootCleanup)) reasons.add('extra-effects');
    const consumed = new Set<Instruction>([guardRead, zero, less, guardCase]);
    if (body.instructions.some((i) => !consumed.has(i))) reasons.add('extra-effects');
    return {
        shape: {
            kind: 'vector-field',
            valueParameter: 1,
            tupleParameter: 1,
            indexParameter: 0,
            field: read.field,
            guard: 'nonnegative-index',
        },
        reasons,
    };
}

function matchTupleField(def: DefinitionRecord): Match {
    const { fn } = def;
    const reasons = new Set<string>();
    if (fn.parameters.length !== 1) return { reasons };
    const tuple = fn.parameters[0]!;
    const slot = parameterSlot(tuple);
    if (!slot || !tuple.lensPlace || tuple.lensPlace !== slot.place) return { reasons };
    if (tuple.pattern.type.tag !== 'tuple') return { reasons };
    const body = fn.body;
    const scope = body.instructions.find((i) => i.op === 'scope' && i.out.id === body.result);
    if (!scope || scope.op !== 'scope') return { reasons };
    if (body.instructions.some((i) => i !== scope)) reasons.add('extra-effects');
    if (!sameCleanups(body.cleanup, [{ kind: 'restored', slot, type: tuple.pattern.type }]))
        reasons.add('extra-effects');
    if (scope.body.instructions.length !== 1) reasons.add('extra-effects');
    if (scope.body.cleanup.length !== 0) reasons.add('extra-effects');
    const copyRead = scope.body.instructions.find((i) => i.op === 'copy-read');
    if (
        !copyRead ||
        copyRead.op !== 'copy-read' ||
        copyRead.slot.place !== slot.place ||
        copyRead.slot.permit !== undefined ||
        copyRead.slot.path.length !== 1
    )
        return { reasons };
    const field = copyRead.slot.path[0];
    if (typeof field !== 'number' || !Number.isInteger(field) || field < 0) return { reasons };
    if (field >= tuple.pattern.type.items.length) return { reasons };
    return {
        shape: { kind: 'tuple-field', valueParameter: 0, field },
        reasons,
    };
}

function matchReader(def: DefinitionRecord): Match {
    const reasons = new Set<string>();
    if (def.fn.captures.length !== 0) reasons.add('extra-effects');
    def.fn.parameters.forEach((_, index) => {
        if (signatureOwns(def.unit, index)) reasons.add('owned-parameter');
    });
    const vector = matchVectorField(def);
    if (vector.shape) {
        vector.reasons.forEach((reason) => reasons.add(reason));
        return { shape: vector.shape, reasons };
    }
    const tuple = matchTupleField(def);
    tuple.reasons.forEach((reason) => reasons.add(reason));
    return tuple.shape ? { shape: tuple.shape, reasons } : { reasons };
}

/** The element tuple type produced by a `native/array` call, if this is one. */
function nativeArrayElement(
    instruction: Instruction,
    producer: ReadonlyMap<ValueId, Instruction>,
): SemanticType | undefined {
    if (instruction.op === 'native') {
        return instruction.instance.definition === NATIVE_ARRAY && hasOut(instruction)
            ? vectorElement(valueOfFlow(instruction.out.type))
            : undefined;
    }
    if (instruction.op !== 'call') return undefined;
    const callee = producer.get(instruction.callee);
    return callee?.op === 'global' &&
        callee.instance.definition === NATIVE_ARRAY &&
        hasOut(instruction)
        ? vectorElement(valueOfFlow(instruction.out.type))
        : undefined;
}

/**
 * Whether what is lent is still a vector of `element`. A write may change the type of its place, and
 * then the place no longer holds what it was bound to.
 */
const lendsVectorOf = (
    acquire: Instruction & { op: 'acquire' },
    element: SemanticType | undefined,
): boolean => {
    const lent = vectorElement(valueOfFlow(acquire.out.type));
    return !!lent && !!element && typeKey(lent) === typeKey(element);
};

type State = { kind: 'bottom' } | { kind: 'unknown' } | { kind: 'type'; type: SemanticType };

const BOTTOM: State = { kind: 'bottom' };
const UNKNOWN: State = { kind: 'unknown' };

/** The state of the value passed to a vector-lens parameter, at one direct call edge. */
function actualState(
    edge: { info: RootInfo; call: Instruction & { op: 'call' } },
    actual: ValueId,
    seeded: ReadonlyMap<string, SemanticType>,
    states: ReadonlyMap<string, State>,
): State {
    const { info } = edge;
    const acquire = info.producer.get(actual);
    if (!acquire || acquire.op !== 'acquire') return UNKNOWN;
    if (!slotEmptyNoPermit(acquire.slot)) return UNKNOWN;
    const place = acquire.slot.place;
    if (info.captured.has(place)) return UNKNOWN;
    const index = info.order.get(acquire);
    if (index === undefined) return UNKNOWN;
    if ((info.invalidated.get(place) ?? []).some((event) => event < index)) return UNKNOWN;
    const seed = seeded.get(place);
    if (seed) return lendsVectorOf(acquire, seed) ? { kind: 'type', type: seed } : UNKNOWN;
    if (!info.defId || !info.fn) return UNKNOWN;
    const parameter = info.paramByPlace.get(place);
    if (parameter === undefined) return UNKNOWN;
    if (!lendsVectorOf(acquire, vectorElement(info.fn.parameters[parameter]!.pattern.type)))
        return UNKNOWN;
    const state = states.get(`${info.defId}#${parameter}`);
    return state ?? BOTTOM;
}

export function analyzeVectorAccess(
    optimized: OptimizedProgram,
    options: { exported?: ReadonlySet<string> } = {},
): VectorAccessAnalysis {
    const program = optimized.body;

    const roots: RootInfo[] = [];
    const definitions = new Map<string, DefinitionRecord>();
    for (const unit of program.units) {
        const rootFunction = unit.definition ? definitionFunction(unit) : undefined;
        if (unit.definition && rootFunction)
            definitions.set(unit.definition, { id: unit.definition, unit, fn: rootFunction });
        roots.push(buildRoot(unit, unit.entry, undefined));
        for (const fn of unit.functions) roots.push(buildRoot(unit, fn.body, fn));
    }
    // Annotate the root built for each definition's closure function with its definition identity.
    for (const [id, def] of definitions)
        for (const info of roots) if (info.unit === def.unit && info.fn === def.fn) info.defId = id;

    // Seed: a place bound to the result of a compiler-created `native/array`.
    const seeded = new Map<string, SemanticType>();
    for (const info of roots)
        for (const instruction of info.order.keys())
            if (instruction.op === 'bind' && instruction.pattern.kind === 'bind') {
                const slot = instruction.pattern.slot;
                if (!slotEmptyNoPermit(slot)) continue;
                const produced = info.producer.get(instruction.value);
                if (!produced) continue;
                const element = nativeArrayElement(produced, info.producer);
                if (element) seeded.set(slot.place, element);
            }

    // Every direct call to a user definition, and every global instance of a user definition.
    type Edge = { info: RootInfo; call: Instruction & { op: 'call' }; callee: DefinitionRecord };
    const edges: Edge[] = [];
    const globalsByDefinition = new Map<
        string,
        { info: RootInfo; global: Instruction & { op: 'global' } }[]
    >();
    for (const info of roots)
        for (const instruction of info.order.keys()) {
            if (instruction.op === 'global') {
                const list = globalsByDefinition.get(instruction.instance.definition);
                if (list) list.push({ info, global: instruction });
                else
                    globalsByDefinition.set(instruction.instance.definition, [
                        { info, global: instruction },
                    ]);
            } else if (instruction.op === 'call' && !instruction.detached && !instruction.share) {
                const callee = info.producer.get(instruction.callee);
                if (callee?.op !== 'global') continue;
                const target = definitions.get(callee.instance.definition);
                if (target) edges.push({ info, call: instruction, callee: target });
            }
        }

    // Vector-lens parameters reached by direct calls carry an element tuple type.
    const vectorParameters = new Map<string, { def: DefinitionRecord; index: number }>();
    for (const def of definitions.values())
        def.fn.parameters.forEach((parameter, index) => {
            if (!parameter.lensPlace) return;
            if (signatureOwns(def.unit, index)) return;
            if (!vectorElement(parameter.pattern.type)) return;
            vectorParameters.set(`${def.id}#${index}`, { def, index });
        });

    // A definition used beyond the direct calls above (first-class, exported, detached) could be
    // given a lens on anything, so nothing is known of its parameters.
    const openDefinitions = new Set<string>(options.exported);
    for (const [id, entries] of globalsByDefinition)
        for (const { info, global } of entries) {
            const computational = info.uses.computational.get(global.out.id) ?? 0;
            if (computational > (info.calleeCount.get(global.out.id) ?? 0)) openDefinitions.add(id);
        }
    for (const info of roots)
        for (const instruction of info.order.keys()) {
            if (instruction.op !== 'call' || !(instruction.detached || instruction.share)) continue;
            const callee = info.producer.get(instruction.callee);
            if (callee?.op === 'global') openDefinitions.add(callee.instance.definition);
        }

    const states = new Map<string, State>();
    for (const [key, { def }] of vectorParameters)
        if (openDefinitions.has(def.id)) states.set(key, UNKNOWN);
    const merge = (key: string, contribution: State): boolean => {
        if (contribution.kind === 'bottom') return false;
        const current = states.get(key) ?? BOTTOM;
        if (current.kind === 'bottom') {
            states.set(key, contribution);
            return true;
        }
        if (current.kind === 'unknown') return false;
        if (contribution.kind === 'unknown') {
            states.set(key, UNKNOWN);
            return true;
        }
        if (typeKey(current.type) === typeKey(contribution.type)) return false;
        states.set(key, UNKNOWN);
        return true;
    };
    const propagate = (unresolvedIsUnknown: boolean): boolean => {
        let changed = false;
        for (const edge of edges) {
            const calleeParameters = edge.callee.fn.parameters;
            edge.call.args.forEach((actual, position) => {
                const key = `${edge.callee.id}#${position}`;
                if (!vectorParameters.has(key) || position >= calleeParameters.length) return;
                let contribution = actualState(edge, actual, seeded, states);
                if (unresolvedIsUnknown && contribution.kind === 'bottom') contribution = UNKNOWN;
                if (merge(key, contribution)) changed = true;
            });
        }
        return changed;
    };
    // Monotone seed propagation; unresolved cycles stay bottom so they do not poison a seeded
    // parameter. A second pass then treats any still-unresolved edge as unproven.
    while (propagate(false));
    while (propagate(true));

    const invalidAt = (info: RootInfo, place: string, index: number | undefined): boolean =>
        info.captured.has(place) ||
        (index !== undefined && (info.invalidated.get(place) ?? []).some((event) => event < index));

    // Phase 4: prove that a direct call may receive the caller's own lens handle directly. The
    // callee parameter must be a non-owned flow lens whose body never gives, moves, captures,
    // returns, ends or owns-out the handle (writes are fine), and the caller's parameter must
    // itself be reachable only from compiler-created storage. Opaque roots and cycles stay
    // untrusted, so their adapters and preparation remain.
    const infoByDefinition = new Map<string, RootInfo>();
    for (const info of roots) if (info.defId) infoByDefinition.set(info.defId, info);

    /** A producer map for a definition body, reusing the root's when it is the same body. */
    const definitionProducer = (def: DefinitionRecord): ReadonlyMap<ValueId, Instruction> => {
        const info = infoByDefinition.get(def.id);
        if (info) return info.producer;
        const producer = new Map<ValueId, Instruction>();
        for (const instruction of flatten(def.fn.body))
            if (hasOut(instruction)) producer.set(instruction.out.id, instruction);
        return producer;
    };

    const safety = new Map<string, boolean>();
    /** The callee's parameter at `index` is a non-owned lens that never finishes or escapes. */
    const safeParameter = (def: DefinitionRecord, index: number): boolean => {
        const key = `${def.id}#${index}`;
        const cached = safety.get(key);
        if (cached !== undefined) return cached;
        const decide = (): boolean => {
            const { fn, unit } = def;
            const parameter = fn.parameters[index];
            if (!parameter?.lensPlace) return false;
            if (
                parameter.pattern.kind !== 'bind' ||
                parameter.pattern.slot.place !== parameter.lensPlace
            )
                return false;
            if (signatureOwns(unit, index)) return false;
            const signature = unit.signature.type;
            if (signature.tag !== 'fn') return false;
            const flow = signature.args[index];
            if (flow?.tag !== 'flow') return false;
            // A flow result could hand a lens (or a view of it) back to the caller.
            if (fn.type.result.tag === 'flow') return false;
            const producer = definitionProducer(def);
            const instructions = flatten(fn.body);
            // A borrowed match or an explicit lens transform could observe or re-back the
            // parameter. Reject every parameter rather than reason about each shape.
            if (instructions.some((i) => i.op === 'aslens' || i.op === 'case-focus')) return false;
            for (const instruction of instructions) {
                if (instruction.op === 'move') {
                    if (
                        !instruction.slot.path.length &&
                        instruction.slot.place === parameter.lensPlace
                    )
                        return false;
                } else if (instruction.op === 'give') {
                    const from = instruction.from;
                    const place =
                        'place' in from
                            ? from.place
                            : unit.loans.find((loan) => loan.id === from.loan)?.place;
                    if (place === parameter.lensPlace) return false;
                } else if (instruction.op === 'closure') {
                    for (const capture of instruction.captures) {
                        if (capture.place === parameter.lensPlace) return false;
                        const captured = producer.get(capture.value);
                        if (
                            captured?.op === 'acquire' &&
                            captured.slot.place === parameter.lensPlace
                        )
                            return false;
                    }
                } else if (instruction.op === 'call' || instruction.op === 'native') {
                    const type = functionTypeOf(instruction, producer);
                    for (const [position, actual] of instruction.args.entries()) {
                        const target = type?.args[position];
                        if (target?.tag !== 'flow' || target.lensMode !== 'own') continue;
                        const produced = producer.get(actual);
                        if (
                            produced?.op === 'acquire' &&
                            produced.slot.place === parameter.lensPlace
                        )
                            return false;
                    }
                }
            }
            for (const block of allBlocks(fn.body))
                for (const cleanup of block.cleanup)
                    if (cleanup.kind === 'end' && cleanup.slot.place === parameter.lensPlace)
                        return false;
            const result = producer.get(fn.body.result);
            if (result?.op === 'acquire' && result.slot.place === parameter.lensPlace) return false;
            if (result?.op === 'move' && result.slot.place === parameter.lensPlace) return false;
            if (result?.op === 'borrow') {
                const lens = producer.get(result.lens);
                if (lens?.op === 'acquire' && lens.slot.place === parameter.lensPlace) return false;
            }
            return true;
        };
        const value = decide();
        safety.set(key, value);
        return value;
    };

    // Every non-owned lens parameter of a direct definition is a candidate trust target.
    const lensParameterKeys = new Map<string, { def: DefinitionRecord; index: number }>();
    for (const def of definitions.values()) {
        const signature = def.unit.signature.type;
        def.fn.parameters.forEach((parameter, index) => {
            if (!parameter.lensPlace) return;
            if (signature.tag !== 'fn') return;
            const flow = signature.args[index];
            if (flow?.tag !== 'flow' || flow.lensMode === 'own') return;
            lensParameterKeys.set(`${def.id}#${index}`, { def, index });
        });
    }
    const parameterTrusted = new Map<string, boolean>();
    const untrusted = new Set<string>();
    for (const [key, { def }] of lensParameterKeys) {
        parameterTrusted.set(key, false);
        if (openDefinitions.has(def.id)) untrusted.add(key);
    }
    // Each direct call edge into a lens parameter contributes: the actual must be a plain
    // acquire, otherwise that path may be opaque.
    const incoming = new Map<
        string,
        { info: RootInfo; acquire: Instruction & { op: 'acquire' } }[]
    >();
    for (const edge of edges) {
        if (edge.call.taskOperation) continue;
        edge.call.args.forEach((actual, position) => {
            const key = `${edge.callee.id}#${position}`;
            if (!lensParameterKeys.has(key)) return;
            const acquire = edge.info.producer.get(actual);
            if (!acquire || acquire.op !== 'acquire' || !slotEmptyNoPermit(acquire.slot)) {
                untrusted.add(key);
                return;
            }
            const list = incoming.get(key);
            if (list) list.push({ info: edge.info, acquire });
            else incoming.set(key, [{ info: edge.info, acquire }]);
        });
    }
    type EdgeSource =
        | { kind: 'local' }
        | { kind: 'parameter'; key: string }
        | { kind: 'untrusted' };
    /** Where the caller's actual handle came from: compiler storage, a trusted parameter, or not. */
    const edgeSource = (info: RootInfo, acquire: Instruction & { op: 'acquire' }): EdgeSource => {
        const place = acquire.slot.place;
        if (info.captured.has(place)) return { kind: 'untrusted' };
        const index = info.order.get(acquire);
        if (index === undefined) return { kind: 'untrusted' };
        if ((info.invalidated.get(place) ?? []).some((event) => event < index))
            return { kind: 'untrusted' };
        const parameter = info.paramByPlace.get(place);
        if (parameter !== undefined) {
            if (!info.defId) return { kind: 'untrusted' };
            const bound = info.fn?.parameters[parameter];
            if (!bound || bound.lensPlace !== place) return { kind: 'untrusted' };
            return { kind: 'parameter', key: `${info.defId}#${parameter}` };
        }
        // Captures may hold host-injected lenses; only compiler-created locals are trusted.
        if (info.fn?.captures.some((capture) => capture.place === place))
            return { kind: 'untrusted' };
        return { kind: 'local' };
    };
    // Trust is a property of each lens parameter. Parameters that only forward among themselves
    // are one strongly connected component: it is trusted when every edge from outside the
    // component comes from trusted storage and at least one such edge exists. A closed,
    // unseeded cycle never becomes trusted. Process components in dependency order.
    const adjacency = new Map<string, string[]>();
    for (const key of lensParameterKeys.keys()) adjacency.set(key, []);
    for (const [target, list] of incoming)
        for (const edge of list) {
            const source = edgeSource(edge.info, edge.acquire);
            if (source.kind === 'parameter' && adjacency.has(source.key))
                adjacency.get(source.key)!.push(target);
        }
    let counter = 0;
    const indices = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const components: string[][] = [];
    const connect = (node: string): void => {
        indices.set(node, counter);
        low.set(node, counter);
        counter += 1;
        stack.push(node);
        onStack.add(node);
        for (const next of adjacency.get(node)!) {
            if (!indices.has(next)) {
                connect(next);
                low.set(node, Math.min(low.get(node)!, low.get(next)!));
            } else if (onStack.has(next))
                low.set(node, Math.min(low.get(node)!, indices.get(next)!));
        }
        if (low.get(node) !== indices.get(node)) return;
        const component: string[] = [];
        while (true) {
            const member = stack.pop()!;
            onStack.delete(member);
            component.push(member);
            if (member === node) break;
        }
        components.push(component);
    };
    for (const node of lensParameterKeys.keys()) if (!indices.has(node)) connect(node);
    // Tarjan emits sinks first; trusting flows against the edges, so visit sources first.
    const ordered = [...components].reverse();
    const componentOf = new Map<string, number>();
    ordered.forEach((component, index) => component.forEach((key) => componentOf.set(key, index)));
    const trustedComponents = ordered.map(() => false);
    ordered.forEach((component, index) => {
        const members = new Set(component);
        if (component.some((key) => untrusted.has(key))) return;
        let external = 0;
        for (const key of component)
            for (const edge of incoming.get(key) ?? []) {
                const source = edgeSource(edge.info, edge.acquire);
                if (source.kind === 'untrusted') return;
                if (source.kind === 'local') {
                    external += 1;
                    continue;
                }
                if (members.has(source.key)) continue;
                const owner = componentOf.get(source.key);
                if (owner === undefined || !trustedComponents[owner]) return;
                external += 1;
            }
        if (!external) return;
        trustedComponents[index] = true;
        for (const key of component) parameterTrusted.set(key, true);
    });

    const transparentCalls = new Map<Instruction, Set<number>>();
    const transparentAcquires = new Set<ValueId>();
    const callerPlaceEligible = (info: RootInfo, place: string): boolean => {
        if (!info.fn || !info.defId) return false;
        const parameter = info.paramByPlace.get(place);
        if (parameter === undefined) return false;
        const bound = info.fn.parameters[parameter];
        if (!bound || bound.lensPlace !== place) return false;
        return parameterTrusted.get(`${info.defId}#${parameter}`) === true;
    };
    for (const edge of edges) {
        if (edge.call.taskOperation) continue;
        edge.call.args.forEach((actual, position) => {
            const key = `${edge.callee.id}#${position}`;
            if (!lensParameterKeys.has(key) || !safeParameter(edge.callee, position)) return;
            // The ordinary emitter takes the read type from the instantiated callee signature;
            // the tail emitter takes it from the acquire. Both preparations must be inert.
            const instantiated = functionTypeOf(edge.call, edge.info.producer)?.args[position];
            if (instantiated?.tag !== 'flow' || !inertMaterialization(instantiated)) return;
            const acquire = edge.info.producer.get(actual);
            if (!acquire || acquire.op !== 'acquire' || !slotEmptyNoPermit(acquire.slot)) return;
            if (!inertMaterialization(acquire.out.type)) return;
            const id = (acquire as Instruction & { out: { id: ValueId } }).out.id;
            if ((edge.info.uses.computational.get(id) ?? 0) !== 1) return;
            // Discard unwind steps may name a not-yet-consumed temporary. The adapter's
            // finish is a no-op, so lowering drops those steps rather than finishing the
            // caller's own handle; no other cleanup edge is representable here.
            if (!callerPlaceEligible(edge.info, acquire.slot.place)) return;
            const index = edge.info.order.get(acquire);
            if (
                index === undefined ||
                (edge.info.invalidated.get(acquire.slot.place) ?? []).some((event) => event < index)
            )
                return;
            const positions = transparentCalls.get(edge.call);
            if (positions) positions.add(position);
            else transparentCalls.set(edge.call, new Set([position]));
            transparentAcquires.add(id);
        });
    }

    // Phase 5: `dup(~v[i])`, where `v` is a trusted parameter that lends tuples of scalars.
    const copied = new Map<Instruction, readonly SemanticType[]>();
    const copyElement = (
        info: RootInfo,
        read: Instruction,
        next: Instruction | undefined,
    ): void => {
        if (read.op !== 'native' || read.instance.definition !== NATIVE_INDEX) return;
        if (next?.op !== 'native' || next.instance.definition !== NATIVE_DUP) return;
        if (next.args[0] !== read.out.id) return;
        if (info.uses.computational.get(read.out.id) !== 1) return;
        if (info.uses.cleanup.get(read.out.id)) return;
        const parent = info.producer.get(read.args[1]!);
        if (parent?.op !== 'acquire' || !slotEmptyNoPermit(parent.slot)) return;
        if (info.uses.computational.get(parent.out.id) !== 1) return;
        const { place } = parent.slot;
        if (invalidAt(info, place, info.order.get(read)) || !callerPlaceEligible(info, place))
            return;
        const parameter = info.paramByPlace.get(place)!;
        if (!lendsVectorOf(parent, vectorElement(info.fn!.parameters[parameter]!.pattern.type)))
            return;
        const state = states.get(`${info.defId}#${parameter}`);
        if (state?.kind !== 'type' || state.type.tag !== 'tuple') return;
        const { items } = state.type;
        if (!items.length || !items.every(scalarCopyType)) return;
        copied.set(read, items);
        copied.set(next, items);
        transparentAcquires.add(parent.out.id);
    };
    for (const info of roots)
        for (const block of allBlocks(info.root))
            block.instructions.forEach((read, k) =>
                copyElement(info, read, block.instructions[k + 1]),
            );

    const tupleCallSite = (
        info: RootInfo,
        call: Instruction & { op: 'call' },
        shape: ReaderShape & { kind: 'tuple-field' },
    ): { element: SemanticType; fieldType: SemanticType } | { reason: string } => {
        if (call.args.length !== 1) return { reason: 'not-element-lens' };
        const actual = call.args[0]!;
        const elementLens = info.producer.get(actual);
        let operands: readonly ValueId[] | undefined;
        if (elementLens?.op === 'native' && elementLens.instance.definition === NATIVE_INDEX)
            operands = elementLens.args;
        else if (elementLens?.op === 'call') {
            const callee = info.producer.get(elementLens.callee);
            if (callee?.op === 'global' && callee.instance.definition === NATIVE_INDEX)
                operands = elementLens.args;
        }
        if (!operands || operands.length !== 2) return { reason: 'not-element-lens' };
        if (!elementLens || !hasOut(elementLens)) return { reason: 'not-element-lens' };
        const elementUses = info.uses.computational.get(elementLens.out.id) ?? 0;
        const elementCleanup = info.uses.cleanup.get(elementLens.out.id) ?? 0;
        if (elementUses !== 1 || elementCleanup !== 0) return { reason: 'escaped' };
        const parent = info.producer.get(operands[1]!);
        if (!parent || parent.op !== 'acquire' || !slotEmptyNoPermit(parent.slot))
            return { reason: 'unproven-caller' };
        const parentUses =
            info.uses.computational.get(
                (parent as Instruction & { out: { id: ValueId } }).out.id,
            ) ?? 0;
        const parentCleanup =
            info.uses.cleanup.get((parent as Instruction & { out: { id: ValueId } }).out.id) ?? 0;
        if (parentUses !== 1 || parentCleanup !== 0) return { reason: 'escaped' };
        const place = parent.slot.place;
        if (invalidAt(info, place, info.order.get(parent))) return { reason: 'unproven-caller' };
        let element = seeded.get(place);
        if (element) {
            if (!lendsVectorOf(parent, element)) return { reason: 'unproven-caller' };
        } else {
            if (!info.defId || !info.fn) return { reason: 'unproven-caller' };
            const parameter = info.paramByPlace.get(place);
            if (parameter === undefined) return { reason: 'unproven-caller' };
            if (!lendsVectorOf(parent, vectorElement(info.fn.parameters[parameter]!.pattern.type)))
                return { reason: 'unproven-caller' };
            const state = states.get(`${info.defId}#${parameter}`);
            if (state?.kind !== 'type') return { reason: 'unproven-caller' };
            element = state.type;
        }
        if (element.tag !== 'tuple') return { reason: 'non-scalar-field' };
        const fieldType = element.items[shape.field];
        if (!fieldType || !scalarCopyType(fieldType)) return { reason: 'non-scalar-field' };
        return { element, fieldType };
    };

    const candidates = [...definitions.values()]
        .map((def) => ({ def, match: matchReader(def) }))
        .filter(
            (
                candidate,
            ): candidate is { def: DefinitionRecord; match: Match & { shape: ReaderShape } } =>
                candidate.match.shape !== undefined,
        )
        .sort((a, b) => (a.def.id < b.def.id ? -1 : a.def.id > b.def.id ? 1 : 0));

    const decisions: AccessDecision[] = [];
    const fast = new Map<string, AccessDecision>();
    for (const { def, match } of candidates) {
        const shape = match.shape;
        const reasons = new Set(match.reasons);
        if (options.exported?.has(def.id)) reasons.add('exported');

        const callSites: { info: RootInfo; call: Instruction & { op: 'call' } }[] = [];
        let firstClass = false;
        for (const entry of globalsByDefinition.get(def.id) ?? []) {
            // A `discard` in an argument-unwind edge is ordinary disposal of the callee
            // temporary, not a first-class use: the global is still only ever called.
            const computational = entry.info.uses.computational.get(entry.global.out.id) ?? 0;
            const callees = entry.info.calleeCount.get(entry.global.out.id) ?? 0;
            if (computational > callees) firstClass = true;
            for (const instruction of entry.info.order.keys())
                if (instruction.op === 'call' && instruction.callee === entry.global.out.id) {
                    callSites.push({ info: entry.info, call: instruction });
                    if (instruction.detached || instruction.share || instruction.taskOperation)
                        reasons.add('unsupported-call');
                }
        }
        if (firstClass) reasons.add('first-class-use');
        if (!callSites.length) reasons.add('unproven-caller');

        let element: SemanticType | undefined;
        let fieldType: SemanticType | undefined;
        if (shape.kind === 'vector-field') {
            const state = states.get(`${def.id}#${shape.valueParameter}`);
            if (state?.kind !== 'type') reasons.add('unproven-caller');
            else {
                element = state.type;
                if (element.tag !== 'tuple') reasons.add('non-scalar-field');
                else {
                    fieldType = element.items[shape.field];
                    if (!fieldType || !scalarCopyType(fieldType)) reasons.add('non-scalar-field');
                }
            }
        } else {
            let first: { element: SemanticType; fieldType: SemanticType } | undefined;
            for (const site of callSites) {
                const result = tupleCallSite(site.info, site.call, shape);
                if ('reason' in result) {
                    reasons.add(result.reason);
                    continue;
                }
                if (
                    first &&
                    (typeKey(first.element) !== typeKey(result.element) ||
                        typeKey(first.fieldType) !== typeKey(result.fieldType))
                )
                    reasons.add('conflicting-instantiation');
                first ??= result;
            }
            element = first?.element;
            fieldType = first?.fieldType;
        }

        const eligible = reasons.size === 0;
        const decision: AccessDecision = {
            definition: def.id,
            shape,
            eligible,
            ...(element ? { element } : {}),
            ...(fieldType ? { fieldType } : {}),
            reasons: [...reasons].sort(),
        };
        decisions.push(decision);
        if (eligible) fast.set(def.id, decision);
    }
    return {
        decisions,
        fastReader: (definition) => fast.get(definition),
        transparentArgument: (call, position) => transparentCalls.get(call)?.has(position) === true,
        copiedFields: (instruction) => copied.get(instruction),
        transparentAcquire: (value) => transparentAcquires.has(value),
    };
}
