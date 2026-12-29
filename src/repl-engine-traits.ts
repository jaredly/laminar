/**
 * The engines that run REPL cells, and what each can do. Front ends choose from this list; it
 * imports nothing, so a page can read it without loading a compiler.
 */
export type ReplEngineId = 'reference' | 'ts' | 'wasm' | 'native' | 'go';

export type ReplEngineTraits = {
    id: ReplEngineId;
    label: string;
    /** Can run a program in a hot session and evaluate cells against it while it runs. */
    attaches: boolean;
    /** Can call the hosted operations of a platform that binds them in process. */
    hostOperations: boolean;
    /** Stops a cell after a number of steps. Otherwise only a time limit bounds it. */
    limitsSteps: boolean;
};

export const replEngineTraits: Readonly<Record<ReplEngineId, ReplEngineTraits>> = {
    reference: {
        id: 'reference',
        label: 'Reference',
        attaches: true,
        hostOperations: true,
        limitsSteps: true,
    },
    ts: { id: 'ts', label: 'TypeScript', attaches: true, hostOperations: true, limitsSteps: true },
    wasm: {
        id: 'wasm',
        label: 'Direct Wasm',
        attaches: false,
        hostOperations: false,
        limitsSteps: false,
    },
    native: {
        id: 'native',
        label: 'C',
        attaches: false,
        hostOperations: false,
        limitsSteps: false,
    },
    go: { id: 'go', label: 'Go', attaches: false, hostOperations: false, limitsSteps: false },
};

export const replEngineIds = Object.keys(replEngineTraits) as ReplEngineId[];

/** Whether a name is an engine that can run a live program. */
export const attachesEngine = (engine: ReplEngineId | undefined): engine is 'reference' | 'ts' =>
    engine !== undefined && replEngineTraits[engine].attaches;
