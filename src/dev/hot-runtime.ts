/**
 * Runs the newest build of a program behind exports that never change
 * (docs/done/browser-dev-server.md, phase 5). The page loads this file, so it imports nothing.
 *
 * Each build is a complete *generation* of the program. A page has one session, which makes the
 * program instances the host asks for and, on a swap, instantiates the next generation for each of
 * them. The generations of an instance share its runtime, because the runtime records which
 * closures it made. So values of one generation are good in the next, provided that the two have
 * the same swap key. The session does not check that: the client does, before it imports a build.
 */

/** A module that `emitGeneration` in `facade.ts` printed. */
export type Generation<Runtime = unknown> = {
    /** What the runtime of an instance is created with. The swap key decides it. */
    readonly runtimeOptions: object;
    createProgram(hostOperations: never, runtime: Runtime): object;
};

export type SessionOptions<Runtime> = {
    /** A new id for each run of the server. */
    readonly server: string;
    readonly swapKey: string;
    /** The build that the page was served with. */
    readonly generation: number;
    readonly module: Generation<Runtime>;
    createRuntime(options: object): Runtime;
};

export type SwapResult =
    /** The new generation runs. The page should reload if a listener of `onSwap` threw. */
    | { readonly kind: 'swapped'; readonly listenerErrors: readonly unknown[] }
    /** The page already runs this generation or a newer one. Nothing changed. */
    | { readonly kind: 'stale' }
    /** Nothing changed, and the page should reload. */
    | { readonly kind: 'failed'; readonly error: unknown };

/** Implements `LmHot`, which the generated bindings declare and document. */
export type Hot = {
    beforeSwap(listener: () => void | Promise<void>): () => void;
    onSwap(listener: () => void): () => void;
    preserve(save: () => string | undefined): void;
    readonly restored: string | undefined;
};

/** What the page's client uses. A host sees only `createProgram` and `hot`, through the facade. */
export type DevSession = {
    readonly server: string;
    /** The same for every generation this page may run. */
    readonly swapKey: string;
    /** The generation that runs now. */
    readonly generation: number;
    readonly hot: Hot;
    createProgram(hostOperations: object): object;
    /** Waits for hosts to stop any long-running entries before the next generation is installed. */
    prepareSwap(): Promise<void>;
    /** Runs `module` in place of the current generation, for every live instance or for none. */
    swap(generation: number, module: Generation<never>): SwapResult;
    /**
     * Asks the host for the text to keep across a reload. `error` is what its `save` threw. With no
     * `preserve` registered yet, it is the text this page was restored with.
     */
    save(): { readonly text?: string; readonly error?: unknown };
    /** Sets `hot.restored`. To be called before the host's modules run. */
    restore(text: string | undefined): void;
};

/**
 * Takes the text that the reload which opened this page left under `key` in `sessionStorage`, and
 * removes it, so that it is read once: a later reload of the page starts fresh unless it saved
 * again. Storage that is missing or throws gives undefined.
 */
export function takeRestored(key: string): string | undefined {
    try {
        const text = sessionStorage.getItem(key) ?? undefined;
        sessionStorage.removeItem(key);
        return text;
    } catch {
        return undefined;
    }
}

type Program = Record<string, unknown>;

/** One program that the host created. */
type Instance<Runtime> = {
    /** Each generation binds these when it is instantiated, where a product does so once. */
    readonly hostOperations: object;
    readonly runtime: Runtime;
    /** The current generation's program. */
    program: Program;
    /** How many calls into the program are running, or waiting for something. */
    entries: number;
};

export function createSession<Runtime>(options: SessionOptions<Runtime>): DevSession {
    let { generation, module } = options;
    let restored: string | undefined;
    let save: (() => string | undefined) | undefined;
    // Objects, so that a function subscribed twice is two subscriptions.
    const subscriptions = new Set<{ readonly listener: () => void }>();
    const preparations = new Set<{ readonly listener: () => void | Promise<void> }>();

    // A host may create a program per call and drop it, so this must not keep one alive.
    const live = new Set<WeakRef<Instance<Runtime>>>();
    const dropped = new FinalizationRegistry<WeakRef<Instance<Runtime>>>((ref) => live.delete(ref));

    const instantiate = (from: Generation<Runtime>, hostOperations: object, runtime: Runtime) =>
        // The facade gives `createProgram` its real parameter type.
        from.createProgram(hostOperations as never, runtime) as Program;

    return {
        server: options.server,
        swapKey: options.swapKey,
        get generation() {
            return generation;
        },
        hot: {
            beforeSwap(listener) {
                const preparation = { listener };
                preparations.add(preparation);
                return () => void preparations.delete(preparation);
            },
            onSwap(listener) {
                const subscription = { listener };
                subscriptions.add(subscription);
                return () => void subscriptions.delete(subscription);
            },
            preserve(next) {
                save = next;
            },
            get restored() {
                return restored;
            },
        },
        createProgram(hostOperations) {
            const runtime = options.createRuntime(module.runtimeOptions);
            const program = instantiate(module, hostOperations, runtime);
            const instance: Instance<Runtime> = { hostOperations, runtime, program, entries: 0 };
            const ref = new WeakRef(instance);
            live.add(ref);
            dropped.register(instance, ref);
            return forward(instance);
        },
        async prepareSwap() {
            const completed = await Promise.allSettled(
                [...preparations].map(async ({ listener }) => listener()),
            );
            const errors = completed.flatMap((result) =>
                result.status === 'rejected' ? [result.reason] : [],
            );
            if (errors.length > 0)
                throw new AggregateError(errors, 'A listener of hot.beforeSwap failed.');
        },
        swap(number, next) {
            if (number <= generation) return { kind: 'stale' };
            const instances = [...live].flatMap((ref) => ref.deref() ?? []);
            // The running call, which waits or called the host, is of the old generation, so the new
            // one would not know to refuse another.
            if (instances.some((instance) => instance.entries > 0))
                return { kind: 'failed', error: new Error('Cannot swap a program while it runs') };
            const programs: Program[] = [];
            try {
                for (const { hostOperations, runtime } of instances)
                    programs.push(
                        instantiate(next as Generation<Runtime>, hostOperations, runtime),
                    );
            } catch (error) {
                return { kind: 'failed', error };
            }
            instances.forEach((instance, k) => (instance.program = programs[k]!));
            module = next as Generation<Runtime>;
            generation = number;
            const listenerErrors: unknown[] = [];
            for (const { listener } of [...subscriptions])
                try {
                    listener();
                } catch (error) {
                    listenerErrors.push(error);
                }
            return { kind: 'swapped', listenerErrors };
        },
        save() {
            // Before the host has registered its saver, the page keeps the text it was restored with, so
            // that a second reload before the host runs does not lose the state.
            if (save === undefined) return { text: restored };
            try {
                return { text: save() };
            } catch (error) {
                return { error };
            }
        },
        restore(text) {
            restored = text;
        },
    };
}

/**
 * The program that the host sees. Each method calls the current generation's, so a method that the
 * host saved does too. The members are those of the first generation: the swap key covers them.
 */
function forward<Runtime>(instance: Instance<Runtime>): object {
    const program: Program = {};
    for (const [name, member] of Object.entries(instance.program))
        if (typeof member === 'function')
            program[name] = (...args: unknown[]) => {
                const over = () => void instance.entries--;
                let result: unknown;
                instance.entries++;
                try {
                    result = (instance.program[name] as (...args: unknown[]) => unknown)(...args);
                } catch (error) {
                    over();
                    throw error;
                }
                // An entry that waits goes on until its promise is settled.
                if (result instanceof Promise) result.then(over, over);
                else over();
                return result;
            };
        // `values`. One that the host saved still works: it closes over the shared runtime.
        else
            Object.defineProperty(program, name, {
                enumerable: true,
                get: () => instance.program[name],
            });
    return program;
}
