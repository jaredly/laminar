import { eachElements, nestedBlocks } from '../typed-ir/typed-ir.ts';
import type { Instruction, IRBlock, IRUnit, TypedProgram, ValueId } from '../typed-ir/typed-ir.ts';

/** Deterministic dependencies reject ids that some other instruction already defines. */
function usedIds(roots: readonly IRBlock[]): Set<ValueId> {
    const ids = new Set<ValueId>();
    const walk = (b: IRBlock): void => {
        for (const i of b.instructions) {
            if ('out' in i) ids.add(i.out.id);
            if (i.op === 'try') ids.add(i.caught.id);
            if (i.op === 'loop' && i.each) eachElements(i.each).forEach((e) => ids.add(e.id));
            nestedBlocks(i).forEach(walk);
        }
    };
    roots.forEach(walk);
    return ids;
}

/**
 * Expand canonical calls/reads into globals and calls, with an acquired reference
 * for each scalar read. Consumers that have not adopted the canonical forms use
 * this compatibility adapter; the result must pass typed verification like any other graph.
 */
function expandBlock(b: IRBlock, ids: Set<ValueId>): void {
    const instructions: Instruction[] = [];
    for (const i of b.instructions) {
        if (i.op === 'scalar-read' || i.op === 'copy-read') {
            const fresh = (suffix: string) => {
                let id = `${i.out.id}/${suffix}`;
                for (let n = 2; ids.has(id); n++) id = `${i.out.id}/${suffix}#${n}`;
                ids.add(id);
                return id;
            };
            const lens = fresh('read'),
                callee = fresh('copy');
            const signature = i.copy.type;
            if (signature.tag !== 'fn') throw new Error('Invalid scalar copy instance');
            instructions.push({
                op: 'acquire',
                origin: i.origin,
                out: { id: lens, type: signature.args[0]! },
                slot: i.slot,
            });
            instructions.push({
                op: 'global',
                origin: i.origin,
                out: { id: callee, type: { tag: 'plain', value: signature } },
                instance: i.copy,
            });
            instructions.push({
                op: 'call',
                origin: i.origin,
                out: i.out,
                callee,
                args: [lens],
                ...(i.out.type.tag === 'plain' && i.out.type.mode === 'shared'
                    ? { share: true as const }
                    : {}),
            });
        } else if (i.op === 'native') {
            let id = `${i.out.id}/native`;
            for (let n = 2; ids.has(id); n++) id = `${i.out.id}/native#${n}`;
            ids.add(id);
            instructions.push({
                op: 'global',
                origin: i.origin,
                out: { id, type: { tag: 'plain', value: i.instance.type } },
                instance: i.instance,
            });
            instructions.push({
                op: 'call',
                origin: i.origin,
                out: i.out,
                callee: id,
                args: i.args,
                ...(i.share ? { share: true as const } : {}),
                ...(i.unwind ? { unwind: i.unwind } : {}),
                ...(i.uncaught ? { uncaught: true as const } : {}),
                ...(i.throwsNothing ? { throwsNothing: true as const } : {}),
            });
        } else instructions.push(i);
        nestedBlocks(i).forEach((nested) => expandBlock(nested, ids));
    }
    b.instructions = instructions;
}

export function expandNativeUnit(unit: IRUnit): void {
    const ids = usedIds([unit.entry, ...unit.functions.map((f) => f.body)]);
    expandBlock(unit.entry, ids);
    unit.functions.forEach((f) => expandBlock(f.body, ids));
}

/** `program` with its canonical reads expanded, itself where it has none. */
export function expandReads(program: TypedProgram): TypedProgram {
    const reads = (b: IRBlock): boolean =>
        b.instructions.some(
            (i) => i.op === 'scalar-read' || i.op === 'copy-read' || nestedBlocks(i).some(reads),
        );
    return program.units.some(
        (unit) => reads(unit.entry) || unit.functions.some((f) => reads(f.body)),
    )
        ? expandNativeProgram(program)
        : program;
}

/** A new body; the input is left untouched. */
export function expandNativeProgram(program: TypedProgram): TypedProgram {
    const body = structuredClone(program);
    body.units.forEach(expandNativeUnit);
    return body;
}
