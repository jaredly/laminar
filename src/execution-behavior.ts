/** Reachable runtime behavior is separate from the spelling of language effects. */
import { nativeSemantics } from './native-semantics.ts';
import { nestedBlocks, type IRBlock, type TypedProgram } from './typed-ir/typed-ir.ts';
import { verifyRuntimeAuthority } from './runtime-services.ts';
export type ExecutionBehavior = {
    suspends: boolean;
    scheduler: boolean;
    hostIo: boolean;
    unknown: boolean;
    operations: string[];
};
/**
 * Include all referenced function values, callbacks and lens restore closures, not only
 * syntactically direct calls. This intentionally overapproximates indirect dispatch. Foreign
 * entry validation separately rejects function-valued inputs/outputs, so unknown callbacks
 * cannot enter this closed reachable graph through the synchronous wire boundary.
 */
export function executionBehavior(
    program: TypedProgram,
    roots: readonly string[],
    foreignOperations: ReadonlySet<string> = new Set(),
): ExecutionBehavior {
    verifyRuntimeAuthority(program);
    const behavior: ExecutionBehavior = {
        suspends: false,
        scheduler: false,
        hostIo: false,
        unknown: false,
        operations: [],
    };
    const visited = new Set<string>();
    const visit = (definition: string) => {
        if (visited.has(definition)) return;
        visited.add(definition);
        const binding = program.runtimeAuthority?.bindings.find((b) => b.operation === definition);
        const native = binding?.behavior ?? nativeSemantics(definition);
        if (native) {
            behavior.suspends ||= native.suspends;
            behavior.scheduler ||= binding?.behavior.scheduler ?? native.category === 'task';
            behavior.hostIo ||= native.hostIo;
            behavior.operations.push(definition);
            return;
        }
        if (foreignOperations.has(definition) || definition.startsWith('constructor/')) return;
        const unit = program.units.find((u) => u.definition === definition || u.id === definition);
        if (program.runtimeAuthority?.entry?.root === definition)
            visit(program.runtimeAuthority.entry.output);
        if (!unit) {
            behavior.unknown = true;
            return;
        }
        const block = (body: IRBlock) => {
            for (const instruction of body.instructions) {
                if ('detached' in instruction && instruction.detached)
                    behavior.suspends = behavior.scheduler = true;
                if (instruction.op === 'global' || instruction.op === 'native')
                    visit(instruction.instance.definition);
                nestedBlocks(instruction).forEach(block);
            }
        };
        block(unit.entry);
        unit.functions.forEach((f) => block(f.body));
    };
    roots.forEach(visit);
    return behavior;
}
