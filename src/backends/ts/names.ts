import { patternSlots, sourceBinding } from '@/src/backend/names.ts';
import type { IRFunction, IRUnit } from '@/src/typed-ir/typed-ir.ts';
import { identifier } from './syntax.ts';

// Includes internal runtime declarations and lowering helpers, as well as public ABI names.
const reserved =
    `rt program main startProgram disposalCount Char Vector HashMap HashSet StringBuilder maxCollectionBytes OpenTable hashStructural StructuralHashValue HashKey HashNode HashLocation makeHashKey hashNode hashValue hashFields hashCase RuntimeOption none some listOf EMPTY Empty Path Tagged LaminarTrap LaminarThrow LaminarUncaught HostRequest HostReply Request Idle Run SchedulerTask Channel isHandle CANCELLED interruption isAbort isPromise isRun Lens TupleValue Reads Writes trap full isSpine rebuildSpine getPath Slot ElementSlot Lent PartItems targetOf TsHost RuntimeOptions createRuntime resultProtocol caughtValue recordRest RuntimeList stringChars stringCharCount stringByteCount stringSplit stringJoin stringStripPrefix stringCompare decodeUtf8 encodeUtf8 markReported reportedMarker reportingName Num checkedInt scalarError numInt numFloat bigNum numExact numU32 numU64 smallWord numU8 wordBits scalarEqual scalarEscapes quoteScalar displayData displayScalarValue scalarDisplay DisplayShape scalarDescribe roundInt scalarOrder entryContext pending drain settle ownedState error matched value result v k step record held closeNeed capture0 dict0 Math Number BigInt Object Reflect Symbol JSON Generator Promise PromiseLike AbortController AbortSignal performance setTimeout clearTimeout`
        .split(' ')
        .concat('isListCell');
export class TsNames {
    readonly taken: Set<string>;
    readonly names = new Map<string, string>();
    /**
     * The last suffix given to each base. Names are never released, so every suffix below it is
     * still taken and the search can resume there; without this, n temporaries cost O(n^2).
     */
    private readonly suffixes = new Map<string, number>();
    constructor(reservations: Iterable<string> = reserved) {
        this.taken = new Set(reservations);
    }
    get(id: string, hint = 'tmp'): string {
        const old = this.names.get(id);
        if (old) return old;
        const base = identifier(hint);
        let spelling = base;
        if (this.taken.has(base)) {
            let n = this.suffixes.get(base) ?? 2;
            while (this.taken.has(`${base}_${n}`)) n++;
            spelling = `${base}_${n}`;
            this.suffixes.set(base, n + 1);
        }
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
