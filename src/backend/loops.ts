import { BackendDiagnostic } from './target.ts';

/** For a target that has no `loop` yet (docs/plans/for-loops-plan.md, Phase 13). */
export function refuseLoop(target: string, origin?: string): never {
    throw new BackendDiagnostic(
        'unsupported-for',
        `The ${target} target does not support \`for\` over a built-in source yet`,
        origin,
    );
}
