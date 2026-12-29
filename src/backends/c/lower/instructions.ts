import { refuseLoop, targetNames } from '@/src/backend/loops.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Lowerable } from '@/src/backend/lens-forward.ts';
import { takesName } from '@/src/backend/local-names.ts';
import { blockCleanup, borrowLoan, finishedLens, giveLens } from '@/src/backend/lowering-frame.ts';
import type { ConcreteBlock } from '@/src/concrete-ir/concrete-ir.ts';
import type { Statement } from '../syntax.ts';
import { lowerScope, lowerThrow, lowerTry } from './branches.ts';
import { lowerCall } from './calls.ts';
import { lowerCase } from './cases.ts';
import { lowerMakeCallable } from './closures.ts';
import {
    lowerAcquire,
    lowerAsLens,
    lowerBorrowRead,
    lowerConstant,
    lowerConstruct,
    lowerLensConstruct,
    lowerLensTuple,
    lowerMove,
    lowerRead,
    lowerString,
    lowerSwap,
    lowerTuple,
} from './constructs.ts';
import { unsupported } from './layouts.ts';
import { drop } from './ownership.ts';
import { bind } from './projections.ts';
import {
    declare,
    fresh,
    nothing,
    ref,
    value,
    type FunctionState,
    type Lowered,
    type Of,
} from './state.ts';

/** Lowers a block into `body` and returns its result, which is empty if that is a lens. */
export function lowerBlock(f: FunctionState, block: ConcreteBlock, body: Statement[]): Expr {
    const { low, lenses } = f;
    const finish = blockCleanup(
        block,
        f,
        (slot, body) => {
            drop(low, f.storage.get(ref(f, slot)), body);
            f.storage.put(ref(f, slot), nothing(low));
        },
        unsupported,
    );
    const tracked = f.returned.has(block.result);
    if (tracked) f.enclosingFinishes.push(finish);
    for (const i of block.instructions) {
        if (i.op === 'bind') lowerBind(f, i, body);
        else if (i.op === 'borrow')
            borrowLoan(f, f.unit.loans, i.loan, lenses.get(i.lens)!, unsupported);
        else if (i.op === 'trap') lowerTrap(f, i, body);
        else if (i.op === 'give') giveLens(f, i.out.id, i.from, unsupported);
        else define(f, i, body);
    }
    if (tracked) f.enclosingFinishes.pop();
    // Everything it held went out with the throw.
    if (block.diverges) return low.code.zero(block.layout);
    const lens = lenses.get(block.result);
    if (lens) {
        lenses.set(block.result, finishedLens(lens, finish, f.consumed));
        return '';
    }
    finish(body);
    return value(f, block.result);
}

const lowerBind = (f: FunctionState, i: Of<'bind'>, body: Statement[]): void =>
    bind(
        f,
        i.pattern,
        { expression: value(f, i.value), layout: f.outputLayouts.get(i.value)! },
        body,
        f.sharedValues.has(i.value),
    );

function lowerTrap({ low }: FunctionState, i: Of<'trap'>, body: Statement[]): void {
    const d = i.diagnostic;
    body.push(
        low.code
            .cc`${low.names.use('laminar_trap')}(${JSON.stringify(d.code)}, ${JSON.stringify(d.message)}, ${d.source ? JSON.stringify(d.source.file) : 'NULL'}, ${d.source?.span.start ?? -1}, ${d.source?.span.end ?? -1});`,
    );
}

/** Lowers an instruction and names its value. */
function define(f: FunctionState, i: Lowerable, body: Statement[]): void {
    const { sourceNames } = f;
    const hinted = sourceNames.hint(i, (id) => f.lensSlots.get(id));
    const name =
        hinted && takesName(i) ? f.locals.reference(sourceNames.versionName(hinted)) : fresh(f);
    const lowered = lowerInstruction(f, i, body, name);
    if (!lowered) return;
    declare(f, i.out.layout, lowered.expr, body, name, { pure: lowered.removable });
    f.values.set(i.out.id, name);
}

/**
 * The value of an instruction. Nothing is returned for a lens, which is not a value, nor where
 * the instruction declared `name` itself.
 */
function lowerInstruction(
    f: FunctionState,
    i: Lowerable,
    body: Statement[],
    name: string,
): Lowered | void {
    switch (i.op) {
        case 'constant':
            return lowerConstant(f, i);
        case 'string':
            return lowerString(f, i, body);
        case 'tuple':
            return lowerTuple(f, i);
        case 'construct':
            return lowerConstruct(f, i, body);
        case 'move':
            return lowerMove(f, i);
        case 'scalar-read':
        case 'copy-read':
            return lowerRead(f, i);
        case 'borrow-read':
            return lowerBorrowRead(f, i, body, name);
        case 'acquire':
            return lowerAcquire(f, i);
        case 'lens-tuple':
            return lowerLensTuple(f, i);
        case 'lens-construct':
            return lowerLensConstruct(f, i, body);
        case 'swap':
            return lowerSwap(f, i, body, name);
        case 'loop':
            return refuseLoop(targetNames.c11, i.origin);
        case 'scope':
            return lowerScope(f, i, body, lowerBlock);
        case 'aslens':
            return lowerAsLens(f, i, lowerBlock);
        case 'make-callable':
            return lowerMakeCallable(f, i, body);
        case 'native':
        case 'invoke':
            return lowerCall(f, i, body, name);
        case 'case':
        case 'case-focus':
            return lowerCase(f, i, body, name, lowerBlock);
        case 'try':
            return lowerTry(f, i, body, name, lowerBlock);
        case 'throw':
            return lowerThrow(f, i, body);
        // Specialization expands these, so concrete code has none.
        case 'record':
        case 'need':
        case 'inject':
        case 'supply':
        case 'widen':
        case 'variant':
        case 'lens-variant':
            break;
        default:
            i satisfies never;
    }
    return unsupported(`Unknown operation ${i.op}`);
}
