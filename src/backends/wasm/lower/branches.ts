import type { ConcreteBlock, ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import type { Cleanup } from '@/src/typed-ir/typed-ir.ts';
import {
    armPatterns,
    patternBinders,
    type IRArmPattern,
    type IRPattern,
} from '@/src/typed-ir/typed-ir.ts';
import { fieldAccessCode } from '../layout.ts';
import { add, global, globalSet, listStepName, load, op } from '../runtime.ts';
import { call, get, i32, iff, ins, set, type Instruction as I } from '../syntax.ts';
import {
    isWasmScalarKind,
    layout,
    listPairLayout,
    literalScalar,
    physicalFields,
    scalarType,
    tag,
    unit,
    unsupported,
} from './module.ts';
import { onePattern } from '@/src/typed-ir/expand-arms.ts';
import { passIsDiscarded, rewindArena } from './arena.ts';
import {
    capacityOf,
    countOf,
    emptySlot,
    slotAt,
    slotKey,
    slotValue,
    writeCount,
} from './tables.ts';
import { bind, bindLowered, condition, endpoint, focus, focusLayout } from './patterns.ts';
import {
    boxedValue,
    clean,
    lensOf,
    lensValue,
    pointerWord,
    readScalar,
    saveValue,
    scalarValue,
    unitValue,
    value,
    valueFromPointer,
    type FunctionState,
    type LowerBlock,
    type LoweredValue,
} from './state.ts';

/** The scalar type that a join can keep in a typed local, when every arm agrees on it. */
function scalarJoinType(
    f: FunctionState,
    outLayout: string,
    armLayouts: readonly (string | undefined)[],
): { readonly type: 'i32' | 'i64' | 'f64' } | undefined {
    const kind = layout(f.low, outLayout).kind;
    if (!isWasmScalarKind(kind)) return undefined;
    const type = scalarType(f.low, outLayout);
    for (const arm of armLayouts) {
        if (arm === undefined) continue;
        if (layout(f.low, arm).kind !== kind || scalarType(f.low, arm) !== type) return undefined;
    }
    return { type };
}

/** A scalar condition for a scalar case subject, or undefined when the pattern needs an address. */
function scalarPatternCondition(
    f: FunctionState,
    p: IRPattern,
    raw: I,
    layoutId: string,
): I | undefined {
    if (p.kind === 'literal') {
        const literal = literalScalar(f.low, layoutId, p.value);
        if (!literal) return undefined;
        return op(`${literal.type}.eq`, raw, literal.value);
    }
    if (p.kind === 'bind' || p.kind === 'drop') return i32(1);
    return undefined;
}

/**
 * Binds the places of an arm with the first of its `patterns` that matched, as `matched` says of
 * each but the last. A place has the same local whichever that was, for the arm's one body.
 */
function bindAny(
    f: FunctionState,
    patterns: readonly IRPattern[],
    matched: readonly I[],
    bindOne: (p: IRPattern) => void,
): void {
    const { b } = f;
    const places = patternBinders(patterns[0]!).map((p) => p.slot.place);
    const joined = new Map<string, string>();
    const bodies = patterns.map((p) =>
        b.into(() => {
            // A scalar place has its own local already, which each pattern after the first sets.
            bindOne(p);
            for (const place of places) {
                if (f.scalarPlaces.has(place)) continue;
                if (!joined.has(place)) joined.set(place, b.local());
                b.emit(set(joined.get(place)!, f.places.get(place)!.pointer));
            }
        }),
    );
    joined.forEach((local, place) => f.places.set(place, lensValue(get(local))));
    if (bodies.every((body) => !body.length)) return;
    const [last, ...others] = bodies.toReversed();
    const chosen = others.reduce(
        (rest, body, n) => [iff(matched[others.length - 1 - n]!, body, rest)],
        last!,
    );
    chosen.forEach((one) => b.emit(one));
}

/**
 * A `case`, or a `case-focus`, which reads its subject through the owner's lens. Each arm is a
 * test and a branch that leaves the block around them all, so running past the last one is a trap.
 * A scalar subject tests literal patterns raw without boxing the subject; a scalar join stays in
 * a typed local when every arm returns the same scalar layout and none needs an address. Otherwise
 * the join stays a boxed pointer word, with a scalar arm materialized on its own branch so an
 * untaken arm never allocates.
 */
export function lowerCase(
    f: FunctionState,
    i: Extract<ConcreteInstruction, { op: 'case' | 'case-focus' }>,
    lowerBlock: LowerBlock,
): LoweredValue {
    const { low, b } = f;
    const cases = i.cases as readonly {
        pattern: IRArmPattern;
        body: ConcreteBlock;
        setup?: readonly Cleanup[];
        restored?: readonly Cleanup[];
        place?: string;
        loan?: string;
    }[];
    const subjectId = f.types.get(i.value)!,
        subjectLayout = i.op === 'case' ? subjectId : endpoint(low, subjectId);
    const subjectValue = value(f, i.value);
    let scalarSubject: { readonly raw: I; readonly conditions: I[][] } | undefined;
    if (i.op === 'case' && isWasmScalarKind(layout(low, subjectId).kind)) {
        if (subjectValue.kind === 'scalar' || subjectValue.kind === 'boxed') {
            const raw =
                subjectValue.kind === 'scalar'
                    ? subjectValue.value
                    : b.save(
                          readScalar(f, subjectValue, 'case subject'),
                          scalarType(low, subjectId),
                      );
            const conditions = cases.map((arm) =>
                armPatterns(arm.pattern).map((p) => scalarPatternCondition(f, p, raw, subjectId)),
            );
            if (conditions.every((some): some is I[] => some.every((c) => c !== undefined)))
                scalarSubject = { raw, conditions };
        }
    }
    const subject = scalarSubject
        ? undefined
        : b.save(
              i.op === 'case'
                  ? pointerWord(f, subjectValue, 'case subject')
                  : call('lens_get', lensOf(value(f, i.value), 'case-focus owner').pointer),
          );
    const join = scalarJoinType(
        f,
        i.out.layout,
        cases.map((arm) => (arm.body.diverges ? undefined : arm.body.layout)),
    );
    const joined = join ? b.local(join.type) : b.local(),
        label = `case${b.fn.locals.length}`;
    const branches = b.into(() => {
        f.withArms<(typeof cases)[number]>(cases, (arm) => {
            const patterns = armPatterns(arm.pattern);
            const tests = scalarSubject
                ? scalarSubject.conditions[cases.indexOf(arm)]!
                : patterns.map((p) => condition(f, p, subject!, subjectLayout));
            // Kept, since `bindAny` asks again which one matched.
            const matched = tests.length > 1 ? tests.map((test) => b.save(test)) : tests;
            const test = matched.reduce((a, c) => op('i32.or', a, c));
            const branch = b.into(() => {
                clean(f, arm.setup ?? []);
                if (arm.place !== undefined) {
                    const pattern = onePattern(arm.pattern);
                    const lens = focus(
                        f,
                        pattern,
                        lensOf(value(f, i.value), 'case-focus owner').pointer,
                        subjectLayout,
                    );
                    const viewLayout = focusLayout(low, pattern, subjectLayout);
                    f.places.set(arm.place, lensValue(lens));
                    f.placeTypes.set(arm.place, viewLayout);
                    f.loans.set(arm.loan!, lensValue(lens));
                    const armLoan = low.loans.get(arm.loan!);
                    if (armLoan?.place) f.placeTypes.set(armLoan.place, viewLayout);
                    // The view layout follows the slots in its body; scalar and tuple projections use the same cells.
                } else {
                    const bindOne = (p: IRPattern): void =>
                        scalarSubject
                            ? bindLowered(
                                  f,
                                  p,
                                  scalarValue(
                                      subjectId,
                                      scalarType(low, subjectId),
                                      scalarSubject.raw,
                                  ),
                                  subjectLayout,
                              )
                            : bind(f, p, subject!, subjectLayout, f.borrowed.has(i.value));
                    if (patterns.length === 1) bindOne(patterns[0]!);
                    else bindAny(f, patterns, matched, bindOne);
                }
                const got = lowerBlock(f, arm.body);
                if (!arm.body.diverges) {
                    if (join) b.emit(set(joined, readScalar(f, got, 'case join')));
                    else b.emit(set(joined, pointerWord(f, got, 'case join')));
                    clean(f, arm.restored ?? []);
                    b.emit(ins('br', [], label));
                }
            });
            b.emit(iff(test, branch));
        });
        b.trap(2);
    });
    b.emit({ op: 'block', immediate: label, args: [], then: branches });
    return join
        ? scalarValue(i.out.layout, join.type, get(joined))
        : valueFromPointer(low, i.out, get(joined));
}

type Loop = Extract<ConcreteInstruction, { op: 'loop' }>;
type Each = NonNullable<Loop['each']>;

/** Starts a pass: branches to `end` after the last element, and otherwise gives the pass its own. */
type Walk = (end: string) => void;

/** Make `id` a lens value of the pass, on an element where the source holds it. */
function lend(f: FunctionState, id: string, held: string, lens: I): void {
    f.types.set(id, held);
    f.lensValues.add(id);
    f.values.set(id, lensValue(lens));
}

/** A walk along the list that `list` is a lens on, by way of a cursor that `list_step` moves on. */
function listWalk(f: FunctionState, { list, element }: Each & { kind: 'list' }): Walk {
    const { b, low } = f;
    const cursor = b.save(b.words([lensOf(value(f, list), 'list lens').pointer, i32(0)]));
    return (end) => {
        const listLayout = endpoint(low, f.types.get(list)!);
        const pair = physicalFields(low, listPairLayout(low, listLayout));
        const head = pair[0],
            tail = pair[1];
        if (!head || !tail) unsupported('List cons pair has no head and tail fields');
        const lens = b.save(
            call(
                listStepName,
                cursor,
                i32(tag(low, 'cons')),
                i32(head.offset),
                i32(fieldAccessCode(head)),
                i32(tail.offset),
            ),
        );
        b.emit(ins('br_if', [op('i32.eqz', lens)], end));
        lend(f, element.id, element.layout, lens);
    };
}

/**
 * A walk over the occupied slots of the table that `table` is a lens on. The slot array is found
 * once: the loop's loan lets nothing grow, shrink or replace it. A slot holds a word for the box of
 * the key and one for the box of the value, and a lens is on that word, so that a write changes
 * what the slot holds. A move loop, whose table is its own, moves both out and empties the slot
 * before the pass, so that a throw leaves a table that drops what is left.
 */
function tableWalk(
    f: FunctionState,
    { table, key, value: held, take }: Each & { kind: 'table' },
): Walk {
    const { b, low } = f;
    const source = b.save(call('lens_get', lensOf(value(f, table), 'table lens').pointer));
    const slots = b.save(load(source)),
        capacity = b.save(capacityOf(source)),
        at = b.local();
    b.emit(set(at, i32(0)));
    return (end) => {
        const slot = b.local(),
            label = `slots${b.fn.locals.length}`;
        const next = b.into(() => {
            b.emit(ins('br_if', [op('i32.ge_u', get(at), capacity)], end));
            b.emit(set(slot, slotAt(slots, get(at))));
            b.emit(set(at, add(get(at), i32(1))));
            b.emit(ins('br_if', [op('i32.eqz', slotKey(get(slot)))], label));
        });
        b.emit({ op: 'loop', immediate: label, args: [], then: next });
        // The key is the first word of a slot, and the value the second.
        const parts = [
            [key, get(slot), slotKey(get(slot))],
            [held, add(get(slot), i32(4)), slotValue(get(slot))],
        ] as const;
        for (const [given, address, box] of parts) {
            if (!given) continue;
            if (!take) lend(f, given.id, given.layout, b.save(b.lens(0, address)));
            else {
                f.types.set(given.id, given.layout);
                f.values.set(given.id, saveValue(f, valueFromPointer(low, given, box)));
            }
        }
        if (take) {
            b.emit(emptySlot(get(slot)));
            b.emit(writeCount(source, op('i32.sub', countOf(source), i32(1))));
        }
    };
}

/**
 * A `loop`, whose body runs once and then again for as long as it gives `true`. All passes share the
 * locals of the function. What a pass leaves for the next is in the cells of the places around the
 * loop, or in the locals of scalar ones, so nothing is handed on at the jump. A throw leaves from
 * inside, as from any block.
 */
export function lowerLoop(f: FunctionState, i: Loop, lowerBlock: LowerBlock): LoweredValue {
    const { b } = f;
    const label = `for${b.fn.locals.length}`,
        end = `${label}end`;
    const walk = i.each && (i.each.kind === 'list' ? listWalk(f, i.each) : tableWalk(f, i.each));
    const outside = f.places;
    const pass = b.into(() =>
        f.withArms([i.body], (body) => {
            // Each loop has its own mark, since one may be in a pass of another.
            const mark = passIsDiscarded(f, i) ? b.local() : undefined;
            if (mark !== undefined) b.emit(set(mark, global('heap')));
            walk?.(end);
            const got = lowerBlock(f, body);
            for (const [place, lens] of outside)
                if (f.places.get(place) !== lens) unsupported(`A pass moves the place ${place}`);
            if (body.diverges) return;
            const again = b.save(readScalar(f, got, 'loop condition'));
            if (mark !== undefined) rewindArena(f, mark);
            b.emit(ins('br_if', [again], label));
        }),
    );
    const loop: I = { op: 'loop', immediate: label, args: [], then: pass };
    b.emit(walk ? { op: 'block', immediate: end, args: [], then: [loop] } : loop);
    return unitValue();
}

export function lowerTry(
    f: FunctionState,
    i: Extract<ConcreteInstruction, { op: 'try' }>,
    lowerBlock: LowerBlock,
): LoweredValue {
    const { b } = f;
    const join = scalarJoinType(f, i.out.layout, [
        i.body.diverges ? undefined : i.body.layout,
        i.handler.diverges ? undefined : i.handler.layout,
    ]);
    const result = join ? b.local(join.type) : b.local(),
        label = `catch${b.fn.locals.length}`;
    const attempt = b.into(() =>
        f.withHandler(label, () => {
            const got = lowerBlock(f, i.body);
            if (!i.body.diverges)
                b.emit(
                    set(
                        result,
                        join ? readScalar(f, got, 'try result') : pointerWord(f, got, 'try result'),
                    ),
                );
        }),
    );
    b.emit({ op: 'block', immediate: label, args: [], then: attempt });
    const handled = b.into(() => {
        f.values.set(i.caught.id, saveValue(f, boxedValue(i.caught.layout, global('error'))));
        f.types.set(i.caught.id, i.caught.layout);
        // Clear the error before the handler's own code, which checks the same flag after
        // each call and would take this error for one of its own.
        b.emit(globalSet('error', i32(0)));
        const got = lowerBlock(f, i.handler);
        if (!i.handler.diverges)
            b.emit(
                set(
                    result,
                    join
                        ? readScalar(f, got, 'try handler result')
                        : pointerWord(f, got, 'try handler result'),
                ),
            );
    });
    b.emit(iff(global('error'), handled));
    return join
        ? scalarValue(i.out.layout, join.type, get(result))
        : valueFromPointer(f.low, i.out, get(result));
}

export function lowerThrow(
    f: FunctionState,
    i: Extract<ConcreteInstruction, { op: 'throw' }>,
): LoweredValue {
    const { b } = f;
    // Cleanups are user code, so the error becomes pending only after them.
    const thrown = b.save(pointerWord(f, value(f, i.value), 'throw payload'));
    clean(f, i.unwind);
    b.emit(globalSet('error', thrown));
    // Nothing can catch an uncaught throw: after the unwind it traps. The
    // payload stays in the `error` global, undecoded (Phase 7).
    if (i.uncaught) b.trap(4);
    else b.emit(ins('br', [], f.handler));
    // The throw leaves no value; its nominal output only feeds unreachable code. Give that
    // dead definition the output representation the old pointer path had.
    return valueFromPointer(f.low, i.out, unit);
}
