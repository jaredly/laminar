import {
    nestedBlocks,
    typeKey,
    type Instruction,
    type IRBlock,
    type IRUnit,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';
import { isInterned } from '../core/intern.ts';
import { scalarCopyType } from '../typed-ir/place-semantics.ts';
import { countUses } from './native.ts';
import { graphNodes } from './walk.ts';
import { nativeDefinition } from '../definition-names.ts';

const NATIVE_DUP = nativeDefinition('dup');

/** Only a direct reference with one copy consumer is removed. Other values, captures,
 * unknown/scoped lens results, and any outstanding exceptional use retain the graph. */
function rewriteRoot(root: IRBlock): void {
    const uses = new Map<string, number>();
    countUses(root, uses);
    const rewrite = (block: IRBlock): void => {
        const definitions = new Map<string, Instruction>();
        const removed = new Set<Instruction>();
        block.instructions = block.instructions
            .map((i): Instruction => {
                if ('out' in i) definitions.set(i.out.id, i);
                if (
                    i.op === 'copy-read' &&
                    i.out.type.tag === 'plain' &&
                    scalarCopyType(i.out.type.value)
                )
                    return { ...i, op: 'scalar-read' };
                if (i.op !== 'call' || i.detached || i.unwind || i.args.length !== 1) return i;
                const callee = definitions.get(i.callee),
                    lens = definitions.get(i.args[0]!);
                if (
                    callee?.op !== 'global' ||
                    callee.instance.definition !== NATIVE_DUP ||
                    lens?.op !== 'acquire' ||
                    lens.out.type.tag !== 'flow' ||
                    typeKey(lens.out.type.read) !== typeKey(lens.out.type.write) ||
                    i.out.type.tag !== 'plain' ||
                    typeKey(i.out.type.value) !== typeKey(lens.out.type.read) ||
                    callee.out.type.tag !== 'plain' ||
                    typeKey(callee.out.type.value) !== typeKey(callee.instance.type) ||
                    uses.get(callee.out.id) !== 1 ||
                    uses.get(lens.out.id) !== 1
                )
                    return i;
                removed.add(callee);
                removed.add(lens);
                return {
                    op: scalarCopyType(i.out.type.value) ? 'scalar-read' : 'copy-read',
                    origin: i.origin,
                    out: i.out,
                    slot: lens.slot,
                    copy: callee.instance,
                };
            })
            .filter((i) => !removed.has(i));
        block.instructions.forEach((i) => nestedBlocks(i).forEach(rewrite));
    };
    rewrite(root);
}

/** Retire an unused direct lexical loan as one transaction. All remaining permissions
 * must be copy reads; unwind/normal release edges and metadata disappear together.
 * Computed/scoped owners and any child loan are deliberately retained. */
function retireReadLoans(unit: IRUnit): void {
    for (const loan of [...unit.loans].reverse()) {
        if (loan.owners || unit.loans.some((l) => l.parent === loan.id)) continue;
        // Types are shared and frozen, and hold no loan.
        const nodes = graphNodes(unit, isInterned) as Record<string, unknown>[];
        const borrowers = nodes.filter((n) => n.op === 'borrow' && n.loan === loan.id);
        if (borrowers.length !== 1) continue;
        const borrow = borrowers[0]!;
        const acquire = nodes.find(
            (n) => n.op === 'acquire' && (n.out as { id: string }).id === borrow.lens,
        );
        if (!acquire) continue;
        const slots = nodes.filter((n) => n.permit === loan.id);
        if (
            slots.some(
                (slot) =>
                    !nodes.some(
                        (n) => (n.op === 'scalar-read' || n.op === 'copy-read') && n.slot === slot,
                    ),
            )
        )
            continue;
        // No give, focus arm, or other loan identity consumer may remain.
        if (nodes.some((n) => n.loan === loan.id && n !== borrow && n.kind !== 'release')) continue;
        const references = new Map<string, number>();
        countUses(unit.entry, references);
        unit.functions.forEach((f) => countUses(f.body, references));
        if (references.get(borrow.lens as string) !== 1) continue;
        for (const slot of slots) {
            if (loan.parent) slot.permit = loan.parent;
            else delete slot.permit;
        }
        // Every cleanup list is visited, including unwind and arm setup/restoration.
        for (const node of nodes)
            for (const [key, value] of Object.entries(node))
                if (Array.isArray(value))
                    node[key] = value.filter(
                        (v) =>
                            v !== borrow &&
                            v !== acquire &&
                            !(
                                v &&
                                typeof v === 'object' &&
                                v.kind === 'release' &&
                                v.loan === loan.id
                            ),
                    );
        unit.loans = unit.loans.filter((l) => l !== loan);
    }
}
/** Reads only the unit; `native/dup` is recognized by the definition name its own instance has. */
export function canonicalizeUnitCopyReads(unit: IRUnit): void {
    rewriteRoot(unit.entry);
    unit.functions.forEach((f) => rewriteRoot(f.body));
    retireReadLoans(unit);
}
export function canonicalizeCopyReads(program: TypedProgram): void {
    program.units.forEach(canonicalizeUnitCopyReads);
}
