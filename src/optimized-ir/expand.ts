import { nestedBlocks } from '../typed-ir/typed-ir.ts';
import type { Instruction, IRBlock, IRUnit, TypedProgram, ValueId } from '../typed-ir/typed-ir.ts';

/** Deterministic dependencies reject ids that some other instruction already defines. */
function usedIds(roots: readonly IRBlock[]): Set<ValueId> {
    const ids = new Set<ValueId>();
    const walk = (b: IRBlock): void => {
        for (const i of b.instructions) {
            if ('out' in i) ids.add(i.out.id);
            if (i.op === 'try') ids.add(i.caught.id);
            nestedBlocks(i).forEach(walk);
        }
    };
    roots.forEach(walk);
    return ids;
}

/**
 * Expand direct native calls into the original vocabulary: a first-class `global` native
 * and a `call` of it. This is a verified compatibility adapter for consumers that have not
 * adopted the direct form; the result must pass typed verification like any other graph.
 */
function expandBlock(b: IRBlock, ids: Set<ValueId>): void {
    const instructions: Instruction[] = [];
    for (const i of b.instructions) {
        if (i.op === 'native') {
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
                ...(i.detached ? { detached: true as const } : {}),
                ...(i.unwind ? { unwind: i.unwind } : {}),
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

/** A new body; the input is left untouched. */
export function expandNativeProgram(program: TypedProgram): TypedProgram {
    const body = structuredClone(program);
    body.units.forEach(expandNativeUnit);
    return body;
}
