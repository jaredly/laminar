/**
 * The hot session for the compiled TypeScript engine (docs/hot-reload.md).
 *
 * - The live document owns one runtime and one definition table; a swap registers the candidate's
 *   definitions into that table and the suspended frames resolve the new entries at their next
 *   call site.
 * - A cell runs on a fresh scheduler runtime over the live REPL table, and its declarations are
 *   compiled against a long-lived REPL runtime so a later cell can call them.
 * - Agreement is conservative: every definition the current program has must still exist in the
 *   candidate with the same scheme fingerprint. The reference engine can prove liveness; the
 *   compiled engine cannot yet, so any change or removal asks for a full reload.
 */
import { BackendDiagnostic } from '../backend/target.ts';
import { defaultReplLimits, type ReplOutcome, type ReplPreparedExpression } from '../repl.ts';
import type { HotDisagreement } from './protocol.ts';
import {
    definitionDisagreement,
    HotSessionCore,
    type HotDocument,
    type HotEngine,
    type HotExecution,
    type HotSession,
    type HotSessionCoreOptions,
    type HotStartedCell,
} from './session-core.ts';
import {
    createTsRuntime,
    evalHotTsCell,
    hotTsCellError,
    registerHotTsProgram,
    startHotTsCell,
    startHotTsDocument,
    type EvalHotTsCellOptions,
    type HotTsDefinitions,
    type HotTsHost,
    type TsRuntime,
} from './ts-runtime.ts';

export type TsHotSessionOptions = HotSessionCoreOptions &
    HotTsHost & {
        /** Host implementations of selected platform operations, by adapter symbol. */
        hostOperations: Record<string, (...args: any[]) => unknown>;
    };

/** The long-lived runtime that definitions are compiled against, and the table that holds them. */
type Scope = { rt: TsRuntime; defs: HotTsDefinitions };

/** The document's scope, and that of the REPL above it. */
type Loaded = Scope & { repl: Scope };

class CompiledTsEngine implements HotEngine {
    readonly #options: TsHotSessionOptions;
    readonly #maxSteps: number;
    /** What compiled code calls at each step: every function call and turn of a loop. */
    readonly #step = (): void => {
        if (--this.#stepsLeft < 0)
            throw new BackendDiagnostic(
                'reference-step-limit',
                'Compiled execution step limit exceeded',
            );
    };
    /** Limited only while a prompt cell runs. */
    #stepsLeft = Infinity;

    #document: HotDocument | undefined;
    #loaded: Loaded;

    constructor(options: TsHotSessionOptions) {
        this.#options = options;
        this.#maxSteps = { ...defaultReplLimits, ...options.limits }.maxSteps;
        this.#loaded = this.#empty();
    }

    reset(): void {
        this.#document = undefined;
        this.#loaded = this.#empty();
    }

    load(document: HotDocument): HotExecution | undefined {
        this.#document = document;
        const { rt, defs, execution } = startHotTsDocument(document.info.program, {
            ...this.#hostOptions(document),
            ...this.#stdout(),
            ...(document.cells.length ? { declarationsOnly: true } : {}),
        });
        this.#loaded = { rt, defs, repl: this.#newScope(defs) };
        // A definitions-only document may still have a platform entry linked into its program; it
        // runs only when the document actually has an entry.
        return document.entry ? execution : undefined;
    }

    swap(candidate: HotDocument): void {
        const { rt, defs } = this.#loaded;
        // Suspended frames keep their own bodies, and their next call site resolves the new
        // entries.
        registerHotTsProgram(candidate.info.program, { ...this.#hostOptions(candidate), rt, defs });
        this.#document = candidate;
        this.#loaded.repl = this.#newScope(defs);
    }

    startDocumentCell(prepared: ReplPreparedExpression): HotStartedCell {
        try {
            // The cell runs on the document's runtime, where a prompt cell gets one of its own.
            const { execution, finish, fault } = startHotTsCell(prepared, {
                ...this.#cellOptions(),
                runRt: this.#loaded.rt,
            });
            if (!execution) return { kind: 'done', outcome: prepared.finish(undefined) };
            return { kind: 'running', execution, finish, fault };
        } catch (error) {
            return { kind: 'done', outcome: prepared.fault(hotTsCellError(error)) };
        }
    }

    runPromptCell(prepared: ReplPreparedExpression): ReplOutcome {
        this.#stepsLeft = this.#maxSteps;
        try {
            return evalHotTsCell(prepared, this.#cellOptions());
        } finally {
            this.#stepsLeft = Infinity;
        }
    }

    /**
     * Every definition the current program has must appear in the candidate with the same scheme.
     * Unlike the reference engine, the compiled engine does not track which definitions live code
     * can still reach, so a removal is a disagreement too.
     */
    disagreements(candidate: HotDocument): HotDisagreement[] {
        const found: HotDisagreement[] = [];
        for (const [definition, fingerprint] of this.#document?.fingerprints ?? [])
            if (candidate.fingerprints.get(definition) !== fingerprint)
                found.push(
                    definitionDisagreement(
                        definition,
                        this.#document?.units.get(definition),
                        candidate.units.get(definition),
                    ),
                );
        return found;
    }

    /** How to reach the host; a document that names no host operations uses the current one's. */
    #hostOptions(document = this.#document): HotTsHost {
        const { hostOperations, emitCache, optimizationMemo } = this.#options;
        const hostOperationsMap =
            document?.info.hosted?.hostOperations ??
            this.#document?.info.hosted?.hostOperations ??
            this.#options.hostOperationsMap;
        return {
            hostOperationsRecord: hostOperations,
            step: this.#step,
            ...(hostOperationsMap ? { hostOperationsMap } : {}),
            ...(emitCache ? { emitCache } : {}),
            ...(optimizationMemo ? { optimizationMemo } : {}),
        };
    }

    #cellOptions(): EvalHotTsCellOptions {
        const { repl } = this.#loaded;
        return {
            ...this.#hostOptions(),
            replRt: repl.rt,
            replDefs: repl.defs,
            documentDefinitions: this.#documentDefinitions(),
            ...this.#stdout(),
        };
    }

    #documentDefinitions(): Set<string> {
        return new Set(this.#document?.fingerprints.keys());
    }

    #stdout(): { stdout?: (text: string) => void } {
        return this.#options.stdout ? { stdout: this.#options.stdout } : {};
    }

    /**
     * An empty table over another, and a runtime for its definitions. The runtime needs the host
     * too: a definition that prints runs with it when a later cell calls it.
     */
    #newScope(over: HotTsDefinitions | null): Scope {
        const rt = createTsRuntime();
        rt.setHost(this.#stdout());
        return { rt, defs: Object.create(over) };
    }

    #empty(): Loaded {
        const scope = this.#newScope(null);
        return { ...scope, repl: this.#newScope(scope.defs) };
    }
}

/** Create a hot session for the compiled TypeScript engine. */
export function createTsHotSession(options: TsHotSessionOptions): HotSession {
    return new HotSessionCore(options, new CompiledTsEngine(options));
}
