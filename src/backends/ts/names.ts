import { patternSlots, sourceBinding } from '../../backend/names.ts';
import type { IRFunction, IRUnit } from '../../typed-ir/typed-ir.ts';
import { identifier } from './syntax.ts';

// Includes internal runtime declarations and lowering helpers, as well as public ABI names.
const reserved =
    `rt program main startProgram disposalCount Char Vector EMPTY Empty Path Tagged LaminarTrap LaminarThrow LaminarUncaught HostRequest HostReply Request Run SchedulerTask Channel isRun Lens TupleValue Reads Writes trap full getPath setPath TsHost RuntimeOptions createRuntime resultProtocol caughtValue recordRest RuntimeList stringChars markReported reportedMarker reportingName Num checkedInt scalarError numInt numFloat bigNum numExact numU32 numU64 smallWord numU8 wordBits scalarEqual scalarEscapes quoteScalar displayData displayScalarValue scalarDisplay DisplayShape scalarDescribe roundInt scalarOrder entryContext pending drain settle ownedState error matched value result v k step record held closeNeed capture0 dict0 Math Number BigInt Object Symbol JSON Generator`.split(
        ' ',
    );
export class TsNames {
    readonly taken: Set<string>;
    readonly names = new Map<string, string>();
    constructor(reservations: Iterable<string> = reserved) {
        this.taken = new Set(reservations);
    }
    get(id: string, hint = 'tmp'): string {
        const old = this.names.get(id);
        if (old) return old;
        const base = identifier(hint);
        let spelling = base;
        for (let n = 2; this.taken.has(spelling); n++) spelling = `${base}_${n}`;
        this.taken.add(spelling);
        this.names.set(id, spelling);
        return spelling;
    }
}
export const genericName = (index: number) =>
    ['T', 'U', 'V', 'W', 'X', 'Y', 'Z'][index] ?? `T${index + 1}`;
export function localNames(
    module: TsNames,
    unit: IRUnit,
    fn: IRFunction,
): { names: TsNames; parameters: string[] } {
    const names = new TsNames(module.taken);
    // Helper families are emitted in opaque fragments during the target-tree migration.
    for (
        let k = 0;
        k < Math.max(fn.parameters.length, fn.captures.length, unit.signature.quantified.length);
        k++
    ) {
        names.taken.add(`capture${k}`);
        names.taken.add(`dict${k}`);
        names.taken.add(`num_${genericName(k)}`);
    }
    const parameters = fn.parameters.map((p, k) => {
        const slot = patternSlots(p.pattern)[0];
        const binding = slot && sourceBinding(unit.bindings, slot);
        return names.get(`parameter/${k}`, binding?.name ?? `arg${k + 1}`);
    });
    for (const binding of unit.bindings)
        if (binding.kind !== 'global' && !binding.name.startsWith('$'))
            names.get(binding.place, binding.name);
    return { names, parameters };
}
