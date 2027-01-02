import { readOnlyLenses, type ReadOnlyLenses } from '@/src/typed-ir/read-only.ts';
import { cleanupPermissions, type StorageFacts } from '@/src/optimized-ir/permissions.ts';
import { countUses } from '@/src/optimized-ir/native.ts';
import {
    eachElements,
    eachSource,
    nestedBlocks,
    type IRBlock,
    type IRFunction,
    type IRUnit,
    type Instance,
    type Instruction,
    type SlotRef,
    type UnwindStep,
} from '@/src/typed-ir/typed-ir.ts';
import type { SemanticFlow, SemanticType } from '@/src/frontend/elaborated.ts';
import { focusBacking } from '../views.ts';
import { endingArguments, lensEndings, signatureOf, type LensEndings } from './endings.ts';
import { walk, type TsModule } from './module.ts';

/**
 * A reader whose whole body is one checked read. The types are those of the definition's own
 * (possibly generic) signature. The analysis also knows the concrete seed type at the proven call
 * sites, which would disagree with the generic signature.
 */
export type FastReader =
    | {
          readonly kind: 'vector-field';
          /** The parameter that lends the vector. */
          readonly lens: number;
          /** The parameter that holds the index. */
          readonly index: number;
          /** Read as 0 at a negative index. */
          readonly guarded: boolean;
          readonly element: SemanticType;
          readonly field: number;
          readonly fieldType: SemanticType;
      }
    | {
          readonly kind: 'tuple-field';
          /** The parameter that lends the tuple. */
          readonly lens: number;
          readonly field: number;
          readonly fieldType: SemanticType;
      };

/** The exit machinery that a body needs around it. */
type ExitPlan = {
    /** The function calls itself in tail position, so its body is a loop. */
    readonly tail: boolean;
    /** Work is left for the end of the eventual result, and is kept in the `pending` list. */
    readonly pending: boolean;
    /** The body injects in tail position, so the context is put back at the exit. */
    readonly context: boolean;
    /** The self tail calls that leave work in `pending`, by output id. */
    readonly continuations: ReadonlySet<string>;
};

/** Where the function's places are kept. */
type StoragePlan = {
    /** The places that need a `let` cell. The others are constants, or another name of a value. */
    readonly cells: ReadonlySet<string>;
    /** The moves that read their place for the last time, and need not empty it. */
    readonly terminalMoves: ReadonlySet<Instruction>;
    /** The declared types of the cells that keep one type, before any arm adds its own. */
    readonly typedPlaces: ReadonlyMap<string, SemanticType>;
};

/** How the parameters and captures reach the body. */
type ParameterPlan = {
    /** The places that are the parameter itself, with no binding of their own. */
    readonly directParameters: ReadonlySet<string>;
    /** The same, for parameters that are lenses. */
    readonly directLensParameters: ReadonlySet<string>;
    /** The places that hold a lens on entry. */
    readonly lensPlaces: ReadonlySet<string>;
    /** What the places known on entry hold. */
    readonly placeTypes: ReadonlyMap<string, SemanticType>;
};

/** What the body does with the values it computes. */
type ValuePlan = {
    /** The type of every value. */
    readonly values: ReadonlyMap<string, SemanticFlow>;
    /** What each `global` names. */
    readonly instances: ReadonlyMap<string, Instance>;
    /** The globals that a call can name directly, instead of through a value. */
    readonly directGlobals: ReadonlyMap<string, Instance>;
    /** The values used other than as the callee of a call. */
    readonly firstClass: ReadonlySet<string>;
    /** `firstClass`, and the callees. */
    readonly usedValues: ReadonlySet<string>;
    readonly valueUses: ReadonlyMap<string, number>;
    /** The lenses that only a `swap` uses, with the slot it can write without a lens. */
    readonly directSwaps: ReadonlyMap<string, SlotRef>;
    /** Who finishes each lens. */
    readonly endings: LensEndings;
    /** The lenses matched by a `case-focus` whose arms all point into what it is of. */
    readonly focusedValues: ReadonlySet<string>;
    /** The body has an `inject`, which is printed as a callback. */
    readonly injects: boolean;
};

/**
 * What is decided about one function before any of it is printed. Nothing changes it afterwards:
 * what printing discovers goes in `FunctionState`, which starts from copies of `typedPlaces`,
 * `lensPlaces` and `placeTypes`.
 */
export type FunctionPlan = ExitPlan &
    StoragePlan &
    ParameterPlan &
    ValuePlan & {
        /** The function has a lens that it must end itself, which `ownedState` keeps. */
        readonly owned: boolean;
        /**
         * What a read-only lens is of may be shared, or a frozen constant, so nothing is ever
         * replaced through one: not what it read, and not in the shape a callee would want.
         */
        readonly reading: ReadOnlyLenses;
        /** Set when one checked read replaces the whole body. */
        readonly fastReader: FastReader | undefined;
    };

/** Plans `fn` of `unit`. `definition` is set when `fn` is the body of that definition. */
export function planFunction(
    m: TsModule,
    unit: IRUnit,
    fn: IRFunction,
    definition?: string,
): FunctionPlan {
    const instructions = walk(fn.body);
    const facts = m.facts.storage.find((s) => s.root === fn.body)!;
    const owned = endsLenses(fn, instructions);
    const values = planValues(m, unit, fn, instructions);
    const exit = planExit(m, fn, values, owned, definition);
    const storage = planStorage(m, fn, facts, exit, owned);
    // A fast body replaces everything the ordinary prologue would declare, so only an
    // unowned, non-tail, non-pending, context-free plan may use it.
    const fastReader =
        definition !== undefined && !owned && !exit.tail && !exit.pending && !exit.context
            ? planFastReader(m, fn, definition)
            : undefined;
    return {
        ...exit,
        ...storage,
        ...planParameters(m, fn, exit.tail, owned, storage.cells, fastReader !== undefined),
        ...values,
        owned,
        reading: readOnlyLenses(unit, fn.body, fn),
        fastReader,
    };
}

/** The unwind steps an instruction releases, after the checked-edge facts are applied. */
export function effectiveUnwind(m: TsModule, i: Instruction): readonly UnwindStep[] {
    const { options, optimized, checkedEdges } = m;
    return options.debug || !optimized.passesEnabled
        ? 'unwind' in i
            ? (i.unwind ?? [])
            : []
        : (checkedEdges.get(i)?.release ?? ('unwind' in i ? (i.unwind ?? []) : []));
}

/** Whether the function takes, captures, gives away or ends a lens of its own. */
function endsLenses(fn: IRFunction, instructions: readonly Instruction[]): boolean {
    const owns = (steps: readonly UnwindStep[]) => steps.some((c) => c.kind === 'end');
    return (
        fn.parameters.some((_, k) => {
            const t = fn.type.args[k];
            return t?.tag === 'flow' && t.lensMode === 'own';
        }) ||
        fn.captures.some((c) => c.lens) ||
        instructions.some(
            (i) =>
                (i.op === 'give' && 'place' in i.from) ||
                ('unwind' in i && owns(i.unwind ?? [])) ||
                nestedBlocks(i).some((b) => owns(b.cleanup)) ||
                ((i.op === 'case' || i.op === 'case-focus') &&
                    i.cases.some((c) => owns(c.setup ?? []) || owns(c.restored ?? []))),
        ) ||
        owns(fn.body.cleanup)
    );
}

// Mirror only the constructs that `lowerReturned` lowers in tail position. Ordinary
// nested calls/injections restore themselves and do not require exit machinery.
function planExit(
    m: TsModule,
    fn: IRFunction,
    { instances, values, endings }: ValuePlan,
    owned: boolean,
    definition: string | undefined,
): ExitPlan {
    const { options, instructionFacts } = m;
    let tail = false,
        pending = false,
        context = false;
    const continuations = new Set<string>();
    const ends = (step: UnwindStep) =>
        step.kind === 'release'
            ? endings.of.get(step.loan) === 'ends'
            : step.kind !== 'discard' ||
              (values.get(step.value)?.tag === 'flow' && endings.of.get(step.value) === 'ends');
    const active = (steps: readonly UnwindStep[]) =>
        options.debug
            ? steps.length > 0
            : cleanupPermissions(steps, values).some((c) => c.release === 'retain' && ends(c.step));
    /** Whether a self call leaves work that must wait for the eventual result. */
    const defers = (i: Instruction & { op: 'call' }): boolean => {
        const signature = signatureOf(i, values);
        return (
            (options.debug
                ? !!signature?.args.some((a) => a.tag === 'flow' && a.lensMode !== 'own')
                : instructionFacts.get(i)?.call?.checkedThrow.arguments !== 'empty' &&
                  endingArguments(i, signature, endings.of).length > 0) ||
            active(effectiveUnwind(m, i))
        );
    };
    const visitTail = (b: IRBlock, after: boolean): void => {
        const i = b.instructions.find((i) => 'out' in i && i.out.id === b.result);
        if (!i) return;
        const close = active(b.cleanup) || after;
        if (i.op === 'inject') {
            context = pending = true;
            visitTail(i.body, false);
        } else if (i.op === 'scope') visitTail(i.body, close);
        else if (i.op === 'case' || i.op === 'case-focus')
            i.cases.forEach((c) =>
                visitTail(c.body, close || active(c.setup ?? []) || active(c.restored ?? [])),
            );
        else if (i.op === 'call' && instances.get(i.callee)?.definition === definition) {
            tail = true;
            if (close || defers(i)) {
                pending = true;
                continuations.add(i.out.id);
            }
        }
    };
    if (definition) visitTail(fn.body, !!options.debug && owned);
    return { tail, pending, context, continuations };
}

function planStorage(
    m: TsModule,
    fn: IRFunction,
    facts: StorageFacts,
    { tail, pending }: ExitPlan,
    owned: boolean,
): StoragePlan {
    const { debug } = m.options;
    const cells = new Set(fn.captures.map((c) => c.place));
    (debug ? facts.debugCells : facts.releaseCells).forEach((p) => cells.add(p));
    const direct = !debug && !tail && !pending && !owned;
    if (direct) facts.releaseDirectPlaces.forEach((place) => cells.delete(place));
    return {
        cells,
        terminalMoves: new Set(direct ? facts.releaseTerminalMoves : []),
        typedPlaces: new Map(
            !debug && !tail && !owned
                ? facts.releaseTypedPlaces.map((p) => [p.place, p.type] as const)
                : [],
        ),
    };
}

function planParameters(
    m: TsModule,
    fn: IRFunction,
    tail: boolean,
    owned: boolean,
    cells: ReadonlySet<string>,
    fast: boolean,
): ParameterPlan {
    const directParameters = new Set<string>();
    const directLensParameters = new Set<string>();
    const lensPlaces = new Set<string>();
    const placeTypes = new Map<string, SemanticType>();
    fn.parameters.forEach((p, k) => {
        if (p.lensPlace) {
            lensPlaces.add(p.lensPlace);
            const t = fn.type.args[k]!;
            if (t.tag === 'flow') placeTypes.set(p.lensPlace, t.read);
            if (fast || (!m.options.debug && !tail && !owned))
                directLensParameters.add(p.lensPlace);
        } else if (
            p.pattern.kind === 'bind' &&
            // A fast body references parameters directly and has no `let` prologue.
            (fast || (!cells.has(p.pattern.slot.place) && !tail))
        )
            directParameters.add(p.pattern.slot.place);
    });
    fn.captures.forEach((c) => {
        if (c.lens) lensPlaces.add(c.place);
        placeTypes.set(c.place, c.type);
    });
    return { directParameters, directLensParameters, lensPlaces, placeTypes };
}

/** The checked read that a proven reader is, or undefined where its signature does not show one. */
function planFastReader(m: TsModule, fn: IRFunction, definition: string): FastReader | undefined {
    const shape = m.vectorAccess?.fastReader(definition)?.shape;
    if (!shape) return undefined;
    const lens = shape.valueParameter;
    const argument = fn.type.args[lens];
    const valueType = argument?.tag === 'flow' ? argument.read : argument?.value;
    if (!valueType || !fn.parameters[lens]) return undefined;
    const { field } = shape;
    if (shape.kind === 'tuple-field') {
        const fieldType = valueType.tag === 'tuple' ? valueType.items[field] : undefined;
        return fieldType && { kind: 'tuple-field', lens, field, fieldType };
    }
    const index = shape.indexParameter;
    const element =
        valueType.tag === 'con' && valueType.name === 'Vector' && valueType.args.length === 1
            ? valueType.args[0]
            : undefined;
    const fieldType = element?.tag === 'tuple' ? element.items[field] : undefined;
    if (!fn.parameters[index] || !element || !fieldType) return undefined;
    const guarded = shape.guard === 'nonnegative-index';
    return { kind: 'vector-field', lens, index, guarded, element, field, fieldType };
}

function planValues(
    m: TsModule,
    unit: IRUnit,
    fn: IRFunction,
    instructions: readonly Instruction[],
): ValuePlan {
    const { units, required } = m;
    const values = new Map<string, SemanticFlow>();
    const instances = new Map<string, Instance>();
    for (const i of instructions) {
        if ('out' in i) values.set(i.out.id, i.out.type);
        if (i.op === 'try') values.set(i.caught.id, i.caught.type);
        if (i.op === 'loop' && i.each)
            eachElements(i.each).forEach((e) => values.set(e.id, e.type));
        if (i.op === 'global') instances.set(i.out.id, i.instance);
    }
    const firstClass = new Set<string>();
    collectUses(m, fn.body, firstClass);
    const valueUses = new Map<string, number>();
    countUses(fn.body, valueUses);
    const usedValues = new Set(firstClass);
    for (const i of instructions) if (i.op === 'call') usedValues.add(i.callee);
    const pointing = new Map(
        [...m.focusFacts.values()]
            .filter((fact) => focusBacking(fact) === 'pointer')
            .map((fact) => [fact.arm.place, fact.read] as const),
    );
    return {
        values,
        instances,
        // Only dictionary-free named globals can bypass their value binding. Native
        // factories and dictionary snapshots keep their original evaluation point.
        directGlobals: new Map(
            [...instances].filter(
                ([, i]) => units.has(i.definition) && !required.get(i.definition)!.length,
            ),
        ),
        firstClass,
        usedValues,
        valueUses,
        directSwaps: planDirectSwaps(m, instructions, firstClass, valueUses),
        endings: lensEndings(m, unit, fn, values, instances, pointing),
        focusedValues: new Set(
            instructions.flatMap((i) =>
                i.op === 'case-focus' && i.cases.every((c) => pointing.has(c.place))
                    ? [i.value]
                    : [],
            ),
        ),
        injects: instructions.some((i) => i.op === 'inject'),
    };
}

function planDirectSwaps(
    m: TsModule,
    instructions: readonly Instruction[],
    firstClass: ReadonlySet<string>,
    valueUses: ReadonlyMap<string, number>,
): Map<string, SlotRef> {
    const directSwaps = new Map<string, SlotRef>();
    if (m.options.debug) return directSwaps;
    const swapUsers = new Map(
        instructions.flatMap((i) => (i.op === 'swap' ? [[i.lens, i] as const] : [])),
    );
    for (const i of instructions) {
        if (
            i.op !== 'acquire' ||
            valueUses.get(i.out.id) !== 1 ||
            m.instructionFacts.get(i)?.completion !== 'empty'
        )
            continue;
        const swap = swapUsers.get(i.out.id);
        if (
            swap &&
            (!firstClass.has(swap.out.id) ||
                (swap.out.type.tag === 'plain' &&
                    swap.out.type.value.tag === 'tuple' &&
                    !swap.out.type.value.items.length))
        )
            directSwaps.set(i.out.id, i.slot);
    }
    return directSwaps;
}

function collectUses(m: TsModule, b: IRBlock, firstClass: Set<string>): void {
    firstClass.add(b.result);
    for (const i of b.instructions) {
        if (m.options.debug || i.op !== 'bind' || i.pattern.kind !== 'drop')
            operands(i).forEach((v) => firstClass.add(v));
        if ('unwind' in i)
            effectiveUnwind(m, i).forEach((c) => {
                if (c.kind === 'discard') firstClass.add(c.value);
            });
        nestedBlocks(i).forEach((nested) => collectUses(m, nested, firstClass));
    }
}

/** The values that an instruction uses, except the callee of a call. */
export function operands(i: Instruction): readonly string[] {
    switch (i.op) {
        case 'string':
            return i.parts.map((p) => p.value);
        case 'tuple':
        case 'construct':
        case 'variant':
        case 'lens-tuple':
        case 'lens-construct':
        case 'lens-variant':
            return i.items;
        case 'record':
            return i.parts.flatMap((p) =>
                p.kind === 'field'
                    ? p.value
                        ? [p.value]
                        : []
                    : 'value' in p.source
                      ? [p.source.value]
                      : [],
            );
        case 'inject':
        case 'supply':
        case 'widen':
        case 'bind':
        case 'case':
        case 'case-focus':
        case 'throw':
            return [i.value];
        case 'aslens':
            return [i.initial];
        case 'swap':
            return [i.lens, i.value];
        case 'borrow':
            return [i.lens];
        case 'call':
            return i.args; // callee references are rendered directly
        case 'native':
            return i.args;
        case 'closure':
            return i.captures.map((c) => c.value);
        case 'constant':
        case 'trap':
        case 'need':
        case 'global':
        case 'copy-read':
        case 'borrow-read':
        case 'scalar-read':
        case 'move':
        case 'acquire':
        case 'give':
        case 'try':
        case 'scope':
            return [];
        case 'loop':
            return i.each ? [eachSource(i.each)] : [];
        default: {
            const exhaustive: never = i;
            return exhaustive;
        }
    }
}
