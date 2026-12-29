import { nestedBlocks, type IRBlock, type IRUnit } from '../typed-ir/typed-ir.ts';
import { BackendDiagnostic, type TargetConfig } from './target.ts';

/** What messages call each target. */
export const targetNames: Record<TargetConfig['abi'], string> = {
    c11: 'C',
    go: 'Go',
    esnext: 'TypeScript',
    wasm: 'direct Wasm',
};

/** For a target that has no `loop` yet (docs/plans/for-loops-plan.md, Phases 9 to 13). */
export function refuseLoop(target: string, origin?: string): never {
    throw new BackendDiagnostic(
        'unsupported-for',
        `The ${target} target does not support \`for\` over a built-in source yet`,
        origin,
    );
}

/** Refuse the first `loop` in `units`, before a pass that knows nothing of loops sees it. */
export function refuseLoops(units: readonly IRUnit[], target: string): void {
    const visit = (block: IRBlock): void => {
        for (const i of block.instructions) {
            if (i.op === 'loop') refuseLoop(target, i.origin);
            nestedBlocks(i).forEach(visit);
        }
    };
    for (const unit of units) {
        visit(unit.entry);
        unit.functions.forEach((f) => visit(f.body));
    }
}
