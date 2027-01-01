import {
    withoutEffects,
    nestedBlocks,
    type Instruction,
    type IRBlock,
    type IRUnit,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';
import { scalarCopyType } from '../typed-ir/place-semantics.ts';
import { countUses } from './native.ts';
import { BackendDiagnostic } from '../backend/target.ts';

/** Retain literals whose admissibility depends on the selected integer realization.
 * Dead-value removal must not erase the target's range diagnostic. */
const portableConstant = (i: Instruction): boolean =>
    i.op !== 'constant' ||
    !i.value ||
    typeof i.value !== 'object' ||
    !('int' in i.value) ||
    Number.isSafeInteger(Number(i.value.int));
const portableRegion = (b: IRBlock): boolean =>
    b.instructions.every((i) => portableConstant(i) && nestedBlocks(i).every(portableRegion));

/** Retarget only value operands, never place, binding, loan or source identities. */
function replaceValue(root: IRBlock, from: string, into: string): void {
    const value = (id: string) => (id === from ? into : id);
    const walk = (b: IRBlock) => {
        b.result = value(b.result);
        for (const i of b.instructions) {
            if ('value' in i && typeof i.value === 'string') i.value = value(i.value);
            if ('items' in i) i.items = i.items.map(value);
            if (i.op === 'call') i.callee = value(i.callee);
            if (i.op === 'call' || i.op === 'native') i.args = i.args.map(value);
            if (i.op === 'borrow' || i.op === 'swap') i.lens = value(i.lens);
            if (i.op === 'aslens') i.initial = value(i.initial);
            if (i.op === 'loop' && i.each?.kind === 'list') i.each.list = value(i.each.list);
            if (i.op === 'loop' && i.each?.kind === 'table') i.each.table = value(i.each.table);
            if (i.op === 'closure') i.captures.forEach((c) => (c.value = value(c.value)));
            if (i.op === 'string') i.parts.forEach((p) => (p.value = value(p.value)));
            if (i.op === 'record')
                i.parts.forEach((p) => {
                    if (p.kind === 'field' && p.value) p.value = value(p.value);
                    else if (p.kind === 'spread' && 'value' in p.source)
                        p.source.value = value(p.source.value);
                });
            if ('unwind' in i)
                i.unwind?.forEach((s) => {
                    if (s.kind === 'discard') s.value = value(s.value);
                });
            nestedBlocks(i).forEach(walk);
        }
    };
    walk(root);
}

/** All rewrites strictly remove instructions/arms. No arithmetic evaluation, no
 * unused-call elimination, and no cleanup deletion based on unused results. */
function simplifyRoot(root: IRBlock): void {
    const aliases = (b: IRBlock) => {
        const definitions = new Map<string, Instruction>();
        for (const i of [...b.instructions]) {
            if (i.op === 'widen') {
                const source = definitions.get(i.value);
                if (
                    source &&
                    'out' in source &&
                    withoutEffects(source.out.type) === withoutEffects(i.out.type)
                ) {
                    replaceValue(root, i.out.id, i.value);
                    b.instructions = b.instructions.filter((v) => v !== i);
                    continue;
                }
            }
            if ('out' in i) definitions.set(i.out.id, i);
            nestedBlocks(i).forEach(aliases);
        }
    };
    aliases(root);
    const branches = (b: IRBlock) => {
        const definitions = new Map<string, Instruction>();
        b.instructions = b.instructions.map((i) => {
            if ('out' in i) definitions.set(i.out.id, i);
            nestedBlocks(i).forEach(branches);
            if (i.op !== 'case' || i.out.type.tag !== 'plain') return i;
            const test = definitions.get(i.value);
            if (test?.op !== 'constant' || typeof test.value !== 'boolean') return i;
            // Only literal boolean arms: no binding/drop, view loans, arm setup or
            // restoration can be lost. Preserve the chosen region and its cleanup.
            if (
                !i.cases.every(
                    (c) =>
                        !c.body.diverges &&
                        portableRegion(c.body) &&
                        c.pattern.kind === 'literal' &&
                        typeof c.pattern.value === 'boolean' &&
                        !c.setup?.length &&
                        !c.restored?.length,
                )
            )
                return i;
            const chosen = i.cases.find(
                (c) => c.pattern.kind === 'literal' && c.pattern.value === test.value,
            );
            return chosen ? { op: 'scope', origin: i.origin, out: i.out, body: chosen.body } : i;
        });
    };
    branches(root);
    // Reverse dependency order, re-counting after each removal wave, is bounded
    // by the number of instructions. Only observation-free scalar constants die.
    let changed = true;
    let remainingWaves: number | undefined;
    while (changed) {
        changed = false;
        const uses = new Map<string, number>();
        countUses(root, uses);
        const definitions = new Map<string, Instruction>();
        const discards: Instruction[] = [];
        let instructionCount = 0;
        const index = (b: IRBlock) => {
            for (const i of b.instructions) {
                instructionCount++;
                if ('out' in i) definitions.set(i.out.id, i);
                if (i.op === 'bind' && i.pattern.kind === 'drop') discards.push(i);
                nestedBlocks(i).forEach(index);
            }
        };
        index(root);
        // Every changing wave removes at least one instruction. Include one final
        // unchanged wave; a future non-shrinking rewrite must fail explicitly.
        remainingWaves ??= instructionCount + 1;
        if (remainingWaves-- <= 0)
            throw new BackendDiagnostic(
                'invalid-optimized-ir',
                'Scalar dead-value simplification did not converge within its instruction bound',
            );
        const removed = new Set<Instruction>();
        for (const discard of discards) {
            if (discard.op !== 'bind' || uses.get(discard.value) !== 1) continue;
            const source = definitions.get(discard.value);
            if (
                source?.op === 'constant' &&
                portableConstant(source) &&
                source.out.type.tag === 'plain' &&
                scalarCopyType(source.out.type.value)
            ) {
                removed.add(source);
                removed.add(discard);
            }
        }
        const dead = (b: IRBlock) => {
            b.instructions = b.instructions.filter((i) => {
                if (removed.has(i)) {
                    changed = true;
                    return false;
                }
                if (
                    i.op === 'constant' &&
                    portableConstant(i) &&
                    i.out.type.tag === 'plain' &&
                    scalarCopyType(i.out.type.value) &&
                    !uses.has(i.out.id)
                ) {
                    changed = true;
                    return false;
                }
                nestedBlocks(i).forEach(dead);
                return true;
            });
        };
        dead(root);
    }
}

/** Reads only the unit: no pass here looks at another unit's body or interface. */
export function simplifyUnit(unit: IRUnit): void {
    simplifyRoot(unit.entry);
    unit.functions.forEach((fn) => simplifyRoot(fn.body));
}

export function simplifyProgram(body: TypedProgram): void {
    body.units.forEach(simplifyUnit);
}
