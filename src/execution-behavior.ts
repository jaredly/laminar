/** Reachable runtime behavior is separate from the spelling of language effects. */
import { nativeNamesInCategory, nativeSemantics } from './native-semantics.ts';
import {
    nestedBlocks,
    type Instruction,
    type IRBlock,
    type TypedProgram,
} from './typed-ir/typed-ir.ts';
import { runtimeDefinition, verifyRuntimeAuthority } from './runtime-services.ts';
import { isConstructor } from './definition-names.ts';
import { waits } from './typed-ir/hosted-waits.ts';
export type ExecutionBehavior = {
    suspends: boolean;
    scheduler: boolean;
    hostIo: boolean;
    unknown: boolean;
    operations: string[];
};
/**
 * Include all referenced function values, callbacks and lens restore closures, not only
 * syntactically direct calls. This intentionally overapproximates indirect dispatch. A function the
 * host supplies is foreign code: like a hosted operation it is synchronous, and boundary validation
 * refuses function values wherever that would not hold (see `usesTasks`).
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
        if (foreignOperations.has(definition) || isConstructor(definition)) return;
        const unit = program.units.find((u) => u.definition === definition || u.id === definition);
        if (!unit) {
            behavior.unknown = true;
            return;
        }
        const block = (body: IRBlock) => {
            for (const instruction of body.instructions) {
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

const taskNatives: ReadonlySet<string> = new Set(
    nativeNamesInCategory('task').map((name) => `native/${name}`),
);

/**
 * Whether one instruction names a task or channel service, or an operation of the host that is
 * declared `!Async`. Code of the program only waits through those, whatever its own type says.
 */
export function namesWait(program: TypedProgram): (instruction: Instruction) => boolean {
    const defined = new Set(program.units.map((unit) => unit.definition));
    return (instruction) =>
        (instruction.op === 'global' || instruction.op === 'native') &&
        (taskNatives.has(runtimeDefinition(program, instruction.instance.definition)) ||
            (waits(instruction.instance.type) && !defined.has(instruction.instance.definition)));
}

/**
 * Whether any unit of the program, reachable or not, uses tasks or channels, or an operation of the
 * host that is declared `!Async`. The TypeScript
 * backend compiles such a program entirely to generators, so this is also the boundary's test for
 * whether a function value can be called directly. The backend asks it of the optimized program,
 * which can only have lost uses: validation, asking it of the checked one, never misses a program
 * the backend compiles to generators.
 */
export function usesTasks(program: TypedProgram): boolean {
    const names = namesWait(program);
    const block = (body: IRBlock): boolean =>
        body.instructions.some(
            (instruction) => names(instruction) || nestedBlocks(instruction).some(block),
        );
    return program.units.some(
        (unit) => block(unit.entry) || unit.functions.some((f) => block(f.body)),
    );
}
