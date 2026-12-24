/**
 * The hot session for the reference evaluator (docs/hot-reload.md).
 *
 * This engine owns the program definition table, the REPL table layered above it and the live
 * tracker, which records the definitions and types that running code can still reach. Agreement
 * asks only about those.
 */
import { BackendDiagnostic } from '../backend/target.ts';
import {
    startTypedProgram,
    type Execution,
    type ForeignOperation,
    type LiveTracker,
} from '../eval-typed.ts';
import { defaultReplLimits, type ReplOutcome, type ReplPreparedExpression } from '../repl.ts';
import type { IRUnit, TypedProgram } from '../typed-ir/typed-ir.ts';
import {
    collectTypeFingerprintTypes,
    collectTypeFingerprints,
    definitionDisplayName,
    type NominalLayouts,
    readableType,
    referencedDefinitions,
} from '../runtime/fingerprint.ts';
import { DefinitionTable } from '../runtime/definition-table.ts';
import type { HotDisagreement } from './protocol.ts';
import {
    changedDeclarations,
    definitionDisagreement,
    HotSessionCore,
    type HotDocument,
    type HotEngine,
    type HotSession,
    type HotSessionCoreOptions,
    type HotStartedCell,
} from './session-core.ts';

export type HotSessionOptions = HotSessionCoreOptions & {
    /** Host implementations of selected platform operations, by canonical identity. */
    foreign?: ReadonlyMap<string, ForeignOperation>;
    /** In hot mode, how many evaluator instructions may pass between safe points. */
    pollEvery?: number;
};

const addToSet = <K, V>(map: Map<K, Set<V>>, key: K, value: V): void => {
    const set = map.get(key);
    if (set) set.add(value);
    else map.set(key, new Set([value]));
};

class ReferenceEngine implements HotEngine {
    readonly #options: HotSessionOptions;
    readonly #maxSteps: number;
    readonly #tracker: LiveTracker;

    #document: HotDocument | undefined;
    #programTable = new DefinitionTable();
    #replTable = this.#programTable.overlay();
    #unitFingerprints = new WeakMap<IRUnit, ReadonlyMap<string, string>>();
    #liveDefinitions = new Map<string, Set<string>>();
    /** By scope, then by the version of its code that made the values. */
    #liveTypes = new Map<string, Map<IRUnit, Set<string>>>();
    /** How the program each unit came from declares its nominal types. */
    #unitLayouts = new WeakMap<IRUnit, NominalLayouts>();
    /** Whether a document's definitions are being evaluated, which makes nothing live. */
    #loading = false;

    constructor(options: HotSessionOptions) {
        this.#options = options;
        this.#maxSteps = { ...defaultReplLimits, ...options.limits }.maxSteps;
        this.#tracker = {
            enter: (definition, unit, generation) =>
                this.#recordLiveDefinition(definition, unit, generation),
            leave: () => {},
            closure: (definition, unit, generation) =>
                this.#recordLiveDefinition(definition, unit, generation),
            type: (scope, fingerprint, unit) => this.#recordLiveType(scope, fingerprint, unit),
        };
    }

    reset(): void {
        this.#document = undefined;
        this.#programTable = new DefinitionTable();
        this.#replTable = this.#programTable.overlay();
        this.#unitFingerprints = new WeakMap();
        this.#liveDefinitions = new Map();
        this.#liveTypes = new Map();
        this.#unitLayouts = new WeakMap();
        this.#loading = false;
    }

    load(document: HotDocument): Execution | undefined {
        this.#document = document;
        this.#registerDocument(document);
        if (document.cells.length || !document.entry) return undefined;
        return this.#start(document.info.program, this.#programTable, new Set());
    }

    swap(candidate: HotDocument): void {
        // Nothing new is live yet: the running frames keep the fingerprints they were compiled
        // against.
        this.#registerDocument(candidate);
        this.#document = candidate;
        this.#replTable = this.#programTable.overlay();
    }

    startDocumentCell(prepared: ReplPreparedExpression): HotStartedCell {
        const { finish, fault } = prepared;
        try {
            return { kind: 'running', execution: this.#startCell(prepared), finish, fault };
        } catch (error) {
            return { kind: 'done', outcome: fault(error) };
        }
    }

    runPromptCell(prepared: ReplPreparedExpression): ReplOutcome {
        try {
            const execution = this.#startCell(prepared, this.#maxSteps);
            let step = execution.next();
            while (!step.done && step.value.op === 'poll') step = execution.next();
            if (step.done) return prepared.finish(step.value);
        } catch (error) {
            return prepared.fault(error);
        }
        // The program owns input and key; a cell that would wait would hang the session.
        return prepared.fault(
            new BackendDiagnostic(
                'hot-cell-suspends',
                'A REPL cell cannot wait for input; the running program owns input',
            ),
        );
    }

    /**
     * A definition disagrees only if it is live. Removing a live one is allowed: old code keeps its
     * old entry.
     */
    disagreements(candidate: HotDocument): HotDisagreement[] {
        const found: HotDisagreement[] = [];
        for (const [definition, live] of this.#liveDefinitions) {
            const next = candidate.fingerprints.get(definition);
            if (next === undefined) continue;
            for (const old of live)
                if (old !== next)
                    found.push(definitionDisagreement(definition, this.#document, candidate));
        }

        for (const [scope, live] of this.#liveTypes) {
            const newUnit = candidate.units.get(scope);
            // Only definition scopes: an expression unit has no counterpart to compare with.
            if (!this.#document?.units.has(scope) || !newUnit) continue;
            const universe = collectTypeFingerprints(newUnit);
            for (const [unit, fingerprints] of live)
                found.push(
                    ...this.#typeDisagreements(scope, unit, fingerprints, universe, candidate),
                );
        }
        return found;
    }

    /** The types that one version of a scope made and that the candidate drops or redeclares. */
    #typeDisagreements(
        scope: string,
        unit: IRUnit,
        live: ReadonlySet<string>,
        universe: ReadonlySet<string>,
        candidate: HotDocument,
    ): HotDisagreement[] {
        const found: HotDisagreement[] = [];
        const { quantified } = unit.signature;
        const layouts = this.#unitLayouts.get(unit)!;
        const types = collectTypeFingerprintTypes(unit);
        for (const fingerprint of live) {
            const kept = universe.has(fingerprint);
            const flow = types.get(fingerprint)!;
            // A lens is written with a type of its own, which may name others.
            const held = flow.tag === 'plain' ? [flow.value] : [flow.read, flow.write];
            const redeclared = held.find((one) => layouts.changed(one, candidate.layouts).length);
            if (kept && !redeclared) continue;
            const type = redeclared ?? held[0]!;
            const text = readableType(type, quantified);
            const declared = changedDeclarations(type, layouts, candidate.layouts);
            found.push({
                kind: 'type',
                name: definitionDisplayName(scope),
                oldType: text + declared.old,
                ...(kept ? { newType: text + declared.next } : {}),
            });
        }
        return found;
    }

    /** Evaluate a document's definitions into the program table. Polls continue; a wait is an error. */
    #registerDocument(document: HotDocument): void {
        this.#loading = true;
        try {
            const execution = startTypedProgram(document.info.program, {
                link: {
                    table: this.#programTable,
                    definitionsOnly: true,
                    unitFingerprints: this.#unitFingerprints,
                    unitLayouts: this.#unitLayouts,
                    live: this.#tracker,
                },
                maxSteps: this.#maxSteps,
            });
            for (let step = execution.next(); !step.done; step = execution.next())
                if (step.value.op !== 'poll')
                    throw new BackendDiagnostic(
                        'hot-definition-suspends',
                        'A definition suspended while loading',
                    );
        } finally {
            this.#loading = false;
        }
    }

    /** Start a program's expression over a table, first registering the definitions named. */
    #start(
        program: TypedProgram,
        table: DefinitionTable,
        definitions: ReadonlySet<string>,
        maxSteps?: number,
    ): Execution {
        const { stdout, foreign, pollEvery = 1_000 } = this.#options;
        return startTypedProgram(program, {
            link: {
                table,
                definitions,
                unitFingerprints: this.#unitFingerprints,
                unitLayouts: this.#unitLayouts,
                live: this.#tracker,
            },
            ...(maxSteps !== undefined ? { maxSteps } : {}),
            pollEvery,
            ...(stdout ? { stdout } : {}),
            ...(foreign ? { foreign } : {}),
        });
    }

    #startCell({ program }: ReplPreparedExpression, maxSteps?: number): Execution {
        return this.#start(program, this.#replTable, this.#cellDefinitions(program), maxSteps);
    }

    /**
     * Every definition in a cell's program that is not part of the current document: those of the
     * accepted ledger and of the cell itself.
     */
    #cellDefinitions(program: TypedProgram): Set<string> {
        const definitions = new Set<string>();
        for (const unit of program.units)
            if (unit.definition && !this.#document?.fingerprints.has(unit.definition))
                definitions.add(unit.definition);
        return definitions;
    }

    #recordLiveDefinition(
        definition: string,
        unit?: IRUnit,
        generation?: ReadonlyMap<string, string>,
    ): void {
        if (this.#loading) return;
        // The caller's generation is authoritative: an old frame still runs the version it was
        // compiled against, even if the live program has already been swapped.
        const at = (name: string) =>
            generation?.get(name) ?? this.#document?.fingerprints.get(name);
        const fingerprint = at(definition);
        if (fingerprint === undefined) return;
        addToSet(this.#liveDefinitions, definition, fingerprint);
        // A live frame may resolve any definition its code names on the next iteration.
        const running = unit ?? this.#document?.units.get(definition);
        if (!running) return;
        for (const reference of referencedDefinitions(running)) {
            const referenced = at(reference);
            if (referenced !== undefined) addToSet(this.#liveDefinitions, reference, referenced);
        }
    }

    #recordLiveType(scope: string, fingerprint: string, unit: IRUnit): void {
        // Types are compared by definition of the document. Those of a cell have no counterpart.
        if (this.#loading || !this.#document?.units.has(scope)) return;
        let versions = this.#liveTypes.get(scope);
        if (!versions) this.#liveTypes.set(scope, (versions = new Map()));
        addToSet(versions, unit, fingerprint);
    }
}

/** Create a hot session on the reference evaluator. */
export function createHotSession(options: HotSessionOptions): HotSession {
    return new HotSessionCore(options, new ReferenceEngine(options));
}
