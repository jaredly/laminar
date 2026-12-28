// The terminal host of the keeper platform. It builds two program instances from one imported module
// (no cache busting), each with its own hosted-operation implementation, keeps an application value
// the platform knows nothing about across repeated entries, and reads one field of each result.
//
// Usage: node driver.js [--inputs 3,0,4]    prints one JSON report
import { createProgram } from '../../laminar_generated/program.js';
import { createOperations, type Seen } from './host.js';

declare const process: {
    argv: readonly string[];
    stdout: { write(text: string): void };
};

type Run = {
    summaries: string[];
    acked: number[];
    kept: boolean[];
    texts: string[];
    tags: string[][];
};

/** Drive one instance through `inputs`, holding the state between entries as a plain value. */
function drive(program: ReturnType<typeof createProgram>, seen: Seen, inputs: number[]): () => Run {
    const run: Run = { summaries: [], acked: [], kept: [], texts: [], tags: [] };
    let state = program.platformStart().state;
    let index = 0;
    return () => {
        if (index >= inputs.length) return run;
        const step = program.platformStep(state, inputs[index++]!);
        // Only `summary` and `acked` are read. `state` is not looked into: it goes back unchanged.
        run.summaries.push(step.summary);
        run.acked.push(step.acked);
        run.kept.push(step.state === state);
        state = step.state;
        run.texts = seen.texts;
        run.tags = seen.tags;
        return run;
    };
}

function main(): void {
    const at = process.argv.indexOf('--inputs');
    const inputs = (at >= 0 ? process.argv[at + 1]! : '3,0,4,0,5').split(',').map(Number);
    const seenA: Seen = { texts: [], tags: [] };
    const seenB: Seen = { texts: [], tags: [] };
    const a = drive(createProgram(createOperations(10, seenA)), seenA, inputs);
    const b = drive(createProgram(createOperations(100, seenB)), seenB, inputs);
    // Interleave the two instances: neither sees the other's operations or state.
    for (let i = 0; i < inputs.length; i++) {
        a();
        b();
    }
    process.stdout.write(`${JSON.stringify({ a: a(), b: b() })}\n`);
}

main();
