/**
 * Where an arm with several patterns (`IRArmPattern`) stops. The reference evaluator runs one, but
 * no pass from optimized IR on does yet (docs/plans/catch-or-patterns-plan.md, phase 4), and one
 * that looked only at the arm's first pattern would make a program that does the wrong thing.
 */
import { BackendDiagnostic } from '../core/errors.ts';
import {
    nestedBlocks,
    type IRArmPattern,
    type IRBlock,
    type IRPattern,
    type IRUnit,
} from './typed-ir.ts';

/** The one pattern of an arm, for code that cannot take several. */
export function onePattern(p: IRArmPattern, origin?: string): IRPattern {
    if (p.kind !== 'or') return p;
    throw new BackendDiagnostic(
        'unsupported-or-pattern',
        'Only the reference target runs an arm with several patterns, as in `A(x) | B(x) -> body`, so far; write an arm for each pattern',
        origin,
    );
}

/** Refuse `unit` if an arm in it has several patterns, before a pass that cannot take one. */
export function requireOnePattern(unit: IRUnit): void {
    const visit = (block: IRBlock): void =>
        block.instructions.forEach((i) => {
            if (i.op === 'case' || i.op === 'case-focus')
                for (const arm of i.cases) onePattern(arm.pattern, i.origin);
            nestedBlocks(i).forEach(visit);
        });
    visit(unit.entry);
    unit.functions.forEach((f) => visit(f.body));
}
