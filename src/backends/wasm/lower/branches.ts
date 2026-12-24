import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import { global, globalSet } from '../runtime.ts';
import { call, get, i32, iff, ins, set } from '../syntax.ts';
import { unit } from './module.ts';
import { bind, condition, endpoint, focus } from './patterns.ts';
import {
    boxedValue,
    clean,
    lensOf,
    lensValue,
    pointerWord,
    saveValue,
    value,
    valueFromPointer,
    type FunctionState,
    type LowerBlock,
    type LoweredValue,
} from './state.ts';

/**
 * A `case`, or a `case-focus`, which reads its subject through the owner's lens. Each arm is a
 * test and a branch that leaves the block around them all, so running past the last one is a trap.
 * The join stays a boxed pointer word: a scalar arm result is materialized on its own branch, so
 * an untaken arm never allocates.
 */
export function lowerCase(
    f: FunctionState,
    i: Extract<ConcreteInstruction, { op: 'case' | 'case-focus' }>,
    lowerBlock: LowerBlock,
): LoweredValue {
    const { low, b } = f;
    const subjectId = f.types.get(i.value)!,
        subjectLayout = i.op === 'case' ? subjectId : endpoint(low, subjectId);
    const subject = b.save(
        i.op === 'case'
            ? pointerWord(f, value(f, i.value), 'case subject')
            : call('lens_get', lensOf(value(f, i.value), 'case-focus owner').pointer),
    );
    const joined = b.local(),
        label = `case${b.fn.locals.length}`;
    const branches = b.into(() => {
        f.withArms<(typeof i.cases)[number]>(i.cases, (arm) => {
            const test = condition(f, arm.pattern, subject, subjectLayout);
            const branch = b.into(() => {
                clean(f, arm.setup ?? []);
                if ('place' in arm) {
                    const lens = focus(
                        f,
                        arm.pattern,
                        lensOf(value(f, i.value), 'case-focus owner').pointer,
                    );
                    f.places.set(arm.place, lensValue(lens));
                    f.loans.set(arm.loan, lensValue(lens));
                    // The view layout follows the slots in its body; scalar and tuple projections use the same cells.
                } else bind(f, arm.pattern, subject, subjectLayout);
                const got = pointerWord(f, lowerBlock(f, arm.body), 'case join');
                b.emit(set(joined, got));
                clean(f, arm.restored ?? []);
                b.emit(ins('br', [], label));
            });
            b.emit(iff(test, branch));
        });
        b.trap(2);
    });
    b.emit({ op: 'block', immediate: label, args: [], then: branches });
    return valueFromPointer(low, i.out, get(joined));
}

export function lowerTry(
    f: FunctionState,
    i: Extract<ConcreteInstruction, { op: 'try' }>,
    lowerBlock: LowerBlock,
): LoweredValue {
    const { b } = f;
    const result = b.local(),
        label = `catch${b.fn.locals.length}`;
    const attempt = b.into(() =>
        f.withHandler(label, () => {
            const got = pointerWord(f, lowerBlock(f, i.body), 'try result');
            b.emit(set(result, got));
        }),
    );
    b.emit({ op: 'block', immediate: label, args: [], then: attempt });
    const handled = b.into(() => {
        f.values.set(i.caught.id, saveValue(f, boxedValue(i.caught.layout, global('error'))));
        f.types.set(i.caught.id, i.caught.layout);
        // Clear the error before the handler's own code, which checks the same flag after
        // each call and would take this error for one of its own.
        b.emit(globalSet('error', i32(0)));
        const got = pointerWord(f, lowerBlock(f, i.handler), 'try handler result');
        b.emit(set(result, got));
    });
    b.emit(iff(global('error'), handled));
    return valueFromPointer(f.low, i.out, get(result));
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
