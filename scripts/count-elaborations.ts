import { ElaborationBuilder } from '../src/frontend/elaborated.ts';

/**
 * Counts `ElaborationBuilder.finish` calls while `run` executes. Each call elaborates one
 * definition, including those performed by the platform requirement probe, so this is the work a
 * check does. Patches the prototype only for the duration of the call.
 */
export function countElaborations<T>(run: () => T): { value: T; elaborations: number } {
    const original = ElaborationBuilder.prototype.finish;
    let elaborations = 0;
    ElaborationBuilder.prototype.finish = function (this: ElaborationBuilder, ...args) {
        elaborations++;
        return (original as (...a: unknown[]) => unknown).apply(this, args) as ReturnType<
            typeof original
        >;
    } as typeof original;
    try {
        return { value: run(), elaborations };
    } finally {
        ElaborationBuilder.prototype.finish = original;
    }
}

/** `countElaborations` for work that finishes later: the patch stays until `run` settles. */
export async function countElaborationsAsync<T>(
    run: () => Promise<T>,
): Promise<{ value: T; elaborations: number }> {
    const original = ElaborationBuilder.prototype.finish;
    let elaborations = 0;
    ElaborationBuilder.prototype.finish = function (this: ElaborationBuilder, ...args) {
        elaborations++;
        return (original as (...a: unknown[]) => unknown).apply(this, args) as ReturnType<
            typeof original
        >;
    } as typeof original;
    try {
        return { value: await run(), elaborations };
    } finally {
        ElaborationBuilder.prototype.finish = original;
    }
}
