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
import type { ReplOutcome, ReplPreparedCell, ReplPreparedExpression } from '../repl.ts';
import type { HotDisagreement } from './protocol.ts';
import {
    definitionDisagreement,
    hostedDisagreements,
    HotSessionCore,
    messageOf,
    type HotDocument,
    type HotEngine,
    type HotExecution,
    type HotFailure,
    type HotSession,
    type HotSessionCoreOptions,
    type HotStartedCell,
} from './session-core.ts';
import {
    createTsRuntime,
    evalHotTsCell,
    hotTsCellError,
    promptDefinitionKeys,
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

/** A loaded document's scope, and that of the REPL above it. */
type Loaded = Scope & { repl: Scope };

class CompiledTsEngine implements HotEngine {
    readonly #options: TsHotSessionOptions;

    #document: HotDocument | undefined;
    /** Absent before a document is loaded, and after one that failed to load. */
    #loaded: Loaded | undefined;

    constructor(options: TsHotSessionOptions) {
        this.#options = options;
    }

    reset(): void {
        this.#document = undefined;
        this.#loaded = undefined;
    }

    load(document: HotDocument): { ok: true; execution?: HotExecution } | HotFailure {
        this.#document = document;
        try {
            const { rt, defs, execution } = startHotTsDocument(document.info.program, {
                ...this.#hostOptions(document),
                ...this.#stdout(),
                ...(document.cells.length ? { declarationsOnly: true } : {}),
            });
            this.#loaded = { rt, defs, repl: this.#newRepl(defs) };
            // A definitions-only document may still have a platform entry linked into its
            // program; it runs only when the document actually has an entry.
            return { ok: true, ...(document.entry ? { execution } : {}) };
        } catch (error) {
            return { ok: false, message: messageOf(error) };
        }
    }

    swap(candidate: HotDocument): { ok: true } | HotFailure {
        const loaded = this.#loaded;
        if (!loaded) return { ok: false, message: 'No running document to swap against' };
        try {
            // Suspended frames keep their own bodies, and their next call site resolves the new
            // entries.
            registerHotTsProgram(candidate.info.program, {
                ...this.#hostOptions(candidate),
                rt: loaded.rt,
                defs: loaded.defs,
            });
        } catch (error) {
            return { ok: false, message: messageOf(error) };
        }
        this.#document = candidate;
        return { ok: true };
    }

    /** The candidate decides, whatever is running. */
    entryAfterSwap(_running: boolean, candidate: HotDocument): boolean {
        return candidate.entry;
    }

    /** A survivor that no longer checks is a failure; one that cannot be registered throws. */
    refreshRepl(survivors: Iterable<ReplPreparedCell>): { ok: true } | HotFailure {
        const loaded = this.#loaded;
        if (!loaded) return { ok: false, message: 'No REPL runtime to replay into' };
        loaded.repl = this.#newRepl(loaded.defs);
        const documentDefinitions = this.#documentDefinitions();
        for (const survivor of survivors) {
            if (survivor.kind === 'expression')
                registerHotTsProgram(survivor.program, {
                    ...this.#hostOptions(),
                    ...loaded.repl,
                    only: promptDefinitionKeys(survivor.program, documentDefinitions),
                });
            // A declaration-only survivor is registered lazily by the next expression cell,
            // whose checked program contains the whole ledger.
            else if (survivor.outcome.kind === 'error')
                return {
                    ok: false,
                    message: survivor.outcome.diagnostics.map((one) => one.message).join('\n'),
                };
        }
        return { ok: true };
    }

    startDocumentCell(prepared: ReplPreparedExpression): HotStartedCell {
        const done = (outcome: ReplOutcome): HotStartedCell => ({ kind: 'done', outcome });
        const loaded = this.#loaded;
        if (!loaded)
            return done(
                prepared.fault(new BackendDiagnostic('hot-ts-session', 'No runtime is loaded')),
            );
        try {
            // The cell runs on the document's runtime, where a prompt cell gets one of its own.
            const { execution, finish, fault } = startHotTsCell(prepared, {
                ...this.#cellOptions(loaded),
                runRt: loaded.rt,
            });
            if (!execution) return done(prepared.finish(undefined));
            return { kind: 'running', execution, finish, fault };
        } catch (error) {
            return done(prepared.fault(hotTsCellError(error)));
        }
    }

    runPromptCell(prepared: ReplPreparedExpression): ReplOutcome {
        const loaded = this.#loaded;
        if (!loaded)
            return prepared.fault(
                new BackendDiagnostic('hot-ts-session', 'No REPL runtime is loaded'),
            );
        return evalHotTsCell(prepared, this.#cellOptions(loaded));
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
        return [...found, ...hostedDisagreements(this.#document, candidate)];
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
            ...(hostOperationsMap ? { hostOperationsMap } : {}),
            ...(emitCache ? { emitCache } : {}),
            ...(optimizationMemo ? { optimizationMemo } : {}),
        };
    }

    #cellOptions({ repl }: Loaded): EvalHotTsCellOptions {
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
     * An empty REPL table over the document's, and a runtime for its definitions. The runtime needs
     * the host too: a definition that prints runs with it when a later cell calls it.
     */
    #newRepl(documentDefs: HotTsDefinitions): Scope {
        const rt = createTsRuntime();
        rt.setHost(this.#stdout());
        return { rt, defs: Object.create(documentDefs) };
    }
}

/** Create a hot session for the compiled TypeScript engine. */
export function createTsHotSession(options: TsHotSessionOptions): HotSession {
    return new HotSessionCore(options, new CompiledTsEngine(options));
}
