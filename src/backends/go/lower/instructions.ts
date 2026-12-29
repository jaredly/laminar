import { refuseLoop, targetNames } from '@/src/backend/loops.ts';
import type { Lowerable } from '@/src/backend/lens-forward.ts';
import { takesName } from '@/src/backend/local-names.ts';
import { blockCleanup, borrowLoan, finishedLens, giveLens } from '@/src/backend/lowering-frame.ts';
import type { ConcreteBlock } from '@/src/concrete-ir/concrete-ir.ts';
import { expression as code, type Expression } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { lowerScope, lowerThrow, lowerTry } from './branches.ts';
import { lowerCall } from './calls.ts';
import { lowerCase } from './cases.ts';
import { lowerMakeCallable } from './closures.ts';
import { goText } from './code.ts';
import {
    lowerAcquire,
    lowerAsLens,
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
import { Operands } from './operands.ts';
import { bind } from './projections.ts';
import { defer, fresh, nothing, ref, type FunctionState, type Lowered, type Of } from './state.ts';

/** Lowers a block into `output` and returns its result, which is empty if that is a lens. */
export function lowerBlock(
    f: FunctionState,
    block: ConcreteBlock,
    output: Statement[],
): Expression {
    const { low, lenses } = f;
    const finish = blockCleanup(
        block,
        f,
        (slot) => f.storage.put(ref(f, slot), nothing(low)),
        unsupported,
    );
    const tracked = f.returned.has(block.result);
    if (tracked) f.enclosingFinishes.push(finish);
    for (const i of block.instructions) {
        const body: Statement[] = [];
        output.push(body);
        const operands = new Operands(f, i);
        if ('out' in i) f.dataValues.delete(i.out.id);
        if (i.op === 'bind') bind(f, i.pattern, operands.datum(i.value), body);
        else if (i.op === 'borrow')
            borrowLoan(f, f.unit.loans, i.loan, lenses.get(i.lens)!, unsupported);
        else if (i.op === 'trap') lowerTrap(f, i, body);
        else if (i.op === 'give') giveLens(f, i.out.id, i.from, unsupported);
        else define(f, i, body, operands);
    }
    if (tracked) f.enclosingFinishes.pop();
    // Everything it held went out with the throw.
    if (block.diverges) return low.code.zero(block.layout);
    const lens = lenses.get(block.result);
    if (lens) {
        lenses.set(block.result, finishedLens(lens, finish, f.consumed));
        return '';
    }
    finish(output);
    return f.values.get(block.result) ?? unsupported('Missing Go block result');
}

function lowerTrap({ low }: FunctionState, i: Of<'trap'>, body: Statement[]): void {
    const { use } = low.names;
    const d = i.diagnostic;
    body.push(
        low.code
            .go`${use('laminarFatal')}(${use('laminarDiagnostic')}{code: ${JSON.stringify(d.code)}, message: ${JSON.stringify(d.message)}, file: ${JSON.stringify(d.source?.file ?? '')}, start: ${d.source?.span.start ?? -1}, end: ${d.source?.span.end ?? -1}})`,
    );
}

/** Lowers an instruction and names its value. */
function define(f: FunctionState, i: Lowerable, body: Statement[], operands: Operands): void {
    const { low, sourceNames, values } = f;
    const { id, layout } = i.out;
    const hinted = sourceNames.hint(i, (id) => f.lensSlots.get(id));
    const name = hinted && takesName(i) ? sourceNames.versionName(hinted) : fresh(f);
    const inline = !hinted;
    const lowered = lowerInstruction(f, i, body, name, operands, inline);
    if (!lowered) return;
    const { constructed, expr, removable: pure = false } = lowered;
    values.set(
        id,
        low.layouts.layout(layout).kind === 'unit'
            ? low.code.zero(layout)
            : lowered.unnamed
              ? expr
              : defer(f, layout, () => code(expr), body, name, { pure, inline }).expression,
    );
    if (constructed)
        f.dataValues.set(id, { expression: values.get(id)!, key: name, layout, constructed });
}

/**
 * The value of an instruction. Nothing is returned for a lens, which is not a value, nor where
 * the instruction recorded its value itself.
 */
function lowerInstruction(
    f: FunctionState,
    i: Lowerable,
    body: Statement[],
    name: string,
    operands: Operands,
    inline: boolean,
): Lowered | void {
    switch (i.op) {
        case 'constant':
            return lowerConstant(f, i);
        case 'string':
            return lowerString(f, i, operands);
        case 'tuple':
            return lowerTuple(f, i, operands);
        case 'construct':
            return lowerConstruct(f, i, body, operands);
        case 'move':
            return lowerMove(f, i, body, name);
        case 'scalar-read':
        case 'copy-read':
        case 'borrow-read':
            return lowerRead(f, i, body, name);
        case 'acquire':
            return lowerAcquire(f, i);
        case 'lens-tuple':
            return lowerLensTuple(f, i);
        case 'lens-construct':
            return lowerLensConstruct(f, i, body);
        case 'swap':
            return lowerSwap(f, i, body, name, operands);
        case 'loop':
            return refuseLoop(targetNames.go, i.origin);
        case 'scope':
            return lowerScope(f, i, body, lowerBlock);
        case 'aslens':
            return lowerAsLens(f, i, operands, lowerBlock);
        case 'make-callable':
            return lowerMakeCallable(f, i, body, operands);
        case 'native':
        case 'invoke':
            return lowerCall(f, i, body, name, operands, inline);
        case 'case':
        case 'case-focus':
            return lowerCase(f, i, body, operands, lowerBlock);
        case 'try':
            return lowerTry(f, i, body, lowerBlock);
        case 'throw':
            return lowerThrow(f, i, body, operands);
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
    return unsupported(goText`Unknown operation ${i.op}`);
}
