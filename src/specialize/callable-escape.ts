import {
    eachSource,
    nestedBlocks,
    type IRBlock,
    type Instruction,
    type UnwindStep,
    type ValueId,
} from '../typed-ir/typed-ir.ts';

/**
 * Every value used anywhere in `body` other than as the callee of a `call`,
 * including uses from nested blocks, block results and unwind steps. A callable
 * value absent from this set keeps its statically known code; one present may
 * reach indirect calls, so its code joins its type's member set. Shared by
 * representation inference and its independent verifier.
 */
export function escapingValues(body: IRBlock): Set<ValueId> {
    const escaping = new Set<ValueId>();
    const block = (b: IRBlock): void => {
        escaping.add(b.result);
        for (const i of b.instructions) {
            uses(i, escaping);
            for (const nested of nestedBlocks(i)) block(nested);
        }
    };
    block(body);
    return escaping;
}

/** Add the values an instruction reads, except the callee of a call. */
function uses(i: Instruction, out: Set<ValueId>): void {
    switch (i.op) {
        case 'string':
            for (const part of i.parts) out.add(part.value);
            break;
        case 'tuple':
        case 'construct':
        case 'variant':
        case 'lens-tuple':
        case 'lens-variant':
        case 'lens-construct':
            for (const item of i.items) out.add(item);
            break;
        case 'record':
            for (const part of i.parts)
                if (part.kind === 'field') {
                    if (part.value !== undefined) out.add(part.value);
                } else if ('value' in part.source) out.add(part.source.value);
            break;
        case 'inject':
        case 'supply':
        case 'widen':
        case 'bind':
        case 'case':
        case 'case-focus':
            out.add(i.value);
            break;
        case 'aslens':
            out.add(i.initial);
            break;
        case 'swap':
            out.add(i.lens);
            out.add(i.value);
            break;
        case 'borrow':
            out.add(i.lens);
            break;
        case 'call':
            for (const arg of i.args) out.add(arg);
            unwind(i.unwind, out);
            break;
        case 'native':
            for (const arg of i.args) out.add(arg);
            unwind(i.unwind, out);
            break;
        case 'throw':
            out.add(i.value);
            unwind(i.unwind, out);
            break;
        case 'closure':
            for (const capture of i.captures) out.add(capture.value);
            break;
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
            break;
        case 'loop':
            if (i.each) out.add(eachSource(i.each));
            break;
        default: {
            const exhaustive: never = i;
            return exhaustive;
        }
    }
}

function unwind(steps: readonly UnwindStep[] | undefined, out: Set<ValueId>): void {
    if (!steps) return;
    for (const step of steps) if (step.kind === 'discard') out.add(step.value);
}
