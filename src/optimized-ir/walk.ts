import { analyzeCheckedErrors } from './errors.ts';
import { useIndex } from './native.ts';
import { analyzeViews } from './focus.ts';
import { analyzeStorage } from './permissions.ts';
import { analyzeBlock } from './provenance.ts';
import {
    nestedBlocks,
    type TypedProgram,
    type IRBlock,
    type IRUnit,
    type Instruction,
} from '../typed-ir/typed-ir.ts';
import type { ProgramIndex } from './optimized-ir.ts';

/** Semantic order, including cleanup/handler bodies; functions are separate roots.
 * Captures, arm setup/restoration, loans and unwind edges live in the full node index. */
export function walkProgram(
    body: TypedProgram,
    visit: (instruction: Instruction, block: IRBlock, unit: IRUnit) => void,
): void {
    for (const unit of body.units) {
        const walk = (block: IRBlock) => {
            for (const instruction of block.instructions) {
                visit(instruction, block, unit);
                nestedBlocks(instruction).forEach(walk);
            }
        };
        walk(unit.entry);
        unit.functions.forEach((fn) => walk(fn.body));
    }
}

/** Canonical property order, preserving semantic array order and shared identities.
 * Typed IR is a serializable DTO. Reject mutable collection/prototype extensions
 * rather than claiming Object.freeze(Map/Set/Date) makes them immutable. */
export function graphNodes(value: object): object[] {
    const nodes: object[] = [];
    const seen = new Set<object>();
    const visit = (value: unknown) => {
        if (!value || typeof value !== 'object' || seen.has(value)) return;
        const prototype = Object.getPrototypeOf(value);
        if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null)
            throw new Error('Optimized IR requires plain DTO objects and arrays');
        seen.add(value);
        nodes.push(value);
        const keys = Object.keys(value);
        if (!Array.isArray(value)) keys.sort();
        for (const key of keys) visit((value as Record<string, unknown>)[key]);
    };
    visit(value);
    return nodes;
}

/**
 * Freeze everything reachable from `value` that is not frozen yet, not looking inside what is:
 * a frozen object here is a unit the optimizer made, which was frozen whole.
 */
export function freezeFresh(value: object): void {
    const visit = (node: unknown): void => {
        if (!node || typeof node !== 'object' || Object.isFrozen(node)) return;
        Object.freeze(node);
        for (const child of Object.values(node)) visit(child);
    };
    visit(value);
}

export function indexProgram(body: TypedProgram): ProgramIndex {
    const blocks: IRBlock[] = [];
    const instructions: ProgramIndex['instructions'][number][] = [];
    // Include empty blocks as well as blocks with instructions.
    const block = (b: IRBlock) => {
        blocks.push(b);
        for (const instruction of b.instructions) {
            nestedBlocks(instruction).forEach(block);
        }
    };
    for (const unit of body.units) {
        analyzeBlock(unit.entry, (f) => instructions.push(f));
        unit.functions.forEach((fn) =>
            analyzeBlock(
                fn.body,
                (f) => instructions.push(f),
                new Set([
                    ...fn.parameters.flatMap((p) => (p.lensPlace ? [p.lensPlace] : [])),
                    ...fn.captures.filter((c) => c.lens).map((c) => c.place),
                ]),
            ),
        );
        block(unit.entry);
        unit.functions.forEach((fn) => block(fn.body));
    }
    const views = analyzeViews(body);
    const described = instructions.map((f) => ({ ...f, ...views.instructions.get(f.instruction) }));
    return {
        body,
        checked: analyzeCheckedErrors(body, described),
        uses: body.units
            .flatMap((u) => [u.entry, ...u.functions.map((f) => f.body)])
            .map((root) => {
                const { computational, cleanup } = useIndex(root);
                return {
                    root,
                    values: [...new Set([...computational.keys(), ...cleanup.keys()])]
                        .sort()
                        .map((value) => ({
                            value,
                            computational: computational.get(value) ?? 0,
                            cleanup: cleanup.get(value) ?? 0,
                        })),
                };
            }),
        completions: views.summaries,
        storage: analyzeStorage(body, instructions),
        nodes: graphNodes(body),
        units: [...body.units],
        blocks,
        instructions: described,
    };
}
