import type { ReplCell, ReplFragment, ReplOutcome } from '../src/repl.ts';

/**
 * Messages between the REPL client and `repl.worker.ts`. Every request carries the session
 * generation and a submission ID, and the worker echoes both, so the client can drop any reply
 * that is not for the one in-flight submission of the current session.
 */
export type ReplRequest = {
    generation: number;
    id: number;
    /** The accepted declaration ledger, as it stands for this submission. */
    accepted: ReplFragment[];
    cell: ReplCell;
};
export type ReplResponse = {
    generation: number;
    id: number;
    outcome: ReplOutcome;
};
