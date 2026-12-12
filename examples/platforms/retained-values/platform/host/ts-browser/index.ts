// The browser module of the keeper platform. It has no DOM: a page (or a headless test) imports
// `run`, which builds program instances from `createProgram`, keeps the application's `State`
// between entries and reads one field of each result. See host/ts-node/driver.ts for the same
// loop on a terminal.
import { createProgram } from '../../laminar_generated/program.js';
import { createOperations, type Seen } from './host.js';

export type Run = {
    summaries: string[];
    acked: number[];
    kept: boolean[];
    texts: string[];
    tags: string[][];
};

/** One program instance with its own operations, entered once per input. */
export function run(scale: number, inputs: readonly number[]): Run {
    const seen: Seen = { texts: [], tags: [] };
    const program = createProgram(createOperations(scale, seen));
    const report: Run = { summaries: [], acked: [], kept: [], texts: seen.texts, tags: seen.tags };
    let state = program.platformStart().state;
    for (const input of inputs) {
        const step = program.platformStep(state, input);
        report.summaries.push(step.summary);
        report.acked.push(step.acked);
        report.kept.push(step.state === state);
        state = step.state;
    }
    return report;
}
