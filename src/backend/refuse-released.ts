import type { SemanticType } from '../frontend/elaborated.ts';
import {
    nestedBlocks,
    type IRBlock,
    type TypedProgram,
    type ValueId,
} from '../typed-ir/typed-ir.ts';
import { BackendDiagnostic } from './target.ts';

/**
 * Refuse a program with a function whose lens result releases an argument, or a call of one, for
 * a target that has not been shown to handle it: see
 * docs/done/return-borrow-annotations-plan.md.
 */
export function refuseReleasedArguments(program: TypedProgram, backend: string): void {
    const refuse = (origin: string): never => {
        throw new BackendDiagnostic(
            'unsupported-borrows',
            `The ${backend} backend does not yet support a \`borrows\` clause that releases an argument`,
            origin,
        );
    };
    for (const unit of program.units) {
        const types = new Map<ValueId, SemanticType>();
        const visit = (block: IRBlock): void => {
            for (const i of block.instructions) {
                const f =
                    i.op === 'call'
                        ? types.get(i.callee)
                        : i.op === 'native'
                          ? i.instance.type
                          : undefined;
                if (f?.tag === 'fn' && f.released) refuse(i.origin);
                if ('out' in i && i.out.type.tag === 'plain') types.set(i.out.id, i.out.type.value);
                nestedBlocks(i).forEach(visit);
            }
        };
        visit(unit.entry);
        for (const f of unit.functions) {
            visit(f.body);
            if (f.type.released) refuse(f.origin);
        }
    }
}
