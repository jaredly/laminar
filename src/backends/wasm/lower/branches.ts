import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import { global, globalSet } from '../runtime.ts';
import { call, get, i32, iff, ins, set, type Instruction as I } from '../syntax.ts';
import { unit } from './module.ts';
import { bind, condition, endpoint, focus } from './patterns.ts';
import { clean, value, type FunctionState, type LowerBlock } from './state.ts';

/**
 * A `case`, or a `case-focus`, which reads its subject through the owner's lens. Each arm is a
 * test and a branch that leaves the block around them all, so running past the last one is a trap.
 */
export function lowerCase(
    f: FunctionState,
    i: Extract<ConcreteInstruction, { op: 'case' | 'case-focus' }>,
    lowerBlock: LowerBlock,
): I {
    const { low, b } = f;
    const subjectId = f.types.get(i.value)!,
        subjectLayout = i.op === 'case' ? subjectId : endpoint(low, subjectId);
    const subject = b.save(
        i.op === 'case' ? value(f, i.value) : call('lens_get', value(f, i.value)),
    );
    const joined = b.local(),
        label = `case${b.fn.locals.length}`;
    const branches = b.into(() => {
        f.withArms<(typeof i.cases)[number]>(i.cases, (arm) => {
            const test = condition(f, arm.pattern, subject, subjectLayout);
            const branch = b.into(() => {
                clean(f, arm.setup ?? []);
                if ('place' in arm) {
                    const lens = focus(f, arm.pattern, value(f, i.value));
                    f.places.set(arm.place, lens);
                    f.loans.set(arm.loan, lens);
                    // The view layout follows the slots in its body; scalar and tuple projections use the same cells.
                } else bind(f, arm.pattern, subject, subjectLayout);
                const got = lowerBlock(f, arm.body);
                b.emit(set(joined, got));
                clean(f, arm.restored ?? []);
                b.emit(ins('br', [], label));
            });
            b.emit(iff(test, branch));
        });
        b.trap(2);
    });
    b.emit({ op: 'block', immediate: label, args: [], then: branches });
    return get(joined);
}

export function lowerTry(
    f: FunctionState,
    i: Extract<ConcreteInstruction, { op: 'try' }>,
    lowerBlock: LowerBlock,
): I {
    const { b } = f;
    const result = b.local(),
        label = `catch${b.fn.locals.length}`;
    const attempt = b.into(() =>
        f.withHandler(label, () => b.emit(set(result, lowerBlock(f, i.body)))),
    );
    b.emit({ op: 'block', immediate: label, args: [], then: attempt });
    const handled = b.into(() => {
        f.values.set(i.caught.id, b.save(global('error')));
        f.types.set(i.caught.id, i.caught.layout);
        // Clear the error before the handler's own code, which checks the same flag after
        // each call and would take this error for one of its own.
        b.emit(globalSet('error', i32(0)));
        b.emit(set(result, lowerBlock(f, i.handler)));
    });
    b.emit(iff(global('error'), handled));
    return get(result);
}

export function lowerThrow(f: FunctionState, i: Extract<ConcreteInstruction, { op: 'throw' }>): I {
    const { b } = f;
    // Cleanups are user code, so the error becomes pending only after them.
    const thrown = b.save(value(f, i.value));
    clean(f, i.unwind);
    b.emit(globalSet('error', thrown));
    // Nothing can catch an uncaught throw: after the unwind it traps. The
    // payload stays in the `error` global, undecoded (Phase 7).
    if (i.uncaught) b.trap(4);
    else b.emit(ins('br', [], f.handler));
    return unit;
}
