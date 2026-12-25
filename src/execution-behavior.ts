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

const taskNatives: ReadonlySet<string> = new Set(
    nativeNamesInCategory('task').map((name) => `native/${name}`),
);

/** Whether one instruction names a task or channel service. */
export function namesTaskNative(program: TypedProgram, instruction: Instruction): boolean {
    return (
        (instruction.op === 'global' || instruction.op === 'native') &&
        taskNatives.has(runtimeDefinition(program, instruction.instance.definition))
    );
}

/**
 * Whether any unit of the program, reachable or not, uses tasks or channels. The TypeScript
 * backend compiles such a program entirely to generators, so this is also the boundary's test for
 * whether a function value can be called directly. The backend asks it of the optimized program,
 * which can only have lost uses: validation, asking it of the checked one, never misses a program
 * the backend compiles to generators.
 */
export function usesTasks(program: TypedProgram): boolean {
    const block = (body: IRBlock): boolean =>
        body.instructions.some(
            (instruction) =>
                (instruction.op === 'call' && !!instruction.detached) ||
                namesTaskNative(program, instruction) ||
                nestedBlocks(instruction).some(block),
        );
    return program.units.some(
        (unit) => block(unit.entry) || unit.functions.some((f) => block(f.body)),
    );
}

/** The suspending effects a program's runtime services can perform, and whether attribution is complete. */
export type SuspendingEffects = {
    /** Declared effects of runtime service bindings that suspend or need the scheduler. */
    names: readonly string[];
    /**
     * False when some suspending operation is not attributed to a bound runtime service: a
     * suspending binding declares no effect, a detached call names no suspending bound operation,
     * or an unbound task/suspending native is reached. A closed effect row then cannot prove a
     * function synchronous, so the blanket function rejection stays.
     */
    complete: boolean;
};

/**
 * Suspending effects come from runtime metadata, never from effect spelling. Walk every unit,
 * reachable or not, as `usesTasks` does: collect the declared effects of suspending or
 * scheduler-requiring runtime service bindings, and report whether every suspending operation
 * (detached spawn calls, bound suspending services and unbound task/suspending natives) is
 * attributed to a bound service.
 */
export function programSuspendingEffects(program: TypedProgram): SuspendingEffects {
    const names = new Set<string>();
    let complete = true;
    const bindings = program.runtimeAuthority?.bindings ?? [];
    const boundOperations = new Set(bindings.map((binding) => binding.operation));
    const suspendingOperations = new Set<string>();
    for (const binding of bindings) {
        if (!(binding.behavior.suspends || binding.behavior.scheduler)) continue;
        suspendingOperations.add(binding.operation);
        if (!binding.effects.length) complete = false;
        else for (const effect of binding.effects) names.add(effect);
    }
    const block = (body: IRBlock): void => {
        for (const instruction of body.instructions) {
            if (instruction.op === 'call' && instruction.detached) {
                // A detached call is attributed only through its checked spawn operation.
                if (
                    !instruction.taskOperation ||
                    !suspendingOperations.has(instruction.taskOperation)
                )
                    complete = false;
            }
            if (instruction.op === 'global' || instruction.op === 'native') {
                const definition = instruction.instance.definition;
                // A bound runtime service (including a spawn wrapper) is attributed to its binding.
                if (!boundOperations.has(definition)) {
                    const semantics = nativeSemantics(runtimeDefinition(program, definition));
                    if (semantics && (semantics.suspends || semantics.category === 'task'))
                        complete = false;
                }
            }
            nestedBlocks(instruction).forEach(block);
        }
    };
    for (const unit of program.units) {
        block(unit.entry);
        for (const fn of unit.functions) block(fn.body);
    }
    return { names: [...names], complete };
}
