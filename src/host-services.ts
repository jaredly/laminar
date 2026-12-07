/**
 * Compiler runtime-service descriptors for the former effectful builtins (docs/plans/
 * platform-effects-and-runtime-migration-plan.md). A descriptor says how many declared
 * effect slots the platform's hosted signature must carry; it names no effect and assigns
 * none. Concrete effects come only from a selected platform's declarations. Operation names
 * here key backend runtime implementations and are never source-visible bindings.
 */
export const hostServiceEffectSlots: Readonly<Record<string, number>> = {
    print: 1,
    write: 1,
    getInput: 2,
    waitKey: 2,
    readBytes: 1,
    writeFile: 1,
    writeBytes: 1,
    listen: 1,
    accept: 1,
    recv: 1,
    send: 1,
    closeHandle: 1,
    spawn: 1,
    chanNew: 1,
    chanSend: 1,
    chanRecv: 1,
    sleep: 1,
    random: 1,
    heapsize: 1,
};

/** Whether a runtime import is reachable only through a checked platform operation. */
export const isHostService = (name: string): boolean => Object.hasOwn(hostServiceEffectSlots, name);
